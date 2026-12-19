import { describe, expect, it } from "vitest";
import { DEFAULT_SETTINGS, type ReaderSettings } from "../../render/settings";
import {
  buildLayoutIdentityKey,
  classifySettingsUpdate,
  requiresDocumentReload,
  sameUserFonts,
  type ReaderCustomFontAsset,
} from "./settingsUpdatePolicy";

function makeBaseSettings(overrides: Partial<ReaderSettings> = {}): ReaderSettings {
  return {
    ...DEFAULT_SETTINGS,
    fontFamily: undefined,
    customFontName: undefined,
    fontSource: undefined,
    customFontId: undefined,
    forceFontOverride: false,
    splitHeadingFont: false,
    headingFontName: undefined,
    headingFontSource: undefined,
    headingFontId: undefined,
    footnoteFontName: undefined,
    footnoteFontSource: undefined,
    footnoteFontId: undefined,
    customFonts: [],
    customCss: "",
    pageMarginsPx: { top: 24, right: 24, bottom: 24, left: 24 },
    lineHeight: 1.6,
    fontWeight: 400,
    letterSpacingPx: 0,
    wordSpacingPx: 0,
    ...overrides,
  };
}

describe("settingsUpdatePolicy", () => {
  it("classifies chrome-only changes and structurally equivalent arrays/objects as 'none'", () => {
    const signal = new AbortController().signal;
    const baseFonts: ReaderCustomFontAsset[] = [{ family: "BookFont", url: "blob:book-font" }];
    const base = makeBaseSettings({
      customFonts: baseFonts,
      bookContentPermissions: {
        networkEnabled: true,
        javascriptEnabled: false,
        signal,
      },
    });

    const cases: Array<[string, ReaderSettings]> = [
      ["preloadNextChapter", { ...base, preloadNextChapter: true }],
      ["seamlessChapterTurn", { ...base, seamlessChapterTurn: true }],
      ["turnAnimation", { ...base, turnAnimation: "cover" }],
      ["footnoteFontName", { ...base, footnoteFontName: "PingFang SC" }],
      ["footnoteFontSource", { ...base, footnoteFontSource: "imported" }],
      ["footnoteFontId", { ...base, footnoteFontId: "fn-1" }],
      ["new customFonts array with same items", { ...base, customFonts: [{ family: "BookFont", url: "blob:book-font" }] }],
      [
        "new bookContentPermissions object with identical fields",
        {
          ...base,
          bookContentPermissions: {
            networkEnabled: true,
            javascriptEnabled: false,
            signal,
          },
        },
      ],
    ];

    for (const [label, next] of cases) {
      expect(classifySettingsUpdate(base, next), label).toEqual({
        action: "none",
        themeChanged: false,
        fontAssetsChanged: false,
        customCssChanged: false,
        affectsLayout: false,
      });
    }

    // External userFonts matching structurally (including undefined vs []) also yield "none".
    const noFonts = makeBaseSettings({ customFonts: undefined });
    expect(sameUserFonts(undefined, [])).toBe(true);
    expect(
      classifySettingsUpdate(
        noFonts,
        { ...noFonts, customFonts: [] },
        [{ family: "A", url: "blob:a" }],
        [{ family: "A", url: "blob:a" }],
      ).action,
    ).toBe("none");

    // Undefined vs empty customCss also yields "none".
    const undefCss = makeBaseSettings({ customCss: undefined });
    expect(classifySettingsUpdate(undefCss, { ...undefCss, customCss: "" }).action).toBe("none");
  });

  it("classifies pure builtin and custom theme changes as 'theme-only'", () => {
    const base = makeBaseSettings();
    const darkPlan = classifySettingsUpdate(base, { ...base, theme: "dark" });
    expect(darkPlan).toEqual({
      action: "theme-only",
      themeChanged: true,
      fontAssetsChanged: false,
      customCssChanged: false,
      affectsLayout: false,
    });

    const customTheme = "c:112233445566aabbcc" as const;
    const customPlan = classifySettingsUpdate(base, {
      ...base,
      theme: customTheme,
      preloadNextChapter: true,
      turnAnimation: "fade",
    });
    expect(customPlan).toEqual({
      action: "theme-only",
      themeChanged: true,
      fontAssetsChanged: false,
      customCssChanged: false,
      affectsLayout: false,
    });

    const customToCustom = classifySettingsUpdate(
      { ...base, theme: customTheme },
      { ...base, theme: "c:223344556677bbccdd" },
    );
    expect(customToCustom.action).toBe("theme-only");
    expect(customToCustom.themeChanged).toBe(true);
  });

  it("classifies every typography, font, margin, column, gap, direction, and customCss change as 'style-reflow'", () => {
    const base = makeBaseSettings();

    const styleChanges: Array<{
      name: string;
      next: ReaderSettings;
      fontAssetsChanged?: boolean;
      customCssChanged?: boolean;
    }> = [
      { name: "fontSizePx", next: { ...base, fontSizePx: 20 } },
      { name: "lineHeight", next: { ...base, lineHeight: 1.9 } },
      { name: "fontWeight", next: { ...base, fontWeight: 700 } },
      { name: "letterSpacingPx", next: { ...base, letterSpacingPx: 1.5 } },
      { name: "wordSpacingPx", next: { ...base, wordSpacingPx: 3 } },
      { name: "pageMarginsPx.top", next: { ...base, pageMarginsPx: { ...base.pageMarginsPx, top: 36 } } },
      { name: "pageMarginsPx.right", next: { ...base, pageMarginsPx: { ...base.pageMarginsPx, right: 36 } } },
      { name: "pageMarginsPx.bottom", next: { ...base, pageMarginsPx: { ...base.pageMarginsPx, bottom: 36 } } },
      { name: "pageMarginsPx.left", next: { ...base, pageMarginsPx: { ...base.pageMarginsPx, left: 36 } } },
      { name: "gapPx", next: { ...base, gapPx: 48 } },
      { name: "spreadGapMode", next: { ...base, spreadGapMode: "manual" } },
      { name: "columnsPerView", next: { ...base, columnsPerView: 2 } },
      { name: "txtIndent", next: { ...base, txtIndent: true } },
      { name: "pageDirection", next: { ...base, pageDirection: "ltr" } },
      { name: "illustrationLayout", next: { ...base, illustrationLayout: "inline" } },
      { name: "forceHorizontal", next: { ...base, forceHorizontal: true } },
      { name: "customCss", next: { ...base, customCss: "p { text-indent: 2em; }" }, customCssChanged: true },
      { name: "fontFamily", next: { ...base, fontFamily: "serif" }, fontAssetsChanged: true },
      { name: "customFontName", next: { ...base, customFontName: "MyFont" }, fontAssetsChanged: true },
      { name: "fontSource", next: { ...base, fontSource: "imported" }, fontAssetsChanged: true },
      { name: "customFontId", next: { ...base, customFontId: "font-id-1" }, fontAssetsChanged: true },
      { name: "forceFontOverride", next: { ...base, forceFontOverride: true }, fontAssetsChanged: true },
      { name: "splitHeadingFont", next: { ...base, splitHeadingFont: true }, fontAssetsChanged: true },
      { name: "headingFontName", next: { ...base, headingFontName: "TitleFont" }, fontAssetsChanged: true },
      { name: "headingFontSource", next: { ...base, headingFontSource: "imported" }, fontAssetsChanged: true },
      { name: "headingFontId", next: { ...base, headingFontId: "head-id-1" }, fontAssetsChanged: true },
      {
        name: "customFonts",
        next: { ...base, customFonts: [{ family: "Imported", url: "blob:imported" }] },
        fontAssetsChanged: true,
      },
    ];

    for (const item of styleChanges) {
      const plan = classifySettingsUpdate(base, item.next);
      expect(plan, item.name).toEqual({
        action: "style-reflow",
        themeChanged: false,
        fontAssetsChanged: item.fontAssetsChanged ?? false,
        customCssChanged: item.customCssChanged ?? false,
        affectsLayout: true,
      });
    }

    // External userFonts delta also triggers style-reflow with fontAssetsChanged: true.
    const externalFontsPlan = classifySettingsUpdate(
      base,
      base,
      [{ family: "A", url: "blob:1" }],
      [{ family: "A", url: "blob:2" }],
    );
    expect(externalFontsPlan).toEqual({
      action: "style-reflow",
      themeChanged: false,
      fontAssetsChanged: true,
      customCssChanged: false,
      affectsLayout: true,
    });

    // Combined theme + style-reflow preserves themeChanged: true while running style-reflow.
    const combined = classifySettingsUpdate(base, { ...base, theme: "dark", fontSizePx: 22 });
    expect(combined).toEqual({
      action: "style-reflow",
      themeChanged: true,
      fontAssetsChanged: false,
      customCssChanged: false,
      affectsLayout: true,
    });
  });

  it("treats illustrationLayout as a layout identity and ignores explicit default equivalence", () => {
    const base = makeBaseSettings();
    expect(classifySettingsUpdate({ ...base, illustrationLayout: undefined }, { ...base, illustrationLayout: "auto" }).action).toBe("none");
    const key = buildLayoutIdentityKey(1200, 800, base);
    expect(buildLayoutIdentityKey(1200, 800, { ...base, illustrationLayout: "fullpage" })).not.toBe(key);
    expect(buildLayoutIdentityKey(1200, 800, { ...base, illustrationLayout: "inline" })).not.toBe(key);
    expect(classifySettingsUpdate(base, { ...base, illustrationLayout: "fullpage" })).toEqual({
      action: "style-reflow",
      themeChanged: false,
      fontAssetsChanged: false,
      customCssChanged: false,
      affectsLayout: true,
    });
  });

  it("classifies readingMode and structural bookContentPermissions changes as 'document-reload'", () => {
    const ac1 = new AbortController();
    const ac2 = new AbortController();
    const base = makeBaseSettings({
      bookContentPermissions: {
        networkEnabled: true,
        javascriptEnabled: false,
        signal: ac1.signal,
      },
    });

    // Equivalent object wrapper must NOT require reload.
    const equivalent = {
      ...base,
      bookContentPermissions: {
        networkEnabled: true,
        javascriptEnabled: false,
        signal: ac1.signal,
      },
    };
    expect(requiresDocumentReload(base, equivalent)).toBe(false);
    expect(classifySettingsUpdate(base, equivalent).action).toBe("none");

    // Any changed permission field or readingMode requires document reload.
    const reloadCases: Array<[string, ReaderSettings]> = [
      ["readingMode", { ...base, readingMode: "scroll" }],
      ["permissions cleared", { ...base, bookContentPermissions: undefined }],
      [
        "networkEnabled changed",
        { ...base, bookContentPermissions: { networkEnabled: false, javascriptEnabled: false, signal: ac1.signal } },
      ],
      [
        "javascriptEnabled changed",
        { ...base, bookContentPermissions: { networkEnabled: true, javascriptEnabled: true, signal: ac1.signal } },
      ],
      [
        "signal instance changed",
        { ...base, bookContentPermissions: { networkEnabled: true, javascriptEnabled: false, signal: ac2.signal } },
      ],
    ];

    for (const [label, next] of reloadCases) {
      expect(requiresDocumentReload(base, next), label).toBe(true);
      const plan = classifySettingsUpdate(base, next);
      expect(plan.action, label).toBe("document-reload");
      expect(plan.affectsLayout, label).toBe(true);
    }

    const fromUndefPrev = makeBaseSettings({ bookContentPermissions: undefined });
    expect(requiresDocumentReload(fromUndefPrev, base)).toBe(true);
    expect(classifySettingsUpdate(fromUndefPrev, base).action).toBe("document-reload");

    // Mutating signal.aborted relative to another permission object triggers reload.
    const abortedController = new AbortController();
    const activePerm = {
      networkEnabled: true,
      javascriptEnabled: false,
      signal: { aborted: false } as AbortSignal,
    };
    const abortedPerm = {
      networkEnabled: true,
      javascriptEnabled: false,
      signal: abortedController.signal,
    };
    abortedController.abort();
    expect(
      requiresDocumentReload(
        makeBaseSettings({ bookContentPermissions: activePerm }),
        makeBaseSettings({ bookContentPermissions: abortedPerm }),
      ),
    ).toBe(true);
  });

  it("buildLayoutIdentityKey ignores chrome/theme settings and changes on every layout/document dimension", () => {
    const signal1 = new AbortController().signal;
    const signal2 = new AbortController().signal;
    const base = makeBaseSettings({
      customFonts: [{ family: "Body", url: "blob:body" }],
      bookContentPermissions: { networkEnabled: true, javascriptEnabled: false, signal: signal1 },
    });
    const baseKey = buildLayoutIdentityKey(800, 600, base);

    // Ignored fields must keep identical key.
    expect(
      buildLayoutIdentityKey(800, 600, {
        ...base,
        theme: "dark",
        turnAnimation: "none",
        preloadNextChapter: true,
        seamlessChapterTurn: true,
        footnoteFontName: "PingFang SC",
        footnoteFontSource: "imported",
        footnoteFontId: "fn-1",
        customFonts: [{ family: "Body", url: "blob:body" }],
        bookContentPermissions: { networkEnabled: true, javascriptEnabled: false, signal: signal1 },
      }),
    ).toBe(baseKey);

    const mutations: Array<[string, string]> = [
      ["width", buildLayoutIdentityKey(900, 600, base)],
      ["height", buildLayoutIdentityKey(800, 700, base)],
      ["userFonts param", buildLayoutIdentityKey(800, 600, base, [{ family: "Body", url: "blob:other" }])],
      ["readingMode", buildLayoutIdentityKey(800, 600, { ...base, readingMode: "scroll" })],
      [
        "bookContentPermissions.networkEnabled",
        buildLayoutIdentityKey(800, 600, {
          ...base,
          bookContentPermissions: { networkEnabled: false, javascriptEnabled: false, signal: signal1 },
        }),
      ],
      [
        "bookContentPermissions.signal",
        buildLayoutIdentityKey(800, 600, {
          ...base,
          bookContentPermissions: { networkEnabled: true, javascriptEnabled: false, signal: signal2 },
        }),
      ],
      ["fontSizePx", buildLayoutIdentityKey(800, 600, { ...base, fontSizePx: 20 })],
      ["fontFamily", buildLayoutIdentityKey(800, 600, { ...base, fontFamily: "serif" })],
      ["customFontName", buildLayoutIdentityKey(800, 600, { ...base, customFontName: "Custom" })],
      ["fontSource", buildLayoutIdentityKey(800, 600, { ...base, fontSource: "imported" })],
      ["customFontId", buildLayoutIdentityKey(800, 600, { ...base, customFontId: "f1" })],
      ["forceFontOverride", buildLayoutIdentityKey(800, 600, { ...base, forceFontOverride: true })],
      ["splitHeadingFont", buildLayoutIdentityKey(800, 600, { ...base, splitHeadingFont: true })],
      ["headingFontName", buildLayoutIdentityKey(800, 600, { ...base, headingFontName: "Head" })],
      ["headingFontSource", buildLayoutIdentityKey(800, 600, { ...base, headingFontSource: "imported" })],
      ["headingFontId", buildLayoutIdentityKey(800, 600, { ...base, headingFontId: "h1" })],
      ["customCss", buildLayoutIdentityKey(800, 600, { ...base, customCss: "p { margin: 0; }" })],
      ["gapPx", buildLayoutIdentityKey(800, 600, { ...base, gapPx: 40 })],
      ["columnsPerView", buildLayoutIdentityKey(800, 600, { ...base, columnsPerView: 2 })],
      ["spreadGapMode", buildLayoutIdentityKey(800, 600, { ...base, spreadGapMode: "manual" })],
      ["pageMarginsPx.top", buildLayoutIdentityKey(800, 600, { ...base, pageMarginsPx: { ...base.pageMarginsPx, top: 10 } })],
      ["pageMarginsPx.right", buildLayoutIdentityKey(800, 600, { ...base, pageMarginsPx: { ...base.pageMarginsPx, right: 10 } })],
      ["pageMarginsPx.bottom", buildLayoutIdentityKey(800, 600, { ...base, pageMarginsPx: { ...base.pageMarginsPx, bottom: 10 } })],
      ["pageMarginsPx.left", buildLayoutIdentityKey(800, 600, { ...base, pageMarginsPx: { ...base.pageMarginsPx, left: 10 } })],
      ["lineHeight", buildLayoutIdentityKey(800, 600, { ...base, lineHeight: 2.0 })],
      ["fontWeight", buildLayoutIdentityKey(800, 600, { ...base, fontWeight: 700 })],
      ["letterSpacingPx", buildLayoutIdentityKey(800, 600, { ...base, letterSpacingPx: 2 })],
      ["wordSpacingPx", buildLayoutIdentityKey(800, 600, { ...base, wordSpacingPx: 4 })],
      ["forceHorizontal", buildLayoutIdentityKey(800, 600, { ...base, forceHorizontal: true })],
      ["txtIndent", buildLayoutIdentityKey(800, 600, { ...base, txtIndent: true })],
      ["pageDirection", buildLayoutIdentityKey(800, 600, { ...base, pageDirection: "ltr" })],
    ];

    for (const [label, key] of mutations) {
      expect(key, label).not.toBe(baseKey);
    }
  });
});
