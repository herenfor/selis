import { createElement } from "react";
import { expect, it, vi } from "vitest";
import { clearAppBuildSession, setAppBuildSession } from "../../config/appBuildSession";
import { createReactDomHarness } from "../../test/reactDomHarness";
import { ShelfView, type ShelfViewProps } from "../ShelfView";
import { readShelfBookLocation, type BookLocationInfo, type ShelfEntry } from "../shelf";
import { legacyThumbnailProvider } from "../thumbnail";
import { ShelfBookInfoDialog } from "./ShelfBookInfoDialog";

const book: ShelfEntry = {
  id: "legacy", contentHash: "a".repeat(64), title: "第一册", creator: "旧作者", language: "ja", fileName: "book.epub",
  fileSize: 2048, addedAtMs: 1769904000000, lastReadAtMs: 0, coverMime: "", spineIndex: 0, page: 0,
  progressPct: 0, anchorIndex: null, anchorRatio: null, isNew: false, tags: ["待读"],
  richMeta: {
    creators: [{ name: "甲", role: "aut" }, { name: "乙", role: "ill" }, { name: "丙" }],
    series: { name: "夜航", source: "calibre", positionRaw: "q" },
    contributors: [{ name: "丁", role: "trl" }], subjects: ["旅行"], publisher: "星空出版社", description: "一段简介",
  },
};
const props: ShelfViewProps = {
  entries: [book], busy: false, theme: "light", onThemeChange() {}, onOpen() {}, onImport() {},
  onImportArchive() {}, onDelete() {}, onDeleteMany() {},
};

it("shows full roles and only valid volume numbers, follows the current entry and hands off to tag editing", async () => {
  const dom = createReactDomHarness();
  const root = dom.container;
  const onRefreshBookMetadata = vi.fn(async () => 1);
  const onUpdateBookTags = vi.fn().mockRejectedValueOnce({ code: "busy" }).mockResolvedValue(undefined);
  const render = (entry: ShelfEntry) => dom.render(createElement(ShelfView, { ...props, entries: [entry], onRefreshBookMetadata, onUpdateBookTags }));
  try {
    await render(book);
    await dom.click(root.querySelector(".shelf-card-more-btn")!);
    const actions = [...root.ownerDocument.querySelectorAll(".shelf-action-item")];
    const index = actions.findIndex(el => el.textContent === "书籍信息");
    expect(actions[index + 1].textContent).toBe("管理标签");
    await dom.click(actions[index]);
    const dialog = root.querySelector(".shelf-book-info-dialog")!;
    expect(dialog.querySelector("h2")?.textContent).toBe(book.title);
    expect(dialog.querySelector("header p")?.textContent).toBe("夜航");
    expect(dialog.textContent).not.toContain("q");
    expect([...dialog.querySelectorAll(".shelf-filter-role-pill")].map(el => el.textContent)).toEqual(["作者", "插画", "译者"]);
    for (const value of ["甲", "乙", "丙", "丁", "旅行", "待读", "日语", "星空出版社", "2.0 KB", "book.epub", "2026", "一段简介"]) {
      expect(dialog.textContent).toContain(value);
    }
    await dom.click(dialog.querySelector("footer button")!);
    expect(onRefreshBookMetadata).toHaveBeenCalledWith([book.contentHash]);
    await render({ ...book, richMeta: { creators: [], series: { name: "归航", source: "epub3", positionNum: 2 } } });
    expect(dialog.querySelector("header p")?.textContent).toBe("归航 #2");
    expect(dialog.textContent).toContain("旧作者");
    for (const label of ["协作者", "主题", "简介", "出版社"]) expect(dialog.textContent).not.toContain(label);
    await dom.click([...dialog.querySelectorAll("dd button")].find(button => button.textContent === "管理标签")!);
    expect(root.querySelector(".shelf-book-info-dialog")).toBeNull();
    const tags = root.querySelector(".shelf-tags-dialog")!;
    expect(tags.querySelector(".is-selected")?.textContent).toContain("待读");
    await dom.click(tags.querySelector(".is-selected")!);
    await dom.click(tags.querySelector(".primary")!);
    expect(tags.querySelector("[role=alert]")?.textContent).toContain("稍后重试");
    await dom.click(tags.querySelector(".primary")!);
    expect(onUpdateBookTags).toHaveBeenCalledWith([book.contentHash], "set", []);
    expect(root.querySelector(".shelf-tags-dialog")).toBeNull();
  } finally { await dom.dispose(); }
});

