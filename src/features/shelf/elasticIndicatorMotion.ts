/**
 * 轴向参数化的 120Hz 纯 GPU 弹性指示线 WAAPI 控制器。
 * 统一驱动侧边栏共享竖线（`axis: "y"`）与状态栏底部滑移线（`axis: "x"`）。
 */

import { uiMotionReduced } from "../../ui/motionPreference";
import {
  cancelAnimationSafe,
  onAnimationSettled,
  readCurrentTransform,
  sampleSpringCurve,
  syncAnimationStartTimes,
  type SpringParams,
} from "./springPhysics";

export interface ElasticIndicatorConfig {
  readonly axis: "x" | "y";
  readonly spring: SpringParams;
  readonly curve?: readonly number[];
  readonly insetPx?: number;
  readonly stretchFactor: number;
  readonly maxStretchPx: number;
  readonly positiveTrailRatio: number;
}

export class ElasticIndicatorController {
  private readonly cfg: ElasticIndicatorConfig;
  private readonly curve: readonly number[];
  private pos = 0;
  private size = 1;
  private initialized = false;
  private generation = 0;
  private activeAnim: Animation | null = null;
  private warmupAnim: Animation | null = null;
  private warmed = false;
  private lastBar: HTMLElement | null = null;
  private disposed = false;

  constructor(config: ElasticIndicatorConfig) {
    this.cfg = config;
    this.curve = config.curve ?? sampleSpringCurve(config.spring);
  }

  /** 预热指示线 GPU 合成层，避免首次切换临时升层掉帧。 */
  warmup(bar: HTMLElement | null): void {
    if (this.disposed || this.warmed || !bar || uiMotionReduced()) return;
    if (this.activeAnim || typeof bar.animate !== "function") return;
    this.warmed = true;
    this.lastBar = bar;
    const basePos = this.initialized ? this.pos : 0;
    const baseSize = this.initialized ? this.size : 1;
    const anim = bar.animate(
      [
        { transform: this.formatTransform(basePos, Math.max(1, baseSize * 0.999)) },
        { transform: this.formatTransform(basePos, baseSize) },
      ],
      { duration: 16 },
    );
    this.warmupAnim = anim;
    onAnimationSettled(anim, () => {
      if (this.warmupAnim === anim) this.warmupAnim = null;
    });
  }

  /** 将指示线滑移或立即定位至目标激活项。 */
  animateTo(container: HTMLElement | null, bar: HTMLElement | null, target: HTMLElement | null, immediate?: boolean): void {
    if (this.disposed || !container || !bar) return;
    this.lastBar = bar;
    cancelAnimationSafe(this.warmupAnim);
    this.warmupAnim = null;
    if (!target) return this.hideBar(bar);

    const cRect = container.getBoundingClientRect();
    const tRect = target.getBoundingClientRect();
    const isY = this.cfg.axis === "y";
    const extent = isY ? tRect.height : tRect.width;
    if (extent <= 0) return this.hideBar(bar);

    const scroll = isY
      ? (Number.isFinite(container.scrollTop) ? container.scrollTop : 0)
      : (Number.isFinite(container.scrollLeft) ? container.scrollLeft : 0);
    const client = isY
      ? (Number.isFinite(container.clientTop) ? container.clientTop : 0)
      : (Number.isFinite(container.clientLeft) ? container.clientLeft : 0);
    const rawPos = (isY ? tRect.top - cRect.top : tRect.left - cRect.left) - client + scroll;
    const inset = this.cfg.insetPx ? Math.min(this.cfg.insetPx, Math.max(0, (extent - 6) / 2)) : 0;
    const targetPos = isY ? Math.max(0, rawPos + inset) : rawPos + inset;
    const targetSize = Math.max(1, extent - inset * 2);

    bar.style[isY ? "height" : "width"] = "1px";
    bar.style.transformOrigin = isY ? "top left" : "left center";

    let fromPos = this.pos;
    let fromSize = this.size;
    if (this.activeAnim) {
      const live = readCurrentTransform(bar);
      if (live) {
        fromPos = isY ? live.ty : live.tx;
        fromSize = isY ? live.sy : live.sx;
      }
      cancelAnimationSafe(this.activeAnim);
      this.activeAnim = null;
    }

    const finalTransform = this.formatTransform(targetPos, targetSize);
    const deltaPos = targetPos - fromPos;
    const deltaSize = targetSize - fromSize;
    const distance = Math.abs(deltaPos);
    const shouldJump =
      Boolean(immediate) ||
      !this.initialized ||
      uiMotionReduced() ||
      typeof bar.animate !== "function" ||
      (distance < 0.5 && Math.abs(deltaSize) < 0.5);

    this.pos = targetPos;
    this.size = targetSize;
    this.initialized = true;
    const gen = ++this.generation;
    bar.style.opacity = "1";
    bar.style.transform = finalTransform;
    if (shouldJump) {
      bar.style.removeProperty("will-change");
      return;
    }

    const lastIdx = this.curve.length - 1;
    const maxStretch = Math.min(distance * this.cfg.stretchFactor, this.cfg.maxStretchPx);
    const trailRatio = deltaPos >= 0 ? this.cfg.positiveTrailRatio : 1 - this.cfg.positiveTrailRatio;
    const frames: Keyframe[] = new Array(this.curve.length);
    for (let i = 0; i < this.curve.length; i++) {
      const offset = i / lastIdx;
      const p = this.curve[i];
      const basePos = fromPos + deltaPos * p;
      const baseSize = Math.max(1, fromSize + deltaSize * p);
      const stretch = offset < 0.78 ? maxStretch * Math.sin(Math.PI * (offset / 0.78)) * Math.exp(-1.9 * offset) : 0;
      const drawPos = isY ? Math.max(0, basePos - stretch * trailRatio) : basePos - stretch * trailRatio;
      frames[i] = { offset, transform: this.formatTransform(drawPos, Math.max(1, baseSize + stretch)) };
    }
    frames[lastIdx] = { offset: 1, transform: finalTransform };

    bar.style.willChange = "transform";
    const anim = bar.animate(frames, { duration: this.cfg.spring.durationMs, easing: "linear" });
    syncAnimationStartTimes([anim]);
    this.activeAnim = anim;
    onAnimationSettled(anim, () => {
      if (this.generation !== gen) return;
      this.activeAnim = null;
      bar.style.removeProperty("will-change");
    });
  }

  revive(): void {
    this.disposed = false;
  }

  dispose(): void {
    this.disposed = true;
    this.generation += 1;
    cancelAnimationSafe(this.warmupAnim);
    this.warmupAnim = null;
    cancelAnimationSafe(this.activeAnim);
    this.activeAnim = null;
    this.lastBar?.style.removeProperty("will-change");
    this.lastBar = null;
  }

  private formatTransform(pos: number, size: number): string {
    const s = Math.max(1, size).toFixed(3);
    return this.cfg.axis === "y"
      ? `translate3d(0px, ${pos.toFixed(2)}px, 0px) scaleY(${s})`
      : `translate3d(${pos.toFixed(2)}px, 0px, 0px) scaleX(${s})`;
  }

  private hideBar(bar: HTMLElement): void {
    this.generation += 1;
    cancelAnimationSafe(this.activeAnim);
    this.activeAnim = null;
    this.initialized = false;
    bar.style.opacity = "0";
    bar.style.removeProperty("will-change");
  }
}
