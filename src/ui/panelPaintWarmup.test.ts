import { describe, expect, it, vi } from "vitest";
import { createElement } from "react";
import { createReactDomHarness } from "../test/reactDomHarness";
import { InteractionIdleGate } from "../features/reader-runtime/interactionIdleGate";
import {
  nextPanelWarmBatch,
  PanelPaintWarmup,
  panelWarmHold,
  PANEL_WARM_IDLE_DELAY_MS,
  PANEL_WARM_IDLE_GAP_MS,
  usePanelPaintWarmup,
  type PanelWarmBatch,
  type PanelWarmStage,
} from "./panelPaintWarmup";

const FRAME = 16;

describe("panel paint warm-up", () => {
  it("holds a batch longer the more panels it draws", () => {
    expect(panelWarmHold(["fonts"])).toBe(150);
    expect(panelWarmHold(["aa", "toc", "search", "reading", "display", "more"])).toBe(300);
  });

  it("picks the first batch with a stage not yet drawn", () => {
    const batches: PanelWarmBatch[] = [["aa", "toc"], ["aa-detailed"]];
    expect(nextPanelWarmBatch(batches, new Set<PanelWarmStage>())).toEqual(["aa", "toc"]);
    expect(nextPanelWarmBatch(batches, new Set<PanelWarmStage>(["aa", "toc"]))).toEqual(["aa-detailed"]);
    expect(nextPanelWarmBatch(batches, new Set<PanelWarmStage>(["aa", "toc", "aa-detailed"]))).toBeNull();
  });

  it("draws formerly-veil and idle batches strictly on idle, aborts on interrupt, and never warms twice in a run", async () => {
    vi.useFakeTimers();
    const dom = createReactDomHarness({ animationFrames: FRAME });
    let api!: ReturnType<typeof usePanelPaintWarmup>;
    const batches: PanelWarmBatch[] = [["aa"], ["toc"], ["reading"], ["fonts"]];
    const Probe = (props: { ready: boolean }) => {
      api = usePanelPaintWarmup(props.ready, batches.map((b) => [...b]));
      return null;
    };
    const advance = (ms: number) => dom.run(() => { vi.advanceTimersByTime(ms); });
    const drawn = () => (["aa", "toc", "reading", "fonts"] as const).filter((s) => api.warming(s));
    const hold = (batch: PanelWarmBatch) => 2 * FRAME + panelWarmHold(batch);
    try {
      await dom.render(createElement(Probe, { ready: false }));
      expect(drawn()).toEqual([]);

      // No uninterruptible veil path: ready=true waits for quiet idle delay before warming "aa".
      await dom.render(createElement(Probe, { ready: true }));
      expect(drawn()).toEqual([]);
      await advance(PANEL_WARM_IDLE_DELAY_MS - 1);
      expect(drawn()).toEqual([]);
      await advance(1);
      expect(drawn()).toEqual(["aa"]);

      // Interrupt mid-batch aborts immediately and defers for the quiet delay.
      await dom.run(() => api.interrupt());
      expect(drawn()).toEqual([]);
      await advance(PANEL_WARM_IDLE_DELAY_MS - 1);
      expect(drawn()).toEqual([]);
      await advance(1);
      expect(drawn()).toEqual(["aa"]);

      // Completes "aa", observes idle gap, then warms "toc", "reading", "fonts".
      await advance(hold(batches[0]));
      expect(drawn()).toEqual([]);
      await advance(PANEL_WARM_IDLE_GAP_MS - 1);
      expect(drawn()).toEqual([]);
      await advance(1);
      expect(drawn()).toEqual(["toc"]);
      await advance(hold(batches[1]));
      expect(drawn()).toEqual([]);
      await advance(PANEL_WARM_IDLE_GAP_MS);
      expect(drawn()).toEqual(["reading"]);
      await advance(hold(batches[2]));
      expect(drawn()).toEqual([]);
      await advance(PANEL_WARM_IDLE_GAP_MS);
      expect(drawn()).toEqual(["fonts"]);
      await advance(hold(batches[3]));
      expect(drawn()).toEqual([]);

      // Drawn batches are not drawn again in this run.
      await dom.render(createElement(Probe, { ready: false }));
      await dom.render(createElement(Probe, { ready: true }));
      await advance(5000);
      expect(drawn()).toEqual([]);
    } finally {
      await dom.dispose();
      vi.useRealTimers();
    }
  });

  it("defers and aborts warming on InteractionIdleGate holds and inputs without disposing the shared gate", async () => {
    vi.useFakeTimers();
    const dom = createReactDomHarness({ animationFrames: FRAME });
    const gate = new InteractionIdleGate();
    let api!: ReturnType<typeof usePanelPaintWarmup>;
    const batches: PanelWarmBatch[] = [["aa-detailed"], ["more"]];
    const Probe = (props: { ready: boolean }) => {
      api = usePanelPaintWarmup(props.ready, batches, gate);
      return null;
    };
    const advance = (ms: number) => dom.run(() => { vi.advanceTimersByTime(ms); });
    const hold = (batch: PanelWarmBatch) => 2 * FRAME + panelWarmHold(batch);
    try {
      gate.beginHold("opening-anim");
      await dom.render(createElement(Probe, { ready: true }));
      await advance(PANEL_WARM_IDLE_DELAY_MS * 3);
      expect(api.warming("aa-detailed")).toBe(false);

      await dom.run(() => gate.endHold("opening-anim"));
      await advance(PANEL_WARM_IDLE_DELAY_MS - 1);
      expect(api.warming("aa-detailed")).toBe(false);
      await advance(1);
      expect(api.warming("aa-detailed")).toBe(true);

      await dom.run(() => gate.noteInput());
      expect(api.warming("aa-detailed")).toBe(false);
      await advance(PANEL_WARM_IDLE_DELAY_MS);
      expect(api.warming("aa-detailed")).toBe(true);
      await advance(hold(batches[0]));
      expect(api.warming("aa-detailed")).toBe(false);

      await advance(PANEL_WARM_IDLE_GAP_MS);
      expect(api.warming("more")).toBe(true);
      await advance(hold(batches[1]));
      expect(api.warming("more")).toBe(false);

      await dom.dispose();
      expect(gate.isBusy()).toBe(false);
    } finally {
      gate.dispose();
      vi.useRealTimers();
    }
  });

  it("hosts a warm-up instance inert and hidden from assistive tech, and adds nothing when inactive", async () => {
    const dom = createReactDomHarness();
    try {
      await dom.render(createElement(PanelPaintWarmup, { active: true, children: createElement("input", { id: "probe" }) }));
      const host = dom.container.querySelector(".panel-paint-warmup");
      expect(host?.hasAttribute("inert")).toBe(true);
      expect(host?.getAttribute("aria-hidden")).toBe("true");
      await dom.render(createElement(PanelPaintWarmup, { active: false, children: createElement("input", { id: "probe" }) }));
      expect(dom.container.querySelector(".panel-paint-warmup")).toBeNull();
      expect(dom.container.querySelector("#probe")?.parentElement).toBe(dom.container);
    } finally {
      await dom.dispose();
    }
  });
});
