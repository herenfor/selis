import { useCallback, useEffect, useMemo, useRef, useState } from "react";
import { ShelfDragOverlay, useShelfDragController } from "../features/shelf";
import { ShelfVerticalScrollbar } from "../features/shelf/ShelfVerticalScrollbar";
import { useCustomShelves } from "../features/shelf/useCustomShelves";
import { safeLocalStorage } from "../platform/safeLocalStorage";
import { cloudBookDownloadBusy, useCloudBookDownload } from "./cloudSync/cloudBookDownloadStore";
import { subscribeOpenCloudSyncSettings } from "./cloudSync/cloudBookTransferBus";
import { cloudBookUploadBusy, useCloudBookUpload } from "./cloudSync/cloudBookUploadStore";
import { useCloudSync } from "./cloudSync/cloudSyncStore";
import { emptyOrganization, isFavorite, type ShelfScope } from "./libraryOrganization";
import { ShelfLetterSlip } from "./readingLetter/ShelfLetterSlip";
import type { ShelfEntry } from "./shelf";
import { ShelfBodySearchPage } from "./ShelfBodySearch";
import { isShelfCardActionTarget } from "./shelfCardEventScope";
import { ShelfFilterPanel, ShelfFilterSummary, type ShelfFilterPanelProps } from "./ShelfFilterPanel";
import { ShelfGestureTail, type ShelfLongPress } from "./shelfPress";
import { ShelfSettingsPage, type ShelfSettingsPageProps, type ShelfSettingsSection } from "./ShelfSettingsPage";
import { ShelfTabPickBar } from "./shelfView/chrome";
import { useShelfVirtualizer } from "./shelfView/geometry";
import { onShelfPreferencesRestored, readShelfDensity, writeShelfDensity } from "./shelfView/preferences";
import { ShelfBatchDock } from "./shelfView/ShelfBatchDock";
import { ShelfContentStage } from "./shelfView/ShelfContentStage";
import { ShelfNavAndPathRail, type RailMenu } from "./shelfView/ShelfNavAndPathRail";
import { ShelfOverlays, type ShelfDialog } from "./shelfView/ShelfOverlays";
import { ShelfResumeStage } from "./shelfView/ShelfResumeStage";
import { ShelfTopHeader } from "./shelfView/ShelfTopHeader";
import { parseStoredShelfViewMode, type ShelfDensity, type ShelfStatusTab, type ShelfViewMode, type ShelfViewProps } from "./shelfView/types";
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
export { createShelfSessionMemory, type ShelfBodySearchProps, type ShelfDensity, type ShelfSearchMode,
  type ShelfSessionMemory, type ShelfStatusTab, type ShelfViewMode, type ShelfViewProps } from "./shelfView/types";
export type { ShelfMenuOpener, ShelfMenuTarget } from "./shelfView/menuTarget";
export type { ShelfSwitchProps } from "./shelfView/chrome";
export { measureShelfGridGeometry, measureShelfListGeometry, ShelfTableScroller } from "./shelfView/geometry";

