import { createElement } from "react";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { setHapticsDriverForTest, type HapticStyle } from "../platform/haptics";
import { createReactDomHarness } from "../test/reactDomHarness";
import { emptyOrganization, type LibraryOrganization, type OrganizationCommand } from "./libraryOrganization";
import type { ShelfEntry } from "./shelf";
import { groupShelfActions, shelfBookActions, shelfMenuPresentation } from "./shelfActions";
import {
  SHELF_PRESS_CLICK_TAIL_MS,
  SHELF_TOUCH_HOLD_MS,
  ShelfGestureTail,
  ShelfPressGesture,
  shelfLongPressKind,
  type ShelfLongPressMode,
  type ShelfPressPhase,
  type ShelfPressPoint,
} from "./shelfPress";
import { ShelfView, type ShelfViewProps } from "./ShelfView";
import { dismissTopLayer } from "./useDismissLayer";

function fakeClock() {
  let now = 0;
  let seq = 0;
  const timers = new Map<number, { at: number; fn: () => void }>();
  return {
    clock: {
      setTimeout: (fn: () => void, ms: number) => { timers.set(++seq, { at: now + ms, fn }); return seq; },
      clearTimeout: (id: unknown) => { timers.delete(id as number); },
      now: () => now,
    },
    advance(ms: number) {
      const end = now + ms;
      for (;;) {
        const next = [...timers.entries()].filter(([, t]) => t.at <= end).sort((a, b) => a[1].at - b[1].at)[0];
        if (!next) break;
        timers.delete(next[0]);
        now = next[1].at;
        next[1].fn();
      }
      now = end;
    },
  };
}

function gesture(kind: ShelfLongPressMode | null = "select") {
  const time = fakeClock();
  const phases: Array<ShelfPressPhase | null> = [];
  const fired: Array<{ kind: string; point: ShelfPressPoint }> = [];
  const armed: ShelfPressPoint[] = [];
  const press = new ShelfPressGesture({
    longPressKind: () => kind,
    onArm: (point) => armed.push(point),
    onLongPress: (k, point) => fired.push({ kind: k, point }),
    setPhase: (phase) => phases.push(phase),
  }, time.clock);
  const down = (pointerId = 1, x = 10, y = 10) =>
    press.down({ pointerId, pointerType: "touch", button: 0, isPrimary: true, clientX: x, clientY: y });
  return {
    press,
    time,
    phases,
    armed,
    firedEvents: fired,
    get fired() { return fired.map((entry) => entry.kind); },
    down,
  };
}

