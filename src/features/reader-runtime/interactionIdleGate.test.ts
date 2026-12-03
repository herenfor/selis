import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import {
  DEFAULT_IDLE_COOLDOWN_MS,
  DomPreparationLane,
  InteractionIdleGate,
  readCandidatesInSlices,
  type PreparationContext,
} from "./interactionIdleGate";
import {
  ChapterPreloadSchedule,
  NEAR_EDGE_IDLE_DELAY_MS,
} from "../../ui/chapterPreloadSchedule";

describe("InteractionIdleGate", () => {
  beforeEach(() => {
    vi.useFakeTimers();
  });

  afterEach(() => {
    vi.useRealTimers();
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

  it("eventually runs even when an external busy probe flips back silently without syncExternalBusy", () => {
    let busy = true;
    const gate = new InteractionIdleGate({ externalBusyPollMs: 120 });
    gate.setBusyProbe("external", () => busy);

    const run = vi.fn();
    gate.scheduleWhenIdle("warmup", run, { delayMs: 120 });

    vi.advanceTimersByTime(240);
    expect(run).not.toHaveBeenCalled();

    busy = false;
    vi.advanceTimersByTime(120);
    expect(run).toHaveBeenCalledTimes(1);
    gate.dispose();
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

  it("suspends DomPreparationLane and 6ms readCandidatesInSlices while busy, resuming cleanly once idle", async () => {
    const gate = new InteractionIdleGate();
    let fakeNow = 0;
    const yieldResolvers: Array<() => void> = [];
    const lane = new DomPreparationLane({
      gate,
      yieldTurn: () => new Promise<void>((resolve) => { yieldResolvers.push(resolve); }),
    });

    const processed: number[] = [];
    const controller = new AbortController();
    const context: PreparationContext = { signal: controller.signal, priority: () => 2 };

    // Each item simulates 4ms of work; with a 6ms budget, each slice processes 2 items then yields.
    const workPromise = readCandidatesInSlices(
      [1, 2, 3, 4],
      context,
      lane,
      (item) => {
        processed.push(item);
        fakeNow += 4;
        if (item === 2) {
          // User starts a page-turn animation right after slice 1 finishes.
          gate.beginHold("turn-anim");
        }
      },
      { gate, budgetMs: 6, now: () => fakeNow },
    );

    await Promise.resolve();
    await Promise.resolve();
    // Slice 1 processed [1, 2] within the 6ms budget, then yielded before slice 2.
    expect(processed).toEqual([1, 2]);
    expect(yieldResolvers).toHaveLength(1);

    // Even after the yield turn fires, the active turn animation keeps slice 2 suspended.
    yieldResolvers.shift()!();
    await Promise.resolve();
    await Promise.resolve();
    expect(processed).toEqual([1, 2]);

    // Animation ends, cooldown hasn't finished yet -> still suspended.
    gate.endHold("turn-anim");
    vi.advanceTimersByTime(DEFAULT_IDLE_COOLDOWN_MS - 1);
    await Promise.resolve();
    expect(processed).toEqual([1, 2]);

    // Cooldown completes -> slice 2 runs [3, 4] and resolves.
    vi.advanceTimersByTime(1);
    await workPromise;
    expect(processed).toEqual([1, 2, 3, 4]);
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
});
