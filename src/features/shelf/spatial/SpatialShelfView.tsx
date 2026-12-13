import { useCallback, useEffect, useLayoutEffect, useMemo, useRef, useState } from "react";
import type { Theme } from "../../../render/settings";
import { Segmented } from "../../../ui/controls/Segmented";
import { isFavorite, type LibraryOrganization } from "../../../ui/libraryOrganization";
import { useUiText } from "../../../ui/localization/UiLanguageProvider";
import { useUiMotion } from "../../../ui/motionPreference";
import type { ShelfEntry } from "../../../ui/shelf";
import { ChevronDownIcon, ChevronUpIcon, StarIcon } from "../../../ui/shelfView/icons";
import { buttonMenuOpener, type ShelfMenuOpener, type ShelfMenuTarget } from "../../../ui/shelfView/menuTarget";
import type { ThumbnailProvider } from "../../../ui/thumbnail";
import { SpatialLab } from "./SpatialLab";
import { SpatialShelfEngine, type SpatialEngineCallbacks } from "./spatialEngine";
import {
  CONFIRM_SPLATS, DEFAULT_SPLATS, WIN_SLOTS, buildSpatialBookModel, compactCount, loadSpatialPrefs,
  pad2, resolveSpatialTheme, saveSpatialPrefs, type SpatialBookModel, type SpatialPrefs, type SpatialTelemetry,
} from "./spatialTypes";
import { useSpatialInput } from "./useSpatialInput";
import "./spatialShelf.css";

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
}

