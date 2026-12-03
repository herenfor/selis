/**
 * 侧栏与底部面板统一的动量与临界阻尼弹簧手势原语（P1-04）。
 *
 * 直接复用 `P1-01` 的 `VelocityTracker`（36ms OLS 滑动窗口）、
 * `createSpringSettlePlan` / `evaluateSpringProgress`（严格单调零过冲临界阻尼弹簧）
 * 与 `highRefreshKeyframeCount`（48–120 帧高刷密度），消除：
 * - 侧栏滑页忽略离手速度、轻拂被弹回的问题；
 * - 底部面板松手采用 `cubic-bezier(0.4, 0, 1, 1)` 反向急刹与两点噪声速度的问题；
 * - 拖拽期间背景遮罩透明度静止不跟手的问题。
 */

import {
  VelocityTracker,
  createSpringSettlePlan,
  evaluateSpringProgress,
  highRefreshKeyframeCount,
  type SpringConfig,
} from "../paged-reader/gesturePhysics";

export { VelocityTracker };

/** 侧栏页签轻拂判定的最小位移与速度阈值（px, px/ms）。 */
export const SIDEBAR_FLICK_MIN_DX_PX = 12;
export const SIDEBAR_FLICK_VELOCITY_PX_PER_MS = 0.35;

/** 面板弹簧配置：比整页翻页略轻快，确保 120–320ms 利落到位。 */
export const CHROME_SPRING_CONFIG: SpringConfig = {
  omega: 26,
  maxOmega: 72,
  restDisplacementPx: 0.5,
  restVelocityPxPerMs: 0.015,
  minDurationMs: 110,
  maxDurationMs: 340,
};

/** 底部面板动量退场最短与默认时长上限（ms）。 */
export const SHEET_DISMISS_MIN_MS = 95;
export const SHEET_DISMISS_MAX_MS = 240;

export interface SpringKeyframesResult {
  readonly keyframes: Keyframe[];
  readonly durationMs: number;
}

/**
 * 判断一次侧栏横向拖拽松手后应切换的方向（-1 上一页签 / 0 保持 / +1 下一页签）。
 * - 保持既有距离阈值 `Math.min(64, width * 0.2)` 完全兼容；
 * - 新增顺向快速轻拂判定：位移 >= 12px 且瞬时速度 >= 0.35 px/ms 且方向一致。
 */
export function resolveSidebarFlickStep(
  dx: number,
  velocityPxPerMs: number,
  width: number,
): -1 | 0 | 1 {
  const distanceThreshold = Math.min(64, width * 0.2);
  const byDistance = Math.abs(dx) >= distanceThreshold;
  const byFlick =
    Math.abs(dx) >= SIDEBAR_FLICK_MIN_DX_PX &&
    Math.abs(velocityPxPerMs) >= SIDEBAR_FLICK_VELOCITY_PX_PER_MS &&
    Math.sign(dx) === Math.sign(velocityPxPerMs);
  if (!byDistance && !byFlick) return 0;
  // dx < 0 表示手指向左拖，切往右侧下一页签 (+1)；dx > 0 切往左侧上一页签 (-1)。
  return dx < 0 ? 1 : -1;
}

/**
 * 为横向（侧栏滑道 `translate3d`）或纵向（底部面板 `translateY`）生成高刷临界阻尼弹簧关键帧。
 *
 * `velocityPxPerMs` 的符号应与坐标系增量 `toPx - fromPx` 同向为正、反向为负：
 * - 若顺向（朝目标飞去），弹簧真实承接初速度并加快落定；
 * - 若反向或为 0，仍保证严格单调零过冲收敛。
 */
export function buildSpringKeyframes(
  axis: "x" | "y",
  fromPx: number,
  toPx: number,
  velocityPxPerMs: number | null = null,
  config: SpringConfig = CHROME_SPRING_CONFIG,
): SpringKeyframesResult {
  const delta = toPx - fromPx;
  const distance = Math.abs(delta);
  const format = (px: number): string =>
    axis === "x" ? `translate3d(${px.toFixed(2)}px, 0, 0)` : `translateY(${px.toFixed(2)}px)`;

  if (!(distance > (config.restDisplacementPx ?? 0.5))) {
    return {
      keyframes: [{ transform: format(fromPx) }, { transform: format(toPx) }],
      durationMs: 0,
    };
  }

  // 将有符号速度投影到朝向目标的正方向（反向速度由临界阻尼起点吸收为 0，保持严格单调）。
  const towardVelocity =
    velocityPxPerMs !== null && Number.isFinite(velocityPxPerMs)
      ? Math.max(0, velocityPxPerMs * Math.sign(delta))
      : null;

  const plan = createSpringSettlePlan(distance, towardVelocity, config);
  if (plan.durationMs <= 0) {
    return {
      keyframes: [{ transform: format(fromPx) }, { transform: format(toPx) }],
      durationMs: 0,
    };
  }

  const steps = highRefreshKeyframeCount(plan.durationMs);
  const keyframes: Keyframe[] = new Array(steps + 1);
  for (let i = 0; i <= steps; i++) {
    const u = i / steps;
    const progress = evaluateSpringProgress(plan, u);
    const value = fromPx + delta * progress;
    keyframes[i] = { transform: format(value), offset: u };
  }
  return { keyframes, durationMs: plan.durationMs };
}

