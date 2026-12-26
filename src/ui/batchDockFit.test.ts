import { readFileSync } from "node:fs";
import { resolve } from "node:path";
import { describe, expect, it } from "vitest";
import { createElement, useRef } from "react";
import { createReactDomHarness } from "../test/reactDomHarness";
import { BATCH_DOCK_GUTTER, fitBatchDock, useBatchDockFit, type BatchDockFit } from "./batchDockFit";

/** A dock whose width follows its data-fit, as the stylesheet makes it. */
function dock(widths: Record<BatchDockFit, number>): HTMLElement {
  const dataset: DOMStringMap = {};
  return {
    dataset,
    get offsetWidth() {
      return widths[(dataset.fit ?? "full") as BatchDockFit];
    },
  } as unknown as HTMLElement;
}

// Measured on native Linux, Chinese labels, nine actions.
const ZH = { full: 1043, "no-info": 931, compact: 576 };

describe("fitBatchDock", () => {
  it("keeps the full row when it fits inside the gutters", () => {
    const el = dock(ZH);
    expect(fitBatchDock(el, 1080)).toBe("full");
    expect(el.dataset.fit).toBe("full");
  });

  it("drops the count first, then goes compact", () => {
    expect(fitBatchDock(dock(ZH), 1000)).toBe("no-info");
    expect(fitBatchDock(dock(ZH), 963)).toBe("no-info");
    const el = dock(ZH);
    expect(fitBatchDock(el, 962)).toBe("compact");
    expect(el.dataset.fit).toBe("compact");
    expect(fitBatchDock(dock(ZH), 640)).toBe("compact");
  });

  it("goes back up when the window widens again", () => {
    const el = dock(ZH);
    fitBatchDock(el, 640);
    expect(fitBatchDock(el, 1280)).toBe("full");
  });

  it("releases its fit when the layout becomes inactive or unmounts", async () => {
    function Dock({ active }: { active: boolean }) {
      const ref = useRef<HTMLDivElement>(null);
      useBatchDockFit(ref, active, "actions");
      return createElement("div", { ref });
    }
    const dom = createReactDomHarness();
    let element: HTMLElement | null = null;
    try {
      await dom.render(createElement(Dock, { active: true }));
      element = dom.container.firstElementChild as HTMLElement;
      expect(element.hasAttribute("data-fit")).toBe(true);
      await dom.render(createElement(Dock, { active: false }));
      expect(dom.container.firstElementChild).toBe(element);
      expect(element.hasAttribute("data-fit")).toBe(false);
      await dom.render(createElement(Dock, { active: true }));
      expect(element.hasAttribute("data-fit")).toBe(true);
    } finally {
      await dom.dispose();
    }
    expect(element?.hasAttribute("data-fit")).toBe(false);
  });

  it("stays compact across repeated odd/even selection count updates when overflowing", async () => {
    function Dock({ count }: { count: number }) {
      const ref = useRef<HTMLDivElement>(null);
      useBatchDockFit(ref, true, `count:${count}`);
      return createElement("div", { ref });
    }
    const dom = createReactDomHarness();
    const originalInnerWidth = window.innerWidth;
    try {
      Object.defineProperty(window, "innerWidth", { value: 960, configurable: true });
      await dom.render(createElement(Dock, { count: 1 }));
      const el = dom.container.firstElementChild as HTMLElement;
      Object.defineProperty(el, "offsetWidth", {
        get() { return ZH[(el.dataset.fit ?? "full") as BatchDockFit]; },
        configurable: true,
      });
      for (const count of [1, 2, 3, 4, 5, 6]) {
        await dom.render(createElement(Dock, { count }));
        expect(el.dataset.fit, `count=${count}`).toBe("compact");
      }
    } finally {
      Object.defineProperty(window, "innerWidth", { value: originalInnerWidth, configurable: true });
      await dom.dispose();
    }
  });

  it("clamps and wraps the compact dock inside the 640px desktop minWidth gutters when all 12 actions are active", () => {
    // Measured on Windows WebView2 with 12 actions (tags + reading status + custom shelf + export + LAN + cloud).
    const zh12 = { full: 1210, "no-info": 1098, compact: 752 };
    const el = dock(zh12);
    expect(fitBatchDock(el, 640)).toBe("compact");
    expect(fitBatchDock(el, 1140)).toBe("no-info");
    expect(fitBatchDock(el, 1280)).toBe("full");

    const css = readFileSync(resolve(process.cwd(), "src/ui/shelfView/shelfBatchAndMenu.css"), "utf8");
    expect(css).toContain(`max-width: calc(100vw - ${2 * BATCH_DOCK_GUTTER}px);`);
    const actionsRule = css.slice(css.indexOf('.shelf-floating-batch-dock[data-fit="compact"] .shelf-floating-batch-actions'));
    expect(actionsRule.slice(0, 200)).toContain("flex-wrap: wrap");
  });
});
