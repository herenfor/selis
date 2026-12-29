import { afterEach, describe, expect, it, vi } from "vitest";
import { safeLocalStorage, STORAGE_QUOTA_NOTICE } from "../platform/safeLocalStorage";
import { readSavedSettings, savedTheme, toSavedReaderSettings, writeSavedSettings } from "./storage";
import { DEFAULT_SETTINGS } from "../render/settings";
import { MAX_CUSTOM_CSS_LENGTH } from "../features/reader-chrome/customCssTemplates";

const originalStorage = globalThis.localStorage;

function installStorage(): Map<string, string> {
  const values = new Map<string, string>();
  Object.defineProperty(globalThis, "localStorage", {
    configurable: true,
    value: {
      getItem: (key: string) => values.get(key) ?? null,
      setItem: (key: string, value: string) => values.set(key, value),
    },
  });
  return values;
}

afterEach(() => {
  Object.defineProperty(globalThis, "localStorage", {
    configurable: true,
    value: originalStorage,
  });
});

describe("saved reader settings", () => {
  it.each(["null", "[]", "true", "17", '"dark"', "{", '{"fontSizePx":NaN}'])("defaults malformed settings: %s", raw => {
    installStorage().set("epub-reader:settings", raw);
    expect(readSavedSettings()).toEqual({});
  });

  it("validates each field independently, including numeric overflow and nested margin sides", () => {
    installStorage().set("epub-reader:settings", `{
      "fontSizePx":1e999, "uiScale":0.2, "fontWeight":901, "wordSpacingPx":-1, "lineHeight":1.75,
      "fontSource":"book", "customCss":true, "headingFontName":7, "theme":"sepia", "themeColors":"bad",
      "txtIndent":"false", "pageDirection":"rtl", "turnAnimation":{}, "readingMode":"vertical",
      "columnsPerView":2, "gapPx":999, "pageMarginsPx":{"top":null,"bottom":-5,"left":0,"right":20},
      "customFonts":["blob:stale"]
    }`);
    expect(readSavedSettings()).toEqual({ theme: "sepia", lineHeight: 1.75, columnsPerView: 2,
      gapPx: 24, spreadGapMode: "auto", pageMarginsPx: { left: 0, right: 20 } });
  });

  it("preserves CSS at the length limit and drops only oversized CSS", () => {
    installStorage();
    const customCss = "p{}".padEnd(MAX_CUSTOM_CSS_LENGTH);
    writeSavedSettings({ customCss });
    expect(readSavedSettings().customCss).toBe(customCss);
    writeSavedSettings({ customCss: customCss + "x", theme: "dark" });
    const saved = readSavedSettings();
    expect(saved.customCss).toBeUndefined();
    expect(saved.theme).toBe("dark");
  });

  it("round-trips advanced choices without retaining resolved fonts or session resources", () => {
    const values = installStorage();
    const settings = {
      ...DEFAULT_SETTINGS,
      theme: "sepia" as const,
      fontSizePx: 20,
      fontFamily: "Runtime resolved family",
      customFontName: "Imported family",
      fontSource: "imported" as const,
      customFontId: "font-id",
      forceFontOverride: true,
      splitHeadingFont: true,
      headingFontName: "Heading family",
      headingFontSource: "imported" as const,
      headingFontId: "heading-id",
      footnoteFontName: "Note family", footnoteFontSource: "imported" as const, footnoteFontId: "note-id",
      customFonts: [{ family: "Imported family", url: "blob:session-font" }],
      customCss: "p { text-indent: 2em; }",
      lineHeight: 1.7,
      fontWeight: 500,
      letterSpacingPx: 0.2,
      wordSpacingPx: 0.3,
      forceHorizontal: true,
      preloadNextChapter: true,
      seamlessChapterTurn: true,
      turnAnimation: "fade" as const,
      readingMode: "scroll" as const,
      pageMarginsPx: { left: 40, right: 40, top: 28, bottom: 28 },
      columnsPerView: 2 as const,
      gapPx: 32,
      spreadGapMode: "manual" as const,
    };
    writeSavedSettings(toSavedReaderSettings(settings, 1.15));
    expect(readSavedSettings()).toEqual({
      fontSizePx: 20, theme: "sepia", uiScale: 1.15,
      customFontName: "Imported family", fontSource: "imported", customFontId: "font-id",
      forceFontOverride: true,
      splitHeadingFont: true,
      headingFontName: "Heading family", headingFontSource: "imported", headingFontId: "heading-id",
      footnoteFontName: "Note family", footnoteFontSource: "imported", footnoteFontId: "note-id",
      customCss: "p { text-indent: 2em; }", lineHeight: 1.7, fontWeight: 500,
      letterSpacingPx: 0.2, wordSpacingPx: 0.3,
      forceHorizontal: true, txtIndent: false, preloadNextChapter: true, seamlessChapterTurn: true, turnAnimation: "fade", pageDirection: "book",
      illustrationLayout: "auto",
      readingMode: "scroll", pageMarginsPx: { left: 40, right: 40, top: 28, bottom: 28 },
      columnsPerView: 2, gapPx: 32, spreadGapMode: "manual",
    });
    expect(values.get("epub-reader:settings")).not.toContain("blob:");
    // Newly resolved runtime resources do not change the saved user choices.
    expect(toSavedReaderSettings({ ...settings, customFonts: [] }, 1.15))
      .toEqual(toSavedReaderSettings(settings, 1.15));
  });

  it("retains the previous normalization when optional legacy fields are absent", () => {
    expect(toSavedReaderSettings({ fontSizePx: 16, theme: "light", gapPx: 24 }, 1)).toMatchObject({
      forceHorizontal: false, preloadNextChapter: false, seamlessChapterTurn: false, turnAnimation: "slide",
      illustrationLayout: "auto",
      readingMode: "paginated", columnsPerView: 1, spreadGapMode: "auto",
    });
  });

  it("persists illustrationLayout and rejects unknown values", () => {
    installStorage();
    writeSavedSettings({ illustrationLayout: "inline" });
    expect(readSavedSettings().illustrationLayout).toBe("inline");
    writeSavedSettings({ illustrationLayout: "bad" as never });
    expect(readSavedSettings().illustrationLayout).toBeUndefined();
  });

  it("保留 forceHorizontal，并兼容旧设置缺省字段", () => {
    const values = installStorage();
    values.set("epub-reader:settings", JSON.stringify({ theme: "dark" }));
    expect(readSavedSettings().forceHorizontal).toBeUndefined();

    writeSavedSettings({ theme: "dark", forceHorizontal: true });
    expect(readSavedSettings()).toMatchObject({ theme: "dark", forceHorizontal: true });
  });

  it("保留 preloadNextChapter，并兼容旧设置缺省字段", () => {
    const values = installStorage();
    values.set("epub-reader:settings", JSON.stringify({ theme: "dark" }));
    expect(readSavedSettings().preloadNextChapter).toBeUndefined();

    writeSavedSettings({ theme: "dark", preloadNextChapter: true });
    expect(readSavedSettings()).toMatchObject({ theme: "dark", preloadNextChapter: true });
  });

  it.each(["cover", "flip", "curl"] as const)("保留 %s 翻页设置", (turnAnimation) => {
    installStorage();
    writeSavedSettings(toSavedReaderSettings({ ...DEFAULT_SETTINGS, turnAnimation }, 1));
    expect(readSavedSettings().turnAnimation).toBe(turnAnimation);
  });

  it("saves a user theme as its colors plus a built-in fallback for older versions", () => {
    const dark = toSavedReaderSettings({ ...DEFAULT_SETTINGS, theme: "c:141b26a9b8c96ea8dc" }, 1);
    expect(dark).toMatchObject({ theme: "dark", themeColors: "c:141b26a9b8c96ea8dc" });
    const light = toSavedReaderSettings({ ...DEFAULT_SETTINGS, theme: "c:c7edcc2b3a2e3f7d4e" }, 1);
    expect(light).toMatchObject({ theme: "light", themeColors: "c:c7edcc2b3a2e3f7d4e" });
    expect(toSavedReaderSettings({ ...DEFAULT_SETTINGS, theme: "sepia" }, 1).themeColors).toBeUndefined();
    expect(savedTheme(dark)).toBe("c:141b26a9b8c96ea8dc");
    expect(savedTheme({ theme: "gray" })).toBe("gray");
    expect(savedTheme({ theme: "solarized" as never, themeColors: "c:bad" as never })).toBeUndefined();
  });
});

