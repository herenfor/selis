import { createElement } from "react";
import { expect, it, vi } from "vitest";
import { createReactDomHarness } from "../../test/reactDomHarness";
import { emptyOrganization } from "../libraryOrganization";
import type { ShelfEntry } from "../shelf";
import { ShelfView, type ShelfViewProps } from "../ShelfView";

const folderId = "11111111-1111-4111-8111-111111111111";
const stamp = { counter: 1, deviceId: "00000000-0000-4000-8000-00000000000a" };

function volume(id: string, positionNum: number): ShelfEntry {
  return {
    id, title: id, creator: "A", contentHash: id.padEnd(64, "0"), fileName: `${id}.epub`, fileSize: 1, coverMime: "",
    addedAtMs: positionNum, lastReadAtMs: 0, spineIndex: 0, page: 0, progressPct: 0, anchorIndex: null, anchorRatio: null, isNew: false,
    richMeta: { creators: [{ name: "A", role: "aut" }, { name: "B", role: "ill" }], series: { name: "夜航", source: "epub3", positionNum } },
  };
}

const first = volume("a", 1), second = volume("b", 2);
const loose = { ...volume("c", 3), richMeta: undefined };
const props: ShelfViewProps = {
  entries: [first, second, loose], busy: false, theme: "light",
  organization: {
    ...emptyOrganization(), folders: { [folderId]: { name: { value: "书房", stamp } } },
    books: Object.fromEntries([first, second].map(e => [e.contentHash!, { folderId: { value: folderId, stamp } }])),
  },
  onThemeChange() {}, onOpen() {}, onImport() {}, onImportArchive() {}, onDelete() {}, onDeleteMany() {},
};

function harness() {
  const storage = new Map<string, string>();
  vi.stubGlobal("localStorage", { getItem: storage.get.bind(storage), setItem: storage.set.bind(storage) });
  const dom = createReactDomHarness();
  const root = dom.container;
  const click = (selector: string) => dom.click(root.querySelector(selector)!);
  const ids = () => [...root.querySelectorAll("[data-book-id]")].map(el => el.getAttribute("data-book-id"));
  return { dom, root, storage, click, ids };
}

it("aggregates only direct volumes in the folder, and Back returns to the same folder", async () => {
  const { dom, root, storage, click, ids } = harness();
  try {
    await dom.render(createElement(ShelfView, props));
    await click(".shelf-folder-card");
    expect(ids()).toEqual(["b", "a"]);
    await click(".shelf-folder-series-toggle");
    expect(storage.get("epub_shelf_folder_series_group")).toBe("true");
    expect(root.querySelector(".shelf-group-card")?.textContent).toContain("共 2 卷");
    await click(".shelf-group-card");
    expect(root.querySelector(".shelf-folder-path-bar")?.textContent).toContain("系列：夜航");
    expect(ids()).toEqual(["a", "b"]);
    await click(".shelf-folder-path-back");
    expect(root.querySelector(".shelf-folder-path-here")?.textContent).toBe("书房");
    expect(root.querySelector(".shelf-group-card")).not.toBeNull();
  } finally { await dom.dispose(); }
});

it("mixes groups and books across folders in grid and list and drills down in volume order", async () => {
  const { dom, root, storage, click, ids } = harness();
  try {
    await dom.render(createElement(ShelfView, { ...props, entries: [{ ...first, tags: ["新", "旧", "推荐"] }, second, loose] }));
    expect(root.querySelector(".shelf-group-select")).toBeNull();
    await click(".shelf-folder-dropdown-btn");
    await click("[data-group-mode='series']");
    expect(storage.get("epub_shelf_group_by")).toBe("series");
    expect(root.querySelector(".shelf-folder-dropdown-label")?.textContent).toBe("按系列");
    expect(root.querySelectorAll(".shelf-group-card")).toHaveLength(1);
    expect(ids()).toEqual(["c"]);
    await dom.click(root.querySelectorAll(".shelf-view-toggle-btn")[1]);
    expect(root.querySelectorAll(".shelf-group-row .shelf-table-thumb-box")).toHaveLength(1);
    expect(root.querySelector(".shelf-group-row .shelf-group-thumbs")).toBeNull();
    expect(root.querySelector(".shelf-group-row td:nth-child(4)")?.textContent).toContain("A");
    expect(root.querySelector(".shelf-group-row .shelf-table-title-author")?.textContent).toContain("A");
    await click(".shelf-group-row");
    expect(ids()).toEqual(["a", "b"]);
    expect(root.querySelector(".shelf-table-book-meta")?.textContent).toContain("夜航 #1");
    expect(root.querySelectorAll(".shelf-tag-pill")).toHaveLength(2);
    expect(root.querySelector(".shelf-table-book-meta small")?.textContent).toBe("+1");
    expect(root.querySelector(".shelf-table-row .shelf-filter-role-pill")?.textContent).toBe("绘");
    await click(".shelf-folder-path-back");
    expect(ids()).toEqual(["c"]);
  } finally { await dom.dispose(); }
});

