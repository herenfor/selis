import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import {
  DEFAULT_IDLE_COOLDOWN_MS,
  DomPreparationLane,
  InteractionIdleGate,
  type PreparationContext,
} from "./interactionIdleGate";
import {
  ChapterPreloadSchedule,
  NEAR_EDGE_IDLE_DELAY_MS,
} from "../../ui/chapterPreloadSchedule";
import {
  holdInteractionBusy,
  onInteractionBusyChange,
} from "../../platform/cloudSyncActivity";

describe("InteractionIdleGate", () => {
  beforeEach(() => {
    vi.useFakeTimers();
  });

  afterEach(() => {
    vi.useRealTimers();
  });

  it("wakes handoff work after drag/animation despite 16ms wheel pulses, leaving speculative work idle-gated", async () => {
    const gate = new InteractionIdleGate();
    let moving = true;
    gate.setBusyProbe("page", () => moving);
    gate.beginHold("drag");
    const handoff = vi.fn();
    const speculative = vi.fn();
    const scheduled = vi.fn();
    const pulse = setInterval(() => gate.noteInput(), 16);
    void gate.waitForHandoff().then(handoff);
    void gate.waitForIdle().then(speculative);
    gate.scheduleWhenIdle("warmup", scheduled);
    await vi.advanceTimersByTimeAsync(160);
    expect(handoff).not.toHaveBeenCalled();
    gate.endHold("drag");
    await vi.advanceTimersByTimeAsync(160);
    expect(handoff).not.toHaveBeenCalled();
    moving = false;
    // Even a pull-only probe is observed without wheel indefinitely moving its poll.
    await vi.advanceTimersByTimeAsync(120);
    expect(handoff).toHaveBeenCalledTimes(1);
    expect(speculative).not.toHaveBeenCalled();
    expect(scheduled).not.toHaveBeenCalled();
    clearInterval(pulse);
    await vi.advanceTimersByTimeAsync(120);
    expect(speculative).toHaveBeenCalledTimes(1);
    expect(scheduled).toHaveBeenCalledTimes(1);
    gate.dispose();
  });

  it("postpones due on every new input and enforces >= 120ms quiet cooldown", () => {
    const gate = new InteractionIdleGate();
    const run = vi.fn();

    gate.scheduleWhenIdle("preload", run, { delayMs: NEAR_EDGE_IDLE_DELAY_MS });
    vi.advanceTimersByTime(10);
    // Repeated user input must push `due` forward instead of allowing a 16ms preempt.
    gate.noteInput();
    vi.advanceTimersByTime(6);
    expect(run).not.toHaveBeenCalled();

    vi.advanceTimersByTime(74); // 80ms after first noteInput
    gate.noteInput();
    vi.advanceTimersByTime(DEFAULT_IDLE_COOLDOWN_MS - 1);
    expect(run).not.toHaveBeenCalled();

    vi.advanceTimersByTime(1);
    expect(run).toHaveBeenCalledTimes(1);
    gate.dispose();
  });

  it("holds scheduled work during active gestures/animations and runs after settle + cooldown without starvation", () => {
    const gate = new InteractionIdleGate();
    const run = vi.fn();

    gate.beginHold("gesture");
    gate.beginHold("seam");
    gate.scheduleWhenIdle("preload", run, { delayMs: 0 });

    vi.advanceTimersByTime(2000);
    expect(gate.isBusy()).toBe(true);
    expect(run).not.toHaveBeenCalled();

    gate.endHold("gesture");
    vi.advanceTimersByTime(500);
    // Still held by the active seam animation.
    expect(gate.isBusy()).toBe(true);
    expect(run).not.toHaveBeenCalled();

    gate.endHold("seam");
    // Cooldown starts when the last animation/hold finishes.
    vi.advanceTimersByTime(DEFAULT_IDLE_COOLDOWN_MS - 1);
    expect(gate.isBusy()).toBe(true);
    expect(run).not.toHaveBeenCalled();

    vi.advanceTimersByTime(1);
    expect(gate.isIdle()).toBe(true);
    expect(run).toHaveBeenCalledTimes(1);
    gate.dispose();
  });

  it("aggregates external busy probes (e.g. pageMotionIdle === false) and wakes cleanly once settled", () => {
    let pageMotionIdle = false;
    const gate = new InteractionIdleGate();
    gate.setBusyProbe("paginator-motion", () => !pageMotionIdle);

    const run = vi.fn();
    gate.scheduleWhenIdle("preload", run, { delayMs: 120 });

    vi.advanceTimersByTime(500);
    expect(run).not.toHaveBeenCalled();
    expect(gate.isBusy()).toBe(true);

    // Motion settles and notifies the gate: a fresh >= 120ms cooldown runs before firing.
    pageMotionIdle = true;
    gate.syncExternalBusy();
    vi.advanceTimersByTime(DEFAULT_IDLE_COOLDOWN_MS - 1);
    expect(run).not.toHaveBeenCalled();

    vi.advanceTimersByTime(1);
    expect(run).toHaveBeenCalledTimes(1);
    gate.dispose();
  });

  it("enforces a full >= 120ms quiet cooldown even when a pull-only external busy probe flips false 1ms before poll", () => {
    let busy = true;
    const gate = new InteractionIdleGate({ externalBusyPollMs: 120 });
    gate.setBusyProbe("external", () => busy);

    const run = vi.fn();
    gate.scheduleWhenIdle("warmup", run, { delayMs: 120 });

    // t = 239ms: busy ends just 1ms before the t = 240ms poll.
    vi.advanceTimersByTime(239);
    expect(run).not.toHaveBeenCalled();
    busy = false;

    // t = 240ms: poll observes false for the first time and starts a fresh 120ms cooldown.
    vi.advanceTimersByTime(1);
    expect(run).not.toHaveBeenCalled();

    // Still inside the guaranteed >= 120ms quiet window (t = 359ms).
    vi.advanceTimersByTime(DEFAULT_IDLE_COOLDOWN_MS - 1);
    expect(run).not.toHaveBeenCalled();

    // Full quiet window completes at t = 360ms.
    vi.advanceTimersByTime(1);
    expect(run).toHaveBeenCalledTimes(1);
    gate.dispose();
  });

  it("propagates interactionBusy edges to multiple subscribers simultaneously", () => {
    const gate = new InteractionIdleGate();
    const otherListener = vi.fn();
    const stopOther = onInteractionBusyChange(otherListener);
    const stopGate = onInteractionBusyChange((busy) => gate.setHold("activity", busy));
    const run = vi.fn();

    try {
      const release = holdInteractionBusy();
      expect(otherListener).toHaveBeenLastCalledWith(true);
      expect(gate.isBusy()).toBe(true);

      gate.scheduleWhenIdle("preload", run, { delayMs: 0 });
      vi.advanceTimersByTime(500);
      expect(run).not.toHaveBeenCalled();

      release();
      expect(otherListener).toHaveBeenLastCalledWith(false);
      vi.advanceTimersByTime(DEFAULT_IDLE_COOLDOWN_MS - 1);
      expect(run).not.toHaveBeenCalled();
      vi.advanceTimersByTime(1);
      expect(run).toHaveBeenCalledTimes(1);
    } finally {
      stopGate();
      stopOther();
      gate.dispose();
    }
  });

  it("emits immediate yield signals and increments epoch on input or hold start", () => {
    const gate = new InteractionIdleGate();
    const yieldEvents: number[] = [];
    const busyEdges: boolean[] = [];
    gate.subscribeYield(() => yieldEvents.push(gate.epoch));
    gate.subscribeBusy((busy) => busyEdges.push(busy));

    const firstSignal = gate.yieldSignal;
    const startEpoch = gate.epoch;
    expect(firstSignal.aborted).toBe(false);
    expect(gate.shouldYield(startEpoch)).toBe(false);

    gate.noteInput();
    expect(firstSignal.aborted).toBe(true);
    expect(gate.yieldSignal.aborted).toBe(false);
    expect(gate.shouldYield(startEpoch)).toBe(true);
    expect(yieldEvents).toEqual([1]);
    expect(busyEdges).toEqual([true]);

    const secondSignal = gate.yieldSignal;
    gate.beginHold("slide");
    expect(secondSignal.aborted).toBe(true);
    expect(yieldEvents).toEqual([1, 2]);

    gate.endHold("slide");
    const done = vi.fn();
    gate.scheduleWhenIdle("done", done, { delayMs: 0 });
    vi.advanceTimersByTime(DEFAULT_IDLE_COOLDOWN_MS);
    expect(done).toHaveBeenCalledTimes(1);
    expect(busyEdges).toEqual([true, false]);
    gate.dispose();
  });

  it("defers preferIdleCallback tasks if new input arrives before the idle callback fires", () => {
    const idleQueue: Array<() => void> = [];
    const cancelIdle = vi.fn();
    const originalRic = (globalThis as Record<string, unknown>).requestIdleCallback;
    const originalCic = (globalThis as Record<string, unknown>).cancelIdleCallback;
    (globalThis as Record<string, unknown>).requestIdleCallback = (cb: () => void) => {
      idleQueue.push(cb);
      return idleQueue.length;
    };
    (globalThis as Record<string, unknown>).cancelIdleCallback = cancelIdle;

    try {
      const gate = new InteractionIdleGate();
      const run = vi.fn();
      gate.scheduleWhenIdle("full-book-warmup", run, { delayMs: 120, preferIdleCallback: true });

      vi.advanceTimersByTime(120);
      expect(idleQueue).toHaveLength(1);
      expect(run).not.toHaveBeenCalled();

      // Input arrives while waiting in requestIdleCallback -> cancels & postpones.
      gate.noteInput();
      expect(cancelIdle).toHaveBeenCalledTimes(1);
      idleQueue[0](); // stale callback must be ignored
      expect(run).not.toHaveBeenCalled();

      vi.advanceTimersByTime(DEFAULT_IDLE_COOLDOWN_MS);
      expect(idleQueue).toHaveLength(2);
      idleQueue[1]();
      expect(run).toHaveBeenCalledTimes(1);
      gate.dispose();
    } finally {
      (globalThis as Record<string, unknown>).requestIdleCallback = originalRic;
      (globalThis as Record<string, unknown>).cancelIdleCallback = originalCic;
    }
  });

  it("suspends consecutive DomPreparationLane steps when animation starts mid-yield, resuming cleanly once idle", async () => {
    const gate = new InteractionIdleGate();
    const yieldResolvers: Array<() => void> = [];
    const lane = new DomPreparationLane({
      gate,
      yieldTurn: () => new Promise<void>((resolve) => { yieldResolvers.push(resolve); }),
    });

    const executed: string[] = [];
    const controller = new AbortController();
    const context: PreparationContext = { signal: controller.signal, priority: () => 1 };

    // Hold initially so both steps enter the queue together before drain runs step-1.
    gate.beginHold("init");
    const p1 = lane.run(context, () => {
      executed.push("step-1");
      gate.beginHold("turn-anim");
    });
    const p2 = lane.run(context, () => {
      executed.push("step-2");
    });
    gate.endHold("init", { cooldown: false });

    await p1;
    expect(executed).toEqual(["step-1"]);
    expect(yieldResolvers).toHaveLength(1);

    // Even after the inter-step yield resolves, the active turn animation keeps step 2 suspended.
    yieldResolvers.shift()!();
    await Promise.resolve();
    await Promise.resolve();
    expect(executed).toEqual(["step-1"]);

    // Animation ends, cooldown hasn't finished yet -> still suspended.
    gate.endHold("turn-anim");
    vi.advanceTimersByTime(DEFAULT_IDLE_COOLDOWN_MS - 1);
    await Promise.resolve();
    expect(executed).toEqual(["step-1"]);

    // Cooldown completes -> step 2 runs and resolves cleanly.
    vi.advanceTimersByTime(1);
    await p2;
    expect(executed).toEqual(["step-1", "step-2"]);
    gate.dispose();
  });

  it("runs queued DomPreparationLane steps in priority order and aborts cancelled steps immediately", async () => {
    const gate = new InteractionIdleGate();
    gate.beginHold("anim");
    const lane = new DomPreparationLane({
      gate,
      yieldTurn: () => Promise.resolve(),
    });

    const order: string[] = [];
    const cLow = new AbortController();
    const cHigh = new AbortController();
    const cCancel = new AbortController();

    const pLow = lane.run({ signal: cLow.signal, priority: () => 2 }, () => order.push("low"));
    const pCancel = lane.run({ signal: cCancel.signal, priority: () => 1 }, () => order.push("cancelled"));
    const pHigh = lane.run({ signal: cHigh.signal, priority: () => 0 }, () => order.push("high"));

    cCancel.abort();
    await expect(pCancel).rejects.toThrow();

    gate.endHold("anim");
    vi.advanceTimersByTime(DEFAULT_IDLE_COOLDOWN_MS);
    await Promise.all([pLow, pHigh]);
    expect(order).toEqual(["high", "low"]);
    gate.dispose();
  });

  it("ChapterPreloadSchedule never preempts at 16ms and postpones due through InteractionIdleGate", () => {
    const gate = new InteractionIdleGate();
    const schedule = new ChapterPreloadSchedule(gate);
    const run = vi.fn();

    schedule.request(run, 500, true);
    vi.advanceTimersByTime(10);
    gate.noteInput();
    schedule.request(run, 500, true);
    vi.advanceTimersByTime(16);
    expect(run).not.toHaveBeenCalled();

    vi.advanceTimersByTime(NEAR_EDGE_IDLE_DELAY_MS - 16 - 1);
    expect(run).not.toHaveBeenCalled();

    vi.advanceTimersByTime(1);
    expect(run).toHaveBeenCalledTimes(1);
    gate.dispose();
  });

  it("ChapterPreloadSchedule.indices keeps [next, back, next2, back2] stable mid-book without evicting back2 near edge", () => {
    const gate = new InteractionIdleGate();
    const schedule = new ChapterPreloadSchedule(gate);
    const book = {
      spine: Array.from({ length: 10 }, (_, i) => ({ idref: String(i), linear: true })),
    } as unknown as import("../../core/types").Book;
    // Mid-book (back2 exists): approaching chapter edge does NOT swap out chapter 3 for chapter 8.
    expect(schedule.indices(book, 5, false)).toEqual([5, 6, 4, 7, 3]);
    expect(schedule.indices(book, 5, true)).toEqual([5, 6, 4, 7, 3]);
    // Start of book (no back2): keep [0, 1, 2] when not approaching, and expand to 3 when approaching.
    expect(schedule.indices(book, 0, false)).toEqual([0, 1, 2]);
    expect(schedule.indices(book, 0, true)).toEqual([0, 1, 2, 3]);
    // After an isolated ImageSpread boundary (chapters 6 & 7 ineligible): stepping back to 8
    // keeps chapter 11 in the spare window instead of wasting backward slots and evicting it.
    const book12 = {
      spine: Array.from({ length: 13 }, (_, i) => ({ idref: String(i), linear: true })),
    } as unknown as import("../../core/types").Book;
    expect(schedule.indices(book12, 8, false, (i) => i !== 6 && i !== 7)).toEqual([8, 9, 10, 11]);
    // Symmetric when entering chapter 8 while moving backward (direction = -1, approaching = true).
    schedule.direction = -1;
    expect(schedule.indices(book12, 8, true, (i) => i !== 6 && i !== 7)).toEqual([8, 9, 10, 11]);
    gate.dispose();
  });

  it("rejects waitForIdle and aborts yieldSignal on dispose", async () => {
    const gate = new InteractionIdleGate();
    gate.beginHold("gesture");
    const signal = gate.yieldSignal;
    const wait = gate.waitForIdle();

    gate.dispose();
    expect(signal.aborted).toBe(true);
    expect(gate.isBusy()).toBe(true);
    await expect(wait).rejects.toThrow();
  });

  it("emits subscribeBusy true->false edges after noteInput and endHold cooldown with zero scheduled tasks or waiters", () => {
    const gate = new InteractionIdleGate();
    const edges: boolean[] = [];
    const unsubscribe = gate.subscribeBusy((busy) => edges.push(busy));

    // 1) Discrete input without any scheduled tasks or waitForIdle() callers.
    gate.noteInput();
    expect(edges).toEqual([true]);

    vi.advanceTimersByTime(DEFAULT_IDLE_COOLDOWN_MS - 1);
    expect(edges).toEqual([true]);

    vi.advanceTimersByTime(1);
    expect(edges).toEqual([true, false]);

    // 2) Hold begin/end with default cooldown, again with 0 tasks and 0 waiters.
    gate.beginHold("seam");
    expect(edges).toEqual([true, false, true]);

    vi.advanceTimersByTime(500);
    expect(edges).toEqual([true, false, true]);

    gate.endHold("seam");
    vi.advanceTimersByTime(DEFAULT_IDLE_COOLDOWN_MS - 1);
    expect(edges).toEqual([true, false, true]);

    vi.advanceTimersByTime(1);
    expect(edges).toEqual([true, false, true, false]);

    // 3) Subscribing mid-cooldown still observes the idle edge once cooldown completes.
    gate.noteInput();
    vi.advanceTimersByTime(40);
    const lateEdges: boolean[] = [];
    const unsubscribeLate = gate.subscribeBusy((busy) => lateEdges.push(busy));
    vi.advanceTimersByTime(DEFAULT_IDLE_COOLDOWN_MS - 40);
    expect(edges).toEqual([true, false, true, false, true, false]);
    expect(lateEdges).toEqual([false]);

    unsubscribeLate();
    unsubscribe();
    gate.dispose();
  });
});
