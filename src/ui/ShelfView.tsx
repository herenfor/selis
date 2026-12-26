import { Segmented } from "./controls/Segmented";
import { DropdownBackdrop, useDropdownMorph, useDropdownPresence } from "./controls/dropdownMotion";
import type { ShelfLibraryView } from "./libraryLoad";
import { lazy, Suspense, useCallback, useDeferredValue, useEffect, useLayoutEffect, useMemo, useRef, useState } from "react";
import { safeLocalStorage } from "../platform/safeLocalStorage";
import { MENU_CLOSE_MS, menuCloseMs } from "./menuMotion";
import { createPortal } from "react-dom";
import { getShelfMenuPortalHost } from "./shelfMenuPlacement";
import { ShelfGestureTail, type ShelfLongPress } from "./shelfPress";
import {
  groupShelfActions,
  shelfBookActions,
  shelfFolderActions,
  shelfMenuPresentation,
  type ShelfAction,
  type ShelfActionId,
} from "./shelfActions";
import { ShelfActionMenu } from "./ShelfActionMenu";
import type { IllustrationLayout, ReadingMode, Theme } from "../render/settings";
import {
  EMPTY_SHELF_FACETS,
  buildShelfFilterFacets,
  buildShelfFilterIndex,
  compareShelfNumericText,
  filterShelfEntriesByFacets,
  formatEntryCreators,
  sortShelfEntries,
  type ShelfEntry,
  type ShelfSort,
  type ShelfVirtualGroup,
} from "./shelf";
import type { TagEditMode } from "./shelf/bookCatalogStore";
import { ShelfBookInfoDialog } from "./shelfView/ShelfBookInfoDialog";
import { ShelfTagsDialog } from "./shelfView/ShelfTagsDialog";
import { ShelfReadingStatusDialog, type ReadingStatusChoice } from "./shelfView/ShelfReadingStatusDialog";
import { CustomShelfDialog } from "./shelfView/CustomShelfDialog";
import { useCustomShelves } from "../features/shelf/useCustomShelves";
import { onShelfPreferencesRestored, readFolderSort, readShelfDensity, writeFolderSort, writeShelfDensity } from "./shelfView/preferences";
import { useShelfGrouping, useShelfItems } from "./shelfView/useShelfGrouping";
import { ShelfGroupPath, ShelfVirtualGroupCard } from "../features/shelf/ShelfVirtualGroupCard";
import {
  ShelfDragOverlay,
  animateShelfLevelTransition,
  useShelfCardFlip,
  useShelfDragController,
} from "../features/shelf";
import {
  collectSubtreeFolderIdsBottomUp,
  folderCardSelectionState,
  selectableBookIds,
  sortShelfFolders,
  toggleFolderSelection,
} from "./shelfFolderSelection";
import { shelfFolderIndex, shelfFolderPath, type ShelfFolderNode } from "./shelfFolderTree";
import {
  effectiveFolderId,
  emptyOrganization,
  generateFolderId,
  isFavorite,
  type LibraryOrganization,
  type OrganizationCommand,
  type ShelfScope,
} from "./libraryOrganization";
import { legacyThumbnailProvider, type ThumbnailProvider } from "./thumbnail";
import { shelfReadingStatus } from "./shelfProgressDisplay";
import type { CustomThemeControls } from "./useCustomThemes";
import { isShelfCardActionTarget } from "./shelfCardEventScope";
import { getRuntimeCapabilities } from "../platform/runtimeCapabilities";
import { ShelfLetterSlip } from "./readingLetter/ShelfLetterSlip";
import type { ActiveLetterDescriptor } from "./readingLetter/letterSchedule";
import { totalReadingSecondsForBook, type ReadingLogData } from "./readingLetter/readingLogStore";
import type { ReaderTapPreferences } from "./readerTapRegions";
import type { ReaderTapRegionSettings } from "./readerTapRouting";
import { ShelfSettingsPage, type ShelfSettingsOpenRequest, type ShelfSettingsPageProps, type ShelfSettingsSection } from "./ShelfSettingsPage";
import type { useSettingsBackupFlow } from "./settingsBackup/useSettingsBackupFlow";
import { PanelPaintWarmup, usePanelPaintWarmup, type PanelWarmBatch } from "./panelPaintWarmup";
import { InteractionIdleGate } from "../features/reader-runtime/interactionIdleGate";
import {
  EMPTY_SHELF_FILTERS,
  ShelfFilterPanel,
  ShelfFilterSummary,
  shelfFilterCount,
  type ShelfFilters,
} from "./ShelfFilterPanel";
import { ShelfBodySearchDropdown, ShelfBodySearchPage } from "./ShelfBodySearch";
import {
  type SearchIndexProgress,
  type SearchIndexStatus,
  type SearchPanelResult,
  type SearchStatus,
} from "./SearchPanel";
import "./shelfZen.css";
import "./shelfDrag.css";
import { ShelfFolderAddBooksDialog } from "./ShelfFolderAddBooksDialog";
import { useAppUpdateDot } from "./appUpdate/appUpdateStore";
import { cloudSyncNative } from "../platform/cloudSyncNative";
import { useCloudSync, useCloudSyncAttention } from "./cloudSync/cloudSyncStore";
import { useBatchDockFit } from "./batchDockFit";
import { cloudBookUploadBusy, requestCloudBookUpload, useCloudBookUpload } from "./cloudSync/cloudBookUploadStore";
import { cloudBookDownloadBusy, requestCloudBookDownload, useCloudBookDownload } from "./cloudSync/cloudBookDownloadStore";
import { subscribeOpenCloudSyncSettings } from "./cloudSync/cloudBookTransferBus";
import { uiText, useUiText } from "./localization/UiLanguageProvider";
import type { PlainMessageKey } from "./localization/core";
import {
  ArrowLeftIcon,
  BookLogoIcon,
  CheckListIcon,
  CheckSquareIcon,
  ChevronDownIcon,
  CloseIcon,
  DotsVerticalIcon,
  EditIcon,
  ExportIcon,
  CloudDownloadIcon,
  CloudUploadIcon,
  FolderIcon,
  GridIcon,
  LanTransferIcon,
  ListIcon,
  PlusIcon,
  ReadingStatusIcon,
  SearchIcon,
  SettingsIcon,
  ShelfIcon,
  SpatialIcon,
  StarIcon,
  TagIcon,
  TrashIcon,
  shelfActionIcon,
} from "./shelfView/icons";
import { Cover, ShelfCard, ShelfFolderCard } from "./shelfView/cards";
import {
  sameShelfMenuTarget,
  type ShelfMenuOpener,
  type ShelfMenuSession,
  type ShelfMenuTarget,
} from "./shelfView/menuTarget";
export type { ShelfMenuOpener, ShelfMenuTarget } from "./shelfView/menuTarget";
import {
  ShelfAZRail,
  ShelfBrand,
  ShelfEmptyState,
  ShelfImportButton,
  ShelfSelect,
  ShelfTabPickBar,
  getInitialLetter,
  type ShelfSwitchProps,
} from "./shelfView/chrome";
import {
  ShelfCreateFolderDialog,
  ShelfDeleteDialog,
  ShelfDissolveDialog,
  ShelfFolderModal,
  ShelfMoveDialog,
  ShelfRenameDialog,
} from "./shelfView/dialogs";
import { isComposingKey } from "./keyboard";
import { hasDismissOverlay, useDismissLayer } from "./useDismissLayer";
export type { ShelfSwitchProps } from "./shelfView/chrome";
import {
  ShelfFolderTableRow,
  ShelfTableRow,
  ShelfTableScroller,
  useShelfVirtualizer,
} from "./shelfView/geometry";
import { ShelfResumeStage } from "./shelfView/ShelfResumeStage";
export {
  measureShelfGridGeometry,
  measureShelfListGeometry,
  ShelfTableScroller,
} from "./shelfView/geometry";

export type { ShelfScope };
export type ShelfDensity = "comfortable" | "standard" | "compact";
export type ShelfSearchMode = "metadata" | "body";

/**
 * 文件夹/分类实体接口（预留扩展）。
 * 保持未来与单书统一的视图组织形式。
 */
export interface ShelfFolder {
  id: string;
  name: string;
  color?: string;
  icon?: string;
  bookIds: string[];
  createdAtMs: number;
  updatedAtMs: number;
}

export interface ShelfBodySearchProps {
  query: string;
  onQueryChange(query: string): void;
  results: SearchPanelResult[];
  status: SearchStatus;
  processed: number;
  total: number;
  truncated?: boolean;
  errorMessage?: string;
  onSelect(result: SearchPanelResult): void;
  onCancel?(): void;
  navigationBusy?: boolean;
  statusMessage?: string;
  indexStatus?: SearchIndexStatus;
  indexProgress?: SearchIndexProgress;
  onStartIndex?(): void;
  onDeferIndex?(): void;
  onCancelIndex?(): void;
  indexErrorMessage?: string;
  onRebuildIndex?(): void;
  onClearIndex?(): void;
  /** Reserved for the shared index controller's automatic/manual scheduler. */
  concurrencyMode?: "automatic" | "manual";
  concurrency?: number;
  detectedCores?: number;
  recommendedConcurrency?: number;
  onConcurrencyChange?(mode: "automatic" | "manual", value?: number): void;
}

const SpatialShelfView = lazy(() => import("../features/shelf/spatial/SpatialShelfView"));
const VIEW_MODES = [["grid", GridIcon], ["list", ListIcon], ["spatial", SpatialIcon]] as const;
export type ShelfViewMode = typeof VIEW_MODES[number][0];

function parseStoredShelfViewMode(): ShelfViewMode {
  const stored = safeLocalStorage.getItem("epub_shelf_view_mode");
  return stored === "list" || stored === "spatial" ? stored : "grid";
}

export type ShelfStatusTab = "all" | "reading" | "unread" | "finished" | "shelved" | "favorites";

/**
 * What the shelf was showing when it unmounted for the reader. The owner keeps
 * one per shelf space for the app session and replaces it when the space
 * changes; ShelfView reads it on mount and writes it back without re-rendering
 * the owner on every keystroke.
 */
export interface ShelfSessionMemory {
  query: string;
  sort: ShelfSort;
  statusTab: ShelfStatusTab;
}

export function createShelfSessionMemory(): ShelfSessionMemory {
  return { query: "", sort: "recent", statusTab: "all" };
}

export interface ShelfViewProps {
  /** 移动端紧凑模式（由 App 根据 mobileChrome && compact 传入） */
  compact?: boolean;
  entries: ShelfEntry[];
  organization?: LibraryOrganization;
  organizationSettled?: boolean;
  scope?: ShelfScope;
  onScopeChange?(scope: ShelfScope): void;
  /** Keeps search, root sort and status tab across reader round trips (see ShelfSessionMemory). */
  sessionMemory?: ShelfSessionMemory;
  onApplyOrganization?(command: OrganizationCommand): Promise<void>;
  onRefreshBookMetadata?(hashes?: string[]): Promise<number>;
  onUpdateBookTags?(hashes: string[], mode: TagEditMode, tags: string[]): Promise<void>;
  onUpdateBookReadingStatus?(hashes: string[], status: ReadingStatusChoice): Promise<void>;
  /** 全局忙（打开/删除等短操作），书架禁用交互防止重复操作 */
  busy: boolean;
  /** 正在执行从阅读页返回书架的过渡动画，期间暂缓后台预热 */
  returning?: boolean;
  /** 原生书籍导入活动期间：只禁用冲突入口，不禁用阅读与收藏/文件夹操作。 */
  importActive?: boolean;
  /** 存档文件任务活动期间：只禁用重复的文件入口，不阻塞阅读和其他书架操作。 */
  saveFileActive?: boolean;
  /** LAN 会话活动期间禁用书架入口；一份会话结束并重新连接后再次开放。 */
  lanTransferActive?: boolean;
  /** A34 (Windows): copy imports into the library; shown as a checkbox in the import menu. */
  copyToLibrary?: boolean;
  onCopyToLibraryChange?(copy: boolean): void;
  autoSeriesFolder?: boolean;
  onAutoSeriesFolderChange?(enabled: boolean): void;
  /** A34 P2: the library location changed (or a change ended); re-read the shelf. */
  onLibraryLocationChanged?(): void;
  /** 打开共享的设备互传面板，可携带当前批量选择用于“选中书籍”范围。 */
  onOpenLanTransfer?(selectedEntries?: ShelfEntry[]): void;
  theme: Theme;
  onThemeChange(theme: Theme): void;
  customThemes?: CustomThemeControls;
  /** Android 阅读栏电量显示（本机偏好）；未提供时不显示该设置。 */
  batteryIndicatorEnabled?: boolean;
  onBatteryIndicatorChange?(enabled: boolean): void;
  returnPromptAutoHide?: boolean;
  onReturnPromptAutoHideChange?(enabled: boolean): void;
  titlebarAutoHide?: boolean;
  onTitlebarAutoHideChange?(enabled: boolean): void;
  preloadNextChapter?: boolean;
  onPreloadNextChapterChange?(enabled: boolean): void;
  seamlessChapterTurn?: boolean;
  onSeamlessChapterTurnChange?(enabled: boolean): void;
  uiScale?: number;
  onUiScaleChange?(scale: number): void;
  hideReaderSystemStatusBar?: boolean;
  onHideReaderSystemStatusBarChange?(hidden: boolean): void;
  keepScreenOnWhileReading?: boolean;
  onKeepScreenOnWhileReadingChange?(enabled: boolean): void;
  volumeKeyTurn?: boolean;
  onVolumeKeyTurnChange?(enabled: boolean): void;
  volumeKeyReverse?: boolean;
  onVolumeKeyReverseChange?(reverse: boolean): void;
  /** 点击翻页区域（本机偏好，编辑当前设备类别那一份）；未提供时不显示入口。 */
  tapRegions?: ReaderTapRegionSettings;
  onTapRegionsChange?(next: ReaderTapPreferences): void;
  /** 阅读器处于滚动模式：点击翻页设置只在分页模式生效。 */
  tapRegionsScrollMode?: boolean;
  /** 分页版式中的正文插图排版；滚动模式下隐藏。 */
  readingMode?: ReadingMode;
  illustrationLayout?: IllustrationLayout;
  onIllustrationLayoutChange?(layout: IllustrationLayout): void;
  /** 触屏界面（手机和平板）：设置为全屏页，筛选为底部面板。 */
  touchUi?: boolean;
  /** 设置 › 关于 › 诊断日志；未提供时不显示。 */
  onOpenDiagnostics?(): void;
  /** External request to open a settings section (What's New → View Full Credits). */
  settingsOpenRequest?: ShelfSettingsOpenRequest | null;
  onSettingsOpenRequestHandled?(): void;
  /** Replay this release's What's New card from About; absent hides the row. */
  onReopenWhatsNew?(): void;
  /** The library read itself (App owns it): loading and failure replace the empty-shelf invitation. */
  libraryState?: ShelfLibraryView;
  onRetryLibraryLoad?(): void;
  onOpen(id: string): void;
  /**
   * A11: present where reader tabs show. Books open in a new tab from the menu,
   * with Ctrl+click or a middle click; `pick` is the “choose a book for a new
   * tab” step started from the reader's + panel.
   */
  readerTabs?: {
    openIds: ReadonlySet<string>;
    full: boolean;
    max: number;
    onOpenInNewTab(id: string): void;
    pick: { count: number; returnTitle: string | null; onCancel(): void } | null;
  };
  onImport(): void;
  /** Import chosen EPUBs into an open shelf folder; absent imports to the shelf root. */
  onImportIntoFolder?(target: { folderId: string; name: string }): void;
  /** Open folder (sheet first, then folder view) that a window drop files into; null = shelf root. */
  onImportContextChange?(target: { folderId: string; name: string } | null): void;
  /** Folder under an OS file drag (Windows), highlighted like a book drag. */
  externalDropFolderId?: string | null;
  /** Directory import entry; absent hides it. */
  onImportFolder?(): void;
  onImportArchive(): void;
  settingsBackup?: ReturnType<typeof useSettingsBackupFlow>;
  /**
   * `selectedEntries` is handled by App and resolved to 64-bit content hashes
   * before any native job is created. Absent on a shelf without library services.
   */
  onExportArchive?(selectedEntries?: ShelfEntry[]): void;
  /** The title switcher between the library and other shelves; absent shows a plain title. */
  shelfSwitch?: ShelfSwitchProps;
  /**
   * False on a shelf that keeps to itself (the private shelf): settings drop
   * data, sync, library location, the import folder, the index and diagnostics.
   */
  libraryServices?: boolean;
  /** SBE-U: save original EPUB files; no entries means the whole shelf. */
  onExportBooks?(selectedEntries?: ShelfEntry[]): void;
  /** Windows: show the book's file in File Explorer; absent hides the action. */
  onRevealSource?(entry: ShelfEntry): void;
  /** ER-0151: Windows/Android library shelf uploads original files to the connected cloud drive. */
  cloudUpload?: boolean;
  /** ER-0045: move one book into or out of the private shelf; absent hides the action. */
  shelfMove?: { direction: "toPrivate" | "toLibrary"; onMove(entry: ShelfEntry): void };
  /** Legacy v1/v2 JSON import stays secondary on native; Web can leave this undefined and use its existing entry. */
  onImportLegacyArchive?(): void;
  /** ER-0138: single-book KOReader progress import; absent hides the row. */
  onImportKoreader?(): void;
  /** Readest import (books and reading data); absent hides the row. */
  onImportReadest?(): void;
  onDelete(id: string, deleteSourceFiles: boolean): void | Promise<void>;
  /** 批量删除（选中多本时由确认弹窗调用） */
  onDeleteMany(ids: string[], deleteSourceFiles: boolean): void | Promise<void>;
  /** Optional native cache/source-cover bridge; browser compatibility uses ShelfStore. */
  thumbnailProvider?: ThumbnailProvider;
  /** Optional shared library-body search projection; absent keeps the metadata-only shelf. */
  searchMode?: ShelfSearchMode;
  onSearchModeChange?(mode: ShelfSearchMode): void;
  bodySearch?: ShelfBodySearchProps;
  /** 预留接口：文件夹列表扩展 */
  folders?: ShelfFolder[];
  /** 预留接口：当前浏览文件夹 ID（null 为根目录） */
  currentFolderId?: string | null;
  /** 预留接口：打开文件夹回调 */
  onOpenFolder?(folderId: string): void;
  /** 预留接口：批量移动书籍至目标文件夹 */
  onMoveToFolder?(entryIds: string[], targetFolderId: string | null): void;
  /** Optional non-intrusive Option B Reading Letter slip for the normal library shelf. */
  readingLetterSlip?: { letter: ActiveLetterDescriptor; onOpen(): void };
  /** Recorded local reading activity log for displaying per-book reading time in Book Info. */
  readingLog?: ReadingLogData;
}

/* =========================================================================
 * 主书架视图
 * ========================================================================= */


/** 拖书时距可视区上下边缘多少 CSS px 开始自动滚动，及每帧最大滚动量。 */
const EMPTY_SHELF_BOOKS: ShelfEntry[] = [];

/** 书架三档密度的显示名与快捷按钮循环顺序（舒适 → 标准 → 紧凑 → 舒适）。 */
const SHELF_DENSITY_LABEL: Record<ShelfDensity, PlainMessageKey> = {
  comfortable: "shelfMain.density.comfortable",
  standard: "shelfMain.density.standard",
  compact: "shelfMain.density.compact",
};

const NEXT_SHELF_DENSITY: Record<ShelfDensity, ShelfDensity> = {
  comfortable: "standard",
  standard: "compact",
  compact: "comfortable",
};

/** Drawn incrementally once the shelf has painted and interaction is idle (desktop + mobile). */
const SHELF_WARM_BATCHES_DESKTOP: readonly PanelWarmBatch[] = [
  ["shelf-settings"],
  ["shelf-settings-pages"],
  ["shelf-filter"],
];
const SHELF_WARM_BATCHES_TOUCH: readonly PanelWarmBatch[] = [
  ["shelf-settings"],
  ["shelf-settings-pages"],
  ["shelf-filter"],
  ["shelf-action-sheet"],
];
const WARM_MENU_ANCHOR = { left: 0, right: 0, top: 0, bottom: 0 };
const noopShelfWarmVoid = (): void => {};
const noopShelfWarmAction = (_id: ShelfActionId): void => {};
const WARM_ACTION_SHEET_GROUPS = [
  {
    group: "read" as const,
    items: [
      { id: "open" as const, label: " ", icon: null, disabled: false, pending: false },
      { id: "favorite" as const, label: " ", icon: null, disabled: false, pending: false },
    ],
  },
  {
    group: "organize" as const,
    items: [
      { id: "move" as const, label: " ", icon: null, disabled: false, pending: false },
      { id: "manageTags" as const, label: " ", icon: null, disabled: false, pending: false },
    ],
  },
  {
    group: "danger" as const,
    items: [
      { id: "delete" as const, label: " ", icon: null, disabled: false, pending: false },
    ],
  },
];

const FOLDER_TREE_EXPANDED_STORAGE_KEY = "epub_shelf_folder_tree_expanded";

/** A custom shelf belongs to no folder, so grouping runs outside any folder scope. */
const CUSTOM_SHELF_GROUPING_SCOPE: ShelfScope = { type: "all" };