export function ShelfView(props: ShelfViewProps) {
  const { entries, sessionMemory, onScopeChange, onApplyOrganization, onExportBooks, onOpen,
    onImportContextChange, onSearchModeChange, readerTabs, busy } = props;
  const shelfViewRef = useRef<HTMLDivElement>(null);
  const provider = props.thumbnailProvider ?? legacyThumbnailProvider;
  const compact = !!props.compact;
  const [coarsePointer] = useState(() => window.matchMedia?.("(pointer: coarse)")?.matches === true);
  const [initialShelfInput] = useState(() => window.matchMedia?.("(hover: none)")?.matches ? "touch" : undefined);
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
  const clearSelectionRef = useRef(() => {});
  const custom = useCustomShelves({
    entries, organization, isPrivateSpace, onApplyOrganization,
    migrationReady: (props.organizationSettled ?? true) && (!props.libraryState || props.libraryState.kind === "ready"),
    onEnterShelf: () => {
      setRailMenu(null);
      setStatusTab("all");
      clearSelectionRef.current();
    },
  });
  const data = useShelfDataProjection({ entries, organization, scope, customShelfBooks: custom.customShelfBooks,
    viewMode, spatial, canOrganize: Boolean(onApplyOrganization), filterOpen, sessionMemory, statusTab, setStatusTab });
  const { entriesById, currentFolder, grouping, setFolderSort, filters, filterFacets, setFilters } = data;
  // Restore and measure in the scroller's owner: child layout effects run before this ref attaches.
  const virtualizer = useShelfVirtualizer(shelfViewRef, spatial ? 0 : data.gridFolderCount + data.items.length,
    viewMode === "list" ? "list" : "grid", density, viewMode === "list" ? data.visibleFolders.length : 0, 40,
    `${grouping.levelKey}|${grouping.mode}|${statusTab}|${data.deferredQuery}`);
  const selection = useShelfSelection(data, selectionMode, setSelectionMode);
  const { clearSelection, enterSelection } = selection;
  clearSelectionRef.current = clearSelection;
  const { importRestoredCustomShelves } = custom;
  useEffect(() => onShelfPreferencesRestored(({ shelfDensity, folderSort, customShelves }) => {
    setDensityState(shelfDensity);
    setFolderSort(folderSort);
    if (Array.isArray(customShelves)) importRestoredCustomShelves(customShelves);
  }), [importRestoredCustomShelves, setFolderSort]);
  function setDensity(next: ShelfDensity) {
    setDensityState(next);
    writeShelfDensity(next);
  }
  function changeView(mode: ShelfViewMode) {
    setViewMode(mode);
    safeLocalStorage.setItem("epub_shelf_view_mode", mode);
  }
  const setScope = useCallback((next: ShelfScope) => {
    if (onScopeChange) onScopeChange(next);
    else setInternalScope(next);
    clearSelection();
    setRailMenu(null);
  }, [onScopeChange, clearSelection]);
  const handleOpenFolder = useCallback((folderId: string) => setScope({ type: "folder", folderId }), [setScope]);
  useEffect(() => {
    if (scope.type === "folder" && !currentFolder) setScope({ type: "root" });
  }, [scope, currentFolder, setScope]);
  useDismissLayer(scope.type === "folder", () => currentFolder?.parentId
    ? handleOpenFolder(currentFolder.parentId) : setScope({ type: "root" }), "workspace");
  useDismissLayer(Boolean(grouping.active), grouping.back, "workspace");
  useDismissLayer(selectionMode, selection.exitSelection, "workspace");

  const folderId = currentFolder?.id;
  const folderName = currentFolder?.name;
  useEffect(() => {
    if (!onImportContextChange) return;
    onImportContextChange(folderId !== undefined && folderName !== undefined ? { folderId, name: folderName } : null);
    return () => onImportContextChange(null);
  }, [folderId, folderName, onImportContextChange]);
  function importHere() {
    if (currentFolder && props.onImportIntoFolder) props.onImportIntoFolder({ folderId: currentFolder.id, name: currentFolder.name });
    else props.onImport();
  }
  const bookExportDisabled = Boolean(busy || props.saveFileActive || props.lanTransferActive);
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
    enterSelection, applyFavorite, exportFolder, bookExportDisabled });

  // Suppress only the synthetic click belonging to the drag or long press.
  const [gestureTail] = useState(() => new ShelfGestureTail());
  const dragJustEnded = useRef(false);
  const markDragEnded = useCallback(() => {
    dragJustEnded.current = true;
    window.setTimeout(() => { dragJustEnded.current = false; }, 0);
  }, []);
  const requestMerge = useCallback((mergeIds: string[], parentId: string | null) => {
    setDialog({ kind: "create", mergeIds, parentId });
  }, []);
  const { draggedEntry, draggedEntryRef, dropTarget, ghostRef, handleDragStart } = useShelfDragController({
    shelfViewRef, organization, currentFolderId: folderId ?? null, mergeBlocked: data.currentFolderLevelFive,
    entriesRef, entriesByIdRef, touchDragPossible: selectionMode, markDragEnded, onApplyOrganization, onRequestMergeCreate: requestMerge,
  });
  const handleBookLongPress = useCallback((entry: ShelfEntry, kind: ShelfLongPress, point: { x: number; y: number; pointerId?: number }) => {
    gestureTail.arm();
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
    open: filterOpen, presentation: compact ? "sheet" : "popover", anchor: filterButtonRef.current,
    filters, facets: filterFacets, matchingCount: data.visible.length, groupBy: grouping.groupBy,
    onGroupByChange: mode => {
      if (mode !== "folder" && scope.type !== "root") setScope({ type: "root" });
      grouping.change(mode);
    },
    onFiltersChange: setFilters, onClose: () => { setFilterOpen(false); filterButtonRef.current?.focus(); },
    sort: data.sort, onSortChange: data.setSort, viewMode, onViewModeChange: changeView, density, onDensityChange: setDensity,
  };
  const blocked = Boolean(busy || props.returning);
  const interactionBusy = Boolean(blocked || settingsOpen || actions.open || filterOpen || bodySearchOpen || draggedEntry
    || railMenu || cloudPanelOpen || dialog || custom.customShelfDialog);
  const warmup = useShelfWarmup(shelfViewRef, interactionBusy, blocked, settingsOpen, Boolean(props.touchUi || coarsePointer));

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
  return (
    <>
      <div ref={shelfViewRef}
        className={`shelf-view density-${density}${tabPick ? " is-tab-pick" : ""}${selectionMode ? " selection-mode" : ""} view-${viewMode}${busy ? " busy" : ""}${props.importActive ? " import-active" : ""}`}
      data-status-tab={statusTab} data-dragging={draggedEntry !== null || props.externalDropFolderId != null ? "true" : undefined}
      aria-busy={busy || props.importActive} data-input={initialShelfInput}
      onPointerDownCapture={e => noteShelfInput(e.pointerType)} onPointerMove={e => { if (e.pointerType === "mouse") noteShelfInput("mouse"); }}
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
      }}>
      <ShelfTopHeader shelf={props} data={data} selection={selection} custom={custom} isPrivateSpace={isPrivateSpace}
        coarsePointer={coarsePointer} cloudTransferRunning={cloudTransferRunning} menuButtonRef={menuButtonRef}
        filterButtonRef={filterButtonRef} filterOpen={filterOpen} settingsOpen={settingsOpen} bodySearchOpen={bodySearchOpen}
        setBodySearchOpen={setBodySearchOpen} toggleFilter={() => { setBodySearchOpen(false); setFilterOpen(open => !open); }}
        openSettings={openSettings} importHere={importHere} onViewModeChange={changeView} />
      {tabPick && <ShelfTabPickBar pick={tabPick} max={readerTabs.max} openIds={readerTabs.openIds} />}
      <ShelfSettingsPage {...settings} />
      {props.settingsBackup?.dialog}
      <ShelfWarmupPortals warming={warmup.warming} settings={settings} filter={filter} menuOpen={actions.open} />
      <ShelfFilterPanel {...filter} />
      {bodySearch && compact && <ShelfBodySearchPage open={props.searchMode === "body" && bodySearchOpen} body={bodySearch}
        busy={busy} onClose={leaveBodySearch} onManageIndex={() => openSettings("storage")} />}
      {!spatial && <ShelfResumeStage compact={compact} entries={entries} provider={provider} busy={busy}
        warmReady={warmup.ready} idleGate={warmup.shelfIdleGate} onOpen={handleOpenBook} />}
      {props.libraryServices && props.readingLetterSlip && <ShelfLetterSlip {...props.readingLetterSlip} />}
      <ShelfNavAndPathRail data={data} custom={custom} busy={busy} compact={compact} entryCount={entries.length}
        importActive={props.importActive} density={density} setDensity={setDensity} setScope={setScope}
        menu={railMenu} setMenu={setRailMenu} showDialog={setDialog} importHere={importHere} exportFolder={exportFolder}
        bookExportDisabled={bookExportDisabled} dragging={!!draggedEntry} dropTarget={dropTarget} setSpatialToolsHost={setSpatialToolsHost} />
      <ShelfFilterSummary filters={filters} facets={filterFacets} compact={compact} onFiltersChange={setFilters} />
      <ShelfContentStage shelf={props} data={data} custom={custom} selection={selection} provider={provider}
        shelfViewRef={shelfViewRef} virtualizer={virtualizer} draggedEntry={draggedEntry} dropTarget={dropTarget}
        openMenuKey={actions.openMenuKey} requestMenu={actions.requestMenu} onLongPress={handleBookLongPress}
        onOpen={handleOpenBook} onOpenFolder={handleOpenFolder} onToggleFavorite={toggleFavorite} spatialToolsHost={spatialToolsHost}
        blocked={interactionBusy} exitSpatial={() => changeView("grid")} setScope={setScope} showDialog={setDialog}
        importHere={importHere} cloudTransferRunning={cloudTransferRunning} cloudOnlyCount={connected ? cloud.status?.cloudOnlyBookCount ?? 0 : 0}
        openSync={() => openSettings("sync")} />
      <ShelfOverlays shelf={props} data={data} custom={custom} selection={selection} dialog={dialog} setDialog={setDialog}
        provider={provider} setScope={setScope} />
      <ShelfDragOverlay draggedEntry={draggedEntry} dropTarget={dropTarget} ghostRef={ghostRef} coarsePointer={coarsePointer}
        showFolderStrip={scope.type === "root"} currentFolderId={folderId ?? null} parentFolder={data.currentFolderPath.at(-2) ?? null}
        activeFolders={data.activeFolders} thumbnailProvider={provider} />
      {(selectionMode || selection.dockClosing) && <ShelfBatchDock shelf={props} selection={selection} showDialog={setDialog} cloudTransferRunning={cloudTransferRunning}
        applyFavorite={applyFavorite} addToShelf={data.canOrganize && !isPrivateSpace && custom.manualCustomShelves.length
          ? bookHashes => custom.setCustomShelfDialog({ mode: "add", bookHashes }) : undefined} />}
      {actions.portal}
      </div>
      {!props.touchUi && !coarsePointer && !spatial && (
        <ShelfVerticalScrollbar
          containerRef={shelfViewRef}
          hidden={Boolean(settingsOpen || props.returning)}
          layoutKey={`${viewMode}|${density}|${data.items.length}|${data.visibleFolders.length}|${props.libraryState?.kind ?? "ready"}`}
        />
      )}
    </>
  );
}
