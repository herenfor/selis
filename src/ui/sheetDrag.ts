import { useEffect, useLayoutEffect, useRef, useState, type PointerEvent as ReactPointerEvent, type RefObject } from "react";
import { menuCloseMs } from "./menuMotion";
import { uiMotionReduced } from "./motionPreference";
import { SheetMotion, type SheetDriver, type SheetSettle } from "./sheetMotion";
import {
  VelocityTracker,
  buildMomentumDismissKeyframes,
  buildSpringKeyframes,
  computeSheetBackdropOpacity,
} from "../features/reader-chrome/momentumGesture";

/** Sheet drag distance or fling speed (px/ms) that closes or collapses it. */
export const SHEET_CLOSE_DISTANCE_PX = 72;
export const SHEET_CLOSE_VELOCITY = 0.5;
/** Upward pull that expands a half-height sheet. */
export const SHEET_EXPAND_DISTANCE_PX = 48;

export type SheetDragOutcome = "dismiss" | "collapse" | "expand" | "stay";

/**
 * What a released drag does. `dy` and `velocity` are positive downward.
 * Expandable sheets collapse from full height before they can be dismissed.
 */
export function resolveSheetDrag(
  dy: number,
  velocity: number,
  sheet: { expandable: boolean; expanded: boolean },
): SheetDragOutcome {
  const down = dy > SHEET_CLOSE_DISTANCE_PX || (dy > 16 && velocity > SHEET_CLOSE_VELOCITY);
  const up = dy < -SHEET_EXPAND_DISTANCE_PX || (dy < -16 && velocity < -SHEET_CLOSE_VELOCITY);
  if (down) return sheet.expandable && sheet.expanded ? "collapse" : "dismiss";
  if (up && sheet.expandable && !sheet.expanded) return "expand";
  return "stay";
}

/** Movement before a content drag is classified as sheet drag or native scroll. */
export const CONTENT_DRAG_SLOP_PX = 8;

export type ContentDragClaim = "expand" | "collapse" | "dismiss" | null;

/**
 * Whether a vertical drag that began inside the sheet (outside the grip)
 * moves the sheet instead of scrolling. `dy` is positive downward; `atTop`
 * is true when the content is scrolled to its top or the touch began
 * outside it (the header).
 */
export function claimContentDrag(
  dx: number,
  dy: number,
  sheet: { expanded: boolean; atTop: boolean; expandable?: boolean },
): ContentDragClaim {
  const expandable = sheet.expandable ?? true;
  if (Math.abs(dy) < CONTENT_DRAG_SLOP_PX || Math.abs(dy) <= Math.abs(dx)) return null;
  if (dy < 0) return sheet.expanded || !expandable ? null : "expand";
  if (!sheet.atTop) return null;
  return expandable && sheet.expanded ? "collapse" : "dismiss";
}

const CONTENT_DRAG_EXEMPT = "input, textarea, select, [contenteditable], [role='slider'], [data-sheet-drag='off']";

export interface SheetDragOptions {
  sheetRef: RefObject<HTMLElement>;
  /** Optional backdrop element whose opacity follows drag progress linearly in real time (P1-04). */
  backdropRef?: RefObject<HTMLElement>;
  disabled?: boolean;
  onDismiss(): void;
  /** Half-height sheets: pull up to expand, pull down from full height to collapse. */
  expanded?: boolean;
  onExpandedChange?(expanded: boolean): void;
  /** Class that gives the sheet its expanded height (measured once per collapse). */
  expandedClassName?: string;
  /**
   * Scrolling body of the sheet. Drags anywhere in the sheet but the grip
   * then expand, collapse or close it as `claimContentDrag` says, scrolling
   * this body when they do not. Without `onExpandedChange` they only close it.
   */
  contentRef?: RefObject<HTMLElement>;
  /** Content drags apply only while this returns true (e.g. phone bottom-sheet layout). */
  contentDragEnabled?(): boolean;
}

/** Nominal settle fallback reference; live settles use velocity-aware critically damped springs (P1-04). */
export const SHEET_SETTLE_MS = 240;

const translate = (offset: number) => `translateY(${offset}px)`;

