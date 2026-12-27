import { describe, expect, it, vi } from "vitest";
import { parseHTML } from "linkedom";
import { Profiler, createElement } from "react";
import { renderToStaticMarkup } from "react-dom/server";
import { WhisperFooter, type WhisperFooterProps } from "./WhisperFooter";
import { createReactDomHarness } from "../test/reactDomHarness";
import { ReadingProgressStore } from "../features/reader-runtime/readingProgressStore";

function makePointerEvent(win: Window, type: string, init: PointerEventInit = {}): Event {
  const WindowEvent = (win as unknown as { Event: typeof Event }).Event;
  const event = new WindowEvent(type, { bubbles: true, cancelable: true });
  for (const [key, value] of Object.entries(init)) {
    Object.defineProperty(event, key, { value });
  }
  return event;
}

function makeMouseCrossingEvent(win: Window, type: "mouseover" | "mouseout", relatedTarget: EventTarget): Event {
  const WindowEvent = (win as unknown as { Event: typeof Event }).Event;
  const event = new WindowEvent(type, { bubbles: true, cancelable: true });
  Object.defineProperty(event, "relatedTarget", { value: relatedTarget });
  return event;
}

describe("Zen UI WhisperFooter 微提示状态栏与跳页器契约（Packet B）", () => {
  const baseProps: WhisperFooterProps = {
    currentPage: 11,
    pageCount: 120,
    readingMode: "paginated",
    chapterTitle: "第三章 白鲸",
    chapterIndex: 2,
    totalChapters: 30,
    bookProgressPct: 18,
    onSeekPage: vi.fn(),
    onSeekChapter: vi.fn(),
    chapterTicks: [
      { spineIndex: 0, title: "序章", positionPct: 0 },
      { spineIndex: 1, title: "第一章", positionPct: 20 },
      { spineIndex: 2, title: "第二章", positionPct: 50 },
    ],
    zenMode: false,
  };

  it("正确渲染克制的阅读进度文本，不再显示预估剩余时间", () => {
    const html = renderToStaticMarkup(createElement(WhisperFooter, baseProps));
    expect(html).toContain("whisper-footer");
    expect(html).toContain("whisper-calm-text");
    expect(html).toContain("本章 12 / 120 页");
    expect(html).not.toContain("分钟");
    expect(html).toContain("全书 18%");
  });

  it("章节序号只数正文章节，封面和末尾 nav（linear=no）不计入", () => {
    // cover(no) · ch1 · ch2 · ch3 · nav(no)：spine 第 2 项是第 2 章，共 3 章
    const linearSpine = [false, true, true, true, false];
    const html = renderToStaticMarkup(
      createElement(WhisperFooter, { ...baseProps, chapterIndex: 2, totalChapters: 5, linearSpine }),
    );
    expect(html).toContain("第 2/3 章");
    // 目录有章名时顶栏已写章名，底栏不再给按文件数的章号。
    const named = renderToStaticMarkup(
      createElement(WhisperFooter, { ...baseProps, chapterIndex: 2, totalChapters: 5, linearSpine, chapterNamed: true }),
    );
    expect(named).not.toContain("/3 章");
    expect(named).toContain("全书 18%");
    const onNav = renderToStaticMarkup(
      createElement(WhisperFooter, { ...baseProps, chapterIndex: 4, totalChapters: 5, linearSpine }),
    );
    expect(onNav).not.toContain("/3 章");
  });

  it("滚动模式下正确展示章节滚动进度百分比", () => {
    const html = renderToStaticMarkup(
      createElement(WhisperFooter, {
        ...baseProps,
        readingMode: "scroll",
        scrollProgress: 0.65,
      })
    );
    expect(html).toContain("本章 65%");
  });

  it("正确渲染 Scrubber 进度条外壳与章节刻度点", () => {
    const html = renderToStaticMarkup(createElement(WhisperFooter, baseProps));
    expect(html).toContain("whisper-scrubber-wrap");
    expect(html).toContain("whisper-scrubber-track");
    expect(html).not.toContain("whisper-chapter-jump");
    expect(html).toContain("whisper-scrubber-fill");
    expect(html).toContain("whisper-chapter-tick");
    expect(html).toContain("序章");
    expect(html).toContain("第一章");
    expect(html).toContain("第二章");
  });

  it("全屏禅模式（Zen Mode）默认带有 is-hidden 状态", () => {
    const html = renderToStaticMarkup(
      createElement(WhisperFooter, {
        ...baseProps,
        zenMode: true,
      })
    );
    expect(html).toContain("is-hidden");
  });

  it("切章加载或统计未就绪（bookProgressPct为0）时，依托章节刻度兜底，进度条不归零", () => {
    const html = renderToStaticMarkup(
      createElement(WhisperFooter, {
        ...baseProps,
        readingMode: "scroll",
        chapterIndex: 2,
        scrollProgress: 0,
        bookProgressPct: 0, // 模拟切章加载瞬间
      })
    );
    // 第二章刻度起始为 50%，fill 与滑块定位槽分别使用 scaleX(0.5) 与 translate3d(50%,0,0)
    expect(html).toContain('style="transform:scaleX(0.5)"');
    expect(html).toContain('style="transform:translate3d(50%,0,0)"');
  });

  it("连续滚动模式下，优先以实际整书几何比例 totalScrollProgress 渲染，彻底防止鼠标移开重进后归零", () => {
    const html = renderToStaticMarkup(
      createElement(WhisperFooter, {
        ...baseProps,
        readingMode: "scroll",
        chapterIndex: 0,
        scrollProgress: 0.1,
        totalScrollProgress: 0.68,
        bookProgressPct: 0,
      })
    );
    // 即使 bookProgressPct 为 0，也应精准锁定在 68%
    expect(html).toContain('style="transform:scaleX(0.68)"');
    expect(html).toContain('style="transform:translate3d(68%,0,0)"');
    expect(html).toContain("全书 68%");
  });

  it("双页模式下按 leafRange 渲染物理页区间与总页数", () => {
    const spreadHtml = renderToStaticMarkup(
      createElement(WhisperFooter, {
        ...baseProps,
        currentPage: 1,
        pageCount: 3,
        leafRange: { first: 3, last: 4, total: 5 },
      })
    );
    expect(spreadHtml).toContain("本章 3–4 / 5 页");

    const lastSpreadHtml = renderToStaticMarkup(
      createElement(WhisperFooter, {
        ...baseProps,
        currentPage: 2,
        pageCount: 3,
        leafRange: { first: 5, last: 5, total: 5 },
      })
    );
    expect(lastSpreadHtml).toContain("本章 5 / 5 页");
  });

  it("手机底栏标明本章页码并给出章节位置，不把章内页码写成全书页码", () => {
    const html = renderToStaticMarkup(
      createElement(WhisperFooter, { ...baseProps, mobile: true, currentPage: 5, pageCount: 11, chapterIndex: 436, totalChapters: 1382 })
    );
    expect(html).toContain("本章 6/11 页 · 437/1382 章 · 全书");
  });
});

