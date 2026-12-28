import { createElement } from "react";
import { renderToStaticMarkup } from "react-dom/server";
import { parseHTML } from "linkedom";
import { afterEach, describe, expect, it } from "vitest";
import {
  defaultBackgroundForPreset,
  isThemeBackgroundActiveForView,
  sanitizeCustomThemeBackground,
  shelfBackgroundSurfaceVars,
  THEME_TEXTURE_PRESETS,
} from "../../config/customThemeBackground";
import { sanitizeCustomThemes } from "../../config/customThemes";
import { applyDarkThemeContrast, DARK_THEME_CANDIDATE } from "../../render/darkThemeContrast";
import { buildPresetTextureImage } from "./texturePresets";
import { ThemeBackgroundLayer } from "./ThemeBackgroundLayer";
import {
  deleteThemeBackgroundImage,
  getThemeBackgroundRecord,
  importThemeBackgroundFile,
  pruneUnusedThemeBackgroundImages,
  resetThemeBackgroundStoreForTest,
  ThemeBackgroundImportError,
} from "./themeBackgroundStore";

afterEach(() => {
  resetThemeBackgroundStoreForTest();
});

describe("customThemeBackground data model (#65)", () => {
  it("sanitizes bounds, rejects invalid kinds, and preserves valid preset/image configs", () => {
    expect(sanitizeCustomThemeBackground(null)).toBeUndefined();
    expect(sanitizeCustomThemeBackground({ kind: "none" })).toBeUndefined();
    expect(sanitizeCustomThemeBackground({ kind: "video" })).toBeUndefined();

    const preset = sanitizeCustomThemeBackground({
      kind: "preset",
      presetId: "linen",
      fit: "tile",
      opacity: 9,
      scrimOpacity: -1,
      blurPx: 99,
      scope: "reader",
    });
    expect(preset).toEqual({
      kind: "preset",
      presetId: "linen",
      fit: "tile",
      opacity: 1,
      scrimOpacity: 0,
      blurPx: 24,
      scope: "reader",
    });

    const badImg = sanitizeCustomThemeBackground({
      kind: "image",
      imageId: "../evil/path",
      fit: "invalid",
      opacity: 0.01,
      scrimOpacity: 2,
      blurPx: 10,
      scope: "unknown",
    });
    expect(badImg).toEqual({
      kind: "image",
      fit: "cover",
      opacity: 0.05,
      scrimOpacity: 0.85,
      blurPx: 10,
      scope: "both",
    });
  });

  it("preserves sanitized backgroundMedia inside sanitizeCustomThemes", () => {
    const [theme] = sanitizeCustomThemes([{
      id: "theme1",
      name: "宣纸",
      background: "#f8f4e8",
      foreground: "#2b2520",
      accent: "#9a6b3a",
      backgroundMedia: defaultBackgroundForPreset("inkwash", "shelf"),
    }]);
    expect(theme.backgroundMedia?.kind).toBe("preset");
    expect(theme.backgroundMedia?.presetId).toBe("inkwash");
    expect(theme.backgroundMedia?.scope).toBe("shelf");
  });

  it("checks view scope and empty image guards accurately", () => {
    const preset = defaultBackgroundForPreset("paper", "shelf");
    expect(isThemeBackgroundActiveForView(preset, "shelf")).toBe(true);
    expect(isThemeBackgroundActiveForView(preset, "reader")).toBe(false);

    expect(isThemeBackgroundActiveForView({
      kind: "image",
      fit: "cover",
      opacity: 0.6,
      scrimOpacity: 0.4,
      blurPx: 0,
      scope: "both",
    }, "reader")).toBe(false);
  });

  it("sanitizes 0-100% shelf grid/list opacity and builds matching CSS custom properties (#78)", () => {
    const custom = sanitizeCustomThemeBackground({
      kind: "image",
      imageId: "bg_test_1234",
      fit: "cover",
      opacity: 0.8,
      scrimOpacity: 0.2,
      blurPx: 0,
      scope: "shelf",
      shelfGridOpacity: -0.5,
      shelfListOpacity: 1.8,
    });
    expect(custom?.shelfGridOpacity).toBe(0);
    expect(custom?.shelfListOpacity).toBe(1);
    expect(shelfBackgroundSurfaceVars(custom)).toEqual({
      "--shelf-bg-grid-opacity": "0%",
      "--shelf-bg-grid-blur": "0px",
      "--shelf-bg-list-opacity": "100%",
      "--shelf-bg-list-blur": "8px",
    });
    expect(shelfBackgroundSurfaceVars(defaultBackgroundForPreset("paper", "shelf"))).toEqual({
      "--shelf-bg-grid-opacity": "72%",
      "--shelf-bg-grid-blur": "8px",
      "--shelf-bg-list-opacity": "72%",
      "--shelf-bg-list-blur": "8px",
    });
    expect(shelfBackgroundSurfaceVars(defaultBackgroundForPreset("paper", "reader"))).toBeUndefined();
  });
});

