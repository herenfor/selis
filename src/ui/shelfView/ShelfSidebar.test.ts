import { readFileSync } from "node:fs";
import { createElement, createRef } from "react";
import { describe, expect, it, vi } from "vitest";
import type { CustomShelf } from "../../features/shelf/customShelves";
import { SidebarMotionController } from "../../features/shelf/sidebarMotion";
import { createReactDomHarness } from "../../test/reactDomHarness";
import { emptyOrganization, type LibraryOrganization, type ShelfScope } from "../libraryOrganization";
import { ShelfView, type ShelfViewProps } from "../ShelfView";
import type { ShelfEntry } from "../shelf";
import { warmShelfFilterIndex } from "../shelf/entries";
import type { ShelfFolderNode } from "../shelfFolderTree";
import type { ShelfSwitchProps } from "./chrome";
import {
  SIDEBAR_CUSTOM_SHELVES_SECTION_KEY,
  SIDEBAR_GROUPS_EXPANDED_KEY,
  SIDEBAR_INDENT_STEP_PX,
  SIDEBAR_MAX_INDENT_DEPTH,
  ShelfSidebar,
  sidebarTreeIndentDepth,
  type CustomShelfSubfolderItem,
  type CustomShelfSubfoldersProps,
  type ShelfSidebarProps,
} from "./ShelfSidebar";
import type { CustomShelves, ShelfStatusTab } from "./types";
import { FOLDER_TREE_EXPANDED_KEY, useShelfDataProjection, type ShelfData } from "./useShelfDataProjection";
import { useShelfWarmup } from "./useShelfWarmup";

function createMemoryStorage(initial: Record<string, string> = {}): Storage {
  const store = new Map<string, string>(Object.entries(initial));
  return {
    get length() {
      return store.size;
    },
    clear() {
      store.clear();
    },
    getItem(key: string) {
      return store.has(key) ? store.get(key)! : null;
    },
    key(index: number) {
      return [...store.keys()][index] ?? null;
    },
    removeItem(key: string) {
      store.delete(key);
    },
    setItem(key: string, value: string) {
      store.set(key, String(value));
    },
  };
}

function fakeBook(id: string): ShelfEntry {
  return {
    id,
    title: `书 ${id}`,
    creator: "作者",
    fileName: `${id}.epub`,
    fileSize: 1,
    coverMime: "image/jpeg",
    addedAtMs: 1,
    lastReadAtMs: 0,
    spineIndex: 0,
    page: 0,
    progressPct: 0,
    anchorIndex: null,
    anchorRatio: null,
    contentHash: `hash-${id}`,
    isNew: false,
  };
}

const FOLDER_LN: ShelfFolderNode = { id: "f-ln", name: "轻小说", parentId: null, depth: 1 };
const FOLDER_JP: ShelfFolderNode = { id: "f-jp", name: "日本文学", parentId: null, depth: 1 };
const FOLDER_BURAI: ShelfFolderNode = { id: "f-burai", name: "无赖派合集", parentId: "f-jp", depth: 2 };

const CUSTOM_READING: CustomShelf = {
  id: "cs-1",
  name: "正在追更",
  kind: "smart",
  rule: { statuses: ["reading"] },
  createdAtMs: 10,
};
const CUSTOM_ANNUAL: CustomShelf = {
  id: "cs-2",
  name: "年度精选",
  kind: "manual",
  bookHashes: ["hash-1", "hash-2"],
  createdAtMs: 20,
};

function makeData(overrides: Partial<{
  scope: ShelfScope;
  currentFolder: ShelfFolderNode | undefined;
  canOrganize: boolean;
  folderTreeRows: ShelfData["folderTreeRows"];
  libraryFolderTreeRows: ShelfData["libraryFolderTreeRows"];
  setFolderTreeOpen: ShelfData["setFolderTreeOpen"];
  folderSubtreeBooksMap: ShelfData["folderSubtreeBooksMap"];
  libraryFolderSubtreeBooksMap: ShelfData["libraryFolderSubtreeBooksMap"];
  groupingActive: ShelfData["grouping"]["active"];
  groupingBack: () => void;
}> = {}): ShelfData {
  const folderSubtreeBooksMap = overrides.folderSubtreeBooksMap ?? new Map<string, ShelfEntry[]>([
    ["f-ln", [fakeBook("1"), fakeBook("2")]],
    ["f-jp", [fakeBook("3"), fakeBook("4"), fakeBook("5")]],
    ["f-burai", [fakeBook("5")]],
  ]);
  const folderTreeRows = overrides.folderTreeRows ?? [
    { node: FOLDER_LN, depth: 0, hasChildren: false, expanded: false },
    { node: FOLDER_JP, depth: 0, hasChildren: true, expanded: true },
    { node: FOLDER_BURAI, depth: 1, hasChildren: false, expanded: false },
  ];
  return {
    scope: overrides.scope ?? { type: "root" },
    currentFolder: overrides.currentFolder,
    canOrganize: overrides.canOrganize ?? true,
    folderTreeRows,
    libraryFolderTreeRows: overrides.libraryFolderTreeRows ?? folderTreeRows,
    setFolderTreeOpen: overrides.setFolderTreeOpen ?? vi.fn(),
    folderSubtreeBooksMap,
    libraryFolderSubtreeBooksMap: overrides.libraryFolderSubtreeBooksMap ?? folderSubtreeBooksMap,
    grouping: {
      active: overrides.groupingActive ?? null,
      back: overrides.groupingBack ?? vi.fn(),
    },
  } as unknown as ShelfData;
}

function makeCustom(overrides: Partial<CustomShelves> = {}): CustomShelves {
  return {
    customShelves: [CUSTOM_READING, CUSTOM_ANNUAL],
    activeCustomShelfId: null,
    activeCustomShelf: null,
    manualCustomShelves: [CUSTOM_ANNUAL],
    customShelfCounts: new Map([["cs-1", 12], ["cs-2", 19]]),
    customShelfBooks: null,
    customShelfDialog: null,
    setCustomShelfDialog: vi.fn(),
    enterCustomShelf: vi.fn(),
    leaveCustomShelf: vi.fn(),
    saveCustomShelf: vi.fn(),
    addBooksToCustomShelves: vi.fn(),
    removeBooksFromActiveCustomShelf: vi.fn(),
    removeCustomShelf: vi.fn(),
    importRestoredCustomShelves: vi.fn(),
    ...overrides,
  };
}

function makeSwitch(overrides: Partial<ShelfSwitchProps> = {}): ShelfSwitchProps {
  return {
    active: "library",
    spaces: ["private"],
    privateConfigured: true,
    onSelect: vi.fn(),
    onLock: vi.fn(),
    ...overrides,
  };
}

function makeProps(overrides: Partial<ShelfSidebarProps> = {}): ShelfSidebarProps {
  return {
    open: true,
    drawer: false,
    sidebarRef: createRef<HTMLElement>(),
    scrimRef: createRef<HTMLDivElement>(),
    onCloseDrawer: vi.fn(),
    data: makeData(),
    custom: makeCustom(),
    shelfSwitch: makeSwitch(),
    libraryCount: 128,
    isPrivateSpace: false,
    busy: false,
    dragging: false,
    dropTarget: null,
    setScope: vi.fn(),
    showDialog: vi.fn(),
    openSettings: vi.fn(),
    settingsAttention: false,
    ...overrides,
  };
}

