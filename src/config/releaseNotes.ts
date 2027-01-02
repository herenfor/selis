export type ReleaseNoteMessageKey = `releaseNotes.${string}`;
export type ReleaseNoteCategory = "new" | "improved" | "fixed";
export type ReleaseNoteStatus = "released" | "development";

export type ReleaseNoteSponsor = Readonly<{
  /** Optional sponsor nickname; omitted shows a generic sponsor-request pill. */
  name?: string;
}>;

type NoteItem<Key extends ReleaseNoteMessageKey> = Readonly<{
  category: ReleaseNoteCategory;
  textKey: Key;
  /** Optional starlight badge shown after this bullet in What's New and About. */
  sponsoredBy?: ReleaseNoteSponsor;
}>;

type Note<Key extends ReleaseNoteMessageKey> = Readonly<{
  version: string;
  status: ReleaseNoteStatus;
  /** Real public release date only; omitted for unreleased development versions. */
  releasedOn?: string;
  items: readonly NoteItem<Key>[];
}>;

export const RELEASE_CATEGORY_LABELS: Readonly<Record<ReleaseNoteCategory, string>> = {
  new: "新增",
  improved: "改进",
  fixed: "修复",
};

export const RELEASE_STATUS_LABELS: Readonly<Record<ReleaseNoteStatus, string>> = {
  released: "已发布",
  development: "开发中",
};

/** Where users download new versions; the about panel links here. */
export const RELEASES_PAGE_URL = "https://github.com/herenfor/selis/releases";

