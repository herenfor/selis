import { holdInteractionBusy } from "../platform/cloudSyncActivity";
import { BookFlipPageMotion, type BookFlipPageMotionOptions } from "./bookFlipPageMotion";
import { CoverPageMotion } from "./coverPageMotion";
import { curlGeometry, unit } from "./curl/curlGeometry";
import { readSnapPosition } from "./nativeSnapPosition";
import { bookTurn } from "./pageOverlay";
import { settleProgress, type InterruptResult, type MotionSample, type SettlePlan } from "./pageMotion";
import { ReaderViewportSnapshot, type SnapshotOptions, type WarmSheet } from "./readerViewportSnapshot";
import type { MotionCompanion, PageMotionSurfaceDriver } from "./transformPageMotion";

export type CurlPageMotionOptions = BookFlipPageMotionOptions & SnapshotOptions;

interface Turn extends WarmSheet {
  origin: number;
  target: number;
  held: number;
  forward: boolean;
  bookRtl: boolean;
}

interface CurlRun {
  frame: number;
  destination: number;
  plan: SettlePlan;
  deadline: number;
  done: () => void;
  expedite: boolean;
}

/** The earlier page is the moving sheet; the later page stays flat underneath. */
export class CurlPageMotion implements PageMotionSurfaceDriver {
  readonly windowScroll = null;
  private fallback: BookFlipPageMotion | CoverPageMotion;
  private readonly snapshot?: ReaderViewportSnapshot;
  private photoBackground: boolean;
  private turn?: Turn;
  private pointer?: { anchor: number; current: number };
  private run?: CurlRun;
  private releaseBusy: (() => void) | null = null;
  private disposed = false;

  constructor(private readonly options: CurlPageMotionOptions) {
    this.photoBackground = Boolean(options.hasPhotoBackground);
    this.fallback = new BookFlipPageMotion(options);
    if (options.columnsPerScreen === 1) {
      this.snapshot = new ReaderViewportSnapshot(options, () => this.transfer());
    }
  }

  private setRun(next: CurlRun | undefined): void {
    this.run = next;
    if (next && !this.releaseBusy) this.releaseBusy = holdInteractionBusy();
    else if (!next && this.releaseBusy) {
      const release = this.releaseBusy;
      this.releaseBusy = null;
      release();
    }
  }

  private prepareFallback(): void {
    if (!this.snapshot || this.fallback.active) return;
    this.snapshot.pause();
    const { viewer } = this.options;
    const Driver = BookFlipPageMotion.supported(viewer) && !this.photoBackground
      ? BookFlipPageMotion : CoverPageMotion;
    if (!(this.fallback instanceof Driver)) {
      this.fallback.dispose();
      this.fallback = new Driver(this.options);
    }
  }

  get active(): boolean { return !!this.turn || this.fallback.active; }
  read(): MotionSample { return this.turn ? { position: this.turn.held } : this.fallback.read(); }
  invalidateSnapshot(): void { this.snapshot?.invalidate(); }
  setSnapshotBlocked(blocked: boolean): void { this.snapshot?.setBlocked(blocked); }
  setHasPhotoBackground(active: boolean): void {
    this.photoBackground = Boolean(active);
    this.snapshot?.setHasPhotoBackground(this.photoBackground);
  }
  setMotionContact(active: boolean): void {
    if (active || !this.active) this.pointer = undefined;
    this.snapshot?.setContact(active);
  }
  setPointerHint(anchor: number, current: number): void {
    if (Number.isFinite(anchor) && Number.isFinite(current)) {
      this.pointer = { anchor: unit(anchor), current: unit(current) };
    }
  }

  interrupt(): InterruptResult {
    if (!this.turn) return this.fallback.interrupt();
    if (this.run) cancelAnimationFrame(this.run.frame);
    this.setRun(undefined);
    return { kind: "held", sample: this.read() };
  }

  private alignCanvas(canvas: HTMLCanvasElement, iframe: HTMLIFrameElement): void {
    const { style } = canvas;
    if (iframe.offsetWidth > 0 && iframe.offsetHeight > 0) {
      style.inset = "auto";
      style.left = `${iframe.offsetLeft}px`;
      style.top = `${iframe.offsetTop}px`;
      style.width = `${iframe.offsetWidth}px`;
      style.height = `${iframe.offsetHeight}px`;
    } else {
      style.inset = "0";
      style.width = "100%";
      style.height = "100%";
    }
  }

  private begin(destination: number): Turn | undefined {
    if (this.turn || this.fallback.active || !this.snapshot) return this.turn;
    const { offsets, iframe } = this.options;
    const current = this.options.read();
    const index = readSnapPosition(offsets, current)?.page ?? 0;
    const origin = offsets[index];
    const target = offsets[index + Math.sign(destination - origin)];
    if (target == null || target === origin || current === destination ||
        !iframe.parentElement || Math.abs(current - origin) > 1) return;
    const { forward, bookRtl } = bookTurn(origin, target, this.options.progression);
    const sheet = this.snapshot.take(forward ? origin : target);
    if (!sheet) return;
    const turn = this.turn = { ...sheet, origin, target, held: origin, forward, bookRtl };
    this.alignCanvas(turn.canvas, iframe);
    iframe.parentElement.appendChild(turn.canvas);
    if (forward) this.options.preview(target);
    return turn;
  }

