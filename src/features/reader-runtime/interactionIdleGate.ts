/**
 * Unified interaction & animation idle gate (P0-02).
 *
 * Single source of truth for "user or animation is busy vs. safe idle window":
 * - Aggregates explicit busy holds (gestures, seams, slide/turn animations,
 *   live preview drags, hidden tab, paused input), external busy probes
 *   (e.g. `paginator.pageMotionIdle === false`, `interactionBusy()`), and a
 *   quiet cooldown window (`>= 120ms` after all input & animations finish).
 * - Automatically postpones every scheduled background task (`due`) on each
 *   new input or animation start, and immediately emits a yield/abort signal
 *   to in-flight sliced preparation work.
 * - Hosts the single-lane 6ms time-sliced `DomPreparationLane` so hidden
 *   iframe sanitization/layout work never preempts active animations.
 */

export const DEFAULT_IDLE_COOLDOWN_MS = 120;

export type PreparationPriority = 0 | 1 | 2; // 0: 显式目标, 1: 可见/紧邻, 2: 远处

export interface PreparationContext {
  signal: AbortSignal;
  priority(): PreparationPriority;
}

export interface InteractionIdleGateOptions {
  /** Quiet duration required after input/animation ends before idle opens. Defaults to 120ms. */
  cooldownMs?: number;
  /** Retry interval when only an external busy probe keeps the gate busy. Defaults to cooldownMs. */
  externalBusyPollMs?: number;
  /** Clock used for cooldown/deadline tracking. Defaults to Date.now(). */
  now?: () => number;
  /** Custom yield turn used by the built-in DomPreparationLane. */
  yieldTurn?: () => Promise<void>;
}

export interface IdleScheduleOptions {
  /** Minimum idle delay in ms; never runs earlier than the gate's cooldown. Default: 0. */
  delayMs?: number;
  /** Retry delay when an external busy probe is still true at fire time. Defaults to externalBusyPollMs. */
  busyRetryMs?: number;
  /**
   * When true, after entering the idle window wait for an idle callback
   * (`requestIdleCallback`, or a frame/0ms task fallback) and re-check `isIdle()`
   * before invoking `run`.
   */
  preferIdleCallback?: boolean;
}

export interface EndHoldOptions {
  /** Whether releasing this hold starts a quiet cooldown window. Defaults to true. */
  cooldown?: boolean;
}

export type IdleBusyListener = (busy: boolean) => void;
export type IdleYieldListener = () => void;

interface IdleCallbackGlobal {
  requestIdleCallback?: (cb: IdleRequestCallback, opts?: { timeout: number }) => number;
  cancelIdleCallback?: (id: number) => void;
  requestAnimationFrame?: (cb: FrameRequestCallback) => number;
  cancelAnimationFrame?: (id: number) => void;
}

interface ScheduledTask {
  key: string;
  run: () => void;
  delayMs: number;
  busyRetryMs: number;
  preferIdleCallback: boolean;
  due: number;
  baseDue: number;
  retryingBusy: boolean;
  timer: ReturnType<typeof setTimeout> | null;
  idleHandle: number | ReturnType<typeof setTimeout> | null;
  idleKind: "ric" | "raf" | "timer" | null;
}

interface IdleWaiter {
  handoff: boolean;
  resolve: () => void;
  reject: (error: unknown) => void;
  cleanup: () => void;
}

interface DomStep {
  context: PreparationContext;
  run: () => void;
  resolve: () => void;
  reject: (error: unknown) => void;
  cancel: () => void;
  yieldBefore: boolean;
}

function cancelledError(): DOMException {
  return new DOMException("章节准备已失效", "AbortError");
}

function hostGlobal(): IdleCallbackGlobal {
  return (typeof window !== "undefined" ? window : globalThis) as unknown as IdleCallbackGlobal;
}

function defaultYieldTurn(): Promise<void> {
  return new Promise<void>((resolve) => {
    const host = hostGlobal();
    if (typeof host.requestAnimationFrame === "function") {
      host.requestAnimationFrame(() => {
        setTimeout(resolve, 0);
      });
    } else {
      setTimeout(resolve, 0);
    }
  });
}

export interface DomPreparationLaneOptions {
  gate?: InteractionIdleGate;
  yieldTurn?: () => Promise<void>;
}

