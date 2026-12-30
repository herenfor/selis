import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { createElement } from "react";
import { renderToStaticMarkup } from "react-dom/server";
import { TitleBar, SHELF_TITLEBAR_HOST_ID } from "./TitleBar";
import { ShelfView, type ShelfViewProps } from "./ShelfView";
import { emptyOrganization } from "./libraryOrganization";
import type { ShelfEntry } from "./shelf";
import { clearAppBuildSession, setAppBuildSession } from "../config/appBuildSession";
import { createReactDomHarness } from "../test/reactDomHarness";
import { installBrowserContextMenuPolicy } from "../platform/browserContextMenu";

beforeEach(() => {
  setAppBuildSession({
    source: "desktop",
    buildInfo: { version: "0.2.7", edition: "core", protocolVersion: 1, target: "x86_64-pc-windows-msvc", profile: "debug", debug: true },
  });
});

afterEach(() => clearAppBuildSession());

describe("CSD TitleBar 组件与样式契约（Zen UI Packet A）", () => {
  it("统一白名单拦截顶栏与空白处菜单，保留输入框编辑菜单", async () => {
    const dom = createReactDomHarness();
    const uninstall = installBrowserContextMenuPolicy(dom.window.document);
    try {
      await dom.render(createElement("div", null,
        createElement(TitleBar, { view: "reader", title: "A book", zenMode: true }),
        createElement("main", null, createElement("input"))));
      for (const selector of [".titlebar-book-title", ".titlebar-controls", ".titlebar-zen-sensor", "main"]) {
        const target = dom.container.querySelector(selector);
        expect(target, selector).not.toBeNull();
        const event = new dom.window.Event("contextmenu", { bubbles: true, cancelable: true });
        await dom.dispatch(target!, event);
        expect(event.defaultPrevented, selector).toBe(true);
      }
      for (const selector of ["input"]) {
        const event = new dom.window.Event("contextmenu", { bubbles: true, cancelable: true });
        await dom.dispatch(dom.container.querySelector(selector)!, event);
        expect(event.defaultPrevented, selector).toBe(false);
      }
    } finally {
      uninstall();
      await dom.dispose();
    }
  });

  it("非 Tauri 桌面环境书架视图静默不渲染", () => {
    vi.stubGlobal("window", {});
    try {
      const html = renderToStaticMarkup(createElement(TitleBar, { view: "shelf" }));
      expect(html).toBe("");
    } finally {
      vi.unstubAllGlobals();
    }
  });

  it("Tauri 桌面环境正确渲染结构、拖拽区域与三联控制按键", () => {
    vi.stubGlobal("window", { __TAURI_INTERNALS__: {} });
    try {
      const htmlShelf = renderToStaticMarkup(createElement(TitleBar, { view: "shelf", title: "我的书架" }));
      expect(htmlShelf).toContain("titlebar-shelf");
      expect(htmlShelf).toContain("我的书架");
      expect(htmlShelf).toContain("titlebar-minimize");
      expect(htmlShelf).toContain("titlebar-maximize");
      expect(htmlShelf).toContain("titlebar-close");
      expect(htmlShelf).toContain("data-tauri-drag-region");

      const htmlReader = renderToStaticMarkup(createElement(TitleBar, {
        view: "reader",
        title: "Moby-Dick",
        chapterTitle: "Chapter 1",
        onBackToShelf: () => {},
        onToggleBookmark: () => {},
        onToggleSidebar: () => {},
        onToggleAppearance: () => {},
        onOpenSearch: () => {},
      }));
      expect(htmlReader).toContain("titlebar-reader");
      expect(htmlReader).toContain("titlebar-controls");
      expect(htmlReader).toContain("titlebar-close");
      expect(htmlReader).toContain("Moby-Dick");
      expect(htmlReader).not.toContain("titlebar-progress-pill");
      expect(htmlReader).toContain("titlebar-back-btn");
      // One entry to the sidebar: the "目录" button on the left.
      expect(htmlReader).toContain("titlebar-toc-btn");
      expect(htmlReader).not.toContain("titlebar-sidebar-btn");
      expect(htmlReader).toContain("titlebar-appearance-btn");
      expect(htmlReader).toContain("titlebar-search-btn");
      expect(htmlReader).toContain("titlebar-bookmark-btn");
      expect(htmlReader).toContain("data-tauri-drag-region");
    } finally {
      vi.unstubAllGlobals();
    }
  });

  it("Android mobile shell 隐藏桌面窗口控制与拖拽区", () => {
    vi.stubGlobal("window", { __TAURI_INTERNALS__: {} });
    setAppBuildSession({
      source: "desktop",
      buildInfo: {
        version: "0.2.7",
        edition: "core",
        protocolVersion: 1,
        target: "aarch64-linux-android",
        profile: "debug",
        debug: true,
      },
    });
    try {
      const html = renderToStaticMarkup(createElement(TitleBar, {
        view: "reader",
        title: "Moby-Dick",
        onBackToShelf: () => {},
      }));
      expect(html).toContain("titlebar-reader");
      expect(html).not.toContain("titlebar-controls");
      expect(html).not.toContain("titlebar-minimize");
      expect(html).not.toContain("titlebar-maximize");
      expect(html).not.toContain("titlebar-close");
      expect(html).not.toContain("data-tauri-drag-region");
      const zenHtml = renderToStaticMarkup(createElement(TitleBar, { view: "reader", zenMode: true, onToggleFullscreen: () => {} }));
      expect(zenHtml).not.toContain("zen-hidden");
      expect(zenHtml).not.toContain("is-floating");
      // Browser fullscreen/Zen tools remain available without native window chrome.
      setAppBuildSession({ source: "browser", edition: "core", debug: true });
      vi.stubGlobal("window", {});
      const webHtml = renderToStaticMarkup(createElement(TitleBar, { view: "reader", onToggleFullscreen: () => {} }));
      expect(webHtml).toContain("titlebar-fullscreen-btn");
      expect(webHtml).not.toContain("titlebar-controls");
    } finally {
      clearAppBuildSession();
      vi.unstubAllGlobals();
    }
  });

  it("沉浸模式（Zen Mode）在无菜单打开时增加 zen-hidden 样式", () => {
    vi.stubGlobal("window", { __TAURI_INTERNALS__: {} });
    try {
      const htmlZen = renderToStaticMarkup(createElement(TitleBar, {
        view: "reader",
        title: "Zen Reading",
        zenMode: true,
        onBackToShelf: () => {},
      }));
      expect(htmlZen).toContain("zen-hidden");
      expect(htmlZen).toContain("titlebar-zen-sensor");

      // 当有浮层或侧边栏打开时，沉浸隐藏自动失效，保持顶栏可见
      const htmlWithMenu = renderToStaticMarkup(createElement(TitleBar, {
        view: "reader",
        title: "Zen Reading",
        zenMode: true,
        appearanceOpen: true,
        onBackToShelf: () => {},
      }));
      expect(htmlWithMenu).not.toContain("zen-hidden");
      expect(htmlWithMenu).not.toContain("titlebar-zen-sensor");
    } finally {
      vi.unstubAllGlobals();
    }
  });

  it("左侧提供无底衬纯图标 [书架] 与 [导览] 双键组，并移除冗余的顶栏进度胶囊；顶栏图钉与设置里的“自动隐藏”是同一个开关", () => {
    vi.stubGlobal("window", { __TAURI_INTERNALS__: {} });
    try {
      const html = renderToStaticMarkup(createElement(TitleBar, {
        view: "reader",
        title: "Test Book",
        onBackToShelf: () => {},
        onToggleSidebar: () => {},
        progressPct: 42,
        chapterIndex: 0,
        totalChapters: 10,
      }));
      expect(html).toContain("titlebar-nav-group");
      expect(html).toContain("titlebar-action-btn titlebar-back-btn is-icon-only");
      expect(html).toContain("titlebar-action-btn titlebar-toc-btn");
      expect(html).toContain('aria-label="切换导览侧边栏"');
      // Without the toggle wired (phones) there is no pin.
      expect(html).not.toContain("titlebar-pin-btn");
      expect(html).not.toContain("titlebar-progress-pill");
      const pinned = renderToStaticMarkup(createElement(TitleBar, {
        view: "reader", title: "Test Book", onBackToShelf: () => {}, zenMode: false, onToggleZenMode: () => {},
      }));
      expect(pinned).toMatch(/titlebar-pin-btn active"[^>]*aria-pressed="true"/);
      const autoHide = renderToStaticMarkup(createElement(TitleBar, {
        view: "reader", title: "Test Book", onBackToShelf: () => {}, zenMode: true, onToggleZenMode: () => {},
      }));
      expect(autoHide).toMatch(/titlebar-pin-btn"[^>]*aria-pressed="false"/);
    } finally {
      vi.unstubAllGlobals();
    }
  });

  it("顶栏中央保留纯窗口拖拽区，不再重复渲染进度胶囊", () => {
    vi.stubGlobal("window", { __TAURI_INTERNALS__: {} });
    try {
      const html = renderToStaticMarkup(createElement(TitleBar, {
        view: "reader",
        title: "Progress Capsule",
        onBackToShelf: () => {},
        onToggleSidebar: () => {},
        progressPct: 42,
        chapterIndex: 0,
        totalChapters: 10,
      }));
      expect(html).not.toContain("titlebar-progress-pill");
      expect(html).toContain('titlebar-drag-area titlebar-middle" data-tauri-drag-region');
    } finally {
      vi.unstubAllGlobals();
    }
  });

  it("单本书显示书名 · 作者和“＋”；两本以上才显示标签条，不再渲染顶栏进度胶囊", () => {
    vi.stubGlobal("window", { __TAURI_INTERNALS__: {} });
    try {
      const tabs = (n: number) => ({
        tabs: Array.from({ length: n }, (_, i) => ({ id: `b${i}`, title: `书${i}` })),
        activeId: "b0", max: 5, recent: [], onSelect: () => {}, onClose: () => {}, onOpenNew: () => {}, onPickFromShelf: () => {},
      });
      const props = {
        view: "reader" as const,
        title: "诡屋 01",
        author: "雨穴",
        chapterTitle: "第三章 记忆中的平面图",
        progressPct: 48,
        chapterIndex: 8,
        totalChapters: 10,
      };
      const single = renderToStaticMarkup(createElement(TitleBar, { ...props, readerTabs: tabs(1) }));
      expect(single).not.toContain('class="titlebar-reader-tabs"');
      expect(single).toMatch(/titlebar-reader-single[\s\S]*titlebar-author[\s\S]*titlebar-reader-tabs-new"[^>]*aria-label="新开一本"/);
      expect(single).toContain("titlebar-author");
      expect(single).toContain("雨穴");
      expect(single).not.toContain("titlebar-progress-pill");

      const many = renderToStaticMarkup(createElement(TitleBar, { ...props, readerTabs: tabs(2) }));
      expect(many).toContain('class="titlebar-reader-tabs"');
      expect(many).not.toContain("titlebar-author");
      expect(many).toContain('aria-label="新开一本"');
      // At the limit the + button is off and says why.
      const full = renderToStaticMarkup(createElement(TitleBar, { ...props, readerTabs: tabs(5) }));
      expect(full).toMatch(/titlebar-reader-tabs-new"[^>]*aria-label="最多同时开 5 本，先关掉一本"[^>]*disabled/);
    } finally {
      vi.unstubAllGlobals();
    }
  });

  it("触屏顶栏：书名下一行写章名，不写作者", () => {
    vi.stubGlobal("window", {});
    try {
      const html = renderToStaticMarkup(createElement(TitleBar, {
        view: "reader",
        mobileCompact: true,
        title: "诡屋 01",
        author: "雨穴",
        chapterTitle: "第一章 诡异的住家",
        progressPct: 10,
      }));
      expect(html).toContain("titlebar-book-meta is-stacked");
      expect(html).toContain("第一章 诡异的住家");
      expect(html).not.toContain("雨穴");
      expect(html).not.toContain("titlebar-progress-pill");
    } finally {
      vi.unstubAllGlobals();
    }
  });

  it("桌面阅读顶栏展示阅读设置入口并防沉浸收起，触屏顶栏不展示", () => {
    vi.stubGlobal("window", { __TAURI_INTERNALS__: {} });
    try {
      const closed = renderToStaticMarkup(createElement(TitleBar, {
        view: "reader",
        title: "Book",
        onBackToShelf: () => {},
        onToggleReadingSettings: () => {},
        readingSettingsOpen: false,
      }));
      expect(closed).toContain("titlebar-reading-settings-btn");
      expect(closed).toContain('aria-label="阅读设置"');
      expect(closed).toContain('aria-haspopup="dialog"');
      expect(closed).not.toContain('titlebar-reading-settings-btn active');

      const opened = renderToStaticMarkup(createElement(TitleBar, {
        view: "reader",
        title: "Book",
        zenMode: true,
        onBackToShelf: () => {},
        onToggleReadingSettings: () => {},
        readingSettingsOpen: true,
      }));
      expect(opened).toMatch(/titlebar-reading-settings-btn active"[^>]*aria-expanded="true"/);
      expect(opened).not.toContain("zen-hidden");

      const mobile = renderToStaticMarkup(createElement(TitleBar, {
        view: "reader",
        mobileCompact: true,
        title: "Book",
        onBackToShelf: () => {},
        onToggleReadingSettings: () => {},
      }));
      expect(mobile).not.toContain("titlebar-reading-settings-btn");
    } finally {
      vi.unstubAllGlobals();
    }
  });

  it("阅读来信视图渲染返回书架按钮、标题与可选右侧预览区，并在非 Tauri 下同样保留返回栏", () => {
    vi.stubGlobal("window", { __TAURI_INTERNALS__: {} });
    try {
      const html = renderToStaticMarkup(createElement(TitleBar, {
        view: "letter",
        title: "2026年10月",
        onBackToShelf: () => {},
        extraActions: createElement("div", { className: "rl-titlebar-preview" }, "preview"),
      }));
      expect(html).toContain("titlebar-letter");
      expect(html).toContain("titlebar-back-btn");
      expect(html).toContain("2026年10月");
      expect(html).toContain("rl-titlebar-preview");
      expect(html).toContain("titlebar-controls");
    } finally {
      vi.unstubAllGlobals();
    }

    vi.stubGlobal("window", {});
    try {
      const webHtml = renderToStaticMarkup(createElement(TitleBar, {
        view: "letter",
        title: "2026年10月",
        onBackToShelf: () => {},
      }));
      expect(webHtml).toContain("titlebar-letter");
      expect(webHtml).toContain("titlebar-back-btn");

      const mobileHtml = renderToStaticMarkup(createElement(TitleBar, {
        view: "letter",
        mobileCompact: true,
        toolsVisible: false,
        title: "2026年10月",
        onBackToShelf: () => {},
      }));
      expect(mobileHtml).toContain("titlebar-letter");
      expect(mobileHtml).toContain("is-mobile-compact");
      expect(mobileHtml).toContain("titlebar-back-btn");
      expect(mobileHtml).not.toContain("tools-hidden");
    } finally {
      vi.unstubAllGlobals();
    }
  });

  it("固定目录与顶栏功能按钮激活态统一跟随主题强调色，不写死固定色 (#40)", async () => {
    const { readFile } = await import("node:fs/promises");
    const [titleBarCss, uiTokensCss, sidebarCss] = await Promise.all([
      readFile(new URL("./titleBar.css", import.meta.url), "utf8"),
      readFile(new URL("./uiTokens.css", import.meta.url), "utf8"),
      readFile(new URL("./sidebarDrawer.css", import.meta.url), "utf8"),
    ]);

    expect(uiTokensCss).toMatch(/--ui-pin:\s*var\(--accent\);/);
    expect(sidebarCss).toMatch(/\.sidebar-pin-btn\.active\s*\{[^}]*color:\s*var\(--ui-pin\);/);
    expect(titleBarCss).toMatch(
      /\.titlebar-toc-btn\.active,[\s\S]*?\.titlebar-appearance-btn\.active\s+\.titlebar-aa-text,[\s\S]*?\.titlebar-ai-btn\.active,[\s\S]*?\.titlebar-tts-btn\.active,[\s\S]*?\.titlebar-search-btn\.active,[\s\S]*?\.titlebar-reading-settings-btn\.active,[\s\S]*?\.titlebar-log-btn\.active\s*\{\s*color:\s*var\(--accent\);/,
    );
    expect(titleBarCss).not.toMatch(/\.titlebar-fullscreen-btn\.active[\s\S]*?color:\s*var\(--accent\)/);
    expect(titleBarCss).not.toMatch(/\.titlebar-appearance-btn\.active[\s\S]*?#6366f1/);
    expect(titleBarCss).not.toMatch(/\.titlebar-search-btn\.active[\s\S]*?#0ea5e9/);
    expect(titleBarCss).toMatch(/\.titlebar-bookmark-btn\.active\s*\{[^}]*color:\s*var\(--ui-bookmark\);/);
  });

  it("Windows 全屏模式下窗口操作按钮固定为向下还原，在书架与阅读器均可点击退出全屏 (#62)", async () => {
    vi.stubGlobal("window", { __TAURI_INTERNALS__: {} });
    try {
      for (const view of ["shelf", "reader"] as const) {
        const html = renderToStaticMarkup(createElement(TitleBar, {
          view,
          title: view === "shelf" ? "我的书架" : "Book",
          isFullscreen: true,
          onToggleFullscreen: () => {},
        }));
        const maxBtn = html.match(/<button[^>]*titlebar-maximize[^>]*>[\s\S]*?<\/button>/);
        expect(maxBtn, view).not.toBeNull();
        expect(maxBtn![0], view).not.toContain("disabled");
        expect(maxBtn![0], view).toContain('aria-label="向下还原"');
        expect(maxBtn![0], view).toContain("M2.5 7.5H1.5V1.5H7.5V2.5");
        if (view === "shelf") {
          expect(html).not.toContain("titlebar-fullscreen-btn");
        }
      }

      const busyHtml = renderToStaticMarkup(createElement(TitleBar, {
        view: "shelf",
        title: "我的书架",
        isFullscreen: true,
        fullscreenBusy: true,
        onToggleFullscreen: () => {},
      }));
      expect(busyHtml).toMatch(/titlebar-maximize[^>]*disabled/);
    } finally {
      vi.unstubAllGlobals();
    }

    const dom = createReactDomHarness();
    (dom.window as unknown as Record<string, unknown>).__TAURI_INTERNALS__ = {};
    try {
      const onToggleFullscreen = vi.fn();
      await dom.render(createElement(TitleBar, {
        view: "shelf",
        title: "我的书架",
        isFullscreen: true,
        onToggleFullscreen,
      }));
      const restoreBtn = dom.container.querySelector<HTMLButtonElement>(".titlebar-maximize");
      expect(restoreBtn).not.toBeNull();
      expect(restoreBtn!.disabled).toBe(false);
      await dom.dispatch(restoreBtn!, new dom.window.Event("click", { bubbles: true }));
      expect(onToggleFullscreen).toHaveBeenCalledTimes(1);
    } finally {
      await dom.dispose();
    }
  });

  it("桌面书架视图在窗口控制键前渲染 Portal 宿主，并保持兜底标题结构", () => {
    vi.stubGlobal("window", { __TAURI_INTERNALS__: {} });
    try {
      const htmlShelf = renderToStaticMarkup(createElement(TitleBar, { view: "shelf", title: "SeLis" }));
      expect(htmlShelf).toContain(`id="${SHELF_TITLEBAR_HOST_ID}"`);
      expect(htmlShelf).toContain("titlebar-shelf-host");
      expect(htmlShelf).toContain("titlebar-left");
      expect(htmlShelf).toContain("titlebar-middle");
      expect(htmlShelf.indexOf(SHELF_TITLEBAR_HOST_ID)).toBeLessThan(htmlShelf.indexOf("titlebar-controls"));
    } finally {
      vi.unstubAllGlobals();
    }
  });

  it("PC 原生模式下 ShelfTopHeader 通过 Portal 融合进 TitleBar，展开搜索用极简短词且支持批选与返回重挂", async () => {
    const dom = createReactDomHarness();
    (dom.window as unknown as Record<string, unknown>).__TAURI_INTERNALS__ = {};
    const makeBook = (id: string, title: string): ShelfEntry => ({
      id,
      title,
      creator: "作者",
      fileName: `${title}.epub`,
      fileSize: 1024,
      coverMime: "image/jpeg",
      addedAtMs: 1000,
      lastReadAtMs: 0,
      spineIndex: 0,
      page: 0,
      progressPct: 0,
      anchorIndex: null,
      anchorRatio: null,
      contentHash: id.repeat(4),
      isNew: false,
    });
    const shelfProps: ShelfViewProps = {
      entries: [makeBook("b1", "三体"), makeBook("b2", "球状闪电")],
      organization: emptyOrganization(),
      busy: false,
      theme: "light",
      onThemeChange: () => {},
      onOpen: () => {},
      onImport: () => {},
      onImportArchive: () => {},
      onExportArchive: () => {},
      onDelete: () => {},
      onDeleteMany: () => {},
      searchMode: "metadata",
      onSearchModeChange: () => {},
      bodySearch: {
        query: "",
        onQueryChange: () => {},
        results: [],
        status: "idle",
        processed: 0,
        total: 0,
        onSelect: () => {},
      },
    };
    const renderApp = (titlebarView: "shelf" | "reader") => createElement(
      "div",
      { className: "app" },
      createElement(TitleBar, { view: titlebarView, title: "SeLis" }),
      createElement(ShelfView, shelfProps),
    );

    try {
      await dom.render(renderApp("shelf"));

      const host = dom.container.querySelector(`#${SHELF_TITLEBAR_HOST_ID}`);
      expect(host).not.toBeNull();
      // 书架顶栏已融进原生标题栏，不再在书架内部渲染双层顶栏
      expect(dom.container.querySelector(".shelf-view .shelf-head-zen")).toBeNull();
      const integrated = host!.querySelector(".shelf-titlebar-integrated");
      expect(integrated).not.toBeNull();
      expect(integrated!.getAttribute("data-tauri-drag-region")).toBe("");

      // 左侧：SeLis 品牌 + 侧栏折叠按钮 + 极简搜索图标
      expect(host!.querySelector(".shelf-titlebar-brand-name")?.textContent).toBe("SeLis");
      const sidebarToggle = host!.querySelector(".shelf-sidebar-toggle-btn") as HTMLButtonElement;
      const searchBtn = host!.querySelector(".shelf-titlebar-search-btn") as HTMLButtonElement;
      expect(sidebarToggle).not.toBeNull();
      expect(searchBtn).not.toBeNull();
      expect(searchBtn.hasAttribute("data-tauri-drag-region")).toBe(false);

      // 中段：当前位置 + 计数带拖拽属性
      expect(host!.querySelector(".shelf-titlebar-heading")?.textContent).toBe("全部藏书");
      expect(host!.querySelector(".shelf-titlebar-count")?.textContent).toBe("2 本");
      expect(host!.querySelector(".shelf-titlebar-center")?.getAttribute("data-tauri-drag-region")).toBe("");

      // 右侧：紧凑“批量” + 导入；侧栏停靠展开时不重复显示设置图标，收起后才显示
      expect(host!.querySelector(".shelf-titlebar-manage-btn")?.textContent).toContain("批量");
      expect(host!.querySelector(".shelf-head-settings-btn")).toBeNull();
      await dom.click(sidebarToggle);
      expect(host!.querySelector(".shelf-head-settings-btn")).not.toBeNull();

      // 展开搜索：占据中段弹性空间，极简 placeholder 与“书名 / 正文”短词分段
      await dom.click(searchBtn);
      expect(host!.querySelector(".shelf-titlebar-location")).toBeNull();
      expect(host!.querySelector(".shelf-titlebar-search-anchor.is-expanded")).not.toBeNull();
      const input = host!.querySelector(".shelf-quick-filter-input") as HTMLInputElement;
      expect(input.getAttribute("placeholder")).toBe("搜索书名或作者…");
      expect(input.getAttribute("title")).toContain("/");
      const scopeLabels = [...host!.querySelectorAll(".shelf-search-scope [role='radio']")].map(el => el.textContent?.trim());
      expect(scopeLabels).toEqual(["书名", "正文"]);

      // 再次点击搜索按钮在空词态收起搜索
      await dom.click(searchBtn);
      expect(host!.querySelector(".shelf-titlebar-location")).not.toBeNull();

      // 批量选择态：融合顶栏左侧为无文字纯关闭图标 + 已选计数，中间为弹性拖拽区，右侧独立挂出全选键
      await dom.click(host!.querySelector(".shelf-titlebar-manage-btn")!);
      expect(host!.querySelector(".shelf-titlebar-integrated.is-selection")).not.toBeNull();
      const selectionBar = host!.querySelector(".shelf-titlebar-selection-bar")!;
      const selectionLeft = selectionBar.querySelector(".shelf-selection-left")!;
      const exitBtn = selectionLeft.querySelector(".shelf-selection-exit") as HTMLButtonElement;
      const toggleAllBtn = selectionBar.querySelector(":scope > .shelf-selection-toggle-all") as HTMLButtonElement;
      expect(exitBtn).not.toBeNull();
      expect(exitBtn.textContent?.trim()).toBe("");
      expect(exitBtn.querySelector("svg")).not.toBeNull();
      expect(exitBtn.getAttribute("aria-label")).toBe("取消");
      expect(exitBtn.getAttribute("title")).toBe("取消");
      expect(exitBtn.hasAttribute("data-tauri-drag-region")).toBe(false);
      expect(selectionLeft.querySelector(".shelf-selection-title")?.textContent).toContain("已选 0 本");
      expect(selectionLeft.querySelector(".shelf-selection-toggle-all")).toBeNull();
      expect(selectionBar.querySelector(":scope > .shelf-titlebar-drag-spacer")?.getAttribute("data-tauri-drag-region")).toBe("");
      expect(toggleAllBtn).not.toBeNull();
      expect(toggleAllBtn.hasAttribute("data-tauri-drag-region")).toBe(false);
      expect(toggleAllBtn.getAttribute("aria-pressed")).toBe("false");
      expect(toggleAllBtn.getAttribute("aria-label")).toBe("全选");
      expect(toggleAllBtn.getAttribute("title")).toBe("全选");
      expect(toggleAllBtn.querySelector(".shelf-selection-toggle-label")?.textContent).toBe("全选");
      await dom.click(toggleAllBtn);
      expect(selectionLeft.querySelector(".shelf-selection-title")?.textContent).toContain("已选 2 本");
      expect(toggleAllBtn.getAttribute("aria-pressed")).toBe("true");
      expect(toggleAllBtn.getAttribute("aria-label")).toBe("取消全选");
      expect(toggleAllBtn.getAttribute("title")).toBe("取消全选");
      expect(toggleAllBtn.querySelector(".shelf-selection-toggle-label")?.textContent).toBe("取消全选");
      await dom.click(exitBtn);

      // 模拟返回书架（preparing -> covering）：TitleBar 从 reader 切回 shelf 时自动重新挂载 Portal
      await dom.render(renderApp("reader"));
      expect(dom.container.querySelector(`#${SHELF_TITLEBAR_HOST_ID}`)).toBeNull();
      await dom.render(renderApp("shelf"));
      const reattachedHost = dom.container.querySelector(`#${SHELF_TITLEBAR_HOST_ID}`);
      expect(reattachedHost?.querySelector(".shelf-titlebar-integrated")).not.toBeNull();
      expect(dom.container.querySelector(".shelf-view .shelf-head-zen")).toBeNull();
    } finally {
      await dom.dispose();
    }
  });

  it("非融合外壳（Web / 平板 / 手机）批选顶栏采用纯图标退出 + 独立右置全选键，并清除旧版 48px 触屏膨胀规则", async () => {
    setAppBuildSession({ source: "browser", edition: "core", debug: true });
    const dom = createReactDomHarness();
    const makeBook = (id: string, title: string): ShelfEntry => ({
      id,
      title,
      creator: "作者",
      fileName: `${title}.epub`,
      fileSize: 1024,
      coverMime: "image/jpeg",
      addedAtMs: 1000,
      lastReadAtMs: 0,
      spineIndex: 0,
      page: 0,
      progressPct: 0,
      anchorIndex: null,
      anchorRatio: null,
      contentHash: id.repeat(4),
      isNew: false,
    });
    const shelfProps: ShelfViewProps = {
      entries: [makeBook("b1", "三体"), makeBook("b2", "球状闪电")],
      organization: emptyOrganization(),
      busy: false,
      theme: "light",
      onThemeChange: () => {},
      onOpen: () => {},
      onImport: () => {},
      onImportArchive: () => {},
      onExportArchive: () => {},
      onDelete: () => {},
      onDeleteMany: () => {},
    };

    try {
      await dom.render(createElement("div", { className: "app" }, createElement(ShelfView, shelfProps)));
      await dom.click(dom.container.querySelector(".shelf-manage-toggle-btn")!);

      const bar = dom.container.querySelector(".shelf-head-zen > .shelf-selection-bar")!;
      expect(bar).not.toBeNull();
      expect(bar.classList.contains("shelf-titlebar-selection-bar")).toBe(false);
      expect(bar.querySelector(".shelf-titlebar-drag-spacer")).toBeNull();

      const left = bar.querySelector(":scope > .shelf-selection-left")!;
      const exitBtn = left.querySelector(".shelf-selection-exit") as HTMLButtonElement;
      const toggleAllBtn = bar.querySelector(":scope > .shelf-selection-toggle-all") as HTMLButtonElement;
      expect(exitBtn.textContent?.trim()).toBe("");
      expect(exitBtn.querySelector("svg")).not.toBeNull();
      expect(exitBtn.getAttribute("aria-label")).toBe("取消");
      expect(exitBtn.getAttribute("title")).toBe("取消");
      expect(left.querySelector(".shelf-selection-toggle-all")).toBeNull();
      expect(toggleAllBtn.getAttribute("aria-label")).toBe("全选");
      expect(toggleAllBtn.getAttribute("title")).toBe("全选");
      expect(toggleAllBtn.getAttribute("aria-pressed")).toBe("false");
      expect(toggleAllBtn.querySelector(".shelf-selection-toggle-label")?.textContent).toBe("全选");
      expect(toggleAllBtn.querySelector("svg")).not.toBeNull();

      await dom.click(toggleAllBtn);
      expect(toggleAllBtn.getAttribute("aria-pressed")).toBe("true");
      expect(toggleAllBtn.getAttribute("aria-label")).toBe("取消全选");
      expect(toggleAllBtn.querySelector(".shelf-selection-toggle-label")?.textContent).toBe("取消全选");
    } finally {
      await dom.dispose();
    }

    const { readFile } = await import("node:fs/promises");
    const [stylesCss, headerCss, responsiveCss, batchCss] = await Promise.all([
      readFile(new URL("../styles.css", import.meta.url), "utf8"),
      readFile(new URL("./shelfView/shelfHeader.css", import.meta.url), "utf8"),
      readFile(new URL("./shelfView/shelfResponsive.css", import.meta.url), "utf8"),
      readFile(new URL("./shelfView/shelfBatchAndMenu.css", import.meta.url), "utf8"),
    ]);

    // Legacy selection-bar rules must be removed from styles.css and shelfBatchAndMenu.css
    expect(stylesCss).not.toMatch(/\.shelf-selection-(?:toggle-all|left|title|exit)\b/);
    expect(batchCss).not.toMatch(/\.shelf-selection-toggle-all\b/);
    // Legacy 48px touch override must no longer inflate .shelf-selection-toggle-all
    expect(responsiveCss).not.toMatch(/\.app\[data-touch-ui="true"\]\s*:is\([^)]*\.shelf-selection-toggle-all[^)]*\)/);
    // Uniform heights & symmetric compact phone grid
    expect(headerCss).toMatch(/\.shelf-selection-bar\s*\{[^}]*flex-wrap:\s*nowrap/);
    expect(headerCss).toMatch(/\.shelf-titlebar-selection-bar\s+\.shelf-selection-exit\s*\{[^}]*width:\s*28px;[^}]*height:\s*28px;/);
    expect(headerCss).toMatch(/\.shelf-titlebar-selection-bar\s+\.shelf-selection-toggle-all\s*\{[^}]*height:\s*28px;/);
    expect(responsiveCss).toMatch(/\.app\[data-mobile-chrome="true"\](?:\[data-layout="compact"\]|:is\(\[data-layout="compact"\],\s*\[data-short-viewport="true"\]\))\s+\.shelf-selection-bar\s*\{[^}]*grid-template-columns:\s*36px\s+minmax\(0,\s*1fr\)\s+36px/);
    expect(responsiveCss).toMatch(/\.app\[data-mobile-chrome="true"\](?:\[data-layout="compact"\]|:is\(\[data-layout="compact"\],\s*\[data-short-viewport="true"\]\))\s+\.shelf-selection-bar\s+\.shelf-selection-toggle-label\s*\{[^}]*clip:\s*rect\(0,\s*0,\s*0,\s*0\)/);
  });
});
