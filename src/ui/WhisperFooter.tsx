import React, { useCallback, useEffect, useMemo, useRef, useState } from "react";
import { isComposingKey } from "./keyboard";
import { ArrowLeftIcon, ChevronDownIcon, ChevronRightIcon, MenuHamburgerIcon, ReaderBarContentsIcon, SearchIcon } from "./readerIcons";
import "./whisperFooter.css";
import {
  FOOTER_EXPANDED_CORRIDOR_HALF_PX,
  FOOTER_PREDICTIVE_CORRIDOR_HALF_PX,
  FOOTER_REVEAL_EDGE_PX,
  useBottomEdgePointer,
  useDesktopBottomApproach,
  useReadingInputStart,
} from "./readerPointerEdge";
import {
  displayedScrubRatio,
  labelProgressPct,
  type ContentAxis,
  type ScrubUiState,
} from "./readerProgressAxis";
import { useUiText } from "./localization/UiLanguageProvider";
import { linearChapterNumber, linearChapterTotal } from "../core/book";
import type { ChapterCountCollection } from "./chapterCounts";
import {
  nextFooterProgressDisplay,
  useFooterProgressDisplay,
  type FooterProgressDisplay,
} from "../features/reader-chrome/footerProgressDisplay";
import {
  buildDensityLayoutKey,
  computeFooterRemainingMetrics,
  computeLaterChaptersRemaining,
  createDensityTracker,
  estimateBaselineCharsPerPage,
  formatCharCount,
  recordChapterDensitySample,
  resolveCharsPerPage,
  type DensityTracker,
} from "../features/reader-chrome/footerProgressMetrics";
import {
  ReadingProgressStore,
  shallowEqual,
  useReadingProgressSelector,
  type ReadingProgressSnapshot,
} from "../features/reader-runtime/readingProgressStore";
import { safeLocalStorage } from "../platform/safeLocalStorage";

export const MOBILE_FOOTER_EXPANDED_KEY = "epub_mobile_footer_scrubber_expanded";

function readMobileFooterExpanded(): boolean {
  return safeLocalStorage.getItem(MOBILE_FOOTER_EXPANDED_KEY) === "1";
}

export interface WhisperFooterChapterTick {
  spineIndex: number;
  title: string;
  positionPct: number; // 0 到 100
  startRatio?: number;
  endRatio?: number;
}

export interface WhisperFooterDensityInput {
  readonly bookKey: string;
  readonly fontSize: number;
  readonly lineHeight: number;
  readonly margin: number;
  readonly fontFamily: string;
  readonly writingMode?: string;
  readonly cjk?: boolean;
  readonly isComic?: boolean;
  readonly isPdf?: boolean;
}

export interface WhisperFooterProps {
  currentPage?: number;
  pageCount?: number;
  readingMode: "paginated" | "scroll";
  scrollProgress?: number; // 0 到 1
  /** 叶页范围，如 { first: 3, last: 4, total: 5 } */
  leafRange?: { first: number; last: number; total: number } | null;

  chapterTitle?: string;
  /** Experimental format (currently PDF): show a small badge in the footer. */
  experimental?: boolean;
  chapterIndex: number;
  totalChapters: number;
  /** Per spine item: linear or not. Labels number linear chapters only; seeking keeps spine indices. */
  linearSpine?: readonly boolean[];
  /** The top bar already names this chapter from the contents: leave out the "Ch. N/M" count, which counts files, not chapters. */
  chapterNamed?: boolean;
  /** Right-to-left book: the bar fills from the right and dragging left moves forward. */
  rtl?: boolean;

  bookProgressPct?: number;
  /** 连续滚动模式下整本书 0..1 的精确宏观几何位置 */
  totalScrollProgress?: number;

  onSeekPage?: (page: number) => void;
  onSeekChapter?: (chapterIndex: number) => void;
  /** 连续滚动模式下按整书比例 (0..1) 滚动 */
  onSeekRatio?: (ratio: number) => void;

  chapterTicks?: WhisperFooterChapterTick[];
  zenMode?: boolean;

  /** 新增：受控或外置 Scrubber 状态与内容轴（Zen UI 核心接线） */
  scrubState?: ScrubUiState;
  contentAxis?: ContentAxis | null;
  onCommitSeek?: (ratio: number) => void;
  onPreviewChange?: (ratio: number | null) => void;

  /** Tier 1 外部阅读进度 Store（可选，传入时以细粒度订阅驱动页码/进度/擦洗态） */
  progressStore?: ReadingProgressStore;

  /** 触摸优先布局：底部条与顶栏共享 toolsVisible，进度轴直接可拖。 */
  mobile?: boolean;
  toolsVisible?: boolean;
  onToggleSidebar?: () => void;
  sidebarOpen?: boolean;
  onOpenSearch?: () => void;
  searchOpen?: boolean;
  onToggleAppearance?: () => void;
  appearanceOpen?: boolean;
  onOpenMore?: () => void;
  moreOpen?: boolean;
  /** 状态行尾部的平台附件（如 Android 电量），随底栏显隐。 */
  statusAccessory?: React.ReactNode;
  /** Per-chapter counts for C2 remaining pages & remaining character metrics. */
  chapterCounts?: ChapterCountCollection | null;
  /** Layout typography context for C2 dynamic page-density estimation. */
  densityLayoutInput?: WhisperFooterDensityInput | null;
  /** Optional controlled override for progress display mode (tests). */
  progressDisplay?: FooterProgressDisplay;
  /** Optional inline return/forward navigation inside the unified Dynamic Island (#63). */
  returnBackLabel?: string | null;
  onReturnBack?: () => void;
  returnForwardLabel?: string | null;
  onReturnForward?: () => void;
  /** Desktop Dynamic Island yields its slot to the TTS playback island while active (#72). */
  ttsActive?: boolean;
}

interface WhisperFooterLiveProgress {
  readonly currentPage: number;
  readonly pageCount: number;
  readonly leafRange: { first: number; last: number; total: number } | null;
  readonly scrollProgress: number;
  readonly totalScrollProgress: number | undefined;
  readonly scrubActualRatio: number | null;
  readonly scrubActualAtEnd: boolean;
  readonly scrubPendingRatio: number | null;
  readonly bookProgressPct: number | undefined;
  readonly chapterLabel: string;
  readonly effectiveColumns: 1 | 2;
  readonly chapterReady: boolean;
}

/**
 * 仅订阅离散/已落定的阅读进度切片，刻意排除高频拖拽中的 `scrubUiState.preview`：
 * 拖拽期间由 Tier 0 rAF 直写 DOM Ref，`onPreviewChange` 更新 Store 仅用于通知持久化防抖，
 * 不会在每一帧触发 `<WhisperFooter>` 或 `<App />` 的 React 重渲染。
 */
function selectWhisperFooterProgress(s: ReadingProgressSnapshot): WhisperFooterLiveProgress {
  const cs = s.chapterState;
  const actual = s.scrubUiState.actual;
  const scrubActualRatio = actual ? actual.ratio : null;
  const scrubActualAtEnd = actual ? actual.atEnd : false;
  const scrubPendingRatio = s.scrubUiState.pending ? s.scrubUiState.pending.ratio : null;
  if (cs.status === "ready") {
    return {
      currentPage: cs.currentPage,
      pageCount: cs.pageCount,
      leafRange: cs.leafRange ?? null,
      scrollProgress: cs.scrollProgress ?? 0,
      totalScrollProgress: cs.totalScrollProgress,
      scrubActualRatio,
      scrubActualAtEnd,
      scrubPendingRatio,
      bookProgressPct: s.progressPct,
      chapterLabel: s.chapterLabel,
      effectiveColumns: cs.effectiveColumns === 2 ? 2 : 1,
      chapterReady: cs.transient !== true && cs.empty !== true,
    };
  }
  return {
    currentPage: 0,
    pageCount: 1,
    leafRange: null,
    scrollProgress: 0,
    totalScrollProgress: undefined,
    scrubActualRatio,
    scrubActualAtEnd,
    scrubPendingRatio,
    bookProgressPct: s.progressPct,
    chapterLabel: s.chapterLabel,
    effectiveColumns: 1,
    chapterReady: false,
  };
}

const HIDE_DELAY_MS = 1800;
const MAX_VISIBLE_TICKS_MOBILE = 30;
const MAX_VISIBLE_TICKS_DESKTOP = 60;
const READING_KEYS = new Set([
  "ArrowDown", "ArrowUp", "ArrowLeft", "ArrowRight",
  "PageDown", "PageUp", " ", "[", "]", "Escape",
]);

