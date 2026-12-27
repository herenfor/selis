import { strToU8, zipSync } from "fflate";
import { parseHTML } from "linkedom";
import { afterEach, describe, expect, it } from "vitest";
import {
  applyExtensionThemeCss,
  buildSandboxedCardHtml,
  EXTENSION_THEME_STYLE_ID,
  installExtensionZip,
  listActiveCardTemplates,
  listActiveReviewPresets,
  listActiveThemes,
  loadAllCardCustomOptionValues,
  loadSelectedCardTemplateKey,
  makeContributionKey,
  parseExtensionPackZip,
  removeExtension,
  resetExtensionsStateForTest,
  rewriteCssRelativeUrls,
  rewriteExtensionThemeRootSelectors,
  saveCardCustomOptionValues,
  saveSelectedCardTemplateKey,
  setActiveExtensionTheme,
  setExtensionEnabled,
  setExtensionSafeMode,
  getExtensionsSnapshot,
} from "./index";

afterEach(() => {
  resetExtensionsStateForTest();
});

function makePackZip(files: Record<string, string>): Uint8Array {
  const input: Record<string, Uint8Array> = {};
  for (const [k, v] of Object.entries(files)) input[k] = strToU8(v);
  return zipSync(input);
}

describe("Extension Pack v1 manifest & ZIP parser", () => {
  it("parses a wrapped-directory pack with theme, card template, reader style, and review preset", () => {
    const zip = makePackZip({
      "my-pack/manifest.json": JSON.stringify({
        specVersion: 1,
        id: "community.demo-pack",
        name: "Demo Pack",
        version: "1.2.0",
        author: "Tester",
        contributes: {
          themes: [{ id: "ink", name: "Ink", colorScheme: "light", entry: "theme.css" }],
          cardTemplates: [
            {
              id: "retro",
              name: "Retro Card",
              kinds: ["review", "excerpt"],
              entry: "card.html",
              options: [
                { key: "stamp", label: "Stamp", type: "text", default: "SELIS" },
                { key: "grid", label: "Grid", type: "boolean", default: true },
              ],
            },
          ],
          readerStyles: [{ id: "serif", name: "Serif", entry: "reader.css" }],
          reviewPresets: [{ id: "mystery", name: "Mystery", dimensions: ["Plot", "Clues", "Twist", "Mood"] }],
        },
      }),
      "my-pack/theme.css": ":root { --accent: #2c615d; } body { background-image: url('./bg.svg'); }",
      "my-pack/bg.svg": "<svg xmlns='http://www.w3.org/2000/svg' width='10' height='10'/>",
      "my-pack/card.html": "<html><head><link rel='stylesheet' href='./card.css'/></head><body><img src='./bg.svg'/></body></html>",
      "my-pack/card.css": "body { background: url('./bg.svg'); }",
      "my-pack/reader.css": "p { line-height: 2; }",
    });

    const pack = parseExtensionPackZip(zip, 1234);
    expect(pack.manifest.id).toBe("community.demo-pack");
    expect(pack.manifest.contributes.themes).toHaveLength(1);
    expect(pack.manifest.contributes.cardTemplates[0].options).toHaveLength(2);
    expect(pack.manifest.contributes.readerStyles).toHaveLength(1);
    expect(pack.manifest.contributes.reviewPresets[0].dimensions).toEqual(["Plot", "Clues", "Twist", "Mood"]);

    const sandboxHtml = buildSandboxedCardHtml(pack, "card.html");
    expect(sandboxHtml).toContain("Content-Security-Policy");
    expect(sandboxHtml).toContain("window.SeLisCard");
    expect(sandboxHtml).toContain("data:image/svg+xml;base64,");
  });

  it("rejects missing entry files and path traversal", () => {
    const missingEntry = makePackZip({
      "manifest.json": JSON.stringify({
        specVersion: 1,
        id: "community.bad",
        name: "Bad",
        version: "1.0.0",
        contributes: { themes: [{ id: "t", name: "T", entry: "missing.css" }] },
      }),
    });
    expect(() => parseExtensionPackZip(missingEntry)).toThrow(/missing file/);

    const traversal = rewriteCssRelativeUrls("body { background: url('../../etc/passwd'); }", "theme.css", () => "blob:ok");
    expect(traversal).toContain("../../etc/passwd");
  });
});

