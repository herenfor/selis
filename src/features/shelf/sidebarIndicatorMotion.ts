/**
 * 侧边栏共享左侧滑移竖线 120Hz 纯 GPU WAAPI 动效控制器。
 *
 * 设计约束：
 * 1. 仅驱动合成层属性 `transform: translate3d(0, y, 0) scaleY(h)`，零 layout 重排；
 * 2. 模块加载时预采样零初速弹簧曲线（~240ms），点击切换帧零三角函数采样开销；
 * 3. 半途连续点击不同目录时通过 `DOMMatrixReadOnly`（含 `matrix`/`matrix3d` 回退）实时接管
 *    当前合成器位置与高度，无缝续接绝不闪跳；
 * 4. 严格遵守 `uiMotionReduced()` 与 `immediate=true` 立即定位，落定/取消/销毁即刻清理 `will-change`。
 */

import { uiMotionReduced } from "../../ui/motionPreference";
import { sampleSpringCurve, type SpringParams } from "./sidebarMotion";

/** 侧边栏左侧竖线滑移弹簧（ζ ≈ 0.75，240ms，利落跟手且收尾柔和）。 */
export const SIDEBAR_INDICATOR_SPRING: SpringParams = {
  stiffness: 460,
  damping: 32,
  mass: 1,
  durationMs: 240,
};

/** 竖线相对选中行上下各留 5px 呼吸余量。 */
export const SIDEBAR_INDICATOR_INSET_PX = 5;

/** 模块加载时预计算弹簧曲线，避免切换点击帧同步跑三角函数采样。 */
export const DEFAULT_SIDEBAR_INDICATOR_CURVE: readonly number[] = Object.freeze(
  sampleSpringCurve(SIDEBAR_INDICATOR_SPRING),
);

export interface VerticalTransformSnapshot {
  readonly ty: number;
  readonly sy: number;
}

function formatIndicatorTransform(y: number, h: number): string {
  return `translate3d(0px, ${y.toFixed(2)}px, 0px) scaleY(${Math.max(1, h).toFixed(3)})`;
}

/**
 * 读取元素当前合成层纵向平移 `ty` 与纵向缩放 `sy`；无变换或无法读取时返回 `null`。
 */
export function readCurrentVerticalTransform(el: HTMLElement | null): VerticalTransformSnapshot | null {
  if (!el || typeof window === "undefined" || typeof window.getComputedStyle !== "function") {
    return null;
  }
  const raw = window.getComputedStyle(el).transform;
  if (!raw || raw === "none") {
    return null;
  }
  if (typeof DOMMatrixReadOnly === "function") {
    try {
      const matrix = new DOMMatrixReadOnly(raw);
      if (Number.isFinite(matrix.m42) && Number.isFinite(matrix.m22) && matrix.m22 > 0) {
        return { ty: matrix.m42, sy: matrix.m22 };
      }
    } catch {
      // Fallback to regex parsing below.
    }
  }
  const match3d = raw.match(/matrix3d\(([^)]+)\)/);
  if (match3d) {
    const nums = match3d[1].split(",").map((part) => Number.parseFloat(part.trim()));
    if (nums.length >= 16 && Number.isFinite(nums[13]) && Number.isFinite(nums[5]) && nums[5] > 0) {
      return { ty: nums[13], sy: nums[5] };
    }
  }
  const match2d = raw.match(/matrix\(([^)]+)\)/);
  if (match2d) {
    const nums = match2d[1].split(",").map((part) => Number.parseFloat(part.trim()));
    if (nums.length >= 6 && Number.isFinite(nums[5]) && Number.isFinite(nums[3]) && nums[3] > 0) {
      return { ty: nums[5], sy: nums[3] };
    }
  }
  return null;
}

export class SidebarIndicatorMotionController {
  private y = 0;
  private h = 1;
  private initialized = false;
  private generation = 0;
  private activeAnim: Animation | null = null;
  private warmupAnim: Animation | null = null;
  private warmed = false;
  private lastBar: HTMLElement | null = null;
  private disposed = false;

  /**
   * 预热共享竖线的 GPU 合成层，避免首次点击切换目录时临时升层掉帧。
   */
  warmup(bar: HTMLElement | null): void {
    if (this.disposed || this.warmed || !bar || uiMotionReduced()) return;
    if (this.activeAnim || typeof bar.animate !== "function") return;

    this.warmed = true;
    this.lastBar = bar;
    const baseY = this.initialized ? this.y : 0;
    const baseH = this.initialized ? this.h : 1;
    const frames: Keyframe[] = [
      { transform: formatIndicatorTransform(baseY, Math.max(1, baseH * 0.999)) },
      { transform: formatIndicatorTransform(baseY, baseH) },
    ];
    const anim = bar.animate(frames, { duration: 16 });
    this.warmupAnim = anim;

    const clear = () => {
      if (this.warmupAnim === anim) {
        this.warmupAnim = null;
      }
    };
    if (anim.finished && typeof anim.finished.then === "function") {
      void anim.finished.then(clear, clear);
    } else {
      anim.onfinish = clear;
      anim.oncancel = clear;
    }
  }

