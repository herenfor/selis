/**
 * 宿主滚动阻尼动画（B-134 手感）算法层：纯函数 + 一个只做时序编排的调度器。
 *
 * 连续滚动模式下，`iframe` 内的滚轮/按键由 `ExternalScrollAdapter` 转交给宿主，
 * 旧分页器里的 `scrollByDelta` 阻尼因此完全不可达。这里把同一套手感提到宿主上：
 * 快速衰减常数（约 25ms）让每一格滚轮都在 4~6 帧内到位，零启动迟滞、无慢速拖尾，
 * 连续拨轮只累加目标而不叠加动画。
 *
 * 算法与 DOM 分离，便于单测锁定曲线；调度器只负责 rAF 编排与目标钳制。
 */

/** 衰减时间常数：60Hz 下单帧完成约 48.7% 步长，4~6 帧覆盖超过 96% 位移。 */
const DECAY_TIME_CONSTANT_MS = 25;
/** 无外部基准时钟时的假定帧长（60Hz 回退）。 */
const FIRST_FRAME_DELTA_MS = 16.7;
/** 单帧最大可信帧长，避免后台标签页恢复时一次跳跃过大。 */
const MAX_FRAME_DELTA_MS = 32;
/** 残余位移小于该值时直接吸附停定，避免亚像素漂移。 */
const SETTLE_EPSILON_PX = 1;
/**
 * 帧率无关的最小收敛速度（px/ms）：等价于 60Hz 下 1.2px/帧（~72px/s），
 * 在 120Hz 下自动为 ~0.6px/帧，240Hz 下为 ~0.3px/帧，彻底消除高刷截断加速。
 */
const MIN_VELOCITY_PX_PER_MS = 1.2 / 16.7;
/** 高精度触控板连续像素流判定：持续高频小像素流租约（ms）。 */
const TRACKPAD_STREAM_LEASE_MS = 150;
/** 典型离散鼠标滚轮的像素步长下限（小于该值的像素流视为触控板微步）。 */
const DISCRETE_WHEEL_MIN_PX = 40;

export interface WheelLikeEvent {
  readonly deltaX: number;
  readonly deltaY: number;
  readonly deltaMode: number;
  readonly ctrlKey?: boolean;
  readonly metaKey?: boolean;
  readonly timeStamp?: number;
}

/**
 * 识别 `ctrlKey`/`metaKey` 缩放手势或高精度触控板连续像素流（P1-03）：
 * - 缩放手势一律放行原生；
 * - 触控板常见特征：DOM_DELTA_PIXEL (0) 且含小数像素、小幅微步（< 40px）、或附带横向分量；
 * - 离散鼠标滚轮（DOM_DELTA_LINE/PAGE，或 48/50/53/60/100/120px 整数档位）走阻尼平滑滚动。
 */
export function isPrecisionTrackpadPixelEvent(event: WheelLikeEvent): boolean {
  if (event.ctrlKey || event.metaKey) return true;
  if (event.deltaMode !== 0) return false;
  const absY = Math.abs(event.deltaY);
  const absX = Math.abs(event.deltaX);
  if (absY === 0 && absX === 0) return false;
  if (!Number.isInteger(event.deltaY) || !Number.isInteger(event.deltaX)) return true;
  if (absX > 0) return true;
  if (absY > 0 && absY < DISCRETE_WHEEL_MIN_PX) return true;
  // 常见鼠标滚轮离散整数刻度（40/48/50/53/60/80/100/120 的整数倍）归类为离散鼠标滚轮。
  if (
    absY % 120 === 0 ||
    absY % 100 === 0 ||
    absY % 60 === 0 ||
    absY % 53 === 0 ||
    absY % 50 === 0 ||
    absY % 48 === 0 ||
    absY % 40 === 0
  ) {
    return false;
  }
  return true;
}

/**
 * 带短时租约的滚轮/触控板分流器：
 * 触控板快速甩动中途即使单帧 `|deltaY|` 暂时超过 40px，只要处于 150ms 像素流租约内
 * 仍稳定判定为原生触控板流，不会中途切入离散滚轮阻尼造成粘滞顿挫。
 */
export class WheelInputClassifier {
  private trackpadUntil = Number.NEGATIVE_INFINITY;

  shouldUseNativeScroll(event: WheelLikeEvent, now?: number): boolean {
    if (event.ctrlKey || event.metaKey) return true;
    const t = now ?? (typeof performance !== "undefined" ? performance.now() : Date.now());
    if (event.deltaMode !== 0) {
      this.trackpadUntil = Number.NEGATIVE_INFINITY;
      return false;
    }
    if (isPrecisionTrackpadPixelEvent(event)) {
      this.trackpadUntil = t + TRACKPAD_STREAM_LEASE_MS;
      return true;
    }
    // 仅由真实精密触控板像素流续租；普通鼠标离散滚轮刻度不得无限延长租期。
    if (t <= this.trackpadUntil) {
      return true;
    }
    return false;
  }

  reset(): void {
    this.trackpadUntil = Number.NEGATIVE_INFINITY;
  }
}

export interface DampedScrollInput {
  /** 当前滚动位置。 */
  readonly current: number;
  /** 阻尼目标位置。 */
  readonly target: number;
  /** 上一帧到本帧的毫秒数；首帧传 null 使用假定帧长。 */
  readonly deltaMs: number | null;
}

export interface DampedScrollResult {
  /** 本帧应写入的滚动位置。 */
  readonly position: number;
  /** 是否已收敛到位（到位后应停止动画）。 */
  readonly settled: boolean;
}

