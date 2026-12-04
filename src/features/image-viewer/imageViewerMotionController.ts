/**
 * ImageViewer Tier-0 命令式物理手势与弹簧过渡控制器（P1-03）：
 *
 * 1. 拖动（平移 / 捏合 / 切图跟手）全程不触发 React `setState`，
 *    直接以首帧零延迟 + 帧内 rAF 合并写入 `img.style.transform`；
 * 2. 边界橡皮筋阻尼（`applyRubberBandPan`）：拖过边界时渐近衰减，松手回弹；
 * 3. 松手惯性滑行（120Hz 帧率无关指数衰减）与碰边弹簧回弹；
 * 4. 双击放大、`+/-` 缩放、90° 旋转、左右切图采用 220ms 临界阻尼弹簧 WAAPI 合成器过渡
 *    （复用 P1-01 `gesturePhysics.ts`），底层样式同步落位且支持半途打断。
 */
import {
  VelocityTracker,
  createSpringSettlePlan,
  evaluateSpringProgress,
  highRefreshKeyframeCount,
} from "../paged-reader/gesturePhysics";

type SpringSettlePlan = ReturnType<typeof createSpringSettlePlan>;
import {
  MIN_IMAGE_SCALE,
  clampImagePan,
  type ImageTransform,
} from "../../ui/imageViewerGeometry";

export const IMAGE_TRANSITION_MS = 220;
const INERTIA_DECAY_TAU_MS = 260;
const INERTIA_MIN_VELOCITY = 0.15;
const INERTIA_STOP_VELOCITY = 0.02;
const RUBBER_BAND_CONSTANT = 0.55;
const RUBBER_BAND_MIN_DIM = 180;

export interface ImageBounds {
  readonly boundsWidth: number;
  readonly boundsHeight: number;
  readonly viewportWidth: number;
  readonly viewportHeight: number;
}

export function rubberBandOffset(overscroll: number, dimension: number): number {
  const abs = Math.abs(overscroll);
  if (abs === 0) return 0;
  const dim = Math.max(RUBBER_BAND_MIN_DIM, dimension);
  const damped = (RUBBER_BAND_CONSTANT * abs * dim) / (dim + RUBBER_BAND_CONSTANT * abs);
  return Math.sign(overscroll) * damped;
}

/** 边界内 1:1 跟手，超出平移边界时施加橡皮筋渐近阻尼。 */
export function applyRubberBandPan(
  transform: ImageTransform,
  bounds: ImageBounds,
): ImageTransform {
  const scale = Number.isFinite(transform.scale) && transform.scale > 0 ? transform.scale : MIN_IMAGE_SCALE;
  const maxX = Math.max(0, (bounds.boundsWidth * scale - bounds.viewportWidth) / 2);
  const maxY = Math.max(0, (bounds.boundsHeight * scale - bounds.viewportHeight) / 2);

  const dampAxis = (val: number, max: number, viewDim: number): number => {
    if (!Number.isFinite(val)) return 0;
    if (val > max) return max + rubberBandOffset(val - max, viewDim);
    if (val < -max) return -max + rubberBandOffset(val + max, viewDim);
    return val === 0 ? 0 : val;
  };

  return {
    scale,
    x: dampAxis(transform.x, maxX, bounds.viewportWidth),
    y: dampAxis(transform.y, maxY, bounds.viewportHeight),
  };
}

export function formatImageTransform(
  t: ImageTransform,
  swipeOffset: number,
  rotationDeg: number,
): string {
  const tx = t.x + swipeOffset;
  const x = Math.abs(tx) < 1e-6 ? 0 : tx;
  const y = Math.abs(t.y) < 1e-6 ? 0 : t.y;
  return `translate(${x}px, ${y}px) rotate(${rotationDeg}deg) scale(${t.scale})`;
}

function prefersReducedMotion(): boolean {
  if (typeof document !== "undefined" && document.documentElement?.dataset?.motion === "reduced") {
    return true;
  }
  if (typeof window !== "undefined" && typeof window.matchMedia === "function") {
    try {
      return window.matchMedia("(prefers-reduced-motion: reduce)").matches;
    } catch {
      return false;
    }
  }
  return false;
}

