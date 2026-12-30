import { createElement } from "react";
import { describe, expect, it, onTestFinished, vi } from "vitest";
import type { ShelfEntry } from "./shelf";
import { emptyOrganization, type LibraryOrganization, type ShelfScope } from "./libraryOrganization";
import { ShelfView, type ShelfViewProps } from "./ShelfView";
import { createReactDomHarness } from "../test/reactDomHarness";
import { MENU_CLOSE_MS } from "./menuMotion";
import { SHELF_LONG_PRESS_MS } from "./shelfPress";

const DEVICE = "00000000-0000-4000-8000-00000000000a";
const A = "11111111-1111-4111-8111-111111111111";
const B = "22222222-2222-4222-8222-222222222222";
const C = "33333333-3333-4333-8333-333333333333";
const D = "44444444-4444-4444-8444-444444444444";
const E = "55555555-5555-4555-8555-555555555555";
const stamp = (counter: number) => ({ counter, deviceId: DEVICE });

function entry(id: string, title: string): ShelfEntry {
  return {
    id, title, creator: "作者", fileName: `${title}.epub`, fileSize: 1024, coverMime: "",
    addedAtMs: 1, lastReadAtMs: 2, spineIndex: 0, page: 1, progressPct: 0,
    anchorIndex: null, anchorRatio: null, contentHash: id.repeat(64).slice(0, 64), isNew: false,
  };
}

const a1 = entry("a1", "系列直属");
const b1 = entry("b1", "2024 里的书");
const c1 = entry("c1", "二月里的书");
const loose = entry("r1", "根层散书");

const folders: LibraryOrganization["folders"] = {
  [A]: { name: { value: "系列", stamp: stamp(1) }, parentId: { value: null, stamp: stamp(2) } },
  [B]: { name: { value: "2024", stamp: stamp(3) }, parentId: { value: A, stamp: stamp(4) } },
  [C]: { name: { value: "二月", stamp: stamp(5) }, parentId: { value: B, stamp: stamp(6) } },
  [D]: { name: { value: "上旬", stamp: stamp(7) }, parentId: { value: C, stamp: stamp(8) } },
  [E]: { name: { value: "第一周", stamp: stamp(9) }, parentId: { value: D, stamp: stamp(10) } },
};

function organization(extraFolders: LibraryOrganization["folders"] = {}): LibraryOrganization {
  return {
    ...emptyOrganization(),
    folders: { ...folders, ...extraFolders },
    books: {
      [a1.contentHash!]: { folderId: { value: A, stamp: stamp(11) } },
      [b1.contentHash!]: { folderId: { value: B, stamp: stamp(12) } },
      [c1.contentHash!]: { folderId: { value: C, stamp: stamp(13) } },
    },
  };
}

async function render(scope?: ShelfScope, overrides: Partial<ShelfViewProps> = {}, trackFocus = false) {
  const dom = createReactDomHarness({ trackFocus, matchMedia: (q) => Boolean(overrides.touchUi) && q.includes("coarse") });
  const props: ShelfViewProps = {
    entries: [a1, b1, c1, loose],
    organization: organization(),
    ...(scope ? { scope } : {}),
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
    ...overrides,
  };
  await dom.render(createElement(ShelfView, props));
  const card = (id: string) => dom.container.querySelector<HTMLElement>(`.shelf-folder-card[data-folder-id="${id}"]`);
  return { dom, card };
}

async function dragBook(dom: ReturnType<typeof createReactDomHarness>, book: ShelfEntry, pointerType: "mouse" | "touch") {
  vi.useFakeTimers();
  onTestFinished(() => { vi.useRealTimers(); });
  const win = dom.window;
  const pointer = (type: string, target: EventTarget = win) => dom.dispatch(target,
    Object.assign(new win.Event(type, { bubbles: true, cancelable: true }), {
      button: 0, isPrimary: true, pointerId: 1, pointerType, clientX: 100, clientY: 100,
    }));
  const longPress = async () => {
    await pointer("pointerdown", dom.container.querySelector(`[data-book-id="${book.id}"]`)!);
    await dom.run(() => { vi.advanceTimersByTime(SHELF_LONG_PRESS_MS); });
  };
  if (pointerType === "touch") {
    // 第一次长按进入多选，第二次才拖书。
    await longPress();
    await pointer("pointerup");
  }
  await longPress();
  expect(dom.container.querySelector(".shelf-drag-ghost")).not.toBeNull();
  return {
    async over(target: Element) {
      dom.define(win.document, "elementFromPoint", { value: () => target });
      await pointer("pointermove");
    },
    release: () => pointer("pointerup"),
  };
}

