/**
 * 桌面端 6 状态栏底线 120Hz 纯 GPU Q 弹滑移动效。
 *
 * 仅驱动 `translate3d(x, 0, 0) scaleX(w)` 合成层属性：
 * - 初次定位、`immediate=true` 或开启 `uiMotionReduced()` 时直接精准落位零动画；
 * - 切换状态时以欠阻尼弹簧（k=380, c=26, ζ≈0.67, 320ms）平滑滑移，飞行中段自然微伸再收拢；
 * - 半途连续点击多个状态时通过 `DOMMatrixReadOnly` 实时接管当前坐标与宽度，绝不跳变。
 */

import { uiMotionReduced } from "../../ui/motionPreference";
import { readCurrentTransform, sampleSpringCurve, type SpringParams } from "./sidebarMotion";

export const STATUS_INDICATOR_SPRING: SpringParams = {
  stiffness: 380,
  damping: 26,
  mass: 1,
  durationMs: 320,
};

interface IndicatorState {
  x: number;
  w: number;
  anim: Animation | null;
  generation: number;
  initialized: boolean;
}

const indicatorStates = new WeakMap<HTMLElement, IndicatorState>();

function formatIndicatorTransform(x: number, w: number): string {
  return `translate3d(${x.toFixed(2)}px, 0px, 0px) scaleX(${Math.max(1, w).toFixed(3)})`;
}

function getIndicatorState(indicator: HTMLElement): IndicatorState {
  let state = indicatorStates.get(indicator);
  if (!state) {
    state = { x: 0, w: 0, anim: null, generation: 0, initialized: false };
    indicatorStates.set(indicator, state);
  }
  return state;
}

export function animateStatusIndicator(
  tablist: HTMLElement | null,
  indicator: HTMLElement | null,
  activeBtn: HTMLElement | null,
  immediate?: boolean,
): void {
  if (!tablist || !indicator || !activeBtn) return;
  if (
    typeof tablist.getBoundingClientRect !== "function" ||
    typeof activeBtn.getBoundingClientRect !== "function"
  ) {
    return;
  }

  const tablistRect = tablist.getBoundingClientRect();
  const btnRect = activeBtn.getBoundingClientRect();
  const state = getIndicatorState(indicator);

  if (btnRect.width <= 0) {
    if (state.anim) {
      try { state.anim.cancel(); } catch { /* noop */ }
      state.anim = null;
    }
    indicator.style.opacity = "0";
    indicator.style.removeProperty("will-change");
    return;
  }

  const scrollLeft = Number.isFinite(tablist.scrollLeft) ? tablist.scrollLeft : 0;
  const clientLeft = Number.isFinite(tablist.clientLeft) ? tablist.clientLeft : 0;
  const targetX = btnRect.left - tablistRect.left - clientLeft + scrollLeft;
  const targetW = btnRect.width;

  // 保证基准宽度为 1px 且左缘为变换原点，从而 translate3d(x, 0, 0) scaleX(w) 始终精确对应 [x, x + w]。
  indicator.style.width = "1px";
  indicator.style.transformOrigin = "left center";

  // 若存在在途动画，先通过 DOMMatrixReadOnly 读取实时合成位置再取消旧动画。
  let fromX = state.x;
  let fromW = state.w;
  if (state.anim) {
    const live = readCurrentTransform(indicator);
    if (Number.isFinite(live.tx) && live.sx > 0) {
      fromX = live.tx;
      fromW = live.sx;
    }
    try { state.anim.cancel(); } catch { /* noop */ }
    state.anim = null;
  }

  const finalTransform = formatIndicatorTransform(targetX, targetW);
  const deltaX = targetX - fromX;
  const deltaW = targetW - fromW;
  const distance = Math.abs(deltaX);

  const shouldJump =
    Boolean(immediate) ||
    !state.initialized ||
    uiMotionReduced() ||
    typeof indicator.animate !== "function" ||
    (distance < 0.5 && Math.abs(deltaW) < 0.5);

  state.x = targetX;
  state.w = targetW;
  state.initialized = true;
  const gen = ++state.generation;

  indicator.style.opacity = "1";
  indicator.style.transform = finalTransform;

  if (shouldJump) {
    indicator.style.removeProperty("will-change");
    return;
  }

  const curve = sampleSpringCurve(STATUS_INDICATOR_SPRING);
  const lastIdx = curve.length - 1;
  const maxStretch = Math.min(distance * 0.22, 28);
  const movingRight = deltaX >= 0;
  const frames: Keyframe[] = new Array(curve.length);

  for (let i = 0; i < curve.length; i++) {
    const offset = i / lastIdx;
    const p = curve[i];
    const baseX = fromX + deltaX * p;
    const baseW = Math.max(1, fromW + deltaW * p);
    // 飞行中段自然微伸并在落定前收拢
    const stretchBell = offset < 0.78
      ? Math.sin(Math.PI * (offset / 0.78)) * Math.exp(-1.9 * offset)
      : 0;
    const stretch = maxStretch * stretchBell;
    const drawX = movingRight ? baseX - stretch * 0.35 : baseX - stretch * 0.65;
    const drawW = Math.max(1, baseW + stretch);

    frames[i] = {
      offset,
      transform: formatIndicatorTransform(drawX, drawW),
    };
  }
  frames[lastIdx] = { offset: 1, transform: finalTransform };

  indicator.style.willChange = "transform";
  const anim = indicator.animate(frames, {
    duration: STATUS_INDICATOR_SPRING.durationMs,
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
  state.anim = anim;

  const settle = () => {
    if (state.generation !== gen) return;
    state.anim = null;
    indicator.style.removeProperty("will-change");
  };

  if (anim.finished && typeof anim.finished.then === "function") {
    void anim.finished.then(settle, settle);
  } else {
    anim.onfinish = settle;
    anim.oncancel = settle;
  }
}