it("shows managed paths and copies the displayed fields with temporary feedback", async () => {
  const dom = createReactDomHarness();
  const location: BookLocationInfo = { storageKind: "managed", originalPath: "/Downloads/book.epub", actualPath: "/books/copy.epub" };
  const loadLocation = vi.fn(async () => location);
  const writeText = vi.fn().mockResolvedValue(undefined);
  vi.stubGlobal("navigator", { clipboard: { writeText } });
  vi.useFakeTimers();
  try {
    await dom.render(createElement(ShelfBookInfoDialog, { entry: book, provider: legacyThumbnailProvider, onClose() {}, loadLocation }));
    expect(loadLocation).toHaveBeenCalledWith(book.contentHash);
    expect(dom.container.textContent).toContain("存储方式书库副本");
    for (const [field, text] of [["书名", book.title], ["创作者", "甲 · 乙 · 丙"], ["文件名", book.fileName],
      ["原始路径", location.originalPath], ["实际路径", location.actualPath]]) {
      const button = dom.container.querySelector(`[aria-label="复制${field}"]`)!;
      await dom.click(button);
      expect(writeText).toHaveBeenLastCalledWith(text);
      expect(button.textContent).toBe("已复制");
    }
    await dom.run(() => { vi.advanceTimersByTime(2000); });
    expect(dom.container.textContent).not.toContain("已复制");
    writeText.mockRejectedValueOnce(new Error("denied"));
    await dom.click(dom.container.querySelector('[aria-label="复制书名"]')!);
    expect(dom.container.textContent).toContain("复制失败");
    await dom.render(null);
    expect(vi.getTimerCount()).toBe(0);
  } finally { vi.useRealTimers(); await dom.dispose(); }
});

it("does not show stale or duplicate paths and never requests a hidden location", async () => {
  const dom = createReactDomHarness();
  let resolveFirst!: (location: BookLocationInfo) => void;
  const loadLocation = vi.fn<typeof readShelfBookLocation>()
    .mockImplementationOnce(() => new Promise(resolve => { resolveFirst = resolve; }))
    .mockResolvedValueOnce({ storageKind: "linked", actualPath: "/linked.epub", originalPath: "/linked.epub" })
    .mockResolvedValueOnce({ storageKind: "unbound", actualPath: null, originalPath: null });
  const render = (id: string, hideLocation = false) => dom.render(createElement(ShelfBookInfoDialog, {
    entry: { ...book, contentHash: id.repeat(64) }, provider: legacyThumbnailProvider, onClose() {}, loadLocation, hideLocation,
  }));
  try {
    await render("a");
    await render("b");
    await dom.run(() => resolveFirst({ storageKind: "managed", actualPath: "/stale.epub", originalPath: null }));
    expect(dom.container.textContent).toContain("链接原文件");
    expect(dom.container.textContent).toContain("实际路径/linked.epub");
    expect(dom.container.textContent).not.toContain("原始路径");
    expect(dom.container.textContent).not.toContain("stale");
    await render("c");
    expect(dom.container.textContent).toContain("本机未绑定文件");
    expect(dom.container.textContent).not.toContain("实际路径");
    await render("d", true);
    expect(loadLocation).toHaveBeenCalledTimes(3);
    expect(dom.container.textContent).not.toContain("存储方式");
  } finally { await dom.dispose(); }
});

it("queries only the native host and distinguishes Android document hints from in-app copies", async () => {
  const dom = createReactDomHarness();
  const uri = "content://com.android.externalstorage.documents/document/primary%3Abook.epub";
  const invoke = vi.fn()
    .mockResolvedValueOnce({ storageKind: "android-document", actualPath: uri, originalPath: "内部存储/book.epub" })
    .mockResolvedValueOnce({ storageKind: "managed", actualPath: "/data/books/copy.epub", originalPath: null });
  const render = (entry: ShelfEntry) => dom.render(createElement(ShelfBookInfoDialog, { entry, provider: legacyThumbnailProvider, onClose() {} }));
  try {
    expect(await readShelfBookLocation(book.contentHash!)).toBeNull();
    setAppBuildSession({ source: "desktop", platform: "android", buildInfo: {
      edition: "core", debug: false, version: "test", protocolVersion: 1, target: "android", profile: "release",
    } });
    dom.define(dom.window, "__TAURI_INTERNALS__", { value: { invoke } });
    await render(book);
    expect(invoke).toHaveBeenCalledWith("linked_library_book_location", { contentHash: book.contentHash }, undefined);
    expect(dom.container.textContent).toContain("来源位置内部存储/book.epub");
    expect(dom.container.textContent).toContain(`实际路径${uri}`);
    await render({ ...book, contentHash: "b".repeat(64) });
    expect(dom.container.textContent).toContain("副本保存在应用书库内");
    expect(dom.container.textContent).toContain("实际路径/data/books/copy.epub");
    expect(dom.container.textContent).not.toContain("来源位置");
  } finally { clearAppBuildSession(); await dom.dispose(); }
});

