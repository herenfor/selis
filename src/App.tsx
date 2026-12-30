import "./ui/styles/readerStage.css";
import "./ui/styles/readerAnnotations.css";
import "./ui/styles/readerPanels.css";
import "./ui/styles/readerSearch.css";
import { useEffect, useMemo, useRef, useState, type CSSProperties } from "react";
import { linearChapterTotal } from "./core/book";
import { isThemeBackgroundActiveForView, resolveThemeBackgroundPriority, shelfBackgroundSurfaceVars } from "./config/customThemeBackground";
import { ThemeBackgroundLayer } from "./ui/themeBackground/ThemeBackgroundLayer";
import type { Stamp } from "./core/portableState/portable-register-core";
import type { ChapterState } from "./render/paginator";
import { getRuntimeCapabilities } from "./platform/runtimeCapabilities";
import { useReadingProgressState } from "./features/reader-runtime/readingProgressController";
import type { ProgressFlushReason } from "./features/reader-runtime/readingProgressStore";
import { toPersistedReaderAnchor, type AppPhase, type PortableProgressChoiceCandidate, type ReaderHistoryPosition } from "./features/reader-runtime/portableProgressHelpers";
import { navigationFragment } from "./features/reader-navigation/navigationCommand";
import { useChapterNavigationState } from "./features/reader-navigation/useChapterNavigationState";
import { useReaderChromeRuntime } from "./features/reader-runtime/useReaderChromeRuntime";
import { useReaderDisplayPreferences } from "./features/reader-runtime/useReaderDisplayPreferences";
import { useChapterCountAndAxis } from "./features/reader-runtime/useChapterCountAndAxis";
import { useReaderAnnotations } from "./features/reader-runtime/useReaderAnnotations";
import { useReaderSearchControllerWiring, useReaderSearchSessionEffects, useReaderSearchStateCore } from "./features/reader-runtime/useReaderSearchWorkspace";
import { useReaderSessionLifecycle } from "./features/reader-runtime/useReaderSessionLifecycle";
import { useReaderInteractionControls } from "./features/reader-runtime/useReaderInteractionControls";
import { useAppLifecyclePersistence } from "./features/reader-runtime/useAppLifecyclePersistence";
import { useShelfImportsAndLibrary } from "./features/shelf/useShelfImportsAndLibrary";
import { useShelfSpacesAndSearch } from "./features/shelf/useShelfSpacesAndSearch";
import { ShelfWorkspaceShell } from "./features/shelf/ShelfWorkspaceShell";
import { ShelfTransferAndDialogHost } from "./features/shelf/ShelfTransferAndDialogHost";
import { ReaderSidebarHost } from "./features/reader-chrome/ReaderSidebarHost";
import { useByokAiReaderUi } from "./features/byok-ai/uiStore";
import { useTtsPanelState } from "./features/tts/TtsPlayerLayer";
import { ReaderStageShell } from "./features/reader-chrome/ReaderStageShell";
import { ReaderFooterAndPanelsHost } from "./features/reader-chrome/ReaderFooterAndPanelsHost";
import { AppToastHost } from "./features/reader-chrome/AppToastHost";
import { TitleBar } from "./ui/TitleBar";
import { ReadingLetterPreviewSwitch } from "./ui/readingLetter/ReadingLetterTitlePreview";
import { useResponsiveEnvironment } from "./ui/responsiveEnvironment";
import { useBookSession } from "./ui/useBookSession";
import { useReaderSession } from "./ui/useReaderSession";
import { useReaderSettings } from "./ui/useReaderSettings";
import { ErrorBoundary } from "./ui/ErrorBoundary";
import type { SavedSettings } from "./ui/storage";
import { useShelfReturn } from "./ui/useShelfReturn";
import { useProgressRuntime } from "./ui/useProgressRuntime";
import { useReaderNavigation } from "./ui/useReaderNavigation";
import { useReaderChapterCallbacks } from "./ui/useReaderChapterCallbacks";
import { readerForegroundSurfaces, useReaderForeground, useReaderForegroundState } from "./ui/useReaderForeground";
import type { ReaderForeground } from "./ui/readerForeground";
import { replaceNoteEditContext, useNoteBusyState, useNoteEditRef } from "./ui/useBookmarksAndNotes";
import { useShelfContentHashes, useShelfEntriesState, useShelfNoticeState, useShelfOrganizationState } from "./ui/useShelfLibrary";
import { emptyReaderNavigationHistory, type ReaderNavigationHistory } from "./ui/readerNavigationHistory";
import type { ReaderHandle } from "./ui/ReaderView";
import type { ShelfEntry } from "./ui/shelf";
import type { SaveFailurePrompt } from "./ui/saveFailureExit";
import { useUiText } from "./ui/localization/UiLanguageProvider";
import { useShelfWhatsNew } from "./features/shelf/whatsNew/useShelfWhatsNew";
import "./ui/readerDisplaySettings.css";
import "./ui/themeTransition.css";

interface ShelfLookupCache { entries: readonly ShelfEntry[]; byId: Map<string, ShelfEntry>; revision: number; signature: string }

function syncShelfLookupCache(cache: ShelfLookupCache, next: readonly ShelfEntry[]): ShelfLookupCache {
  const prev = cache.entries;
  if (prev === next) return cache;
  let indexChanged = false;
  let orderChanged = prev.length !== next.length;
  for (let i = 0; !orderChanged && i < next.length; i += 1) {
    const before = prev[i], after = next[i];
    if (before === after) continue;
    if (before.id !== after.id) { orderChanged = true; break; }
    cache.byId.set(after.id, after);
    if (before.contentHash !== after.contentHash || (before.available === false) !== (after.available === false)) indexChanged = true;
  }
  if (orderChanged) {
    cache.byId = new Map(next.map((entry) => [entry.id, entry]));
    indexChanged = true;
  }
  cache.entries = next;
  if (indexChanged) cache.signature = String((cache.revision += 1));
  return cache;
}

