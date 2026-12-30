import { useCallback, useEffect, useLayoutEffect, useMemo, useRef, useState } from "react";
import { createPortal } from "react-dom";
import type { Theme } from "../../../render/settings";
import { isFavorite, type LibraryOrganization } from "../../../ui/libraryOrganization";
import { useUiText } from "../../../ui/localization/UiLanguageProvider";
import { useUiMotion } from "../../../ui/motionPreference";
import { MinusIcon, PlusIcon, RotateCcwIcon } from "../../../ui/readerIcons";
import type { ShelfEntry } from "../../../ui/shelf";
import { formatEntryCreators } from "../../../ui/shelf/bookMetaDisplay";
import { ChevronDownIcon, ChevronUpIcon, StarIcon } from "../../../ui/shelfView/icons";
import { buttonMenuOpener, type ShelfMenuOpener, type ShelfMenuTarget } from "../../../ui/shelfView/menuTarget";
import { onShelfPreferencesRestored } from "../../../ui/shelfView/preferences";
import type { ThumbnailProvider } from "../../../ui/thumbnail";
import { SpatialLab } from "./SpatialLab";
import { SpatialShelfEngine, type SpatialEngineCallbacks } from "./spatialEngine";
import {
  CONFIRM_SPLATS, buildSpatialBookModel, loadSpatialPrefs, pad2, saveSpatialPrefs,
  type SpatialBookModel, type SpatialPrefs, type SpatialTelemetry,
} from "./spatialTypes";
import { useSpatialInput } from "./useSpatialInput";
import "./spatialShelf.css";

interface SpatialEmptyOverlay {
  readonly title: string;
  readonly hint?: string;
  readonly onClearQuery?: () => void;
  readonly onClearFilters?: () => void;
  readonly onResetStatus?: () => void;
}

interface SpatialShelfProps {
  entries: readonly ShelfEntry[];
  folderNameByBookId: ReadonlyMap<string, string>;
  organization: LibraryOrganization;
  provider: ThumbnailProvider;
  theme: Theme;
  blocked: boolean;
  canOrganize: boolean;
  onToggleFavorite?(entry: ShelfEntry): void;
  onOpen(id: string): void;
  onOpenInNewTab?(id: string): void;
  onRequestMenu(target: ShelfMenuTarget, opener: ShelfMenuOpener): void;
  onExitSpatial(): void;
  compact?: boolean;
  toolsHost?: HTMLElement | null;
  emptyOverlay?: SpatialEmptyOverlay;
}

