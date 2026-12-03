import { createElement } from "react";
import { renderToStaticMarkup } from "react-dom/server";
import { describe, expect, it } from "vitest";
import { parseHTML } from "linkedom";
import {
  applyColorMatrixToRgba,
  attachReaderPaint,
  buildNativeCssFilter,
  composeColorMatrixChain,
  composeSRGBColorMatrix,
  formatColorMatrix,
  grayscaleFilterMatrix,
  invertFilterMatrix,
  multiplyColorMatrices,
  parseColorMatrix,
  readerVisualFilterNodes,
  saturationFilterMatrix,
  setColorAssistMatrixProvider,
  sharpenFilterKernel,
} from "./readerVisualPaint";
import {
  DEFAULT_VISUAL_PREFERENCES,
  VISUAL_PREFERENCES_STORAGE_KEY,
  loadVisualPreferences,
  normalizeVisualPreferences,
  resetVisualFilterPreferences,
  saveVisualPreferences,
  type ReaderVisualPreferences,
} from "./readerVisualPreferences";
import { isVisualCompareKey, ReaderVisualSettingsPanel } from "../../ui/visual/ReaderVisualSettingsPanel";

function setup() {
  const { document } = parseHTML("<!doctype html><html><body><div id='host'><div id='surface'></div></div></body></html>");
  const host = document.getElementById("host");
  const surface = document.getElementById("surface");
  if (!host || !surface) throw new Error("fixture not built");
  return { document, host, surface };
}

function preferences(patch: Partial<ReaderVisualPreferences> = {}): ReaderVisualPreferences {
  return normalizeVisualPreferences({
    ...DEFAULT_VISUAL_PREFERENCES,
    ...patch,
    colorAssist: {
      ...DEFAULT_VISUAL_PREFERENCES.colorAssist,
      ...(patch.colorAssist ?? {}),
    },
  });
}

function filterChildren(host: HTMLElement): Element[] {
  const filter = host.querySelector("filter");
  return filter ? Array.from(filter.children) : [];
}

function overlayElement(host: HTMLElement): HTMLElement {
  const overlay = host.querySelector(".reader-visual-dim-overlay");
  if (!overlay) throw new Error("overlay not found");
  return overlay as HTMLElement;
}

