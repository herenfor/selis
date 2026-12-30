import { holdInteractionBusy } from "../platform/cloudSyncActivity";
import { BookFlipPageMotion, type BookFlipPageMotionOptions } from "./bookFlipPageMotion";
import { CoverPageMotion } from "./coverPageMotion";
import { curlGeometry, unit } from "./curl/curlGeometry";
import { evaluateCubicBezier, type CubicBezierTuple } from "./gesturePhysics";
import { readSnapPosition } from "./nativeSnapPosition";
import { bookTurn } from "./pageOverlay";
import { settleProgress, type InterruptResult, type MotionSample, type SettlePlan } from "./pageMotion";
import { ReaderViewportSnapshot, type SnapshotOptions, type WarmSheet } from "./readerViewportSnapshot";
import type { MotionCompanion, PageMotionSurfaceDriver } from "./transformPageMotion";

export type CurlPageMotionOptions = BookFlipPageMotionOptions & SnapshotOptions;

export interface ChapterSeamCurlSheet {
  readonly sheet: WarmSheet;
  readonly pointer?: { readonly anchor: number; readonly current: number };
  setPointerListener?(listener: ((anchor: number, current: number) => void) | null): void;
  release(): void;
}

interface Turn extends WarmSheet {
  origin: number;
  target: number;
  held: number;
  forward: boolean;
  bookRtl: boolean;
  sheetIsOrigin: boolean;
}

/** Smooth compressed tail when rapid handoff expedites an in-flight curl. */
export const CURL_EXPEDITE_TAIL_MS = 80;
/** Dedicated physical paper-curl S-curve for tap/click/key turns from rest. */
export const CURL_TAP_BEZIER: CubicBezierTuple = { x1: 0.36, y1: 0.05, x2: 0.34, y2: 1 };
/** Minimum duration for a full single-leaf tap curl so the 3D roll reads unmistakably. */
export const CURL_TAP_MIN_MS = 500;

export function tapCurlAnchorAndDelta(curlP: number, aspect: number): { anchor: number; dy: number } {
  const arc = Math.sin(Math.PI * Math.pow(unit(curlP), 0.82));
  return {
    anchor: 0.86,
    dy: -0.58 * arc * Math.max(1.0, Math.min(2.1, aspect)),
  };
}

interface CurlRun {
  frame: number;
  destination: number;
  end: number;
  plan: SettlePlan;
  useTapCurve: boolean;
  duration: number;
  elapsed: number;
  lastNow: number;
  rate: number;
  deadline: number;
  done: () => void;
  expedited: boolean;
}

interface LeasedSheet {
  readonly canvas: HTMLCanvasElement;
  released: boolean;
  onPointerHint?: (anchor: number, current: number) => void;
}

/** The earlier page is the moving sheet when cached; on a cold backward turn,
 * a warm origin sheet peels smoothly to the opposite edge over the live target. */
export class CurlPageMotion implements PageMotionSurfaceDriver {
  readonly windowScroll = null;
  private fallback: BookFlipPageMotion | CoverPageMotion;
  private readonly snapshot?: ReaderViewportSnapshot;
  private turn?: Turn;
  private pointer?: { anchor: number; current: number };
  private run?: CurlRun;
  private releaseBusy: (() => void) | null = null;
  private leasedSheet: LeasedSheet | null = null;
  private disposeSnapshotOnRelease = false;
  private disposed = false;

  constructor(private readonly options: CurlPageMotionOptions) {
    this.fallback = new BookFlipPageMotion(options);
    this.snapshot = new ReaderViewportSnapshot(options, () => this.transfer());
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
    const Driver = BookFlipPageMotion.supported(viewer) ? BookFlipPageMotion : CoverPageMotion;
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
    this.snapshot?.setHasPhotoBackground(Boolean(active));
  }
  setMotionContact(active: boolean): void {
    if (active || !this.active) this.pointer = undefined;
    this.snapshot?.setContact(active);
  }
  setPointerHint(anchor: number, current: number): void {
    if (Number.isFinite(anchor) && Number.isFinite(current)) {
      const a = unit(anchor);
      const c = unit(current);
      this.pointer = { anchor: a, current: c };
      if (this.leasedSheet && !this.leasedSheet.released) {
        this.leasedSheet.onPointerHint?.(a, c);
      }
    }
  }