function clampFrameDelta(deltaMs: number | null): number {
  if (deltaMs === null || !Number.isFinite(deltaMs)) return FIRST_FRAME_DELTA_MS;
  return Math.min(MAX_FRAME_DELTA_MS, Math.max(1, deltaMs));
}

/** 本帧的帧率无关指数衰减步长；不越过目标，也不会反向。 */
export function dampedScrollStep(input: DampedScrollInput): DampedScrollResult {
  const { current, target } = input;
  if (!Number.isFinite(current) || !Number.isFinite(target)) {
    return { position: current, settled: true };
  }
  const distance = target - current;
  if (Math.abs(distance) < SETTLE_EPSILON_PX) {
    return { position: target, settled: true };
  }

  const dt = clampFrameDelta(input.deltaMs);
  const decay = 1 - Math.exp(-dt / DECAY_TIME_CONSTANT_MS);
  const raw = distance * decay;
  const minStep = MIN_VELOCITY_PX_PER_MS * dt;
  const step = Math.abs(raw) < minStep ? Math.sign(distance) * minStep : raw;
  if (Math.abs(step) >= Math.abs(distance)) {
    return { position: target, settled: true };
  }
  return { position: current + step, settled: false };
}

/** 滚轮目标累加：同向从尚未到达的目标续加，反向从当前画面立即回转，并钳制在有效范围内。 */
export function accumulateWheelTarget(
  current: number,
  pending: number | null,
  delta: number,
  maxScrollTop: number
): number {
  const max = Number.isFinite(maxScrollTop) ? Math.max(0, maxScrollTop) : 0;
  const hasPending = pending !== null && Number.isFinite(pending);
  const remaining = hasPending ? (pending as number) - current : 0;
  const reversing = remaining * delta < 0;
  const base = !hasPending || reversing ? current : (pending as number);
  return Math.max(0, Math.min(max, base + delta));
}

/** requestAnimationFrame/取消的最小接口，便于在无 DOM 环境下替换。 */
export interface FrameScheduler {
  request(callback: (now: number) => void): number;
  cancel(handle: number): void;
  /** 可选高精度时钟（ms），用于首帧真实 elapsed 计算，消除 120Hz 首帧假定 16.7ms 速度翻倍。 */
  nowMs?: () => number;
}

/**
 * 阻尼滚动调度器：只做目标累加、rAF 编排与最大滚动位置钳制。
 * 收敛后立即停止，不保留任何常驻帧循环。
 */
export class DampedScrollAnimator {
  private frame: number | null = null;
  private target: number | null = null;
  private lastTime: number | null = null;

  constructor(private readonly scheduler: FrameScheduler) {}

  /** 追加一格滚轮位移；目标按像素累加，正在动画时只更新目标。 */
  addDelta(
    delta: number,
    read: () => { current: number; maxScrollTop: number },
    apply: (position: number) => void
  ): void {
    if (!Number.isFinite(delta) || delta === 0) return;
    const { current, maxScrollTop } = read();
    const next = accumulateWheelTarget(current, this.target, delta, maxScrollTop);
    if (next === current && this.target === null) return;
    this.target = next;
    this.start(read, apply);
  }

  /** 当前是否有阻尼动画帧在循环中。 */
  isAnimating(): boolean {
    return this.frame !== null;
  }

  /** 当前阻尼目标位置（主要供单测和外部状态观测）。 */
  getTarget(): number | null {
    return this.target;
  }

  /**
   * 当排版补偿/几何提交改变了宿主滚动位置时，平移进行中的阻尼目标。
   * 保证残余位移不变，不被拉回旧位置，也不会向反方向漂移。
   */
  shiftTarget(delta: number, maxScrollTop: number): void {
    if (this.target === null || !Number.isFinite(delta) || delta === 0) return;
    const max = Number.isFinite(maxScrollTop) ? Math.max(0, maxScrollTop) : 0;
    this.target = Math.max(0, Math.min(max, this.target + delta));
  }

  /** 立即停止动画并清空目标（例如跳转到指定位置前的兜底）。 */
  stop(): void {
    if (this.frame !== null) {
      this.scheduler.cancel(this.frame);
      this.frame = null;
    }
    this.target = null;
    this.lastTime = null;
  }

  private start(
    read: () => { current: number; maxScrollTop: number },
    apply: (position: number) => void
  ): void {
    if (this.frame !== null) return;
    // 记录动画起手时间戳：高刷屏首帧按真实 elapsed 计算 dt（~8.3ms），不再硬编码 16.7ms 造成速度翻倍。
    const startNow = typeof this.scheduler.nowMs === "function" ? this.scheduler.nowMs() : null;
    this.lastTime = startNow !== null && Number.isFinite(startNow) ? startNow : null;
    const step = (now: number): void => {
      this.frame = null;
      if (this.target === null) return;
      const { current, maxScrollTop } = read();
      const target = Math.max(0, Math.min(Math.max(0, maxScrollTop), this.target));
      const elapsed =
        this.lastTime !== null && Number.isFinite(now) && now > this.lastTime && now - this.lastTime <= 100
          ? now - this.lastTime
          : null;
      const result = dampedScrollStep({ current, target, deltaMs: elapsed });
      this.lastTime = now;
      apply(result.position);
      if (result.settled) {
        this.target = null;
        this.lastTime = null;
        return;
      }
      this.frame = this.scheduler.request(step);
    };
    this.frame = this.scheduler.request(step);
  }
}
