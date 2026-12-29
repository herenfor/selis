import { createElement, createRef } from "react";
import { describe, expect, it, vi } from "vitest";
import type { CustomShelf } from "../../features/shelf/customShelves";
import { createReactDomHarness } from "../../test/reactDomHarness";
import type { ShelfScope } from "../libraryOrganization";
import type { ShelfEntry } from "../shelf";
import { warmShelfFilterIndex } from "../shelf/entries";
import type { ShelfFolderNode } from "../shelfFolderTree";
import type { ShelfSwitchProps } from "./chrome";
import { ShelfSidebar, type CustomShelfSubfoldersProps, type ShelfSidebarProps } from "./ShelfSidebar";
import type { CustomShelves } from "./types";
import type { ShelfData } from "./useShelfDataProjection";
import { useShelfWarmup } from "./useShelfWarmup";

const fs: { readFileSync(path: URL, encoding: "utf8"): string } = await import("node:" + "fs");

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
      const allBtn = dom.container.querySelector<HTMLButtonElement>('[data-sidebar-entry="all-books"]')!;
      expect(allBtn.textContent).toContain("全部藏书");
      expect(allBtn.textContent).toContain("128");
      expect(allBtn.className).toContain("is-active");
      expect(allBtn.getAttribute("aria-current")).toBe("page");

      const folderRows = [...dom.container.querySelectorAll<HTMLElement>("[data-sidebar-folder-id]")];
      expect(folderRows.map(el => el.dataset.sidebarFolderId)).toEqual(["f-ln", "f-jp", "f-burai"]);
      expect(folderRows[0].textContent).toContain("轻小说");
      expect(folderRows[0].textContent).toContain("2");
      expect(folderRows[1].textContent).toContain("日本文学");
      expect(folderRows[1].textContent).toContain("3");
      expect(folderRows[2].style.paddingLeft).toBe("12px");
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
      await dom.click(dom.container.querySelector('[data-sidebar-entry="all-books"]')!);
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

      await dom.click(dom.container.querySelector('[data-sidebar-entry="all-books"]')!);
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

  it("uses matte paper CSS with shared sliding active bar, transient press tint, and zero backdrop-filter glassmorphism", () => {
    const css = fs.readFileSync(new URL("./shelfSidebar.css", import.meta.url), "utf8");
    expect(css).toContain("width: 184px");
    expect(css).toContain("color-mix(in srgb, var(--fg) 3.2%, var(--bg))");
    expect(css).toContain("rgba(20, 18, 15, 0.24)");
    expect(css).toContain(".shelf-sidebar.is-drawer");
    expect(css).toContain(".shelf-sidebar.is-collapsed");
    expect(css).toContain(".shelf-sidebar-active-bar");
    expect(css).toContain("width: 3px;");
    expect(css).toContain("transform-origin: top left;");
    expect(css).toContain('[data-pressed="true"]');
    expect(css).toContain("color-mix(in srgb, var(--fg) 10%, transparent)");
    // Active state must not carry per-row ::before bar or persistent gray fill
    expect(css).not.toContain(".is-active::before");
    expect(css).not.toMatch(/backdrop-filter/i);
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

      // All books row: pointerdown -> pressed, pointerup -> cleared
      const allBtn = dom.container.querySelector<HTMLElement>('[data-sidebar-entry="all-books"]')!;
      await dispatchPointer(allBtn, "pointerdown");
      expect(allBtn.dataset.pressed).toBe("true");
      await dispatchPointer(allBtn, "pointerup");
      expect(allBtn.dataset.pressed).toBeUndefined();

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
      expect(allBtn.dataset.pressed).toBeUndefined();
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