describe("Extension Pack store & Safe Mode theme runtime", () => {
  it("installs, enables/disables, injects theme CSS, and strips immediately in Safe Mode", async () => {
    resetExtensionsStateForTest();
    const zip = makePackZip({
      "manifest.json": JSON.stringify({
        specVersion: 1,
        id: "community.song",
        name: "Song",
        version: "1.0.0",
        contributes: {
          themes: [{ id: "celadon", name: "Celadon", colorScheme: "light", entry: "theme.css" }],
          cardTemplates: [{ id: "borrow", name: "Borrow", kinds: ["review"], entry: "card.html" }],
          reviewPresets: [{ id: "scifi", name: "SciFi", dimensions: ["Idea", "World", "Style"] }],
        },
      }),
      "theme.css": ":root { --accent: #2c615d; }",
      "card.html": "<html><head></head><body></body></html>",
    });

    await installExtensionZip(zip);
    expect(listActiveThemes()).toHaveLength(1);
    expect(listActiveCardTemplates("review")).toHaveLength(1);
    expect(listActiveCardTemplates("excerpt")).toHaveLength(0);
    expect(listActiveReviewPresets()).toHaveLength(1);

    const { document } = parseHTML("<!doctype html><html><head></head><body></body></html>");
    const themeKey = makeContributionKey("community.song", "celadon");
    setActiveExtensionTheme(themeKey);
    const active = listActiveThemes()[0];
    applyExtensionThemeCss(document, active, false);
    expect(document.getElementById(EXTENSION_THEME_STYLE_ID)?.textContent).toContain("--accent: #2c615d");
    expect(document.documentElement.dataset.extTheme).toBe(themeKey);

    // Safe Mode strips theme CSS and hides all active extensions cleanly.
    setExtensionSafeMode(true);
    expect(listActiveThemes()).toHaveLength(0);
    expect(listActiveCardTemplates("review")).toHaveLength(0);
    applyExtensionThemeCss(document, active, true);
    expect(document.getElementById(EXTENSION_THEME_STYLE_ID)).toBeNull();
    expect(document.documentElement.dataset.extTheme).toBeUndefined();

    // Disable & remove lifecycle.
    setExtensionSafeMode(false);
    await setExtensionEnabled("community.song", false);
    expect(getExtensionsSnapshot().activeThemeKey).toBeNull();
    await removeExtension("community.song");
    expect(getExtensionsSnapshot().packs).toHaveLength(0);
  });

  it("expands :root selectors to override built-in [data-theme] and prepends colorScheme base layer", () => {
    const rewritten = rewriteExtensionThemeRootSelectors(
      '/* :root comment */ :root { --bg: #0b1220; } :root[data-theme="dark"] { color: red; } .x::after { content: ":root"; }',
    );
    expect(rewritten).toContain(":root, :root[data-theme], .app, .app[data-theme] { --bg: #0b1220; }");
    expect(rewritten).toContain("/* :root comment */");
    expect(rewritten).toContain(':root[data-theme="dark"]');
    expect(rewritten).toContain('content: ":root"');

    const zip = makePackZip({
      "manifest.json": JSON.stringify({
        specVersion: 1,
        id: "community.midnight",
        name: "Midnight",
        version: "1.0.0",
        contributes: {
          themes: [{ id: "study", name: "Study", colorScheme: "dark", entry: "theme.css" }],
        },
      }),
      "theme.css": ":root { --bg: #0b1220; --panel-bg: #10192b; }",
    });
    const pack = parseExtensionPackZip(zip);
    const { document } = parseHTML("<!doctype html><html><head></head><body></body></html>");
    applyExtensionThemeCss(
      document,
      {
        key: "community.midnight::study",
        packId: "community.midnight",
        packName: "Midnight",
        contribution: pack.manifest.contributes.themes[0],
        pack,
      },
      false,
    );
    const css = document.getElementById(EXTENSION_THEME_STYLE_ID)?.textContent ?? "";
    expect(css).toContain("color-scheme: dark;");
    expect(css).toContain("--panel-surface:");
    expect(css).toContain(":root, :root[data-theme], .app, .app[data-theme] { --bg: #0b1220;");
  });

  it("persists selected custom card templates and custom option values and prunes them on pack removal", async () => {
    const store = new Map<string, string>();
    const prevStorage = globalThis.localStorage;
    Object.defineProperty(globalThis, "localStorage", {
      configurable: true,
      value: {
        getItem: (k: string) => store.get(k) ?? null,
        setItem: (k: string, v: string) => store.set(k, v),
        removeItem: (k: string) => store.delete(k),
      },
    });
    try {
      const zip = makePackZip({
        "manifest.json": JSON.stringify({
          specVersion: 1,
          id: "community.ticket",
          name: "Ticket",
          version: "1.0.0",
          contributes: {
            cardTemplates: [{ id: "film", name: "Film", kinds: ["review", "excerpt"], entry: "card.html" }],
          },
        }),
        "card.html": "<html><body></body></html>",
      });
      await installExtensionZip(zip);
      const key = makeContributionKey("community.ticket", "film");
      saveSelectedCardTemplateKey("review", key);
      saveCardCustomOptionValues(key, { watermarkText: "NO. 42", showPerforation: false });
      expect(loadSelectedCardTemplateKey("review")).toBe(key);
      expect(loadAllCardCustomOptionValues()[key]).toEqual({ watermarkText: "NO. 42", showPerforation: false });

      await removeExtension("community.ticket");
      expect(loadSelectedCardTemplateKey("review")).toBeNull();
      expect(loadAllCardCustomOptionValues()[key]).toBeUndefined();
    } finally {
      Object.defineProperty(globalThis, "localStorage", { configurable: true, value: prevStorage });
    }
  });
});