export interface ImageViewerMotionCallbacks {
  readonly onSettled: (transform: ImageTransform) => void;
  readonly onSwipeStateChange?: (swiping: boolean) => void;
}

export class ImageViewerMotionController {
  private img: HTMLImageElement | null = null;
  private overlay: HTMLElement | null = null;
  private transform: ImageTransform = { scale: MIN_IMAGE_SCALE, x: 0, y: 0 };
  private swipeOffset = 0;
  private rotationDeg = 0;
  private pendingPaintRaf: number | null = null;
  private paintDirty = false;
  private inertiaRaf: number | null = null;
  private activeAnimation: Animation | null = null;
  private activeSpring: {
    readonly kind: "transform" | "swipe" | "rotation";
    readonly plan: SpringSettlePlan;
    readonly duration: number;
    readonly startTimeMs: number;
    readonly from: ImageTransform;
    readonly to: ImageTransform;
  } | null = null;
  private readonly velX = new VelocityTracker({ windowMs: 36, idleMs: 60 });
  private readonly velY = new VelocityTracker({ windowMs: 36, idleMs: 60 });

  constructor(private readonly callbacks: ImageViewerMotionCallbacks) {}

  attach(img: HTMLImageElement | null, overlay: HTMLElement | null): void {
    this.img = img;
    this.overlay = overlay;
    if (img) {
      this.paintNow();
    }
  }

  get currentTransform(): ImageTransform {
    return this.transform;
  }

  get currentSwipeOffset(): number {
    return this.swipeOffset;
  }

  get currentRotationDeg(): number {
    return this.rotationDeg;
  }

  /**
   * 采样当前屏幕可见变换（若处于 WAAPI 弹簧过渡中途，按进度求值冻结当前位置；
   * 若处于惯性滑行中途，直接定格在当前实时 `this.transform`），随后终止在途动画并返回实时变换。
   */
  captureLiveTransform(): ImageTransform {
    const anim = this.activeAnimation;
    const spring = this.activeSpring;
    if (anim && spring && spring.kind === "transform" && anim.playState !== "finished") {
      const ct = typeof anim.currentTime === "number" && Number.isFinite(anim.currentTime)
        ? anim.currentTime
        : null;
      const nowMs = typeof performance !== "undefined" ? performance.now() : Date.now();
      const elapsed = ct !== null ? ct : nowMs - spring.startTimeMs;
      const midFlight = ct !== null
        ? ct >= 0 && ct < spring.duration
        : elapsed > 0 && elapsed < spring.duration;
      if (midFlight && spring.duration > 0) {
        const u = Math.max(0, Math.min(1, elapsed / spring.duration));
        const p = evaluateSpringProgress(spring.plan, u);
        this.transform = {
          scale: spring.from.scale + (spring.to.scale - spring.from.scale) * p,
          x: spring.from.x + (spring.to.x - spring.from.x) * p,
          y: spring.from.y + (spring.to.y - spring.from.y) * p,
        };
      }
    }
    this.stopAnimations();
    this.paintNow();
    return this.transform;
  }

  /** 开始新交互手势：采样并定格当前可见位置，中断惯性与弹簧过渡，重置速度采样器。 */
  beginInteraction(): void {
    this.captureLiveTransform();
    this.velX.reset();
    this.velY.reset();
  }

  /** 记录单指平移采样（px + ms），供松手惯性滑行使用。 */
  recordPanSample(x: number, y: number, now?: number): void {
    const t = now ?? (typeof performance !== "undefined" ? performance.now() : Date.now());
    this.velX.addSample(x, t);
    this.velY.addSample(y, t);
  }

  /**
   * 手势期间命令式更新 transform（零 React setState）：
   * 帧首立即写入 DOM，同帧内多余高频事件合并至下一次 rAF。
   */
  setGestureTransform(next: ImageTransform): void {
    this.transform = next;
    this.schedulePaint();
  }

