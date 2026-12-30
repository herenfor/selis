import { createElement, useRef } from "react";
import { afterEach, describe, expect, it, vi } from "vitest";
import { createReactDomHarness } from "../../test/reactDomHarness";
import {
  computeAnchoredScroll,
  computeAnchoredScrollTop,
  computeShelfVirtualRowRange,
  resetShelfScrollMemoryForTest,
  useShelfVirtualizer,
} from "./shelfVirtualizer";
import { SidebarMotionController } from "./sidebarMotion";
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

  it("深滚（scrollTop=1600px, firstRow>0）列数切换时锚定首可见书卡索引，避免落定后卡片跳槽", async () => {
    // 1. 纯函数验证：6 -> 7 列时保持首可见项索引停留在视口首行，浅滚（firstRow=0）保持 scrollTop 不变
    const prevGeom = { columns: 6, rowStep: 300, contentTop: 100 };
    const nextGeom = { columns: 7, rowStep: 300, contentTop: 100 };
    // scrollTop=1600 -> relativeTop=1500 -> visibleRow=5 -> anchorItemIndex=30 -> 7 列下 row=floor(30/7)=4 -> scrollTop=1300
    const anchored = computeAnchoredScrollTop(prevGeom, nextGeom, 120, 40, 1600, 800);
    expect(anchored).toBe(1300);
    const anchoredVisibleRow = Math.floor((anchored! - nextGeom.contentTop) / nextGeom.rowStep);
    expect(anchoredVisibleRow * nextGeom.columns).toBeLessThanOrEqual(30);
    expect((anchoredVisibleRow + 1) * nextGeom.columns).toBeGreaterThan(30);
    // 浅滚（firstRow === 0）不扰动 scrollTop
    expect(computeAnchoredScrollTop(prevGeom, nextGeom, 120, 40, 650, 800)).toBeNull();

    // 2. Hook 集成验证：scrollTop=1600px 下 remeasure() 切换 6 -> 7 列，锚定项保持在视口首行且再次 remeasure 零跳变
    let activeCols = 6;
    const dom = createReactDomHarness({
      animationFrames: 0,
      resizeObserver: true,
      computedStyle: (el) =>
        el.classList.contains("shelf-book-grid")
          ? { gridTemplateColumns: Array.from({ length: activeCols }, () => "140px").join(" "), rowGap: "20px" }
          : { zoom: "1" },
    });
    dom.define(dom.window.HTMLElement.prototype, "scrollTop", {
      get(this: HTMLElement & { _top?: number }) { return this._top ?? 0; },
      set(this: HTMLElement & { _top?: number }, n: number) { this._top = n; },
    });
    dom.metrics(dom.window.HTMLElement.prototype, { clientHeight: 800 });
    dom.rect(dom.window.HTMLElement.prototype, (el) => {
      if (el.classList.contains("shelf-card") && el.parentElement) {
        const idx = [...el.parentElement.children].indexOf(el);
        const row = Math.floor(idx / activeCols);
        return { top: 100 + row * 300, height: 280, width: 140 };
      }
      if (el.classList.contains("shelf-book-prefix")) {
        const scroller = el.parentElement as (HTMLElement & { _top?: number }) | null;
        return { top: 100 - (scroller?._top ?? 0), height: 6000, width: 1000 };
      }
      return { top: 0, height: 800, width: 1000 };
    });

    let latest: ReturnType<typeof useShelfVirtualizer> | null = null;
    function Harness() {
      const ref = useRef<HTMLDivElement>(null);
      const v = useShelfVirtualizer(ref, 120, "grid", "standard", 0, 40, "deep|all|");
      latest = v;
      return createElement(
        "div",
        { ref, className: "shelf-view" },
        createElement(
          "div",
          { className: "shelf-book-prefix" },
          createElement(
            "div",
            { className: "shelf-book-grid" },
            Array.from({ length: Math.max(activeCols * 2, v.endIndex - v.startIndex) }, (_, i) =>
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

      scroller.scrollTop = 1600;
      await dom.dispatch(scroller, new dom.window.Event("scroll"));
      await dom.run(() => new Promise<void>((r) => setTimeout(r, 30)));

      expect(latest!.gridGeometry?.columns).toBe(6);
      expect(latest!.topPadding).toBeGreaterThan(0);
      const prevVisibleRow = Math.floor((scroller.scrollTop - latest!.gridGeometry!.contentTop) / latest!.gridGeometry!.rowStep);
      const anchorItem = prevVisibleRow * 6;
      expect(anchorItem).toBe(30);

      // 模拟侧栏关闭列数 6 -> 7 后 remeasure()
      activeCols = 7;
      await dom.run(() => { latest!.remeasure(); });
      await dom.run(() => new Promise<void>((r) => setTimeout(r, 30)));

      expect(latest!.gridGeometry?.columns).toBe(7);
      expect(scroller.scrollTop).toBe(1300);
      const newVisibleRow = Math.floor((scroller.scrollTop - latest!.gridGeometry!.contentTop) / latest!.gridGeometry!.rowStep);
      const topRowStart = newVisibleRow * 7;
      const topRowEnd = topRowStart + 7;
      expect(anchorItem).toBeGreaterThanOrEqual(topRowStart);
      expect(anchorItem).toBeLessThan(topRowEnd);
      // 首可见项索引仍落在渲染切片内，且无额外二次跳变
      expect(anchorItem).toBeGreaterThanOrEqual(latest!.startIndex);
      expect(anchorItem).toBeLessThan(latest!.endIndex);

      const settledStart = latest!.startIndex;
      const settledTop = scroller.scrollTop;
      await dom.run(() => { latest!.remeasure(); });
      await dom.run(() => new Promise<void>((r) => setTimeout(r, 30)));
      expect(latest!.startIndex).toBe(settledStart);
      expect(scroller.scrollTop).toBe(settledTop);
    } finally {
      await dom.dispose();
    }
  });

  it("连续往返切换列数（6 → 7 → 6）保留锚定项与行内偏移不向上漂移，仅在用户主动滚动后重置", async () => {
    const geom6 = { columns: 6, rowStep: 300, contentTop: 100 };
    const geom7 = { columns: 7, rowStep: 300, contentTop: 100 };

    // 1. 纯函数验证：6 -> 7 -> 6 精确往返，含小数行内偏移与中间态落到 firstRow=0 的场景
    const step1 = computeAnchoredScroll(geom6, geom7, 120, 40, 1600, 800);
    expect(step1).toEqual({ scrollTop: 1300, anchor: { itemIndex: 30, rowFrac: 0 } });
    const step2 = computeAnchoredScroll(geom7, geom6, 120, 40, 1300, 800, step1!.anchor);
    expect(step2?.scrollTop).toBe(1600);

    const frac1 = computeAnchoredScroll(geom6, geom7, 120, 40, 1690, 800);
    expect(frac1?.scrollTop).toBeCloseTo(1390, 5);
    const frac2 = computeAnchoredScroll(geom7, geom6, 120, 40, frac1!.scrollTop, 800, frac1!.anchor);
    expect(frac2?.scrollTop).toBeCloseTo(1690, 5);

    const edge1 = computeAnchoredScroll(geom6, geom7, 120, 40, 1000, 800);
    expect(edge1?.scrollTop).toBe(700);
    const edge2 = computeAnchoredScroll(geom7, geom6, 120, 40, 700, 800, edge1!.anchor);
    expect(edge2?.scrollTop).toBe(1000);

    // 2. Hook 集成验证：scrollTop=1600 下连续 6 -> 7 -> 6 -> 7 -> 6 零漂移；真实用户滚动后重置锚点
    let activeCols = 6;
    const dom = createReactDomHarness({
      animationFrames: 0,
      resizeObserver: true,
      computedStyle: (el) =>
        el.classList.contains("shelf-book-grid")
          ? { gridTemplateColumns: Array.from({ length: activeCols }, () => "140px").join(" "), rowGap: "20px" }
          : { zoom: "1" },
    });
    dom.define(dom.window.HTMLElement.prototype, "scrollTop", {
      get(this: HTMLElement & { _top?: number }) { return this._top ?? 0; },
      set(this: HTMLElement & { _top?: number }, n: number) { this._top = n; },
    });
    dom.metrics(dom.window.HTMLElement.prototype, { clientHeight: 800 });
    dom.rect(dom.window.HTMLElement.prototype, (el) => {
      if (el.classList.contains("shelf-card") && el.parentElement) {
        const idx = [...el.parentElement.children].indexOf(el);
        const row = Math.floor(idx / activeCols);
        return { top: 100 + row * 300, height: 280, width: 140 };
      }
      if (el.classList.contains("shelf-book-prefix")) {
        const scroller = el.parentElement as (HTMLElement & { _top?: number }) | null;
        return { top: 100 - (scroller?._top ?? 0), height: 6000, width: 1000 };
      }
      return { top: 0, height: 800, width: 1000 };
    });

    let latest: ReturnType<typeof useShelfVirtualizer> | null = null;
    function Harness() {
      const ref = useRef<HTMLDivElement>(null);
      const v = useShelfVirtualizer(ref, 120, "grid", "standard", 0, 40, "roundtrip|all|");
      latest = v;
      return createElement(
        "div",
        { ref, className: "shelf-view" },
        createElement(
          "div",
          { className: "shelf-book-prefix" },
          createElement(
            "div",
            { className: "shelf-book-grid" },
            Array.from({ length: Math.max(activeCols * 2, v.endIndex - v.startIndex) }, (_, i) =>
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

      scroller.scrollTop = 1600;
      await dom.dispatch(scroller, new dom.window.Event("scroll"));
      await dom.run(() => new Promise<void>((r) => setTimeout(r, 20)));
      expect(latest!.gridGeometry?.columns).toBe(6);

      // 6 -> 7 同步锚定至 1300，并模拟浏览器因程序写入 scrollTop 触发的 scroll 事件
      activeCols = 7;
      let synced = false;
      await dom.run(() => { synced = latest!.syncForColumnChange(); });
      expect(synced).toBe(true);
      expect(scroller.scrollTop).toBe(1300);
      await dom.dispatch(scroller, new dom.window.Event("scroll"));
      await dom.run(() => new Promise<void>((r) => setTimeout(r, 20)));

      // 立即 7 -> 6 必须精确回到 1600，绝不向上漂移停留在 1300
      activeCols = 6;
      await dom.run(() => { synced = latest!.syncForColumnChange(); });
      expect(synced).toBe(true);
      expect(scroller.scrollTop).toBe(1600);
      await dom.dispatch(scroller, new dom.window.Event("scroll"));
      await dom.run(() => new Promise<void>((r) => setTimeout(r, 20)));

      // 再经 remeasure() 往返 6 -> 7 -> 6 依然零漂移
      activeCols = 7;
      await dom.run(() => { latest!.remeasure(); });
      await dom.run(() => new Promise<void>((r) => setTimeout(r, 20)));
      expect(scroller.scrollTop).toBe(1300);

      activeCols = 6;
      await dom.run(() => { latest!.remeasure(); });
      await dom.run(() => new Promise<void>((r) => setTimeout(r, 20)));
      expect(scroller.scrollTop).toBe(1600);

      // 用户真实滚动到 2200（row=7 -> itemIndex=42）后清空旧锚点，下一次 6 -> 7 基于 42 重算至 1900
      scroller.scrollTop = 2200;
      await dom.dispatch(scroller, new dom.window.Event("scroll"));
      await dom.run(() => new Promise<void>((r) => setTimeout(r, 20)));

      activeCols = 7;
      await dom.run(() => { synced = latest!.syncForColumnChange(); });
      expect(synced).toBe(true);
      expect(scroller.scrollTop).toBe(1900);
    } finally {
      await dom.dispose();
    }
  });

  it("侧栏动效途中快速折返（open → close → reopen）通过 prepareInterruptForLayout 同步锚定并维持实时起手位移", async () => {
    let activeCols = 6;
    let mainTransform = "none";
    const dom = createReactDomHarness({
      animationFrames: 0,
      resizeObserver: true,
      computedStyle: (el) => {
        if (el.classList.contains("shelf-main-column")) return { transform: mainTransform, zoom: "1" };
        if (el.classList.contains("shelf-book-grid")) {
          return { gridTemplateColumns: Array.from({ length: activeCols }, () => "140px").join(" "), rowGap: "20px", zoom: "1" };
        }
        return { zoom: "1", transform: "none", paddingRight: "0px" };
      },
    });
    dom.define(dom.window.HTMLElement.prototype, "scrollTop", {
      get(this: HTMLElement & { _top?: number }) { return this._top ?? 0; },
      set(this: HTMLElement & { _top?: number }, n: number) { this._top = n; },
    });
    dom.metrics(dom.window.HTMLElement.prototype, { clientHeight: 800 });
    dom.rect(dom.window.HTMLElement.prototype, (el) => {
      if (el.classList.contains("shelf-sidebar")) return { left: 0, top: 0, width: activeCols === 6 ? 184 : 0, height: 800 };
      if (el.classList.contains("shelf-card") && el.parentElement) {
        const idx = [...el.parentElement.children].indexOf(el);
        const row = Math.floor(idx / activeCols);
        return { left: 20 + (idx % activeCols) * 150, top: 100 + row * 300, height: 280, width: 140 };
      }
      if (el.classList.contains("shelf-book-prefix")) {
        const scroller = el.parentElement as (HTMLElement & { _top?: number }) | null;
        return { left: 0, top: 100 - (scroller?._top ?? 0), height: 6000, width: 1000 };
      }
      return { left: 0, top: 0, height: 800, width: 1000 };
    });

    const recorded: Array<{ target: Element; frames: Keyframe[]; cancelled: boolean }> = [];
    const installMockAnimate = (el: HTMLElement) => {
      (el as unknown as { animate: unknown }).animate = (frames: Keyframe[]) => {
        let resolve!: () => void;
        const finished = new Promise<void>((r) => { resolve = r; });
        const rec = { target: el, frames, cancelled: false };
        recorded.push(rec);
        return {
          finished,
          timeline: { currentTime: 100 },
          startTime: null as number | null,
          cancel() { rec.cancelled = true; resolve(); },
        };
      };
    };

    let latest: ReturnType<typeof useShelfVirtualizer> | null = null;
    function Harness() {
      const ref = useRef<HTMLDivElement>(null);
      const v = useShelfVirtualizer(ref, 120, "grid", "standard", 0, 40, "midflight|all|");
      latest = v;
      return createElement(
        "div",
        { className: "shelf-shell" },
        createElement("aside", { className: "shelf-sidebar" }),
        createElement(
          "div",
          { className: "shelf-main-column" },
          createElement(
            "div",
            { ref, className: "shelf-view" },
            createElement(
              "div",
              { className: "shelf-book-prefix" },
              createElement(
                "div",
                { className: "shelf-book-grid" },
                Array.from({ length: Math.max(activeCols * 2, v.endIndex - v.startIndex) }, (_, i) =>
                  createElement("div", { key: i, className: "shelf-card" }),
                ),
              ),
            ),
          ),
        ),
      );
    }

    const motion = new SidebarMotionController();
    try {
      await dom.render(createElement(Harness));
      await dom.run(() => new Promise<void>((r) => setTimeout(r, 30)));
      const sidebar = dom.container.querySelector<HTMLElement>(".shelf-sidebar")!;
      const main = dom.container.querySelector<HTMLElement>(".shelf-main-column")!;
      const scroller = dom.container.querySelector<HTMLElement>(".shelf-view")!;
      installMockAnimate(sidebar);
      installMockAnimate(main);

      scroller.scrollTop = 1600;
      await dom.dispatch(scroller, new dom.window.Event("scroll"));
      await dom.run(() => new Promise<void>((r) => setTimeout(r, 20)));

      // Step 1: open (6 cols) -> close (7 cols) starts animation and holds data-sidebar-animating="true"
      activeCols = 7;
      await dom.run(() => { expect(latest!.syncForColumnChange()).toBe(true); });
      expect(scroller.scrollTop).toBe(1300);
      motion.animateToggle(false, { sidebar, main, scrollContainer: scroller, isDrawer: false });
      expect(main.dataset.sidebarAnimating).toBe("true");

      // Step 2: mid-flight reversal (close -> reopen, 7 -> 6 cols) while main is at tx=+92px
      mainTransform = "matrix(1, 0, 0, 1, 92, 0)";
      activeCols = 6;
      // Without prepareInterruptForLayout, data-sidebar-animating would block syncForColumnChange
      expect(latest!.syncForColumnChange()).toBe(false);

      // With prepareInterruptForLayout, gating clears first so syncForColumnChange anchors immediately back to 1600
      expect(motion.prepareInterruptForLayout(true, { sidebar, main, isDrawer: false })).toBe(true);
      expect(main.dataset.sidebarAnimating).toBeUndefined();
      await dom.run(() => { expect(latest!.syncForColumnChange()).toBe(true); });
      expect(latest!.gridGeometry?.columns).toBe(6);
      expect(scroller.scrollTop).toBe(1600);

      // Replacement reopen FLIP resumes seamlessly from openPx=92 -> main starts at tx=-92px
      recorded.length = 0;
      motion.animateToggle(true, { sidebar, main, scrollContainer: scroller, isDrawer: false });
      const reopenMain = recorded.find((a) => a.target === main)!;
      expect(String(reopenMain.frames[0].transform)).toContain("translate3d(-92.00px");
      expect(main.dataset.sidebarAnimating).toBe("true");
    } finally {
      motion.dispose();
      await dom.dispose();
    }
  });
});
