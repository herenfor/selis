/**
 * 桌面端 6 状态栏底线 120Hz 纯 GPU Q 弹滑移动效（基于统一 `ElasticIndicatorController`）。
 */

import { ElasticIndicatorController } from "./elasticIndicatorMotion";
import { sampleSpringCurve, type SpringParams } from "./springPhysics";

export const STATUS_INDICATOR_SPRING: SpringParams = {
  stiffness: 380,
  damping: 26,
  mass: 1,
  durationMs: 280,
};

const DEFAULT_STATUS_INDICATOR_CURVE: readonly number[] = Object.freeze(
  sampleSpringCurve(STATUS_INDICATOR_SPRING),
);

export function createStatusIndicatorController(): ElasticIndicatorController {
  return new ElasticIndicatorController({
    axis: "x",
    spring: STATUS_INDICATOR_SPRING,
    curve: DEFAULT_STATUS_INDICATOR_CURVE,
    insetPx: 8,
    stretchFactor: 0.22,
    maxStretchPx: 28,
    positiveTrailRatio: 0.35,
  });
}

const fallbackControllers = new WeakMap<HTMLElement, ElasticIndicatorController>();

export function animateStatusIndicator(
  tablist: HTMLElement | null,
  indicator: HTMLElement | null,
  activeBtn: HTMLElement | null,
  immediate?: boolean,
): void {
  if (!tablist || !indicator || !activeBtn) return;
  let controller = fallbackControllers.get(indicator);
  if (!controller) {
    controller = createStatusIndicatorController();
    fallbackControllers.set(indicator, controller);
  }
  controller.animateTo(tablist, indicator, activeBtn, immediate);
}
