import { expect, it, vi } from "vitest";
import { createElement, useEffect, useRef } from "react";
import { createReactDomHarness } from "../test/reactDomHarness";
import { InteractionIdleGate } from "../features/reader-runtime/interactionIdleGate";
import {
  panelWarmHold,
  PANEL_WARM_IDLE_DELAY_MS,
  PANEL_WARM_IDLE_GAP_MS,
  usePanelPaintWarmup,
  type PanelWarmBatch,
} from "./panelPaintWarmup";

const FRAME = 16;

it("Q5: holds batches while reading is busy and draws once it is quiet", async () => {
  vi.useFakeTimers();
  const dom = createReactDomHarness({ animationFrames: FRAME });
  let api!: ReturnType<typeof usePanelPaintWarmup>;
  let busy = true;
  const batches: PanelWarmBatch[] = [["display"]];
  const Probe = () => { api = usePanelPaintWarmup(true, batches, () => busy); return null; };
  const advance = (ms: number) => dom.run(() => { vi.advanceTimersByTime(ms); });
  try {
    await dom.render(createElement(Probe));
    // Several quiet periods pass while a turn is in flight: nothing is drawn.
    await advance(PANEL_WARM_IDLE_DELAY_MS * 4);
    expect(api.warming("display")).toBe(false);
    busy = false;
    await advance(PANEL_WARM_IDLE_DELAY_MS);
    expect(api.warming("display")).toBe(true);
    await advance(2 * FRAME + panelWarmHold(batches[0]));
    expect(api.warming("display")).toBe(false);
  } finally {
    try { await dom.dispose(); } finally { vi.useRealTimers(); }
  }
});

it("P0-02: shares InteractionIdleGate to hold during animations and immediately yield mid-batch on new input", async () => {
  vi.useFakeTimers();
  const dom = createReactDomHarness({ animationFrames: FRAME });
  const gate = new InteractionIdleGate();
  let api!: ReturnType<typeof usePanelPaintWarmup>;
  const batches: PanelWarmBatch[] = [["bookmark-pages"]];
  const Probe = () => { api = usePanelPaintWarmup(true, batches, gate); return null; };
  const advance = (ms: number) => dom.run(() => { vi.advanceTimersByTime(ms); });
  try {
    gate.beginHold("turn-anim");
    await dom.render(createElement(Probe));
    await advance(PANEL_WARM_IDLE_DELAY_MS * 3);
    expect(api.warming("bookmark-pages")).toBe(false);

    // Animation settles; waits quiet period, then starts warming.
    await dom.run(() => gate.endHold("turn-anim"));
    await advance(PANEL_WARM_IDLE_DELAY_MS - 1);
    expect(api.warming("bookmark-pages")).toBe(false);
    await advance(1);
    expect(api.warming("bookmark-pages")).toBe(true);

    // Mid-batch user input on the shared gate immediately cancels the draw and defers it.
    await dom.run(() => gate.noteInput());
    expect(api.warming("bookmark-pages")).toBe(false);
    await advance(PANEL_WARM_IDLE_DELAY_MS - 1);
    expect(api.warming("bookmark-pages")).toBe(false);
    await advance(1);
    expect(api.warming("bookmark-pages")).toBe(true);
    await advance(2 * FRAME + panelWarmHold(batches[0]));
    expect(api.warming("bookmark-pages")).toBe(false);
  } finally {
    gate.dispose();
    try { await dom.dispose(); } finally { vi.useRealTimers(); }
  }
});

