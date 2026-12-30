import { memo, useCallback, useEffect, useMemo, useRef, useState, type Dispatch, type MutableRefObject, type SetStateAction } from "react";
import { useDismissLayer } from "../../ui/useDismissLayer";
import { spineItemHref } from "../../core/book";
import type { BookReviewValue } from "../../core/bookReview/types";
import type { SearchResult } from "../../core/search";
import type { Book } from "../../core/types";
import { normalizeIllustrationLayout, type ReaderSettings } from "../../render/settings";
import type { RuntimeCapabilities } from "../../platform/runtimeCapabilities";
import { useReadingProgressSelector, type ReadingProgressStore } from "../reader-runtime/readingProgressStore";
import { noopBookmarkPages, type AppPhase } from "../reader-runtime/portableProgressHelpers";
import type { useReaderChromeRuntime } from "../reader-runtime/useReaderChromeRuntime";
import type { useReaderInteractionControls } from "../reader-runtime/useReaderInteractionControls";
import { BookEndReviewSlip } from "../book-review/BookEndReviewSlip";
import { BookReviewDialog } from "../book-review/BookReviewDialog";
import { ReviewShareOverlay } from "../book-review/ReviewShareOverlay";
import { MobileMoreSheet } from "./MobileMoreSheet";
import { BookOpenFailureView } from "../../ui/bookStructure";
import { WhisperFooter, type WhisperFooterChapterTick } from "../../ui/WhisperFooter";
import type { ChapterCountCollection } from "../../ui/chapterCounts";
import { isCjkBook } from "./footerProgressMetrics";
import { BatteryIndicator } from "../../ui/BatteryIndicator";
import { ReaderReturnControl } from "../../ui/ReaderReturnControl";
import { ReaderReadingSettings } from "../../ui/ReadingSettings";
import { LogPanel, type LogItem } from "../../ui/LogPanel";
import { BookmarkPagesPopover, WARM_BOOKMARK_PAGES_SCREEN } from "../../ui/BookmarkPagesPopover";
import { ReaderOpening } from "../../ui/ReaderOpening";
import { PanelPaintWarmup, type PanelWarmStage } from "../../ui/panelPaintWarmup";
import { dialogCloseMs, menuCloseMs, pageCloseMs, popoverCloseMs, pushCloseMs, useExitPresence, useExitValue } from "../../ui/menuMotion";
import { useRegisterReaderSnapshotBlocker } from "./ReaderStageShell";
import { shelfSpaceStorage } from "../../ui/shelfSpaces";
import type { ContentAxis } from "../../ui/readerProgressAxis";
import type { ReaderHandle } from "../../ui/ReaderView";
import type { SidebarSide } from "../../ui/SidebarDrawer";
import type { ReaderPanelId } from "../../ui/readerForeground";
import type { BookContentPermissionControls } from "../../ui/useBookContentPermissions";
import type { useReaderSettings } from "../../ui/useReaderSettings";
import type { useBookOpen } from "../../ui/useBookOpen";
import type { ReaderLoadFeedback } from "../../ui/loadingFeedback";
import { useUiText } from "../../ui/localization/UiLanguageProvider";
import { ByokAiReaderLayer } from "../byok-ai/ByokAiReaderLayer";
import { TtsPlayerLayer } from "../tts/TtsPlayerLayer";
import { resolveCitationSearchResult } from "../byok-ai/bookContext";
import type { BookQaCitation } from "../byok-ai/client";
import { totalReadingSecondsForBook, type ReadingLogData } from "../../ui/readingLetter/readingLogStore";
import { shelfThumbnailProvider, type ShelfEntry } from "../../ui/shelf";
import type { SearchNavigationOutcome } from "../../ui/useReaderNavigation";

type PlatformPrefs = ReturnType<typeof useReaderChromeRuntime>["platformPrefs"];
type FooterControls = ReturnType<typeof useReaderInteractionControls>["footerControls"];
type ReaderSettingsActions = ReturnType<typeof useReaderSettings>["settingsActions"];
type BookmarkPagesProps = Parameters<typeof BookmarkPagesPopover>[0];
type BookmarkPagesScreen = BookmarkPagesProps["screen"];

