import { readFileSync } from "node:fs";
import { resolve } from "node:path";
import { createElement } from "react";
import { afterEach, describe, expect, it, vi } from "vitest";
import { clearAppBuildSession, setAppBuildSession } from "../../config/appBuildSession";
import { createReactDomHarness } from "../../test/reactDomHarness";
import { emptyOrganization, type LibraryOrganization } from "../libraryOrganization";
import type { ShelfEntry } from "../shelf";
import { ShelfView, type ShelfViewProps } from "../ShelfView";
import { SHELF_TITLEBAR_HOST_ID, TitleBar } from "../TitleBar";

const DEVICE = "00000000-0000-4000-8000-0000000000aa";
const F1 = "11111111-1111-4111-8111-111111111111";
const F2 = "22222222-2222-4222-8222-222222222222";
const CS1 = "33333333-3333-4333-8333-333333333333";
const CS2 = "44444444-4444-4444-8444-444444444444";
const stamp = (counter: number) => ({ counter, deviceId: DEVICE });

function book(id: string, title: string, seriesName?: string): ShelfEntry {
  return {
    id,
    title,
    creator: "作者",
    fileName: `${title}.epub`,
    fileSize: 2048,
    coverMime: "image/jpeg",
    addedAtMs: 1000,
    lastReadAtMs: 0,
    spineIndex: 0,
    page: 0,
    progressPct: 0,
    anchorIndex: null,
    anchorRatio: null,
    contentHash: id.repeat(64).slice(0, 64),
    isNew: false,
    ...(seriesName ? { richMeta: { creators: [{ name: "作者", role: "aut" }], series: { name: seriesName, source: "epub3" as const } } } : {}),
  };
}

function makeOrg(b1: ShelfEntry, b2: ShelfEntry, b3: ShelfEntry): LibraryOrganization {
  return {
    ...emptyOrganization(),
    folders: {
      [F1]: { name: { value: "轻小说", stamp: stamp(1) }, parentId: { value: null, stamp: stamp(2) } },
      [F2]: { name: { value: "文学", stamp: stamp(3) }, parentId: { value: null, stamp: stamp(4) } },
    },
    books: {
      [b1.contentHash!]: { folderId: { value: F1, stamp: stamp(5) } },
      [b2.contentHash!]: { folderId: { value: F2, stamp: stamp(6) } },
    },
    shelves: {
      [CS1]: {
        name: { value: "书架甲", stamp: stamp(7) },
        kind: { value: "manual", stamp: stamp(8) },
        createdAtMs: 10,
        books: {
          [b1.contentHash!]: { value: true, stamp: stamp(9) },
          [b3.contentHash!]: { value: true, stamp: stamp(10) },
        },
      },
      [CS2]: {
        name: { value: "书架乙", stamp: stamp(11) },
        kind: { value: "manual", stamp: stamp(12) },
        createdAtMs: 20,
        books: {
          [b3.contentHash!]: { value: true, stamp: stamp(13) },
          [b2.contentHash!]: { value: true, stamp: stamp(14) },
        },
      },
    },
  };
}

function baseProps(entries: ShelfEntry[], overrides: Partial<ShelfViewProps> = {}): ShelfViewProps {
  return {
    entries,
    organization: emptyOrganization(),
    busy: false,
    theme: "light",
    onThemeChange: () => {},
    onOpen: () => {},
    onImport: () => {},
    onImportArchive: () => {},
    onExportArchive: () => {},
    onDelete: () => {},
    onDeleteMany: () => {},
    onApplyOrganization: async () => {},
    ...overrides,
  };
}

