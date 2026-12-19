import { sanitizeSpatialPrefs } from "../../features/shelf/spatial/spatialTypes";
import type { ReaderSettings } from "../../render/settings";
import { sanitizeTextProjectionPreferences } from "../../render/textProjection/preferences";
import type { TextProjectionPreferences } from "../../render/textProjection/types";
import { normalizeVisualPreferences, type ReaderVisualPreferences } from "../../render/visual/readerVisualPreferences";
import { parseHighlightPreferences, type HighlightPreferences } from "../highlightPreferences";
import { cssContainsLocalPath } from "../libraryArchive";
import { readUiLanguagePreference, type UiLanguagePreference } from "../localization/core";
import type { UiMotion } from "../motionPreference";
import { normalizeReaderTapPreferences, type ReaderTapPreferences } from "../readerTapRegions";
import type { ShareCardOptions } from "../share/shareCardModel";
import { parseShareOptions } from "../share/shareOptions";
import { normalizeFolderSort, normalizeShelfDensity, type ShelfPreferences } from "../shelfView/preferences";
import { normalizeCustomShelves } from "../../features/shelf/customShelves";
import { sanitizeSavedSettings, toSavedReaderSettings, type SavedSettings } from "../storage";
import { sanitizeStoredCustomThemes, type StoredCustomThemes } from "../useCustomThemes";

export const SETTINGS_BACKUP_VERSION = 1;

export interface SettingsBackupPayload {
  version: typeof SETTINGS_BACKUP_VERSION;
  readerSettings: SavedSettings;
  customThemes: StoredCustomThemes;
  display: {
    textProjection: TextProjectionPreferences;
    visual: ReaderVisualPreferences;
  };
  preferences: ShelfPreferences & {
    uiLanguage: UiLanguagePreference;
    uiMotion: UiMotion;
    tapRegions: ReaderTapPreferences;
    highlight: HighlightPreferences;
    shareOptions: ShareCardOptions;
    batteryIndicator: boolean;
    returnPromptAutoHide: boolean;
    titlebarAutoHide: boolean;
    androidVolumeKeyTurn: boolean;
    androidVolumeKeyReverse: boolean;
    androidHideStatusBar: boolean;
    androidKeepScreenOn: boolean;
  };
}

const fontRoles = [
  ["fontSource", "customFontId", "customFontName"],
  ["headingFontSource", "headingFontId", "headingFontName"],
  ["footnoteFontSource", "footnoteFontId", "footnoteFontName"],
] as const;

function cleanReaderSettings(raw: unknown): SavedSettings {
  const saved = sanitizeSavedSettings(raw);
  if (saved.customCss && cssContainsLocalPath(saved.customCss)) delete saved.customCss;
  const resource = /[\\/]|(?:^|\s)[a-z][\w+.-]*:|url\s*\(/i;
  for (const [source, id, name] of fontRoles) {
    if (resource.test(saved[name] ?? "") || resource.test(saved[id] ?? "")) {
      delete saved[source];
      delete saved[id];
      delete saved[name];
    }
  }
  return saved;
}

export function reconcileImportedFontSettings(saved: SavedSettings, availableFontIds: ReadonlySet<string>): SavedSettings {
  const next = { ...saved };
  for (const [source, id, name] of fontRoles) {
    if (next[source] === "imported" && !availableFontIds.has(next[id] ?? "")) {
      delete next[source];
      delete next[id];
      delete next[name];
    }
  }
  return next;
}

function record(value: unknown): Record<string, unknown> {
  if (!value || typeof value !== "object" || Array.isArray(value)) throw new TypeError("Invalid settings backup");
  return value as Record<string, unknown>;
}

// Both directions use the same allowlist. Never copy arbitrary storage keys or nested objects.
function sanitizePayload(raw: unknown): SettingsBackupPayload {
  const data = record(raw);
  if (data.version !== SETTINGS_BACKUP_VERSION) throw new RangeError("Unsupported settings backup version");
  const display = record(data.display);
  const prefs = record(data.preferences);
  const customThemes = record(data.customThemes);
  if (!Array.isArray(customThemes.themes)) throw new TypeError("Invalid custom themes");
  return {
    version: SETTINGS_BACKUP_VERSION,
    readerSettings: cleanReaderSettings(record(data.readerSettings)),
    customThemes: sanitizeStoredCustomThemes(customThemes),
    display: {
      textProjection: sanitizeTextProjectionPreferences(record(display.textProjection)),
      visual: normalizeVisualPreferences(record(display.visual)),
    },
    preferences: {
      uiLanguage: readUiLanguagePreference(prefs.uiLanguage),
      uiMotion: prefs.uiMotion === "reduced" ? "reduced" : "full",
      tapRegions: normalizeReaderTapPreferences(prefs.tapRegions),
      highlight: parseHighlightPreferences(JSON.stringify(prefs.highlight)),
      shareOptions: parseShareOptions(JSON.stringify(prefs.shareOptions)),
      batteryIndicator: prefs.batteryIndicator !== false,
      returnPromptAutoHide: prefs.returnPromptAutoHide !== false,
      titlebarAutoHide: prefs.titlebarAutoHide !== false,
      androidVolumeKeyTurn: prefs.androidVolumeKeyTurn === true,
      androidVolumeKeyReverse: prefs.androidVolumeKeyReverse === true,
      androidHideStatusBar: prefs.androidHideStatusBar !== false,
      androidKeepScreenOn: prefs.androidKeepScreenOn === true,
      shelfDensity: normalizeShelfDensity(prefs.shelfDensity),
      folderSort: normalizeFolderSort(prefs.folderSort),
      spatialShelf: sanitizeSpatialPrefs(prefs.spatialShelf),
      // ER-0323: view-layer shelves travel with the settings backup only.
      customShelves: normalizeCustomShelves(prefs.customShelves),
    },
  };
}

type SnapshotInput = Omit<SettingsBackupPayload, "version" | "readerSettings"> & {
  settings: ReaderSettings;
  uiScale: number;
};

export function collectSettingsBackupPayload(input: SnapshotInput): SettingsBackupPayload {
  return sanitizePayload({
    version: SETTINGS_BACKUP_VERSION,
    readerSettings: toSavedReaderSettings(input.settings, input.uiScale),
    customThemes: input.customThemes,
    display: input.display,
    preferences: input.preferences,
  });
}

export function summarizeSettingsBackup(payload: SettingsBackupPayload) {
  return {
    customThemeCount: payload.customThemes.themes.length,
    typographyCount: Object.keys(payload.readerSettings).length,
    displayCount: Object.keys(payload.display).length,
    preferenceCount: Object.keys(payload.preferences).length,
  };
}

export function parseSettingsBackupPayload(jsonText: string) {
  const payload = sanitizePayload(JSON.parse(jsonText));
  return { payload, summary: summarizeSettingsBackup(payload) };
}
