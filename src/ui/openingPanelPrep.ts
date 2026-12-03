import { useCallback, useEffect, useMemo, useReducer, useRef } from "react";
import { InteractionIdleGate } from "../features/reader-runtime/interactionIdleGate";

/**
 * After the opening veil lifts and reading settles into an idle slice, the
 * reader incrementally mounts two panels closed (hidden, inert, laid out) and
 * keeps them until the reader is left, so the first real opening reuses the
 * DOM/layout without racing first-page display or active reading gestures.
 */
export type PanelPrepStage = "waiting" | "aa" | "waiting-toc" | "toc" | "done";
export interface PanelPrep { key: string; stage: PanelPrepStage }
export type PanelPrepEvent =
  | { type: "start"; key: string }
  | { type: "mount"; key: string; stage: "aa" | "toc" }
  | { type: "prepared"; key: string; stage: "aa" | "toc" }
  | { type: "expire"; key: string }
  | { type: "release" };

export const PANEL_PREP_TASK_KEY = "opening-panel-prep";
/** Idle delay after first display before mounting Aa, postponed if user interacts. */
export const PANEL_PREP_IDLE_DELAY_MS = 260;
/** Idle gap separating heavy Aa and TOC mounts across slices. */
export const PANEL_PREP_STAGE_GAP_MS = 120;
/** Idle fallback budget per mounted stage if `onPrepared` never fires. */
export const PANEL_PREP_BUDGET_MS = 300;

/** Events for another book session, or a stage out of order, change nothing. */
export function panelPrepReducer(state: PanelPrep | null, event: PanelPrepEvent): PanelPrep | null {
  switch (event.type) {
    case "start":
      return state?.key === event.key ? state : { key: event.key, stage: "waiting" };
    case "mount":
      if (!state || state.key !== event.key) return state;
      if (event.stage === "aa" && state.stage === "waiting") return { key: event.key, stage: "aa" };
      if (event.stage === "toc" && state.stage === "waiting-toc") return { key: event.key, stage: "toc" };
      return state;
    case "prepared":
      if (!state || state.key !== event.key || state.stage !== event.stage) return state;
      return { key: event.key, stage: event.stage === "aa" ? "waiting-toc" : "done" };
    case "expire":
      return state && state.key === event.key && state.stage !== "done" ? { key: event.key, stage: "done" } : state;
    case "release":
      return null;
  }
}

/**
 * `session` is the book session key once its first page is displayed and the
 * opening veil is released, null otherwise (releasing the prepared panels).
 */
export function useOpeningPanelPrep(session: string | null, gate?: InteractionIdleGate) {
  const [state, dispatch] = useReducer(panelPrepReducer, null);
  const ownedGateRef = useRef<InteractionIdleGate | null>(null);
  const activeGate = gate ?? (ownedGateRef.current ??= new InteractionIdleGate({ cooldownMs: 0 }));
  // Each reader visit owns its queued work, including re-opening the same book.
  const owner = useMemo(() => ({ key: session }), [session]);
  const currentOwner = useRef(owner);
  currentOwner.current = owner;
  const frame = useRef(0);

  useEffect(() => {
    if (!owner.key) {
      dispatch({ type: "release" });
      return;
    }
    dispatch({ type: "start", key: owner.key });
    return () => {
      cancelAnimationFrame(frame.current);
      frame.current = 0;
    };
  }, [owner]);

  const current = session !== null && state?.key === session ? state : null;
  const currentKey = current?.key ?? null;
  const currentStage = current?.stage ?? null;

  useEffect(() => {
    if (!owner.key || currentKey !== owner.key || !currentStage) {
      activeGate.cancel(PANEL_PREP_TASK_KEY);
      return;
    }
    let delayMs = 0;
    let task: (() => void) | null = null;
    if (currentStage === "waiting") {
      delayMs = PANEL_PREP_IDLE_DELAY_MS;
      task = () => {
        if (currentOwner.current === owner) dispatch({ type: "mount", key: owner.key!, stage: "aa" });
      };
    } else if (currentStage === "aa") {
      delayMs = PANEL_PREP_BUDGET_MS;
      task = () => {
        if (currentOwner.current === owner) dispatch({ type: "prepared", key: owner.key!, stage: "aa" });
      };
    } else if (currentStage === "waiting-toc") {
      delayMs = PANEL_PREP_STAGE_GAP_MS;
      task = () => {
        if (currentOwner.current === owner) dispatch({ type: "mount", key: owner.key!, stage: "toc" });
      };
    } else if (currentStage === "toc") {
      delayMs = PANEL_PREP_BUDGET_MS;
      task = () => {
        if (currentOwner.current === owner) dispatch({ type: "prepared", key: owner.key!, stage: "toc" });
      };
    }
    if (!task) {
      activeGate.cancel(PANEL_PREP_TASK_KEY);
      return;
    }
    activeGate.scheduleWhenIdle(PANEL_PREP_TASK_KEY, task, delayMs);
    return () => {
      activeGate.cancel(PANEL_PREP_TASK_KEY);
    };
  }, [owner, currentKey, currentStage, activeGate]);

  // Advance on the following frame so layout settles before scheduling the next stage.
  const prepared = useCallback((key: string, stage: "aa" | "toc") => {
    if (currentOwner.current !== owner || key !== owner.key) return;
    cancelAnimationFrame(frame.current);
    frame.current = requestAnimationFrame(() => {
      frame.current = 0;
      if (currentOwner.current === owner) dispatch({ type: "prepared", key, stage });
    });
  }, [owner]);

  const aa = current !== null && current.stage !== "waiting";
  const toc = current !== null && (current.stage === "toc" || current.stage === "done");
  const done = current !== null && current.stage === "done";
  return useMemo(() => ({
    /** Aa is mounted (closed) for this session. */
    aa,
    /** The contents drawer is mounted (closed) for this session. */
    toc,
    /** Incremental panel mounting has completed for this session. */
    done,
    prepared,
  }), [aa, toc, done, prepared]);
}
