import { createElement } from "react";
import { renderToStaticMarkup } from "react-dom/server";
import { parseHTML } from "linkedom";
import { afterEach, describe, expect, it } from "vitest";
import {
  defaultBackgroundForPreset,
  isThemeBackgroundActiveForView,
  resolveThemeBackgroundPriority,
  sanitizeCustomThemeBackground,
  shelfBackgroundSurfaceVars,
  THEME_TEXTURE_PRESETS,
} from "../../config/customThemeBackground";
import { sanitizeCustomThemes } from "../../config/customThemes";
import { applyDarkThemeContrast, DARK_THEME_CANDIDATE } from "../../render/darkThemeContrast";
import { syncReaderBackgroundMediaOnDocument } from "../../render/readerTheme";
import { createReactDomHarness } from "../../test/reactDomHarness";
import { buildPresetTextureImage } from "./texturePresets";
import { ThemeBackgroundEditorSection } from "./ThemeBackgroundEditorSection";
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

  it("sanitizes reader background priority (follow/force) and defaults to follow (#80)", () => {
    expect(resolveThemeBackgroundPriority(undefined)).toBe("follow");
    expect(resolveThemeBackgroundPriority(defaultBackgroundForPreset("paper", "both"))).toBe("follow");

    const forced = sanitizeCustomThemeBackground({
      kind: "image",
      imageId: "bg_prio_1",
      fit: "cover",
      opacity: 0.7,
      scrimOpacity: 0.2,
      blurPx: 0,
      scope: "both",
      priority: "force",
    });
    expect(forced?.priority).toBe("force");
    expect(resolveThemeBackgroundPriority(forced)).toBe("force");

    const invalid = sanitizeCustomThemeBackground({
      kind: "image",
      imageId: "bg_prio_2",
      fit: "cover",
      opacity: 0.7,
      scrimOpacity: 0.2,
      blurPx: 0,
      scope: "both",
      priority: "bogus",
    });
    expect(invalid?.priority).toBeUndefined();
    expect(resolveThemeBackgroundPriority(invalid)).toBe("follow");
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

describe("reader background priority and shelf-return anti-flash (#80)", () => {
  it("respects inline !important body background-color in follow mode and overrides/restores cleanly in force mode", () => {
    const { document } = parseHTML(
      `<html><body style="background-color: rgb(255, 240, 200) !important; color: rgb(20, 20, 20)"><p>Hi</p></body></html>`,
    );
    const doc = document as unknown as Document;

    syncReaderBackgroundMediaOnDocument(doc, true, "follow", "#f7f3e8");
    expect(doc.documentElement.getAttribute("data-reader-bg-media")).toBe("true");
    expect(doc.documentElement.getAttribute("data-reader-bg-priority")).toBe("follow");
    expect(doc.body.style.getPropertyValue("background-color")).toContain("rgb(255, 240, 200)");

    syncReaderBackgroundMediaOnDocument(doc, true, "force", "#f7f3e8");
    expect(doc.documentElement.getAttribute("data-reader-bg-priority")).toBe("force");
    expect(doc.body.style.getPropertyValue("background-color")).toContain("transparent");
    expect(doc.body.style.getPropertyValue("color")).toBe("rgb(20, 20, 20)");

    syncReaderBackgroundMediaOnDocument(doc, true, "follow", "#f7f3e8");
    expect(doc.documentElement.getAttribute("data-reader-bg-priority")).toBe("follow");
    expect(doc.body.style.getPropertyValue("background-color")).toContain("rgb(255, 240, 200)");

    syncReaderBackgroundMediaOnDocument(doc, true, "force", "#f7f3e8");
    syncReaderBackgroundMediaOnDocument(doc, false, "follow", "#f7f3e8");
    expect(doc.documentElement.hasAttribute("data-reader-bg-media")).toBe(false);
    expect(doc.documentElement.hasAttribute("data-reader-bg-priority")).toBe(false);
    expect(doc.body.style.getPropertyValue("background-color")).toContain("rgb(255, 240, 200)");
  });

  it("does not strip data-reader-bg-media from live reader iframes when inline shelf-return background mounts", async () => {
    const dom = createReactDomHarness();
    const colors = { background: "#f7f3e8", foreground: "#2c241d", accent: "#8c5a2b" };
    const bg = { ...defaultBackgroundForPreset("paper", "both"), priority: "force" as const };
    const host = document.createElement("div");
    host.className = "reader-presentation-host";
    const iframe = document.createElement("iframe");
    const chapter = parseHTML(`<html><body style="background-color: #ffe0b2 !important"><p>Chapter</p></body></html>`);
    Object.defineProperty(iframe, "contentDocument", { value: chapter.document, configurable: true });
    host.appendChild(iframe);
    document.body.appendChild(host);
    try {
      // 1. Reader is active with force background media.
      await dom.render(createElement(ThemeBackgroundLayer, { view: "reader", colors, background: bg }));
      expect(chapter.document.documentElement.getAttribute("data-reader-bg-media")).toBe("true");
      expect(chapter.document.documentElement.getAttribute("data-reader-bg-priority")).toBe("force");
      expect(chapter.document.body.style.getPropertyValue("background-color")).toContain("transparent");

      // 2. Shelf return prepares an inline shelf ThemeBackgroundLayer while the reader iframe is still on screen.
      await dom.render(createElement(
        "div",
        null,
        createElement(ThemeBackgroundLayer, { view: "reader", colors, background: bg }),
        createElement(ThemeBackgroundLayer, { view: "shelf", colors, background: bg, inline: true }),
      ));
      // Must NOT strip data-reader-bg-media or expose the book's body background color during return!
      expect(chapter.document.documentElement.getAttribute("data-reader-bg-media")).toBe("true");
      expect(chapter.document.documentElement.getAttribute("data-reader-bg-priority")).toBe("force");
      expect(chapter.document.body.style.getPropertyValue("background-color")).toContain("transparent");

      // 3. Disabling background while still inside reader cleans up and restores the book's background color.
      await dom.render(createElement(ThemeBackgroundLayer, { view: "reader", colors, background: undefined }));
      expect(chapter.document.documentElement.hasAttribute("data-reader-bg-media")).toBe(false);
      expect(chapter.document.body.style.getPropertyValue("background-color")).toContain("#ffe0b2");
    } finally {
      host.remove();
      await dom.dispose();
    }
  });

  it("exposes follow/force priority control in ThemeBackgroundEditorSection only when reader scope is active", async () => {
    const dom = createReactDomHarness();
    const setBackground = (id: string, next: unknown) => calls.push([id, next]);
    const calls: Array<[string, unknown]> = [];
    const baseTheme = {
      id: "t1",
      name: "纸韵",
      background: "#f7f3e8",
      foreground: "#2c241d",
      accent: "#8c5a2b",
      backgroundMedia: defaultBackgroundForPreset("paper", "both"),
    };
    const controls = {
      themes: [baseTheme],
      activeId: "t1",
      activeTheme: baseTheme,
      canCreate: true,
      select() {},
      create: () => null,
      setColors() {},
      setBackground,
      rename() {},
      remove() {},
    };
    try {
      await dom.render(createElement(ThemeBackgroundEditorSection, { theme: baseTheme, controls }));
      const radios = [...dom.container.querySelectorAll<HTMLButtonElement>('[role="radio"]')];
      const forceBtn = radios.find((btn) => btn.textContent === "强制");
      const followBtn = radios.find((btn) => btn.textContent === "跟随");
      expect(followBtn?.getAttribute("aria-checked")).toBe("true");
      expect(forceBtn?.getAttribute("aria-checked")).toBe("false");
      await dom.click(forceBtn!);
      expect(calls[calls.length - 1]?.[1]).toMatchObject({ priority: "force" });

      // Shelf-only scope hides the reader priority control.
      await dom.render(createElement(ThemeBackgroundEditorSection, {
        theme: { ...baseTheme, backgroundMedia: defaultBackgroundForPreset("paper", "shelf") },
        controls,
      }));
      const shelfRadios = [...dom.container.querySelectorAll<HTMLButtonElement>('[role="radio"]')];
      expect(shelfRadios.find((btn) => btn.textContent === "强制")).toBeUndefined();
    } finally {
      await dom.dispose();
    }
  });
});

describe("themeBackground.css shelf chrome harmony", () => {
  it("keeps desktop shelf titlebar/sidebar matte translucent over shelf bg media and aligns 40px inline return offset", async () => {
    const { readFile } = await import("node:fs/promises");
    const css = await readFile(new URL("./themeBackground.css", import.meta.url), "utf8");

    // 1. Inline shelf-return wallpaper accounts for both 38px reader bar and 40px integrated desktop shelf bar.
    expect(css).toMatch(
      /\.app:has\(>\s*\.titlebar:not\(\.is-mobile-compact\)\)\s+\.shelf-stack\[data-shelf-bg-media="true"\]\s*>\s*\.theme-bg-layer\.is-inline\s*\{\s*top:\s*-38px;/,
    );
    expect(css).toMatch(
      /\.app:has\(>\s*\.titlebar-shelf\s+#selis-shelf-titlebar-host:not\(:empty\)\)\s+\.shelf-stack\[data-shelf-bg-media="true"\]\s*>\s*\.theme-bg-layer\.is-inline\s*\{\s*top:\s*-40px;/,
    );

    // 2. Shelf shell stacks cleanly above inline wallpaper during return transition.
    expect(css).toContain('.shelf-stack[data-shelf-bg-media="true"] > .shelf-shell');

    // 3. PC integrated titlebar translucency selector carries #selis-shelf-titlebar-host specificity
    //    so it overrides titleBar.css while staying excluded during 3D Spatial Shelf.
    expect(css).toMatch(
      /\.app\[data-shelf-bg-media="true"\]:not\(:has\(\.spatial-viewport\)\)\s+\.titlebar-shelf:has\(#selis-shelf-titlebar-host:not\(:empty\)\)\s*\{\s*background:\s*color-mix\(in srgb,\s*var\(--fg\)\s*3\.2%,\s*color-mix\(in srgb,\s*var\(--bg\)\s*84%,\s*transparent\)\);/,
    );

    // 4. Docked shelf sidebar shares matte translucency over shelf wallpaper (floating drawer remains opaque).
    expect(css).toMatch(
      /\.app\[data-shelf-bg-media="true"\]:not\(:has\(\.spatial-viewport\)\)\s+\.shelf-sidebar:not\(\.is-drawer\),[\s\S]*?\.shelf-stack\[data-shelf-bg-media="true"\]:not\(:has\(\.spatial-viewport\)\)\s+\.shelf-sidebar:not\(\.is-drawer\)\s*\{\s*background:\s*color-mix\(in srgb,\s*var\(--fg\)\s*3\.2%,\s*color-mix\(in srgb,\s*var\(--bg\)\s*86%,\s*transparent\)\);/,
    );
  });
});