describe("Shelf zero-flicker transitions, busy gates, space keep-alive & header stability", () => {
  afterEach(() => clearAppBuildSession());
  it("P0-1: skips level fade animation on sidebar/groupBy/custom-shelf lateral switches while keeping grid drill & breadcrumb back", async () => {
    const dom = createReactDomHarness();
    const b1 = book("a1", "第一册", "夜航");
    const b2 = book("b2", "第二册", "夜航");
    const b3 = book("c3", "散书");
    const org = makeOrg(b1, b2, b3);
    const pageAnims: Keyframe[][] = [];
    const cardAnims: string[] = [];

    dom.rect(dom.window.HTMLElement.prototype, (el) => {
      if (el.hasAttribute("data-book-id")) {
        const idx = [...(el.parentElement?.children ?? [])].indexOf(el);
        return { left: idx * 160, top: 0, width: 120, height: 180 };
      }
      return { left: 0, top: 0, width: 1000, height: 600 };
    });
    dom.define(dom.window.HTMLElement.prototype, "animate", {
      writable: true,
      value(this: HTMLElement, frames: Keyframe[]) {
        if (this.classList.contains("shelf-level-page")) pageAnims.push(frames);
        else if (this.classList.contains("shelf-card")) cardAnims.push(this.getAttribute("data-book-id") ?? "folder");
        return { finished: Promise.resolve(), cancel() {} };
      },
    });

    try {
      await dom.render(createElement(ShelfView, baseProps([b1, b2, b3], { organization: org })));
      const scroller = dom.container.querySelector<HTMLElement>(".shelf-view")!;
      const scrollTo = async (top: number) => {
        scroller.scrollTop = top;
        await dom.dispatch(scroller, new dom.window.Event("scroll"));
      };

      // 1. Clicking folder card in grid drills forward with level animation and resets scrollTop.
      await scrollTo(240);
      await dom.click(dom.container.querySelector(`.shelf-folder-card[data-folder-id="${F1}"]`)!);
      expect(pageAnims).toHaveLength(1);
      expect(scroller.scrollTop).toBe(0);

      // 2. Breadcrumb back drills out with level animation and restores prior scrollTop.
      await dom.click(dom.container.querySelector(".shelf-folder-path-back")!);
      expect(pageAnims).toHaveLength(2);
      expect(scroller.scrollTop).toBe(240);

      // 3. Sidebar folder clicks (root -> F1, F1 -> sibling F2, F2 -> All Books) are lateral: ZERO page animation & scrollTop = 0.
      pageAnims.length = 0;
      await scrollTo(180);
      await dom.click(dom.container.querySelector(`[data-sidebar-folder-id="${F1}"] .shelf-sidebar-tree-btn`)!);
      expect(pageAnims).toHaveLength(0);
      expect(scroller.scrollTop).toBe(0);

      await scrollTo(150);
      await dom.click(dom.container.querySelector(`[data-sidebar-folder-id="${F2}"] .shelf-sidebar-tree-btn`)!);
      expect(pageAnims).toHaveLength(0);
      expect(scroller.scrollTop).toBe(0);

      await scrollTo(120);
      await dom.click(dom.container.querySelector('[data-sidebar-entry="all-books"] .shelf-sidebar-all-btn')!);
      expect(pageAnims).toHaveLength(0);
      expect(scroller.scrollTop).toBe(0);

      // 4. Switching groupBy in nav rail dropdown is lateral: ZERO page animation & scrollTop = 0.
      await scrollTo(90);
      await dom.click(dom.container.querySelector(".shelf-folder-dropdown-btn")!);
      await dom.click(dom.container.querySelector('[data-group-mode="series"]')!);
      expect(pageAnims).toHaveLength(0);
      expect(scroller.scrollTop).toBe(0);

      // Return to folder mode laterally.
      await dom.click(dom.container.querySelector(".shelf-folder-dropdown-btn")!);
      await dom.click(dom.container.querySelector('[data-group-mode="folder"]')!);
      expect(pageAnims).toHaveLength(0);

      // 5. Switching custom shelves (CS1 -> CS2 with overlapping book c3 in a different index) produces ZERO page animation AND ZERO cross-shelf card FLIP.
      cardAnims.length = 0;
      await dom.click(dom.container.querySelector(`[data-sidebar-custom-shelf="${CS1}"] .shelf-sidebar-custom-btn`)!);
      expect(pageAnims).toHaveLength(0);
      expect(cardAnims).toEqual([]);

      await scrollTo(210);
      await dom.click(dom.container.querySelector(`[data-sidebar-custom-shelf="${CS2}"] .shelf-sidebar-custom-btn`)!);
      expect(pageAnims).toHaveLength(0);
      expect(cardAnims).toEqual([]);
      expect(scroller.scrollTop).toBe(0);
    } finally {
      await dom.dispose();
    }
  });

  it("P0-3: transient busy blocks actions without visually disabling header/sidebar/nav-rail buttons and preserves opacity: 1 CSS", async () => {
    const dom = createReactDomHarness();
    const b1 = book("a1", "第一册");
    const onImport = vi.fn();
    const onSelect = vi.fn();
    const onLock = vi.fn();
    const onScopeChange = vi.fn();
    const org: LibraryOrganization = {
      ...emptyOrganization(),
      folders: { [F1]: { name: { value: "轻小说", stamp: stamp(1) }, parentId: { value: null, stamp: stamp(2) } } },
    };

    try {
      await dom.render(createElement(ShelfView, baseProps([b1], {
        organization: org,
        busy: true,
        onImport,
        onScopeChange,
        shelfSwitch: {
          active: "library",
          spaces: ["private"],
          privateConfigured: true,
          onSelect,
          onLock,
        },
      })));

      expect(dom.container.querySelector(".shelf-shell.is-busy")).not.toBeNull();
      expect(dom.container.querySelector(".shelf-view.busy")).not.toBeNull();

      // Persistent chrome buttons must NOT flip into faded :disabled state on transient busy.
      const nonDisabledSelectors = [
        ".shelf-sidebar-all-btn",
        `[data-sidebar-folder-id="${F1}"] .shelf-sidebar-tree-btn`,
        '[data-sidebar-action="new-folder"]',
        '[data-sidebar-action="settings"]',
        ".shelf-sidebar-toggle-btn",
        ".shelf-search-trigger-btn",
        ".shelf-manage-toggle-btn",
        ".shelf-btn-primary",
        ".shelf-filter-btn",
        ".shelf-sort-select-container .shelf-select-btn",
      ];
      for (const selector of nonDisabledSelectors) {
        const btn = dom.container.querySelector<HTMLButtonElement>(selector);
        expect(btn, selector).not.toBeNull();
        expect(btn!.disabled, `${selector} should not flip disabled on transient busy`).toBe(false);
      }

      // Click handlers remain logic-gated during busy (preventing keyboard / programmatic re-entrancy).
      await dom.click(dom.container.querySelector(".shelf-btn-primary")!);
      await dom.click(dom.container.querySelector(`[data-sidebar-folder-id="${F1}"] .shelf-sidebar-tree-btn`)!);
      await dom.click(dom.container.querySelector('[data-sidebar-space="private"] .shelf-sidebar-space-btn')!);
      await dom.click(dom.container.querySelector(".shelf-manage-toggle-btn")!);
      await dom.click(dom.container.querySelector(".shelf-filter-btn")!);
      await dom.click(dom.container.querySelector('[data-sidebar-action="settings"]')!);

      expect(onImport).not.toHaveBeenCalled();
      expect(onScopeChange).not.toHaveBeenCalled();
      expect(onSelect).not.toHaveBeenCalled();
      expect(dom.container.querySelector(".shelf-view.selection-mode")).toBeNull();
      expect(dom.container.querySelector(".shelf-filter-layer:not(.is-prepared)")).toBeNull();
      expect(dom.container.querySelector(".shelf-settings-layer:not(.is-prepared)")).toBeNull();
    } finally {
      await dom.dispose();
    }

    const headerCss = readFileSync(resolve(process.cwd(), "src/ui/shelfView/shelfHeader.css"), "utf8");
    expect(headerCss).toMatch(/\.shelf-view\.busy\s*\{[^}]*opacity:\s*1;[^}]*pointer-events:\s*none;/);
    expect(headerCss).toContain(".shelf-shell.is-busy > .shelf-sidebar");
    expect(headerCss).toContain(".shelf-titlebar-integrated.is-busy");
  });

  it("P0-4: keeps ShelfView shell, sidebar, TitleBar portal, and prepared panels mounted across space switches while resetting transient state", async () => {
    const workspaceShellTsx = readFileSync(resolve(process.cwd(), "src/features/shelf/ShelfWorkspaceShell.tsx"), "utf8");
    expect(workspaceShellTsx).not.toContain('key={shelfSpaces.token ?? "library"}');
    expect(workspaceShellTsx).toContain('spaceToken={shelfSpaces.token ?? "library"}');

    setAppBuildSession({
      source: "desktop",
      buildInfo: { version: "0.2.7", edition: "core", protocolVersion: 1, target: "x86_64-pc-windows-msvc", profile: "debug", debug: true },
    });
    const dom = createReactDomHarness();
    (dom.window as unknown as Record<string, unknown>).__TAURI_INTERNALS__ = {};
    const b1 = book("lib1", "公开书");
    const b2 = book("priv1", "私密书");
    const pageAnims: Keyframe[][] = [];
    dom.define(dom.window.HTMLElement.prototype, "animate", {
      writable: true,
      value(this: HTMLElement, frames: Keyframe[]) {
        if (this.classList.contains("shelf-level-page")) pageAnims.push(frames);
        return { finished: Promise.resolve(), cancel() {} };
      },
    });

    const renderSpace = (kind: "library" | "private", token: string) => dom.render(
      createElement(
        "div",
        { className: "app" },
        createElement(TitleBar, { view: "shelf", title: "SeLis" }),
        createElement(ShelfView, baseProps(kind === "library" ? [b1] : [b2], {
          spaceToken: token,
          libraryServices: kind === "library",
          shelfSwitch: {
            active: kind,
            spaces: ["private"],
            privateConfigured: true,
            onSelect: () => {},
            onLock: () => {},
          },
        })),
      ),
    );

    try {
      await renderSpace("library", "library");

      const host = dom.container.querySelector(`#${SHELF_TITLEBAR_HOST_ID}`)!;
      const shellBefore = dom.container.querySelector(".shelf-shell")!;
      const sidebarBefore = dom.container.querySelector("aside.shelf-sidebar")!;
      const titlebarBefore = host.querySelector(".shelf-titlebar-integrated")!;
      const scroller = dom.container.querySelector<HTMLElement>(".shelf-view")!;

      // Build transient state in library space: open search + type query, open filter, scroll, enter selection mode.
      await dom.click(host.querySelector(".shelf-titlebar-search-btn")!);
      const input = host.querySelector<HTMLInputElement>(".shelf-quick-filter-input")!;
      Object.assign(input, { attachEvent() {}, detachEvent() {} });
      await dom.dispatch(input, new dom.window.Event("focusin", { bubbles: true }));
      Object.getOwnPropertyDescriptor(Object.getPrototypeOf(input), "value")!.set!.call(input, "公开");
      await dom.dispatch(input, new dom.window.Event("keyup", { bubbles: true }));
      expect(input.value).toBe("公开");

      await dom.click(dom.container.querySelector(".shelf-filter-btn")!);
      expect(dom.container.querySelector(".shelf-filter-layer:not(.is-prepared)")).not.toBeNull();

      await dom.click(host.querySelector(".shelf-titlebar-manage-btn")!);
      await dom.click(dom.container.querySelector('[data-book-id="lib1"]')!);
      expect(dom.container.querySelector(".shelf-view.selection-mode")).not.toBeNull();

      scroller.scrollTop = 260;
      await dom.dispatch(scroller, new dom.window.Event("scroll"));
      pageAnims.length = 0;

      // Switch to Private Space without unmounting ShelfView.
      await renderSpace("private", "private-session-1");

      expect(dom.container.querySelector(".shelf-shell")).toBe(shellBefore);
      expect(dom.container.querySelector("aside.shelf-sidebar")).toBe(sidebarBefore);
      expect(host.querySelector(".shelf-titlebar-integrated")).toBe(titlebarBefore);
      expect(dom.container.querySelector(".shelf-view.selection-mode")).toBeNull();
      expect(host.querySelector(".shelf-titlebar-search-anchor.is-expanded")).toBeNull();
      expect(host.querySelector<HTMLInputElement>(".shelf-quick-filter-input")?.value).toBe("");
      expect(scroller.scrollTop).toBe(0);
      expect(pageAnims).toHaveLength(0);
      expect(dom.container.querySelector('[data-book-id="priv1"]')).not.toBeNull();

      // Lock back to Library -> still the exact same shell/sidebar/titlebar DOM nodes.
      await renderSpace("library", "library");
      expect(dom.container.querySelector(".shelf-shell")).toBe(shellBefore);
      expect(dom.container.querySelector("aside.shelf-sidebar")).toBe(sidebarBefore);
      expect(host.querySelector(".shelf-titlebar-integrated")).toBe(titlebarBefore);
      expect(dom.container.querySelector('[data-book-id="lib1"]')).not.toBeNull();
    } finally {
      await dom.dispose();
    }
  });

  it("P0-4 (compact): resets mobile search open state and query in-place on space switch without unmounting mobile bar", async () => {
    setAppBuildSession({ source: "browser", edition: "core", debug: true });
    const dom = createReactDomHarness();
    const b1 = book("lib1", "公开书");
    const b2 = book("priv1", "私密书");

    const renderCompact = (kind: "library" | "private", token: string) => dom.render(
      createElement(ShelfView, baseProps(kind === "library" ? [b1] : [b2], {
        compact: true,
        spaceToken: token,
        libraryServices: kind === "library",
        shelfSwitch: {
          active: kind,
          spaces: ["private"],
          privateConfigured: true,
          onSelect: () => {},
          onLock: () => {},
        },
      })),
    );

    try {
      await renderCompact("library", "library");
      const mobileBarBefore = dom.container.querySelector(".shelf-normal-bar-mobile")!;
      await dom.click(dom.container.querySelector(".shelf-mobile-search-btn")!);
      expect(dom.container.querySelector(".shelf-search-row")).not.toBeNull();

      await renderCompact("private", "private-session-2");
      expect(dom.container.querySelector(".shelf-normal-bar-mobile")).toBe(mobileBarBefore);
      expect(dom.container.querySelector(".shelf-search-row")).toBeNull();
    } finally {
      await dom.dispose();
    }
  });

  it("P1-2: keeps desktop integrated brand & compact mobile bar mounted in-place across batch selection & mobile search with no shelf-bar-enter replay", async () => {
    const headerCss = readFileSync(resolve(process.cwd(), "src/ui/shelfView/shelfHeader.css"), "utf8");
    expect(headerCss).not.toContain("shelf-bar-enter");

    // 1. Desktop integrated TitleBar: brand & integrated shell stay continuously mounted across selection mode.
    setAppBuildSession({
      source: "desktop",
      buildInfo: { version: "0.2.7", edition: "core", protocolVersion: 1, target: "x86_64-pc-windows-msvc", profile: "debug", debug: true },
    });
    const desktopDom = createReactDomHarness();
    (desktopDom.window as unknown as Record<string, unknown>).__TAURI_INTERNALS__ = {};
    try {
      await desktopDom.render(createElement(
        "div",
        { className: "app" },
        createElement(TitleBar, { view: "shelf", title: "SeLis" }),
        createElement(ShelfView, baseProps([book("b1", "三体")])),
      ));
      const host = desktopDom.container.querySelector(`#${SHELF_TITLEBAR_HOST_ID}`)!;
      const integratedBefore = host.querySelector(".shelf-titlebar-integrated")!;
      const brandBefore = host.querySelector(".shelf-titlebar-brand")!;

      await desktopDom.click(host.querySelector(".shelf-titlebar-manage-btn")!);
      expect(host.querySelector(".shelf-titlebar-integrated.is-selection")).toBe(integratedBefore);
      expect(host.querySelector(".shelf-titlebar-brand")).toBe(brandBefore);
      expect(host.querySelector(".shelf-titlebar-selection-bar")).not.toBeNull();

      await desktopDom.click(host.querySelector(".shelf-selection-exit")!);
      expect(host.querySelector(".shelf-titlebar-integrated")).toBe(integratedBefore);
      expect(host.querySelector(".shelf-titlebar-brand")).toBe(brandBefore);
    } finally {
      await desktopDom.dispose();
    }

    // 2. Compact mobile bar: stays continuously mounted across mobile search & batch selection without opacity-0 class.
    setAppBuildSession({ source: "browser", edition: "core", debug: true });
    const mobileDom = createReactDomHarness();
    try {
      await mobileDom.render(createElement(ShelfView, baseProps([book("b1", "三体")], { compact: true })));
      const mobileBarBefore = mobileDom.container.querySelector(".shelf-normal-bar-mobile")!;
      const brandZoneBefore = mobileDom.container.querySelector(".shelf-brand-zone-zen")!;

      await mobileDom.click(mobileDom.container.querySelector(".shelf-mobile-search-btn")!);
      expect(mobileDom.container.querySelector(".shelf-normal-bar-mobile")).toBe(mobileBarBefore);
      expect(mobileDom.container.querySelector(".shelf-brand-zone-zen")).toBe(brandZoneBefore);
      expect(mobileBarBefore.classList.contains("is-search-active")).toBe(true);
      expect(mobileBarBefore.classList.contains("shelf-mobile-search-active")).toBe(false);

      await mobileDom.click(mobileDom.container.querySelector(".shelf-mobile-search-cancel")!);
      expect(mobileDom.container.querySelector(".shelf-normal-bar-mobile")).toBe(mobileBarBefore);
      expect(mobileDom.container.querySelector(".shelf-brand-zone-zen")).toBe(brandZoneBefore);
    } finally {
      await mobileDom.dispose();
    }
  });

  it("P0-4 privacy scrub: switching Private Space -> >120-book Library immediately clears cached facets, prepared filter DOM, and open book action menu", async () => {
    setAppBuildSession({ source: "browser", edition: "core", debug: true });
    const dom = createReactDomHarness();
    const privateBook: ShelfEntry = {
      ...book("priv-secret", "绝密私书"),
      creator: "绝密作者X",
      tags: ["绝密标签Y"],
    };
    const bigLibrary = Array.from({ length: 130 }, (_, i) => ({
      ...book(`lib-${i}`, `公开藏书 ${i}`),
      creator: `公开作者${i}`,
    }));

    const renderShelf = (isPrivate: boolean) => dom.render(createElement(
      ShelfView,
      baseProps(isPrivate ? [privateBook] : bigLibrary, {
        spaceToken: isPrivate ? "priv-tok-1" : "library",
        libraryServices: !isPrivate,
        shelfSwitch: {
          active: isPrivate ? "private" : "library",
          spaces: ["private"],
          privateConfigured: true,
          onSelect: () => {},
          onLock: () => {},
        },
      }),
    ));

    try {
      await renderShelf(true);
      // Open Filter in Private Space so prepared facets & lastFacetsRef populate with private metadata, then close.
      await dom.click(dom.container.querySelector(".shelf-filter-btn")!);
      expect(dom.container.textContent).toContain("绝密作者X");
      await dom.click(dom.container.querySelector(".shelf-filter-show")!);

      // Open book action menu on the private book before switching spaces.
      await dom.click(dom.container.querySelector('[data-book-id="priv-secret"] .shelf-card-more-btn')!);
      expect(dom.container.ownerDocument.querySelector(".shelf-action-popover, .shelf-action-sheet")).not.toBeNull();

      // Switch directly to 130-book Library (> EAGER_FACET_BOOK_LIMIT = 120):
      // Action menu must close immediately and ZERO private metadata may linger in DOM/facets before idle callback.
      await renderShelf(false);
      expect(dom.container.ownerDocument.querySelector(".shelf-action-popover, .shelf-action-sheet")).toBeNull();
      expect(dom.container.textContent).not.toContain("绝密作者X");
      expect(dom.container.textContent).not.toContain("绝密标签Y");

      // Opening Filter in Library computes fresh library facets with zero private leak.
      await dom.click(dom.container.querySelector(".shelf-filter-btn")!);
      expect(dom.container.textContent).toContain("公开作者0");
      expect(dom.container.textContent).not.toContain("绝密作者X");
    } finally {
      await dom.dispose();
    }
  });

  it("P0-3 keyboard & dock/resume guards: ShelfResumeStage and ShelfBatchDock avoid transient busy disabled fade while blocking clicks and Enter/Space", async () => {
    setAppBuildSession({ source: "browser", edition: "core", debug: true });
    vi.stubGlobal("localStorage", {
      getItem: (key: string) => (key === "epub_shelf_resume_collapsed" ? "false" : null),
      setItem: () => {},
    });
    const dom = createReactDomHarness();
    const onOpen = vi.fn();
    const onApplyOrganization = vi.fn(async () => {});
    const readingBooks = [
      { ...book("r1", "在读一"), progressPct: 35, lastReadAtMs: 5000 },
      { ...book("r2", "在读二"), progressPct: 20, lastReadAtMs: 4000 },
    ];

    try {
      await dom.render(createElement(ShelfView, baseProps(readingBooks, {
        busy: true,
        onOpen,
        onApplyOrganization,
      })));

      // ShelfResumeStage buttons must NOT flip visually disabled on transient busy.
      const resumeBtn = dom.container.querySelector<HTMLButtonElement>(".shelf-btn-resume")!;
      const recentCard = dom.container.querySelector<HTMLButtonElement>(".shelf-resume-recent-card")!;
      expect(resumeBtn).not.toBeNull();
      expect(resumeBtn.disabled).toBe(false);
      expect(recentCard.disabled).toBe(false);

      // Both pointer clicks and global Enter/Space shortcuts must be blocked while busy.
      await dom.click(resumeBtn);
      await dom.click(recentCard);
      await dom.key(dom.window, "Enter");
      await dom.key(dom.window, " ");
      expect(onOpen).not.toHaveBeenCalled();

      // Enter selection mode while not busy, select a book, then pulse busy: true.
      await dom.render(createElement(ShelfView, baseProps(readingBooks, {
        busy: false,
        onOpen,
        onApplyOrganization,
      })));
      await dom.click(dom.container.querySelector(".shelf-manage-toggle-btn")!);
      await dom.click(dom.container.querySelector('[data-book-id="r1"]')!);

      await dom.render(createElement(ShelfView, baseProps(readingBooks, {
        busy: true,
        onOpen,
        onApplyOrganization,
      })));
      const dock = dom.container.querySelector(".shelf-floating-batch-dock")!;
      expect(dock.classList.contains("is-busy")).toBe(true);
      const favBtn = dock.querySelector<HTMLButtonElement>('.shelf-batch-action-btn[title="加入收藏"]')!;
      const deleteBtn = dock.querySelector<HTMLButtonElement>(".shelf-batch-action-btn.danger")!;
      expect(favBtn.disabled).toBe(false);
      expect(deleteBtn.disabled).toBe(false);

      // Clicking dock actions while busy is gated (no org write, no delete dialog).
      await dom.click(favBtn);
      await dom.click(deleteBtn);
      expect(onApplyOrganization).not.toHaveBeenCalled();
      expect(dom.container.querySelector(".shelf-confirm")).toBeNull();
    } finally {
      await dom.dispose();
      vi.unstubAllGlobals();
    }
  });
});
