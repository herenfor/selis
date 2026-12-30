/**
 * 侧边栏共享左侧滑移竖线控制器（基于统一 `ElasticIndicatorController`）。
 */

import { ElasticIndicatorController } from "./elasticIndicatorMotion";
import { readCurrentTransform, sampleSpringCurve, type SpringParams } from "./springPhysics";

/** 侧边栏左侧竖线滑移弹簧（ζ ≈ 0.75，240ms，利落跟手且收尾柔和）。 */
export const SIDEBAR_INDICATOR_SPRING: SpringParams = {
  stiffness: 460,
  damping: 32,
  mass: 1,
  durationMs: 240,
};

/** 竖线相对选中行上下各留 5px 呼吸余量。 */
export const SIDEBAR_INDICATOR_INSET_PX = 5;

/** 离屏或跨多屏跳变时直接落位，避免 200 文件夹折叠/长距切换造成 ghost overflow 或屏外空跑。 */
const OFFSCREEN_INDICATOR_MARGIN_PX = 48;

/** 模块加载时预计算弹簧曲线，避免切换点击帧同步跑三角函数采样。 */
export const DEFAULT_SIDEBAR_INDICATOR_CURVE: readonly number[] = Object.freeze(
  sampleSpringCurve(SIDEBAR_INDICATOR_SPRING),
);

export interface VerticalTransformSnapshot {
  readonly ty: number;
  readonly sy: number;
}

/** 读取元素当前合成层纵向平移 `ty` 与纵向缩放 `sy`；无变换或无法读取时返回 `null`。 */
export function readCurrentVerticalTransform(el: HTMLElement | null): VerticalTransformSnapshot | null {
  const snap = readCurrentTransform(el);
  return snap ? { ty: snap.ty, sy: snap.sy } : null;
}

export class SidebarIndicatorMotionController extends ElasticIndicatorController {
  private lastTargetPos: number | null = null;
  private indicatorDisposed = false;

  constructor() {
    super({
      axis: "y",
      spring: SIDEBAR_INDICATOR_SPRING,
      curve: DEFAULT_SIDEBAR_INDICATOR_CURVE,
      insetPx: SIDEBAR_INDICATOR_INSET_PX,
      stretchFactor: 0.24,
      maxStretchPx: 26,
      positiveTrailRatio: 0.65,
    });
  }

  override animateTo(
    container: HTMLElement | null,
    bar: HTMLElement | null,
    target: HTMLElement | null,
    immediate?: boolean,
  ): void {
    if (this.indicatorDisposed || !container || !bar) return;
    if (!target) {
      this.lastTargetPos = null;
      super.animateTo(container, bar, null, immediate);
      bar.style.transform = "translate3d(0px, 0px, 0px) scaleY(1)";
      return;
    }

    const cRect = container.getBoundingClientRect();
    const tRect = target.getBoundingClientRect();
    if (tRect.height <= 0) {
      this.lastTargetPos = null;
      super.animateTo(container, bar, target, immediate);
      bar.style.transform = "translate3d(0px, 0px, 0px) scaleY(1)";
      return;
    }

    const scrollTop = Number.isFinite(container.scrollTop) ? container.scrollTop : 0;
    const clientTop = Number.isFinite(container.clientTop) ? container.clientTop : 0;
    const viewH = container.clientHeight > 0 ? container.clientHeight : cRect.height;
    const inset = Math.min(SIDEBAR_INDICATOR_INSET_PX, Math.max(0, (tRect.height - 6) / 2));
    const targetPos = Math.max(0, (tRect.top - cRect.top) - clientTop + scrollTop + inset);

    let forceImmediate = Boolean(immediate);
    if (!forceImmediate && this.lastTargetPos !== null && viewH > 0) {
      const live = readCurrentVerticalTransform(bar);
      const prevPos = live ? live.ty : this.lastTargetPos;
      const viewTop = scrollTop - OFFSCREEN_INDICATOR_MARGIN_PX;
      const viewBottom = scrollTop + viewH + OFFSCREEN_INDICATOR_MARGIN_PX;
      const prevOffscreen = prevPos < viewTop || prevPos > viewBottom;
      const targetOffscreen = targetPos < viewTop || targetPos > viewBottom;
      if (prevOffscreen || targetOffscreen || Math.abs(targetPos - prevPos) > viewH) {
        forceImmediate = true;
      }
    }

    this.lastTargetPos = targetPos;
    super.animateTo(container, bar, target, forceImmediate);
  }

  override revive(): void {
    this.indicatorDisposed = false;
    super.revive();
  }

  override dispose(): void {
    this.indicatorDisposed = true;
    this.lastTargetPos = null;
    super.dispose();
  }
}