/**
 * DOM 同步工作只有一条通道。字节解压、图片/字体等待不能放入 run。
 * 绑定 `InteractionIdleGate` 后，任何切片在运行前都会检查并等待空闲门控放行；
 * 每步建议 <= 6ms，避免在翻页动画运行期间于隐藏 iframe 执行同步清洗或排版。
 */
export class DomPreparationLane {
  private steps: DomStep[] = [];
  private running = false;
  private needsYield = false;
  private readonly gate?: InteractionIdleGate;
  private readonly yieldTurn: () => Promise<void>;

  constructor(options?: DomPreparationLaneOptions | (() => Promise<void>)) {
    if (typeof options === "function") {
      this.yieldTurn = options;
    } else {
      this.gate = options?.gate;
      this.yieldTurn = options?.yieldTurn ?? defaultYieldTurn;
    }
  }

  run(
    context: PreparationContext,
    work: () => void,
    options?: { yieldBefore?: boolean },
  ): Promise<void> {
    if (context.signal.aborted) return Promise.reject(cancelledError());
    const promise = new Promise<void>((resolve, reject) => {
      const step: DomStep = {
        context,
        run: work,
        resolve,
        reject,
        yieldBefore: options?.yieldBefore === true,
        cancel: () => {
          const index = this.steps.indexOf(step);
          if (index >= 0) this.steps.splice(index, 1);
          reject(cancelledError());
        },
      };
      context.signal.addEventListener("abort", step.cancel, { once: true });
      this.steps.push(step);
    });
    if (!this.running) void this.drain();
    return promise;
  }

  private abortAll(): void {
    const remaining = this.steps.splice(0, this.steps.length);
    for (const step of remaining) {
      step.context.signal.removeEventListener("abort", step.cancel);
      step.reject(cancelledError());
    }
  }

  private async drain(): Promise<void> {
    this.running = true;
    try {
      while (this.steps.length > 0) {
        const nextRequiresYield = this.needsYield || this.steps.some((step) => step.yieldBefore);
        if (nextRequiresYield) {
          this.needsYield = false;
          for (const step of this.steps) step.yieldBefore = false;
          await this.yieldTurn();
          if (this.steps.length === 0) break;
        }
        if (this.gate?.isBusy()) {
          try {
            await this.gate.waitForIdle();
          } catch {
            this.abortAll();
            break;
          }
          if (this.steps.length === 0) break;
          continue;
        }
        // 等待绘制或空闲期间显式目标可能改变；在执行前取最新优先级。
        this.steps.sort((a, b) => a.context.priority() - b.context.priority());
        const step = this.steps.shift();
        if (!step) continue;
        step.context.signal.removeEventListener("abort", step.cancel);
        if (step.context.signal.aborted) {
          step.reject(cancelledError());
          continue;
        }
        if (this.gate?.isBusy()) {
          // 防御性重入队：如果刚弹出时状态已忙，放回队列等空闲后再执行。
          step.context.signal.addEventListener("abort", step.cancel, { once: true });
          this.steps.unshift(step);
          continue;
        }
        try {
          step.run();
          step.resolve();
        } catch (error) {
          step.reject(error);
        }
        if (this.steps.length > 0) this.needsYield = true;
      }
    } finally {
      this.needsYield = false;
      this.running = false;
      if (this.steps.length > 0) void this.drain();
    }
  }
}

export class InteractionIdleGate {
  readonly cooldownMs: number;
  readonly externalBusyPollMs: number;
  readonly preparationLane: DomPreparationLane;

  private readonly now: () => number;
  private readonly holds = new Set<string>();
  private readonly busyProbes = new Map<string, () => boolean>();
  private readonly tasks = new Map<string, ScheduledTask>();
  private readonly idleWaiters = new Set<IdleWaiter>();
  private readonly busyListeners = new Set<IdleBusyListener>();
  private readonly yieldListeners = new Set<IdleYieldListener>();

  private cooldownUntil = 0;
  private yieldEpoch = 0;
  private yieldController = new AbortController();
  private externalBusyObserved = false;
  private lastBusyNotified = false;
  private waiterTimer: ReturnType<typeof setTimeout> | null = null;
  private disposed = false;

