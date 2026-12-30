import { readFileSync } from "node:fs";
import { createElement } from "react";
import { describe, expect, it, vi } from "vitest";
import type { ShelfEntry } from "./shelf";
import {
  emptyOrganization,
  type LibraryOrganization,
  type OrganizationCommand,
  type ShelfScope,
} from "./libraryOrganization";
import { isShelfCardActionTarget } from "./shelfCardEventScope";
import { shelfFolderActions } from "./shelfActions";
import { ShelfView, type ShelfViewProps } from "./ShelfView";
import { createReactDomHarness } from "../test/reactDomHarness";

const DEVICE = "00000000-0000-4000-8000-00000000000a";
const FOLDER_A = "11111111-1111-4111-8111-111111111111";
const FOLDER_GONE = "33333333-3333-4333-8333-333333333333";
const HASH_FILED = "a".repeat(64);
const HASH_LOOSE = "b".repeat(64);

function entry(id: string, hash: string, title: string, progressPct: number): ShelfEntry {
  return {
    id,
    title,
    creator: "作者",
    fileName: `${title}.epub`,
    fileSize: 1024,
    coverMime: "image/jpeg",
    addedAtMs: 1,
    lastReadAtMs: 2,
    spineIndex: 0,
    page: 1,
    progressPct,
    anchorIndex: null,
    anchorRatio: null,
    contentHash: hash,
    isNew: false,
  };
}

const filedBook = entry("id-filed", HASH_FILED, "文件夹里的书", 42);
const looseBook = entry("id-loose", HASH_LOOSE, "未归类的书", 7);

function organizationWithFolder(): LibraryOrganization {
  const base = emptyOrganization();
  return {
    ...base,
    folders: {
      [FOLDER_A]: { name: { value: "资料", stamp: { counter: 1, deviceId: DEVICE } } },
      [FOLDER_GONE]: {
        name: { value: "已解散", stamp: { counter: 2, deviceId: DEVICE } },
        deleted: { counter: 3, deviceId: DEVICE },
      },
    },
    books: {
      [HASH_FILED]: {
        folderId: { value: FOLDER_A, stamp: { counter: 4, deviceId: DEVICE } },
        favorite: { value: true, stamp: { counter: 5, deviceId: DEVICE } },
      },
      [HASH_LOOSE]: {
        // 引用了一个已解散 / 未知的文件夹：按有效归属视为未归类。
        folderId: { value: FOLDER_GONE, stamp: { counter: 6, deviceId: DEVICE } },
      },
    },
  };
}

type Harness = ReturnType<typeof createReactDomHarness>;

function findByTextWithin(root: Element, text: string): HTMLElement {
  const match = Array.from(root.querySelectorAll(".shelf-action-item"))
    .find((el) => (el.textContent ?? "").trim() === text);
  if (!match) throw new Error(`missing element with text: ${text}`);
  return match as unknown as HTMLElement;
}

function cardFor(dom: Harness, bookId: string): HTMLElement {
  const card = dom.container.querySelector(`[data-book-id="${bookId}"]`);
  if (!card) throw new Error(`missing book card: ${bookId}`);
  return card as unknown as HTMLElement;
}

/** 书架唯一的操作菜单经 portal 挂出，只会同时打开一个，按文档查找即可。 */
function cardMenu(dom: Harness, bookId: string): Element {
  cardFor(dom, bookId);
  const menu = dom.container.ownerDocument.querySelector(".shelf-action-popover, .shelf-action-sheet");
  if (!menu) throw new Error(`menu is not open for: ${bookId}`);
  return menu as unknown as Element;
}

interface RenderOptions {
  scope?: ShelfScope;
  busy?: boolean;
  onApplyOrganization?: (command: OrganizationCommand) => Promise<void>;
}