export interface ReaderFooterAndPanelsHostProps {
  readonly runtime: RuntimeCapabilities;
  readonly view: "shelf" | "reader";
  readonly ready: boolean;
  readonly phase: AppPhase;
  readonly setPhase: Dispatch<SetStateAction<AppPhase>>;
  readonly setView: Dispatch<SetStateAction<"shelf" | "reader">>;
  readonly setShelfError: Dispatch<SetStateAction<string | null>>;
  readonly hasExternalOpenFailure: boolean;
  readonly onDismissExternalOpenFailure: () => void;
  readonly book: Book | null;
  readonly currentShelfId: string | null;
  readonly spineIndex: number;
  readonly spineLinear: readonly boolean[];
  readonly chapterBaseLabel: string;
  readonly baselineProgressPct: number;
  readonly contentAxis: ContentAxis | null;
  readonly chapterCounts?: ChapterCountCollection | null;
  readonly chapterTicks: WhisperFooterChapterTick[];
  readonly progressStore: ReadingProgressStore;
  readonly settings: ReaderSettings;
  readonly settingsActions: ReaderSettingsActions;
  readonly readerRef: MutableRefObject<ReaderHandle | null>;
  readonly onTocNavigate: (href: string) => boolean;
  readonly onSearchNavigate: (result: SearchResult) => SearchNavigationOutcome;
  readonly onCommitSeek: (ratio: number) => void;
  readonly onScrubPreviewChange: (ratio: number | null) => void;
  readonly mobileChrome: boolean;
  readonly phoneChrome: boolean;
  readonly readerToolsVisible: boolean;
  readonly readerZenMode: boolean;
  readonly onReaderZenModeChange: (zen: boolean) => void;
  readonly isFullscreen: boolean;
  readonly isSidebarOpen: boolean;
  readonly onToggleSidebar: (side?: SidebarSide) => void;
  /** Visible pinned sidebar: which edge it occupies and its committed width. */
  readonly dockedSidebarSide: SidebarSide | null;
  readonly dockedSidebarWidth: number;
  readonly searchOpen: boolean;
  readonly menuOpen: boolean;
  readonly mobileMoreOpen: boolean;
  readonly setMobileMoreOpen: Dispatch<SetStateAction<boolean>>;
  readonly footerControls: FooterControls;
  readonly platformPrefs: PlatformPrefs;
  readonly readingSettingsOpen: boolean;
  readonly bookContentPermissions: BookContentPermissionControls;
  readonly setTxtEncodingRevision: Dispatch<SetStateAction<number>>;
  readonly onShelfOpen: ReturnType<typeof useBookOpen>["handleShelfOpen"];
  readonly showReaderNotice: (text: string, kind?: "ok" | "warn" | "error") => void;
  readonly openPanel: (panel: ReaderPanelId) => void;
  readonly closePanel: (panel: ReaderPanelId) => void;
  readonly logOpen: boolean;
  readonly logItems: LogItem[];
  readonly diagText: string | null;
  readonly setDiagText: Dispatch<SetStateAction<string | null>>;
  readonly onRefreshLogDiagnostics: () => void;
  readonly warming: (id: PanelWarmStage) => boolean;
  readonly activeBookmarkPagesScreen: BookmarkPagesScreen | null;
  readonly onRemoveBookmarks: (ids: string[], options?: { animate?: boolean }) => void;
  readonly onAddBookmark: (lane?: 0 | 1) => boolean;
  readonly onHintBookmarks: BookmarkPagesProps["onHint"];
  readonly onCloseBookmarkPages: () => void;
  /** BYOK AI 助手入口；仅在完整配置后由 App 提供。 */
  readonly onOpenByokAi?: () => void;
  readonly byokAiOpen?: boolean;
  readonly ttsOpen?: boolean;
  readonly onOpenTts?: () => void;
  readonly onCloseTts?: () => void;
  readonly bookKey?: string;
  readonly readerDisplayReady?: boolean;
  readonly onAdvanceChapterForTts?: (nextSpineIndex: number) => void;
  readonly foregroundOpen?: boolean;
  readonly byokBookHash?: string;
  readonly currentShelfEntry?: ShelfEntry | null;
  readonly onWriteBookReview?: (id: string, review: BookReviewValue | null) => Promise<void>;
  readonly readingLog?: ReadingLogData;
  readonly readerOpeningVisible: boolean;
  readonly readerOpeningTitle: string;
  readonly readerOpeningCreator: string | undefined;
  readonly readerLoadFeedback: ReaderLoadFeedback | null;
}

