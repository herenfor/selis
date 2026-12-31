/**
 * 可中断的合成层翻页驱动（WAAPI transform），在一段连续运动期间接管 viewer。
 *
 * 整章设为可见溢出再整体平移，在手机上每写一次 transform 都要约 50ms 主线程。
 * 这里改用“K 屏窗口”（最多 5 屏，短章按实际屏数）：viewer 仍是自身裁剪的滚动容器，宽度扩为 K 屏、左移
 * MID 屏，栏数按比例放大（栏宽/栏距不变，各栏绝对位置不变），body 只露出中间
 * 一屏；运动只写窗口内的 transform。短暂静止时保留窗口供下一次翻页复用；
 * 锚点/快照使用视觉坐标。空闲退出或导航（settleTo/dispose）恢复原内联几何。
 *
 * 视觉阅读偏移 = 窗口 scrollLeft + MID 屏宽 − translateX。
 */
import { expediteChapterHandoff } from "./chapterHandoffMotion";
import type { PageCompanion } from "./chapterJoin";
import type { InterruptResult, MotionSample, PageMotionDriver, SettlePlan, SettledKeyframeSample } from "./pageMotion";
import { buildSettleMotionKeyframes } from "./pageMotion";
import { pageAxisSign, readPageScroll, writePageScroll, type PageProgression } from "./pagedDirection";
import { holdInteractionBusy } from "../platform/cloudSyncActivity";

const WINDOW_SCREENS = 5;
/** Delay quiet edge scrollLeft recentering after landing so the final frame has zero raster/scroll hitch. */
const RECENTER_IDLE_DELAY_MS = 140;
const WINDOW_PROPERTIES = ["width", "margin-left", "column-count", "transform", "will-change"] as const;

export interface TransformMotionLayout {
  /** 各屏起点（与运动会话相同的 offsets）。 */
  readonly offsets: readonly number[];
  /** 屏宽：相邻屏起点之差（折叠几何下等于 viewer 宽）。 */
  readonly step: number;
  /** 每屏栏数（双页为 2）。 */
  readonly columnsPerScreen: number;
  readonly progression?: PageProgression;
  /** Native vertical text flows by block width, without CSS multicol. */
  readonly nativeVerticalFlow?: boolean;
  /** Optional bounded compositor window width in screens (default 5; single-page touch uses 3, spreads keep 5). */
  readonly windowScreens?: number;
}

/**
 * 跟着本章内容一起移动的另一个元素（A13-2 章边拼接屏的另一章 iframe）：位置 origin 时
 * 停在原位，内容每前进 1px 它也同向移动 1px。只写它的 transform，不读它。
 */
export interface MotionCompanion extends Omit<PageCompanion, "page"> {
  /** 与 offsets 同一坐标：本章停在这里时伴随元素恰好在原位。 */
  readonly origin: number;
}

/**
 * The surface a page-motion session drives. TransformPageMotion moves a
 * compositor window; CoverPageMotion animates a pure-compositor 2-layer cover sheet.
 * The extra members are no-ops for drivers that do not own a window.
 */
export interface PageMotionSurfaceDriver extends PageMotionDriver {
  /** True while this driver owns the current visual movement. */
  readonly active: boolean;
  /** Logical scrollLeft of the retained compositor window, or null. */
  readonly windowScroll: number | null;
  /** Stop at a position and restore normal geometry. */
  holdSettledAt(position: number): void;
  settleTo(position: number): void;
  expediteLanding(): void;
  setPointerHint?(anchorYNorm: number, currentYNorm: number): void;
  setMotionContact?(active: boolean): void;
  setSnapshotBlocked?(blocked: boolean): void;
  setHasPhotoBackground?(active: boolean): void;
  invalidateSnapshot?(): void;
  setCompanions(companions: readonly MotionCompanion[]): void;
}

