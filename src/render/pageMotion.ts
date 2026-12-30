/**
 * 翻页运动的状态机与中断接口（纯逻辑：无 DOM、定时器、存储）。
 *
 * 位置是同一布局下的“阅读偏移”（CSS px，双页为 spread 起点），offsets 为当前布局
 * 各屏起点（升序、非空、布局期间不变）。一个会话只属于一个 viewport/布局与一个
 * 驱动；布局或章节改变时销毁会话。目标规则：A→B 未完成时反向回到 A；继续同向
 * 则从当前画面续到 C；每个独立输入只改变一屏。
 */
import { readSnapPosition } from "./nativeSnapPosition";
import {
  createCompositorSettlePlan,
  DESKTOP_CUBIC_CSS_EASING,
  evaluateCompositorStops,
  evaluateCubicBezier,
  evaluateSpringProgress,
  highRefreshKeyframeCount,
  type CompositorKeyframeStop,
  type CubicBezierTuple,
  type SpringPlan,
} from "./gesturePhysics";

export type Direction = -1 | 1;
export interface MotionSample { readonly position: number }
export type InterruptResult =
  | { readonly kind: "held"; readonly sample: MotionSample }
  | { readonly kind: "unsupported"; readonly sample: MotionSample };

/**
 * 收尾曲线。触控点按/松手：严格单调临界阻尼弹簧（承接初速度 v0，零过冲、无 602ms 长尾）。
 * 桌面：缓出三次。保留 matched-ease 与截断指数分支以兼容显式构造的计划。
 */
export interface SettlePlan {
  readonly durationMs: number;
  readonly tauMs: number;
  readonly curve?: "bezier" | "spring" | "matched-ease" | "ease-out-cubic";
  /** matched-ease 的起始斜率（进度/时间比例），= 松手速度 × 时长 / 剩余距离，限 0–4。 */
  readonly startSlope?: number;
  /** 临界阻尼弹簧参数（curve === "spring"）。 */
  readonly spring?: SpringPlan;
  /** 原生合成器贝塞尔曲线参数（curve === "bezier"）。 */
  readonly bezier?: CubicBezierTuple;
  /** WAAPI 2 关键帧原生缓动字符串（存在时直接交由合成器线程插值，无需采样线性关键帧）。 */
  readonly cssEasing?: string;
  /** 慢拖场景的 3 关键帧两段原生合成器曲线（每段自带独立 cubic-bezier，终点零顿挫）。 */
  readonly stops?: readonly CompositorKeyframeStop[];
  /** 可选 WAAPI 负延迟（ms）：顺向松手时跳过已绘制的松手同帧，消除 1–2 帧起跑卡顿。 */
  readonly delayMs?: number;
}

/**
 * held 是物理承诺：旧运动确实停止，且当前可见位置被保留；只丢弃回调、撤吸附或
 * 隐藏 overflow 都不算。animateTo 只在 held 后调用，被取消的运行绝不调用 done。
 */
export interface PageMotionDriver {
  read(): MotionSample;
  interrupt(): InterruptResult;
  write(position: number): void;
  animateTo(position: number, plan: SettlePlan, done: () => void): void;
  dispose(): void;
}

export type PageMotionState =
  | { readonly kind: "idle"; readonly page: number }
  | { readonly kind: "dragging"; readonly originPage: number; readonly ticket: number }
  | { readonly kind: "settling" | "external"; readonly originPage: number;
      readonly targetPage: number; readonly ticket: number }
  | { readonly kind: "disposed" };

export type TurnResult =
  | { readonly kind: "duplicate" | "disposed" }
  | { readonly kind: "moving"; readonly ticket: number; readonly targetPage: number }
  | { readonly kind: "unsupported"; readonly targetPage: number; readonly sample: MotionSample }
  | { readonly kind: "boundary"; readonly direction: Direction; readonly sample: MotionSample;
      readonly settled: boolean };

export type DragStartResult =
  | { readonly kind: "dragging"; readonly ticket: number; readonly originPage: number;
      readonly sample: MotionSample }
  | { readonly kind: "unsupported"; readonly sample: MotionSample }
  | { readonly kind: "disposed" };

/** 点按（无初速度）时的兼容衰减常数。 */
export const SETTLE_TAP_TAU_MS = 90;
/** 四次缓出保持单调的最大起始斜率；3 即缓出三次。 */
const MATCHED_EASE_MAX_SLOPE = 4;
const MATCHED_EASE_SLOPE = 3;

