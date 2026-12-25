import type { Book } from "../core/types";
import type { InteractionIdleGate } from "../features/reader-runtime/interactionIdleGate";
import type { TurnDirection } from "./readerFramePresentation";
import type { ReaderFrameStage } from "./readerFrameStage";

interface ChapterTurnHost {
  readonly container: HTMLElement | null;
  readonly stage: ReaderFrameStage | null;
  readonly axis: TurnDirection;
  readonly gate: InteractionIdleGate;
  readonly holdKey: string;
  ribbons(moving: boolean): void;
}

interface ChapterEntry {
  direction: TurnDirection;
  spineIndex: number;
  book: Book;
  explicitEpoch: number;
  navigation: number | null;
}

export function resetSwipeStyles(main: HTMLElement): void {
  main.classList.remove("reader-swipe-dragging");
  main.style.removeProperty("--reader-swipe-offset");
  main.style.removeProperty("--reader-swipe-opacity");
  delete main.dataset.swipeDirection;
  delete main.dataset.swipeReady;
  delete main.dataset.swipeFollow;
}

function resetExitStyles(main: HTMLElement): void {
  main.style.removeProperty("--reader-turn-exit-from");
  main.style.removeProperty("--reader-turn-exit-to");
  main.style.removeProperty("--reader-turn-exit-duration");
  delete main.dataset.turnExitFromSwipe;
}

/** Owns cold chapter phases, not page motion. An entry is consumed exactly once,
 * by the display-ready destination (or its nonempty successor). */
export class ChapterTurn {
  private entry: ChapterEntry | null = null;
  private timer: ReturnType<typeof setTimeout> | null = null;

  constructor(private readonly host: ChapterTurnHost) {}

  get busy(): boolean { return this.timer !== null || this.entry !== null; }

  begin(entry: Omit<ChapterEntry, "navigation">, swipe: { offsetPx: number; velocityPxPerMs: number } | null,
    sharedEdge: boolean): void {
    const main = this.host.container;
    if (!main) return;
    if (this.busy) this.clear();
    this.entry = { ...entry, navigation: null };
    resetExitStyles(main);
    // The outgoing leaf is part of the incoming spread. Keep it in place
    // until the other document is ready; reveal the pair in one phase.
    if (sharedEdge) {
      if (swipe) resetSwipeStyles(main);
      return;
    }
    if (swipe) {
      const sign = -entry.direction * this.host.axis;
      const start = swipe.offsetPx * sign > 0 ? swipe.offsetPx : 0;
      const end = sign * Math.max(Math.round((main.clientWidth || 390) * 0.16), 96, Math.abs(start) + 64);
      const speed = swipe.velocityPxPerMs * sign;
      const duration = speed > 0.05 ? Math.max(90, Math.min(180, Math.round(Math.abs(end - start) / (speed * 0.65)))) : 150;
      main.style.setProperty("--reader-turn-exit-from", `${start}px`);
      main.style.setProperty("--reader-turn-exit-to", `${end}px`);
      main.style.setProperty("--reader-turn-exit-duration", `${duration}ms`);
      main.dataset.turnExitFromSwipe = "true";
      resetSwipeStyles(main);
    }
    this.phase("exit", entry.direction, 1500);
  }

  bind(book: Book, spineIndex: number, explicitEpoch: number, navigation: number): void {
    const entry = this.entry;
    if (entry && entry.navigation === null && entry.book === book && entry.spineIndex === spineIndex &&
        entry.explicitEpoch === explicitEpoch) entry.navigation = navigation;
    else this.clear();
  }

  redirect(navigation: number, spineIndex: number): void {
    if (this.entry?.navigation === navigation) this.entry = { ...this.entry, spineIndex, navigation: null };
  }

  reveal(navigation: number, spineIndex: number | null): void {
    const entry = this.entry;
    if (!entry || entry.navigation !== navigation || entry.spineIndex !== spineIndex) return;
    this.entry = null;
    this.phase("enter", entry.direction, 280);
  }

  interruptEntry(): void {
    if (this.host.stage?.currentPhase.kind === "enter") this.clear();
  }

  private phase(kind: "exit" | "enter", direction: TurnDirection, duration: number): void {
    if (this.timer !== null) clearTimeout(this.timer);
    if (kind === "enter" && this.host.container) resetExitStyles(this.host.container);
    this.host.stage?.setTurnPhase({ kind, direction: direction === this.host.axis ? 1 : -1 });
    this.host.gate.beginHold(this.host.holdKey);
    this.host.ribbons(true);
    this.timer = setTimeout(() => this.clear(), duration);
  }

  clear(dispose = false): void {
    this.entry = null;
    if (this.timer !== null) clearTimeout(this.timer);
    this.timer = null;
    if (this.host.container) resetExitStyles(this.host.container);
    this.host.stage?.setTurnPhase({ kind: "idle" });
    this.host.gate.endHold(this.host.holdKey, { cooldown: !dispose });
    if (!dispose) this.host.ribbons(false);
  }
}
