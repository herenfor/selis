import { readFileSync } from "node:fs";
import { createElement, Fragment, useState } from "react";
import { expect, it, vi } from "vitest";
import { createReactDomHarness } from "../../test/reactDomHarness";
import { emptyOrganization, type LibraryOrganization } from "../libraryOrganization";
import { en, zhCN, zhTW } from "../localization/catalog";
import { shelfFolder as shelfFolderCatalog } from "../localization/catalogs/shelfFolder";
import type { ShelfEntry } from "../shelf";
import { MENU_CLOSE_MS } from "../menuMotion";
import { ShelfCreateFolderDialog, ShelfMoveDialog } from "./dialogs";
import { shelfActionIcon } from "./icons";

function makeEntry(id: string, title: string): ShelfEntry {
  return {
    id,
    title,
    creator: "作者",
    fileName: `${title}.epub`,
    fileSize: 1024,
    coverMime: "",
    addedAtMs: 1,
    lastReadAtMs: 2,
    spineIndex: 0,
    page: 1,
    progressPct: 0,
    anchorIndex: null,
    anchorRatio: null,
    contentHash: id.repeat(64).slice(0, 64),
    isNew: false,
  };
}

it("names the modal, cycles Tab in both directions, and restores the opener on close", async () => {
  vi.useFakeTimers();
  const dom = createReactDomHarness({ trackFocus: true });
  function Shelf() {
    const [open, setOpen] = useState(false);
    return createElement(Fragment, null,
      createElement("button", { onClick: () => setOpen(true) }, "New folder"),
      open && createElement(ShelfCreateFolderDialog, {
        existingNames: [], busy: false, onCancel: () => setOpen(false), onCreate: vi.fn(),
      }),
    );
  }
  try {
    await dom.render(createElement(Shelf));
    const opener = dom.container.querySelector("button")!;
    opener.focus();
    await dom.click(opener);
    const dialog = dom.container.querySelector('[role="dialog"]')!;
    const input = dialog.querySelector("input")!;
    const submit = dialog.querySelector('button[type="submit"]')!;
    const title = document.getElementById(dialog.getAttribute("aria-labelledby")!);
    expect(title).toBe(dialog.querySelector(".shelf-confirm-title"));
    expect(document.activeElement).toBe(input);
    expect(await dom.key(dialog, "Tab")).toBe(false);
    expect(await dom.key(dialog, "Tab", { shiftKey: true })).toBe(true);
    expect(document.activeElement).toBe(submit);
    expect(await dom.key(submit, "Tab")).toBe(true);
    expect(document.activeElement).toBe(input);
    await dom.click(dialog.querySelector(".shelf-selection-cancel")!);
    await dom.run(() => { vi.advanceTimersByTime(MENU_CLOSE_MS); });
    expect(dom.container.contains(dialog)).toBe(false);
    expect(document.activeElement).toBe(opener);
  } finally {
    await dom.dispose();
    vi.useRealTimers();
  }
});

