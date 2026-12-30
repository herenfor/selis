import { holdInteractionBusy } from "../platform/cloudSyncActivity";
import { BookFlipPageMotion, type BookFlipPageMotionOptions } from "./bookFlipPageMotion";
import { CoverPageMotion } from "./coverPageMotion";
import { curlGeometry, unit } from "./curl/curlGeometry";
import { evaluateCubicBezier, type CubicBezierTuple } from "./gesturePhysics";
import { readSnapPosition } from "./nativeSnapPosition";
import { bookTurn } from "./pageOverlay";
import { settleProgress, type InterruptResult, type MotionSample, type SettlePlan } from "./pageMotion";
import {
  mountCurlCanvas,
  ReaderViewportSnapshot,
  type CurlPageSource,
  type SnapshotOptions,
  type WarmSheet,
} from "./readerViewportSnapshot";
import type { MotionCompanion, PageMotionSurfaceDriver } from "./transformPageMotion";

export type CurlPageMotionOptions = BookFlipPageMotionOptions & SnapshotOptions;

export interface ChapterSeamCurlSheet {
  readonly sheet: WarmSheet;
  /** Bind the other face once the later document is ready (possibly after a cold load). */
  setLaterSource?(source: CurlPageSource, options?: { readonly cacheOnly?: boolean }): boolean;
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

export interface CurlReleaseContext {
  readonly pointer: { readonly anchor: number; readonly current: number } | undefined;
  readonly u: number;
  readonly leafFraction: number;
}

/** Smooth compressed tail when rapid handoff expedites an in-flight curl. */
export const CURL_EXPEDITE_TAIL_MS = 80;
/** Dedicated physical paper-curl S-curve for tap/click/key turns from rest. */
export const CURL_TAP_BEZIER: CubicBezierTuple = { x1: 0.36, y1: 0.05, x2: 0.34, y2: 1 };
/** Minimum duration for a full single-leaf tap curl so the 3D roll reads unmistakably. */
export const CURL_TAP_MIN_MS = 500;
/** Dedicated physical paper-curl release curve for touch drag handoffs. */
export const CURL_DRAG_BEZIER: CubicBezierTuple = { x1: 0.22, y1: 0.68, x2: 0.36, y2: 1 };
/** Minimum duration for a full-leaf touch drag-release curl so short swipes bloom naturally. */
export const CURL_DRAG_MIN_MS = 400;

export function tapCurlAnchorAndDelta(curlP: number, aspect: number): { anchor: number; dy: number } {
  const arc = Math.sin(Math.PI * Math.pow(unit(curlP), 0.82));
  return {
    anchor: 0.86,
    dy: -0.58 * arc * Math.max(1.0, Math.min(2.1, aspect)),
  };
}

export function releaseCurlAnchorAndDelta(
  curlP: number,
  aspect: number,
  pointer: { readonly anchor: number; readonly current: number } | undefined,
  sheetIsOrigin: boolean,
  u: number,
  leafFraction: number,
): { anchor: number; dy: number } {
  if (!pointer) return tapCurlAnchorAndDelta(curlP, aspect);
  const dragAnchor = pointer.anchor;
  const dragDy = (sheetIsOrigin ? 1 : -1) * (pointer.current - dragAnchor) * aspect;
  const s = unit(u / 0.45);
  const smooth = s * s * (3 - 2 * s);
  const blend = smooth * unit(leafFraction);
  const targetAnchor = dragAnchor < 0.38 ? 0.14 : 0.86;
  const baseTap = tapCurlAnchorAndDelta(curlP, aspect);
  const targetDy = dragAnchor < 0.38 ? -baseTap.dy : baseTap.dy;
  return {
    anchor: dragAnchor + (targetAnchor - dragAnchor) * blend,
    dy: dragDy + (targetDy - dragDy) * blend,
  };
}

/** Progress always runs from the earlier spread to the later spread. Time
 * reverses on a backward gesture, but texture order and the binding do not. */
export function paintCurlFrame(
  sheet: WarmSheet, progress: number, rtl: boolean, forward: boolean,
  pointer: CurlReleaseContext["pointer"], release?: CurlReleaseContext,
): void {
  const { aspect, renderer, backColor, spread } = sheet;
  const { anchor, dy } = releaseCurlAnchorAndDelta(
    progress, aspect, release ? release.pointer : pointer, forward, release?.u ?? 0, release?.leafFraction ?? 0,
  );
  const live = spread ? (forward ? "later" : "earlier") : undefined;
  renderer.render(curlGeometry(progress, anchor, dy, aspect, rtl, backColor, live));
}

interface CurlRun {
  frame: number;
  destination: number;
  end: number;
  plan: SettlePlan;
  useTapCurve: boolean;
  useDragCurve: boolean;
  releasePointer: { readonly anchor: number; readonly current: number } | undefined;
  leafFraction: number;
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

/** The earlier page in reading order is always the curling WebGL sheet,
 * over the later page rendered live underneath. */
export class CurlPageMotion implements PageMotionSurfaceDriver {
  readonly windowScroll = null;
  private fallback: BookFlipPageMotion | CoverPageMotion;
  private readonly snapshot?: ReaderViewportSnapshot;
  private turn?: Turn;
  private companions: readonly MotionCompanion[] = [];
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