/** Desktop keeps its existing click/key/wheel timing when sharing the motion driver. */
export const DESKTOP_SLIDE_FULL_MS = 280;
export function desktopSettlePlan(distance: number, span: number): SettlePlan {
  const ratio = span > 0 ? Math.min(1, Math.abs(distance) / span) : 0;
  return {
    durationMs: ratio === 0 ? 0 : Math.round(Math.max(90, DESKTOP_SLIDE_FULL_MS * Math.sqrt(ratio))),
    tauMs: SETTLE_TAP_TAU_MS,
    curve: "ease-out-cubic",
    cssEasing: DESKTOP_CUBIC_CSS_EASING,
  };
}

/**
 * 松手/点按的临界阻尼弹簧收尾（P1-01）。
 * velocity 为位置单位的 px/ms；方向与剩余距离一致时真实承接初速度 v0，
 * 反向或 null 时以 0 起步（不反向拉扯）。剩余位移 <= 0.5px 时返回 durationMs = 0，
 * 立即结算并释放 pageMotionIdle，彻底消除 602–686ms 长尾。
 */
export function settlePlan(distance: number, velocity: number | null, span?: number): SettlePlan {
  const compositor = createCompositorSettlePlan(distance, velocity, span);
  return {
    durationMs: compositor.durationMs,
    tauMs: SETTLE_TAP_TAU_MS,
    curve: "bezier",
    bezier: compositor.bezier,
    cssEasing: compositor.cssEasing,
    ...(compositor.stops ? { stops: compositor.stops } : {}),
    ...(compositor.delayMs ? { delayMs: compositor.delayMs } : {}),
  };
}

export interface SettledKeyframeSample {
  readonly position: number;
  readonly offset?: number;
  readonly easing?: string;
}

/**
 * 统一构造 WAAPI 关键帧与 timing（供 TransformPageMotion / ChapterSeam / CoverPageMotion 共用）：
 * - 3 关键帧两段原生贝塞尔（慢拖零顿挫）
 * - 2 关键帧单段原生贝塞尔（点按/常规快滑/桌面）
 * - 兼容显式构造的弹簧或 matched-ease 计划
 */
export function buildSettleMotionKeyframes(
  from: number,
  to: number,
  plan: SettlePlan,
): { readonly samples: SettledKeyframeSample[]; readonly timing: KeyframeAnimationOptions } {
  const delayPart = plan.delayMs ? { delay: plan.delayMs } : {};
  if (plan.stops && plan.stops.length > 2) {
    const samples: SettledKeyframeSample[] = plan.stops.map((stop) => ({
      position: from + (to - from) * stop.progress,
      offset: stop.offset,
      ...(stop.cssEasing ? { easing: stop.cssEasing } : {}),
    }));
    return {
      samples,
      timing: { duration: plan.durationMs, easing: "linear", fill: "both", ...delayPart },
    };
  }
  const nativeEasing = plan.cssEasing ?? (plan.curve === "ease-out-cubic" ? DESKTOP_CUBIC_CSS_EASING : null);
  if (nativeEasing !== null) {
    return {
      samples: [{ position: from }, { position: to }],
      timing: { duration: plan.durationMs, easing: nativeEasing, fill: "both", ...delayPart },
    };
  }
  const segments = highRefreshKeyframeCount(plan.durationMs);
  const samples: SettledKeyframeSample[] = [];
  for (let k = 0; k <= segments; k++) {
    const progress = settleProgress(plan, k / segments);
    samples.push({ position: from + (to - from) * progress, offset: k / segments });
  }
  return {
    samples,
    timing: { duration: plan.durationMs, easing: "linear", fill: "both", ...delayPart },
  };
}

/** 收尾进度 0..1（t 为 0..1 的时间比例），在 t=1 恰好为 1。 */
export function settleProgress(plan: SettlePlan, t: number): number {
  if (plan.durationMs <= 0) return 1;
  const clamped = Math.max(0, Math.min(1, t));
  if (plan.stops && plan.stops.length > 2) return evaluateCompositorStops(plan.stops, clamped);
  if (plan.curve === "bezier" && plan.bezier) return evaluateCubicBezier(plan.bezier, clamped);
  if (plan.curve === "spring" && plan.spring) return evaluateSpringProgress(plan.spring, clamped);
  if (plan.curve === "ease-out-cubic") return 1 - (1 - clamped) ** 3;
  if (plan.curve === "matched-ease") {
    const a = Math.max(0, Math.min(MATCHED_EASE_MAX_SLOPE, plan.startSlope ?? MATCHED_EASE_SLOPE));
    return 1 - (1 - clamped) ** 3 * (1 + (3 - a) * clamped);
  }
  const norm = 1 - Math.exp(-plan.durationMs / plan.tauMs);
  return (1 - Math.exp(-clamped * plan.durationMs / plan.tauMs)) / norm;
}

/** 纯策略：A→B 反向回 A；A→B→C 反向请求 B。 */
export function nextDesiredPage(state: PageMotionState, direction: Direction, visualPage: number): number {
  const base = state.kind === "settling" || state.kind === "external"
    ? state.targetPage : state.kind === "dragging" ? state.originPage : visualPage;
  return base + direction;
}

