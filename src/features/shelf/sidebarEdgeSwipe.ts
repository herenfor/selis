/**
 * 窄平板抽屉左缘手势跟手控制器（直接交接至 `SidebarMotionController`，无 64ms 定时兜底）。
 */

import { lightImpact } from "../../platform/haptics";
import { VelocityTracker } from "../../render/gesturePhysics";
import { uiMotionReduced } from "../../ui/motionPreference";
import {
  awaitAllAnimations,
  cancelAnimationSafe,
  restoreAllStyles,
  safeComputedStyle,
  setTempStyles,
  syncAnimationStartTimes,
  type StyleRestore,
} from "./springPhysics";

export interface EdgeSwipeOptions {
  enabled: () => boolean;
  isOpen: () => boolean;
  getSidebar: () => HTMLElement | null;
  getScrim: () => HTMLElement | null;
  onSetOpen: (open: boolean) => void;
}

export interface SwipeHandoff {
  readonly openPx: number;
  readonly velocityPxPerMs: number;
  readonly scrimOpacity: number;
}

export interface SidebarEdgeSwipeBridge {
  isDisposed(): boolean;
  measureWidth(sidebar: HTMLElement | null): number;
  cancelActiveAnimations(): void;
  flushPendingSwipeStyles(): void;
  setPendingHandoff(handoff: SwipeHandoff, restoreStyles: () => void): void;
  clearPendingHandoffIfOwned(restoreStyles: () => void): void;
  buildSnapBack(wasOpen: boolean, width: number, openPx: number): {
    sidebarFrames: Keyframe[];
    durationMs: number;
    scrimDurationMs: number;
  };
}

const EDGE_SWIPE_ZONE_PX = 24;
const SWIPE_LOCK_SLOP_PX = 8;
const SWIPE_OPEN_RATIO = 0.36;
const SWIPE_FLICK_VELOCITY_PX_PER_MS = 0.35;

function triggerLightHaptic(): void {
  try {
    lightImpact();
  } catch {
    /* Haptics unavailable on this platform or test runtime. */
  }
}

