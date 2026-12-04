import { nextLinearIndex } from "../core/book";
import type { Book } from "../core/types";
import {
  DEFAULT_IDLE_COOLDOWN_MS,
  InteractionIdleGate,
} from "../features/reader-runtime/interactionIdleGate";
import type { ChapterState } from "../render/paginator";

const EDGE_LOOKAHEAD_PAGES = 2;
/**
 * Near-edge preloading still runs promptly once the user and page-turn
 * animations settle, but NEVER preempts an active turn at 16ms: it always
 * yields through InteractionIdleGate and respects the >= 120ms quiet cooldown.
 */
export const NEAR_EDGE_IDLE_DELAY_MS = DEFAULT_IDLE_COOLDOWN_MS;
export const ADJACENT_PRELOAD_TASK_KEY = "adjacent-preload";

/** Near-edge read-ahead uses the existing five live frames, gated by InteractionIdleGate. */
export class ChapterPreloadSchedule {
  direction: 1 | -1 = 1;
  private readonly gate: InteractionIdleGate;
  private readonly taskKey: string;

  constructor(gate: InteractionIdleGate, taskKey = ADJACENT_PRELOAD_TASK_KEY) {
    this.gate = gate;
    this.taskKey = taskKey;
  }

  nearBoundary(state: ChapterState | undefined): boolean {
    if (state?.status !== "ready" || state.mode === "scroll") return false;
    const remaining = this.direction === 1 ? state.pageCount - 1 - state.currentPage : state.currentPage;
    return remaining <= EDGE_LOOKAHEAD_PAGES;
  }

  indices(book: Book, current: number, approaching: boolean): number[] {
    const direction = approaching ? this.direction : 1;
    const opposite = direction === 1 ? -1 : 1;
    const next = nextLinearIndex(book, current, direction);
    const back = nextLinearIndex(book, current, opposite);
    const next2 = next < 0 ? -1 : nextLinearIndex(book, next, direction);
    const back2 = back < 0 ? -1 : nextLinearIndex(book, back, opposite);
    // Only spend the 4th spare slot on next3 when back2 does not exist (e.g. start of book);
    // otherwise keep [next, back, next2, back2] stable so approaching a chapter edge never
    // evicts a live cache slot and triggers a surprise iframe load right before turning.
    const next3 = approaching && back2 < 0 && next2 >= 0 ? nextLinearIndex(book, next2, direction) : -1;
    const neighbors = [next, back, next2, back2 >= 0 ? back2 : next3];
    return [current, ...neighbors.filter((index) => index >= 0)];
  }

  /**
   * Schedules adjacent chapter preloading inside the gate's idle window.
   * Every call refreshes `due` through InteractionIdleGate so new inputs or
   * animations always postpone background work until settled + cooldown.
   */
  request(run: () => void, idleDelay: number, approaching: boolean): void {
    const delayMs = approaching ? Math.min(idleDelay, NEAR_EDGE_IDLE_DELAY_MS) : idleDelay;
    this.gate.scheduleWhenIdle(this.taskKey, run, { delayMs });
  }

  hasPending(): boolean {
    return this.gate.hasScheduled(this.taskKey);
  }

  cancel(): void {
    this.gate.cancel(this.taskKey);
  }
}
