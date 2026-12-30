/**
 * Minimal single-finger horizontal swipe input for paged reading.
 *
 * The controller only expresses one page/spread step to the caller. It does
 * not calculate columns, chapter boundaries or page numbers.
 */
import { holdInteractionBusy } from "../platform/cloudSyncActivity";
import { VelocityTracker } from "./gesturePhysics";

export interface PagedSwipeHandlers {
  /** Only claim desktop drags from the paper edges; body text remains selectable. */
  mouseEdges?(): boolean;
  onPointerHint?(anchorYNorm: number, currentYNorm: number): void;
  onNext(): void;
  onPrev(): void;
  shouldIgnore(event: Event): boolean;
  /** Drag feedback only; never changes the current page. null clears it (optionally carrying release velocity on touchend). */
  onPreview?(dx: number | null, velocityPxPerMs?: number): void;
  /**
   * 抬手且满足翻页提交条件时，取代 `onPreview(null)` 通知宿主保留当前跟手位移、
   * 直接衔接后续翻页／跨章滑出，避免先归零回弹再反向滑出的视觉抽搐（P0-07）。
   */
  onCommitPreview?(dx: number, velocityPxPerMs?: number): void;
  /** 单指按下（含随后被忽略的手势）：宿主可在此落定进行中的翻页动画。 */
  onGestureStart?(): void;
  /**
   * 该方向是否交给原生横向滚动（scroll-snap）：返回 true 时本手势不拦截
   * touchmove、不预览、抬手不翻页，由原生滚动与吸附完成。
   */
  nativeScroll?(direction: 1 | -1): boolean;
  /** 手指抬起或取消。 */
  onGestureEnd?(): void;
  gestureSurface?: HTMLElement;
  /** CSS pixels. Kept local to this input path; no settings/config system. */
  thresholdPx?: number;
  /** 可选时钟注入（ms），默认 `performance.now()`，便于离手速度单测。 */
  now?: () => number;
}

const HORIZONTAL_RATIO = 1.2;
export const PAGED_SWIPE_INTENT_PX = 4;
export const PAGED_SWIPE_THRESHOLD_PX = 24;
/** 快速轻拂触发翻页或反向取消的最小离手速度（px/ms）。 */
export const PAGED_SWIPE_FLICK_VELOCITY = 0.35;
/** 触发快速轻拂翻页的最小物理位移（px），严格大于 plainTap 的 10px 容差，防止微小轻拂与轻点重叠。 */
export const PAGED_SWIPE_MIN_FLICK_PX = 12;
/** 翻页后仅对同源触摸或附近坐标的延迟兼容 click 生效的抑制窗（与 plainTap 对齐，避免误吞二合一鼠标点击）。 */
const SUPPRESS_CLICK_MS = 350;
const SUPPRESS_CLICK_RADIUS_PX = 24;
/** 拖出后又往回收超过该距离，视为用户反悔，不翻页。 */
export const PAGED_SWIPE_REVERSAL_PX = 48;

const touchEventsConsumedBySwipe = new WeakSet<Event>();

/**
 * Smoothly tapers the initial horizontal lock deadzone over
 * `[PAGED_SWIPE_INTENT_PX, PAGED_SWIPE_THRESHOLD_PX]` (`4px .. 24px`):
 * - First lock frame (`|rawDx| === 4`) yields `±1px` (never `0`, preventing dropped frame-1 motion).
 * - Beyond `24px` (`|rawDx| >= 24`), tracks the finger `1:1` (`previewDx === rawDx`) with zero permanent offset.
 * - Reversing back toward/across `0` stays continuous and monotonic (`rawDx / 4` in `(0, 4)`, `rawDx` on opposite sign).
 */
function computePreviewDx(rawDx: number, deadzoneOffset: number): number {
  if (deadzoneOffset === 0 || Math.sign(rawDx) !== Math.sign(deadzoneOffset)) {
    return rawDx;
  }
  const abs = Math.abs(rawDx);
  if (abs >= PAGED_SWIPE_THRESHOLD_PX) return rawDx;
  if (abs < PAGED_SWIPE_INTENT_PX) {
    return rawDx / PAGED_SWIPE_INTENT_PX;
  }
  const t = (abs - PAGED_SWIPE_INTENT_PX) / (PAGED_SWIPE_THRESHOLD_PX - PAGED_SWIPE_INTENT_PX);
  return Math.sign(rawDx) * Math.max(1, abs - (1 - t) * PAGED_SWIPE_INTENT_PX);
}

