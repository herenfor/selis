import { createElement } from "react";
import { afterEach, describe, expect, it, vi } from "vitest";
import * as runtimeCapabilities from "../../platform/runtimeCapabilities";
import { createReactDomHarness } from "../../test/reactDomHarness";
import { emptyOrganization } from "../../ui/libraryOrganization";
import { buildShelfFilterFacets, type ShelfEntry, type ShelfFilterFacets } from "../../ui/shelf";
import { EMPTY_SHELF_FILTERS, ShelfFilterPanel, type ShelfFilterPanelProps } from "../../ui/ShelfFilterPanel";
import { ShelfSettingsPage, type ShelfSettingsPageProps } from "../../ui/ShelfSettingsPage";
import { ShelfBrand } from "../../ui/shelfView/chrome";
import type { ShelfStatusTab } from "../../ui/shelfView/types";
import { EAGER_FACET_BOOK_LIMIT, useShelfDataProjection, type ShelfData } from "../../ui/shelfView/useShelfDataProjection";
import {
  enqueueThumbnailLoad,
  loadThumbnailAsset,
  thumbnailDerivationQueue,
  thumbnailTaskQueue,
  type ThumbnailAsset,
  type ThumbnailDescriptor,
  type ThumbnailProvider,
} from "../../ui/thumbnail";
import { SidebarMotionController } from "./sidebarMotion";

function makeEntry(index: number): ShelfEntry {
  const id = `book-${index}`;
  return {
    id,
    contentHash: `hash-${index}`,
    title: `测试书籍 ${index}`,
    creator: `作者 ${index % 25}`,
    language: index % 2 === 0 ? "zh-CN" : "ja",
    fileName: `${id}.epub`,
    fileSize: 1024,
    coverMime: "image/jpeg",
    addedAtMs: 1_700_000_000_000 - index * 1_000,
    lastReadAtMs: 0,
    spineIndex: 0,
    page: 0,
    progressPct: 0,
    anchorIndex: null,
    anchorRatio: null,
    isNew: false,
    tags: [`标签 ${index % 10}`],
  };
}

function makeSettingsProps(overrides: Partial<ShelfSettingsPageProps> = {}): ShelfSettingsPageProps {
  return {
    open: false,
    prepared: true,
    presentation: "dialog",
    busy: false,
    bookCount: 10,
    theme: "light",
    uiScale: 1,
    onThemeChange: () => {},
    onImportArchive: () => {},
    onExportArchive: () => {},
    onClose: () => {},
    ...overrides,
  };
}

function makeFilterProps(
  facets: ShelfFilterFacets,
  overrides: Partial<ShelfFilterPanelProps> = {},
): ShelfFilterPanelProps {
  return {
    open: false,
    prepared: true,
    presentation: "popover",
    filters: EMPTY_SHELF_FILTERS,
    facets,
    matchingCount: 10,
    onFiltersChange: () => {},
    onClose: () => {},
    ...overrides,
  };
}