  /** 手势期间命令式更新切图横向跟手偏移（零 React setState）。 */
  setGestureSwipeOffset(offset: number): void {
    const wasSwiping = this.swipeOffset !== 0;
    const isSwiping = offset !== 0;
    this.swipeOffset = offset;
    if (wasSwiping !== isSwiping) {
      if (this.overlay) {
        this.overlay.classList.toggle("is-swiping", isSwiping);
      }
      this.callbacks.onSwipeStateChange?.(isSwiping);
    }
    this.schedulePaint();
  }

  /**
   * 手势结束后结算：
   * - 若处于橡皮筋越界区：平滑弹簧回弹到合法边界；
   * - 若离手速度达到阈值：启动 120Hz 帧率无关指数惯性滑行（碰边平滑衰减回弹）；
   * - 否则直接落定并通知 React 同步一次 UI 控件状态。
   */
  releasePan(bounds: ImageBounds, cancelled = false): void {
    const clamped = clampImagePan(
      this.transform,
      bounds.boundsWidth,
      bounds.boundsHeight,
      bounds.viewportWidth,
      bounds.viewportHeight,
    );
    const outOfBounds =
      Math.abs(clamped.x - this.transform.x) > 0.5 || Math.abs(clamped.y - this.transform.y) > 0.5;

    if (cancelled) {
      const from = this.transform;
      this.transform = clamped;
      this.paintNow();
      if (outOfBounds) {
        this.runSpringTransition(from, clamped, this.rotationDeg, this.rotationDeg);
      }
      this.callbacks.onSettled(clamped);
      return;
    }

    if (outOfBounds) {
      const from = this.transform;
      this.transform = clamped;
      this.paintNow();
      this.runSpringTransition(from, clamped, this.rotationDeg, this.rotationDeg);
      this.callbacks.onSettled(clamped);
      return;
    }

    const now = typeof performance !== "undefined" ? performance.now() : Date.now();
    let vx = this.velX.velocity(now);
    let vy = this.velY.velocity(now);
    const speed = Math.hypot(vx, vy);
    if (speed < INERTIA_MIN_VELOCITY || typeof requestAnimationFrame !== "function") {
      this.transform = clamped;
      this.paintNow();
      this.callbacks.onSettled(clamped);
      return;
    }

    let lastTime = now;
    const maxX = Math.max(0, (bounds.boundsWidth * this.transform.scale - bounds.viewportWidth) / 2);
    const maxY = Math.max(0, (bounds.boundsHeight * this.transform.scale - bounds.viewportHeight) / 2);

    const tick = (frameNow: number): void => {
      this.inertiaRaf = null;
      const dt = Math.min(32, Math.max(1, frameNow - lastTime));
      lastTime = frameNow;
      const decay = Math.exp(-dt / INERTIA_DECAY_TAU_MS);
      const nextX = this.transform.x + vx * dt;
      const nextY = this.transform.y + vy * dt;
      vx *= decay;
      vy *= decay;

      const hitX = nextX > maxX || nextX < -maxX;
      const hitY = nextY > maxY || nextY < -maxY;
      if (hitX) vx *= 0.35;
      if (hitY) vy *= 0.35;

      this.transform = applyRubberBandPan({ scale: this.transform.scale, x: nextX, y: nextY }, bounds);
      this.paintNow();

      const remainingSpeed = Math.hypot(vx, vy);
      if (remainingSpeed < INERTIA_STOP_VELOCITY) {
        const finalClamped = clampImagePan(
          this.transform,
          bounds.boundsWidth,
          bounds.boundsHeight,
          bounds.viewportWidth,
          bounds.viewportHeight,
        );
        const needBounce =
          Math.abs(finalClamped.x - this.transform.x) > 0.5 ||
          Math.abs(finalClamped.y - this.transform.y) > 0.5;
        const from = this.transform;
        this.transform = finalClamped;
        this.paintNow();
        if (needBounce) {
          this.runSpringTransition(from, finalClamped, this.rotationDeg, this.rotationDeg);
        }
        this.callbacks.onSettled(finalClamped);
        return;
      }
      this.inertiaRaf = requestAnimationFrame(tick);
    };
    this.inertiaRaf = requestAnimationFrame(tick);
  }