const openingCloseMs = (): number => 16 + pageCloseMs();
const MOBILE_TOOLS_EXIT_MS = 140;
const mobileToolsCloseMs = (): number => {
  if (typeof window === "undefined" || typeof window.getComputedStyle !== "function") return MOBILE_TOOLS_EXIT_MS;
  const raw = window.getComputedStyle(document.documentElement).getPropertyValue("--motion-fast").trim();
  if (!/^\d+(?:\.\d+)?m?s$/.test(raw)) return MOBILE_TOOLS_EXIT_MS;
  return parseFloat(raw) * (raw.endsWith("ms") ? 1 : 1000);
};

export const ReaderFooterAndPanelsHost = memo(function ReaderFooterAndPanelsHost({
  runtime,
  view,
  ready,
  phase,
  setPhase,
  setView,
  setShelfError,
  hasExternalOpenFailure,
  onDismissExternalOpenFailure,
  book,
  currentShelfId,
  spineIndex,
  spineLinear,
  chapterBaseLabel,
  baselineProgressPct,
  contentAxis,
  chapterCounts,
  chapterTicks,
  progressStore,
  settings,
  settingsActions,
  readerRef,
  onTocNavigate,
  onSearchNavigate,
  onCommitSeek,
  onScrubPreviewChange,
  mobileChrome,
  phoneChrome,
  readerToolsVisible,
  readerZenMode,
  onReaderZenModeChange,
  isFullscreen,
  isSidebarOpen,
  onToggleSidebar,
  dockedSidebarSide,
  dockedSidebarWidth,
  searchOpen,
  menuOpen,
  mobileMoreOpen,
  setMobileMoreOpen,
  footerControls,
  platformPrefs,
  readingSettingsOpen,
  bookContentPermissions,
  setTxtEncodingRevision,
  onShelfOpen,
  showReaderNotice,
  openPanel,
  closePanel,
  logOpen,
  logItems,
  diagText,
  setDiagText,
  onRefreshLogDiagnostics,
  warming,
  activeBookmarkPagesScreen,
  onRemoveBookmarks,
  onAddBookmark,
  onHintBookmarks,
  onCloseBookmarkPages,
  onOpenByokAi,
  byokAiOpen = false,
  ttsOpen = false,
  onOpenTts,
  onCloseTts,
  bookKey = "",
  readerDisplayReady = false,
  onAdvanceChapterForTts,
  foregroundOpen = false,
  byokBookHash,
  currentShelfEntry,
  onWriteBookReview,
  readingLog,
  readerOpeningVisible,
  readerOpeningTitle,
  readerOpeningCreator,
  readerLoadFeedback,
}: ReaderFooterAndPanelsHostProps) {
  const { t } = useUiText();

  const moreSheetPresence = useExitPresence(mobileChrome && view === "reader" && ready && mobileMoreOpen);
  const logPresence = useExitPresence(logOpen, dialogCloseMs);
  const bookmarkPagesPresence = useExitValue(activeBookmarkPagesScreen, popoverCloseMs);
  const readingSettingsPresence = useExitPresence(
    view === "reader" && readingSettingsOpen,
    phoneChrome ? pushCloseMs : menuCloseMs,
  );
  const byokAiPresence = useExitPresence(view === "reader" && ready && byokAiOpen, menuCloseMs);
  const ttsPresence = useExitPresence(view === "reader" && ready && ttsOpen, popoverCloseMs);
  const openingPresence = useExitPresence(readerOpeningVisible, openingCloseMs);
  const mobileToolsPresence = useExitPresence(
    mobileChrome && view === "reader" && ready && readerToolsVisible,
    mobileToolsCloseMs,
  );

  const [dismissedBookEndIds, setDismissedBookEndIds] = useState<ReadonlySet<string>>(() => new Set());
  const [reviewDialogOpen, setReviewDialogOpen] = useState(false);
  const [reviewShareDraft, setReviewShareDraft] = useState<BookReviewValue | null>(null);

  useEffect(() => {
    setReviewDialogOpen(false);
    setReviewShareDraft(null);
  }, [currentShelfId, view]);

  const atChapterEnd = useReadingProgressSelector(
    progressStore,
    (snap) => snap.chapterState.status === "ready" && snap.chapterState.atEnd === true && !snap.chapterState.transient,
    false,
  );
  const lastLinearSpineIndex = useMemo(() => {
    for (let i = spineLinear.length - 1; i >= 0; i -= 1) {
      if (spineLinear[i]) return i;
    }
    return spineLinear.length - 1;
  }, [spineLinear]);
  const atBookEnd = atChapterEnd && lastLinearSpineIndex >= 0 && spineIndex >= lastLinearSpineIndex;

  const bookEndSlipVisible = Boolean(
    view === "reader"
    && ready
    && atBookEnd
    && currentShelfEntry
    && onWriteBookReview
    && !currentShelfEntry.review
    && !dismissedBookEndIds.has(currentShelfEntry.id)
    && !foregroundOpen
    && !mobileMoreOpen
    && !byokAiOpen
    && !ttsOpen
    && !reviewDialogOpen
    && !reviewShareDraft
    && !activeBookmarkPagesScreen,
  );

  const returnControlShown = Boolean(
    view === "reader"
    && ready
    && footerControls.returnControlVisible
    && !(mobileChrome && readerToolsVisible)
    && !(ttsOpen && !mobileChrome)
    && (footerControls.historyBackPlace !== null || footerControls.historyForwardPlace !== null),
  );
  const footerSnapshotBlocked =
    moreSheetPresence.present ||
    logPresence.present ||
    Boolean(bookmarkPagesPresence.value) ||
    readingSettingsPresence.present ||
    byokAiPresence.present ||
    ttsPresence.present ||
    openingPresence.present ||
    returnControlShown ||
    bookEndSlipVisible ||
    (view === "reader" && reviewDialogOpen && Boolean(currentShelfEntry && onWriteBookReview)) ||
    (view === "reader" && Boolean(reviewShareDraft && currentShelfEntry)) ||
    (phase.phase === "error" && Boolean(phase.failure?.format)) ||
    mobileToolsPresence.present;
  useRegisterReaderSnapshotBlocker(footerSnapshotBlocked);

  const dismissBookEndSlip = useCallback(() => {
    if (!currentShelfEntry) return;
    setDismissedBookEndIds((prev) => {
      if (prev.has(currentShelfEntry.id)) return prev;
      const next = new Set(prev);
      next.add(currentShelfEntry.id);
      return next;
    });
  }, [currentShelfEntry]);

  const handleQuickRateBookEnd = useCallback((score: number) => {
    if (!currentShelfEntry || !onWriteBookReview) return;
    dismissBookEndSlip();
    void onWriteBookReview(currentShelfEntry.id, {
      rating: score,
      comment: "",
      updatedAtMs: Date.now(),
    }).then(
      () => showReaderNotice(t("bookReview.saved"), "ok"),
      (error: unknown) => showReaderNotice(
        t("bookReview.saveFailed", { error: error instanceof Error ? error.message : String(error) }),
        "error",
      ),
    );
  }, [currentShelfEntry, dismissBookEndSlip, onWriteBookReview, showReaderNotice, t]);

  const handleOpenBookEndReview = useCallback(() => {
    dismissBookEndSlip();
    setReviewDialogOpen(true);
  }, [dismissBookEndSlip]);

  const handleSaveReaderReview = useCallback(async (nextReview: BookReviewValue | null) => {
    if (!currentShelfEntry || !onWriteBookReview) return;
    await onWriteBookReview(currentShelfEntry.id, nextReview);
    showReaderNotice(t(nextReview ? "bookReview.saved" : "bookReview.cleared"), "ok");
  }, [currentShelfEntry, onWriteBookReview, showReaderNotice, t]);

  const handleCloseFailureView = useCallback(() => {
    // 外部打开失败时，错误页替代“没能打开这本书”对话框；返回时一并放行队列。
    if (hasExternalOpenFailure) onDismissExternalOpenFailure();
    setPhase({ phase: "idle" });
    setView("shelf");
    setShelfError(null);
  }, [hasExternalOpenFailure, onDismissExternalOpenFailure, setPhase, setShelfError, setView]);

  const handleSeekPage = useCallback((targetPage: number) => {
    readerRef.current?.setPage(targetPage);
  }, [readerRef]);

  const handleSeekChapter = useCallback((targetSpineIndex: number) => {
    if (book && targetSpineIndex >= 0 && targetSpineIndex < book.spine.length) {
      const href = spineItemHref(book, targetSpineIndex);
      if (href) onTocNavigate(href);
    }
  }, [book, onTocNavigate]);

  const handleFooterToggleSidebar = useCallback(() => {
    onToggleSidebar("left");
  }, [onToggleSidebar]);
  useDismissLayer(phase.phase === "error" && Boolean(phase.failure?.format), handleCloseFailureView);

  const handleCloseMoreSheet = useCallback(() => {
    setMobileMoreOpen(false);
  }, [setMobileMoreOpen]);

  const handleOpenReadingSettingsFromMore = useCallback(() => {
    // 先收起“更多”，阅读设置关闭后直接回到正文。
    setMobileMoreOpen(false);
    openPanel("reading");
  }, [openPanel, setMobileMoreOpen]);

  const handleCloseReadingSettings = useCallback(() => closePanel("reading"), [closePanel]);
  const handleCloseByokAi = useCallback(() => closePanel("ai"), [closePanel]);
  const latestBookRef = useRef(book);
  latestBookRef.current = book;
  const aiJumpSeqRef = useRef(0);
  const handleJumpToAiCitation = useCallback((citation: BookQaCitation) => {
    const activeBook = latestBookRef.current;
    if (!activeBook) return;
    const jumpSeq = ++aiJumpSeqRef.current;
    void resolveCitationSearchResult(activeBook, citation).then((target) => {
      if (aiJumpSeqRef.current !== jumpSeq || latestBookRef.current !== activeBook) return;
      if (target) {
        const outcome = onSearchNavigate(target);
        if (outcome.status !== "failed") return;
      }
      closePanel("ai");
      const href = spineItemHref(activeBook, citation.spineIndex);
      if (href) onTocNavigate(href);
    });
  }, [closePanel, onSearchNavigate, onTocNavigate]);

  const handleTextEncodingChange = useCallback((encoding: string) => {
    if (!currentShelfId) return;
    try {
      shelfSpaceStorage.setItem(`epub-reader:txt-encoding:${currentShelfId}`, encoding);
      setTxtEncodingRevision((n) => n + 1);
      closePanel("reading");
      void onShelfOpen(currentShelfId, undefined, undefined, undefined, encoding);
    } catch (error) {
      showReaderNotice(String(error), "warn");
    }
  }, [closePanel, currentShelfId, onShelfOpen, setTxtEncodingRevision, showReaderNotice]);

  const handleCloseLog = useCallback(() => {
    closePanel("log");
    setDiagText(null);
  }, [closePanel, setDiagText]);

  useEffect(() => {
    if (logOpen) onRefreshLogDiagnostics();
  }, [logOpen, onRefreshLogDiagnostics]);

  const handleRemoveBookmarkPages = useCallback(
    (ids: string[]) => onRemoveBookmarks(ids, { animate: true }),
    [onRemoveBookmarks],
  );

  const handleAddBookmarkPage = useCallback(
    (lane: 0 | 1) => {
      onAddBookmark(lane);
    },
    [onAddBookmark],
  );

  const handleIslandReturnBack = useCallback(() => {
    footerControls.goHistoryBack({ suppressPrompt: true });
  }, [footerControls]);
  const handleIslandReturnForward = useCallback(() => {
    footerControls.goHistoryForward({ suppressPrompt: true });
  }, [footerControls]);
  const handleFloatingReturnBack = useCallback(() => {
    footerControls.goHistoryBack();
  }, [footerControls]);
  const handleFloatingReturnForward = useCallback(() => {
    footerControls.goHistoryForward();
  }, [footerControls]);

  const densityLayoutInput = useMemo(() => (
    book
      ? {
          bookKey: currentShelfId ?? book.metadata.title ?? "",
          fontSize: settings.fontSizePx,
          lineHeight: settings.lineHeight ?? 1.7,
          margin: Math.round(((settings.pageMarginsPx?.left ?? 24) + (settings.pageMarginsPx?.right ?? 24)) / 2) + Math.round(settings.gapPx / 2),
          fontFamily: settings.customFontName ?? settings.fontFamily ?? "",
          writingMode: settings.forceHorizontal ? "horizontal" : "book",
          cjk: isCjkBook(book.metadata.language, book.metadata.title),
          isComic: Boolean(book.comicPages),
          isPdf: book.sourceFormat === "pdf",
        }
      : null
  ), [
    book,
    currentShelfId,
    settings.fontSizePx,
    settings.lineHeight,
    settings.pageMarginsPx?.left,
    settings.pageMarginsPx?.right,
    settings.gapPx,
    settings.customFontName,
    settings.fontFamily,
    settings.forceHorizontal,
  ]);

  return (
    <>
      {phase.phase === "error" && phase.failure?.format && (
        <BookOpenFailureView
          title={phase.failure.title || t("appUi.cannotOpen")}
          code={phase.failure.format.code}
          detail={phase.failure.format.detail}
          onBack={handleCloseFailureView}
        />
      )}
      {view === "reader" && ready && book && (
        <WhisperFooter
          progressStore={progressStore}
          currentPage={0}
          pageCount={1}
          leafRange={null}
          readingMode={settings.readingMode === "scroll" ? "scroll" : "paginated"}
          scrollProgress={0}
          chapterTitle={chapterBaseLabel || book.metadata.title}
          experimental={book.sourceFormat === "pdf"}
          chapterIndex={spineIndex}
          totalChapters={book.spine.length}
          linearSpine={spineLinear}
          chapterNamed={chapterBaseLabel !== ""}
          rtl={footerControls.pageProgression === "rtl"}
          bookProgressPct={baselineProgressPct}
          onSeekPage={handleSeekPage}
          onSeekChapter={handleSeekChapter}
          onSeekRatio={onCommitSeek}
          chapterTicks={chapterTicks}
          chapterCounts={chapterCounts}
          densityLayoutInput={densityLayoutInput}
          zenMode={view === "reader" && !mobileChrome && (readerZenMode || isFullscreen)}
          contentAxis={contentAxis}
          onCommitSeek={onCommitSeek}
          onPreviewChange={onScrubPreviewChange}
          mobile={mobileChrome}
          toolsVisible={readerToolsVisible}
          onToggleSidebar={handleFooterToggleSidebar}
          sidebarOpen={isSidebarOpen}
          onOpenSearch={!book.fixedLayout ? footerControls.toggleSearchPanel : undefined}
          searchOpen={searchOpen}
          onToggleAppearance={footerControls.toggleAppearancePanel}
          appearanceOpen={menuOpen}
          onOpenMore={footerControls.handleOpenMobileMore}
          moreOpen={mobileMoreOpen}
          statusAccessory={
            // 唯一电量订阅：工具栏仅用 CSS 隐藏仍挂载，必须传实际可见态以释放 receiver。
            <BatteryIndicator enabled={platformPrefs.batteryIndicatorEnabled && (!mobileChrome || readerToolsVisible)} />
          }
          returnBackLabel={footerControls.historyBackPlace}
          onReturnBack={footerControls.historyBackPlace !== null ? handleIslandReturnBack : undefined}
          returnForwardLabel={footerControls.historyForwardPlace}
          onReturnForward={footerControls.historyForwardPlace !== null ? handleIslandReturnForward : undefined}
          ttsActive={Boolean(ttsOpen)}
        />
      )}
      {view === "reader" && ready && footerControls.returnControlVisible && !(mobileChrome && readerToolsVisible) && !(ttsOpen && !mobileChrome) && (
        <ReaderReturnControl
          back={footerControls.historyBackPlace}
          forward={footerControls.historyForwardPlace}
          onBack={handleFloatingReturnBack}
          onForward={handleFloatingReturnForward}
          onDismiss={footerControls.dismissReturnPrompt}
          onInteractionChange={footerControls.setReturnControlInteracting}
          aboveSearchNav={footerControls.searchNavVisible}
          placement={mobileChrome ? "phone" : "desktop"}
          dockedSide={mobileChrome ? null : dockedSidebarSide}
          dockedWidth={dockedSidebarWidth}
          raised={mobileChrome && readerToolsVisible}
        />
      )}
      {(moreSheetPresence.present || warming("more")) && (
        <PanelPaintWarmup active={!moreSheetPresence.present}>
          <MobileMoreSheet
            closing={moreSheetPresence.closing}
            onClose={handleCloseMoreSheet}
            supportsKeepScreenOn={runtime.supportsReaderKeepScreenOn}
            keepScreenOn={platformPrefs.keepScreenOnWhileReading}
            onKeepScreenOnChange={platformPrefs.changeKeepScreenOnWhileReading}
            supportsSystemStatusBar={runtime.supportsReaderSystemStatusBar}
            hideSystemStatusBar={platformPrefs.hideReaderSystemStatusBar}
            onHideSystemStatusBarChange={platformPrefs.changeHideReaderSystemStatusBar}
            onOpenReadingSettings={handleOpenReadingSettingsFromMore}
            onOpenTts={onOpenTts ? () => { setMobileMoreOpen(false); onOpenTts(); } : undefined}
            onOpenByokAi={onOpenByokAi ? () => { setMobileMoreOpen(false); onOpenByokAi(); } : undefined}
          />
        </PanelPaintWarmup>
      )}
      {view === "reader" && (
        <PanelPaintWarmup active={warming("reading") && !readingSettingsOpen}>
          <ReaderReadingSettings
            bookContentPermissions={bookContentPermissions}
            textEncoding={book?.sourceFormat === "txt" ? book.textEncoding || "auto" : undefined}
            onTextEncodingChange={handleTextEncodingChange}
            open={readingSettingsOpen || warming("reading")}
            presentation={phoneChrome ? "page" : "dialog"}
            onClose={handleCloseReadingSettings}
            tapRegions={footerControls.readerTapRegions}
            onTapRegionsChange={platformPrefs.changeTapRegionPreferences}
            tapRegionsScrollMode={settings.readingMode === "scroll"}
            keepScreenOnWhileReading={runtime.supportsReaderKeepScreenOn ? platformPrefs.keepScreenOnWhileReading : undefined}
            onKeepScreenOnWhileReadingChange={platformPrefs.changeKeepScreenOnWhileReading}
            volumeKeyTurn={runtime.supportsVolumeKeyTurn ? platformPrefs.volumeKeyTurn : undefined}
            onVolumeKeyTurnChange={platformPrefs.changeVolumeKeyTurn}
            volumeKeyReverse={runtime.supportsVolumeKeyTurn ? platformPrefs.volumeKeyReverse : undefined}
            onVolumeKeyReverseChange={platformPrefs.changeVolumeKeyReverse}
            hideReaderSystemStatusBar={runtime.supportsReaderSystemStatusBar ? platformPrefs.hideReaderSystemStatusBar : undefined}
            onHideReaderSystemStatusBarChange={platformPrefs.changeHideReaderSystemStatusBar}
            batteryIndicatorEnabled={runtime.platform === "android" ? platformPrefs.batteryIndicatorEnabled : undefined}
            onBatteryIndicatorChange={runtime.platform === "android" ? platformPrefs.changeBatteryIndicatorEnabled : undefined}
            returnPromptAutoHide={platformPrefs.returnPromptAutoHide}
            onReturnPromptAutoHideChange={platformPrefs.changeReturnPromptAutoHide}
            titlebarAutoHide={mobileChrome ? undefined : readerZenMode}
            onTitlebarAutoHideChange={onReaderZenModeChange}
            preloadNextChapter={settings.preloadNextChapter === true}
            preloadNextChapterDisabled={book?.fixedLayout === true}
            onPreloadNextChapterChange={settingsActions.setPreloadNextChapter}
            seamlessChapterTurn={settings.seamlessChapterTurn === true}
            onSeamlessChapterTurnChange={settingsActions.setSeamlessChapterTurn}
            readingMode={settings.readingMode === "scroll" ? "scroll" : "paginated"}
            illustrationLayout={normalizeIllustrationLayout(settings.illustrationLayout)}
            onIllustrationLayoutChange={settingsActions.setIllustrationLayout}
          />
        </PanelPaintWarmup>
      )}
      {logPresence.present && (
        <LogPanel
          items={logItems}
          diagText={diagText}
          closing={logPresence.closing}
          onRefresh={onRefreshLogDiagnostics}
          onClose={handleCloseLog}
        />
      )}
      {view === "reader" && warming("bookmark-pages") && (
        <PanelPaintWarmup active>
          <BookmarkPagesPopover
            warm
            screen={WARM_BOOKMARK_PAGES_SCREEN}
            onRemove={noopBookmarkPages}
            onAdd={noopBookmarkPages}
            onHint={noopBookmarkPages}
            onClose={noopBookmarkPages}
          />
        </PanelPaintWarmup>
      )}
      {bookmarkPagesPresence.value && (
        <BookmarkPagesPopover
          screen={bookmarkPagesPresence.value}
          closing={bookmarkPagesPresence.closing}
          onRemove={handleRemoveBookmarkPages}
          onAdd={handleAddBookmarkPage}
          onHint={onHintBookmarks}
          onClose={onCloseBookmarkPages}
        />
      )}
      {view === "reader" && ready && book && (
        <ByokAiReaderLayer
          book={book}
          bookHash={byokBookHash ?? currentShelfId ?? ""}
          spineIndex={spineIndex}
          drawerOpen={byokAiOpen}
          onCloseDrawer={handleCloseByokAi}
          hasActiveSurface={foregroundOpen || mobileMoreOpen || Boolean(activeBookmarkPagesScreen) || reviewDialogOpen || Boolean(reviewShareDraft)}
          onJumpToCitation={handleJumpToAiCitation}
        />
      )}
      {view === "reader" && ready && book && !book.fixedLayout && onCloseTts && onAdvanceChapterForTts && (
        <TtsPlayerLayer
          open={ttsOpen}
          onClose={onCloseTts}
          book={book}
          bookKey={bookKey || currentShelfId || ""}
          chapterTitle={chapterBaseLabel}
          spineIndex={spineIndex}
          readerDisplayReady={readerDisplayReady}
          readerRef={readerRef}
          onAdvanceChapter={onAdvanceChapterForTts}
          mobileChrome={mobileChrome}
          raised={mobileChrome && readerToolsVisible}
          aboveSearchNav={footerControls.searchNavVisible}
          dockedSide={mobileChrome ? null : dockedSidebarSide}
          dockedWidth={dockedSidebarWidth}
          progressStore={progressStore}
        />
      )}
      <BookEndReviewSlip
        visible={bookEndSlipVisible}
        onQuickRate={handleQuickRateBookEnd}
        onOpenFull={handleOpenBookEndReview}
        onDismiss={dismissBookEndSlip}
      />
      {view === "reader" && reviewDialogOpen && currentShelfEntry && onWriteBookReview && (
        <BookReviewDialog
          open
          entry={currentShelfEntry}
          onSave={handleSaveReaderReview}
          onShareCard={(draft) => {
            setReviewDialogOpen(false);
            setReviewShareDraft(draft);
          }}
          onClose={() => setReviewDialogOpen(false)}
        />
      )}
      {view === "reader" && reviewShareDraft && currentShelfEntry && (
        <ReviewShareOverlay
          entry={currentShelfEntry}
          review={reviewShareDraft}
          provider={shelfThumbnailProvider}
          readingSeconds={readingLog ? totalReadingSecondsForBook(readingLog, currentShelfEntry) : undefined}
          onNotice={(text, kind) => showReaderNotice(text, kind)}
          onClose={() => setReviewShareDraft(null)}
        />
      )}
      <ReaderOpening
        visible={readerOpeningVisible}
        title={readerOpeningTitle}
        creator={readerOpeningCreator}
        stage={phase.phase === "loading" ? t("notice.open.opening") : readerLoadFeedback?.text ?? t("notice.loading.position")}
      />
    </>
  );
});