describe("shelf book drop destinations", () => {
  const strip = ".shelf-drag-folder-strip";
  const crumb = ".shelf-folder-path-crumb";
  const back = ".shelf-folder-path-back";

  it.each([
    { from: A, book: a1, touch: false, selector: `${crumb}[data-shelf-target="root"]`, to: null },
    { from: A, book: a1, touch: false, selector: back, to: null },
    { from: A, book: a1, touch: true, selector: `${strip} [data-shelf-target="root"]`, to: null },
    { from: C, book: c1, touch: true, selector: `${strip} [data-folder-id="${B}"]`, to: B },
    { from: C, book: c1, touch: false, selector: back, to: B },
    { from: C, book: c1, touch: false, selector: `${crumb}[data-folder-id="${A}"]`, to: A },
  ])("moves $book.id via $selector (touch: $touch)", async ({ from, book, touch, selector, to }) => {
    const apply = vi.fn(async () => {});
    const { dom } = await render({ type: "folder", folderId: from }, {
      organization: from === A ? { ...organization(), folders: { [A]: folders[A] } } : organization(),
      entries: [book], compact: touch, touchUi: touch, onApplyOrganization: apply,
    });
    onTestFinished(dom.dispose);
    const drag = await dragBook(dom, book, touch ? "touch" : "mouse");
    const bar = dom.container.querySelector(`${strip}.is-drag-out`)!;
    expect(bar).not.toBeNull();
    const chips = [...bar.querySelectorAll<HTMLElement>(".shelf-drag-folder-chip")];
    expect(chips.map((chip) => chip.dataset.folderId ?? chip.dataset.shelfTarget)).toEqual(from === A ? ["root"] : ["root", B]);
    expect(bar.querySelector(`[data-folder-id="${from}"]`)).toBeNull();
    expect(dom.container.querySelector(".shelf-folder-path-here")!.hasAttribute("data-shelf-target")).toBe(false);
    const target = dom.container.querySelector(selector)!;
    await drag.over(target.firstElementChild ?? target);
    expect(target.classList.contains(bar.contains(target) ? "is-over" : "is-drop-target")).toBe(true);
    await drag.release();
    expect(apply).toHaveBeenCalledExactlyOnceWith({ type: "moveBooks", folderId: to, contentHashes: [book.contentHash] });
    expect(dom.container.querySelector(strip)).toBeNull();
    expect(dom.container.querySelector(".shelf-folder-path-bar .is-drop-target")).toBeNull();
    expect(dom.container.querySelector(".shelf-folder-path-bar [data-folder-id]")).toBeNull();
  });

  it.each([
    { pointer: "mouse" as const, via: "card" as const },
    { pointer: "touch" as const, via: "card" as const },
    { pointer: "mouse" as const, via: "sidebar" as const },
    { pointer: "touch" as const, via: "sidebar" as const },
  ])("never mounts the top strip at root and still drops onto folder $via with $pointer", async ({ pointer, via }) => {
    const apply = vi.fn(async () => {});
    const { dom, card } = await render({ type: "root" }, { touchUi: pointer === "touch", onApplyOrganization: apply });
    onTestFinished(dom.dispose);
    const drag = await dragBook(dom, loose, pointer);
    expect(dom.container.querySelector(strip)).toBeNull();
    const target = via === "card"
      ? card(A)!
      : dom.container.querySelector<HTMLElement>(`.shelf-sidebar [data-shelf-target="folder"][data-folder-id="${A}"]`)!;
    expect(target).not.toBeNull();
    await drag.over(target);
    expect(target.classList.contains("is-drop-target")).toBe(true);
    await drag.release();
    expect(apply).toHaveBeenCalledExactlyOnceWith({ type: "moveBooks", folderId: A, contentHashes: [loose.contentHash] });
  });

  it("keeps book merging without showing a root strip on touch", async () => {
    const { dom } = await render({ type: "root" }, { touchUi: true, organization: emptyOrganization() });
    onTestFinished(dom.dispose);
    const drag = await dragBook(dom, loose, "touch");
    expect(dom.container.querySelector(strip)).toBeNull();
    await drag.over(dom.container.querySelector(`[data-book-id="${a1.id}"]`)!);
    await drag.release();
    expect(dom.container.querySelector(".shelf-confirm form")).not.toBeNull();
  });

  it("does not move a root search result into its own folder", async () => {
    const apply = vi.fn(async () => {});
    const { dom } = await render({ type: "root" }, {
      sessionMemory: { query: a1.title, statusTab: "all", sort: "recent" }, touchUi: true, onApplyOrganization: apply,
    });
    onTestFinished(dom.dispose);
    const drag = await dragBook(dom, a1, "touch");
    expect(dom.container.querySelector(strip)).toBeNull();
    const sidebarFolder = dom.container.querySelector<HTMLElement>(`.shelf-sidebar [data-shelf-target="folder"][data-folder-id="${A}"]`)!;
    expect(sidebarFolder).not.toBeNull();
    await drag.over(sidebarFolder);
    expect(sidebarFolder.classList.contains("is-drop-target")).toBe(false);
    await drag.release();
    expect(apply).not.toHaveBeenCalled();
  });
});

