import { describe, expect, it, vi } from "vitest";
import { createElement } from "react";
import { renderToStaticMarkup } from "react-dom/server";
import { createReactDomHarness } from "../test/reactDomHarness";
import { presentCrossBookHit } from "./crossBookSearch";
import {
  SEARCH_RESULT_RENDER_LIMIT,
  getSearchStatusLabel,
  getSearchIndexPending,
  highlightSearchSnippet,
  limitSearchResults,
  SearchIndexCard,
  SearchPanel,
  SearchResultList,
  SearchResultWindowList,
} from "./SearchPanel";

describe("search result presentation helpers", () => {
  it("splits original snippet text into highlighted and plain segments", () => {
    expect(highlightSearchSnippet("前文啄木鸟工匠后文", [{ start: 2, end: 7 }])).toEqual([
      { text: "前文", highlighted: false },
      { text: "啄木鸟工匠", highlighted: true },
      { text: "后文", highlighted: false },
    ]);
  });

  it("merges overlapping ranges and ignores invalid ranges", () => {
    expect(highlightSearchSnippet("abcdef", [
      { start: 4, end: 2 },
      { start: 1, end: 4 },
      { start: 3, end: 6 },
      { start: 99, end: 100 },
    ])).toEqual([
      { text: "a", highlighted: false },
      { text: "bcdef", highlighted: true },
    ]);
  });

  it("bounds the number of rendered results", () => {
    const results = Array.from({ length: SEARCH_RESULT_RENDER_LIMIT + 20 }, (_, id) => ({ id }));
    expect(limitSearchResults(results)).toEqual({
      items: results.slice(0, SEARCH_RESULT_RENDER_LIMIT),
      limited: true,
    });
  });

  it("describes search states without inventing progress for idle", () => {
    expect(getSearchStatusLabel("idle", 0, 4)).toBe("");
    expect(getSearchStatusLabel("searching", 2, 4)).toBe("正在搜索 2/4 章");
    expect(getSearchStatusLabel("complete", 4, 4)).toBe("搜索完成");
    expect(getSearchStatusLabel("error", 1, 4)).toBe("搜索失败");
  });

  it("长查询仍使用单行搜索输入并保留自定义清除按钮", () => {
    const query = "这是一个很长的搜索关键词".repeat(20);
    const markup = renderToStaticMarkup(
      createElement(SearchPanel, {
        query,
        onQueryChange: () => undefined,
        results: [],
        status: "idle",
        processed: 0,
        total: 0,
        onSelect: () => undefined,
        onClose: () => undefined,
      }),
    );

    expect(markup).toContain('class="search-input"');
    expect(markup).toContain('type="search"');
    expect(markup).toContain(`value="${query}"`);
    expect(markup).toContain('class="search-clear"');
    expect(markup.match(/class="search-backdrop/g)).toHaveLength(1);
    expect(markup).toContain('aria-label="清空搜索"');
  });

  // 全库索引卡只在书架（正文搜索、设置 › 存储）出现，阅读器搜索面板只搜当前书。
  it("全库索引确认卡会说明硬件开销并显示三项统计", () => {
    const markup = renderToStaticMarkup(createElement(SearchIndexCard, { props: {
      query: "",
      onQueryChange: () => undefined,
      results: [],
      status: "idle",
      processed: 0,
      total: 0,
      indexStatus: "confirmation",
      indexProgress: { total: 33, completed: 12 },
      onStartIndex: () => undefined,
      onDeferIndex: () => undefined,
      concurrencyMode: "automatic",
      detectedCores: 16,
      recommendedConcurrency: 6,
      onConcurrencyChange: () => undefined,
      onSelect: () => undefined,
      onClose: () => undefined,
    } }));

    expect(markup).toContain("建立全部书籍索引");
    expect(markup).toContain("占用较多 CPU 和内存");
    expect(markup).toContain("书库总数");
    expect(markup).toContain("已可搜索");
    expect(markup).toContain("待处理");
    expect(markup).toContain("开始建立索引");
    expect(markup).toContain("暂不建立");
    expect(markup).toContain("索引并发");
    expect(markup).toContain("检测到 16 个逻辑处理器");
    expect(markup).toContain("自动推荐 6；手动最大 15");
    expect(markup).toContain("自动（推荐 6）");
  });

  it("索引进行中将书名单独省略，并固定取消按钮区域", () => {
    const markup = renderToStaticMarkup(createElement(SearchIndexCard, { props: {
      query: "",
      onQueryChange: () => undefined,
      results: [],
      status: "idle",
      processed: 0,
      total: 0,
      indexStatus: "cancelling",
      indexProgress: { total: 33, completed: 12, currentBookTitle: "一本很长很长的书名" },
      onCancelIndex: () => undefined,
      onSelect: () => undefined,
      onClose: () => undefined,
    } }));

    expect(markup).toContain("正在取消索引 12/33 本");
    expect(markup).toContain("正在取消…");
    expect(markup).toContain('class="search-index-progress-book"');
    expect(markup).toContain('class="search-index-cancel" type="button" disabled=""');
  });

  it("索引统计的待处理数优先使用调用方提供的工作集", () => {
    expect(getSearchIndexPending({ total: 33, completed: 12 })).toBe(21);
    expect(getSearchIndexPending({ total: 33, completed: 12, pending: 7 })).toBe(7);
  });

  it("跨书结果（书架正文搜索）显示书籍来源和不可打开原因", () => {
    const originalText = `${"前".repeat(50)}测试正文${"后".repeat(100)}`;
    const result = presentCrossBookHit({
      contentHash: "a".repeat(64), title: "测试书", creator: "作者", chunkId: "all-1", spineIndex: 0,
      chapterTitle: "第一章", chapterPath: "c.xhtml", contentType: "body", originalText, normalizedText: originalText,
      textAnchor: { start: 10, end: 164, snippet: "前" },
    }, "测试正文", "源文件不可用");
    const markup = renderToStaticMarkup(createElement(SearchResultList, {
      results: [result],
      onSelect: () => undefined,
    }));
    expect(result.matchRanges).toEqual([{ start: 18, end: 22 }]);
    expect(markup).toContain("<mark>测试正文</mark>");
    expect(markup).toContain("测试书 · 作者");
    expect(markup).toContain("源文件不可用");
  });

  it("阅读器搜索面板只搜当前书：没有范围切换和全库索引卡", () => {
    const markup = renderToStaticMarkup(createElement(SearchPanel, {
      query: "",
      onQueryChange: () => undefined,
      results: [],
      status: "idle",
      processed: 0,
      total: 0,
      indexStatus: "confirmation",
      indexProgress: { total: 33, completed: 12 },
      onStartIndex: () => undefined,
      onSelect: () => undefined,
      onClose: () => undefined,
    }));
    expect(markup).not.toContain("全部书籍");
    expect(markup).not.toContain("建立全部书籍索引");
    expect(markup).toContain('class="search-input"');
  });
});

describe("search panel header input by layout", () => {
  async function mount(layout: "phone" | "centered" | "docked") {
    const dom = createReactDomHarness();
    const onClose = vi.fn();
    const panel = createElement(SearchPanel, {
      query: "", onQueryChange: () => undefined, results: [], status: "idle", processed: 0, total: 0,
      onSelect: () => undefined, onClose, docked: layout === "docked",
    });
    await dom.render(layout === "phone"
      ? createElement("div", { className: "app", "data-mobile-chrome": "true", "data-layout": "compact" }, panel)
      : createElement("div", { className: "app" }, panel));
    const doc = dom.container.ownerDocument;
    const win = doc.defaultView as unknown as typeof globalThis;
    const head = doc.querySelector(".search-head") as HTMLElement;
    const sheet = doc.querySelector(".search-panel") as HTMLElement;
    const captured = new Set<number>();
    Object.assign(head, {
      setPointerCapture: (id: number) => captured.add(id),
      hasPointerCapture: (id: number) => captured.has(id),
      releasePointerCapture: (id: number) => captured.delete(id),
    });
    let at = 0;
    const pointer = async (type: string, y: number, target: Element = head) => {
      const event = new win.Event(type, { bubbles: true, cancelable: true });
      Object.assign(event, { pointerId: 3, clientX: 50, clientY: y, button: 0, isPrimary: true });
      Object.defineProperty(event, "timeStamp", { value: (at += 16) });
      await dom.dispatch(target, event);
      return event;
    };
    return { dom, onClose, head, sheet, captured, pointer, close: doc.querySelector(".tb-close") as HTMLElement };
  }

  it("phone bottom sheet: the header is the shared sheet grip (pull down closes), never the invisible desktop move", async () => {
    const t = await mount("phone");
    try {
      const down = await t.pointer("pointerdown", 100);
      expect(down.defaultPrevented).toBe(false);
      await t.pointer("pointermove", 160);
      expect(t.sheet.style.transform).toBe("translateY(60px)");
      await t.pointer("pointermove", 220);
      await t.pointer("pointerup", 220);
      expect(t.onClose).toHaveBeenCalledTimes(1);
      expect(t.captured.size).toBe(0);
    } finally { await t.dom.dispose(); }
  });

  it("centered panel keeps free move; lost capture ends it; the close button and docked panel never capture", async () => {
    const t = await mount("centered");
    try {
      await t.pointer("pointerdown", 100);
      expect(t.captured.has(3)).toBe(true);
      await t.pointer("pointermove", 130);
      expect(t.sheet.getAttribute("style")).toContain("calc(-50% + 30px)");
      await t.pointer("lostpointercapture", 130);
      await t.pointer("pointermove", 200);
      expect(t.sheet.getAttribute("style")).toContain("calc(-50% + 30px)");
      t.captured.clear();
      await t.pointer("pointerdown", 100, t.close);
      expect(t.captured.size).toBe(0);
    } finally { await t.dom.dispose(); }
    const docked = await mount("docked");
    try {
      await docked.pointer("pointerdown", 100);
      expect(docked.captured.size).toBe(0);
    } finally { await docked.dom.dispose(); }
  });
});

describe("Issue #16 / ER-0228 search panel", () => {
  const basePanel = {
    query: "测试关键词",
    onQueryChange: () => undefined,
    results: [],
    status: "searching" as const,
    processed: 120,
    total: 1500,
    onSelect: () => undefined,
    onClose: () => undefined,
  };

  it("replaces the display/original segmented control with one switch", () => {
    const markup = renderToStaticMarkup(createElement(SearchPanel, {
      ...basePanel,
      searchView: "display",
      onSearchViewChange: () => undefined,
    }));
    expect(markup).toContain("search-origin-switch");
    expect(markup).toContain("搜索原文");
    // The app-wide switch, in the header next to close — not a bare checkbox row.
    expect(markup).toContain("search-head-actions");
    expect(markup).toContain("ui-switch");
    expect(markup).not.toContain("search-view-toggle");
    // A book without an active projection has no switch at all.
    const plain = renderToStaticMarkup(createElement(SearchPanel, { ...basePanel }));
    expect(plain).not.toContain("search-origin-switch");
  });

  it("renders only the visible rows of a windowed list and marks the current one", () => {
    const virtual = {
      count: 30000,
      rowAt: (index: number) => ({
        id: String(index),
        chapterTitle: `第 ${index + 1} 条`,
        snippet: "测试关键词",
        matchRanges: [{ start: 0, end: 5 }],
      }),
      onRange: () => undefined,
      currentIndex: 5,
    };
    const markup = renderToStaticMarkup(createElement(SearchPanel, {
      ...basePanel,
      status: "complete",
      count: 30000,
      virtual,
    }));
    expect(markup).toContain("search-results-window");
    expect(markup).toContain("height:3060000px");
    expect(markup).toContain("第 1 条");
    expect(markup).toContain("is-current");
    // The static list stays the shelf-search path.
    expect(markup).not.toContain("search-truncated");
  });

  it("uses the list's CSS row height for the viewport, hits and placeholders on resize", async () => {
    let height = "122px";
    const dom = createReactDomHarness({ computedStyle: element => ({
      getPropertyValue: name => element.classList.contains("search-results-window") && name === "--search-result-row-height" ? height : "",
    }) });
    let resize!: () => void;
    vi.stubGlobal("ResizeObserver", class {
      constructor(callback: () => void) { resize = callback; }
      observe() {}
      disconnect() {}
    });
    const onRange = vi.fn();
    try {
      await dom.render(createElement(SearchResultWindowList, { onSelect() {}, virtual: {
        count: 100, currentIndex: 10, onRange,
        rowAt: index => index === 10 ? { id: "10", chapterTitle: "第一章", snippet: "命中" } : undefined,
      } }));
      const spacer = dom.container.querySelector<HTMLElement>(".search-results-spacer")!;
      const current = spacer.querySelector<HTMLElement>(".is-current")!;
      expect(spacer.style.height).toBe("12200px");
      expect(current.style.top).toBe("1220px");
      expect((current.nextElementSibling as HTMLElement).style.top).toBe("1342px");
      expect(onRange).toHaveBeenLastCalledWith(3, 15);
      height = "102px";
      await dom.run(resize);
      expect(spacer.style.height).toBe("10200px");
      expect(current.style.top).toBe("1020px");
      expect((current.nextElementSibling as HTMLElement).style.top).toBe("1122px");
      expect(onRange).toHaveBeenLastCalledWith(3, 16);
    } finally { await dom.dispose(); }
  });
});

describe("ER-0228 review fixes in the panel", () => {
  it("offers resume while paused and a retry after a failed chapter", () => {
    const paused = renderToStaticMarkup(createElement(SearchPanel, {
      query: "测试关键词", onQueryChange: () => undefined, results: [], status: "paused",
      processed: 12, total: 300, count: 40, onSelect: () => undefined, onClose: () => undefined,
      onResume: () => undefined,
    }));
    expect(paused).toContain("搜索已暂停");
    expect(paused).toContain("继续搜索");
    const failed = renderToStaticMarkup(createElement(SearchPanel, {
      query: "测试关键词", onQueryChange: () => undefined, results: [], status: "error",
      processed: 12, total: 300, count: 40, onSelect: () => undefined, onClose: () => undefined,
      onResume: () => undefined,
    }));
    expect(failed).toContain("重试失败章节");
  });
});