describe("best-effort localStorage", () => {
  const full = () => { throw new DOMException("Full", "QuotaExceededError"); };

  it("evicts only rebuildable caches and retries the original write once", () => {
    const values = installStorage();
    for (const key of ["epub-reader-chapter-counts-v1", "epub-reader-shelf-place-v1", "epub-reader:deleted-notes", "selis:reading-log:v1"]) values.set(key, "keep");
    localStorage.removeItem = key => { values.delete(key); };
    const set = vi.spyOn(localStorage, "setItem").mockImplementationOnce(full);
    expect(writeSavedSettings({ theme: "gray" })).toBe(true);
    expect(set).toHaveBeenCalledTimes(2);
    expect([...values.keys()]).toEqual(["epub-reader:deleted-notes", "selis:reading-log:v1", "epub-reader:settings"]);
    expect(readSavedSettings().theme).toBe("gray");
  });

  it("notifies without throwing when eviction is not enough", () => {
    installStorage();
    localStorage.removeItem = vi.fn();
    const set = vi.spyOn(localStorage, "setItem").mockImplementation(full);
    const events = Object.assign(new EventTarget(), { Event });
    const notify = vi.fn();
    events.addEventListener(STORAGE_QUOTA_NOTICE, notify);
    vi.stubGlobal("window", events);
    try {
      expect(writeSavedSettings({})).toBe(false);
      expect(set).toHaveBeenCalledTimes(2);
      expect(notify).toHaveBeenCalledTimes(1);
    } finally { vi.unstubAllGlobals(); }
  });

  it("tolerates SecurityError even when accessing the storage property", () => {
    Object.defineProperty(globalThis, "localStorage", { configurable: true, get() { throw new DOMException("Blocked", "SecurityError"); } });
    expect(readSavedSettings()).toEqual({});
    expect(writeSavedSettings({})).toBe(false);
    expect(() => safeLocalStorage.removeItem("test")).not.toThrow();
  });
});
