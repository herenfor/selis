/**
 * 分页与抽屉共享的 Tier-0 手势物理引擎（P1-01）：
 *
 * 1. `VelocityTracker` / `computeReleaseVelocity`：
 *    基于 25–40ms 滑动窗口（默认 36ms）的最小二乘速度追踪器，过滤 120Hz 触控采样抖动，
 *    自动屏蔽亚毫秒合成尖峰（`< 4ms`）与停手超时（`> 60ms`）。
 * 2. `createSpringSettlePlan` / `evaluateSpringProgress`：
 *    严格单调、零过冲的临界阻尼弹簧（ζ = 1），真实承接离手初速度 `v0`，
 *    当剩余位移 `<= 0.5px` 且速度趋零（`<= 0.015 px/ms`）时立即收尾，
 *    彻底消除旧 `90 * ln(...)` 的 602–686ms 长尾与三阶 Hermite 慢拖中段加速感。
 * 3. `highRefreshKeyframeCount`：
 *    按高刷密度（每 ~4ms 一帧，48–120 段）生成 WAAPI 关键帧，消除 120Hz 折线感。
 *
 * 本模块零 DOM、零定时器依赖，供分页翻页器与 P1-04 抽屉／底部面板共同复用。
 */

export interface VelocitySample {
  readonly t: number;
  readonly x: number;
}

export interface VelocityTrackerOptions {
  /** 滑动统计窗口（ms），默认 36ms（25–40ms 区间）。 */
  readonly windowMs?: number;
  /** 最后一次采样距松手超过该时长视为手指已停住，速度归 0。 */
  readonly idleMs?: number;
  /** 最小有效时间跨度（ms），防止同帧/合成事件除零产生假高速尖峰。 */
  readonly minSpanMs?: number;
  /** 环形缓冲区最大样本数。 */
  readonly maxSamples?: number;
}

export const DEFAULT_VELOCITY_WINDOW_MS = 36;
export const DEFAULT_VELOCITY_IDLE_MS = 60;
export const MIN_VELOCITY_SPAN_MS = 4;

/**
 * 由时间戳样本数组计算离手瞬时速度（px/ms）。
 * 在 `[last.t - windowMs, last.t]` 滑动窗口内使用普通最小二乘（OLS）斜率，
 * 2 个点时严格等价于 `(x1 - x0) / (t1 - t0)`，多点时自动抑抖。
 */
export function computeReleaseVelocity(
  samples: ReadonlyArray<VelocitySample>,
  now: number,
  windowMs = DEFAULT_VELOCITY_WINDOW_MS,
  idleMs = DEFAULT_VELOCITY_IDLE_MS,
  minSpanMs = MIN_VELOCITY_SPAN_MS,
): number {
  const count = samples.length;
  if (count < 2) return 0;
  const last = samples[count - 1];
  if (now - last.t > idleMs) return 0;

  let start = count - 1;
  for (let i = count - 2; i >= 0; i--) {
    if (last.t - samples[i].t > windowMs) break;
    start = i;
  }
  // 若遇掉帧导致最近两点间隔略大于 windowMs 但仍在 idleMs 内，仍保留最近两点计算速度。
  if (start === count - 1) {
    const prev = samples[count - 2];
    if (last.t - prev.t <= idleMs) start = count - 2;
    else return 0;
  }

  const first = samples[start];
  const span = last.t - first.t;
  if (!(span >= minSpanMs)) return 0;

  const n = count - start;
  if (n === 2) {
    return (last.x - first.x) / span;
  }

  let sumT = 0;
  let sumX = 0;
  for (let i = start; i < count; i++) {
    sumT += samples[i].t;
    sumX += samples[i].x;
  }
  const meanT = sumT / n;
  const meanX = sumX / n;

  let num = 0;
  let den = 0;
  for (let i = start; i < count; i++) {
    const dt = samples[i].t - meanT;
    num += dt * (samples[i].x - meanX);
    den += dt * dt;
  }
  return den > 1e-9 ? num / den : 0;
}

/**
 * 有状态的滑动窗口速度追踪器，供触摸翻页、边栏/底栏拖动手势直接复用。
 */
export class VelocityTracker {
  private readonly buffer: VelocitySample[] = [];
  private readonly windowMs: number;
  private readonly idleMs: number;
  private readonly minSpanMs: number;
  private readonly maxSamples: number;

  constructor(options: VelocityTrackerOptions = {}) {
    this.windowMs = options.windowMs ?? DEFAULT_VELOCITY_WINDOW_MS;
    this.idleMs = options.idleMs ?? DEFAULT_VELOCITY_IDLE_MS;
    this.minSpanMs = options.minSpanMs ?? MIN_VELOCITY_SPAN_MS;
    this.maxSamples = options.maxSamples ?? 12;
  }

