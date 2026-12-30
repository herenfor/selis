import { readFileSync } from "node:fs";
import { resolve } from "node:path";
import { createElement } from "react";
import { describe, expect, it, vi } from "vitest";
import { emptyOrganization } from "./libraryOrganization";
import { ShelfView, type ShelfViewProps } from "./ShelfView";
import { ShelfSettingsPage } from "./ShelfSettingsPage";
import { ShelfActionMenu } from "./ShelfActionMenu";
import type { ShelfEntry } from "./shelf";
import { createReactDomHarness } from "../test/reactDomHarness";
import { MENU_CLOSE_MS, PAGE_CLOSE_MS } from "./menuMotion";
import { dismissTopLayer } from "./useDismissLayer";
import { readShelfCss } from "../test/readShelfCss";

function makeEntry(id: string, title: string): ShelfEntry {
  return {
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
  };
}

function makeProps(entries: ShelfEntry[]): ShelfViewProps {
  return {
    entries,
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
    onApplyOrganization: async () => {},
  };
}

function pointerEvent(win: Window, type: string, init: PointerEventInit): Event {
  const WindowEvent = (win as unknown as { Event: typeof Event }).Event;
  const event = new WindowEvent(type, { bubbles: true, cancelable: true });
  for (const [key, value] of Object.entries(init)) {
    Object.defineProperty(event, key, { value });
  }
  return event;
}

