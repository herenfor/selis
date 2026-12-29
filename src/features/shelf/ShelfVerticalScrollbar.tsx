import { useCallback, useEffect, useRef, type PointerEvent as ReactPointerEvent, type RefObject } from "react";
import "./shelfVerticalScrollbar.css";

const IDLE_HIDE_MS = 1400;
const MIN_THUMB_PX = 32;
const TRACK_TOP_GAP_PX = 6;

export interface ScrollbarMetrics {
  readonly overflow: boolean;
  readonly thumbHeight: number;
  readonly thumbTop: number;
  readonly maxScroll: number;
  readonly maxTravel: number;
  readonly percent: number;
}

/** Pure geometry calculation for an overlay vertical scrollbar thumb. */
export function computeScrollbarMetrics(input: {
  scrollTop: number;
  scrollHeight: number;
  clientHeight: number;
  trackHeight: number;
  minThumbPx?: number;
}): ScrollbarMetrics {
  const maxScroll = Math.max(0, input.scrollHeight - input.clientHeight);
  if (maxScroll <= 1 || input.clientHeight <= 0 || input.trackHeight <= 0) {
    return { overflow: false, thumbHeight: 0, thumbTop: 0, maxScroll: 0, maxTravel: 0, percent: 0 };
  }
  const minThumb = Math.min(input.trackHeight, Math.max(16, input.minThumbPx ?? MIN_THUMB_PX));
  const rawThumb = (input.clientHeight / input.scrollHeight) * input.trackHeight;
  const thumbHeight = Math.min(input.trackHeight, Math.max(minThumb, Math.round(rawThumb)));
  const maxTravel = Math.max(0, input.trackHeight - thumbHeight);
  const ratio = Math.min(1, Math.max(0, input.scrollTop / maxScroll));
  const thumbTop = Math.round(ratio * maxTravel);
  return {
    overflow: true,
    thumbHeight,
    thumbTop,
    maxScroll,
    maxTravel,
    percent: Math.round(ratio * 100),
  };
}

/** Map a thumb top offset (px inside the track) back to a clamped `scrollTop`. */
export function scrollTopForThumbTop(thumbTop: number, maxTravel: number, maxScroll: number): number {
  if (maxTravel <= 0 || maxScroll <= 0) return 0;
  const clamped = Math.min(maxTravel, Math.max(0, thumbTop));
  return (clamped / maxTravel) * maxScroll;
}

export interface ShelfVerticalScrollbarProps {
  readonly containerRef: RefObject<HTMLDivElement | null>;
  readonly hidden?: boolean;
  /** Changes when shelf mode, item count, or loading state changes so observers rebind cleanly. */
  readonly layoutKey?: string;
}

/**
 * Interactive auto-fading vertical overlay scrollbar for desktop shelf views (#77).
 * Keeps native scrollbars hidden (zero layout shift) while providing thumb drag,
 * click-to-jump on track, wheel pass-through, and smooth idle fade-out with zero
 * React re-renders during scroll.
 */
