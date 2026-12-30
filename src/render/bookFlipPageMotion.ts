import { holdInteractionBusy } from "../platform/cloudSyncActivity";
import { createFullBleedFlipSurface, FlipViewportCapture } from "./bookFlipFullBleed";
import {
  createFlipSurface,
  flipDragVisualProgress,
  flipFrames,
  invertFlipDragProgress,
  resolveFlipPlan,
  type FlipSurface,
} from "./bookFlipSurface";
import { expediteChapterHandoff } from "./chapterHandoffMotion";
import { readSnapPosition } from "./nativeSnapPosition";
import type { InterruptResult, MotionSample, SettlePlan } from "./pageMotion";
import type { PageOverlayOptions } from "./pageOverlay";
import type { MotionCompanion, PageMotionSurfaceDriver } from "./transformPageMotion";

export interface BookFlipPageMotionOptions extends PageOverlayOptions {
  readonly columnsPerScreen: number;
  readonly iframe?: HTMLIFrameElement;
  readonly layoutKey?: () => string;
  readonly sourceId?: () => number;
  readonly paintRevision?: () => number;
  readonly snapshotBlocked?: boolean;
  readonly hasPhotoBackground?: boolean;
}

interface Turn {
  surface: FlipSurface;
  fullBleed: boolean;
  origin: number;
  target: number;
  /** Held visual progress in [0, 1] (0 = flat at origin, 1 = flat at target). */
  heldVisual: number;
}

function progress(turn: Turn, position: number) {
  return Math.min(1, Math.max(0, (position - turn.origin) / (turn.target - turn.origin)));
}

/** Reuse the same faces until settlement. The live viewer is always the
 * underlying sheet, not necessarily the destination of this turn. */
export class BookFlipPageMotion implements PageMotionSurfaceDriver {
  readonly windowScroll = null;
  private readonly capture?: FlipViewportCapture;
  private hasPhotoBackground: boolean;
  private turn: Turn | null = null;
  private running: Animation[] = [];
  private releaseBusy: (() => void) | null = null;
  private disposed = false;
  private expedited = false;
  private dragged = false;

  private setRunning(next: Animation[]): void {
    this.running = next;
    if (next.length > 0 && !this.releaseBusy) this.releaseBusy = holdInteractionBusy();
    else if (next.length === 0 && this.releaseBusy) {
      const release = this.releaseBusy;
      this.releaseBusy = null;
      release();
    }
  }

  constructor(private readonly options: BookFlipPageMotionOptions) {
    this.hasPhotoBackground = Boolean(options.hasPhotoBackground);
    if (options.iframe) {
      this.capture = new FlipViewportCapture({
        iframe: options.iframe,
        viewer: options.viewer,
        offsets: options.offsets,
        progression: options.progression,
        read: options.read,
        layoutKey: options.layoutKey,
        sourceId: options.sourceId,
        paintRevision: options.paintRevision,
        snapshotBlocked: options.snapshotBlocked,
        hasPhotoBackground: this.hasPhotoBackground,
        spread: options.columnsPerScreen >= 2,
      });
    }
  }

  static supported(viewer: HTMLElement | null | undefined): boolean {
    return typeof viewer?.animate === "function";
  }

  get active(): boolean { return this.turn !== null; }

  invalidateSnapshot(): void { this.capture?.invalidate(); }
  setSnapshotBlocked(blocked: boolean): void { this.capture?.setBlocked(blocked); }
  setHasPhotoBackground(active: boolean): void {
    this.hasPhotoBackground = Boolean(active);
    this.capture?.setHasPhotoBackground(this.hasPhotoBackground);
  }
  setMotionContact(active: boolean): void { this.capture?.setContact(active); }

  read(): MotionSample {
    const turn = this.turn;
    if (!turn) return { position: this.options.read() };
    const visualP = this.running.length
      ? turn.surface.read(turn.heldVisual)
      : turn.heldVisual;
    const linearP = invertFlipDragProgress(visualP, this.options.columnsPerScreen >= 2);
    return { position: turn.origin + linearP * (turn.target - turn.origin) };
  }

  interrupt(): InterruptResult {
    const turn = this.turn;
    if (!turn) {
      this.cancel();
      this.expedited = false;
      return { kind: "held", sample: { position: this.options.read() } };
    }
    const visualP = this.running.length
      ? turn.surface.read(turn.heldVisual)
      : turn.heldVisual;
    this.holdVisual(turn, visualP);
    this.cancel();
    this.expedited = false;
    const linearP = invertFlipDragProgress(visualP, this.options.columnsPerScreen >= 2);
    return {
      kind: "held",
      sample: { position: turn.origin + linearP * (turn.target - turn.origin) },
    };
  }

  private cancel(): void {
    const previous = this.running;
    this.setRunning([]);
    for (const animation of previous) animation.cancel();
  }

  private holdVisual(turn: Turn, visualP: number): void {
    const clamped = Math.min(1, Math.max(0, visualP));
    turn.heldVisual = clamped;
    turn.surface.paint(clamped);
  }

  private hold(turn: Turn, position: number): void {
    const linearP = progress(turn, position);
    const visualP = flipDragVisualProgress(linearP, this.options.columnsPerScreen >= 2);
    this.holdVisual(turn, visualP);
  }

