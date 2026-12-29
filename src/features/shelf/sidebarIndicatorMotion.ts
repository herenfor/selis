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
}