it("renders ShelfMoveDialog with a single-line header, collapsible ? note, no target summary, and concise equal buttons", async () => {
  vi.useFakeTimers();
  const dom = createReactDomHarness();
  const onCancel = vi.fn();
  const onMove = vi.fn(async () => {});
  const onCreateFolder = vi.fn(async () => "f-new");
  const books = [makeEntry("b1", "三体"), makeEntry("b2", "流浪地球")];
  const folders = [{ id: "f1", name: "科幻", parentId: null, depth: 0, count: 1 }];
  try {
    await dom.render(createElement(ShelfMoveDialog, {
      targets: books,
      currentFolderId: null,
      folders,
      organization: emptyOrganization(),
      busy: false,
      onCancel,
      onMove,
      onCreateFolder,
    }));
    const dialog = dom.container.querySelector(".shelf-move-dialog")!;
    expect(dialog.querySelector(".shelf-move-title-main")?.textContent).toBe("移至文件夹");
    expect(dialog.querySelector(".shelf-move-title-badge")?.textContent).toBe("2 本");
    expect(dialog.querySelector(".shelf-move-target-line")).toBeNull();
    expect(dialog.querySelector(".shelf-move-note")).toBeNull();

    // ? annotation toggle reveals and hides the rule note cleanly.
    const noteToggle = dialog.querySelector<HTMLButtonElement>('.shelf-move-icon-btn[aria-expanded]')!;
    expect(noteToggle.getAttribute("aria-expanded")).toBe("false");
    await dom.click(noteToggle);
    expect(noteToggle.getAttribute("aria-expanded")).toBe("true");
    expect(dialog.querySelector(".shelf-move-note")?.textContent).toContain("根目录即未归类");
    await dom.click(noteToggle);
    expect(dialog.querySelector(".shelf-move-note")).toBeNull();

    // Footer buttons are concise, rounded, and free of redundant checkmark icons.
    const newBtn = dialog.querySelector<HTMLButtonElement>(".shelf-move-new-btn")!;
    const cancelBtn = dialog.querySelector<HTMLButtonElement>(".shelf-move-actions .shelf-selection-cancel")!;
    const confirmBtn = dialog.querySelector<HTMLButtonElement>(".shelf-move-actions .shelf-confirm-primary")!;
    expect(newBtn.textContent).toBe("新建");
    expect(cancelBtn.textContent).toBe("取消");
    expect(confirmBtn.textContent).toBe("移动");
    expect(confirmBtn.querySelector(".ui-action-btn-icon")).toBeNull();
    expect(confirmBtn.classList.contains("is-rounded")).toBe(true);

    // Inline folder creation uses concise equal-height Cancel / Create controls.
    await dom.click(newBtn);
    const createForm = dialog.querySelector(".shelf-move-create-box")!;
    const createButtons = [...createForm.querySelectorAll<HTMLButtonElement>(".shelf-move-create-actions button")];
    expect(createButtons.map((btn) => btn.textContent)).toEqual(["取消", "创建"]);
    expect(createButtons[1].querySelector(".ui-action-btn-icon")).toBeNull();
    await dom.click(createButtons[0]);
    expect(dialog.querySelector(".shelf-move-create-box")).toBeNull();

    // Header close icon cancels the dialog cleanly.
    const closeBtn = dialog.querySelector<HTMLButtonElement>('.shelf-move-icon-btn:not([aria-expanded])')!;
    await dom.click(closeBtn);
    await dom.run(() => { vi.advanceTimersByTime(MENU_CLOSE_MS); });
    expect(onCancel).toHaveBeenCalledTimes(1);
  } finally {
    await dom.dispose();
    vi.useRealTimers();
  }
});

it("renders single-book title in ShelfMoveDialog and supplies a moveFolder action icon", async () => {
  const dom = createReactDomHarness();
  try {
    await dom.render(createElement(ShelfMoveDialog, {
      targets: [makeEntry("b1", "银河帝国")],
      currentFolderId: null,
      folders: [{ id: "f1", name: "科幻", parentId: null, depth: 0, count: 0 }],
      organization: emptyOrganization(),
      busy: false,
      onCancel: vi.fn(),
      onMove: vi.fn(async () => {}),
      onCreateFolder: vi.fn(async () => "f-new"),
    }));
    const dialog = dom.container.querySelector(".shelf-move-dialog")!;
    expect(dialog.querySelector(".shelf-move-title-main")?.textContent).toBe("移至文件夹");
    expect(dialog.querySelector(".shelf-move-title-subject")?.textContent).toBe("银河帝国");
    expect(dialog.querySelector(".shelf-move-title-badge")).toBeNull();

    await dom.render(createElement("div", null, shelfActionIcon("moveFolder")));
    const svg = dom.container.querySelector("svg.shelf-svg-icon");
    expect(svg).not.toBeNull();
    expect(svg?.getAttribute("stroke-width")).toBe("1.75");
  } finally {
    await dom.dispose();
  }
});

