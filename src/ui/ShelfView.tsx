import { useCallback, useEffect, useLayoutEffect, useMemo, useRef, useState } from "react";
import { ShelfDragOverlay, useShelfDragController, type ShelfLevelNavigationIntent } from "../features/shelf";
import { ShelfVerticalScrollbar } from "../features/shelf/ShelfVerticalScrollbar";
import {
  readShelfSidebarOpen,
  readShelfStyleMode,
  subscribeShelfStyleMode,
  writeShelfSidebarOpen,
  type ShelfStyleMode,
} from "../features/shelf/shelfStylePreference";
import { SidebarMotionController, captureVisibleBookRects } from "../features/shelf/sidebarMotion";
import { useCustomShelves } from "../features/shelf/useCustomShelves";
import { safeLocalStorage } from "../platform/safeLocalStorage";
import { useAppUpdateDot } from "./appUpdate/appUpdateStore";
import { cloudBookDownloadBusy, useCloudBookDownload } from "./cloudSync/cloudBookDownloadStore";
import { subscribeOpenCloudSyncSettings } from "./cloudSync/cloudBookTransferBus";
import { cloudBookUploadBusy, useCloudBookUpload } from "./cloudSync/cloudBookUploadStore";
import { useCloudSync, useCloudSyncAttention } from "./cloudSync/cloudSyncStore";
import {
  emptyOrganization,
  isFavorite,
  organizationForCustomShelf,
  type ShelfScope,
} from "./libraryOrganization";
import { filterEntriesByCustomShelf } from "../features/shelf/customShelves";
import { shelfFolderIndex, shelfFolderPath } from "./shelfFolderTree";
import { effectiveFolderId } from "./libraryOrganization";
import { ShelfLetterSlip } from "./readingLetter/ShelfLetterSlip";
import type { ShelfEntry } from "./shelf";
import { ShelfBodySearchPage } from "./ShelfBodySearch";
import { isShelfCardActionTarget } from "./shelfCardEventScope";
import { EMPTY_SHELF_FILTERS, ShelfFilterPanel, ShelfFilterSummary, type ShelfFilterPanelProps } from "./ShelfFilterPanel";
import { ShelfGestureTail, type ShelfLongPress, type ShelfPressPoint } from "./shelfPress";
import { ShelfSettingsPage, type ShelfSettingsPageProps, type ShelfSettingsSection } from "./ShelfSettingsPage";
import { ShelfTabPickBar } from "./shelfView/chrome";
import { useShelfVirtualizer } from "./shelfView/geometry";
import { onShelfPreferencesRestored, readShelfDensity, writeShelfDensity } from "./shelfView/preferences";
import { ShelfBatchDock } from "./shelfView/ShelfBatchDock";
import { ShelfContentStage } from "./shelfView/ShelfContentStage";
import { ShelfNavAndPathRail, type RailMenu } from "./shelfView/ShelfNavAndPathRail";
import { ShelfOverlays, type ShelfDialog } from "./shelfView/ShelfOverlays";
import { ShelfResumeStage } from "./shelfView/ShelfResumeStage";
import { ShelfSidebar, type CustomShelfSubfolderItem, type CustomShelfSubfoldersProps } from "./shelfView/ShelfSidebar";
import { ShelfTopHeader } from "./shelfView/ShelfTopHeader";
import { parseStoredShelfViewMode, type ShelfDensity, type ShelfStatusTab, type ShelfViewMode, type ShelfViewProps as BaseShelfViewProps } from "./shelfView/types";
import { useShelfActionMenu } from "./shelfView/useShelfActionMenu";
import { useShelfDataProjection } from "./shelfView/useShelfDataProjection";
import { useShelfSelection } from "./shelfView/useShelfSelection";
import { ShelfWarmupPortals, useShelfWarmup } from "./shelfView/useShelfWarmup";
import { legacyThumbnailProvider } from "./thumbnail";
import { useDismissLayer } from "./useDismissLayer";
import "./shelfZen.css";
import "./shelfDrag.css";
import "../features/book-review/bookReview.css";

export type { ShelfScope };
export type ShelfViewProps = BaseShelfViewProps & {
  /** Stable active shelf space token ("library" or private session token) for in-place space transitions. */
  spaceToken?: string | null;
};
export { createShelfSessionMemory, type ShelfBodySearchProps, type ShelfDensity, type ShelfSearchMode,
  type ShelfSessionMemory, type ShelfStatusTab, type ShelfViewMode } from "./shelfView/types";
export type { ShelfMenuOpener, ShelfMenuTarget } from "./shelfView/menuTarget";
export type { ShelfSwitchProps } from "./shelfView/chrome";
export { measureShelfGridGeometry, measureShelfListGeometry, ShelfTableScroller } from "./shelfView/geometry";

const NARROW_SIDEBAR_QUERY = "(max-width: 959px)";

function readNarrowSidebarViewport(): boolean {
  if (typeof window === "undefined") return false;
  const mql = typeof window.matchMedia === "function" ? window.matchMedia(NARROW_SIDEBAR_QUERY) : null;
  if (mql && mql.matches) return true;
  const width = window.innerWidth;
  return Number.isFinite(width) && width > 0 && width < 960;
}

