import { createElement, useRef } from "react";
import { describe, expect, it, vi } from "vitest";
import { createReactDomHarness } from "../test/reactDomHarness";
import type { TocNode } from "../core/types";
import {
  DEFAULT_MIN_THUMB_PX,
  TOUCH_MIN_THUMB_PX,
  computeScrollbarMetrics,
  scrollTopForThumbTop,
} from "./controls/verticalScrollbarMath";
import { SidebarTocScrollbar, findTocRowIndexAtOffset, type TocScrollbarLabelResolver } from "./SidebarTocScrollbar";
import { SidebarDrawer, type SidebarDrawerProps } from "./SidebarDrawer";
import { createSidebarNavigationMemory, installSidebarSwipe } from "./sidebarSwipe";
import { indexToc, tocOffsets, visibleTocRows } from "./sidebarToc";

function installPointerCaptureMock(dom: ReturnType<typeof createReactDomHarness>) {
  const captured = new WeakMap<Element, Set<number>>();
  const setCaptureSpy = vi.fn();
  const releaseCaptureSpy = vi.fn();

  dom.define(dom.window.HTMLElement.prototype, "setPointerCapture", {
    value(this: HTMLElement, pointerId: number) {
      let set = captured.get(this);
      if (!set) {
        set = new Set<number>();
        captured.set(this, set);
      }
      set.add(pointerId);
      setCaptureSpy(pointerId);
    },
  });
  dom.define(dom.window.HTMLElement.prototype, "hasPointerCapture", {
    value(this: HTMLElement, pointerId: number) {
      return captured.get(this)?.has(pointerId) ?? false;
    },
  });
  dom.define(dom.window.HTMLElement.prototype, "releasePointerCapture", {
    value(this: HTMLElement, pointerId: number) {
      captured.get(this)?.delete(pointerId);
      releaseCaptureSpy(pointerId);
    },
  });

  return { setCaptureSpy, releaseCaptureSpy };
}

function dispatchPointer(
  dom: ReturnType<typeof createReactDomHarness>,
  target: Element,
  type: string,
  init: { pointerId: number; clientY: number; clientX?: number; button?: number },
) {
  const ev = Object.assign(new dom.window.Event(type, { bubbles: true, cancelable: true }), {
    button: init.button ?? 0,
    pointerId: init.pointerId,
    clientX: init.clientX ?? 0,
    clientY: init.clientY,
  });
  return dom.dispatch(target, ev).then(() => ev);
}

describe("verticalScrollbarMath shared geometry (#84)", () => {
  it("supports configurable minThumbHeight and overflowThresholdPx", () => {
    // At exact 8px threshold, TOC scrollbar stays hidden.
    expect(
      computeScrollbarMetrics({
        scrollTop: 0,
        scrollHeight: 608,
        clientHeight: 600,
        trackHeight: 592,
        overflowThresholdPx: 8,
      }).overflow,
    ).toBe(false);

    // At 9px overflow, TOC scrollbar activates.
    expect(
      computeScrollbarMetrics({
        scrollTop: 0,
        scrollHeight: 609,
        clientHeight: 600,
        trackHeight: 592,
        overflowThresholdPx: 8,
      }).overflow,
    ).toBe(true);

    // Huge 5,000-chapter list respects touch (44px) vs pointer (32px) min thumb height.
    const pointerHuge = computeScrollbarMetrics({
      scrollTop: 40000,
      scrollHeight: 160000,
      clientHeight: 600,
      trackHeight: 592,
      minThumbHeight: DEFAULT_MIN_THUMB_PX,
    });
    expect(pointerHuge.thumbHeight).toBe(32);
    expect(pointerHuge.maxTravel).toBe(560);

    const touchHuge = computeScrollbarMetrics({
      scrollTop: 40000,
      scrollHeight: 160000,
      clientHeight: 600,
      trackHeight: 592,
      minThumbHeight: TOUCH_MIN_THUMB_PX,
    });
    expect(touchHuge.thumbHeight).toBe(44);
    expect(touchHuge.maxTravel).toBe(548);

    // Never exceeds track height even in tiny panes.
    const tiny = computeScrollbarMetrics({
      scrollTop: 0,
      scrollHeight: 1000,
      clientHeight: 30,
      trackHeight: 24,
      minThumbHeight: 44,
    });
    expect(tiny.thumbHeight).toBe(24);
    expect(tiny.maxTravel).toBe(0);
  });

  it("maps thumb top back to clamped scrollTop safely", () => {
    expect(scrollTopForThumbTop(-10, 500, 10000)).toBe(0);
    expect(scrollTopForThumbTop(250, 500, 10000)).toBe(5000);
    expect(scrollTopForThumbTop(600, 500, 10000)).toBe(10000);
    expect(scrollTopForThumbTop(Number.NaN, 500, 10000)).toBe(0);
    expect(scrollTopForThumbTop(100, 0, 10000)).toBe(0);
  });
});