  constructor(options?: InteractionIdleGateOptions) {
    this.cooldownMs = Math.max(0, options?.cooldownMs ?? DEFAULT_IDLE_COOLDOWN_MS);
    this.externalBusyPollMs = Math.max(1, options?.externalBusyPollMs ?? Math.max(1, this.cooldownMs));
    this.now = options?.now ?? (() => Date.now());
    this.preparationLane = new DomPreparationLane({
      gate: this,
      yieldTurn: options?.yieldTurn,
    });
  }

  get epoch(): number {
    return this.yieldEpoch;
  }

  get yieldSignal(): AbortSignal {
    return this.yieldController.signal;
  }

  isHeld(key?: string): boolean {
    return key === undefined ? this.holds.size > 0 : this.holds.has(key);
  }

  hasExternalBusy(): boolean {
    for (const probe of this.busyProbes.values()) {
      if (probe()) {
        this.externalBusyObserved = true;
        return true;
      }
    }
    return false;
  }

  remainingCooldownMs(): number {
    return Math.max(0, this.cooldownUntil - this.now());
  }

  isBusyForHandoff(): boolean {
    if (this.disposed) return true;
    if (this.holds.size > 0) return true;
    return this.consumeExternalBusy();
  }

  isBusy(): boolean {
    return this.isBusyForHandoff() || this.remainingCooldownMs() > 0;
  }

  isIdle(): boolean {
    return !this.isBusy();
  }

  shouldYield(sinceEpoch?: number): boolean {
    if (this.disposed) return true;
    if (sinceEpoch !== undefined && this.yieldEpoch !== sinceEpoch) return true;
    return this.isBusy();
  }

  hasScheduled(key: string): boolean {
    return this.tasks.has(key);
  }

  subscribeBusy(listener: IdleBusyListener): () => void {
    if (!this.disposed && this.lastBusyNotified && this.holds.size === 0 && this.idleWaiters.size === 0 && this.isIdle()) {
      this.flushIdleWaiters();
    }
    this.busyListeners.add(listener);
    if (!this.disposed && this.holds.size === 0 && this.lastBusyNotified && this.waiterTimer === null) {
      this.armWaiterTimer();
    }
    return () => {
      this.busyListeners.delete(listener);
      if (this.idleWaiters.size === 0 && this.busyListeners.size === 0) {
        this.clearWaiterTimer();
      }
    };
  }

  subscribeYield(listener: IdleYieldListener): () => void {
    this.yieldListeners.add(listener);
    return () => {
      this.yieldListeners.delete(listener);
    };
  }

  setBusyProbe(key: string, probe: (() => boolean) | null): void {
    if (this.disposed) return;
    if (probe === null) {
      this.busyProbes.delete(key);
      this.syncExternalBusy();
      return;
    }
    this.busyProbes.set(key, probe);
    if (probe()) {
      this.externalBusyObserved = true;
      this.signalYield();
      this.postponeActiveTimers();
    }
  }

  beginHold(key: string): void {
    if (this.disposed) return;
    const added = !this.holds.has(key);
    this.holds.add(key);
    if (added) {
      this.signalYield();
      this.suspendTimersWhileHeld();
    }
  }

  endHold(key: string, options?: EndHoldOptions): void {
    if (this.disposed) return;
    if (!this.holds.delete(key)) return;
    const applyCooldown = options?.cooldown !== false;
    if (applyCooldown && this.cooldownMs > 0) {
      const now = this.now();
      this.cooldownUntil = Math.max(this.cooldownUntil, now + this.cooldownMs);
    }
    if (this.holds.size === 0) {
      if (applyCooldown) {
        const now = this.now();
        for (const task of this.tasks.values()) {
          task.baseDue = Math.max(task.baseDue, now + task.delayMs);
          task.due = Math.max(task.due, task.baseDue, this.cooldownUntil);
          task.retryingBusy = false;
        }
      }
      this.rearmPending();
    }
  }

  setHold(key: string, active: boolean, options?: EndHoldOptions): void {
    if (active) this.beginHold(key);
    else this.endHold(key, options);
  }