it("deduplicates double-close clicks and cancels pending close timers on unmount in folder dialogs", async () => {
  vi.useFakeTimers();
  const dom = createReactDomHarness();
  const onCancel = vi.fn();
  try {
    await dom.render(createElement(ShelfCreateFolderDialog, {
      existingNames: [],
      busy: false,
      onCancel,
      onCreate: vi.fn(async () => {}),
    }));
    const cancelBtn = dom.container.querySelector<HTMLButtonElement>(".shelf-selection-cancel")!;
    const backdrop = dom.container.querySelector<HTMLElement>(".shelf-confirm-backdrop")!;

    // Double-clicking cancel + backdrop invokes onCancel only once after MENU_CLOSE_MS.
    await dom.click(cancelBtn);
    await dom.click(backdrop);
    await dom.run(() => { vi.advanceTimersByTime(MENU_CLOSE_MS); });
    expect(onCancel).toHaveBeenCalledTimes(1);

    // Unmounting mid-close cancels the pending timeout so onCancel never fires late.
    onCancel.mockClear();
    await dom.render(createElement(ShelfCreateFolderDialog, {
      existingNames: [],
      busy: false,
      onCancel,
      onCreate: vi.fn(async () => {}),
    }));
    await dom.click(dom.container.querySelector<HTMLButtonElement>(".shelf-selection-cancel")!);
    await dom.render(createElement("div"));
    await dom.run(() => { vi.advanceTimersByTime(MENU_CLOSE_MS * 2); });
    expect(onCancel).toHaveBeenCalledTimes(0);
  } finally {
    await dom.dispose();
    vi.useRealTimers();
  }
});

function setReactInputValue(input: HTMLInputElement, value: string): void {
  const key = Object.keys(input).find((name) => name.startsWith("__reactProps$"))!;
  (input as unknown as Record<string, { onChange(event: unknown): void }>)[key].onChange({ target: { value } });
}

it("2A: allows creating a subfolder inside an already-blocked folder, validates siblings of createParentId, and auto-selects it", async () => {
  const dom = createReactDomHarness({ trackFocus: true });
  const onMove = vi.fn(async () => {});
  const onCreateFolder = vi.fn(async () => "f-created");
  const folders = [
    { id: "f1", name: "科幻", parentId: null, depth: 1, count: 2 },
    { id: "f1-child", name: "已存在子夹", parentId: "f1", depth: 2, count: 0 },
    { id: "f-root-dup", name: "同名根夹", parentId: null, depth: 1, count: 0 },
  ];
  try {
    await dom.render(createElement(ShelfMoveDialog, {
      targets: [makeEntry("b1", "三体")],
      currentFolderId: "f1",
      folders,
      organization: emptyOrganization(),
      busy: false,
      onCancel: vi.fn(),
      onMove,
      onCreateFolder,
    }));

    const rows = [...dom.container.querySelectorAll(".shelf-move-row")];
    expect(rows).toHaveLength(4);
    // Root row never renders an inline subfolder button.
    expect(rows[0].querySelector(".shelf-move-row-add")).toBeNull();

    // f1 is blocked as "already", yet its sibling inline "+" button stays enabled.
    const f1Row = rows[1];
    const f1Radio = f1Row.querySelector<HTMLButtonElement>('[role="radio"]')!;
    const f1Add = f1Row.querySelector<HTMLButtonElement>(".shelf-move-row-add")!;
    expect(f1Radio.getAttribute("aria-disabled")).toBe("true");
    expect(f1Radio.querySelector(".shelf-move-why")?.textContent).toBe("已经在这里");
    expect(f1Add.disabled).toBe(false);
    expect(f1Add.getAttribute("aria-label")).toBe("在「科幻」下新建子文件夹");
    expect(f1Add.getAttribute("title")).toBe("在「科幻」下新建子文件夹");

    await dom.click(f1Add);
    expect(f1Add.classList.contains("is-active")).toBe(true);
    const createBox = dom.container.querySelector<HTMLFormElement>(".shelf-move-create-box")!;
    expect(createBox.querySelector(".shelf-move-create-parent-label")?.textContent).toBe("位置");
    expect(createBox.querySelector(".shelf-move-create-parent-name")?.textContent).toBe("科幻");

    const input = createBox.querySelector<HTMLInputElement>("input")!;
    expect(document.activeElement).toBe(input);

    // Duplicate check runs against siblings of f1 (NOT root / selectedFolderId).
    await dom.run(() => { setReactInputValue(input, "已存在子夹"); });
    await dom.run(() => { createBox.dispatchEvent(new dom.window.Event("submit", { bubbles: true, cancelable: true })); });
    expect(onCreateFolder).not.toHaveBeenCalled();
    expect(createBox.querySelector('[role="alert"]')?.textContent).toBeTruthy();

    // Name colliding only with a root folder is allowed under f1.
    await dom.run(() => { setReactInputValue(input, "同名根夹"); });
    await dom.run(() => { createBox.dispatchEvent(new dom.window.Event("submit", { bubbles: true, cancelable: true })); });
    expect(onCreateFolder).toHaveBeenCalledExactlyOnceWith("同名根夹", "f1");
    expect(dom.container.querySelector(".shelf-move-create-box")).toBeNull();

    // Newly created folder is auto-selected so Move succeeds in one click.
    const confirmBtn = dom.container.querySelector<HTMLButtonElement>(".shelf-move-actions .shelf-confirm-primary")!;
    expect(confirmBtn.disabled).toBe(false);
    await dom.click(confirmBtn);
    expect(onMove).toHaveBeenCalledExactlyOnceWith("f-created");
  } finally {
    await dom.dispose();
  }
});

