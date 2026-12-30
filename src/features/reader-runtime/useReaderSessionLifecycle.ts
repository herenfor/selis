import { useCallback, useEffect, useLayoutEffect, useMemo, useRef, type Dispatch, type MutableRefObject, type SetStateAction } from "react";
import { disposeBook } from "../../core/book";
import { isComposingKey } from "../../ui/keyboard";
import { hasDismissOverlay } from "../../ui/useDismissLayer";
import type { Stamp } from "../../core/portableState/portable-register-core";
import type { ChapterState } from "../../render/paginator";
import { normalizeTurnAnimation, type ReaderSettings } from "../../render/settings";
import { resetFlipSnapshotPool } from "../../render/bookFlipFullBleed";
import { releaseDocumentScratchCanvases } from "../../render/curl/pageCanvasSnapshot";
import { resetCurlRendererPool, warmCurlRendererPool } from "../../render/curl/curlRenderPool";
import type { RuntimeCapabilities } from "../../platform/runtimeCapabilities";
import { useKeepAliveTabRuntime } from "./readerTabs";
import { useReadingProgressCommit, type useReadingProgressState } from "./readingProgressController";
import type { ProgressFlushReason } from "./readingProgressStore";
import type { InteractionIdleGate } from "./interactionIdleGate";
import { navigationFragment } from "../reader-navigation/navigationCommand";
import {
  bookKeyOf,
  clamp,
  firstLinear,
  isTauriEnv,
  legacySavedProgress,
  mergeProgressProjection,
  PANEL_WARM_IDLE_BATCHES,
  PANEL_WARM_IDLE_BATCHES_MOBILE,
  PANEL_WARM_PRIORITY_BATCHES,
  PANEL_WARM_TAB_BATCHES,
  portableProgressVersions,
  sameCheckpointPatchValue,
  savedProgressFromPortableLocator,
  savedProgressFromShelfEntry,
  savedProgressFromVersion,
  toPersistedReaderAnchor,
  type AppPhase,
  type PortableProgressChoiceCandidate,
  type ReaderHistoryPosition,
} from "./portableProgressHelpers";
import { activeReaderTabs, cycleReaderTab } from "../../ui/readerTabs";
import { useReaderTabsVisible } from "../../ui/readerTabLayout";
import { useReaderTabActions, useReaderTabsState } from "../../ui/useReaderTabs";
import { useBookOpen } from "../../ui/useBookOpen";
import type { BookSession } from "../../ui/useBookSession";
import type { ReaderSessionHost } from "../../ui/useReaderSession";
import type { ShelfReturn } from "../../ui/useShelfReturn";
import { useOpeningPanelPrep } from "../../ui/openingPanelPrep";
import { usePanelPaintWarmup } from "../../ui/panelPaintWarmup";
import { resolveReaderLoadFeedback } from "../../ui/loadingFeedback";
import { useBookStructureWarning } from "../../ui/bookStructure";
import { useReadingInputStart } from "../../ui/readerPointerEdge";
import { createChapterCountCollection, type summarizeLinearCounts } from "../../ui/chapterCounts";
import type { TocIndex } from "../../ui/sidebarToc";
import type { Bookmark, ShelfEntry } from "../../ui/shelf";
import type { ReaderHandle } from "../../ui/ReaderView";
import { emptyReaderNavigationHistory, type ReaderNavigationHistory } from "../../ui/readerNavigationHistory";
import type { SaveFailurePrompt } from "../../ui/saveFailureExit";
import type { BookStructureReport } from "../../core/epubValidation";
import { openBookWarning, type ReaderForeground } from "../../ui/readerForeground";
import type { SidebarNavigationMemory } from "../../ui/sidebarSwipe";
import type { useProgressRuntime } from "../../ui/useProgressRuntime";
import type { ShelfNotice } from "../../ui/useShelfLibrary";
import type { BookContentPermissionControls } from "../../ui/useBookContentPermissions";

type ProgressState = ReturnType<typeof useReadingProgressState>;
type ProgressRuntime = ReturnType<typeof useProgressRuntime>;
type LinearCountSummary = ReturnType<typeof summarizeLinearCounts>;

