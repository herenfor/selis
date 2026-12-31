export const DEFAULT_MIN_THUMB_PX = 32;
export const TOUCH_MIN_THUMB_PX = 44;

export interface ScrollbarMetrics {
  readonly overflow: boolean;
  readonly thumbHeight: number;
  readonly thumbTop: number;
  readonly maxScroll: number;
  readonly maxTravel: number;
  readonly percent: number;
}

export interface ComputeScrollbarMetricsInput {
  readonly scrollTop: number;
  readonly scrollHeight: number;
  readonly clientHeight: number;
  readonly trackHeight: number;
  /** Minimum grabbable thumb height in CSS pixels (preferred name). */
  readonly minThumbHeight?: number;
  /** Alias for `minThumbHeight`, kept for compatibility with existing callers. */
  readonly minThumbPx?: number;
  /** Minimum overflow in CSS pixels before the scrollbar appears (default `1`). */
  readonly overflowThresholdPx?: number;
}

const EMPTY_METRICS: ScrollbarMetrics = {
  overflow: false,
  thumbHeight: 0,
  thumbTop: 0,
  maxScroll: 0,
  maxTravel: 0,
  percent: 0,
};

/** Pure geometry calculation for an overlay vertical scrollbar thumb. */
export function computeScrollbarMetrics(input: ComputeScrollbarMetricsInput): ScrollbarMetrics {
  const threshold = input.overflowThresholdPx ?? 1;
  const maxScroll = Math.max(0, input.scrollHeight - input.clientHeight);
  if (maxScroll <= threshold || input.clientHeight <= 0 || input.trackHeight <= 0) {
    return EMPTY_METRICS;
  }
  const requestedMin = input.minThumbHeight ?? input.minThumbPx ?? DEFAULT_MIN_THUMB_PX;
  const minThumb = Math.min(input.trackHeight, Math.max(16, requestedMin));
  const rawThumb = (input.clientHeight / input.scrollHeight) * input.trackHeight;
  const thumbHeight = Math.min(input.trackHeight, Math.max(minThumb, Math.round(rawThumb)));
  const maxTravel = Math.max(0, input.trackHeight - thumbHeight);
  const safeScrollTop = Number.isFinite(input.scrollTop) ? input.scrollTop : 0;
  const ratio = Math.min(1, Math.max(0, safeScrollTop / maxScroll));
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
  const safeThumbTop = Number.isFinite(thumbTop) ? thumbTop : 0;
  const clamped = Math.min(maxTravel, Math.max(0, safeThumbTop));
  return (clamped / maxTravel) * maxScroll;
}
