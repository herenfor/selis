import { describe, expect, it } from "vitest";
import { customThemeKey } from "../../config/customThemes";
import { DEFAULT_SPATIAL_PREFS, SAFE_PERSIST_MAX_SPLATS } from "../../features/shelf/spatial/spatialTypes";
import { DEFAULT_SETTINGS } from "../../render/settings";
import { DEFAULT_VISUAL_PREFERENCES } from "../../render/visual/readerVisualPreferences";
import { DEFAULT_READER_TAP_PREFERENCES } from "../readerTapRegions";
import { DEFAULT_SHARE_OPTIONS } from "../share/shareCardModel";
import {
  collectSettingsBackupPayload, parseSettingsBackupPayload, reconcileImportedFontSettings,
} from "./settingsSnapshot";

const theme = { id: "paper", name: "Paper", background: "#fffaf0", foreground: "#111111", accent: "#124589" };
const input: Parameters<typeof collectSettingsBackupPayload>[0] = {
  settings: {
    ...DEFAULT_SETTINGS, theme: customThemeKey(theme), fontSizePx: 21, fontWeight: 600, lineHeight: 1.5,
    customCss: "p { text-align: left; }", pageMarginsPx: { top: 0, left: 32 }, columnsPerView: 2,
    forceFontOverride: true, fontSource: "imported", customFontId: "a".repeat(64), customFontName: "Body",
    splitHeadingFont: true, headingFontSource: "system", headingFontName: "Heading",
    footnoteFontSource: "imported", footnoteFontId: "b".repeat(64), footnoteFontName: "Notes",
    seamlessChapterTurn: true, preloadNextChapter: true, pageDirection: "ltr", txtIndent: true,
    illustrationLayout: "inline",
  },
  uiScale: 1.25,
  customThemes: { themes: [theme], selectedId: theme.id },
  display: {
    textProjection: { mode: "traditional", rules: [{ id: "1", from: "before", to: "after", enabled: true }] },
    visual: { ...DEFAULT_VISUAL_PREFERENCES, enabled: true, dim: 0.4 },
  },
  preferences: {
    uiLanguage: "zh-TW", uiMotion: "reduced",
    tapRegions: { ...DEFAULT_READER_TAP_PREFERENCES, touchLeftTapForward: true },
    highlight: { style: "underline", color: "blue", custom: "#ffccab" },
    shareOptions: { ...DEFAULT_SHARE_OPTIONS, template: "night", showCover: false },
    batteryIndicator: false, returnPromptAutoHide: false, titlebarAutoHide: false,
    androidVolumeKeyTurn: true, androidVolumeKeyReverse: true, androidHideStatusBar: false, androidKeepScreenOn: true,
    shelfDensity: "compact", folderSort: "series", spatialShelf: { ...DEFAULT_SPATIAL_PREFS, style: "foreedge" },
    customShelves: [
      { id: "shelf-manual", name: "睡前读物", kind: "manual", bookHashes: ["h1", "h2"], createdAtMs: 1_700_000_000_000 },
      { id: "shelf-smart", name: "在读中", kind: "smart", rule: { statuses: ["reading"], tags: ["历史"] }, createdAtMs: 1_700_000_000_001 },
    ],
  },
};

const parse = (data: unknown) => parseSettingsBackupPayload(JSON.stringify(data));

