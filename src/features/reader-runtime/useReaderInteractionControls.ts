import { useCallback, useEffect, useMemo, useRef, type Dispatch, type MutableRefObject, type SetStateAction } from "react";
import { linearChapterNumber } from "../../core/book";
import type { Book } from "../../core/types";
import type { ImageViewRequest } from "../../render/imageActivation";
import { effectivePageProgression, type ReaderSettings } from "../../render/settings";
import type { RuntimeCapabilities } from "../../platform/runtimeCapabilities";
import { useReaderCursorIdle } from "../../ui/readerCursorIdle";
import { useReaderShortcuts } from "../../ui/useReaderShortcuts";
import type { ReaderHandle } from "../../ui/ReaderView";
import type { ReaderNavigationHistory, ReaderNavigationPosition } from "../../ui/readerNavigationHistory";
import type { MenuSubview, ReaderForeground, ReaderPanelId } from "../../ui/readerForeground";
import type { SidebarSide } from "../../ui/SidebarDrawer";
import type { SaveFailurePrompt } from "../../ui/saveFailureExit";
import type { ShelfNotice } from "../../ui/useShelfLibrary";
import type { useReaderPlatformPreferences } from "../../ui/useReaderPlatformPreferences";
import type { useUiText } from "../../ui/localization/UiLanguageProvider";
import type { PortableProgressChoiceCandidate } from "./portableProgressHelpers";
import type { ImportFolderTarget } from "../../ui/useBookImport";
import { useReaderFloatingNavigation, type SearchActivity } from "./useReaderFloatingNavigation";

type UiTextFn = ReturnType<typeof useUiText>["t"];
type PlatformPreferences = ReturnType<typeof useReaderPlatformPreferences>;

export interface UseReaderInteractionControlsOptions {
  readonly runtime: RuntimeCapabilities;
  readonly view: "shelf" | "reader";
  readonly viewRef: MutableRefObject<"shelf" | "reader">;
  readonly ready: boolean;
  readonly book: Book | null;
  readonly currentShelfId: string | null;
  readonly spineIndex: number;
  readonly spineLinear: readonly boolean[];
  readonly tocSpineLabels: readonly string[];
  readonly settings: ReaderSettings;
  readonly tapRegions: PlatformPreferences["tapRegions"];
  readonly mobileChrome: boolean;
  readonly readerToolsVisible: boolean;
  readonly setReaderToolsVisible: Dispatch<SetStateAction<boolean>>;
  readonly setMobileMoreOpen: Dispatch<SetStateAction<boolean>>;
  readonly foreground: ReaderForeground;
  readonly foregroundRef: MutableRefObject<ReaderForeground>;
  readonly menuOpen: boolean;
  readonly mobileMoreOpen: boolean;
  readonly searchOpen: boolean;
  readonly readingSettingsOpen: boolean;
  readonly isSidebarOpen: boolean;
  /** The open contents sidebar is pinned into the layout, not covering the page. */
  readonly dockedSidebarVisible: boolean;
  readonly imageRequest: ImageViewRequest | null;
  readonly imageRequestRef: MutableRefObject<ImageViewRequest | null>;
  readonly saveFailurePrompt: SaveFailurePrompt | null;
  readonly progressChoice: { title: string; candidates: readonly PortableProgressChoiceCandidate[] } | null;
  readonly isFullscreen: boolean;
  readonly fullscreenBusy: boolean;
  readonly readerHistory: ReaderNavigationHistory;
  readonly readerDisplayReady: boolean;
  readonly readerDisplayReadyRef: Readonly<MutableRefObject<boolean>>;
  readonly navigationPendingRef: Readonly<MutableRefObject<boolean>>;
  readonly returnPromptShown: boolean;
  readonly setReturnPromptShown: (shown: boolean) => void;
  readonly returnPromptAutoHide: boolean;
  readonly searchBar: SearchActivity;
  readonly otherOverlayOpen: boolean;
  readonly volumeKeyTurn: boolean;
  readonly volumeKeyReverse: boolean;
  readonly volumeKeyGate: PlatformPreferences["volumeKeyGate"];
  readonly setShelfNotice: Dispatch<SetStateAction<ShelfNotice | null>>;
  readonly showReaderNotice: (text: string, kind?: "ok" | "warn" | "error") => void;
  readonly readerRef: MutableRefObject<ReaderHandle | null>;
  readonly overlayHoverRef: MutableRefObject<boolean>;
  readonly openPanel: (panel: ReaderPanelId) => void;
  readonly closePanel: (panel: ReaderPanelId) => void;
  readonly closeForeground: () => void;
  readonly showMenuSubview: (view: MenuSubview) => void;
  readonly handlePresentationChange: (patch: Partial<Pick<ReaderSettings, "columnsPerView" | "readingMode">>) => void;
  readonly handleChooseBooks: (target?: ImportFolderTarget | null) => Promise<void>;
  readonly handleHistoryBack: (options?: { readonly suppressPrompt?: boolean }) => void;
  readonly handleHistoryForward: (options?: { readonly suppressPrompt?: boolean }) => void;
  readonly handleBookmarkButton: () => void;
  readonly undoBookmarkRemoval: () => boolean;
  readonly handleToggleBookmarks: () => void;
  readonly handleToggleSidebar: (side?: SidebarSide) => void;
  readonly toggleFullscreen: () => Promise<void>;
  readonly handleTocNavigate: (href: string) => boolean;
  readonly t: UiTextFn;
}

