import { createElement } from "react";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { contrastRatio, customThemeKey, hexToRgb01 } from "../../../config/customThemes";
import { createReactDomHarness } from "../../../test/reactDomHarness";
import { ShelfView, type ShelfViewProps } from "../../../ui/ShelfView";
import type { ShelfEntry } from "../../../ui/shelf";
import { legacyThumbnailProvider } from "../../../ui/thumbnail";
import { saveCustomShelves } from "../customShelves";
import { SpatialShelfEngine } from "./spatialEngine";
import { BOAT_LAYER, PAVILION_LAYER, TEMPLE, fillLandscapeRange, fishStart, landscapeCut } from "./spatialLandscape";
import { MIST_LAYERS, mistHeight } from "./spatialMist";
import { PERSP_K, projectSpatial, shelfView, spatialRay } from "./spatialProjection";
import { SCENERY_FRAGMENT, SCENERY_VERTEX, buildSceneryMesh } from "./spatialScenery";
import { POINT_VERTEX, SOLID_VERTEX, buildShelfMesh } from "./spatialShaders";
import {
  DEFAULT_SPATIAL_PREFS, SAFE_PERSIST_MAX_SPLATS, SPLAT_STRIDE, buildSpatialBookModel, computeSplatAllocation,
  SPATIAL_SEASONS, loadSpatialPrefs, resolveSpatialPalette, resolveSpatialSeason, sanitizeSpatialPrefs, saveSpatialPrefs, splitTitle,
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
  it("uses local meteorological seasons and lets an explicit choice override the calendar", () => {
    expect(Array.from({ length: 12 }, (_, m) => resolveSpatialSeason("auto", new Date(2028, m, 1)))).toEqual([
      "winter", "winter", "spring", "spring", "spring", "summer", "summer", "summer", "autumn", "autumn", "autumn", "winter",
    ]);
    for (const season of SPATIAL_SEASONS) expect(resolveSpatialSeason(season, new Date(2028, 1, 29))).toBe(season);
  });

  it("round-trips seasonal preferences and migrates unrecognized or missing choices to auto", () => {
    for (const season of ["auto", ...SPATIAL_SEASONS] as const) {
      const prefs = { ...DEFAULT_SPATIAL_PREFS, season };
      saveSpatialPrefs(prefs);
      expect(loadSpatialPrefs()).toEqual(prefs);
    }
    for (const season of [undefined, null, "rain", 1, ["winter"]]) {
      expect(sanitizeSpatialPrefs({ season, cam: "covers" })).toEqual({ ...DEFAULT_SPATIAL_PREFS, season: "auto", cam: "covers" });
    }
  });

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
    expect(new Set(kinds)).toEqual(new Set([-1, -2, -3, -4, -5, -6, -7, -8, -9, -10]));
    expect(points.every(Number.isFinite)).toBe(true);
    const cut = (percent: number) => landscapeCut(mountain, percent);
    const layers = [
      [0, [-6]], [1, [-1]], [18, [-2]], [25, [-4, -1]], [PAVILION_LAYER, [-4, -7]], [47, [-3]],
      [52, [-2]], [59, [-1]], [76, [-4, -7]], [81, [-2]], [82.5, [-5]], [90.2, [-10]],
      [92.7, [-9]], [BOAT_LAYER, [-7]], [97.5, [-8]],
    ] as const;
    for (const [i, [start, ids]] of layers.entries()) {
      expect(new Set(kinds.subarray(cut(start), cut(layers[i + 1]?.[0] ?? 100)))).toEqual(new Set(ids));
    }
    expect(new Set(points.filter((_, i) => i % SPLAT_STRIDE === 3 && points[i + 1] === -10))).toEqual(new Set([0, 1, 2]));
    expect(kinds.filter(kind => kind === -8).length / mountain).toBeCloseTo(0.025, 3);
    expect(new Set(points.filter((_, i) => i % SPLAT_STRIDE === 0 && points[i + 4] === -9)).size).toBe(4);
  });

  it("conserves cloud coverage across density changes and streams exact mesh insertion boundaries", () => {
    const coverage = (count: number) => {
      const { mountain } = computeSplatAllocation(count);
      for (const cut of [landscapeCut(mountain, PAVILION_LAYER), fishStart(mountain), landscapeCut(mountain, BOAT_LAYER)]) {
        const all = new Float32Array(12 * SPLAT_STRIDE);
        const split = new Float32Array(all.length);
        fillLandscapeRange(all, cut - 6, cut + 6, mountain);
        const n = fillLandscapeRange(split, cut - 6, cut, mountain);
        fillLandscapeRange(split.subarray(n), cut, cut + 6, mountain);
        expect(split).toEqual(all);
        expect(all[5 * SPLAT_STRIDE + 2]).toBeLessThan(all[6 * SPLAT_STRIDE + 2]);
      }
      const start = landscapeCut(mountain, 18), end = landscapeCut(mountain, 25);
      const fog = new Float32Array((end - start) * SPLAT_STRIDE);
      fillLandscapeRange(fog, start, end, mountain);
      let area = 0;
      for (let i = 0; i < fog.length; i += SPLAT_STRIDE) area += fog[i + 6] * fog[i + 7] ** 2;
      return area;
    };
    const baseline = coverage(28_000);
    for (const budget of [1_000_000, 2_000_000]) expect(coverage(budget) / baseline).toBeCloseTo(1, 1);
  });

  it.each(["boat", "pavilion"] as const)("builds a solid %s with unit normals and a separate lamp halo", object => {
    const { data, solidCount, glowCount } = buildSceneryMesh(object);
    expect(data.length).toBe((solidCount + glowCount) * 12);
    expect(solidCount).toBeGreaterThan(100);
    expect(glowCount).toBe(1);
    expect(data.every(Number.isFinite)).toBe(true);
    const materials = new Set<number>();
    let error = 0;
    for (let i = 0; i < solidCount * 12; i += 12) {
      materials.add(data[i + 9]);
      error = Math.max(error, Math.abs(Math.hypot(data[i + 3], data[i + 4], data[i + 5]) - 1));
    }
    expect(error).toBeLessThan(1e-6);
    expect(materials.has(4)).toBe(true);
    expect(materials.has(5)).toBe(false);
    expect(data[solidCount * 12 + 9]).toBe(5);
  });

  it("shapes the cliff pavilion as a broad low-slung matte ink Xieshan silhouette and dampens far-field scenery rotation", () => {
    const { data, solidCount } = buildSceneryMesh("pavilion");
    let minX = Infinity, maxX = -Infinity, minY = Infinity, maxY = -Infinity;
    for (let i = 0; i < solidCount * 12; i += 12) {
      const x = data[i], y = data[i + 1], mat = data[i + 9];
      minX = Math.min(minX, x); maxX = Math.max(maxX, x);
      minY = Math.min(minY, y); maxY = Math.max(maxY, y);
      // Matte ink roof only — no metallic gilt trim (material 3) anywhere on the pavilion.
      expect(mat).not.toBe(3);
    }
    expect((maxX - minX) / (maxY - minY)).toBeGreaterThan(1.4);
    expect(SCENERY_VERTEX).toContain("tanh(yaw*.8)");
    expect(SCENERY_VERTEX).toContain("tanh(pitch*.8)");
    expect(SCENERY_FRAGMENT).toContain("snowMask");
  });

  it("keeps distant ridge groves clear of pavilion and waterfall, snows boat crest upward, and stops waterfall sway", () => {
    const { mountain } = computeSplatAllocation(28_000);
    const start = landscapeCut(mountain, 25), end = landscapeCut(mountain, 27);
    const slice = new Float32Array((end - start) * SPLAT_STRIDE);
    fillLandscapeRange(slice, start, end, mountain);
    let groveCount = 0, horizontalCount = 0;
    for (let i = 0; i < slice.length; i += SPLAT_STRIDE) {
      if (slice[i + 4] !== -4) continue;
      groveCount++;
      const x = slice[i];
      expect(Math.abs(x - TEMPLE)).toBeGreaterThan(0.06);
      expect(Math.abs(x - 0.165)).toBeGreaterThan(0.03);
      if (Math.abs(slice[i + 3]) < 0.5) horizontalCount++;
    }
    expect(groveCount).toBeGreaterThan(20);
    expect(horizontalCount / groveCount).toBeGreaterThan(0.7);

    // Boat arched canopy crest must have upward normal (N.y > 0.85) so winter snow crowns the roof top.
    const boat = buildSceneryMesh("boat");
    let maxCanopyY = -Infinity, crestNy = -1;
    for (let i = 0; i < boat.solidCount * 12; i += 12) {
      if (boat.data[i + 9] === 2 && boat.data[i + 1] > maxCanopyY) {
        maxCanopyY = boat.data[i + 1];
        crestNy = boat.data[i + 4];
      }
    }
    expect(crestNy).toBeGreaterThan(0.85);

    // Falling waterfall column must not include horizontal wind/time pendulum drift.
    const waterfallBranch = POINT_VERTEX.slice(POINT_VERTEX.indexOf("else if(id==-3)"), POINT_VERTEX.indexOf("else if(id==-4)"));
    expect(waterfallBranch).not.toContain("float drift=");
    expect(waterfallBranch).not.toContain("sin(time*1.4)");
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

  it("binds bookmark ribbons strictly to real bookmarks without decorative progress ribbons", () => {
    expect(SOLID_VERTEX).toContain("(kind==4. && detail.y<=0.)");
    expect(SOLID_VERTEX).not.toContain("(kind==4. && b.progress<=0.)");
    const { data, ranges } = buildShelfMesh();
    const [offset, count] = ranges.markers;
    const kinds = new Set(Array.from({ length: count }, (_, i) => data[(offset + i) * 9 + 8]));
    expect(kinds).toEqual(new Set([4, 20, 21, 22]));
  });
});

