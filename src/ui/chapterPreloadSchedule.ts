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

  indices(
    book: Book,
    current: number,
    approaching: boolean,
    eligible?: (index: number) => boolean,
  ): number[] {
    const rawStep = (from: number, dir: 1 | -1): number =>
      from < 0 ? -1 : nextLinearIndex(book, from, dir);
    const step = (from: number, dir: 1 | -1): number => {
      const candidate = rawStep(from, dir);
      return candidate >= 0 && (!eligible || eligible(candidate)) ? candidate : -1;
    };
    const direction = approaching ? this.direction : 1;
    const opposite = direction === 1 ? -1 : 1;
    const next = step(current, direction);
    const back = step(current, opposite);
    const next2 = step(next, direction);
    const back2 = step(back, opposite);
    const backBlocked =
      (back < 0 && rawStep(current, opposite) >= 0) ||
      (back >= 0 && back2 < 0 && rawStep(back, opposite) >= 0);
    const nextBlocked =
      (next < 0 && rawStep(current, direction) >= 0) ||
      (next >= 0 && next2 < 0 && rawStep(next, direction) >= 0);
    // Spend unused spare slots on the 3rd chapter in the open direction when
    // approaching the boundary or when an ineligible (ImageSpread) boundary
    // truncated the opposite side of the spare window.
    const next3 = back2 < 0 && (approaching || backBlocked) ? step(next2, direction) : -1;
    const back3 = next2 < 0 && (approaching || nextBlocked) ? step(back2, opposite) : -1;
    const neighbors = [
      next,
      back,
      next2,
      back2 >= 0 ? back2 : next3,
      ...(next2 < 0 && back3 >= 0 ? [back3] : []),
    ];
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