  takeChapterSeamSheet(): ChapterSeamCurlSheet | null {
    if (this.disposed || this.turn || this.fallback.active || this.leasedSheet || !this.snapshot) {
      return null;
    }
    const sheet = this.snapshot.takeWarmSheet();
    if (!sheet) return null;
    this.snapshot.setExternalHold(true);
    const lease: LeasedSheet = { canvas: sheet.canvas, released: false };
    this.leasedSheet = lease;
    return {
      sheet,
      pointer: this.pointer ? { ...this.pointer } : undefined,
      setPointerListener: (listener) => {
        if (!lease.released) lease.onPointerHint = listener ?? undefined;
      },
      release: () => {
        if (lease.released) return;
        lease.released = true;
        lease.onPointerHint = undefined;
        lease.canvas.remove();
        if (this.leasedSheet === lease) this.leasedSheet = null;
        if (this.disposeSnapshotOnRelease || this.disposed) {
          this.disposeSnapshotOnRelease = false;
          this.snapshot?.dispose();
        } else {
          this.snapshot?.setExternalHold(false);
        }
      },
    };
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
    if (this.turn || this.fallback.active || this.leasedSheet || !this.snapshot) return this.turn;
    const { offsets, iframe } = this.options;
    const current = this.options.read();
    const index = readSnapPosition(offsets, current)?.page ?? 0;
    const origin = offsets[index];
    const target = offsets[index + Math.sign(destination - origin)];
    if (target == null || target === origin || current === destination ||
        !iframe.parentElement || Math.abs(current - origin) > 1) return;
    const { forward, bookRtl } = bookTurn(origin, target, this.options.progression);
    let sheet: WarmSheet | undefined;
    let sheetIsOrigin: boolean;
    if (forward) {
      sheet = this.snapshot.take(origin);
      sheetIsOrigin = true;
    } else {
      const targetSheet = this.snapshot.take(target);
      if (targetSheet) {
        sheet = targetSheet;
        sheetIsOrigin = false;
      } else {
        sheet = this.snapshot.take(origin);
        sheetIsOrigin = true;
      }
    }
    if (!sheet) return;
    const turn = this.turn = { ...sheet, origin, target, held: origin, forward, bookRtl, sheetIsOrigin };
    this.alignCanvas(turn.canvas, iframe);
    iframe.parentElement.appendChild(turn.canvas);
    if (sheetIsOrigin) this.options.preview(target);
    return turn;
  }