/** translateY of a computed transform ("none", matrix(...) or matrix3d(...)). */
export function transformOffsetY(transform: string | null | undefined): number {
  if (!transform || transform === "none") return 0;
  const values = /\(([^)]*)\)/.exec(transform)?.[1].split(",").map((part) => parseFloat(part));
  if (!values) return 0;
  if (transform.startsWith("matrix3d") && values.length === 16) return values[13] || 0;
  if (transform.startsWith("matrix") && values.length === 6) return values[5] || 0;
  const px = /translateY\((-?[\d.]+)px\)/.exec(transform);
  return px ? parseFloat(px[1]) : 0;
}

/**
 * DOM side of SheetMotion.
 * P1-04: Settles use critically damped springs (`buildSpringKeyframes`), dismisses
 * continue the finger's release velocity (`buildMomentumDismissKeyframes`) instead
 * of braking into `cubic-bezier(0.4, 0, 1, 1)`, and the backdrop scrim interpolates
 * opacity linearly with drag progress.
 */
function createSheetDriver(
  latest: { current: SheetDragOptions },
  requestLayout: (ready: () => void) => void,
): SheetDriver {
  let running: Animation | null = null;
  let backdropAnim: Animation | null = null;
  const sheet = () => latest.current.sheetRef.current;
  const resolveBackdrop = (): HTMLElement | null => {
    const explicit = latest.current.backdropRef?.current;
    if (explicit) return explicit;
    const prev = sheet()?.previousElementSibling as HTMLElement | null;
    if (prev && typeof prev.className === "string" && prev.className.includes("backdrop")) {
      return prev;
    }
    return null;
  };
  const stopRunning = () => {
    const animation = running;
    running = null;
    animation?.cancel();
    const bAnim = backdropAnim;
    backdropAnim = null;
    bAnim?.cancel();
  };
  const readOffset = (): number => {
    const element = sheet();
    if (!element) return 0;
    try {
      const computed = element.ownerDocument.defaultView?.getComputedStyle(element).transform;
      if (computed) return transformOffsetY(computed);
    } catch { /* detached */ }
    return transformOffsetY(element.style.transform);
  };
  const layoutTop = (element: HTMLElement): number =>
    (typeof element.getBoundingClientRect === "function" ? element.getBoundingClientRect().top : 0) - readOffset();

  const dismissRangePx = (element: HTMLElement | null): number => {
    if (!element) return 360;
    const view = element.ownerDocument.defaultView;
    const h = Math.max(element.offsetHeight || 0, (view?.innerHeight ?? 0) - layoutTop(element));
    return Math.max(200, h || 360);
  };

  const syncBackdropDuringDrag = (offset: number) => {
    const backdrop = resolveBackdrop();
    if (!backdrop) return;
    // Only fade backdrop on downward drag when not collapsing an expanded sheet.
    const canDismissDown = !(latest.current.onExpandedChange && latest.current.expanded);
    if (!canDismissDown || offset <= 0) {
      if (backdrop.style.opacity) backdrop.style.opacity = "";
      return;
    }
    const opacity = computeSheetBackdropOpacity(offset, dismissRangePx(sheet()));
    backdrop.style.transition = "none";
    backdrop.style.opacity = opacity.toFixed(3);
  };

  const animateBackdropTo = (targetOpacity: number, duration: number) => {
    const backdrop = resolveBackdrop();
    if (!backdrop) return;
    if (typeof backdrop.animate !== "function" || duration <= 0) {
      backdrop.style.opacity = targetOpacity >= 1 ? "" : String(targetOpacity);
      backdrop.style.transition = "";
      return;
    }
    const currentOpacity = parseFloat(backdrop.style.opacity);
    const fromOpacity = Number.isFinite(currentOpacity) ? currentOpacity : 1;
    if (Math.abs(fromOpacity - targetOpacity) < 0.01) {
      if (targetOpacity >= 1) {
        backdrop.style.opacity = "";
        backdrop.style.transition = "";
      }
      return;
    }
    backdrop.style.animation = "none";
    const anim = backdrop.animate(
      [{ opacity: fromOpacity }, { opacity: targetOpacity }],
      { duration, easing: "cubic-bezier(0.22, 1, 0.36, 1)", fill: "forwards" },
    );
    backdropAnim = anim;
    anim.onfinish = () => {
      if (backdropAnim !== anim) return;
      backdropAnim = null;
      if (targetOpacity >= 1) {
        backdrop.style.opacity = "";
        backdrop.style.transition = "";
        backdrop.style.animation = "";
        anim.cancel();
      } else {
        backdrop.style.opacity = String(targetOpacity);
      }
    };
  };

  const hold = (offset: number) => {
    const element = sheet();
    stopRunning();
    if (!element) return;
    // The opening keyframe would override the inline position: a drag takes it over.
    for (const animation of element.getAnimations?.() ?? []) {
      if (animation instanceof (element.ownerDocument.defaultView?.CSSAnimation ?? class {})) animation.cancel();
    }
    element.style.transition = "none";
    element.style.transform = translate(offset);
    syncBackdropDuringDrag(offset);
  };

  const playKeyframes = (
    keyframes: Keyframe[],
    to: number,
    duration: number,
    done?: () => void,
    backdropTarget?: number,
  ) => {
    const element = sheet();
    stopRunning();
    if (!element) return;
    if (typeof element.animate !== "function" || duration <= 0) {
      element.style.transform = translate(to);
      if (backdropTarget !== undefined) animateBackdropTo(backdropTarget, 0);
      done?.();
      return;
    }
    // The inline position stays at `from` until the end: a frame before the
    // animation starts still shows where the sheet was, never the target.
    const animation = element.animate(keyframes, { duration, easing: "linear", fill: "forwards" });
    running = animation;
    if (backdropTarget !== undefined) animateBackdropTo(backdropTarget, duration);
    animation.onfinish = () => {
      if (running !== animation) return;
      element.style.transform = translate(to);
      done?.();
    };
  };

  const rest = () => {
    const element = sheet();
    if (element) {
      element.style.transform = "";
      element.style.transition = "";
      element.style.animation = "";
    }
    const backdrop = resolveBackdrop();
    if (backdrop) {
      backdrop.style.opacity = "";
      backdrop.style.transition = "";
      backdrop.style.animation = "";
    }
    stopRunning();
  };

  return {
    readOffset,
    hold,
    animate(from, to, _kind: SheetSettle, done, velocityPxPerMs = 0) {
      if (uiMotionReduced()) {
        playKeyframes([{ transform: translate(from) }, { transform: translate(to) }], to, 0, done, 1);
        return;
      }
      const { keyframes, durationMs } = buildSpringKeyframes("y", from, to, velocityPxPerMs);
      playKeyframes(keyframes, to, durationMs, done, 1);
    },
    rest,
    collapsedOffset() {
      const element = sheet();
      const className = latest.current.expandedClassName ?? "is-expanded";
      if (!element || !element.classList.contains(className)) return readOffset();
      const expandedTop = layoutTop(element);
      // Measured on the same frame and restored before paint; React keeps owning the class.
      element.classList.remove(className);
      const collapsedTop = layoutTop(element);
      element.classList.add(className);
      return collapsedTop - expandedTop;
    },
    commitLayout(expanded, ready) {
      const element = sheet();
      const visualTop = element ? layoutTop(element) + readOffset() : 0;
      requestLayout(() => {
        const current = sheet();
        ready(current ? visualTop - layoutTop(current) : 0);
      });
      latest.current.onExpandedChange?.(expanded);
    },
    dismiss(from, velocityPxPerMs = 0) {
      const element = sheet();
      const view = element?.ownerDocument.defaultView;
      const exit = element
        ? Math.max(element.offsetHeight || 0, (view?.innerHeight ?? 0) - layoutTop(element))
        : 0;
      if (element) element.style.animation = "none";
      latest.current.onDismiss();
      if (uiMotionReduced()) {
        playKeyframes([{ transform: translate(from) }, { transform: translate(exit) }], exit, 0, undefined, 0);
        return;
      }
      const { keyframes, durationMs } = buildMomentumDismissKeyframes(from, exit, velocityPxPerMs, menuCloseMs());
      playKeyframes(keyframes, exit, durationMs, undefined, 0);
    },
    release() {
      rest();
    },
  };
}