  /** 适配态横滑取消回弹（未达换图阈值时 220ms 弹簧归零）。 */
  snapSwipeBack(): void {
    const fromOffset = this.swipeOffset;
    if (fromOffset === 0) return;
    this.swipeOffset = 0;
    if (this.overlay) this.overlay.classList.remove("is-swiping");
    this.callbacks.onSwipeStateChange?.(false);
    this.paintNow();
    if (Math.abs(fromOffset) > 0.5) {
      this.runSpringTransition(
        { ...this.transform, x: this.transform.x + fromOffset },
        this.transform,
        this.rotationDeg,
        this.rotationDeg,
        "swipe",
      );
    }
  }

  /** 离散缩放过渡（双击放大、`+/-`、100% 适配切换）：同步写入终态并用 220ms 弹簧平滑过渡。 */
  animateTo(next: ImageTransform, bounds: ImageBounds, animate = true): ImageTransform {
    const from = this.captureLiveTransform();
    const clamped = clampImagePan(
      next,
      bounds.boundsWidth,
      bounds.boundsHeight,
      bounds.viewportWidth,
      bounds.viewportHeight,
    );
    this.transform = clamped;
    this.paintNow();
    if (
      animate &&
      (Math.abs(clamped.scale - from.scale) > 0.001 ||
        Math.abs(clamped.x - from.x) > 0.5 ||
        Math.abs(clamped.y - from.y) > 0.5)
    ) {
      this.runSpringTransition(from, clamped, this.rotationDeg, this.rotationDeg, "transform");
    }
    this.callbacks.onSettled(clamped);
    return clamped;
  }

  /** 90° 旋转弹簧过渡（沿最短方向旋转 delta * 90°，不反向转 270°）。 */
  animateRotation(nextQuarterTurns: number, deltaTurns: number): void {
    const fromTransform = this.captureLiveTransform();
    const targetDeg = nextQuarterTurns * 90;
    const startDeg = targetDeg - deltaTurns * 90;
    this.rotationDeg = targetDeg;
    this.transform = { scale: MIN_IMAGE_SCALE, x: 0, y: 0 };
    this.swipeOffset = 0;
    this.paintNow();
    this.runSpringTransition(fromTransform, this.transform, startDeg, targetDeg, "rotation");
  }

  /** 左右切图入场过渡（220ms 弹簧轻推 + 淡入）。 */
  animateImageSwitch(direction: 1 | -1, initialOffsetPx = 0): void {
    this.stopAnimations();
    this.transform = { scale: MIN_IMAGE_SCALE, x: 0, y: 0 };
    this.swipeOffset = 0;
    this.rotationDeg = 0;
    this.paintNow();
    const img = this.img;
    if (!img || typeof img.animate !== "function" || prefersReducedMotion()) return;
    const startX = initialOffsetPx !== 0 ? initialOffsetPx : direction * 48;
    const plan = createSpringSettlePlan(Math.abs(startX), null, {
      minDurationMs: 200,
      maxDurationMs: IMAGE_TRANSITION_MS,
      omega: 26,
    });
    const segments = highRefreshKeyframeCount(plan.durationMs || IMAGE_TRANSITION_MS);
    const frames: Keyframe[] = [];
    for (let k = 0; k <= segments; k++) {
      const u = k / segments;
      const p = evaluateSpringProgress(plan, u);
      const x = startX * (1 - p);
      frames.push({
        transform: formatImageTransform(this.transform, x, 0),
        opacity: 0.72 + 0.28 * p,
        offset: u,
      });
    }
    try {
      const anim = img.animate(frames, {
        duration: plan.durationMs || IMAGE_TRANSITION_MS,
        easing: "linear",
      });
      this.activeAnimation = anim;
      void anim.finished?.then(
        () => { if (this.activeAnimation === anim) this.activeAnimation = null; },
        () => { if (this.activeAnimation === anim) this.activeAnimation = null; },
      );
    } catch {
      /* 降级静态落位 */
    }
  }

