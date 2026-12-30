import type { InteractionIdleGate } from "../features/reader-runtime/interactionIdleGate";
import {
  hasCachedFlipSpread,
  resolveFlipAnchorIframe,
  warmFlipPageSource,
} from "./bookFlipFullBleed";
import {
  hasCachedCurlSpread,
  warmCurlPageSource,
  type CurlPageSource,
} from "./readerViewportSnapshot";

export { resolveFlipAnchorIframe } from "./bookFlipFullBleed";

export type SpreadWarmMode = "flip" | "curl";

export interface SpreadWarmTarget {
  readonly key: string;
  readonly source: CurlPageSource;
  readonly anchorIframe: HTMLIFrameElement;
  readonly getLatestRevision?: () => number;
}

export interface SpreadWarmScheduleOptions {
  readonly mode: SpreadWarmMode;
  readonly hasPhotoBackground?: boolean;
  readonly idleGate: InteractionIdleGate;
  readonly taskKey: string;
  readonly onWarmed?: (key: string) => void;
}

export interface SpreadWarmUrgentOptions {
  readonly mode: SpreadWarmMode;
  readonly hasPhotoBackground?: boolean;
  readonly idleGate: InteractionIdleGate;
  readonly onWarmed?: (key: string) => void;
}

export interface PresentationSpreadWarmerDeps {
  readonly hasCachedFlip: typeof hasCachedFlipSpread;
  readonly warmFlip: typeof warmFlipPageSource;
  readonly hasCachedCurl: typeof hasCachedCurlSpread;
  readonly warmCurl: typeof warmCurlPageSource;
}

const DEFAULT_DEPS: PresentationSpreadWarmerDeps = {
  hasCachedFlip: hasCachedFlipSpread,
  warmFlip: warmFlipPageSource,
  hasCachedCurl: hasCachedCurlSpread,
  warmCurl: warmCurlPageSource,
};

interface ScheduleRunState {
  readonly controller: AbortController;
  readonly idleGate: InteractionIdleGate;
  readonly taskKey: string;
}

interface UrgentRunState {
  readonly key: string;
  readonly mode: SpreadWarmMode;
  readonly anchorIframe: HTMLIFrameElement;
  readonly controller: AbortController;
  readonly done: Promise<void>;
  onWarmed?: (key: string) => void;
}

/**
 * Resolve the effective anchor iframe for warming a presentation spread target so its
 * surface layout & texture cache key match what `usePresentationLayerSeam` consumes.
 *
 * For `flip`: prefers a non-`.reader-image-leaf` iframe via `resolveFlipAnchorIframe`
 * so `PagedReaderView <-> ImageSpreadReaderView` shares one full-bleed cache key while
 * `pair <-> pair` keeps the unshifted left-leaf iframe.
 * For `curl`: honors the caller's exact `anchorIframe` (matching the snapshot owner).
 */
export function resolveSpreadWarmAnchorIframe(
  target: SpreadWarmTarget,
  mode: SpreadWarmMode,
): HTMLIFrameElement | null {
  if (mode === "flip") {
    if (target.anchorIframe && !target.anchorIframe.closest?.(".reader-image-leaf")) {
      return target.anchorIframe;
    }
    const sourceFrame = resolveFlipAnchorIframe(target.source, null, 1);
    if (sourceFrame && !sourceFrame.closest?.(".reader-image-leaf")) {
      return sourceFrame;
    }
    return target.anchorIframe ?? sourceFrame;
  }
  return target.anchorIframe ?? resolveFlipAnchorIframe(target.source, null, 1);
}

export function isSpreadWarmTargetCached(
  target: SpreadWarmTarget,
  mode: SpreadWarmMode,
  deps: Pick<PresentationSpreadWarmerDeps, "hasCachedFlip" | "hasCachedCurl"> = DEFAULT_DEPS,
): boolean {
  const anchor = resolveSpreadWarmAnchorIframe(target, mode);
  if (!anchor) return false;
  return mode === "flip"
    ? deps.hasCachedFlip(anchor, target.source, { spreadSeam: true })
    : deps.hasCachedCurl(anchor, target.source);
}

function dedupeTargets(targets: readonly SpreadWarmTarget[]): SpreadWarmTarget[] {
  const seen = new Set<string>();
  const ordered: SpreadWarmTarget[] = [];
  for (const target of targets) {
    if (!target.key || seen.has(target.key)) continue;
    seen.add(target.key);
    ordered.push(target);
  }
  return ordered;
}

/**
 * Mode-isolated, idle-gated, serialized pre-warmer for presentation-layer spreads
 * (`ImageSpreadReaderView` color-plate pairs & adjacent `PagedReaderView` chapters).
 *
 * - Warms strictly 1 spread at a time in caller priority order
 *   (`Current -> Dir neighbor -> Dir+2 -> Opposite`).
 * - Warms ONLY the active `mode` (`"flip"` OR `"curl"`, never both).
 * - Skips targets already cached in `FlipSnapshotPool` / `CurlRenderPool`.
 * - Yields immediately on `InteractionIdleGate` activity and resumes when idle returns.
 * - Supports `warmUrgent()` via `idleGate.waitForHandoff()` so a pending `preparing`
 *   turn warms as soon as gesture/seam holds release without waiting for the 120ms cooldown.
 */