/**
 * 为底部面板关闭退场构建承接离手速度的顺滑减速关键帧（取代 `cubic-bezier(0.4, 0, 1, 1)` 反向急刹）。
 *
 * 物理模型：
 * - 若用户以较快速度 `v0` 向下甩出，初速度连续衔接、平滑轻微减速直至离屏，绝不从 0 斜率重新起步；
 * - 若用户慢速拖过阈值后轻放（`v0 ≈ 0`），使用顺滑加速离屏曲线在 `maxDurationMs` 内利落收走。
 */
export function buildMomentumDismissKeyframes(
  fromPx: number,
  exitPx: number,
  velocityPxPerMs: number,
  maxDurationMs: number,
): SpringKeyframesResult {
  const remaining = Math.max(0, exitPx - fromPx);
  const format = (px: number): string => `translateY(${px.toFixed(2)}px)`;

  if (remaining <= 0.5 || maxDurationMs <= 0) {
    return {
      keyframes: [{ transform: format(fromPx) }, { transform: format(exitPx) }],
      durationMs: 0,
    };
  }

  const v = Number.isFinite(velocityPxPerMs) ? Math.max(0, velocityPxPerMs) : 0;
  // 若有显著向下初速度，按剩余距离与初速度推导顺滑承接时长（带轻量柔和阻尼，避免瞬间消失）。
  const cappedMax = Math.max(SHEET_DISMISS_MIN_MS, Math.min(SHEET_DISMISS_MAX_MS, maxDurationMs));
  const durationMs =
    v >= 0.25
      ? Math.round(Math.max(SHEET_DISMISS_MIN_MS, Math.min(cappedMax, remaining / v)))
      : Math.round(cappedMax);

  const steps = highRefreshKeyframeCount(durationMs);
  const keyframes: Keyframe[] = new Array(steps + 1);
  // 归一化初速度 slope0 = v * T / remaining；钳制到 [0.35, 1.55] 以保证全程单调前进且不反弹。
  const rawSlope = v > 0.05 ? (v * durationMs) / remaining : 0.45;
  const s0 = Math.max(0.35, Math.min(1.55, rawSlope));
  // 终点斜率 s1：高速甩出保持流畅惯性（轻微减速），慢速轻放柔和收尾。
  const s1 = s0 >= 1 ? Math.max(0.6, 2 - s0) : Math.min(1.4, 2 - s0);

  for (let i = 0; i <= steps; i++) {
    const u = i / steps;
    const u2 = u * u;
    const u3 = u2 * u;
    // 三次 Hermite 插值 p(0)=0, p(1)=1, p'(0)=s0, p'(1)=s1（当 s0,s1 ∈ [0.35, 1.55] 时导数恒 > 0，严格单调）。
    const progress =
      i === 0
        ? 0
        : i === steps
          ? 1
          : Math.max(0, Math.min(1, (s0 + s1 - 2) * u3 + (3 - 2 * s0 - s1) * u2 + s0 * u));
    keyframes[i] = { transform: format(fromPx + remaining * progress), offset: u };
  }
  return { keyframes, durationMs };
}

/**
 * 按下拉拖拽进度计算背景遮罩的实时透明度（[0, 1]）。
 * - `offset <= 0`（静止或向上微拉）保持 `1`；
 * - 向下拖拽按 `offset / dismissRangePx` 线性衰减到 `0`。
 */
export function computeSheetBackdropOpacity(offsetPx: number, dismissRangePx: number): number {
  if (!Number.isFinite(offsetPx) || offsetPx <= 0) return 1;
  const range = Math.max(120, Number.isFinite(dismissRangePx) ? dismissRangePx : 320);
  return Math.max(0, Math.min(1, 1 - offsetPx / range));
}