describe("shelf press recognizer", () => {
  it("a quick tap acts through its click without feedback flashing", () => {
    const g = gesture();
    g.down();
    g.time.advance(40);
    g.press.up({ pointerId: 1 });
    expect(g.phases.filter(Boolean)).toEqual([]);
    expect(g.press.takeClick()).toBe(false);
  });

  it("long press shows press then charge, fires once, and swallows only its own click", () => {
    const g = gesture();
    g.down();
    g.time.advance(60);
    expect(g.phases).toEqual(["pressed"]);
    g.time.advance(140);
    expect(g.phases.at(-1)).toBe("charging");
    g.time.advance(300);
    expect(g.fired).toEqual(["select"]);
    expect(g.phases.at(-1)).toBeNull();
    g.time.advance(2000);
    expect(g.fired).toEqual(["select"]);
    g.press.up({ pointerId: 1 });
    expect(g.press.takeClick()).toBe(true);
    // The trailing click is gone; nothing else is blocked.
    expect(g.press.takeClick()).toBe(false);
  });

  it("a fired long press without a trailing click never blocks the next independent tap", () => {
    const g = gesture();
    g.down();
    g.time.advance(500);
    g.press.up({ pointerId: 1 });
    g.time.advance(100);
    g.down();
    g.press.up({ pointerId: 1 });
    expect(g.press.takeClick()).toBe(false);
  });

  it("movement, scroll and pointercancel withdraw the press and its click; a new tap works at once", () => {
    const g = gesture();
    g.down();
    g.time.advance(80);
    g.press.move({ pointerId: 1, clientX: 10, clientY: 30 });
    g.time.advance(600);
    expect(g.fired).toEqual([]);
    expect(g.phases.at(-1)).toBeNull();
    g.press.up({ pointerId: 1 });
    expect(g.press.takeClick()).toBe(true);

    g.down();
    g.press.withdraw(); // page scrolled under the finger
    g.time.advance(600);
    g.press.pointerCancel({ pointerId: 1 });
    expect(g.fired).toEqual([]);
    expect(g.press.takeClick()).toBe(true);

    g.down();
    g.press.up({ pointerId: 1 });
    expect(g.press.takeClick()).toBe(false);
  });

  it("a press that began on a control inside the card never opens the card", () => {
    const g = gesture();
    g.press.foreign({ pointerId: 1, pointerType: "mouse", button: 0, isPrimary: true, clientX: 10, clientY: 10 });
    g.time.advance(600);
    g.press.up({ pointerId: 1 });
    expect(g.fired).toEqual([]);
    expect(g.phases).toEqual([]);
    expect(g.press.takeClick()).toBe(true);
  });

  it("the click ending an acted long press reaches no book, even one that moved under the finger", () => {
    let now = 0;
    const tail = new ShelfGestureTail(() => now);
    tail.arm();
    // Still pressed: whatever element the release hits, its click is the gesture's own.
    tail.pointerUp();
    now += 100;
    expect(tail.takeClick(1)).toBe(true);
    expect(tail.takeClick(1)).toBe(false);
    // Keyboard activation is never part of a pointer gesture.
    tail.arm();
    tail.pointerUp();
    expect(tail.takeClick(0)).toBe(false);
    // A new press clears the tail at once: an independent tap acts.
    tail.pointerDown();
    expect(tail.takeClick(1)).toBe(false);
    // A click long after release belongs to nothing.
    tail.arm();
    tail.pointerUp();
    now += 5000;
    expect(tail.takeClick(1)).toBe(false);
    // When selection fires on pointerup (released: true), tail is bounded immediately.
    tail.arm({ released: true });
    now += 100;
    expect(tail.takeClick(1)).toBe(true);
    expect(tail.takeClick(1)).toBe(false);
    // If no synthetic click arrives after released arm, the tail expires after SHELF_PRESS_CLICK_TAIL_MS.
    tail.arm({ released: true });
    now += SHELF_PRESS_CLICK_TAIL_MS + 1;
    expect(tail.takeClick(1)).toBe(false);
    // A fresh pointerdown clears a released-armed tail immediately.
    tail.arm({ released: true });
    tail.pointerDown();
    expect(tail.takeClick(1)).toBe(false);
  });

  it("a second finger cancels the press", () => {
    const g = gesture();
    g.down();
    g.press.down({ pointerId: 2, pointerType: "touch", button: 0, isPrimary: false, clientX: 50, clientY: 50 });
    g.time.advance(600);
    expect(g.fired).toEqual([]);
  });

  it("unified touch hold lifts at 350ms and resolves to drag when moved > 8px", () => {
    const g = gesture("selectOrDrag");
    g.down(1, 20, 30);
    g.time.advance(60);
    expect(g.phases).toEqual(["pressed"]);
    g.time.advance(140);
    expect(g.phases.at(-1)).toBe("charging");
    g.time.advance(SHELF_TOUCH_HOLD_MS - 200);
    expect(g.phases.at(-1)).toBe("lifted");
    expect(g.press.armed).toBe(true);
    expect(g.press.active).toBe(true);
    expect(g.armed).toEqual([{ x: 20, y: 30, pointerId: 1 }]);
    expect(g.fired).toEqual([]);

    // Small drift within slop keeps it lifted without dragging.
    g.press.move({ pointerId: 1, clientX: 26, clientY: 34 });
    expect(g.press.armed).toBe(true);
    expect(g.fired).toEqual([]);

    // Moving > 8px immediately starts drag at the moved finger coordinates.
    g.press.move({ pointerId: 1, clientX: 35, clientY: 42 });
    expect(g.press.armed).toBe(false);
    expect(g.phases.at(-1)).toBeNull();
    expect(g.firedEvents).toEqual([{ kind: "drag", point: { x: 35, y: 42, pointerId: 1 } }]);

    // Subsequent release does NOT fire select, and swallows only the trailing click.
    g.press.up({ pointerId: 1 });
    expect(g.fired).toEqual(["drag"]);
    expect(g.press.takeClick()).toBe(true);
    expect(g.press.takeClick()).toBe(false);
  });

  it("unified touch hold lifts at 350ms and resolves to select when released in place (<= 8px)", () => {
    const g = gesture("selectOrDrag");
    g.down(1, 20, 30);
    g.time.advance(SHELF_TOUCH_HOLD_MS);
    expect(g.phases.at(-1)).toBe("lifted");
    expect(g.press.armed).toBe(true);

    // Slight finger drift within slop still selects on release.
    g.press.move({ pointerId: 1, clientX: 24, clientY: 33 });
    g.press.up({ pointerId: 1 });
    expect(g.phases.at(-1)).toBeNull();
    expect(g.press.armed).toBe(false);
    expect(g.firedEvents).toEqual([{ kind: "select", point: { x: 20, y: 30, pointerId: 1, released: true } }]);

    // Trailing click is swallowed once; next independent tap acts immediately.
    expect(g.press.takeClick()).toBe(true);
    expect(g.press.takeClick()).toBe(false);
    g.down(2, 20, 30);
    g.press.up({ pointerId: 2 });
    expect(g.press.takeClick()).toBe(false);
  });

  it("unified touch swipe > 8px before 350ms withdraws cleanly without lifting or firing", () => {
    const g = gesture("selectOrDrag");
    g.down(1, 20, 30);
    g.time.advance(200);
    expect(g.phases.at(-1)).toBe("charging");
    g.press.move({ pointerId: 1, clientX: 20, clientY: 42 });
    g.time.advance(500);
    expect(g.armed).toEqual([]);
    expect(g.fired).toEqual([]);
    expect(g.phases.at(-1)).toBeNull();
    g.press.up({ pointerId: 1 });
    expect(g.fired).toEqual([]);
  });

  it("second finger, pointercancel, or withdraw while lifted aborts without selecting or dragging", () => {
    // Second finger while lifted
    const g1 = gesture("selectOrDrag");
    g1.down(1, 20, 30);
    g1.time.advance(SHELF_TOUCH_HOLD_MS);
    expect(g1.press.armed).toBe(true);
    g1.press.down({ pointerId: 2, pointerType: "touch", button: 0, isPrimary: false, clientX: 60, clientY: 60 });
    expect(g1.press.armed).toBe(false);
    expect(g1.phases.at(-1)).toBeNull();
    g1.press.move({ pointerId: 1, clientX: 80, clientY: 80 });
    g1.press.up({ pointerId: 1 });
    expect(g1.fired).toEqual([]);

    // pointercancel while lifted
    const g2 = gesture("selectOrDrag");
    g2.down(1, 20, 30);
    g2.time.advance(SHELF_TOUCH_HOLD_MS);
    g2.press.pointerCancel({ pointerId: 1 });
    expect(g2.press.armed).toBe(false);
    expect(g2.phases.at(-1)).toBeNull();
    g2.press.up({ pointerId: 1 });
    expect(g2.fired).toEqual([]);

    // external withdraw (blur / hidden) while lifted
    const g3 = gesture("selectOrDrag");
    g3.down(1, 20, 30);
    g3.time.advance(SHELF_TOUCH_HOLD_MS);
    g3.press.withdraw();
    expect(g3.press.armed).toBe(false);
    expect(g3.phases.at(-1)).toBeNull();
    g3.press.move({ pointerId: 1, clientX: 80, clientY: 80 });
    g3.press.up({ pointerId: 1 });
    expect(g3.fired).toEqual([]);
  });

  it("long press means unified selectOrDrag on touch book, drag in selection, drag-out in folders, menu on touch folders", () => {
    const can = { select: true, drag: true, menu: true };
    expect(shelfLongPressKind("book", "touch", false, can)).toBe("selectOrDrag");
    expect(shelfLongPressKind("book", "touch", false, { select: true, drag: false })).toBe("select");
    expect(shelfLongPressKind("book", "touch", false, { select: false, drag: true })).toBe("drag");
    expect(shelfLongPressKind("book", "touch", false, { select: false, drag: false })).toBeNull();
    expect(shelfLongPressKind("book", "touch", true, can)).toBe("drag");
    expect(shelfLongPressKind("book", "mouse", false, can)).toBe("drag");
    expect(shelfLongPressKind("book", "mouse", true, can)).toBeNull();
    expect(shelfLongPressKind("folderModalBook", "touch", false, can)).toBe("drag");
    expect(shelfLongPressKind("row", "touch", false, can)).toBe("select");
    expect(shelfLongPressKind("row", "mouse", false, can)).toBeNull();
    expect(shelfLongPressKind("folder", "touch", false, can)).toBe("menu");
    expect(shelfLongPressKind("folder", "touch", true, can)).toBeNull();
  });
});

