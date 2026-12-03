import { expect, it, vi } from "vitest";
import { createElement } from "react";
import { createReactDomHarness } from "../test/reactDomHarness";
import { InteractionIdleGate } from "../features/reader-runtime/interactionIdleGate";
import { panelWarmHold, PANEL_WARM_IDLE_DELAY_MS, usePanelPaintWarmup, type PanelWarmBatch } from "./panelPaintWarmup";

const FRAME = 16;

it("Q5: holds after-veil batches while reading is busy and draws once it is quiet", async () => {
  vi.useFakeTimers();
  const dom = createReactDomHarness({ animationFrames: FRAME });
  let api!: ReturnType<typeof usePanelPaintWarmup>;
  let busy = true;
  const idle: PanelWarmBatch[] = [["display"]];
  const Probe = () => { api = usePanelPaintWarmup(true, [], idle, () => busy); return null; };
  const advance = (ms: number) => dom.run(() => { vi.advanceTimersByTime(ms); });
  try {
    await dom.render(createElement(Probe));
    // Several quiet periods pass while a turn is in flight: nothing is drawn.
    await advance(PANEL_WARM_IDLE_DELAY_MS * 4);
    expect(api.warming("display")).toBe(false);
    busy = false;
    await advance(PANEL_WARM_IDLE_DELAY_MS);
    expect(api.warming("display")).toBe(true);
    await advance(2 * FRAME + panelWarmHold(idle[0]));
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
  const idle: PanelWarmBatch[] = [["bookmark-pages"]];
  const Probe = () => { api = usePanelPaintWarmup(true, [], idle, gate); return null; };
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
    await advance(2 * FRAME + panelWarmHold(idle[0]));
    expect(api.warming("bookmark-pages")).toBe(false);
  } finally {
    gate.dispose();
    try { await dom.dispose(); } finally { vi.useRealTimers(); }
  }
});