describe("第三步补修：书架触摸长按与子菜单 Back", () => {
  it("文件夹范围先回到书架根层，菜单和选择模式仍先消费 Back", async () => {
    const dom = createReactDomHarness();
    const organization = {
      ...emptyOrganization(),
      folders: { f1: { name: { value: "测试文件夹", stamp: { counter: 1, deviceId: "test" } } } },
    };
    try {
      await dom.render(createElement(ShelfView, {
        ...makeProps([makeEntry("b1", "第一本")]),
        organization,
      }));
      await dom.click(dom.container.querySelector(".shelf-folder-dropdown-btn") as HTMLElement);
      const folder = [...dom.container.querySelectorAll(".shelf-folder-menu-item")]
        .find((item) => item.textContent?.includes("测试文件夹")) as HTMLElement;
      await dom.click(folder);
      expect(dom.container.querySelector(".shelf-folder-path-bar")).not.toBeNull();
      await dom.click(dom.container.querySelector(".shelf-manage-toggle-btn") as HTMLElement);
      await dom.run(() => { expect(dismissTopLayer()).toBe(true); });
      await dom.run(() => new Promise<void>((resolve) => setTimeout(resolve, MENU_CLOSE_MS + 20)));
      expect(dom.container.querySelector(".shelf-view.selection-mode")).toBeNull();
      expect(dom.container.querySelector(".shelf-folder-path-bar")).not.toBeNull();
      await dom.run(() => { expect(dismissTopLayer()).toBe(true); });
      expect(dom.container.querySelector(".shelf-folder-path-bar")).toBeNull();
      expect(dismissTopLayer()).toBe(false);
    } finally {
      await dom.dispose();
    }
  });

  it("触屏设置页：首页收拢为分类菜单入口，外观/阅读/AI/数据等全部推入子页，Back 先回首页再关闭", async () => {
    const dom = createReactDomHarness();
    try {
      await dom.render(createElement(ShelfView, {
        ...makeProps([makeEntry("b1", "第一本")]),
        compact: true,
        touchUi: true,
      }));
      await dom.click(dom.container.querySelector('.shelf-normal-bar-mobile [aria-label="设置"]') as HTMLElement);
      expect(dom.container.querySelectorAll(".shelf-settings-sheet")).toHaveLength(1);
      const groups = [...dom.container.querySelectorAll(".shelf-settings-sheet.is-home .shelf-settings-section")]
        .map((item) => item.getAttribute("data-section"));
      expect(groups).toEqual(["general", "features", "data-storage", "support"]);
      // Home stays compact: theme cards and AI form must not be dumped inline on the home menu.
      expect(dom.container.querySelector(".shelf-settings-sheet.is-home .ui-theme-cards")).toBeNull();
      const entry = (title: string) => [...dom.container.querySelectorAll(".shelf-settings-sheet.is-home .shelf-settings-row")]
        .find((row) => row.querySelector("strong")?.textContent === title) as HTMLElement | undefined;
      expect(entry("外观")).toBeDefined();
      expect(entry("AI 助手")).toBeDefined();
      expect(entry("数据与备份")).toBeDefined();
      expect(entry("关于")).toBeDefined();
      const scroll = dom.container.querySelector(".shelf-settings-sheet.is-home .shelf-settings-scroll") as HTMLElement;
      scroll.scrollTop = 120;

      // Appearance pushes as a sub-page and renders theme cards inside it.
      await dom.click(entry("外观")!);
      const appearanceSub = dom.container.querySelector(".shelf-settings-sheet.is-sub") as HTMLElement;
      expect(appearanceSub.querySelector("h2")?.textContent).toBe("外观");
      expect(appearanceSub.querySelector(".ui-theme-cards")).not.toBeNull();
      expect(dom.container.querySelector(".shelf-settings-sheet.is-home")?.className).toContain("is-covered");

      // Back returns to the home menu without remounting its scroll container.
      await dom.run(() => { expect(dismissTopLayer()).toBe(true); });
      expect(dom.container.querySelector(".shelf-settings-sheet.is-sub")?.className).toContain("is-leaving");
      await dom.run(() => new Promise<void>((resolve) => setTimeout(resolve, PAGE_CLOSE_MS + 20)));
      expect(dom.container.querySelector(".shelf-settings-sheet.is-sub")).toBeNull();
      expect(dom.container.querySelector(".shelf-settings-sheet.is-home .shelf-settings-scroll")).toBe(scroll);
      expect(dom.container.querySelector(".shelf-settings-layer")?.className).not.toContain("is-closing");

      // Data & Backup also pushes cleanly and pops cleanly.
      await dom.click(entry("数据与备份")!);
      const sub = dom.container.querySelector(".shelf-settings-sheet.is-sub") as HTMLElement;
      expect(sub.querySelector("h2")?.textContent).toBe("数据与备份");
      expect(sub.textContent).toContain("导出存档");

      await dom.run(() => { expect(dismissTopLayer()).toBe(true); });
      await dom.run(() => new Promise<void>((resolve) => setTimeout(resolve, PAGE_CLOSE_MS + 20)));
      expect(dom.container.querySelector(".shelf-settings-sheet.is-sub")).toBeNull();

      await dom.run(() => { expect(dismissTopLayer()).toBe(true); });
      expect(dom.container.querySelector(".shelf-settings-layer")?.className).toContain("is-closing");
      // The phone settings page leaves as a page, on the page exit time, returning to prepared inert rest.
      await dom.run(() => new Promise<void>((resolve) => setTimeout(resolve, PAGE_CLOSE_MS + 20)));
      expect(dom.container.querySelector(".shelf-settings-layer:not(.is-prepared)")).toBeNull();
      expect(dom.container.querySelector('[role="dialog"]')).toBeNull();
      expect(dismissTopLayer()).toBe(false);
    } finally {
      await dom.dispose();
    }
  });

  it("平板设置页：非紧凑触屏默认使用左右分栏系统设置布局，左栏切区右栏即刻切换", async () => {
    const dom = createReactDomHarness();
    try {
      await dom.render(createElement(ShelfView, {
        ...makeProps([makeEntry("b1", "第一本")]),
        compact: false,
        touchUi: true,
      }));
      const settingsTrigger = dom.container.querySelector('[data-sidebar-action="settings"], [aria-label="设置"]') as HTMLElement;
      expect(settingsTrigger).not.toBeNull();
      await dom.click(settingsTrigger);
      expect(dom.container.querySelector(".shelf-settings-layer.is-split")).not.toBeNull();
      expect(dom.container.querySelector(".shelf-settings-split")).not.toBeNull();
      expect(dom.container.querySelector(".shelf-settings-sheet")).toBeNull();

      const navButtons = [...dom.container.querySelectorAll<HTMLButtonElement>(".shelf-settings-nav-list button")];
      const bangumiBtn = navButtons.find((btn) => btn.textContent?.includes("Bangumi"));
      expect(bangumiBtn).toBeDefined();
      await dom.click(bangumiBtn!);
      expect(dom.container.querySelector(".shelf-settings-main h2")?.textContent).toBe("Bangumi 同步");
      expect(dom.container.querySelector(".shelf-settings-pane-inner")).not.toBeNull();

      await dom.run(() => { expect(dismissTopLayer()).toBe(true); });
      expect(dom.container.querySelector(".shelf-settings-layer.is-split")?.className).toContain("is-closing");
    } finally {
      await dom.dispose();
    }
  });

  it("触摸长按抬起后原地松手进入选择模式，不启动拖拽或开书", async () => {
    const dom = createReactDomHarness();
    const opened = vi.fn();
    const props = { ...makeProps([makeEntry("b1", "第一本"), makeEntry("b2", "第二本")]), onOpen: opened };
    try {
      await dom.render(createElement(ShelfView, props));
      const card = dom.container.querySelector(".shelf-card") as HTMLElement;
      expect(card).not.toBeNull();
      const win = card.ownerDocument.defaultView as Window;
      await dom.run(() => {
        card.dispatchEvent(pointerEvent(win, "pointerdown", {
          button: 0,
          clientX: 100,
          clientY: 100,
          pointerType: "touch",
        }));
      });
      await dom.run(() => new Promise<void>((resolve) => setTimeout(resolve, 400)));
      expect(card.dataset.press).toBe("lifted");
      expect(dom.container.querySelector(".shelf-drag-ghost")).toBeNull();
      await dom.run(() => {
        win.dispatchEvent(pointerEvent(win, "pointerup", {
          button: 0,
          clientX: 100,
          clientY: 100,
          pointerType: "touch",
        }));
      });
      expect(dom.container.querySelector(".shelf-view")?.classList.contains("selection-mode")).toBe(true);
      expect(dom.container.querySelector(".shelf-drag-ghost")).toBeNull();
      expect(opened).not.toHaveBeenCalled();
    } finally {
      await dom.dispose();
    }
  });

  it("多选状态再次触摸长按启动拖书，并在拖动中阻止页面滚动", async () => {
    const dom = createReactDomHarness();
    const props = makeProps([makeEntry("b1", "第一本"), makeEntry("b2", "第二本")]);
    try {
      await dom.render(createElement(ShelfView, props));
      const card = () => dom.container.querySelector('[data-book-id="b1"]') as HTMLElement;
      const win = card().ownerDocument.defaultView as Window;
      const longPress = async () => {
        await dom.run(() => {
          card().dispatchEvent(pointerEvent(win, "pointerdown", {
            button: 0, clientX: 100, clientY: 100, pointerType: "touch",
          }));
        });
        await dom.run(() => new Promise<void>((resolve) => setTimeout(resolve, 550)));
      };
      await longPress();
      await dom.run(() => { win.dispatchEvent(pointerEvent(win, "pointerup", { clientX: 100, clientY: 100 })); });
      expect(dom.container.querySelector(".shelf-view")?.classList.contains("selection-mode")).toBe(true);
      expect(dom.container.querySelector(".shelf-drag-ghost")).toBeNull();

      await longPress();
      expect(card().classList.contains("is-dragging")).toBe(true);
      expect(dom.container.querySelector(".shelf-drag-ghost")).not.toBeNull();
      const WindowEvent = (win as unknown as { Event: typeof Event }).Event;
      const move = new WindowEvent("touchmove", { bubbles: true, cancelable: true });
      win.dispatchEvent(move);
      expect(move.defaultPrevented).toBe(true);

      await dom.run(() => { win.dispatchEvent(pointerEvent(win, "pointerup", { clientX: 100, clientY: 100 })); });
      expect(dom.container.querySelector(".shelf-drag-ghost")).toBeNull();
      expect(dom.container.querySelector(".shelf-view")?.classList.contains("selection-mode")).toBe(true);
      const idle = new WindowEvent("touchmove", { bubbles: true, cancelable: true });
      win.dispatchEvent(idle);
      expect(idle.defaultPrevented).toBe(false);
    } finally {
      await dom.dispose();
    }
  });

  it("根书架触摸拖书不浮出顶部落点条，文件夹内拖书时浮出根目录与上级文件夹落点并在松手后收起", async () => {
    const dom = createReactDomHarness();
    const b1 = makeEntry("b1", "第一本");
    const b2 = makeEntry("b2", "第二本");
    const organization = {
      ...emptyOrganization(),
      folders: {
        f1: { name: { value: "轻小说", stamp: { counter: 1, deviceId: "test" } }, parentId: { value: null, stamp: { counter: 2, deviceId: "test" } } },
        f2: { name: { value: "奇幻", stamp: { counter: 3, deviceId: "test" } }, parentId: { value: "f1", stamp: { counter: 4, deviceId: "test" } } },
        f3: { name: { value: "科幻", stamp: { counter: 5, deviceId: "test" } }, parentId: { value: null, stamp: { counter: 6, deviceId: "test" } } },
      },
      books: {
        [b2.contentHash!]: { folderId: { value: "f2", stamp: { counter: 7, deviceId: "test" } } },
      },
    };
    try {
      dom.matchMedia((q) => q.includes("coarse"));
      await dom.render(createElement(ShelfView, {
        ...makeProps([b1, b2]),
        organization,
        compact: true,
        touchUi: true,
      }));
      const card = (id: string) => dom.container.querySelector(`[data-book-id="${id}"]`) as HTMLElement;
      const win = card("b1").ownerDocument.defaultView as Window;
      const longPress = async (id: string) => {
        await dom.run(() => {
          card(id).dispatchEvent(pointerEvent(win, "pointerdown", {
            button: 0, clientX: 100, clientY: 100, pointerType: "touch",
          }));
        });
        await dom.run(() => new Promise<void>((resolve) => setTimeout(resolve, 550)));
      };

      // 根书架触摸拖书：只浮出跟手浮层，不显示顶部落点条。
      await longPress("b1");
      await dom.run(() => { win.dispatchEvent(pointerEvent(win, "pointerup", { clientX: 100, clientY: 100 })); });
      expect(dom.container.querySelector(".shelf-drag-folder-strip")).toBeNull();

      await longPress("b1");
      expect(dom.container.querySelector(".shelf-drag-ghost")).not.toBeNull();
      expect(dom.container.querySelector(".shelf-drag-folder-strip")).toBeNull();
      await dom.run(() => { win.dispatchEvent(pointerEvent(win, "pointerup", { clientX: 100, clientY: 100 })); });

      // 进入二级文件夹 f2 后触摸拖书：浮出 shrink-wrap 的 .is-drag-out 落点条（仅含根目录 + 直接上级 f1），松手后收起。
      await dom.render(createElement(ShelfView, {
        ...makeProps([b1, b2]),
        organization,
        scope: { type: "folder", folderId: "f2" },
        compact: true,
        touchUi: true,
      }));
      await longPress("b2");
      expect(dom.container.querySelector(".shelf-drag-ghost")).not.toBeNull();
      const strip = dom.container.querySelector(".shelf-drag-folder-strip.is-drag-out");
      expect(strip).not.toBeNull();
      const chips = [...strip!.querySelectorAll<HTMLElement>(".shelf-drag-folder-chip")];
      expect(chips).toHaveLength(2);
      expect(chips[0].getAttribute("data-shelf-target")).toBe("root");
      expect(chips[0].textContent).toContain("书架根目录");
      expect(chips[1].getAttribute("data-shelf-target")).toBe("folder");
      expect(chips[1].getAttribute("data-folder-id")).toBe("f1");
      expect(chips[1].textContent).toContain("轻小说");
      expect(strip!.querySelector('[data-folder-id="f2"], [data-folder-id="f3"]')).toBeNull();

      await dom.run(() => { win.dispatchEvent(pointerEvent(win, "pointerup", { clientX: 100, clientY: 100 })); });
      expect(dom.container.querySelector(".shelf-drag-folder-strip")).toBeNull();
    } finally {
      await dom.dispose();
    }

    const shelfCss = readShelfCss();
    const stripBlock = shelfCss.slice(shelfCss.indexOf(".shelf-drag-folder-strip {"));
    const baseStrip = stripBlock.slice(0, stripBlock.indexOf("}"));
    expect(baseStrip).toContain("width: fit-content");
    expect(baseStrip).toContain("max-width: calc(100% - 24px)");
    expect(baseStrip).toContain("margin-inline: auto");
    expect(baseStrip).toContain("box-sizing: border-box");
    expect(baseStrip).toContain("top: calc(8px + max(var(--safe-top), var(--shelf-return-safe-top, 0px)))");
    expect(shelfCss).toMatch(/\[data-touch-ui="true"\]\s+\.shelf-drag-folder-chip\s*\{[^}]*min-height:\s*40px/);
  });

  it("最高层书卡菜单先被同一个书架 Back 协调者关闭", async () => {
    const dom = createReactDomHarness();
    const props = makeProps([makeEntry("b1", "第一本")]);
    try {
      await dom.render(createElement(ShelfView, props));
      const more = dom.container.querySelector(".shelf-card-more-btn") as HTMLElement;
      expect(more).not.toBeNull();
      await dom.click(more);
      await dom.run(() => {});
      await dom.run(() => { expect(dismissTopLayer()).toBe(true); });
      // 前一用例的触屏 matchMedia 可能仍在；返回协调与呈现外壳无关，两种外壳都算。
      const menu = dom.container.ownerDocument.querySelector(".shelf-action-popover, .shelf-action-sheet");
      expect(menu).not.toBeNull();
      expect(menu?.className).toContain("is-closing");
    } finally {
      await dom.dispose();
    }
  });

  it("UI-2: 移动端 M1-B 单行顶栏点按展开搜索、无框分类/分组/排序工具行与目录摘要", async () => {
    const dom = createReactDomHarness();
    const organization = {
      ...emptyOrganization(),
      folders: { f1: { name: { value: "名著", stamp: { counter: 1, deviceId: "test" } } } },
    };
    try {
      await dom.render(createElement(ShelfView, {
        ...makeProps([makeEntry("b1", "爱丽丝漫游仙境")]),
        compact: true,
        organization,
      }));

      // 1. 移动端 M1-B 单行顶栏：常态无常驻搜索框，点按 🔍 在顶栏原地展开并可取消收起
      expect(dom.container.querySelector(".shelf-normal-bar-mobile")).not.toBeNull();
      expect(dom.container.querySelector(".shelf-view-toggle-group")).toBeNull();
      expect(dom.container.querySelector(".shelf-search-row")).toBeNull();
      const searchBtn = dom.container.querySelector(".shelf-mobile-search-btn") as HTMLButtonElement;
      expect(searchBtn).not.toBeNull();
      await dom.click(searchBtn);
      const searchInput = dom.container.querySelector(".shelf-search-row input") as HTMLInputElement;
      expect(searchInput).not.toBeNull();
      expect(searchInput.placeholder).toBe("搜书名或作者");
      await dom.click(dom.container.querySelector(".shelf-mobile-search-cancel") as HTMLElement);
      expect(dom.container.querySelector(".shelf-search-row")).toBeNull();

      // 2. 分类单下拉替代平铺胶囊
      expect(dom.container.querySelector(".shelf-capsule-tabs")).toBeNull();
      const catBtn = dom.container.querySelector(".shelf-category-dropdown-btn") as HTMLButtonElement;
      expect(catBtn).not.toBeNull();
      expect(catBtn.textContent).toContain("全部");

      // 点击展开分类菜单
      await dom.click(catBtn);
      const catMenu = dom.container.querySelector(".shelf-category-popover-menu");
      expect(catMenu).not.toBeNull();
      const catItems = dom.container.querySelectorAll(".shelf-category-menu-item");
      // All / Reading / Unread / Finished / Shelved / Favorites: the dropdown always lists Shelved.
      expect(catItems.length).toBe(6);
      expect([...catItems].some((item) => item.textContent?.includes("搁置"))).toBe(true);

      // 3. 文件夹下拉：默认排法“按文件夹”在最上，“全部书籍”与按系列/作者/标签分组其次，再列各文件夹
      const folderBtn = dom.container.querySelector(".shelf-folder-dropdown-btn") as HTMLButtonElement;
      expect(folderBtn).not.toBeNull();
      expect(folderBtn.textContent).toContain("按文件夹");
      await dom.click(folderBtn);
      const menuItems = [...dom.container.querySelectorAll(".shelf-folder-menu-item")].map((item) => item.textContent ?? "");
      expect(menuItems[0]).toContain("按文件夹");
      expect(menuItems[1]).toContain("全部书籍");
      expect(menuItems[2]).toContain("按系列");
      expect(menuItems[3]).toContain("按作者");
      expect(menuItems[4]).toContain("按标签");
      expect(menuItems[5]).toContain("名著");
      await dom.click(folderBtn);

      // 文件夹卡片和书在同一个网格里，文件夹在前；手机上不再有收起文件夹的开关
      expect(dom.container.querySelector(".shelf-folder-toggle-btn")).toBeNull();
      const gridCards = [...dom.container.querySelectorAll(".shelf-book-grid > .shelf-card")];
      expect(gridCards[0]?.classList.contains("shelf-folder-card")).toBe(true);
      expect(gridCards.some((card) => card.hasAttribute("data-book-id"))).toBe(true);

      // 4. 外部桌面右轨移除，手机无框排序与高级筛选并排在同一工具行
      expect(dom.container.querySelector(".shelf-nav-rail-right")).toBeNull();
      expect(dom.container.querySelector(".shelf-mobile-sort-btn")).not.toBeNull();

      // 5. 视图、排序、密度在“筛选与排序”底部面板；批量选择在触屏上用长按，设置里不再重复
      await dom.click(dom.container.querySelector(".shelf-nav-rail .shelf-filter-btn") as HTMLElement);
      const sheet = dom.container.querySelector(".shelf-filter-layer.is-sheet");
      expect(sheet).not.toBeNull();
      expect(sheet?.textContent).toContain("视图模式");
      expect(sheet?.textContent).toContain("空间书架");
      expect(sheet?.textContent).toContain("排列方式");
      expect(sheet?.textContent).toContain("排布密度");
      await dom.click(dom.container.querySelector(".shelf-filter-done") as HTMLElement);
      const moreBtn = dom.container.querySelector(".shelf-mobile-more-btn") as HTMLButtonElement;
      await dom.click(moreBtn);
      const settings = dom.container.querySelector(".shelf-settings-layer");
      expect(settings).not.toBeNull();
      expect(settings?.textContent).not.toContain("批量选择");
    } finally {
      await dom.dispose();
    }
  });

  it("开书后回到书架，停在离开时的滚动位置", async () => {
    const dom = createReactDomHarness();
    const entries = [makeEntry("b1", "爱丽丝漫游仙境"), makeEntry("b2", "小王子")];
    const scroller = () => dom.container.querySelector(".shelf-view") as HTMLElement;
    const settle = () => dom.run(() => new Promise<void>((resolve) => setTimeout(resolve, 20)));
    try {
      await dom.render(createElement(ShelfView, makeProps(entries)));
      scroller().scrollTop = 320;
      scroller().dispatchEvent(new (dom.window as unknown as { Event: typeof Event }).Event("scroll"));
      await settle();
      // Opening a book unmounts ShelfView; returning creates a new instance.
      await dom.render(null);
      await dom.render(createElement(ShelfView, makeProps(entries)));
      expect(scroller().scrollTop).toBe(320);

      // A different shelf (here one more book) starts from the top.
      await dom.render(null);
      await dom.render(createElement(ShelfView, makeProps([...entries, makeEntry("b3", "海底两万里")])));
      expect(scroller().scrollTop || 0).toBe(0);
    } finally {
      await dom.dispose();
    }
  });

  it("手机列表的占位行不跨列，固定布局不会凭空多出被隐去的列", async () => {
    const store = new Map([["epub_shelf_view_mode", "list"]]);
    vi.stubGlobal("localStorage", {
      getItem: (key: string) => store.get(key) ?? null,
      setItem: (key: string, value: string) => { store.set(key, value); },
      removeItem: (key: string) => { store.delete(key); },
    });
    const dom = createReactDomHarness();
    try {
      await dom.render(createElement(ShelfView, {
        ...makeProps([makeEntry("b1", "爱丽丝漫游仙境"), makeEntry("b2", "小王子")]),
        compact: true,
      }));
      const spacers = [...dom.container.querySelectorAll(".shelf-table tbody tr[aria-hidden='true'] > td")];
      expect(spacers.length).toBeGreaterThan(0);
      for (const cell of spacers) expect(cell.getAttribute("colspan")).toBeNull();
      expect(dom.container.querySelectorAll(".shelf-table tbody tr[data-shelf-target='book']").length).toBe(2);
    } finally {
      await dom.dispose();
      vi.unstubAllGlobals();
    }
  });

  it("ER-0205: 文件夹卡片标题图标与文本分容器放置，长串连续字符不挤占图标首行", async () => {
    const dom = createReactDomHarness();
    const longDigits = "2".repeat(40);
    const organization = {
      ...emptyOrganization(),
      folders: { f1: { name: { value: longDigits, stamp: { counter: 1, deviceId: "test" } } } },
    };
    try {
      await dom.render(createElement(ShelfView, {
        ...makeProps([]),
        organization,
      }));
      const title = dom.container.querySelector(".shelf-folder-card .shelf-card-title");
      expect(title).not.toBeNull();
      expect(title?.textContent).toBe(longDigits);
      expect(title?.querySelector(":scope > .shelf-svg-icon")).not.toBeNull();
      const textSpan = title?.querySelector(":scope > .shelf-folder-card-title-text");
      expect(textSpan?.textContent).toBe(longDigits);
    } finally {
      await dom.dispose();
    }
  });

  it("#51: 书架设置侧栏使用单行简短“AI 助手”标签且右侧标题保持完整，样式防止侧栏与短书名菜单换行", async () => {
    const dom = createReactDomHarness();
    try {
      await dom.render(createElement(ShelfSettingsPage, {
        open: true,
        presentation: "dialog",
        busy: false,
        bookCount: 2,
        theme: "light",
        onThemeChange: vi.fn(),
        onImportArchive: vi.fn(),
        onExportArchive: vi.fn(),
        onClose: vi.fn(),
      }));
      const navButtons = [...dom.container.querySelectorAll<HTMLButtonElement>(".shelf-settings-nav button")];
      const aiNav = navButtons.find((btn) => btn.querySelector(".shelf-settings-nav-label")?.textContent === "AI 助手");
      expect(aiNav).toBeDefined();
      await dom.click(aiNav!);
      expect(dom.container.querySelector(".shelf-settings-head h2")?.textContent).toBe("AI 助手（自带 API）");
    } finally {
      await dom.dispose();
    }

    const settingsCss = readFileSync(resolve(process.cwd(), "src/ui/shelfSettings.css"), "utf8");
    expect(settingsCss).toMatch(/\.shelf-settings-nav button\s*\{[^}]*white-space:\s*nowrap/);
    const zenCss = readShelfCss();
    expect(zenCss).toMatch(/\.shelf-action-popover\s*\{[^}]*width:\s*max-content/);
    expect(zenCss).toMatch(/\.shelf-action-popover\s*\{[^}]*min-width:\s*min\(calc\(240px/);
    expect(zenCss).toMatch(/\.shelf-action-popover \.shelf-action-label\s*\{[^}]*white-space:\s*nowrap/);
  });

  it("#51: 书籍二级菜单在常规视口下不反向锁死测量 maxWidth，仅在视口更窄时夹紧宽度", async () => {
    const dom = createReactDomHarness();
    const groups = [{
      group: "organize" as const,
      items: [{ id: "revealSource" as const, label: "在文件资源管理器中打开", icon: null, disabled: false, pending: false }],
    }];
    try {
      // Wide desktop viewport: popover fits without clamping, so inline maxWidth must stay unset
      // to avoid subpixel truncation or scrollbar squeeze wrapping short-title menus.
      dom.define(dom.window, "innerWidth", { value: 1280 });
      dom.define(dom.window, "innerHeight", { value: 800 });
      await dom.render(createElement(ShelfActionMenu, {
        presentation: "popover",
        closing: false,
        label: "更多选项",
        header: "三体",
        groups,
        anchor: { left: 400, right: 432, top: 100, bottom: 132 },
        focusFirstItem: false,
        onAction: vi.fn(),
        onDismiss: vi.fn(),
      }));
      const popover = dom.container.querySelector(".shelf-action-popover") as HTMLElement;
      expect(popover).not.toBeNull();
      expect(popover.style.maxWidth).toBe("");

      // Narrow viewport (< measured fallback 240px): maxWidth must still clamp to viewport bounds.
      await dom.render(null);
      dom.define(dom.window, "innerWidth", { value: 200 });
      await dom.render(createElement(ShelfActionMenu, {
        presentation: "popover",
        closing: false,
        label: "更多选项",
        header: "三体",
        groups,
        anchor: { left: 100, right: 132, top: 100, bottom: 132 },
        focusFirstItem: false,
        onAction: vi.fn(),
        onDismiss: vi.fn(),
      }));
      const clamped = dom.container.querySelector(".shelf-action-popover") as HTMLElement;
      expect(clamped).not.toBeNull();
      expect(clamped.style.maxWidth).toBe("176px");
    } finally {
      await dom.dispose();
    }
  });

  it("#53: 安卓书架列表只展示作者名不被系列挤挡、网格/列表避让底部导航栏、筛选排列选项不折行", () => {
    const stylesCss = readFileSync(resolve(process.cwd(), "src/styles.css"), "utf8");
    const shelfZenCss = readShelfCss();
    const shelfSettingsCss = readFileSync(resolve(process.cwd(), "src/ui/shelfSettings.css"), "utf8");

    // 1. Mobile shelf view (covering both grid and list views) pads bottom with safe-area-inset-bottom + user inset (--safe-bottom).
    const mobileShelfView = stylesCss.slice(stylesCss.indexOf('.app[data-mobile-chrome="true"] .shelf-view {'));
    expect(mobileShelfView.slice(0, 320)).toContain("--shelf-view-pad-bottom: calc(24px + var(--safe-bottom))");
    const batchDock = shelfZenCss.slice(shelfZenCss.indexOf(".shelf-floating-batch-dock {"));
    expect(batchDock.slice(0, 200)).toContain("bottom: calc(24px + var(--safe-bottom))");

    // 2. Mobile list view displays full author line and hides series/tag meta so series never obscures author.
    const mobileAuthor = stylesCss.slice(stylesCss.indexOf('.app[data-mobile-chrome="true"] .shelf-table-title-author {'));
    expect(mobileAuthor.slice(0, 260)).toContain("display: block");
    expect(mobileAuthor.slice(0, 260)).toContain("flex: 1 1 auto");
    const mobileBookMeta = stylesCss.slice(stylesCss.indexOf('.app[data-mobile-chrome="true"] .shelf-table-book-meta {'));
    expect(mobileBookMeta.slice(0, 120)).toContain("display: none");

    // 3. Filter/sort sheet segmented controls size proportionally with nowrap so 4-option sort never wraps.
    const filterSeg = shelfSettingsCss.slice(shelfSettingsCss.indexOf(".shelf-filter-control > .ui-segmented {"));
    expect(filterSeg.slice(0, 360)).toContain("display: flex");
    expect(filterSeg.slice(0, 360)).toContain("white-space: nowrap");
  });

  it("#56: 安卓书架搜索栏书名/正文切换贴右且清除按钮不占位推挤", () => {
    const shelfZenCss = readShelfCss();
    const mobileBox = shelfZenCss.slice(shelfZenCss.indexOf(".shelf-quick-filter-box-mobile {"));
    expect(mobileBox.slice(0, 320)).toContain("padding: 0 6px 0 36px");
    expect(mobileBox.slice(0, 320)).not.toContain("padding: 0 52px");

    const mobileScope = shelfZenCss.slice(shelfZenCss.indexOf(".shelf-quick-filter-box-mobile > .shelf-search-scope {"));
    expect(mobileScope.slice(0, 140)).toContain("margin-left: auto");

    const mobileClear = shelfZenCss.slice(shelfZenCss.indexOf(".shelf-mobile-search-clear {"));
    expect(mobileClear.slice(0, 240)).toContain("position: relative");

    const filterInput = shelfZenCss.slice(shelfZenCss.indexOf(".shelf-quick-filter-input {"));
    expect(filterInput.slice(0, 160)).toContain("flex: 1 1 auto");
    expect(filterInput.slice(0, 160)).toContain("min-width: 0");
  });

  it("Polish #1: 手机分类与排序下拉菜单全部项统一渲染 .shelf-category-menu-glyph 对齐占位槽", async () => {
    const dom = createReactDomHarness();
    try {
      await dom.render(createElement(ShelfView, {
        ...makeProps([makeEntry("b1", "爱丽丝漫游仙境")]),
        compact: true,
      }));

      // 1. 手机状态分类下拉（全部 / 正在读 / 未读 / 已读完 / 搁置 / 收藏）：全部 6 项必须携带固定宽度的 .shelf-category-menu-glyph
      await dom.click(dom.container.querySelector(".shelf-category-dropdown-btn") as HTMLElement);
      const catItems = [...dom.container.querySelectorAll<HTMLButtonElement>(".shelf-category-popover-menu .shelf-category-menu-item")];
      expect(catItems).toHaveLength(6);
      for (const item of catItems) {
        const glyph = item.querySelector<HTMLElement>(".shelf-category-menu-lead > .shelf-category-menu-glyph");
        expect(glyph).not.toBeNull();
        expect(glyph?.getAttribute("aria-hidden")).toBe("true");
      }
      // 默认选中「全部」带勾选图标；未选中的 4 项普通状态为空占位槽；「收藏」带星标
      expect(catItems[0].querySelector(".shelf-category-menu-glyph.is-check svg")).not.toBeNull();
      for (const unselectedItem of catItems.slice(1, 5)) {
        const spacer = unselectedItem.querySelector<HTMLElement>(".shelf-category-menu-glyph")!;
        expect(spacer.classList.contains("is-check")).toBe(false);
        expect(spacer.children).toHaveLength(0);
      }
      expect(catItems[5].querySelector(".shelf-category-menu-glyph svg")).not.toBeNull();

      // 2. 手机排序下拉同样为所有未选项渲染对齐占位槽
      await dom.click(dom.container.querySelector(".shelf-mobile-sort-btn") as HTMLElement);
      const sortItems = [...dom.container.querySelectorAll<HTMLButtonElement>(".shelf-mobile-sort-popover .shelf-category-menu-item")];
      expect(sortItems).toHaveLength(6);
      for (const item of sortItems) {
        const glyph = item.querySelector<HTMLElement>(".shelf-category-menu-lead > .shelf-category-menu-glyph");
        expect(glyph).not.toBeNull();
        expect(glyph?.getAttribute("aria-hidden")).toBe("true");
      }
      expect(sortItems.filter((item) => item.querySelector(".shelf-category-menu-glyph.is-check svg") !== null)).toHaveLength(1);
    } finally {
      await dom.dispose();
    }

    const navCss = readFileSync(resolve(process.cwd(), "src/ui/shelfView/shelfNavAndPath.css"), "utf8");
    const glyphStart = navCss.indexOf(".shelf-category-menu-glyph {");
    const glyphBlock = navCss.slice(glyphStart, navCss.indexOf("}", glyphStart));
    expect(glyphBlock).toContain("width: 15px");
    expect(glyphBlock).toContain("height: 15px");
    expect(glyphBlock).toContain("flex-shrink: 0");
  });

  it("Polish #2: 外观设置非列表卡片内的开关行左右齐平且无多余底线，列表卡片样式不受影响", async () => {
    const dom = createReactDomHarness();
    try {
      await dom.render(createElement(ShelfSettingsPage, {
        open: true,
        presentation: "page",
        initialSection: "appearance",
        busy: false,
        bookCount: 2,
        theme: "light",
        onThemeChange: vi.fn(),
        onImportArchive: vi.fn(),
        onExportArchive: vi.fn(),
        onClose: vi.fn(),
      }));

      const appearanceCard = dom.container.querySelector<HTMLElement>(".shelf-settings-sheet.is-sub .shelf-settings-card:not(.is-list)");
      expect(appearanceCard).not.toBeNull();
      const reduceMotionRow = appearanceCard?.querySelector<HTMLElement>(":scope > label.shelf-settings-row.is-switch");
      expect(reduceMotionRow).not.toBeNull();
      expect(reduceMotionRow?.textContent).toContain("减少动效");
      expect(appearanceCard?.querySelector(":scope > .shelf-settings-control")).not.toBeNull();
    } finally {
      await dom.dispose();
    }

    const settingsCss = readFileSync(resolve(process.cwd(), "src/ui/shelfSettings.css"), "utf8");
    expect(settingsCss).toMatch(
      /\.shelf-settings-card:not\(\.is-list\)\s*>\s*\.shelf-settings-row,\s*\.shelf-settings-card:not\(\.is-list\)\s*>\s*\.shelf-settings-row-wrap\s*>\s*\.shelf-settings-row\s*\{[^}]*padding:\s*0;[^}]*border-bottom:\s*0;/,
    );
    expect(settingsCss).toMatch(
      /\.shelf-settings-card:not\(\.is-list\)\s*>\s*\.shelf-settings-row-wrap\s*\{[^}]*border-bottom:\s*0;/,
    );
    // Ensure .is-list base row padding & divider remain intact
    const baseRowStart = settingsCss.indexOf(".shelf-settings-row {");
    const baseRowBlock = settingsCss.slice(baseRowStart, settingsCss.indexOf("}", baseRowStart));
    expect(baseRowBlock).toContain("padding: 9px 14px");
    expect(baseRowBlock).toContain("border-bottom:");
  });
});
