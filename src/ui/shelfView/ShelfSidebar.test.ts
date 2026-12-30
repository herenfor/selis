import { readFileSync } from "node:fs";
import { createElement, createRef } from "react";
import { describe, expect, it, vi } from "vitest";
import type { CustomShelf } from "../../features/shelf/customShelves";
import { SidebarMotionController } from "../../features/shelf/sidebarMotion";
import { createReactDomHarness } from "../../test/reactDomHarness";
import type { ShelfScope } from "../libraryOrganization";
import type { ShelfEntry } from "../shelf";
import { warmShelfFilterIndex } from "../shelf/entries";
import type { ShelfFolderNode } from "../shelfFolderTree";
import type { ShelfSwitchProps } from "./chrome";
import {
  SIDEBAR_GROUPS_EXPANDED_KEY,
  SIDEBAR_INDENT_STEP_PX,
  SIDEBAR_MAX_INDENT_DEPTH,
  ShelfSidebar,
  sidebarTreeIndentDepth,
  type CustomShelfSubfolderItem,
  type CustomShelfSubfoldersProps,
  type ShelfSidebarProps,
} from "./ShelfSidebar";
import type { CustomShelves } from "./types";
import type { ShelfData } from "./useShelfDataProjection";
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
  setFolderTreeOpen: ShelfData["setFolderTreeOpen"];
  folderSubtreeBooksMap: ShelfData["folderSubtreeBooksMap"];
  groupingActive: ShelfData["grouping"]["active"];
  groupingBack: () => void;
}> = {}): ShelfData {
  const folderSubtreeBooksMap = overrides.folderSubtreeBooksMap ?? new Map<string, ShelfEntry[]>([
    ["f-ln", [fakeBook("1"), fakeBook("2")]],
    ["f-jp", [fakeBook("3"), fakeBook("4"), fakeBook("5")]],
    ["f-burai", [fakeBook("5")]],
  ]);
  return {
    scope: overrides.scope ?? { type: "root" },
    currentFolder: overrides.currentFolder,
    canOrganize: overrides.canOrganize ?? true,
    folderTreeRows: overrides.folderTreeRows ?? [
      { node: FOLDER_LN, depth: 0, hasChildren: false, expanded: false },
      { node: FOLDER_JP, depth: 0, hasChildren: true, expanded: true },
      { node: FOLDER_BURAI, depth: 1, hasChildren: false, expanded: false },
    ],
    setFolderTreeOpen: overrides.setFolderTreeOpen ?? vi.fn(),
    folderSubtreeBooksMap,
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

      // Flush two animation frames so shelfPainted commits and schedules idle warmup tasks
      await dom.run(async () => {
        await vi.advanceTimersByTimeAsync(40);
      });
      // Advance past idle gate delays + idle callback frame
      await dom.run(async () => {
        await vi.advanceTimersByTimeAsync(400);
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