describe("mobile chapter quick-jump", () => {
  const props: WhisperFooterProps = {
    mobile: true, readingMode: "paginated", chapterIndex: 3, totalChapters: 7,
    linearSpine: [false, true, false, false, false, true, false],
  };

  it.each([
    { rtl: false, readingMode: "paginated", labels: ["上一章", "下一章"], targets: [1, 5] },
    { rtl: true, readingMode: "scroll", labels: ["下一章", "上一章"], targets: [5, 1] },
  ] as const)("flanks the track in $readingMode mode (rtl: $rtl) without starting a scrub", async ({ rtl, readingMode, labels, targets }) => {
    const dom = createReactDomHarness();
    const onSeekChapter = vi.fn(), onPreviewChange = vi.fn(), onCommitSeek = vi.fn();
    try {
      await dom.render(createElement(WhisperFooter, { ...props, rtl, readingMode, onSeekChapter, onPreviewChange, onCommitSeek }));
      const row = dom.container.querySelector(".whisper-scrubber-wrap")!;
      const [left, track, right] = Array.from(row.children);
      expect(row.getAttribute("dir")).toBe("ltr"); // DOM order is visual order in both book directions.
      expect(track.getAttribute("role")).toBe("slider");
      expect(track.classList.contains("is-rtl")).toBe(rtl);
      expect(left.querySelector("svg")?.style.transform).toBe("scaleX(-1)");
      expect(right.querySelector("svg")?.style.transform).toBeFalsy();
      dom.rect(track, { left: 54, width: 252, height: 4 });
      const capture = vi.fn();
      dom.define(track, "setPointerCapture", { value: capture });
      for (const [i, button] of [left, right].entries()) {
        expect(button.getAttribute("aria-label")).toBe(labels[i]);
        expect(button.getAttribute("title")).toBe(labels[i]);
        expect(button.hasAttribute("disabled")).toBe(false);
        for (const event of ["pointerdown", "pointerup"]) {
          await dom.dispatch(button, makePointerEvent(dom.window, event, { button: 0, pointerId: 1, clientX: 36 }));
        }
        await dom.click(button);
      }
      expect(onSeekChapter.mock.calls).toEqual(targets.map(index => [index]));
      expect(capture).not.toHaveBeenCalled();
      expect(onPreviewChange).not.toHaveBeenCalled();
      expect(onCommitSeek).not.toHaveBeenCalled();
    } finally {
      await dom.dispose();
    }
  });

  it.each([
    { chapterIndex: 1, enabled: [5] },
    { chapterIndex: 5, enabled: [1] },
    { chapterIndex: 0, enabled: [1] }, // non-linear cover
    { chapterIndex: 6, enabled: [5] }, // non-linear tail
    { chapterIndex: 3, totalChapters: 5, enabled: [1] },
    { chapterIndex: 3, linearSpine: undefined, enabled: [2, 4] },
    { chapterIndex: 3, linearSpine: [false, false], enabled: [2, 4] },
    { chapterIndex: 0, totalChapters: 1, linearSpine: undefined, enabled: [] },
  ])("enables only reachable chapters ($chapterIndex → $enabled)", async ({ enabled, ...overrides }) => {
    const dom = createReactDomHarness();
    const onSeekChapter = vi.fn();
    try {
      await dom.render(createElement(WhisperFooter, { ...props, ...overrides, onSeekChapter }));
      const buttons = [...dom.container.querySelectorAll<HTMLButtonElement>(".whisper-chapter-jump")];
      expect(buttons.filter(button => !button.disabled)).toHaveLength(enabled.length);
      for (const button of buttons) await dom.click(button);
      expect(onSeekChapter.mock.calls).toEqual(enabled.map(index => [index]));
    } finally {
      await dom.dispose();
    }
  });

  it("disables both buttons without a chapter seek handler", () => {
    const html = renderToStaticMarkup(createElement(WhisperFooter, props));
    expect(html.match(/class="whisper-chapter-jump"[^>]+ disabled=""/g)).toHaveLength(2);
  });
});