const nearestPage = (offsets: readonly number[], position: number): number =>
  readSnapPosition(offsets, position)?.page ?? 0;

function visualSegment(
  offsets: readonly number[],
  position: number,
): { readonly floorLeaf: number; readonly ceilLeaf: number } {
  const last = offsets.length - 1;
  if (last <= 0 || position <= offsets[0]) return { floorLeaf: 0, ceilLeaf: 0 };
  if (position >= offsets[last]) return { floorLeaf: last, ceilLeaf: last };
  let low = 0;
  let high = last;
  while (low + 1 < high) {
    const mid = (low + high) >> 1;
    if (offsets[mid] <= position) low = mid;
    else high = mid;
  }
  if (offsets[low] === position) return { floorLeaf: low, ceilLeaf: low };
  if (offsets[high] === position) return { floorLeaf: high, ceilLeaf: high };
  return { floorLeaf: low, ceilLeaf: high };
}

/**
 * 单个 viewport/布局的运动会话。UI 每个真实操作分配一个单调 inputId，派生的
 * touchend/click 共用该 ID，只消费一次；旧动画/旧拖动的回调凭 ticket 失效。
 */
export class PageMotionSession {
  private epoch = 0;
  private lastInputId = -1;
  private current: PageMotionState;
  private pendingTarget: number | null = null;

  constructor(
    private readonly driver: PageMotionDriver,
    private readonly offsets: readonly number[],
    initialPage: number,
    private readonly onCommit: (page: number, sample: MotionSample) => void,
    private readonly onMismatch: (sample: MotionSample) => void,
    private readonly planSettlement: (distance: number, velocity: number | null) => SettlePlan = settlePlan,
  ) {
    this.current = { kind: "idle", page: initialPage };
  }

  get state(): PageMotionState { return this.current; }
  get deferredTarget(): number | null { return this.pendingTarget; }
  get pageCount(): number { return this.offsets.length; }
  read(): MotionSample { return this.driver.read(); }
  offsetOf(page: number): number { return this.offsets[page]; }
  nearest(position: number): number { return nearestPage(this.offsets, position); }

  /** 观测一次已由其他执行者接手的运动；不是请求再启动一个驱动。 */
  observeExternal(originPage: number, targetPage: number): number {
    if (this.current.kind === "disposed") return this.epoch;
    this.pendingTarget = null; // 新的真实横滑取代被延后的点按。
    const ticket = ++this.epoch;
    this.current = { kind: "external", originPage, targetPage, ticket };
    return ticket;
  }

  turn(inputId: number, direction: Direction): TurnResult {
    if (this.current.kind === "disposed") return { kind: "disposed" };
    if (inputId <= this.lastInputId) return { kind: "duplicate" };
    this.lastInputId = inputId;
    const sample = this.driver.read();
    const page = nearestPage(this.offsets, sample.position);
    const target = this.pendingTarget === null
      ? nextDesiredPage(this.current, direction, page) : this.pendingTarget + direction;
    if (target < 0 || target >= this.offsets.length) {
      // 宿主最多预约一次跨章，待物理落定后执行；这里从不加载章节。
      return {
        kind: "boundary",
        direction,
        sample,
        settled: this.current.kind === "idle" && Math.abs(sample.position - this.offsets[page]) <= 1,
      };
    }
    const stopped = this.driver.interrupt();
    if (stopped.kind === "unsupported") {
      // 旧运动仍在：保留旧票据/状态，不开第二条动画，也不静默丢弃意图。
      this.pendingTarget = target;
      return { kind: "unsupported", targetPage: target, sample: stopped.sample };
    }
    this.pendingTarget = null;
    const origin = this.current.kind === "idle" ? page : this.current.originPage;
    return this.startSettlement(origin, target, stopped.sample, null);
  }

  /**
   * 横向意图成立后才调用（不是每次按下）；在当前视觉位置接手。正在去目标页时
   * 又朝同一方向拖，以当前可见段沿该方向的相邻页为起点（不跳向多页之外的预约目标），
   * 否则以最近屏为起点。
   */
  beginDrag(direction?: Direction): DragStartResult {
    if (this.current.kind === "disposed") return { kind: "disposed" };
    const previous = this.current;
    const stopped = this.driver.interrupt();
    if (stopped.kind === "unsupported") return stopped;
    this.pendingTarget = null;
    const ticket = ++this.epoch;
    const pos = stopped.sample.position;
    const last = this.offsets.length - 1;
    const { floorLeaf, ceilLeaf } = visualSegment(this.offsets, pos);
    const nearest = nearestPage(this.offsets, pos);
    let originPage = nearest;
    if (
      direction !== undefined &&
      (previous.kind === "settling" || previous.kind === "external") &&
      Math.sign(previous.targetPage - nearest) === direction
    ) {
      originPage = direction === 1
        ? Math.min(previous.targetPage, Math.min(last, floorLeaf + 1))
        : Math.max(previous.targetPage, Math.max(0, ceilLeaf - 1));
    }
    this.current = { kind: "dragging", originPage, ticket };
    return { kind: "dragging", ticket, originPage, sample: stopped.sample };
  }