describe("findTocRowIndexAtOffset binary search", () => {
  it("locates row indices in O(log N) across uniform and variable heights", () => {
    expect(findTocRowIndexAtOffset([0], 10)).toBe(-1);

    const variableOffsets = [0, 40, 72, 104, 150];
    expect(findTocRowIndexAtOffset(variableOffsets, -5)).toBe(0);
    expect(findTocRowIndexAtOffset(variableOffsets, 0)).toBe(0);
    expect(findTocRowIndexAtOffset(variableOffsets, 39.9)).toBe(0);
    expect(findTocRowIndexAtOffset(variableOffsets, 40)).toBe(1);
    expect(findTocRowIndexAtOffset(variableOffsets, 71.9)).toBe(1);
    expect(findTocRowIndexAtOffset(variableOffsets, 72)).toBe(2);
    expect(findTocRowIndexAtOffset(variableOffsets, 104)).toBe(3);
    expect(findTocRowIndexAtOffset(variableOffsets, 150)).toBe(3);
    expect(findTocRowIndexAtOffset(variableOffsets, 999)).toBe(3);

    const bigToc: TocNode[] = Array.from({ length: 2210 }, (_, i) => ({
      label: `第${i + 1}章 章节名`,
      href: `ch${i + 1}.xhtml`,
      children: [],
    }));
    const rows = visibleTocRows(indexToc(bigToc), new Set(), "");
    const offsets = tocOffsets(rows, [32, 32, 32, 32]);
    expect(findTocRowIndexAtOffset(offsets, 0)).toBe(0);
    expect(findTocRowIndexAtOffset(offsets, 1233 * 32 + 5)).toBe(1233);
    expect(findTocRowIndexAtOffset(offsets, 2209 * 32 + 31)).toBe(2209);
  });
});