export class TransformPageMotion implements PageMotionSurfaceDriver {
  private running: Animation | null = null;
  private releaseBusy: (() => void) | null = null;
  private companions: readonly MotionCompanion[] = [];
  private companionAnimations: Animation[] = [];
  private held: number;
  private generation = 0;
  private disposed = false;
  /** 窗口模式下的 scrollLeft；null 表示 viewer 处于正常几何。 */
  private windowStart: number | null = null;
  private restoreInline: (() => void) | null = null;
  private recenterTimer: ReturnType<typeof setTimeout> | null = null;
  private readonly windowScreens: number;
  private readonly windowMid: number;
  private readonly progression: PageProgression;

  constructor(
    private readonly viewer: HTMLElement,
    private readonly layout: TransformMotionLayout,
    initialPosition: number,
    private readonly onFault: (error: unknown) => void,
    private readonly writeRestScroll?: (position: number) => void,
  ) {
    this.held = initialPosition;
    this.progression = layout.progression ?? "ltr";
    const maxScreens = Math.max(1, Math.floor(layout.windowScreens ?? WINDOW_SCREENS));
    this.windowScreens = Math.min(maxScreens, layout.offsets.length);
    this.windowMid = Math.floor(this.windowScreens / 2);
  }

  /** The running page turn; while one runs, background sync waits. */
  private get animation(): Animation | null {
    return this.running;
  }

  private set animation(next: Animation | null) {
    this.running = next;
    if (next && !this.releaseBusy) this.releaseBusy = holdInteractionBusy();
    else if (!next && this.releaseBusy) {
      this.releaseBusy();
      this.releaseBusy = null;
    }
  }

  /** 是否处于窗口模式（运动中、拖动中或短暂空闲）。 */
  get active(): boolean {
    return this.windowStart !== null;
  }

  /** 当前窗口模式锁定的逻辑 scrollLeft；未开窗时为 null。 */
  get windowScroll(): number | null {
    return Number.isFinite(this.windowStart) ? this.windowStart : null;
  }

  read(): MotionSample {
    // 正常几何下以真实 scrollLeft 为准：两次运动之间可能有跳转/恢复直接改过它。
    if (this.windowStart === null) return { position: readPageScroll(this.viewer, this.progression) };
    if (!this.animation) return { position: this.held };
    // 只在中断/显式快照/收尾时读取，不逐帧读。
    const value = this.viewer.ownerDocument.defaultView?.getComputedStyle(this.viewer).transform ?? "none";
    const x = value === "none" ? 0 : new DOMMatrixReadOnly(value).m41;
    return { position: this.windowStart + this.windowMid * this.layout.step - x * pageAxisSign(this.progression) };
  }

  interrupt(): InterruptResult {
    this.clearDeferredRecenter();
    const sample = this.read();
    ++this.generation;
    const previous = this.animation;
    this.animation = null;
    // 先写入同位置的底层样式，再撤掉动画呈现；同一任务内完成，不 finish 到旧目标。
    this.held = sample.position;
    if (this.windowStart !== null) this.applyTransform();
    this.holdCompanions(sample.position);
    previous?.cancel();
    return { kind: "held", sample };
  }

  write(position: number): void {
    if (this.disposed) return;
    this.clearDeferredRecenter();
    this.held = position;
    if (!this.ensureWindow(position, position)) return;
    this.applyTransform();
    this.holdCompanions(position);
  }

