import { describe, expect, it, vi } from "vitest";
import { createElement } from "react";
import { renderToStaticMarkup } from "react-dom/server";
import { SidebarDrawer, type SidebarDrawerProps } from "./SidebarDrawer";
import { createSidebarNavigationMemory } from "./sidebarSwipe";
import { installMenuEdgeFades } from "./scrollEdgeFade";
import { createReactDomHarness } from "../test/reactDomHarness";
import { ReadingProgressStore } from "../features/reader-runtime/readingProgressStore";
import type { TocNode } from "../core/types";

const sampleToc: TocNode[] = [
  {
    label: "第一章 起航",
    href: "chapter1.xhtml",
    children: [
      { label: "1.1 港口", href: "chapter1.xhtml#port", children: [] },
      { label: "1.2 水手", href: "chapter1.xhtml#sailors", children: [] },
    ],
  },
  {
    label: "第二章 大海",
    href: "chapter2.xhtml",
    children: [],
  },
];

const sampleBookmarks = [
  {
    id: "bm1",
    spineIndex: 0,
    page: 2,
    anchorIndex: null,
    anchorRatio: null,
    text: "书签文字记录 1",
    chapterLabel: "第一章 起航",
    createdAtMs: 1700000000000,
  },
];

const sampleNotes = [
  {
    id: "note1",
    spineIndex: 0,
    chapterTitle: "第一章 起航",
    content: "我的读书笔记",
    selectedText: "这是选中的精彩文句",
    createdAtMs: 1700000000000,
  },
];