  /**
   * Records a discrete user input (tap, key, wheel, explicit seek/turn) or
   * new animation trigger: immediately signals in-flight background work to
   * yield, refreshes the quiet cooldown, and postpones all scheduled `due`
   * deadlines.
   */
  noteInput(cooldownMs = this.cooldownMs): void {
    if (this.disposed) return;
    const now = this.now();
    const quietMs = Math.max(this.cooldownMs, Math.max(0, cooldownMs));
    this.cooldownUntil = Math.max(this.cooldownUntil, now + quietMs);
    this.hasExternalBusy();
    this.signalYield();
    for (const task of this.tasks.values()) {
      this.clearTaskHandles(task);
      task.baseDue = Math.max(task.baseDue, now + task.delayMs);
      task.due = Math.max(task.due, task.baseDue, this.cooldownUntil);
      task.retryingBusy = false;
      if (this.holds.size === 0) this.armTask(task);
    }
    // An existing wake will recheck cooldown; wheel pulses must not postpone
    // a handoff waiter's next check for a released external animation hold.
    if (this.holds.size === 0 && this.waiterTimer === null) this.armWaiterTimer();
  }

  /**
   * Synchronizes external busy probes (e.g. when `paginator.pageMotionIdle`
   * transitions from false -> true on settled `onState`). Starts a fresh quiet
   * cooldown when transitioning out of busy and re-arms pending work so
   * background preloads never starve.
   */
  syncExternalBusy(options?: { forceCooldown?: boolean }): void {
    if (this.disposed) return;
    if (this.hasExternalBusy()) {
      this.signalYield();
      this.postponeActiveTimers();
      return;
    }
    if (this.externalBusyObserved || options?.forceCooldown) {
      this.externalBusyObserved = false;
      const now = this.now();
      if (this.cooldownMs > 0) {
        this.cooldownUntil = Math.max(this.cooldownUntil, now + this.cooldownMs);
      }
      if (this.holds.size === 0) {
        // Pull back busy-retry poll timers to fire after the fresh quiet delay
        // without shortening any task's requested delay from settle.
        for (const task of this.tasks.values()) {
          if (task.retryingBusy) {
            task.retryingBusy = false;
            task.baseDue = Math.max(task.baseDue, now + task.delayMs);
            task.due = Math.max(task.baseDue, this.cooldownUntil);
          }
        }
        this.rearmPending();
      }
    }
  }

  scheduleWhenIdle(key: string, run: () => void, options?: number | IdleScheduleOptions): void {
    if (this.disposed) return;
    const opts: IdleScheduleOptions = typeof options === "number" ? { delayMs: options } : (options ?? {});
    this.cancel(key);
    const delayMs = Math.max(0, opts.delayMs ?? 0);
    const busyRetryMs = Math.max(1, opts.busyRetryMs ?? this.externalBusyPollMs);
    const now = this.now();
    const baseDue = now + delayMs;
    const task: ScheduledTask = {
      key,
      run,
      delayMs,
      busyRetryMs,
      preferIdleCallback: opts.preferIdleCallback === true,
      due: Math.max(baseDue, this.cooldownUntil),
      baseDue,
      retryingBusy: false,
      timer: null,
      idleHandle: null,
      idleKind: null,
    };
    this.tasks.set(key, task);
    if (this.holds.size === 0) {
      this.armTask(task);
    }
  }

  cancel(key?: string): void {
    if (key !== undefined) {
      const task = this.tasks.get(key);
      if (!task) return;
      this.clearTaskHandles(task);
      this.tasks.delete(key);
      return;
    }
    for (const task of this.tasks.values()) this.clearTaskHandles(task);
    this.tasks.clear();
  }

  waitForIdle(signal?: AbortSignal): Promise<void> {
    return this.waitForPermission(false, signal);
  }

  /** Only a bounded directional display target may ignore the input cooldown. */
  waitForHandoff(signal?: AbortSignal): Promise<void> {
    return this.waitForPermission(true, signal);
  }

