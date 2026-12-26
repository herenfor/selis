import { useCallback, useEffect, useMemo, useRef, useState, type ReactNode } from "react";
import { InteractionIdleGate } from "../features/reader-runtime/interactionIdleGate";
import "./panelPaintWarmup.css";

/**
 * The first time a panel is drawn in an app run, the GPU prepares what it
 * needs to draw it (phone traces: a 30-50 ms raster/compositor stall and
 * 4-14 dropped frames); later opens reuse that work. Each panel is drawn
 * once, practically invisible and inert, so its first real opening is a
 * second one.
 *
 * Mounting a panel hidden is not enough: a `visibility: hidden` or
 * `opacity: 0` subtree is never drawn. Small batches keep each GPU burst
 * short and every batch runs through `InteractionIdleGate`, yielding
 * immediately whenever reading or shelf interaction/animation starts.
 */
export type PanelWarmStage =
  | "aa" | "aa-detailed" | "toc" | "more" | "search" | "reading" | "display" | "fonts" | "bookmark-pages"
  /** Shelf settings, filter popover/sheet, and touch book action sheet (ShelfView). */
  | "shelf-settings" | "shelf-settings-pages" | "shelf-filter" | "shelf-action-sheet"
  /** Reader tab strip: its “＋” and “+N” panels, once two books are open. */
  | "reader-tabs";
export type PanelWarmBatch = readonly PanelWarmStage[];

/**
 * How long a batch stays drawn after its first two frames; the GPU needs
 * longer for more panels (shorter holds were measured to lose part of it).
 */
export const PANEL_WARM_HOLD_MS = 150;
export const PANEL_WARM_HOLD_PER_PANEL_MS = 50;
export const panelWarmHold = (batch: PanelWarmBatch): number =>
  Math.max(PANEL_WARM_HOLD_MS, PANEL_WARM_HOLD_PER_PANEL_MS * batch.length);
/** Quiet time before idle warmup batches start or resume after interruption. */
export const PANEL_WARM_IDLE_DELAY_MS = 500;
/** Pause between two idle warmup batches. */
export const PANEL_WARM_IDLE_GAP_MS = 250;

const PANEL_WARM_TASK_KEY = "panel-paint-warmup";
const warmedThisRun = new Set<PanelWarmStage>();

export function nextPanelWarmBatch(
  batches: readonly PanelWarmBatch[],
  warmed: ReadonlySet<PanelWarmStage>,
): PanelWarmBatch | null {
  return batches.find((batch) => batch.some((stage) => !warmed.has(stage))) ?? null;
}

/**
 * `ready`: the host view is displayed and idle warmup may run. All batches
 * run through `InteractionIdleGate`, yielding immediately on any user input,
 * active touch/drag, or animation hold, and resuming after quiet delay.
 */
export function usePanelPaintWarmup(
  ready: boolean,
  batches: readonly PanelWarmBatch[],
  /**
   * Either a shared `InteractionIdleGate` or a legacy busy predicate
   * (`() => boolean`).
   */
  busyOrGate?: (() => boolean) | InteractionIdleGate,
): { warming: (stage: PanelWarmStage) => boolean; interrupt: () => void } {
  const [batch, setBatch] = useState<PanelWarmBatch | null>(null);
  const restartRef = useRef<() => void>(() => {});
  const externalGate = busyOrGate instanceof InteractionIdleGate ? busyOrGate : null;
  const isBusyRef = useRef<(() => boolean) | undefined>(
    typeof busyOrGate === "function" ? busyOrGate : undefined,
  );
  isBusyRef.current = typeof busyOrGate === "function" ? busyOrGate : undefined;
  const key = batches.map((b) => b.join("+")).join(",");
  useEffect(() => {
    setBatch(null);
    if (!ready || typeof requestAnimationFrame !== "function") return;
    const ownsGate = externalGate === null;
    const gate = externalGate ?? new InteractionIdleGate({
      // Legacy `() => boolean` callers rely on the warmup delay/retry cadence
      // (`PANEL_WARM_IDLE_DELAY_MS`); shared InteractionIdleGate callers enforce
      // their own cooldown + immediate yield edge.
      cooldownMs: 0,
      externalBusyPollMs: PANEL_WARM_IDLE_DELAY_MS,
    });
    if (ownsGate) {
      gate.setBusyProbe("panel-warmup-busy", () => Boolean(isBusyRef.current?.()));
    }
    let disposed = false;
    let timer = 0;
    let frame = 0;
    const clearActiveDraw = (): void => {
      clearTimeout(timer);
      if (frame && typeof cancelAnimationFrame === "function") cancelAnimationFrame(frame);
      timer = 0;
      frame = 0;
    };
    const draw = (next: PanelWarmBatch, after: () => void): void => {
      clearActiveDraw();
      setBatch(next);
      frame = requestAnimationFrame(() => {
        if (disposed) return;
        frame = requestAnimationFrame(() => {
          if (disposed) return;
          timer = window.setTimeout(() => {
            timer = 0;
            if (disposed) return;
            for (const stage of next) warmedThisRun.add(stage);
            setBatch(null);
            after();
          }, panelWarmHold(next));
        });
      });
    };
    const scheduleIdle = (delayMs: number): void => {
      clearActiveDraw();
      if (disposed) return;
      if (!nextPanelWarmBatch(batches, warmedThisRun)) {
        gate.cancel(PANEL_WARM_TASK_KEY);
        return;
      }
      gate.scheduleWhenIdle(PANEL_WARM_TASK_KEY, runIdle, {
        delayMs,
        busyRetryMs: PANEL_WARM_IDLE_DELAY_MS,
      });
    };
    const runIdle = (): void => {
      if (disposed) return;
      const next = nextPanelWarmBatch(batches, warmedThisRun);
      if (next) draw(next, () => scheduleIdle(PANEL_WARM_IDLE_GAP_MS));
    };
    const defer = (): void => {
      if (disposed) return;
      clearActiveDraw();
      setBatch(null);
      scheduleIdle(PANEL_WARM_IDLE_DELAY_MS);
    };
    let interrupting = false;
    const unsubscribeYield = gate.subscribeYield(() => {
      if (interrupting) return;
      defer();
    });
    restartRef.current = () => {
      if (disposed) return;
      interrupting = true;
      try {
        gate.noteInput();
        defer();
      } finally {
        interrupting = false;
      }
    };
    scheduleIdle(PANEL_WARM_IDLE_DELAY_MS);
    return () => {
      disposed = true;
      unsubscribeYield();
      clearActiveDraw();
      gate.cancel(PANEL_WARM_TASK_KEY);
      if (ownsGate) gate.dispose();
      restartRef.current = () => {};
    };
    // The batch list is read through its key: callers may pass fresh arrays.
  }, [ready, key, externalGate]);
  const interrupt = useCallback(() => restartRef.current(), []);
  const warming = useCallback((stage: PanelWarmStage): boolean => batch?.includes(stage) ?? false, [batch]);
  return useMemo(() => ({
    warming,
    interrupt,
  }), [warming, interrupt]);
}

/**
 * Hosts a panel instance mounted only to be drawn once: practically
 * invisible, inert (no focus, no keyboard, no hits), above the opening veil
 * and without entrance motion. Inactive, it adds nothing around its children.
 */
export function PanelPaintWarmup({ active, children }: { active: boolean; children: ReactNode }) {
  if (!active) return <>{children}</>;
  // React 18 has no typed `inert`; the attribute must exist before children
  // run their mount effects (search focuses its input on mount).
  return <div className="panel-paint-warmup" aria-hidden="true" {...{ inert: "" }}>{children}</div>;
}
