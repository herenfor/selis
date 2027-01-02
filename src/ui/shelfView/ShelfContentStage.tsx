import { lazy, Suspense, useCallback, useEffect, useLayoutEffect, useMemo, useRef, useState, type CSSProperties, type MutableRefObject, type RefObject } from "react";
import {
  animateShelfLevelTransition,
  classifyShelfLevelTransition,
  useShelfCardFlip,
  type ShelfLevelDescriptor,
  type ShelfLevelNavigationIntent,
} from "../../features/shelf";
import { ShelfVirtualGroupCard } from "../../features/shelf/ShelfVirtualGroupCard";
import type { ShelfDropTarget } from "../../features/shelf/shelfDragController";
import type { ShelfStyleMode } from "../../features/shelf/shelfStylePreference";
import { cloudSyncNative } from "../../platform/cloudSyncNative";
import { getRuntimeCapabilities } from "../../platform/runtimeCapabilities";
import { requestCloudBookDownload } from "../cloudSync/cloudBookDownloadStore";
import { isFavorite, type ShelfScope } from "../libraryOrganization";
import { useUiText } from "../localization/UiLanguageProvider";
import type { ShelfEntry, ShelfVirtualGroup } from "../shelf";
import { folderCardSelectionState, toggleFolderSelection } from "../shelfFolderSelection";
import type { ShelfFolderNode } from "../shelfFolderTree";
import type { ThumbnailProvider } from "../thumbnail";
import { ShelfCard, ShelfFolderCard, type ShelfCardProps } from "./cards";
import { getInitialLetter, ShelfAZRail, ShelfEmptyState } from "./chrome";
import { ShelfFolderTableRow, ShelfTableRow, ShelfTableScroller, type useShelfVirtualizer, type ShelfGridGeometry } from "./geometry";
import { BookLogoIcon, CheckListIcon, CloudDownloadIcon, EditIcon, FolderIcon, PlusIcon, SearchIcon, ShelfIcon, StarIcon, TagIcon } from "./icons";
import type { ShowDialog } from "./ShelfOverlays";
import type { CustomShelves, ShelfViewProps } from "./types";
import type { ShelfData } from "./useShelfDataProjection";
import type { ShelfSelection } from "./useShelfSelection";

const SpatialShelfView = lazy(() => import("../../features/shelf/spatial/SpatialShelfView"));
const EMPTY_BOOKS: ShelfEntry[] = [];
const EMPTY_FOLDERS: ShelfFolderNode[] = [];

interface ContentProps {
  shelf: Pick<ShelfViewProps, "busy" | "entries" | "theme" | "readerTabs" | "returning" | "libraryState" |
    "onRetryLibraryLoad" | "compact" | "importActive" | "onImport" | "onImportIntoFolder" | "externalDropFolderId">;
  data: ShelfData;
  selection: ShelfSelection;
  custom: Pick<CustomShelves, "activeCustomShelf" | "leaveCustomShelf" | "setCustomShelfDialog">;
  provider: ThumbnailProvider;
  shelfStyle: ShelfStyleMode;
  shelfViewRef: RefObject<HTMLDivElement>;
  virtualizer: ReturnType<typeof useShelfVirtualizer>;
  draggedEntry: ShelfEntry | null;
  dropTarget: ShelfDropTarget;
  openMenuKey: string | null;
  requestMenu: NonNullable<ShelfCardProps["onRequestMenu"]>;
  onLongPress: NonNullable<ShelfCardProps["onLongPress"]>;
  onOpen(id: string): void;
  onOpenFolder(id: string): void;
  onToggleFavorite(entry: ShelfEntry): void;
  spatialToolsHost: HTMLDivElement | null;
  blocked: boolean;
  exitSpatial(): void;
  setScope(scope: ShelfScope): void;
  showDialog: ShowDialog;
  importHere(): void;
  cloudTransferRunning: boolean;
  cloudOnlyCount: number;
  openSync(): void;
  spaceKey?: string;
  navIntentRef?: MutableRefObject<ShelfLevelNavigationIntent>;
}