describe("reader visual color matrix math", () => {
  it("preserves non-commutative 5x5 matrix multiplication with 5th-column offsets", () => {
    // M1: scale R by 0.5 and shift G by +0.2
    const m1 = [
      0.5, 0, 0, 0, 0,
      0, 1, 0, 0, 0.2,
      0, 0, 1, 0, 0,
      0, 0, 0, 1, 0,
    ];
    // M2: invert RGB (-1 * c + 1) and add 0.1 * B to R
    const m2 = [
      -1, 0, 0.1, 0, 1,
      0, -1, 0, 0, 1,
      0, 0, -1, 0, 1,
      0, 0, 0, 1, 0,
    ];

    const m2AfterM1 = multiplyColorMatrices(m2, m1);
    const m1AfterM2 = multiplyColorMatrices(m1, m2);
    expect(m2AfterM1).not.toEqual(m1AfterM2);

    const sample: [number, number, number, number] = [0.4, 0.3, 0.8, 0.65];
    const seq21 = applyColorMatrixToRgba(m2, applyColorMatrixToRgba(m1, sample));
    const fused21 = applyColorMatrixToRgba(m2AfterM1, sample);
    for (let i = 0; i < 4; i += 1) {
      expect(Math.abs(fused21[i] - seq21[i])).toBeLessThan(1e-12);
    }

    const seq12 = applyColorMatrixToRgba(m1, applyColorMatrixToRgba(m2, sample));
    const fused12 = applyColorMatrixToRgba(m1AfterM2, sample);
    for (let i = 0; i < 4; i += 1) {
      expect(Math.abs(fused12[i] - seq12[i])).toBeLessThan(1e-12);
    }

    expect(parseColorMatrix("bad matrix")).toBeNull();
    expect(parseColorMatrix(formatColorMatrix(m2AfterM1))).toHaveLength(20);
  });

  it("fuses saturation -> grayscale -> invert with <= 1e-6 equivalence across an RGB grid", () => {
    const configs = [
      { saturation: 0.5, grayscale: 0.25, invert: true },
      { saturation: 1.75, grayscale: 0.6, invert: true },
      { saturation: 0, grayscale: 0.85, invert: false },
      { saturation: 0.333333, grayscale: 0.666667, invert: true },
    ];

    const steps = [0, 0.25, 0.5, 0.75, 1];
    for (const cfg of configs) {
      const fusedStr = composeSRGBColorMatrix(cfg);
      expect(fusedStr).not.toBeNull();
      const fused = parseColorMatrix(fusedStr!)!;
      expect(fused).toHaveLength(20);

      const mSat = parseColorMatrix(saturationFilterMatrix(cfg.saturation))!;
      const mGray = parseColorMatrix(grayscaleFilterMatrix(cfg.grayscale))!;
      const mInv = parseColorMatrix(invertFilterMatrix())!;

      for (const r of steps) {
        for (const g of steps) {
          for (const b of steps) {
            for (const a of [0.2, 1]) {
              const input: [number, number, number, number] = [r, g, b, a];
              let seq = applyColorMatrixToRgba(mSat, input);
              if (cfg.grayscale > 0) seq = applyColorMatrixToRgba(mGray, seq);
              if (cfg.invert) seq = applyColorMatrixToRgba(mInv, seq);

              const fusedOut = applyColorMatrixToRgba(fused, input);
              for (let c = 0; c < 4; c += 1) {
                expect(Math.abs(fusedOut[c] - seq[c])).toBeLessThan(1e-6);
              }
            }
          }
        }
      }
    }

    expect(composeSRGBColorMatrix({ saturation: 1, grayscale: 0, invert: false })).toBeNull();
    expect(composeColorMatrixChain([])).toEqual([
      1, 0, 0, 0, 0,
      0, 1, 0, 0, 0,
      0, 0, 1, 0, 0,
      0, 0, 0, 1, 0,
    ]);
  });
});

