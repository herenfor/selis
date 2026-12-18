import { createElement } from "react";
import { describe, expect, it, onTestFinished, vi } from "vitest";
import { createReactDomHarness } from "../../test/reactDomHarness";
import { emptyOrganization } from "../../ui/libraryOrganization";
import type { ShelfEntry } from "../../ui/shelf";
import { sameShelfDropTarget, useShelfDragController, type ShelfDragControllerResult } from "./shelfDragController";

const book: ShelfEntry = {
  id: "book", contentHash: "a".repeat(64), title: "Book", creator: "", fileName: "book.epub", fileSize: 1,
  coverMime: "", addedAtMs: 1, lastReadAtMs: 2, spineIndex: 0, page: 1, progressPct: 0,
  anchorIndex: null, anchorRatio: null, isNew: false,
};

async function startDrag(fromModal = false) {
  vi.useFakeTimers();
  onTestFinished(() => { vi.useRealTimers(); });
  const dom = createReactDomHarness({ animationFrames: true });
  onTestFinished(dom.dispose);
  const win = dom.window;
  const scroller = win.document.createElement("div");
  dom.rect(scroller, { height: 600 });
  const strip = scroller.appendChild(win.document.createElement("div"));
  strip.className = "shelf-drag-folder-strip";
  dom.metrics(strip, { offsetTop: 8, offsetHeight: 64 });
  const target = strip.appendChild(win.document.createElement("div"));
  target.dataset.shelfTarget = "root";
  dom.define(win.document, "elementFromPoint", { value: () => target });

  const options = {
    shelfViewRef: { current: scroller },
    organization: emptyOrganization(),
    currentFolderId: fromModal ? null : "source",
    mergeBlocked: false,
    folderModalRef: { current: win.document.createElement("div") },
    folderModalClosingRef: { current: false },
    activeFolderModalRef: { current: fromModal ? { folderId: "source" } : null },
    entriesRef: { current: [book] },
    entriesByIdRef: { current: new Map([[book.id, book]]) },
    touchDragPossible: true,
    onCloseFolderModal: vi.fn(), markDragEnded: vi.fn(),
    onApplyOrganization: vi.fn(async () => {}), onRequestMergeCreate: vi.fn(),
  };
  let drag: ShelfDragControllerResult;
  function Host() {
    drag = useShelfDragController(options);
    return null;
  }
  await dom.render(createElement(Host));
  await dom.run(() => {
    const start = fromModal ? drag.handleFolderBookDragStart : drag.handleDragStart;
    start(book, { x: 100, y: 200, pointerId: 1 });
  });
  const pointer = (type: string, y = 50) => dom.dispatch(win, Object.assign(new win.Event(type), {
    pointerId: 1, clientX: 100, clientY: y,
  }));
  const removeBook = () => {
    options.entriesRef.current = [];
    options.entriesByIdRef.current.clear();
    return dom.render(createElement(Host));
  };
  return { dom, win, pointer, target, scroller, removeBook, options, current: () => drag };
}

describe("shelf drag controller", () => {
  it("distinguishes a root target from a miss and a folder", () => {
    expect(sameShelfDropTarget({ type: "root" }, { type: "root" })).toBe(true);
    expect(sameShelfDropTarget({ type: "root" }, null)).toBe(false);
    expect(sameShelfDropTarget({ type: "root" }, { type: "folder", id: "root" })).toBe(false);
  });

  it.each([false, true])("never highlights or moves back onto the source folder (modal: %s)", async (modal) => {
    const t = await startDrag(modal);
    t.target.dataset.shelfTarget = "folder";
    t.target.dataset.folderId = "source";
    await t.pointer("pointermove");
    if (modal) expect(t.options.onCloseFolderModal).toHaveBeenCalledOnce();
    expect(t.current().dropTarget).toBeNull();
    await t.pointer("pointerup");
    expect(t.options.onApplyOrganization).not.toHaveBeenCalled();
  });

  it.each(["pointercancel", "blur", "hidden", "removal"])("ignores a late release after %s", async (reason) => {
    const t = await startDrag();
    await t.pointer("pointermove");
    expect(t.current().dropTarget).toEqual({ type: "root" });
    if (reason === "removal") await t.removeBook();
    else if (reason === "hidden") {
      t.dom.define(t.win.document, "visibilityState", { value: "hidden" });
      await t.dom.dispatch(t.win.document, new t.win.Event("visibilitychange"));
    } else await t.pointer(reason);
    expect(t.current().draggedEntry).toBeNull();
    expect(t.current().dropTarget).toBeNull();
    await t.pointer("pointerup");
    expect(t.options.markDragEnded).toHaveBeenCalledOnce();
    expect(t.options.onApplyOrganization).not.toHaveBeenCalled();
  });

  it.each([false, true])("only treats empty space as root after leaving a modal (modal: %s)", async (modal) => {
    const t = await startDrag(modal);
    await t.pointer("pointermove");
    delete t.target.dataset.shelfTarget;
    await t.pointer("pointerup");
    if (modal) {
      expect(t.options.onApplyOrganization).toHaveBeenCalledExactlyOnceWith({
        type: "moveBooks", folderId: null, contentHashes: [book.contentHash],
      });
    } else expect(t.options.onApplyOrganization).not.toHaveBeenCalled();
  });

  it("pauses edge scrolling over the whole strip and resumes just below it", async () => {
    const t = await startDrag();
    t.scroller.scrollTop = 200;
    await t.pointer("pointermove", 71);
    await t.dom.run(() => { vi.advanceTimersByTime(64); });
    expect(t.scroller.scrollTop).toBe(200);
    await t.pointer("pointermove", 80);
    await t.dom.run(() => { vi.advanceTimersByTime(32); });
    expect(t.scroller.scrollTop).toBeLessThan(200);
  });
});
