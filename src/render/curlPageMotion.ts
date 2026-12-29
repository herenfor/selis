import { BookFlipPageMotion, type BookFlipPageMotionOptions } from "./bookFlipPageMotion";
import { CoverPageMotion } from "./coverPageMotion";
import { curlGeometry, unit } from "./curlPoc/curlGeometry";
import { readSnapPosition } from "./nativeSnapPosition";
import { pageAxisSign } from "./pagedDirection";
import { settleProgress, type InterruptResult, type MotionSample, type SettlePlan } from "./pageMotion";
import { ReaderViewportSnapshot, type SnapshotOptions, type WarmSheet } from "./readerViewportSnapshot";
import type { MotionCompanion, PageMotionSurfaceDriver } from "./transformPageMotion";

export type CurlPageMotionOptions = BookFlipPageMotionOptions & SnapshotOptions;

interface Turn extends WarmSheet {
  origin: number;
  target: number;
  held: number;
}

/** The session owns page commits. A texture only covers the outgoing leaf;
 * the live viewer underneath is always previewing the incoming page. */
export class CurlPageMotion implements PageMotionSurfaceDriver {
  readonly windowScroll = null;
  private readonly fallback: BookFlipPageMotion | CoverPageMotion;
  private readonly snapshot?: ReaderViewportSnapshot;
  private turn?: Turn;
  private pointer?: { anchor: number; current: number };
  private run?: { frame: number; destination: number; plan: SettlePlan; deadline: number; done: () => void; expedite: boolean };
  private disposed = false;

  constructor(private readonly options: CurlPageMotionOptions) {
    if (options.columnsPerScreen === 1) {
      this.fallback = new CoverPageMotion(options);
      this.snapshot = new ReaderViewportSnapshot(options, () => this.transfer());
    } else {
      this.fallback = new BookFlipPageMotion(options);
    }
  }

  get active(): boolean { return !!this.turn || this.fallback.active; }
  read(): MotionSample { return this.turn ? { position: this.turn.held } : this.fallback.read(); }
  invalidateSnapshot(): void { this.snapshot?.invalidate(); }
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
    this.run = undefined;
    return { kind: "held", sample: this.read() };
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
    const sheet = this.snapshot.take();
    if (!sheet) return;
    const turn = this.turn = { ...sheet, origin, target, held: origin };
    iframe.parentElement.appendChild(turn.canvas);
    this.options.preview(target);
    return turn;
  }

  private paint(turn: Turn, position: number): void {
    const span = turn.target - turn.origin;
    const p = unit((position - turn.origin) / span);
    const anchor = this.pointer?.anchor ?? 0.96;
    const dy = this.pointer ? (this.pointer.current - anchor) * turn.aspect : 0;
    const arc = (0.5 - anchor) * (this.pointer ? 0.24 : 0.65) * Math.sin(Math.PI * p);
    const rtl = span * pageAxisSign(this.options.progression) < 0;
    turn.held = turn.origin + p * span;
    try {
      turn.renderer.render(curlGeometry(p, anchor, dy + arc, turn.aspect, rtl));
    } catch { this.transfer(); }
  }

  private detach(): void {
    this.turn?.canvas.remove();
    this.turn = undefined;
    this.pointer = undefined;
  }

  private clear(): void {
    this.detach();
    this.snapshot?.settled();
  }

  /** A lost context can arrive between any two drag or settlement frames. */
  private transfer(): void {
    const turn = this.turn;
    if (!turn) return;
    const run = this.run;
    this.interrupt();
    this.detach();
    this.options.preview(turn.origin);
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
      this.snapshot?.pause();
      this.fallback.write(position);
      if (!this.fallback.active) this.snapshot?.settled();
      return;
    }
    const p = (position - turn.origin) / (turn.target - turn.origin);
    if (p < 0) {
      // Dragging back past the origin still uses the same outgoing texture.
      const index = this.options.offsets.indexOf(turn.origin);
      const target = this.options.offsets[index + Math.sign(position - turn.origin)];
      if (target != null) {
        turn.target = target;
        this.options.preview(target);
      }
    } else if (p > 1) {
      this.detach();
      this.options.writeRest(turn.target);
      return this.fallback.write(position);
    }
    this.paint(turn, position);
  }

  private animateFallback(position: number, plan: SettlePlan, done: () => void): void {
    this.snapshot?.pause();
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
    const since = performance.now() + (plan.delayMs ?? 0);
    const run = { frame: 0, destination, plan, deadline: since + plan.durationMs, done, expedite: false };
    this.run = run;
    // Mount, preview and paint in the same task. A failed first draw must also
    // transfer ownership of this settlement's callback to Cover.
    this.paint(turn, start);
    if (this.run !== run) return;
    const tick = (now: number) => {
      if (this.run !== run) return;
      if (run.expedite || now - since >= duration || duration === 0) {
        this.run = undefined;
        // A rapid second input can request a page beyond this texture.
        if (!run.expedite && Math.abs(end - destination) > 0.5) {
          this.detach();
          this.options.writeRest(end);
          this.animateFallback(destination, { ...plan, delayMs: 0, durationMs: plan.durationMs - duration }, done);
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
    this.disposed = true;
    this.snapshot?.dispose();
    this.fallback.dispose();
  }
}