export class PresentationSpreadWarmer {
  private readonly deps: PresentationSpreadWarmerDeps;
  private scheduleRun: ScheduleRunState | null = null;
  private urgentRun: UrgentRunState | null = null;
  private activeScheduleStep: { readonly key: string; readonly mode: SpreadWarmMode; readonly controller: AbortController } | null = null;
  private activeTask: Promise<void> = Promise.resolve();

  constructor(deps?: Partial<PresentationSpreadWarmerDeps>) {
    this.deps = { ...DEFAULT_DEPS, ...deps };
  }

  schedule(targets: readonly SpreadWarmTarget[], opts: SpreadWarmScheduleOptions): void {
    this.cancelSchedule();
    if (opts.hasPhotoBackground || targets.length === 0) return;

    const queue = dedupeTargets(targets);
    if (queue.length === 0) return;
    if (queue.every((target) => isSpreadWarmTargetCached(target, opts.mode, this.deps))) return;

    const run: ScheduleRunState = {
      controller: new AbortController(),
      idleGate: opts.idleGate,
      taskKey: opts.taskKey,
    };
    this.scheduleRun = run;

    const scheduleStep = (startIndex: number): void => {
      if (this.scheduleRun !== run || run.controller.signal.aborted) return;
      let index = startIndex;
      while (index < queue.length && isSpreadWarmTargetCached(queue[index], opts.mode, this.deps)) {
        index++;
      }
      if (index >= queue.length) {
        if (this.scheduleRun === run) this.scheduleRun = null;
        return;
      }
      opts.idleGate.scheduleWhenIdle(
        opts.taskKey,
        () => {
          void runStep(index);
        },
        { preferIdleCallback: true },
      );
    };

    const runStep = async (startIndex: number): Promise<void> => {
      if (this.scheduleRun !== run || run.controller.signal.aborted) return;
      if (this.urgentRun !== null) {
        const pendingUrgent = this.urgentRun.done;
        void pendingUrgent.then(() => {
          if (this.scheduleRun === run && !run.controller.signal.aborted) {
            scheduleStep(startIndex);
          }
        });
        return;
      }

      let index = startIndex;
      while (index < queue.length && isSpreadWarmTargetCached(queue[index], opts.mode, this.deps)) {
        index++;
      }
      if (index >= queue.length) {
        if (this.scheduleRun === run) this.scheduleRun = null;
        return;
      }
      if (opts.idleGate.isBusy()) {
        scheduleStep(index);
        return;
      }

      const target = queue[index];
      const stepController = new AbortController();
      const onRunAbort = () => stepController.abort();
      run.controller.signal.addEventListener("abort", onRunAbort, { once: true });
      const unsubYield = opts.idleGate.subscribeYield(() => {
        stepController.abort();
      });

      let outcome: "warmed" | "cached" | "yielded" | "failed" = "failed";
      try {
        outcome = await this.runExclusive(async () => {
          if (this.scheduleRun !== run || stepController.signal.aborted || opts.idleGate.isBusy()) {
            return "yielded";
          }
          if (isSpreadWarmTargetCached(target, opts.mode, this.deps)) {
            return "cached";
          }
          const stepHandle = { key: target.key, mode: opts.mode, controller: stepController };
          this.activeScheduleStep = stepHandle;
          try {
            const ok = await this.warmTarget(target, opts.mode, {
              signal: stepController.signal,
              hasPhotoBackground: opts.hasPhotoBackground,
            });
            if (ok) return "warmed";
            return stepController.signal.aborted && !run.controller.signal.aborted ? "yielded" : "failed";
          } catch {
            return stepController.signal.aborted && !run.controller.signal.aborted ? "yielded" : "failed";
          } finally {
            if (this.activeScheduleStep === stepHandle) this.activeScheduleStep = null;
          }
        });
      } finally {
        unsubYield();
        run.controller.signal.removeEventListener("abort", onRunAbort);
      }

      if (this.scheduleRun !== run || run.controller.signal.aborted) return;
      if (outcome === "yielded") {
        scheduleStep(index);
        return;
      }
      if (outcome === "warmed") {
        opts.onWarmed?.(target.key);
        if (this.scheduleRun !== run || run.controller.signal.aborted) return;
      }
      scheduleStep(index + 1);
    };

    scheduleStep(0);
  }