describe("Zen UI SidebarDrawer 组件与交互契约（Packet B）", () => {
  const baseProps: SidebarDrawerProps = {
    open: true,
    activeTab: "toc",
    onTabChange: vi.fn(),
    mode: "overlay",
    onModeChange: vi.fn(),
    onClose: vi.fn(),
    toc: sampleToc,
    activeHref: "chapter1.xhtml#port",
    onNavigateToc: vi.fn(),
    bookmarks: sampleBookmarks,
    onSelectBookmark: vi.fn(),
    notes: sampleNotes,
    onNavigateNote: vi.fn(),
  };

  it("关闭状态且为 overlay 模式时不渲染内容", () => {
    const html = renderToStaticMarkup(
      createElement(SidebarDrawer, { ...baseProps, open: false, mode: "overlay" })
    );
    expect(html).toBe("");
  });

  it("目录 Tab 正确渲染树形层级、活动项和 Segmented 选项卡", () => {
    const html = renderToStaticMarkup(
      createElement(SidebarDrawer, { ...baseProps, activeTab: "toc" })
    );
    expect(html).toContain("sidebar-drawer");
    expect(html).toContain("is-overlay");
    expect(html).toContain("is-open");
    expect(html).toContain("sidebar-tab active");
    expect(html).toContain("第一章 起航");
    expect(html).toContain("1.1 港口");
    expect(html).toContain("1.2 水手");
    expect(html).toContain("level-0");
    expect(html).toContain("level-1");
    // 活动项高亮
    expect(html).toContain("active");
  });

  it("大目录默认只展开当前章所在分支，其余分支收起", () => {
    const volumes: TocNode[] = Array.from({ length: 4 }, (_, v) => ({
      label: `卷${v}`,
      href: `v${v}.xhtml`,
      children: Array.from({ length: 10 }, (_, c) => ({ label: `卷${v}第${c}章`, href: `v${v}.xhtml#c${c}`, children: [] })),
    }));
    const html = renderToStaticMarkup(
      createElement(SidebarDrawer, { ...baseProps, toc: volumes, activeHref: "v2.xhtml#c3" })
    );
    expect(html).toContain("卷2第3章");
    expect(html).not.toContain("卷0第0章");
    expect(html).not.toContain("卷3第9章");
    expect(html).toContain("sidebar-toc-toggle is-open");
    expect(html.match(/aria-expanded="false"/g)).toHaveLength(3);

    const filtered = renderToStaticMarkup(createElement(SidebarDrawer, {
      ...baseProps,
      toc: volumes,
      activeHref: "v2.xhtml#c3",
      navigationMemory: { scrollTop: {}, tocFilter: "第9章" },
    }));
    expect(filtered).toContain("卷0第9章");
    expect(filtered).toContain("卷3第9章");
    expect(filtered).not.toContain("卷2第3章");
  });

  it("小目录保持全部展开；没有子级的平铺目录不出现折叠列", () => {
    const nested = renderToStaticMarkup(createElement(SidebarDrawer, { ...baseProps, activeHref: "chapter2.xhtml" }));
    expect(nested).toContain("1.2 水手");
    expect(nested).toContain('aria-expanded="true"');
    const flat = renderToStaticMarkup(createElement(SidebarDrawer, {
      ...baseProps,
      toc: [{ label: "甲", href: "a.xhtml", children: [] }, { label: "乙", href: "b.xhtml", children: [] }],
      activeHref: "a.xhtml",
    }));
    expect(flat).not.toContain("sidebar-toc-toggle");
    expect(flat).not.toContain("has-toggle-column");
  });

  it("千行目录只挂载当前窗口，仍能首次显示远处的活动章", () => {
    const toc = Array.from({ length: 1400 }, (_, i) => ({ label: `Chapter ${i}`, href: `${i}.xhtml`, children: [] }));
    const html = renderToStaticMarkup(createElement(SidebarDrawer, { ...baseProps, toc, activeHref: "1200.xhtml" }));
    expect(html.match(/role="treeitem"/g)!.length).toBeLessThan(45);
    expect(html).toContain("Chapter 1200</span>");
    expect(html).not.toContain("Chapter 0</span>");
    expect(html).toContain('aria-setsize="1400"');
    expect(html).toContain('aria-posinset="1201"');
  });

  it("书签 Tab 正确渲染书签列表与所属章节", () => {
    const html = renderToStaticMarkup(
      createElement(SidebarDrawer, { ...baseProps, activeTab: "bookmarks" })
    );
    expect(html).toContain("sidebar-bookmark-card");
    expect(html).toContain("书签文字记录 1");
    expect(html).toContain("第一章 起航");
  });

  it("笔记 Tab 正确渲染笔记内容、原文引用与所属章节", () => {
    const html = renderToStaticMarkup(
      createElement(SidebarDrawer, { ...baseProps, activeTab: "notes" })
    );
    expect(html).toContain("sidebar-note-card");
    expect(html).toContain("我的读书笔记");
    expect(html).toContain("这是选中的精彩文句");
    expect(html).toContain("第一章 起航");
  });

  it("刚删除的笔记在原位显示撤销条，删除按钮一步、不再出现二次确认", () => {
    const notes = [...sampleNotes, { ...sampleNotes[0], id: "note2", content: "第二条笔记" }];
    const live = renderToStaticMarkup(
      createElement(SidebarDrawer, { ...baseProps, activeTab: "notes", notes, onDeleteNote: vi.fn() })
    );
    expect(live).not.toContain("确认删除");
    expect(live).toContain("笔记 (2)");
    const html = renderToStaticMarkup(
      createElement(SidebarDrawer, { ...baseProps, activeTab: "notes", notes, onDeleteNote: vi.fn(),
        pendingDeleteNotes: new Map([["note1", Date.now()]]), onUndoDeleteNote: vi.fn() })
    );
    expect(html.match(/sidebar-note-card/g)).toHaveLength(1);
    expect(html).toContain("ui-undo-pill");
    expect(html).toContain("已删除笔记");
    expect(html).toContain("我的读书笔记");
    expect(html).toContain("撤销");
    expect(html).toContain("笔记 (1)");

    // 连续删除：每条各有一条撤销条。
    const both = renderToStaticMarkup(
      createElement(SidebarDrawer, { ...baseProps, activeTab: "notes", notes, onDeleteNote: vi.fn(),
        pendingDeleteNotes: new Map([["note1", Date.now()], ["note2", Date.now()]]), onUndoDeleteNote: vi.fn() })
    );
    expect(both.match(/ui-undo-pill /g)).toHaveLength(2);
    expect(both).not.toContain("sidebar-note-card");
  });

  it("有最近删除的内容时笔记页底部出现入口和条数，没有时不出现", () => {
    const none = renderToStaticMarkup(createElement(SidebarDrawer, { ...baseProps, activeTab: "notes", notes: sampleNotes }));
    expect(none).not.toContain("sidebar-notes-bin-entry");
    const html = renderToStaticMarkup(
      createElement(SidebarDrawer, { ...baseProps, activeTab: "notes", notes: [],
        deletedNotes: [{ ...sampleNotes[0], id: "gone" }], onRestoreDeletedNote: vi.fn() })
    );
    expect(html).toContain("sidebar-notes-bin-entry");
    expect(html).toContain("最近删除");
    expect(html).toContain('sidebar-notes-bin-count">1<');
  });

  it("笔记条目带颜色条；纯高亮以原文为正文、按钮为添加笔记", () => {
    const notes = [
      { ...sampleNotes[0], id: "pure", content: "", selectedText: "只划不写的句子", style: "highlight" as const, color: "green" as const },
      { ...sampleNotes[0], id: "hex", color: "#d9691f" as const, style: "squiggly" as const },
    ];
    const html = renderToStaticMarkup(
      createElement(SidebarDrawer, { ...baseProps, activeTab: "notes", notes, onEditNote: vi.fn(), onDeleteNote: vi.fn() })
    );
    expect(html).toContain("sidebar-note-card hl-c-green");
    expect(html).toContain("--hl-hex:#d9691f");
    expect(html).toContain("sidebar-note-content is-quote");
    expect(html).toContain("只划不写的句子");
    expect(html.match(/sidebar-note-selection/g)).toHaveLength(1);
    expect(html).toContain("添加笔记");
    expect(html).toContain("编辑");
    expect(html).not.toContain("icon-share");
    const shared = renderToStaticMarkup(
      createElement(SidebarDrawer, { ...baseProps, activeTab: "notes", notes, onEditNote: vi.fn(), onShareNote: vi.fn(), onDeleteNote: vi.fn() })
    );
    expect(shared.match(/icon-share/g)).toHaveLength(2);
    expect(shared).toContain("分享");
  });

  it("三个页签保留可滚动容器和可见滚动条（Issue #16）", () => {
    const html = renderToStaticMarkup(
      createElement(SidebarDrawer, { ...baseProps })
    );
    expect(html).toContain("sidebar-pane sidebar-toc-pane");
    expect(html).toContain("sidebar-pane sidebar-bookmarks-pane");
    expect(html).toContain("sidebar-pane sidebar-notes-pane");
    expect(html).not.toContain("scrollbar-hidden");
  });

  it("宽屏停靠时提供可访问的宽度拖拽手柄，自动收起保留离场类", () => {
    const resizable = renderToStaticMarkup(createElement(SidebarDrawer, {
      ...baseProps, mode: "docked", resizable: true, dockWidth: 360,
    }));
    expect(resizable).toContain("sidebar-dock-resize");
    expect(resizable).toContain('role="separator"');
    expect(resizable).toContain('aria-orientation="vertical"');
    expect(resizable).toContain('aria-valuemin="280"');
    expect(resizable).toContain('aria-valuemax="480"');
    expect(resizable).toContain('aria-valuenow="360"');
    expect(resizable).toContain("sidebar-dock-resize-hint");

    const collapsed = renderToStaticMarkup(createElement(SidebarDrawer, {
      ...baseProps, open: false, mode: "docked", autoCollapsed: true,
    }));
    expect(collapsed).toContain("is-auto-collapsed");
    expect(collapsed).toContain("is-docked");
  });

  it("固定模式将遮罩切为不拦截输入的驻留态，图钉同步标记按下", () => {
    const html = renderToStaticMarkup(
      createElement(SidebarDrawer, { ...baseProps, mode: "docked" })
    );
    expect(html).toContain("is-docked");
    expect(html).toContain("sidebar-backdrop can-dock is-docked");
    expect(html).toContain('aria-pressed="true"');
  });

  it("支持左侧 (side-left) 与右侧 (side-right) 方向类，支持左右双向弹出动画契约", () => {
    const leftHtml = renderToStaticMarkup(
      createElement(SidebarDrawer, { ...baseProps, side: "left" })
    );
    expect(leftHtml).toContain("side-left");

    const rightHtml = renderToStaticMarkup(
      createElement(SidebarDrawer, { ...baseProps, side: "right" })
    );
    expect(rightHtml).toContain("side-right");
  });

  it("当目录章节数超过 8 个时渲染章节过滤输入框", () => {
    const largeToc: TocNode[] = Array.from({ length: 12 }, (_, i) => ({
      label: `第 ${i + 1} 章 标题`,
      href: `ch${i + 1}.xhtml`,
      children: [],
    }));
    const html = renderToStaticMarkup(
      createElement(SidebarDrawer, { ...baseProps, toc: largeToc, activeTab: "toc" })
    );
    expect(html).toContain("sidebar-toc-filter-input");
    expect(html).toContain("过滤章节...");
  });

  it("书签 Tab 当提供 onDeleteBookmark 时渲染单个书签删除按键", () => {
    const html = renderToStaticMarkup(
      createElement(SidebarDrawer, {
        ...baseProps,
        activeTab: "bookmarks",
        onDeleteBookmark: vi.fn(),
      })
    );
    expect(html).toContain("sidebar-bookmark-del-btn");
    expect(html).toContain("删除此书签");
  });

  describe("TOC locate and reopen", () => {
    const toc: TocNode[] = Array.from({ length: 200 }, (_, i) => ({ label: `Chapter ${i}`, href: `c${i}.xhtml`, children: [] }));
    toc[140].children = [{ label: "Part", href: "c140.xhtml#part", children: [
      { label: "Section", href: "c140.xhtml#section", children: [] },
    ] }];
    const sectionHref = "c140.xhtml#section";
    const sectionKey = "140.0.0";
    const paneHeight = 600, listInset = 8, rowHeight = 32;
    const centered = (index: number) => listInset + (index + 0.5) * rowHeight - paneHeight / 2;

    function setup() {
      const getStyle = vi.fn(() => ({ height: `${rowHeight}px`, boxSizing: "border-box", transform: "none" }));
      const dom = createReactDomHarness({ resizeObserver: true, animationFrames: 0, computedStyle: getStyle, matchMedia: () => true });
      dom.metrics(dom.window.HTMLElement.prototype, { clientHeight: paneHeight, offsetTop: listInset });
      // linkedom doesn't track document.activeElement when an element is focused.
      let focused: HTMLElement | null = null;
      dom.define(dom.window.document, "activeElement", { get: () => focused });
      dom.define(dom.window.HTMLElement.prototype, "focus", {
        value(this: HTMLElement) { focused = this; },
      });
      const memory = createSidebarNavigationMemory();
      const onNavigateToc = vi.fn();
      const render = (overrides: Partial<SidebarDrawerProps> = {}) => dom.render(createElement(SidebarDrawer, {
        ...baseProps, warm: true, compact: true, navigationMemory: memory, toc, activeHref: "c120.xhtml", onNavigateToc, ...overrides,
      }));
      const tab = () => dom.container.querySelector<HTMLElement>(".sidebar-toc-tab")!;
      const pane = () => dom.container.querySelector<HTMLElement>(".sidebar-toc-pane")!;
      const active = () => pane().querySelector('[aria-current="location"]')?.getAttribute("data-toc-key");
      const locate = () => tab().querySelector<HTMLButtonElement>(".sidebar-toc-locate")!;
      const input = () => tab().querySelector<HTMLInputElement>(".sidebar-toc-filter-input")!;
      const scroll = (top: number) => {
        pane().scrollTop = top;
        return dom.dispatch(pane(), new dom.window.Event("scroll"));
      };
      return { dom, memory, onNavigateToc, render, tab, pane, active, locate, input, scroll, getStyle };
    }

    it("reveals both active branches and centers Locate on the primary leaf", async () => {
      const { dom, memory, render, pane, locate, scroll } = setup();
      const progressStore = new ReadingProgressStore();
      const nested = [...toc];
      const previous = "c139.xhtml#end";
      nested[139] = { ...toc[139], children: [{ label: "End", href: previous, children: [] }] };
      progressStore.patchDerived({ activeHref: sectionHref, activeHrefs: [previous, sectionHref] });
      const keys = () => Array.from(pane().querySelectorAll('.active[aria-current="location"]'), el => el.getAttribute("data-toc-key"));
      try {
        await render({ toc: nested, progressStore });
        expect(keys()).toEqual(["139.0", sectionKey]);
        expect(memory.tocExpanded).toEqual(new Set(["139", "140", "140.0"]));
        expect(memory.tocLastActiveKey).toBe(sectionKey);
        expect(pane().scrollTop).toBe(centered(143));
        await scroll(200);
        await dom.click(locate());
        expect(pane().scrollTop).toBe(centered(143));
        await dom.run(() => progressStore.patchDerived({ activeHrefs: [sectionHref] }));
        expect(keys()).toEqual([sectionKey]);
      } finally { await dom.dispose(); }
    });

    it("keeps the toolbar outside the edge-fading scroller and hides both under one tabpanel", async () => {
      const { dom, render, tab, pane, locate, input, scroll } = setup();
      dom.frames();
      vi.useFakeTimers();
      let stopFades: (() => void) | undefined;
      try {
        await render({ activeTab: "bookmarks" });
        const scroller = pane();
        expect(scroller.parentElement).toBe(tab());
        expect(tab().querySelector(".sidebar-toc-toolbar")).toBeNull();

        await render();
        const toolbar = tab().querySelector(".sidebar-toc-toolbar")!;
        expect(tab().firstElementChild).toBe(toolbar);
        expect(toolbar.nextElementSibling).toBe(scroller);
        expect(toolbar.contains(input())).toBe(true);
        expect(toolbar.contains(locate())).toBe(true);
        expect(scroller.querySelector('[role="tree"]')).not.toBeNull();
        expect(tab().getAttribute("role")).toBe("tabpanel");
        expect(tab().getAttribute("aria-label")).toBe("目录");
        expect(tab().getAttribute("aria-hidden")).toBe("false");
        expect(tab().hasAttribute("inert")).toBe(false);
        expect(scroller.hasAttribute("role")).toBe(false);

        const scrollHeight = toc.length * rowHeight + 2 * listInset;
        dom.metrics(scroller, { scrollHeight });
        stopFades = installMenuEdgeFades(dom.container);
        for (const [top, state] of [[0, "bottom"], [200, "top bottom"], [scrollHeight - paneHeight, "top"]] as const) {
          await scroll(top);
          await dom.run(() => { vi.advanceTimersByTime(16); });
          expect(scroller.getAttribute("data-edge-fade")).toBe(state);
          expect(toolbar.closest("[data-edge-fade]")).toBeNull();
        }

        await render({ activeTab: "bookmarks" });
        expect(tab().getAttribute("aria-hidden")).toBe("true");
        expect(tab().hasAttribute("inert")).toBe(true);
        expect(tab().firstElementChild).toBe(toolbar);
        expect(pane()).toBe(scroller);
      } finally {
        stopFades?.();
        await dom.dispose();
        vi.useRealTimers();
      }
    });

    it("scrolls keyboard focus to a virtual row only when it is outside the list viewport", async () => {
      const { dom, render, memory, pane, scroll } = setup();
      const press = (target: Element, key: string) => dom.dispatch(target,
        Object.assign(new dom.window.Event("keydown", { bubbles: true, cancelable: true }), { key }));
      const row = (key: number) => pane().querySelector<HTMLElement>(`[data-toc-key="${key}"]`)!;
      try {
        await render();
        await press(row(120), "End");
        expect(document.activeElement).toBe(row(199));
        expect(memory.scrollTop.toc).toBe(listInset + toc.length * rowHeight - paneHeight);

        await press(row(199), "Home");
        expect(document.activeElement).toBe(row(0));
        expect(pane().scrollTop).toBe(listInset);
        await scroll(listInset - 1);
        await press(row(0), "Home");
        expect(pane().scrollTop).toBe(listInset - 1);
      } finally {
        await dom.dispose();
      }
    });

    it("anchors row-height changes to the first visible row after accounting for the list inset", async () => {
      const { dom, render, pane, scroll, getStyle } = setup();
      try {
        await render();
        // Past one row height in pane coordinates, but still inside row zero.
        await scroll(rowHeight + listInset - 1);
        getStyle.mockReturnValue({ height: "40px", boxSizing: "border-box", transform: "none" });
        await render({ activeHref: "c121.xhtml" });
        expect(pane().scrollTop).toBe(rowHeight + listInset - 1);
      } finally {
        await dom.dispose();
      }
    });

    it("clears a no-match filter, expands every ancestor and re-centers repeatedly on the same virtual row", async () => {
      const { dom, memory, onNavigateToc, render, pane, active, locate, input, scroll } = setup();
      try {
        await render({ activeHref: sectionHref });
        for (const key of ["140.0", "140"]) {
          await dom.click(pane().querySelector(`[data-toc-key="${key}"] .sidebar-toc-toggle`)!);
        }
        expect(memory.tocExpanded?.size).toBe(0);
        // linkedom: use the native value setter and a key event for React's input change.
        const filter = input();
        Object.assign(filter, { attachEvent() {}, detachEvent() {} });
        await dom.dispatch(filter, new dom.window.Event("focusin", { bubbles: true }));
        Object.getOwnPropertyDescriptor(Object.getPrototypeOf(filter), "value")!.set!.call(filter, "no matches");
        await dom.dispatch(filter, new dom.window.Event("keyup", { bubbles: true }));
        expect(memory.tocFilter).toBe("no matches");
        expect(active()).toBeUndefined();
        expect(locate().title).toBe("定位当前章节");
        expect(locate().getAttribute("aria-label")).toBe(locate().title);

        await dom.click(locate());
        expect(input().value).toBe("");
        expect(memory.tocFilter).toBe("");
        expect(memory.tocExpanded).toEqual(new Set(["140", "140.0"]));
        expect(active()).toBe(sectionKey);
        expect(pane().scrollTop).toBe(centered(142));
        expect(memory.scrollTop.toc).toBe(centered(142));
        expect(pane().querySelectorAll('[role="treeitem"]').length).toBeLessThan(45);

        await scroll(280.5);
        expect(memory.scrollTop.toc).toBe(280.5);
        await dom.click(locate());
        expect(pane().scrollTop).toBe(centered(142));
        expect(onNavigateToc).not.toHaveBeenCalled();
      } finally {
        await dom.dispose();
      }
    });

    it("is disabled without an active TOC entry and absent if the TOC is empty", async () => {
      const { dom, render, locate } = setup();
      try {
        await render({ toc: sampleToc, activeHref: "not-in-toc.xhtml" });
        expect(locate().disabled).toBe(true);
        await render({ toc: [] });
        expect(locate()).toBeNull();
      } finally {
        await dom.dispose();
      }
    });

    it("reveals the active branch again on same-chapter reopen without re-centering", async () => {
      const { dom, render, memory, pane, scroll } = setup();
      try {
        await render({ activeHref: sectionHref });
        await dom.click(pane().querySelector('[data-toc-key="140"] .sidebar-toc-toggle')!);
        expect(memory.tocExpanded?.has("140")).toBe(false);
        await scroll(180.5);
        await render({ open: false, activeHref: sectionHref });
        await render({ activeHref: sectionHref });
        expect(memory.tocExpanded?.has("140")).toBe(true);
        expect(memory.scrollTop.toc).toBe(180.5);
        expect(pane().scrollTop).toBe(180.5);
      } finally {
        await dom.dispose();
      }
    });

    it.each(["drawer", "tab"] as const)("centers and focuses the active row only after the chapter changes while away from the TOC %s", async away => {
      const { dom, memory, render, pane, active, scroll } = setup();
      const inactive: Partial<SidebarDrawerProps> = away === "drawer" ? { open: false } : { activeTab: "bookmarks" };
      try {
        await render();
        expect(pane().scrollTop).toBe(centered(120));
        await scroll(123.5);
        const tabButton = dom.container.querySelector<HTMLElement>('[role="tab"]')!;
        tabButton.focus();
        await render(inactive);
        await render();
        expect(document.activeElement).toBe(tabButton);
        expect(pane().scrollTop).toBe(123.5);
        expect(memory.scrollTop.toc).toBe(123.5);

        await render(inactive);
        await render({ ...inactive, activeHref: sectionHref });
        await scroll(16); // an inactive pane must not record a scroll event
        expect(memory.tocLastActiveKey).toBe("120");
        expect(memory.tocExpanded?.size).toBe(0);
        expect(memory.scrollTop.toc).toBe(123.5);
        expect(document.activeElement).toBe(tabButton);
        await render({ activeHref: sectionHref });
        expect(memory.tocLastActiveKey).toBe(sectionKey);
        expect(active()).toBe(sectionKey);
        expect(document.activeElement).toBe(pane().querySelector('[role="treeitem"][aria-current="location"]'));
        expect(pane().scrollTop).toBe(centered(142));
        expect(memory.scrollTop.toc).toBe(centered(142));

        // A regular chapter change while continuously live doesn't pull the TOC away.
        await scroll(80.25);
        await render();
        expect(memory.scrollTop.toc).toBe(80.25);
        await render(inactive);
        await render();
        expect(pane().scrollTop).toBe(80.25);
      } finally {
        await dom.dispose();
      }
    });

    it("keeps a prepared TOC unmeasured and defers auto-center behind a preserved filter", async () => {
      const { dom, memory, render, tab, pane, active, input, getStyle } = setup();
      try {
        memory.tocFilter = "Chapter 120";
        await render({ open: false, activeHref: sectionHref });
        expect(memory).toEqual({ scrollTop: {}, tocFilter: "Chapter 120" });
        expect(getStyle).not.toHaveBeenCalled();
        await render();

        await render({ open: false });
        await render({ activeHref: sectionHref });
        expect(input().value).toBe("Chapter 120");
        expect(active()).toBeUndefined();
        expect(pane().scrollTop).toBe(0);
        await dom.click(tab().querySelector(".sidebar-toc-filter-clear")!);
        expect(active()).toBe(sectionKey);
        expect(document.activeElement).toBe(pane().querySelector('[role="treeitem"][aria-current="location"]'));
        expect(pane().scrollTop).toBe(centered(142));
      } finally {
        await dom.dispose();
      }
    });

    it("renders the GPU sliding pill indicator synced with the active tab index", async () => {
      const { dom, render } = setup();
      try {
        await render({ activeTab: "toc" });
        const tabs = dom.container.querySelector(".sidebar-tabs") as HTMLElement;
        expect(tabs.querySelector(".sidebar-tab-pill")).not.toBeNull();
        expect(tabs.style.getPropertyValue("--sidebar-tab-index")).toBe("0");

        await render({ activeTab: "bookmarks" });
        expect(tabs.style.getPropertyValue("--sidebar-tab-index")).toBe("1");

        await render({ activeTab: "notes" });
        expect(tabs.style.getPropertyValue("--sidebar-tab-index")).toBe("2");
      } finally {
        await dom.dispose();
      }
    });

    it("skips redundant getComputedStyle re-measurement on initial no-op ResizeObserver callback for a 2,239-item TOC", async () => {
      const bigToc: TocNode[] = Array.from({ length: 2239 }, (_, i) => ({
        label: `第${i + 1}章`,
        href: `c${i}.xhtml`,
        children: [],
      }));
      const getStyle = vi.fn(() => ({ height: "32px", boxSizing: "border-box", transform: "none" }));
      const dom = createReactDomHarness({ animationFrames: 0, computedStyle: getStyle, matchMedia: () => false });
      const callbacks: ResizeObserverCallback[] = [];
      class ManualResizeObserver {
        constructor(cb: ResizeObserverCallback) { callbacks.push(cb); }
        observe() {}
        unobserve() {}
        disconnect() {}
      }
      vi.stubGlobal("ResizeObserver", ManualResizeObserver);
      dom.define(dom.window, "ResizeObserver", { value: ManualResizeObserver, writable: true });
      dom.metrics(dom.window.HTMLElement.prototype, { clientWidth: 320, clientHeight: 600, offsetTop: 8 });
      try {
        await dom.render(createElement(SidebarDrawer, {
          ...baseProps,
          toc: bigToc,
          activeHref: "c100.xhtml",
        }));
        const pane = dom.container.querySelector<HTMLElement>(".sidebar-toc-pane")!;
        expect(getStyle).toHaveBeenCalledTimes(1);

        // Initial ResizeObserver notification with identical dimensions must NOT re-measure.
        await dom.run(() => {
          for (const cb of callbacks) {
            cb([{ target: pane, contentRect: { width: 320, height: 600 } } as unknown as ResizeObserverEntry], {} as ResizeObserver);
          }
        });
        expect(getStyle).toHaveBeenCalledTimes(1);

        // An actual pane height change DOES re-measure.
        await dom.run(() => {
          for (const cb of callbacks) {
            cb([{ target: pane, contentRect: { width: 320, height: 720 } } as unknown as ResizeObserverEntry], {} as ResizeObserver);
          }
        });
        expect(getStyle).toHaveBeenCalledTimes(2);
      } finally {
        await dom.dispose();
      }
    });
  });
});
