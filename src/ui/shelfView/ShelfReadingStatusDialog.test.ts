import { createElement } from "react";
import { expect, it, vi } from "vitest";
import { createReactDomHarness } from "../../test/reactDomHarness";
import type { ShelfEntry } from "../shelf";
import { ShelfReadingStatusDialog } from "./ShelfReadingStatusDialog";

function entry(patch: Partial<ShelfEntry> = {}): ShelfEntry {
  return {
    id: "book", contentHash: "hash", title: "长正文", creator: "", fileName: "book.epub",
    fileSize: 1, coverMime: "", addedAtMs: 1, lastReadAtMs: 2, spineIndex: 4, page: 1,
    progressPct: 30, anchorIndex: null, anchorRatio: null, isNew: false,
    ...patch,
  };
}

it("offers all five statuses and applies the picked one to every selected book", async () => {
  const dom = createReactDomHarness();
  const onUpdate = vi.fn(async () => {});
  const onClose = vi.fn();
  try {
    await dom.render(createElement(ShelfReadingStatusDialog, { entries: [entry()], onUpdate, onClose }));
    const options = [...dom.container.querySelectorAll(".shelf-status-list button")];
    expect(options.map((button) => button.textContent)).toEqual(["自动", "正在读", "未读（重头开始）", "已读完", "搁置"]);
    // A single book shows its current manual status; this one is on automatic.
    expect(options.map((button) => button.getAttribute("aria-pressed"))).toEqual(["true", "false", "false", "false", "false"]);
    expect(dom.container.querySelector(".save-file-muted")?.textContent).toContain("书签");
    await dom.click(options[2]);
    expect(onUpdate).toHaveBeenCalledWith(["hash"], "unread");
    expect(onClose).toHaveBeenCalled();

    onUpdate.mockClear();
    await dom.render(createElement(ShelfReadingStatusDialog, {
      entries: [entry({ readingStatus: "shelved" }), entry({ id: "two", contentHash: "h2", title: "第二本" })],
      onUpdate, onClose,
    }));
    const multiple = [...dom.container.querySelectorAll(".shelf-status-list button")];
    // A mixed selection presses nothing and applies one status to every selected book.
    expect(multiple.every((button) => button.getAttribute("aria-pressed") === "false")).toBe(true);
    await dom.click(multiple[4]);
    expect(onUpdate).toHaveBeenCalledWith(["hash", "h2"], "shelved");
  } finally {
    await dom.dispose();
  }
});
