import { createElement } from "react";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { customThemeKey } from "../../../config/customThemes";
import { createReactDomHarness } from "../../../test/reactDomHarness";
import { ShelfView, type ShelfViewProps } from "../../../ui/ShelfView";
import type { ShelfEntry } from "../../../ui/shelf";
import { legacyThumbnailProvider } from "../../../ui/thumbnail";
import { SpatialShelfEngine } from "./spatialEngine";
import { fillLandscapeRange } from "./spatialLandscape";
import { SOLID_VERTEX, buildShelfMesh } from "./spatialShaders";
import {
  DEFAULT_SPATIAL_PREFS, SAFE_PERSIST_MAX_SPLATS, SPLAT_STRIDE, buildSpatialBookModel, computeSplatAllocation,
  loadSpatialPrefs, resolveSpatialTheme, saveSpatialPrefs, splitTitle,
} from "./spatialTypes";

vi.mock("./spatialEngine");
vi.mock("./spatialAtlas");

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

  it.each([
    [2_000, 800, 4], [28_000, 9_388, 15], [300_000, 148_189, 44],
    [1_000_000, 586_392, 73], [5_000_000, 3_600_000, 134], [10_000_000, 7_200_000, 189],
  ])(
    "allocates the %i particles across the landscape and 50 book slots", (count, mountain, layers) => {
      expect(computeSplatAllocation(count)).toEqual({
        mountain, layers, perBook: (count - mountain) / 50, vboMB: count * 32 / 1024 ** 2,
      });
    },
  );

  it("streams the same landscape in painter's order across chunk boundaries", () => {
    expect(SPLAT_STRIDE).toBe(8);
    const { mountain } = computeSplatAllocation(28_000);
    const points = new Float32Array(mountain * SPLAT_STRIDE);
    expect(fillLandscapeRange(points, 0, mountain, mountain)).toBe(points.length);
    const chunk = new Float32Array(127 * SPLAT_STRIDE);
    for (let i = 0; i < mountain; i += 127) {
      const end = Math.min(i + 127, mountain);
      const written = fillLandscapeRange(chunk, i, end, mountain);
      expect(chunk.subarray(0, written)).toEqual(points.subarray(i * SPLAT_STRIDE, end * SPLAT_STRIDE));
    }
    const depths = points.filter((_, i) => i % SPLAT_STRIDE === 2);
    const kinds = points.filter((_, i) => i % SPLAT_STRIDE === 4);
    expect(depths.every((z, i) => !i || z > depths[i - 1])).toBe(true);
    expect(new Set(kinds)).toEqual(new Set([-1, -2, -3, -4, -5, -6, -7, -8, -9]));
    expect(points.every(Number.isFinite)).toBe(true);
    const rings = kinds.filter(kind => kind === -9);
    expect(rings.length / kinds.filter(kind => kind === -5 || kind === -9).length).toBeCloseTo(0.25, 2);
    expect(kinds.filter(kind => kind === -8).length / mountain).toBeCloseTo(0.025, 3);
    expect(new Set(points.filter((_, i) => i % SPLAT_STRIDE === 0 && points[i + 4] === -9)).size).toBe(4);
  });

  it("retains distinct lake depths in the 10M float buffer", () => {
    const { mountain } = computeSplatAllocation(10_000_000);
    const start = Math.floor(mountain * 0.9);
    const lake = new Float32Array(128 * SPLAT_STRIDE);
    fillLandscapeRange(lake, start, start + 128, mountain);
    const depths = lake.filter((_, i) => i % SPLAT_STRIDE === 2);
    expect(new Set(depths).size).toBe(128);
  });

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

  it("binds bookmark ribbons strictly to real bookmarks without decorative progress ribbons", () => {
    expect(SOLID_VERTEX).toContain("(kind==4. && detail.y<=0.)");
    expect(SOLID_VERTEX).not.toContain("(kind==4. && b.progress<=0.)");
    const { data, ranges } = buildShelfMesh();
    const [offset, count] = ranges.markers;
    const kinds = new Set(Array.from({ length: count }, (_, i) => data[(offset + i) * 9 + 8]));
    expect(kinds).toEqual(new Set([4, 20, 21, 22]));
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
  it("keeps selection through wheel easing and pan, tracking books under a stationary pointer", async () => {
    const { SpatialShelfEngine: Engine } = await vi.importActual<typeof import("./spatialEngine")>("./spatialEngine");
    const dom = createReactDomHarness();
    const raf = vi.fn<(frame: FrameRequestCallback) => number>();
    vi.stubGlobal("requestAnimationFrame", raf);
    vi.stubGlobal("cancelAnimationFrame", vi.fn());
    const canvas = document.createElement("canvas");
    dom.define(Object.getPrototypeOf(canvas), "getContext", { value: () => ({ fillText: vi.fn(), fillRect: vi.fn() }) });
    // Keep the real camera, row mounting and ray intersections. Only GPU calls are inert.
    const uniform4f = vi.fn();
    const gl = new Proxy<Partial<WebGL2RenderingContext>>({
      NO_ERROR: 0, getError: () => 0, getParameter: () => 4096, isContextLost: () => false,
      getUniformLocation: (_, name) => name, uniform4f,
    }, {
      get: (target, key) => Reflect.get(target, key) ?? (() => true),
    }) as WebGL2RenderingContext;
    const change = vi.fn();
    const telemetry = vi.fn();
    const engine = new Engine(canvas, gl, legacyThumbnailProvider, { ...DEFAULT_SPATIAL_PREFS, cam: "covers" }, "light", {
      onSelectionChange: change, onTelemetry: telemetry, onToast: vi.fn(), onPrefsAdjusted: vi.fn(),
    });
    try {
      engine.setViewport(1200, 900, 120);
      engine.setBooks(Array.from({ length: 70 }, (_, i) => buildSpatialBookModel(entry(String(i), i), i, false, "")));
      const frame = raf.mock.lastCall![0];
      frame(10);
      const pointer = { x: 540, y: 480 };
      const underPointer = () => engine.hitTest(pointer.x, pointer.y);
      engine.setPointer(pointer);
      const hovered = underPointer();
      expect(hovered).toBeGreaterThanOrEqual(0);
      engine.select(hovered, false);
      engine.scrollByWheel(-120);
      expect(change).toHaveBeenLastCalledWith(hovered, hovered);
      engine.select(9, false);
      engine.setPointer(pointer);
      engine.scrollByWheel(265);
      expect(change).toHaveBeenLastCalledWith(9, hovered);
      for (const ms of [26, 65, 150, 300, 480]) {
        frame(ms);
        expect(change).toHaveBeenLastCalledWith(9, underPointer());
      }
      expect(underPointer()).toBeGreaterThan(hovered);
      change.mockClear();
      engine.pauseHover();
      engine.pan(0, -180);
      engine.stepRow(1);
      frame(520);
      expect(change).not.toHaveBeenCalled();
      expect(engine.getActiveIndex()).toBe(9);
      engine.setReduceMotion(true);
      engine.stepBy(1);
      uniform4f.mockClear();
      frame(540);
      expect(uniform4f).toHaveBeenCalledWith("mood", 0.22, 0.14, 0.06, 0);
      expect(uniform4f).toHaveBeenCalledWith("lens", expect.any(Number), expect.any(Number), 0, expect.any(Number));
      expect(engine.getActiveIndex()).toBe(10);
      expect(telemetry).toHaveBeenLastCalledWith(expect.objectContaining({ centerRow: 1 }));
      engine.setPointer(pointer);
      const hit = vi.spyOn(engine, "hitTest");
      engine.zoom(1.8);
      frame(560);
      expect(hit).toHaveBeenCalledExactlyOnceWith(pointer.x, pointer.y);
      engine.pan(160, 0);
      frame(580);
      expect(hit).toHaveBeenCalledTimes(2);
      uniform4f.mockClear();
      frame(30_000);
      expect(uniform4f).toHaveBeenCalledWith("mood", 0.22, 0.14, 0.06, 0);
    } finally {
      engine.dispose();
      await dom.dispose();
    }
  });

  it("opens on one click or tap, preserves new-tab and menu gestures, and ignores drags", async () => {
    const dom = createReactDomHarness({ resizeObserver: true, matchMedia: () => false });
    vi.mocked(SpatialShelfEngine.isSupported).mockReturnValue({} as WebGL2RenderingContext);
    localStorage.setItem("epub_shelf_view_mode", "spatial");
    const props = shelfProps();
    const newTab = vi.fn();
    props.readerTabs = { full: false, max: 8, openIds: new Set(), pick: null, onOpenInNewTab: newTab };
    props.entries[0].available = false;
    try {
      await dom.render(createElement(ShelfView, props));
      await dom.run(() => vi.dynamicImportSettled());
      const engine = vi.mocked(SpatialShelfEngine).mock.instances[0];
      vi.mocked(engine.hitTest).mockReturnValue(0);
      const canvas = dom.container.querySelector("canvas")!;
      dom.define(canvas, "setPointerCapture", { value: vi.fn() });
      dom.rect(canvas, { left: 10, top: 20 });
      await dom.dispatch(canvas, Object.assign(new dom.window.Event("pointermove", { bubbles: true }), {
        pointerType: "mouse", clientX: 110, clientY: 240,
      }));
      expect(engine.setPointer).toHaveBeenCalledWith({ x: 100, y: 220 });
      await dom.dispatch(canvas, new dom.window.Event("pointerout", { bubbles: true }));
      expect(engine.setPointer).toHaveBeenLastCalledWith(null);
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
      expect(engine.pauseHover).toHaveBeenCalled();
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
      await drag(0, 30, { pointerType: "touch" });
      expect(engine.select).not.toHaveBeenCalled();
      expect(props.onOpen).not.toHaveBeenCalled();
      await drag(0, 0, { ctrlKey: true });
      await drag(0, 0, { metaKey: true });
      await drag(1, 0);
      expect(newTab.mock.calls).toEqual([["filed"], ["filed"], ["filed"]]);
      expect(props.onOpen).not.toHaveBeenCalled();
      await drag(0, 0);
      expect(engine.select).toHaveBeenCalledWith(0, false);
      expect(props.onOpen).toHaveBeenCalledExactlyOnceWith("filed");
      await drag(0, 0, { pointerType: "touch" });
      expect(props.onOpen).toHaveBeenCalledTimes(2);
      vi.mocked(engine.hitTest).mockReturnValue(1);
      await drag(0, 0);
      expect(engine.select).toHaveBeenLastCalledWith(1, false);
      expect(props.onOpen).toHaveBeenCalledTimes(2);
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
