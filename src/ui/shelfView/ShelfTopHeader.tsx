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
import { SHELF_TITLEBAR_HOST_EVENT, SHELF_TITLEBAR_HOST_ID } from "../TitleBar";
import { hasDismissOverlay, useDismissLayer } from "../useDismissLayer";
import { ShelfBrand, ShelfImportButton } from "./chrome";
import { BookLogoIcon, CheckListIcon, CheckSquareIcon, CloseIcon, LockIcon, SearchIcon, SettingsIcon } from "./icons";
import type { CustomShelves, ShelfViewProps } from "./types";
import type { ShelfData } from "./useShelfDataProjection";
import type { ShelfSelection } from "./useShelfSelection";

function isTauriEnv(): boolean {
  return typeof window !== "undefined" && "__TAURI_INTERNALS__" in window;
}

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
  shelf: Pick<ShelfViewProps, "compact" | "busy" | "returning" | "shelfSwitch" | "entries" | "importActive" | "saveFileActive" |
    "lanTransferActive" | "onImportIntoFolder" | "onImportFolder" | "onOpenLanTransfer" | "copyToLibrary" |
    "onCopyToLibraryChange" | "autoSeriesFolder" | "onAutoSeriesFolderChange" | "onSearchModeChange" | "searchMode" | "bodySearch">;
  data: Pick<ShelfData, "query" | "setQuery" | "currentFolder" | "selectableEmptyFolderIds" | "source" | "folderSubtreeBooksMap">;
  custom: CustomShelves;
  selection: ShelfSelection;
  isPrivateSpace: boolean;
  spaceKey?: string;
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
  prepared?: boolean;
}