export interface UseReaderSessionLifecycleOptions {
  readonly runtime: RuntimeCapabilities;
  readonly mobileChrome: boolean;
  readonly view: "shelf" | "reader";
  readonly viewRef: MutableRefObject<"shelf" | "reader">;
  readonly setView: Dispatch<SetStateAction<"shelf" | "reader">>;
  readonly phase: AppPhase;
  readonly setPhase: Dispatch<SetStateAction<AppPhase>>;
  readonly ready: boolean;
  readonly bookSession: BookSession;
  readonly readerSession: ReaderSessionHost;
  readonly progressState: ProgressState;
  readonly progressRuntime: ProgressRuntime;
  readonly shelfReturn: ShelfReturn;
  readonly currentShelfId: string | null;
  readonly setCurrentShelfId: Dispatch<SetStateAction<string | null>>;
  readonly currentShelfIdRef: MutableRefObject<string | null>;
  readonly chapterNav: import("../reader-navigation/useChapterNavigationState").ChapterNavigationActions;
  readonly settings: ReaderSettings;
  readonly linearIndices: number[];
  readonly countSummary: LinearCountSummary;
  readonly tocIndex: TocIndex | null;
  readonly tocSpineLabels: readonly string[];
  readonly currentBookmarks: Bookmark[];
  readonly readerRef: MutableRefObject<ReaderHandle | null>;
  readonly readerIdleGate: InteractionIdleGate;
  readonly lastPageSettleAtRef: MutableRefObject<number>;
  readonly bookmarkJumpRef: MutableRefObject<{ selectedAt: number; landedAt: number | null } | null>;
  readonly bookmarkPagesOpenRef: MutableRefObject<boolean>;
  readonly lastBookmarkPageRef: MutableRefObject<number>;
  readonly closeBookmarkPages: () => void;
  readonly repositionOpenFootnote: () => void;
  readonly readReaderPosition: (withText?: boolean) => {
    chapterPath: string | null;
    state: ChapterState;
    readingAnchor: ReturnType<ReaderHandle["getReadingAnchor"]>;
    anchorText: string | null;
  };
  readonly onPageStatePublishedRef: MutableRefObject<((state: ChapterState) => void) | null>;
  readonly onDisplayReadyProgressRef: MutableRefObject<
    ((state: ChapterState, readingAnchor: ReturnType<ReaderHandle["getReadingAnchor"]>) => void) | null
  >;
  readonly onFlushProgressRef: MutableRefObject<
    ((reason: ProgressFlushReason, options?: { readonly force?: boolean }) => void) | null
  >;
  readonly persistShelfProgressRef: MutableRefObject<(explicit?: boolean) => void>;
  readonly isSidebarOpen: boolean;
  readonly sidebarNavigationMemoryRef: MutableRefObject<SidebarNavigationMemory>;
  readonly bookContentPermissions: BookContentPermissionControls;
  readonly foreground: ReaderForeground;
  readonly foregroundRef: MutableRefObject<ReaderForeground>;
  readonly setForeground: Dispatch<SetStateAction<ReaderForeground>>;
  readonly mobileMoreOpen: boolean;
  readonly overlayHoverRef: MutableRefObject<boolean>;
  readonly closeForeground: () => void;
  readonly confirmNoteDiscard: () => boolean;
  readonly closeImageOverlay: () => void;
  readonly readerHistory: ReaderNavigationHistory;
  readonly setReaderHistory: Dispatch<SetStateAction<ReaderNavigationHistory>>;
  readonly lastStablePositionRef: MutableRefObject<ReaderHistoryPosition>;
  readonly setRuntimeIssues: Dispatch<SetStateAction<string[]>>;
  readonly setSearchQuery: Dispatch<SetStateAction<string>>;
  readonly setSearchNavigationBusy: Dispatch<SetStateAction<boolean>>;
  readonly latestPreciseRequestRef: MutableRefObject<number | null>;
  readonly preciseRequestRef: MutableRefObject<number>;
  readonly setNoteBusy: Dispatch<SetStateAction<boolean>>;
  readonly noteBusyRef: MutableRefObject<boolean>;
  readonly setDiagText: Dispatch<SetStateAction<string | null>>;
  readonly libraryLoad: ReturnType<typeof import("../../ui/useShelfLibrary").useShelfEntriesState>["libraryLoad"];
  readonly shelfEntries: ShelfEntry[];
  readonly shelfEntriesRef: MutableRefObject<ShelfEntry[]>;
  readonly setShelfEntries: Dispatch<SetStateAction<ShelfEntry[]>>;
  readonly contentHashByIdRef: MutableRefObject<Map<string, string>>;
  readonly shelfBusy: boolean;
  readonly shelfBusyRef: MutableRefObject<boolean>;
  readonly setShelfBusy: Dispatch<SetStateAction<boolean>>;
  readonly setShelfBusyMessage: Dispatch<SetStateAction<string>>;
  readonly setShelfError: Dispatch<SetStateAction<string | null>>;
  readonly setShelfNotice: Dispatch<SetStateAction<ShelfNotice | null>>;
  readonly showReaderNotice: (text: string, kind?: "ok" | "warn" | "error") => void;
  readonly setProgressChoice: Dispatch<SetStateAction<{
    title: string;
    candidates: readonly PortableProgressChoiceCandidate[];
  } | null>>;
  readonly progressChoiceResolverRef: MutableRefObject<((stamp: Stamp | null) => void) | null>;
  readonly setLocalCheckpointConflict: Dispatch<SetStateAction<{
    title: string;
    hasSynced: boolean;
  } | null>>;
  readonly localCheckpointResolverRef: MutableRefObject<((choice: "local" | "synced" | null) => void) | null>;
  readonly setSaveFailurePrompt: Dispatch<SetStateAction<SaveFailurePrompt | null>>;
  readonly reimportAndroidMissing: (entry: ShelfEntry) => Promise<ShelfEntry | null>;
}