  /**
   * 将共享左侧竖线滑移或立即定位至目标激活项。
   * 坐标基于目标项相对滚动容器内容区的位置（含 `scrollTop`），上下各留 `SIDEBAR_INDICATOR_INSET_PX`。
   */
  animateTo(
    container: HTMLElement | null,
    bar: HTMLElement | null,
    target: HTMLElement | null,
    immediate?: boolean,
  ): void {
    if (this.disposed || !container || !bar) return;
    this.lastBar = bar;
    this.cancelWarmup();

    if (
      !target ||
      typeof container.getBoundingClientRect !== "function" ||
      typeof target.getBoundingClientRect !== "function"
    ) {
      this.hideBar(bar);
      return;
    }

    const containerRect = container.getBoundingClientRect();
    const targetRect = target.getBoundingClientRect();
    if (targetRect.height <= 0) {
      this.hideBar(bar);
      return;
    }

    const scrollTop = Number.isFinite(container.scrollTop) ? container.scrollTop : 0;
    const clientTop = Number.isFinite(container.clientTop) ? container.clientTop : 0;
    const rawTop = targetRect.top - containerRect.top - clientTop + scrollTop;
    const inset = Math.min(SIDEBAR_INDICATOR_INSET_PX, Math.max(0, (targetRect.height - 6) / 2));
    const targetY = Math.max(0, rawTop + inset);
    const targetH = Math.max(1, targetRect.height - inset * 2);

    // 保证基准高度为 1px 且锚定左上角，从而 translate3d(0, y, 0) scaleY(h) 精确对应 [y, y + h]。
    bar.style.height = "1px";
    bar.style.transformOrigin = "top left";

    let fromY = this.y;
    let fromH = this.h;
    if (this.activeAnim) {
      const live = readCurrentVerticalTransform(bar);
      if (live) {
        fromY = live.ty;
        fromH = live.sy;
      }
      try { this.activeAnim.cancel(); } catch { /* noop */ }
      this.activeAnim = null;
    }

    const finalTransform = formatIndicatorTransform(targetY, targetH);
    const deltaY = targetY - fromY;
    const deltaH = targetH - fromH;
    const distance = Math.abs(deltaY);

    const shouldJump =
      Boolean(immediate) ||
      !this.initialized ||
      uiMotionReduced() ||
      typeof bar.animate !== "function" ||
      (distance < 0.5 && Math.abs(deltaH) < 0.5);

    this.y = targetY;
    this.h = targetH;
    this.initialized = true;
    const gen = ++this.generation;

    bar.style.opacity = "1";
    bar.style.transform = finalTransform;

    if (shouldJump) {
      bar.style.removeProperty("will-change");
      return;
    }

    const curve = DEFAULT_SIDEBAR_INDICATOR_CURVE;
    const lastIdx = curve.length - 1;
    const maxStretch = Math.min(distance * 0.24, 26);
    const movingDown = deltaY >= 0;
    const frames: Keyframe[] = new Array(curve.length);

    for (let i = 0; i < curve.length; i++) {
      const offset = i / lastIdx;
      const p = curve[i];
      const baseY = fromY + deltaY * p;
      const baseH = Math.max(1, fromH + deltaH * p);
      // 飞行中段轻微纵向延展再干脆收拢，呈现顺滑上下滑移手感。
      const stretchBell = offset < 0.78
        ? Math.sin(Math.PI * (offset / 0.78)) * Math.exp(-1.9 * offset)
        : 0;
      const stretch = maxStretch * stretchBell;
      const drawY = Math.max(0, movingDown ? baseY - stretch * 0.65 : baseY - stretch * 0.35);
      const drawH = Math.max(1, baseH + stretch);

      frames[i] = {
        offset,
        transform: formatIndicatorTransform(drawY, drawH),
      };
    }
    frames[lastIdx] = { offset: 1, transform: finalTransform };

    bar.style.willChange = "transform";
    const anim = bar.animate(frames, {
      duration: SIDEBAR_INDICATOR_SPRING.durationMs,
      easing: "linear",
    });
    const currentTime = anim.timeline?.currentTime;
    if (currentTime !== null && currentTime !== undefined) {
      try {
        anim.startTime = currentTime;
      } catch {
        /* noop */
      }
    }
    this.activeAnim = anim;

    const settle = () => {
      if (this.generation !== gen) return;
      this.activeAnim = null;
      bar.style.removeProperty("will-change");
    };

    if (anim.finished && typeof anim.finished.then === "function") {
      void anim.finished.then(settle, settle);
    } else {
      anim.onfinish = settle;
      anim.oncancel = settle;
    }
  }

  /** React StrictMode 重新挂载时恢复控制器可用状态。 */
  revive(): void {
    this.disposed = false;
  }

  /** 清理在途动画与临时合成属性。 */
  dispose(): void {
    this.disposed = true;
    this.generation += 1;
    this.cancelWarmup();
    if (this.activeAnim) {
      const anim = this.activeAnim;
      this.activeAnim = null;
      try { anim.cancel(); } catch { /* noop */ }
    }
    if (this.lastBar) {
      this.lastBar.style.removeProperty("will-change");
      this.lastBar = null;
    }
  }

  private hideBar(bar: HTMLElement): void {
    this.generation += 1;
    if (this.activeAnim) {
      const anim = this.activeAnim;
      this.activeAnim = null;
      try { anim.cancel(); } catch { /* noop */ }
    }
    this.initialized = false;
    bar.style.opacity = "0";
    bar.style.removeProperty("will-change");
  }

  private cancelWarmup(): void {
    if (!this.warmupAnim) return;
    const anim = this.warmupAnim;
    this.warmupAnim = null;
    try { anim.cancel(); } catch { /* noop */ }
  }
}