export function ShelfTopHeader({ shelf, data, custom, selection, isPrivateSpace, spaceKey, coarsePointer, cloudTransferRunning,
  menuButtonRef, sidebarToggleRef, sidebarAvailable, sidebarOpen, isDrawer, onToggleSidebar, settingsOpen, bodySearchOpen,
  setBodySearchOpen, openSettings, importHere, prepared }: HeaderProps) {
  const { t, tn } = useUiText();
  const { query, setQuery, currentFolder, selectableEmptyFolderIds, source, folderSubtreeBooksMap } = data;
  const { compact, busy, onImportFolder, onOpenLanTransfer, lanTransferActive, saveFileActive, onSearchModeChange } = shelf;
  const { setCustomShelfDialog, activeCustomShelf } = custom;
  const quickInputRef = useRef<HTMLInputElement>(null);
  const searchBoxRef = useRef<HTMLDivElement>(null);
  const [searchOpen, setSearchOpen] = useState(false);
  const [mobileSearchOpen, setMobileSearchOpen] = useState(false);
  const prevSpaceKeyRef = useRef(spaceKey);
  useLayoutEffect(() => {
    if (prevSpaceKeyRef.current === spaceKey) return;
    prevSpaceKeyRef.current = spaceKey;
    setSearchOpen(false);
    setMobileSearchOpen(false);
  }, [spaceKey]);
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
      if (busy || e.key !== "/" || e.ctrlKey || e.metaKey || e.altKey || isComposingKey(e) || hasDismissOverlay()) return;
      const target = e.target as HTMLElement | null;
      if (target?.matches?.("input, textarea, select") || target?.isContentEditable) return;
      e.preventDefault();
      if (compact) openMobileSearch();
      else openDesktopSearch();
    }
    window.addEventListener("keydown", onKeyDown);
    return () => window.removeEventListener("keydown", onKeyDown);
  }, [busy, compact, openDesktopSearch, openMobileSearch]);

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

  // 仅长耗时任务态置 disabled 灰态；瞬态 busy 由容器 pointer-events: none + 回调门禁阻断，避免 15~80ms 整排按钮闪灰。
  const importJobDisabled = Boolean(shelf.importActive || cloudTransferRunning);
  const brandJobDisabled = Boolean(importJobDisabled || saveFileActive || lanTransferActive);
  const brandSwitcher = shelf.shelfSwitch ? {
    ...shelf.shelfSwitch,
    onSelect: (kind: Parameters<NonNullable<ShelfViewProps["shelfSwitch"]>["onSelect"]>[0]) => {
      if (!busy) shelf.shelfSwitch?.onSelect(kind);
    },
    onLock: () => {
      if (!busy) shelf.shelfSwitch?.onLock();
    },
  } : undefined;
  const brand = (
    <ShelfBrand
      switcher={brandSwitcher}
      disabled={brandJobDisabled}
      prepared={prepared}
      customShelves={{
        shelves: custom.customShelves.map(({ id, name, kind }) => ({ id, name, kind, count: custom.customShelfCounts?.get(id) })),
        activeId: isPrivateSpace ? null : custom.activeCustomShelfId,
        libraryCount: isPrivateSpace ? undefined : shelf.entries.length,
        onSelectLibrary: () => { if (!busy) custom.leaveCustomShelf(); },
        onSelectShelf: shelfId => { if (!busy) custom.enterCustomShelf(shelfId); },
        onCreate: isPrivateSpace ? undefined : () => { if (!busy) setCustomShelfDialog({ mode: "create" }); },
        onEdit: isPrivateSpace ? undefined : shelfId => { if (!busy) setCustomShelfDialog({ mode: "edit", shelfId }); },
      }}
    />
  );

  const importButton = (
    <ShelfImportButton
      compact={!!compact}
      disabled={importJobDisabled}
      showDropHint={!compact && !coarsePointer}
      targetName={shelf.onImportIntoFolder && !activeCustomShelf ? currentFolder?.name : undefined}
      onImport={() => { if (!busy) importHere(); }}
      onImportFolder={compact || !onImportFolder ? (onImportFolder ? () => { if (!busy) onImportFolder(); } : undefined) : () => {
        if (!busy && !saveFileActive && !lanTransferActive) onImportFolder();
      }}
      onOpenLanTransfer={getRuntimeCapabilities().supportsLanTransfer && onOpenLanTransfer ? () => {
        if (!busy) onOpenLanTransfer();
      } : undefined}
      lanTransferDisabled={!lanTransferActive && Boolean(saveFileActive)}
      copyToLibrary={shelf.copyToLibrary}
      onCopyToLibraryChange={shelf.onCopyToLibraryChange ? copy => { if (!busy) shelf.onCopyToLibraryChange?.(copy); } : undefined}
      autoSeriesFolder={shelf.autoSeriesFolder}
      onAutoSeriesFolderChange={shelf.onAutoSeriesFolderChange ? enabled => { if (!busy) shelf.onAutoSeriesFolderChange?.(enabled); } : undefined}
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
      onClick={() => { if (!busy) openSettings(); }}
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
        disabled={inline?.indexStatus === "checking" || inline?.indexStatus === "indexing" || inline?.indexStatus === "cancelling"}
        onFocus={() => {
          if (!compact) setSearchOpen(true);
          if (inline) setBodySearchOpen(true);
        }}
        onKeyDown={handleSearchInputKeyDown}
        onChange={e => {
          if (busy) return;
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
          onClick={() => {
            if (busy) return;
            if (inline) inline.onQueryChange("");
            else setQuery("");
          }}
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
          options={[
            {
              value: "metadata",
              label: t("shelfSettings.search.scope.titleShort"),
              title: t("shelfMenu.searchMode.metadata"),
            },
            { value: "body", label: t("shelfMenu.searchMode.body") },
          ]}
          onChange={next => {
            if (busy) return;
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
  const collapsedSubMeta = currentFolder
    ? `${currentFolder.name} · ${headingCountText}`
    : headingCountText;

  // 返回书架 preparing 阶段 TitleBar 仍处于 reader 态尚未挂载 host，抑制 48px 回退顶栏以避免 covering 阶段跳动。
  if (desktopChrome && shelf.returning && !activeTitlebarHost && isTauriEnv()) {
    return null;
  }

  const renderSelectionBar = (integrated: boolean) => {
    const dragAttrs = integrated ? { "data-tauri-drag-region": hostDragRegion } : {};
    const exitLabel = t("shelfMain.selection.cancel");
    const toggleAllLabel = selection.allSelected ? t("shelfMain.selection.clearAll") : t("shelfMain.selection.none");
    return (
      <div className={`shelf-selection-bar${integrated ? " shelf-titlebar-selection-bar" : ""}`} {...dragAttrs}>
        <div className="shelf-selection-left" {...dragAttrs}>
          <button
            className="shelf-selection-exit"
            type="button"
            aria-label={exitLabel}
            title={exitLabel}
            onClick={() => { if (!busy) selection.exitSelection(); }}
          >
            <CloseIcon />
          </button>
          <span className="shelf-selection-title" {...dragAttrs}>{selection.selectionSummaryText}</span>
        </div>
        {integrated && <div className="shelf-titlebar-drag-spacer" {...dragAttrs} />}
        <button
          className="shelf-selection-toggle-all"
          type="button"
          aria-label={toggleAllLabel}
          title={toggleAllLabel}
          aria-pressed={selection.allSelected}
          disabled={selection.batchDissolvingFolders || !selection.totalSelectableCount}
          onClick={() => { if (!busy) selection.toggleAll(); }}
        >
          <CheckSquareIcon checked={selection.allSelected} />
          <span className="shelf-selection-toggle-label">{toggleAllLabel}</span>
        </button>
      </div>
    );
  };

  const renderSidebarToggle = (extraClass = "") => sidebarAvailable && (
    <button
      ref={sidebarToggleRef}
      type="button"
      className={`shelf-icon-btn-zen shelf-sidebar-toggle-btn${extraClass ? ` ${extraClass}` : ""}${sidebarOpen ? " is-open" : ""}`}
      aria-label={t("shelfMain.sidebar.toggle")}
      title={t("shelfMain.sidebar.toggle")}
      aria-expanded={sidebarOpen}
      onClick={() => { if (!busy) onToggleSidebar(); }}
    >
      <SidebarToggleIcon open={sidebarOpen} />
    </button>
  );

  const renderPrivateLock = (extraClass = "") => isPrivateSpace && shelf.shelfSwitch && (
    <button
      className={`shelf-space-lock${extraClass ? ` ${extraClass}` : ""}`}
      type="button"
      onClick={() => { if (!busy) shelf.shelfSwitch?.onLock(); }}
      title={t("shelfMain.space.lock.tip")}
      disabled={brandJobDisabled}
    >
      <LockIcon />
      <span>{t("shelfMain.space.lock")}</span>
    </button>
  );

  const bodySearchDropdown = body && (
    <ShelfBodySearchDropdown
      open={mode === "body" && bodySearchOpen}
      body={body}
      anchor={searchBoxRef.current}
      onClose={() => setBodySearchOpen(false)}
      onManageIndex={() => openSettings("storage")}
    />
  );

  const renderBatchButton = (integrated: boolean) => (
    <button
      className={`shelf-manage-toggle-btn${integrated ? " shelf-titlebar-manage-btn" : ""}`}
      type="button"
      onClick={() => { if (!busy) selection.enterSelection(); }}
      disabled={!shelf.entries.length && !selectableEmptyFolderIds.size}
      title={t("shelfMain.batch.enter.tip")}
      aria-label={t("shelfMain.batch.enter")}
      data-testid="shelf-batch-select-btn"
    >
      <CheckListIcon />
      <span>{t(integrated ? "shelfMain.batch.short" : "shelfMain.batch.enter")}</span>
    </button>
  );

  // PC 桌面原生窗口模式：保持融合顶栏外框与左侧品牌区常驻挂载，仅原地切换右侧操作槽，零整条闪空下坠。
  if (activeTitlebarHost) {
    const portalDragProps = { "data-tauri-drag-region": hostDragRegion };
    const integratedContent = (
      <div
        className={`shelf-titlebar-integrated${selection.selectionMode ? " is-selection" : ""}${!selection.selectionMode && desktopSearchExpanded ? " is-search-expanded" : ""}${dockedSidebarVisible ? " is-sidebar-docked" : ""}${busy ? " is-busy" : ""}`}
        {...portalDragProps}
      >
        <div
          className="shelf-titlebar-left"
          hidden={!sidebarAvailable && selection.selectionMode}
          {...portalDragProps}
        >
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
            <div className="shelf-titlebar-brand-switcher" hidden={selection.selectionMode}>
              {brand}
            </div>
          )}
          {!selection.selectionMode && renderSidebarToggle("shelf-titlebar-icon-btn")}
          {!selection.selectionMode && (
            <button
              type="button"
              className={`shelf-icon-btn-zen shelf-titlebar-icon-btn shelf-titlebar-search-btn${desktopSearchExpanded ? " is-active" : ""}`}
              aria-label={t("shelfMain.search.open")}
              aria-expanded={desktopSearchExpanded}
              title={t("shelfMain.search.quick.tip")}
              onMouseDown={e => e.preventDefault()}
              onClick={() => { if (!busy) toggleDesktopSearch(); }}
            >
              <SearchIcon />
            </button>
          )}
        </div>

        {selection.selectionMode ? (
          renderSelectionBar(true)
        ) : (
          <>
            <div className="shelf-titlebar-center" {...portalDragProps}>
              {!desktopSearchExpanded && (
                <div className="shelf-titlebar-location" {...portalDragProps}>
                  {sidebarAvailable ? (
                    <>
                      <h1 className="shelf-titlebar-heading shelf-head-title" title={headingTitle} {...portalDragProps}>
                        {headingTitle}
                      </h1>
                      <span className="shelf-titlebar-dot" aria-hidden="true" {...portalDragProps}>·</span>
                      <span className="shelf-titlebar-count shelf-head-count" {...portalDragProps}>
                        {headingCountText}
                      </span>
                      {renderPrivateLock("shelf-titlebar-lock")}
                    </>
                  ) : (
                    <>
                      {currentFolder && (
                        <>
                          <h1 className="shelf-titlebar-heading shelf-head-title" title={currentFolder.name} {...portalDragProps}>
                            {currentFolder.name}
                          </h1>
                          <span className="shelf-titlebar-dot" aria-hidden="true" {...portalDragProps}>·</span>
                        </>
                      )}
                      <span className="shelf-titlebar-count shelf-head-count" {...portalDragProps}>
                        {headingCountText}
                      </span>
                    </>
                  )}
                </div>
              )}
              <div
                className={`shelf-quick-filter-anchor shelf-titlebar-search-anchor${desktopSearchExpanded ? " is-expanded" : " is-collapsed"}`}
                ref={searchBoxRef}
                onBlur={handleSearchAnchorBlur}
              >
                {searchBox}
                {bodySearchDropdown}
              </div>
            </div>

            <div className="shelf-titlebar-right shelf-actions-zone-zen">
              {renderBatchButton(true)}
              {importButton}
              {!dockedSidebarVisible && settingsButton}
            </div>
          </>
        )}
      </div>
    );
    return createPortal(integratedContent, activeTitlebarHost);
  }

  return (
    <header className="shelf-head shelf-head-zen">
      {compact ? (
        <div
          className={`shelf-normal-bar-mobile${mobileSearchExpanded ? " is-search-active" : ""}`}
          hidden={selection.selectionMode}
        >
          {brand}
          {mobileSearchExpanded ? (
            <div className="shelf-search-row">
              {searchBox}
              <button
                type="button"
                className="shelf-mobile-search-cancel"
                onClick={() => { if (!busy) closeMobileSearch(); }}
              >
                {t("shelfMain.selection.cancel")}
              </button>
            </div>
          ) : (
            <div className="shelf-actions-zone-zen shelf-actions-zone-mobile">
              <button
                type="button"
                className="shelf-icon-btn-zen shelf-mobile-search-btn"
                aria-label={t("shelfMain.search.open")}
                title={t("shelfMain.search.open")}
                onClick={() => { if (!busy) openMobileSearch(); }}
              >
                <SearchIcon />
              </button>
              {importButton}
              {settingsButton}
            </div>
          )}
        </div>
      ) : (
        <div
          className={`shelf-normal-bar shelf-normal-bar-zen${desktopSearchExpanded ? " is-search-expanded" : ""}`}
          hidden={selection.selectionMode}
        >
          <div className="shelf-head-left">
            {renderSidebarToggle()}
            {dockedSidebarVisible ? (
              <div className="shelf-head-heading">
                <h1 className="shelf-head-title" title={headingTitle}>{headingTitle}</h1>
                <span className="shelf-head-count">{headingCountText}</span>
                {renderPrivateLock()}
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
                  onClick={() => { if (!busy) openDesktopSearch(); }}
                >
                  <SearchIcon />
                  <span>{t("shelfMain.search.open")}</span>
                </button>
              )}
              {searchBox}
              {bodySearchDropdown}
            </div>
            {renderBatchButton(false)}
            {importButton}
            {!dockedSidebarVisible && settingsButton}
          </div>
        </div>
      )}
      {selection.selectionMode && renderSelectionBar(false)}
    </header>
  );
}