describe("WhisperFooter Tier 0 拖拽合批与 Tier 1 Store 订阅交互", () => {
  it("拖拽期间仅在 pointerdown 读取一次 track.getBoundingClientRect()，后续 pointermove 零额外测量", async () => {
    vi.useFakeTimers();
    const dom = createReactDomHarness({ animationFrames: 16 });
    const onPreviewChange = vi.fn();
    const onCommitSeek = vi.fn();
    try {
      await dom.render(
        createElement(WhisperFooter, {
          currentPage: 0,
          pageCount: 10,
          readingMode: "paginated",
          chapterTitle: "第一章",
          chapterIndex: 0,
          totalChapters: 5,
          onPreviewChange,
          onCommitSeek,
        })
      );

      const track = dom.container.querySelector(".whisper-scrubber-track") as HTMLDivElement;
      const getRectSpy = vi.fn(() => ({
        left: 100,
        top: 700,
        width: 200,
        height: 4,
        right: 300,
        bottom: 704,
        x: 100,
        y: 700,
        toJSON: () => ({}),
      } as DOMRect));
      dom.define(track, "getBoundingClientRect", { writable: true, value: getRectSpy });

      await dom.dispatch(track, makePointerEvent(dom.window, "pointerdown", { button: 0, pointerId: 1, clientX: 150, clientY: 702 }));
      expect(getRectSpy).toHaveBeenCalledTimes(1);

      await dom.dispatch(track, makePointerEvent(dom.window, "pointermove", { pointerId: 1, clientX: 180, clientY: 702 }));
      await dom.dispatch(track, makePointerEvent(dom.window, "pointermove", { pointerId: 1, clientX: 220, clientY: 702 }));
      await dom.dispatch(track, makePointerEvent(dom.window, "pointermove", { pointerId: 1, clientX: 250, clientY: 702 }));
      await dom.run(async () => { vi.advanceTimersByTime(16); });

      expect(getRectSpy).toHaveBeenCalledTimes(1);

      await dom.dispatch(track, makePointerEvent(dom.window, "pointerup", { button: 0, pointerId: 1, clientX: 260, clientY: 702 }));
      expect(getRectSpy).toHaveBeenCalledTimes(1);
      expect(onCommitSeek).toHaveBeenCalledWith(0.8);
    } finally {
      await dom.dispose();
      vi.useRealTimers();
    }
  });

  it("单帧内多次 pointermove 合批为 1 次 rAF 更新 fill/thumbSlot/tooltip 与 onPreviewChange", async () => {
    vi.useFakeTimers();
    const dom = createReactDomHarness({ animationFrames: 16 });
    const onPreviewChange = vi.fn();
    try {
      await dom.render(
        createElement(WhisperFooter, {
          currentPage: 0,
          pageCount: 10,
          readingMode: "paginated",
          chapterTitle: "第一章",
          chapterIndex: 0,
          totalChapters: 5,
          onPreviewChange,
        })
      );

      const track = dom.container.querySelector(".whisper-scrubber-track") as HTMLDivElement;
      const fill = dom.container.querySelector(".whisper-scrubber-fill") as HTMLDivElement;
      const thumbSlot = dom.container.querySelector(".whisper-scrubber-thumb-slot") as HTMLDivElement;
      dom.rect(track, { left: 0, top: 700, width: 200, height: 4 });

      await dom.dispatch(track, makePointerEvent(dom.window, "pointerdown", { button: 0, pointerId: 2, clientX: 50, clientY: 702 }));
      expect(onPreviewChange).toHaveBeenCalledTimes(1);
      expect(onPreviewChange).toHaveBeenLastCalledWith(0.25);
      expect(fill.style.transform).toBe("scaleX(0.25)");
      expect(thumbSlot.style.transform).toBe("translate3d(25%,0,0)");

      const tooltipAfterDown = dom.container.querySelector(".whisper-scrub-tooltip") as HTMLDivElement | null;
      expect(tooltipAfterDown).not.toBeNull();
      expect(tooltipAfterDown!.classList.contains("is-visible")).toBe(true);

      // 同一动画帧内连续三次 pointermove，只应合并为 1 次 rAF 更新并落到最终 75%
      await dom.dispatch(track, makePointerEvent(dom.window, "pointermove", { pointerId: 2, clientX: 80, clientY: 702 }));
      await dom.dispatch(track, makePointerEvent(dom.window, "pointermove", { pointerId: 2, clientX: 120, clientY: 702 }));
      await dom.dispatch(track, makePointerEvent(dom.window, "pointermove", { pointerId: 2, clientX: 150, clientY: 702 }));

      // rAF 尚未触发前保持 pointerdown 时的 0.25，未触发中间回调
      expect(onPreviewChange).toHaveBeenCalledTimes(1);

      await dom.run(async () => { vi.advanceTimersByTime(16); });

      expect(onPreviewChange).toHaveBeenCalledTimes(2);
      expect(onPreviewChange).toHaveBeenLastCalledWith(0.75);
      expect(fill.style.transform).toBe("scaleX(0.75)");
      expect(thumbSlot.style.transform).toBe("translate3d(75%,0,0)");
      expect(track.getAttribute("aria-valuenow")).toBe("75");

      const tooltipSlot = dom.container.querySelector(".whisper-scrub-tooltip-slot") as HTMLDivElement;
      const tooltip = dom.container.querySelector(".whisper-scrub-tooltip") as HTMLDivElement;
      expect(tooltipSlot.style.transform).toBe("translate3d(75%,0,0)");
      expect(tooltip.textContent).toContain("75%");
    } finally {
      await dom.dispose();
      vi.useRealTimers();
    }
  });

  it("pointerup 立即取消待执行的 pointermove rAF，避免释放后触发过期预览", async () => {
    vi.useFakeTimers();
    const dom = createReactDomHarness({ animationFrames: 16 });
    const onPreviewChange = vi.fn();
    const onCommitSeek = vi.fn();
    try {
      await dom.render(
        createElement(WhisperFooter, {
          currentPage: 0,
          pageCount: 10,
          readingMode: "paginated",
          chapterTitle: "第一章",
          chapterIndex: 0,
          totalChapters: 5,
          onPreviewChange,
          onCommitSeek,
        })
      );

      const track = dom.container.querySelector(".whisper-scrubber-track") as HTMLDivElement;
      dom.rect(track, { left: 0, top: 700, width: 200, height: 4 });

      await dom.dispatch(track, makePointerEvent(dom.window, "pointerdown", { button: 0, pointerId: 3, clientX: 40, clientY: 702 }));
      await dom.dispatch(track, makePointerEvent(dom.window, "pointermove", { pointerId: 3, clientX: 120, clientY: 702 }));
      await dom.dispatch(track, makePointerEvent(dom.window, "pointerup", { button: 0, pointerId: 3, clientX: 160, clientY: 702 }));

      // pointerdown(0.2) + pointerup(null) = 2 次，后续推进帧不能再触发 0.6 的陈旧回调
      expect(onPreviewChange).toHaveBeenCalledTimes(2);
      expect(onPreviewChange).toHaveBeenLastCalledWith(null);
      expect(onCommitSeek).toHaveBeenCalledWith(0.8);

      await dom.run(async () => { vi.advanceTimersByTime(32); });
      expect(onPreviewChange).toHaveBeenCalledTimes(2);
    } finally {
      await dom.dispose();
      vi.useRealTimers();
    }
  });

  it("悬停移动复用 cached rect 并通过 rAF 直接更新 tooltip DOM，resize 使悬停缓存失效", async () => {
    vi.useFakeTimers();
    const dom = createReactDomHarness({ animationFrames: 16 });
    try {
      await dom.render(
        createElement(WhisperFooter, {
          currentPage: 0,
          pageCount: 10,
          readingMode: "paginated",
          chapterTitle: "第一章",
          chapterIndex: 0,
          totalChapters: 5,
        })
      );

      const footer = dom.container.querySelector("footer") as HTMLElement;
      const track = dom.container.querySelector(".whisper-scrubber-track") as HTMLDivElement;
      const getRectSpy = vi.fn(() => ({
        left: 0,
        top: 700,
        width: 200,
        height: 4,
        right: 200,
        bottom: 704,
        x: 0,
        y: 700,
        toJSON: () => ({}),
      } as DOMRect));
      dom.define(track, "getBoundingClientRect", { writable: true, value: getRectSpy });

      await dom.dispatch(footer, makeMouseCrossingEvent(dom.window, "mouseover", dom.window.document.body));
      expect(getRectSpy).toHaveBeenCalledTimes(1);

      const tooltipBeforeMove = dom.container.querySelector(".whisper-scrub-tooltip") as HTMLDivElement;
      expect(tooltipBeforeMove).not.toBeNull();
      expect(tooltipBeforeMove.classList.contains("is-visible")).toBe(false);

      await dom.dispatch(track, makePointerEvent(dom.window, "pointermove", { clientX: 60, clientY: 702 }));
      await dom.dispatch(track, makePointerEvent(dom.window, "pointermove", { clientX: 100, clientY: 702 }));
      await dom.run(async () => { vi.advanceTimersByTime(16); });

      expect(getRectSpy).toHaveBeenCalledTimes(1);
      const tooltipSlot = dom.container.querySelector(".whisper-scrub-tooltip-slot") as HTMLDivElement;
      expect(tooltipSlot.style.transform).toBe("translate3d(50%,0,0)");
      expect(tooltipBeforeMove.classList.contains("is-visible")).toBe(true);
      expect(tooltipBeforeMove.textContent).toContain("50%");

      // resize 清除 hover 缓存，下一次 pointermove 仅重新测量 1 次
      await dom.dispatch(dom.window as unknown as Element, new dom.window.Event("resize"));
      await dom.dispatch(track, makePointerEvent(dom.window, "pointermove", { clientX: 140, clientY: 702 }));
      await dom.dispatch(track, makePointerEvent(dom.window, "pointermove", { clientX: 160, clientY: 702 }));
      await dom.run(async () => { vi.advanceTimersByTime(16); });

      expect(getRectSpy).toHaveBeenCalledTimes(2);
      expect(tooltipSlot.style.transform).toBe("translate3d(80%,0,0)");
      expect(tooltipBeforeMove.textContent).toContain("80%");
    } finally {
      await dom.dispose();
      vi.useRealTimers();
    }
  });

  it("接入 progressStore 后从 Store 直接响应页码、滚动进度与擦洗预览更新", async () => {
    const dom = createReactDomHarness();
    const store = new ReadingProgressStore();
    try {
      store.resetSession(1, { progressPct: 12, chapterLabel: "第一章 初遇" });
      store.setChapterState({
        status: "ready",
        pageCount: 20,
        currentPage: 3,
        empty: false,
        mode: "paginated",
      });
      store.dispatchScrub({ type: "sample", session: 1, actual: { ratio: 0.12, atEnd: false } });

      await dom.render(
        createElement(WhisperFooter, {
          readingMode: "paginated",
          chapterIndex: 0,
          totalChapters: 10,
          progressStore: store,
        })
      );

      const textEl = dom.container.querySelector(".whisper-calm-text") as HTMLSpanElement;
      const fill = dom.container.querySelector(".whisper-scrubber-fill") as HTMLDivElement;
      expect(textEl.textContent).toContain("本章 4 / 20 页");
      expect(textEl.textContent).toContain("全书 12%");
      expect(textEl.title).toBe("第一章 初遇");
      expect(fill.style.transform).toBe("scaleX(0.12)");

      // 页码与擦洗预览从 Store 更新
      await dom.run(() => {
        store.setChapterState({
          status: "ready",
          pageCount: 20,
          currentPage: 9,
          empty: false,
          mode: "paginated",
        });
        store.dispatchScrub({ type: "preview", session: 1, ratio: 0.64 });
      });

      expect(textEl.textContent).toContain("本章 10 / 20 页");
      expect(fill.style.transform).toBe("scaleX(0.64)");
      const thumbSlot = dom.container.querySelector(".whisper-scrubber-thumb-slot") as HTMLDivElement;
      expect(thumbSlot.style.transform).toBe("translate3d(64%,0,0)");

      // Store chapterLabel 清空时回退到 chapterTitle prop 且 chapterNamed=false
      await dom.run(() => {
        store.patchDerived({ chapterLabel: "" });
      });
      expect(textEl.textContent).toContain("第 1/10 章");
    } finally {
      await dom.dispose();
    }
  });

  it("连续滚动模式下响应 Store 的 scrollProgress/totalScrollProgress，且无关字段（书签/activeHref）变化及拖拽合批帧零重渲染", async () => {
    vi.useFakeTimers();
    const dom = createReactDomHarness({ animationFrames: 16 });
    const store = new ReadingProgressStore();
    const onRender = vi.fn();
    const onPreviewChange = vi.fn((ratio: number | null) => {
      store.dispatchScrub({ type: "preview", session: 2, ratio });
    });
    const onCommitSeek = vi.fn();
    try {
      store.resetSession(2, { progressPct: 24, activeHref: "c1.xhtml", chapterLabel: "第二章" });
      store.setChapterState({
        status: "ready",
        pageCount: 1,
        currentPage: 0,
        empty: false,
        mode: "scroll",
        scrollProgress: 0.35,
        totalScrollProgress: 0.42,
      });
      store.dispatchScrub({ type: "sample", session: 2, actual: { ratio: 0.42, atEnd: false } });

      await dom.render(
        createElement(
          Profiler,
          { id: "footer", onRender },
          createElement(WhisperFooter, {
            readingMode: "scroll",
            chapterIndex: 1,
            totalChapters: 10,
            progressStore: store,
            onPreviewChange,
            onCommitSeek,
          })
        )
      );

      const textEl = dom.container.querySelector(".whisper-calm-text") as HTMLSpanElement;
      const fill = dom.container.querySelector(".whisper-scrubber-fill") as HTMLDivElement;
      expect(textEl.textContent).toContain("本章 35%");
      expect(textEl.textContent).toContain("全书 42%");
      expect(fill.style.transform).toBe("scaleX(0.42)");

      const rendersAfterMount = onRender.mock.calls.length;

      // 仅更新 scrollProgress（单次 store 通知 -> 仅 1 次重渲染）
      await dom.run(() => {
        store.setChapterState({
          status: "ready",
          pageCount: 1,
          currentPage: 0,
          empty: false,
          mode: "scroll",
          scrollProgress: 0.6,
          totalScrollProgress: 0.55,
        });
      });
      expect(textEl.textContent).toContain("本章 60%");
      expect(onRender.mock.calls.length).toBe(rendersAfterMount + 1);

      // 更新采样进度
      await dom.run(() => {
        store.dispatchScrub({ type: "sample", session: 2, actual: { ratio: 0.55, atEnd: false } });
      });
      expect(textEl.textContent).toContain("全书 55%");
      expect(onRender.mock.calls.length).toBe(rendersAfterMount + 2);

      // 仅变更 isCurrentPageBookmarked 与 activeHref：WhisperFooter 不应重渲染
      const rendersBeforeUnrelated = onRender.mock.calls.length;
      await dom.run(() => {
        store.patchDerived({ isCurrentPageBookmarked: true, activeHref: "c2.xhtml" });
      });
      expect(onRender.mock.calls.length).toBe(rendersBeforeUnrelated);

      // 拖拽期间即使真实调用 store.dispatchScrub("preview")，pointermove + rAF 也必须 0 次 Footer 重渲染
      const track = dom.container.querySelector(".whisper-scrubber-track") as HTMLDivElement;
      dom.rect(track, { left: 0, top: 700, width: 200, height: 4 });
      await dom.dispatch(track, makePointerEvent(dom.window, "pointerdown", { button: 0, pointerId: 9, clientX: 50, clientY: 702 }));
      const rendersAfterDown = onRender.mock.calls.length;

      await dom.dispatch(track, makePointerEvent(dom.window, "pointermove", { pointerId: 9, clientX: 120, clientY: 702 }));
      await dom.dispatch(track, makePointerEvent(dom.window, "pointermove", { pointerId: 9, clientX: 170, clientY: 702 }));
      await dom.run(async () => { vi.advanceTimersByTime(16); });

      expect(onRender.mock.calls.length).toBe(rendersAfterDown);
      expect(onPreviewChange).toHaveBeenLastCalledWith(0.85);
      expect(store.getScrubUiState().preview).toBe(0.85);
      expect(fill.style.transform).toBe("scaleX(0.85)");

      // 拖拽中途窗口尺寸改变（200px -> 100px），松手按新几何比例提交
      dom.rect(track, { left: 0, top: 700, width: 100, height: 4 });
      await dom.run(() => { dom.window.dispatchEvent(new dom.window.Event("resize")); });
      await dom.dispatch(track, makePointerEvent(dom.window, "pointerup", { button: 0, pointerId: 9, clientX: 75, clientY: 702 }));
      expect(onCommitSeek).toHaveBeenCalledWith(0.75);
    } finally {
      await dom.dispose();
      vi.useRealTimers();
    }
  });

  it("手机端单一灵动岛整合进度与返回/前进（零叠叠乐），原地变形展开滑块并在切面板时自动折叠 (#63)", async () => {
    const dom = createReactDomHarness();
    const onReturnBack = vi.fn();
    const onReturnForward = vi.fn();
    const mobileProps: WhisperFooterProps = {
      currentPage: 2,
      pageCount: 10,
      readingMode: "paginated",
      chapterIndex: 1,
      totalChapters: 12,
      bookProgressPct: 24,
      mobile: true,
      toolsVisible: true,
      returnBackLabel: "第一章",
      onReturnBack,
      returnForwardLabel: "彩页",
      onReturnForward,
    };
    try {
      await dom.render(createElement(WhisperFooter, mobileProps));

      const footer = dom.container.querySelector("footer.whisper-footer") as HTMLElement;
      expect(footer.classList.contains("is-island-collapsed")).toBe(true);

      // Collapsed single capsule already integrates Back & Forward actions (no stacked second pill).
      const backBtn = dom.container.querySelector<HTMLButtonElement>(".whisper-island-nav-btn.is-back");
      const fwdBtn = dom.container.querySelector<HTMLButtonElement>(".whisper-island-nav-btn.is-forward");
      expect(backBtn?.textContent).toBe("第一章");
      expect(fwdBtn?.textContent).toBe("彩页");
      await dom.click(backBtn!);
      expect(onReturnBack).toHaveBeenCalledTimes(1);
      await dom.click(fwdBtn!);
      expect(onReturnForward).toHaveBeenCalledTimes(1);

      // Tapping the progress trigger smoothly expands the same surface in-place.
      const progressBtn = dom.container.querySelector<HTMLButtonElement>(".whisper-island-progress-btn")!;
      expect(progressBtn.getAttribute("aria-expanded")).toBe("false");
      await dom.click(progressBtn);
      expect(footer.classList.contains("is-island-expanded")).toBe(true);
      expect(progressBtn.getAttribute("aria-expanded")).toBe("true");

      // Persistent morph chevron toggles back to collapsed state.
      const toggleBtn = dom.container.querySelector<HTMLButtonElement>(".whisper-island-toggle-btn")!;
      expect(toggleBtn.getAttribute("aria-expanded")).toBe("true");
      await dom.click(toggleBtn);
      expect(footer.classList.contains("is-island-collapsed")).toBe(true);

      // Expanding again then opening another panel (e.g. TOC) auto-collapses the island.
      await dom.click(toggleBtn);
      expect(footer.classList.contains("is-island-expanded")).toBe(true);
      await dom.render(createElement(WhisperFooter, { ...mobileProps, sidebarOpen: true }));
      expect(footer.classList.contains("is-island-collapsed")).toBe(true);
    } finally {
      await dom.dispose();
    }
  });

  it("桌面端灵动岛在鼠标移出、向上撤离及章节 iframe 内翻页输入时立即收起 (#67)", async () => {
    const dom = createReactDomHarness({ frames: true });
    const doc = dom.container.ownerDocument;
    const host = doc.createElement("div");
    host.className = "reader-presentation-host";
    const frame = doc.createElement("iframe");
    const frameDoc = parseHTML("<html><body><p>chapter</p></body></html>").document;
    Object.defineProperty(frame, "contentDocument", { configurable: true, get: () => frameDoc });
    dom.rect(frame, { left: 0, top: 0, width: 1024, height: 768 });
    host.appendChild(frame);
    doc.body.appendChild(host);
    try {
      await dom.render(createElement(WhisperFooter, {
        currentPage: 1,
        pageCount: 10,
        readingMode: "paginated",
        chapterIndex: 0,
        totalChapters: 5,
        bookProgressPct: 12,
      }));
      const footer = dom.container.querySelector("footer.whisper-footer") as HTMLElement;
      expect(footer.classList.contains("is-island-collapsed")).toBe(true);

      // 1) Predictive approach inside bottom edge expands immediately, and upward retreat collapses immediately (0ms delay).
      await dom.dispatch(doc as unknown as Element, makePointerEvent(dom.window, "pointermove", {
        pointerType: "mouse", buttons: 0, clientX: 512, clientY: window.innerHeight - 20,
      }));
      expect(footer.classList.contains("is-island-expanded")).toBe(true);

      await dom.dispatch(doc as unknown as Element, makePointerEvent(dom.window, "pointermove", {
        pointerType: "mouse", buttons: 0, clientX: 512, clientY: window.innerHeight - 220,
      }));
      expect(footer.classList.contains("is-island-collapsed")).toBe(true);

      // 2) Wheel page turn inside chapter iframe collapses an expanded desktop island immediately.
      await dom.dispatch(doc as unknown as Element, makePointerEvent(dom.window, "pointermove", {
        pointerType: "mouse", buttons: 0, clientX: 512, clientY: window.innerHeight - 20,
      }));
      expect(footer.classList.contains("is-island-expanded")).toBe(true);
      await dom.dispatch(
        frameDoc as unknown as Element,
        Object.assign(new dom.window.Event("wheel", { bubbles: true }), { deltaY: 120 }),
      );
      expect(footer.classList.contains("is-island-collapsed")).toBe(true);

      // 3) Keyboard page turn inside chapter iframe collapses immediately too.
      await dom.dispatch(doc as unknown as Element, makePointerEvent(dom.window, "pointermove", {
        pointerType: "mouse", buttons: 0, clientX: 512, clientY: window.innerHeight - 20,
      }));
      expect(footer.classList.contains("is-island-expanded")).toBe(true);
      await dom.dispatch(
        frameDoc as unknown as Element,
        Object.assign(new dom.window.Event("keydown", { bubbles: true }), { key: "ArrowRight" }),
      );
      expect(footer.classList.contains("is-island-collapsed")).toBe(true);
    } finally {
      host.remove();
      await dom.dispose();
    }
  });

  it("桌面端鼠标点击切换进度显示方式不锁死灵动岛，鼠标移开后正常收起，且听书激活时平滑退让 (#72)", async () => {
    const dom = createReactDomHarness();
    const { readFile } = await import("node:fs/promises");
    const css = await readFile(new URL("./whisperFooter.css", import.meta.url), "utf8");
    // 防止 width:auto 收缩容器内 90% max-width 提前截断全书进度文案
    expect(css).toMatch(/\.whisper-calm-text\s*\{[^}]*max-width:\s*100%;/);
    try {
      const baseProps: WhisperFooterProps = {
        currentPage: 1,
        pageCount: 10,
        readingMode: "paginated",
        chapterIndex: 0,
        totalChapters: 5,
        bookProgressPct: 18,
      };
      await dom.render(createElement(WhisperFooter, baseProps));
      const footer = dom.container.querySelector("footer.whisper-footer") as HTMLElement;
      const cycleBtn = dom.container.querySelector("button.whisper-calm-text") as HTMLButtonElement;

      // Hover to expand, then simulate pointerdown -> focus -> mouse click (detail: 1) -> mouseleave.
      await dom.dispatch(footer, new dom.window.Event("mouseover", { bubbles: true }));
      expect(footer.classList.contains("is-island-expanded")).toBe(true);
      await dom.dispatch(footer, makePointerEvent(dom.window, "pointerdown", { button: 0, pointerId: 1 }));
      await dom.dispatch(cycleBtn, new dom.window.Event("focusin", { bubbles: true }));
      await dom.dispatch(cycleBtn, Object.assign(new dom.window.Event("click", { bubbles: true }), { detail: 1 }));
      await dom.dispatch(footer, makePointerEvent(dom.window, "pointerup", { button: 0, pointerId: 1 }));
      await dom.dispatch(footer, new dom.window.Event("mouseout", { bubbles: true }));
      expect(footer.classList.contains("is-island-collapsed")).toBe(true);

      // TTS active on desktop yields WhisperFooter smoothly to the TTS playback island.
      await dom.render(createElement(WhisperFooter, { ...baseProps, ttsActive: true, zenMode: true }));
      expect(footer.classList.contains("is-tts-yielded")).toBe(true);
      expect(footer.getAttribute("aria-hidden")).toBe("true");
      expect(dom.container.querySelector(".whisper-footer-reveal-sensor")).toBeNull();
    } finally {
      await dom.dispose();
    }
  });
});