  animateTo(position: number, plan: SettlePlan, done: () => void): void {
    if (this.disposed) return;
    this.clearDeferredRecenter();
    const from = this.windowStart === null ? readPageScroll(this.viewer, this.progression) : this.held;
    this.held = from;
    const ticket = ++this.generation;
    if (!this.ensureWindow(Math.min(from, position), Math.max(from, position))) {
      // A fault may synchronously dispose this driver and transfer ownership.
      if (this.disposed) return;
      // Extremely fast repeated inputs may span more than the bounded window.
      // Commit that target in normal geometry instead of exposing a clipped blank.
      this.settleTo(position);
      done();
      return;
    }
    if (plan.durationMs <= 0) {
      // Target is already settled inside the retained compositor window; hold without tearing down geometry.
      this.holdSettledAt(position);
      done();
      return;
    }
    const { samples, timing } = buildSettleMotionKeyframes(from, position, plan);
    const frames: Keyframe[] = samples.map((sample) => ({
      transform: this.transformFor(sample.position),
      ...(sample.offset === undefined ? {} : { offset: sample.offset }),
      ...(sample.easing === undefined ? {} : { easing: sample.easing }),
    }));
    let animation: Animation;
    let syncedStartTime: number | null = null;
    try {
      animation = this.viewer.animate(frames, timing);
      // Bind startTime synchronously to the current document timeline vsync so Chromium's
      // compositor does not stall 1–2 frames in the pending state repeating `from` on release.
      const timelineNow = animation.timeline?.currentTime;
      if (typeof timelineNow === "number" && Number.isFinite(timelineNow)) {
        animation.startTime = timelineNow;
        syncedStartTime = timelineNow;
      }
    } catch (error) {
      this.onFault(error);
      if (this.disposed) return;
      this.settleTo(position);
      done();
      return;
    }
    this.animation = animation;
    const paired = this.animateCompanions(samples, timing, syncedStartTime);
    if (!paired) {
      // Never run just the viewer if the other half cannot be animated.
      void animation.finished.catch(() => {});
      this.holdSettledAt(position);
      done();
      return;
    }
    void animation.finished.then(() => {
      if (this.disposed || ticket !== this.generation || this.animation !== animation) return;
      this.held = position;
      this.applyTransform();
      this.holdCompanions(position);
      this.animation = null;
      animation.cancel();
      done();
    }, (error) => {
      // cancel 会使 finished 拒绝：只有当前这一轮的拒绝才是真故障。
      if (this.disposed || ticket !== this.generation) return;
      this.animation = null;
      this.onFault(error);
    });
  }

  expediteLanding(): void {
    if (this.animation) expediteChapterHandoff([this.animation, ...this.companionAnimations]);
  }

  /**
   * 落定仅更新视觉 transform（零 scrollLeft 跳变与零尾帧栅格化顿挫）；
   * 若停在 3 屏窗口边缘，静默延后 140ms 空闲后再居中，确保下一次向任意方向翻页仍零卡顿。
   */
  holdSettledAt(position: number): void {
    if (this.disposed) return;
    this.clearDeferredRecenter();
    ++this.generation;
    const previous = this.animation;
    this.animation = null;
    this.held = position;
    if (this.windowStart !== null) {
      this.applyTransform();
      this.scheduleDeferredRecenter(position);
    } else {
      this.writeSettledScroll(position);
    }
    this.holdCompanions(position);
    previous?.cancel();
  }

  private clearDeferredRecenter(): void {
    if (this.recenterTimer !== null) {
      clearTimeout(this.recenterTimer);
      this.recenterTimer = null;
    }
  }

  private scheduleDeferredRecenter(position: number): void {
    if (this.windowStart === null || this.windowScreens >= this.layout.offsets.length) return;
    const step = this.layout.step;
    if (!(step > 0)) return;
    const span = (this.windowScreens - 1) * step;
    const start = this.windowStart;
    if (position > start + 0.5 && position < start + span - 0.5) return;
    const ticket = this.generation;
    this.recenterTimer = setTimeout(() => {
      this.recenterTimer = null;
      if (this.disposed || this.animation || this.windowStart === null || ticket !== this.generation) return;
      if (Math.abs(this.held - position) > 0.5) return;
      this.recenterWindowIfAtEdge(position);
      this.applyTransform();
    }, RECENTER_IDLE_DELAY_MS);
  }