describe("shelf action descriptors", () => {
  it("list only existing actions, keep danger last and follow busy/import conditions", () => {
    const base = {
      favorite: false, inFolder: true, busy: false, deleteDisabled: false,
      canSelect: true, canFavorite: true, canMove: true, canRemoveFromFolder: true,
    };
    const ids = (ctx: typeof base) => groupShelfActions(shelfBookActions(ctx)).map((g) => `${g.group}:${g.actions.map((a) => a.id).join(",")}`);
    expect(ids(base)).toEqual(["read:open", "organize:favorite,move,removeFromFolder,select", "danger:delete"]);
    expect(ids({ ...base, inFolder: false, canSelect: false, favorite: true })).toEqual(["read:open", "organize:unfavorite,move", "danger:delete"]);
    expect(ids({ ...base, canFavorite: false, canMove: false, canRemoveFromFolder: false, canSelect: false })).toEqual(["read:open", "danger:delete"]);
    const busy = shelfBookActions({ ...base, busy: true });
    expect(busy.filter((a) => a.disabled).map((a) => a.id)).toEqual(["favorite", "move", "removeFromFolder", "delete"]);
    expect(shelfBookActions({ ...base, deleteDisabled: true }).find((a) => a.id === "delete")?.disabled).toBe(true);
    expect(ids({ ...base, canExport: true } as typeof base)).toEqual(["read:open", "organize:favorite,move,removeFromFolder,exportBook,select", "danger:delete"]);
    expect(shelfBookActions({ ...base, canExport: true, exportDisabled: true }).find((a) => a.id === "exportBook")?.disabled).toBe(true);
    // ER-0151: upload sits right after export and waits while another upload runs.
    expect(ids({ ...base, canExport: true, cloudUpload: { disabled: false } } as typeof base)[1]).toBe("organize:favorite,move,removeFromFolder,exportBook,uploadToCloud,select");
    expect(shelfBookActions({ ...base, cloudUpload: { disabled: true } }).find((a) => a.id === "uploadToCloud")?.disabled).toBe(true);
    // ER-0045: the shelf move sits after the folder actions and waits for busy work and an available file.
    expect(ids({ ...base, shelfMove: { direction: "toPrivate", disabled: false } } as typeof base)[1]).toBe("organize:favorite,move,removeFromFolder,moveToPrivate,select");
    const shelfMove = (direction: "toPrivate" | "toLibrary", disabled: boolean, busy = false) =>
      shelfBookActions({ ...base, busy, shelfMove: { direction, disabled } }).find((a) => a.id === (direction === "toPrivate" ? "moveToPrivate" : "moveToLibrary"));
    expect(shelfMove("toLibrary", false)).toMatchObject({ label: "shelf.card.moveToLibrary", disabled: false });
    expect(shelfMove("toPrivate", true)?.disabled).toBe(true);
    expect(shelfMove("toPrivate", false, true)?.disabled).toBe(true);
    // Issue 46: the manual reading status sits with the other organize actions and waits for busy work.
    const readingStatus = (busy: boolean) =>
      shelfBookActions({ ...base, busy, canChangeReadingStatus: true }).find((a) => a.id === "readingStatus");
    expect(readingStatus(false)).toMatchObject({ group: "organize", label: "shelfMain.readingStatus.manage", disabled: false });
    expect(readingStatus(true)?.disabled).toBe(true);
    expect(ids({ ...base, canChangeReadingStatus: true } as typeof base)[1]).toBe("organize:favorite,move,readingStatus,removeFromFolder,select");
    const reviewAction = (hasReview: boolean, busy = false) =>
      shelfBookActions({ ...base, busy, canReview: true, hasReview }).find((a) => a.id === "rateReview");
    expect(reviewAction(false)).toMatchObject({ group: "organize", label: "bookReview.action.rate", disabled: false });
    expect(reviewAction(true)).toMatchObject({ group: "organize", label: "bookReview.action.edit", disabled: false });
    expect(reviewAction(true, true)?.disabled).toBe(true);
    // A11: where tabs show, “open in a new tab” follows “open”; an open book switches, a full strip refuses.
    const tab = (open: boolean, full: boolean) => shelfBookActions({ ...base, tabs: { open, full } }).find((a) => a.id === "openInNewTab");
    expect(ids({ ...base, tabs: { open: false, full: false } } as typeof base)[0]).toBe("read:open,openInNewTab");
    expect(tab(false, false)).toMatchObject({ label: "shelf.card.openInNewTab", disabled: false });
    expect(tab(false, true)).toMatchObject({ label: "shelf.card.openInNewTab.full", disabled: true });
    expect(tab(true, true)).toMatchObject({ label: "shelf.card.switchToTab", disabled: false });
    expect(shelfMenuPresentation("touch", false)).toBe("sheet");
    expect(shelfMenuPresentation("mouse", true)).toBe("popover");
    expect(shelfMenuPresentation("", true)).toBe("sheet");
    expect(shelfMenuPresentation("", false)).toBe("popover");
  });
});