it("P0-04: shelf-style SETTINGS_WARM_BATCHES with InteractionIdleGate aborts mid-batch on touchstart/scroll/pointerdown and defers until quiet", async () => {
  vi.useFakeTimers();
  const dom = createReactDomHarness({ animationFrames: FRAME });
  const gate = new InteractionIdleGate();
  let api!: ReturnType<typeof usePanelPaintWarmup>;
  const settingsBatches: PanelWarmBatch[] = [["shelf-settings"], ["shelf-settings-pages"]];
  const ShelfWarmHost = () => {
    const shelfRef = useRef<HTMLDivElement | null>(null);
    useEffect(() => {
      const el = shelfRef.current;
      if (!el) return;
      const onInput = () => gate.noteInput();
      const onTouchStart = () => {
        gate.beginHold("shelf-touch");
        gate.noteInput();
      };
      const onTouchEnd = () => gate.endHold("shelf-touch");
      for (const type of ["pointerdown", "wheel", "keydown", "scroll"] as const) {
        el.addEventListener(type, onInput, { capture: true, passive: true });
      }
      el.addEventListener("touchstart", onTouchStart, { capture: true, passive: true });
      dom.window.addEventListener("touchend", onTouchEnd, { passive: true });
      dom.window.addEventListener("touchcancel", onTouchEnd, { passive: true });
      return () => {
        for (const type of ["pointerdown", "wheel", "keydown", "scroll"] as const) {
          el.removeEventListener(type, onInput, { capture: true });
        }
        el.removeEventListener("touchstart", onTouchStart, { capture: true });
        dom.window.removeEventListener("touchend", onTouchEnd);
        dom.window.removeEventListener("touchcancel", onTouchEnd);
        gate.endHold("shelf-touch", { cooldown: false });
      };
    }, []);
    api = usePanelPaintWarmup(true, settingsBatches, gate);
    return createElement(
      "div",
      { ref: shelfRef, className: "shelf-view" },
      createElement("div", { className: "shelf-table-view" }),
    );
  };
  const advance = (ms: number) => dom.run(() => { vi.advanceTimersByTime(ms); });
  try {
    await dom.render(createElement(ShelfWarmHost));
    const shelf = dom.container.querySelector(".shelf-view")!;
    const tableScroller = dom.container.querySelector(".shelf-table-view")!;

    // Active finger hold (`touchstart`) blocks settings warmup until `touchend`.
    await dom.dispatch(shelf, new dom.window.Event("touchstart", { bubbles: true }));
    await advance(PANEL_WARM_IDLE_DELAY_MS * 2);
    expect(api.warming("shelf-settings")).toBe(false);

    await dom.dispatch(dom.window as unknown as Element, new dom.window.Event("touchend"));
    await advance(PANEL_WARM_IDLE_DELAY_MS - 1);
    expect(api.warming("shelf-settings")).toBe(false);
    await advance(1);
    expect(api.warming("shelf-settings")).toBe(true);

    // Scroll on `.shelf-view` aborts mid-batch immediately and defers until quiet.
    await dom.dispatch(shelf, new dom.window.Event("scroll", { bubbles: false }));
    expect(api.warming("shelf-settings")).toBe(false);
    await advance(PANEL_WARM_IDLE_DELAY_MS - 1);
    expect(api.warming("shelf-settings")).toBe(false);
    await advance(1);
    expect(api.warming("shelf-settings")).toBe(true);

    // Scroll inside nested `.shelf-table-view` (linkedom walks ancestors only when `bubbles: true`) also aborts.
    await dom.dispatch(tableScroller, new dom.window.Event("scroll", { bubbles: true }));
    expect(api.warming("shelf-settings")).toBe(false);
    await advance(PANEL_WARM_IDLE_DELAY_MS);
    expect(api.warming("shelf-settings")).toBe(true);

    // `pointerdown` mid-batch also aborts immediately and defers until quiet.
    await dom.dispatch(shelf, new dom.window.Event("pointerdown", { bubbles: true }));
    expect(api.warming("shelf-settings")).toBe(false);
    await advance(PANEL_WARM_IDLE_DELAY_MS);
    expect(api.warming("shelf-settings")).toBe(true);
    await advance(2 * FRAME + panelWarmHold(settingsBatches[0]));
    expect(api.warming("shelf-settings")).toBe(false);

    await advance(PANEL_WARM_IDLE_GAP_MS);
    expect(api.warming("shelf-settings-pages")).toBe(true);
    await advance(2 * FRAME + panelWarmHold(settingsBatches[1]));
    expect(api.warming("shelf-settings-pages")).toBe(false);
  } finally {
    try { await dom.dispose(); } finally {
      gate.dispose();
      vi.useRealTimers();
    }
  }
});