describe("mountain mist", () => {
  it("keeps smooth, distinct waist profiles below the exposed summits and above the lake", () => {
    const [far, gorge, shore] = MIST_LAYERS;
    const step = 0.0005;
    for (const layer of MIST_LAYERS) {
      let slope = 0, curvature = 0, change = 0, previous = 0;
      for (let i = -360; i <= 2380; i++) {
        const x = i * step, h = mistHeight(x, layer);
        const left = mistHeight(x - step, layer), right = mistHeight(x + step, layer);
        const second = (left + right - 2 * h) / step ** 2;
        slope = Math.max(slope, Math.abs(right - left) / (2 * step));
        curvature = Math.max(curvature, Math.abs(second));
        if (i > -360) change = Math.max(change, Math.abs(second - previous));
        previous = second;
      }
      expect(slope).toBeLessThan(1.1);
      expect(curvature).toBeLessThan(42);
      expect(change).toBeLessThan(1.4);
    }
    for (const peak of [0.31, 0.91]) {
      expect(mistHeight(peak, far)).toBeGreaterThan(0.27);
      expect(mistHeight(peak, far)).toBeLessThan(mistHeight(0.68, far) - 0.1);
    }
    expect(mistHeight(0.81, gorge)).toBeGreaterThan(0.44);
    expect(mistHeight(0.81, gorge)).toBeLessThan(mistHeight(0.54, gorge) - 0.08);
    expect(mistHeight(0.165, gorge)).toBeGreaterThan(0.55);
    for (const x of [0, 0.165, 0.5, 0.895, 1]) {
      expect(mistHeight(x, shore)).toBeGreaterThan(0.65);
      expect(mistHeight(x, shore)).toBeLessThan(0.68);
    }
  });

  it("separates the eastern mist cores through the constrictions and leaves the summit exposed", () => {
    for (const layer of MIST_LAYERS.slice(0, 2)) {
      let gap = Infinity, highest = 1, lowest = 0;
      // Check the base clearance before the lee turn and the bounded travelling waves.
      for (let i = 730; i <= 1070; i++) {
        const q = i / 1000;
        let x = q, speed = 1;
        for (const [center, radius, gain] of layer.throats) {
          const m = 1 / (1 + ((q - center) / radius) ** 2);
          x += gain * (q - center) * m;
          speed += gain * m * (2 * m - 1);
        }
        if (x < 0.75 || x > 1.05) continue;
        const cores = layer.streams.filter(([west, east]) => q >= west && q <= east)
          .map(([, , lift, , drape]) => mistHeight(x, layer, drape) - lift / speed)
          .sort((a, b) => a - b);
        for (let j = 1; j < cores.length; j++) gap = Math.min(gap, cores[j] - cores[j - 1]);
        if (x > 0.85 && x < 0.97) {
          highest = Math.min(highest, cores[0]);
          lowest = Math.max(lowest, cores[0]);
        }
      }
      expect(gap).toBeGreaterThan(0.02);
      if (layer === MIST_LAYERS[0]) {
        expect(highest).toBeGreaterThan(0.22);
        expect(lowest).toBeLessThan(0.28);
      }
    }
  });

  it("moves the crest of each silk packet perceptibly in four seconds, slower over the shore", () => {
    const ranges = [[0.011, 0.019], [0.016, 0.025], [0.006, 0.01]];
    for (const [i, { streams }] of MIST_LAYERS.entries()) {
      const [veil, ...silk] = streams;
      const [min, max] = ranges[i];
      expect(veil[3]).toBeGreaterThan(min / 2);
      expect(veil[3]).toBeLessThan(min);
      for (const [, , , speed] of silk) {
        expect(speed).toBeGreaterThanOrEqual(min);
        expect(speed).toBeLessThanOrEqual(max);
      }
    }
  });

  it("stratifies overlapping wisps without changing the stream or painter depth at chunk seams", () => {
    const { mountain } = computeSplatAllocation(28_000);
    for (const layer of MIST_LAYERS) {
      const start = landscapeCut(mountain, layer.start), end = landscapeCut(mountain, layer.end);
      const whole = new Float32Array((end - start) * SPLAT_STRIDE);
      const split = new Float32Array(whole.length);
      fillLandscapeRange(whole, start, end, mountain);
      for (let i = start; i < end; i += 31) {
        fillLandscapeRange(split.subarray((i - start) * SPLAT_STRIDE), i, Math.min(end, i + 31), mountain);
      }
      expect(split).toEqual(whole);
      const phases = layer.streams.map(() => [] as number[]);
      for (let i = 0; i < whole.length; i += SPLAT_STRIDE) {
        const id = Math.floor(whole[i + 3]);
        phases[id].push(whole[i]);
        expect(whole[i + 3] - id).toBeCloseTo(layer.streams[id][4], 5);
        expect(whole[i + 4]).toBe(-2);
        expect(whole[i + 2]).toBe(Math.fround((start + i / SPLAT_STRIDE + 0.5) / mountain));
        expect(whole[i + 2]).toBeGreaterThan(i ? whole[i - SPLAT_STRIDE + 2] : 0);
        expect(layer.streams[id][2] + whole[i + 1]).toBeGreaterThan(0);
      }
      expect(phases[0].length / (end - start)).toBeCloseTo(0.27, 2);
      for (const stream of phases) {
        expect(stream.length).toBeGreaterThan(30);
        // Every travel bin contains one point, not just a uniform average.
        expect(stream.every((s, i) => Math.floor(s * stream.length) === i)).toBe(true);
      }
    }
  });

  it("conserves veil and silk optical thickness independently without quantizing away fine ink", () => {
    const thickness = (count: number) => {
      const { mountain } = computeSplatAllocation(count);
      return MIST_LAYERS.flatMap(layer => {
        const first = landscapeCut(mountain, layer.start), end = landscapeCut(mountain, layer.end);
        const dots = new Float32Array((end - first) * SPLAT_STRIDE);
        fillLandscapeRange(dots, first, end, mountain);
        const depth = [0, 0];
        let minimum = 1;
        for (let i = 0; i < dots.length; i += SPLAT_STRIDE) {
          const alpha = dots[i + 6];
          minimum = Math.min(minimum, alpha);
          depth[dots[i + 3] < 1 ? 0 : 1] += -Math.log1p(-alpha) * dots[i + 7] ** 2;
        }
        expect(minimum).toBeGreaterThan(1 / 255);
        return depth;
      });
    };
    const baseline = thickness(28_000);
    for (const budget of [300_000, 1_000_000, 2_000_000]) {
      thickness(budget).forEach((value, i) => expect(Math.abs(value / baseline[i] - 1)).toBeLessThan(0.02));
    }
  });
});