const DEVICE = "00000000-0000-4000-8000-00000000000b";
const FOLDER = "11111111-1111-4111-8111-11111111111b";

function book(id: string, title: string): ShelfEntry {
  return {
    id, title, creator: "作者", fileName: `${title}.epub`, fileSize: 1024, coverMime: "image/jpeg",
    addedAtMs: 1, lastReadAtMs: 0, spineIndex: 0, page: 0, progressPct: 0,
    anchorIndex: null, anchorRatio: null, contentHash: id.repeat(8), isNew: false,
  };
}

function folderOrganization(ids: string[]): LibraryOrganization {
  return {
    ...emptyOrganization(),
    folders: { [FOLDER]: { name: { value: "资料", stamp: { counter: 1, deviceId: DEVICE } } } },
    books: Object.fromEntries(ids.map((id, i) => [id.repeat(8), {
      folderId: { value: FOLDER, stamp: { counter: 10 + i, deviceId: DEVICE } },
    }])),
  };
}

function pointer(win: Window, type: string, init: Record<string, unknown>): Event {
  const Ctor = (win as unknown as { Event: typeof Event }).Event;
  const event = new Ctor(type, { bubbles: true, cancelable: true });
  for (const [key, value] of Object.entries({ button: 0, isPrimary: true, pointerId: 1, pointerType: "touch", clientX: 50, clientY: 50, ...init })) {
    Object.defineProperty(event, key, { value });
  }
  return event;
}

function touchMove(win: Window): Event {
  const Ctor = (win as unknown as { Event: typeof Event }).Event;
  return new Ctor("touchmove", { bubbles: true, cancelable: true });
}

function syntheticClick(win: Window, detail = 1): Event {
  const Ctor = (win as unknown as { Event: typeof Event }).Event;
  const event = new Ctor("click", { bubbles: true, cancelable: true });
  Object.defineProperty(event, "detail", { value: detail });
  return event;
}