describe("reader visual paint", () => {
  it("bypasses when the total switch is off or compare-original is held", () => {
    const { host, surface } = setup();
    surface.style.color = "red";
    const handle = attachReaderPaint(surface, host, preferences());

    expect(surface.style.filter).toBe("none");
    expect(filterChildren(host)).toEqual([]);
    expect(overlayElement(host).style.display).toBe("none");

    // Pure invert without colorAssist/sharpen uses the native CSS filter fast-path (0 SVG primitives).
    handle.update(preferences({ enabled: true, invert: true, dim: 0.4 }), false);
    expect(surface.style.filter).toBe("invert(1)");
    expect(filterChildren(host)).toEqual([]);
    expect(overlayElement(host).style.display).toBe("block");
    expect(overlayElement(host).style.opacity).toBe("0.4");

    handle.update(preferences({ enabled: true, invert: true, sharpen: 0.5, dim: 0.4 }), false);
    expect(surface.style.filter).toContain('url("#');
    expect(filterChildren(host)).toHaveLength(2);

    handle.update(preferences({ enabled: true, invert: true, sharpen: 0.5, dim: 0.4 }), true);
    expect(surface.style.filter).toBe("none");
    expect(filterChildren(host)).toEqual([]);
    expect(overlayElement(host).style.display).toBe("none");

    handle.update(preferences({ enabled: true, dim: 0.4 }), false);
    expect(surface.style.filter).toBe("none");
    expect(filterChildren(host)).toEqual([]);
    expect(overlayElement(host).style.display).toBe("block");

    handle.dispose();
    expect(surface.style.filter).toBe("");
    expect(surface.style.color).toBe("red");
    expect(host.querySelector(".reader-visual-filter-defs")).toBeNull();
    expect(host.querySelector(".reader-visual-dim-overlay")).toBeNull();
  });

  it("uses native GPU CSS filter fast-path with zero SVG primitives when colorAssist and sharpen are inactive", () => {
    const { host, surface } = setup();
    const prefs = preferences({
      enabled: true,
      saturation: 1.25,
      grayscale: 0.4,
      invert: true,
      sharpen: 0,
      dim: 0.2,
    });
    expect(buildNativeCssFilter(prefs)).toBe("saturate(1.25) grayscale(0.4) invert(1)");
    expect(readerVisualFilterNodes(prefs)).toEqual([]);

    const handle = attachReaderPaint(surface, host, prefs, "white");
    expect(surface.style.filter).toBe("saturate(1.25) grayscale(0.4) invert(1)");
    expect(surface.style.backgroundColor).toBe("white");
    expect(filterChildren(host)).toEqual([]);
    expect(overlayElement(host).style.display).toBe("block");
    expect(overlayElement(host).style.opacity).toBe("0.2");

    handle.update(preferences({ enabled: true, saturation: 0.8 }), false);
    expect(surface.style.filter).toBe("saturate(0.8)");
    expect(filterChildren(host)).toEqual([]);

    handle.dispose();
  });

  it("fuses all sRGB stages into one primitive before feConvolveMatrix and releases on dispose", () => {
    const { host, surface } = setup();
    const prefs = preferences({
      enabled: true,
      saturation: 0.5,
      grayscale: 0.25,
      invert: true,
      sharpen: 0.5,
      dim: 0.3,
    });
    const handle = attachReaderPaint(surface, host, prefs);

    const primitives = filterChildren(host);
    expect(primitives.map((node) => node.tagName.toLowerCase())).toEqual([
      "fecolormatrix",
      "feconvolvematrix",
    ]);
    expect(primitives[0]?.getAttribute("color-interpolation-filters")).toBe("sRGB");
    expect(primitives[0]?.getAttribute("values")).toBe(composeSRGBColorMatrix(prefs));
    expect(primitives[1]?.getAttribute("kernelMatrix")).toBe(sharpenFilterKernel(0.5));
    expect(primitives[1]?.getAttribute("order")).toBe("3");
    expect(primitives[1]?.getAttribute("divisor")).toBe("1");
    expect(primitives[1]?.getAttribute("edgeMode")).toBe("duplicate");
    expect(primitives[1]?.getAttribute("preserveAlpha")).toBe("true");
    expect(primitives[1]?.getAttribute("color-interpolation-filters")).toBe("sRGB");
    expect(primitives[0]?.getAttribute("in")).toBe("SourceGraphic");
    expect(primitives[1]?.getAttribute("in")).toBe(primitives[0]?.getAttribute("result"));

    const overlay = overlayElement(host);
    expect(overlay.style.display).toBe("block");
    expect(overlay.style.opacity).toBe("0.3");
    expect(overlay.getAttribute("style")).toContain("pointer-events:none");

    handle.dispose();
    expect(host.querySelector(".reader-visual-filter-defs")).toBeNull();
    expect(host.querySelector(".reader-visual-dim-overlay")).toBeNull();
    expect(surface.style.filter).toBe("");
  });

  it("emits at most 3 primitives: linearRGB colorAssist, single fused sRGB matrix, and sRGB sharpen", () => {
    const { host, surface } = setup();
    const matrix = "0.1 0.2 0.3 0 0.05 0.4 0.5 0.6 0 0.07 0.7 0.8 0.9 0 0.09 0 0 0 1 0";
    setColorAssistMatrixProvider(() => matrix);
    const prefs = preferences({
      enabled: true,
      saturation: 1.2,
      grayscale: 0.3,
      invert: true,
      sharpen: 0.4,
      colorAssist: { kind: "protan", strength: 0.5 },
    });
    const handle = attachReaderPaint(surface, host, prefs);

    try {
      const primitives = filterChildren(host);
      expect(primitives).toHaveLength(3);
      expect(primitives.map((n) => n.tagName.toLowerCase())).toEqual([
        "fecolormatrix",
        "fecolormatrix",
        "feconvolvematrix",
      ]);
      expect(primitives[0]?.getAttribute("values")).toBe(matrix);
      expect(primitives[0]?.getAttribute("color-interpolation-filters")).toBe("linearRGB");
      expect(primitives[0]?.getAttribute("in")).toBe("SourceGraphic");
      expect(primitives[1]?.getAttribute("color-interpolation-filters")).toBe("sRGB");
      expect(primitives[1]?.getAttribute("values")).toBe(composeSRGBColorMatrix(prefs));
      expect(primitives[1]?.getAttribute("in")).toBe(primitives[0]?.getAttribute("result"));
      expect(primitives[2]?.getAttribute("color-interpolation-filters")).toBe("sRGB");
      expect(primitives[2]?.getAttribute("kernelMatrix")).toBe(sharpenFilterKernel(0.4));
      expect(primitives[2]?.getAttribute("in")).toBe(primitives[1]?.getAttribute("result"));
    } finally {
      setColorAssistMatrixProvider(null);
      handle.dispose();
    }
  });

  it("updates SVG primitive attributes in place without destroying DOM nodes on slider ticks", () => {
    const { host, surface } = setup();
    const handle = attachReaderPaint(surface, host, preferences({
      enabled: true,
      saturation: 0.5,
      sharpen: 0.2,
    }));

    const initialPrimitives = filterChildren(host);
    expect(initialPrimitives).toHaveLength(2);
    const [colorEl, convolveEl] = initialPrimitives;

    // Tick sharpen and saturation -> exact same DOM Element instances must be reused.
    handle.update(preferences({ enabled: true, saturation: 0.75, sharpen: 0.6 }), false);
    const afterTick1 = filterChildren(host);
    expect(afterTick1[0]).toBe(colorEl);
    expect(afterTick1[1]).toBe(convolveEl);
    expect(colorEl.getAttribute("values")).toBe(saturationFilterMatrix(0.75));
    expect(convolveEl.getAttribute("kernelMatrix")).toBe(sharpenFilterKernel(0.6));

    // Tick sharpen only -> color matrix value stays intact and elements remain identical.
    handle.update(preferences({ enabled: true, saturation: 0.75, sharpen: 0.85 }), false);
    const afterTick2 = filterChildren(host);
    expect(afterTick2[0]).toBe(colorEl);
    expect(afterTick2[1]).toBe(convolveEl);
    expect(convolveEl.getAttribute("kernelMatrix")).toBe(sharpenFilterKernel(0.85));

    handle.dispose();
  });

  it("renders the controlled panel and reserves the FX-2 slot", () => {
    const html = renderToStaticMarkup(createElement(ReaderVisualSettingsPanel, {
      value: preferences({ enabled: true, grayscale: 0.5 }),
      onChange: () => {},
      compareOriginal: true,
      onCompareOriginalChange: () => {},
      colorAssistSlot: createElement("div", { id: "fx2-preview" }, "FX-2"),
    }));
    expect(html).toContain("画面滤镜");
    expect(html).toContain('data-visual-slot="color-assist"');
    expect(html).toContain('id="fx2-preview"');
    expect(html).toContain("临时查看原画面");
    expect(html).toContain('aria-pressed="true"');
  });

  it("V1 only treats Space/Enter as temporary original keys", () => {
    expect(isVisualCompareKey(" ")).toBe(true);
    expect(isVisualCompareKey("Enter")).toBe(true);
    expect(isVisualCompareKey("Tab")).toBe(false);
    expect(isVisualCompareKey("Escape")).toBe(false);
  });

  it("I2 does not rebuild the SVG pipeline for equal paint snapshots and still styles new surfaces", () => {
    const { document, host, surface } = setup();
    const handle = attachReaderPaint(surface, host, preferences({
      enabled: true,
      invert: true,
      sharpen: 0.4,
      dim: 0.2,
    }));
    const filter = host.querySelector("filter");
    const firstNode = filter?.firstElementChild ?? null;
    expect(firstNode).not.toBeNull();

    handle.update(preferences({ enabled: true, invert: true, sharpen: 0.4, dim: 0.2 }), false);
    handle.update(preferences({ enabled: true, invert: true, sharpen: 0.4, dim: 0.3 }), false);
    expect(host.querySelector("filter")?.firstElementChild).toBe(firstNode);

    const secondSurface = document.createElement("div");
    const second = attachReaderPaint(secondSurface, host, preferences({
      enabled: true,
      invert: true,
      sharpen: 0.4,
      dim: 0.3,
    }));
    expect(secondSurface.style.filter).toContain("#");
    expect(host.querySelectorAll("filter")).toHaveLength(1);
    expect(host.querySelector("filter")?.firstElementChild).toBe(firstNode);
    second.dispose();
    handle.dispose();
  });

  it("I2 leaves new surfaces unfiltered when only dimming is enabled", () => {
    const { document, host, surface } = setup();
    const snapshot = preferences({ enabled: true, dim: 0.2 });
    const first = attachReaderPaint(surface, host, snapshot, "white");
    const newSurface = document.createElement("div");
    const second = attachReaderPaint(newSurface, host, snapshot, "white");
    expect(surface.style.filter).toBe("none");
    expect(newSurface.style.filter).toBe("none");
    expect(newSurface.style.backgroundColor).toBe(surface.style.backgroundColor);
    second.dispose();
    first.dispose();
  });

  it("shares one viewport filter id and black overlay across visible surfaces", () => {
    const { document, host, surface } = setup();
    const secondSurface = document.createElement("div");
    const first = attachReaderPaint(surface, host, preferences({
      enabled: true,
      invert: true,
      sharpen: 0.5,
      dim: 0.2,
    }));
    const second = attachReaderPaint(secondSurface, host, preferences({
      enabled: true,
      invert: true,
      sharpen: 0.5,
      dim: 0.2,
    }));

    const filters = host.querySelectorAll("filter");
    expect(filters).toHaveLength(1);
    const filterId = filters[0]?.getAttribute("id") ?? "";
    expect(filterId).not.toBe("");
    expect(surface.style.filter).toContain(filterId);
    expect(secondSurface.style.filter).toContain(filterId);
    expect(host.querySelectorAll(".reader-visual-dim-overlay")).toHaveLength(1);

    second.update(preferences({ enabled: true, saturation: 0.5, sharpen: 0.5, dim: 0.2 }), false);
    expect(filterChildren(host)).toHaveLength(2);
    expect(filterChildren(host)[0]?.getAttribute("values")).toBe(saturationFilterMatrix(0.5));

    // Switching to pure saturation collapses all shared surfaces to native CSS filter.
    second.update(preferences({ enabled: true, saturation: 0.5, dim: 0.2 }), false);
    expect(filterChildren(host)).toHaveLength(0);
    expect(surface.style.filter).toBe("saturate(0.5)");
    expect(secondSurface.style.filter).toBe("saturate(0.5)");

    first.dispose();
    expect(surface.style.filter).toBe("");
    expect(secondSurface.style.filter).toBe("saturate(0.5)");
    expect(host.querySelector("filter")).not.toBeNull();
    expect(host.querySelector(".reader-visual-dim-overlay")).not.toBeNull();

    second.dispose();
    expect(secondSurface.style.filter).toBe("");
    expect(host.querySelector("filter")).toBeNull();
    expect(host.querySelector(".reader-visual-dim-overlay")).toBeNull();
  });

  it("updates surface background in place without rebuilding SVG filters", () => {
    const { host, surface } = setup();
    surface.style.backgroundColor = "transparent";
    const initialPrefs = preferences({ enabled: true, invert: true, sharpen: 0.5 });
    const handle = attachReaderPaint(surface, host, initialPrefs, "rgb(255, 255, 255)");

    const initialFilter = host.querySelector("filter");
    expect(initialFilter).not.toBeNull();
    const filterId = initialFilter?.getAttribute("id");
    const firstChild = initialFilter?.firstElementChild ?? null;
    expect(surface.style.backgroundColor).toBe("rgb(255, 255, 255)");

    // 更新为暗色背景：原位生效，未重建滤镜节点
    handle.setSurfaceBackground("rgb(30, 30, 30)");
    expect(surface.style.backgroundColor).toBe("rgb(30, 30, 30)");
    expect(host.querySelector("filter")?.getAttribute("id")).toBe(filterId);
    expect(host.querySelector("filter")?.firstElementChild).toBe(firstChild);

    // 滤镜关闭时，恢复 originalBackground；但已记录的新背景在再次开启时生效
    handle.update(preferences({ enabled: false }), false);
    expect(surface.style.backgroundColor).toBe("transparent");

    handle.setSurfaceBackground("rgb(244, 236, 216)");
    expect(surface.style.backgroundColor).toBe("transparent");

    handle.update(preferences({ enabled: true, invert: true, sharpen: 0.5 }), false);
    expect(surface.style.backgroundColor).toBe("rgb(244, 236, 216)");

    handle.dispose();
    expect(surface.style.backgroundColor).toBe("transparent");
  });

  it("synchronizes compareOriginal=true across existing surfaces and dim overlay when attaching a new surface", () => {
    const { host, surface } = setup();
    const secondSurface = host.ownerDocument.createElement("iframe");
    host.appendChild(secondSurface);
    const activePrefs = preferences({ enabled: true, invert: true, dim: 0.35 });

    const first = attachReaderPaint(surface, host, activePrefs, "rgb(255, 255, 255)", { compareOriginal: false });
    expect(surface.style.filter).toBe("invert(1)");
    const overlay = host.querySelector(".reader-visual-dim-overlay") as HTMLElement | null;
    expect(overlay?.style.display).toBe("block");

    // 挂载第二表面时直接携带 compareOriginal=true：不得提前改写状态导致短路，两个表面与调暗层均必须立即清除
    const second = attachReaderPaint(secondSurface, host, activePrefs, "rgb(255, 255, 255)", { compareOriginal: true });
    first.update(activePrefs, true);
    second.update(activePrefs, true);
    expect(surface.style.filter).toBe("none");
    expect(secondSurface.style.filter).toBe("none");
    expect(overlay?.style.display).toBe("none");

    // 退出原图对比后全部恢复
    first.update(activePrefs, false);
    expect(surface.style.filter).toBe("invert(1)");
    expect(secondSurface.style.filter).toBe("invert(1)");
    expect(overlay?.style.display).toBe("block");

    first.dispose();
    second.dispose();
    expect(host.querySelectorAll(".reader-visual-dim-overlay")).toHaveLength(0);
  });

  it("synchronously suspends sharpen on setInteractiveDegraded(true) and restores via rAF on false", () => {
    const rafCallbacks: Array<() => void> = [];
    const cancelledFrames: number[] = [];
    const origRaf = globalThis.requestAnimationFrame;
    const origCancel = globalThis.cancelAnimationFrame;
    (globalThis as Record<string, unknown>).requestAnimationFrame = (cb: () => void) => {
      rafCallbacks.push(cb);
      return rafCallbacks.length;
    };
    (globalThis as Record<string, unknown>).cancelAnimationFrame = (id: number) => {
      cancelledFrames.push(id);
    };

    try {
      const { document, host, surface } = setup();
      const secondSurface = document.createElement("div");

      // 1) sharpen + invert -> setInteractiveDegraded(true) collapses synchronously to CSS invert(1)
      const h1 = attachReaderPaint(surface, host, preferences({
        enabled: true,
        invert: true,
        sharpen: 0.6,
      }));
      const h2 = attachReaderPaint(secondSurface, host, preferences({
        enabled: true,
        invert: true,
        sharpen: 0.6,
      }));

      expect(surface.style.filter).toContain('url("#');
      expect(secondSurface.style.filter).toContain('url("#');
      expect(filterChildren(host)).toHaveLength(2);

      // Degradation entry MUST flush synchronously (0 rAF ticks needed)
      h1.setInteractiveDegraded(true);
      expect(rafCallbacks).toHaveLength(0);
      expect(surface.style.filter).toBe("invert(1)");
      expect(secondSurface.style.filter).toBe("invert(1)");
      expect(filterChildren(host)).toEqual([]);

      // While h2 is also degraded, releasing h1 keeps group degraded.
      h2.setInteractiveDegraded(true);
      h1.setInteractiveDegraded(false);
      expect(rafCallbacks).toHaveLength(0);
      expect(surface.style.filter).toBe("invert(1)");

      // Releasing last degraded handle schedules rAF to restore sharpen.
      h2.setInteractiveDegraded(false);
      expect(rafCallbacks).toHaveLength(1);
      expect(surface.style.filter).toBe("invert(1)");

      // Re-entering degraded before rAF fires cancels the pending restore rAF.
      h1.setInteractiveDegraded(true);
      expect(cancelledFrames).toEqual([1]);
      expect(surface.style.filter).toBe("invert(1)");

      // Release and flush rAF -> sharpen restored.
      h1.setInteractiveDegraded(false);
      expect(rafCallbacks).toHaveLength(2);
      rafCallbacks[1]();
      expect(surface.style.filter).toContain('url("#');
      expect(secondSurface.style.filter).toContain('url("#');
      expect(filterChildren(host)).toHaveLength(2);

      // 2) sharpen-only collapses synchronously to "none", and new degraded surface inherits immediately
      h1.update(preferences({ enabled: true, sharpen: 0.5 }), false);
      rafCallbacks[2]();
      expect(surface.style.filter).toContain('url("#');
      expect(filterChildren(host)).toHaveLength(1);

      const thirdSurface = document.createElement("div");
      const h3 = attachReaderPaint(
        thirdSurface,
        host,
        preferences({ enabled: true, sharpen: 0.5 }),
        null,
        { interactiveDegraded: true },
      );
      expect(surface.style.filter).toBe("none");
      expect(thirdSurface.style.filter).toBe("none");
      expect(filterChildren(host)).toEqual([]);

      // Disposing the only degraded surface restores sharpen for remaining surfaces via rAF.
      h3.dispose();
      expect(rafCallbacks).toHaveLength(4);
      rafCallbacks[3]();
      expect(surface.style.filter).toContain('url("#');
      expect(filterChildren(host)).toHaveLength(1);

      h2.dispose();
      h1.dispose();
    } finally {
      (globalThis as Record<string, unknown>).requestAnimationFrame = origRaf;
      (globalThis as Record<string, unknown>).cancelAnimationFrame = origCancel;
    }
  });
});