async function renderShelf(options: RenderOptions = {}) {
  const dom = createReactDomHarness();
  const opened: string[] = [];
  const commands: OrganizationCommand[] = [];
  const onApplyOrganization =
    options.onApplyOrganization ??
    (async (command: OrganizationCommand) => {
      commands.push(command);
    });

  const props: ShelfViewProps = {
    entries: [filedBook, looseBook],
    organization: organizationWithFolder(),
    ...(options.scope ? { scope: options.scope } : {}),
    busy: options.busy ?? false,
    theme: "light",
    onThemeChange: () => {},
    onOpen: (id) => opened.push(id),
    onImport: () => {},
    onImportArchive: () => {},
    onExportArchive: () => {},
    onDelete: () => {},
    onDeleteMany: () => {},
    onApplyOrganization,
  };

  await dom.render(createElement(ShelfView, props));

  return {
    dom,
    opened,
    commands,
    async openMenu(bookId: string): Promise<Element> {
      const more = cardFor(dom, bookId).querySelector(".shelf-card-more-btn");
      if (!more) throw new Error(`missing more button: ${bookId}`);
      await dom.click(more);
      return cardMenu(dom, bookId);
    },
    async openFolderModal(): Promise<void> {
      const folderCard = dom.container.querySelector(`[data-folder-id="${FOLDER_A}"]`);
      if (!folderCard) throw new Error("missing folder card");
      await dom.click(folderCard);
    },
  };
}

describe("ShelfCard 文件夹内开书", () => {
  it("文件夹弹窗内点击封面与标题打开原书", async () => {
    const shelf = await renderShelf();
    try {
      await shelf.openFolderModal();
      const card = cardFor(shelf.dom, filedBook.id);
      const cover = card.querySelector(".shelf-cover-box");
      if (!cover) throw new Error("missing cover");
      await shelf.dom.click(cover);
      await shelf.dom.click(card.querySelector(".shelf-card-title")!);
      expect(shelf.opened).toEqual([filedBook.id, filedBook.id]);
    } finally {
      await shelf.dom.dispose();
    }
  });

  it("点击菜单与收藏按钮不误开书", async () => {
    const shelf = await renderShelf();
    try {
      await shelf.openFolderModal();
      const card = cardFor(shelf.dom, filedBook.id);
      const star = card.querySelector(".shelf-card-star-btn");
      if (!star) throw new Error("missing star button");
      await shelf.dom.click(star);
      const menu = await shelf.openMenu(filedBook.id);
      await shelf.dom.click(findByTextWithin(menu, "打开阅读"));
      // 只有菜单里的“打开阅读”开书，星标与菜单按钮本身不开书。
      expect(shelf.opened).toEqual([filedBook.id]);
    } finally {
      await shelf.dom.dispose();
    }
  });

  it("keeps native card activation and secondary actions as separate buttons", async () => {
    const shelf = await renderShelf();
    try {
      const folder = shelf.dom.container.querySelector(`[data-folder-id="${FOLDER_A}"]`)!;
      expect(folder.matches('[role="button"], button')).toBe(false);
      expect(folder.querySelectorAll('button')).toHaveLength(2);
      await shelf.openFolderModal();
      const card = cardFor(shelf.dom, filedBook.id);
      expect(card.matches('[role="button"], button')).toBe(false);
      expect(card.querySelectorAll('button')).toHaveLength(3);
      expect(card.querySelector('button button, [role="button"] button')).toBeNull();
      const more = card.querySelector(".shelf-card-more-btn")!;
      // linkedom does not synthesize a click for native keyboard activation.
      expect(await shelf.dom.key(more, "Enter")).toBe(false);
      await shelf.dom.click(more);
      expect(shelf.opened).toEqual([]);
      await shelf.dom.click(card.querySelector("button.shelf-card-primary")!);
      expect(shelf.opened).toEqual([filedBook.id]);
    } finally {
      await shelf.dom.dispose();
    }
  });
});