  warmUrgent(target: SpreadWarmTarget, opts: SpreadWarmUrgentOptions): void {
    if (opts.hasPhotoBackground) {
      this.cancelUrgentOnly();
      return;
    }
    const anchor = resolveSpreadWarmAnchorIframe(target, opts.mode);
    if (!anchor) return;

    // Reuse an equivalent in-flight urgent warm rather than aborting & restarting identical work.
    if (
      this.urgentRun &&
      !this.urgentRun.controller.signal.aborted &&
      this.urgentRun.key === target.key &&
      this.urgentRun.mode === opts.mode &&
      this.urgentRun.anchorIframe === anchor
    ) {
      if (opts.onWarmed) this.urgentRun.onWarmed = opts.onWarmed;
      return;
    }

    this.cancelUrgentOnly();

    // Preempt a lower-priority background warm so the urgent turn target goes next.
    if (
      this.activeScheduleStep &&
      (this.activeScheduleStep.key !== target.key || this.activeScheduleStep.mode !== opts.mode)
    ) {
      this.activeScheduleStep.controller.abort();
    }

    let resolveDone!: () => void;
    const done = new Promise<void>((resolve) => { resolveDone = resolve; });
    const run: UrgentRunState = {
      key: target.key,
      mode: opts.mode,
      anchorIframe: anchor,
      controller: new AbortController(),
      done,
      onWarmed: opts.onWarmed,
    };
    this.urgentRun = run;

    void (async () => {
      try {
        while (this.urgentRun === run && !run.controller.signal.aborted) {
          try {
            await opts.idleGate.waitForHandoff(run.controller.signal);
          } catch {
            return;
          }
          if (this.urgentRun !== run || run.controller.signal.aborted) return;

          if (isSpreadWarmTargetCached(target, opts.mode, this.deps)) {
            if (this.urgentRun === run) this.urgentRun = null;
            run.onWarmed?.(target.key);
            return;
          }

          const stepController = new AbortController();
          const onRunAbort = () => stepController.abort();
          run.controller.signal.addEventListener("abort", onRunAbort, { once: true });
          const unsubYield = opts.idleGate.subscribeYield(() => {
            if (opts.idleGate.isBusyForHandoff()) stepController.abort();
          });

          let outcome: "warmed" | "cached" | "yielded" | "failed" = "failed";
          try {
            outcome = await this.runExclusive(async () => {
              if (this.urgentRun !== run || stepController.signal.aborted || opts.idleGate.isBusyForHandoff()) {
                return "yielded";
              }
              if (isSpreadWarmTargetCached(target, opts.mode, this.deps)) {
                return "cached";
              }
              try {
                const ok = await this.warmTarget(target, opts.mode, {
                  signal: stepController.signal,
                  hasPhotoBackground: opts.hasPhotoBackground,
                });
                if (ok) return "warmed";
                return stepController.signal.aborted && !run.controller.signal.aborted ? "yielded" : "failed";
              } catch {
                return stepController.signal.aborted && !run.controller.signal.aborted ? "yielded" : "failed";
              }
            });
          } finally {
            unsubYield();
            run.controller.signal.removeEventListener("abort", onRunAbort);
          }

          if (this.urgentRun !== run || run.controller.signal.aborted) return;
          if (outcome === "yielded") continue;
          this.urgentRun = null;
          if (outcome === "warmed" || outcome === "cached") {
            run.onWarmed?.(target.key);
          }
          return;
        }
      } finally {
        if (this.urgentRun === run) this.urgentRun = null;
        resolveDone();
      }
    })();
  }

  /** Cancel only the background idle schedule, preserving any in-flight urgent warm. */
  cancelSchedule(): void {
    const prev = this.scheduleRun;
    if (!prev) return;
    this.scheduleRun = null;
    prev.idleGate.cancel(prev.taskKey);
    prev.controller.abort();
    this.activeScheduleStep?.controller.abort();
    this.activeScheduleStep = null;
  }

  cancel(): void {
    this.cancelSchedule();
    this.cancelUrgentOnly();
  }

  dispose(): void {
    this.cancel();
  }

  private cancelUrgentOnly(): void {
    const prev = this.urgentRun;
    if (!prev) return;
    this.urgentRun = null;
    prev.controller.abort();
  }

  private runExclusive<T>(task: () => Promise<T>): Promise<T> {
    const prev = this.activeTask;
    let release!: () => void;
    this.activeTask = new Promise<void>((resolve) => { release = resolve; });
    return prev.then(async () => {
      try {
        return await task();
      } finally {
        release();
      }
    });
  }

  private warmTarget(
    target: SpreadWarmTarget,
    mode: SpreadWarmMode,
    options: { readonly signal: AbortSignal; readonly hasPhotoBackground?: boolean },
  ): Promise<boolean> {
    const anchor = resolveSpreadWarmAnchorIframe(target, mode);
    if (!anchor) return Promise.resolve(false);
    if (mode === "flip") {
      return this.deps.warmFlip(anchor, target.source, {
        signal: options.signal,
        hasPhotoBackground: options.hasPhotoBackground,
        getLatestRevision: target.getLatestRevision,
        spreadSeam: true,
      });
    }
    return this.deps.warmCurl(anchor, target.source, {
      signal: options.signal,
      hasPhotoBackground: options.hasPhotoBackground,
      getLatestRevision: target.getLatestRevision,
    });
  }
}
