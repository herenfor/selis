import { createElement } from "react";
import { Simulate } from "react-dom/test-utils";
import { describe, expect, it, vi } from "vitest";
import { createReactDomHarness } from "../../test/reactDomHarness";
import type { CustomShelf } from "../../features/shelf/customShelves";
import { emptyOrganization, type LibraryOrganization } from "../libraryOrganization";
import type { ShelfEntry } from "../shelf";
import { CustomShelfDialog, type CustomShelfDialogProps } from "./CustomShelfDialog";
import { ShelfBrand } from "./chrome";

function entry(id: string, patch: Partial<ShelfEntry> = {}): ShelfEntry {
  return {
    id,
    title: `书 ${id}`,
    creator: `作者 ${id}`,
    fileName: `${id}.epub`,
    fileSize: 1,
    coverMime: "image/jpeg",
    addedAtMs: 1_000,
    lastReadAtMs: 0,
    spineIndex: 0,
    page: 0,
    progressPct: 0,
    anchorIndex: null,
    anchorRatio: null,
    contentHash: `hash-${id}`,
    isNew: false,
    ...patch,
  };
}

function favorite(hash: string): LibraryOrganization {
  const base = emptyOrganization();
  return { ...base, books: { [hash]: { favorite: { value: true, stamp: { counter: 1, deviceId: "d" } } } } };
}

const reading = entry("a", { title: "明朝那些事", tags: ["历史"], language: "zh", progressPct: 40, lastReadAtMs: 500 });
const finished = entry("b", { title: "三体", language: "zh", progressPct: 100 });
const unread = entry("c", { title: "没读的书", language: "ja" });
const library = [reading, finished, unread];

const MANUAL: CustomShelf = { id: "m1", name: "睡前读物", kind: "manual", bookHashes: ["hash-a"], createdAtMs: 7 };
const SMART: CustomShelf = { id: "s1", name: "在读中", kind: "smart", rule: { statuses: ["reading"] }, createdAtMs: 8 };

function render(dom: ReturnType<typeof createReactDomHarness>, props: Partial<CustomShelfDialogProps>) {
  const full: CustomShelfDialogProps = {
    shelves: [],
    mode: "create",
    library,
    organization: emptyOrganization(),
    onSave: vi.fn(),
    onClose: vi.fn(),
    ...props,
  };
  return dom.render(createElement(CustomShelfDialog, full)).then(() => full);
}

const buttonByText = (dom: ReturnType<typeof createReactDomHarness>, scope: string, text: string) =>
  [...dom.container.querySelectorAll<HTMLButtonElement>(scope)].find(el => el.textContent?.trim() === text)!;

const chips = (dom: ReturnType<typeof createReactDomHarness>) =>
  [...dom.container.querySelectorAll<HTMLButtonElement>(".save-file-dialog-body .custom-shelf-dialog-chip")];

function type(dom: ReturnType<typeof createReactDomHarness>, input: HTMLInputElement, value: string) {
  input.value = value;
  return dom.run(() => Simulate.change(input));
}

const status = (dom: ReturnType<typeof createReactDomHarness>) =>
  dom.container.querySelector('[role="status"]')?.textContent;

