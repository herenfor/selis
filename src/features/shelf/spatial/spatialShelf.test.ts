import { createElement } from "react";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { customThemeKey } from "../../../config/customThemes";
import { createReactDomHarness } from "../../../test/reactDomHarness";
import { ShelfView, type ShelfViewProps } from "../../../ui/ShelfView";
import type { ShelfEntry } from "../../../ui/shelf";
import { SpatialShelfEngine } from "./spatialEngine";
import {
  DEFAULT_SPATIAL_PREFS, SAFE_PERSIST_MAX_SPLATS, computeSplatAllocation,
  loadSpatialPrefs, resolveSpatialTheme, saveSpatialPrefs, splitTitle,
} from "./spatialTypes";

vi.mock("./spatialEngine");

beforeEach(() => {
  const values = new Map<string, string>();
  vi.stubGlobal("localStorage", {
    getItem: (key: string) => values.get(key) ?? null,
    setItem: (key: string, value: string) => values.set(key, value),
  });
});
afterEach(() => {
  vi.unstubAllGlobals();
  vi.clearAllMocks();
});

describe("spatial shelf model", () => {
  it("preserves the full light novel title and extracts volume tags", () => {
    const title = "转生到异世界以后".repeat(5) + "的故事";
    expect(title).toHaveLength(43);
    expect(splitTitle(title)).toEqual([title, ""]);
    expect(splitTitle(`${title}（04）`)).toEqual([title, "04"]);
    expect(splitTitle("A tale vol.12")).toEqual(["A tale", "vol.12"]);
    expect(splitTitle("山海 01")).toEqual(["山海", "01"]);
    expect(splitTitle("山海 01 序章")).toEqual(["山海 序章", "01"]);
    expect(splitTitle("1984")).toEqual(["1984", ""]);
  });

  it.each([[28_000, 4480, 17], [500_000, 80_000, 73], [5_000_000, 220_000, 247]])(
    "allocates the %i particles across the landscape and 50 book slots", (count, mountain, layers) => {
      expect(computeSplatAllocation(count)).toEqual({
        mountain, layers, perBook: (count - mountain) / 50, vboMB: count * 28 / 1024 ** 2,
      });
    },
  );

  it("caps the cold start budget without limiting the live preference", () => {
    const prefs = { ...DEFAULT_SPATIAL_PREFS, splats: 5_000_000, highPerf: true };
    saveSpatialPrefs(prefs);
    expect(loadSpatialPrefs()).toEqual({ ...prefs, splats: SAFE_PERSIST_MAX_SPLATS });
    expect(prefs.splats).toBe(5_000_000);
    localStorage.setItem("epub_shelf_spatial_prefs", '{"splats":100,"highPerf":true}');
    expect(loadSpatialPrefs()).toEqual(DEFAULT_SPATIAL_PREFS);
  });

  it("matches built-in themes and projects custom paper colors", () => {
    for (const theme of ["light", "dark", "sepia", "gray"] as const) expect(resolveSpatialTheme(theme)).toBe(theme);
    const paper = (background: string) => customThemeKey({ background, foreground: "#ffffff", accent: "#33ccff" });
    expect(resolveSpatialTheme(paper("#101010"))).toBe("dark");
    expect(resolveSpatialTheme(paper("#535353"))).toBe("gray");
    expect(resolveSpatialTheme(paper("#ffe9ce"))).toBe("sepia");
    expect(resolveSpatialTheme(paper("#eeeeff"))).toBe("light");
  });
});

function entry(id: string, time: number): ShelfEntry {
  return {
    id, title: id, creator: "作者", contentHash: id, fileName: `${id}.epub`, fileSize: 2048, coverMime: "",
    addedAtMs: time, lastReadAtMs: 0, spineIndex: 0, page: 0, anchorIndex: null, anchorRatio: null, progressPct: 0, isNew: false,
  };
}

function shelfProps(): ShelfViewProps {
  const stamp = { counter: 1, deviceId: "test" };
  return {
    entries: [entry("root", 1), entry("filed", 2)],
    organization: {
      schemaVersion: 2,
      folders: {
        outer: { name: { value: "文学", stamp } },
        inner: { name: { value: "诗集", stamp }, parentId: { value: "outer", stamp } },
      },
      books: { filed: { folderId: { value: "inner", stamp } } },
    },
    busy: false, theme: "light", onThemeChange: vi.fn(), onOpen: vi.fn(), onImport: vi.fn(), onImportArchive: vi.fn(),
    onDelete: vi.fn(), onDeleteMany: vi.fn(),
  };
}