  /** 记录一帧位移与时间戳（ms）；同时间戳的合并样本会覆盖末项。 */
  addSample(x: number, t: number): void {
    const last = this.buffer[this.buffer.length - 1];
    if (last && t <= last.t) {
      if (t === last.t) {
        this.buffer[this.buffer.length - 1] = { t, x };
      }
      return;
    }
    this.buffer.push({ t, x });
    if (this.buffer.length > this.maxSamples) {
      this.buffer.shift();
    }
  }

  /** 当前滑动窗口内的离手速度（px/ms）。 */
  velocity(now: number): number {
    return computeReleaseVelocity(
      this.buffer,
      now,
      this.windowMs,
      this.idleMs,
      this.minSpanMs,
    );
  }

  get samples(): readonly VelocitySample[] {
    return this.buffer;
  }

  reset(): void {
    this.buffer.length = 0;
  }
}

export interface SpringConfig {
  /** 基础固有角频率 ω（rad/s）；临界阻尼下刚度 k = ω²，阻尼 c = 2ω。默认 24 rad/s。 */
  readonly omega?: number;
  /** 高速轻拂动态收紧角频率的上限（rad/s），默认 68 rad/s。 */
  readonly maxOmega?: number;
  /** 视为已静止的剩余位移阈值（px），默认 0.5px。 */
  readonly restDisplacementPx?: number;
  /** 视为已静止的剩余速度阈值（px/ms），默认 0.015 px/ms。 */
  readonly restVelocityPxPerMs?: number;
  /** 非零位移的最短收敛时长（ms），默认 110ms。 */
  readonly minDurationMs?: number;
  /** 最长收敛时长上限（ms），默认 420ms（消除 602–686ms 长尾）。 */
  readonly maxDurationMs?: number;
}

export interface SpringPlan {
  readonly durationMs: number;
  /** 实际生效的临界阻尼角频率 ω（rad/s）。 */
  readonly omega: number;
  /** 归一化初始朝向速度（1/s，0 <= vNorm <= omega，严格单调零过冲）。 */
  readonly initialVelocityNorm: number;
  /** 终点归一化因子 `1 - y(T)`，保证 `progress(1) === 1` 且无跳变。 */
  readonly normFactor: number;
}

export const DEFAULT_SPRING_OMEGA = 24;
export const DEFAULT_SPRING_MAX_OMEGA = 68;
export const DEFAULT_SPRING_REST_PX = 0.5;
export const DEFAULT_SPRING_REST_VELOCITY = 0.015;
export const DEFAULT_SPRING_MIN_MS = 110;
export const DEFAULT_SPRING_MAX_MS = 420;

export interface CubicBezierTuple {
  readonly x1: number;
  readonly y1: number;
  readonly x2: number;
  readonly y2: number;
}

export interface CompositorKeyframeStop {
  /** Normalized time offset in [0, 1]. */
  readonly offset: number;
  /** Normalized progress in [0, 1]. */
  readonly progress: number;
  /** Cubic-bezier easing for the segment starting at this stop (omitted on final stop). */
  readonly bezier?: CubicBezierTuple;
  readonly cssEasing?: string;
}

export interface CompositorSettlePlan {
  readonly durationMs: number;
  readonly bezier: CubicBezierTuple;
  readonly cssEasing: string;
  /** Optional 3-stop (2-segment) C¹-continuous compositor curve for slow drags with zero landing jerk. */
  readonly stops?: readonly CompositorKeyframeStop[];
  /** Optional negative WAAPI delay (ms) to avoid duplicating the release frame when continuing a drag. */
  readonly delayMs: number;
  /** Effective forward release speed (px/ms) matched at t=0. */
  readonly alongSpeedPxPerMs: number;
}

/**
 * Zero-jerk (y1 = 1, y2 = 1 => y'(1) = 0 AND y''(1) = 0) silky slow-landing curve
 * for touch taps and stationary snap-backs: calm launch (~29px/f on 384px phone),
 * long asymptotic feather-soft final glide (~265–300ms for the last 10%), zero braking hitch.
 */
export const TOUCH_TAP_BEZIER: CubicBezierTuple = { x1: 0.24, y1: 1, x2: 0.38, y2: 1 };
export const TOUCH_TAP_CSS_EASING = "cubic-bezier(0.24, 1, 0.38, 1)";
/** Exact easeOutCubic in CSS cubic-bezier form for desktop click/key/wheel turns. */
export const DESKTOP_CUBIC_CSS_EASING = "cubic-bezier(0.3333333333, 1, 0.6666666667, 1)";
export const TOUCH_SETTLE_MIN_MS = 230;
export const TOUCH_SETTLE_MAX_MS = 480;
export const TOUCH_TAP_REFERENCE_SPAN_PX = 384;
export const TOUCH_TAP_FULL_MS = 440;