export function ShelfView(props: ShelfViewProps) {
  const { entries, sessionMemory, onScopeChange, onApplyOrganization, onExportBooks, onOpen,
    onImportContextChange, onSearchModeChange, readerTabs, busy } = props;
  const shellRef = useRef<HTMLDivElement>(null);
  const mainColumnRef = useRef<HTMLDivElement>(null);
  const shelfViewRef = useRef<HTMLDivElement>(null);
  const sidebarRef = useRef<HTMLElement>(null);
  const scrimRef = useRef<HTMLDivElement>(null);
  const sidebarToggleRef = useRef<HTMLButtonElement>(null);
  const provider = props.thumbnailProvider ?? legacyThumbnailProvider;
  const compact = !!props.compact;
  const [coarsePointer] = useState(() => window.matchMedia?.("(pointer: coarse)")?.matches === true);
  const [initialShelfInput] = useState(() => window.matchMedia?.("(hover: none)")?.matches ? "touch" : undefined);
  const [shelfStyle, setShelfStyle] = useState<ShelfStyleMode>(readShelfStyleMode);
  useEffect(() => subscribeShelfStyleMode(setShelfStyle), []);

  const [narrowViewport, setNarrowViewport] = useState<boolean>(readNarrowSidebarViewport);
  useEffect(() => {
    if (typeof window === "undefined") return;
    const sync = () => setNarrowViewport(readNarrowSidebarViewport());
    sync();
    const mql = typeof window.matchMedia === "function" ? window.matchMedia(NARROW_SIDEBAR_QUERY) : null;
    mql?.addEventListener?.("change", sync);
    window.addEventListener("resize", sync, { passive: true });
    return () => {
      mql?.removeEventListener?.("change", sync);
      window.removeEventListener("resize", sync);
    };
  }, []);

  const isDrawer = !compact && narrowViewport;
  const [sidebarOpen, setSidebarOpen] = useState<boolean>(() => (
    compact || readNarrowSidebarViewport() ? false : readShelfSidebarOpen()
  ));
  const sidebarOpenRef = useRef(sidebarOpen);
  sidebarOpenRef.current = sidebarOpen;
  const prevDrawerRef = useRef(isDrawer);
  useEffect(() => {
    if (compact) {
      prevDrawerRef.current = false;
      setSidebarOpen(false);
      return;
    }
    if (prevDrawerRef.current === isDrawer) return;
    prevDrawerRef.current = isDrawer;
    setSidebarOpen(isDrawer ? false : readShelfSidebarOpen());
  }, [compact, isDrawer]);

  const [sidebarMotion] = useState(() => new SidebarMotionController());
  const pendingSidebarAnimRef = useRef<{ opening: boolean; prevRects: Map<string, DOMRect> } | null>(null);
  const setSidebarOpenAnimated = useCallback((next: boolean) => {
    if (compact || sidebarOpenRef.current === next) return;
    const prevRects = !isDrawer ? captureVisibleBookRects(shelfViewRef.current) : new Map<string, DOMRect>();
    pendingSidebarAnimRef.current = { opening: next, prevRects };
    if (!isDrawer) writeShelfSidebarOpen(next);
    setSidebarOpen(next);
  }, [compact, isDrawer]);
  const toggleSidebar = useCallback(() => {
    setSidebarOpenAnimated(!sidebarOpenRef.current);
  }, [setSidebarOpenAnimated]);
  const closeDrawer = useCallback(() => {
    setSidebarOpenAnimated(false);
  }, [setSidebarOpenAnimated]);

  useEffect(() => {
    sidebarMotion.revive();
    return () => sidebarMotion.dispose();
  }, [sidebarMotion]);

  const organization = useMemo(() => props.organization ?? emptyOrganization(), [props.organization]);
  const [internalScope, setInternalScope] = useState<ShelfScope>(props.scope ?? { type: "root" });
  const scope = props.scope ?? internalScope;
  const [railMenu, setRailMenu] = useState<RailMenu>(null);
  const [dialog, setDialog] = useState<ShelfDialog | null>(null);
  const [statusTab, setStatusTab] = useState<ShelfStatusTab>(() => sessionMemory?.statusTab ?? "all");
  const [density, setDensityState] = useState(readShelfDensity);
  const [viewMode, setViewMode] = useState(parseStoredShelfViewMode);
  const [selectionMode, setSelectionMode] = useState(false);
  const [filterOpen, setFilterOpen] = useState(false);
  const [bodySearchOpen, setBodySearchOpen] = useState(false);
  const [spatialToolsHost, setSpatialToolsHost] = useState<HTMLDivElement | null>(null);
  const spatial = viewMode === "spatial" && !selectionMode;
  const isPrivateSpace = props.shelfSwitch?.active === "private" || props.libraryServices === false;
  const spaceKey = props.spaceToken ?? (isPrivateSpace ? "private" : "library");
  const navIntentRef = useRef<ShelfLevelNavigationIntent>("auto");
  const clearSelectionRef = useRef(() => {});
  const setScopeRef = useRef<(next: ShelfScope) => void>(() => {});
  const custom = useCustomShelves({
    entries, organization, isPrivateSpace, onApplyOrganization,
    migrationReady: (props.organizationSettled ?? true) && (!props.libraryState || props.libraryState.kind === "ready"),
    onEnterShelf: () => {
      navIntentRef.current = "lateral";
      setRailMenu(null);
      setStatusTab("all");
      setScopeRef.current({ type: "root" });
      clearSelectionRef.current();
    },
  });
  const data = useShelfDataProjection({ entries, organization, scope, activeCustomShelfId: custom.activeCustomShelfId,
    customShelfBooks: custom.customShelfBooks, isPrivateSpace, spaceKey,
    viewMode, spatial, canOrganize: Boolean(onApplyOrganization), filterOpen, sessionMemory, statusTab, setStatusTab });
  const { entriesById, currentFolder, grouping, setFolderSort, filters, filterFacets, setFilters } = data;
  // Restore and measure in the scroller's owner: child layout effects run before this ref attaches.
  const virtualizer = useShelfVirtualizer(shelfViewRef, spatial ? 0 : data.gridFolderCount + data.items.length,
    viewMode === "list" ? "list" : "grid", density, viewMode === "list" ? data.visibleFolders.length : 0, 40,
    `${shelfStyle}|${grouping.levelKey}|${grouping.mode}|${statusTab}|${data.deferredQuery}`);
  const { remeasure: remeasureVirtualizer, syncForColumnChange, gridGeometry: virtualGridGeometry } = virtualizer;
  useLayoutEffect(() => {
    const pending = pendingSidebarAnimRef.current;
    if (!pending || compact) return;
    const targets = {
      sidebar: sidebarRef.current,
      main: mainColumnRef.current ?? shelfViewRef.current,
      toggleBtn: sidebarToggleRef.current,
      scrim: scrimRef.current,
      scrollContainer: shelfViewRef.current,
      isDrawer,
      onSettled: remeasureVirtualizer,
    };
    // 深滚状态下若列数因侧栏切换发生变动，先采样并解除上一段动效门控与临时样式，
    // 再在绘制与起播 FLIP 前同步锚定虚拟窗口与 scrollTop，避免快速折返或落定后卡片跳槽。
    if (virtualGridGeometry && !isDrawer) {
      sidebarMotion.prepareInterruptForLayout(pending.opening, targets);
      if (syncForColumnChange()) return;
    }
    pendingSidebarAnimRef.current = null;
    sidebarMotion.animateToggle(pending.opening, targets, pending.prevRects);
  }, [sidebarOpen, isDrawer, compact, sidebarMotion, remeasureVirtualizer, syncForColumnChange, virtualGridGeometry]);
  const selection = useShelfSelection(data, selectionMode, setSelectionMode);
  const { clearSelection, enterSelection } = selection;
  clearSelectionRef.current = clearSelection;
  const { importRestoredCustomShelves } = custom;
  useEffect(() => onShelfPreferencesRestored(({ shelfDensity, folderSort, customShelves }) => {
    setDensityState(shelfDensity);
    setFolderSort(folderSort);
    if (Array.isArray(customShelves)) void importRestoredCustomShelves(customShelves).catch(() => undefined);
  }), [importRestoredCustomShelves, setFolderSort]);
  function setDensity(next: ShelfDensity) {
    setDensityState(next);
    writeShelfDensity(next);
  }
  function changeView(mode: ShelfViewMode) {
    setViewMode(mode);
    safeLocalStorage.setItem("epub_shelf_view_mode", mode);
  }
  const scopeRef = useRef(scope);
  scopeRef.current = scope;
  const setScope = useCallback((next: ShelfScope) => {
    if (onScopeChange) onScopeChange(next);
    else setInternalScope(next);
    clearSelection();
    setRailMenu(null);
  }, [onScopeChange, clearSelection]);
  setScopeRef.current = setScope;
  const setSidebarScope = useCallback((next: ShelfScope) => {
    const current = scopeRef.current;
    const sameScope = current.type === next.type
      && (next.type !== "folder" || (current.type === "folder" && current.folderId === next.folderId));
    if (!sameScope || activeCustomShelfIdRef.current || groupingActiveRef.current) {
      navIntentRef.current = "lateral";
    }
    setScope(next);
  }, [setScope]);
  const handleOpenFolder = useCallback((folderId: string) => {
    navIntentRef.current = "drill";
    setScope({ type: "folder", folderId });
  }, [setScope]);
  const handleNavIntent = useCallback((intent: ShelfLevelNavigationIntent) => {
    navIntentRef.current = intent;
  }, []);
  const { expandedFolders, setFolderTreeOpen, canOrganize } = data;
  const { customShelves, activeCustomShelfId, enterCustomShelf } = custom;
  const activeCustomScopeFolderId = activeCustomShelfId && scope.type === "folder" ? scope.folderId : null;
  const activeCustomSubfolderId = activeCustomShelfId && scope.type === "folder"
    ? (currentFolder?.id ?? scope.folderId)
    : null;
  const customSubfolderRowsByShelfId = useMemo(() => {
    if (isPrivateSpace || !customShelves.length) return undefined;
    const rowsByShelfId = new Map<string, CustomShelfSubfolderItem[]>();
    for (const shelf of customShelves) {
      const shelfOrg = organizationForCustomShelf(organization, shelf.id);
      const idx = shelfFolderIndex(shelfOrg);
      if (idx.byId.size === 0) continue;
      const shelfBooks = filterEntriesByCustomShelf(entries, shelf, organization);
      const ownCount = new Map<string, number>();
      for (const entry of shelfBooks) {
        const fid = effectiveFolderId(shelfOrg, entry.contentHash ?? entry.id);
        if (fid) ownCount.set(fid, (ownCount.get(fid) ?? 0) + 1);
      }
      const subtreeCount = new Map<string, number>();
      const countSubtree = (id: string): number => {
        const cached = subtreeCount.get(id);
        if (cached !== undefined) return cached;
        let total = ownCount.get(id) ?? 0;
        for (const child of idx.childrenByParent.get(id) ?? []) total += countSubtree(child.id);
        subtreeCount.set(id, total);
        return total;
      };
      for (const root of idx.childrenByParent.get(null) ?? []) countSubtree(root.id);
      const activePath = activeCustomShelfId === shelf.id && activeCustomScopeFolderId
        ? new Set(shelfFolderPath(shelfOrg, activeCustomScopeFolderId).map(n => n.id))
        : new Set<string>();
      const rows: CustomShelfSubfolderItem[] = [];
      const walk = (parentId: string | null, depth: number) => {
        for (const node of idx.childrenByParent.get(parentId) ?? []) {
          const hasChildren = Boolean(idx.childrenByParent.get(node.id)?.length);
          const expanded = expandedFolders[node.id] ?? activePath.has(node.id);
          rows.push({
            id: node.id,
            name: node.name,
            depth,
            count: subtreeCount.get(node.id) ?? 0,
            hasChildren,
            expanded,
          });
          if (hasChildren && expanded) walk(node.id, depth + 1);
        }
      };
      walk(null, 0);
      if (rows.length > 0) rowsByShelfId.set(shelf.id, rows);
    }
    return rowsByShelfId;
  }, [isPrivateSpace, customShelves, organization, entries, activeCustomShelfId, activeCustomScopeFolderId, expandedFolders]);
  const activeCustomShelfIdRef = useRef(activeCustomShelfId);
  activeCustomShelfIdRef.current = activeCustomShelfId;
  const groupingActiveRef = useRef(grouping.active);
  groupingActiveRef.current = grouping.active;
  const groupingBackRef = useRef(grouping.back);
  groupingBackRef.current = grouping.back;
  const handleSelectCustomSubfolder = useCallback((shelfId: string, subfolderId: string) => {
    navIntentRef.current = "lateral";
    if (activeCustomShelfIdRef.current !== shelfId) enterCustomShelf(shelfId);
    if (groupingActiveRef.current) groupingBackRef.current();
    setScope({ type: "folder", folderId: subfolderId });
  }, [enterCustomShelf, setScope]);
  const handleToggleCustomSubfolder = useCallback((_shelfId: string, subfolderId: string, expanded: boolean) => {
    setFolderTreeOpen(subfolderId, expanded);
  }, [setFolderTreeOpen]);
  const handleCreateCustomSubfolder = useCallback((shelfId: string) => {
    setDialog({ kind: "create", parentId: null, shelfId });
  }, []);
  const customShelfSubfolders = useMemo<CustomShelfSubfoldersProps | undefined>(() => {
    if (!customSubfolderRowsByShelfId) return undefined;
    return {
      rowsByShelfId: customSubfolderRowsByShelfId,
      activeSubfolderId: activeCustomSubfolderId,
      onSelectSubfolder: handleSelectCustomSubfolder,
      onToggleSubfolder: handleToggleCustomSubfolder,
      onCreateSubfolder: canOrganize ? handleCreateCustomSubfolder : undefined,
    };
  }, [
    customSubfolderRowsByShelfId,
    activeCustomSubfolderId,
    handleSelectCustomSubfolder,
    handleToggleCustomSubfolder,
    canOrganize,
    handleCreateCustomSubfolder,
  ]);
  useEffect(() => {
    if (scope.type === "folder" && !currentFolder) {
      navIntentRef.current = "lateral";
      setScope({ type: "root" });
    }
  }, [scope, currentFolder, setScope]);
  useDismissLayer(scope.type === "folder", () => {
    navIntentRef.current = "drill";
    if (currentFolder?.parentId) handleOpenFolder(currentFolder.parentId);
    else setScope({ type: "root" });
  }, "workspace");
  useDismissLayer(Boolean(grouping.active), () => {
    navIntentRef.current = "drill";
    grouping.back();
  }, "workspace");
  useDismissLayer(selectionMode, selection.exitSelection, "workspace");

  const folderId = currentFolder?.id;
  const importFolder = custom.activeCustomShelfId ? undefined : currentFolder;
  const importFolderId = importFolder?.id;
  const importFolderName = importFolder?.name;
  useEffect(() => {
    if (!onImportContextChange) return;
    onImportContextChange(importFolderId !== undefined && importFolderName !== undefined ? { folderId: importFolderId, name: importFolderName } : null);
    return () => onImportContextChange(null);
  }, [importFolderId, importFolderName, onImportContextChange]);
  function importHere() {
    if (importFolder && props.onImportIntoFolder) props.onImportIntoFolder({ folderId: importFolder.id, name: importFolder.name });
    else props.onImport();
  }
  const actionMenuBookExportDisabled = Boolean(busy || props.saveFileActive || props.lanTransferActive);
  const railBookExportDisabled = Boolean(props.saveFileActive || props.lanTransferActive);
  const exportFolder = onExportBooks && ((id: string) => {
    const books = data.folderSubtreeBooksMap.get(id);
    if (books?.length) onExportBooks(books);
  });
  const applyFavorite = useCallback(async (targets: ShelfEntry[], value: boolean) => {
    if (!targets.length || !onApplyOrganization) return false;
    try {
      await onApplyOrganization({ type: "setFavorite", contentHashes: targets.map(e => e.contentHash ?? e.id), value });
      return true;
    } catch {
      return false; // App reports the error; keep the selection for a retry.
    }
  }, [onApplyOrganization]);
  const toggleFavorite = useCallback((entry: ShelfEntry) => {
    void applyFavorite([entry], !isFavorite(organization, entry.contentHash ?? entry.id));
  }, [applyFavorite, organization]);

  const cloud = useCloudSync();
  const appUpdateDot = useAppUpdateDot();
  const syncAttention = useCloudSyncAttention();
  const settingsAttention = appUpdateDot || syncAttention;
  const upload = useCloudBookUpload();
  const download = useCloudBookDownload();
  const cloudPanelOpen = props.cloudUpload && ((upload.panel.kind !== "closed" && !upload.collapsed)
    || (download.panel.kind !== "closed" && !download.collapsed));
  const cloudTransferRunning = cloudBookUploadBusy(upload) || cloudBookDownloadBusy(download);
  const connected = Boolean(props.cloudUpload && cloud.status?.connection);
  const entriesRef = useRef(entries);
  entriesRef.current = entries;
  const entriesByIdRef = useRef(entriesById);
  entriesByIdRef.current = entriesById;
  const handleOpenBook = useCallback((id: string) => {
    if (connected && !cloudTransferRunning && entriesByIdRef.current.get(id)?.available === false) {
      setDialog({ kind: "missing", id });
    } else onOpen(id);
  }, [connected, cloudTransferRunning, onOpen]);
  const actions = useShelfActionMenu({ shelf: props, data, custom, shelfViewRef, coarsePointer, cloudTransferRunning,
    isPrivateSpace, selectionMode, provider, showDialog: setDialog, handleOpenBook, handleOpenFolder,
    enterSelection, applyFavorite, exportFolder, bookExportDisabled: actionMenuBookExportDisabled });

  // Suppress only the synthetic click belonging to the drag or long press.
  const [gestureTail] = useState(() => new ShelfGestureTail());
  const dragJustEnded = useRef(false);
  const markDragEnded = useCallback(() => {
    dragJustEnded.current = true;
    window.setTimeout(() => { dragJustEnded.current = false; }, 0);
  }, []);
  const requestMerge = useCallback((mergeIds: string[], parentId: string | null) => {
    setDialog({ kind: "create", mergeIds, parentId, shelfId: custom.activeCustomShelfId ?? null });
  }, [custom.activeCustomShelfId]);
  const { draggedEntry, draggedEntryRef, dropTarget, ghostRef, handleDragStart } = useShelfDragController({
    shelfViewRef, organization: data.effectiveOrganization, shelfId: custom.activeCustomShelfId,
    currentFolderId: folderId ?? null, mergeBlocked: data.currentFolderLevelFive,
    entriesRef, entriesByIdRef, touchDragPossible: data.canOrganize, markDragEnded, onApplyOrganization, onRequestMergeCreate: requestMerge,
  });
  const handleBookLongPress = useCallback((entry: ShelfEntry, kind: ShelfLongPress, point: ShelfPressPoint) => {
    gestureTail.arm({ released: point.released });
    if (kind === "select") enterSelection(entry.id);
    else if (kind === "drag") handleDragStart(entry, point);
  }, [gestureTail, handleDragStart, enterSelection]);
  useEffect(() => {
    const down = () => gestureTail.pointerDown();
    const up = () => gestureTail.pointerUp();
    const click = (e: MouseEvent) => {
      if (!gestureTail.takeClick(e.detail)) {
        if (!draggedEntryRef.current && !dragJustEnded.current) return;
        const target = e.target as HTMLElement | null;
        if (target?.closest?.(".shelf-confirm-backdrop, .shelf-confirm, dialog, [role='dialog'], .shelf-menu-portal-host, .shelf-card-actions-wrap")) return;
      }
      e.preventDefault();
      e.stopPropagation();
      e.stopImmediatePropagation();
    };
    document.addEventListener("pointerdown", down, true);
    document.addEventListener("pointerup", up, true);
    document.addEventListener("pointercancel", up, true);
    document.addEventListener("click", click, true);
    return () => {
      document.removeEventListener("pointerdown", down, true);
      document.removeEventListener("pointerup", up, true);
      document.removeEventListener("pointercancel", up, true);
      document.removeEventListener("click", click, true);
    };
  }, [gestureTail, draggedEntryRef]);

  const menuButtonRef = useRef<HTMLButtonElement>(null);
  const filterButtonRef = useRef<HTMLButtonElement>(null);
  const [settingsOpen, setSettingsOpen] = useState(false);
  const [settingsSection, setSettingsSection] = useState<ShelfSettingsSection>();
  const [sponsors, setSponsors] = useState<ShelfViewProps["settingsOpenRequest"]>(null);
  const openSettings = useCallback((section?: ShelfSettingsSection) => {
    setBodySearchOpen(false);
    setFilterOpen(false);
    setRailMenu(null);
    setSettingsSection(section);
    setSettingsOpen(true);
  }, []);
  const closeSettings = useCallback(() => {
    setSettingsOpen(false);
    setSponsors(null);
    menuButtonRef.current?.focus();
  }, []);
  useEffect(() => subscribeOpenCloudSyncSettings(() => openSettings("sync")), [openSettings]);
  const { settingsOpenRequest, onSettingsOpenRequestHandled } = props;
  useEffect(() => {
    if (!settingsOpenRequest) return;
    setSponsors(settingsOpenRequest);
    openSettings(settingsOpenRequest.section);
    onSettingsOpenRequestHandled?.();
  }, [settingsOpenRequest, onSettingsOpenRequestHandled, openSettings]);
  const bodySearch = onSearchModeChange ? props.bodySearch : undefined;
  const leaveBodySearch = useCallback(() => {
    setBodySearchOpen(false);
    if (compact) onSearchModeChange?.("metadata");
  }, [compact, onSearchModeChange]);
  useDismissLayer(bodySearchOpen, leaveBodySearch, "panel");
  const localBookHashes = useMemo(() => props.cloudUpload
    ? entries.filter(e => e.available !== false).map(e => e.contentHash ?? e.id) : undefined, [props.cloudUpload, entries]);
  const settings: ShelfSettingsPageProps = {
    ...props,
    open: settingsOpen, onClose: closeSettings, presentation: compact ? "page" : props.touchUi ? "split" : "dialog",
    initialSection: settingsSection, initialSponsorsOpen: sponsors?.sponsorsOpen === true, sponsorsOpenRequestNonce: sponsors?.nonce,
    busy: Boolean(busy || props.settingsBackup?.busy), bookCount: entries.length, localBookHashes,
    importArchiveDisabled: props.importActive,
    onOpenLanTransfer: props.onOpenLanTransfer ? () => props.onOpenLanTransfer?.() : undefined,
    onExportArchive: () => props.onExportArchive?.(),
    onExportSettingsBackup: props.settingsBackup?.onExportSettingsBackup,
    onImportSettingsBackup: props.settingsBackup?.onImportSettingsBackup,
    libraryServices: props.libraryServices !== false, bodySearch,
    onExportAllBooks: onExportBooks ? () => onExportBooks() : undefined,
    onOpenDiagnostics: props.onOpenDiagnostics ? () => { closeSettings(); props.onOpenDiagnostics?.(); } : undefined,
  };
  const filter: ShelfFilterPanelProps = {
    open: filterOpen, presentation: compact ? "sheet" : "popover", anchor: filterButtonRef.current, spaceKey,
    filters, facets: filterFacets, matchingCount: data.visible.length, groupBy: grouping.groupBy,
    onGroupByChange: mode => {
      navIntentRef.current = "lateral";
      if (mode !== "folder" && scope.type !== "root") setScope({ type: "root" });
      grouping.change(mode);
    },
    onFiltersChange: setFilters, onClose: () => { setFilterOpen(false); filterButtonRef.current?.focus(); },
    sort: data.sort, onSortChange: data.setSort, viewMode, onViewModeChange: changeView, density, onDensityChange: setDensity,
  };
  // 切换书架空间（我的藏书 ↔ 隐私空间 / 锁定）时保留外壳常驻挂载，仅原地重置瞬态交互状态与滚动位置。
  const prevSpaceKeyRef = useRef(spaceKey);
  const spaceResetDepsRef = useRef({
    setQuery: data.setQuery,
    setFilters,
    groupingBack: grouping.back,
    leaveCustomShelf: custom.leaveCustomShelf,
    setCustomShelfDialog: custom.setCustomShelfDialog,
    clearSelection,
    closeActionMenu: actions.closeMenu,
    remeasure: remeasureVirtualizer,
    hasControlledScope: props.scope !== undefined,
  });
  spaceResetDepsRef.current = {
    setQuery: data.setQuery,
    setFilters,
    groupingBack: grouping.back,
    leaveCustomShelf: custom.leaveCustomShelf,
    setCustomShelfDialog: custom.setCustomShelfDialog,
    clearSelection,
    closeActionMenu: actions.closeMenu,
    remeasure: remeasureVirtualizer,
    hasControlledScope: props.scope !== undefined,
  };
  useLayoutEffect(() => {
    if (prevSpaceKeyRef.current === spaceKey) return;
    prevSpaceKeyRef.current = spaceKey;
    const deps = spaceResetDepsRef.current;
    navIntentRef.current = "lateral";
    setSelectionMode(false);
    deps.clearSelection();
    deps.closeActionMenu({ immediate: true, restoreFocus: false });
    deps.setQuery("");
    deps.setFilters(EMPTY_SHELF_FILTERS);
    setStatusTab("all");
    deps.groupingBack();
    deps.leaveCustomShelf();
    deps.setCustomShelfDialog(null);
    if (!deps.hasControlledScope) setInternalScope({ type: "root" });
    setRailMenu(null);
    setDialog(null);
    setFilterOpen(false);
    setBodySearchOpen(false);
    setSettingsOpen(false);
    setSettingsSection(undefined);
    setSponsors(null);
    if (shelfViewRef.current) shelfViewRef.current.scrollTop = 0;
    deps.remeasure();
  }, [spaceKey]);
  const blocked = Boolean(busy || props.returning);
  const interactionBusy = Boolean(blocked || settingsOpen || actions.open || filterOpen || bodySearchOpen || draggedEntry
    || railMenu || cloudPanelOpen || dialog || custom.customShelfDialog);
  const warmup = useShelfWarmup(shelfViewRef, interactionBusy, blocked, settingsOpen, Boolean(props.touchUi || coarsePointer), entries);

  const showSidebar = !compact && !spatial;
  useEffect(() => {
    if (!showSidebar || !warmup.ready || sidebarMotion.isWarmed) return;
    const schedule = () => {
      if (sidebarMotion.isWarmed) return;
      warmup.shelfIdleGate.scheduleWhenIdle(
        "shelf-sidebar-warmup",
        () => {
          if (sidebarMotion.isWarmed) return;
          sidebarMotion.warmup(
            sidebarRef.current,
            mainColumnRef.current ?? shelfViewRef.current,
            scrimRef.current,
          );
        },
        { delayMs: 280, busyRetryMs: 160, preferIdleCallback: true },
      );
    };
    const unsubscribeYield = warmup.shelfIdleGate.subscribeYield(() => {
      if (sidebarMotion.isWarmed) return;
      if (sidebarMotion.cancelWarmup()) {
        schedule();
      }
    });
    schedule();
    return () => {
      unsubscribeYield();
      warmup.shelfIdleGate.cancel("shelf-sidebar-warmup");
      sidebarMotion.cancelWarmup();
    };
  }, [showSidebar, warmup.ready, warmup.shelfIdleGate, sidebarMotion]);

  const isDrawerRef = useRef(isDrawer);
  isDrawerRef.current = isDrawer;
  const showSidebarRef = useRef(showSidebar);
  showSidebarRef.current = showSidebar;
  const interactionBusyRef = useRef(interactionBusy);
  interactionBusyRef.current = interactionBusy;
  useEffect(() => {
    const host = shellRef.current;
    if (compact || !host) return;
    return sidebarMotion.attachEdgeSwipe(host, {
      enabled: () => showSidebarRef.current && isDrawerRef.current && !interactionBusyRef.current,
      isOpen: () => sidebarOpenRef.current,
      getSidebar: () => sidebarRef.current,
      getScrim: () => scrimRef.current,
      onSetOpen: next => {
        setSidebarOpenAnimated(next);
      },
    });
  }, [compact, sidebarMotion, setSidebarOpenAnimated]);

  const toggleFilter = useCallback(() => {
    setBodySearchOpen(false);
    setFilterOpen(open => !open);
  }, []);

  function noteShelfInput(pointerType: string) {
    const view = shelfViewRef.current;
    const input = pointerType === "touch" ? "touch" : "pointer";
    if (view && view.dataset.input !== input) view.dataset.input = input;
  }
  // null leaves the click alone; "" swallows it when the tab limit is reached.
  function newTabTarget(target: EventTarget | null) {
    if (!readerTabs || selectionMode || busy || !(target instanceof Element)) return null;
    const card = target.closest<HTMLElement>('[data-shelf-target="book"][data-book-id]');
    const id = card?.dataset.bookId;
    if (!card || !id || isShelfCardActionTarget(target, card)) return null;
    return readerTabs.full && !readerTabs.openIds.has(id) ? "" : id;
  }
  const tabPick = readerTabs?.pick;
  const shellClasses = [
    "shelf-shell",
    compact ? "is-compact" : showSidebar ? "has-sidebar" : "is-spatial",
    showSidebar && sidebarOpen && !isDrawer ? "is-sidebar-open" : "",
    showSidebar && isDrawer ? "is-sidebar-drawer" : "",
    busy ? "is-busy" : "",
  ].filter(Boolean).join(" ");

  return (
    <div ref={shellRef} className={shellClasses}>
      {showSidebar && (
        <ShelfSidebar
          open={sidebarOpen}
          drawer={isDrawer}
          sidebarRef={sidebarRef}
          scrimRef={scrimRef}
          onCloseDrawer={closeDrawer}
          data={data}
          custom={custom}
          shelfSwitch={props.shelfSwitch}
          libraryCount={isPrivateSpace ? undefined : entries.length}
          isPrivateSpace={isPrivateSpace}
          busy={busy}
          dragging={!!draggedEntry}
          dropTarget={dropTarget}
          setScope={setSidebarScope}
          showDialog={setDialog}
          openSettings={() => openSettings()}
          settingsAttention={settingsAttention}
          customShelfSubfolders={customShelfSubfolders}
        />
      )}
      <div ref={mainColumnRef} className="shelf-main-column">
        <ShelfTopHeader
          shelf={props}
          data={data}
          selection={selection}
          custom={custom}
          isPrivateSpace={isPrivateSpace}
          spaceKey={spaceKey}
          coarsePointer={coarsePointer}
          cloudTransferRunning={cloudTransferRunning}
          menuButtonRef={menuButtonRef}
          sidebarToggleRef={sidebarToggleRef}
          sidebarAvailable={showSidebar}
          sidebarOpen={showSidebar && sidebarOpen}
          isDrawer={isDrawer}
          onToggleSidebar={toggleSidebar}
          settingsOpen={settingsOpen}
          bodySearchOpen={bodySearchOpen}
          setBodySearchOpen={setBodySearchOpen}
          openSettings={openSettings}
          importHere={importHere}
          prepared={warmup.ready}
        />
        {tabPick && <ShelfTabPickBar pick={tabPick} max={readerTabs.max} openIds={readerTabs.openIds} />}
        <div
          ref={shelfViewRef}
          className={`shelf-view shelf-style-${shelfStyle} density-${density}${tabPick ? " is-tab-pick" : ""}${selectionMode ? " selection-mode" : ""} view-${viewMode}${busy ? " busy" : ""}${props.importActive ? " import-active" : ""}`}
          data-status-tab={statusTab}
          data-dragging={draggedEntry !== null || props.externalDropFolderId != null ? "true" : undefined}
          aria-busy={busy || props.importActive}
          data-input={initialShelfInput}
          onPointerDownCapture={e => noteShelfInput(e.pointerType)}
          onPointerMove={e => { if (e.pointerType === "mouse") noteShelfInput("mouse"); }}
          onClickCapture={e => {
            if (!(e.ctrlKey || e.metaKey)) return;
            const id = newTabTarget(e.target);
            if (id === null) return;
            e.preventDefault();
            e.stopPropagation();
            if (id) readerTabs?.onOpenInNewTab(id);
          }}
          onMouseDown={e => { if (e.button === 1 && newTabTarget(e.target) !== null) e.preventDefault(); }}
          onAuxClick={e => {
            if (e.button !== 1) return;
            const id = newTabTarget(e.target);
            if (id === null) return;
            e.preventDefault();
            if (id) readerTabs?.onOpenInNewTab(id);
          }}
        >
        {!spatial && <ShelfResumeStage compact={compact} entries={entries} provider={provider} busy={busy}
          warmReady={warmup.ready} idleGate={warmup.shelfIdleGate} onOpen={handleOpenBook} />}
        {!spatial && props.libraryServices && props.readingLetterSlip && <ShelfLetterSlip {...props.readingLetterSlip} />}
        <ShelfNavAndPathRail
          data={data}
          custom={custom}
          busy={busy}
          compact={compact}
          entryCount={entries.length}
          importActive={props.importActive}
          viewMode={viewMode}
          onViewModeChange={changeView}
          density={density}
          setDensity={setDensity}
          setScope={setScope}
          onNavIntent={handleNavIntent}
          menu={railMenu}
          setMenu={setRailMenu}
          showDialog={setDialog}
          importHere={importHere}
          exportFolder={exportFolder}
          bookExportDisabled={railBookExportDisabled}
          dragging={!!draggedEntry}
          dropTarget={dropTarget}
          filterButtonRef={filterButtonRef}
          filterOpen={filterOpen}
          toggleFilter={toggleFilter}
          setSpatialToolsHost={setSpatialToolsHost}
        />
        <ShelfFilterSummary filters={filters} facets={filterFacets} compact={compact} onFiltersChange={setFilters} />
        <ShelfContentStage
          shelf={props}
          data={data}
          custom={custom}
          selection={selection}
          provider={provider}
          shelfStyle={shelfStyle}
          shelfViewRef={shelfViewRef}
          virtualizer={virtualizer}
          draggedEntry={draggedEntry}
          dropTarget={dropTarget}
          openMenuKey={actions.openMenuKey}
          requestMenu={actions.requestMenu}
          onLongPress={handleBookLongPress}
          onOpen={handleOpenBook}
          onOpenFolder={handleOpenFolder}
          onToggleFavorite={toggleFavorite}
          spatialToolsHost={spatialToolsHost}
          blocked={interactionBusy}
          exitSpatial={() => changeView("grid")}
          setScope={setScope}
          showDialog={setDialog}
          importHere={importHere}
          cloudTransferRunning={cloudTransferRunning}
          cloudOnlyCount={connected ? cloud.status?.cloudOnlyBookCount ?? 0 : 0}
          openSync={() => openSettings("sync")}
          spaceKey={spaceKey}
          navIntentRef={navIntentRef}
        />
        </div>
      </div>
      {/* Render fixed modals, sheets, and full-screen pages as siblings of .shelf-main-column inside .shelf-shell
          so neither 3D spatial .shelf-view (isolation: isolate) nor sidebar transform animations trap them below
          .shelf-head-zen (z-index: 20) or desktop .titlebar (z-index: 50). */}
      <ShelfSettingsPage {...settings} prepared={warmup.ready} />
      {props.settingsBackup?.dialog}
      <ShelfWarmupPortals warming={warmup.warming} settings={settings} menuOpen={actions.open} />
      <ShelfFilterPanel {...filter} prepared={warmup.ready} />
      {bodySearch && compact && <ShelfBodySearchPage open={props.searchMode === "body" && bodySearchOpen} body={bodySearch}
        busy={busy} onClose={leaveBodySearch} onManageIndex={() => openSettings("storage")} />}
      <ShelfOverlays
        shelf={props}
        data={data}
        custom={custom}
        selection={selection}
        dialog={dialog}
        setDialog={setDialog}
        provider={provider}
        setScope={setScope}
      />
      <ShelfDragOverlay
        draggedEntry={draggedEntry}
        dropTarget={dropTarget}
        ghostRef={ghostRef}
        currentFolderId={folderId ?? null}
        parentFolder={data.currentFolderPath.at(-2) ?? null}
        thumbnailProvider={provider}
      />
      {(selectionMode || selection.dockClosing) && (
        <ShelfBatchDock
          shelf={props}
          selection={selection}
          showDialog={setDialog}
          cloudTransferRunning={cloudTransferRunning}
          applyFavorite={applyFavorite}
          addToShelf={data.canOrganize && !isPrivateSpace && custom.manualCustomShelves.length
            ? bookHashes => custom.setCustomShelfDialog({ mode: "add", bookHashes }) : undefined}
        />
      )}
      {actions.portal}
      {!props.touchUi && !coarsePointer && !spatial && (
        <ShelfVerticalScrollbar
          containerRef={shelfViewRef}
          hidden={Boolean(settingsOpen || props.returning)}
          layoutKey={`${spaceKey}|${viewMode}|${density}|${shelfStyle}|${sidebarOpen ? "1" : "0"}|${tabPick ? "1" : "0"}|${custom.activeCustomShelfId ?? ""}|${data.items.length}|${data.visibleFolders.length}|${props.libraryState?.kind ?? "ready"}`}
        />
      )}
    </div>
  );
}