  /**
   * 落定在窗口边缘且章节前后仍有未覆盖页时，在同一微任务内原子更新 scrollLeft + transform，
   * 保持屏幕可见像素完全不变，使 3 屏触控窗口始终预热 [prev, current, next] 三屏。
   */
  private recenterWindowIfAtEdge(position: number): void {
    if (this.windowStart === null || this.windowScreens >= this.layout.offsets.length) return;
    const step = this.layout.step;
    if (!(step > 0)) return;
    const span = (this.windowScreens - 1) * step;
    const start = this.windowStart;
    const atLowEdge = position <= start + 0.5;
    const atHighEdge = position >= start + span - 0.5;
    if (!atLowEdge && !atHighEdge) return;
    const maxStart = Math.max(0, this.viewer.scrollWidth - this.viewer.clientWidth);
    const wanted = Math.round(position - this.windowMid * step);
    const target = Math.max(0, Math.min(maxStart, wanted));
    if (Math.abs(target - start) <= 0.5) return;
    this.windowStart = target;
    writePageScroll(this.viewer, target, this.progression);
    this.windowStart = readPageScroll(this.viewer, this.progression);
  }

  /**
   * 立即在已展开的窗口内跳到指定位置（不触发 5x→1x→5x 退窗再扩窗）。
   * 若驱动已释放或未开窗则返回 false，由宿主回退常规路径。
   */
  jumpInWindow(position: number): boolean {
    if (this.disposed || this.windowStart === null) return false;
    this.clearDeferredRecenter();
    ++this.generation;
    const previous = this.animation;
    this.animation = null;
    this.held = position;
    if (!this.ensureWindow(position, position)) {
      previous?.cancel();
      return false;
    }
    this.applyTransform();
    this.holdCompanions(position);
    previous?.cancel();
    return true;
  }

  /**
   * 收尾：撤窗口、恢复原内联几何，并把正常滚动位置停在 position。同一任务内
   * 完成，屏幕只会看到同一位置（不闪回、不残留旧惯性）。
   */
  settleTo(position: number): void {
    if (this.disposed) return;
    this.clearDeferredRecenter();
    ++this.generation;
    const previous = this.animation;
    this.animation = null;
    this.held = position;
    if (this.windowStart !== null) {
      this.windowStart = null;
      this.restoreInline?.();
      this.restoreInline = null;
    }
    this.writeSettledScroll(position);
    this.holdCompanions(position);
    previous?.cancel();
  }

  private writeSettledScroll(position: number): void {
    if (this.writeRestScroll) this.writeRestScroll(position);
    else writePageScroll(this.viewer, position, this.progression);
  }

  /** 换一组伴随元素：立即按当前位置摆好（旧的一组保持最后的位置，由宿主收回）。 */
  setCompanions(companions: readonly MotionCompanion[]): void {
    if (this.disposed) return;
    this.cancelCompanionAnimations();
    this.companions = companions;
    this.holdCompanions(this.read().position);
  }

  dispose(): void {
    if (this.disposed) return;
    const position = this.read().position;
    this.settleTo(position);
    this.disposed = true;
  }

  private companionTransform(companion: MotionCompanion, position: number): string {
    return `translate3d(${pageAxisSign(this.progression) * (companion.origin - position)}px, 0, 0)`;
  }

  private holdCompanions(position: number): void {
    for (const companion of this.companions) {
      companion.element.style.setProperty("transform", this.companionTransform(companion, position));
    }
    this.cancelCompanionAnimations();
  }

  private cancelCompanionAnimations(): void {
    const running = this.companionAnimations;
    this.companionAnimations = [];
    for (const animation of running) animation.cancel();
  }

  /** 与本章内容同一时长、同一曲线、同一 startTime；被中断或落定时随主动画一起收回。 */
  private animateCompanions(samples: readonly SettledKeyframeSample[],
    timing: KeyframeAnimationOptions, syncedStartTime: number | null): boolean {
    this.cancelCompanionAnimations();
    for (const companion of this.companions) {
      try {
        const animation = companion.element.animate(samples.map((sample) => ({
          transform: this.companionTransform(companion, sample.position),
          ...(sample.offset === undefined ? {} : { offset: sample.offset }),
          ...(sample.easing === undefined ? {} : { easing: sample.easing }),
        })), timing);
        if (syncedStartTime !== null) animation.startTime = syncedStartTime;
        void animation.finished?.catch?.(() => {});
        this.companionAnimations.push(animation);
      } catch {
        return false;
      }
    }
    return true;
  }

