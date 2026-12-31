import {
  useCallback,
  useEffect,
  useRef,
  type PointerEvent as ReactPointerEvent,
  type RefObject,
  type TouchEvent as ReactTouchEvent,
} from "react";
import {
  DEFAULT_MIN_THUMB_PX,
  TOUCH_MIN_THUMB_PX,
  computeScrollbarMetrics,
  scrollTopForThumbTop,
  type ScrollbarMetrics,
} from "./controls/verticalScrollbarMath";

const IDLE_HIDE_MS = 1500;
const TRACK_INSET_PX = 4;
const OVERFLOW_THRESHOLD_PX = 8;
const DEFAULT_BUBBLE_HEIGHT_PX = 40;

export interface TocScrollbarLabel {
  readonly title: string;
  readonly indexText: string;
}

export type TocScrollbarLabelResolver = (scrollTop: number) => TocScrollbarLabel | null;

export interface SidebarTocScrollbarProps {
  readonly containerRef: RefObject<HTMLDivElement | null>;
  /** Whether the TOC pane is currently active and visible. */
  readonly live?: boolean;
  /** Offset away from `.sidebar-dock-resize` when docked on the left with resize enabled. */
  readonly dockInset?: boolean;
  /** Explicit touch-mode override; defaults to `.app[data-touch-ui="true"]` / `(pointer: coarse)`. */
  readonly touch?: boolean;
  /** Changes when visible TOC rows or layout geometry changes so metrics resync cleanly. */
  readonly layoutKey?: string;
  /** Resolves the live scrub bubble chapter label for a given `scrollTop` with zero React re-renders. */
  readonly resolveLabel?: TocScrollbarLabelResolver;
}

/** Binary search the TOC row index whose vertical span `[offsets[i], offsets[i + 1])` contains `y`. */
export function findTocRowIndexAtOffset(offsets: readonly number[], y: number): number {
  const count = offsets.length - 1;
  if (count <= 0) return -1;
  if (!Number.isFinite(y) || y <= 0) return 0;
  if (y >= offsets[count]) return count - 1;
  let lo = 0;
  let hi = count - 1;
  while (lo < hi) {
    const mid = (lo + hi + 1) >>> 1;
    if (offsets[mid] <= y) lo = mid;
    else hi = mid - 1;
  }
  return lo;
}

function isTouchScrollbarMode(track: HTMLElement, explicitTouch?: boolean): boolean {
  if (explicitTouch !== undefined) return explicitTouch;
  if (track.closest?.('.app[data-touch-ui="true"]')) return true;
  try {
    return Boolean(window.matchMedia?.("(pointer: coarse)")?.matches);
  } catch {
    return false;
  }
}

const EMPTY_METRICS: ScrollbarMetrics = {
  overflow: false,
  thumbHeight: 0,
  thumbTop: 0,
  maxScroll: 0,
  maxTravel: 0,
  percent: 0,
};

/**
 * Touch + mouse draggable vertical overlay scrollbar for the TOC pane (#84).
 * Uses direct DOM ref mutations during scroll & drag (zero React re-renders per frame),
 * wide coarse-pointer hit targets, gesture-conflict isolation from sidebar swipe, and a
 * floating live chapter scrub preview pill.
 */