describe("CustomShelfDialog", () => {
  it("builds a smart shelf with a live match preview and saves the normalized rule", async () => {
    const dom = createReactDomHarness();
    try {
      const props = await render(dom, { mode: "create", initialKind: "smart" });
      const nameInput = dom.container.querySelector<HTMLInputElement>('input[aria-label="书架名称"]')!;
      // An empty rule is "everything in the library", exactly like the shelf view.
      expect(status(dom)).toBe("匹配 3 本书");
      expect(dom.container.querySelector('[role="dialog"] h2')?.textContent).toBe("新建书架");
      expect(buttonByText(dom, ".custom-shelf-dialog-option", "智能书架").getAttribute("aria-pressed")).toBe("true");

      await dom.click(buttonByText(dom, ".custom-shelf-dialog-chip", "已读完"));
      expect(status(dom)).toBe("匹配 1 本书");

      // 仅看收藏 keeps AND-ing with the status rule.
      await dom.click(buttonByText(dom, ".custom-shelf-dialog-chip", "仅看收藏"));
      expect(status(dom)).toBe("匹配 0 本书");
      await dom.click(buttonByText(dom, ".custom-shelf-dialog-chip", "仅看收藏"));

      // Tags, authors and languages come from the library facets.
      await dom.click(buttonByText(dom, ".custom-shelf-dialog-chip", "历史 1"));
      expect(status(dom)).toBe("匹配 0 本书");
      await dom.click(buttonByText(dom, ".custom-shelf-dialog-chip", "历史 1"));
      expect(status(dom)).toBe("匹配 1 本书");

      await type(dom, dom.container.querySelector<HTMLInputElement>('input[aria-label="关键词"]')!, " 三体 ");
      expect(status(dom)).toBe("匹配 1 本书");

      // Without a name the save button stays off.
      expect(buttonByText(dom, ".save-file-dialog-actions button", "保存").disabled).toBe(true);
      await type(dom, nameInput, " 已读完的书 ");
      await dom.click(buttonByText(dom, ".save-file-dialog-actions button", "保存"));

      expect(props.onSave).toHaveBeenCalledTimes(1);
      const saved = (props.onSave as ReturnType<typeof vi.fn>).mock.calls[0][0] as CustomShelf;
      expect(saved).toMatchObject({
        name: "已读完的书",
        kind: "smart",
        rule: { statuses: ["finished"], query: "三体" },
      });
      expect(saved).not.toHaveProperty("bookHashes");
      expect(saved.id).toBeTruthy();
      expect(props.onClose).toHaveBeenCalled();
    } finally {
      await dom.dispose();
    }
  });

  it("hands the library facets to the rule builder and reports no match honestly", async () => {
    const dom = createReactDomHarness();
    try {
      await render(dom, { mode: "create", initialKind: "smart", library: [reading, unread] });
      const labels = chips(dom).map(chip => chip.textContent);
      expect(labels.slice(0, 8)).toEqual([
        "正在读", "未读", "已读完", "搁置", "仅看收藏", "历史 1", "作者 a 1", "作者 c 1",
      ]);
      // Languages come from the same facet values the filter panel offers.
      expect(labels.slice(8).sort()).toEqual(["中文 1", "日语 1"]);
      await dom.click(buttonByText(dom, ".custom-shelf-dialog-chip", "搁置"));
      expect(status(dom)).toBe("匹配 0 本书");
    } finally {
      await dom.dispose();
    }
  });

  it("picks books for a manual shelf and keeps the handed-in books preselected", async () => {
    const dom = createReactDomHarness();
    try {
      const props = await render(dom, { mode: "create", initialKind: "manual", initialBooks: ["hash-a"] });
      expect(status(dom)).toBe("已选 1 本");
      const rows = () => [...dom.container.querySelectorAll<HTMLButtonElement>(".custom-shelf-dialog-pick")];
      expect(rows().map(row => row.textContent)).toEqual(["明朝那些事作者 a", "三体作者 b", "没读的书作者 c"]);
      expect(rows().map(row => row.getAttribute("aria-pressed"))).toEqual(["true", "false", "false"]);

      await dom.click(rows()[1]);
      expect(status(dom)).toBe("已选 2 本");

      // The picker reuses the shelf search, so typing narrows the same list.
      await type(dom, dom.container.querySelector<HTMLInputElement>('input[aria-label="搜索书名或作者"]')!, "三体");
      expect(rows().map(row => row.textContent)).toEqual(["三体作者 b"].map(text => text.replace("作者 b", "作者 b")));

      await type(dom, dom.container.querySelector<HTMLInputElement>('input[aria-label="书架名称"]')!, "睡前读物");
      await dom.click(buttonByText(dom, ".save-file-dialog-actions button", "保存"));
      expect((props.onSave as ReturnType<typeof vi.fn>).mock.calls[0][0]).toMatchObject({
        name: "睡前读物",
        kind: "manual",
        bookHashes: ["hash-a", "hash-b"],
      });
    } finally {
      await dom.dispose();
    }
  });

  it("edits an existing shelf and deletes it only on the second tap", async () => {
    const dom = createReactDomHarness();
    try {
      const props = await render(dom, {
        mode: "edit", shelfId: "s1", shelves: [MANUAL, SMART], organization: favorite("hash-a"),
        onDelete: vi.fn(),
      });
      expect(dom.container.querySelector('[role="dialog"] h2')?.textContent).toBe("编辑书架");
      const nameInput = dom.container.querySelector<HTMLInputElement>('input[aria-label="书架名称"]')!;
      expect(nameInput.value).toBe("在读中");
      expect(buttonByText(dom, ".custom-shelf-dialog-option", "智能书架").getAttribute("aria-pressed")).toBe("true");
      expect(buttonByText(dom, ".custom-shelf-dialog-chip", "正在读").getAttribute("aria-pressed")).toBe("true");
      expect(status(dom)).toBe("匹配 1 本书");

      await dom.click(buttonByText(dom, ".custom-shelf-dialog-chip", "仅看收藏"));
      expect(status(dom)).toBe("匹配 1 本书");

      await dom.click(buttonByText(dom, ".save-file-dialog-actions button", "保存"));
      expect((props.onSave as ReturnType<typeof vi.fn>).mock.calls[0][0]).toEqual({
        id: "s1", name: "在读中", kind: "smart", rule: { statuses: ["reading"], favoritesOnly: true }, createdAtMs: 8,
      });

      const remove = () => dom.container.querySelector<HTMLButtonElement>(".custom-shelf-dialog-danger")!;
      expect(remove().textContent).toBe("删除书架");
      await dom.click(remove());
      expect(props.onDelete).not.toHaveBeenCalled();
      expect(remove().textContent).toBe("确认删除书架");
      await dom.click(remove());
      expect(props.onDelete).toHaveBeenCalledWith("s1");
      expect(props.onClose).toHaveBeenCalled();
    } finally {
      await dom.dispose();
    }
  });

  it("adds handed-in books to the picked manual shelves only", async () => {
    const dom = createReactDomHarness();
    try {
      const props = await render(dom, {
        mode: "add", shelves: [MANUAL, SMART], initialBooks: ["hash-c"], onAdd: vi.fn(),
      });
      expect(dom.container.querySelector('[role="dialog"] h2')?.textContent).toBe("加入书架");
      expect(dom.container.querySelector(".save-file-dialog-head p")?.textContent).toBe("已选 1 本");
      // A smart shelf has no membership to add to, so only manual shelves are offered.
      const rows = [...dom.container.querySelectorAll<HTMLButtonElement>(".custom-shelf-dialog-pick")];
      expect(rows.map(row => row.textContent)).toEqual(["睡前读物1"]);
      const confirm = buttonByText(dom, ".save-file-dialog-actions button", "加入");
      expect(confirm.disabled).toBe(true);

      await dom.click(rows[0]);
      expect(rows[0].getAttribute("aria-pressed")).toBe("true");
      expect(confirm.disabled).toBe(false);
      await dom.click(confirm);
      expect(props.onAdd).toHaveBeenCalledWith(["m1"], ["hash-c"]);
      expect(props.onClose).toHaveBeenCalled();
    } finally {
      await dom.dispose();
    }
  });

  it("offers to create the first manual shelf when there is nothing to add to yet", async () => {
    const dom = createReactDomHarness();
    try {
      const props = await render(dom, { mode: "add", shelves: [SMART], initialBooks: ["hash-c"], onAdd: vi.fn() });
      expect(dom.container.querySelector(".custom-shelf-dialog-list")).toBeNull();
      expect(dom.container.textContent).toContain("还没有手动书架，先新建一个。");

      await dom.click(buttonByText(dom, ".save-file-dialog-actions button", "新建书架"));
      expect(dom.container.querySelector('[role="dialog"] h2')?.textContent).toBe("新建书架");
      expect(buttonByText(dom, ".custom-shelf-dialog-option", "手动书架").getAttribute("aria-pressed")).toBe("true");
      // The created shelf starts with the handed-in books already picked.
      expect(status(dom)).toBe("已选 1 本");

      await type(dom, dom.container.querySelector<HTMLInputElement>('input[aria-label="书架名称"]')!, "收藏夹");
      await dom.click(buttonByText(dom, ".save-file-dialog-actions button", "保存"));
      const saved = (props.onSave as ReturnType<typeof vi.fn>).mock.calls[0][0] as CustomShelf;
      expect(saved).toMatchObject({ name: "收藏夹", kind: "manual", bookHashes: ["hash-c"] });
      expect(props.onAdd).toHaveBeenCalledWith([saved.id], ["hash-c"]);
      expect(props.onClose).toHaveBeenCalled();
    } finally {
      await dom.dispose();
    }
  });

  it("shows custom shelves, create/edit actions and private shelf inside the top-left ShelfBrand switcher", async () => {
    const dom = createReactDomHarness();
    const onSelectLibrary = vi.fn();
    const onSelectShelf = vi.fn();
    const onCreate = vi.fn();
    const onEdit = vi.fn();
    const onSelectSpace = vi.fn();
    try {
      await dom.render(createElement(ShelfBrand, {
        disabled: false,
        switcher: { active: "library", spaces: ["private"], privateConfigured: true, onSelect: onSelectSpace, onLock: vi.fn() },
        customShelves: {
          shelves: [
            { id: "m1", name: "轻小说书架", kind: "manual", count: 12 },
            { id: "s1", name: "在读中", kind: "smart", count: 3 },
          ],
          activeId: "m1",
          libraryCount: 71,
          onSelectLibrary,
          onSelectShelf,
          onCreate,
          onEdit,
        },
      }));
      const trigger = dom.container.querySelector<HTMLButtonElement>(".shelf-space-switch")!;
      expect(trigger.querySelector(".shelf-brand-title")?.textContent).toBe("轻小说书架");
      await dom.click(trigger);
      const customItem = dom.container.querySelector<HTMLButtonElement>('[data-custom-shelf="s1"]')!;
      expect(customItem.textContent).toContain("在读中");
      await dom.click(customItem);
      expect(onSelectShelf).toHaveBeenCalledWith("s1");

      await dom.click(trigger);
      const editBtn = dom.container.querySelector<HTMLButtonElement>(".shelf-space-edit-btn")!;
      await dom.click(editBtn);
      expect(onEdit).toHaveBeenCalledWith("m1");

      await dom.click(trigger);
      const createBtn = dom.container.querySelector<HTMLButtonElement>(".shelf-space-create-item")!;
      await dom.click(createBtn);
      expect(onCreate).toHaveBeenCalled();
    } finally {
      await dom.dispose();
    }
  });

  it("preserves back-to-back book and rule toggles fired within the same React batch", async () => {
    const dom = createReactDomHarness();
    try {
      const manualProps = await render(dom, { mode: "create", initialKind: "manual" });
      const picks = [...dom.container.querySelectorAll<HTMLButtonElement>(".custom-shelf-dialog-pick")];
      await dom.run(() => {
        picks[0].click();
        picks[1].click();
        picks[2].click();
      });
      expect(status(dom)).toBe("已选 3 本");
      await type(dom, dom.container.querySelector<HTMLInputElement>('input[aria-label="书架名称"]')!, "批量快选");
      await dom.click(buttonByText(dom, ".save-file-dialog-actions button", "保存"));
      expect((manualProps.onSave as ReturnType<typeof vi.fn>).mock.calls[0][0]).toMatchObject({
        name: "批量快选",
        kind: "manual",
        bookHashes: ["hash-a", "hash-b", "hash-c"],
      });

      const smartProps = await render(dom, { mode: "create", initialKind: "smart" });
      await dom.click(buttonByText(dom, ".custom-shelf-dialog-option", "智能书架"));
      const readingChip = buttonByText(dom, ".custom-shelf-dialog-chip", "正在读");
      const favChip = buttonByText(dom, ".custom-shelf-dialog-chip", "仅看收藏");
      await dom.run(() => {
        readingChip.click();
        favChip.click();
      });
      await type(dom, dom.container.querySelector<HTMLInputElement>('input[aria-label="书架名称"]')!, "智能快选");
      await dom.click(buttonByText(dom, ".save-file-dialog-actions button", "保存"));
      expect((smartProps.onSave as ReturnType<typeof vi.fn>).mock.calls[0][0]).toMatchObject({
        name: "智能快选",
        kind: "smart",
        rule: { statuses: ["reading"], favoritesOnly: true },
      });
    } finally {
      await dom.dispose();
    }
  });
});
