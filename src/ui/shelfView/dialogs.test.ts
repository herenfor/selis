import { createElement, Fragment, useState } from "react";
import { expect, it, vi } from "vitest";
import { createReactDomHarness } from "../../test/reactDomHarness";
import { emptyOrganization } from "../libraryOrganization";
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