type ContentGesture = {
  startX: number;
  startY: number;
  lastY: number;
  tracker: VelocityTracker;
  claim: ContentDragClaim | "scroll";
  ticket: number;
  inContent: boolean;
};

type GripDrag = {
  pointerId: number;
  element: HTMLElement;
  startY: number;
  tracker: VelocityTracker;
  ticket: number;
};

export function useSheetDrag(options: SheetDragOptions) {
  const latest = useRef(options);
  latest.current = options;
  const drag = useRef<GripDrag | null>(null);
  const contentGesture = useRef<ContentGesture | null>(null);
  const [dragging, setDragging] = useState(false);

  // Layout compensation runs after React committed the new height (below).
  const pendingLayout = useRef<(() => void) | null>(null);
  const [layoutTick, setLayoutTick] = useState(0);
  const [motion] = useState(() => new SheetMotion(createSheetDriver(latest, (ready) => {
    pendingLayout.current = ready;
    setLayoutTick((tick) => tick + 1);
  })));
  useLayoutEffect(() => {
    const ready = pendingLayout.current;
    pendingLayout.current = null;
    ready?.();
  }, [layoutTick]);

  const releaseCapture = (state: GripDrag | null) => {
    if (!state) return;
    try {
      if (state.element.hasPointerCapture?.(state.pointerId)) state.element.releasePointerCapture(state.pointerId);
    } catch { /* already gone */ }
  };
  const finish = (kind: SheetSettle | null, velocityPxPerMs = 0) => {
    const grip = drag.current;
    const content = contentGesture.current;
    drag.current = null;
    contentGesture.current = null;
    releaseCapture(grip);
    setDragging(false);
    const ticket = grip?.ticket ?? (content && content.claim !== "scroll" && content.claim !== null ? content.ticket : null);
    if (kind === null || ticket === null) motion.interrupt();
    else motion.settle(ticket, kind, velocityPxPerMs);
  };
  const finishRef = useRef(finish);
  finishRef.current = finish;
  // The single cancel entry: a gesture cut off without a release.
  const interrupt = () => {
    if (drag.current || contentGesture.current) finishRef.current(null, 0);
  };
  const interruptRef = useRef(interrupt);
  interruptRef.current = interrupt;

  useEffect(() => {
    const onHidden = () => { if (document.visibilityState === "hidden") interruptRef.current(); };
    document.addEventListener("visibilitychange", onHidden);
    return () => {
      document.removeEventListener("visibilitychange", onHidden);
      releaseCapture(drag.current);
      drag.current = null;
      contentGesture.current = null;
      pendingLayout.current = null;
      motion.terminate();
    };
  }, [motion]);
  useEffect(() => {
    if (options.disabled) interruptRef.current();
  }, [options.disabled]);

  const grip = {
    onPointerDown(event: ReactPointerEvent<HTMLElement>) {
      if (latest.current.disabled || event.button !== 0 || !event.isPrimary || drag.current) return;
      contentGesture.current = null;
      const ticket = motion.begin();
      const tracker = new VelocityTracker();
      tracker.addSample(event.clientY, event.timeStamp);
      drag.current = { pointerId: event.pointerId, element: event.currentTarget, startY: event.clientY, tracker, ticket };
      try { event.currentTarget.setPointerCapture(event.pointerId); } catch { /* synthetic events */ }
      setDragging(true);
    },
    onPointerMove(event: ReactPointerEvent<HTMLElement>) {
      const state = drag.current;
      if (!state || state.pointerId !== event.pointerId) return;
      state.tracker.addSample(event.clientY, event.timeStamp);
      const dy = event.clientY - state.startY;
      // Upward pull only gives a little; the sheet never detaches from the bottom.
      motion.move(state.ticket, dy >= 0 ? dy : dy / 4);
    },
    onPointerUp(event: ReactPointerEvent<HTMLElement>) {
      const state = drag.current;
      if (!state || state.pointerId !== event.pointerId) return;
      state.tracker.addSample(event.clientY, event.timeStamp);
      const velocity = state.tracker.velocity(event.timeStamp);
      const { expanded = false, onExpandedChange } = latest.current;
      finish(resolveSheetDrag(event.clientY - state.startY, velocity, { expandable: Boolean(onExpandedChange), expanded }), velocity);
    },
    onPointerCancel(event: ReactPointerEvent<HTMLElement>) {
      if (drag.current?.pointerId === event.pointerId) interrupt();
    },
    onLostPointerCapture(event: ReactPointerEvent<HTMLElement>) {
      if (drag.current?.pointerId === event.pointerId) interrupt();
    },
  };

  const sheetRef = options.sheetRef;
  const contentRef = options.contentRef;
  const contentExpandable = Boolean(options.onExpandedChange);
  useEffect(() => {
    const sheetEl = sheetRef.current;
    const contentEl = contentRef?.current;
    if (!sheetEl || !contentEl) return;
    const onStart = (event: TouchEvent) => {
      const opts = latest.current;
      if (contentGesture.current) interruptRef.current();
      if (drag.current || opts.disabled || event.touches.length !== 1 || (opts.contentDragEnabled && !opts.contentDragEnabled())) return;
      const target = event.target as Element | null;
      if (target?.closest?.(CONTENT_DRAG_EXEMPT)) return;
      const touch = event.touches[0];
      const inContent = Boolean(target && contentEl.contains(target));
      const tracker = new VelocityTracker();
      tracker.addSample(touch.clientY, event.timeStamp);
      contentGesture.current = { startX: touch.clientX, startY: touch.clientY, lastY: touch.clientY, tracker, claim: null, ticket: 0, inContent };
    };
    const onMove = (event: TouchEvent) => {
      const gesture = contentGesture.current;
      if (!gesture || gesture.claim === "scroll") return;
      const touch = event.touches[0];
      if (!touch) return;
      const dy = touch.clientY - gesture.startY;
      gesture.tracker.addSample(touch.clientY, event.timeStamp);
      if (gesture.claim === null) {
        const dx = touch.clientX - gesture.startX;
        const sheetState = { expanded: latest.current.expanded ?? false, atTop: !gesture.inContent || contentEl.scrollTop <= 0, expandable: contentExpandable };
        const claim = claimContentDrag(dx, dy, sheetState);
        if (claim === null) {
          if (Math.abs(dy) >= CONTENT_DRAG_SLOP_PX || Math.abs(dx) >= CONTENT_DRAG_SLOP_PX) {
            gesture.claim = "scroll";
          } else if (Math.abs(dy) > Math.abs(dx) && claimContentDrag(dx, Math.sign(dy) * CONTENT_DRAG_SLOP_PX, sheetState) !== null) {
            event.preventDefault();
          }
          return;
        }
        gesture.claim = claim;
        gesture.ticket = motion.begin();
        setDragging(true);
      }
      event.preventDefault();
      gesture.lastY = touch.clientY;
      motion.move(gesture.ticket, gesture.claim === "expand" ? Math.min(0, dy) / 4 : Math.max(0, dy));
    };
    const onEnd = (event: TouchEvent) => {
      const state = contentGesture.current;
      if (!state) return;
      if (state.claim === null || state.claim === "scroll") {
        contentGesture.current = null;
        return;
      }
      if (event.type === "touchcancel") { interruptRef.current(); return; }
      const velocity = state.tracker.velocity(event.timeStamp);
      const outcome = resolveSheetDrag(state.lastY - state.startY, velocity, { expandable: true, expanded: state.claim === "collapse" });
      finishRef.current(outcome === state.claim ? outcome : "stay", velocity);
    };
    sheetEl.addEventListener("touchstart", onStart, { passive: true });
    sheetEl.addEventListener("touchmove", onMove, { passive: false });
    sheetEl.addEventListener("touchend", onEnd);
    sheetEl.addEventListener("touchcancel", onEnd);
    return () => {
      sheetEl.removeEventListener("touchstart", onStart);
      sheetEl.removeEventListener("touchmove", onMove);
      sheetEl.removeEventListener("touchend", onEnd);
      sheetEl.removeEventListener("touchcancel", onEnd);
    };
  }, [sheetRef, contentRef, contentExpandable, motion]);

  const reset = () => {
    releaseCapture(drag.current);
    drag.current = null;
    contentGesture.current = null;
    pendingLayout.current = null;
    setDragging(false);
    motion.terminate();
  };

  return { grip, dragging, reset };
}