describe("shelf menu and gesture lifecycle", () => {
  beforeEach(() => vi.useFakeTimers());
  afterEach(() => {
    setHapticsDriverForTest(null);
    vi.useRealTimers();
  });

  async function mount(overrides: Partial<ShelfViewProps> = {}) {
    const dom = createReactDomHarness();
    const entries = [book("b1", "第一本"), book("b2", "第二本")];
    const props: ShelfViewProps = {
      entries,
      organization: emptyOrganization(),
      busy: false,
      theme: "light",
      onThemeChange: () => {},
      onOpen: vi.fn(),
      onImport: () => {},
      onImportArchive: () => {},
      onExportArchive: () => {},
      onDelete: () => {},
      onDeleteMany: () => {},
      onApplyOrganization: async () => {},
      ...overrides,
    };
    await dom.render(createElement(ShelfView, props));
    const doc = dom.container.ownerDocument;
    return {
      dom,
      props,
      doc,
      win: doc.defaultView as unknown as Window,
      card: (id: string) => dom.container.querySelector(`[data-book-id="${id}"]`) as HTMLElement,
      menu: () => doc.querySelector(".shelf-action-popover, .shelf-action-sheet"),
      async openMenu(id: string) {
        await dom.click(dom.container.querySelector(`[data-book-id="${id}"] .shelf-card-more-btn`)!);
      },
      rerender: (next: Partial<ShelfViewProps>) => dom.render(createElement(ShelfView, { ...props, ...next })),
    };
  }

  it("exports the whole folder from its menu and dialog without including other books", async () => {
    const onExportBooks = vi.fn();
    const entries = [book("b1", "第一本"), book("b2", "第二本"), book("b3", "夹外书籍")];
    const shelf = await mount({ entries, organization: folderOrganization(["b1", "b2"]), onExportBooks });
    try {
      const folder = () => shelf.dom.container.querySelector(`[data-folder-id="${FOLDER}"]`)!;
      await shelf.dom.click(folder().querySelector(".shelf-card-more-btn")!);
      const exportAction = () => [...shelf.menu()!.querySelectorAll<HTMLButtonElement>("button")]
        .find((button) => button.textContent === "导出书籍")!;
      expect(exportAction().disabled).toBe(false);
      await shelf.rerender({ saveFileActive: true });
      expect(exportAction().disabled).toBe(true);
      await shelf.rerender({ lanTransferActive: true });
      expect(exportAction().disabled).toBe(true);
      await shelf.rerender({ busy: true });
      expect(exportAction().disabled).toBe(true);
      await shelf.rerender({});
      await shelf.dom.click(exportAction());
      expect(onExportBooks).toHaveBeenCalledTimes(1);
      expect(onExportBooks.mock.calls[0][0].map((entry: ShelfEntry) => entry.id).sort()).toEqual(["b1", "b2"]);

      await shelf.dom.run(() => { vi.advanceTimersByTime(1000); });
      await shelf.dom.click(folder());
      await shelf.dom.click(shelf.dom.container.querySelector(".shelf-folder-path-more")!);
      const pageExport = () => [...shelf.doc.querySelectorAll<HTMLButtonElement>(".shelf-folder-active-menu button")]
        .find((button) => button.textContent === "导出书籍")!;
      await shelf.dom.click(pageExport());
      expect(onExportBooks).toHaveBeenCalledTimes(2);
      expect(onExportBooks.mock.calls[1][0].map((entry: ShelfEntry) => entry.id).sort()).toEqual(["b1", "b2"]);

      // The folder disappeared after export (sync/dissolve): the page self-heals to
      // the root and no action is fired against the old folder object.
      await shelf.rerender({ organization: folderOrganization([]) });
      expect(onExportBooks).toHaveBeenCalledTimes(2);
    } finally {
      await shelf.dom.dispose();
    }
  });

  it("a menu reopened while the old one closes is not unmounted by the old timer", async () => {
    const shelf = await mount();
    try {
      await shelf.openMenu("b1");
      await shelf.dom.run(() => { expect(dismissTopLayer()).toBe(true); });
      expect(shelf.menu()?.className).toContain("is-closing");
      await shelf.dom.run(() => { vi.advanceTimersByTime(100); });
      await shelf.openMenu("b2");
      await shelf.dom.run(() => { vi.advanceTimersByTime(1000); });
      expect(shelf.menu()?.getAttribute("aria-label")).toContain("第二本");
      expect(shelf.menu()?.className).not.toContain("is-closing");
    } finally {
      await shelf.dom.dispose();
    }
  });

  it("closes at once when its book leaves the shelf, without acting on the old object", async () => {
    const shelf = await mount();
    try {
      await shelf.openMenu("b1");
      expect(shelf.menu()).not.toBeNull();
      await shelf.rerender({ entries: [book("b2", "第二本")] });
      expect(shelf.menu()).toBeNull();
    } finally {
      await shelf.dom.dispose();
    }
  });

  it("a late failure from an old menu never lands on the menu now open", async () => {
    let reject: (error: Error) => void = () => {};
    const commands: OrganizationCommand[] = [];
    const shelf = await mount({
      organization: folderOrganization(["b1", "b2"]),
      scope: { type: "folder", folderId: FOLDER },
      onApplyOrganization: (command) => {
        commands.push(command);
        return new Promise<void>((_, fail) => { reject = fail; });
      },
    });
    try {
      await shelf.openMenu("b1");
      const remove = () => [...shelf.doc.querySelectorAll(".shelf-action-item")]
        .find((item) => /从文件夹移除|正在移出/.test(item.textContent ?? "")) as HTMLElement | undefined;
      await shelf.dom.click(remove()!);
      expect(remove()?.textContent).toContain("正在移出");
      // In flight: the same menu does not submit it twice.
      await shelf.dom.click(remove()!);
      expect(commands).toHaveLength(1);
      await shelf.openMenu("b2");
      await shelf.dom.run(async () => { reject(new Error("index locked")); await Promise.resolve(); });
      await shelf.dom.run(() => { vi.advanceTimersByTime(1000); });
      expect(shelf.menu()?.getAttribute("aria-label")).toContain("第二本");
      expect(shelf.menu()?.querySelector("[role='alert']")).toBeNull();
      expect(remove()?.textContent).toContain("从文件夹移除");
    } finally {
      await shelf.dom.dispose();
    }
  });

  it("touch long press lifts at 350ms and release in place selects once, swallowing its trailing click", async () => {
    const haptics: HapticStyle[] = [];
    setHapticsDriverForTest({ isSupported: () => true, impact: (style) => haptics.push(style) });
    const shelf = await mount();
    try {
      const card = shelf.card("b1");
      await shelf.dom.dispatch(card, pointer(shelf.win, "pointerdown", { clientX: 50, clientY: 50 }));

      // Before 350ms: native touchmove scrolling is completely untouched.
      await shelf.dom.run(() => { vi.advanceTimersByTime(200); });
      expect(card.getAttribute("data-press")).toBe("charging");
      const beforeLiftMove = touchMove(shelf.win);
      await shelf.dom.dispatch(shelf.win, beforeLiftMove);
      expect(beforeLiftMove.defaultPrevented).toBe(false);

      // At 350ms: card lifts with haptic feedback and locks native touchmove scrolling.
      await shelf.dom.run(() => { vi.advanceTimersByTime(SHELF_TOUCH_HOLD_MS - 200); });
      expect(card.getAttribute("data-press")).toBe("lifted");
      expect(haptics).toEqual(["selection"]);
      expect(shelf.dom.container.querySelector(".shelf-view.selection-mode")).toBeNull();
      expect(shelf.dom.container.querySelector(".shelf-drag-ghost")).toBeNull();
      const armedMove = touchMove(shelf.win);
      await shelf.dom.dispatch(shelf.win, armedMove);
      expect(armedMove.defaultPrevented).toBe(true);

      // Release in place (<= 8px): enters selection mode with b1 selected, no duplicate haptic, unlocks touchmove.
      await shelf.dom.dispatch(card, pointer(shelf.win, "pointerup", { clientX: 53, clientY: 52 }));
      expect(card.hasAttribute("data-press")).toBe(false);
      expect(shelf.dom.container.querySelector(".shelf-view.selection-mode")).not.toBeNull();
      expect(shelf.card("b1").classList.contains("selected")).toBe(true);
      expect(haptics).toEqual(["selection"]);
      const afterReleaseMove = touchMove(shelf.win);
      await shelf.dom.dispatch(shelf.win, afterReleaseMove);
      expect(afterReleaseMove.defaultPrevented).toBe(false);

      // Trailing synthetic click (even if layout shift lands it anywhere on document) is swallowed once by ShelfGestureTail.
      // (Note: linkedom runs document capture listeners after target bubble, so dispatch on doc to verify capture suppression.)
      const tailClick = syntheticClick(shelf.win, 1);
      await shelf.dom.dispatch(shelf.doc, tailClick);
      expect(tailClick.defaultPrevented).toBe(true);
      const secondClick = syntheticClick(shelf.win, 1);
      await shelf.dom.dispatch(shelf.doc, secondClick);
      expect(secondClick.defaultPrevented).toBe(false);
      // Card's own trailing click also does not toggle b1 off.
      await shelf.dom.click(card);
      expect(shelf.card("b1").classList.contains("selected")).toBe(true);

      // Next independent tap selects b2 immediately.
      const other = shelf.card("b2");
      await shelf.dom.dispatch(other, pointer(shelf.win, "pointerdown", {}));
      await shelf.dom.dispatch(other, pointer(shelf.win, "pointerup", {}));
      await shelf.dom.dispatch(other, syntheticClick(shelf.win, 1));
      expect(shelf.card("b2").classList.contains("selected")).toBe(true);
      expect(shelf.props.onOpen).not.toHaveBeenCalled();
    } finally {
      await shelf.dom.dispose();
    }
  });

  it("touch release-to-select expires its gesture tail cleanly when no synthetic click arrives", async () => {
    const shelf = await mount();
    try {
      const card = shelf.card("b1");
      await shelf.dom.dispatch(card, pointer(shelf.win, "pointerdown", { clientX: 50, clientY: 50 }));
      await shelf.dom.run(() => { vi.advanceTimersByTime(SHELF_TOUCH_HOLD_MS); });
      await shelf.dom.dispatch(card, pointer(shelf.win, "pointerup", { clientX: 50, clientY: 50 }));
      expect(shelf.card("b1").classList.contains("selected")).toBe(true);

      // No trailing click arrives; after the tail window expires, a synthetic click is NOT swallowed.
      await shelf.dom.run(() => { vi.advanceTimersByTime(SHELF_PRESS_CLICK_TAIL_MS + 50); });
      const lateClick = syntheticClick(shelf.win, 1);
      await shelf.dom.dispatch(shelf.doc, lateClick);
      expect(lateClick.defaultPrevented).toBe(false);
      await shelf.dom.click(shelf.card("b2"));
      expect(shelf.card("b2").classList.contains("selected")).toBe(true);
    } finally {
      await shelf.dom.dispose();
    }
  });

  it("touch hold + move > 8px starts drag directly outside selection mode and drops onto folder or merges onto book", async () => {
    const haptics: HapticStyle[] = [];
    setHapticsDriverForTest({ isSupported: () => true, impact: (style) => haptics.push(style) });
    const apply = vi.fn(async () => {});
    const entries = [book("b1", "第一本"), book("b2", "第二本"), book("b3", "夹内书籍")];
    const shelf = await mount({
      entries,
      organization: folderOrganization(["b3"]),
      touchUi: true,
      onApplyOrganization: apply,
    });
    try {
      const card = shelf.card("b1");
      await shelf.dom.dispatch(card, pointer(shelf.win, "pointerdown", { clientX: 50, clientY: 50 }));
      await shelf.dom.run(() => { vi.advanceTimersByTime(SHELF_TOUCH_HOLD_MS); });
      expect(card.getAttribute("data-press")).toBe("lifted");
      expect(haptics).toEqual(["selection"]);

      // Move > 8px while lifted: transitions directly to drag (no selection mode), keeps touchmove locked with 0ms gap.
      await shelf.dom.dispatch(shelf.win, pointer(shelf.win, "pointermove", { clientX: 74, clientY: 66 }));
      expect(card.hasAttribute("data-press")).toBe(false);
      expect(shelf.dom.container.querySelector(".shelf-view.selection-mode")).toBeNull();
      const ghost = shelf.dom.container.querySelector<HTMLElement>(".shelf-drag-ghost");
      expect(ghost).not.toBeNull();
      expect(ghost?.style.transform).toContain("translate3d(74.0px, 66.0px, 0)");
      expect(haptics).toEqual(["selection"]);

      const dragTouchMove = touchMove(shelf.win);
      await shelf.dom.dispatch(shelf.win, dragTouchMove);
      expect(dragTouchMove.defaultPrevented).toBe(true);

      // Drop onto folder card moves the book directly without ever entering selection mode.
      const folderCard = shelf.dom.container.querySelector(`[data-folder-id="${FOLDER}"]`)!;
      shelf.dom.define(shelf.doc, "elementFromPoint", { value: () => folderCard });
      await shelf.dom.dispatch(shelf.win, pointer(shelf.win, "pointermove", { clientX: 140, clientY: 80 }));
      expect(folderCard.classList.contains("is-drop-target")).toBe(true);
      await shelf.dom.dispatch(shelf.win, pointer(shelf.win, "pointerup", { clientX: 140, clientY: 80 }));
      expect(apply).toHaveBeenCalledExactlyOnceWith({
        type: "moveBooks",
        folderId: FOLDER,
        contentHashes: [entries[0].contentHash],
      });
      expect(shelf.dom.container.querySelector(".shelf-drag-ghost")).toBeNull();
      expect(shelf.dom.container.querySelector(".shelf-view.selection-mode")).toBeNull();

      // Native touchmove scrolling is restored immediately after drop.
      const afterDropMove = touchMove(shelf.win);
      await shelf.dom.dispatch(shelf.win, afterDropMove);
      expect(afterDropMove.defaultPrevented).toBe(false);

      // Direct touch drag onto another book outside selection mode opens merge-create folder dialog.
      await shelf.dom.dispatch(shelf.card("b1"), pointer(shelf.win, "pointerdown", { pointerId: 2, clientX: 50, clientY: 50 }));
      await shelf.dom.run(() => { vi.advanceTimersByTime(SHELF_TOUCH_HOLD_MS); });
      await shelf.dom.dispatch(shelf.win, pointer(shelf.win, "pointermove", { pointerId: 2, clientX: 90, clientY: 50 }));
      expect(shelf.dom.container.querySelector(".shelf-drag-ghost")).not.toBeNull();
      const targetBook = shelf.card("b2");
      shelf.dom.define(shelf.doc, "elementFromPoint", { value: () => targetBook });
      await shelf.dom.dispatch(shelf.win, pointer(shelf.win, "pointermove", { pointerId: 2, clientX: 180, clientY: 50 }));
      expect(targetBook.classList.contains("drag-over-book")).toBe(true);
      await shelf.dom.dispatch(shelf.win, pointer(shelf.win, "pointerup", { pointerId: 2, clientX: 180, clientY: 50 }));
      expect(shelf.dom.container.querySelector(".shelf-confirm form")).not.toBeNull();
      expect(shelf.dom.container.querySelector(".shelf-view.selection-mode")).toBeNull();
    } finally {
      await shelf.dom.dispose();
    }
  });

  it("touch swipe > 8px before 350ms withdraws immediately and keeps native scrolling untouched", async () => {
    const haptics: HapticStyle[] = [];
    setHapticsDriverForTest({ isSupported: () => true, impact: (style) => haptics.push(style) });
    const shelf = await mount();
    try {
      const card = shelf.card("b1");
      await shelf.dom.dispatch(card, pointer(shelf.win, "pointerdown", { clientX: 50, clientY: 50 }));
      await shelf.dom.run(() => { vi.advanceTimersByTime(200); });
      expect(card.getAttribute("data-press")).toBe("charging");

      await shelf.dom.dispatch(card, pointer(shelf.win, "pointermove", { clientX: 50, clientY: 70 }));
      expect(card.hasAttribute("data-press")).toBe(false);
      await shelf.dom.run(() => { vi.advanceTimersByTime(500); });

      const scrollTouchMove = touchMove(shelf.win);
      await shelf.dom.dispatch(shelf.win, scrollTouchMove);
      expect(scrollTouchMove.defaultPrevented).toBe(false);
      expect(haptics).toEqual([]);
      expect(shelf.dom.container.querySelector(".shelf-view.selection-mode")).toBeNull();
      expect(shelf.dom.container.querySelector(".shelf-drag-ghost")).toBeNull();

      await shelf.dom.dispatch(card, pointer(shelf.win, "pointerup", { clientX: 50, clientY: 70 }));
      await shelf.dom.click(card);
      expect(shelf.props.onOpen).not.toHaveBeenCalled();
    } finally {
      await shelf.dom.dispose();
    }
  });

  it.each(["secondFinger", "pointercancel", "blur", "hidden"] as const)(
    "%s while lifted withdraws cleanly, unlocks touchmove, and prevents select or drag",
    async (reason) => {
      const shelf = await mount();
      try {
        const card = shelf.card("b1");
        await shelf.dom.dispatch(card, pointer(shelf.win, "pointerdown", { clientX: 50, clientY: 50 }));
        await shelf.dom.run(() => { vi.advanceTimersByTime(SHELF_TOUCH_HOLD_MS); });
        expect(card.getAttribute("data-press")).toBe("lifted");
        const armedMove = touchMove(shelf.win);
        await shelf.dom.dispatch(shelf.win, armedMove);
        expect(armedMove.defaultPrevented).toBe(true);

        if (reason === "secondFinger") {
          await shelf.dom.dispatch(shelf.win, pointer(shelf.win, "pointerdown", { pointerId: 2, isPrimary: false, clientX: 120, clientY: 120 }));
        } else if (reason === "pointercancel") {
          await shelf.dom.dispatch(shelf.win, pointer(shelf.win, "pointercancel", { pointerId: 1 }));
        } else if (reason === "blur") {
          const Ctor = (shelf.win as unknown as { Event: typeof Event }).Event;
          await shelf.dom.dispatch(shelf.win, new Ctor("blur"));
        } else {
          shelf.dom.define(shelf.doc, "visibilityState", { value: "hidden" });
          const Ctor = (shelf.win as unknown as { Event: typeof Event }).Event;
          await shelf.dom.dispatch(shelf.doc, new Ctor("visibilitychange"));
        }

        expect(card.hasAttribute("data-press")).toBe(false);
        const unlockedMove = touchMove(shelf.win);
        await shelf.dom.dispatch(shelf.win, unlockedMove);
        expect(unlockedMove.defaultPrevented).toBe(false);

        await shelf.dom.dispatch(shelf.win, pointer(shelf.win, "pointermove", { clientX: 90, clientY: 90 }));
        await shelf.dom.dispatch(shelf.win, pointer(shelf.win, "pointerup", { clientX: 90, clientY: 90 }));
        expect(shelf.dom.container.querySelector(".shelf-view.selection-mode")).toBeNull();
        expect(shelf.dom.container.querySelector(".shelf-drag-ghost")).toBeNull();

        // A fresh independent tap opens b1 normally.
        await shelf.dom.dispatch(card, pointer(shelf.win, "pointerdown", { pointerId: 3, clientX: 50, clientY: 50 }));
        await shelf.dom.dispatch(card, pointer(shelf.win, "pointerup", { pointerId: 3, clientX: 50, clientY: 50 }));
        await shelf.dom.click(card);
        expect(shelf.props.onOpen).toHaveBeenCalledWith("b1");
      } finally {
        await shelf.dom.dispose();
      }
    },
  );

  it("Back leaves a folder page one level up and keeps the root folder cards in place", async () => {
    const shelf = await mount({
      compact: true,
      organization: folderOrganization(["b1"]),
    });
    try {
      // The phone shelf shows its folder cards by default.
      await shelf.dom.click(shelf.dom.container.querySelector(".shelf-folder-card")!);
      expect(shelf.dom.container.querySelector(".shelf-folder-path-bar")).not.toBeNull();
      // The folder page lists its direct books in the same grid.
      expect(shelf.dom.container.querySelector("[data-book-id='b1']")).not.toBeNull();
      await shelf.dom.run(() => { expect(dismissTopLayer()).toBe(true); });
      expect(shelf.dom.container.querySelector(".shelf-folder-path-bar")).toBeNull();
      // Folders are the root shelf's normal state, not a layer: Back leaves them alone.
      expect(shelf.dom.container.querySelector(".shelf-folder-card")).not.toBeNull();
      await shelf.dom.run(() => { expect(dismissTopLayer()).toBe(false); });
      expect(shelf.dom.container.querySelector(".shelf-folder-card")).not.toBeNull();
    } finally {
      await shelf.dom.dispose();
    }
  });

  it("the phone folder page keeps its actions in the folder menu", async () => {
    const onExportBooks = vi.fn();
    const shelf = await mount({
      compact: true,
      organization: folderOrganization(["b1"]),
      onExportBooks,
    });
    try {
      await shelf.dom.click(shelf.dom.container.querySelector(".shelf-folder-card")!);
      const more = shelf.dom.container.querySelector<HTMLButtonElement>(".shelf-folder-path-more")!;
      await shelf.dom.click(more);
      const labels = [...shelf.dom.container.querySelectorAll<HTMLButtonElement>(".shelf-folder-active-menu button")]
        .map((button) => button.textContent);
      expect(labels).toEqual(expect.arrayContaining(["重命名", "导出书籍", "移动到…", "解散"]));
      expect(labels).not.toContain("打开文件夹");
      expect(more.getAttribute("aria-expanded")).toBe("true");
      // Back closes the menu first, then goes up one level.
      await shelf.dom.run(() => { expect(dismissTopLayer()).toBe(true); });
      await shelf.dom.run(() => { vi.advanceTimersByTime(1000); });
      expect(more.getAttribute("aria-expanded")).toBe("false");
      expect(shelf.dom.container.querySelector(".shelf-folder-path-bar")).not.toBeNull();
      await shelf.dom.run(() => { expect(dismissTopLayer()).toBe(true); });
      expect(shelf.dom.container.querySelector(".shelf-folder-path-bar")).toBeNull();
    } finally {
      await shelf.dom.dispose();
    }
  });

  it("scrolling during a press withdraws it: no selection, no open, no press state left", async () => {
    const shelf = await mount();
    try {
      const card = shelf.card("b1");
      await shelf.dom.dispatch(card, pointer(shelf.win, "pointerdown", {}));
      await shelf.dom.run(() => { vi.advanceTimersByTime(100); });
      expect(card.getAttribute("data-press")).toBe("pressed");
      const Ctor = (shelf.win as unknown as { Event: typeof Event }).Event;
      await shelf.dom.run(() => { shelf.win.dispatchEvent(new Ctor("scroll")); });
      await shelf.dom.run(() => { vi.advanceTimersByTime(600); });
      expect(card.hasAttribute("data-press")).toBe(false);
      await shelf.dom.dispatch(card, pointer(shelf.win, "pointercancel", {}));
      await shelf.dom.click(card);
      expect(shelf.dom.container.querySelector(".shelf-view.selection-mode")).toBeNull();
      expect(shelf.props.onOpen).not.toHaveBeenCalled();

      await shelf.dom.dispatch(card, pointer(shelf.win, "pointerdown", {}));
      await shelf.dom.dispatch(card, pointer(shelf.win, "pointerup", {}));
      await shelf.dom.click(card);
      expect(shelf.props.onOpen).toHaveBeenCalledWith("b1");
    } finally {
      await shelf.dom.dispose();
    }
  });
});