export function ShelfVerticalScrollbar({ containerRef, hidden = false, layoutKey }: ShelfVerticalScrollbarProps) {
  const trackRef = useRef<HTMLDivElement | null>(null);
  const thumbRef = useRef<HTMLDivElement | null>(null);
  const metricsRef = useRef<ScrollbarMetrics>({
    overflow: false,
    thumbHeight: 0,
    thumbTop: 0,
    maxScroll: 0,
    maxTravel: 0,
    percent: 0,
  });
  const dragRef = useRef<{
    pointerId: number;
    startClientY: number;
    startThumbTop: number;
  } | null>(null);
  const hoveredRef = useRef(false);
  const hideTimerRef = useRef<number | null>(null);

  const clearHideTimer = useCallback(() => {
    if (hideTimerRef.current !== null) {
      window.clearTimeout(hideTimerRef.current);
      hideTimerRef.current = null;
    }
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

  const endDrag = useCallback((pointerId?: number, options?: { scheduleIdleHide?: boolean; track?: HTMLDivElement | null }) => {
    const drag = dragRef.current;
    const track = options?.track ?? trackRef.current;
    if (drag) {
      if (pointerId !== undefined && drag.pointerId !== pointerId) return;
      dragRef.current = null;
      if (track) {
        delete track.dataset.dragging;
        try {
          if (track.hasPointerCapture?.(drag.pointerId)) track.releasePointerCapture(drag.pointerId);
        } catch {
          /* noop */
        }
      }
      if (options?.scheduleIdleHide !== false) scheduleHide();
      return;
    }
    if (pointerId === undefined && track) {
      delete track.dataset.dragging;
    }
  }, [scheduleHide]);

  useEffect(() => {
    if (hidden) return;
    const container = containerRef.current;
    const track = trackRef.current;
    const thumb = thumbRef.current;
    if (!container || !track || !thumb) return;

    let rafId = 0;
    let observedContent: HTMLElement | null = null;

    const resizeObserver = typeof ResizeObserver !== "undefined"
      ? new ResizeObserver(() => scheduleSync())
      : null;

    const rebindObserved = () => {
      if (!resizeObserver) return;
      const nextContent = container.querySelector<HTMLElement>(".shelf-book-prefix, .shelf-table-view");
      if (nextContent !== observedContent) {
        if (observedContent) resizeObserver.unobserve(observedContent);
        if (nextContent) resizeObserver.observe(nextContent);
        observedContent = nextContent;
      }
    };

    const sync = () => {
      rafId = 0;
      rebindObserved();
      // 顶栏（.shelf-head-zen）与选页条（.shelf-tab-pick）位于 .shelf-view 上方兄弟位置，
      // 直接以 container.offsetTop + TRACK_TOP_GAP_PX 避开上方固定条，绝不叠压顶栏按钮。
      const topInset = Math.max(TRACK_TOP_GAP_PX, Math.round((container.offsetTop || 0) + TRACK_TOP_GAP_PX));
      track.style.setProperty("--shelf-sb-top", `${topInset}px`);

      const trackHeight = track.clientHeight || Math.max(0, container.clientHeight - TRACK_TOP_GAP_PX - 8);
      const next = computeScrollbarMetrics({
        scrollTop: container.scrollTop,
        scrollHeight: container.scrollHeight,
        clientHeight: container.clientHeight,
        trackHeight,
      });
      metricsRef.current = next;

      if (!next.overflow) {
        delete track.dataset.overflow;
        delete track.dataset.visible;
        thumb.style.height = "0px";
        thumb.style.transform = "translate3d(0, 0, 0)";
        track.setAttribute("aria-valuenow", "0");
        return;
      }

      track.dataset.overflow = "true";
      thumb.style.height = `${next.thumbHeight}px`;
      thumb.style.transform = `translate3d(0, ${next.thumbTop}px, 0)`;
      track.setAttribute("aria-valuenow", String(next.percent));
    };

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
      if (metricsRef.current.overflow) {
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

    resizeObserver?.observe(container);
    sync();
    if (track.dataset.visible === "true") scheduleHide();
    container.addEventListener("scroll", onScroll, { passive: true });
    track.addEventListener("wheel", onWheel, { passive: false });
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
      endDrag(undefined, { scheduleIdleHide: false, track });
      clearHideTimer();
      hoveredRef.current = false;
      delete track.dataset.hovered;
      container.removeEventListener("scroll", onScroll);
      track.removeEventListener("wheel", onWheel);
      window.removeEventListener("resize", scheduleSync);
      resizeObserver?.disconnect();
      mutationObserver?.disconnect();
    };
  }, [clearHideTimer, containerRef, endDrag, hidden, layoutKey, scheduleHide]);

  if (hidden) return null;

  const beginDrag = (pointerId: number, startClientY: number, startThumbTop: number) => {
    const track = trackRef.current;
    if (!track) return;
    if (dragRef.current && dragRef.current.pointerId !== pointerId) {
      endDrag(dragRef.current.pointerId, { scheduleIdleHide: false });
    }
    dragRef.current = { pointerId, startClientY, startThumbTop };
    track.dataset.dragging = "true";
    track.dataset.visible = "true";
    clearHideTimer();
    try {
      track.setPointerCapture(pointerId);
    } catch {
      /* Synthetic pointer events in tests may not support capture */
    }
  };

  const handleTrackPointerDown = (event: ReactPointerEvent<HTMLDivElement>) => {
    if (event.button !== 0) return;
    const container = containerRef.current;
    const track = trackRef.current;
    const metrics = metricsRef.current;
    if (!container || !track || !metrics.overflow) return;

    event.preventDefault();
    event.stopPropagation();

    const targetIsThumb = event.target === thumbRef.current;
    if (targetIsThumb) {
      beginDrag(event.pointerId, event.clientY, metrics.thumbTop);
      return;
    }

    // Track click: jump so the thumb centers at the clicked Y, then allow immediate drag.
    const rect = track.getBoundingClientRect();
    const clickY = event.clientY - rect.top;
    const targetThumbTop = Math.min(metrics.maxTravel, Math.max(0, clickY - metrics.thumbHeight / 2));
    container.scrollTop = scrollTopForThumbTop(targetThumbTop, metrics.maxTravel, metrics.maxScroll);
    beginDrag(event.pointerId, event.clientY, targetThumbTop);
  };

  const handleTrackPointerMove = (event: ReactPointerEvent<HTMLDivElement>) => {
    const drag = dragRef.current;
    if (!drag || drag.pointerId !== event.pointerId) return;
    const container = containerRef.current;
    const metrics = metricsRef.current;
    if (!container || !metrics.overflow) return;

    event.preventDefault();
    const nextThumbTop = drag.startThumbTop + (event.clientY - drag.startClientY);
    container.scrollTop = scrollTopForThumbTop(nextThumbTop, metrics.maxTravel, metrics.maxScroll);
  };

  return (
    <div
      ref={trackRef}
      className="shelf-vscroll-track"
      role="scrollbar"
      aria-orientation="vertical"
      aria-valuemin={0}
      aria-valuemax={100}
      aria-valuenow={0}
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
      <div ref={thumbRef} className="shelf-vscroll-thumb" />
    </div>
  );
}