export function useReaderSessionLifecycle({
  runtime,
  mobileChrome,
  view,
  viewRef,
  setView,
  phase,
  setPhase,
  ready,
  bookSession,
  readerSession,
  progressState,
  progressRuntime,
  shelfReturn,
  currentShelfId,
  setCurrentShelfId,
  currentShelfIdRef,
  chapterNav,
  settings,
  linearIndices,
  countSummary,
  tocIndex,
  tocSpineLabels,
  currentBookmarks,
  readerRef,
  readerIdleGate,
  lastPageSettleAtRef,
  bookmarkJumpRef,
  bookmarkPagesOpenRef,
  lastBookmarkPageRef,
  closeBookmarkPages,
  repositionOpenFootnote,
  readReaderPosition,
  onPageStatePublishedRef,
  onDisplayReadyProgressRef,
  onFlushProgressRef,
  persistShelfProgressRef,
  isSidebarOpen,
  sidebarNavigationMemoryRef,
  bookContentPermissions,
  foreground,
  foregroundRef,
  setForeground,
  mobileMoreOpen,
  overlayHoverRef,
  closeForeground,
  confirmNoteDiscard,
  closeImageOverlay,
  readerHistory,
  setReaderHistory,
  lastStablePositionRef,
  setRuntimeIssues,
  setSearchQuery,
  setSearchNavigationBusy,
  latestPreciseRequestRef,
  preciseRequestRef,
  setNoteBusy,
  noteBusyRef,
  setDiagText,
  libraryLoad,
  shelfEntries,
  shelfEntriesRef,
  setShelfEntries,
  contentHashByIdRef,
  shelfBusy,
  shelfBusyRef,
  setShelfBusy,
  setShelfBusyMessage,
  setShelfError,
  setShelfNotice,
  showReaderNotice,
  setProgressChoice,
  progressChoiceResolverRef,
  setLocalCheckpointConflict,
  localCheckpointResolverRef,
  setSaveFailurePrompt,
  reimportAndroidMissing,
}: UseReaderSessionLifecycleOptions) {
  const {
    book, setBook, bookRef, server, setServer, serverRef, bookKey, setBookKey,
    activeSessionRef, sessionGenerationRef, chapterCountsRef, setChapterCountsState,
    chapterCountJobRef, baselineProgressPctRef, lastCountProgressSignatureRef,
    setContentAxis, contentAxisRef,
  } = bookSession;
  const {
    readerDisplayReadyRef, navigationPendingRef, suppressShelfProgressRef, restoreGateRef,
    readerDisplayReady, displayedOnce, restoreSettled,
    dispatchReaderSession, startRestore, clearRestore,
  } = readerSession;
  const {
    progressStore, chapterShellState, chapterStateRef, publishChapterState, resetProgressSession,
    scrubSessionRef, tocFollowSeekRef, activeHrefRef,
  } = progressState;
  const {
    progressWriterRef, activeProgressLeaseRef, ensureProgressRuntimeReady,
    localCheckpointsRef, retainUnsavedSample, recordLifecycleDiagnostic,
    firstSampleFailureRecordedRef,
  } = progressRuntime;

  const readerLoadFeedback = useMemo(() => resolveReaderLoadFeedback({
    visible: view === "reader" && ready,
    displayReady: readerDisplayReady,
    displayedOnce,
    chapter: chapterShellState.status === "ready"
      ? { ...chapterShellState, empty: chapterShellState.empty ?? false, pageCount: 1, currentPage: 0 }
      : chapterShellState,
  }), [view, ready, readerDisplayReady, displayedOnce, chapterShellState]);

  // Reader-session WebGL2 curl & full-bleed flip pool lifecycle: warm behind book-open
  // loading veil, reset session snapshots on book switch, and fully release on return to Shelf.
  const activeTurnMotion = normalizeTurnAnimation(settings.turnAnimation);
  const curlPoolActive = view === "reader" && settings.readingMode !== "scroll" && activeTurnMotion === "curl";
  const flipPoolActive = view === "reader" && settings.readingMode !== "scroll" && (activeTurnMotion === "flip" || activeTurnMotion === "cover");
  useEffect(() => {
    if (typeof document === "undefined") return;
    if (!curlPoolActive) {
      resetCurlRendererPool(document, { dispose: true });
      return;
    }
    warmCurlRendererPool(document, { spread: settings.columnsPerView === 2 });
  }, [curlPoolActive, settings.columnsPerView]);
  useEffect(() => {
    if (typeof document === "undefined" || !curlPoolActive || !bookKey) return;
    resetCurlRendererPool(document, { dispose: false });
  }, [bookKey, curlPoolActive]);
  useEffect(() => {
    if (typeof document === "undefined") return;
    if (!flipPoolActive) resetFlipSnapshotPool(document, { dispose: true });
  }, [flipPoolActive]);
  useEffect(() => {
    if (typeof document === "undefined" || !flipPoolActive || !bookKey) return;
    resetFlipSnapshotPool(document, { dispose: false });
  }, [bookKey, flipPoolActive]);
  useEffect(() => {
    if (typeof document === "undefined") return;
    if (!curlPoolActive && !flipPoolActive) releaseDocumentScratchCanvases();
  }, [curlPoolActive, flipPoolActive]);
  useEffect(() => {
    if (typeof document === "undefined" || !bookKey) return;
    releaseDocumentScratchCanvases();
  }, [bookKey]);

  // A11：多本书标签页。只挂一个阅读器：切标签 = 走现有“返回书架”保存并释放当前书，
  // 等会话清理 effect 提交后再走现有“从书架打开”。阅读层与分页器不感知标签。
  // 标签条只在电脑和平板横屏显示；手机和平板竖屏宽度不够，照旧只显示书名。
  const readerTabsVisible = useReaderTabsVisible(mobileChrome);
  const { readerTabs, setReaderTabs, tabSwitchOpening, setTabSwitchOpening } = useReaderTabsState();
  useEffect(() => {
    if (phase.phase === "loading") setTabSwitchOpening(null);
  }, [phase.phase, setTabSwitchOpening]);

  // 开书过渡只覆盖“解析书籍”与首次“准备阅读位置”；之后的换章只用顶部细进度线，面板准备与预热在空闲窗口完成。
  const readerOpeningVisible =
    phase.phase === "loading" ||
    tabSwitchOpening !== null ||
    (readerLoadFeedback?.kind === "loading" && !displayedOnce);

  // 首页显示并解除开书过渡后，在交互空闲窗口依次挂载 Aa 与目录（关闭态留到离开阅读器）。
  // 返回书架期间不挂载也不预热面板：它们的绘制会和过渡快照争用同一帧。
  const shelfReturning = shelfReturn.preparing || shelfReturn.covering;
  const openingPanels = useOpeningPanelPrep(
    view === "reader" && ready && (displayedOnce || readerDisplayReady) && !readerOpeningVisible && bookKey &&
      !shelfReturning
      ? bookKey
      : null,
    readerIdleGate,
  );
  const openingPanelsPrepared = openingPanels.prepared;
  const prepareAaPanel = useCallback(() => openingPanelsPrepared(bookKey, "aa"), [openingPanelsPrepared, bookKey]);
  const prepareTocPanel = useCallback(() => openingPanelsPrepared(bookKey, "toc"), [openingPanelsPrepared, bookKey]);

  // 标签条的“＋”（只开一本时也有）和“+N”面板也在阅读安静时画一次（电脑和安卓都画）。
  const readerTabsWarm = readerTabsVisible && view === "reader";
  // 本次运行：电脑与移动端均在阅读空闲时逐个预绘二级面板（0.1% 透明、不可交互），
  // 任何交互或动画立即让路，消除 PC WebView2 Dawn/Skia 与移动端首开掉帧。
  const panelWarmup = usePanelPaintWarmup(
    view === "reader" && ready && readerDisplayReady && !readerOpeningVisible && openingPanels.done &&
      foreground.kind === "none" && !mobileMoreOpen && !shelfReturning,
    [
      ...PANEL_WARM_PRIORITY_BATCHES,
      ...(mobileChrome ? PANEL_WARM_IDLE_BATCHES_MOBILE : PANEL_WARM_IDLE_BATCHES),
      ...(readerTabsWarm ? PANEL_WARM_TAB_BATCHES : []),
    ],
    readerIdleGate,
  );
  const noteReaderInputStart = useCallback(() => readerIdleGate.noteInput(), [readerIdleGate]);
  useReadingInputStart(view === "reader", noteReaderInputStart);
  const warming = panelWarmup.warming;
  const readerOpeningTitle = phase.phase === "loading"
    ? phase.title || phase.fileName
    : tabSwitchOpening?.title ?? book?.metadata.title ?? "";
  const readerOpeningCreator = phase.phase === "loading"
    ? phase.creator
    : tabSwitchOpening?.creator ?? book?.metadata.creator;

  const openBookWarningForeground = useCallback((report: BookStructureReport) => {
    setForeground((current) => openBookWarning(current, report));
  }, [setForeground]);
  const bookWarning = useBookStructureWarning({
    book,
    bookKey,
    identity: currentShelfId ? contentHashByIdRef.current.get(currentShelfId) ?? currentShelfId : null,
    view,
    ready,
    displayedOnce,
    openingVisible: readerOpeningVisible,
    restoreSettled,
    shelfBusy,
    shelfReturning,
    foregroundKind: foreground.kind,
    open: openBookWarningForeground,
    closeForeground,
  });
  const bookWarningReport = foreground.kind === "modal" && foreground.modal === "book-warning"
    ? foreground.report
    : null;

  // ---- 书架进度回写与 Tier 1 派生同步（600ms 静置防抖 + 切章/离开/切后台/pagehide 立即冲刷） ----
  const {
    persistShelfProgress,
    flushProgressNow,
    scheduleQuietPersist,
    syncDerivedFromChapterState,
    syncDerivedFromAnchor,
    refreshVisibleToc,
    persistChapterCountCache,
  } = useReadingProgressCommit({
    progressStore,
    view,
    viewRef,
    phaseKind: phase.phase,
    currentShelfId,
    currentShelfIdRef,
    book,
    bookRef,
    bookKey,
    spineIndex: chapterNav.spineIndex,
    spineIndexRef: chapterNav.spineIndexRef,
    anchor: navigationFragment(chapterNav.navigation),
    settings,
    linearIndices,
    countSummary,
    tocIndex,
    tocSpineLabels,
    currentBookmarks,
    readerRef,
    chapterStateRef,
    activeHrefRef,
    readReaderPosition,
    readerDisplayReadyRef,
    restoreGateRef,
    suppressShelfProgressRef,
    navigationPendingRef,
    setShelfEntries,
    showReaderNotice,
    activeSessionRef,
    chapterCountsRef,
    baselineProgressPctRef,
    lastCountProgressSignatureRef,
    persistShelfProgressRef,
    progressWriterRef,
    activeProgressLeaseRef,
    localCheckpointsRef,
    toPersistedReaderAnchor,
  });

  onPageStatePublishedRef.current = (state) => {
    if (state.status === "ready" && !state.transient) {
      lastPageSettleAtRef.current = performance.now();
      readerIdleGate.syncExternalBusy();
      const jump = bookmarkJumpRef.current;
      if (jump && jump.landedAt === null && !navigationPendingRef.current && readerDisplayReadyRef.current) {
        jump.landedAt = performance.now();
      }
      if (bookmarkPagesOpenRef.current && state.currentPage !== lastBookmarkPageRef.current) {
        closeBookmarkPages();
      }
      lastBookmarkPageRef.current = state.currentPage;
      repositionOpenFootnote();
      syncDerivedFromChapterState(state);
      scheduleQuietPersist();
    } else if (state.status === "ready" && state.transient === true) {
      syncDerivedFromChapterState(state);
    }
  };
  onDisplayReadyProgressRef.current = (state, readingAnchor) => {
    const jump = bookmarkJumpRef.current;
    if (jump && jump.landedAt === null && !navigationPendingRef.current && readerDisplayReadyRef.current) {
      jump.landedAt = performance.now();
    }
    const committed = flushProgressNow("display-ready", { force: true, preSampled: { state, readingAnchor } });
    if (!committed) {
      syncDerivedFromAnchor(state, readingAnchor, { writePlaceLabel: false });
    }
  };
  onFlushProgressRef.current = flushProgressNow;

  // 打开目录抽屉时做一次单锚点精确同步，保证同文件多锚点章节立刻高亮到当前段。
  useEffect(() => {
    if (!isSidebarOpen || view !== "reader" || !ready) return;
    const state = chapterStateRef.current;
    if (state.status !== "ready" || state.empty) return;
    syncDerivedFromAnchor(state, readerRef.current?.getReadingAnchor() ?? null);
  }, [isSidebarOpen, view, ready, chapterStateRef, readerRef, syncDerivedFromAnchor]);

  // P1-02：桌面端多标签页 LRU 容器保活运行时（默认最多保活 3 本书，< 16ms 瞬时切换）。
  const {
    keptTabs,
    registerOpenedTab,
    switchToKeptTab,
    prepareColdTabSwitch,
    closeInactiveKeptTab,
    closeActiveTabAndSwitch,
    drainKeptTabsForLeave,
    recordBackgroundPageState,
    recordBackgroundDisplayReady,
    pruneKeptTabs,
    bindTabHandle,
    isSessionKeptAlive,
    isLeaseKeptAlive,
    keptProgressLeases,
  } = useKeepAliveTabRuntime({
    readerTabsVisible,
    activeSessionRef,
    activeProgressLeaseRef,
    progressWriterRef,
    readerRef,
    currentShelfIdRef,
    shelfBusyRef,
    setShelfBusy,
    setShelfBusyMessage,
    readActiveSnapshot: () => {
      const session = activeSessionRef.current;
      const shelfId = currentShelfIdRef.current;
      if (!session || !shelfId || !book || !server) return null;
      return {
        id: shelfId,
        bookKey: session.bookKey,
        book: session.book,
        server: session.server,
        countCacheKey: session.countCacheKey,
        generation: session.generation,
        progressLease: activeProgressLeaseRef.current,
        spineIndex: chapterNav.spineIndexRef.current,
        navigation: chapterNav.navigation,
        chapterCounts: chapterCountsRef.current,
        baselineProgressPct: baselineProgressPctRef.current,
        contentAxis: contentAxisRef.current,
        readerHistory,
        lastStablePosition: lastStablePositionRef.current,
        chapterState: chapterStateRef.current,
        displayReady: readerDisplayReadyRef.current,
        displayedOnce,
        bookContentPermissions: bookContentPermissions.renderPermissions,
        readerHandle: readerRef.current,
      };
    },
    applyRestoredTab: (tab) => {
      chapterCountJobRef.current?.cancel();
      chapterCountJobRef.current = null;
      activeSessionRef.current = {
        generation: tab.generation,
        book: tab.book,
        server: tab.server,
        bookKey: tab.bookKey,
        countCacheKey: tab.countCacheKey,
        structuralCounts: tab.chapterCounts,
      };
      bookRef.current = tab.book;
      serverRef.current = tab.server;
      currentShelfIdRef.current = tab.id;
      activeProgressLeaseRef.current = tab.progressLease;
      chapterCountsRef.current = tab.chapterCounts;
      setChapterCountsState(tab.chapterCounts);
      baselineProgressPctRef.current = tab.baselineProgressPct;
      lastCountProgressSignatureRef.current = null;
      contentAxisRef.current = tab.contentAxis;
      setContentAxis(tab.contentAxis);
      scrubSessionRef.current += 1;
      tocFollowSeekRef.current = null;
      sidebarNavigationMemoryRef.current.tocFollow = undefined;
      resetProgressSession(scrubSessionRef.current, { progressPct: tab.baselineProgressPct });
      setBook(tab.book);
      setServer(tab.server);
      setBookKey(tab.bookKey);
      setCurrentShelfId(tab.id);
      chapterNav.restoreTabNavigation(tab.spineIndex, tab.navigation);
      setReaderHistory(tab.readerHistory);
      lastStablePositionRef.current = tab.lastStablePosition;
      chapterStateRef.current = tab.chapterState;
      publishChapterState(tab.chapterState);
      setRuntimeIssues([]);
      setSearchQuery("");
      setSearchNavigationBusy(false);
      latestPreciseRequestRef.current = null;
      clearRestore();
      dispatchReaderSession({ type: tab.displayedOnce ? "display-ready" : "open" });
      if (tab.readerHandle) readerRef.current = tab.readerHandle;
      setPhase({ phase: "ready" });
      if (tab.chapterState.status === "ready") {
        syncDerivedFromChapterState(tab.chapterState);
      }
    },
    persistShelfProgress,
    persistChapterCountCache,
    retainUnsavedSample,
    setSaveFailurePrompt,
    setShelfError,
    closeForeground,
    closeImageOverlay,
    clearActiveBookBeforeColdSwitch: () => {
      chapterCountJobRef.current?.cancel();
      chapterCountJobRef.current = null;
      activeSessionRef.current = null;
      bookRef.current = null;
      serverRef.current = null;
      setBook(null);
      setServer(null);
      setCurrentShelfId(null);
      setBookKey("");
      chapterNav.resetNavigation();
    },
  });

  const { handleShelfOpen, leaveReader } = useBookOpen({
    setBook,
    bookRef,
    setServer,
    setBookKey,
    activeSessionRef,
    sessionGenerationRef,
    chapterCountsRef,
    setChapterCountsState,
    chapterCountJobRef,
    baselineProgressPctRef,
    lastCountProgressSignatureRef,
    setContentAxis,
    contentAxisRef,
    resetProgressSession,
    dispatchExplicitJump: chapterNav.dispatchExplicitJump,
    setCurrentShelfId,
    setReaderHistory,
    setView,
    returnToShelf: shelfReturn.run,
    setPhase,
    setRuntimeIssues,
    setSearchQuery,
    setSearchNavigationBusy,
    setNoteBusy,
    setDiagText,
    setForeground,
    setShelfBusy,
    setShelfBusyMessage,
    setShelfEntries,
    setShelfError,
    setShelfNotice,
    setProgressChoice,
    setLocalCheckpointConflict,
    setSaveFailurePrompt,
    shelfBusyRef,
    shelfEntriesRef,
    persistShelfProgressRef,
    noteBusyRef,
    latestPreciseRequestRef,
    preciseRequestRef,
    progressChoiceResolverRef,
    localCheckpointResolverRef,
    scrubSessionRef,
    tocFollowSeekRef,
    sidebarNavigationMemoryRef,
    lastStablePositionRef,
    activeProgressLeaseRef,
    localCheckpointsRef,
    firstSampleFailureRecordedRef,
    progressWriterRef,
    closeForeground,
    closeImageOverlay,
    dispatchReaderSession,
    startRestore,
    ensureProgressRuntimeReady,
    retainUnsavedSample,
    recordLifecycleDiagnostic,
    persistShelfProgress,
    persistChapterCountCache,
    reimportAndroidMissing,
    showReaderNotice,
    runtime,
    isTauriEnv,
    toPersistedReaderAnchor,
    bookKeyOf,
    firstLinear,
    clamp,
    legacySavedProgress,
    savedProgressFromPortableLocator,
    savedProgressFromShelfEntry,
    savedProgressFromVersion,
    mergeProgressProjection,
    portableProgressVersions,
    sameCheckpointPatchValue,
    isSessionKeptAlive,
    isLeaseKeptAlive,
    drainKeptTabsForLeave,
  });

  const closeBookWarning = bookWarning.close;
  const handleBackToShelf = useCallback(() => {
    // 结构提示弹窗开着时，返回键先关它，避免返回过渡的快照带上弹窗。
    if (foregroundRef.current.kind === "modal" && foregroundRef.current.modal === "book-warning") {
      closeBookWarning();
      return;
    }
    if (confirmNoteDiscard()) void leaveReader(false, true);
  }, [closeBookWarning, confirmNoteDiscard, foregroundRef, leaveReader]);

  const {
    readerTabsRef,
    setTabPick,
    switchReaderTab,
    closeReaderTabById,
    openFromShelf,
    shelfReaderTabs,
    readerTabStrip,
    takePendingOpen,
  } = useReaderTabActions({
    confirmNoteDiscard,
    view,
    currentShelfId,
    libraryLoad,
    shelfEntries,
    readerTabsVisible,
    readerTabs,
    setReaderTabs,
    setTabSwitchOpening,
    shelfEntriesRef,
    shelfBusyRef,
    currentShelfIdRef,
    leaveReader,
    handleShelfOpen,
    warming,
    switchToKeptTab,
    prepareColdTabSwitch,
    closeInactiveKeptTab,
    closeActiveTabAndSwitch,
  });

  // 每次打开新书进入桌面阅读器时登记入 LRU 保活池；同步使用 useLayoutEffect 避免首次开书后一帧重挂。
  useLayoutEffect(() => {
    if (view !== "reader" || !readerTabsVisible || !currentShelfId || !book || !server) return;
    registerOpenedTab();
  }, [book, currentShelfId, readerTabsVisible, registerOpenedTab, server, view]);

  // 保持保活池与当前标签栏严格一致（关闭/替换/删书/切窄窗均立即回收孤立标签资源）。
  useEffect(() => {
    if (view !== "reader") {
      pruneKeptTabs(() => false);
      return;
    }
    if (!readerTabsVisible) {
      pruneKeptTabs((id) => id === currentShelfId);
      return;
    }
    const openIds = new Set(activeReaderTabs(readerTabs).tabs);
    pruneKeptTabs((id) => id === currentShelfId || openIds.has(id));
  }, [currentShelfId, pruneKeptTabs, readerTabs, readerTabsVisible, view]);

  useEffect(() => {
    if (!readerTabsVisible || view !== "reader") return;
    const onKeyDown = (event: KeyboardEvent): void => {
      if (isComposingKey(event) || !event.ctrlKey || event.altKey || event.metaKey) return;
      if (event.key === "Tab") {
        event.preventDefault();
        const next = cycleReaderTab(readerTabsRef.current, event.shiftKey ? -1 : 1);
        if (next && !hasDismissOverlay()) void switchReaderTab(next);
      } else if (event.key.toLowerCase() === "w" && !event.shiftKey) {
        const id = currentShelfIdRef.current;
        if (!id) return;
        event.preventDefault();
        if (!hasDismissOverlay()) closeReaderTabById(id);
      }
    };
    window.addEventListener("keydown", onKeyDown, true);
    return () => window.removeEventListener("keydown", onKeyDown, true);
  }, [closeReaderTabById, currentShelfIdRef, readerTabsRef, readerTabsVisible, switchReaderTab, view]);

  /**
   * 视图提交后清空整本书会话状态的主体（由 App.tsx 中的 [view] effect 在
   * dispatchReaderSession({ type: "leave" }) 之前调用，保持与 pending tab open 的严格顺序）。
   */
  const cleanupBookSessionRef = useRef<() => void>(() => {});
  cleanupBookSessionRef.current = () => {
    chapterCountJobRef.current?.cancel();
    chapterCountJobRef.current = null;
    sessionGenerationRef.current++;
    activeSessionRef.current = null;
    serverRef.current?.revokeAll();
    serverRef.current = null;
    if (bookRef.current) {
      disposeBook(bookRef.current);
      bookRef.current = null;
    }
    if (book) {
      disposeBook(book);
    }
    clearRestore();
    setBook(null);
    setServer(null);
    setCurrentShelfId(null);
    setBookKey("");
    chapterNav.resetNavigation();
    chapterCountsRef.current = createChapterCountCollection(
      sessionGenerationRef.current,
      [],
    );
    setChapterCountsState(chapterCountsRef.current);
    setCurrentShelfId(null);
    contentAxisRef.current = null;
    setContentAxis(null);
    scrubSessionRef.current += 1;
    tocFollowSeekRef.current = null;
    sidebarNavigationMemoryRef.current.tocFollow = undefined;
    resetProgressSession(scrubSessionRef.current);
    setReaderHistory(emptyReaderNavigationHistory());
    overlayHoverRef.current = false;
    closeForeground();
    setSearchNavigationBusy(false);
    latestPreciseRequestRef.current = null;
  };

  return {
    readerLoadFeedback,
    readerTabsVisible,
    readerTabs,
    setReaderTabs,
    tabSwitchOpening,
    setTabSwitchOpening,
    readerOpeningVisible,
    openingPanels,
    prepareAaPanel,
    prepareTocPanel,
    warming,
    readerOpeningTitle,
    readerOpeningCreator,
    bookWarning,
    bookWarningReport,
    refreshVisibleToc,
    persistChapterCountCache,
    keptTabs,
    recordBackgroundPageState,
    recordBackgroundDisplayReady,
    bindTabHandle,
    keptProgressLeases,
    handleShelfOpen,
    leaveReader,
    handleBackToShelf,
    readerTabsRef,
    setTabPick,
    closeReaderTabById,
    openFromShelf,
    shelfReaderTabs,
    readerTabStrip,
    takePendingOpen,
    cleanupBookSessionRef,
  };
}
