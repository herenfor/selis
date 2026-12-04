import { createElement, useRef } from "react";
import { afterEach, describe, expect, it, vi } from "vitest";
import { createReactDomHarness } from "../../test/reactDomHarness";
import {
  computeShelfVirtualRowRange,
  resetShelfScrollMemoryForTest,
  useShelfVirtualizer,
} from "./shelfVirtualizer";
import { formatShelfDragGhostTransform, sameShelfDropTarget } from "./shelfDragController";
import { playShelfCardFlip } from "./shelfFlipController";

describe("shelfVirtualizer & Tier-0 drag/FLIP (P1-05)", () => {
  afterEach(() => {
    resetShelfScrollMemoryForTest();
    vi.unstubAllGlobals();
  });

  it("未启用虚拟化的小书架滚动期间重渲染次数严格为 0，且不调用 getComputedStyle", async () => {
    let styleCalls = 0;
    const dom = createReactDomHarness({
      animationFrames: 0,
      resizeObserver: true,
      computedStyle: (el) => {
        styleCalls += 1;
        return el.classList.contains("shelf-book-grid")
          ? { gridTemplateColumns: "120px 120px", rowGap: "20px" }
          : { zoom: "1" };
      },
    });
    dom.define(dom.window.HTMLElement.prototype, "scrollTop", {
      get(this: HTMLElement & { _top?: number }) { return this._top ?? 0; },
      set(this: HTMLElement & { _top?: number }, n: number) { this._top = n; },
    });
    dom.metrics(dom.window.HTMLElement.prototype, { clientHeight: 400 });
    dom.rect(dom.window.HTMLElement.prototype, (el) => {
      if (el.classList.contains("shelf-card")) return { top: 100, height: 100, width: 120 };
      if (el.classList.contains("shelf-book-prefix")) return { top: 80, height: 1200, width: 300 };
      return { top: 0, height: 400, width: 300 };
    });

    let renders = 0;
    function Harness() {
      renders += 1;
      const ref = useRef<HTMLDivElement>(null);
      const v = useShelfVirtualizer(ref, 12, "grid", "comfortable", 0, 40, "root|all|");
      return createElement(
        "div",
        { ref, className: "shelf-view" },
        createElement(
          "div",
          { className: "shelf-book-prefix" },
          createElement(
            "div",
            { className: "shelf-book-grid" },
            Array.from({ length: v.endIndex }, (_, i) => createElement("div", { key: i, className: "shelf-card" })),
          ),
        ),
      );
    }

    try {
      await dom.render(createElement(Harness));
      await dom.run(() => new Promise<void>((r) => setTimeout(r, 30)));
      const rendersBeforeScroll = renders;
      const styleCallsBeforeScroll = styleCalls;
      const scroller = dom.container.querySelector<HTMLElement>(".shelf-view")!;

      for (const top of [40, 120, 260, 480]) {
        scroller.scrollTop = top;
        await dom.dispatch(scroller, new dom.window.Event("scroll"));
        await dom.run(() => new Promise<void>((r) => setTimeout(r, 10)));
      }

      expect(renders).toBe(rendersBeforeScroll);
      expect(styleCalls).toBe(styleCallsBeforeScroll);
    } finally {
      await dom.dispose();
    }
  });

  it("虚拟化大书架在同一行区间内小幅滚动时 0 重渲染，跨越行边界才更新窗口", async () => {
    const dom = createReactDomHarness({
      animationFrames: 0,
      resizeObserver: true,
      computedStyle: (el) =>
        el.classList.contains("shelf-book-grid")
          ? { gridTemplateColumns: "120px 120px", rowGap: "20px" }
          : { zoom: "1" },
    });
    dom.define(dom.window.HTMLElement.prototype, "scrollTop", {
      get(this: HTMLElement & { _top?: number }) { return this._top ?? 0; },
      set(this: HTMLElement & { _top?: number }, n: number) { this._top = n; },
    });
    dom.metrics(dom.window.HTMLElement.prototype, { clientHeight: 400 });
    dom.rect(dom.window.HTMLElement.prototype, (el) => {
      if (el.classList.contains("shelf-card") && el.parentElement) {
        const idx = [...el.parentElement.children].indexOf(el);
        return { top: 100 + Math.floor(idx / 2) * 100, height: 80, width: 120 };
      }
      if (el.classList.contains("shelf-book-prefix")) return { top: 100, height: 10000, width: 300 };
      return { top: 0, height: 400, width: 300 };
    });

    let renders = 0;
    let lastStart = -1;
    function Harness() {
      renders += 1;
      const ref = useRef<HTMLDivElement>(null);
      const v = useShelfVirtualizer(ref, 200, "grid", "comfortable", 0, 40, "big|all|");
      lastStart = v.startIndex;
      return createElement(
        "div",
        { ref, className: "shelf-view" },
        createElement(
          "div",
          { className: "shelf-book-prefix" },
          createElement(
            "div",
            { className: "shelf-book-grid" },
            Array.from({ length: Math.max(2, v.endIndex - v.startIndex) }, (_, i) =>
              createElement("div", { key: i, className: "shelf-card" }),
            ),
          ),
        ),
      );
    }

    try {
      await dom.render(createElement(Harness));
      await dom.run(() => new Promise<void>((r) => setTimeout(r, 30)));
      const scroller = dom.container.querySelector<HTMLElement>(".shelf-view")!;

      // 先滚到第 10 行中段（避免停在整百像素边界上）
      scroller.scrollTop = 1210;
      await dom.dispatch(scroller, new dom.window.Event("scroll"));
      await dom.run(() => new Promise<void>((r) => setTimeout(r, 20)));
      const rendersAtRow = renders;
      const startAtRow = lastStart;
      expect(startAtRow).toBeGreaterThan(0);

      // 同一行区间内小幅滚动（1225 / 1250 / 1280），[firstRow, endRow] 不变 -> 0 重渲染
      for (const top of [1225, 1250, 1280]) {
        scroller.scrollTop = top;
        await dom.dispatch(scroller, new dom.window.Event("scroll"));
        await dom.run(() => new Promise<void>((r) => setTimeout(r, 15)));
      }
      expect(renders).toBe(rendersAtRow);

      // 跨越多行后立即更新窗口
      scroller.scrollTop = 2400;
      await dom.dispatch(scroller, new dom.window.Event("scroll"));
      await dom.run(() => new Promise<void>((r) => setTimeout(r, 20)));
      expect(lastStart).toBeGreaterThan(startAtRow);
    } finally {
      await dom.dispose();
    }
  });

  it("拖拽浮层 translate3d 格式化、落点去重与纯合成 FLIP 正常工作", () => {
    expect(formatShelfDragGhostTransform(120, 240)).toContain("translate3d(120.0px, 240.0px, 0)");
    expect(sameShelfDropTarget({ type: "book", id: "a" }, { type: "book", id: "a" })).toBe(true);
    expect(sameShelfDropTarget({ type: "book", id: "a" }, { type: "folder", id: "a" })).toBe(false);

    const range = computeShelfVirtualRowRange(200, 40, { columns: 4, rowStep: 200, contentTop: 100 }, 1500, 600);
    expect(range.isVirtual).toBe(true);
    expect(range.firstRow).toBe(5);

    const animateSpy = vi.fn(() => ({ cancel: vi.fn() }) as unknown as Animation);
    const cardA = {
      dataset: { bookId: "a" },
      getBoundingClientRect: () => ({ left: 240, top: 100, width: 120, height: 180 }),
      animate: animateSpy,
    };
    const container = {
      querySelectorAll: () => [cardA],
    } as unknown as HTMLElement;
    const settled = vi.fn();
    const anims = playShelfCardFlip(container, new Map([["b:a", { left: 100, top: 100 }]]), 220, settled);
    expect(anims).toHaveLength(1);
    expect(animateSpy).toHaveBeenCalledTimes(1);
    expect(cardA.dataset).toHaveProperty("shelfFlipActive", "true");
    anims[0].onfinish?.(new Event("finish") as AnimationPlaybackEvent);
    expect(cardA.dataset).not.toHaveProperty("shelfFlipActive");
    expect(settled).toHaveBeenCalledTimes(1);
  });

  it("卡片 FLIP 动画进行中测量网格几何不受位移污染，rowStep 与静态布局保持一致", async () => {
    const dom = createReactDomHarness();
    try {
      const container = dom.window.document.createElement("div");
      const prefix = dom.window.document.createElement("div");
      prefix.className = "shelf-book-prefix";
      const grid = dom.window.document.createElement("div");
      grid.className = "shelf-book-grid";
      const card0 = dom.window.document.createElement("div");
      card0.className = "shelf-card";
      const card1 = dom.window.document.createElement("div");
      card1.className = "shelf-card";
      grid.appendChild(card0);
      grid.appendChild(card1);
      prefix.appendChild(grid);
      container.appendChild(prefix);
      dom.window.document.body.appendChild(container);

      (dom.window as unknown as { getComputedStyle: typeof getComputedStyle }).getComputedStyle = ((el: Element) => {
        if (el === grid) {
          return { gridTemplateColumns: "200px", rowGap: "16px", gap: "16px", transform: "none" } as unknown as CSSStyleDeclaration;
        }
        return { zoom: "1", transform: "none" } as unknown as CSSStyleDeclaration;
      }) as typeof getComputedStyle;
      container.getBoundingClientRect = () => ({ top: 0, left: 0, width: 600, height: 800, right: 600, bottom: 800, x: 0, y: 0, toJSON() {} });
      prefix.getBoundingClientRect = () => ({ top: 50, left: 0, width: 600, height: 400, right: 600, bottom: 450, x: 0, y: 50, toJSON() {} });
      // 模拟 FLIP 途中两张卡片上下交叉：视觉 top 差值甚至为负 (-40px)，但卡片自身 height 仍为 180px + rowGap 16px = 196px
      card0.dataset.shelfFlipActive = "true";
      card0.getBoundingClientRect = () => ({ top: 200, left: 0, width: 200, height: 180, right: 200, bottom: 380, x: 0, y: 200, toJSON() {} });
      card1.getBoundingClientRect = () => ({ top: 160, left: 0, width: 200, height: 180, right: 200, bottom: 340, x: 0, y: 160, toJSON() {} });

      const { measureShelfGridGeometry } = await import("./shelfVirtualizer");
      const geom = measureShelfGridGeometry(container);
      expect(geom).not.toBeNull();
      expect(geom!.rowStep).toBe(196);
    } finally {
      await dom.dispose();
    }
  });
});