export default function SpatialShelfView(props: SpatialShelfProps) {
  const { entries, folderNameByBookId, organization, provider, theme } = props;
  const { t, tn } = useUiText();
  const [uiMotion] = useUiMotion();
  const stage = useRef<HTMLDivElement>(null);
  const canvas = useRef<HTMLCanvasElement>(null);
  const pressedWith = useRef("");
  const [engine, setEngine] = useState<SpatialShelfEngine | null>(null);
  const [unsupported, setUnsupported] = useState(false);
  const [prefs, setPrefs] = useState(loadSpatialPrefs);
  const initial = useRef({ prefs, provider, theme });
  const [stats, setStats] = useState<SpatialTelemetry>();
  const [index, setIndex] = useState(0);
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
    const scene = new SpatialShelfEngine(surface, gl, boot.provider, boot.prefs, resolveSpatialTheme(boot.theme), {
      onSelectionChange: (active, hover) => setIndex(hover < 0 ? active : hover),
      onTelemetry: setStats,
      onPrefsAdjusted: update,
      onToast: setToast,
    });
    setEngine(scene);
    // The flex item starts below the rail, including wrapped tabs, folder paths and filters.
    const viewport = el.parentElement!;
    const resize = () => {
      const inset = el.clientHeight - viewport.clientHeight;
      el.style.setProperty("--spatial-top-inset", `${inset}px`);
      scene.setViewport(el.clientWidth, el.clientHeight, inset);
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
  useLayoutEffect(() => engine?.setTheme(resolveSpatialTheme(theme)), [engine, theme]);
  useLayoutEffect(() => engine?.setBooks(books), [engine, books]);
  useEffect(() => {
    engine?.setPrefs(prefs);
    saveSpatialPrefs(prefs);
  }, [engine, prefs]);
  useEffect(() => {
    if (!toast || toast === "contextLost") return;
    const id = window.setTimeout(() => setToast(undefined), 4000);
    return () => window.clearTimeout(id);
  }, [toast]);

  const menu = (book: SpatialBookModel, opener: ShelfMenuOpener) =>
    props.onRequestMenu({ kind: "book", id: book.id, surface: "spatial" }, opener);
  const input = useSpatialInput(engine, books, { ...props, menu });
  if (unsupported) return <div className="spatial-stage spatial-unsupported" role="status">
    <p>{t("spatialShelf.unsupported")}</p>
    <button type="button" className="spatial-primary" onClick={props.onExitSpatial}>{t("spatialShelf.exit")}</button>
  </div>;

  const modern = prefs.style === "foreedge";
  const book = books[index] ?? books[0];
  const metadata = book ? [
    !book.available && t("spatialShelf.unavailable"), book.author, `${book.progress}%`,
    book.bookmarks > 0 && tn("spatialShelf.bookmarks", book.bookmarks, { count: book.bookmarks }),
    book.notes > 0 && tn("spatialShelf.notes", book.notes, { count: book.notes }),
  ].filter(Boolean).join(" · ") : "";
  const favorite = book ? t(book.favorite ? "shelf.card.unfavorite" : "shelf.card.favorite") : "";
  const build = (n: number, highPerf: boolean) => engine?.startSplatBuild(n, highPerf);

  return <div className="spatial-viewport"><div className="spatial-stage" ref={stage}>
    <canvas tabIndex={0} ref={canvas} aria-label={t("shelfMain.view.spatial")} {...input} />
    <div className="spatial-modes">
      <Segmented variant="compact" label={t("spatialShelf.style")} value={prefs.style} onChange={style => update({ style })}
        options={(["zheshan", "foreedge"] as const).map(value => ({ value, label: t(`spatialShelf.${value}`) }))} />
      {modern ? <Segmented variant="compact" label={t("spatialShelf.camera")} value={prefs.fcam} onChange={fcam => update({ fcam })}
        options={(["oblique", "panorama", "front"] as const).map(value => ({ value, label: t(`spatialShelf.${value}`) }))} />
        : <Segmented variant="compact" label={t("spatialShelf.camera")} value={prefs.cam} onChange={cam => update({ cam })}
          options={(["spine", "covers", "aerial"] as const).map(value => ({ value, label: t(`spatialShelf.${value}`) }))} />}
    </div>
    <div className="spatial-tools">
      <div className="spatial-actions spatial-surface">
        <button type="button" aria-label={t("imageViewer.zoomOut")} onClick={() => engine?.zoom(1 / 1.2)}>−</button>
        <button type="button" aria-label={t("imageViewer.zoomIn")} onClick={() => engine?.zoom(1.2)}>+</button>
        <button type="button" onClick={() => engine?.resetCamera()}>{t("spatialShelf.reset")}</button>
        {modern && <SpatialLab prefs={prefs} update={update} build={build} />}
      </div>
      {stats && <div className="spatial-stats spatial-surface">
        {stats.fps} FPS · {t("spatialShelf.telemetry", { books: stats.totalBooks, active: stats.activeSlots, slots: WIN_SLOTS })}
        {modern && ` · ${t("spatialShelf.dots", { count: compactCount(stats.splats) })}`}
      </div>}
      {modern && prefs.splats !== DEFAULT_SPLATS && <button type="button" className="spatial-restore spatial-surface"
        onClick={() => build(DEFAULT_SPLATS, false)}>{t("spatialShelf.restore")}</button>}
    </div>
    {engine && stats && stats.totalRows > 1 && <ShelfRuler engine={engine} stats={stats} />}
    {stats?.building && stats.buildTotal > CONFIRM_SPLATS && <div className="spatial-notice spatial-surface" role="status">
      {t("spatialShelf.building", { percent: Math.floor(stats.buildDone * 100 / stats.buildTotal) })}
      <button type="button" onClick={() => engine?.cancelBuild()}>{t("common.cancel")}</button>
    </div>}
    {toast && <div className="spatial-notice spatial-surface" role="status">{t(`spatialShelf.${toast}`)}</div>}
    {book && <div className="spatial-dock spatial-surface">
      <div className="spatial-caption">
        <h2 title={book.title}>{book.title}</h2>
        <p>{book.folderName && <><span className="spatial-folder">{book.folderName}</span> · </>}{metadata}</p>
      </div>
      {props.canOrganize && <button type="button" title={favorite} aria-label={favorite} aria-pressed={book.favorite}
        onClick={() => props.onToggleFavorite?.(book.entry)}><StarIcon filled={book.favorite} /></button>}
      <button type="button" aria-label={t("shelf.card.more", { title: book.title })} aria-haspopup="menu"
        onPointerDown={e => { pressedWith.current = e.pointerType; }}
        onClick={e => menu(book, buttonMenuOpener(e, pressedWith.current))}>···</button>
      <button type="button" className="spatial-primary" disabled={!book.available} onClick={() => props.onOpen(book.id)}>
        {t(book.progress > 0 ? "shelf.resume.continueReading" : "spatialShelf.start")}
      </button>
    </div>}
    <div className="spatial-hint"><span>{t("spatialShelf.hint")}</span><span>{t("spatialShelf.touchHint")}</span></div>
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