describe("2D shelf cold-start & weak-CPU performance guarantees", () => {
  afterEach(() => {
    vi.restoreAllMocks();
    vi.unstubAllGlobals();
  });

  it("skips re-rendering hidden prepared ShelfSettingsPage during closed parent updates and renders fresh props immediately on open", async () => {
    const dom = createReactDomHarness({ animationFrames: 16 });
    const capSpy = vi.spyOn(runtimeCapabilities, "getRuntimeCapabilities");
    try {
      await dom.render(createElement(ShelfSettingsPage, makeSettingsProps({ bookCount: 0, busy: false })));
      // Let the 2-frame prepared warmup settle to inert rest.
      await dom.run(() => new Promise((r) => setTimeout(r, 50)));
      expect(dom.container.querySelector(".shelf-settings-layer.is-prepared")).not.toBeNull();
      expect(dom.container.querySelector('[role="dialog"]')).toBeNull();

      capSpy.mockClear();

      // Simulate repeated shelf interactions (tab switches, search keystrokes, busy toggles, fresh callbacks)
      // while Settings remains closed & prepared.
      for (let i = 1; i <= 5; i++) {
        await dom.render(createElement(ShelfSettingsPage, makeSettingsProps({
          bookCount: i * 100,
          busy: i % 2 === 1,
          initialSection: i % 2 === 0 ? "data" : "about",
          onClose: () => {},
          onThemeChange: () => {},
        })));
      }
      expect(capSpy).toHaveBeenCalledTimes(0);

      // Flipping open -> true immediately renders with fresh props (Data section + updated bookCount=500).
      await dom.render(createElement(ShelfSettingsPage, makeSettingsProps({
        open: true,
        bookCount: 500,
        busy: false,
        initialSection: "data",
      })));
      expect(capSpy.mock.calls.length).toBeGreaterThanOrEqual(1);
      expect(dom.container.querySelector('[role="dialog"]')).not.toBeNull();
      expect(dom.container.querySelector(".shelf-settings-head h2")?.textContent).toBe("数据与备份");
      const exportRow = [...dom.container.querySelectorAll<HTMLButtonElement>(".shelf-settings-row")]
        .find((el) => el.textContent?.includes("导出存档"));
      expect(exportRow?.disabled).toBe(false);
    } finally {
      await dom.dispose();
    }
  });

  it("skips re-rendering hidden prepared ShelfFilterPanel during closed parent updates and renders fresh facets/counts on open", async () => {
    const dom = createReactDomHarness({ animationFrames: 16 });
    const initialFacets = buildShelfFilterFacets([makeEntry(0)]);
    const updatedFacets = buildShelfFilterFacets([
      { ...makeEntry(1), creator: "新鲜作者" },
      { ...makeEntry(2), creator: "新鲜作者" },
    ]);
    let facetReads = 0;
    const trackFacets = (raw: ShelfFilterFacets): ShelfFilterFacets => new Proxy(raw, {
      get(target, prop, receiver) {
        if (prop === "authors") facetReads += 1;
        return Reflect.get(target, prop, receiver);
      },
    });

    try {
      await dom.render(createElement(ShelfFilterPanel, makeFilterProps(trackFacets(initialFacets), { matchingCount: 1 })));
      await dom.run(() => new Promise((r) => setTimeout(r, 50)));
      expect(dom.container.querySelector(".shelf-filter-layer.is-prepared")).not.toBeNull();
      expect(facetReads).toBeGreaterThan(0);

      facetReads = 0;
      for (let i = 1; i <= 5; i++) {
        await dom.render(createElement(ShelfFilterPanel, makeFilterProps(trackFacets(updatedFacets), {
          matchingCount: i * 17,
          onFiltersChange: () => {},
          onClose: () => {},
        })));
      }
      // Hidden closed filter panel must perform zero re-renders during unrelated shelf clicks.
      expect(facetReads).toBe(0);

      // Opening immediately renders the latest facets and matchingCount.
      await dom.render(createElement(ShelfFilterPanel, makeFilterProps(trackFacets(updatedFacets), {
        open: true,
        matchingCount: 42,
      })));
      expect(facetReads).toBeGreaterThan(0);
      expect(dom.container.querySelector('[role="dialog"]')).not.toBeNull();
      expect(dom.container.querySelector(".shelf-filter-show")?.textContent).toContain("42");
      expect(dom.container.textContent).toContain("新鲜作者");
    } finally {
      await dom.dispose();
    }
  });

  it("skips re-rendering ShelfBrand's hidden prepared space menu while closed and reflects fresh shelves immediately on open", async () => {
    const dom = createReactDomHarness({ animationFrames: 16 });
    try {
      await dom.render(createElement(ShelfBrand, {
        disabled: false,
        prepared: true,
        customShelves: {
          shelves: [{ id: "cs-1", name: "初始书架", kind: "manual", count: 3 }],
          activeId: null,
          libraryCount: 10,
          onSelectLibrary: () => {},
          onSelectShelf: () => {},
        },
      }));
      await dom.run(() => new Promise((r) => setTimeout(r, 50)));
      expect(dom.container.querySelector(".shelf-space-menu.is-prepared")).not.toBeNull();

      // Updating libraryCount & custom shelves while menu stays closed skips hidden menu DOM reconciliation.
      await dom.render(createElement(ShelfBrand, {
        disabled: false,
        prepared: true,
        customShelves: {
          shelves: [
            { id: "cs-1", name: "初始书架", kind: "manual", count: 3 },
            { id: "cs-2", name: "新添加书架", kind: "smart", count: 9 },
          ],
          activeId: null,
          libraryCount: 500,
          onSelectLibrary: () => {},
          onSelectShelf: () => {},
        },
      }));
      expect(dom.container.querySelector('[data-custom-shelf="cs-2"]')).toBeNull();

      // Opening the menu immediately renders the latest shelves and count.
      await dom.click(dom.container.querySelector(".shelf-space-switch")!);
      expect(dom.container.querySelector('[data-custom-shelf="cs-2"]')).not.toBeNull();
      expect(dom.container.querySelector(".shelf-space-menu")?.textContent).toContain("500");
    } finally {
      await dom.dispose();
    }
  });

  it("sidebarMotion.warmup() warms only bounded structural layers (<= 4) and never promotes 32 shelf cards or 12 sidebar items", async () => {
    const dom = createReactDomHarness();
    const animTargets: Element[] = [];
    const installAnimate = (el: Element) => {
      (el as unknown as { animate: unknown }).animate = () => {
        animTargets.push(el);
        return { finished: Promise.resolve(), cancel() {} };
      };
    };
    try {
      const sidebar = dom.window.document.createElement("aside");
      sidebar.className = "shelf-sidebar is-collapsed";
      const activeBar = dom.window.document.createElement("span");
      activeBar.className = "shelf-sidebar-active-bar";
      sidebar.appendChild(activeBar);
      for (let i = 0; i < 16; i++) {
        const item = dom.window.document.createElement("div");
        item.setAttribute("data-sidebar-item", "");
        sidebar.appendChild(item);
      }

      const main = dom.window.document.createElement("div");
      const scroller = dom.window.document.createElement("div");
      dom.rect(scroller, { left: 0, top: 0, width: 1280, height: 800 });
      for (let i = 0; i < 40; i++) {
        const card = dom.window.document.createElement("div");
        card.className = "shelf-card";
        dom.rect(card, { left: 20 + (i % 8) * 140, top: 20 + Math.floor(i / 8) * 120, width: 120, height: 160 });
        scroller.appendChild(card);
      }
      main.appendChild(scroller);
      const scrim = dom.window.document.createElement("div");
      scrim.className = "shelf-sidebar-scrim";
      dom.container.append(sidebar, main, scrim);

      installAnimate(dom.container);
      for (const el of dom.container.querySelectorAll("*")) installAnimate(el);

      const controller = new SidebarMotionController();
      try {
        controller.warmup(sidebar, main, scrim, scroller);
        expect(animTargets.length).toBeLessThanOrEqual(4);
        expect(animTargets).toEqual([sidebar, activeBar, main, scrim]);
        expect(animTargets.some((el) => el.classList.contains("shelf-card"))).toBe(false);
        expect(animTargets.some((el) => el.hasAttribute("data-sidebar-item"))).toBe(false);
      } finally {
        controller.dispose();
      }
    } finally {
      await dom.dispose();
    }
  });

  it("thumbnail.ts bounds concurrent deriveThumbnail runs to <= 2 across 8 uncached covers while cached reads run at concurrency 4", async () => {
    expect(thumbnailTaskQueue.concurrency).toBe(4);
    expect(thumbnailDerivationQueue.concurrency).toBe(2);

    const createObjectURL = vi.fn(() => "blob:source");
    const revokeObjectURL = vi.fn();
    vi.stubGlobal("URL", { createObjectURL, revokeObjectURL });

    let activeDerives = 0;
    let maxActiveDerives = 0;
    vi.stubGlobal("createImageBitmap", async () => {
      activeDerives += 1;
      maxActiveDerives = Math.max(maxActiveDerives, activeDerives);
      await new Promise((r) => setTimeout(r, 15));
      activeDerives -= 1;
      return { width: 120, height: 180, close() {} };
    });
    vi.stubGlobal("OffscreenCanvas", undefined);
    vi.stubGlobal("document", {
      createElement: () => ({
        width: 0,
        height: 0,
        getContext: () => ({ drawImage() {} }),
        toBlob(cb: BlobCallback, mime?: string) {
          cb(new Blob(["thumb"], { type: mime || "image/jpeg" }));
        },
      }),
    });

    const sampleAsset: ThumbnailAsset = { bytes: new Uint8Array([0xff, 0xd8, 0xff, 0xd9]), mime: "image/jpeg" };
    const uncachedProvider: ThumbnailProvider = {
      async readCachedThumbnail() {
        return null;
      },
      async readSourceCover() {
        return sampleAsset;
      },
      async writeDerivedThumbnail() {},
    };

    const descriptors: ThumbnailDescriptor[] = Array.from({ length: 8 }, (_, i) => ({
      id: `uncached-${i}`,
      contentHash: `hash-${i}`,
      coverMime: "image/jpeg",
    }));

    // Enqueue 8 uncached covers simultaneously through enqueueThumbnailLoad -> derivation stays <= 2.
    const derivedResults = await Promise.all(
      descriptors.map((desc) => enqueueThumbnailLoad(uncachedProvider, desc, new AbortController().signal)),
    );
    expect(derivedResults).toHaveLength(8);
    expect(derivedResults.every((asset) => asset !== null && asset.bytes.byteLength > 0)).toBe(true);
    expect(maxActiveDerives).toBe(2);

    // Direct loadThumbnailAsset bursts also enforce the concurrency-2 derivation cap.
    maxActiveDerives = 0;
    await Promise.all(
      descriptors.map((desc) => loadThumbnailAsset(uncachedProvider, desc, new AbortController().signal)),
    );
    expect(maxActiveDerives).toBe(2);

    // Cached reads remain fast at concurrency 4.
    let activeCachedReads = 0;
    let maxActiveCachedReads = 0;
    const cachedProvider: ThumbnailProvider = {
      async readCachedThumbnail() {
        activeCachedReads += 1;
        maxActiveCachedReads = Math.max(maxActiveCachedReads, activeCachedReads);
        await new Promise((r) => setTimeout(r, 15));
        activeCachedReads -= 1;
        return sampleAsset;
      },
      async readSourceCover() {
        throw new Error("cached hit should never read source cover");
      },
      async writeDerivedThumbnail() {},
    };

    const cachedResults = await Promise.all(
      descriptors.map((desc) => enqueueThumbnailLoad(cachedProvider, desc, new AbortController().signal)),
    );
    expect(cachedResults).toHaveLength(8);
    expect(maxActiveCachedReads).toBe(4);
  });

  it("useShelfDataProjection defers facet computation for > 120 books when filter is closed, and computes immediately when filterOpen is true", async () => {
    expect(EAGER_FACET_BOOK_LIMIT).toBe(120);
    const dom = createReactDomHarness();
    const idleCallbacks: Array<() => void> = [];
    let nextIdleId = 1;
    const activeIdleIds = new Map<number, () => void>();
    dom.define(dom.window, "requestIdleCallback", {
      writable: true,
      value: (cb: () => void) => {
        const id = nextIdleId++;
        idleCallbacks.push(cb);
        activeIdleIds.set(id, cb);
        return id;
      },
    });
    dom.define(dom.window, "cancelIdleCallback", {
      writable: true,
      value: (id: number) => {
        activeIdleIds.delete(id);
      },
    });

    const books = Array.from({ length: 150 }, (_, i) => makeEntry(i));
    let latest!: ShelfData;
    function Harness({ filterOpen, entries }: { filterOpen: boolean; entries: ShelfEntry[] }) {
      latest = useShelfDataProjection({
        entries,
        organization: emptyOrganization(),
        scope: { type: "root" },
        customShelfBooks: null,
        viewMode: "grid",
        spatial: false,
        canOrganize: true,
        filterOpen,
        statusTab: "all" as ShelfStatusTab,
        setStatusTab: () => {},
      });
      return createElement("div");
    }

    try {
      // Closed filter with 150 (> 120) books: facets stay deferred (not synchronously computed during render).
      await dom.render(createElement(Harness, { filterOpen: false, entries: books }));
      expect(latest.filterFacets.authors.options).toHaveLength(0);
      expect(idleCallbacks.length).toBeGreaterThanOrEqual(1);

      // Running the scheduled idle callback populates facets asynchronously.
      await dom.run(() => {
        for (const cb of activeIdleIds.values()) cb();
        activeIdleIds.clear();
      });
      expect(latest.filterFacets.authors.options).toHaveLength(25);

      // Fresh mount with filterOpen === true and 150 books computes facets synchronously right away.
      await dom.render(null);
      idleCallbacks.length = 0;
      activeIdleIds.clear();
      await dom.render(createElement(Harness, { filterOpen: true, entries: books }));
      expect(latest.filterFacets.authors.options).toHaveLength(25);
      expect(idleCallbacks).toHaveLength(0);
    } finally {
      await dom.dispose();
    }
  });
});