describe("standalone settings backup", () => {
  it("round trips typography, themes, display controls and the full preference allowlist", () => {
    const snapshot = collectSettingsBackupPayload(input);
    const { payload, summary } = parse(snapshot);
    expect(payload).toEqual(snapshot);
    expect(payload.version).toBe(1);
    const { fontFamily: _runtimeFamily, ...choices } = input.settings;
    expect(payload.readerSettings).toEqual({ ...choices, theme: "light", themeColors: input.settings.theme, uiScale: 1.25 });
    expect(payload.readerSettings).not.toHaveProperty("fontFamily");
    expect(payload.readerSettings.illustrationLayout).toBe("inline");
    expect(payload.customThemes).toEqual(input.customThemes);
    expect(payload.display).toEqual(input.display);
    expect(payload.preferences).toEqual(input.preferences);
    expect(summary).toEqual({
      customThemeCount: 1, typographyCount: Object.keys(payload.readerSettings).length,
      displayCount: 2, preferenceCount: 16,
    });
  });

  it.each(["p { background: url(file:///private/cover.png) }", "@import '/home/user/style.css';", "p { src: url(C:/font.ttf) }"])(
    "removes local CSS and URL-like font names in both directions: %s", customCss => {
      const resources = {
        customCss, customFontName: " blob:private", headingFontName: "url(https://fonts.invalid/f.woff)",
        footnoteFontName: "data:font/ttf;base64,not-a-name",
      };
      const snapshot = collectSettingsBackupPayload({ ...input, settings: { ...input.settings, ...resources } });
      const { payload } = parse({ ...snapshot, readerSettings: { ...snapshot.readerSettings, ...resources } });
      for (const saved of [snapshot.readerSettings, payload.readerSettings]) {
        for (const key of Object.keys(resources)) expect(saved).not.toHaveProperty(key);
        expect(saved).not.toHaveProperty("customFontId");
        expect(saved).not.toHaveProperty("footnoteFontId");
      }
    },
  );

  it("never copies secrets, book state, runtime font URLs or extra nested fields", () => {
    const privateFields = {
      webdav: { password: "private" }, cloudSync: { token: "private" }, privateShelfPasscode: "private",
      aiApiKey: "private", libraryDirectory: "/private", readerTabs: ["private"], history: ["private"],
    };
    const preferences = {
      ...input.preferences, ...privateFields,
      highlight: { ...input.preferences.highlight, ...privateFields },
      spatialShelf: { ...input.preferences.spatialShelf, ...privateFields },
    };
    const settings = {
      ...input.settings, ...privateFields, customFonts: [{ family: "Body", url: "blob:private" }],
      pageMarginsPx: { left: 32, ...privateFields },
    };
    const snapshot = collectSettingsBackupPayload({ ...input, settings, preferences });
    const { payload } = parse({
      ...snapshot, ...privateFields, preferences, readerSettings: { ...snapshot.readerSettings, ...privateFields },
      display: { ...input.display, ...privateFields, visual: { ...input.display.visual, ...privateFields } },
      customThemes: { themes: [{ ...theme, ...privateFields }], selectedId: theme.id },
    });
    expect(JSON.stringify(snapshot)).not.toContain("private");
    expect(payload).toEqual(snapshot);
  });

  it("uses local validators and keeps only normalized fields when parsing", () => {
    const { payload } = parse({
      version: 1,
      readerSettings: { fontSizePx: 99, uiScale: 2, lineHeight: 1.6, gapPx: 0, pageMarginsPx: { left: -1, top: 0 }, illustrationLayout: "sideways" },
      customThemes: { themes: [theme, theme, { ...theme, id: "broken", background: "bad" }], selectedId: "broken" },
      display: { textProjection: { mode: "bad", rules: [{ from: "" }] }, visual: { dim: 5 } },
      preferences: {
        uiLanguage: "bad", uiMotion: "bad", tapRegions: {}, highlight: { style: "bad" }, shareOptions: { template: "bad" },
        androidKeepScreenOn: "true", folderSort: "bad", shelfDensity: "huge", spatialShelf: { splats: 9999999 },
      },
    });
    expect(payload.readerSettings).toEqual({ lineHeight: 1.6, gapPx: 0, spreadGapMode: "manual", pageMarginsPx: { top: 0 } });
    expect(payload.customThemes).toEqual({ themes: [theme], selectedId: null });
    expect(payload.display.textProjection).toEqual({ mode: "original", rules: [] });
    expect(payload.display.visual.dim).toBe(0.8);
    expect(payload.preferences).toMatchObject({
      uiLanguage: "system", uiMotion: "full", tapRegions: DEFAULT_READER_TAP_PREFERENCES, highlight: { style: "highlight" },
      shareOptions: DEFAULT_SHARE_OPTIONS, androidKeepScreenOn: false, folderSort: null, shelfDensity: "standard",
      spatialShelf: { splats: SAFE_PERSIST_MAX_SPLATS },
    });
  });

  it("rejects malformed, unrelated or unsupported backups", () => {
    expect(() => parseSettingsBackupPayload("{")).toThrow();
    expect(() => parse(null)).toThrow();
    expect(() => parse({ version: 1, settings: {} })).toThrow();
    expect(() => parse({ ...collectSettingsBackupPayload(input), version: 2 })).toThrow(/version/);
  });

  it("falls back to the book independently for each missing font role without changing the preview", () => {
    const { readerSettings } = collectSettingsBackupPayload(input);
    const body = readerSettings.customFontId!;
    const saved = { ...readerSettings, headingFontSource: "imported" as const, headingFontId: "c".repeat(64) };
    const next = reconcileImportedFontSettings(saved, new Set([body]));
    expect(next).toMatchObject({ fontSource: "imported", customFontId: body, customFontName: "Body", splitHeadingFont: true });
    for (const role of ["heading", "footnote"]) {
      for (const field of ["Name", "Id", "Source"]) expect(next).not.toHaveProperty(`${role}Font${field}`);
    }
    const noFonts = reconcileImportedFontSettings(readerSettings, new Set());
    expect(noFonts).toMatchObject({ headingFontSource: "system", headingFontName: "Heading" });
    for (const field of ["fontSource", "customFontId", "customFontName"]) expect(noFonts).not.toHaveProperty(field);
    expect(saved.headingFontId).toBe("c".repeat(64));
    expect(readerSettings.customFontId).toBe(body);
  });
});