export function ShelfView(props: ShelfViewProps) {
  const { t, tn } = useUiText();
  const { onScopeChange, onApplyOrganization, onExportBooks, onOpen, onRefreshBookMetadata, onRevealSource, readerTabs } = props;
  const organization = useMemo(() => props.organization ?? emptyOrganization(), [props.organization]);
  const [internalScope, setInternalScope] = useState<ShelfScope>(props.scope ?? { type: "root" });
  const scope = props.scope ?? internalScope;
  const setScope = useCallback(
    (s: ShelfScope) => {
      if (onScopeChange) onScopeChange(s);
      else setInternalScope(s);
      setSelectedIds(new Set());
    },
    [onScopeChange]
  );

  const sessionMemory = props.sessionMemory;
  const [query, setQuery] = useState(() => sessionMemory?.query ?? "");
  const [shelfSort, setShelfSort] = useState<ShelfSort>(() => sessionMemory?.sort ?? "recent");
  // 文件夹内（弹窗与全页文件夹）共用一个本机排序；未选过时跟随书架排序，改它不重排根层。
  const [folderSortChoice, setFolderSortChoice] = useState(readFolderSort);
  const folderSort = folderSortChoice ?? shelfSort;
  const chooseFolderSort = useCallback((next: ShelfSort): void => {
    setFolderSortChoice(next);
    writeFolderSort(next);
  }, []);
  const [density, setDensityState] = useState(readShelfDensity);
  const isPrivateSpace = props.shelfSwitch?.active === "private" || props.libraryServices === false;
  const handleEnterCustomShelfChrome = useCallback(() => {
    setFolderMenuOpen(false);
    setStatusTab("all");
    setSelectedIds(new Set());
    setSelectedEmptyFolderIds(new Set());
  }, []);
  const {
    customShelves,
    activeCustomShelfId,
    activeCustomShelf,
    manualCustomShelves,
    customShelfCounts,
    customShelfBooks,
    customShelfDialog,
    setCustomShelfDialog,
    enterCustomShelf,
    leaveCustomShelf,
    saveCustomShelf,
    addBooksToCustomShelves,
    removeBooksFromActiveCustomShelf,
    removeCustomShelf,
    importRestoredCustomShelves,
  } = useCustomShelves({
    entries: props.entries,
    organization,
    migrationReady: (props.organizationSettled ?? true) && (props.libraryState ? props.libraryState.kind === "ready" : true),
    isPrivateSpace,
    onApplyOrganization,
    onEnterShelf: handleEnterCustomShelfChrome,
  });
  useEffect(() => onShelfPreferencesRestored(({ shelfDensity, folderSort, customShelves: restored }) => {
    setDensityState(shelfDensity);
    setFolderSortChoice(folderSort);
    // A backup written before saved shelves existed carries none: keep the local ones.
    if (Array.isArray(restored)) importRestoredCustomShelves(restored);
  }), [importRestoredCustomShelves]);
  const [viewMode, setViewMode] = useState<ShelfViewMode>(parseStoredShelfViewMode);
  const [statusTab, setStatusTab] = useState<ShelfStatusTab>(() => sessionMemory?.statusTab ?? "all");
  useEffect(() => {
    if (!sessionMemory) return;
    sessionMemory.query = query;
    sessionMemory.sort = shelfSort;
    sessionMemory.statusTab = statusTab;
  }, [sessionMemory, query, shelfSort, statusTab]);
  const [folderMenuOpen, setFolderMenuOpen] = useState(false);
  const folderMenuPresence = useDropdownPresence(folderMenuOpen);
  const folderDropdownRef = useRef<HTMLDivElement | null>(null);
  const folderPopoverRef = useRef<HTMLDivElement | null>(null);
  const folderDropdownButton = useRef<HTMLButtonElement>(null);
  useDropdownMorph(folderPopoverRef, {
    open: folderMenuPresence.present,
    closing: folderMenuPresence.closing,
    openUp: false,
  });

  useEffect(() => {
    if (!folderMenuOpen) return;
    const handleClickOutside = (e: MouseEvent) => {
      if (!folderDropdownRef.current?.contains(e.target as Node)) {
        setFolderMenuOpen(false);
      }
    };
    document.addEventListener("mousedown", handleClickOutside);
    return () => {
      document.removeEventListener("mousedown", handleClickOutside);
    };
  }, [folderMenuOpen]);

  const quickInputRef = useRef<HTMLInputElement | null>(null);

  const [settingsOpen, setSettingsOpen] = useState(false);
  // Two frames after mount the shelf has painted; warm-ups start only then.
  const [shelfPainted, setShelfPainted] = useState(false);
  useEffect(() => {
    const frames = typeof window.requestAnimationFrame === "function";
    const schedule = frames
      ? window.requestAnimationFrame
      : ((callback: FrameRequestCallback) => window.setTimeout(() => callback(Date.now()), 0));
    const cancel = frames ? window.cancelAnimationFrame : window.clearTimeout;
    let second = 0;
    const first = schedule(() => { second = schedule(() => setShelfPainted(true)); });
    return () => { cancel(first); cancel(second); };
  }, []);
  // The gear carries both the update dot and a sync failure that needs the user.
  const appUpdateDot = useAppUpdateDot();
  const syncAttention = useCloudSyncAttention();
  const updateDot = appUpdateDot || syncAttention;
  const settingsLabel = [t("shelfSettings.title"), ...(appUpdateDot ? [t("about.update.dot")] : []),
    ...(syncAttention ? [t("cloudSync.attention")] : [])].join(" · ");
  const [settingsSection, setSettingsSection] = useState<ShelfSettingsSection | undefined>(undefined);
  // The What's New card may ask for Settings › About with Thanks & Sponsors already open.
  const [sponsorsOpenRequest, setSponsorsOpenRequest] = useState<{ sponsorsOpen: boolean; nonce: number } | null>(null);
  const [filterOpen, setFilterOpen] = useState(false);
  const [spatialToolsHost, setSpatialToolsHost] = useState<HTMLDivElement | null>(null);
  const [bodySearchOpen, setBodySearchOpen] = useState(false);
  const filterButtonRef = useRef<HTMLButtonElement | null>(null);
  const searchBoxRef = useRef<HTMLDivElement | null>(null);
  const [filters, setFilters] = useState<ShelfFilters>(EMPTY_SHELF_FILTERS);
  const [selectionMode, setSelectionMode] = useState(false);
  const spatial = viewMode === "spatial" && !selectionMode;
  const flatMode = viewMode === "list" ? "list" : "grid";
  // ER-0151: the upload/download panels (not their collapsed cards) take back presses; running jobs disable conflicting transfers.
  const cloudSync = useCloudSync();
  const cloudUpload = useCloudBookUpload();
  const cloudDownload = useCloudBookDownload();
  const [emptyCloudLoading, setEmptyCloudLoading] = useState(false);
  const [missingBookChoice, setMissingBookChoice] = useState<ShelfEntry | null>(null);
  const cloudUploadOpen = Boolean(props.cloudUpload) && cloudUpload.panel.kind !== "closed" && !cloudUpload.collapsed;
  const cloudDownloadOpen = Boolean(props.cloudUpload) && cloudDownload.panel.kind !== "closed" && !cloudDownload.collapsed;
  const cloudUploadRunning = cloudBookUploadBusy(cloudUpload);
  const cloudDownloadRunning = cloudBookDownloadBusy(cloudDownload);
  const cloudTransferRunning = cloudUploadRunning || cloudDownloadRunning;
  const [dockClosing, setDockClosing] = useState(false);
  const [selectedIds, setSelectedIds] = useState<Set<string>>(new Set());
  const [selectedEmptyFolderIds, setSelectedEmptyFolderIds] = useState<Set<string>>(new Set());
  const [deleteTargetIds, setDeleteTargetIds] = useState<string[] | null>(null);
  const [deleteTargetFolderIds, setDeleteTargetFolderIds] = useState<string[] | null>(null);
  const [batchDissolvingFolders, setBatchDissolvingFolders] = useState(false);
  // 新建位置由入口决定：根层、当前文件夹内或移动/导入预览里选中的位置。
  const [createFolderOpen, setCreateFolderOpen] = useState<{ parentId: string | null } | null>(null);
  const [renameFolderTarget, setRenameFolderTarget] = useState<{ id: string; name: string } | null>(null);
  const [moveFolderTarget, setMoveFolderTarget] = useState<{ id: string; name: string } | null>(null);
  const [dissolveFolderTarget, setDissolveFolderTarget] = useState<{ id: string; name: string } | null>(null);
  const [moveDialogTargetIds, setMoveDialogTargetIds] = useState<string[] | null>(null);
  const [infoId, setInfoId] = useState<string | null>(null);
  const [tagTargetIds, setTagTargetIds] = useState<string[] | null>(null);
  const [statusTargetIds, setStatusTargetIds] = useState<string[] | null>(null);
  const [deleteTargetsClosing, setDeleteTargetsClosing] = useState(false);
  const [toastLetter, setToastLetter] = useState<string | null>(null);
  const toastTimerRef = useRef<number | null>(null);
  const pendingLetterTargetRef = useRef<{ targetIndex: number; targetId: string | null } | null>(null);
  const shelfViewRef = useRef<HTMLDivElement | null>(null);

  const isCompactMobile = !!props.compact;
  // ER-0158: the desktop dock steps down (no count, then compact buttons) instead of running off a narrow window.
  const batchDockRef = useRef<HTMLDivElement | null>(null);
  const batchDockKey = [
    t("shelfMain.dock.hint"),
    selectedIds.size + selectedEmptyFolderIds.size,
    selectedIds.size > 0,
    selectedEmptyFolderIds.size > 0,
    Boolean(props.onExportArchive),
    Boolean(onExportBooks),
    Boolean(getRuntimeCapabilities().supportsLanTransfer && props.onOpenLanTransfer),
    Boolean(props.cloudUpload),
    Boolean(props.onUpdateBookTags),
    Boolean(props.onUpdateBookReadingStatus),
    Boolean(props.libraryServices !== false && customShelves.some((shelf) => shelf.kind === "manual")),
  ].join("|");
  useBatchDockFit(batchDockRef, (selectionMode || dockClosing) && !isCompactMobile && !props.touchUi, batchDockKey);
  const [coarsePointer] = useState(() => {
    try {
      return window.matchMedia?.("(pointer: coarse)").matches === true;
    } catch {
      return false;
    }
  });
  // 无悬停能力的设备从一开始就按触屏处理悬停样式；之后跟随实际输入切换。
  const [initialShelfInput] = useState<"touch" | undefined>(() => {
    try {
      return window.matchMedia?.("(hover: none)").matches === true ? "touch" : undefined;
    } catch {
      return undefined;
    }
  });
  // Without a library state (tests, older hosts) the list is taken as already read.
  const library: ShelfLibraryView = props.libraryState ?? { kind: "ready", refreshError: null };
  const emptyShelfHint = getRuntimeCapabilities().platform === "android"
    ? t("shelfMain.empty.hint.android")
    : t("shelfMain.empty.hint.desktop");
  const [categoryMenuOpen, setCategoryMenuOpen] = useState(false);
  const categoryMenuPresence = useDropdownPresence(categoryMenuOpen);
  const categoryDropdownRef = useRef<HTMLDivElement | null>(null);
  const categoryPopoverRef = useRef<HTMLDivElement | null>(null);
  useDropdownMorph(categoryPopoverRef, {
    open: categoryMenuPresence.present,
    closing: categoryMenuPresence.closing,
    openUp: false,
  });

  const [folderActiveMoreOpen, setFolderActiveMoreOpen] = useState(false);
  const folderActiveMorePresence = useDropdownPresence(folderActiveMoreOpen);
  const folderActiveMoreRef = useRef<HTMLDivElement | null>(null);
  const folderActiveMoreMenuRef = useRef<HTMLDivElement | null>(null);
  const folderActiveMoreButton = useRef<HTMLButtonElement>(null);
  useDropdownMorph(folderActiveMoreMenuRef, {
    open: folderActiveMorePresence.present,
    closing: folderActiveMorePresence.closing,
    openUp: false,
  });
  const closeFolderActiveMore = () => {
    folderActiveMoreButton.current?.focus({ preventScroll: true });
    setFolderActiveMoreOpen(false);
  };

  // 下拉树展开状态只存本机；默认展开到当前路径，用户手动收起后保持。
  const [folderTreeExpanded, setFolderTreeExpanded] = useState<Record<string, boolean>>(() => {
    try {
      const stored = localStorage.getItem(FOLDER_TREE_EXPANDED_STORAGE_KEY);
      const parsed = stored ? JSON.parse(stored) as unknown : null;
      return parsed !== null && typeof parsed === "object" && !Array.isArray(parsed)
        ? parsed as Record<string, boolean>
        : {};
    } catch {
      return {};
    }
  });
  const setFolderTreeOpen = useCallback((folderId: string, open: boolean): void => {
    setFolderTreeExpanded((current) => {
      const next = { ...current, [folderId]: open };
      try {
        localStorage.setItem(FOLDER_TREE_EXPANDED_STORAGE_KEY, JSON.stringify(next));
      } catch { /* Keep the in-memory expansion state. */ }
      return next;
    });
  }, []);

  useDismissLayer(categoryMenuOpen, () => setCategoryMenuOpen(false));
  useDismissLayer(folderMenuOpen, () => setFolderMenuOpen(false));
  useDismissLayer(folderActiveMoreOpen, closeFolderActiveMore);


  useEffect(() => {
    if (!categoryMenuOpen) return;
    const onDown = (e: MouseEvent | PointerEvent) => {
      if (!categoryDropdownRef.current?.contains(e.target as Node)) {
        setCategoryMenuOpen(false);
      }
    };
    document.addEventListener("pointerdown", onDown);
    return () => {
      document.removeEventListener("pointerdown", onDown);
    };
  }, [categoryMenuOpen]);

  useEffect(() => {
    if (!folderActiveMoreOpen) return;
    const onDown = (e: MouseEvent | PointerEvent) => {
      if (!folderActiveMoreRef.current?.contains(e.target as Node)) {
        setFolderActiveMoreOpen(false);
      }
    };
    document.addEventListener("pointerdown", onDown);
    return () => {
      document.removeEventListener("pointerdown", onDown);
    };
  }, [folderActiveMoreOpen]);

  const handleTouchLongPressSelect = useCallback((id: string): void => {
    setSelectedIds(new Set([id]));
    setDockClosing(false);
    setSelectionMode(true);
  }, []);

  // ---- 书架唯一的操作菜单：三点、右键、触屏长按文件夹都由这里接管 ----
  const [menu, setMenu] = useState<ShelfMenuSession | null>(null);
  const [menuClosing, setMenuClosing] = useState(false);
  const [menuPending, setMenuPending] = useState<{ token: number; action: ShelfActionId } | null>(null);
  const [menuError, setMenuError] = useState<{ token: number; text: string } | null>(null);
  const menuRef = useRef(menu);
  menuRef.current = menu;
  const menuTokenRef = useRef(0);
  const menuCloseTimerRef = useRef<number | null>(null);
  const menuPendingRef = useRef(menuPending);
  menuPendingRef.current = menuPending;

  const clearMenuCloseTimer = useCallback((): void => {
    if (menuCloseTimerRef.current === null) return;
    window.clearTimeout(menuCloseTimerRef.current);
    menuCloseTimerRef.current = null;
  }, []);

  /** Closes the current menu; a menu opened meanwhile is never unmounted by this timer. */
  const closeMenu = useCallback((options?: { restoreFocus?: boolean; immediate?: boolean }): void => {
    const current = menuRef.current;
    if (!current) return;
    if (options?.restoreFocus !== false && current.trigger?.isConnected) {
      current.trigger.focus({ preventScroll: true });
    }
    if (options?.immediate) {
      clearMenuCloseTimer();
      menuRef.current = null;
      setMenu(null);
      setMenuClosing(false);
      return;
    }
    if (menuCloseTimerRef.current !== null) return;
    setMenuClosing(true);
    const token = current.token;
    menuCloseTimerRef.current = window.setTimeout(() => {
      menuCloseTimerRef.current = null;
      if (menuRef.current?.token !== token) return;
      menuRef.current = null;
      setMenu(null);
      setMenuClosing(false);
    }, menuCloseMs());
  }, [clearMenuCloseTimer]);

  const requestMenu = useCallback((target: ShelfMenuTarget, opener: ShelfMenuOpener): void => {
    const current = menuRef.current;
    if (opener.toggle && current && menuCloseTimerRef.current === null && sameShelfMenuTarget(current.target, target)) {
      closeMenu();
      return;
    }
    // 新菜单直接接管：关闭中的旧菜单立即让位，它的定时器不会再卸载新菜单。
    clearMenuCloseTimer();
    const rect = opener.point
      ? { left: opener.point.x, right: opener.point.x, top: opener.point.y, bottom: opener.point.y }
      : opener.trigger?.getBoundingClientRect() ?? { left: 0, right: 0, top: 0, bottom: 0 };
    const session: ShelfMenuSession = {
      token: ++menuTokenRef.current,
      target,
      presentation: shelfMenuPresentation(opener.pointerType, coarsePointer),
      anchor: { left: rect.left, right: rect.right, top: rect.top, bottom: rect.bottom },
      trigger: opener.trigger,
      focusFirstItem: opener.keyboard,
    };
    menuRef.current = session;
    setMenu(session);
    setMenuClosing(false);
    setMenuError(null);
  }, [clearMenuCloseTimer, closeMenu, coarsePointer]);

  const dismissMenu = useCallback((): void => closeMenu(), [closeMenu]);

  useEffect(() => clearMenuCloseTimer, [clearMenuCloseTimer]);

  const deleteCloseTimerRef = useRef<number | null>(null);
  const handleCancelDelete = useCallback(() => {
    if (deleteCloseTimerRef.current !== null) return;
    setDeleteTargetsClosing(true);
    deleteCloseTimerRef.current = window.setTimeout(() => {
      deleteCloseTimerRef.current = null;
      setDeleteTargetIds(null);
      setDeleteTargetFolderIds(null);
      setDeleteTargetsClosing(false);
    }, MENU_CLOSE_MS);
  }, []);

  /** A new confirmation takes over a closing one instead of being cleared by its timer. */
  const requestDelete = useCallback((ids: string[], folderIds: string[] = []): void => {
    if (ids.length === 0 && folderIds.length === 0) return;
    if (deleteCloseTimerRef.current !== null) {
      window.clearTimeout(deleteCloseTimerRef.current);
      deleteCloseTimerRef.current = null;
    }
    setDeleteTargetsClosing(false);
    setDeleteTargetIds(ids.length > 0 ? ids : null);
    setDeleteTargetFolderIds(folderIds.length > 0 ? folderIds : null);
  }, []);

  // 全局快捷键：按 / 键聚焦快速书名过滤框。
  useEffect(() => {
    const onKeyDown = (e: KeyboardEvent) => {
      if (isComposingKey(e) || hasDismissOverlay()) return;
      if (e.key === "/" && !e.ctrlKey && !e.metaKey && !e.altKey) {
        const target = e.target as HTMLElement | null;
        const tag = target?.tagName?.toLowerCase();
        if (tag !== "input" && tag !== "textarea" && tag !== "select" && !target?.isContentEditable) {
          e.preventDefault();
          quickInputRef.current?.focus();
          quickInputRef.current?.select();
        }
      }
    };
    window.addEventListener("keydown", onKeyDown);
    return () => window.removeEventListener("keydown", onKeyDown);
  }, []);

  const setDensity = useCallback((next: ShelfDensity) => {
    setDensityState(next);
    writeShelfDensity(next);
  }, []);

  const handleViewModeChange = useCallback((mode: ShelfViewMode) => {
    setViewMode(mode);
    safeLocalStorage.setItem("epub_shelf_view_mode", mode);
  }, []);

  // 文件夹弹窗状态（手机拟物居中展开弹窗）
  const [activeFolderModal, setActiveFolderModal] = useState<{
    folderId: string;
    originRect?: DOMRect;
  } | null>(null);
  const [folderModalClosing, setFolderModalClosing] = useState(false);
  const folderModalClosingRef = useRef(false);
  const activeFolderModalRef = useRef(activeFolderModal);
  activeFolderModalRef.current = activeFolderModal;
  const folderModalRef = useRef<HTMLDivElement>(null);

  const [pendingMergeIds, setPendingMergeIds] = useState<string[] | null>(null);

  const entriesRef = useRef(props.entries);
  entriesRef.current = props.entries;

  // 弹层与菜单只按稳定 id 指向书：每次渲染从当前真实资料取对象，书不在了就安全关闭。
  const entriesById = useMemo(() => new Map(props.entries.map((entry) => [entry.id, entry])), [props.entries]);
  const entriesByIdRef = useRef(entriesById);
  entriesByIdRef.current = entriesById;
  const resolveEntries = useCallback((ids: string[] | null): ShelfEntry[] | null => {
    if (!ids) return null;
    const found = ids.flatMap((id) => entriesById.get(id) ?? []);
    return found.length > 0 ? found : null;
  }, [entriesById]);
  const deleteTargets = useMemo(() => resolveEntries(deleteTargetIds), [resolveEntries, deleteTargetIds]);
  const moveDialogTargets = useMemo(() => resolveEntries(moveDialogTargetIds), [resolveEntries, moveDialogTargetIds]);
  const infoEntry = infoId && entriesById.get(infoId);
  const tagTargets = useMemo(() => resolveEntries(tagTargetIds), [resolveEntries, tagTargetIds]);
  const statusTargets = useMemo(() => resolveEntries(statusTargetIds), [resolveEntries, statusTargetIds]);
  const pendingMergeBooks = useMemo(() => resolveEntries(pendingMergeIds), [resolveEntries, pendingMergeIds]);
  useEffect(() => {
    if (deleteTargetIds && !deleteTargets) setDeleteTargetIds(null);
    if (infoId && !infoEntry) setInfoId(null);
    if (moveDialogTargetIds && !moveDialogTargets) setMoveDialogTargetIds(null);
    if (pendingMergeIds && (pendingMergeBooks?.length ?? 0) < pendingMergeIds.length) {
      // 合并的一本已离开书架：放弃这次合并，不对旧对象建文件夹。
      setPendingMergeIds(null);
      setCreateFolderOpen(null);
    }
  }, [deleteTargetIds, deleteTargets, infoId, infoEntry, moveDialogTargetIds, moveDialogTargets, pendingMergeIds, pendingMergeBooks]);

  /** Swallows only the click dispatched with the pointerup that ended a drag. */
  const dragJustEndedRef = useRef(false);
  const markDragEnded = useCallback((): void => {
    dragJustEndedRef.current = true;
    window.setTimeout(() => { dragJustEndedRef.current = false; }, 0);
  }, []);

  /** The click ending a gesture whose long press acted reaches no card, even if books moved under the finger. */
  const [gestureTail] = useState(() => new ShelfGestureTail());
  const armGestureTail = useCallback((): void => gestureTail.arm(), [gestureTail]);

  const menuButtonRef = useRef<HTMLButtonElement | null>(null);

  // 一次树投影供导航、下拉、移动选择共用；parent/depth 都来自包一的确定性投影。
  const folderCrumbsRef = useRef<HTMLElement | null>(null);
  const folderIndex = useMemo(() => shelfFolderIndex(organization), [organization]);
  const activeFolders = useMemo(() => {
    return [...folderIndex.byId.values()]
      .map((node) => ({ id: node.id, name: node.name, parentId: node.parentId, depth: node.depth }))
      .sort((a, b) => compareShelfNumericText(a.name, b.name));
  }, [folderIndex]);

  // 自愈：如果当前文件夹 scope 已被解散或不存在，自动切回根目录
  useEffect(() => {
    if (scope.type === "folder" && !activeFolders.some((f) => f.id === scope.folderId)) {
      setScope({ type: "root" });
    }
  }, [scope, activeFolders, setScope]);

  const currentFolder = scope.type === "folder" ? folderIndex.byId.get(scope.folderId) : undefined;
  const currentFolderPath = useMemo(
    () => (scope.type === "folder" && currentFolder ? shelfFolderPath(organization, currentFolder.id) : []),
    [organization, scope, currentFolder],
  );
  const currentFolderDepth = currentFolder?.depth ?? 0;
  const currentFolderId = currentFolder?.id ?? null;
  const currentFolderParentId = currentFolder?.parentId ?? null;
  const parentFolder = currentFolderPath.at(-2) ?? null;
  const currentFolderLevelFive = currentFolderDepth >= 5;
  const folderLevelLimit = currentFolderLevelFive
    ? t("shelfMain.folder.levelFive.hint")
    : "";

  // Imports started inside a folder file their books there; the open sheet wins over the folder view.
  const modalFolder = activeFolderModal ? activeFolders.find((f) => f.id === activeFolderModal.folderId) : undefined;
  const importContextId = (modalFolder ?? currentFolder)?.id;
  const importContextName = (modalFolder ?? currentFolder)?.name;
  const { onImport, onImportIntoFolder, onImportContextChange } = props;
  useEffect(() => {
    if (!onImportContextChange) return;
    onImportContextChange(importContextId !== undefined && importContextName !== undefined
      ? { folderId: importContextId, name: importContextName }
      : null);
    return () => onImportContextChange(null);
  }, [importContextId, importContextName, onImportContextChange]);
  const importInto = useCallback((folder: { id: string; name: string } | undefined): void => {
    if (folder && onImportIntoFolder) onImportIntoFolder({ folderId: folder.id, name: folder.name });
    else onImport();
  }, [onImport, onImportIntoFolder]);
  const importHere = useCallback((): void => importInto(currentFolder), [currentFolder, importInto]);
  const importTargetName = currentFolder && props.onImportIntoFolder ? currentFolder.name : undefined;
  const onOpenLanTransfer = props.onOpenLanTransfer;
  const openLanTransferFromImport = useMemo(
    () => getRuntimeCapabilities().supportsLanTransfer && onOpenLanTransfer ? () => onOpenLanTransfer() : undefined,
    [onOpenLanTransfer],
  );
  // Same rule as the 设置 → 数据与备份 row: a running transfer can always be reopened.
  const lanTransferImportDisabled = !props.lanTransferActive && Boolean(props.saveFileActive);
  const [addBooksFolder, setAddBooksFolder] = useState<{ id: string; name: string } | null>(null);

  const { folderBooksMap, folderSubtreeBooksMap, unclassifiedBooks, favoriteBooks } = useMemo(() => {
    const folderMap = new Map<string, ShelfEntry[]>();
    for (const f of folderIndex.byId.values()) {
      folderMap.set(f.id, []);
    }
    const unclassified: ShelfEntry[] = [];
    const favorites: ShelfEntry[] = [];

    for (const entry of props.entries) {
      const hash = entry.contentHash ?? entry.id;
      const fId = effectiveFolderId(organization, hash);
      if (fId && folderMap.has(fId)) {
        folderMap.get(fId)!.push(entry);
      } else {
        unclassified.push(entry);
      }

      if (isFavorite(organization, hash)) {
        favorites.push(entry);
      }
    }
    // Books inside a folder follow the shelf sort too; the first one represents the folder.
    for (const [id, books] of folderMap) folderMap.set(id, sortShelfEntries(books, shelfSort));

    // 文件夹卡片的数量/封面/批量选择/导出都含子孙书，按 contentHash 去重。
    // 一次后序遍历复用同一份直属结果，避免每张卡片各自递归。
    const subtree = new Map<string, ShelfEntry[]>();
    const collect = (folderId: string): ShelfEntry[] => {
      const cached = subtree.get(folderId);
      if (cached) return cached;
      const own = folderMap.get(folderId) ?? [];
      const seen = new Set(own.map((entry) => entry.contentHash ?? entry.id));
      const books = [...own];
      for (const child of folderIndex.childrenByParent.get(folderId) ?? []) {
        for (const book of collect(child.id)) {
          const hash = book.contentHash ?? book.id;
          if (seen.has(hash)) continue;
          seen.add(hash);
          books.push(book);
        }
      }
      const sorted = sortShelfEntries(books, shelfSort);
      subtree.set(folderId, sorted);
      return sorted;
    };
    for (const id of folderIndex.byId.keys()) collect(id);
    return {
      folderBooksMap: folderMap,
      folderSubtreeBooksMap: subtree,
      unclassifiedBooks: unclassified,
      favoriteBooks: favorites,
    };
  }, [organization, props.entries, folderIndex, shelfSort]);

  const bookExportDisabled = Boolean(props.busy || props.saveFileActive || props.lanTransferActive);
  const handleExportFolderBooks = useCallback((folderId: string): void => {
    const books = folderSubtreeBooksMap.get(folderId) ?? [];
    if (books.length > 0) onExportBooks?.(books);
  }, [folderSubtreeBooksMap, onExportBooks]);

  const scopedFolderBooks = spatial ? folderSubtreeBooksMap : folderBooksMap;
  const brandCustomShelves = useMemo(() => ({
    shelves: customShelves.map((shelf) => ({
      id: shelf.id,
      name: shelf.name,
      kind: shelf.kind,
      count: customShelfCounts?.get(shelf.id),
    })),
    activeId: isPrivateSpace ? null : activeCustomShelfId,
    libraryCount: isPrivateSpace ? undefined : props.entries.length,
    onSelectLibrary: leaveCustomShelf,
    onSelectShelf: enterCustomShelf,
    onCreate: isPrivateSpace ? undefined : () => setCustomShelfDialog({ mode: "create" }),
    onEdit: isPrivateSpace ? undefined : (shelfId: string) => setCustomShelfDialog({ mode: "edit", shelfId }),
  }), [activeCustomShelfId, customShelfCounts, customShelves, enterCustomShelf, isPrivateSpace, leaveCustomShelf, props.entries.length, setCustomShelfDialog]);
  const source = customShelfBooks ?? (scope.type === "folder" ? scopedFolderBooks.get(scope.folderId) ?? EMPTY_SHELF_BOOKS
    : scope.type === "favorites" ? favoriteBooks : props.entries);
  const grouping = useShelfGrouping(activeCustomShelf ? CUSTOM_SHELF_GROUPING_SCOPE : scope, source, spatial);
  const { groupBy, active: activeVirtualGroup, books: statusSource, levelKey } = grouping;
  const inSeries = activeVirtualGroup?.groupBy === "series";
  const sort = inSeries ? grouping.seriesSort : scope.type === "folder" && !activeCustomShelf ? folderSort : shelfSort;
  const setSort = inSeries ? grouping.setSeriesSort : scope.type === "folder" && !activeCustomShelf ? chooseFolderSort : setShelfSort;
  // Level 3 状态分流计数
  const { allCount, readingCount, unreadCount, finishedCount, shelvedCount, favoriteCount } = useMemo(() => {
    const source = statusSource;
    let read = 0;
    let unread = 0;
    let finished = 0;
    let shelved = 0;
    let fav = 0;
    for (const entry of source) {
      const hash = entry.contentHash ?? entry.id;
      if (isFavorite(organization, hash)) fav++;
      const status = shelfReadingStatus(entry);
      if (status === "finished") {
        finished++;
      } else if (status === "shelved") {
        shelved++;
      } else if (status === "reading") {
        read++;
      } else {
        unread++;
      }
    }
    return {
      allCount: source.length,
      readingCount: read,
      unreadCount: unread,
      finishedCount: finished,
      shelvedCount: shelved,
      favoriteCount: fav,
    };
  }, [statusSource, organization]);

  const categoryLabels = useMemo<Record<ShelfStatusTab, string>>(() => ({
    all: t("shelfMain.category.all"),
    reading: t("shelfMain.category.reading"),
    unread: t("shelfMain.category.unread"),
    finished: t("shelfMain.category.finished"),
    shelved: t("shelfMain.category.shelved"),
    favorites: t("shelfMain.category.favorites"),
  }), [t]);

  const categoryCounts = useMemo<Record<ShelfStatusTab, number>>(() => ({
    all: allCount,
    reading: readingCount,
    unread: unreadCount,
    finished: finishedCount,
    shelved: shelvedCount,
    favorites: favoriteCount,
  }), [allCount, readingCount, unreadCount, finishedCount, shelvedCount, favoriteCount]);

  // P1-05: 书架搜索框引入 useDeferredValue，输入框零卡顿、后台平滑更新匹配列表。
  const deferredQuery = useDeferredValue(query);
  const searching = deferredQuery.trim() !== "";
  // Only the unfiltered folder root hides filed books. Search and virtual groups span folders.
  const scopedCandidateBooks = !activeCustomShelf && scope.type === "root" && groupBy === "folder" && !searching && !spatial
    ? unclassifiedBooks : statusSource;

  // 结合 Level 3 状态胶囊的分流筛选
  const statusFilteredBooks = useMemo(() => {
    const base = statusSource;
    switch (statusTab) {
      case "reading":
        return base.filter((e) => shelfReadingStatus(e) === "reading");
      case "unread":
        return base.filter((e) => shelfReadingStatus(e) === "unread");
      case "finished":
        return base.filter((e) => shelfReadingStatus(e) === "finished");
      case "shelved":
        return base.filter((e) => shelfReadingStatus(e) === "shelved");
      case "favorites":
        return base === props.entries ? favoriteBooks : base.filter(e => isFavorite(organization, e.contentHash ?? e.id));
      case "all":
      default:
        return scopedCandidateBooks;
    }
  }, [statusTab, statusSource, scopedCandidateBooks, organization, favoriteBooks, props.entries]);

  // P1-05: 预构建索引与按键检索解耦；搜索按键不再重跑全库 NFKC 与时间分段；筛选面板关闭且无筛选条件时跳过 facet 聚合。
  const shelfFilterIndex = useMemo(
    () => buildShelfFilterIndex(statusFilteredBooks),
    [statusFilteredBooks],
  );
  const filterSelection = useMemo(
    () => ({
      authors: [...filters.authors],
      series: [...filters.series],
      tags: [...filters.tags],
      subjects: [...filters.subjects],
      titles: [...filters.titles],
      timeSegments: [...filters.saved],
      languages: [...filters.languages],
      query: deferredQuery,
    }),
    [filters, deferredQuery],
  );
  const activeFilterCount = shelfFilterCount(filters);
  const filteredEntries = useMemo(() => {
    const matches = filterShelfEntriesByFacets(shelfFilterIndex, filterSelection);
    if (!spatial || scope.type !== "folder") return matches;
    // Prefer direct matches, falling back to matching descendants in a grouping folder.
    const direct = matches.filter(e => effectiveFolderId(organization, e.contentHash ?? e.id) === scope.folderId);
    return direct.length ? direct : matches;
  }, [shelfFilterIndex, filterSelection, spatial, scope, organization]);
  const filterFacets = useMemo(
    () => (filterOpen || activeFilterCount > 0 ? buildShelfFilterFacets(shelfFilterIndex, filterSelection) : EMPTY_SHELF_FACETS),
    [filterOpen, activeFilterCount, shelfFilterIndex, filterSelection],
  );
  const { visible, items } = useShelfItems(filteredEntries, grouping.mode, sort);
  const folderNameByBookId = useMemo(() => {
    const names = new Map<string, string>();
    if (!spatial) return names;
    for (const entry of visible) {
      const id = effectiveFolderId(organization, entry.contentHash ?? entry.id);
      const folder = id && folderIndex.byId.get(id);
      if (folder) names.set(entry.id, folder.name);
    }
    return names;
  }, [spatial, visible, organization, folderIndex]);

  /** Status tab or drawer facets narrow the list (the query is reported separately). */
  const narrowedByFilters = statusTab !== "all" || activeFilterCount > 0;
  const clearShelfFilters = (): void => {
    setStatusTab("all");
    setFilters(EMPTY_SHELF_FILTERS);
  };

  // 打开文件夹只列直属子文件夹；根层仍是根文件夹卡片的原有逻辑。
  const visibleFolders = useMemo(() => {
    // A saved shelf lists books only: folder cards belong to the folder scope.
    if (activeCustomShelf || groupBy !== "folder" || activeVirtualGroup) return [];
    if (scope.type !== "root" && scope.type !== "folder") return [];
    if (statusTab !== "all") return [];
    const parentId = scope.type === "folder" ? scope.folderId : null;
    const q = deferredQuery.trim().normalize("NFKC").toLocaleLowerCase();
    const siblings = folderIndex.childrenByParent.get(parentId) ?? [];
    const matched = q ? siblings.filter((f) => f.name.normalize("NFKC").toLocaleLowerCase().includes(q)) : siblings;
    return sortShelfFolders(matched, folderSubtreeBooksMap, sort);
  }, [activeCustomShelf, scope, statusTab, folderIndex, deferredQuery, folderSubtreeBooksMap, sort, groupBy, activeVirtualGroup]);

  // 网格视图里文件夹和书排在同一个网格：文件夹在前，书紧跟其后；列表视图的文件夹行仍在书行之前。
  const gridFolderCount = !spatial && flatMode === "grid" ? visibleFolders.length : 0;

  // 下拉树按当前路径默认展开；用户在本机收起后保持，不写入同步存档。
  const folderTreeRows = useMemo(() => {
    const pathIds = new Set(currentFolderPath.map((node) => node.id));
    const rows: Array<{
      node: ShelfFolderNode;
      depth: number;
      hasChildren: boolean;
      expanded: boolean;
      current: boolean;
    }> = [];
    const walk = (parentId: string | null, depth: number): void => {
      for (const node of folderIndex.childrenByParent.get(parentId) ?? []) {
        const hasChildren = (folderIndex.childrenByParent.get(node.id)?.length ?? 0) > 0;
        const expanded = folderTreeExpanded[node.id] ?? pathIds.has(node.id);
        rows.push({
          node,
          depth,
          hasChildren,
          expanded,
          current: scope.type === "folder" && scope.folderId === node.id,
        });
        if (hasChildren && expanded) walk(node.id, depth + 1);
      }
    };
    walk(null, 0);
    return rows;
  }, [currentFolderPath, folderIndex, folderTreeExpanded, scope]);

  useEffect(() => {
    // Narrow/mobile bars scroll horizontally; always start with the current
    // folder in view instead of its ancestors. Resizing into a narrow window
    // must also reveal it, so observe the bar itself.
    const node = folderCrumbsRef.current;
    if (!node) return;
    const revealCurrent = (): void => { node.scrollLeft = node.scrollWidth; };
    revealCurrent();
    window.addEventListener("resize", revealCurrent);
    const observer = typeof ResizeObserver === "undefined" ? null : new ResizeObserver(revealCurrent);
    observer?.observe(node);
    return () => {
      window.removeEventListener("resize", revealCurrent);
      observer?.disconnect();
    };
  }, [scope, activeVirtualGroup]);

  const currentFolderDirectCount = scope.type === "folder" ? (folderBooksMap.get(scope.folderId) ?? []).length : 0;
  const currentFolderTotalCount = scope.type === "folder" ? (folderSubtreeBooksMap.get(scope.folderId) ?? []).length : 0;
  const currentFolderHasChildren = scope.type === "folder"
    && (folderIndex.childrenByParent.get(scope.folderId)?.length ?? 0) > 0;

  const virtualizer = useShelfVirtualizer(
    shelfViewRef,
    // 网格的虚拟窗口按「文件夹 + 书」一起算行；列表只算书行，文件夹行在起点之前。
    spatial ? 0 : gridFolderCount + items.length,
    flatMode,
    density,
    flatMode === "grid" ? 0 : visibleFolders.length,
    40,
    `${levelKey}|${grouping.mode}|${statusTab}|${deferredQuery}`
  );

  const renderedFolders = useMemo(() => {
    if (gridFolderCount === 0) return [];
    if (!virtualizer.isVirtual) return visibleFolders;
    return visibleFolders.slice(Math.min(gridFolderCount, virtualizer.startIndex), Math.min(gridFolderCount, virtualizer.endIndex));
  }, [gridFolderCount, visibleFolders, virtualizer]);

  const renderedItems = useMemo(() => {
    if (!virtualizer.isVirtual) return items;
    return items.slice(Math.max(0, virtualizer.startIndex - gridFolderCount), Math.max(0, virtualizer.endIndex - gridFolderCount));
  }, [gridFolderCount, items, virtualizer]);

  const letterFirstIndexMap = useMemo(() => {
    if (sort !== "title") return new Map<string, number>();
    const map = new Map<string, number>();
    for (let i = 0; i < items.length; i++) {
      const item = items[i];
      const letter = getInitialLetter(item.kind === "group" ? item.name : item.entry.title);
      if (!map.has(letter)) {
        map.set(letter, i);
      }
    }
    return map;
  }, [items, sort]);

  const scrollShelfToOffset = useCallback((top: number): void => {
    const container = shelfViewRef.current;
    if (!container) return;
    if (typeof container.scrollTo === "function") {
      container.scrollTo({ top, behavior: "smooth" });
    } else {
      container.scrollTop = top;
    }
  }, []);

  const handleSelectLetter = useCallback(
    (letter: string, targetIndex: number) => {
      setToastLetter(letter);
      if (toastTimerRef.current !== null) {
        window.clearTimeout(toastTimerRef.current);
      }
      toastTimerRef.current = window.setTimeout(() => {
        setToastLetter(null);
        toastTimerRef.current = null;
      }, 350);

      const geometry = virtualizer.gridGeometry;
      if (!geometry) {
        // 几何未测量时延后到测量完成，不退回另一套列宽估算。
        const item = items[targetIndex];
        pendingLetterTargetRef.current = {
          targetIndex,
          targetId: item?.kind === "book" ? item.entry.id : null,
        };
        return;
      }
      scrollShelfToOffset(
        geometry.contentTop + Math.floor((targetIndex + gridFolderCount) / geometry.columns) * geometry.rowStep
      );
    },
    [gridFolderCount, scrollShelfToOffset, virtualizer.gridGeometry, items]
  );

  useEffect(() => {
    const pending = pendingLetterTargetRef.current;
    if (!pending || !virtualizer.gridGeometry) return;
    const targetIndex = pending.targetId
      ? items.findIndex(item => item.kind === "book" && item.entry.id === pending.targetId)
      : pending.targetIndex;
    pendingLetterTargetRef.current = null;
    if (targetIndex < 0) return;
    const geometry = virtualizer.gridGeometry;
    scrollShelfToOffset(
      geometry.contentTop + Math.floor((targetIndex + gridFolderCount) / geometry.columns) * geometry.rowStep
    );
  }, [gridFolderCount, scrollShelfToOffset, viewMode, virtualizer.gridGeometry, items]);

  const thumbnailProvider = props.thumbnailProvider ?? legacyThumbnailProvider;
  const renderGroup = (group: ShelfVirtualGroup) => (
    <ShelfVirtualGroupCard key={`group:${group.groupBy}:${group.key}`} group={group} list={flatMode === "list"}
      provider={thumbnailProvider} selected={selectionMode ? selectedIds : undefined}
      onActivate={() => selectionMode ? setSelectedIds(ids => toggleFolderSelection(group.books, ids)) : grouping.open(group)} />
  );
  const canOrganize = Boolean(onApplyOrganization);

  const deleteTargetFolders = useMemo(() => {
    if (!deleteTargetFolderIds || deleteTargetFolderIds.length === 0) return null;
    const found = deleteTargetFolderIds.flatMap((id) => {
      const node = folderIndex.byId.get(id);
      if (!node || (folderSubtreeBooksMap.get(id)?.length ?? 0) > 0) return [];
      return [{ id: node.id, name: node.name }];
    });
    return found.length > 0 ? found : null;
  }, [deleteTargetFolderIds, folderIndex.byId, folderSubtreeBooksMap]);

  useEffect(() => {
    if (deleteTargetFolderIds && !deleteTargetFolders) setDeleteTargetFolderIds(null);
  }, [deleteTargetFolderIds, deleteTargetFolders]);

  // Visible books plus whole visible folders (a folder selects all its books, whatever the book filters).
  const selectableIds = useMemo(
    () => selectableBookIds(visible, visibleFolders.map((folder) => folderSubtreeBooksMap.get(folder.id) ?? [])),
    [visible, visibleFolders, folderSubtreeBooksMap],
  );

  // 空文件夹在有组织权限时也可直接进入批量选择，方便删书后一起收口清理。
  const selectableEmptyFolderIds = useMemo(() => {
    if (!canOrganize) return new Set<string>();
    return new Set(
      visibleFolders
        .filter((folder) => (folderSubtreeBooksMap.get(folder.id)?.length ?? 0) === 0)
        .map((folder) => folder.id),
    );
  }, [canOrganize, visibleFolders, folderSubtreeBooksMap]);

  // 当可选范围变化（筛选/scope/文件夹成员）时，自动清理已不可选的书和空文件夹
  useEffect(() => {
    setSelectedIds((prev) => {
      if (prev.size === 0) return prev;
      const visibleIds = selectableIds;
      let changed = false;
      const next = new Set<string>();
      for (const id of prev) {
        if (visibleIds.has(id)) next.add(id);
        else changed = true;
      }
      return changed ? next : prev;
    });
  }, [selectableIds]);

  useEffect(() => {
    setSelectedEmptyFolderIds((prev) => {
      if (prev.size === 0) return prev;
      let changed = false;
      const next = new Set<string>();
      for (const id of prev) {
        if (selectableEmptyFolderIds.has(id)) next.add(id);
        else changed = true;
      }
      return changed ? next : prev;
    });
  }, [selectableEmptyFolderIds]);

  const toggleSelected = useCallback((id: string): void => {
    setSelectedIds((prev) => {
      const next = new Set(prev);
      if (next.has(id)) next.delete(id);
      else next.add(id);
      return next;
    });
  }, []);

  const toggleFolderSelected = useCallback((folderId: string): void => {
    const books = folderSubtreeBooksMap.get(folderId) ?? [];
    if (books.length > 0) {
      setSelectedIds((prev) => toggleFolderSelection(books, prev));
      return;
    }
    if (!selectableEmptyFolderIds.has(folderId)) return;
    setSelectedEmptyFolderIds((prev) => {
      const next = new Set(prev);
      if (next.has(folderId)) next.delete(folderId);
      else next.add(folderId);
      return next;
    });
  }, [folderSubtreeBooksMap, selectableEmptyFolderIds]);

  const enterSelection = (): void => {
    setSelectedIds(new Set());
    setSelectedEmptyFolderIds(new Set());
    setDockClosing(false);
    setSelectionMode(true);
  };

  const noneBooksSelected = selectedIds.size === 0;
  const noneSelected = selectedIds.size === 0 && selectedEmptyFolderIds.size === 0;
  const totalSelectedCount = selectedIds.size + selectedEmptyFolderIds.size;
  const totalSelectableCount = selectableIds.size + selectableEmptyFolderIds.size;
  const allSelected = totalSelectableCount > 0
    && selectedIds.size === selectableIds.size
    && selectedEmptyFolderIds.size === selectableEmptyFolderIds.size;
  const selectionSummaryText = selectedIds.size > 0 && selectedEmptyFolderIds.size > 0
    ? t("shelfMain.selection.mixed", { books: selectedIds.size, folders: selectedEmptyFolderIds.size })
    : selectedEmptyFolderIds.size > 0
      ? tn("shelfMain.selection.emptyFolders", selectedEmptyFolderIds.size, { count: selectedEmptyFolderIds.size })
      : tn("shelfMain.selection.count", selectedIds.size, { count: selectedIds.size });

  const exitSelection = useCallback((): void => {
    setDockClosing(true);
    window.setTimeout(() => {
      setSelectionMode(false);
      setDockClosing(false);
      setSelectedIds(new Set());
      setSelectedEmptyFolderIds(new Set());
    }, menuCloseMs());
  }, []);

  const closeSettings = useCallback((): void => {
    setSettingsOpen(false);
    setSponsorsOpenRequest(null);
    menuButtonRef.current?.focus();
  }, []);
  const openSettings = useCallback((section?: ShelfSettingsSection): void => {
    setBodySearchOpen(false);
    setFilterOpen(false);
    setSettingsSection(section);
    setSettingsOpen(true);
  }, []);
  useEffect(() => subscribeOpenCloudSyncSettings(() => openSettings("sync")), [openSettings]);
  const handleOpenCloudDownloadFromEmptyShelf = useCallback(async (): Promise<void> => {
    setEmptyCloudLoading(true);
    try {
      const books = await cloudSyncNative.cloudBooks();
      if (books.length > 0) {
        requestCloudBookDownload(books.map((book) => book.contentHash));
      } else {
        openSettings("sync");
      }
    } catch {
      openSettings("sync");
    } finally {
      setEmptyCloudLoading(false);
    }
  }, [openSettings]);
  const handleOpenBook = useCallback((id: string): void => {
    const entry = entriesByIdRef.current.get(id);
    if (
      entry &&
      entry.available === false &&
      props.cloudUpload &&
      cloudSync.status?.connection &&
      !cloudTransferRunning
    ) {
      setMissingBookChoice(entry);
      return;
    }
    onOpen(id);
  }, [cloudSync.status?.connection, cloudTransferRunning, onOpen, props.cloudUpload]);
  useDismissLayer(missingBookChoice !== null, () => setMissingBookChoice(null));
  const settingsOpenRequest = props.settingsOpenRequest;
  const onSettingsOpenRequestHandled = props.onSettingsOpenRequestHandled;
  useEffect(() => {
    if (!settingsOpenRequest) return;
    setSponsorsOpenRequest({ sponsorsOpen: settingsOpenRequest.sponsorsOpen === true, nonce: settingsOpenRequest.nonce });
    openSettings(settingsOpenRequest.section);
    onSettingsOpenRequestHandled?.();
  }, [settingsOpenRequest, onSettingsOpenRequestHandled, openSettings]);
  const closeFilter = useCallback((): void => {
    setFilterOpen(false);
    filterButtonRef.current?.focus();
  }, []);
  const closeBodySearch = useCallback((): void => setBodySearchOpen(false), []);
  // 正文搜索只在书架搜索框里：PC 在框下展开结果，手机进入全屏搜索页，离开时回到书名作者。
  const bodySearch = props.onSearchModeChange ? props.bodySearch : undefined;
  const searchMode = bodySearch ? props.searchMode ?? "metadata" : "metadata";
  const onSearchModeChange = props.onSearchModeChange;
  const changeSearchMode = useCallback((mode: ShelfSearchMode): void => {
    if (mode === "body") {
      setQuery("");
      setBodySearchOpen(true);
    } else {
      setBodySearchOpen(false);
    }
    onSearchModeChange?.(mode);
  }, [onSearchModeChange]);
  const leaveBodySearch = useCallback((): void => {
    setBodySearchOpen(false);
    if (isCompactMobile) onSearchModeChange?.("metadata");
  }, [isCompactMobile, onSearchModeChange]);
  // 顶栏搜索框的清除按钮：书名作者清本地 query，正文清共享搜索词；原生 search 取消按钮已由 CSS 隐藏。
  const topSearchClearable = searchMode === "body" ? Boolean(bodySearch?.query) : Boolean(query);
  const clearTopSearch = (): void => {
    if (searchMode === "body") bodySearch?.onQueryChange("");
    else setQuery("");
  };
  const filterCount = shelfFilterCount(filters);

  /** Resolves false on failure; App has already reported it through the shelf notice. */
  const applyFavorite = useCallback(
    async (targets: ShelfEntry[], value: boolean): Promise<boolean> => {
      const hashes = targets.map((e) => e.contentHash ?? e.id);
      if (hashes.length === 0 || !onApplyOrganization) return false;
      try {
        await onApplyOrganization({ type: "setFavorite", contentHashes: hashes, value });
        return true;
      } catch {
        return false;
      }
    },
    [onApplyOrganization]
  );

  const handleToggleFavorite = useCallback(
    (entry: ShelfEntry): void => {
      void applyFavorite([entry], !isFavorite(organization, entry.contentHash ?? entry.id));
    },
    [applyFavorite, organization]
  );

  const handleBatchFavorite = useCallback(
    async (value: boolean): Promise<void> => {
      const targets = props.entries.filter((e) => selectedIds.has(e.id));
      // 失败时保留选择，方便直接重试。
      if (await applyFavorite(targets, value)) exitSelection();
    },
    [applyFavorite, selectedIds, props.entries, exitSelection]
  );

  const scopeRef = useRef(scope);
  scopeRef.current = scope;

  // 逐级进出文件夹：进入更深一层时新内容浮入，返回时从下方回到原位（page 动效，见 motionKinds.css）。
  const levelPageRef = useRef<HTMLDivElement>(null);
  const levelDepth = currentFolderPath.length + Number(Boolean(activeVirtualGroup));
  const lastLevelRef = useRef({ key: levelKey, depth: levelDepth });
  // 每一层记住自己的滚动位置：进入更深一层从顶部开始，返回时回到离开前的位置（只在本次会话内）。
  const levelScrollRef = useRef(new Map<string, number>());
  const liveScrollTopRef = useRef(0);
  useEffect(() => {
    const scroller = shelfViewRef.current;
    if (!scroller) return;
    const onScroll = (): void => { liveScrollTopRef.current = scroller.scrollTop; };
    scroller.addEventListener("scroll", onScroll, { passive: true });
    return () => scroller.removeEventListener("scroll", onScroll);
  }, []);
  useLayoutEffect(() => {
    const last = lastLevelRef.current;
    lastLevelRef.current = { key: levelKey, depth: levelDepth };
    if (last.key === levelKey) return;
    const scroller = shelfViewRef.current;
    if (scroller) {
      // 滚动事件是异步派发的：此刻 liveScrollTopRef 仍是上一层的位置，尚未被新内容的高度夹紧。
      levelScrollRef.current.set(last.key, liveScrollTopRef.current);
      const back = levelDepth < last.depth;
      const top = back ? (levelScrollRef.current.get(levelKey) ?? 0) : 0;
      if (!back) levelScrollRef.current.delete(levelKey);
      scroller.scrollTop = top;
      liveScrollTopRef.current = top;
    }
    const el = levelPageRef.current;
    if (!el) return;
    const anim = animateShelfLevelTransition(el, levelDepth < last.depth ? "back" : "forward", virtualizer.remeasure);
    return () => {
      try { anim?.cancel(); } catch { /* noop */ }
      delete el.dataset.shelfAnimating;
    };
  }, [levelKey, levelDepth, virtualizer.remeasure]);

  // 点文件夹卡片在原地进入该文件夹页面，不再先开居中弹窗。
  const handleOpenFolderModal = useCallback((folderId: string) => {
    setFolderMenuOpen(false);
    setFolderActiveMoreOpen(false);
    setScope({ type: "folder", folderId });
  }, [setScope]);

  const handleCloseFolderModal = useCallback(() => {
    if (folderModalClosingRef.current) return;
    folderModalClosingRef.current = true;
    setFolderModalClosing(true);
    window.setTimeout(() => {
      setActiveFolderModal(null);
      folderModalClosingRef.current = false;
      setFolderModalClosing(false);
    }, MENU_CLOSE_MS);
  }, []);

  useDismissLayer(scope.type === "folder", () => setScope(currentFolderParentId === null
    ? { type: "root" } : { type: "folder", folderId: currentFolderParentId }), "workspace");
  useDismissLayer(Boolean(activeVirtualGroup), grouping.back, "workspace");
  useDismissLayer(selectionMode, exitSelection, "workspace");
  useDismissLayer(bodySearchOpen, leaveBodySearch, "panel");
  useDismissLayer(Boolean(deleteTargets || deleteTargetFolders), handleCancelDelete);

  // 触摸拖书只在多选状态或文件夹弹窗内由长按发起：此时挂一个非被动 touchmove，拖动中阻止页面滚动，
  // 否则浏览器接管为平移并发 pointercancel 中断拖动。必须在 touchstart 前就已注册，
  // 合成器才会等主线程决定；未拖动时不拦截，上下滚动照常。
  const touchDragPossible = selectionMode || activeFolderModal !== null;
  const handleRequestMergeCreate = useCallback((bookIds: string[], parentId: string | null) => {
    setPendingMergeIds(bookIds);
    setCreateFolderOpen({ parentId });
  }, []);

  const {
    draggedEntry,
    draggedEntryRef,
    dropTarget,
    ghostRef,
    draggedFromFolderIdRef,
    handleDragStart,
    handleFolderBookDragStart,
  } = useShelfDragController({
    shelfViewRef,
    folderModalRef,
    folderModalClosingRef,
    activeFolderModalRef,
    organization,
    currentFolderId,
    mergeBlocked: currentFolderLevelFive,
    entriesRef,
    entriesByIdRef,
    touchDragPossible,
    onCloseFolderModal: handleCloseFolderModal,
    markDragEnded,
    onApplyOrganization,
    onRequestMergeCreate: handleRequestMergeCreate,
  });
  const pathDropProps = (className: string, folderId: string | null) => {
    // Windows 外部文件拖入也按 data-folder-id 定位，只在书架内部拖书时标记路径。
    if (!draggedEntry) return { className };
    const active = folderId === null
      ? dropTarget?.type === "root"
      : dropTarget?.type === "folder" && dropTarget.id === folderId;
    return {
      className: active ? `${className} is-drop-target` : className,
      "data-shelf-target": folderId === null ? "root" : "folder",
      "data-folder-id": folderId ?? undefined,
    };
  };

  // P1-05: 卡片换位与文件夹归类变动时的纯合成 FLIP 位移动画（仅监听顺序/层级变更，不因虚拟滚动切片触发）。
  // 返回过渡期间关闭：否则会与阅读页退场同时播放 220ms 卡片换位动画。
  const cardFlipOrderKey = useMemo(
    () => `${levelKey}|${sort}|${visibleFolders.map((f) => f.id).join(",")}|${visible.map((b) => b.id).join(",")}`,
    [levelKey, sort, visibleFolders, visible],
  );
  useShelfCardFlip(levelPageRef, cardFlipOrderKey, !spatial && flatMode === "grid" && draggedEntry === null && !props.returning, {
    levelKey,
    onSettled: virtualizer.remeasure,
  });

  // 拖动进行中，以及结束拖动的那一次 pointerup 所带的合成点击，不交给卡片；弹窗区域正常响应。
  // 只按手势吞掉这一次，不设时间窗，松手后的新点击立即可用。
  useEffect(() => {
    const handleDocumentPointerDown = (): void => gestureTail.pointerDown();
    const handleDocumentPointerUp = (): void => gestureTail.pointerUp();
    const handleDocumentClickCapture = (e: MouseEvent): void => {
      if (gestureTail.takeClick(e.detail)) {
        e.preventDefault();
        e.stopPropagation();
        e.stopImmediatePropagation();
        return;
      }
      const target = e.target as HTMLElement | null;
      if (
        target?.closest?.(
          ".shelf-confirm-backdrop, .shelf-confirm, dialog, [role='dialog'], .shelf-menu-portal-host, .shelf-card-actions-wrap, .shelf-folder-modal"
        )
      ) {
        return;
      }
      if (draggedEntryRef.current || dragJustEndedRef.current) {
        e.preventDefault();
        e.stopPropagation();
        e.stopImmediatePropagation();
      }
    };
    // Document capture still runs before React's root listeners.
    document.addEventListener("pointerdown", handleDocumentPointerDown, { capture: true });
    document.addEventListener("pointerup", handleDocumentPointerUp, { capture: true });
    document.addEventListener("pointercancel", handleDocumentPointerUp, { capture: true });
    document.addEventListener("click", handleDocumentClickCapture, { capture: true });
    return () => {
      document.removeEventListener("pointerdown", handleDocumentPointerDown, { capture: true });
      document.removeEventListener("pointerup", handleDocumentPointerUp, { capture: true });
      document.removeEventListener("pointercancel", handleDocumentPointerUp, { capture: true });
      document.removeEventListener("click", handleDocumentClickCapture, { capture: true });
    };
  }, [gestureTail, draggedEntryRef]);

  const handleCreateFolder = useCallback(
    async (name: string, parentId: string | null = null): Promise<string> => {
      const folderId = generateFolderId();
      await onApplyOrganization?.({
        type: "createFolder",
        folderId,
        name,
        parentId,
      });
      if (pendingMergeBooks && pendingMergeBooks.length > 0) {
        const hashes = pendingMergeBooks.map((b) => b.contentHash ?? b.id);
        await onApplyOrganization?.({
          type: "moveBooks",
          folderId,
          contentHashes: hashes,
        });
        setPendingMergeIds(null);
      }
      setCreateFolderOpen(null);
      return folderId;
    },
    [pendingMergeBooks, onApplyOrganization]
  );

  const handleRenameFolder = useCallback(
    async (folderId: string, name: string): Promise<void> => {
      await onApplyOrganization?.({
        type: "renameFolder",
        folderId,
        name,
      });
      setRenameFolderTarget(null);
    },
    [onApplyOrganization]
  );

  const handleDissolveFolder = useCallback(
    async (folderId: string): Promise<void> => {
      await onApplyOrganization?.({
        type: "deleteFolder",
        folderId,
      });
      setDissolveFolderTarget(null);
      if (activeFolderModal?.folderId === folderId) {
        handleCloseFolderModal();
      }
      if (scope.type === "folder" && scope.folderId === folderId) {
        setScope({ type: "root" });
      }
    },
    [activeFolderModal?.folderId, handleCloseFolderModal, onApplyOrganization, scope, setScope]
  );

  const handleRemoveFromFolder = useCallback(
    async (entry: ShelfEntry): Promise<void> => {
      if (props.busy) return;
      await onApplyOrganization?.({
        type: "moveBooks",
        contentHashes: [entry.contentHash ?? entry.id],
        folderId: null,
      });
    },
    [props.busy, onApplyOrganization]
  );

  const handleMoveConfirm = useCallback(
    async (targetFolderId: string | null): Promise<void> => {
      if (!moveDialogTargets || moveDialogTargets.length === 0) return;
      const hashes = moveDialogTargets.map((e) => e.contentHash ?? e.id);
      await onApplyOrganization?.({
        type: "moveBooks",
        contentHashes: hashes,
        folderId: targetFolderId,
      });
      setMoveDialogTargetIds(null);
      if (selectionMode) exitSelection();
    },
    [moveDialogTargets, onApplyOrganization, selectionMode, exitSelection]
  );

  const handleMoveFolderConfirm = useCallback(
    async (targetParentId: string | null): Promise<void> => {
      if (!moveFolderTarget) return;
      await onApplyOrganization?.({
        type: "moveFolder",
        folderId: moveFolderTarget.id,
        parentId: targetParentId,
      });
      setMoveFolderTarget(null);
    },
    [moveFolderTarget, onApplyOrganization]
  );

  const moveDialogFolderOptions = useMemo(() => {
    return activeFolders.map((f) => ({
      id: f.id,
      name: f.name,
      parentId: f.parentId,
      depth: f.depth,
      count: (folderSubtreeBooksMap.get(f.id) ?? []).length,
    }));
  }, [activeFolders, folderSubtreeBooksMap]);

  const handleBookLongPress = useCallback(
    (entry: ShelfEntry, kind: ShelfLongPress, point: { x: number; y: number; pointerId?: number }): void => {
      armGestureTail();
      if (kind === "select") handleTouchLongPressSelect(entry.id);
      else if (kind === "drag") handleDragStart(entry, point);
    },
    [armGestureTail, handleDragStart, handleTouchLongPressSelect]
  );

  const handleFolderModalLongPress = useCallback(
    (entry: ShelfEntry, kind: ShelfLongPress, point: { x: number; y: number; pointerId?: number }): void => {
      armGestureTail();
      if (kind === "drag") handleFolderBookDragStart(entry, point);
    },
    [armGestureTail, handleFolderBookDragStart]
  );

  // 菜单目标消失（同步、删除、解散）或其所在的文件夹弹窗已关：立即安全关闭，不对旧对象执行迟到动作。
  const menuTargetGone = menu !== null && (
    menu.target.kind === "book"
      ? !entriesById.has(menu.target.id) || (menu.target.surface === "folderModal" && activeFolderModal === null)
      : !activeFolders.some((folder) => folder.id === menu.target.id)
  );
  useEffect(() => {
    if (menuTargetGone) closeMenu({ immediate: true, restoreFocus: false });
  }, [closeMenu, menuTargetGone]);

  // 底部面板是模态：锁住书架滚动，关闭/卸载时只恢复自己改过的值。
  const sheetLocked = menu?.presentation === "sheet" && !menuClosing;
  useEffect(() => {
    const scroller = shelfViewRef.current;
    if (!sheetLocked || !scroller) return;
    const previous = scroller.style.overflow;
    scroller.style.overflow = "hidden";
    return () => { scroller.style.overflow = previous; };
  }, [sheetLocked]);

  const runMenuAction = useCallback((action: ShelfActionId): void => {
    const session = menuRef.current;
    if (!session || menuCloseTimerRef.current !== null) return;
    const { target, token } = session;
    if (target.kind === "folder") {
      const folder = activeFolders.find((f) => f.id === target.id);
      if (!folder) {
        closeMenu({ immediate: true, restoreFocus: false });
        return;
      }
      closeMenu({ restoreFocus: action !== "openFolder" });
      if (action === "openFolder") handleOpenFolderModal(folder.id);
      else if (action === "renameFolder") setRenameFolderTarget({ id: folder.id, name: folder.name });
      else if (action === "moveFolder") setMoveFolderTarget({ id: folder.id, name: folder.name });
      else if (action === "dissolveFolder") setDissolveFolderTarget({ id: folder.id, name: folder.name });
      else if (action === "exportBook") handleExportFolderBooks(folder.id);
      return;
    }
    const entry = entriesByIdRef.current.get(target.id);
    if (!entry) {
      closeMenu({ immediate: true, restoreFocus: false });
      return;
    }
    switch (action) {
      case "open":
        closeMenu({ restoreFocus: false });
        handleOpenBook(entry.id);
        return;
      case "openInNewTab":
        closeMenu({ restoreFocus: false });
        readerTabs?.onOpenInNewTab(entry.id);
        return;
      case "select":
        closeMenu({ restoreFocus: false });
        handleTouchLongPressSelect(entry.id);
        return;
      case "favorite":
      case "unfavorite":
        closeMenu();
        void applyFavorite([entry], action === "favorite");
        return;
      case "move":
        closeMenu();
        setMoveDialogTargetIds([entry.id]);
        return;
      case "bookInfo":
      case "manageTags":
        closeMenu({ immediate: true });
        if (action === "bookInfo") setInfoId(entry.id);
        else setTagTargetIds([entry.id]);
        return;
      case "readingStatus":
        closeMenu({ immediate: true });
        setStatusTargetIds([entry.id]);
        return;
      case "delete":
        closeMenu();
        requestDelete([entry.id]);
        return;
      case "exportBook":
        closeMenu({ restoreFocus: false });
        onExportBooks?.([entry]);
        return;
      case "uploadToCloud":
        closeMenu({ restoreFocus: false });
        requestCloudBookUpload([entry.contentHash ?? entry.id]);
        return;
      case "downloadFromCloud":
        closeMenu({ restoreFocus: false });
        requestCloudBookDownload([entry.contentHash ?? entry.id]);
        return;
      case "revealSource":
        closeMenu();
        onRevealSource?.(entry);
        return;
      case "moveToPrivate":
      case "moveToLibrary":
        closeMenu({ restoreFocus: false });
        props.shelfMove?.onMove(entry);
        return;
      case "addToCustomShelf":
        closeMenu({ restoreFocus: false });
        setCustomShelfDialog({ mode: "add", bookHashes: [entry.contentHash ?? entry.id] });
        return;
      case "removeFromCustomShelf": {
        // 只从当前手动书架移出；书籍文件和所属文件夹保持原样。
        if (!activeCustomShelf || activeCustomShelf.kind !== "manual") return;
        const shelfId = activeCustomShelf.id;
        const hash = entry.contentHash ?? entry.id;
        closeMenu({ restoreFocus: false });
        removeBooksFromActiveCustomShelf(shelfId, [hash]);
        return;
      }
      case "removeFromFolder": {
        // 同一次菜单内在途时不重复提交；仍可正常返回/关闭。
        if (menuPendingRef.current?.token === token) return;
        const pending = { token, action };
        menuPendingRef.current = pending;
        setMenuPending(pending);
        setMenuError(null);
        void handleRemoveFromFolder(entry).then(() => {
          if (menuRef.current?.token === token) closeMenu();
        }, (error: unknown) => {
          // 结果只回写到发起它的那一次菜单；菜单已换书或已关时由 App 的书架提示报告。
          if (menuRef.current?.token === token) {
            setMenuError({ token, text: uiText("shelf.card.removeFailed", { error: String(error) }) });
          }
        }).finally(() => {
          if (menuPendingRef.current === pending) menuPendingRef.current = null;
          setMenuPending((current) => (current === pending ? null : current));
        });
        return;
      }
    }
  }, [activeCustomShelf, activeFolders, applyFavorite, closeMenu, handleExportFolderBooks, handleOpenBook, handleOpenFolderModal, handleRemoveFromFolder, handleTouchLongPressSelect, readerTabs, onExportBooks, onRevealSource, props.shelfMove, removeBooksFromActiveCustomShelf, requestDelete, setCustomShelfDialog]);

  const menuView = useMemo(() => {
    if (!menu || menuTargetGone) return null;
    const pendingAction = menuPending?.token === menu.token ? menuPending.action : null;
    const toItems = (actions: ShelfAction[]) => groupShelfActions(actions).map(({ group, actions: list }) => ({
      group,
      items: list.map((action) => ({
        id: action.id,
        label: t(pendingAction === action.id && action.pendingLabel ? action.pendingLabel : action.label),
        icon: shelfActionIcon(action.id),
        disabled: action.disabled,
        pending: pendingAction === action.id,
      })),
    }));
    if (menu.target.kind === "folder") {
      const folderId = menu.target.id;
      const folder = activeFolders.find((f) => f.id === folderId);
      if (!folder) return null;
      const count = (folderSubtreeBooksMap.get(folder.id) ?? []).length;
      return {
        label: t("shelfFolder.options", { name: folder.name }),
        header: menu.presentation === "sheet"
          ? <div className="shelf-action-head">
              <span className="shelf-action-head-icon" aria-hidden="true"><FolderIcon /></span>
              <span className="shelf-action-head-text">
                <span className="shelf-action-head-title">{folder.name}</span>
                <span className="shelf-action-head-sub">{tn("shelfFolder.bookCount", count, { count })}</span>
              </span>
            </div>
          : folder.name,
        groups: toItems(shelfFolderActions({
          canOpen: true,
          canExport: Boolean(onExportBooks),
          exportDisabled: bookExportDisabled || count === 0,
          canMove: canOrganize,
        })),
      };
    }
    const entry = entriesById.get(menu.target.id);
    if (!entry) return null;
    const hash = entry.contentHash ?? entry.id;
    const actions = shelfBookActions({
      favorite: isFavorite(organization, hash),
      openDisabled: menu.target.surface === "spatial" && entry.available === false,
      inFolder: effectiveFolderId(organization, hash) !== null,
      busy: props.busy,
      deleteDisabled: Boolean(props.importActive || cloudTransferRunning),
      canSelect: menu.target.surface !== "folderModal" && !selectionMode,
      canFavorite: canOrganize,
      canMove: canOrganize,
      canShowBookInfo: true,
      canManageTags: Boolean(props.onUpdateBookTags),
      canChangeReadingStatus: Boolean(props.onUpdateBookReadingStatus),
      canAddToCustomShelf: canOrganize && !isPrivateSpace,
      canRemoveFromCustomShelf: activeCustomShelf?.kind === "manual",
      canRemoveFromFolder: canOrganize,
      canExport: Boolean(onExportBooks),
      exportDisabled: Boolean(props.saveFileActive || props.lanTransferActive),
      cloudUpload: props.cloudUpload && entry.available !== false ? { disabled: cloudTransferRunning } : undefined,
      cloudDownload: props.cloudUpload && entry.available === false ? { disabled: cloudTransferRunning } : undefined,
      canReveal: Boolean(onRevealSource),
      revealDisabled: entry.available === false,
      // The move rebinds the original file, so it waits for the file and for imports.
      shelfMove: props.shelfMove
        ? { direction: props.shelfMove.direction, disabled: entry.available === false || Boolean(props.importActive || cloudTransferRunning) }
        : undefined,
      tabs: props.readerTabs ? { open: props.readerTabs.openIds.has(entry.id), full: props.readerTabs.full } : undefined,
    });
    return {
      label: t("shelf.card.more", { title: entry.title }),
      header: menu.presentation === "sheet"
        ? <div className="shelf-action-head">
            <span className="shelf-action-head-cover" aria-hidden="true"><Cover entry={entry} provider={thumbnailProvider} /></span>
            <span className="shelf-action-head-text">
              <span className="shelf-action-head-title">{entry.title}</span>
              <span className="shelf-action-head-sub">{formatEntryCreators(entry, t) || t("shelf.unknownAuthor")}</span>
            </span>
          </div>
        : entry.title,
      groups: toItems(actions),
    };
  }, [activeCustomShelf, activeFolders, bookExportDisabled, canOrganize, cloudTransferRunning, entriesById, folderSubtreeBooksMap, isPrivateSpace, menu, menuPending, menuTargetGone, organization, props.busy, props.cloudUpload, props.importActive, onExportBooks, onRevealSource, props.onUpdateBookTags, props.onUpdateBookReadingStatus, props.readerTabs, props.saveFileActive, props.lanTransferActive, props.shelfMove, selectionMode, t, thumbnailProvider, tn]);

  const openMenuKey = menu && !menuClosing
    ? (menu.target.kind === "book"
      ? `${menu.target.surface}:${menu.target.id}`
      : `${menu.target.surface === "folderModal" ? "folderModalHead" : "folder"}:${menu.target.id}`)
    : null;

  /** Hover styling follows the input actually used, so a tap on a hybrid device never leaves a lifted card. */
  const noteShelfInput = useCallback((pointerType: string): void => {
    const view = shelfViewRef.current;
    const input = pointerType === "touch" ? "touch" : "pointer";
    if (view && view.dataset.input !== input) view.dataset.input = input;
  }, []);

  const searchScopeSwitch = (
    <Segmented label={t("shelfSettings.search.scope")} value={searchMode} variant="compact" className="shelf-search-scope"
      disabled={props.busy}
      options={[
        { value: "metadata", label: isCompactMobile ? t("shelfSettings.search.scope.titleShort") : t("shelfMenu.searchMode.metadata") },
        { value: "body", label: t("shelfMenu.searchMode.body") },
      ]}
      onChange={changeSearchMode} />
  );
  const filterButton = (
    <button
      ref={filterButtonRef}
      className={`shelf-filter-btn${isCompactMobile ? " is-icon" : ""}${filterCount > 0 ? " is-active" : ""}`}
      type="button"
      aria-haspopup="dialog"
      aria-expanded={filterOpen}
      aria-label={filterCount > 0 ? t("shelfSettings.filter.button.count", { count: filterCount }) : t("shelfSettings.filter.button")}
      title={t("shelfSettings.filter.button")}
      disabled={props.busy}
      onClick={() => {
        setBodySearchOpen(false);
        setFilterOpen((open) => !open);
      }}
    >
      <svg width="16" height="16" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="2" strokeLinecap="round" aria-hidden="true"><path d="M4 6h16M7 12h10M10 18h4" /></svg>
      {!isCompactMobile && <span>{t("shelfSettings.filter.button")}</span>}
      {filterCount > 0 && <span className="shelf-filter-badge" aria-hidden="true">{filterCount}</span>}
    </button>
  );

  const localCloudUploadHashes = useMemo(
    () => props.cloudUpload
      ? props.entries.filter((entry) => entry.available !== false).map((entry) => entry.contentHash ?? entry.id)
      : undefined,
    [props.cloudUpload, props.entries],
  );

  const settingsPageProps = {
    presentation: props.touchUi || isCompactMobile ? "page" : "dialog",
    initialSection: settingsSection,
    initialSponsorsOpen: sponsorsOpenRequest?.sponsorsOpen === true,
    sponsorsOpenRequestNonce: sponsorsOpenRequest?.nonce,
    onReopenWhatsNew: props.onReopenWhatsNew,
    busy: Boolean(props.busy || props.settingsBackup?.busy),
    bookCount: props.entries.length,
    localBookHashes: localCloudUploadHashes,
    theme: props.theme,
    onThemeChange: props.onThemeChange,
    customThemes: props.customThemes,
    hideReaderSystemStatusBar: props.hideReaderSystemStatusBar,
    onHideReaderSystemStatusBarChange: props.onHideReaderSystemStatusBarChange,
    keepScreenOnWhileReading: props.keepScreenOnWhileReading,
    onKeepScreenOnWhileReadingChange: props.onKeepScreenOnWhileReadingChange,
    volumeKeyTurn: props.volumeKeyTurn,
    onVolumeKeyTurnChange: props.onVolumeKeyTurnChange,
    volumeKeyReverse: props.volumeKeyReverse,
    onVolumeKeyReverseChange: props.onVolumeKeyReverseChange,
    batteryIndicatorEnabled: props.batteryIndicatorEnabled,
    onBatteryIndicatorChange: props.onBatteryIndicatorChange,
    returnPromptAutoHide: props.returnPromptAutoHide,
    onReturnPromptAutoHideChange: props.onReturnPromptAutoHideChange,
    titlebarAutoHide: props.titlebarAutoHide,
    onTitlebarAutoHideChange: props.onTitlebarAutoHideChange,
    preloadNextChapter: props.preloadNextChapter,
    onPreloadNextChapterChange: props.onPreloadNextChapterChange,
    seamlessChapterTurn: props.seamlessChapterTurn,
    onSeamlessChapterTurnChange: props.onSeamlessChapterTurnChange,
    uiScale: props.uiScale,
    onUiScaleChange: props.onUiScaleChange,
    tapRegions: props.tapRegions,
    onTapRegionsChange: props.onTapRegionsChange,
    tapRegionsScrollMode: props.tapRegionsScrollMode,
    readingMode: props.readingMode,
    illustrationLayout: props.illustrationLayout,
    onIllustrationLayoutChange: props.onIllustrationLayoutChange,
    importArchiveDisabled: props.importActive,
    importActive: props.importActive,
    saveFileActive: props.saveFileActive,
    lanTransferActive: props.lanTransferActive,
    onOpenLanTransfer: props.onOpenLanTransfer ? () => props.onOpenLanTransfer!() : undefined,
    onImportArchive: props.onImportArchive,
    onExportArchive: () => props.onExportArchive?.(),
    onExportSettingsBackup: props.settingsBackup?.onExportSettingsBackup,
    onImportSettingsBackup: props.settingsBackup?.onImportSettingsBackup,
    libraryServices: props.libraryServices !== false,
    onRefreshBookMetadata,
    onExportAllBooks: onExportBooks ? () => onExportBooks() : undefined,
    onImportLegacyArchive: props.onImportLegacyArchive,
    onImportKoreader: props.onImportKoreader,
    onImportReadest: props.onImportReadest,
    onLibraryLocationChanged: props.onLibraryLocationChanged,
    bodySearch,
    onOpenDiagnostics: props.onOpenDiagnostics ? () => {
      closeSettings();
      props.onOpenDiagnostics!();
    } : undefined,
  } satisfies Omit<ShelfSettingsPageProps, "open" | "onClose">;
  const [shelfIdleGate] = useState(() => new InteractionIdleGate());
  useEffect(() => () => {
    shelfIdleGate.endHold("shelf-touch", { cooldown: false });
    shelfIdleGate.endHold("shelf-busy", { cooldown: false });
    shelfIdleGate.cancel();
  }, [shelfIdleGate]);
  useEffect(() => {
    const el = shelfViewRef.current;
    if (!el) return;
    const onInput = (): void => {
      shelfIdleGate.noteInput();
    };
    const onTouchStart = (): void => {
      shelfIdleGate.beginHold("shelf-touch");
      shelfIdleGate.noteInput();
    };
    const onTouchEnd = (event: TouchEvent): void => {
      if (event.touches && event.touches.length > 0) return;
      shelfIdleGate.endHold("shelf-touch");
    };
    const onWindowBlur = (): void => {
      shelfIdleGate.endHold("shelf-touch");
    };
    const inputEvents = ["pointerdown", "wheel", "keydown", "scroll"] as const;
    for (const type of inputEvents) {
      el.addEventListener(type, onInput, { capture: true, passive: true });
    }
    el.addEventListener("touchstart", onTouchStart, { capture: true, passive: true });
    window.addEventListener("touchend", onTouchEnd, { passive: true });
    window.addEventListener("touchcancel", onTouchEnd, { passive: true });
    window.addEventListener("blur", onWindowBlur);
    return () => {
      for (const type of inputEvents) {
        el.removeEventListener(type, onInput, { capture: true });
      }
      el.removeEventListener("touchstart", onTouchStart, { capture: true });
      window.removeEventListener("touchend", onTouchEnd);
      window.removeEventListener("touchcancel", onTouchEnd);
      window.removeEventListener("blur", onWindowBlur);
      shelfIdleGate.endHold("shelf-touch", { cooldown: false });
    };
  }, [shelfIdleGate]);
  const shelfInteractionBusy = Boolean(
    props.busy ||
    props.returning ||
    settingsOpen ||
    menu !== null ||
    filterOpen ||
    bodySearchOpen ||
    draggedEntry !== null ||
    activeFolderModal !== null ||
    folderMenuOpen ||
    categoryMenuOpen ||
    folderActiveMoreOpen ||
    cloudUploadOpen ||
    cloudDownloadOpen ||
    missingBookChoice !== null ||
    createFolderOpen !== null ||
    renameFolderTarget !== null ||
    moveFolderTarget !== null ||
    dissolveFolderTarget !== null ||
    moveDialogTargetIds !== null ||
    infoId !== null ||
    tagTargets !== null ||
    addBooksFolder !== null ||
    deleteTargetIds !== null ||
    deleteTargetFolderIds !== null,
  );
  useEffect(() => {
    shelfIdleGate.setHold("shelf-busy", shelfInteractionBusy);
  }, [shelfIdleGate, shelfInteractionBusy]);
  // 本次运行：电脑与移动端均在书架画完且交互空闲后，逐个预绘设置页（首页、子页）、
  // 筛选浮层及触屏书本底部菜单（0.1% 透明、不可交互），消除首次点开时的 GPU 着色与光栅尖峰。
  const touchShelfWarmup = Boolean(props.touchUi || coarsePointer);
  const settingsWarmup = usePanelPaintWarmup(
    shelfPainted && !settingsOpen && !props.busy && !props.returning,
    touchShelfWarmup ? SHELF_WARM_BATCHES_TOUCH : SHELF_WARM_BATCHES_DESKTOP,
    shelfIdleGate,
  );
  const settingsWarm = settingsWarmup.warming("shelf-settings-pages") ? "pages"
    : settingsWarmup.warming("shelf-settings") ? "home" : undefined;
  const filterWarm = settingsWarmup.warming("shelf-filter") && !filterOpen;
  const actionSheetWarm = settingsWarmup.warming("shelf-action-sheet") && !menu && touchShelfWarmup;
  /**
   * A11: the book a Ctrl+click or middle click opens in a new tab. null leaves
   * the click alone; "" swallows it (the tab limit is reached).
   */
  const tabs = props.readerTabs;
  const newTabTarget = (target: EventTarget | null): string | null => {
    if (!tabs || selectionMode || props.busy || typeof Element === "undefined" || !(target instanceof Element)) return null;
    const card = target.closest<HTMLElement>('[data-shelf-target="book"][data-book-id]');
    const id = card?.dataset.bookId;
    if (!card || !id || isShelfCardActionTarget(target, card)) return null;
    return tabs.full && !tabs.openIds.has(id) ? "" : id;
  };
  const tabPick = tabs?.pick ?? null;

  return (
    <div
      ref={shelfViewRef}
      className={`shelf-view density-${density}${tabPick ? " is-tab-pick" : ""}${selectionMode ? " selection-mode" : ""} view-${viewMode}${props.busy ? " busy" : ""}${props.importActive ? " import-active" : ""}`}
      data-status-tab={statusTab}
      data-dragging={draggedEntry !== null || props.externalDropFolderId != null ? "true" : undefined}
      aria-busy={props.busy || props.importActive}
      data-input={initialShelfInput}
      onPointerDownCapture={(e) => noteShelfInput(e.pointerType)}
      onPointerMove={(e) => { if (e.pointerType === "mouse") noteShelfInput("mouse"); }}
      onClickCapture={(e) => {
        if (!(e.ctrlKey || e.metaKey)) return;
        const id = newTabTarget(e.target);
        if (id === null) return;
        e.preventDefault();
        e.stopPropagation();
        if (id) props.readerTabs!.onOpenInNewTab(id);
      }}
      onMouseDown={(e) => {
        // 中键点书：不进入系统的自动滚动。
        if (e.button === 1 && newTabTarget(e.target) !== null) e.preventDefault();
      }}
      onAuxClick={(e) => {
        if (e.button !== 1) return;
        const id = newTabTarget(e.target);
        if (id === null) return;
        e.preventDefault();
        if (id) props.readerTabs!.onOpenInNewTab(id);
      }}
    >
      {/* 现代极简顶部操作栏 (Level 1) */}
      <header className="shelf-head shelf-head-zen">
        {selectionMode ? (
          /* 多选管理模式状态栏 */
          <div className="shelf-selection-bar">
            <div className="shelf-selection-left">
              {/* 手机：取消在左上，批量动作统一放底部操作栏（与平板/桌面同一底坞）。 */}
              <button className="shelf-selection-exit" type="button" onClick={exitSelection}>
                {t("shelfMain.selection.cancel")}
              </button>
              <span className="shelf-selection-title">{selectionSummaryText}</span>
              <button
                className="shelf-selection-toggle-all"
                type="button"
                aria-pressed={allSelected}
                disabled={props.busy || batchDissolvingFolders || totalSelectableCount === 0}
                onClick={() => {
                  if (allSelected) {
                    setSelectedIds(new Set());
                    setSelectedEmptyFolderIds(new Set());
                  } else {
                    setSelectedIds(new Set(selectableIds));
                    setSelectedEmptyFolderIds(new Set(selectableEmptyFolderIds));
                  }
                }}
              >
                <CheckSquareIcon checked={allSelected} />
                <span>{allSelected ? t("shelfMain.selection.clearAll") : t("shelfMain.selection.none")}</span>
              </button>
            </div>
          </div>
        ) : isCompactMobile ? (
          <div className="shelf-normal-bar-mobile-wrap">
            <div className="shelf-normal-bar-mobile">
              {/* Level 1 左侧：书架切换器（默认书架 / 自定义与智能书架 / 隐私书架） */}
              <ShelfBrand switcher={props.shelfSwitch} customShelves={brandCustomShelves} disabled={Boolean(props.busy || props.importActive || props.saveFileActive || props.lanTransferActive || cloudTransferRunning)} />

              {/* Level 1 右侧：导入图书主按钮、设置/更多 */}
              <div className="shelf-actions-zone-zen shelf-actions-zone-mobile">
                <ShelfImportButton
                  compact
                  disabled={Boolean(props.busy || props.importActive || cloudTransferRunning)}
                  showDropHint={false}
                  targetName={importTargetName}
                  onImport={importHere}
                  onImportFolder={props.onImportFolder}
                  onOpenLanTransfer={openLanTransferFromImport}
                  lanTransferDisabled={lanTransferImportDisabled}
                  copyToLibrary={props.copyToLibrary}
                  onCopyToLibraryChange={props.onCopyToLibraryChange}
                  autoSeriesFolder={props.autoSeriesFolder}
                  onAutoSeriesFolderChange={props.onAutoSeriesFolderChange}
                />

                <button
                  className="shelf-icon-btn-zen shelf-mobile-more-btn"
                  ref={menuButtonRef}
                  type="button"
                  aria-label={settingsLabel}
                  aria-expanded={settingsOpen}
                  aria-haspopup="dialog"
                  onClick={() => openSettings()}
                  disabled={props.busy}
                  title={t("shelfSettings.title")}
                >
                  <SettingsIcon />
                  {updateDot && <span className="app-update-dot" aria-hidden="true" />}
                </button>
              </div>
            </div>

            {/* Level 1 独立搜索行：完整输入框，无快捷键提示，48px清除按钮 */}
            <div className="shelf-search-row">
              <div className="shelf-quick-filter-box shelf-quick-filter-box-mobile">
                <span className="shelf-quick-filter-icon" aria-hidden="true">
                  <SearchIcon />
                </span>
                <input
                  ref={quickInputRef}
                  className="shelf-quick-filter-input"
                  type="search"
                  placeholder={t("shelfMain.search.mobile")}
                  value={query}
                  disabled={props.busy}
                  onChange={(e) => setQuery(e.target.value)}
                  aria-label={t("shelfMain.search.mobile")}
                />
                {query && (
                  <button
                    className="shelf-quick-filter-clear shelf-mobile-search-clear"
                    type="button"
                    onClick={() => setQuery("")}
                    aria-label={t("shelfMain.search.clear")}
                    title={t("shelfMain.search.clear.tip")}
                  >
                    <CloseIcon />
                  </button>
                )}
                {bodySearch && searchScopeSwitch}
              </div>
              {filterButton}
            </div>
          </div>
        ) : (
          /* 常态操作栏：Level 1 全局顶栏极净化 */
          <div className="shelf-normal-bar shelf-normal-bar-zen">
            {/* Level 1 左侧：书架切换器（默认书架 / 自定义与智能书架 / 隐私书架） */}
            <ShelfBrand switcher={props.shelfSwitch} customShelves={brandCustomShelves} disabled={Boolean(props.busy || props.importActive || props.saveFileActive || props.lanTransferActive || cloudTransferRunning)} />

            {/* Level 1 中间：书架搜索框，范围切换“书名作者 | 正文”；正文结果在框下展开 */}
            <div className="shelf-quick-filter-anchor" ref={searchBoxRef}>
              <div className={`shelf-quick-filter-box${searchMode === "body" ? " is-body" : ""}`}>
                <span className="shelf-quick-filter-icon" aria-hidden="true">
                  <SearchIcon />
                </span>
                {searchMode === "body" && bodySearch ? (
                  <input
                    ref={quickInputRef}
                    className="shelf-quick-filter-input"
                    type="search"
                    placeholder={t("search.placeholder.all")}
                    value={bodySearch.query}
                    disabled={props.busy || bodySearch.indexStatus === "checking" || bodySearch.indexStatus === "indexing" || bodySearch.indexStatus === "cancelling"}
                    onFocus={() => setBodySearchOpen(true)}
                    onChange={(e) => {
                      bodySearch.onQueryChange(e.target.value);
                      setBodySearchOpen(true);
                    }}
                    aria-label={t("search.placeholder.all")}
                  />
                ) : (
                  <input
                    ref={quickInputRef}
                    className="shelf-quick-filter-input"
                    type="search"
                    placeholder={t("shelfMain.search.quick")}
                    value={query}
                    disabled={props.busy}
                    onChange={(e) => setQuery(e.target.value)}
                    aria-label={t("shelfMain.search.quick.label")}
                  />
                )}
                {topSearchClearable && (
                  <button
                    className="shelf-quick-filter-clear"
                    type="button"
                    onClick={clearTopSearch}
                    aria-label={t("shelfMain.search.clear")}
                    title={t("shelfMain.search.clear.tip")}
                  >
                    <CloseIcon />
                  </button>
                )}
                {bodySearch && searchScopeSwitch}
              </div>
              {bodySearch && (
                <ShelfBodySearchDropdown
                  open={searchMode === "body" && bodySearchOpen}
                  body={bodySearch}
                  anchor={searchBoxRef.current}
                  onClose={closeBodySearch}
                  onManageIndex={() => openSettings("storage")}
                />
              )}
            </div>

            {/* Level 1 右侧：导入图书主按钮、视图切换 [⊞/☰]、设置 */}
            <div className="shelf-actions-zone-zen">
              <ShelfImportButton
                compact={false}
                disabled={Boolean(props.busy || props.importActive || cloudTransferRunning)}
                showDropHint={!coarsePointer}
                targetName={importTargetName}
                onImport={importHere}
                onImportFolder={props.onImportFolder ? () => {
                  if (!props.saveFileActive && !props.lanTransferActive) props.onImportFolder!();
                } : undefined}
                onOpenLanTransfer={openLanTransferFromImport}
                lanTransferDisabled={lanTransferImportDisabled}
                copyToLibrary={props.copyToLibrary}
                onCopyToLibraryChange={props.onCopyToLibraryChange}
                autoSeriesFolder={props.autoSeriesFolder}
                onAutoSeriesFolderChange={props.onAutoSeriesFolderChange}
              />

              <div className="shelf-view-toggle-group" role="group" aria-label={t("shelfMain.viewToggle")}>
                {VIEW_MODES.map(([mode, Icon]) => (
                  <button key={mode} type="button"
                    className={`shelf-view-toggle-btn${viewMode === mode ? " active" : ""}`}
                    onClick={() => handleViewModeChange(mode)}
                    title={t(`shelfMain.view.${mode}`)} aria-label={t(`shelfMain.view.${mode}`)}
                    aria-pressed={viewMode === mode}>
                    <Icon />
                  </button>
                ))}
              </div>

              {/* 批量管理切换 */}
              <button
                className="shelf-manage-toggle-btn"
                type="button"
                onClick={enterSelection}
                disabled={props.busy || (props.entries.length === 0 && selectableEmptyFolderIds.size === 0)}
                title={t("shelfMain.batch.enter.tip")}
                data-testid="shelf-batch-select-btn"
              >
                <CheckListIcon />
                <span>{t("shelfMain.batch.enter")}</span>
              </button>

              {filterButton}

              {/* 设置按钮 */}
              <button
                className="shelf-icon-btn-zen"
                ref={menuButtonRef}
                type="button"
                aria-label={settingsLabel}
                aria-expanded={settingsOpen}
                aria-haspopup="dialog"
                onClick={() => openSettings()}
                disabled={props.busy}
                title={t("shelfSettings.title")}
              >
                <SettingsIcon />
                {updateDot && <span className="app-update-dot" aria-hidden="true" />}
              </button>
            </div>
          </div>
        )}
      </header>
      {tabPick && props.readerTabs && (
        <ShelfTabPickBar pick={tabPick} max={props.readerTabs.max} openIds={props.readerTabs.openIds} />
      )}

      {/* 设置页：PC 对话框，触屏全屏页 */}
      <ShelfSettingsPage {...settingsPageProps} open={settingsOpen} onClose={closeSettings} />
      {props.settingsBackup?.dialog}
      {settingsWarm && <PanelPaintWarmup active>
        <ShelfSettingsPage {...settingsPageProps} initialSection={undefined} open warm={settingsWarm} onClose={closeSettings} />
      </PanelPaintWarmup>}

      {filterWarm && <PanelPaintWarmup active>
        <ShelfFilterPanel
          open
          warm
          presentation={isCompactMobile ? "sheet" : "popover"}
          anchor={filterButtonRef.current}
          filters={filters}
          facets={filterFacets}
          matchingCount={visible.length}
          groupBy={groupBy}
          onGroupByChange={noopShelfWarmVoid}
          onFiltersChange={noopShelfWarmVoid}
          onClose={noopShelfWarmVoid}
          sort={sort}
          onSortChange={noopShelfWarmVoid}
          viewMode={viewMode}
          onViewModeChange={noopShelfWarmVoid}
          density={density}
          onDensityChange={noopShelfWarmVoid}
        />
      </PanelPaintWarmup>}

      {actionSheetWarm && <PanelPaintWarmup active>
        <ShelfActionMenu
          warm
          presentation="sheet"
          closing={false}
          label=""
          header={<span className="shelf-action-sheet-title">&nbsp;</span>}
          groups={WARM_ACTION_SHEET_GROUPS}
          anchor={WARM_MENU_ANCHOR}
          focusFirstItem={false}
          onAction={noopShelfWarmAction}
          onDismiss={noopShelfWarmVoid}
        />
      </PanelPaintWarmup>}

      {/* 筛选与排序：PC 浮层，手机底部面板（手机上兼管排序、视图、密度） */}
      <ShelfFilterPanel
        open={filterOpen}
        presentation={isCompactMobile ? "sheet" : "popover"}
        anchor={filterButtonRef.current}
        filters={filters}
        facets={filterFacets}
        matchingCount={visible.length}
        groupBy={groupBy}
        onGroupByChange={(mode) => {
          if (mode !== "folder" && scope.type !== "root") setScope({ type: "root" });
          grouping.change(mode);
        }}
        onFiltersChange={setFilters}
        onClose={closeFilter}
        sort={sort}
        onSortChange={setSort}
        viewMode={viewMode}
        onViewModeChange={handleViewModeChange}
        density={density}
        onDensityChange={setDensity}
      />

      {bodySearch && isCompactMobile && (
        <ShelfBodySearchPage
          open={searchMode === "body" && bodySearchOpen}
          body={bodySearch}
          busy={props.busy}
          onClose={leaveBodySearch}
          onManageIndex={() => openSettings("storage")}
        />
      )}

      {/* Level 2: 紧凑型“正在阅读”续读控制台 */}
      {!spatial && <ShelfResumeStage
        compact={isCompactMobile}
        entries={props.entries}
        provider={thumbnailProvider}
        busy={props.busy}
        warmReady={shelfPainted && !props.busy && !props.returning}
        idleGate={shelfIdleGate}
        onOpen={handleOpenBook}
      />}

      {props.libraryServices && props.readingLetterSlip && (
        <ShelfLetterSlip
          letter={props.readingLetterSlip.letter}
          onOpen={props.readingLetterSlip.onOpen}
        />
      )}

      {/* Level 3: 状态与分类胶囊轨 */}
      <nav className="shelf-nav-rail" aria-label={t("shelfMain.nav")}>
        <div className="shelf-nav-rail-left">
          {/* 状态分流胶囊组（手机端合并为单个分类选择下拉，桌面保留平铺胶囊） */}
          {isCompactMobile ? (
            <div className="shelf-category-select-wrap" ref={categoryDropdownRef}>
              <button
                className="shelf-category-dropdown-btn"
                type="button"
                onClick={() => setCategoryMenuOpen(!categoryMenuOpen)}
                aria-expanded={categoryMenuOpen}
                title={t("shelfMain.category.choose")}
              >
                <span>{t("shelfMain.category.withCount", { label: categoryLabels[statusTab], count: categoryCounts[statusTab] })}</span>
                <ChevronDownIcon />
              </button>
              {categoryMenuPresence.present && (
                <div
                  ref={categoryPopoverRef}
                  className={`shelf-category-popover-menu ui-dropdown-surface${categoryMenuPresence.closing ? " is-closing" : ""}`}
                  role="menu"
                >
                  <DropdownBackdrop />
                  <div className="ui-dropdown-content">
                    {(["all", "reading", "unread", "finished", "shelved", "favorites"] as ShelfStatusTab[]).map((tab) => (
                      <button
                        key={tab}
                        className={`shelf-category-menu-item${statusTab === tab ? " selected" : ""}`}
                        type="button"
                        role="menuitem"
                        onClick={() => {
                          setStatusTab(tab);
                          setCategoryMenuOpen(false);
                        }}
                      >
                        {tab === "favorites" ? <StarIcon filled={statusTab === "favorites"} /> : null}
                        <span>{categoryLabels[tab]}</span>
                        <span className="shelf-capsule-count">{categoryCounts[tab]}</span>
                      </button>
                    ))}
                  </div>
                </div>
              )}
            </div>
          ) : (
            <div className="shelf-capsule-tabs" role="tablist" aria-label={t("shelfMain.category.tabs")}>
              <button
                className={`shelf-capsule-tab${statusTab === "all" ? " active" : ""}`}
                type="button"
                role="tab"
                aria-selected={statusTab === "all"}
                onClick={() => setStatusTab("all")}
              >
                <span>{categoryLabels.all}</span>
                <span className="shelf-capsule-count">{allCount}</span>
              </button>
              <button
                className={`shelf-capsule-tab${statusTab === "reading" ? " active" : ""}`}
                type="button"
                role="tab"
                aria-selected={statusTab === "reading"}
                onClick={() => setStatusTab("reading")}
              >
                <span>{categoryLabels.reading}</span>
                <span className="shelf-capsule-count">{readingCount}</span>
              </button>
              <button
                className={`shelf-capsule-tab${statusTab === "unread" ? " active" : ""}`}
                type="button"
                role="tab"
                aria-selected={statusTab === "unread"}
                onClick={() => setStatusTab("unread")}
              >
                <span>{categoryLabels.unread}</span>
                <span className="shelf-capsule-count">{unreadCount}</span>
              </button>
              <button
                className={`shelf-capsule-tab${statusTab === "finished" ? " active" : ""}`}
                type="button"
                role="tab"
                aria-selected={statusTab === "finished"}
                onClick={() => setStatusTab("finished")}
              >
                <span>{categoryLabels.finished}</span>
                <span className="shelf-capsule-count">{finishedCount}</span>
              </button>
              {/* 搁置书籍不多时不占横向胶囊位，窄屏不折行也不溢出。 */}
              {(shelvedCount > 0 || statusTab === "shelved") && (
                <button
                  className={`shelf-capsule-tab${statusTab === "shelved" ? " active" : ""}`}
                  type="button"
                  role="tab"
                  aria-selected={statusTab === "shelved"}
                  onClick={() => setStatusTab("shelved")}
                >
                  <span>{categoryLabels.shelved}</span>
                  <span className="shelf-capsule-count">{shelvedCount}</span>
                </button>
              )}
              <button
                className={`shelf-capsule-tab${statusTab === "favorites" ? " active" : ""}`}
                type="button"
                role="tab"
                aria-selected={statusTab === "favorites"}
                onClick={() => setStatusTab("favorites")}
              >
                <StarIcon filled={statusTab === "favorites"} />
                <span>{categoryLabels.favorites}</span>
                <span className="shelf-capsule-count">{favoriteCount}</span>
              </button>
            </div>
          )}

          {/* 集中式书架排法与文件夹选择下拉（统一承载文件夹/平铺/系列/作者/标签与文件夹树） */}
          <div className="shelf-folder-dropdown-wrap" ref={folderDropdownRef}>
            <button
              ref={folderDropdownButton}
              className={`shelf-folder-dropdown-btn${scope.type === "folder" || (!spatial && groupBy !== "folder") ? " active" : ""}`}
              type="button"
              onClick={() => setFolderMenuOpen(!folderMenuOpen)}
              aria-expanded={folderMenuOpen}
              title={t("shelfMain.folders.choose")}
            >
              <FolderIcon />
              <span className="shelf-folder-dropdown-label" title={currentFolder?.name}>
                {!spatial && groupBy === "series"
                  ? t("shelfMain.folders.bySeries")
                  : !spatial && groupBy === "author"
                    ? t("shelfMain.folders.byAuthor")
                    : !spatial && groupBy === "tag"
                      ? t("shelfMain.folders.byTag")
                      : scope.type === "folder"
                        ? currentFolder?.name ?? t("shelfMain.folders.fallback")
                        : scope.type === "all"
                          ? t("shelfMain.folders.flat")
                          : t("shelfMain.folders.byFolder")}
              </span>
              <ChevronDownIcon />
            </button>
            {folderMenuPresence.present && (
              <div
                ref={folderPopoverRef}
                className={`shelf-folder-popover-menu ui-dropdown-surface${folderMenuPresence.closing ? " is-closing" : ""}`}
              >
                <DropdownBackdrop />
                <div className="ui-dropdown-content">
                {/* 书架排法：按文件夹、全部书籍平铺，非空间书架时叠加按系列/作者/标签分组。 */}
                <button
                  className={`shelf-folder-menu-item shelf-folder-menu-mode${groupBy === "folder" && scope.type === "root" ? " selected" : ""}`}
                  type="button"
                  data-group-mode="folder"
                  onClick={() => {
                    grouping.change("folder");
                    setScope({ type: "root" });
                    setFolderMenuOpen(false);
                  }}
                >
                  <span className="shelf-folder-menu-mode-text">
                    <span>{t("shelfMain.folders.byFolder")}</span>
                    <small>{t("shelfMain.folders.byFolder.detail")}</small>
                  </span>
                </button>
                <button
                  className={`shelf-folder-menu-item shelf-folder-menu-mode${groupBy === "folder" && scope.type === "all" ? " selected" : ""}`}
                  type="button"
                  onClick={() => {
                    grouping.change("folder");
                    setScope({ type: "all" });
                    setFolderMenuOpen(false);
                  }}
                >
                  <span className="shelf-folder-menu-mode-text">
                    <span>{t("shelfMain.folders.flat")}</span>
                    <small>{t("shelfMain.folders.flat.detail")}</small>
                  </span>
                  <span className="shelf-capsule-count">{props.entries.length}</span>
                </button>
                {!spatial && (
                  <>
                    {(
                      [
                        ["series", "shelfMain.folders.bySeries", "shelfMain.folders.bySeries.detail"],
                        ["author", "shelfMain.folders.byAuthor", "shelfMain.folders.byAuthor.detail"],
                        ["tag", "shelfMain.folders.byTag", "shelfMain.folders.byTag.detail"],
                      ] as const
                    ).map(([mode, labelKey, detailKey]) => (
                      <button
                        key={mode}
                        className={`shelf-folder-menu-item shelf-folder-menu-mode${groupBy === mode ? " selected" : ""}`}
                        type="button"
                        data-group-mode={mode}
                        onClick={() => {
                          if (scope.type !== "root") setScope({ type: "root" });
                          grouping.change(mode);
                          setFolderMenuOpen(false);
                        }}
                      >
                        <span className="shelf-folder-menu-mode-text">
                          <span>{t(labelKey)}</span>
                          <small>{t(detailKey)}</small>
                        </span>
                      </button>
                    ))}
                  </>
                )}
                <div className="shelf-folder-menu-divider" />
                {folderTreeRows.length > 0 && (
                  <div className="shelf-folder-menu-caption">{t("shelfMain.folders.open")}</div>
                )}
                {folderTreeRows.map(({ node, depth, hasChildren, expanded, current }) => (
                  <div
                    key={node.id}
                    className={`shelf-folder-tree-row${groupBy === "folder" && current ? " selected" : ""}`}
                    style={{ paddingLeft: `${depth * 16}px` }}
                  >
                    {hasChildren ? (
                      <button
                        className={`shelf-folder-tree-caret${expanded ? " expanded" : ""}`}
                        type="button"
                        aria-label={t(expanded ? "shelfMain.folders.collapse.one" : "shelfMain.folders.expand.one", { name: node.name })}
                        aria-expanded={expanded}
                        onClick={() => setFolderTreeOpen(node.id, !expanded)}
                      >
                        <ChevronDownIcon />
                      </button>
                    ) : (
                      <span className="shelf-folder-tree-gap" aria-hidden="true" />
                    )}
                    <button
                      className="shelf-folder-menu-item"
                      type="button"
                      onClick={() => {
                        grouping.change("folder");
                        leaveCustomShelf();
                        setScope({ type: "folder", folderId: node.id });
                        setFolderMenuOpen(false);
                      }}
                    >
                      <span>{node.name}</span>
                      <span className="shelf-capsule-count">{folderSubtreeBooksMap.get(node.id)?.length ?? 0}</span>
                    </button>
                  </div>
                ))}
                <div className="shelf-folder-menu-divider" />
                <button
                  className="shelf-folder-menu-new-btn"
                  type="button"
                  disabled={currentFolderLevelFive}
                  onClick={() => {
                    folderDropdownButton.current?.focus({ preventScroll: true });
                    setFolderMenuOpen(false);
                    setCreateFolderOpen({ parentId: currentFolder?.id ?? null });
                  }}
                >
                  <PlusIcon />
                  <span>
                    {currentFolder
                      ? t("shelfMain.folders.newIn", { name: currentFolder.name })
                      : t("shelfMain.folders.new")}
                  </span>
                </button>
                </div>
              </div>
            )}
          </div>


        </div>

        {/* 右侧排序与密度轨（移动端紧凑模式由设置抽屉统一承接，外部不重复显示） */}
        {!isCompactMobile && (
          <div className="shelf-nav-rail-right">
            <div className="shelf-sort-select-container" style={{ position: "relative" }}>
              <ShelfSelect
                value={sort}
                busy={props.busy}
                title={scope.type === "folder" ? t("shelfFolder.modal.sort") : t("shelfMain.sort")}
                options={[
                  { value: "recent", label: t("shelfMain.sort.recent") },
                  { value: "added", label: t("shelfMain.sort.added") },
                  { value: "title", label: t("shelfMain.sort.title") },
                  { value: "series", label: t("shelfMain.sort.series") },
                  { value: "progress", label: t("shelfMain.sort.progress") },
                ]}
                onChange={(val) => setSort(val as ShelfSort)}
              />
              <select
                className="shelf-sort-select-zen"
                value={sort}
                disabled={props.busy}
                onChange={(e) => setSort(e.target.value as ShelfSort)}
                aria-label={t("shelfMain.sort")}
                style={{ position: "absolute", opacity: 0, pointerEvents: "none", width: 0, height: 0 }}
                tabIndex={-1}
                aria-hidden="true"
              >
                <option value="recent">{t("shelfMain.sort.recent")}</option>
                <option value="added">{t("shelfMain.sort.added")}</option>
                <option value="title">{t("shelfMain.sort.title")}</option>
                <option value="series">{t("shelfMain.sort.series")}</option>
                <option value="progress">{t("shelfMain.sort.progress")}</option>
              </select>
            </div>

            {!spatial && <button
              className="shelf-icon-btn-zen shelf-density-btn"
              type="button"
              onClick={() => setDensity(NEXT_SHELF_DENSITY[density])}
              title={t("shelfMain.density.tip", { current: t(SHELF_DENSITY_LABEL[density]), next: t(SHELF_DENSITY_LABEL[NEXT_SHELF_DENSITY[density]]) })}
            >
              {t(SHELF_DENSITY_LABEL[density])}
            </button>}
          </div>
        )}
        {isCompactMobile && spatial && (
          <div className="shelf-nav-rail-spatial-slot" ref={setSpatialToolsHost} />
        )}
      </nav>

      {/* ER-0323：自定义/智能书架激活时只占一条面包屑：名称、命中数、编辑与返回全部。 */}
      {activeCustomShelf && (
        <div className={`shelf-folder-path-bar${isCompactMobile ? " is-compact" : ""}`} data-custom-shelf-bar={activeCustomShelf.id}>
          <nav className="shelf-folder-path-crumbs" aria-label={t("shelfMain.customShelf.current", { name: activeCustomShelf.name })}>
            <span className="shelf-folder-path-here" aria-current="page" title={activeCustomShelf.name}>{activeCustomShelf.name}</span>
          </nav>
          {!isCompactMobile && (
            <span className="shelf-folder-path-count">{tn("shelfMain.customShelf.match", source.length, { count: source.length })}</span>
          )}
          <span className="shelf-folder-path-spacer" />
          <button
            className="shelf-folder-path-action"
            type="button"
            disabled={props.busy}
            onClick={() => setCustomShelfDialog({ mode: "edit", shelfId: activeCustomShelf.id })}
          >
            <EditIcon />
            <span>{t("shelfMain.customShelf.editAction")}</span>
          </button>
          <button className="shelf-folder-path-action" type="button" disabled={props.busy} onClick={leaveCustomShelf}>
            <BookLogoIcon />
            <span>{t("shelfMain.customShelf.backToAll")}</span>
          </button>
        </div>
      )}

      {/* 当前文件夹路径栏：返回上一级、可点的各级路径、直属/合计和文件夹操作 */}
      {activeVirtualGroup ? <ShelfGroupPath group={activeVirtualGroup} onBack={grouping.back} /> : !activeCustomShelf && scope.type === "folder" && currentFolder && (
        <>
          <div className={`shelf-folder-path-bar${isCompactMobile ? " is-compact" : ""}`}>
            <button
              {...pathDropProps("shelf-folder-path-back", currentFolderParentId)}
              type="button"
              onClick={() => setScope(currentFolderParentId === null
                ? { type: "root" }
                : { type: "folder", folderId: currentFolderParentId })}
              title={t("shelfMain.folder.up")}
              aria-label={t("shelfMain.folder.up")}
            >
              <ArrowLeftIcon />
            </button>
            <nav ref={folderCrumbsRef} className="shelf-folder-path-crumbs" aria-label={t("shelfMain.folder.path")}>
              <button
                {...pathDropProps("shelf-folder-path-crumb", null)}
                type="button"
                onClick={() => setScope({ type: "root" })}
              >
                {t("shelfMain.folder.root")}
              </button>
              {currentFolderPath.map((node) => {
                const here = node.id === currentFolder.id;
                return (
                  <span key={node.id} className="shelf-folder-path-segment">
                    <span className="shelf-folder-path-sep" aria-hidden="true">›</span>
                    {here ? (
                      <span className="shelf-folder-path-here" aria-current="page" title={node.name}>{node.name}</span>
                    ) : (
                      <button
                        {...pathDropProps("shelf-folder-path-crumb", node.id)}
                        type="button"
                        onClick={() => setScope({ type: "folder", folderId: node.id })}
                      >
                        {node.name}
                      </button>
                    )}
                  </span>
                );
              })}
            </nav>
            {!isCompactMobile && (
              <span className="shelf-folder-path-count">
                {currentFolderHasChildren
                  ? t("shelfMain.folder.directTotal", { direct: currentFolderDirectCount, total: currentFolderTotalCount })
                  : tn("shelfMain.folder.bookCount", currentFolderTotalCount, { count: currentFolderTotalCount })}
              </span>
            )}
            <span className="shelf-folder-path-spacer" />
            {groupBy === "folder" && !spatial && <button className="shelf-folder-series-toggle" type="button"
              aria-pressed={grouping.folderSeries} onClick={grouping.toggleFolderSeries}>{t("shelfMenu.group.folderSeries")}</button>}
            {!isCompactMobile && (
              <>
                <button
                  className="shelf-folder-path-action"
                  type="button"
                  onClick={importHere}
                  disabled={props.busy || props.importActive}
                >
                  <PlusIcon />
                  <span>{t("shelfFolder.importHere")}</span>
                </button>
                <button
                  className="shelf-folder-path-action"
                  type="button"
                  disabled={props.busy || currentFolderLevelFive}
                  title={currentFolderLevelFive ? t("shelfMain.folder.levelFive.short") : t("shelfMain.folder.newChild")}
                  onClick={() => setCreateFolderOpen({ parentId: currentFolder.id })}
                >
                  <PlusIcon />
                  <span>{t("shelfMain.folder.newChild")}</span>
                </button>
              </>
            )}
            <div className="shelf-folder-active-more-wrap" ref={folderActiveMoreRef}>
              <button
                ref={folderActiveMoreButton}
                className="shelf-folder-path-more"
                type="button"
                onClick={() => setFolderActiveMoreOpen(!folderActiveMoreOpen)}
                aria-expanded={folderActiveMoreOpen}
                aria-haspopup="menu"
                title={t("shelfMain.folder.actions")}
                aria-label={t("shelfMain.folder.actions")}
              >
                <DotsVerticalIcon />
              </button>
              {folderActiveMorePresence.present && (
                <div
                  ref={folderActiveMoreMenuRef}
                  className={`shelf-folder-active-menu ui-dropdown-surface${folderActiveMorePresence.closing ? " is-closing" : ""}`}
                  role="menu"
                >
                  <DropdownBackdrop />
                  <div className="ui-dropdown-content">
                  <button
                    className="shelf-folder-menu-item shelf-folder-menu-compact-only"
                    type="button"
                    disabled={props.busy || props.importActive}
                    onClick={() => {
                      closeFolderActiveMore();
                      importHere();
                    }}
                  >
                    <PlusIcon />
                    <span>{t("shelfFolder.importHere")}</span>
                  </button>
                  <button
                    className="shelf-folder-menu-item shelf-folder-menu-compact-only"
                    type="button"
                    disabled={props.busy || currentFolderLevelFive}
                    onClick={() => {
                      closeFolderActiveMore();
                      setCreateFolderOpen({ parentId: currentFolder.id });
                    }}
                  >
                    <PlusIcon />
                    <span>{currentFolderLevelFive ? t("shelfMain.folder.levelFive.short") : t("shelfMain.folder.newChild")}</span>
                  </button>
                  {canOrganize && (
                    <button
                      className="shelf-folder-menu-item"
                      type="button"
                      disabled={props.busy}
                      onClick={() => {
                        closeFolderActiveMore();
                        setAddBooksFolder(currentFolder);
                      }}
                    >
                      <CheckListIcon />
                      <span>{t("shelfFolder.addBooks.open")}</span>
                    </button>
                  )}
                  {onExportBooks && (
                    <button
                      className="shelf-folder-menu-item"
                      type="button"
                      disabled={bookExportDisabled || currentFolderTotalCount === 0}
                      onClick={() => {
                        closeFolderActiveMore();
                        handleExportFolderBooks(currentFolder.id);
                      }}
                    >
                      <ExportIcon />
                      <span>{t("bookExport.action")}</span>
                    </button>
                  )}
                  <button
                    className="shelf-folder-menu-item"
                    type="button"
                    onClick={() => {
                      closeFolderActiveMore();
                      setRenameFolderTarget(currentFolder);
                    }}
                  >
                    <EditIcon />
                    <span>{t("shelfMain.folder.rename")}</span>
                  </button>
                  {canOrganize && (
                    <button
                      className="shelf-folder-menu-item"
                      type="button"
                      disabled={props.busy}
                      onClick={() => {
                        closeFolderActiveMore();
                        setMoveFolderTarget(currentFolder);
                      }}
                    >
                      <FolderIcon />
                      <span>{t("shelfMain.folder.move")}</span>
                    </button>
                  )}
                  <button
                    className="shelf-folder-menu-item danger"
                    type="button"
                    onClick={() => {
                      closeFolderActiveMore();
                      setDissolveFolderTarget(currentFolder);
                    }}
                  >
                    <TrashIcon />
                    <span>{t("shelfMain.folder.dissolve")}</span>
                  </button>
                  </div>
                </div>
              )}
            </div>
          </div>
          <div className="shelf-folder-path-meta">
            {currentFolderHasChildren
              ? t("shelfMain.folder.directTotal", { direct: currentFolderDirectCount, total: currentFolderTotalCount })
              : tn("shelfMain.folder.bookCount", currentFolderTotalCount, { count: currentFolderTotalCount })}
          </div>
          {currentFolderLevelFive && (
            <div className="shelf-folder-level-hint" role="note">{folderLevelLimit}</div>
          )}
        </>
      )}

      {/* 生效的筛选：每个维度一个可删除的摘要标签，不逐个列出选中的值 */}
      <ShelfFilterSummary filters={filters} facets={filterFacets} compact={isCompactMobile} onFiltersChange={setFilters} />

      {/* 书库刷新失败：已知的卡片和文件夹照常显示，只多一条可重试的提示 */}
      {library.kind === "ready" && library.refreshError && (
        <div className="shelf-library-banner" role="alert">
          <span className="shelf-library-banner-text">{t("notice.shelf.refreshFailed", { error: library.refreshError })}</span>
          {props.onRetryLibraryLoad && (
            <button type="button" className="shelf-selection-cancel" onClick={props.onRetryLibraryLoad}>
              {t("shelfMain.library.retry")}
            </button>
          )}
        </div>
      )}

      {/* 云端同步了空文件夹但尚无本机书籍时，保留显眼的原书下载入口 */}
      {library.kind === "ready" &&
        props.entries.length === 0 &&
        activeFolders.length > 0 &&
        scope.type !== "all" &&
        props.cloudUpload &&
        cloudSync.status?.connection &&
        cloudSync.status.cloudOnlyBookCount > 0 && (
          <div className="shelf-cloud-download-banner" role="status">
            <span className="shelf-cloud-download-banner-text">
              <CloudDownloadIcon />
              <span>{t("cloudSync.download.bannerText", { count: cloudSync.status.cloudOnlyBookCount })}</span>
            </span>
            <button
              type="button"
              className="ui-btn is-primary"
              disabled={props.busy || props.importActive || cloudTransferRunning || emptyCloudLoading}
              onClick={() => void handleOpenCloudDownloadFromEmptyShelf()}
            >
              {t("cloudSync.download.bannerAction")}
            </button>
          </div>
        )}

      {/* 书架内容区 */}
      {library.kind === "loading" ? (
        <div className="shelf-empty shelf-library-state" role="status" aria-live="polite">
          <div className="shelf-empty-title">{t("shelfMain.library.loading")}</div>
        </div>
      ) : library.kind === "failed" ? (
        <ShelfEmptyState icon={<BookLogoIcon />} title={t("shelfMain.library.failed")} hint={library.error}>
          {props.onRetryLibraryLoad && (
            <button className="shelf-empty-btn" type="button" onClick={props.onRetryLibraryLoad}>
              <span>{t("shelfMain.library.retry")}</span>
            </button>
          )}
        </ShelfEmptyState>
      ) : props.entries.length === 0 && (activeFolders.length === 0 || scope.type === "all") ? (
        <ShelfEmptyState icon={<BookLogoIcon />} title={t("shelfMain.empty.title")} hint={emptyShelfHint}>
          <div className="shelf-empty-actions">
            {props.cloudUpload && cloudSync.status?.connection && cloudSync.status.cloudOnlyBookCount > 0 && (
              <button
                className="shelf-empty-btn"
                type="button"
                onClick={() => void handleOpenCloudDownloadFromEmptyShelf()}
                disabled={props.busy || props.importActive || cloudTransferRunning || emptyCloudLoading}
              >
                <CloudDownloadIcon />
                <span>{t("cloudSync.download.emptyShelfAction", { count: cloudSync.status.cloudOnlyBookCount })}</span>
              </button>
            )}
            <button
              className="shelf-empty-btn"
              onClick={props.onImport}
              disabled={props.busy || props.importActive || cloudTransferRunning}
            >
              <PlusIcon />
              <span>{t("shelfMain.empty.import")}</span>
            </button>
          </div>
        </ShelfEmptyState>
      ) : activeCustomShelf && source.length === 0 ? (
        <ShelfEmptyState
          icon={<ShelfIcon />}
          title={t(activeCustomShelf.kind === "smart" ? "shelfMain.customShelf.emptySmart" : "shelfMain.customShelf.empty")}
          hint={t(activeCustomShelf.kind === "smart" ? "shelfMain.customShelf.rule.empty" : "shelfMain.customShelf.add.hint")}
        >
          <div className="shelf-empty-actions">
            <button className="shelf-empty-btn" type="button" disabled={props.busy}
              onClick={() => setCustomShelfDialog({ mode: "edit", shelfId: activeCustomShelf.id })}>
              <EditIcon />
              <span>{t("shelfMain.customShelf.editAction")}</span>
            </button>
            <button className="shelf-empty-btn" type="button" disabled={props.busy} onClick={leaveCustomShelf}>
              <BookLogoIcon />
              <span>{t("shelfMain.customShelf.backToAll")}</span>
            </button>
          </div>
        </ShelfEmptyState>
      ) : scope.type === "favorites" && favoriteBooks.length === 0 ? (
        <ShelfEmptyState icon={<StarIcon />} title={t("shelfMain.favorites.empty")} hint={t("shelfMain.favorites.hint")}>
          <button className="shelf-empty-btn" onClick={() => setScope({ type: "all" })} disabled={props.busy}>
            <BookLogoIcon />
            <span>{t("shelfMain.favorites.viewAll")}</span>
          </button>
        </ShelfEmptyState>
      ) : !activeCustomShelf && scope.type === "folder" && statusSource.length === 0
        && visibleFolders.length === 0 ? (
        <ShelfEmptyState icon={<FolderIcon />} title={t("shelfMain.folder.empty")} hint={t("shelfMain.folder.emptyHint")}>
<div className="shelf-empty-actions">
              {currentFolder && props.onImportIntoFolder && (
              <button className="shelf-empty-btn" type="button" onClick={importHere} disabled={props.busy || props.importActive || cloudTransferRunning}>
                <PlusIcon />
                <span>{t("shelfFolder.importHere")}</span>
              </button>
            )}
            {currentFolder && canOrganize && (
              <button className="shelf-empty-btn" type="button" onClick={() => setAddBooksFolder(currentFolder)} disabled={props.busy}>
                <CheckListIcon />
                <span>{t("shelfFolder.addBooks.open")}</span>
              </button>
            )}
            <button className="shelf-empty-btn" onClick={() => setScope({ type: "root" })} disabled={props.busy}>
              <BookLogoIcon />
              <span>{t("shelfMain.folder.back")}</span>
            </button>
          </div>
        </ShelfEmptyState>
      ) : grouping.mode === "tag" && !items.length && filteredEntries.length > 0 ? (
        <ShelfEmptyState icon={<TagIcon />} title={t("shelf.tags.empty")} hint={t("shelf.tags.hint")}>
          <button className="shelf-empty-btn" type="button" onClick={() => grouping.change("folder")}>{t("shelfMain.folder.back")}</button>
        </ShelfEmptyState>
      ) : visible.length === 0 && (spatial || visibleFolders.length === 0) ? (
        // Nothing matches: name the cause and offer the way back for each active narrowing.
        <ShelfEmptyState
          icon={<SearchIcon />}
          title={query.trim() ? t("shelfMain.search.none") : t("shelfMain.filter.none")}
          hint={query.trim() ? t("shelfMain.search.noneHint") : t("shelfMain.filter.noneHint")}
        >
          {(query || narrowedByFilters) && (
            <div className="shelf-empty-actions">
              {query && (
                <button className="shelf-selection-cancel" type="button" onClick={() => setQuery("")}>
                  {t("shelfMain.search.clearQuery")}
                </button>
              )}
              {narrowedByFilters && (
                <button className="shelf-selection-cancel" type="button" onClick={clearShelfFilters}>
                  {t("shelfMain.filter.clear")}
                </button>
              )}
            </div>
          )}
        </ShelfEmptyState>
      ) : spatial ? (
        <Suspense fallback={<div className="shelf-empty" role="status">{t("shelfMain.library.loading")}</div>}>
          <SpatialShelfView
            entries={visible}
            folderNameByBookId={folderNameByBookId}
            organization={organization}
            provider={thumbnailProvider}
            theme={props.theme}
            blocked={shelfInteractionBusy}
            canOrganize={canOrganize}
            onToggleFavorite={handleToggleFavorite}
            onOpen={handleOpenBook}
            onOpenInNewTab={tabs && ((id) => {
              if (!tabs.full || tabs.openIds.has(id)) tabs.onOpenInNewTab(id);
            })}
            onRequestMenu={requestMenu}
            onExitSpatial={() => handleViewModeChange("grid")}
            toolsHost={isCompactMobile ? spatialToolsHost : null}
          />
        </Suspense>
      ) : viewMode === "list" ? (
        <ShelfTableScroller>
          <table className="shelf-table">
            <thead>
              <tr>
                <th style={{ width: 44, textAlign: "center" }}>
                  {selectionMode ? t("shelfMain.table.select") : "#"}
                </th>
                <th className="shelf-table-cover-col">{t("shelfMain.table.cover")}</th>
                <th
                  className={`sortable${sort === "title" ? " active" : ""}`}
                  onClick={() => setSort("title")}
                  title={t("shelfMain.table.title.tip")}
                >
                  {t("shelfMain.table.title")} {sort === "title" ? "▾" : ""}
                </th>
                <th style={{ width: "16%" }}>{t("shelfMain.table.author")}</th>
                <th
                  className={`sortable${sort === "progress" ? " active" : ""}`}
                  style={{ width: 140 }}
                  onClick={() => setSort("progress")}
                  title={t("shelfMain.table.progress.tip")}
                >
                  {t("shelfMain.table.progress")} {sort === "progress" ? "▾" : ""}
                </th>
                <th style={{ width: 90 }}>{t("shelfMain.table.size")}</th>
                <th
                  className={`sortable${sort === "recent" ? " active" : ""}`}
                  style={{ width: 120 }}
                  onClick={() => setSort("recent")}
                  title={t("shelfMain.table.time.tip")}
                >
                  {t("shelfMain.table.time")} {sort === "recent" ? "▾" : ""}
                </th>
                <th className="shelf-table-action-th">{t("shelfMain.table.actions")}</th>
              </tr>
            </thead>
            <tbody>
              {(scope.type === "root" || scope.type === "folder") &&
                visibleFolders.map((folder) => (
                  <ShelfFolderTableRow
                    key={folder.id}
                    id={folder.id}
                    name={folder.name}
                    books={folderSubtreeBooksMap.get(folder.id) ?? EMPTY_SHELF_BOOKS}
                    childCount={folderIndex.childrenByParent.get(folder.id)?.length ?? 0}
                    provider={thumbnailProvider}
                    selectionMode={selectionMode}
                    selectionState={folderCardSelectionState(folder.id, folderSubtreeBooksMap.get(folder.id) ?? EMPTY_SHELF_BOOKS, selectedIds, selectedEmptyFolderIds, canOrganize)}
                    isDropTarget={props.externalDropFolderId === folder.id}
                    onOpen={handleOpenFolderModal}
                    onToggleSelected={toggleFolderSelected}
                  />
                ))}
              {/* 书籍区起点（列表几何的 contentTop），兼作虚拟化的前置占位。
                  占位行只放一个不跨列的空格子：窄屏用 CSS 隐去次要列，手机表格又是固定布局，
                  colSpan=8 会凭空撑出被隐去的列，与书名列平分余宽。 */}
              <tr className="shelf-table-book-start" style={{ height: `${virtualizer.topPadding}px` }} aria-hidden="true">
                <td style={{ padding: 0, border: "none" }} />
              </tr>
              {renderedItems.map((item, idx) => {
                if (item.kind === "group") return renderGroup(item);
                const { entry } = item;
                const actualIndex = virtualizer.isVirtual ? virtualizer.startIndex + idx : idx;
                const hash = entry.contentHash ?? entry.id;
                return (
                  <ShelfTableRow
                    key={entry.id}
                    entry={entry}
                    index={actualIndex}
                    provider={thumbnailProvider}
                    selected={selectedIds.has(entry.id)}
                    selectionMode={selectionMode}
                    isFavorite={isFavorite(organization, hash)}
                    menuOpen={openMenuKey === `list:${entry.id}`}
                    onOpen={handleOpenBook}
                    onToggleSelected={toggleSelected}
                    onToggleFavorite={handleToggleFavorite}
                    onRequestMenu={requestMenu}
                    onLongPress={handleBookLongPress}
                  />
                );
              })}
              {virtualizer.bottomPadding > 0 && (
                <tr style={{ height: `${virtualizer.bottomPadding}px` }} aria-hidden="true">
                  <td style={{ padding: 0, border: "none" }} />
                </tr>
              )}
            </tbody>
          </table>
        </ShelfTableScroller>
      ) : (
        <div key="level-page" className="shelf-level-page" ref={levelPageRef}>
          <div
            className="shelf-book-prefix"
            style={{
              paddingTop: virtualizer.topPadding > 0 ? `${virtualizer.topPadding}px` : undefined,
              paddingBottom: virtualizer.bottomPadding > 0 ? `${virtualizer.bottomPadding}px` : undefined,
            }}
          >
            <div className="shelf-grid shelf-book-grid">
              {renderedFolders.map((folder) => (
                <ShelfFolderCard
                  key={folder.id}
                  id={folder.id}
                  name={folder.name}
                  books={folderSubtreeBooksMap.get(folder.id) ?? EMPTY_SHELF_BOOKS}
                  childCount={folderIndex.childrenByParent.get(folder.id)?.length ?? 0}
                  provider={thumbnailProvider}
                  selectionMode={selectionMode}
                  selectionState={selectionMode
                    ? folderCardSelectionState(folder.id, folderSubtreeBooksMap.get(folder.id) ?? EMPTY_SHELF_BOOKS, selectedIds, selectedEmptyFolderIds, canOrganize)
                    : undefined}
                  onToggleSelected={toggleFolderSelected}
                  isDropTarget={(dropTarget?.type === "folder" && dropTarget.id === folder.id) || props.externalDropFolderId === folder.id}
                  menuOpen={openMenuKey === `folder:${folder.id}`}
                  onOpen={handleOpenFolderModal}
                  onRequestMenu={canOrganize ? requestMenu : undefined}
                />
              ))}
              {renderedItems.map(item => {
                if (item.kind === "group") return renderGroup(item);
                const { entry } = item;
                const isDropTargetBook = dropTarget?.type === "book" && dropTarget.id === entry.id;
                return (
                <ShelfCard
                  key={entry.id}
                  entry={entry}
                  surface="book"
                  selected={selectedIds.has(entry.id)}
                  selectionMode={selectionMode}
                  provider={thumbnailProvider}
                  isFavorite={isFavorite(organization, entry.contentHash ?? entry.id)}
                  isDragging={draggedEntry?.id === entry.id}
                  isDropTargetBook={isDropTargetBook}
                  incomingEntry={isDropTargetBook ? draggedEntry : null}
                  menuOpen={openMenuKey === `grid:${entry.id}`}
                  canSelect
                  canDrag={canOrganize}
                  onOpen={handleOpenBook}
                  onToggleSelected={toggleSelected}
                  onToggleFavorite={canOrganize ? handleToggleFavorite : undefined}
                  onRequestMenu={requestMenu}
                  onLongPress={handleBookLongPress}
                />
                );
              })}
            </div>
          </div>
        </div>
      )}

      {/* 新建文件夹弹层 */}
      {createFolderOpen && (
        <ShelfCreateFolderDialog
          existingNames={(folderIndex.childrenByParent.get(createFolderOpen.parentId) ?? []).map((folder) => folder.name)}
          busy={props.busy}
          subtitle={
            pendingMergeBooks && pendingMergeBooks.length >= 2
              ? t("shelfMain.merge", { first: pendingMergeBooks[0].title, second: pendingMergeBooks[1].title })
              : undefined
          }
          onCancel={() => {
            setCreateFolderOpen(null);
            setPendingMergeIds(null);
          }}
          onCreate={async (name) => {
            await handleCreateFolder(name, createFolderOpen.parentId);
          }}
        />
      )}

      {/* 重命名文件夹弹层 */}
      {renameFolderTarget && (
        <ShelfRenameDialog
          folderId={renameFolderTarget.id}
          currentName={renameFolderTarget.name}
          existingNames={(folderIndex.childrenByParent.get(folderIndex.byId.get(renameFolderTarget.id)?.parentId ?? null) ?? [])
            .map((folder) => folder.name)}
          busy={props.busy}
          onCancel={() => setRenameFolderTarget(null)}
          onRename={handleRenameFolder}
        />
      )}

      {/* 解散文件夹弹层 */}
      {dissolveFolderTarget && (
        <ShelfDissolveDialog
          folderId={dissolveFolderTarget.id}
          folderName={dissolveFolderTarget.name}
          busy={props.busy}
          onCancel={() => setDissolveFolderTarget(null)}
          onDissolve={handleDissolveFolder}
        />
      )}

      {infoEntry && <ShelfBookInfoDialog entry={infoEntry} provider={thumbnailProvider} onClose={() => setInfoId(null)}
        readingSeconds={props.libraryServices !== false && props.readingLog ? totalReadingSecondsForBook(props.readingLog, infoEntry) : undefined}
        hideLocation={props.libraryServices === false}
        onRefreshMetadata={onRefreshBookMetadata && (hash => onRefreshBookMetadata([hash]))}
        onManageTags={props.onUpdateBookTags && (() => { setInfoId(null); setTagTargetIds([infoEntry.id]); })} />}
      {tagTargets && props.onUpdateBookTags && <ShelfTagsDialog entries={tagTargets} library={props.entries}
        onUpdate={props.onUpdateBookTags} onClose={() => setTagTargetIds(null)} />}
      {statusTargets && props.onUpdateBookReadingStatus && <ShelfReadingStatusDialog entries={statusTargets}
        presentation={isCompactMobile ? "sheet" : "dialog"}
        onUpdate={props.onUpdateBookReadingStatus} onClose={() => setStatusTargetIds(null)} />}
      {/* ER-0323：新建 / 编辑 / 加入自定义书架的同一个弹层 */}
      {customShelfDialog && (
        <CustomShelfDialog
          shelves={customShelves}
          mode={customShelfDialog.mode}
          shelfId={customShelfDialog.mode === "edit" ? customShelfDialog.shelfId : undefined}
          initialKind={customShelfDialog.mode === "create" ? customShelfDialog.initialKind : undefined}
          initialBooks={customShelfDialog.mode === "add" ? customShelfDialog.bookHashes : undefined}
          library={props.entries}
          organization={organization}
          onSave={saveCustomShelf}
          onAdd={addBooksToCustomShelves}
          onDelete={removeCustomShelf}
          onClose={() => setCustomShelfDialog(null)}
        />
      )}

      {/* 移至文件夹选择器弹层 */}
      {moveDialogTargets && (
        <ShelfMoveDialog
          kind="book"
          targets={moveDialogTargets}
          organization={organization}
          currentFolderId={
            moveDialogTargets.length > 0
              ? (() => {
                  const firstFolder = effectiveFolderId(
                    organization,
                    moveDialogTargets[0].contentHash ?? moveDialogTargets[0].id
                  );
                  const allSame = moveDialogTargets.every(
                    (t) =>
                      effectiveFolderId(organization, t.contentHash ?? t.id) === firstFolder
                  );
                  return allSame ? firstFolder : null;
                })()
              : null
          }
          folders={moveDialogFolderOptions}
          busy={props.busy}
          onCancel={() => setMoveDialogTargetIds(null)}
          onMove={handleMoveConfirm}
          onCreateFolder={handleCreateFolder}
        />
      )}

      {moveFolderTarget && folderIndex.byId.has(moveFolderTarget.id) && (
        <ShelfMoveDialog
          kind="folder"
          folder={moveFolderTarget}
          organization={organization}
          currentFolderId={currentFolderParentId}
          folders={moveDialogFolderOptions}
          busy={props.busy}
          onCancel={() => setMoveFolderTarget(null)}
          onMove={handleMoveFolderConfirm}
          onCreateFolder={handleCreateFolder}
        />
      )}

      {/* 手机拟物居中文件夹弹窗 */}
      {activeFolderModal && (() => {
        const folder = activeFolders.find((f) => f.id === activeFolderModal.folderId);
        if (!folder) return null;
        const books = sortShelfEntries(folderBooksMap.get(folder.id) ?? [], folderSort);
        return (
          <ShelfFolderModal
            compact={isCompactMobile}
            folder={folder}
            books={books}
            sort={folderSort}
            sortDisabled={props.busy}
            onSortChange={chooseFolderSort}
            provider={thumbnailProvider}
            originRect={activeFolderModal.originRect}
            closing={folderModalClosing}
            draggedEntry={draggedEntry}
            organization={organization}
            modalRef={folderModalRef}
            menuBookId={openMenuKey?.startsWith("folderModal:") ? openMenuKey.slice("folderModal:".length) : null}
            folderMenuOpen={openMenuKey === `folderModalHead:${activeFolderModal.folderId}`}
            onClose={handleCloseFolderModal}
            onOpenBook={handleOpenBook}
            onRename={(fId, fName) => setRenameFolderTarget({ id: fId, name: fName })}
            onDissolve={(fId, fName) => setDissolveFolderTarget({ id: fId, name: fName })}
            onExportBooks={onExportBooks ? () => handleExportFolderBooks(folder.id) : undefined}
            exportDisabled={bookExportDisabled}
            onImportBooks={props.onImportIntoFolder ? () => importInto(folder) : undefined}
            onAddBooks={canOrganize ? () => setAddBooksFolder(folder) : undefined}
            addDisabled={Boolean(props.busy || props.importActive)}
            onToggleFavorite={handleToggleFavorite}
            onRequestMenu={requestMenu}
            onLongPress={handleFolderModalLongPress}
          />
        );
      })()}

      {addBooksFolder && activeFolders.some((f) => f.id === addBooksFolder.id) && (
        <ShelfFolderAddBooksDialog
          folder={addBooksFolder}
          entries={props.entries}
          organization={organization}
          busy={Boolean(props.busy)}
          onCancel={() => setAddBooksFolder(null)}
          onAdd={async (entryIds) => {
            await onApplyOrganization?.({ type: "moveBooks", contentHashes: entryIds, folderId: addBooksFolder.id });
            setAddBooksFolder(null);
          }}
        />
      )}

      {/* 缺失源文件时，若已连网盘则优先提供「从网盘恢复原书」与「重新定位本机文件」二选一 */}
      {missingBookChoice && (
        <div
          className="shelf-confirm-backdrop"
          role="presentation"
          onClick={(e) => { if (e.target === e.currentTarget) setMissingBookChoice(null); }}
        >
          <div className="shelf-confirm" role="dialog" aria-modal="true" aria-label={t("cloudSync.download.missingDialog.title")}>
            <h3 className="shelf-confirm-title">{t("cloudSync.download.missingDialog.title")}</h3>
            <p className="shelf-confirm-body">
              {t("cloudSync.download.missingDialog.body", { title: missingBookChoice.title || missingBookChoice.fileName })}
            </p>
            <div className="shelf-confirm-choices">
              <button
                type="button"
                className="ui-btn is-primary"
                onClick={() => {
                  const hash = missingBookChoice.contentHash ?? missingBookChoice.id;
                  setMissingBookChoice(null);
                  requestCloudBookDownload([hash]);
                }}
              >
                {t("cloudSync.download.restoreAction")}
              </button>
              <button
                type="button"
                className="ui-btn"
                onClick={() => {
                  const id = missingBookChoice.id;
                  setMissingBookChoice(null);
                  onOpen(id);
                }}
              >
                {t("cloudSync.download.missingDialog.relocate")}
              </button>
            </div>
            <button
              type="button"
              className="ui-btn shelf-confirm-dismiss"
              onClick={() => setMissingBookChoice(null)}
            >
              {t("cloudSync.upload.cancel")}
            </button>
          </div>
        </div>
      )}

      {/* 删除/批量清理确认弹层 */}
      {(deleteTargets || deleteTargetFolders) && (
        <ShelfDeleteDialog
          key={deleteTargets?.map(({ id }) => id).join(",")}
          books={deleteTargets ?? []}
          privateShelf={props.libraryServices === false}
          folders={deleteTargetFolders ?? []}
          busy={Boolean(props.busy || props.importActive || batchDissolvingFolders)}
          closing={deleteTargetsClosing}
          onCancel={handleCancelDelete}
          onConfirm={(deleteSourceFiles) => {
            const bookIds = deleteTargets?.map(({ id }) => id) ?? [];
            const folderIds = deleteTargetFolders?.map(({ id }) => id) ?? [];
            const orderedFolderIds = collectSubtreeFolderIdsBottomUp(folderIds, folderIndex.childrenByParent);
            setDeleteTargetIds(null);
            setDeleteTargetFolderIds(null);
            void (async () => {
              if (bookIds.length > 1) await props.onDeleteMany(bookIds, deleteSourceFiles);
              else if (bookIds.length === 1) await props.onDelete(bookIds[0], deleteSourceFiles);
              if (orderedFolderIds.length > 0 && onApplyOrganization) {
                setBatchDissolvingFolders(true);
                try {
                  for (const folderId of orderedFolderIds) {
                    await onApplyOrganization({ type: "deleteFolder", folderId });
                    if (activeFolderModal?.folderId === folderId) handleCloseFolderModal();
                  }
                } catch {
                  return; // The notice is already shown; leave the selection available for retry.
                } finally {
                  setBatchDissolvingFolders(false);
                }
              }
              if (selectionMode) exitSelection();
            })();
          }}
        />
      )}

      {/* Tier-0 书架拖拽遮罩、文件夹落点条与 ref 驱动的 translate3d 跟手浮层 */}
      <ShelfDragOverlay
        draggedEntry={draggedEntry}
        dropTarget={dropTarget}
        ghostRef={ghostRef}
        coarsePointer={coarsePointer}
        showFolderStrip={scope.type === "root" && !draggedFromFolderIdRef.current}
        currentFolderId={currentFolderId}
        parentFolder={parentFolder}
        activeFolders={activeFolders}
        thumbnailProvider={thumbnailProvider}
      />

      {/* 底部悬浮批量操作底坞 (Floating Batch Bar) */}
      {(selectionMode || dockClosing) && (
        <div ref={batchDockRef} className={`shelf-floating-batch-dock${dockClosing ? " is-closing" : ""}`} role="toolbar" aria-label={t("shelfMain.dock")}>
          <div className="shelf-floating-batch-info">
            <span className="shelf-floating-batch-badge">{totalSelectedCount}</span>
            <span>{totalSelectedCount > 0 ? selectionSummaryText : t("shelfMain.dock.hint")}</span>
          </div>
          <div className="shelf-floating-batch-actions">
            {/* 动作常驻、未选时置灰：首次勾选时底栏不跳动。 */}
            <button
              className="shelf-batch-action-btn"
              type="button"
              disabled={noneBooksSelected || props.busy || batchDissolvingFolders}
              onClick={() => void handleBatchFavorite(true)}
              title={t("shelfMain.dock.favorite.tip")}
            >
              <StarIcon filled />
              <span>{t("shelfMain.dock.favorite")}</span>
            </button>
            <button
              className="shelf-batch-action-btn"
              type="button"
              disabled={noneBooksSelected || props.busy || batchDissolvingFolders}
              onClick={() => void handleBatchFavorite(false)}
              title={t("shelfMain.dock.unfavorite")}
            >
              <StarIcon />
              <span>{t("shelfMain.dock.unfavorite")}</span>
            </button>
            <button
              className="shelf-batch-action-btn"
              type="button"
              disabled={noneBooksSelected || props.busy || batchDissolvingFolders}
              onClick={() => {
                const targets = props.entries.filter((e) => selectedIds.has(e.id));
                if (targets.length > 0) setMoveDialogTargetIds(targets.map((entry) => entry.id));
              }}
              title={t("shelfMain.dock.move")}
            >
              <FolderIcon />
              <span>{t("shelfMain.dock.move")}</span>
            </button>
            {props.onUpdateBookTags && <button className="shelf-batch-action-btn" type="button"
              disabled={noneBooksSelected || props.busy || batchDissolvingFolders} title={t("shelf.tags.manage")}
              onClick={() => setTagTargetIds([...selectedIds])}>
              <TagIcon /><span>{t("shelfMenu.filter.tag")}</span>
            </button>}
            {props.onUpdateBookReadingStatus && <button className="shelf-batch-action-btn" type="button"
              disabled={noneBooksSelected || props.busy || batchDissolvingFolders} title={t("shelfMain.dock.status.tip")}
              onClick={() => setStatusTargetIds([...selectedIds])}>
              <ReadingStatusIcon /><span>{t("shelfMain.dock.status")}</span>
            </button>}
            {canOrganize && !isPrivateSpace && manualCustomShelves.length > 0 && <button className="shelf-batch-action-btn" type="button"
              disabled={noneBooksSelected || props.busy || batchDissolvingFolders} title={t("shelfMain.dock.shelf.tip")}
              onClick={() => {
                const targets = props.entries.filter((e) => selectedIds.has(e.id));
                if (targets.length > 0) setCustomShelfDialog({ mode: "add", bookHashes: targets.map((entry) => entry.contentHash ?? entry.id) });
              }}>
              <ShelfIcon /><span>{t("shelfMain.dock.shelf")}</span>
            </button>}
            {(props.onExportArchive || onExportBooks || props.cloudUpload || (getRuntimeCapabilities().supportsLanTransfer && props.onOpenLanTransfer)) && <span className="shelf-batch-divider" aria-hidden="true" />}
            {props.onExportArchive && (
              <button
                className="shelf-batch-action-btn"
                type="button"
                disabled={noneBooksSelected || props.busy || batchDissolvingFolders || props.saveFileActive || props.lanTransferActive}
                onClick={() => {
                  const targets = props.entries.filter((e) => selectedIds.has(e.id));
                  if (targets.length > 0) props.onExportArchive!(targets);
                }}
                title={t("shelfMain.dock.export.tip")}
              >
                <ExportIcon />
                <span>{t("shelfMain.dock.export")}</span>
              </button>
            )}
            {onExportBooks && (
              <button
                className="shelf-batch-action-btn"
                type="button"
                disabled={noneBooksSelected || props.busy || batchDissolvingFolders || props.saveFileActive || props.lanTransferActive}
                onClick={() => {
                  const targets = props.entries.filter((e) => selectedIds.has(e.id));
                  if (targets.length > 0) onExportBooks(targets);
                }}
                title={t("bookExport.action.tip")}
              >
                <ExportIcon />
                <span>{t("bookExport.action")}</span>
              </button>
            )}
            {getRuntimeCapabilities().supportsLanTransfer && props.onOpenLanTransfer && (
              <button
                className="shelf-batch-action-btn"
                type="button"
                disabled={!props.lanTransferActive && (noneBooksSelected || props.busy || batchDissolvingFolders || props.importActive || props.saveFileActive)}
                onClick={() => {
                  const targets = props.entries.filter((e) => selectedIds.has(e.id));
                  if (props.lanTransferActive || targets.length > 0) props.onOpenLanTransfer!(targets);
                }}
                title={t("shelfMain.dock.send.tip")}
              >
                <LanTransferIcon />
                <span>{t("shelfMain.dock.send")}</span>
              </button>
            )}
            {props.cloudUpload && (
              <button
                className="shelf-batch-action-btn"
                type="button"
                disabled={noneBooksSelected || props.busy || batchDissolvingFolders || cloudTransferRunning}
                onClick={() => {
                  const targets = props.entries.filter((e) => selectedIds.has(e.id));
                  if (targets.length > 0) requestCloudBookUpload(targets.map((entry) => entry.contentHash ?? entry.id));
                }}
                title={t("cloudSync.upload.dock.tip")}
              >
                <CloudUploadIcon />
                <span>{t("cloudSync.upload.dock")}</span>
              </button>
            )}
            <span className="shelf-batch-divider" aria-hidden="true" />
            <button
              className="shelf-batch-action-btn danger"
              type="button"
              disabled={noneSelected || props.busy || props.importActive || batchDissolvingFolders || cloudTransferRunning}
              onClick={() => {
                const targets = props.entries.filter((e) => selectedIds.has(e.id));
                const folderIds = [...selectedEmptyFolderIds];
                if (targets.length > 0 || folderIds.length > 0) requestDelete(targets.map((entry) => entry.id), folderIds);
              }}
              title={selectedIds.size > 0 && selectedEmptyFolderIds.size > 0
                ? t("shelfMain.dock.deleteMixed.tip")
                : selectedEmptyFolderIds.size > 0
                  ? t("shelfMain.dock.deleteEmptyFolders.tip")
                  : t("shelfMain.dock.delete.tip")}
            >
              <TrashIcon />
              <span>{t("shelfMain.dock.delete")}</span>
            </button>
            <button
              className="shelf-batch-action-btn cancel"
              type="button"
              onClick={exitSelection}
              title={t("shelfMain.dock.exit.tip")}
            >
              <CloseIcon />
              <span>{t("shelfMain.dock.exit")}</span>
            </button>
          </div>
        </div>
      )}

      {/* 书架唯一的操作菜单：触屏底部面板 / PC 锚定浮层，同一份动作描述 */}
      {menu && menuView && typeof document !== "undefined" && createPortal(
        <ShelfActionMenu
          key={menu.token}
          presentation={menu.presentation}
          closing={menuClosing}
          label={menuView.label}
          header={menuView.header}
          groups={menuView.groups}
          error={menuError?.token === menu.token ? menuError.text : null}
          anchor={menu.anchor}
          focusFirstItem={menu.focusFirstItem}
          onAction={runMenuAction}
          onDismiss={dismissMenu}
        />,
        getShelfMenuPortalHost(shelfViewRef.current),
      )}

      {/* 首字母快速索引轨与吐司 (A-Z Fast Index Rail) */}
      {!spatial && sort === "title" && items.length > 5 && (
        <ShelfAZRail
          letterIndexMap={letterFirstIndexMap}
          onSelectLetter={handleSelectLetter}
        />
      )}
      {toastLetter && (
        <div className="shelf-az-toast" aria-live="polite">
          {toastLetter}
        </div>
      )}
    </div>
  );
}