describe("spatial shelf integration", () => {
  it("distinguishes pan, orbit and stationary right-click without selecting after a drag", async () => {
    const dom = createReactDomHarness({ resizeObserver: true, matchMedia: () => false });
    vi.mocked(SpatialShelfEngine.isSupported).mockReturnValue({} as WebGL2RenderingContext);
    localStorage.setItem("epub_shelf_view_mode", "spatial");
    try {
      await dom.render(createElement(ShelfView, shelfProps()));
      await dom.run(() => vi.dynamicImportSettled());
      const engine = vi.mocked(SpatialShelfEngine).mock.instances[0];
      vi.mocked(engine.hitTest).mockReturnValue(0);
      const canvas = dom.container.querySelector("canvas")!;
      dom.define(canvas, "setPointerCapture", { value: vi.fn() });
      const drag = async (button: number, dx: number, modifiers = {}) => {
        const fire = (type: string, x: number) => dom.dispatch(canvas, Object.assign(new dom.window.Event(type, { bubbles: true }), {
          pointerType: "mouse", pointerId: 1, button, clientX: x, clientY: 100, ...modifiers,
        }));
        await fire("pointerdown", 100);
        if (button === 2) await fire("contextmenu", 100);
        await fire("pointermove", 100 + dx);
        await fire("pointerup", 100 + dx);
        if (button === 0) await fire("click", 100 + dx);
      };
      await drag(0, 10);
      await drag(2, 11);
      expect(engine.orbit).toHaveBeenCalledWith(10, 0);
      expect(engine.pan).toHaveBeenCalledWith(11, 0, false);
      dom.define(engine, "zoomed", { value: true });
      await drag(0, 12);
      await drag(0, 13, { shiftKey: true });
      await drag(0, 14, { altKey: true });
      await drag(2, 15);
      expect(engine.pan).toHaveBeenCalledWith(12, 0, false);
      expect(engine.pan).toHaveBeenCalledWith(13, 0, false);
      expect(engine.orbit).toHaveBeenCalledWith(14, 0);
      expect(engine.orbit).toHaveBeenCalledWith(15, 0);
      expect(engine.select).not.toHaveBeenCalled();
      expect(document.querySelector(".shelf-action-popover")).toBeNull();
      await drag(2, 0);
      expect(document.querySelector(".shelf-action-popover")).not.toBeNull();
    } finally { await dom.dispose(); }
  });

  it("persists the view and offers the grid when WebGL 2 is unavailable", async () => {
    const dom = createReactDomHarness();
    vi.mocked(SpatialShelfEngine.isSupported).mockReturnValue(null);
    try {
      await dom.render(createElement(ShelfView, shelfProps()));
      expect(SpatialShelfEngine.isSupported).not.toHaveBeenCalled();
      await dom.click(dom.container.querySelectorAll(".shelf-view-toggle-btn")[2]);
      await dom.run(() => vi.dynamicImportSettled());
      expect(localStorage.getItem("epub_shelf_view_mode")).toBe("spatial");
      expect(dom.container.textContent).toContain("WebGL 2");
      await dom.click(dom.container.querySelector(".spatial-unsupported button")!);
      expect(localStorage.getItem("epub_shelf_view_mode")).toBe("grid");
      expect(dom.container.querySelector(".shelf-grid")).not.toBeNull();
    } finally { await dom.dispose(); }
  });

  it("includes filed books in sorted root results, uses the real reader and switches to grid for selection", async () => {
    const dom = createReactDomHarness({ resizeObserver: true, matchMedia: () => false });
    vi.mocked(SpatialShelfEngine.isSupported).mockReturnValue({} as WebGL2RenderingContext);
    localStorage.setItem("epub_shelf_view_mode", "spatial");
    const props = shelfProps();
    try {
      await dom.render(createElement(ShelfView, props));
      await dom.run(() => vi.dynamicImportSettled());
      const models = () => vi.mocked(SpatialShelfEngine.prototype.setBooks).mock.lastCall![0];
      expect(models().map(book => [book.id, book.folderName])).toEqual([["filed", "诗集"], ["root", ""]]);
      expect(dom.container.querySelector(".spatial-dock h2")?.getAttribute("title")).toBe("filed");
      expect(dom.container.querySelector(".spatial-dock p")?.textContent).toBe("诗集 · 作者 · 0%");
      await dom.click(dom.container.querySelector(".spatial-dock .spatial-primary")!);
      expect(props.onOpen).toHaveBeenCalledWith("filed");
      await dom.render(createElement(ShelfView, { ...props, scope: { type: "folder", folderId: "outer" } }));
      expect(models().map(book => book.id)).toEqual(["filed"]);
      await dom.render(createElement(ShelfView, props));
      await dom.click(dom.container.querySelector(".shelf-manage-toggle-btn")!);
      expect(dom.container.querySelector(".spatial-stage")).toBeNull();
      await dom.click(dom.container.querySelector('.shelf-grid [data-book-id="root"]')!);
      expect(dom.container.querySelector(".shelf-floating-batch-dock")?.textContent).toContain("已选 1 本");
      expect(localStorage.getItem("epub_shelf_view_mode")).toBe("spatial");
    } finally { await dom.dispose(); }
  });
});
