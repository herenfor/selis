import { useCallback, useEffect, useLayoutEffect, useRef, useState, type FocusEvent, type KeyboardEvent, type RefObject } from "react";
import { createPortal } from "react-dom";
import { getRuntimeCapabilities } from "../../platform/runtimeCapabilities";
import { useAppUpdateDot } from "../appUpdate/appUpdateStore";
import { useCloudSyncAttention } from "../cloudSync/cloudSyncStore";
import { Segmented } from "../controls/Segmented";
import { isComposingKey } from "../keyboard";
import { useUiText } from "../localization/UiLanguageProvider";
import { ShelfBodySearchDropdown } from "../ShelfBodySearch";
import type { ShelfSettingsSection } from "../ShelfSettingsPage";
import { hasDismissOverlay, useDismissLayer } from "../useDismissLayer";
import { ShelfBrand, ShelfImportButton } from "./chrome";
import { BookLogoIcon, CheckListIcon, CheckSquareIcon, CloseIcon, LockIcon, SearchIcon, SettingsIcon } from "./icons";
import type { CustomShelves, ShelfViewProps } from "./types";
import type { ShelfData } from "./useShelfDataProjection";
import type { ShelfSelection } from "./useShelfSelection";

const SHELF_TITLEBAR_HOST_ID = "selis-shelf-titlebar-host";
const SHELF_TITLEBAR_HOST_EVENT = "selis:shelf-titlebar-host-change";

function SidebarToggleIcon({ open }: { open: boolean }) {
  return (
    <svg
      className="shelf-svg-icon"
      viewBox="0 0 24 24"
      fill="none"
      stroke="currentColor"
      strokeWidth="1.75"
      strokeLinecap="round"
      strokeLinejoin="round"
      aria-hidden="true"
    >
      <rect x="3" y="4" width="18" height="16" rx="2.5" />
      <line x1="9" y1="4" x2="9" y2="20" />
      {open && <rect x="5" y="7" width="2" height="10" rx="0.5" fill="currentColor" stroke="none" />}
    </svg>
  );
}

interface HeaderProps {
  shelf: Pick<ShelfViewProps, "compact" | "busy" | "shelfSwitch" | "entries" | "importActive" | "saveFileActive" |
    "lanTransferActive" | "onImportIntoFolder" | "onImportFolder" | "onOpenLanTransfer" | "copyToLibrary" |
    "onCopyToLibraryChange" | "autoSeriesFolder" | "onAutoSeriesFolderChange" | "onSearchModeChange" | "searchMode" | "bodySearch">;
  data: Pick<ShelfData, "query" | "setQuery" | "currentFolder" | "selectableEmptyFolderIds" | "source" | "folderSubtreeBooksMap">;
  custom: CustomShelves;
  selection: ShelfSelection;
  isPrivateSpace: boolean;
  coarsePointer: boolean;
  cloudTransferRunning: boolean;
  menuButtonRef: RefObject<HTMLButtonElement>;
  sidebarToggleRef: RefObject<HTMLButtonElement>;
  sidebarAvailable: boolean;
  sidebarOpen: boolean;
  isDrawer: boolean;
  onToggleSidebar(): void;
  settingsOpen: boolean;
  bodySearchOpen: boolean;
  setBodySearchOpen(open: boolean): void;
  openSettings(section?: ShelfSettingsSection): void;
  importHere(): void;
}

