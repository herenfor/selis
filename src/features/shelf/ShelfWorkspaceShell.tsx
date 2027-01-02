import { memo, useCallback, useMemo, type CSSProperties, type Dispatch, type MutableRefObject, type SetStateAction } from "react";
import { isThemeBackgroundActiveForView, shelfBackgroundSurfaceVars, type CustomThemeBackground } from "../../config/customThemeBackground";
import type { CustomThemeColors } from "../../config/customThemes";
import type { ReaderSettings } from "../../render/settings";
import type { RuntimeCapabilities } from "../../platform/runtimeCapabilities";
import { isTauriEnv } from "../reader-runtime/portableProgressHelpers";
import type { useReaderChromeRuntime } from "../reader-runtime/useReaderChromeRuntime";
import type { useReaderDisplayPreferences } from "../reader-runtime/useReaderDisplayPreferences";
import type { useShelfImportsAndLibrary } from "./useShelfImportsAndLibrary";
import type { CorpusConcurrencyPreference } from "../library-search/corpusConcurrencyPreference";
import { ShelfView, type createShelfSessionMemory } from "../../ui/ShelfView";
import { ReadingLetterView } from "../../ui/readingLetter/ReadingLetterView";
import { paperToneForAppTheme } from "../../ui/readingLetter/ReadingLetterTitlePreview";
import type { useReadingLetterHost } from "../../ui/readingLetter/useReadingLetterHost";
import type { useShelfSpaces } from "../../ui/privateShelf/useShelfSpaces";
import type { useShelfEntriesState, ShelfNotice } from "../../ui/useShelfLibrary";
import type { LibraryOrganization, ShelfScope } from "../../ui/libraryOrganization";
import { shelfLibraryView } from "../../ui/libraryLoad";
import { shelfThumbnailProvider, type ShelfEntry } from "../../ui/shelf";
import type { ShelfReturn } from "../../ui/useShelfReturn";
import type { ImportFolderTarget } from "../../ui/useBookImport";
import { importEntryCopyChoiceSupported, libraryCopyChoice } from "../../ui/librarySettings";
import type { HighlightPreferences } from "../../ui/highlightPreferences";
import { useSettingsBackupFlow } from "../../ui/settingsBackup/useSettingsBackupFlow";
import type { useReaderSettings } from "../../ui/useReaderSettings";
import type { useReaderTabActions } from "../../ui/useReaderTabs";
import type { useBookOpen } from "../../ui/useBookOpen";
import type { useLibrarySearchRuntime, useLibrarySearchResults } from "../../ui/useLibrarySearch";
import type { documentThemeAttributes } from "../../ui/themeTransitionHost";
import { useUiText } from "../../ui/localization/UiLanguageProvider";
import type { ShelfSettingsOpenRequest } from "../../ui/ShelfSettingsPage";
import { ThemeBackgroundLayer } from "../../ui/themeBackground/ThemeBackgroundLayer";

type ShelfSessionMemory = ReturnType<typeof createShelfSessionMemory>;
type ReadingLetterHost = ReturnType<typeof useReadingLetterHost>;
type ShelfSpacesController = ReturnType<typeof useShelfSpaces>;
type LibraryLoadState = ReturnType<typeof useShelfEntriesState>["libraryLoad"];
type DisplayPrefs = ReturnType<typeof useReaderDisplayPreferences>;
type PlatformPrefs = ReturnType<typeof useReaderChromeRuntime>["platformPrefs"];
type WorkspaceLibrary = ReturnType<typeof useShelfImportsAndLibrary>["workspaceLibrary"];
type ReaderSettingsActions = ReturnType<typeof useReaderSettings>["settingsActions"];
type ShelfReaderTabsProp = ReturnType<typeof useReaderTabActions>["shelfReaderTabs"];
type LibrarySearchRuntimeResult = ReturnType<typeof useLibrarySearchRuntime>;
type CrossBookResults = ReturnType<typeof useLibrarySearchResults>;
type AppThemeAttributes = ReturnType<typeof documentThemeAttributes>;

