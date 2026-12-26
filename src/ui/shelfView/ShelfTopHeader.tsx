import { useEffect, useRef, type RefObject } from "react";
import { getRuntimeCapabilities } from "../../platform/runtimeCapabilities";
import { useAppUpdateDot } from "../appUpdate/appUpdateStore";
import { useCloudSyncAttention } from "../cloudSync/cloudSyncStore";
import { Segmented } from "../controls/Segmented";
import { isComposingKey } from "../keyboard";
import { useUiText } from "../localization/UiLanguageProvider";
import { ShelfBodySearchDropdown } from "../ShelfBodySearch";
import type { ShelfSettingsSection } from "../ShelfSettingsPage";
import { hasDismissOverlay } from "../useDismissLayer";
import { ShelfBrand, ShelfImportButton } from "./chrome";
import { CheckListIcon, CheckSquareIcon, CloseIcon, SearchIcon, SettingsIcon } from "./icons";
import { VIEW_MODES, type CustomShelves, type ShelfViewMode, type ShelfViewProps } from "./types";
import type { ShelfData } from "./useShelfDataProjection";
import type { ShelfSelection } from "./useShelfSelection";

interface HeaderProps {
  shelf: Pick<ShelfViewProps, "compact" | "busy" | "shelfSwitch" | "entries" | "importActive" | "saveFileActive" |
    "lanTransferActive" | "onImportIntoFolder" | "onImportFolder" | "onOpenLanTransfer" | "copyToLibrary" |
    "onCopyToLibraryChange" | "autoSeriesFolder" | "onAutoSeriesFolderChange" | "onSearchModeChange" | "searchMode" | "bodySearch">;
  data: Pick<ShelfData, "query" | "setQuery" | "viewMode" | "filterCount" | "currentFolder" | "selectableEmptyFolderIds">;
  custom: CustomShelves;
  selection: ShelfSelection;
  isPrivateSpace: boolean;
  coarsePointer: boolean;
  cloudTransferRunning: boolean;
  filterButtonRef: RefObject<HTMLButtonElement>;
  menuButtonRef: RefObject<HTMLButtonElement>;
  filterOpen: boolean;
  settingsOpen: boolean;
  bodySearchOpen: boolean;
  setBodySearchOpen(open: boolean): void;
  toggleFilter(): void;
  openSettings(section?: ShelfSettingsSection): void;
  importHere(): void;
  onViewModeChange(mode: ShelfViewMode): void;
}

