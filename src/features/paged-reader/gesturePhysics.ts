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