it("guides users out of an empty tag view, then sets tags from a book menu", async () => {
  const { dom, root, storage, click } = harness();
  storage.set("epub_shelf_group_by", "tag");
  const update = vi.fn(async () => {});
  try {
    await dom.render(createElement(ShelfView, { ...props, onUpdateBookTags: update }));
    expect(root.querySelector(".shelf-empty-hint")?.textContent).toContain("管理标签");
    await click(".shelf-empty-btn");
    await dom.render(createElement(ShelfView, { ...props, onUpdateBookTags: update,
      entries: [{ ...loose, tags: ["旧"] }, { ...first, tags: ["历史", ...Array.from({ length: 8 }, (_, i) => `T${i}`)] }] }));
    await click(".shelf-card[data-book-id] .shelf-card-more-btn");
    await dom.click([...root.ownerDocument.querySelectorAll(".shelf-action-item")].find(el => el.textContent === "管理标签")!);
    await click(".shelf-tag-list .is-selected");
    const input = root.querySelector<HTMLInputElement>(".shelf-tags-dialog input")!;
    Object.assign(input, { attachEvent() {}, detachEvent() {} });
    await dom.dispatch(input, new dom.window.Event("focusin", { bubbles: true }));
    for (const text of [" 历史 ", "历史", "𠮷".repeat(33)]) {
      Object.getOwnPropertyDescriptor(Object.getPrototypeOf(input), "value")!.set!.call(input, text);
      await dom.dispatch(input, new dom.window.Event("keyup", { bubbles: true }));
      if (text.trim() === "历史") expect(root.querySelectorAll(".shelf-tag-list [aria-pressed]")).toHaveLength(1);
      await dom.key(input, "Enter");
    }
    await click(".shelf-tags-dialog .primary");
    expect(update).toHaveBeenCalledWith([loose.contentHash], "set", ["历史", "𠮷".repeat(32)]);
  } finally { await dom.dispose(); }
});

it.each(["add", "remove"])("edits all selected books via %s without replacing existing tags", async mode => {
  const { dom, click, root } = harness();
  const update = vi.fn(async () => {});
  try {
    await dom.render(createElement(ShelfView, { ...props, scope: { type: "all" }, onUpdateBookTags: update,
      entries: [{ ...first, tags: ["A", "B"] }, { ...second, tags: ["B"] }] }));
    await click("[data-testid='shelf-batch-select-btn']");
    await click("[data-book-id='a']");
    await click("[data-book-id='b']");
    await click(".shelf-batch-action-btn[title='管理标签']");
    expect(root.querySelector(".shelf-tag-list [aria-pressed]")?.textContent).toBe("B 2");
    await click(".shelf-tag-list [aria-pressed]");
    await click(mode === "add" ? ".shelf-tags-dialog .primary" : ".shelf-tags-dialog footer button:nth-child(2)");
    expect(update).toHaveBeenCalledWith([first.contentHash, second.contentHash], mode, ["B"]);
  } finally { await dom.dispose(); }
});

it("shows only the most recently opened volume cover and its author for series rows in list mode (#79)", async () => {
  const { dom, root, storage, click } = harness();
  storage.set("epub_shelf_group_by", "series");
  const vol1: ShelfEntry = {
    ...volume("v1", 1),
    title: "星尘 1",
    creator: "作者甲",
    lastReadAtMs: 1_000,
    richMeta: { creators: [{ name: "作者甲", role: "aut" }], series: { name: "星尘", source: "epub3", positionNum: 1 } },
  };
  const vol2: ShelfEntry = {
    ...volume("v2", 2),
    title: "星尘 2",
    creator: "作者乙",
    lastReadAtMs: 9_000,
    richMeta: {
      creators: [{ name: "作者乙", role: "aut" }, { name: "画师丙", role: "ill" }],
      series: { name: "星尘", source: "epub3", positionNum: 2 },
    },
  };
  const requestedIds: string[] = [];
  const origProvider = { get: vi.fn((id: string) => { requestedIds.push(id); return null; }) };
  void origProvider;
  try {
    await dom.render(createElement(ShelfView, { ...props, entries: [vol1, vol2, loose] }));
    // Switch to list mode
    await dom.click(root.querySelectorAll(".shelf-view-toggle-btn")[1]);
    const seriesRow = root.querySelector(".shelf-group-row")!;
    expect(seriesRow).not.toBeNull();
    // Single cover only — no extra .shelf-group-thumbs shifting the title out of alignment.
    expect(seriesRow.querySelectorAll(".shelf-table-thumb-box")).toHaveLength(1);
    expect(seriesRow.querySelector(".shelf-group-thumbs")).toBeNull();
    // Cover fallback shows the most recently opened volume's title ("星尘 2"), not volume 1.
    expect(seriesRow.querySelector(".shelf-table-cover-col")?.textContent).toContain("星尘 2");
    // Desktop author column & portrait subline both reflect the most recently opened volume's creators.
    const authorCell = seriesRow.querySelector("td:nth-child(4)")!;
    expect(authorCell.textContent).toContain("作者乙");
    expect(authorCell.textContent).toContain("画师丙");
    expect(authorCell.querySelector(".shelf-filter-role-pill")?.textContent).toBe("绘");
    expect(seriesRow.querySelector(".shelf-table-title-author")?.textContent).toContain("作者乙");

    // Non-series group (tag) still renders in list mode without errors.
    await click(".shelf-folder-dropdown-btn");
    await click("[data-group-mode='tag']");
  } finally { await dom.dispose(); }
});