  private waitForPermission(handoff: boolean, signal?: AbortSignal): Promise<void> {
    if (this.disposed || signal?.aborted) return Promise.reject(cancelledError());
    if (handoff ? !this.isBusyForHandoff() : this.isIdle()) {
      if (!handoff) this.notifyBusyEdge(false);
      return Promise.resolve();
    }
    return new Promise<void>((resolve, reject) => {
      const onAbort = (): void => {
        waiter.cleanup();
        reject(cancelledError());
      };
      const waiter: IdleWaiter = {
        handoff,
        resolve: () => {
          waiter.cleanup();
          resolve();
        },
        reject: (error) => {
          waiter.cleanup();
          reject(error);
        },
        cleanup: () => {
          this.idleWaiters.delete(waiter);
          signal?.removeEventListener("abort", onAbort);
          if (this.idleWaiters.size === 0 && !(this.busyListeners.size > 0 && this.lastBusyNotified)) {
            this.clearWaiterTimer();
          }
        },
      };
      signal?.addEventListener("abort", onAbort, { once: true });
      this.idleWaiters.add(waiter);
      if (this.holds.size === 0) this.armWaiterTimer();
    });
  }

  dispose(): void {
    if (this.disposed) return;
    this.disposed = true;
    this.cancel();
    this.clearWaiterTimer();
    const waiters = Array.from(this.idleWaiters);
    this.idleWaiters.clear();
    for (const waiter of waiters) waiter.reject(cancelledError());
    const controller = this.yieldController;
    this.yieldController = new AbortController();
    controller.abort();
    this.holds.clear();
    this.busyProbes.clear();
    this.busyListeners.clear();
    this.yieldListeners.clear();
  }

  private signalYield(): void {
    this.yieldEpoch += 1;
    const prev = this.yieldController;
    this.yieldController = new AbortController();
    prev.abort();
    this.notifyBusyEdge(true);
    for (const listener of Array.from(this.yieldListeners)) listener();
  }

  private notifyBusyEdge(busy: boolean): void {
    if (this.lastBusyNotified === busy) return;
    this.lastBusyNotified = busy;
    for (const listener of Array.from(this.busyListeners)) listener(busy);
  }

  private clearTaskHandles(task: ScheduledTask): void {
    if (task.timer !== null) {
      clearTimeout(task.timer);
      task.timer = null;
    }
    if (task.idleHandle !== null) {
      const host = hostGlobal();
      if (task.idleKind === "ric") {
        host.cancelIdleCallback?.(task.idleHandle as number);
      } else if (task.idleKind === "raf") {
        host.cancelAnimationFrame?.(task.idleHandle as number);
      } else {
        clearTimeout(task.idleHandle as ReturnType<typeof setTimeout>);
      }
      task.idleHandle = null;
      task.idleKind = null;
    }
  }

  private suspendTimersWhileHeld(): void {
    for (const task of this.tasks.values()) this.clearTaskHandles(task);
    this.clearWaiterTimer();
  }

  private postponeActiveTimers(): void {
    const now = this.now();
    this.cooldownUntil = Math.max(this.cooldownUntil, now + this.cooldownMs);
    for (const task of this.tasks.values()) {
      this.clearTaskHandles(task);
      task.due = Math.max(task.due, now + task.busyRetryMs, this.cooldownUntil);
      task.retryingBusy = true;
      if (this.holds.size === 0) this.armTask(task);
    }
    if (this.holds.size === 0) this.armWaiterTimer();
  }

  private rearmPending(): void {
    if (this.disposed || this.holds.size > 0) return;
    for (const task of this.tasks.values()) {
      this.clearTaskHandles(task);
      task.due = Math.max(task.due, this.cooldownUntil);
      this.armTask(task);
    }
    if (this.idleWaiters.size > 0 || (this.busyListeners.size > 0 && this.lastBusyNotified)) {
      if (this.isIdle()) this.flushIdleWaiters();
      else this.armWaiterTimer();
    } else if (this.isIdle()) {
      this.externalBusyObserved = false;
      this.notifyBusyEdge(false);
    }
  }

  private armTask(task: ScheduledTask): void {
    if (this.disposed || this.holds.size > 0) return;
    this.clearTaskHandles(task);
    const delay = Math.max(0, task.due - this.now());
    task.timer = setTimeout(() => {
      task.timer = null;
      this.onTaskTimerFired(task);
    }, delay);
  }

  private consumeExternalBusy(): boolean {
    if (this.hasExternalBusy()) return true;
    if (this.externalBusyObserved) {
      this.externalBusyObserved = false;
      if (this.cooldownMs > 0) {
        this.cooldownUntil = Math.max(this.cooldownUntil, this.now() + this.cooldownMs);
      }
    }
    return false;
  }

