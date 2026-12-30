import { createElement } from "react";
import { describe, expect, it, onTestFinished, vi } from "vitest";
import { createReactDomHarness } from "../../test/reactDomHarness";
import { emptyOrganization } from "../../ui/libraryOrganization";
import type { ShelfEntry } from "../../ui/shelf";
import {
  formatShelfDragGhostTransform,
  sameShelfDropTarget,
  useShelfDragController,
  type ShelfDragControllerResult,
} from "./shelfDragController";

const book: ShelfEntry = {
  id: "book", contentHash: "a".repeat(64), title: "Book", creator: "", fileName: "book.epub", fileSize: 1,
  coverMime: "", addedAtMs: 1, lastReadAtMs: 2, spineIndex: 0, page: 1, progressPct: 0,
  anchorIndex: null, anchorRatio: null, isNew: false,
};

const otherBook: ShelfEntry = {
  ...book,
  id: "book-2",
  contentHash: "b".repeat(64),
  title: "Other Book",
  fileName: "other.epub",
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

  it("locks touchmove synchronously from direct touch startDrag at moved point, syncs ghost, and supports folder/book drop", async () => {
    vi.useFakeTimers();
    onTestFinished(() => { vi.useRealTimers(); });
    const dom = createReactDomHarness({ animationFrames: true });
    onTestFinished(dom.dispose);
    const win = dom.window;
    const scroller = win.document.createElement("div");
    dom.rect(scroller, { height: 600 });
    const target = scroller.appendChild(win.document.createElement("div"));
    dom.define(win.document, "elementFromPoint", { value: () => target });

    const onApplyOrganization = vi.fn(async () => {});
    const onRequestMergeCreate = vi.fn();
    const markDragEnded = vi.fn();
    let drag!: ShelfDragControllerResult;

    function Host() {
      drag = useShelfDragController({
        shelfViewRef: { current: scroller },
        organization: emptyOrganization(),
        currentFolderId: null,
        mergeBlocked: false,
        entriesRef: { current: [book, otherBook] },
        entriesByIdRef: { current: new Map([[book.id, book], [otherBook.id, otherBook]]) },
        touchDragPossible: true,
        markDragEnded,
        onApplyOrganization,
        onRequestMergeCreate,
      });
      return createElement("div", { ref: drag.ghostRef, className: "shelf-drag-ghost" });
    }

    await dom.render(createElement(Host));

    // Before drag starts: touchmove is never prevented (native scrolling untouched).
    const idleMove = new win.Event("touchmove", { bubbles: true, cancelable: true });
    await dom.dispatch(win, idleMove);
    expect(idleMove.defaultPrevented).toBe(false);

    // Calling handleDragStart synchronously locks touchmove on the ref BEFORE React commits.
    let syncMovePrevented = false;
    await dom.run(() => {
      drag.handleDragStart(book, { x: 124, y: 218, pointerId: 7 });
      const syncMove = new win.Event("touchmove", { bubbles: true, cancelable: true });
      win.dispatchEvent(syncMove);
      syncMovePrevented = syncMove.defaultPrevented;
    });
    expect(syncMovePrevented).toBe(true);
    expect(drag.ghostRef.current?.style.transform).toBe(formatShelfDragGhostTransform(124, 218));

    // Dropping onto another book requests merge-create folder and unlocks touchmove.
    target.dataset.shelfTarget = "book";
    target.dataset.bookId = otherBook.id;
    await dom.dispatch(win, Object.assign(new win.Event("pointermove"), { pointerId: 7, clientX: 200, clientY: 220 }));
    expect(drag.dropTarget).toEqual({ type: "book", id: otherBook.id });
    await dom.dispatch(win, Object.assign(new win.Event("pointerup"), { pointerId: 7, clientX: 200, clientY: 220 }));
    expect(onRequestMergeCreate).toHaveBeenCalledExactlyOnceWith([book.id, otherBook.id], null);
    expect(drag.draggedEntry).toBeNull();

    const afterDropMove = new win.Event("touchmove", { bubbles: true, cancelable: true });
    await dom.dispatch(win, afterDropMove);
    expect(afterDropMove.defaultPrevented).toBe(false);

    // Starting another direct drag and dropping onto a folder applies moveBooks; cancel also unlocks touchmove.
    await dom.run(() => {
      drag.handleDragStart(book, { x: 90, y: 150, pointerId: 8 });
    });
    target.dataset.shelfTarget = "folder";
    target.dataset.folderId = "folder-target";
    delete target.dataset.bookId;
    await dom.dispatch(win, Object.assign(new win.Event("pointermove"), { pointerId: 8, clientX: 160, clientY: 160 }));
    expect(drag.dropTarget).toEqual({ type: "folder", id: "folder-target" });
    await dom.dispatch(win, Object.assign(new win.Event("pointerup"), { pointerId: 8, clientX: 160, clientY: 160 }));
    expect(onApplyOrganization).toHaveBeenCalledExactlyOnceWith({
      type: "moveBooks",
      folderId: "folder-target",
      contentHashes: [book.contentHash],
    });
  });
});
