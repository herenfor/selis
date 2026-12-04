export type TurnDirection = 1 | -1;
export type TurnEpoch = object | number;

export const PAGED_WHEEL_TURN_MIN_INTERVAL_MS = 80;
const WHEEL_LINE_PX = 28;
const DEFAULT_WHEEL_PAGE_PX = 600;

/** Pace same-direction wheel turns without buffering or delaying a pulse. */
export class WheelTurnRateLimiter {
  private lastDirection: TurnDirection | null = null;
  private lastAcceptedAt = 0;

  constructor(private readonly now: () => number = () => performance.now()) {}

  allow(direction: TurnDirection): boolean {
    const at = this.now();
    if (direction === this.lastDirection && at - this.lastAcceptedAt < PAGED_WHEEL_TURN_MIN_INTERVAL_MS) return false;
    this.lastDirection = direction;
    this.lastAcceptedAt = at;
    return true;
  }

  reset(): void {
    this.lastDirection = null;
    this.lastAcceptedAt = 0;
  }
}

/** 把不同 deltaMode（像素/行/页）统一折算为 CSS 像素，避免行模式鼠标滚轮卡滞。 */
export function normalizeWheelDeltaY(
  deltaY: number,
  deltaMode: number | undefined,
  pageHeight = DEFAULT_WHEEL_PAGE_PX,
): number {
  if (deltaMode === 1) return deltaY * WHEEL_LINE_PX;
  if (deltaMode === 2) return deltaY * Math.max(1, pageHeight);
  return deltaY;
}

/** 把滚轮/触控板的连续 delta 累积为离散翻页方向。 */
export class WheelTurnAccumulator {
  private amount = 0;

  constructor(private readonly threshold = 80) {}

  push(deltaY: number): TurnDirection | null {
    if (deltaY === 0) return null;
    this.amount += deltaY;
    if (this.amount >= this.threshold) {
      this.amount = 0;
      return 1;
    }
    if (this.amount <= -this.threshold) {
      this.amount = 0;
      return -1;
    }
    return null;
  }

  reset(): void {
    this.amount = 0;
  }
}

/**
 * display-ready 前只保留最后一个翻页方向。
 *
 * 这是意图槽而不是事件队列：持续滚轮可能产生几十个 wheel 事件，但一次
 * 章节准备完成最多消费一次，避免按事件数跳过多页或多章。
 */
export class TurnIntentBuffer {
  private ready = false;
  private pending: TurnDirection | null = null;
  private displayedOnce = false;
  private epoch?: TurnEpoch;

  /** Bind to a new owner. A stale request/ready callback cannot unlock it. */
  bind(epoch: TurnEpoch): void {
    if (this.epoch === epoch) return;
    this.epoch = epoch;
    this.reset();
  }

  /** 进入章节加载/最终定位阶段；已有待执行方向继续保留。 */
  markLoading(epoch = this.epoch): void {
    if (epoch !== this.epoch) return;
    this.ready = false;
  }

  /** ready 时返回立即执行方向；否则覆盖单槽并返回 null。 */
  request(direction: TurnDirection, epoch = this.epoch): TurnDirection | null {
    if (epoch !== this.epoch) return null;
    if (this.ready) return direction;
    // The first display-ready is an unlock boundary, not a replay boundary:
    // input received while the book is initially hidden/loading is stale.
    if (this.displayedOnce) this.defer(direction, epoch);
    return null;
  }

  /** Reserve one turn while blocked. In a bound slot an opposite impulse
   * withdraws the reservation; callers may explicitly choose replacement. */
  defer(direction: TurnDirection, epoch = this.epoch, replace = epoch === undefined): void {
    if (epoch !== this.epoch) return;
    this.pending = !replace && this.pending === -direction ? null : direction;
  }

  clear(): void {
    this.pending = null;
  }

  get pendingDirection(): TurnDirection | null {
    return this.pending;
  }

  /** 最终显示准备完成；取出且清空唯一待执行方向。 */
  markReady(epoch = this.epoch): TurnDirection | null {
    if (epoch !== this.epoch) return null;
    this.ready = true;
    this.displayedOnce = true;
    const direction = this.pending;
    this.pending = null;
    return direction;
  }

  /** 错误、换书或销毁时丢弃旧意图并回到未就绪。 */
  reset(): void {
    this.ready = false;
    this.pending = null;
  }

  get isReady(): boolean {
    return this.ready;
  }

  get hasDisplayedOnce(): boolean {
    return this.displayedOnce;
  }
}