  private transformFor(position: number): string {
    const start = this.windowStart ?? 0;
    return `translateX(${pageAxisSign(this.progression) * (start + this.windowMid * this.layout.step - position)}px)`;
  }

  private applyTransform(): void {
    this.viewer.style.setProperty("transform", this.transformFor(this.held));
  }

  /**
   * 让 [low, high] 落在窗口可视范围内。已在范围内则不动窗口（每次挪窗口都会
   * 换一批内容栅格化）；挪窗口时同一任务内同时改 scrollLeft 与 transform。
   * 进入窗口后整章内容宽度必须不变，否则说明栏位被改动，恢复并报故障。
   */
  private ensureWindow(low: number, high: number): boolean {
    const viewer = this.viewer;
    const { step, columnsPerScreen } = this.layout;
    if (!(step > 0)) return false;
    if (high - low > (this.windowScreens - 1) * step + 0.5) return false;
    if (this.windowStart === null) {
      const before = viewer.scrollWidth;
      const width = viewer.clientWidth;
      const snapshot = WINDOW_PROPERTIES.map((property) => ({
        property,
        value: viewer.style.getPropertyValue(property),
        priority: viewer.style.getPropertyPriority(property),
      }));
      this.restoreInline = () => {
        for (const item of snapshot) {
          if (item.value) viewer.style.setProperty(item.property, item.value, item.priority);
          else viewer.style.removeProperty(item.property);
        }
      };
      // The last column has no trailing gap. Multiplying step by K adds that
      // gap to the window and changes column width in ordinary single-page layouts.
      // Preserve any centering margin-left (e.g. wide manual-gap spreads) so the
      // retained compositor window keeps the exact stationary visual origin.
      const computedMarginLeft = viewer.ownerDocument?.defaultView?.getComputedStyle?.(viewer)?.marginLeft;
      const rawMarginLeft = computedMarginLeft && computedMarginLeft !== ""
        ? computedMarginLeft
        : viewer.style.getPropertyValue("margin-left");
      const baseMarginLeft = Number.parseFloat(rawMarginLeft || "0") || 0;
      const rawRectWidth = typeof viewer.getBoundingClientRect === "function"
        ? viewer.getBoundingClientRect().width
        : 0;
      const baseWidth =
        rawRectWidth > 0 && Number.isFinite(rawRectWidth) && Math.abs(rawRectWidth - width) <= 2
          ? rawRectWidth
          : width;
      viewer.style.setProperty("width", `${baseWidth + (this.windowScreens - 1) * step}px`);
      const physicalMid = this.progression === "rtl" ? this.windowScreens - 1 - this.windowMid : this.windowMid;
      viewer.style.setProperty("margin-left", `${baseMarginLeft - physicalMid * step}px`);
      if (!this.layout.nativeVerticalFlow) {
        viewer.style.setProperty("column-count", String(this.windowScreens * columnsPerScreen));
      }
      viewer.style.setProperty("will-change", "transform");
      const after = viewer.scrollWidth;
      const expected = Math.max(before, viewer.clientWidth);
      const scrollWidthTolerance = Math.max(
        1,
        Math.min(8, Math.ceil(this.layout.offsets.length * 0.04)),
      );
      if (Math.abs(after - expected) > scrollWidthTolerance) {
        this.restoreInline();
        this.restoreInline = null;
        this.onFault(new Error(`page motion window changed layout (${before} → ${after})`));
        return false;
      }
      this.windowStart = -Infinity;
    }
    const span = (this.windowScreens - 1) * step;
    const start = this.windowStart as number;
    if (low >= start && high <= start + span) return true;
    const maxStart = Math.max(0, viewer.scrollWidth - viewer.clientWidth);
    const wanted = Math.round((low + high) / 2 - this.windowMid * step);
    const target = Math.max(0, Math.min(maxStart, wanted));
    this.windowStart = target;
    writePageScroll(viewer, target, this.progression);
    this.windowStart = readPageScroll(viewer, this.progression);
    this.applyTransform();
    return true;
  }
}