it.each(["mouse", "touch"])("opens from the %s menu and closes when the book leaves the shelf", async pointerType => {
  const dom = createReactDomHarness();
  try {
    await dom.render(createElement(ShelfView, props));
    const touch = pointerType === "touch";
    const target = dom.container.querySelector(touch ? ".shelf-card-more-btn" : ".shelf-card[data-book-id]")!;
    await dom.dispatch(target, Object.assign(new dom.window.Event(touch ? "click" : "contextmenu", { bubbles: true }),
      { pointerType, button: touch ? 0 : 2, clientX: 50, clientY: 40 }));
    const menu = dom.container.ownerDocument.querySelector(touch ? ".shelf-action-sheet" : ".shelf-action-popover")!;
    await dom.click([...menu.querySelectorAll(".shelf-action-item")].find(el => el.textContent === "书籍信息")!);
    expect(dom.container.querySelector(".shelf-book-info-dialog")).not.toBeNull();
    await dom.render(createElement(ShelfView, { ...props, entries: [] }));
    expect(dom.container.querySelector(".shelf-book-info-dialog")).toBeNull();
  } finally { await dom.dispose(); }
});

it("disables refresh for missing files and while reading, and translates failures", async () => {
  const dom = createReactDomHarness({ trackFocus: true });
  let reject!: (reason: unknown) => void;
  const onRefreshMetadata = vi.fn(() => new Promise<number>((_, fail) => { reject = fail; }));
  const onClose = vi.fn();
  const render = (available: boolean) => dom.render(createElement(ShelfBookInfoDialog, {
    entry: { ...book, available }, provider: legacyThumbnailProvider, onRefreshMetadata, onClose,
  }));
  try {
    await render(false);
    const button = dom.container.querySelector<HTMLButtonElement>("footer button")!;
    expect(button.disabled).toBe(true);
    await render(true);
    await dom.click(button);
    expect(button.disabled).toBe(true);
    expect(button.textContent).toBe("正在刷新…");
    await dom.run(() => reject({ code: "permission", message: "raw error" }));
    expect(button.disabled).toBe(false);
    expect(dom.container.querySelector("[role=status]")?.textContent).toContain("权限");
    await dom.key(dom.window, "Escape");
    expect(onClose).toHaveBeenCalledOnce();
  } finally { await dom.dispose(); }
});

it("#54: shows actual reading time formatted cleanly and omits it when not provided (private shelf)", async () => {
  const dom = createReactDomHarness();
  const renderWithSeconds = (readingSeconds?: number) => dom.render(createElement(ShelfBookInfoDialog, {
    entry: book, provider: legacyThumbnailProvider, readingSeconds, onClose() {},
  }));
  try {
    await renderWithSeconds(undefined);
    expect(dom.container.textContent).not.toContain("实际阅读时间");

    await renderWithSeconds(0);
    expect(dom.container.textContent).toContain("实际阅读时间尚未记录");

    await renderWithSeconds(35);
    expect(dom.container.textContent).toContain("实际阅读时间不足 1 分钟");

    await renderWithSeconds(4500);
    expect(dom.container.textContent).toContain("实际阅读时间1 小时 15 分");
  } finally { await dom.dispose(); }
});

it.each([false, true])("refreshes all books in data settings and shows the series checkbox without copy support (compact=%s)", async compact => {
  const dom = createReactDomHarness();
  let finish!: (count: number) => void;
  const onRefreshBookMetadata = vi.fn(() => new Promise<number>(resolve => { finish = resolve; }));
  const base = { ...props, compact, autoSeriesFolder: false, onAutoSeriesFolderChange: vi.fn(), onRefreshBookMetadata };
  try {
    await dom.render(createElement(ShelfView, base));
    await dom.click(dom.container.querySelector(compact ? ".shelf-mobile-import-btn" : ".shelf-import-caret")!);
    const checkbox = dom.container.querySelector<HTMLInputElement>(".shelf-import-menu-check input")!;
    expect(checkbox.checked).toBe(false);
    expect(checkbox.parentElement?.textContent).toContain("按系列自动归入文件夹");
    await dom.render(createElement(ShelfView, { ...base, settingsOpenRequest: { section: "data", nonce: 1 } }));
    const row = dom.container.querySelector(".shelf-settings-row.is-metadata")!;
    const tipBtn = row.querySelector<HTMLButtonElement>(".ui-info-tip-btn")!;
    expect(tipBtn.getAttribute("aria-label")).toContain("保留自定义标签与阅读进度");
    const button = row.querySelector<HTMLButtonElement>("button.ui-btn")!;
    await dom.click(button);
    expect(onRefreshBookMetadata).toHaveBeenCalledWith();
    expect(button.disabled).toBe(true);
    await dom.run(() => finish(3));
    expect(button.disabled).toBe(false);
    expect(row.textContent).toContain("已刷新 3 本书");
    await dom.render(createElement(ShelfView, { ...base, libraryServices: false }));
    expect(dom.container.querySelector(".shelf-settings-row.is-metadata")).toBeNull();
  } finally { await dom.dispose(); }
});