const SLOW_DRAG_RAMP_OFFSET = 0.22;
const SLOW_DRAG_TAIL_BEZIER: CubicBezierTuple = { x1: 0.32, y1: 1, x2: 0.46, y2: 1 };
const SLOW_DRAG_TAIL_CSS_EASING = "cubic-bezier(0.32, 1, 0.46, 1)";
const SINGLE_SEGMENT_MIN_SLOPE = 1.8;

function formatCubicBezier(b: CubicBezierTuple): string {
  const f = (n: number): string => Number(n.toFixed(4)).toString();
  return `cubic-bezier(${f(b.x1)}, ${f(b.y1)}, ${f(b.x2)}, ${f(b.y2)})`;
}

/**
 * 构建 120Hz 原生合成器零顿挫慢滑落定计划（始终满足终点速度 y'(1)=0 且减速度 y''(1)=0）：
 *
 * - 点按/静止松手：单段 2 关键帧 `cubic-bezier(0.24, 1, 0.38, 1)`（手机 ~440ms、大屏平板按屏宽柔和延展至 ~490ms），
 *   起步温和不突兀，末尾 10% 距离用 260–300ms 丝滑渐停，彻底消除 `y1 < 1` 导致的终点硬刹顿挫。
 * - 常规/快滑松手（初斜率 m >= 1.8）：单段 2 关键帧 `cubic-bezier(1/m, 1, x2, 1)`，
 *   精确承接离手速度 v0、全程纯减速零过冲，终点速度与减速度双零落定。
 * - 慢拖松手（0 < m < 1.8）：3 关键帧两段原生合成器曲线——前 22% 由精确离手速度 v0 C¹ 连续平滑衔接，
 *   后 78% 走 `cubic-bezier(0.32, 1, 0.46, 1)` 零顿挫慢滑到位，全程由 Chromium 120Hz 合成器线程原生插值。
 */