function LetterRail({ data, geometry, shelfViewRef }: Pick<ContentProps, "data" | "shelfViewRef"> & { geometry: ShelfGridGeometry | null }) {
  const { items, gridFolderCount } = data;
  const [toast, setToast] = useState<string | null>(null);
  const timer = useRef<number>();
  useEffect(() => () => window.clearTimeout(timer.current), []);
  const pending = useRef<{ index: number; id?: string } | null>(null);
  const letterIndexMap = useMemo(() => {
    const map = new Map<string, number>();
    items.forEach((item, i) => {
      const letter = getInitialLetter(item.kind === "group" ? item.name : item.entry.title);
      if (!map.has(letter)) map.set(letter, i);
    });
    return map;
  }, [items]);
  const jump = useCallback((index: number) => {
    const el = shelfViewRef.current;
    if (!geometry || !el || index < 0) return;
    const top = geometry.contentTop + Math.floor((index + gridFolderCount) / geometry.columns) * geometry.rowStep;
    if (typeof el.scrollTo === "function") el.scrollTo({ top, behavior: "smooth" });
    else el.scrollTop = top;
  }, [geometry, gridFolderCount, shelfViewRef]);
  useEffect(() => {
    const target = pending.current;
    if (!target || !geometry) return;
    pending.current = null;
    jump(target.id ? items.findIndex(item => item.kind === "book" && item.entry.id === target.id) : target.index);
  }, [geometry, items, jump]);
  return <>
    <ShelfAZRail letterIndexMap={letterIndexMap} onSelectLetter={(letter, index) => {
      setToast(letter);
      window.clearTimeout(timer.current);
      timer.current = window.setTimeout(() => setToast(null), 350);
      if (geometry) return jump(index);
      const item = items[index];
      pending.current = { index, id: item?.kind === "book" ? item.entry.id : undefined };
    }} />
    {toast && <div className="shelf-az-toast" aria-live="polite">{toast}</div>}
  </>;
}

function useLevelScroll(
  shelfViewRef: RefObject<HTMLDivElement>,
  level: ShelfLevelDescriptor,
  navIntentRef: MutableRefObject<ShelfLevelNavigationIntent> | undefined,
  remeasure: () => void,
) {
  const page = useRef<HTMLDivElement>(null);
  const lastLevel = useRef<ShelfLevelDescriptor>(level);
  const offsets = useRef(new Map<string, number>());
  const liveTop = useRef(0);
  useEffect(() => {
    const scroller = shelfViewRef.current;
    if (!scroller) return;
    const onScroll = () => { liveTop.current = scroller.scrollTop; };
    scroller.addEventListener("scroll", onScroll, { passive: true });
    return () => scroller.removeEventListener("scroll", onScroll);
  }, [shelfViewRef]);
  useLayoutEffect(() => {
    const last = lastLevel.current;
    lastLevel.current = level;
    const intent = navIntentRef?.current ?? "auto";
    if (navIntentRef) navIntentRef.current = "auto";
    if (last.levelKey === level.levelKey) return;
    const transition = classifyShelfLevelTransition(last, level, intent);
    const scroller = shelfViewRef.current;
    if (scroller) {
      // Scroll events arrive asynchronously: liveTop still holds the old level's unclamped position.
      if (transition === "back") {
        offsets.current.set(last.levelKey, liveTop.current);
        liveTop.current = offsets.current.get(level.levelKey) ?? 0;
      } else if (transition === "forward") {
        offsets.current.set(last.levelKey, liveTop.current);
        offsets.current.delete(level.levelKey);
        liveTop.current = 0;
      } else {
        if (last.spaceKey !== level.spaceKey) offsets.current.clear();
        else offsets.current.delete(level.levelKey);
        liveTop.current = 0;
      }
      scroller.scrollTop = liveTop.current;
    }
    const el = page.current;
    if (!el) return;
    if (transition !== "forward" && transition !== "back") {
      el.removeAttribute("data-level-nav");
      delete el.dataset.shelfAnimating;
      return;
    }
    const anim = animateShelfLevelTransition(el, transition, remeasure);
    return () => { anim?.cancel(); delete el.dataset.shelfAnimating; };
  }, [level, navIntentRef, remeasure, shelfViewRef]);
  return page;
}