export function SidebarTocScrollbar({
  containerRef,
  live = true,
  dockInset = false,
  touch,
  layoutKey,
  resolveLabel,
}: SidebarTocScrollbarProps) {
  const trackRef = useRef<HTMLDivElement | null>(null);
  const thumbRef = useRef<HTMLDivElement | null>(null);
  const bubbleRef = useRef<HTMLDivElement | null>(null);
  const bubbleTitleRef = useRef<HTMLSpanElement | null>(null);
  const bubbleIndexRef = useRef<HTMLSpanElement | null>(null);
  const resolveLabelRef = useRef(resolveLabel);
  resolveLabelRef.current = resolveLabel;

  const metricsRef = useRef<ScrollbarMetrics>(EMPTY_METRICS);
  const syncNowRef = useRef<(() => ScrollbarMetrics) | null>(null);
  const dragRef = useRef<{
    pointerId: number;
    startClientY: number;
    startThumbTop: number;
    trackHeight: number;
    bubbleHeight: number;
  } | null>(null);
  const hoveredRef = useRef(false);
  const hideTimerRef = useRef<number | null>(null);
  const wasLiveRef = useRef(false);
  const openFlashPendingRef = useRef(false);

  const clearHideTimer = useCallback(() => {
    if (hideTimerRef.current !== null) {
      window.clearTimeout(hideTimerRef.current);
      hideTimerRef.current = null;
    }
  }, []);

  const hideBubble = useCallback(() => {
    const bubble = bubbleRef.current;
    if (bubble) delete bubble.dataset.visible;
  }, []);

  const scheduleHide = useCallback(() => {
    clearHideTimer();
    if (hoveredRef.current || dragRef.current) return;
    hideTimerRef.current = window.setTimeout(() => {
      hideTimerRef.current = null;
      const track = trackRef.current;
      if (track && !hoveredRef.current && !dragRef.current) {
        delete track.dataset.visible;
      }
    }, IDLE_HIDE_MS);
  }, [clearHideTimer]);

  const endDrag = useCallback((
    pointerId?: number,
    options?: { scheduleIdleHide?: boolean; track?: HTMLDivElement | null },
  ) => {
    const drag = dragRef.current;
    const track = options?.track ?? trackRef.current;
    if (drag) {
      if (pointerId !== undefined && drag.pointerId !== pointerId) return;
      dragRef.current = null;
      hideBubble();
      if (track) {
        delete track.dataset.dragging;
        try {
          if (track.hasPointerCapture?.(drag.pointerId)) track.releasePointerCapture(drag.pointerId);
        } catch {
          /* Synthetic pointer events in tests may not support capture */
        }
      }
      if (options?.scheduleIdleHide !== false) scheduleHide();
      return;
    }
    if (pointerId === undefined) {
      hideBubble();
      if (track) delete track.dataset.dragging;
    }
  }, [hideBubble, scheduleHide]);

  const updateBubble = useCallback((
    scrollTop: number,
    thumbTop: number,
    metrics: ScrollbarMetrics,
    cachedTrackHeight?: number,
    cachedBubbleHeight?: number,
  ) => {
    const bubble = bubbleRef.current;
    const titleEl = bubbleTitleRef.current;
    const indexEl = bubbleIndexRef.current;
    if (!bubble || !titleEl || !indexEl) return;
    const resolver = resolveLabelRef.current;
    if (!resolver) {
      delete bubble.dataset.visible;
      return;
    }
    const label = resolver(scrollTop);
    if (!label) {
      delete bubble.dataset.visible;
      return;
    }
    if (titleEl.textContent !== label.title) titleEl.textContent = label.title;
    if (indexEl.textContent !== label.indexText) indexEl.textContent = label.indexText;
    const trackHeight = cachedTrackHeight || trackRef.current?.clientHeight || (metrics.maxTravel + metrics.thumbHeight);
    const bubbleHeight = cachedBubbleHeight || bubble.offsetHeight || DEFAULT_BUBBLE_HEIGHT_PX;
    const maxBubbleY = Math.max(0, trackHeight - bubbleHeight);
    const bubbleY = Math.round(
      Math.min(maxBubbleY, Math.max(0, thumbTop + metrics.thumbHeight / 2 - bubbleHeight / 2)),
    );
    bubble.style.transform = `translate3d(0, ${bubbleY}px, 0)`;
    bubble.dataset.visible = "true";
  }, []);

  const paintThumbPosition = useCallback((thumbTop: number, scrollTop: number, metrics: ScrollbarMetrics) => {
    const track = trackRef.current;
    const thumb = thumbRef.current;
    if (!track || !thumb) return;
    const roundedThumbTop = Math.round(Math.min(metrics.maxTravel, Math.max(0, thumbTop)));
    const percent = metrics.maxScroll > 0
      ? Math.round(Math.min(1, Math.max(0, scrollTop / metrics.maxScroll)) * 100)
      : 0;
    metricsRef.current = {
      ...metrics,
      thumbTop: roundedThumbTop,
      percent,
    };
    thumb.style.transform = `translate3d(0, ${roundedThumbTop}px, 0)`;
    track.setAttribute("aria-valuenow", String(percent));
  }, []);

  useEffect(() => {
    const track = trackRef.current;
    if (!live) {
      wasLiveRef.current = false;
      openFlashPendingRef.current = false;
      endDrag(undefined, { scheduleIdleHide: false, track });
      clearHideTimer();
      hoveredRef.current = false;
      if (track) {
        delete track.dataset.hovered;
        delete track.dataset.visible;
      }
      return;
    }

    if (!wasLiveRef.current) {
      wasLiveRef.current = true;
      openFlashPendingRef.current = true;
    }

    const container = containerRef.current;
    const thumb = thumbRef.current;
    if (!container || !track || !thumb) return;

    let rafId = 0;
    let observedContent: Element | null = null;

    const resizeObserver = typeof ResizeObserver !== "undefined"
      ? new ResizeObserver(() => scheduleSync())
      : null;

    const rebindObserved = () => {
      if (!resizeObserver) return;
      const nextContent = container.firstElementChild;
      if (nextContent !== observedContent) {
        if (observedContent) resizeObserver.unobserve(observedContent);
        if (nextContent) resizeObserver.observe(nextContent);
        observedContent = nextContent;
      }
    };

    const sync = (): ScrollbarMetrics => {
      if (rafId && typeof cancelAnimationFrame === "function") cancelAnimationFrame(rafId);
      rafId = 0;
      rebindObserved();
      const topInset = Math.max(TRACK_INSET_PX, Math.round((container.offsetTop || 0) + TRACK_INSET_PX));
      track.style.setProperty("--toc-sb-top", `${topInset}px`);

      const trackHeight = track.clientHeight || Math.max(0, container.clientHeight - TRACK_INSET_PX * 2);
      const minThumbHeight = isTouchScrollbarMode(track, touch) ? TOUCH_MIN_THUMB_PX : DEFAULT_MIN_THUMB_PX;
      const next = computeScrollbarMetrics({
        scrollTop: container.scrollTop,
        scrollHeight: container.scrollHeight,
        clientHeight: container.clientHeight,
        trackHeight,
        minThumbHeight,
        overflowThresholdPx: OVERFLOW_THRESHOLD_PX,
      });
      metricsRef.current = next;

      if (!next.overflow) {
        delete track.dataset.overflow;
        delete track.dataset.visible;
        track.setAttribute("aria-hidden", "true");
        thumb.style.height = "0px";
        thumb.style.transform = "translate3d(0, 0, 0)";
        track.setAttribute("aria-valuenow", "0");
        return next;
      }

      track.dataset.overflow = "true";
      track.removeAttribute("aria-hidden");
      thumb.style.height = `${next.thumbHeight}px`;
      thumb.style.transform = `translate3d(0, ${next.thumbTop}px, 0)`;
      track.setAttribute("aria-valuenow", String(next.percent));

      if (openFlashPendingRef.current) {
        openFlashPendingRef.current = false;
        track.dataset.visible = "true";
        scheduleHide();
      }
      return next;
    };
    syncNowRef.current = sync;

    const scheduleSync = () => {
      if (typeof requestAnimationFrame !== "function") {
        sync();
        return;
      }
      if (rafId) return;
      rafId = requestAnimationFrame(sync);
    };

    const onScroll = () => {
      scheduleSync();
      const hasOverflow = metricsRef.current.overflow
        || (container.scrollHeight - container.clientHeight > OVERFLOW_THRESHOLD_PX);
      if (hasOverflow) {
        track.dataset.visible = "true";
        scheduleHide();
      }
    };

    const onWheel = (event: WheelEvent) => {
      if (!metricsRef.current.overflow) return;
      const delta = event.deltaMode === 1 ? event.deltaY * 16 : event.deltaY;
      if (delta === 0) return;
      event.preventDefault();
      container.scrollTop += delta;
      track.dataset.visible = "true";
      scheduleHide();
    };

    const onNativeTouchStart = (event: TouchEvent) => {
      event.stopPropagation();
    };

    resizeObserver?.observe(container);
    sync();
    container.addEventListener("scroll", onScroll, { passive: true });
    track.addEventListener("wheel", onWheel, { passive: false });
    track.addEventListener("touchstart", onNativeTouchStart, { passive: true });
    window.addEventListener("resize", scheduleSync);

    const mutationObserver = typeof MutationObserver !== "undefined"
      ? new MutationObserver(() => {
          rebindObserved();
          scheduleSync();
        })
      : null;
    mutationObserver?.observe(container, { childList: true });

    return () => {
      if (rafId && typeof cancelAnimationFrame === "function") cancelAnimationFrame(rafId);
      syncNowRef.current = null;
      endDrag(undefined, { scheduleIdleHide: false, track });
      clearHideTimer();
      hoveredRef.current = false;
      delete track.dataset.hovered;
      container.removeEventListener("scroll", onScroll);
      track.removeEventListener("wheel", onWheel);
      track.removeEventListener("touchstart", onNativeTouchStart);
      window.removeEventListener("resize", scheduleSync);
      resizeObserver?.disconnect();
      mutationObserver?.disconnect();
    };
  }, [clearHideTimer, containerRef, endDrag, layoutKey, live, scheduleHide, touch]);

  const beginDrag = (
    pointerId: number,
    startClientY: number,
    startThumbTop: number,
    scrollTop: number,
    metrics: ScrollbarMetrics,
  ) => {
    const track = trackRef.current;
    if (!track) return;
    if (dragRef.current && dragRef.current.pointerId !== pointerId) {
      endDrag(dragRef.current.pointerId, { scheduleIdleHide: false });
    }
    const trackHeight = track.clientHeight || (metrics.maxTravel + metrics.thumbHeight);
    const bubbleHeight = bubbleRef.current?.offsetHeight || DEFAULT_BUBBLE_HEIGHT_PX;
    dragRef.current = { pointerId, startClientY, startThumbTop, trackHeight, bubbleHeight };
    track.dataset.dragging = "true";
    track.dataset.visible = "true";
    clearHideTimer();
    try {
      track.setPointerCapture(pointerId);
    } catch {
      /* Synthetic pointer events in tests may not support capture */
    }
    updateBubble(scrollTop, startThumbTop, metrics, trackHeight, bubbleHeight);
  };

  const handleTouchStart = (event: ReactTouchEvent<HTMLDivElement>) => {
    event.stopPropagation();
  };

  const handleTrackPointerDown = (event: ReactPointerEvent<HTMLDivElement>) => {
    if (event.button !== 0) return;
    const container = containerRef.current;
    const track = trackRef.current;
    if (!container || !track) return;
    const metrics = syncNowRef.current ? syncNowRef.current() : metricsRef.current;
    if (!metrics.overflow) return;

    event.preventDefault();
    event.stopPropagation();

    const rect = track.getBoundingClientRect();
    const clickY = event.clientY - rect.top;
    const hitThumbZone = event.target === thumbRef.current
      || (rect.height > 0 && clickY >= metrics.thumbTop && clickY <= metrics.thumbTop + metrics.thumbHeight);

    if (hitThumbZone) {
      beginDrag(event.pointerId, event.clientY, metrics.thumbTop, container.scrollTop, metrics);
      return;
    }

    // Track tap/click: immediately jump so the thumb centers at the tapped Y and begin dragging.
    const targetThumbTop = Math.min(metrics.maxTravel, Math.max(0, clickY - metrics.thumbHeight / 2));
    const targetScrollTop = scrollTopForThumbTop(targetThumbTop, metrics.maxTravel, metrics.maxScroll);
    container.scrollTop = targetScrollTop;
    paintThumbPosition(targetThumbTop, targetScrollTop, metrics);
    beginDrag(event.pointerId, event.clientY, targetThumbTop, targetScrollTop, metricsRef.current);
  };

  const handleTrackPointerMove = (event: ReactPointerEvent<HTMLDivElement>) => {
    const drag = dragRef.current;
    if (!drag || drag.pointerId !== event.pointerId) return;
    const container = containerRef.current;
    const metrics = metricsRef.current;
    if (!container || !metrics.overflow) return;

    event.preventDefault();
    event.stopPropagation();

    const nextThumbTop = Math.min(
      metrics.maxTravel,
      Math.max(0, drag.startThumbTop + (event.clientY - drag.startClientY)),
    );
    const nextScrollTop = scrollTopForThumbTop(nextThumbTop, metrics.maxTravel, metrics.maxScroll);
    container.scrollTop = nextScrollTop;
    paintThumbPosition(nextThumbTop, nextScrollTop, metrics);
    updateBubble(nextScrollTop, nextThumbTop, metricsRef.current, drag.trackHeight, drag.bubbleHeight);
  };

  return (
    <div
      ref={trackRef}
      className={`sidebar-toc-vscroll-track${dockInset ? " is-dock-inset" : ""}`}
      role="scrollbar"
      aria-orientation="vertical"
      aria-valuemin={0}
      aria-valuemax={100}
      aria-valuenow={0}
      aria-hidden="true"
      data-sheet-drag="off"
      onTouchStart={handleTouchStart}
      onPointerEnter={() => {
        hoveredRef.current = true;
        const track = trackRef.current;
        if (track && metricsRef.current.overflow) {
          track.dataset.hovered = "true";
          track.dataset.visible = "true";
          clearHideTimer();
        }
      }}
      onPointerLeave={() => {
        hoveredRef.current = false;
        const track = trackRef.current;
        if (track) delete track.dataset.hovered;
        scheduleHide();
      }}
      onPointerDown={handleTrackPointerDown}
      onPointerMove={handleTrackPointerMove}
      onPointerUp={(e) => endDrag(e.pointerId)}
      onPointerCancel={(e) => endDrag(e.pointerId)}
      onLostPointerCapture={(e) => endDrag(e.pointerId)}
    >
      <div ref={thumbRef} className="sidebar-toc-vscroll-thumb" data-sheet-drag="off" />
      <div ref={bubbleRef} className="sidebar-toc-vscroll-bubble" aria-hidden="true">
        <span ref={bubbleTitleRef} className="sidebar-toc-vscroll-bubble-title" />
        <span ref={bubbleIndexRef} className="sidebar-toc-vscroll-bubble-index" />
      </div>
    </div>
  );
}