describe("SidebarTocScrollbar interactions & ergonomics (#84)", () => {
  function createHarness(options: {
    scrollHeight: number;
    clientHeight: number;
    trackHeight?: number;
    coarse?: boolean;
  }) {
    const dom = createReactDomHarness({
      animationFrames: false,
      resizeObserver: true,
      matchMedia: (query) => Boolean(options.coarse && query.includes("coarse")),
    });
    const capture = installPointerCaptureMock(dom);
    const trackHeight = options.trackHeight ?? options.clientHeight - 8;

    dom.define(dom.window.HTMLElement.prototype, "scrollTop", {
      get(this: HTMLElement & { _top?: number }) { return this._top ?? 0; },
      set(this: HTMLElement & { _top?: number }, value: number) { this._top = value; },
    });
    dom.define(dom.window.HTMLElement.prototype, "scrollHeight", {
      get(this: HTMLElement) { return this.classList.contains("sidebar-toc-pane") ? options.scrollHeight : trackHeight; },
    });
    dom.define(dom.window.HTMLElement.prototype, "clientHeight", {
      get(this: HTMLElement) {
        if (this.classList.contains("sidebar-toc-pane")) return options.clientHeight;
        if (this.classList.contains("sidebar-toc-vscroll-track")) return trackHeight;
        return 0;
      },
    });
    dom.define(dom.window.HTMLElement.prototype, "offsetHeight", {
      get(this: HTMLElement) { return this.classList.contains("sidebar-toc-vscroll-bubble") ? 40 : 0; },
    });
    dom.define(dom.window.HTMLElement.prototype, "offsetTop", {
      get() { return 0; },
    });
    dom.rect(dom.window.HTMLElement.prototype, { top: 4, left: 0, width: options.coarse ? 36 : 16, height: trackHeight });

    return { dom, ...capture };
  }

  it("stays aria-hidden when scrollHeight <= clientHeight + 8", async () => {
    const { dom } = createHarness({ scrollHeight: 608, clientHeight: 600 });
    function Demo() {
      const ref = useRef<HTMLDivElement>(null);
      return createElement(
        "div",
        null,
        createElement("div", { ref, className: "sidebar-toc-pane" }),
        createElement(SidebarTocScrollbar, { containerRef: ref, live: true }),
      );
    }
    try {
      await dom.render(createElement(Demo));
      const track = dom.container.querySelector<HTMLElement>(".sidebar-toc-vscroll-track")!;
      expect(track.getAttribute("aria-hidden")).toBe("true");
      expect(track.dataset.overflow).toBeUndefined();
      expect(track.dataset.visible).toBeUndefined();
    } finally {
      await dom.dispose();
    }
  });

  it("shows briefly on open, fades after 1500ms, and enforces 44px touch vs 32px pointer min thumb", async () => {
    vi.useFakeTimers();
    const { dom } = createHarness({ scrollHeight: 160000, clientHeight: 600, trackHeight: 592, coarse: false });
    function Demo({ touch }: { touch?: boolean }) {
      const ref = useRef<HTMLDivElement>(null);
      return createElement(
        "div",
        null,
        createElement("div", { ref, className: "sidebar-toc-pane" }),
        createElement(SidebarTocScrollbar, { containerRef: ref, live: true, touch }),
      );
    }
    try {
      await dom.render(createElement(Demo, { touch: false }));
      const track = dom.container.querySelector<HTMLElement>(".sidebar-toc-vscroll-track")!;
      const thumb = dom.container.querySelector<HTMLElement>(".sidebar-toc-vscroll-thumb")!;
      expect(track.getAttribute("aria-hidden")).toBeNull();
      expect(track.dataset.overflow).toBe("true");
      expect(track.dataset.visible).toBe("true");
      expect(thumb.style.height).toBe("32px");

      await dom.run(() => { vi.advanceTimersByTime(1499); });
      expect(track.dataset.visible).toBe("true");
      await dom.run(() => { vi.advanceTimersByTime(1); });
      expect(track.dataset.visible).toBeUndefined();

      // Switch to touch mode -> 44px minimum thumb height.
      await dom.render(createElement(Demo, { touch: true }));
      expect(thumb.style.height).toBe("44px");
    } finally {
      await dom.dispose();
      vi.useRealTimers();
    }
  });

  it("drags 1:1 with pointer capture, updates scrub bubble with zero React re-renders, and cleans up mid-drag", async () => {
    vi.useFakeTimers();
    const { dom, setCaptureSpy, releaseCaptureSpy } = createHarness({
      scrollHeight: 70720,
      clientHeight: 600,
      trackHeight: 592,
      coarse: true,
    });
    let renderCount = 0;
    const resolveLabel: TocScrollbarLabelResolver = (scrollTop) => {
      const chapter = Math.min(2210, Math.max(1, Math.floor(scrollTop / 32) + 1));
      return { title: `第${chapter}章 章节名`, indexText: `${chapter} / 2210` };
    };

    function Demo({ live = true, layoutKey = "v1" }: { live?: boolean; layoutKey?: string }) {
      renderCount += 1;
      const ref = useRef<HTMLDivElement>(null);
      return createElement(
        "div",
        null,
        createElement("div", { ref, className: "sidebar-toc-pane" }),
        createElement(SidebarTocScrollbar, {
          containerRef: ref,
          live,
          layoutKey,
          resolveLabel,
        }),
      );
    }

    try {
      await dom.render(createElement(Demo));
      const scroller = dom.container.querySelector<HTMLElement>(".sidebar-toc-pane")!;
      const track = dom.container.querySelector<HTMLElement>(".sidebar-toc-vscroll-track")!;
      const thumb = dom.container.querySelector<HTMLElement>(".sidebar-toc-vscroll-thumb")!;
      const bubble = dom.container.querySelector<HTMLElement>(".sidebar-toc-vscroll-bubble")!;
      const bubbleTitle = dom.container.querySelector<HTMLElement>(".sidebar-toc-vscroll-bubble-title")!;
      const bubbleIndex = dom.container.querySelector<HTMLElement>(".sidebar-toc-vscroll-bubble-index")!;

      expect(track.getAttribute("role")).toBe("scrollbar");
      expect(track.getAttribute("aria-orientation")).toBe("vertical");
      expect(track.getAttribute("aria-valuemin")).toBe("0");
      expect(track.getAttribute("aria-valuemax")).toBe("100");
      expect(track.getAttribute("data-sheet-drag")).toBe("off");
      expect(thumb.getAttribute("data-sheet-drag")).toBe("off");
      expect(thumb.style.height).toBe("44px");

      const rendersBeforeDrag = renderCount;

      // Tap mid-track -> immediately jumps scrollTop & starts dragging + shows preview bubble.
      await dispatchPointer(dom, track, "pointerdown", { pointerId: 11, clientY: 300 });
      expect(track.dataset.dragging).toBe("true");
      expect(track.dataset.visible).toBe("true");
      expect(setCaptureSpy).toHaveBeenCalledWith(11);
      expect(scroller.scrollTop).toBeGreaterThan(20000);
      expect(bubble.dataset.visible).toBe("true");
      expect(bubbleIndex.textContent).toContain("/ 2210");
      expect(bubble.style.transform).toMatch(/^translate3d\(0, \d+px, 0\)$/);

      // Stays visible while dragging even past the 1500ms idle fade timer.
      await dom.run(() => { vi.advanceTimersByTime(3000); });
      expect(track.dataset.visible).toBe("true");

      // Scrub to near bottom across several pointermove events with ZERO React re-renders.
      for (const y of [360, 420, 500, 590]) {
        await dispatchPointer(dom, track, "pointermove", { pointerId: 11, clientY: y });
      }
      expect(renderCount).toBe(rendersBeforeDrag);
      expect(scroller.scrollTop).toBeCloseTo(70720 - 600, 0);
      expect(bubbleTitle.textContent).toMatch(/^第\d+章 章节名$/);
      // At bottom, thumbTop = 548, thumbHeight = 44 -> center = 570; 40px bubble centers at 550 (<= maxBubbleY 552).
      expect(bubble.style.transform).toBe("translate3d(0, 550px, 0)");

      // Release -> clears dragging, hides bubble, releases capture, fades out after 1500ms.
      await dispatchPointer(dom, track, "pointerup", { pointerId: 11, clientY: 590 });
      expect(track.dataset.dragging).toBeUndefined();
      expect(bubble.dataset.visible).toBeUndefined();
      expect(releaseCaptureSpy).toHaveBeenCalledWith(11);
      await dom.run(() => { vi.advanceTimersByTime(1500); });
      expect(track.dataset.visible).toBeUndefined();

      // Flipping live=false mid-drag cleans up cleanly.
      await dispatchPointer(dom, thumb, "pointerdown", { pointerId: 19, clientY: 200 });
      expect(track.dataset.dragging).toBe("true");
      await dom.render(createElement(Demo, { live: false }));
      expect(track.dataset.dragging).toBeUndefined();
      expect(bubble.dataset.visible).toBeUndefined();
      expect(releaseCaptureSpy).toHaveBeenCalledWith(19);
    } finally {
      await dom.dispose();
      vi.useRealTimers();
    }
  });

  it("stops pointerdown/touchstart propagation and never triggers sidebarSwipe tab switches", async () => {
    const { dom } = createHarness({ scrollHeight: 4000, clientHeight: 600, trackHeight: 592, coarse: true });
    const parentPointerDown = vi.fn();
    const parentTouchStart = vi.fn();
    const onSwipeTab = vi.fn();

    function Demo() {
      const ref = useRef<HTMLDivElement>(null);
      return createElement(
        "div",
        { className: "sidebar-body" },
        createElement(
          "div",
          { className: "sidebar-track" },
          createElement(
            "div",
            {
              className: "sidebar-toc-tab",
              onPointerDown: parentPointerDown,
              onTouchStart: parentTouchStart,
            },
            createElement("div", { ref, className: "sidebar-toc-pane" }),
            createElement(SidebarTocScrollbar, { containerRef: ref, live: true }),
          ),
        ),
      );
    }

    let swipe: { dispose(): void } | undefined;
    try {
      await dom.render(createElement(Demo));
      const viewport = dom.container.querySelector<HTMLElement>(".sidebar-body")!;
      const swipeTrack = dom.container.querySelector<HTMLElement>(".sidebar-track")!;
      dom.define(dom.window, "getSelection", { value: () => null, writable: true });
      dom.metrics(viewport, { clientWidth: 360 });
      swipe = installSidebarSwipe(viewport, swipeTrack, 0, onSwipeTab, 3);

      const sbTrack = dom.container.querySelector<HTMLElement>(".sidebar-toc-vscroll-track")!;
      const sbThumb = dom.container.querySelector<HTMLElement>(".sidebar-toc-vscroll-thumb")!;

      const pdEvent = await dispatchPointer(dom, sbThumb, "pointerdown", { pointerId: 3, clientY: 100 });
      expect(pdEvent.defaultPrevented).toBe(true);
      expect(parentPointerDown).not.toHaveBeenCalled();

      const touchStart = Object.assign(new dom.window.Event("touchstart", { bubbles: true, cancelable: true }), {
        touches: [{ clientX: 340, clientY: 200 }],
      });
      await dom.dispatch(sbThumb, touchStart);
      expect(parentTouchStart).not.toHaveBeenCalled();

      // Even if a horizontal touchmove follows, sidebarSwipe never moves the track or switches tab.
      const touchMove = Object.assign(new dom.window.Event("touchmove", { bubbles: true, cancelable: true }), {
        touches: [{ clientX: 120, clientY: 200 }],
      });
      await dom.dispatch(sbTrack, touchMove);
      const touchEnd = Object.assign(new dom.window.Event("touchend", { bubbles: true, cancelable: true }), {
        touches: [],
        changedTouches: [{ clientX: 120, clientY: 200 }],
      });
      await dom.dispatch(sbTrack, touchEnd);
      expect(onSwipeTab).not.toHaveBeenCalled();
      expect(swipeTrack.style.transform).toBe("translate3d(0px, 0, 0)");
    } finally {
      swipe?.dispose();
      await dom.dispose();
    }
  });

  it("integrates with SidebarDrawer: dock-left inset, live 2210-chapter scrub bubble, and zero per-scroll ResizeObserver/getComputedStyle thrash", async () => {
    const toc: TocNode[] = Array.from({ length: 2210 }, (_, i) => ({
      label: `第${i + 1}章 章节名`,
      href: `c${i}.xhtml`,
      children: [],
    }));
    const paneHeight = 600;
    const rowHeight = 32;
    const totalScrollHeight = toc.length * rowHeight + 16;

    const getStyle = vi.fn(() => ({ height: `${rowHeight}px`, boxSizing: "border-box", transform: "none" }));
    const dom = createReactDomHarness({
      animationFrames: 0,
      computedStyle: getStyle,
      matchMedia: () => false,
    });
    installPointerCaptureMock(dom);

    // Instrument ResizeObserver creation & disconnect counts to verify zero per-scroll teardown.
    let roCreated = 0;
    let roDisconnected = 0;
    class CountingResizeObserver {
      constructor() { roCreated += 1; }
      observe() {}
      unobserve() {}
      disconnect() { roDisconnected += 1; }
    }
    vi.stubGlobal("ResizeObserver", CountingResizeObserver);
    dom.define(dom.window, "ResizeObserver", { value: CountingResizeObserver, writable: true });

    dom.define(dom.window.HTMLElement.prototype, "scrollTop", {
      get(this: HTMLElement & { _top?: number }) { return this._top ?? 0; },
      set(this: HTMLElement & { _top?: number }, value: number) { this._top = value; },
    });
    dom.define(dom.window.HTMLElement.prototype, "scrollHeight", {
      get(this: HTMLElement) { return this.classList.contains("sidebar-toc-pane") ? totalScrollHeight : paneHeight; },
    });
    dom.define(dom.window.HTMLElement.prototype, "clientHeight", {
      get(this: HTMLElement) {
        if (this.classList.contains("sidebar-toc-pane")) return paneHeight;
        if (this.classList.contains("sidebar-toc-vscroll-track")) return paneHeight - 8;
        return 0;
      },
    });
    dom.define(dom.window.HTMLElement.prototype, "offsetHeight", {
      get(this: HTMLElement) { return this.classList.contains("sidebar-toc-vscroll-bubble") ? 40 : 0; },
    });
    dom.define(dom.window.HTMLElement.prototype, "offsetTop", {
      get(this: HTMLElement) { return this.classList.contains("sidebar-toc-branch") ? 8 : 44; },
    });
    dom.rect(dom.window.HTMLElement.prototype, { top: 48, left: 0, width: 16, height: paneHeight - 8 });

    const memory = createSidebarNavigationMemory();
    const baseProps: SidebarDrawerProps = {
      open: true,
      navigationMemory: memory,
      side: "left",
      activeTab: "toc",
      onTabChange: vi.fn(),
      mode: "docked",
      resizable: true,
      onModeChange: vi.fn(),
      onClose: vi.fn(),
      toc,
      activeHref: "c0.xhtml",
      onNavigateToc: vi.fn(),
      bookmarks: [],
      onSelectBookmark: vi.fn(),
      notes: [],
      onNavigateNote: vi.fn(),
    };

    try {
      await dom.render(createElement(SidebarDrawer, baseProps));
      const pane = dom.container.querySelector<HTMLElement>(".sidebar-toc-pane")!;
      const sbTrack = dom.container.querySelector<HTMLElement>(".sidebar-toc-vscroll-track")!;
      const bubbleTitle = dom.container.querySelector<HTMLElement>(".sidebar-toc-vscroll-bubble-title")!;
      const bubbleIndex = dom.container.querySelector<HTMLElement>(".sidebar-toc-vscroll-bubble-index")!;

      // Docked-left resizable drawer offsets scrollbar away from .sidebar-dock-resize.
      expect(sbTrack.classList.contains("is-dock-inset")).toBe(true);

      // Right-side dock or overlay does not add .is-dock-inset.
      await dom.render(createElement(SidebarDrawer, { ...baseProps, side: "right" }));
      expect(sbTrack.classList.contains("is-dock-inset")).toBe(false);
      await dom.render(createElement(SidebarDrawer, { ...baseProps, side: "left", mode: "overlay" }));
      expect(sbTrack.classList.contains("is-dock-inset")).toBe(false);
      await dom.render(createElement(SidebarDrawer, baseProps));
      expect(sbTrack.classList.contains("is-dock-inset")).toBe(true);

      // Verify SidebarTocList does NOT recreate ResizeObserver or call getComputedStyle while scrolling.
      const roCreatedBeforeScroll = roCreated;
      const roDisconnectedBeforeScroll = roDisconnected;
      const getStyleBeforeScroll = getStyle.mock.calls.length;

      for (let step = 1; step <= 12; step++) {
        pane.scrollTop = step * 4800;
        await dom.dispatch(pane, new dom.window.Event("scroll"));
        await dom.run(() => new Promise<void>((resolve) => setTimeout(resolve, 5)));
      }
      // Confirm virtual window genuinely shifted deep into the 2210-chapter list.
      const renderedKeys = Array.from(pane.querySelectorAll<HTMLElement>("[data-toc-key]"), (el) => Number(el.dataset.tocKey));
      expect(renderedKeys.length).toBeGreaterThan(0);
      expect(renderedKeys[0]).toBeGreaterThan(1700);
      expect(roCreated).toBe(roCreatedBeforeScroll);
      expect(roDisconnected).toBe(roDisconnectedBeforeScroll);
      expect(getStyle.mock.calls.length).toBe(getStyleBeforeScroll);

      // Scrub end-to-end via scrollbar and verify live chapter preview bubble resolves via tocOffsets.
      await dispatchPointer(dom, sbTrack, "pointerdown", { pointerId: 21, clientY: 48 }); // top
      expect(bubbleTitle.textContent).toBe("第1章 章节名");
      expect(bubbleIndex.textContent).toBe("1 / 2210");

      await dispatchPointer(dom, sbTrack, "pointermove", { pointerId: 21, clientY: 48 + 296 }); // middle
      expect(bubbleIndex.textContent).toMatch(/^\d+ \/ 2210$/);
      const midChapter = Number(bubbleIndex.textContent!.split(" / ")[0]);
      expect(midChapter).toBeGreaterThan(900);
      expect(midChapter).toBeLessThan(1300);

      await dispatchPointer(dom, sbTrack, "pointermove", { pointerId: 21, clientY: 48 + 592 }); // bottom
      expect(bubbleTitle.textContent).toBe("第2210章 章节名");
      expect(bubbleIndex.textContent).toBe("2210 / 2210");

      await dispatchPointer(dom, sbTrack, "pointerup", { pointerId: 21, clientY: 48 + 592 });
    } finally {
      await dom.dispose();
    }
  });
});