/** Bundled notes by version. About shows only the installed version's notes. */
const bundledNotes = [
  {
    version: "1.1.2",
    status: "released",
    releasedOn: "2027-01-02",
    items: [
      { category: "improved", textKey: "releaseNotes.1.1.2.shelfZeroFlicker" },
      { category: "improved", textKey: "releaseNotes.1.1.2.settingsAndReaderSmoothPanels" },
      { category: "improved", textKey: "releaseNotes.1.1.2.touchHoverAndTactilePolish" },
    ],
  },
  {
    version: "1.1.1",
    status: "released",
    releasedOn: "2027-01-01",
    items: [
      { category: "fixed", textKey: "releaseNotes.1.1.1.listMarkerOverflowCompat" },
      { category: "improved", textKey: "releaseNotes.1.1.1.multiChapterPerfAndProgress" },
      { category: "fixed", textKey: "releaseNotes.1.1.1.androidPdfWebViewCompat" },
    ],
  },
  {
    version: "1.1.0",
    status: "released",
    releasedOn: "2026-12-31",
    items: [
      { category: "improved", textKey: "releaseNotes.1.1.0.mobileFooterRedesignAndMemory" },
      { category: "new", textKey: "releaseNotes.1.1.0.tocDraggableScrollbar" },
      { category: "fixed", textKey: "releaseNotes.1.1.0.hugeChapterDriftAndPerf" },
      { category: "fixed", textKey: "releaseNotes.1.1.0.crossPageSelectionMenu" },
    ],
  },
  {
    version: "0.5.1",
    status: "released",
    releasedOn: "2026-12-30",
    items: [
      { category: "fixed", textKey: "releaseNotes.0.5.1.spatialShelfMobileAndLandscape" },
      { category: "fixed", textKey: "releaseNotes.0.5.1.spatialSettingsOverlayAndStatusBar" },
      { category: "fixed", textKey: "releaseNotes.0.5.1.mobileCoverPageTurn" },
    ],
  },
  {
    version: "0.5.0",
    status: "released",
    releasedOn: "2026-12-30",
    items: [
      { category: "new", textKey: "releaseNotes.0.5.0.shelfRedesignV2" },
      { category: "new", textKey: "releaseNotes.0.5.0.hardcoverAndPaperCurl" },
      { category: "improved", textKey: "releaseNotes.0.5.0.weakCpuShelfAndTypography" },
      { category: "improved", textKey: "releaseNotes.0.5.0.unifiedHighlightsAndMotion" },
      { category: "fixed", textKey: "releaseNotes.0.5.0.schemaAndStability" },
    ],
  },
  {
    version: "0.4.40",
    status: "released",
    releasedOn: "2026-12-28",
    items: [
      { category: "improved", textKey: "releaseNotes.0.4.40.phoneSettingsNavigation" },
      { category: "improved", textKey: "releaseNotes.0.4.40.shelfScale10kAndPrivateCache" },
      { category: "improved", textKey: "releaseNotes.0.4.40.shelfListSeriesSingleCoverAndAuthor" },
      { category: "fixed", textKey: "releaseNotes.0.4.40.customBgPriorityAndReturnFix" },
      { category: "fixed", textKey: "releaseNotes.0.4.40.pinnedFootnoteReturnFix" },
    ],
  },
  {
    version: "0.4.39",
    status: "released",
    releasedOn: "2026-12-27",
    items: [
      { category: "fixed", textKey: "releaseNotes.0.4.39.libraryIndexMemoryLeak" },
      { category: "new", textKey: "releaseNotes.0.4.39.desktopShelfScrollbar" },
      { category: "improved", textKey: "releaseNotes.0.4.39.customBgReturnAndOpacity" },
      { category: "fixed", textKey: "releaseNotes.0.4.39.aiMarkdownLineBreak" },
      { category: "fixed", textKey: "releaseNotes.0.4.39.shelfListSeriesAndMobileRadius" },
    ],
  },
  {
    version: "0.4.38",
    status: "released",
    releasedOn: "2026-12-27",
    items: [
      { category: "new", textKey: "releaseNotes.0.4.38.extensionPackV1" },
      { category: "new", textKey: "releaseNotes.0.4.38.authoringMcpV1" },
      { category: "new", textKey: "releaseNotes.0.4.38.androidHaptics" },
      { category: "improved", textKey: "releaseNotes.0.4.38.backendErrorI18n" },
      { category: "improved", textKey: "releaseNotes.0.4.38.mobiBackendGate" },
    ],
  },
  {
    version: "0.4.37",
    status: "released",
    releasedOn: "2026-12-26",
    items: [
      { category: "improved", textKey: "releaseNotes.0.4.37.titlebarMinimalAndAccents" },
      { category: "improved", textKey: "releaseNotes.0.4.37.ttsDynamicIslandTakeover" },
      { category: "fixed", textKey: "releaseNotes.0.4.37.footerTruncationAndClickCollapse" },
      { category: "fixed", textKey: "releaseNotes.0.4.37.crossChapterSpreadBookmark" },
      { category: "fixed", textKey: "releaseNotes.0.4.37.singleBookResumeWidth" },
    ],
  },
  {
    version: "0.4.36",
    status: "released",
    releasedOn: "2026-12-26",
    items: [
      { category: "new", textKey: "releaseNotes.0.4.36.ttsReadAloud" },
      { category: "new", textKey: "releaseNotes.0.4.36.bookReviewAndBangumi" },
      { category: "improved", textKey: "releaseNotes.0.4.36.wideShelfAndSplitSettings" },
      { category: "improved", textKey: "releaseNotes.0.4.36.uiPolishAndPrewarm" },
      { category: "improved", textKey: "releaseNotes.0.4.36.architectureAndPerf" },
    ],
  },
  {
    version: "0.4.35",
    status: "released",
    releasedOn: "2026-12-25",
    items: [
      { category: "improved", textKey: "releaseNotes.0.4.35.mobilePageTurnFluidity" },
      { category: "new", textKey: "releaseNotes.0.4.35.verticalSpreadPagination" },
      { category: "improved", textKey: "releaseNotes.0.4.35.resumeCardMorph" },
      { category: "improved", textKey: "releaseNotes.0.4.35.windowsInstallerIdentity" },
    ],
  },
  {
    version: "0.4.34",
    status: "released",
    releasedOn: "2026-12-25",
    items: [
      { category: "fixed", textKey: "releaseNotes.0.4.34.joinedSpreadAnimation" },
      { category: "fixed", textKey: "releaseNotes.0.4.34.dynamicIslandAndColorCaption" },
      { category: "fixed", textKey: "releaseNotes.0.4.34.aiAssistantBubbleAndContext" },
      { category: "fixed", textKey: "releaseNotes.0.4.34.manualReadingStatusPersist" },
    ],
  },
  {
    version: "0.4.33",
    status: "released",
    releasedOn: "2026-12-24",
    items: [
      { category: "new", textKey: "releaseNotes.0.4.33.dynamicIslandScrubber" },
      { category: "new", textKey: "releaseNotes.0.4.33.customThemeBackgrounds" },
      { category: "improved", textKey: "releaseNotes.0.4.33.unifiedActionPills" },
    ],
  },
  {
    version: "0.4.32",
    status: "released",
    releasedOn: "2026-12-24",
    items: [
      { category: "new", textKey: "releaseNotes.0.4.32.screenInsetCompensation" },
      { category: "improved", textKey: "releaseNotes.0.4.32.settingsTipsAndIllustratedGuide" },
      { category: "fixed", textKey: "releaseNotes.0.4.32.readerNavigationAndBookmarks" },
      { category: "fixed", textKey: "releaseNotes.0.4.32.narrowShelfTitleHide" },
      { category: "fixed", textKey: "releaseNotes.0.4.32.windowsFullscreenRestore" },
    ],
  },
  {
    version: "0.4.31",
    status: "released",
    releasedOn: "2026-12-23",
    items: [
      { category: "new", textKey: "releaseNotes.0.4.31.webdavOriginalBookSync" },
      { category: "new", textKey: "releaseNotes.0.4.31.webdavMissingRestoreAndResilience" },
      { category: "fixed", textKey: "releaseNotes.0.4.31.cloudTransferGuardsAndMobilePolish" },
    ],
  },
  {
    version: "0.4.30",
    status: "released",
    releasedOn: "2026-12-22",
    items: [
      { category: "new", textKey: "releaseNotes.0.4.30.customShelvesAndReadingTimeSync" },
      { category: "new", textKey: "releaseNotes.0.4.30.bookInfoReadingTime" },
      { category: "fixed", textKey: "releaseNotes.0.4.30.aiContextExplainAndNavigation" },
      { category: "fixed", textKey: "releaseNotes.0.4.30.shelfCoverAndMobilePolish" },
    ],
  },
  {
    version: "0.4.29",
    status: "released",
    releasedOn: "2026-12-21",
    items: [
      { category: "new", textKey: "releaseNotes.0.4.29.footerRemainingDisplay" },
      { category: "fixed", textKey: "releaseNotes.0.4.29.remoteImageReliability" },
      { category: "fixed", textKey: "releaseNotes.0.4.29.aiSearchJumpAndMutualExclusion" },
      { category: "fixed", textKey: "releaseNotes.0.4.29.androidSafeAreaAndShelfPolish" },
    ],
  },
  {
    version: "0.4.28",
    status: "released",
    releasedOn: "2026-12-20",
    items: [
      { category: "fixed", textKey: "releaseNotes.0.4.28.remoteChapterImageLimit" },
      { category: "fixed", textKey: "releaseNotes.0.4.28.shelfSettingsAndMenuWrap" },
    ],
  },
  {
    version: "0.4.27",
    status: "released",
    releasedOn: "2026-12-20",
    items: [
      { category: "new", textKey: "releaseNotes.0.4.27.aiTablesThinkingLan" },
      { category: "new", textKey: "releaseNotes.0.4.27.aiRecapHistory" },
      { category: "fixed", textKey: "releaseNotes.0.4.27.aiContextAndCitations" },
      { category: "fixed", textKey: "releaseNotes.0.4.27.spatialShelfFirstBookLift" },
    ],
  },
  {
    version: "0.4.26",
    status: "released",
    releasedOn: "2026-12-19",
    items: [
      { category: "new", textKey: "releaseNotes.0.4.26.byokAiAssistant", sponsoredBy: { name: "niqieer" } },
      { category: "new", textKey: "releaseNotes.0.4.26.customSmartShelves" },
      { category: "new", textKey: "releaseNotes.0.4.26.manualReadingStatus" },
      { category: "new", textKey: "releaseNotes.0.4.26.inlineIllustrations" },
      { category: "fixed", textKey: "releaseNotes.0.4.26.coverContrastAndBatchDock" },
    ],
  },
  {
    version: "0.4.25",
    status: "released",
    releasedOn: "2026-12-19",
    items: [
      { category: "new", textKey: "releaseNotes.0.4.25.shelfDragOutFolders" },
      { category: "improved", textKey: "releaseNotes.0.4.25.spatialSceneryPolish" },
      { category: "fixed", textKey: "releaseNotes.0.4.25.crossPageHandleRadius" },
    ],
  },
  {
    version: "0.4.24",
    status: "released",
    releasedOn: "2026-12-16",
    items: [
      { category: "new", textKey: "releaseNotes.0.4.24.androidCrossPageSelection" },
      { category: "new", textKey: "releaseNotes.0.4.24.spatialSeasonsScenery" },
      { category: "new", textKey: "releaseNotes.0.4.24.spatialMountainMist" },
      { category: "improved", textKey: "releaseNotes.0.4.24.accentActiveButtons" },
      { category: "fixed", textKey: "releaseNotes.0.4.24.mobileReturnSnapshot" },
    ],
  },
  {
    version: "0.4.23",
    status: "released",
    releasedOn: "2026-12-15",
    items: [
      { category: "new", textKey: "releaseNotes.0.4.23.settingsBackup" },
      { category: "new", textKey: "releaseNotes.0.4.23.relocateMissingBooks" },
      { category: "improved", textKey: "releaseNotes.0.4.23.searchAndBookPaths" },
      { category: "fixed", textKey: "releaseNotes.0.4.23.spreadLayerStability" },
    ],
  },
  {
    version: "0.4.22",
    status: "released",
    releasedOn: "2026-12-14",
    items: [
      { category: "new", textKey: "releaseNotes.0.4.22.richMetadata" },
      { category: "new", textKey: "releaseNotes.0.4.22.seriesSortAndGroup" },
      { category: "new", textKey: "releaseNotes.0.4.22.customTagsAndAutoImport" },
      { category: "improved", textKey: "releaseNotes.0.4.22.sponsorCredits" },
    ],
  },
  {
    version: "0.4.21",
    status: "released",
    releasedOn: "2026-12-13",
    items: [
      { category: "new", textKey: "releaseNotes.0.4.21.spatialShelfView" },
      { category: "new", textKey: "releaseNotes.0.4.21.spatialLivingLandscape" },
      { category: "new", textKey: "releaseNotes.0.4.21.spatialControlsThemes" },
      { category: "improved", textKey: "releaseNotes.0.4.21.spatialPerformanceParity" },
    ],
  },
  {
    version: "0.4.20",
    status: "released",
    releasedOn: "2026-12-13",
    items: [
      { category: "new", textKey: "releaseNotes.0.4.20.customCssTemplates" },
      { category: "new", textKey: "releaseNotes.0.4.20.customCssPresets" },
      { category: "improved", textKey: "releaseNotes.0.4.20.spreadTocHighlight" },
      { category: "fixed", textKey: "releaseNotes.0.4.20.touchSidebarLayout" },
    ],
  },
  {
    version: "0.4.19",
    status: "released",
    releasedOn: "2026-12-11",
    items: [
      { category: "improved", textKey: "releaseNotes.0.4.19.bookPermissions" },
      { category: "improved", textKey: "releaseNotes.0.4.19.shelfDeletion" },
      { category: "fixed", textKey: "releaseNotes.0.4.19.privateShelfIsolation" },
      { category: "improved", textKey: "releaseNotes.0.4.19.lanConfirmation" },
      { category: "fixed", textKey: "releaseNotes.0.4.19.readerFixes" },
      { category: "fixed", textKey: "releaseNotes.0.4.19.formatFixes" },
      { category: "fixed", textKey: "releaseNotes.0.4.19.securityPlatform" },
      { category: "improved", textKey: "releaseNotes.0.4.19.i18nA11y" },
    ],
  },
  {
    version: "0.4.18",
    status: "released",
    releasedOn: "2026-12-10",
    items: [
      { category: "fixed", textKey: "releaseNotes.0.4.18.shelfReturnGeometry" },
      { category: "fixed", textKey: "releaseNotes.0.4.18.shelfReturnCovers" },
      { category: "fixed", textKey: "releaseNotes.0.4.18.shelfReturnReentry" },
      { category: "improved", textKey: "releaseNotes.0.4.18.shelfReturnFrameContention" },
      { category: "improved", textKey: "releaseNotes.0.4.18.pageTurnCompositor" },
    ],
  },
  {
    version: "0.4.17",
    status: "released",
    releasedOn: "2026-12-09",
    items: [
      { category: "new", textKey: "releaseNotes.0.4.17.sponsorWall" },
      { category: "improved", textKey: "releaseNotes.0.4.17.toolchainUpgrade" },
      { category: "fixed", textKey: "releaseNotes.0.4.17.returnPromptOffset" },
      { category: "fixed", textKey: "releaseNotes.0.4.17.shelfTextSelection" },
    ],
  },
  {
    version: "0.4.16",
    status: "released",
    releasedOn: "2026-12-06",
    items: [
      { category: "new", textKey: "releaseNotes.0.4.16.mobileChapterNavigation" },
      { category: "improved", textKey: "releaseNotes.0.4.16.chapterLoadReuse" },
      { category: "improved", textKey: "releaseNotes.0.4.16.coreRuntimeSlimming" },
      { category: "fixed", textKey: "releaseNotes.0.4.16.touchDoubleTurn" },
      { category: "fixed", textKey: "releaseNotes.0.4.16.floatingControlsLayout" },
      { category: "fixed", textKey: "releaseNotes.0.4.16.keyboardModalRouting" },
      { category: "fixed", textKey: "releaseNotes.0.4.16.storageCrashRecovery" },
    ],
  },
  {
    version: "0.4.15",
    status: "released",
    releasedOn: "2026-12-05",
    items: [
      { category: "fixed", textKey: "releaseNotes.0.4.15.rapidWheelHandoff" },
    ],
  },
  {
    version: "0.4.14",
    status: "released",
    releasedOn: "2026-12-03",
    items: [
      { category: "new", textKey: "releaseNotes.0.4.14.readerGuide" },
      { category: "new", textKey: "releaseNotes.0.4.14.saveImage" },
      { category: "fixed", textKey: "releaseNotes.0.4.14.saveResult" },
    ],
  },
  {
    version: "0.4.13",
    status: "released",
    releasedOn: "2026-12-01",
    items: [
      { category: "new", textKey: "releaseNotes.0.4.13.structureWarnings" },
      { category: "fixed", textKey: "releaseNotes.0.4.13.unlistedResources" },
      { category: "fixed", textKey: "releaseNotes.0.4.13.mimetype" },
    ],
  },
  {
    version: "0.4.12",
    status: "released",
    releasedOn: "2026-11-30",
    items: [
      { category: "fixed", textKey: "releaseNotes.0.4.12.preloadTransition" },
      { category: "fixed", textKey: "releaseNotes.0.4.12.titleFont" },
      { category: "fixed", textKey: "releaseNotes.0.4.12.columnGap" },
      { category: "fixed", textKey: "releaseNotes.0.4.12.shelfTransition" },
      { category: "improved", textKey: "releaseNotes.0.4.12.titleFontMigration" },
    ],
  },
  {
    version: "0.4.11",
    status: "released",
    releasedOn: "2026-11-29",
    items: [
      { category: "improved", textKey: "releaseNotes.0.4.11.bookPermissions" },
      { category: "improved", textKey: "releaseNotes.0.4.11.shelfTransition" },
      { category: "improved", textKey: "releaseNotes.0.4.11.reducedMotion" },
      { category: "fixed", textKey: "releaseNotes.0.4.11.remoteImages" },
      { category: "fixed", textKey: "releaseNotes.0.4.11.consentFocus" },
    ],
  },
  {
    version: "0.4.10",
    status: "released",
    releasedOn: "2026-11-28",
    items: [
      { category: "improved", textKey: "releaseNotes.0.4.10.installerLanguage" },
      { category: "improved", textKey: "releaseNotes.0.4.10.uninstallData" },
      { category: "fixed", textKey: "releaseNotes.0.4.10.startupWindow" },
      { category: "fixed", textKey: "releaseNotes.0.4.10.sidebarCollapse" },
    ],
  },
  {
    version: "0.4.9",
    status: "released",
    releasedOn: "2026-11-26",
    items: [
      { category: "improved", textKey: "releaseNotes.0.4.9.bookPermissions" },
      { category: "fixed", textKey: "releaseNotes.0.4.9.resizeLayout" },
      { category: "fixed", textKey: "releaseNotes.0.4.9.scriptFallback" },
      { category: "fixed", textKey: "releaseNotes.0.4.9.wideContent" },
      { category: "fixed", textKey: "releaseNotes.0.4.9.searchClear" },
      { category: "fixed", textKey: "releaseNotes.0.4.9.svgLayout" },
    ],
  },
  {
    version: "0.4.8",
    status: "released",
    releasedOn: "2026-11-25",
    items: [
      { category: "new", textKey: "releaseNotes.0.4.8.coverAnimation" },
      { category: "new", textKey: "releaseNotes.0.4.8.pdfReading" },
      { category: "new", textKey: "releaseNotes.0.4.8.bookPermissions" },
      { category: "improved", textKey: "releaseNotes.0.4.8.chapterBackground" },
      { category: "fixed", textKey: "releaseNotes.0.4.8.imagePagination" },
      { category: "fixed", textKey: "releaseNotes.0.4.8.coverTransition" },
    ],
  },
  {
    version: "0.4.7",
    status: "released",
    releasedOn: "2026-11-24",
    items: [
      { category: "new", textKey: "releaseNotes.0.4.7.searchRetention" },
      { category: "new", textKey: "releaseNotes.0.4.7.searchNavigation" },
      { category: "improved", textKey: "releaseNotes.0.4.7.searchScanning" },
      { category: "improved", textKey: "releaseNotes.0.4.7.searchOriginal" },
      { category: "fixed", textKey: "releaseNotes.0.4.7.sidebarScrollbars" },
      { category: "fixed", textKey: "releaseNotes.0.4.7.imagePagination" },
    ],
  },
  {
    version: "0.4.6",
    status: "released",
    releasedOn: "2026-11-22",
    items: [
      { category: "new", textKey: "releaseNotes.0.4.6.sidebarResize" },
      { category: "new", textKey: "releaseNotes.0.4.6.androidFileImport" },
      { category: "improved", textKey: "releaseNotes.0.4.6.dockedSidebar" },
      { category: "improved", textKey: "releaseNotes.0.4.6.popupNoteFont" },
      { category: "fixed", textKey: "releaseNotes.0.4.6.rubySearch" },
    ],
  },
  {
    version: "0.4.5",
    status: "released",
    releasedOn: "2026-11-19",
    items: [
      { category: "new", textKey: "releaseNotes.0.4.5.shareAnnotations" },
      { category: "improved", textKey: "releaseNotes.0.4.5.shareRange" },
      { category: "fixed", textKey: "releaseNotes.0.4.5.shareRuby" },
      { category: "fixed", textKey: "releaseNotes.0.4.5.rapidPageTurns" },
    ],
  },
  {
    version: "0.4.4",
    status: "released",
    releasedOn: "2026-11-17",
    items: [
      { category: "new", textKey: "releaseNotes.0.4.4.separateFonts" },
      { category: "improved", textKey: "releaseNotes.0.4.4.titleSpread" },
      { category: "improved", textKey: "releaseNotes.0.4.4.folderDrag" },
      { category: "fixed", textKey: "releaseNotes.0.4.4.miscFixes" },
    ],
  },
  {
    version: "0.4.3",
    status: "released",
    releasedOn: "2026-11-16",
    items: [
      { category: "fixed", textKey: "releaseNotes.0.4.3.crossPageCopy" },
    ],
  },
  {
    version: "0.4.2",
    status: "released",
    releasedOn: "2026-11-13",
    items: [
      { category: "improved", textKey: "releaseNotes.0.4.2.repositoryMove" },
      { category: "new", textKey: "releaseNotes.0.4.2.imageViewer" },
      { category: "new", textKey: "releaseNotes.0.4.2.traditionalChinese" },
      { category: "new", textKey: "releaseNotes.0.4.2.shelfFolders" },
      { category: "new", textKey: "releaseNotes.0.4.2.noteRecovery" },
      { category: "new", textKey: "releaseNotes.0.4.2.selectionLookup" },
      { category: "new", textKey: "releaseNotes.0.4.2.mobileShelf" },
      { category: "fixed", textKey: "releaseNotes.0.4.2.miscFixes" },
    ],
  },
] as const satisfies readonly Note<ReleaseNoteMessageKey>[];

// Preserve the exact keys for typed translators without depending on a UI catalog.
type BundledKey = (typeof bundledNotes)[number]["items"][number]["textKey"];
export type ReleaseNoteItem = NoteItem<BundledKey>;
export type ReleaseNote = Note<BundledKey>;
export const RELEASE_NOTES: readonly ReleaseNote[] = bundledNotes;

function normalizeVersion(version: string): string {
  return version.trim().replace(/^v/i, "");
}

/** Exact version match after allowing an optional leading "v". */
export function findReleaseNote(version: string): ReleaseNote | null {
  const normalized = normalizeVersion(version);
  return RELEASE_NOTES.find((note) => normalizeVersion(note.version) === normalized) ?? null;
}