  private begin(current: number, destination: number): Turn | null {
    // prepareMotion writes the browser's (possibly rounded) scroll offset back to itself.
    if (current === destination) return null;
    const { offsets, columnsPerScreen } = this.options;
    const index = readSnapPosition(offsets, current)?.page ?? 0;
    const origin = offsets[index];
    const target = offsets[index + Math.sign(destination - origin)];
    if (target == null || target === origin) return null;
    this.capture?.pause();
    const spread = columnsPerScreen >= 2;
    let surface = this.turn?.surface ?? null;
    let isFullBleed = this.turn?.fullBleed ?? false;
    let triedFullBleed = false;
    if (surface) {
      if (isFullBleed) {
        triedFullBleed = true;
        try {
          surface.align(origin, target);
        } catch {
          surface.remove();
          surface = null;
          isFullBleed = false;
        }
      } else {
        surface.align(origin, target);
      }
    }
    if (!surface && !triedFullBleed) {
      const fullBleed = createFullBleedFlipSurface(
        { ...this.options, hasPhotoBackground: this.hasPhotoBackground },
        spread,
      );
      if (fullBleed) {
        try {
          fullBleed.align(origin, target);
          surface = fullBleed;
          isFullBleed = true;
        } catch {
          fullBleed.remove();
          surface = null;
        }
      }
    }
    if (!surface) {
      surface = createFlipSurface(this.options, spread);
      surface.align(origin, target);
    }
    const turn = this.turn = { surface, fullBleed: isFullBleed, origin, target, heldVisual: 0 };
    this.holdVisual(turn, 0);
    return turn;
  }

  /** Which flat seam must be reached before changing faces? */
  private crossing(turn: Turn, position: number): number | null {
    const dir = Math.sign(turn.target - turn.origin);
    if ((position - turn.origin) * dir < 0) return turn.origin;
    if ((position - turn.target) * dir > 0) return turn.target;
    return null;
  }

  write(position: number): void {
    if (this.disposed) return;
    if (this.running.length) this.interrupt();
    try {
      let turn = this.turn ?? this.begin(this.options.read(), position);
      if (!turn) return;
      this.dragged = true;
      let seam = this.crossing(turn, position);
      while (seam !== null) {
        const next = this.begin(seam, position);
        if (!next) break;
        turn = next;
        seam = this.crossing(turn, position);
      }
      this.hold(turn, position);
    } catch (error) { this.fail(error); }
  }

  animateTo(position: number, plan: SettlePlan, done: () => void): void {
    if (this.disposed) return;
    if (this.running.length) this.interrupt();
    if (plan.durationMs <= 0) {
      this.settleTo(position);
      done();
      return;
    }
    try {
      const turn = this.turn ?? this.begin(this.options.read(), position);
      if (!turn) {
        this.settleTo(position);
        done();
        return;
      }
      this.advance(turn, position, plan, done);
    } catch (error) { this.fail(error); }
  }

  private advance(turn: Turn, destination: number, plan: SettlePlan, done: () => void): void {
    const seam = this.crossing(turn, destination);
    const end = seam ?? destination;
    const endVisual = progress(turn, end);
    const span = Math.max(1, Math.abs(turn.target - turn.origin));
    const heldPos = turn.origin + turn.heldVisual * (turn.target - turn.origin);
    const distance = Math.abs(end - heldPos);
    const durationMs = seam === null ? plan.durationMs : plan.durationMs * distance / Math.abs(destination - heldPos);
    const landed = () => {
      // Change both scroll offsets only at a flat frame. Never swap at 90 degrees.
      const next = seam !== null && this.begin(seam, destination);
      if (next) {
        this.advance(next, destination, { ...plan, durationMs: plan.durationMs - durationMs, delayMs: 0 }, done);
      } else {
        this.settleTo(end);
        done();
      }
    };
    if (distance < 0.5) return landed();
    const flipPlan = resolveFlipPlan(
      { ...plan, durationMs },
      {
        tapFromRest: !this.dragged && seam === null && turn.heldVisual * span <= 0.5,
        spread: this.options.columnsPerScreen >= 2,
        leafFraction: Math.abs(endVisual - turn.heldVisual),
      },
    );
    const { samples, timing } = flipFrames(turn.heldVisual, endVisual, flipPlan);
    const animations: Animation[] = [];
    this.setRunning(animations);
    for (const track of turn.surface.tracks) {
      const frames = samples.map(({ position, offset }) => ({
        offset, [track.property]: track.value(position),
      }));
      const animation = track.node.animate(frames, timing);
      animations.push(animation);
      // Also handle cancellation if creation of a subsequent lighting track throws.
      void animation.finished.catch(() => {});
    }
    this.setRunning(animations);
    const now = animations[0].timeline?.currentTime;
    if (typeof now === "number" && Number.isFinite(now)) {
      for (const animation of animations) animation.startTime = now;
    }
    if (this.expedited) this.expediteLanding();
    void Promise.all(animations.map(a => a.finished)).then(() => {
      if (this.running !== animations) return;
      this.holdVisual(turn, endVisual);
      this.cancel();
      try { landed(); } catch (error) { this.fail(error); }
    }, error => {
      if (this.running === animations) this.fail(error);
    });
  }

  private fail(error: unknown): void {
    if (this.turn) this.settleTo(this.turn.origin);
    this.options.onFault(error);
  }

  expediteLanding(): void {
    if (!this.running.length) return;
    this.expedited = true;
    expediteChapterHandoff(this.running);
  }

  setCompanions(_companions: readonly MotionCompanion[]): void { /* slide windows only */ }
  holdSettledAt(position: number): void { this.settleTo(position); }

  settleTo(position: number): void {
    if (this.disposed) return;
    this.cancel();
    this.expedited = false;
    this.dragged = false;
    this.turn?.surface.remove();
    this.turn = null;
    this.options.writeRest(position);
    this.capture?.settled();
  }

  dispose(): void {
    if (this.turn) this.settleTo(this.turn.origin);
    this.capture?.dispose();
    this.setRunning([]);
    this.dragged = false;
    this.disposed = true;
  }
}