describe("nested shelf navigation", () => {
  it.each([
    { name: "folder dropdown", compact: false, triggerSelector: ".shelf-folder-dropdown-btn", itemSelector: ".shelf-folder-menu-new-btn" },
    { name: "compact folder actions", compact: true, triggerSelector: ".shelf-folder-path-more", itemSelector: ".shelf-folder-active-menu button:nth-child(2)" },
  ])("restores focus to $name after its New Folder menu item unmounts", async ({ compact, triggerSelector, itemSelector }) => {
    vi.useFakeTimers();
    const { dom } = await render(compact ? { type: "folder", folderId: A } : undefined, { compact }, true);
    try {
      const trigger = dom.container.querySelector<HTMLButtonElement>(triggerSelector)!;
      await dom.click(trigger);
      const item = dom.container.querySelector<HTMLButtonElement>(itemSelector)!;
      item.focus();
      await dom.click(item);
      expect(item.isConnected).toBe(false);
      expect(document.activeElement).toBe(dom.container.querySelector(".shelf-dialog-input"));
      await dom.click(dom.container.querySelector(".shelf-confirm .shelf-selection-cancel")!);
      await dom.run(() => { vi.advanceTimersByTime(MENU_CLOSE_MS); });
      expect(dom.container.querySelector(".shelf-confirm")).toBeNull();
      expect(document.activeElement).toBe(trigger);
      expect(trigger.getAttribute("aria-expanded")).toBe("false");
    } finally {
      await dom.dispose();
      vi.useRealTimers();
    }
  });

  it("opens a folder in place, lists only direct children/books, and walks back up", async () => {
    const shelf = await render();
    try {
      const aCard = shelf.card(A)!;
      // 卡片两行：本数含子孙，子文件夹数单独一行。
      expect(aCard.querySelector(".shelf-card-creator")?.textContent).toBe("3 本书");
      expect(aCard.querySelector(".shelf-card-subline")?.textContent).toBe("1 个子文件夹");
      expect(shelf.dom.container.querySelector(`[data-book-id="${b1.id}"]`)).toBeNull();

      await shelf.dom.click(aCard);
      expect(shelf.dom.container.querySelector(".shelf-folder-path-bar")).not.toBeNull();
      expect(shelf.dom.container.querySelector(".shelf-folder-path-here")?.textContent).toBe("系列");
      expect(shelf.dom.container.querySelector(`[data-book-id="${a1.id}"]`)).not.toBeNull();
      expect(shelf.dom.container.querySelector(`[data-book-id="${b1.id}"]`)).toBeNull();
      expect(shelf.card(B)).not.toBeNull();
      expect(shelf.card(C)).toBeNull();

      await shelf.dom.click(shelf.card(B)!);
      expect([...shelf.dom.container.querySelectorAll(".shelf-folder-path-crumb, .shelf-folder-path-here")]
        .map((node) => node.textContent)).toEqual(["书架", "系列", "2024"]);

      await shelf.dom.click(shelf.dom.container.querySelector(".shelf-folder-path-back")!);
      expect(shelf.dom.container.querySelector(".shelf-folder-path-here")?.textContent).toBe("系列");
      await shelf.dom.click(shelf.dom.container.querySelector(".shelf-folder-path-back")!);
      expect(shelf.dom.container.querySelector(".shelf-folder-path-bar")).toBeNull();
      expect(shelf.card(A)).not.toBeNull();
    } finally {
      await shelf.dom.dispose();
    }
  });

  it("keeps child folders visible when the current folder has no direct books", async () => {
    const org = organization();
    const shelf = await render({ type: "folder", folderId: A }, {
      organization: {
        ...org,
        books: { [b1.contentHash!]: { folderId: { value: B, stamp: stamp(12) } } },
      },
    });
    try {
      expect(shelf.card(B)).not.toBeNull();
      expect(shelf.dom.container.textContent).not.toContain("文件夹为空");
    } finally {
      await shelf.dom.dispose();
    }
  });

  it("blocks a sixth level and explains why", async () => {
    const shelf = await render({ type: "folder", folderId: E });
    try {
      expect(shelf.dom.container.querySelector(".shelf-folder-path-here")?.textContent).toBe("第一周");
      const hint = shelf.dom.container.querySelector(".shelf-folder-level-hint");
      expect(hint?.textContent).toContain("第五层");
      const newChild = [...shelf.dom.container.querySelectorAll<HTMLButtonElement>(".shelf-folder-path-action")]
        .find((button) => button.textContent?.includes("新建子文件夹"));
      expect(newChild?.disabled).toBe(true);
    } finally {
      await shelf.dom.dispose();
    }
  });

  it("batch-selects and exports descendants of a folder by unique content hash", async () => {
    const onExportBooks = vi.fn();
    const shelf = await render(undefined, { onExportBooks });
    try {
      await shelf.dom.click(shelf.dom.container.querySelector("[data-testid='shelf-batch-select-btn']")!);
      await shelf.dom.click(shelf.card(A)!);
      expect(shelf.card(A)!.classList.contains("selected")).toBe(true);
      const exportButton = [...shelf.dom.container.querySelectorAll<HTMLButtonElement>(".shelf-batch-action-btn")]
        .find((button) => button.textContent?.includes("导出书籍"));
      await shelf.dom.click(exportButton!);
      expect(onExportBooks).toHaveBeenCalledTimes(1);
      expect(onExportBooks.mock.calls[0][0].map((book: ShelfEntry) => book.id).sort()).toEqual(["a1", "b1", "c1"]);
    } finally {
      await shelf.dom.dispose();
    }
  });

  it("labels every unavailable move-folder position", async () => {
    const shelf = await render();
    try {
      await shelf.dom.click(shelf.card(A)!.querySelector(".shelf-card-more-btn")!);
      const move = [...shelf.dom.container.ownerDocument.querySelectorAll<HTMLButtonElement>(".shelf-action-item")]
        .find((button) => button.textContent === "移动到…");
      await shelf.dom.click(move!);
      const dialog = shelf.dom.container.querySelector(".shelf-move-dialog")!;
      expect(dialog.querySelector(".shelf-move-title-main")?.textContent).toBe("移动文件夹");
      expect(dialog.querySelector(".shelf-move-title-subject")?.textContent).toBe("系列");
      expect(dialog.querySelector(".shelf-move-target-line")).toBeNull();
      const reasons = [...dialog.querySelectorAll(".shelf-move-why")].map((node) => node.textContent);
      expect(reasons).toEqual(expect.arrayContaining(["已经在这里", "就是它自己", "在它自己里面"]));
      expect(dialog.querySelector(".shelf-move-new-btn")?.textContent).toBe("新建");
      expect(dialog.querySelector(".shelf-confirm-primary")?.textContent).toBe("移动");
    } finally {
      await shelf.dom.dispose();
    }
  });
  it("在文件夹页内把书拖到另一本书上，会在当前文件夹里新建子文件夹", async () => {
    const a2 = entry("a2", "系列直属二");
    const org = organization();
    const onApplyOrganization = vi.fn(async () => {});
    const shelf = await render({ type: "folder", folderId: A }, {
      entries: [a1, a2, b1, c1, loose],
      organization: { ...org, books: { ...org.books, [a2.contentHash!]: { folderId: { value: A, stamp: stamp(14) } } } },
      onApplyOrganization,
    });
    try {
      const book = (id: string) => shelf.dom.container.querySelector(`[data-book-id="${id}"]`) as HTMLElement;
      const drag = await dragBook(shelf.dom, a1, "touch");
      await drag.over(book("a2"));
      expect(book("a2").classList.contains("drag-over-book")).toBe(true);
      await drag.release();

      const dialog = shelf.dom.container.querySelector(".shelf-confirm form") as HTMLFormElement;
      expect(dialog).not.toBeNull();
      const input = dialog.querySelector("input") as HTMLInputElement;
      // 测试 DOM 的 input 事件不驱动受控输入，直接调用 React 的 onChange。
      await shelf.dom.run(() => {
        const key = Object.keys(input).find((name) => name.startsWith("__reactProps$"))!;
        (input as unknown as Record<string, { onChange(event: unknown): void }>)[key].onChange({ target: { value: "合集" } });
      });
      await shelf.dom.run(() => {
        dialog.dispatchEvent(new shelf.dom.window.Event("submit", { bubbles: true, cancelable: true }));
      });
      const calls = onApplyOrganization.mock.calls.map((call) => (call as unknown[])[0] as { type: string; parentId?: string | null; contentHashes?: string[] });
      expect(calls.find((call) => call.type === "createFolder")?.parentId).toBe(A);
      expect(calls.find((call) => call.type === "moveBooks")?.contentHashes?.sort()).toEqual([a1.contentHash!, a2.contentHash!].sort());
    } finally {
      await shelf.dom.dispose();
    }
  });
});
