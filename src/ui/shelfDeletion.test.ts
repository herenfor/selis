import { describe, expect, it, vi } from "vitest";
import { createElement } from "react";
import { invoke } from "@tauri-apps/api/core";
import { createReactDomHarness } from "../test/reactDomHarness";
import { deleteShelfBooks, setScopedShelfStore, type ShelfStore } from "./shelf";
import { TauriShelfStore } from "./shelf/stores";
import { ShelfDeleteDialog } from "./shelfView/dialogs";
import { translate } from "./localization/core";

vi.mock("@tauri-apps/api/core", () => ({ invoke: vi.fn() }));

describe("shelf deletion", () => {
  it("deletes the unique selection in one native batch", async () => {
    const store = { deleteBook: vi.fn(), deleteBooks: vi.fn().mockResolvedValue(undefined) };
    expect(await deleteShelfBooks(store, ["a", "b", "a"])).toEqual({ deleted: ["a", "b"], failed: [] });
    expect(store.deleteBooks).toHaveBeenCalledExactlyOnceWith(["a", "b"], false);
    expect(store.deleteBook).not.toHaveBeenCalled();
  });
  it("keeps failed browser rows visible while removing successful rows", async () => {
    const store = { deleteBook: vi.fn(async (id: string) => { if (id === "b") throw new Error("disk full"); }) };
    expect(await deleteShelfBooks(store, ["a", "b", "c"])).toEqual({
      deleted: ["a", "c"], failed: [{ id: "b", error: "Error: disk full" }],
    });
  });
  it("reports a failed native batch without retrying individual deletions", async () => {
    const store = { deleteBook: vi.fn(), deleteBooks: vi.fn().mockRejectedValue("index locked") };
    expect(await deleteShelfBooks(store, ["a", "b"])).toEqual({
      deleted: [], failed: [{ id: "a", error: "index locked" }, { id: "b", error: "index locked" }],
    });
    expect(store.deleteBook).not.toHaveBeenCalled();
    expect(store.deleteBooks).toHaveBeenCalledTimes(1);
  });
  it("does not start cleanup for an empty selection", async () => {
    const store = { deleteBook: vi.fn(), deleteBooks: vi.fn() };
    expect(await deleteShelfBooks(store, [])).toEqual({ deleted: [], failed: [] });
    expect(store.deleteBooks).not.toHaveBeenCalled();
  });

  it("passes the opt-in through one native batch and surfaces files left behind", async () => {
    const store = new TauriShelfStore();
    vi.mocked(invoke).mockResolvedValueOnce([]).mockResolvedValueOnce(["b.epub"]);
    await store.deleteBook("a");
    expect(invoke).toHaveBeenLastCalledWith("linked_library_delete_record", { contentHash: "a", deleteSourceFiles: false });
    expect(await deleteShelfBooks(store, ["a", "b", "a"], true)).toEqual({
      deleted: ["a", "b"], failed: [], skippedFiles: ["b.epub"],
    });
    expect(invoke).toHaveBeenLastCalledWith("linked_library_delete_records", { contentHashes: ["a", "b"], deleteSourceFiles: true });
  });

  it("starts unchecked for each dialog and forwards consent only when checked", async () => {
    const dom = createReactDomHarness();
    const deletableSources = vi.fn(async () => ["a"]);
    const onConfirm = vi.fn();
    const props = { folders: [], busy: false, closing: false, onCancel: vi.fn(), onConfirm };
    const a = { id: "a", title: "A" };
    const b = { id: "b", title: "B" };
    setScopedShelfStore({ deletableSources } as unknown as ShelfStore);
    try {
      await dom.render(createElement(ShelfDeleteDialog, { ...props, books: [a] }));
      const checkbox = () => dom.container.querySelector<HTMLInputElement>('input[type="checkbox"]')!;
      const confirm = () => dom.click(dom.container.querySelector(".shelf-selection-delete")!);
      expect(checkbox().checked).toBe(false);
      await confirm();
      expect(onConfirm).toHaveBeenLastCalledWith(false);
      await dom.render(null);
      await dom.render(createElement(ShelfDeleteDialog, { ...props, books: [a, b] }));
      expect(deletableSources).toHaveBeenLastCalledWith(["a", "b"]);
      expect(checkbox().checked).toBe(false);
      expect(dom.container.textContent).toContain(translate("zh-CN", "shelfMain.delete.unavailableFiles"));
      checkbox().checked = true;
      await confirm();
      expect(onConfirm).toHaveBeenLastCalledWith(true);
      await dom.render(null);
      deletableSources.mockResolvedValueOnce([]);
      await dom.render(createElement(ShelfDeleteDialog, { ...props, books: [b] }));
      expect(checkbox()).toBeNull();
      await confirm();
      expect(onConfirm).toHaveBeenLastCalledWith(false);
    } finally {
      setScopedShelfStore(null);
      await dom.dispose();
    }
  });

  it.each([
    ["zh-CN", "同时删除本地书籍文件", "其他设备和云端副本不受影响"],
    ["en", "Also delete local book files", "Other devices and cloud copies are unaffected"],
    ["zh-TW", "同時刪除本機書籍檔案", "其他裝置和雲端副本不受影響"],
  ] as const)("explains local-only deletion in %s", (locale, label, scope) => {
    expect(translate(locale, "shelfMain.delete.files")).toBe(label);
    expect(translate(locale, "shelfMain.delete.hint")).toContain(scope);
    expect(translate(locale, "shelfMain.delete.skippedFiles", { files: "b.epub" })).toContain("b.epub");
  });
});
