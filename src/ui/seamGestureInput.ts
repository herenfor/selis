import { pageAxisSign, type PageProgression } from "../render/pagedDirection";
import { releaseVelocity } from "./pagedSlide";
import type { ChapterSeam, SeamInputPort, SeamTurnResult } from "./chapterSeam";
import type { TurnIntentBuffer } from "./turnIntent";

interface Options {
  live(): ({ seam: ChapterSeam; landed: boolean } &
    ({ pending: 1 | -1 | null } | { intent: TurnIntentBuffer })) | null;
  progression(): PageProgression;
  previewCurrent(dx: number | null, velocityPxPerMs?: number): void;
  turnCurrent(direction: 1 | -1): void;
  pending(direction: 1 | -1 | null): void;
}

/** Shared input ownership while two prepared readers move as one screen.
 * The stationary input surface outlives the moving leaves. A gesture that
 * straddles promotion continues on the new reader, without a timed lock.
 */
export class SeamGestureInput implements SeamInputPort {
  private inputId = 0;
  private drag: { seam: ChapterSeam; ticket: number; samples: Array<{ t: number; x: number }> } | null = null;
  private releaseVelocityPxPerMs: number | null = null;
  private carriedPreview: number | null = null;
  private forwarding = false;

  constructor(private readonly options: Options) {}

  preview(dx: number | null, velocityPxPerMs?: number): void {
    const live = this.options.live();
    if (this.forwarding && !live) return;
    if (!live) {
      this.drag = null;
      this.releaseVelocityPxPerMs = null;
      this.carriedPreview = null;
      if (dx !== null) this.options.pending(null);
      this.forward(dx, velocityPxPerMs);
      return;
    }
    if (live.landed) {
      this.carriedPreview = dx;
      return;
    }
    if (dx === null) {
      const drag = this.drag;
      if (!drag) this.carriedPreview = null;
      const logicalVelocity = velocityPxPerMs !== undefined && Number.isFinite(velocityPxPerMs)
        ? -velocityPxPerMs * pageAxisSign(this.options.progression())
        : null;
      this.releaseVelocityPxPerMs = logicalVelocity;
      // touchend clears preview before synchronously committing its turn.
      // Only an unclaimed (cancelled/short) drag springs back here.
      if (drag) queueMicrotask(() => {
        if (this.drag !== drag || this.options.live()?.seam !== drag.seam) return;
        this.drag = null;
        const speed = this.releaseVelocityPxPerMs ?? releaseVelocity(drag.samples, performance.now());
        this.releaseVelocityPxPerMs = null;
        drag.seam.release(drag.ticket, 0, speed);
      });
      return;
    }
    this.releaseVelocityPxPerMs = null;
    if (this.drag?.seam !== live.seam) this.drag = null;
    const logicalDx = dx * pageAxisSign(this.options.progression());
    if (!this.drag) {
      const dir: 1 | -1 = logicalDx < 0 ? 1 : -1;
      if (live.seam.expediteIfSettlingToward?.(dir)) {
        this.carriedPreview = dx;
        return;
      }
      this.carriedPreview = null;
      this.options.pending(null);
      const ticket = live.seam.beginDrag(dir);
      if (ticket === null) return;
      this.drag = { seam: live.seam, ticket, samples: [] };
    }
    const drag = this.drag;
    drag.seam.drag(drag.ticket, logicalDx);
    drag.samples.push({ t: performance.now(), x: -logicalDx });
    if (drag.samples.length > 8) drag.samples.shift();
  }

  turn(direction: 1 | -1): SeamTurnResult {
    const live = this.options.live();
    if (!live) {
      this.options.pending(null);
      this.options.turnCurrent(direction);
      return "moving";
    }
    // A→B→C then back requests B: when C could only be reserved, the opposite
    // command withdraws that reservation instead of reversing the motion.
    const pending = "intent" in live ? live.intent.pendingDirection : live.pending;
    if (pending === -direction) {
      this.options.pending(null);
      this.carriedPreview = null;
      return "moving";
    }
    if (live.landed) {
      this.options.pending(direction);
      this.carriedPreview = null;
      return "moving";
    }
    const drag = this.drag;
    this.drag = null;
    this.carriedPreview = null;
    if (drag?.seam === live.seam) {
      const speed = this.releaseVelocityPxPerMs ?? releaseVelocity(drag.samples, performance.now());
      this.releaseVelocityPxPerMs = null;
      const shouldReserveOverflow =
        direction === live.seam.direction && live.seam.releaseWouldOverflow(drag.ticket, direction);
      this.options.pending(shouldReserveOverflow ? direction : null);
      live.seam.release(drag.ticket, direction, speed);
      return "moving";
    }
    this.releaseVelocityPxPerMs = null;
    const result = live.seam.turn(++this.inputId, direction);
    this.options.pending(result === "beyond" ? direction : null);
    // Beyond is accepted as one intent for the promoted reader, not a reason
    // for a leaf to fall back to the old chapter-transition path.
    return result === "beyond" ? "moving" : result;
  }

  promoted(): void {
    this.drag = null;
    const dx = this.carriedPreview;
    this.carriedPreview = null;
    if (dx !== null) this.forward(dx);
  }

  cancel(): void {
    this.drag = null;
    this.releaseVelocityPxPerMs = null;
    this.carriedPreview = null;
  }

  private forward(dx: number | null, velocityPxPerMs?: number): void {
    this.forwarding = true;
    try {
      if (velocityPxPerMs !== undefined) this.options.previewCurrent(dx, velocityPxPerMs);
      else this.options.previewCurrent(dx);
    }
    finally { this.forwarding = false; }
  }
}