export function ShelfTopHeader({ shelf, data, custom, selection, isPrivateSpace, coarsePointer, cloudTransferRunning,
  filterButtonRef, menuButtonRef, filterOpen, settingsOpen, bodySearchOpen, setBodySearchOpen, toggleFilter,
  openSettings, importHere, onViewModeChange }: HeaderProps) {
  const { t } = useUiText();
  const { query, setQuery, viewMode, filterCount, currentFolder, selectableEmptyFolderIds } = data;
  const { compact, busy, onImportFolder, onOpenLanTransfer, lanTransferActive, saveFileActive, onSearchModeChange } = shelf;
  const { setCustomShelfDialog } = custom;
  const quickInputRef = useRef<HTMLInputElement>(null);
  const searchBoxRef = useRef<HTMLDivElement>(null);
  const appUpdateDot = useAppUpdateDot();
  const syncAttention = useCloudSyncAttention();
  const settingsLabel = [t("shelfSettings.title"), ...(appUpdateDot ? [t("about.update.dot")] : []),
    ...(syncAttention ? [t("cloudSync.attention")] : [])].join(" · ");
  useEffect(() => {
    function onKeyDown(e: KeyboardEvent) {
      if (e.key !== "/" || e.ctrlKey || e.metaKey || e.altKey || isComposingKey(e) || hasDismissOverlay()) return;
      const target = e.target as HTMLElement | null;
      if (target?.matches?.("input, textarea, select") || target?.isContentEditable || !quickInputRef.current) return;
      e.preventDefault();
      quickInputRef.current.focus();
      quickInputRef.current.select();
    }
    window.addEventListener("keydown", onKeyDown);
    return () => window.removeEventListener("keydown", onKeyDown);
  }, []);

  const importBusy = Boolean(busy || shelf.importActive || cloudTransferRunning);
  const brand = <ShelfBrand switcher={shelf.shelfSwitch} disabled={Boolean(importBusy || saveFileActive || lanTransferActive)}
    customShelves={{
      shelves: custom.customShelves.map(({ id, name, kind }) => ({ id, name, kind, count: custom.customShelfCounts?.get(id) })),
      activeId: isPrivateSpace ? null : custom.activeCustomShelfId,
      libraryCount: isPrivateSpace ? undefined : shelf.entries.length,
      onSelectLibrary: custom.leaveCustomShelf, onSelectShelf: custom.enterCustomShelf,
      onCreate: isPrivateSpace ? undefined : () => setCustomShelfDialog({ mode: "create" }),
      onEdit: isPrivateSpace ? undefined : shelfId => setCustomShelfDialog({ mode: "edit", shelfId }),
    }} />;
  const importButton = <ShelfImportButton compact={!!compact} disabled={importBusy} showDropHint={!compact && !coarsePointer}
    targetName={shelf.onImportIntoFolder ? currentFolder?.name : undefined} onImport={importHere}
    onImportFolder={compact || !onImportFolder ? onImportFolder : () => {
      if (!saveFileActive && !lanTransferActive) onImportFolder();
    }}
    onOpenLanTransfer={getRuntimeCapabilities().supportsLanTransfer && onOpenLanTransfer ? () => onOpenLanTransfer() : undefined}
    lanTransferDisabled={!lanTransferActive && Boolean(saveFileActive)}
    copyToLibrary={shelf.copyToLibrary} onCopyToLibraryChange={shelf.onCopyToLibraryChange}
    autoSeriesFolder={shelf.autoSeriesFolder} onAutoSeriesFolderChange={shelf.onAutoSeriesFolderChange} />;
  const settingsButton = (
    <button className={`shelf-icon-btn-zen${compact ? " shelf-mobile-more-btn" : ""}`} ref={menuButtonRef}
      type="button" aria-label={settingsLabel} aria-expanded={settingsOpen} aria-haspopup="dialog"
      onClick={() => openSettings()} disabled={busy} title={t("shelfSettings.title")}>
      <SettingsIcon />
      {(appUpdateDot || syncAttention) && <span className="app-update-dot" aria-hidden="true" />}
    </button>
  );
  const filterButton = (
    <button ref={filterButtonRef} className={`shelf-filter-btn${compact ? " is-icon" : ""}${filterCount > 0 ? " is-active" : ""}`}
      type="button" aria-haspopup="dialog" aria-expanded={filterOpen}
      aria-label={filterCount > 0 ? t("shelfSettings.filter.button.count", { count: filterCount }) : t("shelfSettings.filter.button")}
      title={t("shelfSettings.filter.button")} disabled={busy} onClick={toggleFilter}>
      <svg width="16" height="16" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="2" strokeLinecap="round" aria-hidden="true"><path d="M4 6h16M7 12h10M10 18h4" /></svg>
      {!compact && <span>{t("shelfSettings.filter.button")}</span>}
      {filterCount > 0 && <span className="shelf-filter-badge" aria-hidden="true">{filterCount}</span>}
    </button>
  );

  // On phones body search opens its own page, leaving the header input on metadata.
  const body = onSearchModeChange ? shelf.bodySearch : undefined;
  const mode = body ? shelf.searchMode ?? "metadata" : "metadata";
  const inline = !compact && mode === "body" ? body : undefined;
  const searchValue = inline ? inline.query : query;
  const placeholder = inline ? t("search.placeholder.all") : compact ? t("shelfMain.search.mobile") : t("shelfMain.search.quick");
  const searchBox = (
    <div className={`shelf-quick-filter-box${compact ? " shelf-quick-filter-box-mobile" : inline ? " is-body" : ""}`}>
      <span className="shelf-quick-filter-icon" aria-hidden="true"><SearchIcon /></span>
      <input ref={quickInputRef} className="shelf-quick-filter-input" type="search" placeholder={placeholder}
        aria-label={compact || inline ? placeholder : t("shelfMain.search.quick.label")} value={searchValue}
        disabled={busy || inline?.indexStatus === "checking" || inline?.indexStatus === "indexing" || inline?.indexStatus === "cancelling"}
        onFocus={() => { if (inline) setBodySearchOpen(true); }}
        onChange={e => {
          if (!inline) return setQuery(e.target.value);
          inline.onQueryChange(e.target.value);
          setBodySearchOpen(true);
        }} />
      {searchValue && <button className={`shelf-quick-filter-clear${compact ? " shelf-mobile-search-clear" : ""}`}
        type="button" onClick={() => inline ? inline.onQueryChange("") : setQuery("")}
        aria-label={t("shelfMain.search.clear")} title={t("shelfMain.search.clear.tip")}><CloseIcon /></button>}
      {body && <Segmented label={t("shelfSettings.search.scope")} value={mode} variant="compact" className="shelf-search-scope"
        disabled={busy} options={[
          { value: "metadata", label: compact ? t("shelfSettings.search.scope.titleShort") : t("shelfMenu.searchMode.metadata") },
          { value: "body", label: t("shelfMenu.searchMode.body") },
        ]} onChange={next => {
          if (next === "body") setQuery("");
          setBodySearchOpen(next === "body");
          onSearchModeChange?.(next);
        }} />}
    </div>
  );

  return <header className="shelf-head shelf-head-zen">
    {selection.selectionMode ? (
      <div className="shelf-selection-bar">
        <div className="shelf-selection-left">
          <button className="shelf-selection-exit" type="button" onClick={selection.exitSelection}>{t("shelfMain.selection.cancel")}</button>
          <span className="shelf-selection-title">{selection.selectionSummaryText}</span>
          <button className="shelf-selection-toggle-all" type="button" aria-pressed={selection.allSelected}
            disabled={busy || selection.batchDissolvingFolders || !selection.totalSelectableCount} onClick={selection.toggleAll}>
            <CheckSquareIcon checked={selection.allSelected} />
            <span>{selection.allSelected ? t("shelfMain.selection.clearAll") : t("shelfMain.selection.none")}</span>
          </button>
        </div>
      </div>
    ) : compact ? (
      <div className="shelf-normal-bar-mobile-wrap">
        <div className="shelf-normal-bar-mobile">
          {brand}
          <div className="shelf-actions-zone-zen shelf-actions-zone-mobile">{importButton}{settingsButton}</div>
        </div>
        <div className="shelf-search-row">{searchBox}{filterButton}</div>
      </div>
    ) : (
      <div className="shelf-normal-bar shelf-normal-bar-zen">
        {brand}
        <div className="shelf-quick-filter-anchor" ref={searchBoxRef}>
          {searchBox}
          {body && <ShelfBodySearchDropdown open={mode === "body" && bodySearchOpen} body={body} anchor={searchBoxRef.current}
            onClose={() => setBodySearchOpen(false)} onManageIndex={() => openSettings("storage")} />}
        </div>
        <div className="shelf-actions-zone-zen">
          {importButton}
          <div className="shelf-tools-cluster">
            <div className="shelf-view-toggle-group" role="group" aria-label={t("shelfMain.viewToggle")}>
              {VIEW_MODES.map(([value, Icon]) => (
                <button key={value} type="button" className={`shelf-view-toggle-btn${viewMode === value ? " active" : ""}`}
                  onClick={() => onViewModeChange(value)} title={t(`shelfMain.view.${value}`)} aria-label={t(`shelfMain.view.${value}`)}
                  aria-pressed={viewMode === value}><Icon /></button>
              ))}
            </div>
            <span className="shelf-tools-divider" aria-hidden="true" />
            <button className="shelf-manage-toggle-btn" type="button" onClick={() => selection.enterSelection()}
              disabled={busy || (!shelf.entries.length && !selectableEmptyFolderIds.size)}
              title={t("shelfMain.batch.enter.tip")} data-testid="shelf-batch-select-btn">
              <CheckListIcon /><span>{t("shelfMain.batch.enter")}</span>
            </button>
            {filterButton}
            <span className="shelf-tools-divider" aria-hidden="true" />
            {settingsButton}
          </div>
        </div>
      </div>
    )}
  </header>;
}