describe("reader visual preferences", () => {
  it("sanitizes old/corrupt local values at the read boundary and preserves the FX-2 slot on reset", () => {
    const values = new Map<string, string>();
    const storage = {
      getItem: (key: string) => values.get(key) ?? null,
      setItem: (key: string, value: string) => { values.set(key, value); },
    };

    values.set(VISUAL_PREFERENCES_STORAGE_KEY, JSON.stringify({
      enabled: "yes",
      invert: true,
      grayscale: 2,
      saturation: -1,
      sharpen: 0.5,
      dim: 9,
      colorAssist: { kind: "deutan", strength: "nope" },
    }));
    const loaded = loadVisualPreferences(storage);
    expect(loaded.enabled).toBe(false);
    expect(loaded.invert).toBe(true);
    expect(loaded.grayscale).toBe(1);
    expect(loaded.saturation).toBe(0);
    expect(loaded.sharpen).toBe(0.5);
    expect(loaded.dim).toBe(0.8);
    expect(loaded.colorAssist).toEqual({ kind: "deutan", strength: 0.5 });

    values.set(VISUAL_PREFERENCES_STORAGE_KEY, "{bad json");
    expect(loadVisualPreferences(storage)).toEqual(DEFAULT_VISUAL_PREFERENCES);

    const reset = resetVisualFilterPreferences({
      ...loaded,
      enabled: true,
      colorAssist: { kind: "tritan", strength: 0.9 },
    });
    expect(reset.enabled).toBe(false);
    expect(reset.grayscale).toBe(0);
    expect(reset.colorAssist).toEqual({ kind: "tritan", strength: 0.9 });

    saveVisualPreferences(reset, storage);
    expect(JSON.parse(values.get(VISUAL_PREFERENCES_STORAGE_KEY) ?? "{}")).toEqual(reset);
  });
});