  private onTaskTimerFired(task: ScheduledTask): void {
    if (this.disposed || this.tasks.get(task.key) !== task) return;
    if (this.holds.size > 0) return;
    if (this.consumeExternalBusy()) {
      const now = this.now();
      this.cooldownUntil = Math.max(this.cooldownUntil, now + this.cooldownMs);
      task.due = now + task.busyRetryMs;
      task.retryingBusy = true;
      this.armTask(task);
      return;
    }
    const remaining = this.remainingCooldownMs();
    if (remaining > 0) {
      task.due = this.cooldownUntil;
      task.retryingBusy = false;
      this.armTask(task);
      return;
    }
    if (!task.preferIdleCallback) {
      this.executeTask(task);
      return;
    }
    this.armTaskIdleCallback(task);
  }

  private armTaskIdleCallback(task: ScheduledTask): void {
    if (this.disposed || this.tasks.get(task.key) !== task) return;
    const finishIdle = (): void => {
      task.idleHandle = null;
      task.idleKind = null;
      if (this.disposed || this.tasks.get(task.key) !== task) return;
      if (this.holds.size > 0) return;
      if (this.consumeExternalBusy()) {
        const now = this.now();
        this.cooldownUntil = Math.max(this.cooldownUntil, now + this.cooldownMs);
        task.due = now + task.busyRetryMs;
        task.retryingBusy = true;
        this.armTask(task);
        return;
      }
      if (this.remainingCooldownMs() > 0) {
        task.due = this.cooldownUntil;
        task.retryingBusy = false;
        this.armTask(task);
        return;
      }
      this.executeTask(task);
    };
    const host = hostGlobal();
    if (typeof host.requestIdleCallback === "function") {
      task.idleKind = "ric";
      task.idleHandle = host.requestIdleCallback(finishIdle, { timeout: 1000 });
      return;
    }
    task.idleKind = "timer";
    task.idleHandle = setTimeout(() => {
      task.idleHandle = null;
      task.idleKind = null;
      if (this.disposed || this.tasks.get(task.key) !== task) return;
      const currentHost = hostGlobal();
      if (typeof currentHost.requestAnimationFrame === "function") {
        task.idleKind = "raf";
        task.idleHandle = currentHost.requestAnimationFrame(finishIdle);
      } else {
        finishIdle();
      }
    }, 0);
  }

  private executeTask(task: ScheduledTask): void {
    this.externalBusyObserved = false;
    this.tasks.delete(task.key);
    this.notifyBusyEdge(false);
    this.flushIdleWaitersIfIdle();
    task.run();
  }

  private clearWaiterTimer(): void {
    if (this.waiterTimer !== null) {
      clearTimeout(this.waiterTimer);
      this.waiterTimer = null;
    }
  }

  private armWaiterTimer(): void {
    this.clearWaiterTimer();
    if (
      this.disposed ||
      this.holds.size > 0 ||
      (this.idleWaiters.size === 0 && !(this.busyListeners.size > 0 && this.lastBusyNotified))
    ) {
      return;
    }
    let waitMs: number;
    if (this.consumeExternalBusy()) {
      this.cooldownUntil = Math.max(this.cooldownUntil, this.now() + this.cooldownMs);
      waitMs = this.externalBusyPollMs;
    } else {
      for (const waiter of this.idleWaiters) {
        if (waiter.handoff) waiter.resolve();
      }
      waitMs = this.remainingCooldownMs();
    }
    if (waitMs <= 0) {
      this.flushIdleWaiters();
      return;
    }
    this.waiterTimer = setTimeout(() => {
      this.waiterTimer = null;
      if (this.disposed || this.holds.size > 0) return;
      if (this.isIdle()) {
        this.flushIdleWaiters();
      } else {
        this.armWaiterTimer();
      }
    }, waitMs);
  }

  private flushIdleWaitersIfIdle(): void {
    if (this.idleWaiters.size > 0 && this.isIdle()) {
      this.flushIdleWaiters();
    }
  }

  private flushIdleWaiters(): void {
    this.clearWaiterTimer();
    this.externalBusyObserved = false;
    this.notifyBusyEdge(false);
    const waiters = Array.from(this.idleWaiters);
    for (const waiter of waiters) waiter.resolve();
  }
}