  /** 拖动只在起点屏与相邻屏之间跟手：一次手势最多一屏。 */
  drag(ticket: number, position: number): void {
    if (this.current.kind !== "dragging" || this.current.ticket !== ticket) return;
    const origin = this.current.originPage;
    const low = this.offsets[Math.max(0, origin - 1)];
    const high = this.offsets[Math.min(this.offsets.length - 1, origin + 1)];
    this.driver.write(Math.max(low, Math.min(high, position)));
  }

  /** 松手：目标只能是起点屏或相邻屏（由调用方按距离/反悔规则选择）。 */
  releaseDrag(ticket: number, targetPage: number, velocity: number | null): TurnResult | null {
    if (this.current.kind !== "dragging" || this.current.ticket !== ticket) return null;
    const origin = this.current.originPage;
    const target = Math.max(0, Math.min(this.offsets.length - 1,
      Math.max(origin - 1, Math.min(origin + 1, targetPage))));
    return this.startSettlement(origin, target, this.driver.read(), velocity);
  }

  /** 调用方确认外部运动已真实静止（期限到不算证明）。 */
  externalSettled(ticket: number, noActivePointer: boolean, physicallySettled: boolean): void {
    if (this.current.kind !== "external" || this.current.ticket !== ticket ||
        !noActivePointer || !physicallySettled) return;
    const sample = this.driver.read();
    // 原生松手可能回到原页：提交实际合法落点。
    this.commit(ticket, sample, nearestPage(this.offsets, sample.position));
  }

  /** 外部运动落定后复用被延后的目标；不新造输入 ID。 */
  resumeDeferred(): TurnResult | null {
    if (this.current.kind !== "idle" || this.pendingTarget === null) return null;
    const stopped = this.driver.interrupt();
    if (stopped.kind === "unsupported") {
      return { kind: "unsupported", targetPage: this.pendingTarget, sample: stopped.sample };
    }
    const target = this.pendingTarget;
    this.pendingTarget = null;
    return this.startSettlement(this.current.page, target, stopped.sample, null);
  }

  /** 中止当前运动并停在原地（导航/重排前调用）；返回停下的位置。 */
  halt(): MotionSample | null {
    if (this.current.kind === "disposed") return null;
    const stopped = this.driver.interrupt();
    if (stopped.kind === "unsupported") return null;
    ++this.epoch;
    this.pendingTarget = null;
    this.current = { kind: "idle", page: nearestPage(this.offsets, stopped.sample.position) };
    return stopped.sample;
  }

  /** 立即重置为目标页 idle 状态（供保持 5x 窗口的外部跳页复用）。 */
  jumpTo(page: number): boolean {
    if (this.current.kind === "disposed" || this.offsets.length === 0) return false;
    const target = Math.max(0, Math.min(this.offsets.length - 1, Math.floor(page)));
    ++this.epoch;
    this.pendingTarget = null;
    this.current = { kind: "idle", page: target };
    return true;
  }

  /** 布局改变/关闭：调用方须先保存只读快照再销毁。 */
  dispose(): void {
    if (this.current.kind === "disposed") return;
    ++this.epoch;
    this.pendingTarget = null;
    this.current = { kind: "disposed" };
    this.driver.dispose();
  }

  private startSettlement(originPage: number, targetPage: number, from: MotionSample,
    velocity: number | null): TurnResult {
    const ticket = ++this.epoch;
    this.current = { kind: "settling", originPage, targetPage, ticket };
    const to = this.offsets[targetPage];
    this.driver.animateTo(to, this.planSettlement(to - from.position, velocity), () => {
      if (ticket !== this.epoch || this.current.kind === "disposed") return;
      this.commit(ticket, this.driver.read(), targetPage);
    });
    return { kind: "moving", ticket, targetPage };
  }

  private commit(ticket: number, sample: MotionSample, page: number): void {
    if (ticket !== this.epoch || this.current.kind === "disposed") return;
    ++this.epoch;
    if (Math.abs(sample.position - this.offsets[page]) > 1) {
      // 不伪造落页、不循环校正：交给宿主按实际位置处理。
      this.current = { kind: "idle", page: nearestPage(this.offsets, sample.position) };
      this.onMismatch(sample);
      return;
    }
    this.current = { kind: "idle", page };
    this.onCommit(page, sample);
  }
}