/** 同目标上同时安装的 plainTap 用于判断当前触摸事件是否已被横向翻页手势独占。 */
export function isTouchEventConsumedBySwipe(event: Event): boolean {
  return touchEventsConsumedBySwipe.has(event);
}

function isInteractiveTarget(target: EventTarget | null): boolean {
  const element = target as (Element & { closest?: (selector: string) => Element | null }) | null;
  if (!element || typeof element.closest !== "function") return false;
  // Links/images still accept swipes. Their ordinary click is suppressed only
  // after a page turn; a tap keeps its original action.
  return Boolean(element.closest(
    "button, input, textarea, select, option, [role='button'], [contenteditable='true'], video, audio"
  ));
}

function hasActiveSelection(doc: Document): boolean {
  try {
    return Boolean(doc.defaultView?.getSelection()?.toString());
  } catch {
    return false;
  }
}

export function installPagedSwipe(target: Document | HTMLElement, handlers: PagedSwipeHandlers): () => void {
  const doc = target.nodeType === 9 ? target as Document : target.ownerDocument!;
  const surface = handlers.gestureSurface ?? (target.nodeType === 9 ? doc.documentElement : target as HTMLElement);
  const oldTouchAction = surface.style.getPropertyValue("touch-action");
  const oldTouchPriority = surface.style.getPropertyPriority("touch-action");
  // Reserve horizontal motion before WebView takes over at its touch slop.
  // Native vertical pan and multi-touch gestures remain available.
  surface.style.setProperty("touch-action", "pan-y pinch-zoom", "important");
  const threshold = handlers.thresholdPx ?? PAGED_SWIPE_THRESHOLD_PX;
  const now = handlers.now ?? (() => (typeof performance !== "undefined" ? performance.now() : Date.now()));
  const velocityTracker = new VelocityTracker();
  let tracking = false;
  let startX = 0;
  let startY = 0;
  let startClientX = Number.NaN;
  let startClientY = Number.NaN;
  /** 一旦跨过横向死区并锁定为横向拖拽，touchend 严禁再复查 HORIZONTAL_RATIO。 */
  let lockedHorizontal = false;
  /** 首次跨过死区时记录的带符号死区偏移（±PAGED_SWIPE_INTENT_PX），在 [4px, 24px) 内线性衰减至 1:1 跟手。 */
  let deadzoneOffset = 0;
  let lastPreviewDx: number | null = null;
  let peakAbsDx = 0;
  let suppressClickUntil = 0;
  let suppressStartClientX = Number.NaN;
  let suppressStartClientY = Number.NaN;
  let suppressEndClientX = Number.NaN;
  let suppressEndClientY = Number.NaN;
  /** 本手势的横向意图已交给原生滚动。 */
  let native = false;
  /** 宿主要求忽略本手势（未就绪、浮层等）：原生横向滚动也必须拦下。 */
  let blockNative = false;
  /** A finger is on the page: background sync waits for the hand to lift. */
  let releaseBusy: (() => void) | null = null;
  const endBusy = (): void => {
    releaseBusy?.();
    releaseBusy = null;
  };

  const clearState = (): void => {
    tracking = false;
    startX = 0;
    startY = 0;
    lockedHorizontal = false;
    deadzoneOffset = 0;
    lastPreviewDx = null;
    peakAbsDx = 0;
    native = false;
    velocityTracker.reset();
  };

  const reset = (releaseVelocityPxPerMs?: number): void => {
    clearState();
    if (releaseVelocityPxPerMs !== undefined) handlers.onPreview?.(null, releaseVelocityPxPerMs);
    else handlers.onPreview?.(null);
  };

  // The preview moves the iframe. Screen coordinates stay stable as it moves.
  type Point = Touch | PointerEvent;
  const x = (touch: Point): number => touch.screenX ?? touch.clientX;
  const y = (touch: Point): number => touch.screenY ?? touch.clientY;
  let mouse: number | null = null;
  let top = 0, height = 1;
  const hint = (point: Point) => handlers.onPointerHint?.(
    (startClientY - top) / height, (point.clientY - top) / height,
  );

  const start = (event: Event, touch: Point, single: boolean): void => {
    // A new real touch starts a new gesture; do not let the previous swipe
    // suppression swallow this gesture's click.
    suppressClickUntil = 0;
    blockNative = false;
    if (single) {
      handlers.onGestureStart?.();
      releaseBusy ??= holdInteractionBusy();
    }
    if (!single || hasActiveSelection(doc)) {
      reset();
      return;
    }
    if (isInteractiveTarget(event.target)) {
      reset();
      return;
    }
    if (handlers.shouldIgnore(event)) {
      reset();
      blockNative = Boolean(handlers.nativeScroll);
      return;
    }
    if (handlers.onPointerHint) {
      const rect = target === doc ? undefined : surface.getBoundingClientRect();
      top = rect?.top ?? 0;
      height = rect?.height || doc.defaultView?.innerHeight || 1;
    }
    clearState();
    tracking = true;
    startX = x(touch);
    startY = y(touch);
    startClientX = Number.isFinite(touch.clientX) ? touch.clientX : Number.NaN;
    startClientY = Number.isFinite(touch.clientY) ? touch.clientY : Number.NaN;
    velocityTracker.addSample(0, now());
  };

  const move = (event: Event, touch: Point, single: boolean): void => {
    if (!tracking) {
      if (blockNative && event.cancelable && single) event.preventDefault();
      return;
    }
    if (!single || hasActiveSelection(doc) || handlers.shouldIgnore(event)) {
      reset();
      return;
    }
    const rawDx = x(touch) - startX;
    const dy = y(touch) - startY;
    velocityTracker.addSample(rawDx, now());
    // 只在尚未取得横向意图时判纵向。已横拖的手指往回越过起点或单手拇指画弧时，
    // 不能因此把纵移误判成新纵向手势，提前回弹并丢弃余下的 touchmove。
    if (!lockedHorizontal && Math.abs(dy) > Math.abs(rawDx) * HORIZONTAL_RATIO && Math.abs(dy) > PAGED_SWIPE_INTENT_PX) {
      reset();
      return;
    }
    if (lockedHorizontal || (Math.abs(rawDx) >= PAGED_SWIPE_INTENT_PX && Math.abs(rawDx) > Math.abs(dy) * HORIZONTAL_RATIO)) {
      if (!lockedHorizontal) {
        lockedHorizontal = true;
        deadzoneOffset = Math.sign(rawDx) * PAGED_SWIPE_INTENT_PX;
        if (handlers.nativeScroll?.(rawDx < 0 ? 1 : -1)) native = true;
      }
      touchEventsConsumedBySwipe.add(event);
      if (native) {
        // 原生滚动接手：不拦截、不预览；只记录以便抬手时不再重复翻页。
        peakAbsDx = Math.max(peakAbsDx, Math.abs(rawDx));
        return;
      }
      if (event.cancelable) event.preventDefault();
      const previewDx = computePreviewDx(rawDx, deadzoneOffset);
      peakAbsDx = Math.max(peakAbsDx, Math.abs(previewDx));
      lastPreviewDx = previewDx;
      hint(touch);
      handlers.onPreview?.(previewDx);
    }
  };

  const end = (event: Event, touch: Point | undefined, last: boolean): void => {
    try {
      if (!tracking) return;
      if (native) {
        reset();
        return;
      }
      const rawDx = touch ? x(touch) - startX : 0;
      const dy = touch ? y(touch) - startY : 0;
      const endTime = now();
      // 松手前先提交末帧触点样本再结算速度，确保快速轻拂与反向轻拂不被漏采样；
      // 但 Android 触控屏抬手（ACTION_UP）常在 4–16ms 后重复上一帧完全相同的坐标，
      // 跳过这类无位移重复点，避免 OLS 误将离手速度拉低 25–40% 造成松手顿挫。
      if (touch) {
        const prev = velocityTracker.samples[velocityTracker.samples.length - 1];
        const stationaryLift = prev !== undefined && Math.abs(rawDx - prev.x) <= 0.5 && endTime - prev.t <= 24;
        if (!stationaryLift) velocityTracker.addSample(rawDx, endTime);
      }
      const releaseVelocityPxPerMs = velocityTracker.velocity(endTime);
      const previewDx = lockedHorizontal ? computePreviewDx(rawDx, deadzoneOffset) : rawDx;
      const dxSign = Math.sign(previewDx !== 0 ? previewDx : rawDx);
      const reversedByDistance = peakAbsDx - Math.abs(previewDx) > PAGED_SWIPE_REVERSAL_PX;
      const reversedByFlick =
        dxSign !== 0 && releaseVelocityPxPerMs * dxSign <= -PAGED_SWIPE_FLICK_VELOCITY;
      // 一旦锁定横向拖拽，严禁在 touchend 再次校验 HORIZONTAL_RATIO（修复单手拇指弧线误回弹）；
      // 仅在事件合并导致未曾锁定横向时仍验证方向比以防纵向划动误翻页。
      const horizontalEligible =
        lockedHorizontal || Math.abs(rawDx) > Math.abs(dy) * HORIZONTAL_RATIO;
      const qualifiedByDistance =
        Math.abs(rawDx) >= threshold && !reversedByDistance && !reversedByFlick;
      const qualifiedByFlick =
        Math.abs(releaseVelocityPxPerMs) >= PAGED_SWIPE_FLICK_VELOCITY &&
        Math.abs(rawDx) >= PAGED_SWIPE_MIN_FLICK_PX &&
        (dxSign === 0 || Math.sign(releaseVelocityPxPerMs) === dxSign) &&
        !reversedByDistance;
      const committing =
        last &&
        !hasActiveSelection(doc) &&
        !handlers.shouldIgnore(event) &&
        horizontalEligible &&
        (qualifiedByDistance || qualifiedByFlick);
      if (lockedHorizontal || committing) {
        touchEventsConsumedBySwipe.add(event);
        if (touch) hint(touch);
      }
      if (!committing) {
        // 回弹前若末帧坐标有位移，先把末帧样本提交到预览，再归零释放以精确承接离手速度。
        if (lockedHorizontal && touch && lastPreviewDx !== previewDx) {
          handlers.onPreview?.(previewDx);
        }
        reset(lockedHorizontal ? releaseVelocityPxPerMs : undefined);
        return;
      }
      const commitDirNegative = previewDx !== 0 ? previewDx < 0 : rawDx < 0;
      const savedStartClientX = startClientX;
      const savedStartClientY = startClientY;
      const savedEndClientX = touch && Number.isFinite(touch.clientX) ? touch.clientX : Number.NaN;
      const savedEndClientY = touch && Number.isFinite(touch.clientY) ? touch.clientY : Number.NaN;
      clearState();
      if (handlers.onCommitPreview) handlers.onCommitPreview(previewDx, releaseVelocityPxPerMs);
      else handlers.onPreview?.(null, releaseVelocityPxPerMs);
      suppressClickUntil = Date.now() + SUPPRESS_CLICK_MS;
      suppressStartClientX = savedStartClientX;
      suppressStartClientY = savedStartClientY;
      suppressEndClientX = savedEndClientX;
      suppressEndClientY = savedEndClientY;
      if (commitDirNegative) handlers.onNext();
      else handlers.onPrev();
    } finally {
      if (last) {
        handlers.onGestureEnd?.();
        endBusy();
      }
    }
  };

  const onTouchStart = (e: TouchEvent) => start(e, e.touches[0], e.touches.length === 1);
  const onTouchMove = (e: TouchEvent) => move(e, e.touches[0], e.touches.length === 1);
  const onTouchEnd = (e: TouchEvent) => end(e, e.changedTouches[0], !e.touches.length);
  const onTouchCancel = (): void => {
    handlers.onGestureEnd?.();
    endBusy();
    reset();
  };

  const win = doc.defaultView;
  const root = doc.documentElement;
  const removeMouseWindowListeners = () => {
    win?.removeEventListener("pointerup", mouseUp, true);
    win?.removeEventListener("pointercancel", onPointerCancel, true);
  };
  const mouseDown = (e: PointerEvent) => {
    if (e.pointerType !== "mouse" || e.button !== 0 || tracking || !handlers.mouseEdges?.() ||
        isInteractiveTarget(e.target) || hasActiveSelection(doc) || handlers.shouldIgnore(e)) return;
    const rect = target === doc ? undefined : surface.getBoundingClientRect();
    const width = rect?.width ?? win?.innerWidth ?? 0;
    const local = e.clientX - (rect?.left ?? 0);
    if (width <= 0 || local < 0 || local > width || Math.min(local, width - local) > Math.min(72, width * 0.12)) return;
    mouse = e.pointerId;
    win?.addEventListener("pointerup", mouseUp, true);
    win?.addEventListener("pointercancel", onPointerCancel, true);
    start(e, e, true);
    if (!tracking) cancelMouse();
  };
  const preventSelection = (e: Event) => { if (mouse !== null) e.preventDefault(); };
  const cancelMouse = () => {
    if (mouse === null) return;
    const id = mouse;
    mouse = null;
    removeMouseWindowListeners();
    if (surface.hasPointerCapture?.(id)) surface.releasePointerCapture(id);
    onTouchCancel();
  };
  const lostCapture = (e: PointerEvent) => {
    if (mouse === e.pointerId) cancelMouse();
  };
  const leaveDocument = (e: PointerEvent) => {
    if (!lockedHorizontal) lostCapture(e);
  };
  const mouseMove = (e: PointerEvent) => {
    if (mouse !== e.pointerId) return;
    if (e.buttons === 0) return cancelMouse();
    move(e, e, true);
    if (lockedHorizontal && !surface.hasPointerCapture?.(mouse)) {
      try { surface.setPointerCapture?.(mouse); } catch { cancelMouse(); }
    }
  };
  const mouseUp = (e: PointerEvent) => {
    if (mouse !== e.pointerId) return;
    mouse = null;
    removeMouseWindowListeners();
    const dragged = lockedHorizontal;
    end(e, e, true);
    if (dragged) {
      suppressClickUntil = Date.now() + SUPPRESS_CLICK_MS;
      suppressEndClientX = e.clientX;
      suppressEndClientY = e.clientY;
    }
  };

  // Android WebView 会在真实单指横滑仍继续发送 touch 事件时先发 touch 型 pointercancel；
  // 此时 touchcancel 才是触摸取消的权威信号，误用 pointercancel 会取消有效横滑。
  const onPointerCancel = (event: Event): void => {
    if ((event as PointerEvent).pointerType === "touch") return;
    if (mouse !== null) return cancelMouse();
    reset();
  };

  const onClickCapture = (event: Event): void => {
    if (Date.now() >= suppressClickUntil) {
      suppressClickUntil = 0;
      return;
    }
    const pointerType = (event as PointerEvent).pointerType;
    const capabilities = (event as UIEvent & { sourceCapabilities?: { firesTouchEvents?: boolean } }).sourceCapabilities;
    const explicitTouch = pointerType === "touch" || capabilities?.firesTouchEvents === true;
    if (!explicitTouch) {
      const clickX = (event as MouseEvent).clientX;
      const clickY = (event as MouseEvent).clientY;
      const hasStartCoords = Number.isFinite(suppressStartClientX) && Number.isFinite(suppressStartClientY);
      const hasEndCoords = Number.isFinite(suppressEndClientX) && Number.isFinite(suppressEndClientY);
      if (Number.isFinite(clickX) && Number.isFinite(clickY) && (hasStartCoords || hasEndCoords)) {
        const nearEnd = hasEndCoords && Math.hypot(clickX - suppressEndClientX, clickY - suppressEndClientY) <= SUPPRESS_CLICK_RADIUS_PX;
        const nearStart = hasStartCoords && Math.hypot(clickX - suppressStartClientX, clickY - suppressStartClientY) <= SUPPRESS_CLICK_RADIUS_PX;
        if (!nearEnd && !nearStart) return;
      }
    }
    suppressClickUntil = 0;
    event.preventDefault();
    // Image/link activation also listens on this same document in capture phase.
    event.stopImmediatePropagation();
  };

  if (handlers.mouseEdges) {
    target.addEventListener("pointerdown", mouseDown as EventListener, true);
    target.addEventListener("mousedown", preventSelection, true);
    doc.addEventListener("pointermove", mouseMove, true);
    doc.addEventListener("pointerup", mouseUp, true);
    root?.addEventListener("pointerleave", leaveDocument);
    surface.addEventListener("lostpointercapture", lostCapture);
    win?.addEventListener("blur", cancelMouse);
  }
  target.addEventListener("touchstart", onTouchStart as EventListener, { capture: true, passive: true });
  target.addEventListener("touchmove", onTouchMove as EventListener, { capture: true, passive: false });
  target.addEventListener("touchend", onTouchEnd as EventListener, { capture: true, passive: true });
  target.addEventListener("touchcancel", onTouchCancel, { capture: true, passive: true });
  target.addEventListener("pointercancel", onPointerCancel, true);
  target.addEventListener("click", onClickCapture, true);

  return () => {
    if (handlers.mouseEdges) {
      target.removeEventListener("pointerdown", mouseDown as EventListener, true);
      target.removeEventListener("mousedown", preventSelection, true);
      doc.removeEventListener("pointermove", mouseMove, true);
      doc.removeEventListener("pointerup", mouseUp, true);
      root?.removeEventListener("pointerleave", leaveDocument);
      surface.removeEventListener("lostpointercapture", lostCapture);
      win?.removeEventListener("blur", cancelMouse);
      removeMouseWindowListeners();
    }
    if (mouse !== null) cancelMouse();
    else if (releaseBusy) onTouchCancel();
    else reset();
    if (oldTouchAction) surface.style.setProperty("touch-action", oldTouchAction, oldTouchPriority);
    else surface.style.removeProperty("touch-action");
    target.removeEventListener("touchstart", onTouchStart as EventListener, true);
    target.removeEventListener("touchmove", onTouchMove as EventListener, true);
    target.removeEventListener("touchend", onTouchEnd as EventListener, true);
    target.removeEventListener("touchcancel", onTouchCancel, true);
    target.removeEventListener("pointercancel", onPointerCancel, true);
    target.removeEventListener("click", onClickCapture, true);
  };
}