export function createCompositorSettlePlan(
  distance: number,
  velocityPxPerMs: number | null,
  spanPx = TOUCH_TAP_REFERENCE_SPAN_PX,
): CompositorSettlePlan {
  const remaining = Math.abs(distance);
  if (!(remaining > DEFAULT_SPRING_REST_PX)) {
    return {
      durationMs: 0,
      bezier: TOUCH_TAP_BEZIER,
      cssEasing: TOUCH_TAP_CSS_EASING,
      delayMs: 0,
      alongSpeedPxPerMs: 0,
    };
  }

  const refSpan = spanPx > 0 ? spanPx : TOUCH_TAP_REFERENCE_SPAN_PX;
  // Gently scale pacing for wider tablet spreads (1.0x @ 384px phone, ~1.12x @ 1205px Tab S9)
  // so 3x wider spreads retain the same unhurried, feathery landing speed.
  const spanScale = Math.pow(Math.max(1, refSpan / TOUCH_TAP_REFERENCE_SPAN_PX), 0.1);

  const alongSpeed =
    velocityPxPerMs !== null &&
    Number.isFinite(velocityPxPerMs) &&
    Math.sign(velocityPxPerMs) === Math.sign(distance)
      ? Math.abs(velocityPxPerMs)
      : 0;

  if (alongSpeed <= 0) {
    const ratio = remaining / refSpan;
    const baseMs = TOUCH_TAP_FULL_MS * spanScale;
    const rawMs = ratio <= 1
      ? baseMs * Math.pow(ratio, 0.35)
      : baseMs * Math.pow(ratio, 0.18);
    const durationMs = Math.round(Math.max(240, Math.min(540, rawMs)));
    return {
      durationMs,
      bezier: TOUCH_TAP_BEZIER,
      cssEasing: TOUCH_TAP_CSS_EASING,
      delayMs: 0,
      alongSpeedPxPerMs: 0,
    };
  }

  // Viscous deceleration (shape factor 3.8) so every drag release flows into a
  // calm, gradual slow-landing tail without snapping or braking abruptly.
  const minMs = Math.round((TOUCH_SETTLE_MIN_MS + 50 * Math.min(1, remaining / 140)) * spanScale);
  const maxMs = Math.round(TOUCH_SETTLE_MAX_MS * spanScale);
  const naturalMs = (3.8 * remaining) / alongSpeed;
  const durationMs = Math.round(Math.max(minMs, Math.min(maxMs, naturalMs)));
  const rawSlope = (alongSpeed * durationMs) / remaining;

  if (rawSlope >= SINGLE_SEGMENT_MIN_SLOPE) {
    const m = Math.min(5.2, rawSlope);
    const x1 = 1 / m;
    const x2 = x1 + 0.2 * (1 - x1);
    const bezier: CubicBezierTuple = { x1, y1: 1, x2, y2: 1 };
    return {
      durationMs,
      bezier,
      cssEasing: formatCubicBezier(bezier),
      delayMs: 0,
      alongSpeedPxPerMs: alongSpeed,
    };
  }

  // Slow drag (0 < rawSlope < 1.8): exact C¹ trapezoidal-Hermite ramp [0 -> u]
  // joined to zero-jerk tail [u -> 1] (y1 = y2 = 1). Because s0 + s1 === 2 identically,
  // b1 = s0/3 ∈ (0, 2/3) and b2 = 1 - s1/3 ∈ (1/3, 1) are guaranteed strictly monotonic.
  const u = SLOW_DRAG_RAMP_OFFSET;
  const kTail = 1 / ((1 - u) * SLOW_DRAG_TAIL_BEZIER.x1);
  const midProgress = (0.5 * rawSlope + 0.5 * kTail) / (1 / u + 0.5 * kTail);
  const vPeak = (1 - midProgress) * kTail;
  const s0 = (rawSlope * u) / midProgress;
  const s1 = (vPeak * u) / midProgress;
  const rampBezier: CubicBezierTuple = {
    x1: 1 / 3,
    y1: Math.max(0, Math.min(1, s0 / 3)),
    x2: 2 / 3,
    y2: Math.max(0, Math.min(1, 1 - s1 / 3)),
  };
  const rampEasing = formatCubicBezier(rampBezier);
  const stops: readonly CompositorKeyframeStop[] = [
    { offset: 0, progress: 0, bezier: rampBezier, cssEasing: rampEasing },
    { offset: u, progress: midProgress, bezier: SLOW_DRAG_TAIL_BEZIER, cssEasing: SLOW_DRAG_TAIL_CSS_EASING },
    { offset: 1, progress: 1 },
  ];

  return {
    durationMs,
    bezier: SLOW_DRAG_TAIL_BEZIER,
    cssEasing: SLOW_DRAG_TAIL_CSS_EASING,
    stops,
    delayMs: 0,
    alongSpeedPxPerMs: alongSpeed,
  };
}

/** Evaluate a multi-stop native compositor easing plan at normalized time `u ∈ [0, 1]`. */
export function evaluateCompositorStops(stops: readonly CompositorKeyframeStop[], u: number): number {
  const t = Math.max(0, Math.min(1, u));
  if (t <= 0 || stops.length === 0) return 0;
  if (t >= 1 || stops.length === 1) return 1;
  for (let i = 0; i < stops.length - 1; i++) {
    const a = stops[i];
    const b = stops[i + 1];
    if (t <= b.offset || i === stops.length - 2) {
      const span = b.offset - a.offset;
      const local = span > 0 ? Math.max(0, Math.min(1, (t - a.offset) / span)) : 1;
      const eased = a.bezier ? evaluateCubicBezier(a.bezier, local) : local;
      return a.progress + (b.progress - a.progress) * eased;
    }
  }
  return 1;
}

/** 精确求值 CSS `cubic-bezier(x1, y1, x2, y2)` 在归一化时间 `u ∈ [0, 1]` 处的进度。 */
export function evaluateCubicBezier(b: CubicBezierTuple, u: number): number {
  const t = Math.max(0, Math.min(1, u));
  if (t === 0) return 0;
  if (t === 1) return 1;
  let lo = 0;
  let hi = 1;
  let s = t;
  for (let i = 0; i < 12; i++) {
    const inv = 1 - s;
    const x = 3 * inv * inv * s * b.x1 + 3 * inv * s * s * b.x2 + s * s * s;
    const err = x - t;
    if (Math.abs(err) < 1e-10) break;
    if (err < 0) lo = s;
    else hi = s;
    const dx = 3 * inv * inv * b.x1 + 6 * inv * s * (b.x2 - b.x1) + 3 * s * s * (1 - b.x2);
    if (dx > 1e-9) {
      const next = s - err / dx;
      s = next >= lo && next <= hi ? next : 0.5 * (lo + hi);
    } else {
      s = 0.5 * (lo + hi);
    }
  }
  const inv = 1 - s;
  const y = 3 * inv * inv * s * b.y1 + 3 * inv * s * s * b.y2 + s * s * s;
  return Math.max(0, Math.min(1, y));
}