describe("isShelfCardActionTarget", () => {
  it("外层文件夹 dialog 不算卡片内部控件，卡片内控件才算", async () => {
    const dom = createReactDomHarness();
    try {
      const document = dom.container.ownerDocument;
      const create = (html: string): Element =>
        Object.assign(document.createElement("div"), { innerHTML: html })
          .firstElementChild as Element;
      const card = create('<div class="shelf-card"><button>菜单</button><span>标题</span></div>');
      const outsideButton = create("<button>外部</button>");
      const dialog = create('<div class="shelf-folder-modal" role="dialog"></div>');
      dialog.appendChild(card);
      document.body.appendChild(dialog);
      document.body.appendChild(outsideButton);
      const inner = card.querySelector("button")!;
      expect(isShelfCardActionTarget(inner, card)).toBe(true);
      expect(isShelfCardActionTarget(card.querySelector("span"), card)).toBe(false);
      expect(isShelfCardActionTarget(card, card)).toBe(false);
      expect(isShelfCardActionTarget(outsideButton, card)).toBe(false);
      expect(isShelfCardActionTarget(null, card)).toBe(false);
    } finally {
      await dom.dispose();
    }
  });

  it("portal 菜单控件阻止书卡动作，普通外部控件不阻止", async () => {
    const dom = createReactDomHarness();
    try {
      const document = dom.container.ownerDocument;
      const card = document.createElement("div");
      card.className = "shelf-card";
      const host = document.createElement("div");
      host.className = "shelf-menu-portal-host";
      host.innerHTML = '<div class="shelf-action-popover"><button>移至文件夹</button></div>';
      const outsideButton = document.createElement("button");
      document.body.append(card, host, outsideButton);
      expect(isShelfCardActionTarget(host.querySelector("button"), card)).toBe(true);
      expect(isShelfCardActionTarget(outsideButton, card)).toBe(false);
    } finally {
      await dom.dispose();
    }
  });
});

describe("从文件夹移除", () => {
  it("文件夹内菜单发出 folderId:null 的 moveBooks 命令", async () => {
    const shelf = await renderShelf({ scope: { type: "folder", folderId: FOLDER_A } });
    try {
      const menu = await shelf.openMenu(filedBook.id);
      expect(menu.textContent).toContain("从文件夹移除");
      expect(menu.textContent).toContain("从书架删除");
      await shelf.dom.click(findByTextWithin(menu, "从文件夹移除"));
      expect(shelf.commands).toEqual([
        { type: "moveBooks", contentHashes: [HASH_FILED], folderId: null },
      ]);
      // 移出只写归属寄存器：收藏与进度不在命令里，也不走删除接口。
      expect(shelf.dom.container.querySelector(".shelf-confirm")).toBeNull();
      expect(filedBook.progressPct).toBe(42);
    } finally {
      await shelf.dom.dispose();
    }
  });

  it("已解散 / 未知文件夹与未归类书不显示移出入口", async () => {
    const shelf = await renderShelf();
    try {
      const looseMenu = await shelf.openMenu(looseBook.id);
      expect(looseMenu.textContent).not.toContain("从文件夹移除");
      expect(looseMenu.textContent).toContain("从书架删除");
    } finally {
      await shelf.dom.dispose();
    }
  });

  it("失败时不伪移出并在菜单内提示原因", async () => {
    const shelf = await renderShelf({
      scope: { type: "folder", folderId: FOLDER_A },
      onApplyOrganization: vi.fn().mockRejectedValue(new Error("index locked")),
    });
    try {
      const menu = await shelf.openMenu(filedBook.id);
      await shelf.dom.click(findByTextWithin(menu, "从文件夹移除"));
      const alert = menu.querySelector("[role='alert']");
      expect(alert?.textContent).toContain("index locked");
      // 书籍仍在文件夹视图内，删除确认也未出现。
      expect(cardFor(shelf.dom, filedBook.id)).toBeTruthy();
      expect(shelf.dom.container.querySelector(".shelf-confirm")).toBeNull();
    } finally {
      await shelf.dom.dispose();
    }
  });

  it("全局忙时禁用移出按钮且不发命令", async () => {
    const shelf = await renderShelf({
      scope: { type: "folder", folderId: FOLDER_A },
      busy: true,
    });
    try {
      const menu = await shelf.openMenu(filedBook.id);
      const removeButton = findByTextWithin(menu, "从文件夹移除") as HTMLButtonElement;
      // 组件按 disabled={busy || pending} 渲染；linkedom 不把 disabled
      // 反射到属性上，因此这里同时校验属性与等效的可观察行为。
      expect(removeButton.hasAttribute("disabled")).toBe(true);
      await shelf.dom.click(removeButton);
      expect(shelf.commands).toEqual([]);
    } finally {
      await shelf.dom.dispose();
    }
  });
});