describe("ShelfSidebar", () => {
  it("renders orthogonal library sections, folder tree, custom shelves, spaces and settings", async () => {
    const dom = createReactDomHarness();
    try {
      const props = makeProps({ settingsAttention: true });
      await dom.render(createElement(ShelfSidebar, props));

      const aside = dom.container.querySelector("aside.shelf-sidebar")!;
      expect(aside).not.toBeNull();
      expect(aside.className).toContain("is-docked");
      expect(aside.className).not.toContain("is-collapsed");
      expect(props.sidebarRef.current).toBe(aside);
      expect(dom.container.querySelector(".shelf-sidebar-scrim")).toBeNull();

      // Section 1: All books + folder tree + new folder
      const allRow = dom.container.querySelector<HTMLElement>('[data-sidebar-entry="all-books"]')!;
      const allBtn = allRow.querySelector<HTMLButtonElement>(".shelf-sidebar-all-btn")!;
      expect(allRow.textContent).toContain("全部藏书");
      expect(allRow.textContent).toContain("128");
      expect(allRow.className).toContain("is-active");
      expect(allRow.className).toContain("has-caret");
      expect(allBtn.getAttribute("aria-current")).toBe("page");
      expect(allRow.querySelector<HTMLButtonElement>(".shelf-sidebar-tree-caret")?.getAttribute("aria-expanded")).toBe("true");

      const folderRows = [...dom.container.querySelectorAll<HTMLElement>("[data-sidebar-folder-id]")];
      expect(folderRows.map(el => el.dataset.sidebarFolderId)).toEqual(["f-ln", "f-jp", "f-burai"]);
      expect(folderRows[0].textContent).toContain("轻小说");
      expect(folderRows[0].textContent).toContain("2");
      expect(folderRows[1].textContent).toContain("日本文学");
      expect(folderRows[1].textContent).toContain("3");
      expect(folderRows[2].style.paddingLeft).toBe("10px");
      expect(folderRows[2].dataset.depth).toBe("1");
      // Each folder tree row renders a restrained 14px FolderIcon
      expect(folderRows.every(row => row.querySelector(".shelf-sidebar-folder-icon svg") !== null)).toBe(true);

      // Unique shared sliding active indicator bar lives inside .shelf-sidebar-scroll
      const activeBars = dom.container.querySelectorAll(".shelf-sidebar-scroll > .shelf-sidebar-active-bar");
      expect(activeBars).toHaveLength(1);
      expect(activeBars[0].getAttribute("aria-hidden")).toBe("true");

      // Section 2: Custom shelves
      const customRows = [...dom.container.querySelectorAll<HTMLElement>("[data-sidebar-custom-shelf]")];
      expect(customRows.map(el => el.dataset.sidebarCustomShelf)).toEqual(["cs-1", "cs-2"]);
      expect(customRows[0].textContent).toContain("正在追更");
      expect(customRows[0].textContent).toContain("12");
      expect(customRows[1].textContent).toContain("年度精选");
      expect(customRows[1].textContent).toContain("19");

      // Section 3: Private shelf
      const spaceRow = dom.container.querySelector<HTMLElement>('[data-sidebar-space="private"]')!;
      expect(spaceRow.textContent).toContain("隐私书架");
      expect(spaceRow.querySelector(".shelf-sidebar-lock-btn")).toBeNull();

      // Footer: Settings + attention dot
      const settingsBtn = dom.container.querySelector<HTMLButtonElement>('[data-sidebar-action="settings"]')!;
      expect(settingsBtn.textContent).toContain("应用设置");
      expect(settingsBtn.getAttribute("aria-label")).toBe("设置");
      expect(settingsBtn.querySelector(".shelf-sidebar-attention-dot")).not.toBeNull();

      // Stagger animation markers are present and never nested inside each other.
      const items = [...dom.container.querySelectorAll("[data-sidebar-item]")];
      expect(items.length).toBeGreaterThanOrEqual(8);
      expect(items.every(item => item.parentElement?.closest("[data-sidebar-item]") === null)).toBe(true);

      // Orthogonal contract: no sort, grouping or reading-status filters inside the sidebar.
      expect(aside.textContent).not.toContain("正在读");
      expect(aside.textContent).not.toContain("已读完");
      expect(aside.textContent).not.toContain("按系列");
    } finally {
      await dom.dispose();
    }
  });

  it("navigates across all books, folders, custom shelves, private shelf and settings", async () => {
    const dom = createReactDomHarness();
    try {
      const groupingBack = vi.fn();
      const props = makeProps({
        data: makeData({
          scope: { type: "folder", folderId: "f-ln" },
          currentFolder: FOLDER_LN,
          groupingActive: { groupBy: "series", key: "s", name: "系列" },
          groupingBack,
        }),
      });
      await dom.render(createElement(ShelfSidebar, props));

      // Active folder is marked instead of All Books.
      expect(dom.container.querySelector('[data-sidebar-entry="all-books"]')!.className).not.toContain("is-active");
      expect(dom.container.querySelector('[data-sidebar-folder-id="f-ln"]')!.className).toContain("is-active");

      // Click All Books -> leaves custom shelf, clears active virtual group, sets root scope.
      await dom.click(dom.container.querySelector('[data-sidebar-entry="all-books"] .shelf-sidebar-all-btn')!);
      expect(props.custom.leaveCustomShelf).toHaveBeenCalledTimes(1);
      expect(groupingBack).toHaveBeenCalledTimes(1);
      expect(props.setScope).toHaveBeenCalledWith({ type: "root" });

      // Click a folder -> leaves custom shelf and enters folder scope.
      await dom.click(dom.container.querySelector('[data-sidebar-folder-id="f-burai"] .shelf-sidebar-tree-btn')!);
      expect(props.custom.leaveCustomShelf).toHaveBeenCalledTimes(2);
      expect(props.setScope).toHaveBeenCalledWith({ type: "folder", folderId: "f-burai" });

      // Click a custom shelf -> enters custom shelf.
      await dom.click(dom.container.querySelector('[data-sidebar-custom-shelf="cs-2"] .shelf-sidebar-custom-btn')!);
      expect(props.custom.enterCustomShelf).toHaveBeenCalledWith("cs-2");

      // Click custom shelf edit button -> opens edit dialog without entering shelf.
      await dom.click(dom.container.querySelector('[data-sidebar-custom-shelf="cs-1"] .shelf-sidebar-edit-btn')!);
      expect(props.custom.setCustomShelfDialog).toHaveBeenCalledWith({ mode: "edit", shelfId: "cs-1" });
      expect(props.custom.enterCustomShelf).toHaveBeenCalledTimes(1);

      // Click Private Space -> selects private space.
      await dom.click(dom.container.querySelector('[data-sidebar-space="private"] .shelf-sidebar-space-btn')!);
      expect(props.shelfSwitch!.onSelect).toHaveBeenCalledWith("private");

      // Click Settings -> opens settings.
      await dom.click(dom.container.querySelector('[data-sidebar-action="settings"]')!);
      expect(props.openSettings).toHaveBeenCalledTimes(1);
    } finally {
      await dom.dispose();
    }
  });

  it("toggles folder tree expansion and triggers create folder / create custom shelf dialogs", async () => {
    const dom = createReactDomHarness();
    try {
      const setFolderTreeOpen = vi.fn();
      const props = makeProps({
        data: makeData({ setFolderTreeOpen }),
      });
      await dom.render(createElement(ShelfSidebar, props));

      const caret = dom.container.querySelector<HTMLButtonElement>('[data-sidebar-folder-id="f-jp"] .shelf-sidebar-tree-caret')!;
      expect(caret.getAttribute("aria-expanded")).toBe("true");
      await dom.click(caret);
      expect(setFolderTreeOpen).toHaveBeenCalledWith("f-jp", false);
      expect(props.setScope).not.toHaveBeenCalled();

      await dom.click(dom.container.querySelector('[data-sidebar-action="new-folder"]')!);
      expect(props.showDialog).toHaveBeenCalledWith({ kind: "create", parentId: null, shelfId: null });

      await dom.click(dom.container.querySelector('[data-sidebar-action="new-shelf"]')!);
      expect(props.custom.setCustomShelfDialog).toHaveBeenCalledWith({ mode: "create" });
    } finally {
      await dom.dispose();
    }
  });

  it("hides new-folder and custom shelves in private space, shows quick lock, and switches back to library on All Books", async () => {
    const dom = createReactDomHarness();
    try {
      const props = makeProps({
        isPrivateSpace: true,
        shelfSwitch: makeSwitch({ active: "private" }),
      });
      await dom.render(createElement(ShelfSidebar, props));

      expect(dom.container.querySelector('[data-sidebar-action="new-folder"]')).toBeNull();
      expect(dom.container.querySelector('[data-sidebar-action="new-shelf"]')).toBeNull();
      expect(dom.container.querySelector('[data-sidebar-custom-shelf]')).toBeNull();

      const privateRow = dom.container.querySelector('[data-sidebar-space="private"]')!;
      expect(privateRow.className).toContain("is-active");
      const lockBtn = privateRow.querySelector<HTMLButtonElement>(".shelf-sidebar-lock-btn")!;
      expect(lockBtn).not.toBeNull();
      expect(lockBtn.textContent).toBe("锁定");
      await dom.click(lockBtn);
      expect(props.shelfSwitch!.onLock).toHaveBeenCalledTimes(1);

      await dom.click(dom.container.querySelector('[data-sidebar-entry="all-books"] .shelf-sidebar-all-btn')!);
      expect(props.shelfSwitch!.onSelect).toHaveBeenCalledWith("library");
      expect(props.setScope).toHaveBeenCalledWith({ type: "root" });
    } finally {
      await dom.dispose();
    }
  });

  it("hides new-folder when canOrganize is false and shows empty create-shelf action when no custom shelves exist", async () => {
    const dom = createReactDomHarness();
    try {
      const props = makeProps({
        data: makeData({ canOrganize: false }),
        custom: makeCustom({ customShelves: [] }),
        shelfSwitch: undefined,
      });
      await dom.render(createElement(ShelfSidebar, props));

      expect(dom.container.querySelector('[data-sidebar-action="new-folder"]')).toBeNull();
      expect(dom.container.querySelector('[data-sidebar-space]')).toBeNull();

      const emptyNewShelf = dom.container.querySelector<HTMLButtonElement>('[data-sidebar-action="new-shelf-empty"]')!;
      expect(emptyNewShelf.textContent).toContain("新建书架");
      await dom.click(emptyNewShelf);
      expect(props.custom.setCustomShelfDialog).toHaveBeenCalledWith({ mode: "create" });
    } finally {
      await dom.dispose();
    }
  });

  it("exposes drag drop-target attributes and highlights only while dragging", async () => {
    const dom = createReactDomHarness();
    try {
      const base = makeProps({ dragging: false, dropTarget: null });
      await dom.render(createElement(ShelfSidebar, base));

      // Keep data-folder-id / data-shelf-target absent outside drags so card queries never collide.
      expect(dom.container.querySelector("[data-shelf-target]")).toBeNull();
      expect(dom.container.querySelector("[data-folder-id]")).toBeNull();

      // Dragging over root highlights All Books.
      await dom.render(createElement(ShelfSidebar, makeProps({
        dragging: true,
        dropTarget: { type: "root" },
      })));
      const allBtn = dom.container.querySelector<HTMLElement>('[data-sidebar-entry="all-books"]')!;
      expect(allBtn.getAttribute("data-shelf-target")).toBe("root");
      expect(allBtn.className).toContain("is-drop-target");

      const folderLn = dom.container.querySelector<HTMLElement>('[data-sidebar-folder-id="f-ln"]')!;
      expect(folderLn.getAttribute("data-shelf-target")).toBe("folder");
      expect(folderLn.getAttribute("data-folder-id")).toBe("f-ln");
      expect(folderLn.className).not.toContain("is-drop-target");

      // Dragging over a folder highlights that folder row only.
      await dom.render(createElement(ShelfSidebar, makeProps({
        dragging: true,
        dropTarget: { type: "folder", id: "f-jp" },
      })));
      expect(dom.container.querySelector('[data-sidebar-entry="all-books"]')!.className).not.toContain("is-drop-target");
      expect(dom.container.querySelector('[data-sidebar-folder-id="f-jp"]')!.className).toContain("is-drop-target");
    } finally {
      await dom.dispose();
    }
  });

  it("handles drawer scrim click, Escape dismissal, and keeps caret toggles open", async () => {
    const dom = createReactDomHarness();
    try {
      const onCloseDrawer = vi.fn();
      const setFolderTreeOpen = vi.fn();
      const props = makeProps({
        drawer: true,
        open: true,
        onCloseDrawer,
        data: makeData({ setFolderTreeOpen }),
      });
      await dom.render(createElement(ShelfSidebar, props));

      const aside = dom.container.querySelector("aside.shelf-sidebar")!;
      const scrim = dom.container.querySelector<HTMLDivElement>(".shelf-sidebar-scrim")!;
      expect(aside.className).toContain("is-drawer");
      expect(scrim.className).toContain("is-open");
      expect(props.scrimRef.current).toBe(scrim);

      // Toggling a folder caret keeps the drawer open.
      await dom.click(dom.container.querySelector('[data-sidebar-folder-id="f-jp"] .shelf-sidebar-tree-caret')!);
      expect(setFolderTreeOpen).toHaveBeenCalledWith("f-jp", false);
      expect(onCloseDrawer).not.toHaveBeenCalled();

      // Clicking the scrim closes the drawer.
      await dom.click(scrim);
      expect(onCloseDrawer).toHaveBeenCalledTimes(1);

      // Pressing Escape dismisses the open drawer panel layer.
      await dom.key(dom.window, "Escape");
      expect(onCloseDrawer).toHaveBeenCalledTimes(2);

      // Selecting a folder in drawer mode also closes the drawer.
      await dom.click(dom.container.querySelector('[data-sidebar-folder-id="f-ln"] .shelf-sidebar-tree-btn')!);
      expect(props.setScope).toHaveBeenCalledWith({ type: "folder", folderId: "f-ln" });
      expect(onCloseDrawer).toHaveBeenCalledTimes(3);

      // Collapsed docked state applies .is-collapsed and hides via aria-hidden.
      await dom.render(createElement(ShelfSidebar, makeProps({ drawer: false, open: false })));
      const collapsed = dom.container.querySelector("aside.shelf-sidebar")!;
      expect(collapsed.className).toContain("is-collapsed");
      expect(collapsed.getAttribute("aria-hidden")).toBe("true");
    } finally {
      await dom.dispose();
    }
  });

  it("applies transient data-pressed feedback on pointerdown and clears on pointerup, pointercancel, and pointerleave", async () => {
    const dom = createReactDomHarness();
    try {
      const props = makeProps();
      await dom.render(createElement(ShelfSidebar, props));

      const dispatchPointer = async (target: EventTarget, type: string, extra: Record<string, unknown> = {}) => {
        const ev = Object.assign(new dom.window.Event(type, { bubbles: type !== "pointerleave", cancelable: true }), {
          pointerType: "touch",
          isPrimary: true,
          button: 0,
          ...extra,
        });
        await dom.dispatch(target, ev);
      };

      // All books row: pointerdown on primary button -> pressed, pointerup -> cleared; caret must NOT press-highlight row
      const allRow = dom.container.querySelector<HTMLElement>('[data-sidebar-entry="all-books"]')!;
      const allBtn = allRow.querySelector<HTMLElement>(".shelf-sidebar-all-btn")!;
      await dispatchPointer(allBtn, "pointerdown");
      expect(allRow.dataset.pressed).toBe("true");
      await dispatchPointer(allBtn, "pointerup");
      expect(allRow.dataset.pressed).toBeUndefined();

      const allCaret = allRow.querySelector<HTMLElement>(".shelf-sidebar-tree-caret")!;
      await dispatchPointer(allCaret, "pointerdown");
      expect(allRow.dataset.pressed).toBeUndefined();

      // Folder row button presses the whole folder row; pointercancel clears it
      const folderRow = dom.container.querySelector<HTMLElement>('[data-sidebar-folder-id="f-jp"]')!;
      const folderBtn = folderRow.querySelector<HTMLElement>(".shelf-sidebar-tree-btn")!;
      await dispatchPointer(folderBtn, "pointerdown");
      expect(folderRow.dataset.pressed).toBe("true");
      await dispatchPointer(folderBtn, "pointercancel");
      expect(folderRow.dataset.pressed).toBeUndefined();

      // Folder caret must NOT press-highlight the whole folder row
      const caret = folderRow.querySelector<HTMLElement>(".shelf-sidebar-tree-caret")!;
      await dispatchPointer(caret, "pointerdown");
      expect(folderRow.dataset.pressed).toBeUndefined();

      // Custom shelf row: pointerleave clears pressed
      const customRow = dom.container.querySelector<HTMLElement>('[data-sidebar-custom-shelf="cs-1"]')!;
      const customBtn = customRow.querySelector<HTMLElement>(".shelf-sidebar-custom-btn")!;
      await dispatchPointer(customBtn, "pointerdown");
      expect(customRow.dataset.pressed).toBe("true");
      await dispatchPointer(customRow, "pointerleave");
      expect(customRow.dataset.pressed).toBeUndefined();

      // Settings button gets transient press feedback too
      const settingsBtn = dom.container.querySelector<HTMLElement>('[data-sidebar-action="settings"]')!;
      await dispatchPointer(settingsBtn, "pointerdown");
      expect(settingsBtn.dataset.pressed).toBe("true");
      await dispatchPointer(dom.window, "pointerup");
      expect(settingsBtn.dataset.pressed).toBeUndefined();

      // Busy disables press state
      await dom.render(createElement(ShelfSidebar, makeProps({ busy: true })));
      await dispatchPointer(allBtn, "pointerdown");
      expect(allRow.dataset.pressed).toBeUndefined();
    } finally {
      await dom.dispose();
    }
  });

  it("slides the shared active indicator bar via WAAPI when switching active items", async () => {
    const dom = createReactDomHarness();
    try {
      const animCalls: Array<{ frames: Keyframe[]; options?: KeyframeAnimationOptions }> = [];
      dom.rect(dom.window.HTMLElement.prototype, (el) => {
        if (el.classList.contains("shelf-sidebar-scroll")) return { left: 0, top: 0, width: 184, height: 600 };
        if (el.getAttribute("data-sidebar-entry") === "all-books") return { left: 8, top: 36, width: 168, height: 30 };
        if (el.getAttribute("data-sidebar-folder-id") === "f-ln") return { left: 8, top: 76, width: 168, height: 30 };
        if (el.getAttribute("data-sidebar-custom-shelf") === "cs-2") return { left: 8, top: 220, width: 168, height: 30 };
        return { left: 0, top: 0, width: 0, height: 0 };
      });
      dom.define(dom.window.HTMLElement.prototype, "animate", {
        writable: true,
        value(frames: Keyframe[], options?: KeyframeAnimationOptions) {
          animCalls.push({ frames, options });
          return {
            finished: Promise.resolve(),
            timeline: { currentTime: 100 },
            startTime: 100,
            cancel() {},
          };
        },
      });

      await dom.render(createElement(ShelfSidebar, makeProps()));
      const bar = dom.container.querySelector<HTMLElement>(".shelf-sidebar-active-bar")!;
      // First render jumps immediately without animating
      expect(animCalls).toHaveLength(0);
      expect(bar.style.opacity).toBe("1");
      expect(bar.style.transform).toBe("translate3d(0px, 41.00px, 0px) scaleY(20.000)");

      // Switch to folder f-ln -> slides smoothly down
      await dom.render(createElement(ShelfSidebar, makeProps({
        data: makeData({ scope: { type: "folder", folderId: "f-ln" }, currentFolder: FOLDER_LN }),
      })));
      expect(animCalls).toHaveLength(1);
      expect(animCalls[0].options?.duration).toBe(240);
      expect(bar.style.transform).toBe("translate3d(0px, 81.00px, 0px) scaleY(20.000)");

      // Switch to custom shelf cs-2 -> slides smoothly down to cs-2
      await dom.render(createElement(ShelfSidebar, makeProps({
        custom: makeCustom({ activeCustomShelfId: "cs-2" }),
      })));
      expect(animCalls).toHaveLength(2);
      expect(bar.style.transform).toBe("translate3d(0px, 225.00px, 0px) scaleY(20.000)");
    } finally {
      await dom.dispose();
    }
  });

  it("supports the reserved optional customShelfSubfolders prop cleanly", async () => {
    const dom = createReactDomHarness();
    try {
      const onSelectSubfolder = vi.fn();
      const onToggleSubfolder = vi.fn();
      const customShelfSubfolders: CustomShelfSubfoldersProps = {
        rowsByShelfId: new Map([
          ["cs-2", [
            { id: "sub-1", name: "2026 必读", depth: 0, count: 5, hasChildren: true, expanded: false },
          ]],
        ]),
        activeSubfolderId: "sub-1",
        onSelectSubfolder,
        onToggleSubfolder,
      };
      await dom.render(createElement(ShelfSidebar, makeProps({
        custom: makeCustom({ activeCustomShelfId: "cs-2" }),
        customShelfSubfolders,
      })));

      const parentRow = dom.container.querySelector<HTMLElement>('[data-sidebar-custom-shelf="cs-2"]')!;
      const subRow = dom.container.querySelector<HTMLElement>('[data-sidebar-custom-subfolder="sub-1"]')!;
      expect(parentRow.className).not.toContain("is-active");
      expect(subRow.className).toContain("is-active");
      expect(subRow.dataset.sidebarActive).toBe("true");
      expect(subRow.querySelector(".shelf-sidebar-folder-icon svg")).not.toBeNull();

      await dom.click(subRow.querySelector(".shelf-sidebar-tree-caret")!);
      expect(onToggleSubfolder).toHaveBeenCalledWith("cs-2", "sub-1", true);

      await dom.click(subRow.querySelector(".shelf-sidebar-tree-btn")!);
      expect(onSelectSubfolder).toHaveBeenCalledWith("cs-2", "sub-1");
    } finally {
      await dom.dispose();
    }
  });

  it("collapses and expands All Books folder subtree with localStorage persistence and active-indicator fallback", async () => {
    const dom = createReactDomHarness();
    const storage = createMemoryStorage();
    vi.stubGlobal("localStorage", storage);
    try {
      // No folders -> no caret on All Books row
      await dom.render(createElement(ShelfSidebar, makeProps({
        data: makeData({ folderTreeRows: [] }),
      })));
      const emptyAllRow = dom.container.querySelector<HTMLElement>('[data-sidebar-entry="all-books"]')!;
      expect(emptyAllRow.querySelector(".shelf-sidebar-tree-caret")).toBeNull();
      expect(emptyAllRow.className).not.toContain("has-caret");

      // With folders in drawer mode, active folder inside All Books
      const animCalls: Array<{ frames: Keyframe[]; options?: KeyframeAnimationOptions }> = [];
      dom.rect(dom.window.HTMLElement.prototype, (el) => {
        if (el.classList.contains("shelf-sidebar-scroll")) return { left: 0, top: 0, width: 184, height: 600 };
        if (el.getAttribute("data-sidebar-entry") === "all-books") return { left: 8, top: 36, width: 168, height: 30 };
        if (el.getAttribute("data-sidebar-folder-id") === "f-ln") return { left: 8, top: 76, width: 168, height: 30 };
        return { left: 0, top: 0, width: 0, height: 0 };
      });
      dom.define(dom.window.HTMLElement.prototype, "animate", {
        writable: true,
        value(frames: Keyframe[], options?: KeyframeAnimationOptions) {
          animCalls.push({ frames, options });
          return {
            finished: Promise.resolve(),
            timeline: { currentTime: 100 },
            startTime: 100,
            cancel() {},
          };
        },
      });

      const onCloseDrawer = vi.fn();
      const setScope = vi.fn();
      const props = makeProps({
        drawer: true,
        open: true,
        onCloseDrawer,
        setScope,
        data: makeData({
          scope: { type: "folder", folderId: "f-ln" },
          currentFolder: FOLDER_LN,
        }),
      });
      await dom.render(createElement(ShelfSidebar, props));

      const allRow = dom.container.querySelector<HTMLElement>('[data-sidebar-entry="all-books"]')!;
      const caret = allRow.querySelector<HTMLButtonElement>(".shelf-sidebar-tree-caret")!;
      expect(caret.getAttribute("aria-expanded")).toBe("true");
      expect(caret.getAttribute("aria-label")).toBe("收起 全部藏书");
      expect(dom.container.querySelectorAll("[data-sidebar-folder-id]")).toHaveLength(3);
      expect(allRow.getAttribute("data-sidebar-active")).toBeNull();
      expect(dom.container.querySelector<HTMLElement>('[data-sidebar-folder-id="f-ln"]')!.getAttribute("data-sidebar-active")).toBe("true");

      // Click caret -> collapses tree, persists, keeps + 新建文件夹 visible, does NOT navigate or close drawer
      animCalls.length = 0;
      await dom.click(caret);
      expect(setScope).not.toHaveBeenCalled();
      expect(onCloseDrawer).not.toHaveBeenCalled();
      expect(dom.container.querySelector(".shelf-sidebar-tree")).toBeNull();
      expect(dom.container.querySelector('[data-sidebar-action="new-folder"]')).not.toBeNull();
      expect(caret.getAttribute("aria-expanded")).toBe("false");
      expect(caret.getAttribute("aria-label")).toBe("展开 全部藏书");
      expect(JSON.parse(storage.getItem(SIDEBAR_GROUPS_EXPANDED_KEY) ?? "{}")).toEqual({ "all-books": false });

      // Active indicator smoothly anchors to All Books with .has-active-child
      expect(allRow.getAttribute("data-sidebar-active")).toBe("true");
      expect(allRow.className).toContain("has-active-child");
      expect(allRow.className).not.toContain("is-active");
      expect(allRow.querySelector(".shelf-sidebar-all-btn")?.getAttribute("aria-current")).toBeNull();
      expect(animCalls).toHaveLength(1);
      const bar = dom.container.querySelector<HTMLElement>(".shelf-sidebar-active-bar")!;
      expect(bar.style.opacity).toBe("1");
      expect(bar.style.transform).toBe("translate3d(0px, 41.00px, 0px) scaleY(20.000)");

      // Remounting reads persisted collapsed state from localStorage
      await dom.render(createElement("div"));
      await dom.render(createElement(ShelfSidebar, props));
      expect(dom.container.querySelector(".shelf-sidebar-tree")).toBeNull();
      const remountedAllRow = dom.container.querySelector<HTMLElement>('[data-sidebar-entry="all-books"]')!;
      expect(remountedAllRow.getAttribute("data-sidebar-active")).toBe("true");
      expect(remountedAllRow.className).toContain("has-active-child");

      // Expand again -> restores tree and moves active indicator back to f-ln
      const remountedCaret = remountedAllRow.querySelector<HTMLButtonElement>(".shelf-sidebar-tree-caret")!;
      await dom.click(remountedCaret);
      expect(remountedCaret.getAttribute("aria-expanded")).toBe("true");
      expect(dom.container.querySelectorAll("[data-sidebar-folder-id]")).toHaveLength(3);
      expect(remountedAllRow.getAttribute("data-sidebar-active")).toBeNull();
      expect(remountedAllRow.className).not.toContain("has-active-child");
      expect(dom.container.querySelector<HTMLElement>('[data-sidebar-folder-id="f-ln"]')!.getAttribute("data-sidebar-active")).toBe("true");
      expect(JSON.parse(storage.getItem(SIDEBAR_GROUPS_EXPANDED_KEY) ?? "{}")).toEqual({ "all-books": true });

      // Collapsing All Books while a custom shelf below it is active immediately syncs the bar to the shelf's shifted Y
      let cs2Top = 220;
      dom.rect(dom.window.HTMLElement.prototype, (el) => {
        if (el.classList.contains("shelf-sidebar-scroll")) return { left: 0, top: 0, width: 184, height: 600 };
        if (el.getAttribute("data-sidebar-entry") === "all-books") return { left: 8, top: 36, width: 168, height: 30 };
        if (el.getAttribute("data-sidebar-custom-shelf") === "cs-2") return { left: 8, top: cs2Top, width: 168, height: 30 };
        return { left: 0, top: 0, width: 0, height: 0 };
      });
      await dom.render(createElement(ShelfSidebar, makeProps({
        custom: makeCustom({ activeCustomShelfId: "cs-2" }),
      })));
      const remountedBar = dom.container.querySelector<HTMLElement>(".shelf-sidebar-active-bar")!;
      expect(remountedBar.style.transform).toBe("translate3d(0px, 225.00px, 0px) scaleY(20.000)");
      cs2Top = 120;
      animCalls.length = 0;
      await dom.click(dom.container.querySelector('[data-sidebar-entry="all-books"] .shelf-sidebar-tree-caret')!);
      expect(animCalls).toHaveLength(0);
      expect(remountedBar.style.transform).toBe("translate3d(0px, 125.00px, 0px) scaleY(20.000)");
    } finally {
      await dom.dispose();
    }
  });

  it("collapses and expands custom shelf subfolder trees with persistence and active-indicator fallback", async () => {
    const dom = createReactDomHarness();
    const storage = createMemoryStorage();
    vi.stubGlobal("localStorage", storage);
    try {
      const onCloseDrawer = vi.fn();
      const custom = makeCustom({ activeCustomShelfId: "cs-2" });
      const customShelfSubfolders: CustomShelfSubfoldersProps = {
        rowsByShelfId: new Map([
          ["cs-2", [
            { id: "sub-1", name: "2026 必读", depth: 0, count: 5, hasChildren: true, expanded: true },
            { id: "sub-2", name: "推理精选", depth: 1, count: 2, hasChildren: false, expanded: false },
          ]],
        ]),
        activeSubfolderId: "sub-2",
        onSelectSubfolder: vi.fn(),
        onToggleSubfolder: vi.fn(),
        onCreateSubfolder: vi.fn(),
      };
      const props = makeProps({
        drawer: true,
        open: true,
        onCloseDrawer,
        custom,
        customShelfSubfolders,
      });
      await dom.render(createElement(ShelfSidebar, props));

      // cs-1 has no subfolders -> no caret; cs-2 has subfolders -> caret expanded
      const cs1Row = dom.container.querySelector<HTMLElement>('[data-sidebar-custom-shelf="cs-1"]')!;
      expect(cs1Row.querySelector(".shelf-sidebar-tree-caret")).toBeNull();

      const cs2Row = dom.container.querySelector<HTMLElement>('[data-sidebar-custom-shelf="cs-2"]')!;
      const cs2Caret = cs2Row.querySelector<HTMLButtonElement>(".shelf-sidebar-tree-caret")!;
      expect(cs2Caret.getAttribute("aria-expanded")).toBe("true");
      expect(cs2Caret.getAttribute("aria-label")).toBe("收起 年度精选");
      expect(dom.container.querySelectorAll("[data-sidebar-custom-subfolder]")).toHaveLength(2);
      expect(cs2Row.getAttribute("data-sidebar-active")).toBeNull();
      expect(dom.container.querySelector<HTMLElement>('[data-sidebar-custom-subfolder="sub-2"]')!.getAttribute("data-sidebar-active")).toBe("true");

      // Pointerdown on custom shelf caret does NOT press-highlight the custom shelf row
      await dom.dispatch(cs2Caret, Object.assign(new dom.window.Event("pointerdown", { bubbles: true }), {
        pointerType: "touch",
        isPrimary: true,
        button: 0,
      }));
      expect(cs2Row.dataset.pressed).toBeUndefined();

      // Clicking caret collapses custom subfolders without entering shelf or closing drawer
      await dom.click(cs2Caret);
      expect(custom.enterCustomShelf).not.toHaveBeenCalled();
      expect(onCloseDrawer).not.toHaveBeenCalled();
      expect(dom.container.querySelector(".shelf-sidebar-custom-subfolders")).toBeNull();
      expect(cs2Caret.getAttribute("aria-expanded")).toBe("false");
      expect(cs2Caret.getAttribute("aria-label")).toBe("展开 年度精选");
      expect(JSON.parse(storage.getItem(SIDEBAR_GROUPS_EXPANDED_KEY) ?? "{}")).toEqual({ "custom:cs-2": false });

      // Active indicator falls back cleanly to parent custom shelf row with .has-active-child
      expect(cs2Row.getAttribute("data-sidebar-active")).toBe("true");
      expect(cs2Row.className).toContain("has-active-child");
      expect(cs2Row.className).not.toContain("is-active");
      expect(cs2Row.querySelector(".shelf-sidebar-custom-btn")?.getAttribute("aria-current")).toBeNull();

      // Remounting preserves collapsed custom shelf state
      await dom.render(createElement("div"));
      await dom.render(createElement(ShelfSidebar, props));
      expect(dom.container.querySelector(".shelf-sidebar-custom-subfolders")).toBeNull();
      expect(dom.container.querySelector<HTMLElement>('[data-sidebar-custom-shelf="cs-2"]')!.getAttribute("data-sidebar-active")).toBe("true");

      // Expanding restores custom subfolders and active indicator on sub-2
      await dom.click(dom.container.querySelector<HTMLButtonElement>('[data-sidebar-custom-shelf="cs-2"] .shelf-sidebar-tree-caret')!);
      expect(dom.container.querySelectorAll("[data-sidebar-custom-subfolder]")).toHaveLength(2);
      expect(dom.container.querySelector<HTMLElement>('[data-sidebar-custom-shelf="cs-2"]')!.getAttribute("data-sidebar-active")).toBeNull();
      expect(dom.container.querySelector<HTMLElement>('[data-sidebar-custom-subfolder="sub-2"]')!.getAttribute("data-sidebar-active")).toBe("true");
    } finally {
      await dom.dispose();
    }
  });

  it("handles 200 folders, 5-level deep ultra-long CJK/ASCII names, deep-scroll indicator positioning, and bounded motion stagger", async () => {
    const dom = createReactDomHarness();
    const storage = createMemoryStorage();
    vi.stubGlobal("localStorage", storage);
    try {
      const longCjk = "这是一个非常非常长的中文文件夹名称用来测试侧边栏五级深度下的省略号截断效果";
      const longAscii = "https://example.invalid/super-long-unbroken-segment-without-any-whitespace-0123456789";

      const treeRows: ShelfData["folderTreeRows"] = [];
      const subtreeMap = new Map<string, ShelfEntry[]>();
      for (let i = 0; i < 200; i++) {
        const depth = i % 5; // depths 0..4 (levels 1..5)
        const id = `stress-f-${i}`;
        const name = i % 3 === 0 ? `${longCjk}-${i}` : i % 3 === 1 ? `${longAscii}-${i}` : `Folder ${i}`;
        treeRows.push({
          node: { id, name, parentId: depth === 0 ? null : `stress-f-${i - 1}`, depth: depth + 1 },
          depth,
          hasChildren: depth < 4 && i < 199,
          expanded: depth < 4,
        });
        subtreeMap.set(id, [fakeBook(`b-${i}`)]);
      }

      const deepCustomSubs: CustomShelfSubfolderItem[] = Array.from({ length: 5 }, (_, depth) => ({
        id: `csub-${depth}`,
        name: depth % 2 === 0 ? `${longCjk}-c${depth}` : `${longAscii}-c${depth}`,
        depth,
        count: 10 + depth,
        hasChildren: depth < 4,
        expanded: depth < 4,
      }));
      const longCustomShelf: CustomShelf = {
        id: "cs-long",
        name: `${longAscii}-custom-shelf`,
        kind: "manual",
        bookHashes: [],
        createdAtMs: 30,
      };

      const animCalls: Array<{ target: Element; frames: Keyframe[]; options?: KeyframeAnimationOptions }> = [];
      let scrollTop = 5400;
      dom.rect(dom.window.HTMLElement.prototype, (el) => {
        if (el.classList.contains("shelf-sidebar")) return { left: 0, top: 0, width: 184, height: 600 };
        if (el.classList.contains("shelf-sidebar-scroll")) return { left: 0, top: 0, width: 184, height: 600 };
        if (el.getAttribute("data-sidebar-entry") === "all-books") return { left: 8, top: 36 - scrollTop, width: 168, height: 30 };
        const fid = el.getAttribute("data-sidebar-folder-id");
        if (fid?.startsWith("stress-f-")) {
          const idx = Number.parseInt(fid.slice("stress-f-".length), 10);
          return { left: 8, top: 70 + idx * 30 - scrollTop, width: 168, height: 30 };
        }
        return { left: 0, top: 0, width: 0, height: 0 };
      });
      dom.define(dom.window.HTMLElement.prototype, "animate", {
        writable: true,
        value(this: Element, frames: Keyframe[], options?: KeyframeAnimationOptions) {
          animCalls.push({ target: this, frames, options });
          return {
            finished: Promise.resolve(),
            timeline: { currentTime: 100 },
            startTime: 100,
            cancel() {},
          };
        },
      });

      const makeStressProps = (activeId: string): ShelfSidebarProps => makeProps({
        data: makeData({
          scope: { type: "folder", folderId: activeId },
          currentFolder: treeRows.find(r => r.node.id === activeId)?.node,
          folderTreeRows: treeRows,
          folderSubtreeBooksMap: subtreeMap,
        }),
        custom: makeCustom({
          customShelves: [longCustomShelf],
          customShelfCounts: new Map(), // intentionally undefined count to cover edit-button collision rule
        }),
        customShelfSubfolders: {
          rowsByShelfId: new Map([["cs-long", deepCustomSubs]]),
          activeSubfolderId: null,
        },
      });

      await dom.render(createElement(ShelfSidebar, makeStressProps("stress-f-180")));

      const scrollEl = dom.container.querySelector<HTMLElement>(".shelf-sidebar-scroll")!;
      dom.define(scrollEl, "scrollTop", {
        get: () => scrollTop,
        set: (v: number) => { scrollTop = v; },
      });
      dom.define(scrollEl, "clientHeight", { get: () => 600 });

      // All 200 folder rows rendered cleanly with bounded indent <= 40px and full title tooltip
      const folderRows = [...dom.container.querySelectorAll<HTMLElement>("[data-sidebar-folder-id]")];
      expect(folderRows).toHaveLength(200);
      for (let i = 0; i < folderRows.length; i++) {
        const expectedDepth = sidebarTreeIndentDepth(i % 5);
        expect(expectedDepth).toBeLessThanOrEqual(SIDEBAR_MAX_INDENT_DEPTH);
        expect(folderRows[i].dataset.depth).toBe(String(expectedDepth));
        expect(folderRows[i].style.paddingLeft).toBe(`${expectedDepth * SIDEBAR_INDENT_STEP_PX}px`);
        expect(Number.parseInt(folderRows[i].style.paddingLeft, 10)).toBeLessThanOrEqual(40);
        const btn = folderRows[i].querySelector<HTMLButtonElement>(".shelf-sidebar-tree-btn")!;
        expect(btn.title).toBe(treeRows[i].node.name);
      }

      // Custom shelf deep subfolders are also strictly bounded at <= 40px (depths 0..4 -> 10, 20, 30, 40, 40)
      const customSubRows = [...dom.container.querySelectorAll<HTMLElement>("[data-sidebar-custom-subfolder]")];
      expect(customSubRows.map(r => r.style.paddingLeft)).toEqual(["10px", "20px", "30px", "40px", "40px"]);
      expect(customSubRows[4].querySelector<HTMLButtonElement>(".shelf-sidebar-tree-btn")!.title).toBe(deepCustomSubs[4].name);

      // Re-sync scrolled active indicator at folder #181 (content top = 70 + 181*30 = 5500 -> +5 inset = 5505)
      animCalls.length = 0;
      await dom.render(createElement(ShelfSidebar, makeStressProps("stress-f-181")));
      const bar = dom.container.querySelector<HTMLElement>(".shelf-sidebar-active-bar")!;
      expect(bar.style.transform).toBe("translate3d(0px, 5505.00px, 0px) scaleY(20.000)");
      expect(bar.style.opacity).toBe("1");

      // Nearby switch while deeply scrolled (f-181 -> f-182, both inside scrollTop=5400..6000) glides smoothly via WAAPI
      animCalls.length = 0;
      await dom.render(createElement(ShelfSidebar, makeStressProps("stress-f-182")));
      expect(animCalls.filter(c => c.target === bar)).toHaveLength(1);
      expect(bar.style.transform).toBe("translate3d(0px, 5535.00px, 0px) scaleY(20.000)");

      // Collapsing All Books from deeply scrolled folder #182 snaps indicator immediately to All Books (y=41px)
      // instead of animating across 5500px of ghost overflow
      scrollTop = 0;
      animCalls.length = 0;
      await dom.click(dom.container.querySelector('[data-sidebar-entry="all-books"] .shelf-sidebar-tree-caret')!);
      expect(dom.container.querySelectorAll("[data-sidebar-folder-id]")).toHaveLength(0);
      expect(animCalls.filter(c => c.target === bar)).toHaveLength(0);
      expect(bar.style.transform).toBe("translate3d(0px, 41.00px, 0px) scaleY(20.000)");

      // Hiding indicator after deep scroll (no matching active target) resets transform to 0 so scrollHeight is never inflated
      await dom.render(createElement(ShelfSidebar, makeProps({
        isPrivateSpace: true,
        shelfSwitch: undefined,
        data: makeData({ folderTreeRows: [] }),
      })));
      expect(bar.style.opacity).toBe("0");
      expect(bar.style.transform).toBe("translate3d(0px, 0px, 0px) scaleY(1)");

      // Re-expand 200 folders and verify SidebarMotionController caps stagger items cleanly (<= 16, NOT 200)
      await dom.render(createElement(ShelfSidebar, makeStressProps("stress-f-182")));
      await dom.click(dom.container.querySelector('[data-sidebar-entry="all-books"] .shelf-sidebar-tree-caret')!);
      expect(dom.container.querySelectorAll("[data-sidebar-folder-id]")).toHaveLength(200);
      const sidebar = dom.container.querySelector<HTMLElement>("aside.shelf-sidebar")!;
      const motion = new SidebarMotionController();
      animCalls.length = 0;
      try {
        motion.animateToggle(true, { sidebar, main: null, isDrawer: true });
        const itemAnims = animCalls.filter(c => c.target.hasAttribute("data-sidebar-item"));
        expect(itemAnims).toHaveLength(16);
      } finally {
        motion.dispose();
      }

      // CSS hardening contract checks for ultra-long names & touch hit expansion
      const css = readFileSync(new URL("./shelfSidebar.css", import.meta.url), "utf8");
      expect(css).toMatch(/\.shelf-sidebar-all-btn,[\s\S]*?\.shelf-sidebar-tree-btn,[\s\S]*?\.shelf-sidebar-custom-btn,[\s\S]*?\.shelf-sidebar-space-btn\s*\{[^}]*min-width:\s*0;[^}]*overflow:\s*hidden;/);
      expect(css).toMatch(/\.shelf-sidebar-custom-row:hover\s+\.shelf-sidebar-custom-btn\s*\{[^}]*padding-right:\s*32px;/);
      expect(css).toMatch(/\.shelf-sidebar-custom-row:focus-within\s+\.shelf-sidebar-custom-btn\s*\{[^}]*padding-right:\s*32px;/);
      expect(css).toMatch(/\.app\[data-touch-ui="true"\]\s+\.shelf-sidebar-tree-caret::after\s*\{[^}]*inset:/);
      expect(css).not.toMatch(/\.app\[data-touch-ui="true"\]\s+\.shelf-sidebar-tree-gap\s*\{\s*width:\s*26px;/);
    } finally {
      await dom.dispose();
    }
  });

  it("collapses and expands the Custom Shelves section with 20 shelves (including nested folders), persists state, and anchors active indicator", async () => {
    const dom = createReactDomHarness();
    const storage = createMemoryStorage();
    vi.stubGlobal("localStorage", storage);
    try {
      // Empty custom shelves keeps plain non-collapsible title + empty create action
      await dom.render(createElement(ShelfSidebar, makeProps({
        custom: makeCustom({ customShelves: [] }),
      })));
      const emptyHead = dom.container.querySelector<HTMLElement>('[data-sidebar-section="custom-shelves"]')!;
      expect(emptyHead).not.toBeNull();
      expect(emptyHead.querySelector(".shelf-sidebar-section-toggle")).toBeNull();
      expect(emptyHead.querySelector(".shelf-sidebar-section-count")).toBeNull();
      expect(emptyHead.querySelector(".shelf-sidebar-section-title")?.textContent).toBe("自定义书架");
      expect(dom.container.querySelector('[data-sidebar-action="new-shelf-empty"]')).not.toBeNull();

      // 20 custom shelves with nested subfolders on cs-05
      const twentyShelves: CustomShelf[] = Array.from({ length: 20 }, (_, i) => {
        const num = String(i + 1).padStart(2, "0");
        return {
          id: `cs-${num}`,
          name: `精选书架 ${num}`,
          kind: i % 2 === 0 ? "manual" : "smart",
          ...(i % 2 === 0 ? { bookHashes: [`hash-${num}`] } : { rule: { statuses: ["reading"] } }),
          createdAtMs: 100 + i,
        } as CustomShelf;
      });
      const counts = new Map(twentyShelves.map((s, i) => [s.id, i + 1]));
      const nestedSubs: CustomShelfSubfoldersProps = {
        rowsByShelfId: new Map([
          ["cs-05", [
            { id: "sub-5a", name: "推理卷", depth: 0, count: 4, hasChildren: true, expanded: true },
            { id: "sub-5b", name: "密室篇", depth: 1, count: 2, hasChildren: false, expanded: false },
          ]],
        ]),
        activeSubfolderId: "sub-5b",
        onSelectSubfolder: vi.fn(),
        onToggleSubfolder: vi.fn(),
        onCreateSubfolder: vi.fn(),
      };

      const animCalls: Array<{ frames: Keyframe[]; options?: KeyframeAnimationOptions }> = [];
      dom.rect(dom.window.HTMLElement.prototype, (el) => {
        if (el.classList.contains("shelf-sidebar-scroll")) return { left: 0, top: 0, width: 184, height: 600 };
        if (el.getAttribute("data-sidebar-section") === "custom-shelves") return { left: 8, top: 140, width: 168, height: 28 };
        if (el.getAttribute("data-sidebar-custom-shelf") === "cs-05") return { left: 8, top: 300, width: 168, height: 30 };
        if (el.getAttribute("data-sidebar-custom-subfolder") === "sub-5b") return { left: 8, top: 360, width: 168, height: 30 };
        if (el.getAttribute("data-sidebar-custom-shelf") === "cs-12") return { left: 8, top: 520, width: 168, height: 30 };
        return { left: 0, top: 0, width: 0, height: 0 };
      });
      dom.define(dom.window.HTMLElement.prototype, "animate", {
        writable: true,
        value(frames: Keyframe[], options?: KeyframeAnimationOptions) {
          animCalls.push({ frames, options });
          return {
            finished: Promise.resolve(),
            timeline: { currentTime: 100 },
            startTime: 100,
            cancel() {},
          };
        },
      });

      const onCloseDrawer = vi.fn();
      const customWithActiveSub = makeCustom({
        customShelves: twentyShelves,
        activeCustomShelfId: "cs-05",
        customShelfCounts: counts,
      });
      const subProps = makeProps({
        drawer: true,
        open: true,
        onCloseDrawer,
        custom: customWithActiveSub,
        customShelfSubfolders: nestedSubs,
      });
      await dom.render(createElement(ShelfSidebar, subProps));

      const sectionHead = dom.container.querySelector<HTMLElement>('[data-sidebar-section="custom-shelves"]')!;
      const toggleBtn = sectionHead.querySelector<HTMLButtonElement>(".shelf-sidebar-section-toggle")!;
      expect(toggleBtn).not.toBeNull();
      expect(toggleBtn.getAttribute("aria-expanded")).toBe("true");
      expect(toggleBtn.getAttribute("aria-label")).toBe("收起 自定义书架");
      expect(toggleBtn.className).toContain("is-expanded");
      expect(toggleBtn.querySelector("svg")).not.toBeNull();
      expect(toggleBtn.querySelector(".shelf-sidebar-section-title")?.textContent).toBe("自定义书架");
      expect(toggleBtn.querySelector(".shelf-sidebar-section-count")).toBeNull();
      expect(sectionHead.querySelector('[data-sidebar-action="new-shelf"]')).not.toBeNull();
      expect(sectionHead.getAttribute("data-sidebar-active")).toBeNull();
      expect(sectionHead.className).not.toContain("has-active-child");

      // All 20 custom shelves + cs-05's 2 nested subfolders render cleanly
      expect(dom.container.querySelectorAll("[data-sidebar-custom-shelf]")).toHaveLength(20);
      expect(dom.container.querySelectorAll("[data-sidebar-custom-subfolder]")).toHaveLength(2);
      expect(dom.container.querySelector<HTMLElement>('[data-sidebar-custom-subfolder="sub-5b"]')!.getAttribute("data-sidebar-active")).toBe("true");

      // Pointerdown on section toggle must NOT apply row press feedback
      await dom.dispatch(toggleBtn, Object.assign(new dom.window.Event("pointerdown", { bubbles: true }), {
        pointerType: "touch",
        isPrimary: true,
        button: 0,
      }));
      expect(sectionHead.dataset.pressed).toBeUndefined();

      // Collapse entire Custom Shelves section -> 20 shelves + subfolders collapse to 1 header row with count "20"
      animCalls.length = 0;
      await dom.click(toggleBtn);
      expect(onCloseDrawer).not.toHaveBeenCalled();
      expect(customWithActiveSub.enterCustomShelf).not.toHaveBeenCalled();
      expect(dom.container.querySelectorAll("[data-sidebar-custom-shelf]")).toHaveLength(0);
      expect(dom.container.querySelectorAll("[data-sidebar-custom-subfolder]")).toHaveLength(0);
      expect(dom.container.querySelector('[data-sidebar-action^="new-custom-folder:"]')).toBeNull();
      expect(toggleBtn.getAttribute("aria-expanded")).toBe("false");
      expect(toggleBtn.getAttribute("aria-label")).toBe("展开 自定义书架");
      expect(toggleBtn.className).not.toContain("is-expanded");
      expect(toggleBtn.querySelector(".shelf-sidebar-section-count")?.textContent).toBe("20");
      expect(sectionHead.querySelector('[data-sidebar-action="new-shelf"]')).not.toBeNull();

      // Persisted under "section:custom-shelves" in SIDEBAR_GROUPS_EXPANDED_KEY
      expect(JSON.parse(storage.getItem(SIDEBAR_GROUPS_EXPANDED_KEY) ?? "{}")).toEqual({
        [SIDEBAR_CUSTOM_SHELVES_SECTION_KEY]: false,
      });

      // Active indicator anchors cleanly to [data-sidebar-section="custom-shelves"] with .has-active-child
      expect(sectionHead.getAttribute("data-sidebar-active")).toBe("true");
      expect(sectionHead.className).toContain("has-active-child");
      const bar = dom.container.querySelector<HTMLElement>(".shelf-sidebar-active-bar")!;
      expect(animCalls).toHaveLength(1);
      expect(bar.style.opacity).toBe("1");
      expect(bar.style.transform).toBe("translate3d(0px, 145.00px, 0px) scaleY(18.000)");

      // Also anchors when an active custom shelf root (without subfolder) is collapsed
      await dom.render(createElement(ShelfSidebar, makeProps({
        drawer: true,
        open: true,
        onCloseDrawer,
        custom: makeCustom({
          customShelves: twentyShelves,
          activeCustomShelfId: "cs-12",
          customShelfCounts: counts,
        }),
        customShelfSubfolders: { ...nestedSubs, activeSubfolderId: null },
      })));
      expect(sectionHead.getAttribute("data-sidebar-active")).toBe("true");
      expect(sectionHead.className).toContain("has-active-child");
      expect(dom.container.querySelectorAll("[data-sidebar-custom-shelf]")).toHaveLength(0);

      // Remounting preserves collapsed Custom Shelves section from localStorage
      await dom.render(createElement("div"));
      await dom.render(createElement(ShelfSidebar, subProps));
      expect(dom.container.querySelectorAll("[data-sidebar-custom-shelf]")).toHaveLength(0);
      const remountedHead = dom.container.querySelector<HTMLElement>('[data-sidebar-section="custom-shelves"]')!;
      expect(remountedHead.getAttribute("data-sidebar-active")).toBe("true");
      expect(remountedHead.className).toContain("has-active-child");
      expect(remountedHead.querySelector(".shelf-sidebar-section-count")?.textContent).toBe("20");

      // Expand again -> restores 20 shelves + subfolders and moves indicator back to sub-5b
      await dom.click(remountedHead.querySelector<HTMLButtonElement>(".shelf-sidebar-section-toggle")!);
      expect(dom.container.querySelectorAll("[data-sidebar-custom-shelf]")).toHaveLength(20);
      expect(dom.container.querySelectorAll("[data-sidebar-custom-subfolder]")).toHaveLength(2);
      expect(remountedHead.getAttribute("data-sidebar-active")).toBeNull();
      expect(remountedHead.className).not.toContain("has-active-child");
      expect(remountedHead.querySelector(".shelf-sidebar-section-count")).toBeNull();
      expect(dom.container.querySelector<HTMLElement>('[data-sidebar-custom-subfolder="sub-5b"]')!.getAttribute("data-sidebar-active")).toBe("true");
      expect(JSON.parse(storage.getItem(SIDEBAR_GROUPS_EXPANDED_KEY) ?? "{}")).toEqual({
        [SIDEBAR_CUSTOM_SHELVES_SECTION_KEY]: true,
      });

      // Individual custom shelf subfolder collapse continues to work seamlessly inside expanded section
      const cs5Caret = dom.container.querySelector<HTMLButtonElement>('[data-sidebar-custom-shelf="cs-05"] .shelf-sidebar-tree-caret')!;
      await dom.click(cs5Caret);
      expect(dom.container.querySelectorAll("[data-sidebar-custom-shelf]")).toHaveLength(20);
      expect(dom.container.querySelectorAll("[data-sidebar-custom-subfolder]")).toHaveLength(0);
      expect(dom.container.querySelector<HTMLElement>('[data-sidebar-custom-shelf="cs-05"]')!.getAttribute("data-sidebar-active")).toBe("true");
      expect(JSON.parse(storage.getItem(SIDEBAR_GROUPS_EXPANDED_KEY) ?? "{}")).toEqual({
        [SIDEBAR_CUSTOM_SHELVES_SECTION_KEY]: true,
        "custom:cs-05": false,
      });
    } finally {
      await dom.dispose();
    }
  });

  it("enforces strict privacy when locked: Private Shelf shows zero folders, zero counts, zero caret, and no drop target", async () => {
    const dom = createReactDomHarness();
    try {
      const props = makeProps({
        isPrivateSpace: false,
        dragging: true,
        dropTarget: { type: "root" },
        shelfSwitch: makeSwitch({ active: "library", privateConfigured: true }),
      });
      await dom.render(createElement(ShelfSidebar, props));

      // Section 1 renders main library folders + root drop target
      const allRow = dom.container.querySelector<HTMLElement>('[data-sidebar-entry="all-books"]')!;
      expect(allRow.querySelector(".shelf-sidebar-tree-caret")).not.toBeNull();
      expect(allRow.getAttribute("data-shelf-target")).toBe("root");
      expect(dom.container.querySelectorAll("[data-sidebar-folder-id]").length).toBe(3);

      // Section 3 Private Shelf row leaks NOTHING before unlock
      const privateRow = dom.container.querySelector<HTMLElement>('[data-sidebar-space="private"]')!;
      expect(privateRow).not.toBeNull();
      expect(privateRow.className).not.toContain("has-caret");
      expect(privateRow.className).not.toContain("is-drop-target");
      expect(privateRow.getAttribute("data-shelf-target")).toBeNull();
      expect(privateRow.querySelector(".shelf-sidebar-tree-caret")).toBeNull();
      expect(privateRow.querySelector(".shelf-sidebar-item-count")).toBeNull();
      expect(privateRow.querySelector(".shelf-sidebar-lock-btn")).toBeNull();
      expect(dom.container.querySelector(".shelf-sidebar-private-folders")).toBeNull();
      expect(dom.container.querySelector('[data-sidebar-action="new-private-folder"]')).toBeNull();
    } finally {
      await dom.dispose();
    }
  });

  it("isolates private folder tree under Private Shelf when unlocked, keeps collapse state out of localStorage, supports drag-drop and new-private-folder", async () => {
    const dom = createReactDomHarness();
    const storage = createMemoryStorage();
    const setItemSpy = vi.spyOn(storage, "setItem");
    vi.stubGlobal("localStorage", storage);
    try {
      const PF_SECRET: ShelfFolderNode = { id: "pf-secret", name: "机密藏书", parentId: null, depth: 1 };
      const PF_ARCHIVE: ShelfFolderNode = { id: "pf-archive", name: "私密归档", parentId: null, depth: 1 };
      const PF_DEEP: ShelfFolderNode = {
        id: "pf-deep",
        name: "超长私密子文件夹名称测试截断效果不会溢出侧栏边界",
        parentId: "pf-archive",
        depth: 5,
      };
      const privateRows: ShelfData["folderTreeRows"] = [
        { node: PF_SECRET, depth: 0, hasChildren: false, expanded: false },
        { node: PF_ARCHIVE, depth: 0, hasChildren: true, expanded: true },
        { node: PF_DEEP, depth: 4, hasChildren: false, expanded: false },
      ];
      const privateCounts = new Map<string, ShelfEntry[]>([
        ["pf-secret", [fakeBook("p1"), fakeBook("p2")]],
        ["pf-archive", [fakeBook("p3"), fakeBook("p4"), fakeBook("p5")]],
        ["pf-deep", [fakeBook("p5")]],
      ]);

      const animCalls: Array<{ frames: Keyframe[]; options?: KeyframeAnimationOptions }> = [];
      dom.rect(dom.window.HTMLElement.prototype, (el) => {
        if (el.classList.contains("shelf-sidebar-scroll")) return { left: 0, top: 0, width: 184, height: 600 };
        if (el.getAttribute("data-sidebar-space") === "private") return { left: 8, top: 120, width: 168, height: 30 };
        if (el.getAttribute("data-sidebar-folder-id") === "pf-deep") return { left: 8, top: 210, width: 168, height: 30 };
        return { left: 0, top: 0, width: 0, height: 0 };
      });
      dom.define(dom.window.HTMLElement.prototype, "animate", {
        writable: true,
        value(frames: Keyframe[], options?: KeyframeAnimationOptions) {
          animCalls.push({ frames, options });
          return {
            finished: Promise.resolve(),
            timeline: { currentTime: 100 },
            startTime: 100,
            cancel() {},
          };
        },
      });

      const setFolderTreeOpen = vi.fn();
      const setScope = vi.fn();
      const showDialog = vi.fn();
      const onCloseDrawer = vi.fn();
      const makePrivateProps = (overrides: Partial<ShelfSidebarProps> = {}, dataOverrides: Parameters<typeof makeData>[0] = {}) => makeProps({
        drawer: true,
        open: true,
        isPrivateSpace: true,
        shelfSwitch: makeSwitch({ active: "private" }),
        setScope,
        showDialog,
        onCloseDrawer,
        data: makeData({
          scope: { type: "folder", folderId: "pf-deep" },
          currentFolder: PF_DEEP,
          folderTreeRows: privateRows,
          // Simulate ShelfView passing libraryFolderTreeRows === folderTreeRows in private space
          libraryFolderTreeRows: privateRows,
          folderSubtreeBooksMap: privateCounts,
          libraryFolderSubtreeBooksMap: privateCounts,
          setFolderTreeOpen,
          ...dataOverrides,
        }),
        ...overrides,
      });

      await dom.render(createElement(ShelfSidebar, makePrivateProps()));

      // Section 1 (全部藏书) MUST have ZERO folders, ZERO caret, and NO new-folder action
      const sections = [...dom.container.querySelectorAll<HTMLElement>("section.shelf-sidebar-section")];
      expect(sections).toHaveLength(2); // My Library + Spaces (Custom Shelves hidden in private space)
      const myLibrarySection = sections[0];
      const spacesSection = sections[1];
      const allRow = myLibrarySection.querySelector<HTMLElement>('[data-sidebar-entry="all-books"]')!;
      expect(allRow.querySelector(".shelf-sidebar-tree-caret")).toBeNull();
      expect(allRow.className).not.toContain("has-caret");
      expect(allRow.querySelector(".shelf-sidebar-item-count")).toBeNull();
      expect(myLibrarySection.querySelector(".shelf-sidebar-tree")).toBeNull();
      expect(myLibrarySection.querySelector("[data-sidebar-folder-id]")).toBeNull();
      expect(myLibrarySection.querySelector('[data-sidebar-action="new-folder"]')).toBeNull();
      expect(dom.container.querySelector('[data-sidebar-section="custom-shelves"]')).toBeNull();

      // Section 3 (空间) owns the entire private folder tree exclusively under 隐私书架
      const privateRow = spacesSection.querySelector<HTMLElement>('[data-sidebar-space="private"]')!;
      expect(privateRow.className).toContain("has-caret");
      expect(privateRow.className).not.toContain("is-active");
      expect(privateRow.className).not.toContain("has-active-child");
      expect(privateRow.getAttribute("data-sidebar-active")).toBeNull();

      const privateCaret = privateRow.querySelector<HTMLButtonElement>(".shelf-sidebar-tree-caret")!;
      expect(privateCaret).not.toBeNull();
      expect(privateCaret.getAttribute("aria-expanded")).toBe("true");
      expect(privateCaret.getAttribute("aria-label")).toBe("收起 隐私书架");

      const privateTree = spacesSection.querySelector<HTMLElement>(".shelf-sidebar-tree.shelf-sidebar-private-folders")!;
      expect(privateTree).not.toBeNull();
      expect(privateTree.getAttribute("role")).toBe("group");
      expect(privateTree.getAttribute("aria-label")).toBe("隐私书架");
      const folderRows = [...privateTree.querySelectorAll<HTMLElement>("[data-sidebar-folder-id]")];
      expect(folderRows.map(el => el.dataset.sidebarFolderId)).toEqual(["pf-secret", "pf-archive", "pf-deep"]);
      expect(folderRows[0].textContent).toContain("机密藏书");
      expect(folderRows[0].textContent).toContain("2");
      expect(folderRows[2].dataset.depth).toBe("4");
      expect(folderRows[2].style.paddingLeft).toBe("40px");
      expect(folderRows[2].className).toContain("is-active");
      expect(folderRows[2].getAttribute("data-sidebar-active")).toBe("true");
      expect(folderRows[2].querySelector<HTMLButtonElement>(".shelf-sidebar-tree-btn")!.title).toBe(PF_DEEP.name);

      // Subfolder caret toggles via setFolderTreeOpen without closing drawer
      await dom.click(folderRows[1].querySelector<HTMLButtonElement>(".shelf-sidebar-tree-caret")!);
      expect(setFolderTreeOpen).toHaveBeenCalledWith("pf-archive", false);
      expect(onCloseDrawer).not.toHaveBeenCalled();

      // Clicking a private folder navigates and closes drawer
      await dom.click(folderRows[0].querySelector<HTMLButtonElement>(".shelf-sidebar-tree-btn")!);
      expect(setScope).toHaveBeenCalledWith({ type: "folder", folderId: "pf-secret" });
      expect(onCloseDrawer).toHaveBeenCalledTimes(1);

      // + 新建文件夹 inside Section 3 triggers create dialog
      const newPrivateFolderBtn = spacesSection.querySelector<HTMLButtonElement>('[data-sidebar-action="new-private-folder"]')!;
      expect(newPrivateFolderBtn).not.toBeNull();
      expect(newPrivateFolderBtn.textContent).toContain("新建文件夹");
      await dom.click(newPrivateFolderBtn);
      expect(showDialog).toHaveBeenCalledWith({ kind: "create", parentId: null, shelfId: null });

      // Pointerdown on Private Shelf caret does NOT press-highlight the space row
      await dom.dispatch(privateCaret, Object.assign(new dom.window.Event("pointerdown", { bubbles: true }), {
        pointerType: "touch",
        isPrimary: true,
        button: 0,
      }));
      expect(privateRow.dataset.pressed).toBeUndefined();

      // Collapse Private Shelf tree -> hides private folders, keeps new-private-folder, anchors indicator, ZERO localStorage writes!
      animCalls.length = 0;
      setItemSpy.mockClear();
      onCloseDrawer.mockClear();
      setScope.mockClear();
      await dom.click(privateCaret);
      expect(onCloseDrawer).not.toHaveBeenCalled();
      expect(setScope).not.toHaveBeenCalled();
      expect(spacesSection.querySelector(".shelf-sidebar-private-folders")).toBeNull();
      expect(spacesSection.querySelector('[data-sidebar-action="new-private-folder"]')).not.toBeNull();
      expect(privateCaret.getAttribute("aria-expanded")).toBe("false");
      expect(privateCaret.getAttribute("aria-label")).toBe("展开 隐私书架");
      expect(privateRow.getAttribute("data-sidebar-active")).toBe("true");
      expect(privateRow.className).toContain("has-active-child");
      expect(privateRow.className).not.toContain("is-active");
      expect(privateRow.querySelector(".shelf-sidebar-space-btn")?.getAttribute("aria-current")).toBeNull();
      expect(animCalls).toHaveLength(1);
      const bar = dom.container.querySelector<HTMLElement>(".shelf-sidebar-active-bar")!;
      expect(bar.style.transform).toBe("translate3d(0px, 125.00px, 0px) scaleY(20.000)");
      // PRIVACY CONTRACT: zero localStorage writes for private collapse state or private folder IDs
      expect(setItemSpy).not.toHaveBeenCalled();
      expect(storage.getItem(SIDEBAR_GROUPS_EXPANDED_KEY)).toBeNull();

      // Expand again -> restores private tree and moves indicator back to pf-deep, still zero localStorage writes
      await dom.click(privateCaret);
      expect(spacesSection.querySelectorAll("[data-sidebar-folder-id]")).toHaveLength(3);
      expect(privateRow.getAttribute("data-sidebar-active")).toBeNull();
      expect(privateRow.className).not.toContain("has-active-child");
      expect(spacesSection.querySelector<HTMLElement>('[data-sidebar-folder-id="pf-deep"]')!.getAttribute("data-sidebar-active")).toBe("true");
      expect(setItemSpy).not.toHaveBeenCalled();

      // Drag-drop targets in private space: 隐私书架 is root target, 全部藏书 is NOT, private folders are folder targets
      await dom.render(createElement(ShelfSidebar, makePrivateProps({
        dragging: true,
        dropTarget: { type: "root" },
      })));
      expect(dom.container.querySelector<HTMLElement>('[data-sidebar-entry="all-books"]')!.getAttribute("data-shelf-target")).toBeNull();
      expect(dom.container.querySelector<HTMLElement>('[data-sidebar-entry="all-books"]')!.className).not.toContain("is-drop-target");
      const dragPrivateRow = dom.container.querySelector<HTMLElement>('[data-sidebar-space="private"]')!;
      expect(dragPrivateRow.getAttribute("data-shelf-target")).toBe("root");
      expect(dragPrivateRow.className).toContain("is-drop-target");
      const dragArchiveRow = dom.container.querySelector<HTMLElement>('[data-sidebar-folder-id="pf-archive"]')!;
      expect(dragArchiveRow.getAttribute("data-shelf-target")).toBe("folder");
      expect(dragArchiveRow.getAttribute("data-folder-id")).toBe("pf-archive");
      expect(dragArchiveRow.className).not.toContain("is-drop-target");

      await dom.render(createElement(ShelfSidebar, makePrivateProps({
        dragging: true,
        dropTarget: { type: "folder", id: "pf-archive" },
      })));
      expect(dom.container.querySelector<HTMLElement>('[data-sidebar-space="private"]')!.className).not.toContain("is-drop-target");
      expect(dom.container.querySelector<HTMLElement>('[data-sidebar-folder-id="pf-archive"]')!.className).toContain("is-drop-target");

      // Empty private folder tree: no caret, still shows new-private-folder when canOrganize is true, hides when false
      await dom.render(createElement(ShelfSidebar, makePrivateProps({}, { folderTreeRows: [], libraryFolderTreeRows: [] })));
      expect(dom.container.querySelector('[data-sidebar-space="private"] .shelf-sidebar-tree-caret')).toBeNull();
      expect(dom.container.querySelector('[data-sidebar-action="new-private-folder"]')).not.toBeNull();
      await dom.render(createElement(ShelfSidebar, makePrivateProps({}, { folderTreeRows: [], libraryFolderTreeRows: [], canOrganize: false })));
      expect(dom.container.querySelector('[data-sidebar-action="new-private-folder"]')).toBeNull();

      // Locking resets in-memory privateExpanded back to expanded for the next unlock
      await dom.render(createElement(ShelfSidebar, makePrivateProps()));
      await dom.click(dom.container.querySelector<HTMLButtonElement>('[data-sidebar-space="private"] .shelf-sidebar-tree-caret')!);
      expect(dom.container.querySelector(".shelf-sidebar-private-folders")).toBeNull();
      await dom.render(createElement(ShelfSidebar, makeProps({ isPrivateSpace: false, shelfSwitch: makeSwitch({ active: "library" }) })));
      await dom.render(createElement(ShelfSidebar, makePrivateProps()));
      expect(dom.container.querySelector(".shelf-sidebar-private-folders")).not.toBeNull();

      // CSS contract for .shelf-sidebar-space-row.has-caret, drop-target, and section toggle
      const css = readFileSync(new URL("./shelfSidebar.css", import.meta.url), "utf8");
      expect(css).toMatch(/\.shelf-sidebar-space-row\.has-caret\s+\.shelf-sidebar-space-btn\s*\{/);
      expect(css).toMatch(/\.shelf-sidebar-space-row\.is-drop-target\s*\{/);
      expect(css).toMatch(/\.shelf-sidebar-section-toggle\s*\{/);
    } finally {
      setItemSpy.mockRestore();
      await dom.dispose();
    }
  });
});

describe("warmShelfFilterIndex and useShelfWarmup", () => {
  it("warms entryNormCache in incremental batches and skips already-cached entries", () => {
    const books = Array.from({ length: 12 }, (_, i) => fakeBook(`warm-${i}`));
    expect(warmShelfFilterIndex(books, 5)).toBe(5);
    expect(warmShelfFilterIndex(books, 5)).toBe(5);
    expect(warmShelfFilterIndex(books, 5)).toBe(2);
    expect(warmShelfFilterIndex(books, 5)).toBe(0);
    expect(warmShelfFilterIndex(books, 0)).toBe(0);
  });

  it("warms .shelf-level-page GPU layer and entryNormCache during idle without blocking startup", async () => {
    vi.useFakeTimers();
    const dom = createReactDomHarness({ animationFrames: 16 });
    try {
      const books = Array.from({ length: 6 }, (_, i) => fakeBook(`idle-${i}`));
      const pageAnims: Keyframe[][] = [];
      const ref = createRef<HTMLDivElement>();

      function Host({ entries }: { entries?: readonly ShelfEntry[] }) {
        useShelfWarmup(ref, false, false, false, false, entries);
        return createElement(
          "div",
          { ref, className: "shelf-view" },
          createElement("div", { className: "shelf-level-page" }),
        );
      }

      await dom.render(createElement(Host, { entries: books }));
      const levelPage = dom.container.querySelector<HTMLElement>(".shelf-level-page")!;
      (levelPage as unknown as { animate: unknown }).animate = (frames: Keyframe[]) => {
        pageAnims.push(frames);
        return { finished: Promise.resolve(), cancel() {} };
      };

      // Still 0 before two animation frames + idle delay elapse
      expect(pageAnims).toHaveLength(0);

      // Flush two animation frames so shelfPainted commits and schedules staggered idle warmup tasks
      await dom.run(async () => {
        await vi.advanceTimersByTimeAsync(40);
      });
      // Staggered warmup must NOT fire in the first 120ms cold-start window
      await dom.run(async () => {
        await vi.advanceTimersByTimeAsync(120);
      });
      expect(pageAnims).toHaveLength(0);
      // Advance past staggered idle gate delays (220ms filter index, 450ms level page) + idle callback frame
      await dom.run(async () => {
        await vi.advanceTimersByTimeAsync(450);
      });

      expect(pageAnims).toHaveLength(1);
      expect(String(pageAnims[0][0].transform)).toContain("translate3d");
      // All 6 entries should now be cached in entryNormCache
      expect(warmShelfFilterIndex(books, 10)).toBe(0);
    } finally {
      await dom.dispose();
      vi.useRealTimers();
    }
  });
});

describe("useShelfDataProjection private folder tree isolation", () => {
  function nestedOrg(parentId: string, parentName: string, childId: string, childName: string): LibraryOrganization {
    return {
      ...emptyOrganization(),
      folders: {
        [parentId]: {
          name: { value: parentName, stamp: { counter: 1, deviceId: "test" } },
          parentId: { value: null, stamp: { counter: 2, deviceId: "test" } },
        },
        [childId]: {
          name: { value: childName, stamp: { counter: 3, deviceId: "test" } },
          parentId: { value: parentId, stamp: { counter: 4, deviceId: "test" } },
        },
      },
    };
  }

  it("never reads or writes FOLDER_TREE_EXPANDED_KEY in Private Space, clears in-memory state on leave, and preserves normal library persistence", async () => {
    const dom = createReactDomHarness();
    const storage = createMemoryStorage({
      [FOLDER_TREE_EXPANDED_KEY]: JSON.stringify({ "lib-parent": true }),
    });
    const getItemSpy = vi.spyOn(storage, "getItem");
    const setItemSpy = vi.spyOn(storage, "setItem");
    vi.stubGlobal("localStorage", storage);

    const privateOrg = nestedOrg("priv-parent-uuid", "私密父目录", "priv-child-uuid", "私密子目录");
    const libraryOrg = nestedOrg("lib-parent", "普通父目录", "lib-child", "普通子目录");
    let latest!: ShelfData;

    function Harness({ isPrivateSpace, organization }: { isPrivateSpace: boolean; organization: LibraryOrganization }) {
      latest = useShelfDataProjection({
        entries: [],
        organization,
        scope: { type: "root" },
        customShelfBooks: null,
        isPrivateSpace,
        viewMode: "grid",
        spatial: false,
        canOrganize: true,
        filterOpen: false,
        statusTab: "all" as ShelfStatusTab,
        setStatusTab: () => {},
      });
      return createElement("div");
    }

    try {
      // 1. Mount directly in Private Space: ZERO reads or writes to FOLDER_TREE_EXPANDED_KEY
      await dom.render(createElement(Harness, { isPrivateSpace: true, organization: privateOrg }));
      expect(getItemSpy.mock.calls.filter(([k]) => k === FOLDER_TREE_EXPANDED_KEY)).toHaveLength(0);
      expect(setItemSpy.mock.calls.filter(([k]) => k === FOLDER_TREE_EXPANDED_KEY)).toHaveLength(0);
      expect(latest.expandedFolders).toEqual({});
      expect(latest.folderTreeRows.map((r) => r.node.id)).toEqual(["priv-parent-uuid"]);

      // 2. Toggle nested subfolder expansion in Private Space: works in memory, ZERO localStorage writes
      await dom.run(() => {
        latest.setFolderTreeOpen("priv-parent-uuid", true);
      });
      expect(latest.expandedFolders).toEqual({ "priv-parent-uuid": true });
      expect(latest.folderTreeRows.map((r) => r.node.id)).toEqual(["priv-parent-uuid", "priv-child-uuid"]);
      expect(getItemSpy.mock.calls.filter(([k]) => k === FOLDER_TREE_EXPANDED_KEY)).toHaveLength(0);
      expect(setItemSpy.mock.calls.filter(([k]) => k === FOLDER_TREE_EXPANDED_KEY)).toHaveLength(0);
      expect(storage.getItem(FOLDER_TREE_EXPANDED_KEY)).toBe(JSON.stringify({ "lib-parent": true }));

      // 3. Leave / lock Private Space -> returns to normal library persistence & clears private in-memory state
      getItemSpy.mockClear();
      setItemSpy.mockClear();
      await dom.render(createElement(Harness, { isPrivateSpace: false, organization: libraryOrg }));
      expect(latest.expandedFolders).toEqual({ "lib-parent": true });
      expect(latest.folderTreeRows.map((r) => r.node.id)).toEqual(["lib-parent", "lib-child"]);

      // Normal library toggling still persists to localStorage without leaking any private UUID
      await dom.run(() => {
        latest.setFolderTreeOpen("lib-parent", false);
      });
      expect(latest.folderTreeRows.map((r) => r.node.id)).toEqual(["lib-parent"]);
      expect(JSON.parse(storage.getItem(FOLDER_TREE_EXPANDED_KEY) ?? "{}")).toEqual({ "lib-parent": false });
      expect(storage.getItem(FOLDER_TREE_EXPANDED_KEY)).not.toContain("priv-parent-uuid");

      // 4. Re-enter Private Space -> previous private expansion state was cleared on leave, zero localStorage access
      getItemSpy.mockClear();
      setItemSpy.mockClear();
      await dom.render(createElement(Harness, { isPrivateSpace: true, organization: privateOrg }));
      expect(latest.expandedFolders).toEqual({});
      expect(latest.folderTreeRows.map((r) => r.node.id)).toEqual(["priv-parent-uuid"]);
      expect(getItemSpy.mock.calls.filter(([k]) => k === FOLDER_TREE_EXPANDED_KEY)).toHaveLength(0);
      expect(setItemSpy.mock.calls.filter(([k]) => k === FOLDER_TREE_EXPANDED_KEY)).toHaveLength(0);
    } finally {
      getItemSpy.mockRestore();
      setItemSpy.mockRestore();
      await dom.dispose();
    }
  });

  it("wires ShelfView isPrivateSpace into folder tree carets so private subfolder toggles never leak to localStorage", async () => {
    const dom = createReactDomHarness();
    const storage = createMemoryStorage();
    vi.stubGlobal("localStorage", storage);

    const privateOrg = nestedOrg("priv-top-uuid", "绝密分类", "priv-sub-uuid", "绝密子卷");
    const libraryOrg = nestedOrg("pub-top-uuid", "公开分类", "pub-sub-uuid", "公开子卷");
    const makeShelfProps = (isPrivate: boolean): ShelfViewProps => ({
      entries: [],
      organization: isPrivate ? privateOrg : libraryOrg,
      busy: false,
      theme: "light",
      libraryServices: !isPrivate,
      shelfSwitch: makeSwitch({ active: isPrivate ? "private" : "library" }),
      onThemeChange: () => {},
      onOpen: () => {},
      onImport: () => {},
      onImportArchive: () => {},
      onExportArchive: () => {},
      onDelete: () => {},
      onDeleteMany: () => {},
      onApplyOrganization: async () => {},
    });

    try {
      await dom.render(createElement(ShelfView, makeShelfProps(true)));
      // Open sidebar folder caret inside Private Space
      const privCaret = dom.container.querySelector<HTMLButtonElement>(
        '[data-sidebar-folder-id="priv-top-uuid"] .shelf-sidebar-tree-caret',
      )!;
      expect(privCaret).not.toBeNull();
      expect(dom.container.querySelector('[data-sidebar-folder-id="priv-sub-uuid"]')).toBeNull();
      await dom.click(privCaret);
      expect(dom.container.querySelector('[data-sidebar-folder-id="priv-sub-uuid"]')).not.toBeNull();
      // ZERO leak in localStorage
      expect(storage.getItem(FOLDER_TREE_EXPANDED_KEY)).toBeNull();

      // Switch to normal library: expanding normal folder persists normally
      await dom.render(createElement(ShelfView, makeShelfProps(false)));
      const pubCaret = dom.container.querySelector<HTMLButtonElement>(
        '[data-sidebar-folder-id="pub-top-uuid"] .shelf-sidebar-tree-caret',
      )!;
      expect(pubCaret).not.toBeNull();
      await dom.click(pubCaret);
      expect(dom.container.querySelector('[data-sidebar-folder-id="pub-sub-uuid"]')).not.toBeNull();
      expect(JSON.parse(storage.getItem(FOLDER_TREE_EXPANDED_KEY) ?? "{}")).toEqual({ "pub-top-uuid": true });

      // Re-enter Private Space: private expansion state was cleared on lock/leave
      await dom.render(createElement(ShelfView, makeShelfProps(true)));
      expect(dom.container.querySelector('[data-sidebar-folder-id="priv-sub-uuid"]')).toBeNull();
      expect(JSON.parse(storage.getItem(FOLDER_TREE_EXPANDED_KEY) ?? "{}")).toEqual({ "pub-top-uuid": true });
    } finally {
      await dom.dispose();
    }
  });

  it("disables overscroll stretch ('jelly') across shelf, sidebar, dropdown, and shelf dialog scroll containers", () => {
    const files = [
      "./shelfHeader.css",
      "./shelfSidebar.css",
      "./customShelfDialog.css",
      "./shelfBookInfoDialog.css",
      "../shelfSettings.css",
      "../controls/dropdownMotion.css",
      "../saveFileDialogs.css",
      "../../features/shelf/spatial/spatialShelf.css",
    ];
    for (const rel of files) {
      const css = readFileSync(new URL(rel, import.meta.url), "utf8");
      expect(css, `${rel} must not use overscroll-behavior: contain`).not.toMatch(/overscroll-behavior(?:-x|-y)?:\s*contain\b/);
    }
    const headerCss = readFileSync(new URL("./shelfHeader.css", import.meta.url), "utf8");
    expect(headerCss).toMatch(/\.shelf-main-column\s*>\s*\.shelf-view\s*\{[^}]*overscroll-behavior:\s*none;/);
    const sidebarCss = readFileSync(new URL("./shelfSidebar.css", import.meta.url), "utf8");
    expect(sidebarCss).toMatch(/\.shelf-sidebar-scroll\s*\{[^}]*overscroll-behavior:\s*none;/);
  });
});