  private paint(turn: Turn, position: number): void {
    const span = turn.target - turn.origin;
    const p = unit((position - turn.origin) / span);
    const anchor = this.pointer?.anchor ?? 0.96;
    const dy = this.pointer ? (this.pointer.current - anchor) * turn.aspect : 0;
    const curlP = turn.forward ? p : 1 - p;
    turn.held = turn.origin + p * span;
    try {
      turn.renderer.render(curlGeometry(curlP, anchor, dy, turn.aspect, turn.bookRtl, turn.backColor));
    } catch { this.transfer(); }
  }

  private detach(): void {
    this.turn?.canvas.remove();
    this.turn = undefined;
  }

  private clear(): void {
    this.detach();
    this.pointer = undefined;
    this.snapshot?.settled();
  }

  /** A lost context can arrive between any two drag or settlement frames. */
  private transfer(): void {
    const turn = this.turn;
    if (!turn) return;
    const run = this.run;
    this.interrupt();
    this.detach();
    if (turn.forward) this.options.preview(turn.origin);
    this.prepareFallback();
    this.fallback.write(turn.held);
    if (run) {
      const durationMs = run.expedite ? 0 : Math.max(0, run.deadline - performance.now());
      this.animateFallback(run.destination, { ...run.plan, delayMs: 0, durationMs }, run.done);
    }
  }

  write(position: number): void {
    if (this.disposed) return;
    if (this.run) this.interrupt();
    // prepareMotion primes at the current (possibly fractional) offset.
    if (!this.active && position === this.options.read()) return;
    const turn = this.begin(position);
    if (!turn) {
      this.prepareFallback();
      this.fallback.write(position);
      if (!this.fallback.active) this.snapshot?.settled();
      return;
    }
    const p = (position - turn.origin) / (turn.target - turn.origin);
    if (p < 0 || p > 1) {
      // A different leaf starts at this flat seam. Rebind its own texture,
      // or start the hardcover fallback there if it has never been seen.
      const seam = p < 0 ? turn.origin : turn.target;
      this.detach();
      this.options.preview(seam);
      return this.write(position);
    }
    this.paint(turn, position);
  }

  private animateFallback(position: number, plan: SettlePlan, done: () => void): void {
    this.prepareFallback();
    this.fallback.animateTo(position, plan, () => { this.clear(); done(); });
  }

  animateTo(destination: number, plan: SettlePlan, done: () => void): void {
    if (this.disposed) return;
    if (this.run) this.interrupt();
    if (plan.durationMs <= 0) {
      this.settleTo(destination);
      return done();
    }
    const turn = this.begin(destination);
    if (!turn) return this.animateFallback(destination, plan, done);
    const start = turn.held;
    const end = turn.origin + (turn.target - turn.origin) * unit((destination - turn.origin) / (turn.target - turn.origin));
    const duration = plan.durationMs * Math.abs(end - start) / Math.max(0.001, Math.abs(destination - start));
    if (duration <= 0) {
      if (Math.abs(end - destination) > 0.5) {
        this.detach();
        this.options.writeRest(end);
        return this.animateTo(destination, { ...plan, delayMs: 0 }, done);
      }
      this.settleTo(destination);
      return done();
    }
    const since = performance.now() + (plan.delayMs ?? 0);
    const run: CurlRun = { frame: 0, destination, plan, deadline: since + plan.durationMs, done, expedite: false };
    this.setRun(run);
    // Mount, preview and paint in the same task. A failed first draw must also
    // transfer ownership of this settlement's callback to the fallback.
    this.paint(turn, start);
    if (this.run !== run) return;
    const tick = (now: number) => {
      if (this.run !== run) return;
      if (run.expedite || now - since >= duration) {
        this.setRun(undefined);
        // A rapid second input can request a page beyond this texture.
        if (!run.expedite && Math.abs(end - destination) > 0.5) {
          this.detach();
          this.options.writeRest(end);
          this.animateTo(destination, { ...plan, delayMs: 0, durationMs: plan.durationMs - duration }, done);
        } else {
          this.settleTo(destination);
          done();
        }
        return;
      }
      this.paint(turn, start + (end - start) * settleProgress(plan, (now - since) / duration));
      if (this.run === run) run.frame = requestAnimationFrame(tick);
    };
    run.frame = requestAnimationFrame(tick);
  }

  expediteLanding(): void {
    if (this.run) this.run.expedite = true;
    else this.fallback.expediteLanding();
  }
  setCompanions(_companions: readonly MotionCompanion[]): void { /* slide windows only */ }
  holdSettledAt(position: number): void { this.settleTo(position); }
  settleTo(position: number): void {
    if (this.disposed) return;
    if (this.run) this.interrupt();
    this.fallback.settleTo(position);
    this.clear();
  }
  dispose(): void {
    if (this.disposed) return;
    if (this.turn) this.settleTo(this.turn.origin);
    this.setRun(undefined);
    this.disposed = true;
    this.snapshot?.dispose();
    this.fallback.dispose();
  }
}