  private paint(turn: Turn, position: number): void {
    const span = turn.target - turn.origin;
    const p = unit((position - turn.origin) / span);
    const curlP = turn.sheetIsOrigin ? p : 1 - p;
    const curlRtl = turn.sheetIsOrigin ? (turn.forward ? turn.bookRtl : !turn.bookRtl) : turn.bookRtl;
    let anchor: number;
    let dy: number;
    if (this.pointer) {
      anchor = this.pointer.anchor;
      dy = (this.pointer.current - anchor) * turn.aspect;
    } else {
      const tap = tapCurlAnchorAndDelta(curlP, turn.aspect);
      anchor = tap.anchor;
      dy = tap.dy;
    }
    turn.held = turn.origin + p * span;
    try {
      turn.renderer.render(curlGeometry(curlP, anchor, dy, turn.aspect, curlRtl, turn.backColor));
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
    if (turn.sheetIsOrigin) this.options.preview(turn.origin);
    this.prepareFallback();
    this.fallback.write(turn.held);
    if (run) {
      const durationMs = Math.max(0, run.deadline - performance.now());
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
    const baseDuration = plan.durationMs * Math.abs(end - start) / Math.max(0.001, Math.abs(destination - start));
    if (baseDuration <= 0) {
      if (Math.abs(end - destination) > 0.5) {
        this.detach();
        this.options.writeRest(end);
        return this.animateTo(destination, { ...plan, delayMs: 0 }, done);
      }
      this.settleTo(destination);
      return done();
    }
    const tapFromRest = !this.pointer && Math.abs(start - turn.origin) <= 0.5 && Math.abs(end - destination) <= 0.5 && plan.durationMs >= 160;
    const leafFraction = Math.abs(end - start) / Math.max(0.001, Math.abs(turn.target - turn.origin));
    const duration = tapFromRest
      ? Math.max(baseDuration, Math.round(CURL_TAP_MIN_MS * leafFraction))
      : baseDuration;
    const now0 = performance.now();
    const run: CurlRun = {
      frame: 0,
      destination,
      end,
      plan,
      useTapCurve: tapFromRest,
      duration,
      elapsed: -(plan.delayMs ?? 0),
      lastNow: now0,
      rate: 1,
      deadline: now0 + (plan.delayMs ?? 0) + Math.max(plan.durationMs, duration),
      done,
      expedited: false,
    };
    this.setRun(run);
    // Mount, preview and paint in the same task. A failed first draw must also
    // transfer ownership of this settlement's callback to the fallback.
    this.paint(turn, start);
    if (this.run !== run) return;
    const tick = (now: number) => {
      if (this.run !== run) return;
      const dt = Math.max(0, now - run.lastNow);
      if (now > run.lastNow) run.lastNow = now;
      run.elapsed += dt * run.rate;
      if (run.elapsed + 1e-3 >= run.duration) {
        this.setRun(undefined);
        // A rapid second input can request a page beyond this texture.
        if (Math.abs(end - destination) > 0.5) {
          this.detach();
          this.options.writeRest(end);
          const remainingMs = Math.max(16, plan.durationMs - baseDuration);
          const nextDurationMs = run.expedited ? Math.min(CURL_EXPEDITE_TAIL_MS, remainingMs) : remainingMs;
          this.animateTo(destination, { ...plan, delayMs: 0, durationMs: nextDurationMs }, done);
          if (run.expedited && this.run) this.expediteLanding();
        } else {
          this.settleTo(destination);
          done();
        }
        return;
      }
      const u = run.elapsed / run.duration;
      const eased = run.useTapCurve
        ? evaluateCubicBezier(CURL_TAP_BEZIER, u)
        : settleProgress(plan, u);
      this.paint(turn, start + (end - start) * eased);
      if (this.run === run) run.frame = requestAnimationFrame(tick);
    };
    run.frame = requestAnimationFrame(tick);
  }

  expediteLanding(): void {
    const run = this.run;
    if (!run) {
      this.fallback.expediteLanding();
      return;
    }
    const now = performance.now();
    const dt = Math.max(0, now - run.lastNow);
    if (now > run.lastNow) run.lastNow = now;
    run.elapsed += dt * run.rate;
    run.expedited = true;
    const remaining = Math.max(0, run.duration - run.elapsed);
    const targetRate = remaining / CURL_EXPEDITE_TAIL_MS;
    if (targetRate > run.rate) run.rate = targetRate;
    const realRemaining = remaining / run.rate;
    const afterLeaf = Math.abs(run.end - run.destination) > 0.5
      ? Math.min(CURL_EXPEDITE_TAIL_MS, Math.max(16, run.plan.durationMs - run.duration))
      : 0;
    run.deadline = now + realRemaining + afterLeaf;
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
    if (this.leasedSheet && !this.leasedSheet.released) {
      this.disposeSnapshotOnRelease = true;
    } else {
      this.snapshot?.dispose();
    }
    this.fallback.dispose();
  }
}