export function useReaderInteractionControls({
  runtime,
  view,
  viewRef,
  ready,
  book,
  currentShelfId,
  spineIndex,
  spineLinear,
  tocSpineLabels,
  settings,
  tapRegions,
  mobileChrome,
  readerToolsVisible,
  setReaderToolsVisible,
  setMobileMoreOpen,
  foreground,
  foregroundRef,
  menuOpen,
  mobileMoreOpen,
  searchOpen,
  readingSettingsOpen,
  isSidebarOpen,
  dockedSidebarVisible,
  imageRequest,
  imageRequestRef,
  saveFailurePrompt,
  progressChoice,
  isFullscreen,
  fullscreenBusy,
  readerHistory,
  readerDisplayReady,
  readerDisplayReadyRef,
  navigationPendingRef,
  returnPromptShown,
  setReturnPromptShown,
  returnPromptAutoHide,
  searchBar,
  otherOverlayOpen,
  volumeKeyTurn,
  volumeKeyReverse,
  volumeKeyGate,
  setShelfNotice,
  showReaderNotice,
  readerRef,
  overlayHoverRef,
  openPanel,
  closePanel,
  closeForeground,
  showMenuSubview,
  handlePresentationChange,
  handleChooseBooks,
  handleHistoryBack,
  handleHistoryForward,
  handleBookmarkButton,
  undoBookmarkRemoval,
  handleToggleBookmarks,
  handleToggleSidebar,
  toggleFullscreen,
  handleTocNavigate,
  t,
}: UseReaderInteractionControlsOptions) {
  // In-reader settings preview the open book's direction; the shelf copy stays left to right.
  const pageProgression = book ? effectivePageProgression(book.pageProgression, settings, book.fixedLayout) : "ltr";
  const readerTapRegions = useMemo(() => ({ ...tapRegions, progression: pageProgression }), [tapRegions, pageProgression]);

  // PC 阅读：鼠标静止后隐藏指针；书架、面板/浮层与弹窗期间始终显示。
  useReaderCursorIdle(
    view === "reader" && !mobileChrome && foreground.kind === "none" &&
    !saveFailurePrompt && !progressChoice && imageRequest === null,
  );

  const openAaFonts = useCallback(() => showMenuSubview("fonts"), [showMenuSubview]);
  const openAaDisplay = useCallback(() => showMenuSubview("extras"), [showMenuSubview]);
  const changeAaColumns = useCallback(
    (columnsPerView: 1 | 2) => handlePresentationChange({ columnsPerView }),
    [handlePresentationChange],
  );
  const changeAaReadingMode = useCallback(
    (readingMode: "paginated" | "scroll") => handlePresentationChange({ readingMode }),
    [handlePresentationChange],
  );
  const chooseBookFromAa = useCallback(() => {
    void handleChooseBooks();
    closeForeground();
  }, [handleChooseBooks, closeForeground]);

  const toggleAppearancePanel = useCallback((): void => {
    if (menuOpen) closePanel("menu");
    else openPanel("menu");
  }, [closePanel, menuOpen, openPanel]);

  const toggleSearchPanel = useCallback((): void => {
    if (searchOpen) closePanel("search");
    else openPanel("search");
  }, [closePanel, openPanel, searchOpen]);

  const toggleReadingSettingsPanel = useCallback((): void => {
    if (readingSettingsOpen) closePanel("reading");
    else openPanel("reading");
  }, [closePanel, openPanel, readingSettingsOpen]);

  const aiOpen = foreground.kind === "panel" && foreground.panel === "ai";
  const toggleByokAiPanel = useCallback((): void => {
    if (aiOpen) closePanel("ai");
    else openPanel("ai");
  }, [aiOpen, closePanel, openPanel]);

  const openByokAiPanel = useCallback((): void => {
    openPanel("ai");
  }, [openPanel]);

  const handleReaderPlainTap = useCallback((): void => {
    if (
      !mobileChrome ||
      view !== "reader" ||
      imageRequestRef.current !== null ||
      foregroundRef.current.kind !== "none"
    ) return;
    setMobileMoreOpen(false);
    setReaderToolsVisible((visible) => !visible);
  }, [foregroundRef, imageRequestRef, mobileChrome, setMobileMoreOpen, setReaderToolsVisible, view]);

  const revealReaderTools = useCallback((): void => {
    setReaderToolsVisible(true);
  }, [setReaderToolsVisible]);

  const handleOpenMobileMore = useCallback((): void => {
    if (mobileMoreOpen) {
      setMobileMoreOpen(false);
      return;
    }
    if (foregroundRef.current.kind === "panel") {
      closeForeground();
    }
    setMobileMoreOpen(true);
  }, [closeForeground, foregroundRef, mobileMoreOpen, setMobileMoreOpen]);

  // 进入一本新书时恢复工具栏；手机/平板只切换覆盖层，不参与阅读几何。
  const mobileChromeForToolsRef = useRef(mobileChrome);
  mobileChromeForToolsRef.current = mobileChrome;
  useEffect(() => {
    if (view !== "reader") {
      setMobileMoreOpen(false);
      return;
    }
    // 触摸阅读默认沉浸：开书只显示正文，轻点正文中部呼出工具。
    setReaderToolsVisible(!mobileChromeForToolsRef.current);
    setMobileMoreOpen(false);
  }, [currentShelfId, setMobileMoreOpen, setReaderToolsVisible, view]);

  useEffect(() => {
    if (!readerToolsVisible) setMobileMoreOpen(false);
  }, [readerToolsVisible, setMobileMoreOpen]);

  useEffect(() => {
    if (foreground.kind !== "none" || imageRequest !== null) setMobileMoreOpen(false);
  }, [foreground.kind, imageRequest, setMobileMoreOpen]);

  const isReaderPanelOpen = foreground.kind !== "none" || mobileMoreOpen;

  /** 跳转历史目标的位置名：本章为空串，其他章用目录名或“第 N 章”；无目标为 null。 */
  const historyPlaceLabel = useCallback((position: ReaderNavigationPosition | undefined): string | null => {
    if (!position || !book || !ready) return null;
    if (position.spineIndex === spineIndex) return "";
    return tocSpineLabels[position.spineIndex] ||
      t("footer.chapterN", { n: linearChapterNumber(spineLinear, position.spineIndex) ?? position.spineIndex + 1 });
  }, [book, ready, spineIndex, spineLinear, t, tocSpineLabels]);

  // 跳转返回 / 前进入口（与 Alt+← / Alt+→ 同一历史、同一就绪条件）。
  const historyBackPlace = view === "reader" ? historyPlaceLabel(readerHistory.back.at(-1)) : null;
  const historyForwardPlace = view === "reader" ? historyPlaceLabel(readerHistory.forward.at(-1)) : null;
  const goHistoryBack = useCallback((options?: { readonly suppressPrompt?: boolean }): void => {
    if (!readerDisplayReadyRef.current || navigationPendingRef.current) return;
    handleHistoryBack(options);
  }, [handleHistoryBack, navigationPendingRef, readerDisplayReadyRef]);
  const goHistoryForward = useCallback((options?: { readonly suppressPrompt?: boolean }): void => {
    if (!readerDisplayReadyRef.current || navigationPendingRef.current) return;
    handleHistoryForward(options);
  }, [handleHistoryForward, navigationPendingRef, readerDisplayReadyRef]);

  const toolsRevealed = mobileChrome && readerToolsVisible;
  const { searchNavVisible, returnControlVisible, dismiss, setInteracting } = useReaderFloatingNavigation({
    history: readerHistory, shown: returnPromptShown, setShown: setReturnPromptShown,
    autoHide: returnPromptAutoHide, toolsRevealed, search: searchBar,
    sidebarOpen: isSidebarOpen, sidebarDocked: dockedSidebarVisible,
    blocked: view !== "reader" || !ready || foreground.kind !== "none" ||
      imageRequest !== null || otherOverlayOpen || Boolean(saveFailurePrompt || progressChoice),
  });

  const selectionContextActive = foreground.kind === "transient" && foreground.transient === "selection";
  // Android volume keys share the keyboard page-turn guards: panels, modals,
  // footnotes and the image viewer own input while open. Active text selection
  // keeps volume keys armed so Android users can extend selection across pages (#33).
  const volumeKeyInputBlocked = (isReaderPanelOpen && !selectionContextActive) || imageRequest !== null;
  useReaderShortcuts({
    runtime,
    view,
    viewRef,
    ready,
    book,
    pageProgression,
    spineIndex,
    searchOpen,
    isFullscreen,
    fullscreenBusy,
    readerHistory,
    readerDisplayReady,
    navigationPendingRef,
    selectionContextActive,
    volumeKeyInputBlocked,
    volumeKeyTurn,
    volumeKeyReverse,
    volumeKeyGate,
    setShelfNotice,
    showReaderNotice,
    readerRef,
    overlayHoverRef,
    handleHistoryBack,
    handleHistoryForward,
    handleBookmarkButton,
    undoBookmarkRemoval,
    handleToggleBookmarks,
    handleToggleSidebar,
    toggleFullscreen,
    openPanel,
    closePanel,
    handleTocNavigate,
  });

  const stageControls = useMemo(() => ({
    searchNavVisible,
    toolsRevealed,
    openAaFonts,
    openAaDisplay,
    changeAaColumns,
    changeAaReadingMode,
    chooseBookFromAa,
    handleReaderPlainTap,
  }), [
    searchNavVisible,
    toolsRevealed,
    openAaFonts,
    openAaDisplay,
    changeAaColumns,
    changeAaReadingMode,
    chooseBookFromAa,
    handleReaderPlainTap,
  ]);

  const footerControls = useMemo(() => ({
    searchNavVisible,
    dismissReturnPrompt: dismiss,
    setReturnControlInteracting: setInteracting,
    pageProgression,
    readerTapRegions,
    toggleSearchPanel,
    toggleAppearancePanel,
    handleOpenMobileMore,
    returnControlVisible,
    historyBackPlace,
    historyForwardPlace,
    goHistoryBack,
    goHistoryForward,
  }), [
    searchNavVisible,
    dismiss,
    setInteracting,
    pageProgression,
    readerTapRegions,
    toggleSearchPanel,
    toggleAppearancePanel,
    handleOpenMobileMore,
    returnControlVisible,
    historyBackPlace,
    historyForwardPlace,
    goHistoryBack,
    goHistoryForward,
  ]);

  return {
    stageControls,
    footerControls,
    pageProgression,
    readerTapRegions,
    openAaFonts,
    openAaDisplay,
    changeAaColumns,
    changeAaReadingMode,
    chooseBookFromAa,
    toggleAppearancePanel,
    toggleSearchPanel,
    toggleReadingSettingsPanel,
    toggleByokAiPanel,
    openByokAiPanel,
    handleReaderPlainTap,
    revealReaderTools,
    handleOpenMobileMore,
    historyBackPlace,
    historyForwardPlace,
    goHistoryBack,
    goHistoryForward,
    returnControlVisible,
  };
}