/**
 * 构建临界阻尼弹簧收敛计划（ζ = 1）：
 * `y(t) = (1 + (ω - v0_norm) * t) * exp(-ω * t)`
 *
 * - `distance` 为带符号的剩余位移（px）；
 * - `velocityPxPerMs` 为同坐标系下的带符号离手速度（px/ms）；
 *   与 `distance` 同号时真实承接初速度，反向或 null 时按 0 起步（不反向拉扯）。
 * - 剩余位移 `<= restDisplacementPx` 时返回 `durationMs: 0`，立即结算释放 `pageMotionIdle`。
 */
export function createSpringSettlePlan(
  distance: number,
  velocityPxPerMs: number | null,
  config: SpringConfig = {},
): SpringPlan {
  const omegaBase = config.omega ?? DEFAULT_SPRING_OMEGA;
  const maxOmega = config.maxOmega ?? DEFAULT_SPRING_MAX_OMEGA;
  const restPx = config.restDisplacementPx ?? DEFAULT_SPRING_REST_PX;
  const restVelocity = config.restVelocityPxPerMs ?? DEFAULT_SPRING_REST_VELOCITY;
  const minMs = config.minDurationMs ?? DEFAULT_SPRING_MIN_MS;
  const maxMs = config.maxDurationMs ?? DEFAULT_SPRING_MAX_MS;

  const remaining = Math.abs(distance);
  if (!(remaining > restPx)) {
    return { durationMs: 0, omega: omegaBase, initialVelocityNorm: 0, normFactor: 1 };
  }

  const alongSpeed =
    velocityPxPerMs !== null &&
    Number.isFinite(velocityPxPerMs) &&
    Math.sign(velocityPxPerMs) === Math.sign(distance)
      ? Math.abs(velocityPxPerMs)
      : 0;

  const rawVNorm = (alongSpeed * 1000) / remaining;
  // 高速轻拂动态收紧 ω >= max(omegaBase, rawVNorm * 2.4)，保证 c = ω - vNorm >= 0（绝不过冲）
  // 同时让高速甩动自然缩短收敛时间、不拖沓。
  const omega = Math.min(maxOmega, Math.max(omegaBase, rawVNorm * 2.4));
  const vNorm = Math.min(omega, rawVNorm);
  const c = omega - vNorm;

  const residual = (tSec: number): number => (1 + c * tSec) * Math.exp(-omega * tSec);
  const absRate = (tSec: number): number => (vNorm + omega * c * tSec) * Math.exp(-omega * tSec);

  const maxSec = maxMs / 1000;
  let lo = 0;
  let hi = maxSec;
  if (remaining * residual(hi) <= restPx && remaining * 0.001 * absRate(hi) <= restVelocity) {
    for (let i = 0; i < 24; i++) {
      const mid = (lo + hi) * 0.5;
      if (remaining * residual(mid) <= restPx && remaining * 0.001 * absRate(mid) <= restVelocity) {
        hi = mid;
      } else {
        lo = mid;
      }
    }
  }

  const durationMs = Math.round(Math.max(minMs, Math.min(maxMs, hi * 1000)));
  const tEnd = durationMs / 1000;
  const endResidual = residual(tEnd);
  const normFactor = Math.max(1e-6, 1 - endResidual);

  return {
    durationMs,
    omega,
    initialVelocityNorm: vNorm,
    normFactor,
  };
}

/** 计算临界阻尼弹簧在归一化时间 `u ∈ [0, 1]` 处的进度 `p(u) ∈ [0, 1]`。 */
export function evaluateSpringProgress(plan: SpringPlan, u: number): number {
  if (!(plan.durationMs > 0)) return 1;
  const clamped = Math.max(0, Math.min(1, u));
  if (clamped === 0) return 0;
  if (clamped === 1) return 1;
  const tSec = clamped * (plan.durationMs / 1000);
  const c = plan.omega - plan.initialVelocityNorm;
  const residual = (1 + c * tSec) * Math.exp(-plan.omega * tSec);
  const progress = (1 - residual) / plan.normFactor;
  return Math.max(0, Math.min(1, progress));
}

/**
 * 为高刷屏幕（120Hz+）计算 WAAPI 关键帧采样段数：约每 4ms 一帧，
 * 区间限制在 [48, 120]，消除 32 段折线感且保持极低对象分配开销。
 */
export function highRefreshKeyframeCount(durationMs: number): number {
  if (!(durationMs > 0)) return 1;
  return Math.max(48, Math.min(120, Math.ceil(durationMs / 4)));
}