export function ShelfTopHeader({ shelf, data, custom, selection, isPrivateSpace, coarsePointer, cloudTransferRunning,
  menuButtonRef, sidebarToggleRef, sidebarAvailable, sidebarOpen, isDrawer, onToggleSidebar, settingsOpen, bodySearchOpen,
  setBodySearchOpen, openSettings, importHere }: HeaderProps) {
  const { t, tn } = useUiText();
  const { query, setQuery, currentFolder, selectableEmptyFolderIds, source, folderSubtreeBooksMap } = data;
  const { compact, busy, onImportFolder, onOpenLanTransfer, lanTransferActive, saveFileActive, onSearchModeChange } = shelf;
  const { setCustomShelfDialog, activeCustomShelf } = custom;
  const quickInputRef = useRef<HTMLInputElement>(null);
  const searchBoxRef = useRef<HTMLDivElement>(null);
  const [searchOpen, setSearchOpen] = useState(false);
  const [mobileSearchOpen, setMobileSearchOpen] = useState(false);
  const desktopChrome = getRuntimeCapabilities().hasDesktopWindowChrome && !compact;
  const [titlebarHost, setTitlebarHost] = useState<HTMLElement | null>(() => {
    if (!desktopChrome || typeof document === "undefined") return null;
    const el = document.getElementById(SHELF_TITLEBAR_HOST_ID);
    return el && el.isConnected ? el : null;
  });
  const [hostDragRegion, setHostDragRegion] = useState<string>("");
  const appUpdateDot = useAppUpdateDot();
  const syncAttention = useCloudSyncAttention();
  const settingsLabel = [t("shelfSettings.title"), ...(appUpdateDot ? [t("about.update.dot")] : []),
    ...(syncAttention ? [t("cloudSync.attention")] : [])].join(" · ");

  useLayoutEffect(() => {
    if (!desktopChrome || typeof document === "undefined") {
      setTitlebarHost(null);
      return;
    }
    const syncHost = () => {
      const el = document.getElementById(SHELF_TITLEBAR_HOST_ID);
      if (el && el.isConnected) {
        setTitlebarHost(el);
        setHostDragRegion(el.getAttribute("data-tauri-drag-region") ?? "");
      } else {
        setTitlebarHost(null);
      }
    };
    syncHost();
    window.addEventListener(SHELF_TITLEBAR_HOST_EVENT, syncHost);
    return () => window.removeEventListener(SHELF_TITLEBAR_HOST_EVENT, syncHost);
  }, [desktopChrome]);

  const activeTitlebarHost = desktopChrome && titlebarHost?.isConnected ? titlebarHost : null;

  // On phones body search opens its own page, leaving the header input on metadata.
  const body = onSearchModeChange ? shelf.bodySearch : undefined;
  const mode = body ? shelf.searchMode ?? "metadata" : "metadata";
  const inline = !compact && mode === "body" ? body : undefined;
  const searchValue = inline ? inline.query : query;
  const desktopSearchExpanded = searchOpen || Boolean(searchValue) || mode === "body";
  const mobileSearchExpanded = mobileSearchOpen || Boolean(query);

  const focusSearchInput = useCallback(() => {
    const focus = () => {
      quickInputRef.current?.focus?.();
      quickInputRef.current?.select?.();
    };
    focus();
    if (typeof window !== "undefined" && typeof window.requestAnimationFrame === "function") {
      window.requestAnimationFrame(focus);
    }
  }, []);

  const openDesktopSearch = useCallback(() => {
    setSearchOpen(true);
    focusSearchInput();
  }, [focusSearchInput]);

  const toggleDesktopSearch = useCallback(() => {
    if (desktopSearchExpanded && !searchValue && mode !== "body") {
      setSearchOpen(false);
      quickInputRef.current?.blur();
      return;
    }
    openDesktopSearch();
  }, [desktopSearchExpanded, searchValue, mode, openDesktopSearch]);

  const openMobileSearch = useCallback(() => {
    setMobileSearchOpen(true);
    focusSearchInput();
  }, [focusSearchInput]);

  const closeMobileSearch = useCallback(() => {
    if (query) setQuery("");
    if (body && mode === "body") {
      setBodySearchOpen(false);
      onSearchModeChange?.("metadata");
    }
    setMobileSearchOpen(false);
  }, [query, setQuery, body, mode, setBodySearchOpen, onSearchModeChange]);

  useDismissLayer(Boolean(compact && mobileSearchOpen), closeMobileSearch, "panel");

  useEffect(() => {
    function onKeyDown(e: globalThis.KeyboardEvent) {
      if (e.key !== "/" || e.ctrlKey || e.metaKey || e.altKey || isComposingKey(e) || hasDismissOverlay()) return;
      const target = e.target as HTMLElement | null;
      if (target?.matches?.("input, textarea, select") || target?.isContentEditable) return;
      e.preventDefault();
      if (compact) openMobileSearch();
      else openDesktopSearch();
    }
    window.addEventListener("keydown", onKeyDown);
    return () => window.removeEventListener("keydown", onKeyDown);
  }, [compact, openDesktopSearch, openMobileSearch]);

  const handleSearchAnchorBlur = useCallback((event: FocusEvent<HTMLDivElement>) => {
    const nextFocus = event.relatedTarget as Node | null;
    if (nextFocus && searchBoxRef.current?.contains(nextFocus)) return;
    if (!searchValue && mode !== "body") {
      setSearchOpen(false);
    }
  }, [searchValue, mode]);

  const handleSearchInputKeyDown = useCallback((event: KeyboardEvent<HTMLInputElement>) => {
    if (event.key !== "Escape") return;
    if (searchValue) {
      event.preventDefault();
      event.stopPropagation();
      if (inline) inline.onQueryChange("");
      else setQuery("");
      return;
    }
    if (compact) {
      event.preventDefault();
      event.stopPropagation();
      closeMobileSearch();
    } else if (mode !== "body") {
      event.preventDefault();
      event.stopPropagation();
      setSearchOpen(false);
      quickInputRef.current?.blur();
    } else if (!bodySearchOpen) {
      event.preventDefault();
      event.stopPropagation();
      onSearchModeChange?.("metadata");
      setSearchOpen(false);
      quickInputRef.current?.blur();
    }
  }, [searchValue, inline, setQuery, compact, closeMobileSearch, mode, bodySearchOpen, onSearchModeChange]);

  const importBusy = Boolean(busy || shelf.importActive || cloudTransferRunning);
  const brandDisabled = Boolean(importBusy || saveFileActive || lanTransferActive);
  const brand = (
    <ShelfBrand
      switcher={shelf.shelfSwitch}
      disabled={brandDisabled}
      customShelves={{
        shelves: custom.customShelves.map(({ id, name, kind }) => ({ id, name, kind, count: custom.customShelfCounts?.get(id) })),
        activeId: isPrivateSpace ? null : custom.activeCustomShelfId,
        libraryCount: isPrivateSpace ? undefined : shelf.entries.length,
        onSelectLibrary: custom.leaveCustomShelf,
        onSelectShelf: custom.enterCustomShelf,
        onCreate: isPrivateSpace ? undefined : () => setCustomShelfDialog({ mode: "create" }),
        onEdit: isPrivateSpace ? undefined : shelfId => setCustomShelfDialog({ mode: "edit", shelfId }),
      }}
    />
  );

  const importButton = (
    <ShelfImportButton
      compact={!!compact}
      disabled={importBusy}
      showDropHint={!compact && !coarsePointer}
      targetName={shelf.onImportIntoFolder && !activeCustomShelf ? currentFolder?.name : undefined}
      onImport={importHere}
      onImportFolder={compact || !onImportFolder ? onImportFolder : () => {
        if (!saveFileActive && !lanTransferActive) onImportFolder();
      }}
      onOpenLanTransfer={getRuntimeCapabilities().supportsLanTransfer && onOpenLanTransfer ? () => onOpenLanTransfer() : undefined}
      lanTransferDisabled={!lanTransferActive && Boolean(saveFileActive)}
      copyToLibrary={shelf.copyToLibrary}
      onCopyToLibraryChange={shelf.onCopyToLibraryChange}
      autoSeriesFolder={shelf.autoSeriesFolder}
      onAutoSeriesFolderChange={shelf.onAutoSeriesFolderChange}
    />
  );

  const settingsButton = (
    <button
      className={`shelf-icon-btn-zen${compact ? " shelf-mobile-more-btn" : " shelf-head-settings-btn"}`}
      ref={menuButtonRef}
      type="button"
      aria-label={settingsLabel}
      aria-expanded={settingsOpen}
      aria-haspopup="dialog"
      onClick={() => openSettings()}
      disabled={busy}
      title={t("shelfSettings.title")}
    >
      <SettingsIcon />
      {(appUpdateDot || syncAttention) && <span className="app-update-dot" aria-hidden="true" />}
    </button>
  );

  const placeholder = inline ? t("search.placeholder.all") : compact ? t("shelfMain.search.mobile") : t("shelfMain.search.quick");
  const searchBox = (
    <div className={`shelf-quick-filter-box${compact ? " shelf-quick-filter-box-mobile" : inline ? " is-body" : ""}`}>
      <span className="shelf-quick-filter-icon" aria-hidden="true"><SearchIcon /></span>
      <input
        ref={quickInputRef}
        className="shelf-quick-filter-input"
        type="search"
        placeholder={placeholder}
        title={!compact && !inline ? t("shelfMain.search.quick.tip") : undefined}
        aria-label={compact || inline ? placeholder : t("shelfMain.search.quick.label")}
        tabIndex={!compact && !desktopSearchExpanded ? -1 : 0}
        value={searchValue}
        disabled={busy || inline?.indexStatus === "checking" || inline?.indexStatus === "indexing" || inline?.indexStatus === "cancelling"}
        onFocus={() => {
          if (!compact) setSearchOpen(true);
          if (inline) setBodySearchOpen(true);
        }}
        onKeyDown={handleSearchInputKeyDown}
        onChange={e => {
          if (!inline) return setQuery(e.target.value);
          inline.onQueryChange(e.target.value);
          setBodySearchOpen(true);
        }}
      />
      {searchValue && (
        <button
          className={`shelf-quick-filter-clear${compact ? " shelf-mobile-search-clear" : ""}`}
          type="button"
          onMouseDown={e => e.preventDefault()}
          onClick={() => inline ? inline.onQueryChange("") : setQuery("")}
          aria-label={t("shelfMain.search.clear")}
          title={t("shelfMain.search.clear.tip")}
        >
          <CloseIcon />
        </button>
      )}
      {body && (
        <Segmented
          label={t("shelfSettings.search.scope")}
          value={mode}
          variant="compact"
          className="shelf-search-scope"
          disabled={busy}
          options={[
            {
              value: "metadata",
              label: t("shelfSettings.search.scope.titleShort"),
              title: t("shelfMenu.searchMode.metadata"),
            },
            { value: "body", label: t("shelfMenu.searchMode.body") },
          ]}
          onChange={next => {
            if (next === "body") setQuery("");
            if (!compact) setSearchOpen(true);
            setBodySearchOpen(next === "body");
            onSearchModeChange?.(next);
          }}
        />
      )}
    </div>
  );

  // Desktop docked heading: current shelf/folder title + calm tabular count.
  const dockedSidebarVisible = !compact && sidebarAvailable && sidebarOpen && !isDrawer;
  const headingTitle = isPrivateSpace
    ? (currentFolder?.name ?? t("shelfMain.space.private"))
    : activeCustomShelf
      ? (currentFolder ? `${activeCustomShelf.name} › ${currentFolder.name}` : activeCustomShelf.name)
      : currentFolder
        ? currentFolder.name
        : t("shelfMain.sidebar.allBooks");
  const headingCount = currentFolder
    ? (folderSubtreeBooksMap.get(currentFolder.id)?.length ?? source.length)
    : activeCustomShelf
      ? source.length
      : shelf.entries.length;
  const headingCountText = tn("shelfMain.table.folderCount", headingCount, { count: headingCount });
  const collapsedSubMeta = activeCustomShelf
    ? `${currentFolder ? `${activeCustomShelf.name} › ${currentFolder.name}` : t("shelfMenu.customShelf.section")} · ${headingCountText}`
    : currentFolder
      ? `${currentFolder.name} · ${headingCountText}`
      : headingCountText;

  // PC 桌面原生窗口模式：将书架顶栏融合进 TitleBar 的 #selis-shelf-titlebar-host，消除双层顶栏。
  if (activeTitlebarHost) {
    const portalDragProps = { "data-tauri-drag-region": hostDragRegion };
    const integratedContent = selection.selectionMode ? (
      <div className="shelf-titlebar-integrated is-selection" {...portalDragProps}>
        <div className="shelf-selection-bar shelf-titlebar-selection-bar" {...portalDragProps}>
          <div className="shelf-selection-left" {...portalDragProps}>
            <button className="shelf-selection-exit" type="button" onClick={selection.exitSelection}>
              {t("shelfMain.selection.cancel")}
            </button>
            <span className="shelf-selection-title" {...portalDragProps}>{selection.selectionSummaryText}</span>
            <button
              className="shelf-selection-toggle-all"
              type="button"
              aria-pressed={selection.allSelected}
              disabled={busy || selection.batchDissolvingFolders || !selection.totalSelectableCount}
              onClick={selection.toggleAll}
            >
              <CheckSquareIcon checked={selection.allSelected} />
              <span>{selection.allSelected ? t("shelfMain.selection.clearAll") : t("shelfMain.selection.none")}</span>
            </button>
          </div>
          <div className="shelf-titlebar-drag-spacer" {...portalDragProps} />
        </div>
      </div>
    ) : (
      <div
        className={`shelf-titlebar-integrated${desktopSearchExpanded ? " is-search-expanded" : ""}${dockedSidebarVisible ? " is-sidebar-docked" : ""}`}
        {...portalDragProps}
      >
        <div className="shelf-titlebar-left" {...portalDragProps}>
          {sidebarAvailable ? (
            <div className="shelf-titlebar-brand" {...portalDragProps}>
              <span className="shelf-titlebar-logo" aria-hidden="true" {...portalDragProps}>
                <BookLogoIcon />
              </span>
              <span className="shelf-titlebar-brand-name" {...portalDragProps}>
                {t("titlebar.appName")}
              </span>
            </div>
          ) : (
            <div className="shelf-titlebar-brand-switcher">
              {brand}
            </div>
          )}
          {sidebarAvailable && (
            <button
              ref={sidebarToggleRef}
              type="button"
              className={`shelf-icon-btn-zen shelf-sidebar-toggle-btn shelf-titlebar-icon-btn${sidebarOpen ? " is-open" : ""}`}
              aria-label={t("shelfMain.sidebar.toggle")}
              title={t("shelfMain.sidebar.toggle")}
              aria-expanded={sidebarOpen}
              disabled={busy}
              onClick={onToggleSidebar}
            >
              <SidebarToggleIcon open={sidebarOpen} />
            </button>
          )}
          <button
            type="button"
            className={`shelf-icon-btn-zen shelf-titlebar-icon-btn shelf-titlebar-search-btn${desktopSearchExpanded ? " is-active" : ""}`}
            aria-label={t("shelfMain.search.open")}
            aria-expanded={desktopSearchExpanded}
            title={t("shelfMain.search.quick.tip")}
            disabled={busy}
            onMouseDown={e => e.preventDefault()}
            onClick={toggleDesktopSearch}
          >
            <SearchIcon />
          </button>
        </div>

        <div className="shelf-titlebar-center" {...portalDragProps}>
          {!desktopSearchExpanded && (
            <div className="shelf-titlebar-location" {...portalDragProps}>
              <h1 className="shelf-titlebar-heading shelf-head-title" title={headingTitle} {...portalDragProps}>
                {headingTitle}
              </h1>
              <span className="shelf-titlebar-dot" aria-hidden="true" {...portalDragProps}>·</span>
              <span className="shelf-titlebar-count shelf-head-count" {...portalDragProps}>
                {headingCountText}
              </span>
              {isPrivateSpace && shelf.shelfSwitch && (
                <button
                  className="shelf-space-lock shelf-titlebar-lock"
                  type="button"
                  onClick={shelf.shelfSwitch.onLock}
                  title={t("shelfMain.space.lock.tip")}
                  disabled={brandDisabled}
                >
                  <LockIcon />
                  <span>{t("shelfMain.space.lock")}</span>
                </button>
              )}
            </div>
          )}
          <div
            className={`shelf-quick-filter-anchor shelf-titlebar-search-anchor${desktopSearchExpanded ? " is-expanded" : " is-collapsed"}`}
            ref={searchBoxRef}
            onBlur={handleSearchAnchorBlur}
          >
            {searchBox}
            {body && (
              <ShelfBodySearchDropdown
                open={mode === "body" && bodySearchOpen}
                body={body}
                anchor={searchBoxRef.current}
                onClose={() => setBodySearchOpen(false)}
                onManageIndex={() => openSettings("storage")}
              />
            )}
          </div>
        </div>

        <div className="shelf-titlebar-right shelf-actions-zone-zen">
          <button
            className="shelf-manage-toggle-btn shelf-titlebar-manage-btn"
            type="button"
            onClick={() => selection.enterSelection()}
            disabled={busy || (!shelf.entries.length && !selectableEmptyFolderIds.size)}
            title={t("shelfMain.batch.enter.tip")}
            aria-label={t("shelfMain.batch.enter")}
            data-testid="shelf-batch-select-btn"
          >
            <CheckListIcon />
            <span>{t("shelfMain.batch.short")}</span>
          </button>
          {importButton}
          {!dockedSidebarVisible && settingsButton}
        </div>
      </div>
    );
    return createPortal(integratedContent, activeTitlebarHost);
  }

  return (
    <header className="shelf-head shelf-head-zen">
      {selection.selectionMode ? (
        <div className="shelf-selection-bar">
          <div className="shelf-selection-left">
            <button className="shelf-selection-exit" type="button" onClick={selection.exitSelection}>
              {t("shelfMain.selection.cancel")}
            </button>
            <span className="shelf-selection-title">{selection.selectionSummaryText}</span>
            <button
              className="shelf-selection-toggle-all"
              type="button"
              aria-pressed={selection.allSelected}
              disabled={busy || selection.batchDissolvingFolders || !selection.totalSelectableCount}
              onClick={selection.toggleAll}
            >
              <CheckSquareIcon checked={selection.allSelected} />
              <span>{selection.allSelected ? t("shelfMain.selection.clearAll") : t("shelfMain.selection.none")}</span>
            </button>
          </div>
        </div>
      ) : compact ? (
        mobileSearchExpanded ? (
          <div className="shelf-normal-bar-mobile shelf-mobile-search-active">
            <div className="shelf-search-row">
              {searchBox}
              <button
                type="button"
                className="shelf-mobile-search-cancel"
                onClick={closeMobileSearch}
              >
                {t("shelfMain.selection.cancel")}
              </button>
            </div>
          </div>
        ) : (
          <div className="shelf-normal-bar-mobile">
            {brand}
            <div className="shelf-actions-zone-zen shelf-actions-zone-mobile">
              <button
                type="button"
                className="shelf-icon-btn-zen shelf-mobile-search-btn"
                aria-label={t("shelfMain.search.open")}
                title={t("shelfMain.search.open")}
                disabled={busy}
                onClick={openMobileSearch}
              >
                <SearchIcon />
              </button>
              {importButton}
              {settingsButton}
            </div>
          </div>
        )
      ) : (
        <div className={`shelf-normal-bar shelf-normal-bar-zen${desktopSearchExpanded ? " is-search-expanded" : ""}`}>
          <div className="shelf-head-left">
            {sidebarAvailable && (
              <button
                ref={sidebarToggleRef}
                type="button"
                className={`shelf-icon-btn-zen shelf-sidebar-toggle-btn${sidebarOpen ? " is-open" : ""}`}
                aria-label={t("shelfMain.sidebar.toggle")}
                title={t("shelfMain.sidebar.toggle")}
                aria-expanded={sidebarOpen}
                disabled={busy}
                onClick={onToggleSidebar}
              >
                <SidebarToggleIcon open={sidebarOpen} />
              </button>
            )}
            {dockedSidebarVisible ? (
              <div className="shelf-head-heading">
                <h1 className="shelf-head-title" title={headingTitle}>{headingTitle}</h1>
                <span className="shelf-head-count">{headingCountText}</span>
                {isPrivateSpace && shelf.shelfSwitch && (
                  <button
                    className="shelf-space-lock"
                    type="button"
                    onClick={shelf.shelfSwitch.onLock}
                    title={t("shelfMain.space.lock.tip")}
                    disabled={brandDisabled}
                  >
                    <LockIcon />
                    <span>{t("shelfMain.space.lock")}</span>
                  </button>
                )}
              </div>
            ) : (
              <div className="shelf-head-brand-wrap">
                {brand}
                <span className="shelf-head-count">{collapsedSubMeta}</span>
              </div>
            )}
          </div>
          <div className="shelf-actions-zone-zen">
            <div
              className={`shelf-quick-filter-anchor${desktopSearchExpanded ? " is-expanded" : " is-collapsed"}`}
              ref={searchBoxRef}
              onBlur={handleSearchAnchorBlur}
            >
              {!desktopSearchExpanded && (
                <button
                  type="button"
                  className="shelf-search-trigger-btn"
                  aria-label={t("shelfMain.search.open")}
                  title={t("shelfMain.search.quick.tip")}
                  disabled={busy}
                  onClick={openDesktopSearch}
                >
                  <SearchIcon />
                  <span>{t("shelfMain.search.open")}</span>
                </button>
              )}
              {searchBox}
              {body && (
                <ShelfBodySearchDropdown
                  open={mode === "body" && bodySearchOpen}
                  body={body}
                  anchor={searchBoxRef.current}
                  onClose={() => setBodySearchOpen(false)}
                  onManageIndex={() => openSettings("storage")}
                />
              )}
            </div>
            <button
              className="shelf-manage-toggle-btn"
              type="button"
              onClick={() => selection.enterSelection()}
              disabled={busy || (!shelf.entries.length && !selectableEmptyFolderIds.size)}
              title={t("shelfMain.batch.enter.tip")}
              data-testid="shelf-batch-select-btn"
            >
              <CheckListIcon />
              <span>{t("shelfMain.batch.enter")}</span>
            </button>
            {importButton}
            {!dockedSidebarVisible && settingsButton}
          </div>
        </div>
      )}
    </header>
  );
}