export interface ShelfWorkspaceShellProps {
  readonly runtime: RuntimeCapabilities;
  readonly phoneChrome: boolean;
  readonly mobileChrome: boolean;
  readonly activeLetter: ReadingLetterHost["activeLetter"];
  readonly readingLetter: ReadingLetterHost;
  readonly appThemeAttributes: AppThemeAttributes;
  readonly activeCustomTheme?: CustomThemeColors | null;
  readonly activeBgMedia?: CustomThemeBackground;
  readonly shelfReturn: ShelfReturn;
  readonly shelfError: string | null;
  readonly shelfSpaces: ShelfSpacesController;
  readonly libraryServices: boolean;
  readonly shelfEntries: ShelfEntry[];
  readonly entryByContentHashRef: MutableRefObject<Map<string, ShelfEntry>>;
  readonly organization: LibraryOrganization;
  readonly organizationSettled: boolean;
  readonly shelfScope: ShelfScope;
  readonly setShelfScope: Dispatch<SetStateAction<ShelfScope>>;
  readonly shelfSessionMemory: ShelfSessionMemory;
  readonly workspaceLibrary: WorkspaceLibrary;
  readonly settings: ReaderSettings;
  readonly displayPrefs: DisplayPrefs["stageDisplayPrefs"];
  readonly commitThemeSettings: DisplayPrefs["commitThemeSettings"];
  readonly fontLibrary: ReturnType<typeof useReaderChromeRuntime>["fontLibrary"];
  readonly highlightPreferences: HighlightPreferences;
  readonly updateHighlightPreferences: (next: HighlightPreferences) => void;
  readonly platformPrefs: PlatformPrefs;
  readonly readerZenMode: boolean;
  readonly onReaderZenModeChange: (zen: boolean) => void;
  readonly settingsActions: ReaderSettingsActions;
  readonly uiScale: number;
  readonly onOpenDiagnostics: () => void;
  /** What's New → View Full Credits: open Settings › About with Thanks & Sponsors expanded. */
  readonly settingsOpenRequest?: ShelfSettingsOpenRequest | null;
  readonly onSettingsOpenRequestHandled?: () => void;
  /** Replay the current release's What's New card from Settings › About. */
  readonly onReopenWhatsNew?: () => void;
  readonly libraryLoad: LibraryLoadState;
  readonly onOpenFromShelf: (id: string) => void;
  readonly shelfReaderTabs: ShelfReaderTabsProp;
  readonly shelfSearchMode: "metadata" | "body";
  readonly onShelfSearchModeChange: (mode: "metadata" | "body") => void;
  readonly librarySearch: LibrarySearchRuntimeResult;
  readonly crossBookPanelResults: CrossBookResults;
  readonly searchNavigationBusy: boolean;
  readonly onLibrarySearchQueryChange: (query: string) => void;
  readonly onStartLibraryIndex: () => void;
  readonly onDeferLibraryIndex: () => void;
  readonly onCancelLibraryIndex: () => void;
  readonly onRebuildTextIndex: () => void;
  readonly onClearTextIndex: () => void;
  readonly onCorpusConcurrencyChange: (mode: CorpusConcurrencyPreference["mode"], concurrency: number) => void;
  readonly onShelfOpen: ReturnType<typeof useBookOpen>["handleShelfOpen"];
  readonly setShelfNotice: Dispatch<SetStateAction<ShelfNotice | null>>;
}