function findTickForRatio(
  ticks: readonly WhisperFooterChapterTick[],
  ratio: number,
): WhisperFooterChapterTick | undefined {
  const len = ticks.length;
  if (len === 0) return undefined;
  let lo = 0;
  let hi = len - 1;
  let found = -1;
  if (ticks[0].startRatio !== undefined) {
    while (lo <= hi) {
      const mid = (lo + hi) >>> 1;
      const start = ticks[mid].startRatio ?? ticks[mid].positionPct / 100;
      if (start <= ratio) {
        found = mid;
        lo = mid + 1;
      } else {
        hi = mid - 1;
      }
    }
  } else {
    const threshold = ratio * 100 + 0.5;
    while (lo <= hi) {
      const mid = (lo + hi) >>> 1;
      if (ticks[mid].positionPct <= threshold) {
        found = mid;
        lo = mid + 1;
      } else {
        hi = mid - 1;
      }
    }
  }
  return ticks[found >= 0 ? found : 0];
}

/**
 * Zen-mode desktop footer. A pointer resting on the footer no longer holds it
 * open (Issue #1 item 9): it collapses HIDE_DELAY_MS after the last movement,
 * like the rest of the reading chrome. Only an active scrub drag or keyboard
 * focus inside the footer keeps it visible.
 */
function useDesktopFooterReveal(enabled: boolean) {
  const [revealed, setRevealed] = useState(false);
  const revealedRef = useRef(false);
  const heldRef = useRef({ focused: false, dragging: false });
  const timerRef = useRef<ReturnType<typeof setTimeout> | null>(null);

  const commitRevealed = useCallback((next: boolean) => {
    if (revealedRef.current === next) return;
    revealedRef.current = next;
    setRevealed(next);
  }, []);

  const clearHideTimer = useCallback(() => {
    if (timerRef.current !== null) clearTimeout(timerRef.current);
    timerRef.current = null;
  }, []);

  const scheduleHide = useCallback(() => {
    clearHideTimer();
    if (!enabled || heldRef.current.focused || heldRef.current.dragging) return;
    timerRef.current = setTimeout(() => {
      timerRef.current = null;
      if (!heldRef.current.focused && !heldRef.current.dragging) {
        commitRevealed(false);
      }
    }, HIDE_DELAY_MS);
  }, [enabled, clearHideTimer, commitRevealed]);

  const reveal = useCallback(() => {
    if (!enabled) return;
    commitRevealed(true);
    scheduleHide();
  }, [enabled, commitRevealed, scheduleHide]);

  const hide = useCallback(() => {
    clearHideTimer();
    if (!heldRef.current.focused && !heldRef.current.dragging) {
      commitRevealed(false);
    }
  }, [clearHideTimer, commitRevealed]);

  const setFocused = useCallback((focused: boolean) => {
    heldRef.current.focused = focused;
    if (focused) {
      clearHideTimer();
      if (enabled) commitRevealed(true);
    } else {
      scheduleHide();
    }
  }, [enabled, clearHideTimer, commitRevealed, scheduleHide]);

  const setDragging = useCallback((dragging: boolean) => {
    heldRef.current.dragging = dragging;
    if (dragging) {
      clearHideTimer();
      if (enabled) commitRevealed(true);
    } else {
      scheduleHide();
    }
  }, [enabled, clearHideTimer, commitRevealed, scheduleHide]);

  const reset = useCallback(() => {
    clearHideTimer();
    heldRef.current.focused = false;
    heldRef.current.dragging = false;
    commitRevealed(false);
  }, [clearHideTimer, commitRevealed]);

  useEffect(() => {
    clearHideTimer();
    commitRevealed(false);
    if (!enabled) return;

    const onMouseMove = (event: MouseEvent) => {
      if (window.innerHeight - event.clientY < 40) {
        reveal();
      } else if (timerRef.current === null) {
        scheduleHide();
      }
    };
    const onWheel = (event: WheelEvent) => {
      if (event.deltaY > 10) hide();
    };
    const onKeyDown = (event: KeyboardEvent) => {
      if (!isComposingKey(event) && READING_KEYS.has(event.key)) hide();
    };

    window.addEventListener("mousemove", onMouseMove, { passive: true });
    window.addEventListener("wheel", onWheel, { passive: true });
    window.addEventListener("keydown", onKeyDown);
    return () => {
      window.removeEventListener("mousemove", onMouseMove);
      window.removeEventListener("wheel", onWheel);
      window.removeEventListener("keydown", onKeyDown);
      clearHideTimer();
    };
  }, [enabled, clearHideTimer, commitRevealed, reveal, scheduleHide, hide]);

  return { revealed, reveal, hide, setFocused, setDragging, reset };
}