export function ShelfContentStage({ shelf, data, custom, selection, provider, shelfStyle, shelfViewRef, virtualizer, draggedEntry, dropTarget,
  openMenuKey, requestMenu, onLongPress, onOpen, onOpenFolder, onToggleFavorite, spatialToolsHost, blocked, exitSpatial,
  setScope, showDialog, importHere, cloudTransferRunning, cloudOnlyCount, openSync, spaceKey = "", navIntentRef }: ContentProps) {
  const { t } = useUiText();
  const { scope, spatial, viewMode, grouping, visible, items, gridFolderCount, visibleFolders, folderSubtreeBooksMap,
    currentFolder, folderIndex, sort, setSort, query, setQuery, narrowedByFilters, clearShelfFilters, canOrganize, organization } = data;
  const { selectedIds, setSelectedIds, selectedEmptyFolderIds, selectionMode, toggleSelected, toggleFolderSelected } = selection;
  const { activeCustomShelf: saved, setCustomShelfDialog, leaveCustomShelf } = custom;
  const { busy, onRetryLibraryLoad, importActive, readerTabs: tabs } = shelf;
  const activeCustomShelfId = data.activeShelfId ?? saved?.id ?? "";
  const activeGroupKey = grouping.active ? `${grouping.active.groupBy}:${grouping.active.key}` : "";
  const effectiveLevelKey = grouping.levelKey;
  const folderPathIds = useMemo(
    () => data.currentFolderPath.map(node => node.id),
    [data.currentFolderPath],
  );
  const levelDescriptor = useMemo<ShelfLevelDescriptor>(() => ({
    levelKey: effectiveLevelKey,
    spaceKey,
    customShelfId: activeCustomShelfId,
    scopeType: scope.type,
    folderPathIds,
    groupBy: grouping.groupBy,
    activeGroupKey,
  }), [effectiveLevelKey, spaceKey, activeCustomShelfId, scope.type, folderPathIds, grouping.groupBy, activeGroupKey]);
  const list = viewMode === "list";
  // Grid folders share rows with books. In list mode they precede the virtualized rows.
  const { isVirtual, startIndex, endIndex, topPadding, bottomPadding } = virtualizer;
  const renderedFolders = !gridFolderCount ? EMPTY_FOLDERS : isVirtual ? visibleFolders.slice(startIndex, endIndex) : visibleFolders;
  const renderedItems = isVirtual ? items.slice(Math.max(0, startIndex - gridFolderCount), Math.max(0, endIndex - gridFolderCount)) : items;
  const levelPageRef = useLevelScroll(shelfViewRef, levelDescriptor, navIntentRef, virtualizer.remeasure);
  const gridRef = useRef<HTMLDivElement>(null);
  const [ledgeMetrics, setLedgeMetrics] = useState<{ rowStep: number; baseline: number } | null>(null);
  const geomRowStep = virtualizer.gridGeometry?.rowStep ?? 0;
  useLayoutEffect(() => {
    const grid = gridRef.current;
    if (shelfStyle !== "ledge" || !grid || list || spatial) {
      setLedgeMetrics(null);
      return;
    }
    const measure = () => {
      if (
        grid.closest('[data-sidebar-animating="true"]') ||
        levelPageRef.current?.dataset.shelfAnimating === "true"
      ) {
        return;
      }
      const firstCard = grid.querySelector<HTMLElement>(".shelf-card");
      const firstCover = firstCard?.querySelector<HTMLElement>(".shelf-cover-box");
      if (!firstCard || !firstCover) {
        setLedgeMetrics(null);
        return;
      }
      if (firstCard.dataset.shelfFlipActive === "true") return;
      const scroller = shelfViewRef.current;
      const rawZoom = scroller && typeof window.getComputedStyle === "function"
        ? Number.parseFloat(window.getComputedStyle(scroller).zoom)
        : 1;
      const zoom = Number.isFinite(rawZoom) && rawZoom > 0 ? rawZoom : 1;
      const cardRect = firstCard.getBoundingClientRect();
      const coverRect = firstCover.getBoundingClientRect();
      const baseline = Math.round(((coverRect.bottom - cardRect.top) / zoom) * 10) / 10;
      const computed = window.getComputedStyle(grid);
      const gap = Number.parseFloat(computed.rowGap || computed.gap || "") || 0;
      const rowStep = geomRowStep > 0
        ? Math.round(geomRowStep * 10) / 10
        : Math.round((cardRect.height / zoom + gap) * 10) / 10;
      if (baseline > 0 && rowStep > baseline) {
        setLedgeMetrics(prev => (prev && prev.rowStep === rowStep && prev.baseline === baseline ? prev : { rowStep, baseline }));
      }
    };
    measure();
    if (typeof ResizeObserver === "undefined") return;
    const ro = new ResizeObserver(measure);
    ro.observe(grid);
    const firstCard = grid.querySelector<HTMLElement>(".shelf-card");
    if (firstCard) ro.observe(firstCard);
    return () => ro.disconnect();
  }, [shelfStyle, list, spatial, geomRowStep, renderedFolders.length, renderedItems.length, levelPageRef, shelfViewRef]);
  const gridLedgeStyle: CSSProperties | undefined = ledgeMetrics
    ? ({
        "--shelf-ledge-row-step": `${ledgeMetrics.rowStep}px`,
        "--shelf-ledge-baseline": `${ledgeMetrics.baseline}px`,
      } as CSSProperties)
    : undefined;
  const flipEnabled = !spatial && !list && !draggedEntry && !shelf.returning;
  const orderKey = useMemo(() => {
    if (!flipEnabled) return "";
    // Dual-seed FNV-1a digest preserves exact order sensitivity without multi-MB ID string joins at 10k+ books.
    let h1 = 0x811c9dc5;
    let h2 = 0x01000193;
    const feed = (text: string) => {
      for (let i = 0; i < text.length; i++) {
        const code = text.charCodeAt(i);
        h1 = Math.imul(h1 ^ code, 0x01000193);
        h2 = Math.imul(h2 ^ (code + i), 0x85ebca6b);
      }
      h1 = Math.imul(h1 ^ 0x1f, 0x01000193);
      h2 = Math.imul(h2 ^ 0x1f, 0x85ebca6b);
    };
    for (let i = 0; i < visibleFolders.length; i++) feed(visibleFolders[i].id);
    feed("|");
    for (let i = 0; i < visible.length; i++) feed(visible[i].id);
    return `${effectiveLevelKey}|${sort}|${visibleFolders.length}:${visible.length}|${(h1 >>> 0).toString(36)}:${(h2 >>> 0).toString(36)}`;
  }, [flipEnabled, effectiveLevelKey, sort, visibleFolders, visible]);
  useShelfCardFlip(levelPageRef, orderKey, flipEnabled,
    { levelKey: effectiveLevelKey, onSettled: virtualizer.remeasure });

  function renderGroup(group: ShelfVirtualGroup) {
    return <ShelfVirtualGroupCard key={`group:${group.groupBy}:${group.key}`} group={group} list={list} provider={provider}
      selected={selectionMode ? selectedIds : undefined}
      onActivate={() => {
        if (selectionMode) {
          setSelectedIds(ids => toggleFolderSelection(group.books, ids));
          return;
        }
        if (navIntentRef) navIntentRef.current = "drill";
        grouping.open(group);
      }} />;
  }
  function renderFolder({ id, name }: ShelfFolderNode) {
    const books = folderSubtreeBooksMap.get(id) ?? EMPTY_BOOKS;
    const props = { id, name, books, provider, selectionMode, childCount: folderIndex.childrenByParent.get(id)?.length ?? 0,
      onOpen: onOpenFolder, onToggleSelected: toggleFolderSelected };
    const external = shelf.externalDropFolderId === id;
    const state = () => folderCardSelectionState(id, books, selectedIds, selectedEmptyFolderIds, canOrganize);
    return list ? <ShelfFolderTableRow key={id} {...props} selectionState={state()} isDropTarget={external} />
      : <ShelfFolderCard key={id} {...props} selectionState={selectionMode ? state() : undefined}
        isDropTarget={external || (dropTarget?.type === "folder" && dropTarget.id === id)}
        menuOpen={openMenuKey === `folder:${id}`} onRequestMenu={canOrganize ? requestMenu : undefined} />;
  }
  const renderRows = () => renderedItems.map((item, index) => {
    if (item.kind === "group") return renderGroup(item);
    const { entry } = item;
    const id = entry.id;
    const props = { entry, provider, selectionMode, selected: selectedIds.has(id), isFavorite: isFavorite(organization, entry.contentHash ?? id),
      menuOpen: openMenuKey === `${list ? "list" : "grid"}:${id}`, onOpen, onToggleSelected: toggleSelected, onRequestMenu: requestMenu, onLongPress };
    if (list) return <ShelfTableRow key={id} {...props} index={isVirtual ? startIndex + index : index} onToggleFavorite={onToggleFavorite} />;
    const target = dropTarget?.type === "book" && dropTarget.id === id;
    return <ShelfCard key={id} {...props} surface="book" isDragging={draggedEntry?.id === id} isDropTargetBook={target}
      incomingEntry={target ? draggedEntry : null} canSelect canDrag={canOrganize} onToggleFavorite={canOrganize ? onToggleFavorite : undefined} />;
  });

  const library = shelf.libraryState ?? { kind: "ready", refreshError: null };
  const [loadingCloud, setLoadingCloud] = useState(false);
  async function download() {
    setLoadingCloud(true);
    try {
      const books = await cloudSyncNative.cloudBooks();
      if (books.length) requestCloudBookDownload(books.map(book => book.contentHash));
      else openSync();
    } catch {
      openSync();
    } finally {
      setLoadingCloud(false);
    }
  }
  const importDisabled = Boolean(importActive || cloudTransferRunning);
  const emptyLibrary = !shelf.entries.length && (!data.activeFolders.length || scope.type === "all");
  return <>
    {library.kind === "ready" && library.refreshError && <div className="shelf-library-banner" role="alert">
      <span className="shelf-library-banner-text">{t("notice.shelf.refreshFailed", { error: library.refreshError })}</span>
      {onRetryLibraryLoad && <button type="button" className="shelf-selection-cancel" onClick={onRetryLibraryLoad}>{t("shelfMain.library.retry")}</button>}
    </div>}
    {library.kind === "ready" && !shelf.entries.length && !emptyLibrary && cloudOnlyCount > 0 && (
      <div className="shelf-cloud-download-banner" role="status">
        <span className="shelf-cloud-download-banner-text"><CloudDownloadIcon />
          <span>{t("cloudSync.download.bannerText", { count: cloudOnlyCount })}</span>
        </span>
        <button type="button" className="ui-btn is-primary" disabled={importDisabled || loadingCloud} onClick={() => { if (!busy) void download(); }}>
          {t("cloudSync.download.bannerAction")}
        </button>
      </div>
    )}
    {library.kind === "loading" ? (
      <div className="shelf-empty shelf-library-state" role="status" aria-live="polite">
        <div className="shelf-empty-title">{t("shelfMain.library.loading")}</div>
      </div>
    ) : library.kind === "failed" ? (
      <ShelfEmptyState icon={<BookLogoIcon />} title={t("shelfMain.library.failed")} hint={library.error}>
        {onRetryLibraryLoad && <button className="shelf-empty-btn" type="button" onClick={onRetryLibraryLoad}><span>{t("shelfMain.library.retry")}</span></button>}
      </ShelfEmptyState>
    ) : emptyLibrary ? (
      <ShelfEmptyState icon={<BookLogoIcon />} title={t("shelfMain.empty.title")}
        hint={getRuntimeCapabilities().platform === "android" ? t("shelfMain.empty.hint.android") : t("shelfMain.empty.hint.desktop")}>
        <div className="shelf-empty-actions">
          {cloudOnlyCount > 0 && <button className="shelf-empty-btn" type="button" onClick={() => { if (!busy) void download(); }} disabled={importDisabled || loadingCloud}>
            <CloudDownloadIcon /><span>{t("cloudSync.download.emptyShelfAction", { count: cloudOnlyCount })}</span>
          </button>}
          <button className="shelf-empty-btn" onClick={() => { if (!busy) shelf.onImport(); }} disabled={importDisabled}><PlusIcon /><span>{t("shelfMain.empty.import")}</span></button>
        </div>
      </ShelfEmptyState>
    ) : saved && scope.type !== "folder" && !data.source.length && (spatial || !visibleFolders.length) ? (
      <ShelfEmptyState icon={<ShelfIcon />} title={t(saved.kind === "smart" ? "shelfMain.customShelf.emptySmart" : "shelfMain.customShelf.empty")}
        hint={t(saved.kind === "smart" ? "shelfMain.customShelf.rule.empty" : "shelfMain.customShelf.add.hint")}>
        <div className="shelf-empty-actions">
          <button className="shelf-empty-btn" type="button" onClick={() => { if (!busy) setCustomShelfDialog({ mode: "edit", shelfId: saved.id }); }}>
            <EditIcon /><span>{t("shelfMain.customShelf.editAction")}</span>
          </button>
          <button className="shelf-empty-btn" type="button" onClick={() => {
            if (busy) return;
            if (navIntentRef) navIntentRef.current = "lateral";
            leaveCustomShelf();
          }}>
            <BookLogoIcon /><span>{t("shelfMain.customShelf.backToAll")}</span>
          </button>
        </div>
      </ShelfEmptyState>
    ) : scope.type === "favorites" && !data.favoriteBooks.length ? (
      <ShelfEmptyState icon={<StarIcon />} title={t("shelfMain.favorites.empty")} hint={t("shelfMain.favorites.hint")}>
        <button className="shelf-empty-btn" onClick={() => {
          if (busy) return;
          if (navIntentRef) navIntentRef.current = "lateral";
          setScope({ type: "all" });
        }}>
          <BookLogoIcon /><span>{t("shelfMain.favorites.viewAll")}</span>
        </button>
      </ShelfEmptyState>
    ) : scope.type === "folder" && !grouping.books.length && !visibleFolders.length ? (
      <ShelfEmptyState icon={<FolderIcon />} title={t("shelfMain.folder.empty")} hint={t("shelfMain.folder.emptyHint")}>
        <div className="shelf-empty-actions">
          {!saved && currentFolder && shelf.onImportIntoFolder && <button className="shelf-empty-btn" type="button" onClick={() => { if (!busy) importHere(); }} disabled={importDisabled}>
            <PlusIcon /><span>{t("shelfFolder.importHere")}</span>
          </button>}
          {currentFolder && canOrganize && <button className="shelf-empty-btn" type="button"
            onClick={() => { if (!busy) showDialog({ kind: "addBooks", folderId: currentFolder.id }); }}>
            <CheckListIcon /><span>{t("shelfFolder.addBooks.open")}</span>
          </button>}
          <button className="shelf-empty-btn" onClick={() => {
            if (busy) return;
            if (navIntentRef) navIntentRef.current = "drill";
            setScope({ type: "root" });
          }}>
            <BookLogoIcon /><span>{t("shelfMain.folder.back")}</span>
          </button>
        </div>
      </ShelfEmptyState>
    ) : grouping.mode === "tag" && !items.length && data.filteredEntries.length > 0 ? (
      <ShelfEmptyState icon={<TagIcon />} title={t("shelf.tags.empty")} hint={t("shelf.tags.hint")}>
        <button className="shelf-empty-btn" type="button" onClick={() => {
          if (busy) return;
          if (navIntentRef) navIntentRef.current = "lateral";
          grouping.change("folder");
        }}>{t("shelfMain.folder.back")}</button>
      </ShelfEmptyState>
    ) : spatial ? (
      <Suspense fallback={<div className="shelf-empty" role="status">{t("shelfMain.library.loading")}</div>}>
        <SpatialShelfView entries={visible} folderNameByBookId={data.folderNameByBookId} organization={organization}
          provider={provider} theme={shelf.theme} blocked={blocked} canOrganize={canOrganize} onToggleFavorite={onToggleFavorite}
          onOpen={onOpen} onOpenInNewTab={tabs && (id => { if (!tabs.full || tabs.openIds.has(id)) tabs.onOpenInNewTab(id); })}
          onRequestMenu={requestMenu} onExitSpatial={exitSpatial} compact={Boolean(shelf.compact)}
          toolsHost={shelf.compact ? spatialToolsHost : null}
          emptyOverlay={!visible.length ? {
            title: query.trim() ? t("shelfMain.search.none") : (narrowedByFilters || data.statusTab !== "all" ? t("shelfMain.filter.none") : t("shelfMain.empty.title")),
            hint: query.trim() ? t("shelfMain.search.noneHint") : (narrowedByFilters || data.statusTab !== "all" ? t("shelfMain.filter.noneHint") : undefined),
            onClearQuery: query ? () => setQuery("") : undefined,
            onClearFilters: narrowedByFilters ? clearShelfFilters : undefined,
            onResetStatus: !narrowedByFilters && data.statusTab !== "all" ? () => data.setStatusTab("all") : undefined,
          } : undefined} />
      </Suspense>
    ) : !visible.length && !visibleFolders.length ? (
      <ShelfEmptyState icon={<SearchIcon />} title={query.trim() ? t("shelfMain.search.none") : t("shelfMain.filter.none")}
        hint={query.trim() ? t("shelfMain.search.noneHint") : t("shelfMain.filter.noneHint")}>
        {(query || narrowedByFilters) && <div className="shelf-empty-actions">
          {query && <button className="shelf-selection-cancel" type="button" onClick={() => setQuery("")}>{t("shelfMain.search.clearQuery")}</button>}
          {narrowedByFilters && <button className="shelf-selection-cancel" type="button" onClick={clearShelfFilters}>{t("shelfMain.filter.clear")}</button>}
        </div>}
      </ShelfEmptyState>
    ) : list ? (
      <ShelfTableScroller>
        <table className="shelf-table">
          <thead><tr>
            <th style={{ width: 44, textAlign: "center" }}>{selectionMode ? t("shelfMain.table.select") : "#"}</th>
            <th className="shelf-table-cover-col">{t("shelfMain.table.cover")}</th>
            <th className={`sortable${sort === "title" ? " active" : ""}`} onClick={() => setSort("title")} title={t("shelfMain.table.title.tip")}>
              {t("shelfMain.table.title")} {sort === "title" ? "▾" : ""}
            </th>
            <th style={{ width: "16%" }}>{t("shelfMain.table.author")}</th>
            <th className={`sortable${sort === "progress" ? " active" : ""}`} style={{ width: 140 }} onClick={() => setSort("progress")} title={t("shelfMain.table.progress.tip")}>
              {t("shelfMain.table.progress")} {sort === "progress" ? "▾" : ""}
            </th>
            <th style={{ width: 90 }}>{t("shelfMain.table.size")}</th>
            <th className={`sortable${sort === "recent" ? " active" : ""}`} style={{ width: 120 }} onClick={() => setSort("recent")} title={t("shelfMain.table.time.tip")}>
              {t("shelfMain.table.time")} {sort === "recent" ? "▾" : ""}
            </th>
            <th className="shelf-table-action-th">{t("shelfMain.table.actions")}</th>
          </tr></thead>
          <tbody>
            {visibleFolders.map(renderFolder)}
            {/* One cell: colSpan would recreate columns hidden by the narrow layout. */}
            <tr className="shelf-table-book-start" style={{ height: `${topPadding}px` }} aria-hidden="true">
              <td style={{ padding: 0, border: "none" }} />
            </tr>
            {renderRows()}
            {bottomPadding > 0 && <tr style={{ height: `${bottomPadding}px` }} aria-hidden="true">
              <td style={{ padding: 0, border: "none" }} />
            </tr>}
          </tbody>
        </table>
      </ShelfTableScroller>
    ) : (
      <div key="grid" className="shelf-level-page" ref={levelPageRef}>
        <div className="shelf-book-prefix" style={{ paddingTop: topPadding || undefined, paddingBottom: bottomPadding || undefined }}>
          <div ref={gridRef} className="shelf-grid shelf-book-grid" style={gridLedgeStyle}>{renderedFolders.map(renderFolder)}{renderRows()}</div>
        </div>
      </div>
    )}
    {!spatial && sort === "title" && items.length > 5 && <LetterRail data={data} geometry={virtualizer.gridGeometry} shelfViewRef={shelfViewRef} />}
  </>;
}