export default function SpatialShelfView(props: SpatialShelfProps) {
  const { entries, folderNameByBookId, organization, provider, theme, compact = false, toolsHost = null } = props;
  const { t, tn } = useUiText();
  const [uiMotion] = useUiMotion();
  const stage = useRef<HTMLDivElement>(null);
  const canvas = useRef<HTMLCanvasElement>(null);
  const pressedWith = useRef("");
  const dockedRef = useRef(Boolean(toolsHost));
  dockedRef.current = Boolean(toolsHost);
  const [engine, setEngine] = useState<SpatialShelfEngine | null>(null);
  const [unsupported, setUnsupported] = useState(false);
  const [prefs, setPrefs] = useState(loadSpatialPrefs);
  useEffect(() => onShelfPreferencesRestored(({ spatialShelf }) => setPrefs(spatialShelf)), []);
  const initial = useRef({ prefs, provider, theme });
  const [stats, setStats] = useState<SpatialTelemetry>();
  const [selection, setSelection] = useState({ active: 0, hover: -1, keyboard: false });
  const [toast, setToast] = useState<Parameters<SpatialEngineCallbacks["onToast"]>[0]>();
  const books = useMemo(() => entries.map((entry, i) => buildSpatialBookModel(
    entry, i, isFavorite(organization, entry.contentHash ?? entry.id), folderNameByBookId.get(entry.id) ?? "",
  )), [entries, organization, folderNameByBookId]);
  const update = useCallback((patch: Partial<SpatialPrefs>) => setPrefs(prev => ({ ...prev, ...patch })), []);

  useLayoutEffect(() => {
    const el = stage.current!;
    const surface = canvas.current!;
    const gl = SpatialShelfEngine.isSupported(surface);
    if (!gl) {
      setUnsupported(true);
      return;
    }
    const boot = initial.current;
    const scene = new SpatialShelfEngine(surface, gl, boot.provider, boot.prefs, boot.theme, {
      onSelectionChange: (active, hover) => setSelection(prev => ({
        active,
        hover,
        keyboard: hover >= 0 ? false : prev.keyboard && active === prev.active,
      })),
      onTelemetry: setStats,
      onPrefsAdjusted: update,
      onToast: setToast,
    });
    setEngine(scene);
    // The flex item starts below the rail, including wrapped tabs, folder paths and filters.
    const viewport = el.parentElement!;
    const resize = () => {
      const inset = Math.max(0, Math.round(viewport.getBoundingClientRect().top - el.getBoundingClientRect().top));
      el.style.setProperty("--spatial-top-inset", `${inset}px`);
      scene.setViewport(el.clientWidth, el.clientHeight, inset, dockedRef.current);
    };
    const observer = new ResizeObserver(resize);
    observer.observe(el);
    observer.observe(viewport);
    resize();
    const wheel = (e: WheelEvent) => {
      e.preventDefault();
      const dy = e.deltaY * (e.deltaMode === 1 ? 16 : 1);
      if (e.ctrlKey || e.metaKey) scene.zoom(Math.exp(-dy * 0.004));
      else scene.scrollByWheel(dy);
    };
    surface.addEventListener("wheel", wheel, { passive: false });
    return () => {
      surface.removeEventListener("wheel", wheel);
      observer.disconnect();
      scene.dispose();
    };
  }, [update]);

  useLayoutEffect(() => {
    if (!engine) return;
    const motion = window.matchMedia("(prefers-reduced-motion: reduce)");
    const sync = () => engine.setReduceMotion(
      uiMotion === "reduced" || motion.matches || document.documentElement.dataset.reduceMotion === "true",
    );
    sync();
    motion.addEventListener("change", sync);
    return () => motion.removeEventListener("change", sync);
  }, [engine, uiMotion]);

  useLayoutEffect(() => engine?.setProvider(provider), [engine, provider]);
  useLayoutEffect(() => engine?.setTheme(theme), [engine, theme]);
  useLayoutEffect(() => engine?.setBooks(books), [engine, books]);
  useLayoutEffect(() => {
    const el = stage.current;
    const viewport = el?.parentElement;
    if (!engine || !el || !viewport) return;
    const inset = Math.max(0, Math.round(viewport.getBoundingClientRect().top - el.getBoundingClientRect().top));
    el.style.setProperty("--spatial-top-inset", `${inset}px`);
    engine.setViewport(el.clientWidth, el.clientHeight, inset, Boolean(toolsHost));
  }, [engine, toolsHost]);
  const prefsRef = useRef(prefs);
  useEffect(() => {
    const prev = prefsRef.current;
    prefsRef.current = prefs;
    engine?.setPrefs(prefs);
    const scrubbing = prev.dotScale !== prefs.dotScale
      && prev.style === prefs.style && prev.cam === prefs.cam && prev.fcam === prefs.fcam
      && prev.season === prefs.season && prev.palette === prefs.palette && prev.trace === prefs.trace
      && prev.splats === prefs.splats && prev.highPerf === prefs.highPerf;
    if (!scrubbing) {
      saveSpatialPrefs(prefs);
      return;
    }
    const id = window.setTimeout(() => saveSpatialPrefs(prefs), 300);
    return () => window.clearTimeout(id);
  }, [engine, prefs]);
  useEffect(() => {
    const flush = () => saveSpatialPrefs(prefsRef.current);
    window.addEventListener("pagehide", flush);
    return () => {
      window.removeEventListener("pagehide", flush);
      flush();
    };
  }, []);
  useEffect(() => {
    if (!toast || toast === "contextLost") return;
    const id = window.setTimeout(() => setToast(undefined), 4000);
    return () => window.clearTimeout(id);
  }, [toast]);

  const menu = (book: SpatialBookModel, opener: ShelfMenuOpener) =>
    props.onRequestMenu({ kind: "book", id: book.id, surface: "spatial" }, opener);
  const onKeyboardSelect = useCallback((keyboard: boolean) => setSelection(prev => ({ ...prev, keyboard })), []);
  const input = useSpatialInput(engine, books, { ...props, onKeyboardSelect, menu });
  if (unsupported) return <div className="spatial-stage spatial-unsupported" role="status">
    <p>{t("spatialShelf.unsupported")}</p>
    <button type="button" className="spatial-primary" onClick={props.onExitSpatial}>{t("spatialShelf.exit")}</button>
  </div>;

  const focusedIndex = selection.hover >= 0 ? selection.hover : selection.keyboard ? selection.active : -1;
  const book = focusedIndex >= 0 ? books[focusedIndex] : undefined;
  const creators = book && formatEntryCreators(book.entry, t);
  const metadata = book ? [
    !book.available && t("spatialShelf.unavailable"), `${book.progress}%`,
    book.bookmarks > 0 && tn("spatialShelf.bookmarks", book.bookmarks, { count: book.bookmarks }),
    book.notes > 0 && tn("spatialShelf.notes", book.notes, { count: book.notes }),
  ].filter(Boolean).join(" · ") : "";
  const favorite = book ? t(book.favorite ? "shelf.card.unfavorite" : "shelf.card.favorite") : "";
  const build = (n: number, highPerf: boolean) => engine?.startSplatBuild(n, highPerf);
  const reset = () => engine?.resetCamera();

  const zoomIn = () => engine?.zoom(1.2);
  const zoomOut = () => engine?.zoom(1 / 1.2);

  // On compact touch screens (phone portrait & landscape), pinch-to-zoom is native and zoom/reset
  // live inside SpatialLab so the single-row nav rail stays uncluttered alongside Exit-to-2D & Filter.
  const tools = compact && toolsHost ? (
    <div className="spatial-tools is-compact-slot">
      <SpatialLab
        prefs={prefs}
        update={update}
        reset={reset}
        build={build}
        blocked={props.blocked}
        compact
        onZoomIn={zoomIn}
        onZoomOut={zoomOut}
      />
    </div>
  ) : (
    <div className={`spatial-tools spatial-surface${props.blocked ? " is-blocked" : ""}`}>
      <button type="button" aria-label={t("imageViewer.zoomOut")} title={t("imageViewer.zoomOut")} onClick={zoomOut}>
        <MinusIcon size={18} />
      </button>
      <button type="button" aria-label={t("imageViewer.zoomIn")} title={t("imageViewer.zoomIn")} onClick={zoomIn}>
        <PlusIcon size={18} />
      </button>
      <button type="button" aria-label={t("spatialShelf.reset")} title={t("spatialShelf.reset")} onClick={reset}>
        <RotateCcwIcon size={17} />
      </button>
      <SpatialLab prefs={prefs} update={update} reset={reset} build={build} blocked={props.blocked} />
    </div>
  );

  return <div className="spatial-viewport"><div className="spatial-stage" ref={stage}>
    <canvas tabIndex={0} ref={canvas} aria-label={t("shelfMain.view.spatial")} {...input} />
    {toolsHost ? createPortal(tools, toolsHost) : tools}
    {!books.length && props.emptyOverlay && (
      <div className="spatial-empty-card spatial-surface" role="status">
        <div className="spatial-empty-title">{props.emptyOverlay.title}</div>
        {props.emptyOverlay.hint && <p className="spatial-empty-hint">{props.emptyOverlay.hint}</p>}
        {(props.emptyOverlay.onClearQuery || props.emptyOverlay.onClearFilters || props.emptyOverlay.onResetStatus) && (
          <div className="spatial-empty-actions">
            {props.emptyOverlay.onClearQuery && (
              <button type="button" onClick={props.emptyOverlay.onClearQuery}>{t("shelfMain.search.clearQuery")}</button>
            )}
            {props.emptyOverlay.onClearFilters && (
              <button type="button" onClick={props.emptyOverlay.onClearFilters}>{t("shelfMain.filter.clear")}</button>
            )}
            {props.emptyOverlay.onResetStatus && (
              <button type="button" onClick={props.emptyOverlay.onResetStatus}>{t("shelfMain.category.all")}</button>
            )}
          </div>
        )}
      </div>
    )}
    {engine && stats && stats.totalRows > 1 && <ShelfRuler engine={engine} stats={stats} />}
    {stats?.building && stats.buildTotal > CONFIRM_SPLATS ? <div className="spatial-notice spatial-surface" role="status">
      {t("spatialShelf.building", { percent: Math.floor(stats.buildDone * 100 / stats.buildTotal) })}
      <button type="button" onClick={() => engine?.cancelBuild()}>{t("common.cancel")}</button>
    </div> : toast && <div className="spatial-notice spatial-surface" role="status">{t(`spatialShelf.${toast}`)}</div>}
    {book && <div className="spatial-dock spatial-surface" onPointerLeave={e => {
      if (e.relatedTarget !== canvas.current) engine?.setPointer(null);
    }}>
      {book.folderName && <span className="spatial-folder">{book.folderName}</span>}
      <strong title={book.title}>{book.title}</strong>
      {creators && <span className="spatial-creators" title={creators}>{creators}</span>}
      <span className="spatial-meta">{metadata}</span>
      {props.canOrganize && <button type="button" title={favorite} aria-label={favorite} aria-pressed={book.favorite}
        onClick={() => props.onToggleFavorite?.(book.entry)}><StarIcon filled={book.favorite} /></button>}
      <button type="button" aria-label={t("shelf.card.more", { title: book.title })} aria-haspopup="menu"
        onPointerDown={e => { pressedWith.current = e.pointerType; }}
        onClick={e => menu(book, buttonMenuOpener(e, pressedWith.current))}>···</button>
    </div>}
  </div></div>;
}

function ShelfRuler({ engine, stats }: { engine: SpatialShelfEngine; stats: SpatialTelemetry }) {
  const { t } = useUiText();
  const { centerRow, totalRows } = stats;
  return <div className="spatial-rows spatial-surface">
    <button type="button" aria-label={t("spatialShelf.up")} disabled={!centerRow} onClick={() => engine.stepRow(-1)}><ChevronUpIcon /></button>
    <span>{pad2(centerRow + 1)}</span>
    <input id="ruler" type="range" aria-label={t("spatialShelf.row")} min={1} max={totalRows} value={centerRow + 1}
      onChange={e => engine.scrollToRow(e.target.valueAsNumber - 1)} />
    <span>{pad2(totalRows)}</span>
    <button type="button" aria-label={t("spatialShelf.down")} disabled={centerRow === totalRows - 1} onClick={() => engine.stepRow(1)}><ChevronDownIcon /></button>
  </div>;
}