describe("ER-0204: 批量选择空文件夹与批量解散", () => {
  const CHILD_EMPTY = "44444444-4444-4444-8444-444444444444";
  const OTHER_EMPTY = "55555555-5555-4555-8555-555555555555";

  function emptyFoldersOrg(): LibraryOrganization {
    return {
      ...emptyOrganization(),
      folders: {
        [FOLDER_A]: { name: { value: "父空夹", stamp: { counter: 1, deviceId: DEVICE } } },
        [CHILD_EMPTY]: {
          name: { value: "子空夹", stamp: { counter: 2, deviceId: DEVICE } },
          parentId: { value: FOLDER_A, stamp: { counter: 3, deviceId: DEVICE } },
        },
        [OTHER_EMPTY]: { name: { value: "单独空夹", stamp: { counter: 4, deviceId: DEVICE } } },
      },
    };
  }

  it("全选支持空文件夹，确认删除按自底向上顺序解散父子空夹", async () => {
    const dom = createReactDomHarness();
    const commands: OrganizationCommand[] = [];
    const baseProps: ShelfViewProps = {
      entries: [],
      organization: emptyFoldersOrg(),
      busy: false,
      theme: "light",
      onThemeChange: () => {},
      onOpen: () => {},
      onImport: () => {},
      onImportArchive: () => {},
      onExportArchive: () => {},
      onDelete: () => {},
      onDeleteMany: () => {},
      onApplyOrganization: async (command) => { commands.push(command); },
    };
    try {
      await dom.render(createElement(ShelfView, baseProps));
      await dom.click(dom.container.querySelector(".shelf-manage-toggle-btn")!);

      const toggleAll = dom.container.querySelector<HTMLButtonElement>(".shelf-selection-toggle-all")!;
      expect(toggleAll.hasAttribute("disabled")).toBe(false);
      await dom.click(toggleAll);
      expect(dom.container.querySelector(".shelf-selection-title")?.textContent).toBe("已选 2 个空文件夹");

      const dockDelete = dom.container.querySelector<HTMLButtonElement>(".shelf-batch-action-btn.danger")!;
      expect(dockDelete.hasAttribute("disabled")).toBe(false);
      await dom.click(dockDelete);

      const confirmDialog = dom.container.querySelector(".shelf-confirm")!;
      expect(confirmDialog.textContent).toContain("解散 2 个空文件夹？");
      await dom.click(confirmDialog.querySelector(".shelf-selection-delete")!);
      await dom.run(async () => { await new Promise((resolve) => setTimeout(resolve, 0)); });

      expect(commands).toHaveLength(3);
      const deletedIds = commands.map((cmd) => (cmd as { type: "deleteFolder"; folderId: string }).folderId);
      expect(deletedIds).toEqual([OTHER_EMPTY, CHILD_EMPTY, FOLDER_A]);
      expect(deletedIds.indexOf(CHILD_EMPTY)).toBeLessThan(deletedIds.indexOf(FOLDER_A));
    } finally {
      await dom.dispose();
    }
  });

  it("解散失败时保留多选状态以便重试", async () => {
    const dom = createReactDomHarness();
    try {
      await dom.render(createElement(ShelfView, {
        entries: [],
        organization: emptyFoldersOrg(),
        busy: false,
        theme: "light",
        onThemeChange: () => {},
        onOpen: () => {},
        onImport: () => {},
        onImportArchive: () => {},
        onExportArchive: () => {},
        onDelete: () => {},
        onDeleteMany: () => {},
        onApplyOrganization: vi.fn().mockRejectedValue(new Error("locked")),
      }));
      await dom.click(dom.container.querySelector(".shelf-manage-toggle-btn")!);
      await dom.click(dom.container.querySelector(`[data-folder-id="${FOLDER_A}"]`)!);
      expect(dom.container.querySelector(".shelf-selection-title")?.textContent).toBe("已选 1 个空文件夹");

      await dom.click(dom.container.querySelector(".shelf-batch-action-btn.danger")!);
      await dom.click(dom.container.querySelector(".shelf-confirm .shelf-selection-delete")!);
      await dom.run(async () => { await new Promise((resolve) => setTimeout(resolve, 0)); });

      expect(dom.container.querySelector(".shelf-view.selection-mode")).not.toBeNull();
      expect(dom.container.querySelector(".shelf-selection-title")?.textContent).toBe("已选 1 个空文件夹");
    } finally {
      await dom.dispose();
    }
  });

  it("#58: places grid cover status badges (top-left) and favorite star button (bottom-right) in separate corners", () => {
    const css = readFileSync(new URL("../styles.css", import.meta.url), "utf8");
    const badgesBlock = css.match(/\.shelf-card-badges\s*\{[^}]+\}/)?.[0] ?? "";
    const starBlock = css.match(/\.shelf-card-star-btn\s*\{[^}]+\}/)?.[0] ?? "";
    const actionsBlock = css.match(/\.shelf-card-actions-wrap\s*\{[^}]+\}/)?.[0] ?? "";

    expect(badgesBlock).toMatch(/\btop:\s*6px;/);
    expect(badgesBlock).toMatch(/\bleft:\s*6px;/);

    expect(actionsBlock).toMatch(/\btop:\s*6px;/);
    expect(actionsBlock).toMatch(/\bright:\s*6px;/);

    // Star button must stay anchored at bottom-right so it never collides with top-left status badges or top-right menu.
    expect(starBlock).toMatch(/\bbottom:\s*8px;/);
    expect(starBlock).toMatch(/\bright:\s*6px;/);
    expect(starBlock).not.toMatch(/\btop:\s*\d/);
    expect(starBlock).not.toMatch(/\bleft:\s*\d/);
  });

  it("跨文件夹混选批量移动时允许移回未分类根目录，不误标为已在当前位置", async () => {
    const dom = createReactDomHarness();
    const commands: OrganizationCommand[] = [];
    try {
      await dom.render(createElement(ShelfView, {
        entries: [filedBook, looseBook],
        organization: organizationWithFolder(),
        scope: { type: "all" },
        busy: false,
        theme: "light",
        onThemeChange: () => {},
        onOpen: () => {},
        onImport: () => {},
        onImportArchive: () => {},
        onExportArchive: () => {},
        onDelete: () => {},
        onDeleteMany: () => {},
        onApplyOrganization: async (command) => { commands.push(command); },
      }));
      await dom.click(dom.container.querySelector(".shelf-manage-toggle-btn")!);
      await dom.click(dom.container.querySelector(".shelf-selection-toggle-all")!);
      const moveBtn = dom.container.querySelectorAll<HTMLButtonElement>(".shelf-batch-action-btn")[2];
      expect(moveBtn?.disabled).toBe(false);
      await dom.click(moveBtn);

      const radios = Array.from(dom.container.querySelectorAll<HTMLButtonElement>('.shelf-move-dialog [role="radio"]'));
      expect(radios).toHaveLength(2);
      expect(radios[0].getAttribute("aria-disabled")).toBe("false");
      expect(radios[1].getAttribute("aria-disabled")).toBe("false");
      const confirm = dom.container.querySelector<HTMLButtonElement>(".shelf-move-dialog .shelf-confirm-primary")!;
      await dom.click(confirm);

      expect(commands).toEqual([
        { type: "moveBooks", contentHashes: [HASH_FILED, HASH_LOOSE], folderId: null },
      ]);
    } finally {
      await dom.dispose();
    }
  });
});