it("2A: enforces 5-level depth cap, self/inside rules in folder mode, bottom-left fallback, and long-name CSS containment", async () => {
  const dom = createReactDomHarness({ trackFocus: true });
  const DEVICE = "00000000-0000-4000-8000-00000000000a";
  const stamp = (counter: number) => ({ counter, deviceId: DEVICE });
  const longName = "VeryLongUnbrokenFolderNameWithoutSpaces_".repeat(3);
  const folders = [
    { id: "l1", name: "L1", parentId: null, depth: 1, count: 0 },
    { id: "l2", name: "L2", parentId: "l1", depth: 2, count: 0 },
    { id: "l3", name: "L3", parentId: "l2", depth: 3, count: 0 },
    { id: "l4", name: longName, parentId: "l3", depth: 4, count: 0 },
    { id: "l5", name: "L5", parentId: "l4", depth: 5, count: 0 },
    { id: "s1", name: "兄弟夹", parentId: null, depth: 1, count: 0 },
  ];
  const org: LibraryOrganization = {
    ...emptyOrganization(),
    folders: {
      l1: { name: { value: "L1", stamp: stamp(1) }, parentId: { value: null, stamp: stamp(2) } },
      l2: { name: { value: "L2", stamp: stamp(3) }, parentId: { value: "l1", stamp: stamp(4) } },
      l3: { name: { value: "L3", stamp: stamp(5) }, parentId: { value: "l2", stamp: stamp(6) } },
      l4: { name: { value: longName, stamp: stamp(7) }, parentId: { value: "l3", stamp: stamp(8) } },
      l5: { name: { value: "L5", stamp: stamp(9) }, parentId: { value: "l4", stamp: stamp(10) } },
      s1: { name: { value: "兄弟夹", stamp: stamp(11) }, parentId: { value: null, stamp: stamp(12) } },
    },
  };
  const onCreateFolder = vi.fn(async () => "f-next");
  try {
    // 1) Book mode: L1..L4 and S1 allow child creation; L5 (treeDepth === 5) does not.
    await dom.render(createElement(ShelfMoveDialog, {
      targets: [makeEntry("b1", "书一")],
      currentFolderId: null,
      folders,
      organization: org,
      busy: false,
      onCancel: vi.fn(),
      onMove: vi.fn(async () => {}),
      onCreateFolder,
    }));
    const addLabels = [...dom.container.querySelectorAll<HTMLButtonElement>(".shelf-move-row-add")]
      .map((btn) => btn.getAttribute("aria-label"));
    expect(addLabels).toEqual([
      "在「L1」下新建子文件夹",
      "在「L2」下新建子文件夹",
      "在「L3」下新建子文件夹",
      `在「${longName}」下新建子文件夹`,
      "在「兄弟夹」下新建子文件夹",
    ]);

    // Selecting depth-5 folder L5 and clicking bottom-left "+ 新建" falls back to root (null).
    const radios = [...dom.container.querySelectorAll<HTMLButtonElement>('[role="radio"]')];
    const l5Radio = radios.find((el) => el.querySelector(".shelf-move-item-name")?.textContent === "L5")!;
    await dom.click(l5Radio);
    await dom.click(dom.container.querySelector<HTMLButtonElement>(".shelf-move-new-btn")!);
    expect(dom.container.querySelector(".shelf-move-create-parent-name")?.textContent).toBe("书架根目录");

    // Clicking another row's "+" while create box is open switches target parent and keeps input focused.
    const s1Add = [...dom.container.querySelectorAll<HTMLButtonElement>(".shelf-move-row-add")]
      .find((btn) => btn.getAttribute("aria-label") === "在「兄弟夹」下新建子文件夹")!;
    await dom.click(s1Add);
    expect(dom.container.querySelector(".shelf-move-create-parent-name")?.textContent).toBe("兄弟夹");
    expect(document.activeElement).toBe(dom.container.querySelector(".shelf-move-create-box input"));

    const form = dom.container.querySelector<HTMLFormElement>(".shelf-move-create-box")!;
    await dom.run(() => { setReactInputValue(form.querySelector("input")!, "子夹A"); });
    await dom.run(() => { form.dispatchEvent(new dom.window.Event("submit", { bubbles: true, cancelable: true })); });
    expect(onCreateFolder).toHaveBeenCalledExactlyOnceWith("子夹A", "s1");

    // 2) Folder mode moving L2: L1 ("already") and S1 allow child creation; L2 ("self"), L3..L5 ("inside"/depth 5) do not.
    await dom.render(createElement(ShelfMoveDialog, {
      kind: "folder",
      folder: { id: "l2", name: "L2" },
      currentFolderId: "l1",
      folders,
      organization: org,
      busy: false,
      onCancel: vi.fn(),
      onMove: vi.fn(async () => {}),
      onCreateFolder,
    }));
    const folderModeAddLabels = [...dom.container.querySelectorAll<HTMLButtonElement>(".shelf-move-row-add")]
      .map((btn) => btn.getAttribute("aria-label"));
    expect(folderModeAddLabels).toEqual([
      "在「L1」下新建子文件夹",
      "在「兄弟夹」下新建子文件夹",
    ]);

    // 3) createSubfolder icon & CSS containment checks.
    await dom.render(createElement("div", null, shelfActionIcon("createSubfolder")));
    expect(dom.container.querySelector("svg.shelf-svg-icon")).not.toBeNull();

    const css = readFileSync(new URL("./shelfMoveDialog.css", import.meta.url), "utf8");
    expect(css).toMatch(/\.shelf-move-row\s*\{[^}]*min-width:\s*0;/);
    expect(css).toMatch(/\.shelf-move-row\s*>\s*button\.shelf-move-item\s*\{[^}]*min-width:\s*0;/);
    expect(css).toMatch(/\.shelf-move-row-add\s*\{[^}]*flex:\s*none;/);
    expect(css).toContain('[data-touch-ui="true"]');
    expect(css).not.toMatch(/!\s*important/);

    // 4) Trilingual i18n coverage & max-length compliance for new keys.
    const newKeys = [
      "shelfFolder.newSubfolder",
      "shelfFolder.move.newChildIn",
      "shelfFolder.move.createParent",
    ] as const;
    for (const key of newKeys) {
      const max = shelfFolderCatalog.meta[key]?.max;
      for (const catalog of [zhCN, zhTW, en]) {
        const value = catalog[key] ?? "";
        expect(value, key).toBeTruthy();
        if (max !== undefined) expect(value.length, key).toBeLessThanOrEqual(max);
      }
    }
  } finally {
    await dom.dispose();
  }
});