export const ShelfWorkspaceShell = memo(function ShelfWorkspaceShell({
  runtime,
  phoneChrome,
  mobileChrome,
  activeLetter,
  readingLetter,
  appThemeAttributes,
  activeCustomTheme,
  activeBgMedia,
  shelfReturn,
  shelfError,
  shelfSpaces,
  libraryServices,
  shelfEntries,
  entryByContentHashRef,
  organization,
  organizationSettled,
  shelfScope,
  setShelfScope,
  shelfSessionMemory,
  workspaceLibrary,
  settings,
  displayPrefs,
  commitThemeSettings,
  fontLibrary,
  highlightPreferences,
  updateHighlightPreferences,
  platformPrefs,
  readerZenMode,
  onReaderZenModeChange,
  settingsActions,
  uiScale,
  onOpenDiagnostics,
  settingsOpenRequest,
  onSettingsOpenRequestHandled,
  onReopenWhatsNew,
  libraryLoad,
  onOpenFromShelf,
  shelfReaderTabs,
  shelfSearchMode,
  onShelfSearchModeChange,
  librarySearch,
  crossBookPanelResults,
  searchNavigationBusy,
  onLibrarySearchQueryChange,
  onStartLibraryIndex,
  onDeferLibraryIndex,
  onCancelLibraryIndex,
  onRebuildTextIndex,
  onClearTextIndex,
  onCorpusConcurrencyChange,
  onShelfOpen,
  setShelfNotice,
}: ShelfWorkspaceShellProps) {
  const { t } = useUiText();
  const settingsBackup = useSettingsBackupFlow({
    settings, settingsActions, uiScale, displayPrefs, commitThemeSettings, fontLibrary, platformPrefs,
    readerZenMode, onReaderZenModeChange, highlightPreferences, updateHighlightPreferences, setShelfNotice,
    organization,
  });
  const {
    librarySearchSnapshot,
    logicalCores,
    corpusConcurrencyPreference,
    recommendedCorpusConcurrency,
  } = librarySearch;

  const handleLetterNotice = useCallback(
    (text: string) => setShelfNotice({ kind: "ok", text }),
    [setShelfNotice],
  );
  const handleShelfNotice = useCallback(
    (text: string, kind: "ok" | "warn" | "error" = "ok") => setShelfNotice({ kind, text }),
    [setShelfNotice],
  );
  const handleImportFolder = useCallback(() => {
    void workspaceLibrary.handleOpenFolderImport();
  }, [workspaceLibrary]);
  const handleImport = useCallback(() => {
    void workspaceLibrary.handleChooseBooks();
  }, [workspaceLibrary]);
  const handleImportIntoFolder = useCallback((target: ImportFolderTarget) => {
    void workspaceLibrary.handleChooseBooks(target);
  }, [workspaceLibrary]);
  const handleExportBooks = useCallback((entries?: ShelfEntry[]) => {
    void workspaceLibrary.startBookSourceExport(entries);
  }, [workspaceLibrary]);
  const handleImportKoreader = useCallback(() => {
    void workspaceLibrary.startKoreaderImport();
  }, [workspaceLibrary]);
  const handleImportLegacyArchive = useCallback(() => {
    void workspaceLibrary.handleLegacyImportArchive();
  }, [workspaceLibrary]);

  const shelfSwitch = useMemo(() => (
    runtime.supportsPrivateShelf
      ? {
          active: shelfSpaces.space.kind,
          spaces: ["private"] as const,
          privateConfigured: shelfSpaces.privateConfigured,
          onSelect: (kind: "library" | "private") => {
            void shelfSpaces.select(kind);
          },
          onLock: shelfSpaces.lock,
        }
      : undefined
  ), [runtime.supportsPrivateShelf, shelfSpaces]);

  const shelfMove = useMemo(() => (
    runtime.supportsPrivateShelf
      ? {
          direction: (shelfSpaces.space.kind === "private" ? "toLibrary" : "toPrivate") as "toLibrary" | "toPrivate",
          onMove: (entry: ShelfEntry) => {
            void shelfSpaces.requestMove(entry);
          },
        }
      : undefined
  ), [runtime.supportsPrivateShelf, shelfSpaces]);

  const bodySearch = useMemo(() => {
    if (!libraryServices) return undefined;
    return {
      query: librarySearchSnapshot.query,
      onQueryChange: onLibrarySearchQueryChange,
      results: crossBookPanelResults,
      status: librarySearchSnapshot.searchStatus,
      processed: librarySearchSnapshot.indexSummary.indexed,
      total: librarySearchSnapshot.indexSummary.total,
      truncated: librarySearchSnapshot.results.length > 100,
      errorMessage: librarySearchSnapshot.searchError,
      navigationBusy: searchNavigationBusy,
      indexStatus: librarySearchSnapshot.indexState,
      indexProgress: {
        total: librarySearchSnapshot.indexState === "indexing" || librarySearchSnapshot.indexState === "cancelling"
          ? librarySearchSnapshot.indexProgress.total
          : librarySearchSnapshot.indexSummary.total,
        completed: librarySearchSnapshot.indexState === "indexing" || librarySearchSnapshot.indexState === "cancelling"
          ? librarySearchSnapshot.indexProgress.completed
          : librarySearchSnapshot.indexSummary.indexed,
        pending: librarySearchSnapshot.indexSummary.pending,
        currentBookTitle: librarySearchSnapshot.indexProgress.titles.join(t("notice.listSep")) || undefined,
      },
      indexErrorMessage: librarySearchSnapshot.rebuildRequested
        ? t("notice.index.rebuildWarning")
        : librarySearchSnapshot.indexError,
      onStartIndex: onStartLibraryIndex,
      onDeferIndex: onDeferLibraryIndex,
      onCancelIndex: onCancelLibraryIndex,
      onRebuildIndex: onRebuildTextIndex,
      onClearIndex: onClearTextIndex,
      concurrencyMode: corpusConcurrencyPreference.mode,
      concurrency: corpusConcurrencyPreference.maxConcurrency,
      detectedCores: logicalCores,
      recommendedConcurrency: recommendedCorpusConcurrency,
      onConcurrencyChange: onCorpusConcurrencyChange,
      onSelect: (panelResult: { readonly id: string }) => {
        const result = crossBookPanelResults.find((candidate) => candidate.id === panelResult.id);
        if (!result) return;
        const entry = entryByContentHashRef.current.get(result.hit.contentHash);
        if (entry) void onShelfOpen(entry.id, result.hit, result.textHits, result.occurrence);
      },
    };
  }, [
    corpusConcurrencyPreference.maxConcurrency,
    corpusConcurrencyPreference.mode,
    crossBookPanelResults,
    entryByContentHashRef,
    librarySearchSnapshot,
    libraryServices,
    logicalCores,
    onCancelLibraryIndex,
    onClearTextIndex,
    onCorpusConcurrencyChange,
    onDeferLibraryIndex,
    onLibrarySearchQueryChange,
    onRebuildTextIndex,
    onShelfOpen,
    onStartLibraryIndex,
    recommendedCorpusConcurrency,
    searchNavigationBusy,
    t,
  ]);

  if (activeLetter) {
    return (
      <ReadingLetterView
        key={activeLetter.periodKey}
        letter={activeLetter}
        paper={paperToneForAppTheme(appThemeAttributes.theme, appThemeAttributes.tone)}
        log={readingLetter.log}
        letterState={readingLetter.letterState}
        onLetterStateChange={readingLetter.updateLetterState}
        entries={shelfEntries}
        thumbnailProvider={shelfThumbnailProvider}
        platform={runtime.platform}
        onBack={readingLetter.closeLetter}
        onNotice={handleLetterNotice}
      />
    );
  }

  if (!shelfReturn.visible) return null;

  const isNativeDesktopOrAndroid = runtime.platform !== "web" && isTauriEnv();
  const returnBgActive = (shelfReturn.preparing || shelfReturn.covering)
    && isThemeBackgroundActiveForView(activeBgMedia, "shelf");
  const returnBgStyle = returnBgActive ? (shelfBackgroundSurfaceVars(activeBgMedia) as CSSProperties | undefined) : undefined;

  return (
    <div
      className={`shelf-stack${shelfReturn.preparing ? " is-preparing" : ""}${shelfReturn.covering ? " is-covering" : ""}`}
      data-shelf-bg-media={returnBgActive ? "true" : undefined}
      style={returnBgStyle}
      aria-hidden={shelfReturn.preparing || undefined}
      {...(shelfReturn.preparing ? { inert: "" } : {})}
    >
      {returnBgActive && (
        <ThemeBackgroundLayer
          view="shelf"
          colors={activeCustomTheme ?? null}
          background={activeBgMedia}
          inline
        />
      )}
      {shelfError && (
        <div className="shelf-error" role="alert">
          {shelfError}
        </div>
      )}
      <ShelfView
        spaceToken={shelfSpaces.token ?? "library"}
        shelfSwitch={shelfSwitch}
        libraryServices={libraryServices}
        compact={phoneChrome}
        entries={workspaceLibrary.shelfDisplayEntries}
        organization={organization}
        organizationSettled={organizationSettled}
        scope={shelfScope}
        onScopeChange={setShelfScope}
        sessionMemory={shelfSessionMemory}
        onApplyOrganization={workspaceLibrary.handleApplyOrganization}
        busy={workspaceLibrary.shelfBusy}
        returning={shelfReturn.preparing || shelfReturn.covering}
        importActive={workspaceLibrary.importActive}
        onImportFolder={libraryServices ? handleImportFolder : undefined}
        saveFileActive={workspaceLibrary.saveFileActive}
        lanTransferActive={workspaceLibrary.lanTransferActive}
        // Android keeps originals only for 导入书, so its one switch lives in settings.
        copyToLibrary={libraryServices && importEntryCopyChoiceSupported() ? libraryCopyChoice(workspaceLibrary.librarySettings) : undefined}
        onCopyToLibraryChange={workspaceLibrary.handleCopyToLibraryChange}
        autoSeriesFolder={workspaceLibrary.autoSeriesFolder}
        onAutoSeriesFolderChange={workspaceLibrary.onAutoSeriesFolderChange}
        onLibraryLocationChanged={workspaceLibrary.handleLibraryLocationChanged}
        onOpenLanTransfer={runtime.supportsLanTransfer && libraryServices ? workspaceLibrary.handleOpenLanSave : undefined}
        theme={settings.theme}
        onThemeChange={displayPrefs.changeTheme}
        customThemes={displayPrefs.customThemes}
        settingsBackup={settingsBackup}
        hideReaderSystemStatusBar={runtime.supportsReaderSystemStatusBar ? platformPrefs.hideReaderSystemStatusBar : undefined}
        onHideReaderSystemStatusBarChange={platformPrefs.changeHideReaderSystemStatusBar}
        keepScreenOnWhileReading={runtime.supportsReaderKeepScreenOn ? platformPrefs.keepScreenOnWhileReading : undefined}
        onKeepScreenOnWhileReadingChange={platformPrefs.changeKeepScreenOnWhileReading}
        volumeKeyTurn={runtime.supportsVolumeKeyTurn ? platformPrefs.volumeKeyTurn : undefined}
        onVolumeKeyTurnChange={platformPrefs.changeVolumeKeyTurn}
        volumeKeyReverse={runtime.supportsVolumeKeyTurn ? platformPrefs.volumeKeyReverse : undefined}
        onVolumeKeyReverseChange={platformPrefs.changeVolumeKeyReverse}
        batteryIndicatorEnabled={runtime.platform === "android" ? platformPrefs.batteryIndicatorEnabled : undefined}
        onBatteryIndicatorChange={runtime.platform === "android" ? platformPrefs.changeBatteryIndicatorEnabled : undefined}
        returnPromptAutoHide={platformPrefs.returnPromptAutoHide}
        onReturnPromptAutoHideChange={platformPrefs.changeReturnPromptAutoHide}
        titlebarAutoHide={mobileChrome ? undefined : readerZenMode}
        onTitlebarAutoHideChange={onReaderZenModeChange}
        preloadNextChapter={settings.preloadNextChapter === true}
        onPreloadNextChapterChange={settingsActions.setPreloadNextChapter}
        seamlessChapterTurn={settings.seamlessChapterTurn === true}
        onSeamlessChapterTurnChange={settingsActions.setSeamlessChapterTurn}
        uiScale={uiScale}
        onUiScaleChange={settingsActions.setUiScale}
        tapRegions={platformPrefs.tapRegions}
        onTapRegionsChange={platformPrefs.changeTapRegionPreferences}
        tapRegionsScrollMode={settings.readingMode === "scroll"}
        readingMode={settings.readingMode === "scroll" ? "scroll" : "paginated"}
        illustrationLayout={settings.illustrationLayout ?? "auto"}
        onIllustrationLayoutChange={settingsActions.setIllustrationLayout}
        touchUi={mobileChrome}
        onOpenDiagnostics={libraryServices ? onOpenDiagnostics : undefined}
        settingsOpenRequest={settingsOpenRequest}
        onSettingsOpenRequestHandled={onSettingsOpenRequestHandled}
        onReopenWhatsNew={onReopenWhatsNew}
        libraryState={shelfLibraryView(libraryLoad, shelfEntries.length > 0, organizationSettled)}
        onRetryLibraryLoad={workspaceLibrary.retryLibraryLoad}
        onOpen={onOpenFromShelf}
        readerTabs={shelfReaderTabs}
        onImport={handleImport}
        onImportIntoFolder={handleImportIntoFolder}
        onImportContextChange={workspaceLibrary.handleImportContextChange}
        externalDropFolderId={workspaceLibrary.dropFolderId}
        onDelete={workspaceLibrary.handleShelfDelete}
        onDeleteMany={workspaceLibrary.handleShelfDeleteMany}
        onExportArchive={libraryServices ? workspaceLibrary.handleExportArchive : undefined}
        onExportBooks={isNativeDesktopOrAndroid && libraryServices ? handleExportBooks : undefined}
        onRevealSource={runtime.supportsRevealSource && libraryServices ? workspaceLibrary.handleRevealSource : undefined}
        onUpdateBookTags={workspaceLibrary.handleUpdateBookTags}
        onWriteBookReview={workspaceLibrary.handleWriteBookReview}
        onNotice={handleShelfNotice}
        onUpdateBookReadingStatus={workspaceLibrary.handleUpdateBookReadingStatus}
        onRefreshBookMetadata={workspaceLibrary.handleRefreshBookMetadata}
        cloudUpload={runtime.supportsCloudSync && libraryServices && shelfSpaces.space.kind !== "private"}
        shelfMove={shelfMove}
        onImportArchive={workspaceLibrary.handleImportArchive}
        onImportKoreader={isNativeDesktopOrAndroid ? handleImportKoreader : undefined}
        onImportReadest={isNativeDesktopOrAndroid ? workspaceLibrary.openReadestImport : undefined}
        onImportLegacyArchive={isNativeDesktopOrAndroid && libraryServices ? handleImportLegacyArchive : undefined}
        readingLetterSlip={readingLetter.slip}
        readingLog={libraryServices ? readingLetter.log : undefined}
        thumbnailProvider={shelfThumbnailProvider}
        searchMode={libraryServices ? shelfSearchMode : "metadata"}
        onSearchModeChange={libraryServices ? onShelfSearchModeChange : undefined}
        bodySearch={bodySearch}
      />
    </div>
  );
});