describe("2B: 文件夹菜单直接新建子文件夹", () => {
  it("shelfFolderActions 按权限与忙碌状态暴露 createSubfolder 动作", () => {
    const withCreate = shelfFolderActions({
      canOpen: true,
      canCreateSubfolder: true,
      createSubfolderDisabled: false,
      canExport: false,
      exportDisabled: true,
      canMove: true,
    });
    expect(withCreate.find((a) => a.id === "createSubfolder")).toEqual({
      id: "createSubfolder",
      group: "organize",
      label: "shelfFolder.newSubfolder",
      disabled: false,
    });

    const disabledCreate = shelfFolderActions({
      canOpen: true,
      canCreateSubfolder: true,
      createSubfolderDisabled: true,
      canExport: false,
      exportDisabled: true,
    });
    expect(disabledCreate.find((a) => a.id === "createSubfolder")?.disabled).toBe(true);

    const withoutCreate = shelfFolderActions({
      canOpen: true,
      canCreateSubfolder: false,
      canExport: false,
      exportDisabled: true,
    });
    expect(withoutCreate.some((a) => a.id === "createSubfolder")).toBe(false);
  });

  it("深度 < 5 的文件夹菜单可点击「新建子文件夹」并在其下创建子文件夹，深度为 5 时隐藏该项", async () => {
    const L1 = "11111111-1111-4111-8111-111111111111";
    const L2 = "22222222-2222-4222-8222-222222222222";
    const L3 = "33333333-3333-4333-8333-333333333333";
    const L4 = "44444444-4444-4444-8444-444444444444";
    const L5 = "55555555-5555-4555-8555-555555555555";
    const stamp = (counter: number) => ({ counter, deviceId: DEVICE });
    const deepOrg: LibraryOrganization = {
      ...emptyOrganization(),
      folders: {
        [L1]: { name: { value: "一层", stamp: stamp(1) }, parentId: { value: null, stamp: stamp(2) } },
        [L2]: { name: { value: "二层", stamp: stamp(3) }, parentId: { value: L1, stamp: stamp(4) } },
        [L3]: { name: { value: "三层", stamp: stamp(5) }, parentId: { value: L2, stamp: stamp(6) } },
        [L4]: { name: { value: "四层", stamp: stamp(7) }, parentId: { value: L3, stamp: stamp(8) } },
        [L5]: { name: { value: "五层", stamp: stamp(9) }, parentId: { value: L4, stamp: stamp(10) } },
      },
    };

    const dom = createReactDomHarness();
    const commands: OrganizationCommand[] = [];
    const baseProps: ShelfViewProps = {
      entries: [],
      organization: deepOrg,
      busy: false,
      theme: "light",
      onThemeChange: () => {},
      onOpen: () => {},
      onImport: () => {},
      onImportArchive: () => {},
      onExportArchive: () => {},
      onDelete: () => {},
      onDeleteMany: () => {},
      onApplyOrganization: async (command) => { commands.push(command); },
    };

    try {
      // Depth 1 folder menu includes "新建子文件夹" and creates under L1.
      await dom.render(createElement(ShelfView, baseProps));
      const l1More = dom.container.querySelector(`[data-folder-id="${L1}"] .shelf-card-more-btn`)!;
      await dom.click(l1More);
      const menu = dom.container.ownerDocument.querySelector(".shelf-action-popover, .shelf-action-sheet")!;
      const createItem = findByTextWithin(menu, "新建子文件夹");
      await dom.click(createItem);

      const form = dom.container.querySelector<HTMLFormElement>(".shelf-confirm form")!;
      expect(form).not.toBeNull();
      const input = form.querySelector<HTMLInputElement>("input")!;
      await dom.run(() => {
        const key = Object.keys(input).find((name) => name.startsWith("__reactProps$"))!;
        (input as unknown as Record<string, { onChange(event: unknown): void }>)[key].onChange({ target: { value: "新建二级" } });
      });
      await dom.run(() => {
        form.dispatchEvent(new dom.window.Event("submit", { bubbles: true, cancelable: true }));
      });

      expect(commands).toEqual([
        expect.objectContaining({ type: "createFolder", name: "新建二级", parentId: L1 }),
      ]);

      // Busy disables "新建子文件夹" and prevents opening the create dialog.
      await dom.render(createElement(ShelfView, { ...baseProps, busy: true }));
      await dom.click(dom.container.querySelector(`[data-folder-id="${L1}"] .shelf-card-more-btn`)!);
      const busyMenu = dom.container.ownerDocument.querySelector(".shelf-action-popover, .shelf-action-sheet")!;
      const busyCreateItem = findByTextWithin(busyMenu, "新建子文件夹") as HTMLButtonElement;
      expect(busyCreateItem.hasAttribute("disabled")).toBe(true);
      await dom.click(busyCreateItem);
      expect(dom.container.querySelector(".shelf-confirm form")).toBeNull();

      // Depth 5 folder (viewed inside L4) hides "新建子文件夹".
      await dom.render(createElement(ShelfView, { ...baseProps, scope: { type: "folder", folderId: L4 } }));
      const l5More = dom.container.querySelector(`[data-folder-id="${L5}"] .shelf-card-more-btn`)!;
      await dom.click(l5More);
      const l5Menu = dom.container.ownerDocument.querySelector(".shelf-action-popover, .shelf-action-sheet")!;
      expect(l5Menu.textContent).not.toContain("新建子文件夹");
      expect(l5Menu.textContent).toContain("重命名");
    } finally {
      await dom.dispose();
    }
  });
});
