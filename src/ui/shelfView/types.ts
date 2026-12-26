import type { BookReviewValue } from "../../core/bookReview/types";
import type { useCustomShelves } from "../../features/shelf/useCustomShelves";
import { safeLocalStorage } from "../../platform/safeLocalStorage";
import type { IllustrationLayout, ReadingMode, Theme } from "../../render/settings";
import type { ShelfLibraryView } from "../libraryLoad";
import type { LibraryOrganization, OrganizationCommand, ShelfScope } from "../libraryOrganization";
import type { ReaderTapPreferences } from "../readerTapRegions";
import type { ReaderTapRegionSettings } from "../readerTapRouting";
import type { ActiveLetterDescriptor } from "../readingLetter/letterSchedule";
import type { ReadingLogData } from "../readingLetter/readingLogStore";
import type { SearchIndexProgress, SearchIndexStatus, SearchPanelResult, SearchStatus } from "../SearchPanel";
import type { useSettingsBackupFlow } from "../settingsBackup/useSettingsBackupFlow";
import type { ShelfEntry, ShelfSort } from "../shelf";
import type { TagEditMode } from "../shelf/bookCatalogStore";
import type { ShelfSettingsOpenRequest } from "../ShelfSettingsPage";
import type { ThumbnailProvider } from "../thumbnail";
import type { CustomThemeControls } from "../useCustomThemes";
import type { ShelfSwitchProps } from "./chrome";
import { GridIcon, ListIcon, SpatialIcon } from "./icons";
import type { ReadingStatusChoice } from "./ShelfReadingStatusDialog";

export type ShelfDensity = "comfortable" | "standard" | "compact";
export type ShelfSearchMode = "metadata" | "body";
export const VIEW_MODES = [["grid", GridIcon], ["list", ListIcon], ["spatial", SpatialIcon]] as const;
export type ShelfViewMode = typeof VIEW_MODES[number][0];

export function parseStoredShelfViewMode(): ShelfViewMode {
  const stored = safeLocalStorage.getItem("epub_shelf_view_mode");
  return stored === "list" || stored === "spatial" ? stored : "grid";
}

export type ShelfStatusTab = "all" | "reading" | "unread" | "finished" | "shelved" | "favorites";
export type CustomShelves = ReturnType<typeof useCustomShelves>;

/** The owner keeps one per shelf space across reader round trips, without re-rendering on keystrokes. */
export interface ShelfSessionMemory {
  query: string;
  sort: ShelfSort;
  statusTab: ShelfStatusTab;
}

export function createShelfSessionMemory(): ShelfSessionMemory {
  return { query: "", sort: "recent", statusTab: "all" };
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
  concurrencyMode?: "automatic" | "manual";
  concurrency?: number;
  detectedCores?: number;
  recommendedConcurrency?: number;
  onConcurrencyChange?(mode: "automatic" | "manual", value?: number): void;
}

export interface ShelfViewProps {
  compact?: boolean;
  entries: ShelfEntry[];
  organization?: LibraryOrganization;
  organizationSettled?: boolean;
  scope?: ShelfScope;
  onScopeChange?(scope: ShelfScope): void;
  sessionMemory?: ShelfSessionMemory;
  onApplyOrganization?(command: OrganizationCommand): Promise<void>;
  onRefreshBookMetadata?(hashes?: string[]): Promise<number>;
  onUpdateBookTags?(hashes: string[], mode: TagEditMode, tags: string[]): Promise<void>;
  onWriteBookReview?(id: string, review: BookReviewValue | null): Promise<void>;
  onNotice?(text: string, kind?: "ok" | "warn" | "error"): void;
  onUpdateBookReadingStatus?(hashes: string[], status: ReadingStatusChoice): Promise<void>;
  /** Short global operations disable the shelf; imports and file jobs only block conflicting actions. */
  busy: boolean;
  /** Defer background paint during the return animation. */
  returning?: boolean;
  importActive?: boolean;
  saveFileActive?: boolean;
  lanTransferActive?: boolean;
  copyToLibrary?: boolean;
  onCopyToLibraryChange?(copy: boolean): void;
  autoSeriesFolder?: boolean;
  onAutoSeriesFolderChange?(enabled: boolean): void;
  onLibraryLocationChanged?(): void;
  onOpenLanTransfer?(selectedEntries?: ShelfEntry[]): void;
  theme: Theme;
  onThemeChange(theme: Theme): void;
  customThemes?: CustomThemeControls;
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
  tapRegions?: ReaderTapRegionSettings;
  onTapRegionsChange?(next: ReaderTapPreferences): void;
  tapRegionsScrollMode?: boolean;
  readingMode?: ReadingMode;
  illustrationLayout?: IllustrationLayout;
  onIllustrationLayoutChange?(layout: IllustrationLayout): void;
  touchUi?: boolean;
  onOpenDiagnostics?(): void;
  settingsOpenRequest?: ShelfSettingsOpenRequest | null;
  onSettingsOpenRequestHandled?(): void;
  onReopenWhatsNew?(): void;
  libraryState?: ShelfLibraryView;
  onRetryLibraryLoad?(): void;
  onOpen(id: string): void;
  /** `pick` is the “choose a book for a new tab” step from the reader's + panel. */
  readerTabs?: {
    openIds: ReadonlySet<string>;
    full: boolean;
    max: number;
    onOpenInNewTab(id: string): void;
    pick: { count: number; returnTitle: string | null; onCancel(): void } | null;
  };
  onImport(): void;
  onImportIntoFolder?(target: { folderId: string; name: string }): void;
  /** Destination for a window file drop; null = shelf root. */
  onImportContextChange?(target: { folderId: string; name: string } | null): void;
  externalDropFolderId?: string | null;
  onImportFolder?(): void;
  onImportArchive(): void;
  settingsBackup?: ReturnType<typeof useSettingsBackupFlow>;
  onExportArchive?(selectedEntries?: ShelfEntry[]): void;
  shelfSwitch?: ShelfSwitchProps;
  /** False for private shelves without data, sync, index or diagnostics. */
  libraryServices?: boolean;
  /** No selection means the whole shelf. */
  onExportBooks?(selectedEntries?: ShelfEntry[]): void;
  onRevealSource?(entry: ShelfEntry): void;
  cloudUpload?: boolean;
  shelfMove?: { direction: "toPrivate" | "toLibrary"; onMove(entry: ShelfEntry): void };
  onImportLegacyArchive?(): void;
  onImportKoreader?(): void;
  onImportReadest?(): void;
  onDelete(id: string, deleteSourceFiles: boolean): void | Promise<void>;
  onDeleteMany(ids: string[], deleteSourceFiles: boolean): void | Promise<void>;
  thumbnailProvider?: ThumbnailProvider;
  searchMode?: ShelfSearchMode;
  onSearchModeChange?(mode: ShelfSearchMode): void;
  bodySearch?: ShelfBodySearchProps;
  readingLetterSlip?: { letter: ActiveLetterDescriptor; onOpen(): void };
  readingLog?: ReadingLogData;
}