describe("spatial shelf palettes", () => {
  it.each([
    ["light", false, false, [0.938, 0.944, 0.952], [0.16, 0.28, 0.46], [0.72, 0.46, 0.19], [0.891, 0.875, 0.832]],
    ["sepia", false, true, [0.941, 0.895, 0.785], [0.44, 0.25, 0.14], [0.64, 0.38, 0.11], [0.88, 0.809, 0.693]],
    ["gray", true, false, [0.16, 0.17, 0.2], [0.65, 0.75, 0.82], [0.93, 0.85, 0.68], [0.35, 0.36, 0.417]],
    ["dark", true, false, [0.059, 0.065, 0.081], [0.46, 0.61, 0.8], [0.96, 0.79, 0.5], [0.248, 0.24, 0.235]],
  ] as const)("preserves the curated %s shader colors", (kind, night, warm, base, ink, gilt, paper) => {
    expect(resolveSpatialPalette(kind)).toEqual({ kind, night, warm, custom: false, base, ink, gilt, paper });
  });

  it.each([
    ["eye-care", "#c7edcc", "#2b3a2e", "#3f7d4e", false, false, "#304a36", "#637b45", "#bbdfbf"],
    ["sakura", "#f6e7e4", "#3b2f1e", "#c2416b", false, true, "#5b3330", "#bf5159", "#e7d8d4"],
    ["navy", "#141b26", "#a9b8c9", "#6ea8dc", true, false, "#5c7085", "#97b2c0", "#353e4a"],
    ["OLED", "#000000", "#ffffff", "#33ccff", true, false, "#66858f", "#6dcbd9", "#383838"],
    ["e-ink", "#ffffff", "#000000", "#000000", false, false, "#000000", "#37230e", "#ebebeb"],
  ] as const)("uses the exact %s background and harmonized pigments", (_, background, foreground, accent, night, warm, ink, gilt, paper) => {
    expect(resolveSpatialPalette(customThemeKey({ background, foreground, accent }))).toMatchObject({
      custom: true, night, warm, base: hexToRgb01(background), ink: hexToRgb01(ink), gilt: hexToRgb01(gilt), paper: hexToRgb01(paper),
    });
  });

  it.each([["#eeeeee", 3], ["#777777", 3], ["#757575", 2.4], ["#000000", 2.4]] as const)(
    "keeps mountains visible even when all three colors are %s", (background, minimum) => {
      const { ink } = resolveSpatialPalette(customThemeKey({ background, foreground: background, accent: background }));
      const hex = "#" + ink.map(c => Math.round(c * 255).toString(16).padStart(2, "0")).join("");
      expect(contrastRatio(hex, background)).toBeGreaterThanOrEqual(minimum);
    },
  );

  it("falls back to light for an invalid custom key", () => {
    expect(resolveSpatialPalette("c:broken")).toEqual(resolveSpatialPalette("light"));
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

// Keep the real camera, row mounting and ray intersections. Only GPU calls are inert.
async function engineHarness(prefs: typeof DEFAULT_SPATIAL_PREFS) {
  const { SpatialShelfEngine: Engine } = await vi.importActual<typeof import("./spatialEngine")>("./spatialEngine");
  const dom = createReactDomHarness();
  const raf = vi.fn<(frame: FrameRequestCallback) => number>();
  vi.stubGlobal("requestAnimationFrame", raf);
  vi.stubGlobal("cancelAnimationFrame", vi.fn());
  const canvas = document.createElement("canvas");
  dom.define(Object.getPrototypeOf(canvas), "getContext", { value: () => ({ fillText: vi.fn(), fillRect: vi.fn() }) });
  const uniform4f = vi.fn(), drawArrays = vi.fn(), deleteBuffer = vi.fn(), deleteProgram = vi.fn(), glCalls = vi.fn();
  const weights: number[][] = [];
  const gl = new Proxy<Partial<WebGL2RenderingContext>>({
    POINTS: 0, TRIANGLES: 4, NO_ERROR: 0, getError: () => 0, getParameter: () => 4096, isContextLost: () => false,
    getUniformLocation: (_, name) => name, uniform4f, drawArrays, deleteBuffer, deleteProgram,
    uniform4fv: (name, values) => { if (String(name) === "uSeason") weights.push(Array.from(values)); },
  }, {
    get: (target, key) => {
      const value = Reflect.get(target, key);
      if (typeof value === "function") return (...args: unknown[]) => { glCalls(key, ...args); return value(...args); };
      return value ?? ((...args: unknown[]) => { glCalls(key, ...args); return true; });
    },
  }) as WebGL2RenderingContext;
  const change = vi.fn(), telemetry = vi.fn();
  const engine = new Engine(canvas, gl, legacyThumbnailProvider, prefs, "light", {
    onSelectionChange: change, onTelemetry: telemetry, onToast: vi.fn(), onPrefsAdjusted: vi.fn(),
  });
  engine.setViewport(1200, 900, 120);
  engine.setBooks(Array.from({ length: 70 }, (_, i) => buildSpatialBookModel(entry(String(i), i), i, false, "")));
  const frame = raf.mock.lastCall![0];
  raf.mock.calls[0][0](0); // initial VBO build
  return { engine, canvas, dom, frame, raf, uniform4f, weights, drawArrays, deleteBuffer, deleteProgram, glCalls, change, telemetry };
}

describe("spatial shelf integration", () => {
  it("freezes the uploaded mist distance in place and resumes from it at the new seasonal rate", async () => {
    const prefs = { ...DEFAULT_SPATIAL_PREFS, season: "summer", style: "foreedge" } as const;
    const { engine, dom, frame, glCalls } = await engineHarness(prefs);
    const distance = () => glCalls.mock.calls.filter(([call, name]) => call === "uniform1f" && name === "mistTime").at(-1)?.[2];
    try {
      frame(10);
      const initial = distance();
      frame(110);
      const paused = distance(), wind = engine["windLevel"];
      expect(paused - initial).toBeCloseTo(0.1 * (0.62 + 0.38 * wind) * 1.22, 8);
      engine.setReduceMotion(true);
      frame(126);
      expect(distance()).toBe(paused);
      engine.setPrefs({ ...prefs, season: "winter" });
      frame(30_000);
      expect(distance()).toBe(paused);
      expect(engine["windLevel"]).toBe(wind);
      engine.setReduceMotion(false);
      frame(30_016);
      expect(distance() - paused).toBeCloseTo(0.016 * (0.62 + 0.38 * engine["windLevel"]) * 0.65, 8);
    } finally { engine.dispose(); await dom.dispose(); }
  });

  it("blends seasons without a VBO rebuild, restores the painter passes and releases the scenery", async () => {
    const prefs = { ...DEFAULT_SPATIAL_PREFS, season: "spring", style: "foreedge" } as const;
    const { engine, dom, canvas, weights, frame, raf, drawArrays, deleteBuffer, deleteProgram } = await engineHarness(prefs);
    try {
      frame(10);
      expect(weights.at(-1)).toEqual([1, 0, 0, 0]);
      const { mountain } = computeSplatAllocation(prefs.splats);
      const edges = [0, landscapeCut(mountain, 45), fishStart(mountain), landscapeCut(mountain, 95.5), mountain, prefs.splats];
      const pointCalls = () => drawArrays.mock.calls.filter(([mode]) => mode === 0);
      for (let i = 0; i < edges.length - 1; i++) {
        expect(pointCalls()).toContainEqual([0, edges[i], edges[i + 1] - edges[i]]);
      }
      engine.setPrefs({ ...prefs, season: "summer" });
      frame(160); frame(310);
      expect(weights.at(-1)).toEqual([0.5, 0.5, 0, 0]);
      engine.setPrefs({ ...prefs, season: "autumn" });
      frame(460); frame(610); frame(760); frame(910);
      expect(weights.at(-1)).toEqual([0, 0, 1, 0]);
      expect(weights.every(w => Math.abs(w.reduce((a, b) => a + b) - 1) < 1e-6)).toBe(true);
      engine.setReduceMotion(true);
      engine.setPrefs({ ...prefs, season: "winter" });
      frame(915);
      expect(weights.at(-1)).toEqual([0, 0, 0, 1]);
      expect(deleteBuffer).not.toHaveBeenCalled();
      canvas.dispatchEvent(new dom.window.Event("webglcontextlost", { cancelable: true }));
      canvas.dispatchEvent(new dom.window.Event("webglcontextrestored"));
      raf.mock.lastCall![0](920);
      drawArrays.mockClear(); weights.length = 0;
      frame(930);
      expect(weights.at(-1)).toEqual([0, 0, 0, 1]);
      expect(pointCalls()).toHaveLength(11);
      expect(drawArrays.mock.calls.filter(([mode]) => mode === 4)).toEqual([[4, 0, 3]]);
      engine.dispose();
      expect(deleteBuffer).toHaveBeenCalledTimes(4);
      expect(deleteProgram).toHaveBeenCalledTimes(4);
    } finally { engine.dispose(); await dom.dispose(); }
  });

  it("makes all mutation and GL entry points inert after disposal", async () => {
    const { engine, dom, glCalls } = await engineHarness(DEFAULT_SPATIAL_PREFS);
    try {
      engine.dispose();
      glCalls.mockClear();
      engine.setBooks([buildSpatialBookModel(entry("after-dispose", 1), 0, false, "")]);
      engine.setTheme("dark");
      engine.setPrefs({ ...DEFAULT_SPATIAL_PREFS, style: "foreedge", season: "winter" });
      engine.setViewport(344, 600, 24);
      engine.startSplatBuild(28_000, false);
      engine.setProvider(legacyThumbnailProvider);
      engine["bindPalette"]();
      engine["mount"](0);
      engine["uploadSlotTile"](0, undefined as never, undefined as never);
      engine["repaintMountedBook"]("after-dispose", undefined as never);
      expect(glCalls).not.toHaveBeenCalled();
    } finally {
      engine.dispose();
      await dom.dispose();
    }
  });

  it("closes panorama gutters and keeps a grabbed point under the cursor while panning", async () => {
    const prefs = { ...DEFAULT_SPATIAL_PREFS, style: "foreedge" } as const;
    const { engine, dom, frame } = await engineHarness(prefs);
    try {
      engine.setReduceMotion(true);
      frame(10);
      const [a, b] = engine["books"].slice(2, 4);
      const width = (book: typeof a) => Math.abs(book.X[0]) + Math.abs(book.Z[0]);
      const gap = () => b.x - a.x - (width(a) + width(b)) / 2;
      expect(gap()).toBeCloseTo(0.34);
      engine.setPrefs({ ...prefs, fcam: "panorama" });
      frame(20);
      expect(gap()).toBeCloseTo(0.052, 5);
      expect(a.x + a.span / 2).toBeCloseTo(b.x - b.span / 2, 6);
      engine.scrollToRow(3);
      engine.zoom(1.85);
      engine.orbit(-137, 81);
      frame(30);
      const px = 607, py = 468;
      engine.beginPan(px, py);
      const [x, y, z] = engine["panAnchor"];
      const W = engine["W"];
      const world = [0, 3, 6].map(i => W[i] * x + W[i + 1] * y + W[i + 2] * z);
      const shelf = engine["folds"].slice(8, 12);
      engine.pan(41, -32);
      frame(40);
      const [u, v] = projectSpatial(W, [world[0], world[1] + engine["folds"][9] - shelf[1], world[2] + engine["folds"][10] - shelf[2]]);
      expect(engine["cx"] + engine["scale"] * u).toBeCloseTo(px + 41, 3);
      expect(engine["cy"] - engine["scale"] * v).toBeCloseTo(py - 32, 3);
    } finally { engine.dispose(); await dom.dispose(); }
  });

  it("keeps selection through wheel easing and pan, tracking books under a stationary pointer", async () => {
    const { engine, dom, frame, change, telemetry, uniform4f } = await engineHarness({ ...DEFAULT_SPATIAL_PREFS, cam: "covers" });
    try {
      frame(10);
      const pointer = { x: 540, y: 480 };
      const underPointer = () => engine.hitTest(pointer.x, pointer.y);
      engine.setPointer(pointer);
      const hovered = underPointer();
      expect(hovered).toBeGreaterThanOrEqual(0);
      expect(engine.isOnShelf(pointer.x, pointer.y)).toBe(true);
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
      const frozenTime = uniform4f.mock.calls.find(([name]) => name === "lens")![3];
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
      engine.orbit(-300, 0);
      uniform4f.mockClear();
      frame(30_000);
      expect(uniform4f).toHaveBeenCalledWith("lens", expect.any(Number), expect.any(Number), frozenTime, expect.any(Number));
      expect(engine.isOnShelf(50, 480)).toBe(false);
      expect(engine.isOnShelf(740, 480)).toBe(true);
      expect(uniform4f).toHaveBeenCalledWith("mood", 0.22, 0.14, 0.06, 0);
      expect(uniform4f.mock.calls.some(([name]) => name === "uBase")).toBe(false);
      engine.setTheme("c:000000ffffff33ccff");
      expect(uniform4f).toHaveBeenCalledWith("uBase", 0, 0, 0, 1);
      expect(uniform4f).toHaveBeenCalledWith("uInk", ...hexToRgb01("#66858f"), 0);
      expect(uniform4f).toHaveBeenCalledWith("uGilt", ...hexToRgb01("#6dcbd9"), 1);
      expect(uniform4f).toHaveBeenCalledWith("uPaper", ...hexToRgb01("#383838"), 0.45);
    } finally {
      engine.dispose();
      await dom.dispose();
    }
  });

  it("lifts only hovered or keyboard-focused books without popping the first book when hovering or leaving", async () => {
    const { engine, dom, frame } = await engineHarness({ ...DEFAULT_SPATIAL_PREFS, cam: "covers" });
    try {
      frame(10);
      frame(110);
      const books = engine["books"];
      // Idle on initial load: no book (including book #0) should be lifted.
      expect(books.slice(0, 10).every(b => b.lift === 0)).toBe(true);

      // Hover a non-first book: only that book lifts; book #0 remains flush.
      const hovered = engine.hitTest(540, 480);
      expect(hovered).toBeGreaterThan(0);
      engine.setPointer({ x: 540, y: 480 });
      frame(210);
      expect(books[hovered].lift).toBeGreaterThan(0.5);
      expect(books[0].lift).toBe(0);

      // Crossing a gap or leaving the book drops hover without triggering book #0.
      engine.setPointer(null);
      frame(310);
      expect(books[hovered].lift).toBeLessThan(0.5);
      expect(books[0].lift).toBe(0);

      // Keyboard navigation lifts the active book, and pointer focus / clearKeyboardFocus releases it cleanly.
      engine.setReduceMotion(true);
      engine.stepBy(1);
      frame(330);
      expect(books[1].lift).toBe(1);
      expect(books[0].lift).toBe(0);

      engine.setPointer({ x: 540, y: 480 });
      frame(350);
      expect(books[hovered].lift).toBe(1);
      expect(books[1].lift).toBe(0);

      engine.setPointer(null);
      frame(370);
      expect(books[hovered].lift).toBe(0);
      expect(books[1].lift).toBe(0);
      expect(books[0].lift).toBe(0);

      engine.stepBy(1);
      frame(390);
      expect(books[2].lift).toBe(1);
      engine.clearKeyboardFocus();
      frame(410);
      expect(books[2].lift).toBe(0);
    } finally {
      engine.dispose();
      await dom.dispose();
    }
  });

  it("projects the deck and book band of each row independently, including empty shelf space", async () => {
    const { SpatialShelfEngine: Engine } = await vi.importActual<typeof import("./spatialEngine")>("./spatialEngine");
    const engine: SpatialShelfEngine = Object.assign(Object.create(Engine.prototype), {
      mounted: [], visibleRows: [{ half: 2 }, { half: 4 }], folds: [2, 0, 0, 0, 4, -4, 1, 1],
      scale: 100, cx: 500, cy: 300, W: [1, 0, 0, 0, 1, 0, 0, 0, 1],
    });
    expect(engine.isOnShelf(250, 105)).toBe(true);
    expect(engine.isOnShelf(750, 355)).toBe(true);
    const front = 100 / (1 - PERSP_K * 1.15);
    expect(engine.isOnShelf(500 - 2.5 * front + 0.01, 300)).toBe(true);
    expect(engine.isOnShelf(500 - 2.5 * front - 0.01, 300)).toBe(false);
    expect(engine.isOnShelf(500, 300 + 0.55 * front + 0.01)).toBe(false);
    expect(engine.isOnShelf(100, 700)).toBe(true);
    // A quarter turn makes depth determine the horizontal extent.
    Object.assign(engine, { W: [0, 0, 1, 0, 1, 0, -1, 0, 0] });
    const side = 100 / (1 - PERSP_K * 4.5);
    expect(engine.isOnShelf(500 - 2.15 * side + 0.01, 700)).toBe(true);
    expect(engine.isOnShelf(500 - 2.15 * side - 0.01, 700)).toBe(false);
    expect(engine.isOnShelf(500 + 0.1 * side - 0.01, 700)).toBe(true);
    expect(engine.isOnShelf(500 + 0.1 * side + 0.01, 700)).toBe(false);
  });

  it("inverts the long lens for rotated, off-axis book hits and picks the closest volume", async () => {
    const { SpatialShelfEngine: Engine } = await vi.importActual<typeof import("./spatialEngine")>("./spatialEngine");
    const engine: SpatialShelfEngine = Object.create(Engine.prototype);
    const center = [2, 0.6, 3] as const;
    const book = { center, model: { index: 3 }, X: [0.8, 0, 0.6], Y: [0, 1.6, 0], Z: [-0.18, 0, 0.24] };
    for (const [yaw, tilt, scale] of [[0, 0.15, 60], [1.15, 0.49, 184], [-0.34, 1.07, 96]]) {
      const W = shelfView(yaw, tilt);
      const [x, y, depth] = projectSpatial(W, center);
      const ray = spatialRay(W, x, y);
      const behind = center.map((c, i) => c - 2 * ray.direction[i]);
      Object.assign(engine, { W, scale, cx: 600, cy: 460, topEdge: 0, bottomEdge: 1200,
        mounted: [book, { ...book, center: behind, model: { index: 4 } }] });
      for (let i = 0; i < 3; i++) expect(ray.origin[i] + depth * ray.direction[i]).toBeCloseTo(center[i], 8);
      expect(engine.hitTest(600 + scale * x, 460 - scale * y)).toBe(3);
      expect(engine.hitTest(600 + scale * (x + 2.2), 460 - scale * y)).toBe(-1);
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
      await drag(0, 9, { shiftKey: true });
      expect(engine.pauseHover).toHaveBeenCalled();
      expect(engine.orbit).toHaveBeenCalledWith(10, 0);
      expect(engine.pan).toHaveBeenCalledWith(11, 0, false);
      expect(engine.pan).toHaveBeenCalledWith(9, 0, false);
      dom.define(engine, "zoomed", { value: true });
      vi.mocked(engine.isOnShelf).mockReturnValue(true);
      await drag(0, 12);
      expect(engine.isOnShelf).toHaveBeenCalledWith(90, 80, 0);
      await drag(0, 14, { altKey: true });
      await drag(2, 15);
      vi.mocked(engine.hitTest).mockReturnValue(-1);
      await drag(0, 16, { pointerType: "pen" });
      vi.mocked(engine.isOnShelf).mockReturnValue(false);
      await drag(0, 17);
      await drag(0, 13, { shiftKey: true });
      expect(engine.pan).toHaveBeenCalledWith(12, 0, false);
      expect(engine.pan).toHaveBeenCalledWith(13, 0, false);
      expect(engine.pan).toHaveBeenCalledWith(16, 0, false);
      expect(engine.orbit).toHaveBeenCalledWith(14, 0);
      expect(engine.orbit).toHaveBeenCalledWith(15, 0);
      expect(engine.orbit).toHaveBeenCalledWith(17, 0);
      await drag(0, 30, { pointerType: "touch" });
      expect(engine.pan).toHaveBeenCalledWith(30, 0, true);
      expect(engine.select).not.toHaveBeenCalled();
      expect(props.onOpen).not.toHaveBeenCalled();
      vi.mocked(engine.hitTest).mockReturnValue(0);
      vi.mocked(engine.isOnShelf).mockReturnValue(true);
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

  it("keeps spatial settings together and shows grid density only on the flat shelf", async () => {
    const dom = createReactDomHarness({ resizeObserver: true, matchMedia: () => false });
    vi.mocked(SpatialShelfEngine.isSupported).mockReturnValue({} as WebGL2RenderingContext);
    localStorage.setItem("epub_shelf_view_mode", "spatial");
    try {
      await dom.render(createElement(ShelfView, shelfProps()));
      await dom.run(() => vi.dynamicImportSettled());
      const engine = vi.mocked(SpatialShelfEngine).mock.instances[0];
      const query = (selector: string) => dom.container.querySelector(selector)!;
      expect(query(".shelf-density-btn, .spatial-stats, .spatial-modes, .spatial-popover, .spatial-dock, .spatial-hint")).toBeNull();
      expect(dom.container.querySelectorAll(".spatial-tools button svg")).toHaveLength(4);
      const settings = query(".spatial-tools [aria-expanded]");
      await dom.click(settings);
      expect(settings.getAttribute("aria-expanded")).toBe("true");
      expect(query(".spatial-popover .spatial-hint")).not.toBeNull();
      expect(dom.container.querySelectorAll(".spatial-popover [role=radiogroup]")).toHaveLength(3);
      expect(query(".spatial-seasons").getAttribute("aria-label")).toBe("时令");
      expect(Array.from(query(".spatial-seasons").children, el => el.textContent)).toEqual(["自动", "春", "夏", "秋", "冬"]);
      await dom.click(query(".spatial-seasons button:last-child"));
      expect(loadSpatialPrefs().season).toBe("winter");
      await dom.click(query(".spatial-popover header button"));
      expect(engine.resetCamera).toHaveBeenCalledOnce();
      await dom.click(query(".spatial-popover [role=radio]:nth-child(2)"));
      expect(loadSpatialPrefs().style).toBe("foreedge");
      expect(query(".spatial-seasons [aria-checked=true]").textContent).toBe("冬");
      await dom.click(query(".spatial-seasons button:nth-child(2)"));
      expect(loadSpatialPrefs().season).toBe("spring");
      expect(engine.setPrefs).toHaveBeenLastCalledWith(expect.objectContaining({ style: "foreedge", season: "spring" }));
      expect(query(".spatial-popover .ui-switch [role=switch]")).not.toBeNull();
      expect(query(".spatial-presets [aria-pressed=true]").textContent).toBe("默认");
      await dom.click(settings);
      await dom.click(dom.container.querySelectorAll(".shelf-view-toggle-btn")[0]);
      expect(query(".shelf-density-btn")).not.toBeNull();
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

  it("includes filed books in sorted root results, shows the dock only on hover or keyboard, supports touch long-press menu, and switches to grid for selection", async () => {
    const dom = createReactDomHarness({ resizeObserver: true, matchMedia: () => false });
    vi.mocked(SpatialShelfEngine.isSupported).mockReturnValue({} as WebGL2RenderingContext);
    localStorage.setItem("epub_shelf_view_mode", "spatial");
    const props = shelfProps();
    try {
      await dom.render(createElement(ShelfView, props));
      await dom.run(() => vi.dynamicImportSettled());
      const engine = vi.mocked(SpatialShelfEngine).mock.instances[0];
      const callbacks = vi.mocked(SpatialShelfEngine).mock.calls[0][5];
      const models = () => vi.mocked(SpatialShelfEngine.prototype.setBooks).mock.lastCall![0];
      expect(models().map(book => [book.id, book.folderName])).toEqual([["filed", "诗集"], ["root", ""]]);
      // No permanent dock clutter when idle or on touch.
      expect(dom.container.querySelector(".spatial-dock")).toBeNull();
      // Hovering a book reveals the slim single-line floating pill.
      await dom.run(() => callbacks.onSelectionChange(0, 0));
      expect(dom.container.querySelector(".spatial-dock strong")?.getAttribute("title")).toBe("filed");
      expect(dom.container.querySelector(".spatial-dock .spatial-folder")?.textContent).toBe("诗集");
      expect(dom.container.querySelector(".spatial-dock .spatial-meta")?.textContent).toBe("0%");
      await dom.run(() => callbacks.onSelectionChange(0, -1));
      expect(dom.container.querySelector(".spatial-dock")).toBeNull();
      // Touch long-press opens the action menu without opening the book.
      vi.useFakeTimers();
      try {
        vi.mocked(engine.hitTest).mockReturnValue(0);
        const canvas = dom.container.querySelector("canvas")!;
        dom.define(canvas, "setPointerCapture", { value: vi.fn() });
        dom.rect(canvas, { left: 0, top: 0 });
        await dom.dispatch(canvas, Object.assign(new dom.window.Event("pointerdown", { bubbles: true }), {
          pointerType: "touch", pointerId: 7, button: 0, clientX: 80, clientY: 120,
        }));
        await dom.run(() => { vi.advanceTimersByTime(460); });
        expect(document.querySelector(".shelf-action-sheet")).not.toBeNull();
        expect(props.onOpen).not.toHaveBeenCalled();
        await dom.dispatch(canvas, Object.assign(new dom.window.Event("pointerup", { bubbles: true }), {
          pointerType: "touch", pointerId: 7, button: 0, clientX: 80, clientY: 120,
        }));
        expect(props.onOpen).not.toHaveBeenCalled();
      } finally {
        vi.useRealTimers();
      }
      await dom.render(createElement(ShelfView, { ...props, scope: { type: "folder", folderId: "outer" } }));
      expect(models().map(book => book.id)).toEqual(["filed"]);
      await dom.render(createElement(ShelfView, props));
      await dom.click(dom.container.querySelector(".shelf-manage-toggle-btn")!);
      expect(dom.container.querySelector(".spatial-stage")).toBeNull();
      const togglesDuringBatch = dom.container.querySelectorAll(".shelf-view-toggle-btn");
      expect(togglesDuringBatch[0].getAttribute("aria-pressed")).toBe("true");
      expect(togglesDuringBatch[2].getAttribute("aria-pressed")).toBe("false");
      await dom.click(dom.container.querySelector('.shelf-grid [data-book-id="root"]')!);
      expect(dom.container.querySelector(".shelf-floating-batch-dock")?.textContent).toContain("已选 1 本");
      expect(localStorage.getItem("epub_shelf_view_mode")).toBe("spatial");
    } finally { await dom.dispose(); }
  });

  it("shows books across folders when switching from a spatial folder to a custom shelf", async () => {
    const dom = createReactDomHarness({ resizeObserver: true, matchMedia: () => false });
    vi.mocked(SpatialShelfEngine.isSupported).mockReturnValue({} as WebGL2RenderingContext);
    localStorage.setItem("epub_shelf_view_mode", "spatial");
    saveCustomShelves([{ id: "mixed", name: "选集", kind: "manual", bookHashes: ["outer-book", "filed"], createdAtMs: 1 }]);
    const props = shelfProps();
    props.scope = { type: "folder", folderId: "outer" };
    props.entries.push(entry("outer-book", 3));
    const organization = props.organization!;
    props.organization = {
      ...organization,
      books: {
        ...organization.books,
        "outer-book": { folderId: { value: "outer", stamp: { counter: 1, deviceId: "test" } } },
      },
    };
    const ids = () => vi.mocked(SpatialShelfEngine.prototype.setBooks).mock.lastCall![0].map(book => book.id);
    try {
      await dom.render(createElement(ShelfView, props));
      await dom.run(() => vi.dynamicImportSettled());
      expect(ids()).toEqual(["outer-book"]);

      await dom.click(dom.container.querySelector(".shelf-space-switch")!);
      await dom.click(dom.container.querySelector('[data-custom-shelf="mixed"]')!);
      expect(ids()).toEqual(["outer-book", "filed"]);

      await dom.click(dom.container.querySelector("[data-custom-shelf-bar] .shelf-folder-path-action:last-child")!);
      expect(ids()).toEqual(["outer-book"]);
    } finally { await dom.dispose(); }
  });

  it("docks spatial tools inline in the compact mobile nav rail with 1-tap 2D exit, filter button, and portaled settings", async () => {
    const dom = createReactDomHarness({ resizeObserver: true, matchMedia: () => false });
    vi.mocked(SpatialShelfEngine.isSupported).mockReturnValue({} as WebGL2RenderingContext);
    localStorage.setItem("epub_shelf_view_mode", "spatial");
    try {
      await dom.render(createElement(ShelfView, { ...shelfProps(), compact: true, touchUi: true }));
      await dom.run(() => vi.dynamicImportSettled());
      const docked = dom.container.querySelector(".shelf-nav-rail .shelf-nav-rail-spatial-actions > .shelf-nav-rail-spatial-slot > .spatial-tools");
      expect(docked).not.toBeNull();
      expect(dom.container.querySelector(".spatial-stage > .spatial-tools")).toBeNull();
      expect(dom.container.querySelector(".shelf-nav-rail-spatial-actions .shelf-filter-btn")).not.toBeNull();
      const exitBtn = dom.container.querySelector(".shelf-nav-rail-spatial-actions .shelf-spatial-exit-btn");
      expect(exitBtn).not.toBeNull();

      const settings = docked!.querySelector("[aria-expanded]")!;
      await dom.click(settings);
      expect(settings.getAttribute("aria-expanded")).toBe("true");
      const popover = dom.container.querySelector(".shelf-shell > .spatial-popover");
      expect(popover).not.toBeNull();
      expect(popover!.querySelector(".spatial-hint")).not.toBeNull();
      expect(popover!.querySelectorAll(".spatial-popover-icon-btn")).toHaveLength(3);

      // 1-tap exit returns directly to the 2D grid shelf without needing landscape rotation.
      await dom.click(exitBtn!);
      expect(localStorage.getItem("epub_shelf_view_mode")).toBe("grid");
      expect(dom.container.querySelector(".shelf-grid")).not.toBeNull();
    } finally { await dom.dispose(); }
  });

  it("mounts settings and filter overlays outside .shelf-view and closes SpatialLab when Settings opens", async () => {
    const dom = createReactDomHarness({ resizeObserver: true, matchMedia: () => false });
    vi.mocked(SpatialShelfEngine.isSupported).mockReturnValue({} as WebGL2RenderingContext);
    localStorage.setItem("epub_shelf_view_mode", "spatial");
    try {
      await dom.render(createElement(ShelfView, { ...shelfProps(), compact: true, touchUi: true }));
      await dom.run(() => vi.dynamicImportSettled());
      const spatialSettingsBtn = dom.container.querySelector(".shelf-nav-rail-spatial-slot [aria-expanded]")!;
      await dom.click(spatialSettingsBtn);
      expect(spatialSettingsBtn.getAttribute("aria-expanded")).toBe("true");
      expect(dom.container.querySelector(".spatial-popover")).not.toBeNull();

      // Opening App Settings must immediately dismiss SpatialLab and render outside .shelf-view (escaping isolation: isolate).
      const appSettingsBtn = dom.container.querySelector<HTMLButtonElement>(".shelf-head-zen .shelf-settings-btn, .shelf-head-zen [aria-label='设置']")!;
      expect(appSettingsBtn).not.toBeNull();
      await dom.click(appSettingsBtn);

      expect(spatialSettingsBtn.getAttribute("aria-expanded")).toBe("false");
      expect(dom.container.querySelector(".spatial-popover")).toBeNull();
      expect(dom.container.querySelector(".shelf-shell > .shelf-settings-layer")).not.toBeNull();
      expect(dom.container.querySelector(".shelf-view .shelf-settings-layer")).toBeNull();

      // Close App Settings and open Filter Panel: also mounted outside .shelf-view and hides inapplicable groupBy in spatial mode.
      await dom.click(dom.container.querySelector(".shelf-settings-layer .shelf-settings-icon-btn")!);
      await dom.click(dom.container.querySelector(".shelf-nav-rail-spatial-actions .shelf-filter-btn")!);
      expect(dom.container.querySelector(".shelf-shell > .shelf-filter-layer")).not.toBeNull();
      expect(dom.container.querySelector(".shelf-view .shelf-filter-layer")).toBeNull();
      expect(dom.container.querySelector('.shelf-filter-layer [aria-label="分组"]')).toBeNull();
    } finally { await dom.dispose(); }
  });

  it("keeps compact 3D exit/filter controls visible on empty custom shelves and deduplicates spatial folder dropdown root", async () => {
    const dom = createReactDomHarness({ resizeObserver: true, matchMedia: () => false });
    vi.mocked(SpatialShelfEngine.isSupported).mockReturnValue({} as WebGL2RenderingContext);
    localStorage.setItem("epub_shelf_view_mode", "spatial");
    saveCustomShelves([{ id: "empty-shelf", name: "空书架", kind: "manual", bookHashes: [], createdAtMs: 1 }]);
    try {
      await dom.render(createElement(ShelfView, { ...shelfProps(), compact: true, touchUi: true }));
      await dom.run(() => vi.dynamicImportSettled());

      // Spatial folder dropdown collapses duplicate "按文件夹" / "全部书籍" into a single root mode item.
      const folderBtn = dom.container.querySelector(".shelf-folder-dropdown-btn")!;
      await dom.click(folderBtn);
      const modeItems = dom.container.querySelectorAll(".shelf-folder-menu-mode");
      expect(modeItems).toHaveLength(1);
      await dom.click(folderBtn);

      // Switching to an empty custom shelf still keeps the 1-tap 2D exit and filter buttons accessible.
      await dom.click(dom.container.querySelector(".shelf-space-switch")!);
      await dom.click(dom.container.querySelector('[data-custom-shelf="empty-shelf"]')!);
      expect(dom.container.querySelector(".shelf-nav-rail-spatial-actions .shelf-spatial-exit-btn")).not.toBeNull();
      expect(dom.container.querySelector(".shelf-nav-rail-spatial-actions .shelf-filter-btn")).not.toBeNull();
    } finally { await dom.dispose(); }
  });
});