  /** 同步状态复位（换图、窗口 resize、关闭浮层）。 */
  syncState(transform: ImageTransform, rotationDeg: number, swipeOffset = 0): void {
    this.stopAnimations();
    this.transform = transform;
    this.rotationDeg = rotationDeg;
    this.swipeOffset = swipeOffset;
    if (this.overlay) this.overlay.classList.toggle("is-swiping", swipeOffset !== 0);
    this.paintNow();
  }

  stopAnimations(): void {
    if (this.pendingPaintRaf !== null && typeof cancelAnimationFrame === "function") {
      cancelAnimationFrame(this.pendingPaintRaf);
      this.pendingPaintRaf = null;
    }
    this.paintDirty = false;
    if (this.inertiaRaf !== null && typeof cancelAnimationFrame === "function") {
      cancelAnimationFrame(this.inertiaRaf);
      this.inertiaRaf = null;
    }
    if (this.activeAnimation) {
      const anim = this.activeAnimation;
      this.activeAnimation = null;
      this.activeSpring = null;
      try { anim.cancel(); } catch { /* ignore */ }
    } else {
      this.activeSpring = null;
    }
  }

  dispose(): void {
    this.stopAnimations();
    this.img = null;
    this.overlay = null;
  }

  private schedulePaint(): void {
    if (this.pendingPaintRaf === null) {
      this.paintNow();
      this.paintDirty = false;
      if (typeof requestAnimationFrame === "function") {
        this.pendingPaintRaf = requestAnimationFrame(() => {
          this.pendingPaintRaf = null;
          if (this.paintDirty) {
            this.paintDirty = false;
            this.paintNow();
          }
        });
      }
      return;
    }
    this.paintDirty = true;
  }

  private paintNow(): void {
    if (!this.img) return;
    this.img.style.transform = formatImageTransform(
      this.transform,
      this.swipeOffset,
      this.rotationDeg,
    );
  }

  private runSpringTransition(
    from: ImageTransform,
    to: ImageTransform,
    fromDeg: number,
    toDeg: number,
    kind: "transform" | "swipe" | "rotation" = "transform",
  ): void {
    const img = this.img;
    if (!img || typeof img.animate !== "function" || prefersReducedMotion()) return;
    const metric = Math.max(
      Math.hypot(to.x - from.x, to.y - from.y),
      Math.abs(to.scale - from.scale) * 200,
      Math.abs(toDeg - fromDeg) * 2,
      80,
    );
    const plan = createSpringSettlePlan(metric, null, {
      minDurationMs: 200,
      maxDurationMs: 240,
      omega: 26,
    });
    const duration = plan.durationMs || IMAGE_TRANSITION_MS;
    const segments = highRefreshKeyframeCount(duration);
    const frames: Keyframe[] = [];
    for (let k = 0; k <= segments; k++) {
      const u = k / segments;
      const p = evaluateSpringProgress(plan, u);
      const t: ImageTransform = {
        scale: from.scale + (to.scale - from.scale) * p,
        x: from.x + (to.x - from.x) * p,
        y: from.y + (to.y - from.y) * p,
      };
      const deg = fromDeg + (toDeg - fromDeg) * p;
      frames.push({
        transform: formatImageTransform(t, 0, deg),
        offset: u,
      });
    }
    try {
      const anim = img.animate(frames, { duration, easing: "linear" });
      this.activeAnimation = anim;
      this.activeSpring = {
        kind,
        plan,
        duration,
        startTimeMs: typeof performance !== "undefined" ? performance.now() : Date.now(),
        from,
        to,
      };
      const clearActive = () => {
        if (this.activeAnimation === anim) {
          this.activeAnimation = null;
          this.activeSpring = null;
        }
      };
      void anim.finished?.then(clearActive, clearActive);
    } catch {
      /* 降级静态落位 */
    }
  }
}