export function attachSidebarEdgeSwipe(
  host: HTMLElement,
  opts: EdgeSwipeOptions,
  bridge: SidebarEdgeSwipeBridge,
): () => void {
  const velocityTracker = new VelocityTracker();
  let activePointerId: number | null = null;
  let startX = 0;
  let startY = 0;
  let wasOpen = false;
  let locked = false;
  let rejected = false;
  let swipeWidth = bridge.measureWidth(null);
  let currentOpenPx = 0;
  let thresholdHapticFired = false;
  let dragRestores: StyleRestore[] = [];
  let snapBackAnims: Animation[] = [];

  const restoreDragStyles = () => {
    const restores = dragRestores;
    dragRestores = [];
    restoreAllStyles(restores);
  };

  const cancelSnapBack = () => {
    if (!snapBackAnims.length) return;
    const anims = snapBackAnims;
    snapBackAnims = [];
    for (let i = 0; i < anims.length; i++) cancelAnimationSafe(anims[i]);
    restoreDragStyles();
  };

  const resetGesture = () => {
    activePointerId = null;
    locked = false;
    rejected = false;
    thresholdHapticFired = false;
    velocityTracker.reset();
  };

  const onPointerDown = (e: PointerEvent) => {
    if (bridge.isDisposed() || !opts.enabled() || activePointerId !== null) return;
    if (e.isPrimary === false || e.pointerType === "mouse") return;

    const openNow = opts.isOpen();
    const localX = e.clientX - host.getBoundingClientRect().left;
    if (!openNow && (localX < 0 || localX > EDGE_SWIPE_ZONE_PX)) return;

    cancelSnapBack();
    bridge.flushPendingSwipeStyles();
    activePointerId = e.pointerId ?? 0;
    startX = e.clientX;
    startY = e.clientY;
    wasOpen = openNow;
    locked = false;
    rejected = false;
    thresholdHapticFired = false;
    velocityTracker.reset();
    velocityTracker.addSample(e.clientX, e.timeStamp || performance.now());
  };

  const onPointerMove = (e: PointerEvent) => {
    if (activePointerId === null || (e.pointerId ?? 0) !== activePointerId || rejected) return;
    const dx = e.clientX - startX;
    const dy = e.clientY - startY;

    if (!locked) {
      if (Math.abs(dy) > SWIPE_LOCK_SLOP_PX && Math.abs(dy) > Math.abs(dx) * 1.15) {
        rejected = true;
        return;
      }
      if (Math.abs(dx) < SWIPE_LOCK_SLOP_PX) return;
      if ((!wasOpen && dx <= 0) || (wasOpen && dx >= 0)) {
        rejected = true;
        return;
      }
      const sidebar = opts.getSidebar();
      if (!sidebar) {
        rejected = true;
        return;
      }

      locked = true;
      bridge.cancelActiveAnimations();
      bridge.flushPendingSwipeStyles();
      restoreDragStyles();
      swipeWidth = bridge.measureWidth(sidebar);

      const sbComputed = safeComputedStyle(sidebar);
      setTempStyles(dragRestores, sidebar, {
        "will-change": "transform",
        "transform-origin": "left center",
        transform: sidebar.style.transform || "",
        ...(sbComputed?.visibility === "hidden" ? { visibility: "visible" } : {}),
        ...(sbComputed?.display === "none" ? { display: "flex" } : {}),
      });

      const scrim = opts.getScrim();
      if (scrim) {
        const scComputed = safeComputedStyle(scrim);
        setTempStyles(dragRestores, scrim, {
          "will-change": "opacity",
          opacity: scrim.style.opacity || "",
          "pointer-events": "none",
          ...(scComputed?.visibility === "hidden" ? { visibility: "visible" } : {}),
          ...(scComputed?.display === "none" ? { display: "block" } : {}),
        });
      }

      try {
        host.setPointerCapture?.(e.pointerId);
      } catch {
        /* Synthetic event or unsupported capture */
      }
    }

    if (typeof e.preventDefault === "function") e.preventDefault();
    velocityTracker.addSample(e.clientX, e.timeStamp || performance.now());

    const sidebar = opts.getSidebar();
    if (!sidebar) return;
    currentOpenPx = Math.max(0, Math.min(swipeWidth, wasOpen ? swipeWidth + dx : dx));
    sidebar.style.transform = `translate3d(${(currentOpenPx - swipeWidth).toFixed(2)}px, 0px, 0px)`;
    const ratio = swipeWidth > 0 ? currentOpenPx / swipeWidth : 0;
    const scrim = opts.getScrim();
    if (scrim) scrim.style.opacity = Math.max(0, Math.min(1, ratio)).toFixed(3);

    const crossed = wasOpen ? ratio <= 1 - SWIPE_OPEN_RATIO : ratio >= SWIPE_OPEN_RATIO;
    if (crossed && !thresholdHapticFired) {
      thresholdHapticFired = true;
      triggerLightHaptic();
    }
  };

  const finishGesture = (e: PointerEvent, cancelled: boolean) => {
    if (activePointerId === null || (e.pointerId ?? 0) !== activePointerId) return;

    const wasLocked = locked;
    const hadThresholdHaptic = thresholdHapticFired;
    const velocity = velocityTracker.velocity(e.timeStamp || performance.now());
    const openPx = currentOpenPx;
    const ratio = swipeWidth > 0 ? openPx / swipeWidth : 0;

    try {
      host.releasePointerCapture?.(e.pointerId);
    } catch {
      /* Synthetic pointer event */
    }
    resetGesture();
    if (!wasLocked) return;

    const targetOpen = cancelled
      ? wasOpen
      : !wasOpen
        ? velocity >= SWIPE_FLICK_VELOCITY_PX_PER_MS || (velocity > -SWIPE_FLICK_VELOCITY_PX_PER_MS && ratio >= SWIPE_OPEN_RATIO)
        : !(velocity <= -SWIPE_FLICK_VELOCITY_PX_PER_MS || (velocity < SWIPE_FLICK_VELOCITY_PX_PER_MS && ratio <= 1 - SWIPE_OPEN_RATIO));

    if (targetOpen !== wasOpen) {
      if (!hadThresholdHaptic) triggerLightHaptic();
      bridge.setPendingHandoff(
        { openPx, velocityPxPerMs: velocity, scrimOpacity: Math.max(0, Math.min(1, ratio)) },
        restoreDragStyles,
      );
      opts.onSetOpen(targetOpen);
      return;
    }

    const sidebar = opts.getSidebar();
    const scrim = opts.getScrim();
    if (uiMotionReduced() || !sidebar || typeof sidebar.animate !== "function") {
      restoreDragStyles();
      return;
    }

    const plan = bridge.buildSnapBack(wasOpen, swipeWidth, openPx);
    const anims: Animation[] = [sidebar.animate(plan.sidebarFrames, { duration: plan.durationMs, easing: "linear" })];
    if (scrim && typeof scrim.animate === "function") {
      anims.push(
        scrim.animate(
          [{ opacity: Math.max(0, Math.min(1, ratio)) }, { opacity: wasOpen ? 1 : 0 }],
          { duration: plan.scrimDurationMs, easing: "ease-out" },
        ),
      );
    }
    syncAnimationStartTimes(anims);
    snapBackAnims = anims;
    awaitAllAnimations(anims, () => {
      if (snapBackAnims === anims) {
        snapBackAnims = [];
        restoreDragStyles();
      }
    });
  };

  const onPointerUp = (e: PointerEvent) => finishGesture(e, false);
  const onPointerCancel = (e: PointerEvent) => finishGesture(e, true);
  host.addEventListener("pointerdown", onPointerDown);
  host.addEventListener("pointermove", onPointerMove);
  host.addEventListener("pointerup", onPointerUp);
  host.addEventListener("pointercancel", onPointerCancel);

  return () => {
    host.removeEventListener("pointerdown", onPointerDown);
    host.removeEventListener("pointermove", onPointerMove);
    host.removeEventListener("pointerup", onPointerUp);
    host.removeEventListener("pointercancel", onPointerCancel);
    cancelSnapBack();
    bridge.clearPendingHandoffIfOwned(restoreDragStyles);
    restoreDragStyles();
    resetGesture();
  };
}