describe("preset textures & ThemeBackgroundLayer (#65)", () => {
  it("generates theme-adaptive SVG data URIs for every preset on light and dark papers", () => {
    const light = { background: "#faf6ee", foreground: "#222222", accent: "#3b82f6" };
    const dark = { background: "#14161a", foreground: "#e5e7eb", accent: "#60a5fa" };
    for (const preset of THEME_TEXTURE_PRESETS) {
      const a = buildPresetTextureImage(preset.id, light);
      const b = buildPresetTextureImage(preset.id, dark);
      expect(a.cssImage).toMatch(/^url\("data:image\/svg\+xml,/);
      expect(b.cssImage).toMatch(/^url\("data:image\/svg\+xml,/);
      expect(a.cssImage).not.toBe(b.cssImage);
    }
  });

  it("renders background layer with blur bleed and readability scrim, and respects scope/suppression", () => {
    const colors = { background: "#f7f3e8", foreground: "#2c241d", accent: "#8c5a2b" };
    const bg = { ...defaultBackgroundForPreset("washi", "both"), scrimOpacity: 0.35, blurPx: 8 };
    const html = renderToStaticMarkup(createElement(ThemeBackgroundLayer, { view: "reader", colors, background: bg }));
    expect(html).toContain("theme-bg-layer is-reader");
    expect(html).toContain("theme-bg-media");
    expect(html).toContain("blur(8px)");
    expect(html).toContain("inset:-16px");
    expect(html).toContain("theme-bg-scrim");

    const suppressed = renderToStaticMarkup(createElement(ThemeBackgroundLayer, {
      view: "reader", colors, background: bg, suppressed: true,
    }));
    expect(suppressed).toBe("");

    const shelfOnly = renderToStaticMarkup(createElement(ThemeBackgroundLayer, {
      view: "reader", colors, background: { ...bg, scope: "shelf" },
    }));
    expect(shelfOnly).toBe("");

    const inlineShelf = renderToStaticMarkup(createElement(ThemeBackgroundLayer, {
      view: "shelf", colors, background: { ...bg, scope: "shelf" }, inline: true,
    }));
    expect(inlineShelf).toContain("theme-bg-layer is-shelf is-inline");
  });
});

describe("themeBackgroundStore validation & garbage collection (#65)", () => {
  it("rejects empty, non-image, and oversized files with typed errors", async () => {
    const empty = new File([], "empty.png", { type: "image/png" });
    await expect(importThemeBackgroundFile(empty)).rejects.toMatchObject({
      name: ThemeBackgroundImportError.name,
      code: "invalid-type",
    });

    const pdf = new File([new Uint8Array([1, 2, 3])], "doc.pdf", { type: "application/pdf" });
    await expect(importThemeBackgroundFile(pdf)).rejects.toMatchObject({ code: "invalid-type" });

    const huge = new File([new Uint8Array(16)], "huge.png", { type: "image/png" });
    Object.defineProperty(huge, "size", { value: 30 * 1024 * 1024 });
    await expect(importThemeBackgroundFile(huge)).rejects.toMatchObject({ code: "too-large" });
  });

  it("persists, retrieves, deletes, and prunes orphaned background blobs cleanly", async () => {
    const f1 = new File([new Uint8Array([137, 80, 78, 71, 13, 10, 26, 10])], "a.png", { type: "image/png" });
    const f2 = new File([new Uint8Array([137, 80, 78, 71, 13, 10, 26, 10, 1])], "b.png", { type: "image/png" });
    const r1 = await importThemeBackgroundFile(f1);
    const r2 = await importThemeBackgroundFile(f2);
    expect((await getThemeBackgroundRecord(r1.id))?.id).toBe(r1.id);
    expect((await getThemeBackgroundRecord(r2.id))?.id).toBe(r2.id);

    await pruneUnusedThemeBackgroundImages(new Set([r1.id]));
    expect((await getThemeBackgroundRecord(r1.id))?.id).toBe(r1.id);
    expect(await getThemeBackgroundRecord(r2.id)).toBeNull();

    await deleteThemeBackgroundImage(r1.id);
    expect(await getThemeBackgroundRecord(r1.id)).toBeNull();
  });
});

describe("darkThemeContrast with transparent background media (#65)", () => {
  it("preserves light text on transparent dark body, repairs author black text, and inverts text inside white callout", () => {
    const { document } = parseHTML(
      `<html data-reader-bg-media="true" data-reader-paper-bg="#141b26"><body>` +
      `<p id="normal">Normal light text</p>` +
      `<p id="hardcoded-black">Hardcoded dark author text</p>` +
      `<div id="white-box"><p id="in-white">Text inside white callout</p></div>` +
      `</body></html>`,
    );
    const styles = new Map<Element, { color: string; backgroundColor: string }>([
      [document.documentElement, { color: "#a9b8c9", backgroundColor: "rgba(0, 0, 0, 0)" }],
      [document.body, { color: "#a9b8c9", backgroundColor: "rgba(0, 0, 0, 0)" }],
      [document.getElementById("normal")!, { color: "#a9b8c9", backgroundColor: "rgba(0, 0, 0, 0)" }],
      [document.getElementById("hardcoded-black")!, { color: "#111111", backgroundColor: "rgba(0, 0, 0, 0)" }],
      [document.getElementById("white-box")!, { color: "#a9b8c9", backgroundColor: "#ffffff" }],
      [document.getElementById("in-white")!, { color: "#a9b8c9", backgroundColor: "rgba(0, 0, 0, 0)" }],
    ]);
    const repairs = new Map<Element, string>();
    applyDarkThemeContrast(document as unknown as Document, {
      theme: "dark",
      foreground: "#a9b8c9",
      background: "#141b26",
      adapter: {
        getComputedStyle: (el) => {
          const entry = styles.get(el) ?? { color: "#a9b8c9", backgroundColor: "rgba(0, 0, 0, 0)" };
          return { ...entry, backgroundImage: "none", opacity: "1", display: "block", visibility: "visible" };
        },
        setColor: (el, color) => { repairs.set(el, color); },
        mark: () => {},
      },
    });
    expect(repairs.get(document.body)).toBeUndefined();
    expect(repairs.get(document.getElementById("normal")!)).toBeUndefined();
    expect(repairs.get(document.getElementById("hardcoded-black")!)).toBe("#a9b8c9");
    expect(repairs.get(document.getElementById("in-white")!)).toBe(DARK_THEME_CANDIDATE);
  });
});