  takeChapterSeamSheet(
    source?: CurlPageSource,
    options?: { readonly cacheOnly?: boolean },
  ): ChapterSeamCurlSheet | null {
    if (this.disposed || this.turn || this.fallback.active || this.leasedSheet || !this.snapshot) {
      return null;
    }
    const cacheOnly = options?.cacheOnly === true;
    const takeOpts = cacheOnly ? { cacheOnly: true } : undefined;
    const sheet = this.snapshot.takeWarmSheet(undefined, source ?? this.joinedSource(this.options.read()), takeOpts);
    if (!sheet) {
      this.snapshot.settled();
      return null;
    }
    this.snapshot.setExternalHold(true);
    const lease: LeasedSheet = { canvas: sheet.canvas, released: false };
    this.leasedSheet = lease;
    return {
      sheet,
      setLaterSource: this.options.columnsPerScreen >= 2 ? (later, laterOptions) => {
        const laterCacheOnly = laterOptions?.cacheOnly ?? cacheOnly;
        if (
          lease.released ||
          !this.snapshot?.take(
            later.offset,
            later,
            "later",
            laterCacheOnly ? { cacheOnly: true } : undefined,
          )
        ) {
          return false;
        }
        sheet.spread = true;
        return true;
      } : undefined,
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

  private joinedSource(offset: number): CurlPageSource | undefined {
    const companion = this.companions.find(c => Math.abs(c.origin - offset) <= 0.5)?.leaf;
    const { viewer, progression, sourceId, paintRevision, layoutKey } = this.options;
    if (!companion) return undefined;
    const id = sourceId?.();
    return {
      viewer,
      progression: progression ?? "ltr",
      offset,
      ...(id && id > 0 ? { sourceId: id } : {}),
      ...(paintRevision ? { paintRevision: paintRevision() } : {}),
      layoutKey: layoutKey(),
      companion,
    };
  }

  private begin(destination: number): Turn | undefined {
    if (this.turn || this.fallback.active || this.leasedSheet || !this.snapshot) return this.turn;
    const { offsets, iframe } = this.options;
    const current = this.options.read();
    const index = readSnapPosition(offsets, current)?.page ?? 0;
    const origin = offsets[index];
    const target = offsets[index + Math.sign(destination - origin)];
    if (target == null || target === origin || current === destination) return;
    const { forward, bookRtl } = bookTurn(origin, target, this.options.progression);
    // Physical book invariant: always curl the earlier page in reading order.
    const sheetOffset = forward ? origin : target;
    const sheet = this.snapshot.take(sheetOffset, this.joinedSource(sheetOffset));
    if (!sheet) return;
    if (this.options.columnsPerScreen >= 2) {
      const later = forward ? target : origin;
      if (!this.snapshot.take(later, this.joinedSource(later), "later")) {
        this.snapshot.releaseLease();
        return;
      }
      sheet.spread = true;
    }
    if (!mountCurlCanvas(sheet, iframe)) {
      this.snapshot.releaseLease();
      return;
    }
    const sheetIsOrigin = forward;
    const turn = this.turn = { ...sheet, origin, target, held: origin, forward, bookRtl, sheetIsOrigin };
    if (sheet.spread || sheetIsOrigin) {
      this.options.preview(target);
    } else if (Math.abs(current - origin) > 1) {
      this.options.preview(origin);
    }
    return turn;
  }

  private paint(turn: Turn, position: number, releaseCtx?: CurlReleaseContext): void {
    const span = turn.target - turn.origin;
    const p = unit((position - turn.origin) / span);
    const curlP = turn.sheetIsOrigin ? p : 1 - p;
    turn.held = turn.origin + p * span;
    try {
      paintCurlFrame(turn, curlP, turn.bookRtl, turn.forward, this.pointer, releaseCtx);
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
    if (turn.sheetIsOrigin || turn.spread) this.options.preview(turn.origin);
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
    if (!this.turn && !this.fallback.active) {
      // Never latch hardcover fallback on a micro-roll past chapter edges (e.g. Page 0).
      const { offsets } = this.options;
      const current = this.options.read();
      const index = readSnapPosition(offsets, current)?.page ?? 0;
      const origin = offsets[index];
      const target = offsets[index + Math.sign(position - origin)];
      if (target == null || target === origin) return;
    }
    const turn = this.begin(position);
    if (!turn) {
      this.prepareFallback();
      this.fallback.write(position);
      if (!this.fallback.active) this.snapshot?.settled();
      return;
    }
    const p = (position - turn.origin) / (turn.target - turn.origin);
    if (p < 0 || p > 1) {
      // A different leaf starts at this flat seam. At chapter edges (no adjacent
      // page beyond the seam), clamp cleanly instead of detaching into fallback.
      const seam = p < 0 ? turn.origin : turn.target;
      const { offsets } = this.options;
      const seamIndex = readSnapPosition(offsets, seam)?.page ?? 0;
      const nextTarget = offsets[seamIndex + Math.sign(position - seam)];
      if (nextTarget == null || nextTarget === seam) {
        this.paint(turn, seam);
        return;
      }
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
    const releasePointer = this.pointer ? { ...this.pointer } : undefined;
    const tapFromRest = !releasePointer && Math.abs(start - turn.origin) <= 0.5 && Math.abs(end - destination) <= 0.5 && plan.durationMs >= 160;
    const dragRelease = !tapFromRest && plan.curve === "bezier" && Math.abs(end - destination) <= 0.5 && plan.durationMs >= 160;
    const leafFraction = Math.abs(end - start) / Math.max(0.001, Math.abs(turn.target - turn.origin));
    const duration = tapFromRest
      ? Math.max(baseDuration, Math.round(CURL_TAP_MIN_MS * leafFraction))
      : dragRelease
        ? Math.max(baseDuration, Math.round(CURL_DRAG_MIN_MS * leafFraction))
        : baseDuration;
    const now0 = performance.now();
    const run: CurlRun = {
      frame: 0,
      destination,
      end,
      plan,
      useTapCurve: tapFromRest,
      useDragCurve: dragRelease,
      releasePointer,
      leafFraction,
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
    this.paint(turn, start, { pointer: releasePointer, u: 0, leafFraction });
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
      const u = unit(run.elapsed / run.duration);
      const eased = run.useTapCurve
        ? evaluateCubicBezier(CURL_TAP_BEZIER, u)
        : run.useDragCurve
          ? evaluateCubicBezier(CURL_DRAG_BEZIER, u)
          : settleProgress(plan, u);
      this.paint(turn, start + (end - start) * eased, {
        pointer: run.releasePointer,
        u,
        leafFraction: run.leafFraction,
      });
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
  setCompanions(companions: readonly MotionCompanion[]): void {
    this.companions = companions;
    this.fallback.setCompanions(companions);
  }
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