export const WhisperFooter: React.FC<WhisperFooterProps> = ({
  currentPage: propCurrentPage = 0,
  pageCount: propPageCount = 1,
  readingMode,
  scrollProgress: propScrollProgress = 0,
  leafRange: propLeafRange,
  totalScrollProgress: propTotalScrollProgress,
  chapterTitle: propChapterTitle,
  experimental,
  chapterIndex,
  totalChapters,
  linearSpine,
  chapterNamed: propChapterNamed = false,
  rtl = false,
  bookProgressPct: propBookProgressPct,
  onSeekPage,
  onSeekChapter,
  onSeekRatio,
  chapterTicks = [],
  zenMode = false,
  scrubState: propScrubState,
  contentAxis,
  onCommitSeek,
  onPreviewChange,
  progressStore,
  mobile = false,
  toolsVisible = true,
  onToggleSidebar,
  sidebarOpen = false,
  onOpenSearch,
  searchOpen = false,
  onToggleAppearance,
  appearanceOpen = false,
  onOpenMore,
  moreOpen = false,
  statusAccessory,
  chapterCounts = null,
  densityLayoutInput = null,
  progressDisplay: propProgressDisplay,
  returnBackLabel = null,
  onReturnBack,
  returnForwardLabel = null,
  onReturnForward,
  ttsActive = false,
}) => {
  const { t, locale } = useUiText();
  const [storedProgressDisplay, setStoredProgressDisplay] = useFooterProgressDisplay();
  const activeProgressDisplay = propProgressDisplay ?? storedProgressDisplay;
  const activeProgressDisplayRef = useRef(activeProgressDisplay);
  activeProgressDisplayRef.current = activeProgressDisplay;

  const fallbackProgress = useMemo<WhisperFooterLiveProgress>(
    () => ({
      currentPage: propCurrentPage,
      pageCount: propPageCount,
      leafRange: propLeafRange ?? null,
      scrollProgress: propScrollProgress,
      totalScrollProgress: propTotalScrollProgress,
      scrubActualRatio: propScrubState?.actual?.ratio ?? null,
      scrubActualAtEnd: propScrubState?.actual?.atEnd ?? false,
      scrubPendingRatio: propScrubState?.pending?.ratio ?? null,
      bookProgressPct: propBookProgressPct,
      chapterLabel: "",
      effectiveColumns: propLeafRange && propLeafRange.last > propLeafRange.first ? 2 : 1,
      chapterReady: true,
    }),
    [
      propCurrentPage,
      propPageCount,
      propLeafRange,
      propScrollProgress,
      propTotalScrollProgress,
      propScrubState,
      propBookProgressPct,
    ],
  );
  const liveProgress = useReadingProgressSelector(
    progressStore,
    selectWhisperFooterProgress,
    fallbackProgress,
    shallowEqual,
  );
  const currentPage = liveProgress.currentPage;
  const pageCount = liveProgress.pageCount;
  const leafRange = liveProgress.leafRange;
  const scrollProgress = liveProgress.scrollProgress;
  const totalScrollProgress = liveProgress.totalScrollProgress;
  const scrubActual = progressStore
    ? (liveProgress.scrubActualRatio !== null
        ? { ratio: liveProgress.scrubActualRatio, atEnd: liveProgress.scrubActualAtEnd }
        : null)
    : (propScrubState?.actual ?? null);
  const scrubPendingRatio = progressStore
    ? liveProgress.scrubPendingRatio
    : (propScrubState?.pending?.ratio ?? null);
  const hasScrubMode = Boolean(progressStore || propScrubState);
  const bookProgressPct = progressStore ? liveProgress.bookProgressPct : propBookProgressPct;
  const chapterTitle = progressStore ? (liveProgress.chapterLabel || propChapterTitle) : propChapterTitle;
  const chapterNamed = progressStore ? liveProgress.chapterLabel !== "" : propChapterNamed;

  // Without a linear mask fall back to raw spine positions.
  const chapterNumber = linearSpine ? linearChapterNumber(linearSpine, chapterIndex) : chapterIndex + 1;
  const chapterCount = linearSpine ? linearChapterTotal(linearSpine) : totalChapters;
  const chapterName = (spine: number): string =>
    t("footer.chapterN", { n: (linearSpine ? linearChapterNumber(linearSpine, spine) : null) ?? spine + 1 });
  const [isHovered, setIsHovered] = useState(false);
  const [desktopPredicted, setDesktopPredicted] = useState(false);
  const [mobileIslandExpanded, setMobileIslandExpandedState] = useState<boolean>(() =>
    mobile ? readMobileFooterExpanded() : false,
  );
  const mobileIslandExpandedRef = useRef(mobileIslandExpanded);
  mobileIslandExpandedRef.current = mobileIslandExpanded;
  const setMobileIslandExpanded = useCallback((next: boolean | ((prev: boolean) => boolean)) => {
    const resolved = typeof next === "function" ? next(mobileIslandExpandedRef.current) : next;
    mobileIslandExpandedRef.current = resolved;
    setMobileIslandExpandedState(resolved);
    safeLocalStorage.setItem(MOBILE_FOOTER_EXPANDED_KEY, resolved ? "1" : "0");
  }, []);
  const prevMobileRef = useRef(mobile);
  useEffect(() => {
    if (prevMobileRef.current === mobile) return;
    prevMobileRef.current = mobile;
    if (mobile) {
      const remembered = readMobileFooterExpanded();
      mobileIslandExpandedRef.current = remembered;
      setMobileIslandExpandedState(remembered);
    }
  }, [mobile]);
  const [isDragging, setIsDragging] = useState(false);
  const predictRetreatTimerRef = useRef<ReturnType<typeof setTimeout> | null>(null);
  const [viewportSize, setViewportSize] = useState(() => ({
    width: typeof window !== "undefined" ? window.innerWidth : 800,
    height: typeof window !== "undefined" ? window.innerHeight : 640,
  }));
  const densityTrackerRef = useRef<DensityTracker>(createDensityTracker());
  const [, setDensityVersion] = useState(0);

  const desktopTtsYielded = !mobile && ttsActive;
  const footerRef = useRef<HTMLElement>(null);
  const footerReveal = useDesktopFooterReveal(!mobile && zenMode && !ttsActive);
  // 底部 40px 内移动鼠标即唤出底栏，正文 iframe 上也算（它不把指针事件冒泡给窗口）。
  useBottomEdgePointer(!mobile && zenMode && !ttsActive, FOOTER_REVEAL_EDGE_PX, footerReveal.reveal);

  // #63 桌面端视频播放器式预判展开：鼠标向底部居中进度区移动时提前展开浮岛，上移离开或静止/翻页后平滑收起。
  const isFocusedRef = useRef(false);
  const pointerDownInsideRef = useRef(false);
  const clearPredictRetreatTimer = useCallback(() => {
    if (predictRetreatTimerRef.current !== null) {
      clearTimeout(predictRetreatTimerRef.current);
      predictRetreatTimerRef.current = null;
    }
  }, []);
  const schedulePredictCollapse = useCallback((delayMs: number) => {
    clearPredictRetreatTimer();
    if (isHoveredRef.current || isDraggingRef.current || isFocusedRef.current) return;
    predictRetreatTimerRef.current = setTimeout(() => {
      predictRetreatTimerRef.current = null;
      if (!isHoveredRef.current && !isDraggingRef.current && !isFocusedRef.current) {
        setDesktopPredicted(false);
      }
    }, delayMs);
  }, [clearPredictRetreatTimer]);
  const handleDesktopApproachEngage = useCallback(() => {
    if (ttsActive) return;
    if (zenMode) footerReveal.reveal();
    setDesktopPredicted(true);
    schedulePredictCollapse(1600);
  }, [ttsActive, zenMode, footerReveal, schedulePredictCollapse]);
  const handleDesktopApproachRetreat = useCallback(() => {
    if (isHoveredRef.current || isDraggingRef.current || isFocusedRef.current) return;
    clearPredictRetreatTimer();
    setDesktopPredicted(false);
    if (zenMode) footerReveal.hide();
  }, [clearPredictRetreatTimer, zenMode, footerReveal]);
  useDesktopBottomApproach(!mobile && !ttsActive, {
    directEdgePx: isHovered || desktopPredicted ? 76 : FOOTER_REVEAL_EDGE_PX,
    corridorHalfPx: isHovered || desktopPredicted ? FOOTER_EXPANDED_CORRIDOR_HALF_PX : FOOTER_PREDICTIVE_CORRIDOR_HALF_PX,
    onEngage: handleDesktopApproachEngage,
    onRetreat: handleDesktopApproachRetreat,
  });
  useEffect(() => () => clearPredictRetreatTimer(), [clearPredictRetreatTimer]);

  // 桌面听书开启时同步收起底栏悬停与聚焦态，避免切回进度岛时残留展开或锁定状态。
  useEffect(() => {
    if (!desktopTtsYielded) return;
    clearPredictRetreatTimer();
    isHoveredRef.current = false;
    isFocusedRef.current = false;
    pointerDownInsideRef.current = false;
    setIsHovered(false);
    setDesktopPredicted(false);
    resetRevealRef.current();
  }, [desktopTtsYielded, clearPredictRetreatTimer]);

  // #67 桌面端在正文 iframe 或主窗口翻页（点击/滚轮/按键）时立即关闭灵动岛，消除约 1 秒残留延迟。
  const desktopIslandExpanded = !mobile && !ttsActive && (isHovered || isDragging || desktopPredicted);
  const collapseOnReadingInput = useCallback((event: Event) => {
    if (isDraggingRef.current) return;
    const target = event.target as { nodeType?: unknown } | null;
    if (target && typeof target.nodeType === "number" && footerRef.current?.contains(target as Node)) return;
    if (event.type === "keydown") {
      const keyEvent = event as KeyboardEvent;
      if (isComposingKey(keyEvent) || !READING_KEYS.has(keyEvent.key)) return;
    } else if (event.type === "wheel") {
      const wheelEvent = event as WheelEvent;
      if (Math.abs(wheelEvent.deltaY) <= 4 && Math.abs(wheelEvent.deltaX) <= 4) return;
    }
    clearPredictRetreatTimer();
    isHoveredRef.current = false;
    hoverTrackRectRef.current = null;
    setIsHovered(false);
    setDesktopPredicted(false);
    if (zenMode) footerReveal.hide();
  }, [clearPredictRetreatTimer, zenMode, footerReveal]);
  useReadingInputStart(!mobile && desktopIslandExpanded, collapseOnReadingInput);

  // 页码或章节在非拖动、非悬停态发生变化（如翻页）时立即收起预测展开的灵动岛。
  const prevPagePosRef = useRef({ currentPage, chapterIndex });
  useEffect(() => {
    const prev = prevPagePosRef.current;
    prevPagePosRef.current = { currentPage, chapterIndex };
    if (prev.currentPage === currentPage && prev.chapterIndex === chapterIndex) return;
    if (!desktopPredicted || mobile || isDraggingRef.current || isHoveredRef.current || isFocusedRef.current) return;
    clearPredictRetreatTimer();
    setDesktopPredicted(false);
    if (zenMode) footerReveal.hide();
  }, [currentPage, chapterIndex, desktopPredicted, mobile, clearPredictRetreatTimer, zenMode, footerReveal]);

  const mobilePanelOpen = sidebarOpen || searchOpen || appearanceOpen || moreOpen;
  const trackRef = useRef<HTMLDivElement>(null);
  const fillRef = useRef<HTMLDivElement>(null);
  const readonlyFillRef = useRef<HTMLDivElement>(null);
  const thumbSlotRef = useRef<HTMLDivElement>(null);
  const tooltipSlotRef = useRef<HTMLDivElement | null>(null);
  const tooltipRef = useRef<HTMLDivElement | null>(null);
  const pointerIdRef = useRef<number | null>(null);
  const isDraggingRef = useRef(false);
  const isHoveredRef = useRef(false);
  const dragTrackRectRef = useRef<DOMRect | null>(null);
  const hoverTrackRectRef = useRef<DOMRect | null>(null);
  const moveRafRef = useRef<number | null>(null);
  const pendingMoveRef = useRef<{ type: "drag" | "hover"; clientX: number } | null>(null);
  const pendingTooltipVisualRef = useRef<{ pct: number; text: string } | null>(null);

  const rtlRef = useRef(rtl);
  rtlRef.current = rtl;
  const onPreviewChangeRef = useRef(onPreviewChange);
  onPreviewChangeRef.current = onPreviewChange;
  const resetRevealRef = useRef(footerReveal.reset);
  resetRevealRef.current = footerReveal.reset;

  const cancelMoveRaf = useCallback(() => {
    if (moveRafRef.current !== null) {
      cancelAnimationFrame(moveRafRef.current);
      moveRafRef.current = null;
    }
    pendingMoveRef.current = null;
  }, []);

  const applyBarDom = useCallback((ratio: number) => {
    const pct = Math.max(0, Math.min(1, ratio)) * 100;
    const scale = Number((pct / 100).toFixed(6));
    if (fillRef.current) {
      fillRef.current.style.transform = `scaleX(${scale})`;
    }
    if (readonlyFillRef.current) {
      readonlyFillRef.current.style.transform = `scaleX(${scale})`;
    }
    if (thumbSlotRef.current) {
      thumbSlotRef.current.style.transform = `translate3d(${pct}%,0,0)`;
    }
    if (trackRef.current) {
      trackRef.current.setAttribute("aria-valuenow", String(Math.round(pct)));
    }
  }, []);

  const applyTooltipDom = useCallback((tip: { pct: number; text: string }) => {
    const visualPct = rtlRef.current ? 100 - tip.pct : tip.pct;
    if (tooltipSlotRef.current) {
      tooltipSlotRef.current.style.transform = `translate3d(${visualPct}%,0,0)`;
    }
    if (tooltipRef.current) {
      tooltipRef.current.textContent = tip.text;
      tooltipRef.current.style.opacity = "1";
      tooltipRef.current.style.visibility = "visible";
      tooltipRef.current.classList.add("is-visible");
    }
  }, []);

  const hideTooltipDom = useCallback(() => {
    pendingTooltipVisualRef.current = null;
    if (tooltipRef.current) {
      tooltipRef.current.style.opacity = "0";
      tooltipRef.current.style.visibility = "hidden";
      tooltipRef.current.classList.remove("is-visible");
    }
  }, []);

  const attachTooltipSlot = useCallback((node: HTMLDivElement | null) => {
    tooltipSlotRef.current = node;
    const tip = pendingTooltipVisualRef.current;
    if (node && tip) {
      const visualPct = rtlRef.current ? 100 - tip.pct : tip.pct;
      node.style.transform = `translate3d(${visualPct}%,0,0)`;
    }
  }, []);

  const attachTooltip = useCallback((node: HTMLDivElement | null) => {
    tooltipRef.current = node;
    const tip = pendingTooltipVisualRef.current;
    if (node && tip) {
      node.textContent = tip.text;
      node.style.opacity = "1";
      node.style.visibility = "visible";
      node.classList.add("is-visible");
    }
  }, []);

  const abortDrag = useCallback((clearHover: boolean) => {
    cancelMoveRaf();
    dragTrackRectRef.current = null;
    pointerIdRef.current = null;
    isDraggingRef.current = false;
    setIsDragging(false);
    if (clearHover) {
      hoverTrackRectRef.current = null;
      isHoveredRef.current = false;
      setIsHovered(false);
    }
    hideTooltipDom();
    footerReveal.setDragging(false);
    onPreviewChangeRef.current?.(null);
  }, [cancelMoveRaf, footerReveal, hideTooltipDom]);

  // 工具栏收起或切到其它面板时若正处于拖拽中，干净地结束拖拽状态，但不重置用户记住的展开偏好 (#84)。
  useEffect(() => {
    if (!mobile || !isDraggingRef.current) return;
    if (!toolsVisible || mobilePanelOpen) {
      const activePointerId = pointerIdRef.current;
      abortDrag(true);
      if (activePointerId !== null && trackRef.current) {
        try {
          trackRef.current.releasePointerCapture(activePointerId);
        } catch {
          // 容错
        }
      }
    }
  }, [mobile, toolsVisible, mobilePanelOpen, abortDrag]);

  // Entering is not movement: the footer (or the sensor) appearing under a
  // resting pointer must not re-arm itself, or it would flash every cycle.
  const handleMouseEnter = () => {
    clearPredictRetreatTimer();
    isHoveredRef.current = true;
    setIsHovered(true);
    setDesktopPredicted(true);
    const track = trackRef.current;
    if (track) {
      const rect = track.getBoundingClientRect();
      hoverTrackRectRef.current = rect.width > 0 ? rect : null;
    }
  };

  const handleMouseLeave = () => {
    clearPredictRetreatTimer();
    isHoveredRef.current = false;
    hoverTrackRectRef.current = null;
    setIsHovered(false);
    setDesktopPredicted(false);
    if (!isDraggingRef.current) {
      cancelMoveRaf();
      hideTooltipDom();
      if (zenMode && !isFocusedRef.current) footerReveal.hide();
    }
  };

  // 窗口尺寸变化使悬停/拖拽缓存几何失效并实时刷新；全局失焦时清理拖拽状态与拦截罩；卸载取消未决动画帧
  useEffect(() => {
    const handleResize = () => {
      hoverTrackRectRef.current = null;
      if (isDraggingRef.current && trackRef.current) {
        const rect = trackRef.current.getBoundingClientRect();
        dragTrackRectRef.current = rect.width > 0 ? rect : null;
      }
      const w = window.innerWidth;
      const h = window.innerHeight;
      setViewportSize((prev) =>
        Math.round(prev.width / 24) === Math.round(w / 24) &&
        Math.round(prev.height / 24) === Math.round(h / 24)
          ? prev
          : { width: w, height: h },
      );
    };
    const handleBlur = () => {
      if (pointerIdRef.current !== null || isDraggingRef.current) {
        abortDrag(true);
      } else {
        cancelMoveRaf();
        hoverTrackRectRef.current = null;
        isHoveredRef.current = false;
        setIsHovered(false);
        hideTooltipDom();
      }
      resetRevealRef.current();
    };
    window.addEventListener("resize", handleResize);
    window.addEventListener("blur", handleBlur);
    return () => {
      window.removeEventListener("resize", handleResize);
      window.removeEventListener("blur", handleBlur);
    };
  }, [abortDrag, cancelMoveRaf, hideTooltipDom]);

  useEffect(() => () => {
    cancelMoveRaf();
    dragTrackRectRef.current = null;
    hoverTrackRectRef.current = null;
    pendingTooltipVisualRef.current = null;
  }, [cancelMoveRaf]);

  // ---- 准确宏观与微观进度计算 ----
  const tickIndexBySpine = useMemo(() => {
    const map = new Map<number, number>();
    for (let i = 0; i < chapterTicks.length; i += 1) {
      if (!map.has(chapterTicks[i].spineIndex)) {
        map.set(chapterTicks[i].spineIndex, i);
      }
    }
    return map;
  }, [chapterTicks]);

  const intraProgress =
    readingMode === "scroll"
      ? Math.min(1, Math.max(0, scrollProgress))
      : pageCount > 0
        ? Math.min(1, Math.max(0, (currentPage + 1) / pageCount))
        : 0;

  const currentChapterProgressPct = Math.round(intraProgress * 100);

  // 回退的宏观全书百分比（仅在未接入 scrubState 时兜底）
  const fallbackWholeBookPct = (() => {
    if (readingMode === "scroll" && typeof totalScrollProgress === "number" && totalScrollProgress >= 0) {
      return Math.min(100, Math.max(0, Math.round(totalScrollProgress * 100)));
    }
    if (typeof bookProgressPct === "number" && bookProgressPct > 0) {
      return bookProgressPct;
    }
    if (chapterTicks.length > 0 && totalChapters > 0) {
      const currentIdx = tickIndexBySpine.get(chapterIndex);
      if (currentIdx !== undefined) {
        const currentTick = chapterTicks[currentIdx];
        const nextTick = chapterTicks[currentIdx + 1];
        const startPct = currentTick.startRatio !== undefined
          ? currentTick.startRatio * 100
          : currentTick.positionPct;
        const endPct = currentTick.endRatio !== undefined
          ? currentTick.endRatio * 100
          : (nextTick ? nextTick.positionPct : 100);
        const span = Math.max(0, endPct - startPct);
        return Math.min(100, Math.max(0, startPct + span * intraProgress));
      }
    }
    if (totalChapters > 0) {
      const chapterWeight = 100 / totalChapters;
      return Math.min(100, Math.max(0, (chapterIndex + intraProgress) * chapterWeight));
    }
    return currentChapterProgressPct;
  })();

  const hasUnknownLinearCount = useMemo(() => {
    if (!chapterCounts) return false;
    const { linear, counts } = chapterCounts;
    for (let i = 0; i < counts.length; i += 1) {
      if (linear[i] && counts[i].source === "unknown") return true;
    }
    return false;
  }, [chapterCounts]);

  // Multi-chapter paginated books with an explicit `contentAxis === null` are still
  // scanning chapter weights while any linear chapter remains "unknown": never
  // display a chapter-local fallback ratio as whole-book %.
  const axisPending =
    contentAxis === null &&
    chapterCounts != null &&
    hasUnknownLinearCount &&
    readingMode === "paginated" &&
    chapterCount > 1;
  const atConfirmedBookEnd = Boolean(
    scrubActual?.atEnd && (
      chapterNumber !== null
        ? chapterNumber >= chapterCount
        : chapterIndex >= totalChapters - 1
    ),
  );
  const effectiveScrubActual =
    axisPending && !atConfirmedBookEnd ? null : scrubActual;
  const pendingBaselineRatio =
    axisPending && typeof bookProgressPct === "number" && bookProgressPct > 0
      ? Math.max(0, Math.min(1, bookProgressPct / 100))
      : null;

  // 核心展示百分比：由 scrub 状态驱动（progressStore 路径下 preview 由 Tier 0 DOM 直写，不触发重渲染）
  const activeRatio = progressStore
    ? (scrubPendingRatio ?? effectiveScrubActual?.ratio ?? pendingBaselineRatio)
    : propScrubState
      ? displayedScrubRatio(propScrubState)
      : fallbackWholeBookPct / 100;
  const activePct = activeRatio !== null ? Math.max(0, Math.min(100, activeRatio * 100)) : 0;
  const activeScale = Number((activePct / 100).toFixed(6));
  const settledRatioRef = useRef(activePct / 100);
  settledRatioRef.current = activePct / 100;

  useEffect(() => {
    if (!isDragging) {
      const externalPreview = progressStore?.getScrubUiState().preview ?? null;
      applyBarDom(externalPreview !== null ? externalPreview : activePct / 100);
    }
  }, [isDragging, activePct, applyBarDom, progressStore]);

  // 非拖拽态下若有外部直接更新 store.scrubUiState.preview，以命令式 DOM 同步，不触发 React 重渲染。
  useEffect(() => {
    if (!progressStore) return;
    let lastPreview = progressStore.getScrubUiState().preview;
    return progressStore.subscribe(() => {
      const nextPreview = progressStore.getScrubUiState().preview;
      if (nextPreview === lastPreview) return;
      lastPreview = nextPreview;
      if (isDraggingRef.current) return;
      if (nextPreview !== null) {
        applyBarDom(nextPreview);
      } else {
        const currentScrub = progressStore.getScrubUiState();
        const settledRatio = currentScrub.pending?.ratio ?? settledRatioRef.current;
        applyBarDom(settledRatio);
      }
    });
  }, [progressStore, applyBarDom]);

  // 根据进度比率计算 tooltip 文本与目标信息
  const computeTooltip = (ratio: number) => {
    const rawPct = Math.max(0, Math.min(1, ratio));
    const pct100 = rawPct * 100;

    if (contentAxis) {
      const point = contentAxis.locate(rawPct);
      if (point) {
        const tickIdx = tickIndexBySpine.get(point.spineIndex);
        const tick = tickIdx !== undefined ? chapterTicks[tickIdx] : undefined;
        const title = tick?.title || (point.spineIndex === chapterIndex ? chapterTitle : chapterName(point.spineIndex));
        if (readingMode === "scroll") {
          return {
            pct: pct100,
            text: t("footer.scrub.chapterBook", { title: title || chapterName(point.spineIndex), percent: Math.round(pct100) }),
          };
        }
        if (point.spineIndex === chapterIndex && pageCount > 1) {
          const pageInChapter = Math.min(pageCount - 1, Math.max(0, Math.round(point.fraction * (pageCount - 1))));
          return {
            pct: pct100,
            text: t("footer.scrub.page", { page: pageInChapter + 1, total: pageCount, title: title || "" }),
          };
        }
        return {
          pct: pct100,
          text: t("footer.scrub.chapterBook", { title: title || chapterName(point.spineIndex), percent: Math.round(pct100) }),
        };
      }
    }

    // 回退根据 ticks O(log N) 二分查找
    const targetTick = findTickForRatio(chapterTicks, rawPct);
    const targetSpine = targetTick?.spineIndex ?? Math.min(Math.max(0, totalChapters - 1), Math.floor(rawPct * Math.max(1, totalChapters)));
    const targetTitle = targetTick?.title || (targetSpine === chapterIndex ? chapterTitle : chapterName(targetSpine));

    return {
      pct: pct100,
      text: t("footer.scrub.chapterBook", { title: targetTitle || chapterName(targetSpine), percent: Math.round(pct100) }),
    };
  };

  // 单一提交入口：指针释放或键盘提交
  const commitSeek = (ratio: number) => {
    const clamped = Math.max(0, Math.min(1, ratio));
    if (axisPending && chapterTicks.length > 0) {
      const targetTick = findTickForRatio(chapterTicks, clamped);
      if (targetTick) {
        if (targetTick.spineIndex !== chapterIndex) {
          if (onSeekChapter) {
            onSeekChapter(targetTick.spineIndex);
            return;
          }
        } else {
          // Staying within the current chapter while contentAxis is still pending:
          // translate the whole-book ratio into this chapter's tick span instead of
          // passing a whole-book ratio to chapter-local scrollToRatio.
          const tickIdx = tickIndexBySpine.get(targetTick.spineIndex);
          const nextTick = tickIdx !== undefined ? chapterTicks[tickIdx + 1] : undefined;
          const start = targetTick.startRatio ?? targetTick.positionPct / 100;
          const end = targetTick.endRatio ?? (nextTick ? nextTick.positionPct / 100 : 1);
          const span = end - start;
          const intra = span > 0 ? Math.max(0, Math.min(1, (clamped - start) / span)) : 0;
          if (onSeekPage && pageCount > 1) {
            onSeekPage(Math.min(pageCount - 1, Math.max(0, Math.round(intra * (pageCount - 1)))));
          }
          return;
        }
      }
    }
    if (onCommitSeek) {
      onCommitSeek(clamped);
      return;
    }
    if (readingMode === "scroll" && onSeekRatio) {
      onSeekRatio(clamped);
    } else if (contentAxis) {
      const target = contentAxis.locate(clamped);
      if (target) {
        if (target.spineIndex === chapterIndex && onSeekPage && pageCount > 1) {
          const p = Math.min(pageCount - 1, Math.max(0, Math.round(target.fraction * (pageCount - 1))));
          onSeekPage(p);
        } else if (onSeekChapter) {
          onSeekChapter(target.spineIndex);
        }
      }
    } else if (onSeekChapter) {
      const targetSpine = Math.min(totalChapters - 1, Math.max(0, Math.floor(clamped * totalChapters)));
      onSeekChapter(targetSpine);
    }
  };

  // The track is mirrored for right-to-left books; the ratio is always "how far into the book".
  const pointerRatio = (clientX: number, rect: DOMRect): number => {
    const ratio = Math.max(0, Math.min(1, (clientX - rect.left) / rect.width));
    return rtl ? 1 - ratio : ratio;
  };

  const computeTooltipRef = useRef(computeTooltip);
  computeTooltipRef.current = computeTooltip;
  const pointerRatioRef = useRef(pointerRatio);
  pointerRatioRef.current = pointerRatio;

  const flushPendingMove = useCallback(() => {
    moveRafRef.current = null;
    const pending = pendingMoveRef.current;
    pendingMoveRef.current = null;
    if (!pending || !trackRef.current) return;

    if (pending.type === "drag") {
      if (!isDraggingRef.current) return;
      const rect = dragTrackRectRef.current;
      if (!rect || rect.width <= 0) return;
      const ratio = pointerRatioRef.current(pending.clientX, rect);
      const tip = computeTooltipRef.current(ratio);
      pendingTooltipVisualRef.current = tip;
      applyBarDom(ratio);
      applyTooltipDom(tip);
      onPreviewChangeRef.current?.(ratio);
      return;
    }

    if (isDraggingRef.current || !isHoveredRef.current) return;
    const rect = hoverTrackRectRef.current;
    if (!rect || rect.width <= 0) return;
    const ratio = pointerRatioRef.current(pending.clientX, rect);
    const tip = computeTooltipRef.current(ratio);
    pendingTooltipVisualRef.current = tip;
    applyTooltipDom(tip);
  }, [applyBarDom, applyTooltipDom]);

  // Pointer Events: 原生 pointer capture 机制 + Tier 0 单帧合批
  const handlePointerDown = (e: React.PointerEvent<HTMLDivElement>) => {
    if (e.button !== 0) return;
    const track = trackRef.current;
    if (!track) return;
    const rect = track.getBoundingClientRect();
    if (rect.width <= 0) return;

    e.preventDefault();
    e.stopPropagation();

    cancelMoveRaf();
    dragTrackRectRef.current = rect;
    pointerIdRef.current = e.pointerId;
    isDraggingRef.current = true;
    footerReveal.setDragging(true);
    try {
      track.setPointerCapture(e.pointerId);
    } catch {
      // 容错
    }

    const ratio = pointerRatio(e.clientX, rect);
    const tooltip = computeTooltip(ratio);
    pendingTooltipVisualRef.current = tooltip;
    applyBarDom(ratio);
    applyTooltipDom(tooltip);
    setIsDragging(true);
    onPreviewChange?.(ratio);
  };

  const handlePointerMove = (e: React.PointerEvent<HTMLDivElement>) => {
    const track = trackRef.current;
    if (!track) return;

    if (isDraggingRef.current && pointerIdRef.current === e.pointerId) {
      e.preventDefault();
      e.stopPropagation();
      const rect = dragTrackRectRef.current;
      if (!rect || rect.width <= 0) return;
      pendingMoveRef.current = { type: "drag", clientX: e.clientX };
      if (moveRafRef.current === null) {
        moveRafRef.current = requestAnimationFrame(flushPendingMove);
      }
      return;
    }

    if (isDraggingRef.current || mobile || !isHoveredRef.current) return;
    if (!hoverTrackRectRef.current) {
      const rect = track.getBoundingClientRect();
      if (rect.width <= 0) return;
      hoverTrackRectRef.current = rect;
    }
    pendingMoveRef.current = { type: "hover", clientX: e.clientX };
    if (moveRafRef.current === null) {
      moveRafRef.current = requestAnimationFrame(flushPendingMove);
    }
  };

  const handlePointerUp = (e: React.PointerEvent<HTMLDivElement>) => {
    if (!isDraggingRef.current || pointerIdRef.current !== e.pointerId) return;
    e.preventDefault();
    e.stopPropagation();

    cancelMoveRaf();
    const track = trackRef.current;
    const rect = dragTrackRectRef.current ?? track?.getBoundingClientRect();
    dragTrackRectRef.current = null;

    const footerRect = footerRef.current?.getBoundingClientRect();
    const overFooter = footerRect
      ? e.clientX >= footerRect.left &&
        e.clientX <= footerRect.right &&
        e.clientY >= footerRect.top &&
        e.clientY <= footerRect.bottom
      : false;

    const nextHover = !mobile && overFooter;
    pointerIdRef.current = null;
    isDraggingRef.current = false;
    isHoveredRef.current = nextHover;
    if (!nextHover) {
      hoverTrackRectRef.current = null;
    }
    setIsDragging(false);
    setIsHovered(nextHover);
    footerReveal.setDragging(false);

    if (track) {
      try {
        track.releasePointerCapture(e.pointerId);
      } catch {
        // 容错
      }
    }
    hideTooltipDom();

    if (rect && rect.width > 0) {
      const ratio = pointerRatio(e.clientX, rect);
      commitSeek(ratio);
    }
    onPreviewChange?.(null);
  };

  const handlePointerCancel = (e: React.PointerEvent<HTMLDivElement>) => {
    if (pointerIdRef.current !== e.pointerId) return;
    const track = trackRef.current;
    abortDrag(true);
    if (track) {
      try {
        track.releasePointerCapture(e.pointerId);
      } catch {
        // 容错
      }
    }
  };

  const handleLostPointerCapture = (e: React.PointerEvent<HTMLDivElement>) => {
    if (pointerIdRef.current !== e.pointerId) return;
    abortDrag(true);
  };

  // 键盘无障碍跳页
  const handleKeyDown = (e: React.KeyboardEvent<HTMLDivElement>) => {
    if (isComposingKey(e.nativeEvent)) return;
    const current = activeRatio ?? 0;
    let step = 0;
    if ((e.key === "ArrowLeft" && !rtl) || (e.key === "ArrowRight" && rtl) || e.key === "ArrowDown") {
      step = -0.01;
    } else if (e.key === "ArrowRight" || e.key === "ArrowLeft" || e.key === "ArrowUp") {
      step = 0.01;
    } else if (e.key === "PageDown") {
      step = -0.05;
    } else if (e.key === "PageUp") {
      step = 0.05;
    } else if (e.key === "Home") {
      e.preventDefault();
      commitSeek(0);
      return;
    } else if (e.key === "End") {
      e.preventDefault();
      commitSeek(1);
      return;
    }
    if (step !== 0) {
      e.preventDefault();
      commitSeek(current + step);
    }
  };

  const densityLayoutKey = densityLayoutInput
    ? buildDensityLayoutKey({
        bookKey: densityLayoutInput.bookKey,
        fontSize: densityLayoutInput.fontSize,
        lineHeight: densityLayoutInput.lineHeight,
        margin: densityLayoutInput.margin,
        fontFamily: densityLayoutInput.fontFamily,
        writingMode: densityLayoutInput.writingMode,
        effectiveColumns: liveProgress.effectiveColumns,
        viewportWidth: viewportSize.width,
        viewportHeight: viewportSize.height,
      })
    : "";

  const currentChapterChars =
    chapterCounts &&
    chapterIndex >= 0 &&
    chapterIndex < chapterCounts.counts.length &&
    chapterCounts.linear[chapterIndex]
      ? chapterCounts.counts[chapterIndex].value
      : null;

  const currentChapterTotalPages = leafRange ? leafRange.total : pageCount;

  useEffect(() => {
    if (!densityLayoutInput || !densityLayoutKey) return;
    if (densityLayoutInput.isComic || densityLayoutInput.isPdf) return;
    if (readingMode !== "paginated" || !liveProgress.chapterReady) return;
    if (currentChapterChars === null) return;
    const next = recordChapterDensitySample(
      densityTrackerRef.current,
      densityLayoutKey,
      chapterIndex,
      currentChapterChars,
      currentChapterTotalPages,
    );
    if (next !== densityTrackerRef.current) {
      densityTrackerRef.current = next;
      if (activeProgressDisplayRef.current === "remainingPages") {
        setDensityVersion((version) => version + 1);
      }
    }
  }, [
    densityLayoutInput,
    densityLayoutKey,
    readingMode,
    liveProgress.chapterReady,
    chapterIndex,
    currentChapterChars,
    currentChapterTotalPages,
  ]);

  const activeDensityTracker =
    densityTrackerRef.current.layoutKey === densityLayoutKey
      ? densityTrackerRef.current
      : createDensityTracker(densityLayoutKey);

  const baselineCharsPerPage = useMemo(() => (
    densityLayoutInput
      ? estimateBaselineCharsPerPage({
          fontSize: densityLayoutInput.fontSize,
          lineHeight: densityLayoutInput.lineHeight,
          margin: densityLayoutInput.margin,
          effectiveColumns: liveProgress.effectiveColumns,
          viewportWidth: viewportSize.width,
          viewportHeight: viewportSize.height,
          cjk: densityLayoutInput.cjk,
        })
      : 500
  ), [densityLayoutInput, liveProgress.effectiveColumns, viewportSize.width, viewportSize.height]);

  const charsPerPage = useMemo(
    () => resolveCharsPerPage(activeDensityTracker, baselineCharsPerPage),
    [activeDensityTracker, baselineCharsPerPage],
  );

  const laterRemaining = useMemo(
    () => (activeProgressDisplay === "default"
      ? { complete: false, chars: 0, pages: 0, exactPages: false }
      : computeLaterChaptersRemaining(
          chapterCounts,
          chapterIndex,
          charsPerPage,
          activeDensityTracker.samples,
        )),
    [activeProgressDisplay, chapterCounts, chapterIndex, charsPerPage, activeDensityTracker.samples],
  );

  const remainingMetrics = activeProgressDisplay === "default"
    ? null
    : computeFooterRemainingMetrics({
        readingMode,
        currentPage,
        pageCount,
        leafRange,
        scrollProgress,
        atEnd: Boolean(scrubActual?.atEnd || (typeof bookProgressPct === "number" && bookProgressPct >= 100)),
        currentChapterChars,
        charsPerPage,
        later: laterRemaining,
        isComic: densityLayoutInput?.isComic,
        isPdf: densityLayoutInput?.isPdf,
        linearChapter: chapterNumber,
        linearTotal: chapterCount,
      });

  const wholeBookLabel = (): string => {
    if (!hasScrubMode) return `${Math.round(fallbackWholeBookPct)}%`;
    if (effectiveScrubActual) return `${labelProgressPct(effectiveScrubActual)}%`;
    if (activeRatio === null) return "…";
    const atEnd = typeof bookProgressPct === "number" && bookProgressPct >= 100;
    return `${atEnd ? 100 : Math.min(99, Math.round(activeRatio * 100))}%`;
  };

  // 极简微弱文案：支持在默认（本章页码+全书%）/ 剩余页数（C2 动态密度逐章估算）/ 剩余字数间切换。
  const textContent = (() => {
    const appendWholeBookFallback = (parts: string[]) => {
      if (mobile) {
        parts.push(t("footer.book", { progress: wholeBookLabel() }));
        return;
      }
      if (hasScrubMode) {
        if (effectiveScrubActual) {
          parts.push(t("footer.book", { progress: `${labelProgressPct(effectiveScrubActual)}%` }));
        } else if (activeRatio !== null) {
          const atEnd = typeof bookProgressPct === "number" && bookProgressPct >= 100;
          parts.push(t("footer.book", { progress: `${atEnd ? 100 : Math.min(99, Math.round(activeRatio * 100))}%` }));
        } else {
          parts.push(t("footer.preparing"));
        }
      } else {
        parts.push(t("footer.book", { progress: `${Math.round(fallbackWholeBookPct)}%` }));
      }
    };

    const appendDefaultChapterPart = (parts: string[]) => {
      if (readingMode === "scroll") {
        parts.push(t("footer.chapterPercent", { percent: currentChapterProgressPct }));
      } else if (leafRange) {
        if (leafRange.first === leafRange.last) {
          parts.push(t(mobile ? "footer.mobile.page" : "footer.page", { page: leafRange.first, total: leafRange.total }));
        } else {
          parts.push(t(mobile ? "footer.mobile.pageRange" : "footer.pageRange", { first: leafRange.first, last: leafRange.last, total: leafRange.total }));
        }
      } else {
        parts.push(t(mobile ? "footer.mobile.page" : "footer.page", { page: currentPage + 1, total: pageCount || 1 }));
      }
    };

    if (activeProgressDisplay === "remainingPages" && remainingMetrics) {
      if (remainingMetrics.physicalPage && remainingMetrics.bookRemainingPages !== null) {
        return t("footer.remaining.physicalPages", {
          current: remainingMetrics.physicalPage.current,
          total: remainingMetrics.physicalPage.total,
          remaining: remainingMetrics.bookRemainingPages,
        });
      }
      const parts: string[] = [];
      if (remainingMetrics.chapterRemainingPages !== null) {
        parts.push(t(
          mobile ? "footer.remaining.mobile.chapterPages" : "footer.remaining.chapterPages",
          { pages: remainingMetrics.chapterRemainingPages },
        ));
      } else {
        parts.push(t("footer.chapterPercent", { percent: currentChapterProgressPct }));
      }
      if (remainingMetrics.bookRemainingPages !== null) {
        parts.push(t(
          remainingMetrics.bookPagesExact ? "footer.remaining.bookPagesExact" : "footer.remaining.bookPagesApprox",
          { pages: remainingMetrics.bookRemainingPages },
        ));
      } else {
        appendWholeBookFallback(parts);
      }
      return parts.join(" · ");
    }

    if (activeProgressDisplay === "remainingChars" && remainingMetrics) {
      if (remainingMetrics.physicalPage && remainingMetrics.bookRemainingPages !== null) {
        return t("footer.remaining.physicalPages", {
          current: remainingMetrics.physicalPage.current,
          total: remainingMetrics.physicalPage.total,
          remaining: remainingMetrics.bookRemainingPages,
        });
      }
      const parts: string[] = [];
      if (remainingMetrics.chapterRemainingChars !== null) {
        parts.push(t(
          mobile ? "footer.remaining.mobile.chapterChars" : "footer.remaining.chapterChars",
          { chars: formatCharCount(remainingMetrics.chapterRemainingChars, locale) },
        ));
      } else {
        appendDefaultChapterPart(parts);
      }
      if (remainingMetrics.bookRemainingChars !== null) {
        parts.push(t("footer.remaining.bookChars", { chars: formatCharCount(remainingMetrics.bookRemainingChars, locale) }));
      } else {
        appendWholeBookFallback(parts);
      }
      return parts.join(" · ");
    }

    const parts: string[] = [];
    appendDefaultChapterPart(parts);
    if (!chapterNamed && chapterNumber !== null && chapterCount > 1) {
      parts.push(t(mobile ? "footer.mobile.chapters" : "footer.chapters", { current: chapterNumber, total: chapterCount }));
    }
    appendWholeBookFallback(parts);
    return parts.join(" · ");
  })();

  const isVisible = mobile
    ? toolsVisible
    : (!zenMode || footerReveal.revealed || isDragging);

  const chapterJumpButton = (side: "left" | "right") => {
    const previous = (side === "left") !== rtl;
    const step = previous ? -1 : 1;
    const label = t(previous ? "footer.chapter.previous" : "footer.chapter.next");
    let target: number | undefined;
    for (let i = chapterIndex + step; i >= 0 && i < totalChapters; i += step) {
      if (!linearSpine || chapterCount === 0 || linearSpine[i]) {
        target = i;
        break;
      }
    }
    return (
      <button
        type="button"
        className="whisper-chapter-jump"
        aria-label={label}
        title={label}
        disabled={target === undefined || !onSeekChapter}
        onClick={() => { if (target !== undefined) onSeekChapter?.(target); }}
      >
        <ChevronRightIcon size={20} style={side === "left" ? { transform: "scaleX(-1)" } : undefined} />
      </button>
    );
  };

  const islandExpanded = mobile
    ? (!mobilePanelOpen && (mobileIslandExpanded || isDragging))
    : desktopIslandExpanded;

  return (
    <>
      {/* 拖动专属全屏拦截罩：屏蔽所有其他选择、点击与交互，杜绝拖拽时抽搐或失焦 */}
      {isDragging && (
        <div
          className="whisper-drag-veil"
          aria-hidden="true"
        />
      )}

      {!mobile && zenMode && !ttsActive && !isVisible && (
        <div
          className="whisper-footer-reveal-sensor"
          aria-hidden="true"
          onMouseMove={handleDesktopApproachEngage}
        />
      )}

      <footer
        ref={footerRef}
        className={`whisper-footer${mobile ? " is-mobile" : ""}${isVisible ? " is-visible" : " is-hidden"}${desktopTtsYielded ? " is-tts-yielded" : ""}${desktopIslandExpanded ? " is-hovered" : ""}${islandExpanded ? " is-island-expanded" : " is-island-collapsed"}`}
        aria-hidden={desktopTtsYielded || undefined}
        onMouseEnter={mobile || ttsActive ? undefined : handleMouseEnter}
        onMouseLeave={mobile || ttsActive ? undefined : handleMouseLeave}
        onPointerDown={mobile ? undefined : () => { pointerDownInsideRef.current = true; }}
        onPointerUp={mobile ? undefined : () => { queueMicrotask(() => { pointerDownInsideRef.current = false; }); }}
        onFocus={mobile || ttsActive ? undefined : () => {
          // 鼠标点击内部按钮（如切换全书进度显示方式）不应像键盘 Tab 那样锁死灵动岛收起（#72）。
          if (pointerDownInsideRef.current) {
            pointerDownInsideRef.current = false;
            return;
          }
          isFocusedRef.current = true;
          clearPredictRetreatTimer();
          setDesktopPredicted(true);
          footerReveal.setFocused(true);
        }}
        onBlur={mobile ? undefined : (event) => {
          if (!event.currentTarget.contains(event.relatedTarget as Node | null)) {
            isFocusedRef.current = false;
            pointerDownInsideRef.current = false;
            footerReveal.setFocused(false);
            if (!isHoveredRef.current && !isDraggingRef.current) setDesktopPredicted(false);
          }
        }}
        role="contentinfo"
        aria-label={mobile ? t("footer.region.mobile") : t("footer.region.desktop")}
      >
        <div className={`whisper-island-surface${(onReturnBack || onReturnForward) ? " has-nav" : ""}`}>
          {/* 上层折叠进度轴抽屉（grid-template-rows 0fr ↔ 1fr 平滑变形，零卸载闪烁） */}
          <div className="whisper-scrubber-shelf">
            <div className="whisper-scrubber-shelf-inner">
              <div className="whisper-scrubber-wrap" dir={mobile ? "ltr" : undefined}>
                {mobile && chapterJumpButton("left")}
                <div
                  ref={trackRef}
                  className={`whisper-scrubber-track${isDragging ? " is-dragging" : ""}${rtl ? " is-rtl" : ""}`}
                  onPointerDown={handlePointerDown}
                  onPointerMove={handlePointerMove}
                  onPointerUp={handlePointerUp}
                  onPointerCancel={handlePointerCancel}
                  onLostPointerCapture={handleLostPointerCapture}
                  onKeyDown={handleKeyDown}
                  role="slider"
                  aria-label={t("footer.scrubber")}
                  aria-valuemin={0}
                  aria-valuemax={100}
                  aria-valuenow={Math.round(activePct)}
                  tabIndex={mobile && !islandExpanded ? -1 : 0}
                >
                  {/* 全书进度填色 */}
                  <div className="whisper-scrubber-rail">
                    <div
                      ref={fillRef}
                      className="whisper-scrubber-fill"
                      style={{ transform: `scaleX(${activeScale})` }}
                    />
                  </div>

                  {/* 章节刻度点（仅展示，点击穿透至 track 由单一 commit 入口提交） */}
                  {/* 章节过多时刻度挤成噪点且徒增 DOM 节点，只保留填色与滑块。 */}
                  {chapterTicks.length > 0 && chapterTicks.length <= (mobile ? MAX_VISIBLE_TICKS_MOBILE : MAX_VISIBLE_TICKS_DESKTOP) && chapterTicks.map((tick) => (
                    <div
                      key={tick.spineIndex}
                      className={`whisper-chapter-tick${tick.spineIndex === chapterIndex ? " current" : ""}`}
                      style={{ left: `${tick.positionPct}%` }}
                      title={tick.title}
                      aria-hidden="true"
                    />
                  ))}

                  {/* 滑块按钮（指示当前位置并可拖拽） */}
                  <div
                    ref={thumbSlotRef}
                    className="whisper-scrubber-thumb-slot"
                    style={{ transform: `translate3d(${activePct}%,0,0)` }}
                    aria-hidden="true"
                  >
                    <div
                      className={`whisper-scrubber-thumb${isDragging ? " is-dragging" : ""}`}
                    />
                  </div>
                </div>
                {mobile && chapterJumpButton("right")}

                {/* 悬停/拖拽预览浮窗提示 */}
                {(desktopIslandExpanded || isDragging) && (
                  <div
                    ref={attachTooltipSlot}
                    className="whisper-scrub-tooltip-slot"
                  >
                    <div
                      ref={attachTooltip}
                      className="whisper-scrub-tooltip"
                    />
                  </div>
                )}
              </div>

              {/* 手机端展开态专属跳转历史行：展示完整章名并限制宽度，不挤压底部进度条 (#84) */}
              {mobile && islandExpanded && (onReturnBack || onReturnForward) && (
                <div
                  className="whisper-island-history-row"
                  role="group"
                  aria-label={t("readerMisc.return.group")}
                >
                  {onReturnBack && (
                    <button
                      type="button"
                      className="whisper-island-nav-btn is-back is-history-chip whisper-island-return-btn"
                      onClick={(event) => {
                        event.stopPropagation();
                        onReturnBack();
                      }}
                      title={returnBackLabel ? t("readerMisc.return.backTo", { place: returnBackLabel }) : t("readerMisc.return.back")}
                      aria-label={returnBackLabel ? t("readerMisc.return.backTo", { place: returnBackLabel }) : t("readerMisc.return.back")}
                    >
                      <ArrowLeftIcon size={13} />
                      <span className="whisper-island-nav-label">{returnBackLabel || t("readerMisc.return.back")}</span>
                    </button>
                  )}
                  {onReturnForward && (
                    <button
                      type="button"
                      className="whisper-island-nav-btn is-forward is-history-chip"
                      onClick={(event) => {
                        event.stopPropagation();
                        onReturnForward();
                      }}
                      title={returnForwardLabel ? t("readerMisc.return.forwardTo", { place: returnForwardLabel }) : t("readerMisc.return.forward")}
                      aria-label={returnForwardLabel ? t("readerMisc.return.forwardTo", { place: returnForwardLabel }) : t("readerMisc.return.forward")}
                    >
                      <span className="whisper-island-nav-label">{returnForwardLabel || t("readerMisc.return.forward")}</span>
                      <ChevronRightIcon size={13} />
                    </button>
                  )}
                </div>
              )}
            </div>
          </div>

          {/* 统一灵动底行：收起态与展开态共居同一容器原地变形，手机端收起态用紧凑图标按钮，展开态让位给历史行 (#63/#84)。 */}
          <div className="whisper-meta-line whisper-island-bar">
            {mobile && !islandExpanded && onReturnBack && (
              <button
                type="button"
                className="whisper-island-nav-btn is-back is-compact-icon whisper-island-return-btn"
                onClick={(event) => {
                  event.stopPropagation();
                  onReturnBack();
                }}
                title={returnBackLabel ? t("readerMisc.return.backTo", { place: returnBackLabel }) : t("readerMisc.return.back")}
                aria-label={returnBackLabel ? t("readerMisc.return.backTo", { place: returnBackLabel }) : t("readerMisc.return.back")}
              >
                <ArrowLeftIcon size={14} />
              </button>
            )}

            {experimental && (
              <span className="whisper-experimental-badge" title={t("reader.pdf.experimental.hint")}>
                {t("reader.pdf.experimental")}
              </span>
            )}

            <button
              type="button"
              className={`whisper-calm-text${mobile ? " whisper-island-progress-btn" : ""}`}
              title={mobile && !islandExpanded ? t("footer.island.expand") : (chapterTitle || t("footer.display.cycleHint"))}
              aria-label={mobile && !islandExpanded
                ? `${textContent} — ${t("footer.island.expand")}`
                : `${textContent} — ${t("footer.display.cycleHint")}`}
              aria-expanded={mobile ? islandExpanded : undefined}
              onClick={(event) => {
                event.stopPropagation();
                if (mobile && !islandExpanded) {
                  setMobileIslandExpanded(true);
                  return;
                }
                if (propProgressDisplay === undefined) {
                  setStoredProgressDisplay(nextFooterProgressDisplay(activeProgressDisplay));
                }
                if (!mobile && event.detail > 0) {
                  isFocusedRef.current = false;
                  footerReveal.setFocused(false);
                  event.currentTarget.blur();
                }
              }}
            >
              <span className="whisper-island-progress-text">{textContent}</span>
            </button>

            {!mobile && islandExpanded && onReturnBack && (
              <button
                type="button"
                className="whisper-island-nav-btn is-back whisper-island-return-btn"
                onClick={(event) => {
                  event.stopPropagation();
                  if (event.detail > 0) {
                    isFocusedRef.current = false;
                    footerReveal.setFocused(false);
                    event.currentTarget.blur();
                  }
                  onReturnBack();
                }}
                title={returnBackLabel ? t("readerMisc.return.backTo", { place: returnBackLabel }) : t("footer.island.return")}
              >
                <ArrowLeftIcon size={12} />
                <span className="whisper-island-nav-label">{t("footer.island.return")}</span>
              </button>
            )}

            {!mobile && islandExpanded && onReturnForward && (
              <button
                type="button"
                className="whisper-island-nav-btn is-forward"
                onClick={(event) => {
                  event.stopPropagation();
                  if (event.detail > 0) {
                    isFocusedRef.current = false;
                    footerReveal.setFocused(false);
                    event.currentTarget.blur();
                  }
                  onReturnForward();
                }}
                title={returnForwardLabel ? t("readerMisc.return.forwardTo", { place: returnForwardLabel }) : t("readerMisc.return.forward")}
              >
                <span className="whisper-island-nav-label">{returnForwardLabel || t("readerMisc.return.forward")}</span>
                <ChevronRightIcon size={12} />
              </button>
            )}

            {mobile && !islandExpanded && onReturnForward && (
              <button
                type="button"
                className="whisper-island-nav-btn is-forward is-compact-icon"
                onClick={(event) => {
                  event.stopPropagation();
                  onReturnForward();
                }}
                title={returnForwardLabel ? t("readerMisc.return.forwardTo", { place: returnForwardLabel }) : t("readerMisc.return.forward")}
                aria-label={returnForwardLabel ? t("readerMisc.return.forwardTo", { place: returnForwardLabel }) : t("readerMisc.return.forward")}
              >
                <ChevronRightIcon size={14} />
              </button>
            )}

            {statusAccessory}

            {mobile && (
              <button
                type="button"
                className="whisper-island-toggle-btn"
                aria-expanded={islandExpanded}
                aria-label={islandExpanded ? t("footer.island.collapse") : t("footer.island.expand")}
                title={islandExpanded ? t("footer.island.collapse") : t("footer.island.expand")}
                onClick={(event) => {
                  event.stopPropagation();
                  setMobileIslandExpanded(!islandExpanded);
                }}
              >
                <ChevronDownIcon size={14} className="whisper-island-toggle-chevron" />
              </button>
            )}
          </div>

          {/* 手机端收起态全宽 3px 只读视觉进度条（防误触，展开后平滑收起让位给上方可拖滑块 #84） */}
          {mobile && (
            <div
              className={`whisper-island-readonly-bar${rtl ? " is-rtl" : ""}`}
              aria-hidden="true"
            >
              <div
                ref={readonlyFillRef}
                className="whisper-island-readonly-fill"
                style={{ transform: `scaleX(${activeScale})` }}
              />
            </div>
          )}
        </div>

        {/* 手机/平板触摸底部动作行；由 App 与顶栏共用 toolsVisible。 */}
        {mobile && (
          <nav className="mobile-reader-actions" aria-label={t("footer.actions")}>
            <button
              type="button"
              className={`mobile-reader-action${sidebarOpen ? " active" : ""}`}
              onClick={onToggleSidebar}
              aria-label={t("footer.action.toc.label")}
              aria-expanded={sidebarOpen}
              disabled={!onToggleSidebar}
            >
              <ReaderBarContentsIcon size={19} />
              <span>{t("footer.action.toc")}</span>
            </button>
            <button
              type="button"
              className={`mobile-reader-action${searchOpen ? " active" : ""}`}
              onClick={onOpenSearch}
              aria-label={t("footer.action.search.label")}
              aria-expanded={searchOpen}
              disabled={!onOpenSearch}
            >
              <SearchIcon size={19} />
              <span>{t("footer.action.search")}</span>
            </button>
            <button
              type="button"
              className={`mobile-reader-action${appearanceOpen ? " active" : ""}`}
              onClick={onToggleAppearance}
              aria-label={t("footer.action.layout.label")}
              aria-expanded={appearanceOpen}
              disabled={!onToggleAppearance}
            >
              <span className="mobile-reader-aa" aria-hidden="true">Aa</span>
              <span>{t("footer.action.layout")}</span>
            </button>
            <button
              type="button"
              className={`mobile-reader-action${moreOpen ? " active" : ""}`}
              onClick={onOpenMore}
              aria-label={t("footer.action.more.label")}
              aria-expanded={moreOpen}
              disabled={!onOpenMore}
            >
              <MenuHamburgerIcon size={19} />
              <span>{t("footer.action.more")}</span>
            </button>
          </nav>
        )}
      </footer>
    </>
  );
};