export default function App({ savedSettings }: { savedSettings: SavedSettings }) {
  const { t } = useUiText();
  const runtime = getRuntimeCapabilities();
  const responsive = useResponsiveEnvironment();
  const appRootRef = useRef<HTMLDivElement>(null);
  const fileInputRef = useRef<HTMLInputElement>(null);
  const readerRef = useRef<ReaderHandle | null>(null);
  const mobileChrome = responsive.touchUi;
  const phoneChrome = mobileChrome && responsive.layout === "compact";
  const shelfCompact = mobileChrome && (responsive.layout === "compact" || responsive.shortViewport);

  // ---- 顶层核心会话与视图状态 ----
  const [view, setView] = useState<"shelf" | "reader">("shelf");
  const viewRef = useRef(view); viewRef.current = view;
  const shelfReturn = useShelfReturn(view);
  const [phase, setPhase] = useState<AppPhase>({ phase: "idle" });
  const bookSession = useBookSession();
  const { book, bookRef, server, serverRef, bookKey, activeSessionRef, sessionGenerationRef } = bookSession;
  const progressState = useReadingProgressState();
  const { progressStore, chapterShellState, chapterStateRef } = progressState;
  const readerSession = useReaderSession(() => activeSessionRef.current?.generation);
  const { dispatchReaderSession } = readerSession;
  const { settings, setSettings, uiScale, settingsActions } = useReaderSettings(savedSettings);

  const chapterNav = useChapterNavigationState();
  const { spineIndex, spineIndexRef } = chapterNav;
  const readingModeRef = useRef(settings.readingMode); readingModeRef.current = settings.readingMode;
  const [currentShelfId, setCurrentShelfId] = useState<string | null>(null);
  const currentShelfIdRef = useRef<string | null>(null); currentShelfIdRef.current = currentShelfId;
  const [runtimeIssues, setRuntimeIssues] = useState<string[]>([]);
  const [diagText, setDiagText] = useState<string | null>(null);
  const preciseRequestRef = useRef(0);
  const latestPreciseRequestRef = useRef<number | null>(null);
  const [txtEncodingRevision, setTxtEncodingRevision] = useState(0);
  const [fontNativeDragActive, setFontNativeDragActive] = useState(false);

  const [readerToolsVisible, setReaderToolsVisible] = useState(true);
  const readerToolsVisibleRef = useRef(readerToolsVisible); readerToolsVisibleRef.current = readerToolsVisible;
  const mobileChromeRef = useRef(mobileChrome); mobileChromeRef.current = mobileChrome;
  const [mobileMoreOpen, setMobileMoreOpen] = useState(false);
  const byokAi = useByokAiReaderUi();
  const tts = useTtsPanelState(view);
  const [foreground, setForeground] = useReaderForegroundState();
  const foregroundRef = useRef<ReaderForeground>({ kind: "none" }); foregroundRef.current = foreground;
  const overlayHoverRef = useRef(false);
  const noteComposerDirtyRef = useRef(false);
  const activeNoteEditContextRef = useNoteEditRef();
  const noteBusyState = useNoteBusyState();
  const surfaces = readerForegroundSurfaces(foreground);
  const foregroundActions = useReaderForeground({
    foregroundRef, setForeground, overlayHoverRef, reader: () => readerRef.current,
    beforeOpenComposer: (draft) => replaceNoteEditContext(draft, activeNoteEditContextRef), noteComposerDirtyRef,
  });

  const [readerHistory, setReaderHistory] = useState<ReaderNavigationHistory>(emptyReaderNavigationHistory);
  const [returnPromptShown, setReturnPromptShown] = useState(false);
  const lastStablePositionRef = useRef<ReaderHistoryPosition>({ spineIndex: 0, page: 0, anchor: null });
  const persistShelfProgressRef = useRef<(explicit?: boolean) => void>(() => {});
  const onPageStatePublishedRef = useRef<((state: ChapterState) => void) | null>(null);
  const onDisplayReadyProgressRef = useRef<((state: ChapterState, readingAnchor: ReturnType<ReaderHandle["getReadingAnchor"]>) => void) | null>(null);
  const onFlushProgressRef = useRef<((reason: ProgressFlushReason, options?: { readonly force?: boolean }) => void) | null>(null);

  const [progressChoice, setProgressChoice] = useState<{ title: string; candidates: readonly PortableProgressChoiceCandidate[] } | null>(null);
  const progressChoiceResolverRef = useRef<((stamp: Stamp | null) => void) | null>(null);
  const [localCheckpointConflict, setLocalCheckpointConflict] = useState<{ title: string; hasSynced: boolean } | null>(null);
  const localCheckpointResolverRef = useRef<((choice: "local" | "synced" | null) => void) | null>(null);
  const [saveFailurePrompt, setSaveFailurePrompt] = useState<SaveFailurePrompt | null>(null);
  const saveFailurePromptRef = useRef(saveFailurePrompt); saveFailurePromptRef.current = saveFailurePrompt;
  // ---- 书架基础状态与进度运行时 ----
  const shelfState = useShelfEntriesState();
  const shelfNotices = useShelfNoticeState();
  const shelfOrganization = useShelfOrganizationState();
  const shelfBusyRef = useRef(false);
  const shelfEntriesRef = useRef<ShelfEntry[]>([]);
  shelfEntriesRef.current = shelfState.shelfEntries;
  const { contentHashByIdRef, entryByContentHashRef } = useShelfContentHashes(shelfState.shelfEntries);
  const shelfLookupRef = useRef<ShelfLookupCache>({ entries: [], byId: new Map(), revision: 0, signature: "0" });
  const shelfLookup = useMemo(
    () => syncShelfLookupCache(shelfLookupRef.current, shelfState.shelfEntries),
    [shelfState.shelfEntries],
  );
  const libraryIndexSignature = shelfLookup.signature;
  const currentShelfEntry = currentShelfId !== null ? (shelfLookup.byId.get(currentShelfId) ?? null) : null;
  const progressRuntime = useProgressRuntime({ contentHashByIdRef, shelfEntriesRef, sessionGenerationRef });
  const ready = phase.phase === "ready" && book !== null && server !== null;

  // ---- 垂直领域 Hook 编排 ----
  const searchCore = useReaderSearchStateCore({
    view, readerDisplayReady: readerSession.readerDisplayReady, chapterShellStatus: chapterShellState.status,
  });
  const chrome = useReaderChromeRuntime({
    appRootRef, runtime, responsive, mobileChrome, phoneChrome, view, viewRef, book, bookRef, bookKey,
    server, serverRef, currentShelfId, spineIndex, settings, setSettings, settingsActions, uiScale,
    contentHash: currentShelfEntry?.contentHash,
    chapterShellState, progressStore, foreground, foregroundRef, setForeground,
    openPanel: foregroundActions.openPanel, closeForeground: foregroundActions.closeForeground,
    requestCloseForeground: foregroundActions.requestCloseForeground,
    fontSettingsOpen: surfaces.fontSettingsOpen, setFontNativeDragActive, readerRef, chapterStateRef,
    overlayHoverRef, lifecycleDiagnosticsRef: progressRuntime.lifecycleDiagnosticsRef,
    runtimeIssues, setRuntimeIssues, setDiagText, setShelfNotice: shelfNotices.setShelfNotice,
    setReaderToolsVisible, readerToolsVisibleRef, mobileChromeRef,
  });
  const displayPrefs = useReaderDisplayPreferences({
    settings, setSettings, uiScale, settingsActions, view, ready,
    readerDisplayReady: readerSession.readerDisplayReady, book,
    displaySettingsOpen: surfaces.displaySettingsOpen, searchOpen: surfaces.searchOpen,
    searchView: searchCore.readerSearchView.searchView, searchQuery: searchCore.readerSearchState.searchQuery,
    imageRequest: chrome.imageRequest, readerRef, setShelfNotice: shelfNotices.setShelfNotice, t,
  });
  useReaderSearchSessionEffects({
    core: searchCore, runtime, view, book, server,
    shelfEntries: shelfState.shelfEntries, txtEncodingRevision,
    compiledTextProjection: displayPrefs.compiledTextProjection,
  });
  const countsAndAxis = useChapterCountAndAxis({
    view, book, server, bookKey, spineIndex, anchor: navigationFragment(chapterNav.navigation), ready, restoreSettled: readerSession.restoreSettled,
    activeSessionRef, chapterCountsRef: bookSession.chapterCountsRef, chapterCountsState: bookSession.chapterCountsState,
    setChapterCountsState: bookSession.setChapterCountsState, chapterCountJobRef: bookSession.chapterCountJobRef,
    baselineProgressPctRef: bookSession.baselineProgressPctRef, contentAxis: bookSession.contentAxis,
    setContentAxis: bookSession.setContentAxis, contentAxisRef: bookSession.contentAxisRef,
    scrubSessionRef: progressState.scrubSessionRef, scrubUiStateRef: progressState.scrubUiStateRef,
    dispatchScrub: progressState.dispatchScrub, readerBusy: chrome.readerBusy, setRuntimeIssues,
  });
  const shelfImports = useShelfImportsAndLibrary({
    runtime, view, viewRef, fileInputRef, shelfState, shelfNotices, shelfOrganization, shelfEntriesRef,
    contentHashByIdRef, entryByContentHashRef, shelfBusyRef, setCurrentShelfId, settings, uiScale,
    applyPortablePreferences: displayPrefs.applyPortablePreferences, fontSettingsOpen: surfaces.fontSettingsOpen,
    handleImportFontPaths: chrome.handleImportFontPaths, setFontNativeDragActive, saveFailurePrompt,
    progressRuntime, persistShelfProgressRef,
  });
  const navigation = useReaderNavigation({
    readReaderPosition: chrome.readReaderPosition, readerRef, bookRef, spineIndexRef, lastStablePositionRef,
    navigationPendingRef: readerSession.navigationPendingRef, readerDisplayReadyRef: readerSession.readerDisplayReadyRef,
    historyCaptureAllowedRef: readerSession.historyCaptureAllowedRef, latestPreciseRequestRef, preciseRequestRef,
    contentAxisRef: bookSession.contentAxisRef, chapterStateRef,
    sidebarNavigationMemoryRef: chrome.sidebarNavigationMemoryRef,
    scrubSessionRef: progressState.scrubSessionRef, scrubRequestIdRef: progressState.scrubRequestIdRef,
    pendingChapterSeekRef: progressState.pendingChapterSeekRef, tocFollowSeekRef: progressState.tocFollowSeekRef,
    tocFollowGenerationRef: progressState.tocFollowGenerationRef, tocFollowRequest: progressState.tocFollowRequest,
    setTocFollowRequest: progressState.setTocFollowRequest, activeHrefRef: progressState.activeHrefRef,
    scrubUiStateRef: progressState.scrubUiStateRef, dispatchScrub: progressState.dispatchScrub,
    acceptsScrubResult: progressState.acceptsScrubResult, book, spineIndex, view, settings, settingsActions,
    readerHistory, setReaderHistory, searchNavigationBusy: searchCore.readerSearchState.searchNavigationBusy,
    setSearchNavigationBusy: searchCore.readerSearchState.setSearchNavigationBusy,
    dispatchExplicitJump: chapterNav.dispatchExplicitJump, settleNavigation: chapterNav.settleNavigation,
    setReaderNotice: chrome.setReaderNotice, showReaderNotice: chrome.showReaderNotice,
    closePanel: foregroundActions.closePanel, closeForeground: foregroundActions.closeForeground,
    handleFootnoteClose: chrome.handleFootnoteClose, beginExplicitNavigation: readerSession.beginExplicitNavigation,
    releaseRestoreForExplicitNavigation: readerSession.releaseRestoreForExplicitNavigation,
    dispatchReaderSession, toPersistedReaderAnchor, onFlushProgressRef,
    onScrubCooldownRefresh: () => setReturnPromptShown(false),
  });
  const chapterCallbacks = useReaderChapterCallbacks({
    dispatchRestoreGate: readerSession.dispatchRestoreGate, dispatchReaderSession,
    restoreGateRef: readerSession.restoreGateRef, restoreResultMatches: readerSession.restoreResultMatches,
    setInitialRestoreTicket: readerSession.setInitialRestoreTicket,
    setSearchNavigationBusy: searchCore.readerSearchState.setSearchNavigationBusy,
    showReaderNotice: chrome.showReaderNotice, latestPreciseRequestRef,
    setReturnPromptShown, chapterStateRef, publishChapterState: progressState.publishChapterState,
    onPageStatePublishedRef, onDisplayReadyProgressRef, onFlushProgressRef,
    pendingChapterSeekRef: progressState.pendingChapterSeekRef, dispatchScrub: progressState.dispatchScrub,
    scrubSessionRef: progressState.scrubSessionRef, scrubUiStateRef: progressState.scrubUiStateRef,
    navigationPendingRef: readerSession.navigationPendingRef, contentAxisRef: bookSession.contentAxisRef,
    bookRef, spineIndexRef, readerRef, lastStablePositionRef, activeSessionRef, readingModeRef,
    applyCount: countsAndAxis.applyCount, dropTocFollowSeek: navigation.dropTocFollowSeek,
    followTocAfterSeek: navigation.followTocAfterSeek,
    dispatchBoundaryTurn: chapterNav.dispatchBoundaryTurn,
    syncVisibleSpineIndex: chapterNav.syncVisibleSpineIndex,
    settleNavigation: chapterNav.settleNavigation,
    closeImageOverlay: chrome.closeImageOverlay, closeForeground: foregroundActions.closeForeground,
    beginExplicitNavigation: readerSession.beginExplicitNavigation, toPersistedReaderAnchor,
    onSearchPreciseSettledRef: searchCore.searchSettleRef,
    onResetScrubHistoryCooldown: navigation.resetScrubHistoryCooldown,
  });
  const annotations = useReaderAnnotations({
    view, book, bookRef, spineIndex, currentShelfId, shelfEntries: shelfState.shelfEntries, shelfEntriesRef,
    setShelfEntries: shelfState.setShelfEntries, setShelfError: shelfState.setShelfError, setRuntimeIssues,
    readerRef, foreground, foregroundRef, setForeground, openComposer: foregroundActions.openComposer,
    openShare: foregroundActions.openShare, closePanel: foregroundActions.closePanel,
    closeForeground: foregroundActions.closeForeground, handleFootnoteClose: chrome.handleFootnoteClose,
    noteComposer: surfaces.noteComposer, noteComposerDirtyRef, activeNoteEditContextRef, noteBusyState,
    isSidebarOpen: chrome.isSidebarOpen, sidebarSide: chrome.sidebarSide, activeSidebarTab: chrome.activeSidebarTab,
    handleSidebarClose: chrome.handleSidebarClose, handleOpenBookmarks: chrome.handleOpenBookmarks,
    readReaderPosition: chrome.readReaderPosition, currentReaderPosition: navigation.currentReaderPosition,
    commitReaderHistorySnapshot: navigation.commitReaderHistorySnapshot,
    captureReaderHistory: navigation.captureReaderHistory, beginExplicitNavigation: readerSession.beginExplicitNavigation,
    readerDisplayReadyRef: readerSession.readerDisplayReadyRef, navigationPendingRef: readerSession.navigationPendingRef,
    latestPreciseRequestRef, preciseRequestRef, onFlushProgressRef,
    dispatchExplicitJump: chapterNav.dispatchExplicitJump, settleNavigation: chapterNav.settleNavigation,
    showReaderNotice: chrome.showReaderNotice,
    mobileChrome, setMobileMoreOpen, setReaderToolsVisible,
  });
  const session = useReaderSessionLifecycle({
    runtime, mobileChrome, view, viewRef, setView, phase, setPhase, ready, bookSession, readerSession,
    progressState, progressRuntime, shelfReturn, currentShelfId, setCurrentShelfId, currentShelfIdRef,
    chapterNav, settings, linearIndices: countsAndAxis.linearIndices,
    countSummary: countsAndAxis.countSummary, tocIndex: countsAndAxis.tocIndex,
    tocSpineLabels: countsAndAxis.tocSpineLabels, currentBookmarks: annotations.currentBookmarks,
    readerRef, readerIdleGate: chrome.readerIdleGate, lastPageSettleAtRef: chrome.lastPageSettleAtRef,
    bookmarkJumpRef: annotations.bookmarkJumpRef, bookmarkPagesOpenRef: annotations.bookmarkPagesOpenRef,
    lastBookmarkPageRef: annotations.lastBookmarkPageRef, closeBookmarkPages: annotations.closeBookmarkPages,
    repositionOpenFootnote: chrome.repositionOpenFootnote, readReaderPosition: chrome.readReaderPosition,
    onPageStatePublishedRef, onDisplayReadyProgressRef, onFlushProgressRef, persistShelfProgressRef,
    isSidebarOpen: chrome.isSidebarOpen, sidebarNavigationMemoryRef: chrome.sidebarNavigationMemoryRef,
    bookContentPermissions: chrome.bookContentPermissions, foreground, foregroundRef, setForeground,
    mobileMoreOpen, overlayHoverRef,
    closeForeground: foregroundActions.closeForeground, confirmNoteDiscard: foregroundActions.confirmNoteDiscard, closeImageOverlay: chrome.closeImageOverlay,
    readerHistory, setReaderHistory, lastStablePositionRef, setRuntimeIssues,
    setSearchQuery: searchCore.readerSearchState.setSearchQuery,
    setSearchNavigationBusy: searchCore.readerSearchState.setSearchNavigationBusy,
    latestPreciseRequestRef, preciseRequestRef, setNoteBusy: noteBusyState.setNoteBusy,
    noteBusyRef: noteBusyState.noteBusyRef, setDiagText, libraryLoad: shelfState.libraryLoad,
    shelfEntries: shelfState.shelfEntries, shelfEntriesRef, setShelfEntries: shelfState.setShelfEntries,
    contentHashByIdRef, shelfBusy: shelfImports.shelfBusy, shelfBusyRef, setShelfBusy: shelfImports.setShelfBusy,
    setShelfBusyMessage: shelfImports.setShelfBusyMessage, setShelfError: shelfState.setShelfError,
    setShelfNotice: shelfNotices.setShelfNotice, showReaderNotice: chrome.showReaderNotice,
    setProgressChoice, progressChoiceResolverRef, setLocalCheckpointConflict, localCheckpointResolverRef,
    setSaveFailurePrompt, reimportAndroidMissing: shelfImports.reimportAndroidMissing,
  });
  const { handleShelfOpen, takePendingOpen, setTabSwitchOpening } = session;

  // 视图提交后清空整本书会话状态。ResourceServer 的实际 revoke 与 Book 释放由
  // 会话退出执行，并且发生在 ReaderView 卸载与 paginator dispose 之后。
  useEffect(() => {
    if (view === "reader") return;
    session.cleanupBookSessionRef.current();
    dispatchReaderSession({ type: "leave" });
  }, [view]);

  // A11：上一个会话的清理 effect（同一次提交、声明在前）跑完后，才打开目标标签。
  useEffect(() => {
    if (view !== "shelf") return;
    const id = takePendingOpen();
    if (id) void handleShelfOpen(id).finally(() => setTabSwitchOpening(null));
  }, [handleShelfOpen, view]);

  const readerSearchUi = useReaderSearchControllerWiring({
    core: searchCore, readerRef, chapterShellStatus: chapterShellState.status,
    readerTextProjectionPreferences: displayPrefs.readerTextProjectionPreferences,
    handleSearchNavigate: navigation.handleSearchNavigate, openPanel: foregroundActions.openPanel,
    showReaderNotice: chrome.showReaderNotice, settleNavigation: chapterNav.settleNavigation, latestPreciseRequestRef,
  });
  const spaces = useShelfSpacesAndSearch({
    runtime, view, viewRef, currentShelfId, setCurrentShelfId, shelfEntries: shelfState.shelfEntries,
    shelfEntriesRef, setShelfEntries: shelfState.setShelfEntries, entryByContentHashRef, libraryIndexSignature,
    setOrganization: shelfOrganization.setOrganization, setShelfScope: shelfOrganization.setShelfScope,
    setShelfNotice: shelfNotices.setShelfNotice, shelfBusy: shelfImports.shelfBusy, shelfBusyRef,
    libraryLoad: shelfState.libraryLoad, nativeImport: shelfImports.nativeImport,
    nativeImportRef: shelfImports.nativeImportRef, saveFailurePrompt, saveFailurePromptRef, activeSessionRef,
    progressRuntime, closeForeground: foregroundActions.closeForeground, readerTabsRef: session.readerTabsRef,
    setReaderTabs: session.setReaderTabs, setTabPick: session.setTabPick, leaveReader: session.leaveReader,
    handleShelfOpen, importExternalSource: shelfImports.importExternalSource,
    refreshShelfProjection: shelfImports.refreshShelfProjection, librarySearch: searchCore.librarySearch,
    setShelfSearchMode: searchCore.setShelfSearchMode,
    setSearchNavigationBusy: searchCore.readerSearchState.setSearchNavigationBusy, t,
  });
  const interactions = useReaderInteractionControls({
    runtime, view, viewRef, ready, book, currentShelfId, spineIndex, spineLinear: countsAndAxis.spineLinear,
    tocSpineLabels: countsAndAxis.tocSpineLabels, settings, tapRegions: chrome.tapRegions, mobileChrome,
    readerToolsVisible, setReaderToolsVisible, setMobileMoreOpen, foreground, foregroundRef,
    menuOpen: surfaces.menuOpen, mobileMoreOpen, searchOpen: surfaces.searchOpen,
    readingSettingsOpen: surfaces.readingSettingsOpen, isSidebarOpen: chrome.isSidebarOpen,
    // Desktop reads beside the pinned drawer; phone chrome keeps its overlay behavior.
    dockedSidebarVisible: chrome.isDockedSidebarVisible && !mobileChrome,
    imageRequest: chrome.imageRequest, imageRequestRef: chrome.imageRequestRef, saveFailurePrompt, progressChoice,
    isFullscreen: chrome.isFullscreen, fullscreenBusy: chrome.fullscreenBusy, readerHistory,
    readerDisplayReady: readerSession.readerDisplayReady, readerDisplayReadyRef: readerSession.readerDisplayReadyRef,
    navigationPendingRef: readerSession.navigationPendingRef, returnPromptShown, setReturnPromptShown,
    returnPromptAutoHide: chrome.platformPrefs.returnPromptAutoHide, searchBar: readerSearchUi.barProps,
    otherOverlayOpen: Boolean(mobileMoreOpen || annotations.activeBookmarkPagesScreen || byokAi.explain || spaces.activeLetter || localCheckpointConflict),
    volumeKeyTurn: chrome.volumeKeyTurn, volumeKeyReverse: chrome.volumeKeyReverse,
    volumeKeyGate: chrome.volumeKeyGate, setShelfNotice: shelfNotices.setShelfNotice,
    showReaderNotice: chrome.showReaderNotice, readerRef, overlayHoverRef,
    openPanel: foregroundActions.openPanel, closePanel: foregroundActions.closePanel,
    closeForeground: foregroundActions.closeForeground, showMenuSubview: foregroundActions.showMenuSubview,
    handlePresentationChange: navigation.handlePresentationChange, handleChooseBooks: shelfImports.handleChooseBooks,
    handleHistoryBack: navigation.handleHistoryBack, handleHistoryForward: navigation.handleHistoryForward,
    handleBookmarkButton: annotations.handleBookmarkButton, undoBookmarkRemoval: annotations.undoBookmarkRemoval,
    handleToggleBookmarks: annotations.handleToggleBookmarks, handleToggleSidebar: chrome.handleToggleSidebar,
    toggleFullscreen: chrome.toggleFullscreen, handleTocNavigate: navigation.navigateHrefWithHistory, t,
  });
  const lifecycle = useAppLifecyclePersistence({
    runtime, responsive, view, viewRef, foreground, isSidebarOpen: chrome.isSidebarOpen,
    imageRequest: chrome.imageRequest, mobileMoreOpen, setMobileMoreOpen,
    folderImport: shelfImports.folderImport, setFolderImportCloseSignal: shelfImports.setFolderImportCloseSignal,
    lanSaveOpen: shelfImports.lanSaveOpen, setLanSaveOpen: shelfImports.setLanSaveOpen,
    lanSaveSessionActive: shelfImports.lanSaveSession.active, closeLanSavePanel: shelfImports.closeLanSavePanel,
    saveFileExportSetup: shelfImports.saveFileExportSetup,
    saveFileJobActive: shelfImports.saveFileJob.active, closeSaveFileUi: shelfImports.closeSaveFileUi,
    closeImageOverlay: chrome.closeImageOverlay, requestCloseCurrentSurface: chrome.requestCloseCurrentSurface,
    handleBackToShelf: session.handleBackToShelf, leaveReader: session.leaveReader,
    closeReaderTabById: session.closeReaderTabById,
    saveFailurePrompt, setSaveFailurePrompt, saveFailurePromptRef, setProgressChoice, progressChoiceResolverRef,
    setLocalCheckpointConflict, localCheckpointResolverRef,
    flushReaderSettingsRef: displayPrefs.flushReaderSettingsRef,
    flushVisualPreferencesRef: displayPrefs.flushVisualPreferencesRef,
    onFlushProgressRef, persistShelfProgressRef, persistChapterCountCache: session.persistChapterCountCache,
    keptProgressLeases: session.keptProgressLeases, progressRuntime,
    setShelfNotice: shelfNotices.setShelfNotice, setReaderNotice: chrome.setReaderNotice,
  });

  const whatsNew = useShelfWhatsNew({
    view, phase, launchContext: lifecycle.launchContext,
    blocked: session.readerOpeningVisible || Boolean(spaces.shelfSpaces.dialog) || spaces.externalOpen.failed !== null
      || saveFailurePrompt !== null || localCheckpointConflict !== null || progressChoice !== null
      || Boolean(shelfImports.transferFlows.saveFileExportSetup) || shelfImports.transferFlows.saveFileJobState.kind !== "idle"
      || Boolean(shelfImports.transferFlows.folderImport) || Boolean(shelfImports.transferFlows.nativeImport)
      || shelfImports.transferFlows.lanSaveOpen || spaces.activeLetter !== null
      || shelfImports.transferFlows.readestImport.state.kind !== "idle"
      || shelfImports.transferFlows.koreaderImport.state.kind !== "idle"
      || Boolean(shelfImports.transferFlows.originalRetry) || shelfImports.shelfBusy,
  });

  const activeCustomTheme = displayPrefs.customThemes.activeTheme ?? null;
  const activeBgMedia = spaces.activeLetter === null ? activeCustomTheme?.backgroundMedia : undefined;
  const bgViewActive = isThemeBackgroundActiveForView(activeBgMedia, view);
  const shelfBgSurfaceVars = view === "shelf" && bgViewActive ? shelfBackgroundSurfaceVars(activeBgMedia) : undefined;

  return (
    <div
      ref={appRootRef} data-drop-label={shelfImports.dragActive ? shelfImports.dropLabel : undefined}
      className={`app${shelfImports.dragActive ? " drag-active" : ""}${shelfImports.dragActive && shelfImports.dropFolderId ? " drag-to-folder" : ""}${chrome.isFullscreen ? " is-fullscreen" : ""}${chrome.isDockedSidebarVisible ? ` has-docked-sidebar docked-side-${chrome.sidebarSide}` : ""}${chrome.dockResizing ? " is-dock-resizing" : ""}${chrome.isDockedSearch ? " has-docked-search" : ""}`}
      data-platform={runtime.platform} data-shell={runtime.shell} data-layout={responsive.layout}
      data-short-viewport={responsive.shortViewport ? "true" : undefined}
      data-touch-ui={responsive.touchUi ? "true" : undefined} data-mobile-chrome={mobileChrome ? "true" : undefined}
      data-mobile-reader={mobileChrome && view === "reader" ? "true" : undefined}
      data-tools-visible={mobileChrome && view === "reader" ? String(readerToolsVisible) : undefined}
      data-theme={displayPrefs.appThemeAttributes.theme} data-tone={displayPrefs.appThemeAttributes.tone}
      data-shelf-bg-media={view === "shelf" && bgViewActive ? "true" : undefined}
      data-reader-bg-media={view === "reader" && bgViewActive ? "true" : undefined}
      data-reader-bg-priority={view === "reader" && bgViewActive ? resolveThemeBackgroundPriority(activeBgMedia) : undefined}
      style={{
        "--visual-viewport-height": `${responsive.visualViewportHeight}px`,
        "--visual-viewport-top": `${responsive.visualViewportOffsetTop}px`,
        "--ime-bottom": `${responsive.imeBottom}px`,
        ...shelfBgSurfaceVars,
      } as CSSProperties}
    >
      <ThemeBackgroundLayer view={view} colors={activeCustomTheme} background={activeBgMedia} />
      <TitleBar
        view={spaces.activeLetter ? "letter" : shelfReturn.chromeView}
        title={spaces.activeLetter ? spaces.letterTitle : view === "reader" ? (ready ? book!.metadata.title : (book?.metadata.title ?? "")) : t("appUi.appName")}
        author={view === "reader" && ready ? book!.metadata.creator : undefined}
        chapterTitle={view === "reader" && ready ? countsAndAxis.chapterBaseLabel : undefined}
        progressStore={view === "reader" && ready ? progressStore : undefined}
        onBackToShelf={spaces.activeLetter ? spaces.readingLetter.closeLetter : view === "reader" ? session.handleBackToShelf : undefined}
        extraActions={spaces.activeLetter?.isPreview ? <ReadingLetterPreviewSwitch letter={spaces.activeLetter} onSelect={spaces.readingLetter.switchPreviewMode} /> : undefined}
        readerTabs={view === "reader" ? session.readerTabStrip : undefined}
        onToggleSidebar={view === "reader" ? chrome.handleToggleSidebar : undefined} sidebarOpen={view === "reader" && chrome.isSidebarOpen}
        mobileCompact={phoneChrome || (mobileChrome && !runtime.hasDesktopWindowChrome)} toolsVisible={spaces.activeLetter ? true : readerToolsVisible}
        onToggleAppearance={view === "reader" ? interactions.toggleAppearancePanel : undefined} appearanceOpen={view === "reader" && surfaces.menuOpen}
        onOpenSearch={view === "reader" && ready && !book!.fixedLayout ? interactions.toggleSearchPanel : undefined} searchOpen={view === "reader" && surfaces.searchOpen}
        isBookmarked={false} onToggleBookmark={view === "reader" ? annotations.handleBookmarkButton : undefined}
        bookmarkSpread={view === "reader" && chapterShellState.status === "ready" && chapterShellState.mode !== "scroll" && chapterShellState.effectiveColumns === 2}
        bookmarkPagesOpen={view === "reader" && annotations.bookmarkPagesOpen}
        zenMode={view === "reader" && !mobileChrome && chrome.readerZenMode} onToggleZenMode={view === "reader" && !mobileChrome ? chrome.toggleZenMode : undefined}
        progressPct={view === "reader" && ready ? bookSession.baselineProgressPctRef.current : undefined}
        chapterIndex={view === "reader" && ready && countsAndAxis.linearChapter !== null ? countsAndAxis.linearChapter - 1 : undefined}
        totalChapters={view === "reader" && ready ? linearChapterTotal(countsAndAxis.spineLinear) : undefined}
        isFullscreen={chrome.isFullscreen} fullscreenBusy={chrome.fullscreenBusy} onToggleFullscreen={chrome.toggleFullscreen}
        onHistoryBack={interactions.historyBackPlace !== null ? interactions.goHistoryBack : undefined}
        onHistoryForward={interactions.historyForwardPlace !== null ? interactions.goHistoryForward : undefined}
        historyBackLabel={interactions.historyBackPlace ?? undefined} historyForwardLabel={interactions.historyForwardPlace ?? undefined}
        onToggleReadingSettings={view === "reader" && !mobileChrome ? interactions.toggleReadingSettingsPanel : undefined}
        readingSettingsOpen={view === "reader" && surfaces.readingSettingsOpen}
        onOpenByokAi={view === "reader" && ready && byokAi.ready ? interactions.toggleByokAiPanel : undefined} byokAiOpen={view === "reader" && surfaces.aiOpen}
        onToggleTts={view === "reader" && ready && !book!.fixedLayout ? tts.toggle : undefined} ttsOpen={view === "reader" && tts.open}
      />
      <ReaderSidebarHost
        view={view} ready={ready} mobileChrome={mobileChrome} phoneChrome={phoneChrome}
        readerToolsVisible={readerToolsVisible} onRevealReaderTools={interactions.revealReaderTools}
        sidebarDock={chrome.sidebarDock} tocWarm={session.openingPanels.toc} onPrepareToc={session.prepareTocPanel}
        warming={session.warming} book={book} fallbackActiveHref={countsAndAxis.fallbackActiveHref}
        progressStore={progressStore} onNavigateToc={navigation.handleTocNavigate}
        annotations={annotations.sidebarAnnotations}
      />
      <div className="main">
        <ShelfWorkspaceShell
          runtime={runtime} phoneChrome={shelfCompact} mobileChrome={mobileChrome}
          activeLetter={spaces.activeLetter} readingLetter={spaces.readingLetter}
          appThemeAttributes={displayPrefs.appThemeAttributes}
          activeCustomTheme={activeCustomTheme} activeBgMedia={activeBgMedia}
          shelfReturn={shelfReturn}
          shelfError={shelfState.shelfError} shelfSpaces={spaces.shelfSpaces} libraryServices={spaces.libraryServices}
          shelfEntries={shelfState.shelfEntries} entryByContentHashRef={entryByContentHashRef}
          organization={shelfOrganization.organization} organizationSettled={shelfOrganization.organizationSettled}
          shelfScope={shelfOrganization.shelfScope} setShelfScope={shelfOrganization.setShelfScope}
          shelfSessionMemory={spaces.shelfSessionMemory} workspaceLibrary={shelfImports.workspaceLibrary}
          settings={settings} displayPrefs={displayPrefs.stageDisplayPrefs} commitThemeSettings={displayPrefs.commitThemeSettings}
          fontLibrary={chrome.fontLibrary} highlightPreferences={annotations.highlightPreferences}
          updateHighlightPreferences={annotations.updateHighlightPreferences}
          platformPrefs={chrome.platformPrefs} readerZenMode={chrome.readerZenMode}
          onReaderZenModeChange={chrome.changeReaderZenMode} settingsActions={settingsActions} uiScale={uiScale}
          onOpenDiagnostics={chrome.handleToggleLog} libraryLoad={shelfState.libraryLoad}
          settingsOpenRequest={whatsNew.settingsOpenRequest} onSettingsOpenRequestHandled={whatsNew.clearSettingsOpenRequest}
          onReopenWhatsNew={whatsNew.reopen}
          onOpenFromShelf={session.openFromShelf} shelfReaderTabs={session.shelfReaderTabs}
          shelfSearchMode={searchCore.shelfSearchMode} onShelfSearchModeChange={spaces.handleShelfSearchModeChange}
          librarySearch={searchCore.librarySearch} crossBookPanelResults={spaces.crossBookPanelResults}
          searchNavigationBusy={searchCore.readerSearchState.searchNavigationBusy}
          onLibrarySearchQueryChange={spaces.handleLibrarySearchQueryChange}
          onStartLibraryIndex={spaces.handleStartLibraryIndex} onDeferLibraryIndex={spaces.handleDeferLibraryIndex}
          onCancelLibraryIndex={spaces.handleCancelLibraryIndex} onRebuildTextIndex={spaces.handleRebuildTextIndex}
          onClearTextIndex={spaces.handleClearTextIndex} onCorpusConcurrencyChange={spaces.handleCorpusConcurrencyChange}
          onShelfOpen={handleShelfOpen} setShelfNotice={shelfNotices.setShelfNotice}
        />
        <ErrorBoundary resetKey={view} onReset={displayPrefs.resetDefaults} onBackToShelf={session.handleBackToShelf}>
          <ReaderStageShell
            runtime={runtime} view={view} hasActiveLetter={spaces.activeLetter !== null} returning={shelfReturn.preparing || shelfReturn.covering} ready={ready} phase={phase}
            mobileChrome={mobileChrome} phoneChrome={phoneChrome} book={book} server={server} bookKey={bookKey}
            currentShelfId={currentShelfId} spineIndex={spineIndex} navigation={chapterNav.navigation}
            initialRestoreTicket={readerSession.initialRestoreTicket} displayedOnce={readerSession.displayedOnce}
            readerLoadFeedback={session.readerLoadFeedback} chapterShellState={chapterShellState}
            settings={settings} settingsActions={settingsActions}
            sharedTabChapterSettings={chrome.sharedTabChapterSettings} readerChapterSettings={chrome.readerChapterSettings}
            displayPrefs={displayPrefs.stageDisplayPrefs} stageControls={interactions.stageControls}
            onPresentationChange={navigation.handlePresentationChange} onChooseBooks={shelfImports.handleChooseBooks}
            menuOpen={surfaces.menuOpen} displaySettingsOpen={surfaces.displaySettingsOpen}
            fontSettingsOpen={surfaces.fontSettingsOpen} searchOpen={surfaces.searchOpen}
            selectionContext={surfaces.selectionContext}
            footnote={surfaces.footnote} noteComposer={surfaces.noteComposer} shareDraft={surfaces.shareDraft}
            bookWarning={session.bookWarning} bookWarningReport={session.bookWarningReport}
            openingAa={session.openingPanels.aa} onPrepareAaPanel={session.prepareAaPanel} warming={session.warming}
            onToggleLog={chrome.handleToggleLog} logItemCount={chrome.logItems.length} setForeground={setForeground}
            openTransient={foregroundActions.openTransient} openComposer={foregroundActions.openComposer}
            openShare={foregroundActions.openShare} closePanel={foregroundActions.closePanel}
            closeForeground={foregroundActions.closeForeground}
            requestCloseForeground={foregroundActions.requestCloseForeground}
            showMenuSubview={foregroundActions.showMenuSubview} fontLibrary={chrome.fontLibrary}
            fontNativeDragActive={fontNativeDragActive} readerSearchUi={readerSearchUi}
            shelfEntries={shelfState.shelfEntries}
            readerTabsVisible={session.readerTabsVisible} keptTabs={session.keptTabs}
            activeGeneration={activeSessionRef.current?.generation ?? 0} readerRef={readerRef}
            onBindTabHandle={session.bindTabHandle} onBackgroundPageState={session.recordBackgroundPageState}
            onBackgroundDisplayReady={session.recordBackgroundDisplayReady} sidebarDock={chrome.sidebarDock}
            readerIdleGate={chrome.readerIdleGate} tapRegions={chrome.tapRegions}
            onPageState={chapterCallbacks.onPageState} onVisibleChapterChange={chapterCallbacks.handleVisibleChapterChange}
            onVisibleTargetsChange={session.refreshVisibleToc}
            onReaderDisplayReady={chapterCallbacks.handleReaderDisplayReady}
            onRequestChapter={chapterCallbacks.handleRequestChapter} onIssues={chrome.handleIssues}
            onInternalNavigate={navigation.handleInternalNavigate} onCaptureReaderHistory={navigation.captureReaderHistory}
            onReaderNavigationUnresolved={chapterCallbacks.handleReaderNavigationUnresolved}
            onUserReadingPositionChange={chapterCallbacks.handleUserReadingPositionChange}
            onReaderRestoreResult={chapterCallbacks.handleReaderRestoreResult} onExternalLink={chrome.handleExternalLink}
            onFootnoteClose={chrome.handleFootnoteClose} onFootnoteAnchor={navigation.handleFootnoteAnchor}
            overlayHoverRef={overlayHoverRef} onImageActivation={chrome.handleImageActivation}
            imageRequest={chrome.imageRequest} onCloseImageOverlay={chrome.closeImageOverlay}
            onSaveViewerImage={chrome.handleSaveViewerImage} currentReaderPosition={navigation.currentReaderPosition}
            commitReaderHistorySnapshot={navigation.commitReaderHistorySnapshot} onTocNavigate={navigation.navigateHrefWithHistory}
            onPreciseNavigationStatus={chapterCallbacks.handlePreciseNavigationStatus}
            onContentFractionSettled={navigation.handleContentFractionSettled}
            onContentFractionCancelled={navigation.handleContentFractionCancelled}
            onContentFractionFailed={navigation.handleContentFractionFailed}
            onUserProgressSample={navigation.handleUserProgressSample} annotations={annotations.stageAnnotations}
            noteComposerDirtyRef={noteComposerDirtyRef} setRuntimeIssues={setRuntimeIssues}
            showReaderNotice={chrome.showReaderNotice}
          />
        </ErrorBoundary>
      </div>
      <ReaderFooterAndPanelsHost
        runtime={runtime} view={view} ready={ready} phase={phase} setPhase={setPhase} setView={setView}
        setShelfError={shelfState.setShelfError} hasExternalOpenFailure={spaces.externalOpen.failed !== null}
        onDismissExternalOpenFailure={spaces.externalOpen.dismiss} book={book} currentShelfId={currentShelfId}
        spineIndex={spineIndex} spineLinear={countsAndAxis.spineLinear} chapterBaseLabel={countsAndAxis.chapterBaseLabel}
        baselineProgressPct={bookSession.baselineProgressPctRef.current} contentAxis={bookSession.contentAxis} chapterCounts={bookSession.chapterCountsState}
        chapterTicks={countsAndAxis.chapterTicks} progressStore={progressStore} settings={settings}
        settingsActions={settingsActions} readerRef={readerRef} onTocNavigate={navigation.navigateHrefWithHistory} onSearchNavigate={navigation.handleSearchNavigate}
        onCommitSeek={navigation.handleCommitSeek} onScrubPreviewChange={navigation.handleScrubPreviewChange}
        mobileChrome={mobileChrome} phoneChrome={phoneChrome} readerToolsVisible={readerToolsVisible} readerZenMode={chrome.readerZenMode}
        onReaderZenModeChange={chrome.changeReaderZenMode} isFullscreen={chrome.isFullscreen}
        isSidebarOpen={chrome.isSidebarOpen} onToggleSidebar={chrome.handleToggleSidebar} searchOpen={surfaces.searchOpen}
        dockedSidebarSide={chrome.isDockedSidebarVisible ? chrome.sidebarSide : null}
        dockedSidebarWidth={chrome.sidebarWidth}
        menuOpen={surfaces.menuOpen} mobileMoreOpen={mobileMoreOpen} setMobileMoreOpen={setMobileMoreOpen}
        footerControls={interactions.footerControls} platformPrefs={chrome.platformPrefs}
        readingSettingsOpen={surfaces.readingSettingsOpen}
        bookContentPermissions={chrome.bookContentPermissions} setTxtEncodingRevision={setTxtEncodingRevision}
        onShelfOpen={handleShelfOpen} showReaderNotice={chrome.showReaderNotice} openPanel={foregroundActions.openPanel}
        closePanel={foregroundActions.closePanel} logOpen={surfaces.logOpen} logItems={chrome.logItems}
        diagText={diagText} setDiagText={setDiagText} onRefreshLogDiagnostics={chrome.refreshLogDiagnostics}
        warming={session.warming} activeBookmarkPagesScreen={annotations.activeBookmarkPagesScreen}
        onRemoveBookmarks={annotations.removeBookmarks} onAddBookmark={annotations.addBookmark}
        onHintBookmarks={annotations.hintBookmarks} onCloseBookmarkPages={annotations.closeBookmarkPages}
        readerOpeningVisible={session.readerOpeningVisible} readerOpeningTitle={session.readerOpeningTitle}
        readerOpeningCreator={session.readerOpeningCreator} readerLoadFeedback={session.readerLoadFeedback}
        onOpenByokAi={view === "reader" && ready && byokAi.ready ? interactions.openByokAiPanel : undefined}
        byokAiOpen={view === "reader" && surfaces.aiOpen} foregroundOpen={foreground.kind !== "none"}
        ttsOpen={view === "reader" && tts.open} onOpenTts={view === "reader" && ready && !book!.fixedLayout ? tts.openPanel : undefined}
        onCloseTts={tts.closePanel} bookKey={bookKey} readerDisplayReady={readerSession.readerDisplayReady}
        onAdvanceChapterForTts={chapterCallbacks.handleRequestChapter}
        byokBookHash={currentShelfEntry?.contentHash ?? currentShelfId ?? ""} currentShelfEntry={currentShelfEntry}
        onWriteBookReview={shelfImports.handleWriteBookReview} readingLog={spaces.libraryServices ? spaces.readingLetter.log : undefined}
      />
      <AppToastHost
        shelfNotice={shelfNotices.shelfNotice} shelfNoticeFading={shelfNotices.shelfNoticeFading}
        readerNotice={chrome.readerNotice} readerNoticeFading={chrome.readerNoticeFading}
        exitBackHint={lifecycle.exitBackHint} annotations={annotations.toastAnnotations}
      />
      <ShelfTransferAndDialogHost
        runtime={runtime} phase={phase} readerOpeningVisible={session.readerOpeningVisible}
        transfers={shelfImports.transferFlows} fileInputRef={fileInputRef}
        localCheckpointConflict={localCheckpointConflict}
        onResolveLocalCheckpointConflict={lifecycle.resolveLocalCheckpointConflict} shelfSpaces={spaces.shelfSpaces}
        progressChoice={progressChoice} onResolveProgressChoice={lifecycle.resolveProgressChoice}
        externalOpen={spaces.externalOpen} saveFailurePrompt={saveFailurePrompt}
        onResolveSaveFailurePrompt={lifecycle.resolveSaveFailurePrompt}
        onDismissSaveFailurePrompt={lifecycle.dismissSaveFailurePrompt}
        whatsNew={whatsNew.presentation} whatsNewOpen={whatsNew.open} whatsNewVersion={whatsNew.version}
        whatsNewReleaseNote={whatsNew.releaseNote} onAcknowledgeWhatsNew={whatsNew.acknowledge}
        onViewAllSponsors={whatsNew.viewAllSponsors}
        cloudBookTransferEnabled={runtime.supportsCloudSync && spaces.libraryServices}
      />
    </div>
  );
}
