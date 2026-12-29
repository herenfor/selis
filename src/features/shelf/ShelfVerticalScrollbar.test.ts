import { createElement, useRef } from "react";
import { describe, expect, it, vi } from "vitest";
import { createReactDomHarness } from "../../test/reactDomHarness";
import { ShelfVerticalScrollbar, computeScrollbarMetrics, scrollTopForThumbTop } from "./ShelfVerticalScrollbar";

describe("ShelfVerticalScrollbar geometry (#77)", () => {
  it("reports no overflow when content fits inside the viewport", () => {
    const m = computeScrollbarMetrics({ scrollTop: 0, scrollHeight: 800, clientHeight: 800, trackHeight: 700 });
    expect(m.overflow).toBe(false);
    expect(m.thumbHeight).toBe(0);
    expect(m.maxScroll).toBe(0);
  });

  it("computes proportional thumb height, minimum floor, and end-to-end travel accurately", () => {
    const top = computeScrollbarMetrics({ scrollTop: 0, scrollHeight: 4000, clientHeight: 800, trackHeight: 700 });
    expect(top.overflow).toBe(true);
    expect(top.thumbHeight).toBe(140);
    expect(top.thumbTop).toBe(0);
    expect(top.maxTravel).toBe(560);
    expect(top.percent).toBe(0);

    const mid = computeScrollbarMetrics({ scrollTop: 1600, scrollHeight: 4000, clientHeight: 800, trackHeight: 700 });
    expect(mid.thumbTop).toBe(280);
    expect(mid.percent).toBe(50);

    const bottom = computeScrollbarMetrics({ scrollTop: 3200, scrollHeight: 4000, clientHeight: 800, trackHeight: 700 });
    expect(bottom.thumbTop).toBe(560);
    expect(bottom.percent).toBe(100);

    // Extremely long shelf still respects minimum grabbable thumb height.
    const huge = computeScrollbarMetrics({ scrollTop: 50000, scrollHeight: 200000, clientHeight: 800, trackHeight: 700 });
    expect(huge.thumbHeight).toBe(32);
    expect(huge.maxTravel).toBe(668);
  });

  it("maps dragged/clicked thumb offsets back to clamped scrollTop values", () => {
    expect(scrollTopForThumbTop(-20, 560, 3200)).toBe(0);
    expect(scrollTopForThumbTop(280, 560, 3200)).toBe(1600);
    expect(scrollTopForThumbTop(560, 560, 3200)).toBe(3200);
    expect(scrollTopForThumbTop(999, 560, 3200)).toBe(3200);
  });

  it("cleans up data-dragging and releases pointer capture when layoutKey or hidden changes mid-drag", async () => {
    const dom = createReactDomHarness({ animationFrames: false, resizeObserver: true });
    const capturedPointers = new WeakMap<Element, Set<number>>();
    const setCaptureSpy = vi.fn();
    const releaseCaptureSpy = vi.fn();

    dom.define(dom.window.HTMLElement.prototype, "scrollTop", {
      get(this: HTMLElement & { _top?: number }) { return this._top ?? 0; },
      set(this: HTMLElement & { _top?: number }, n: number) { this._top = n; },
    });
    dom.define(dom.window.HTMLElement.prototype, "scrollHeight", {
      get(this: HTMLElement) { return this.classList.contains("shelf-view") ? 4000 : 700; },
    });
    dom.define(dom.window.HTMLElement.prototype, "clientHeight", {
      get(this: HTMLElement) { return this.classList.contains("shelf-view") ? 800 : 700; },
    });
    dom.define(dom.window.HTMLElement.prototype, "offsetTop", {
      get() { return 48; },
    });
    dom.define(dom.window.HTMLElement.prototype, "setPointerCapture", {
      value(this: HTMLElement, pointerId: number) {
        let set = capturedPointers.get(this);
        if (!set) {
          set = new Set<number>();
          capturedPointers.set(this, set);
        }
        set.add(pointerId);
        setCaptureSpy(pointerId);
      },
    });
    dom.define(dom.window.HTMLElement.prototype, "hasPointerCapture", {
      value(this: HTMLElement, pointerId: number) {
        return capturedPointers.get(this)?.has(pointerId) ?? false;
      },
    });
    dom.define(dom.window.HTMLElement.prototype, "releasePointerCapture", {
      value(this: HTMLElement, pointerId: number) {
        capturedPointers.get(this)?.delete(pointerId);
        releaseCaptureSpy(pointerId);
      },
    });
    dom.rect(dom.window.HTMLElement.prototype, { top: 54, left: 0, width: 12, height: 700 });

    function Harness({ layoutKey, hidden = false }: { layoutKey: string; hidden?: boolean }) {
      const containerRef = useRef<HTMLDivElement>(null);
      return createElement(
        "div",
        null,
        createElement("div", { ref: containerRef, className: "shelf-view" }),
        createElement(ShelfVerticalScrollbar, { containerRef, layoutKey, hidden }),
      );
    }

    const dispatchPointer = (target: Element, type: string, init: { pointerId: number; clientY: number; button?: number }) => {
      const ev = Object.assign(new dom.window.Event(type, { bubbles: true, cancelable: true }), {
        button: init.button ?? 0,
        pointerId: init.pointerId,
        clientY: init.clientY,
      });
      return dom.dispatch(target, ev);
    };

    try {
      await dom.render(createElement(Harness, { layoutKey: "grid|standard|0" }));
      const scroller = dom.container.querySelector<HTMLElement>(".shelf-view")!;
      const track = dom.container.querySelector<HTMLElement>(".shelf-vscroll-track")!;
      const thumb = dom.container.querySelector<HTMLElement>(".shelf-vscroll-thumb")!;
      expect(track.dataset.overflow).toBe("true");

      // Start dragging the thumb with pointerId=7
      await dispatchPointer(thumb, "pointerdown", { pointerId: 7, clientY: 100 });
      expect(track.dataset.dragging).toBe("true");
      expect(setCaptureSpy).toHaveBeenCalledWith(7);
      expect(track.hasPointerCapture(7)).toBe(true);

      await dispatchPointer(track, "pointermove", { pointerId: 7, clientY: 240 });
      const topAfterDrag = scroller.scrollTop;
      expect(topAfterDrag).toBeGreaterThan(0);

      // Change layoutKey mid-drag without pointerup -> must clear data-dragging and release pointer capture
      await dom.render(createElement(Harness, { layoutKey: "grid|standard|1" }));
      expect(track.dataset.dragging).toBeUndefined();
      expect(releaseCaptureSpy).toHaveBeenCalledWith(7);
      expect(track.hasPointerCapture(7)).toBe(false);

      // Subsequent pointermove for stale pointerId must no longer move scrollTop
      await dispatchPointer(track, "pointermove", { pointerId: 7, clientY: 500 });
      expect(scroller.scrollTop).toBe(topAfterDrag);

      // Flipping hidden=true mid-drag also cleans data-dragging and releases pointer capture
      await dispatchPointer(thumb, "pointerdown", { pointerId: 9, clientY: 120 });
      expect(track.dataset.dragging).toBe("true");
      expect(track.hasPointerCapture(9)).toBe(true);

      await dom.render(createElement(Harness, { layoutKey: "grid|standard|1", hidden: true }));
      expect(track.dataset.dragging).toBeUndefined();
      expect(releaseCaptureSpy).toHaveBeenCalledWith(9);
      expect(track.hasPointerCapture(9)).toBe(false);
    } finally {
      await dom.dispose();
    }
  });
});
