import { createElement, useState } from "react";
import { clearLegacyCustomShelvesMigrated, trackCustomShelfRestores } from "../../features/shelf/customShelves";
import type { ShelfWorkspaceShellProps } from "../../features/shelf/ShelfWorkspaceShell";
import type { SaveFileLocation } from "../../platform/saveFileNativeBridge";
import { isTauriEnv } from "../fontStore";
import { uiText, useUiText } from "../localization/UiLanguageProvider";
import { nativeErrorText } from "../localization/nativeErrorText";
import { setUiMotion, useUiMotion } from "../motionPreference";
import { readShareOptions, writeShareOptions } from "../share/shareOptions";
import { readShelfPreferences, restoreShelfPreferences } from "../shelfView/preferences";
import { exportSettingsBackup, importSettingsBackupFonts, inspectSettingsBackup } from "./settingsBackupBridge";
import { SettingsBackupExportDialog, SettingsBackupImportDialog } from "./SettingsBackupDialogs";
import {
  collectSettingsBackupPayload, parseSettingsBackupPayload, reconcileImportedFontSettings,
  summarizeSettingsBackup, type SettingsBackupPayload,
} from "./settingsSnapshot";

type BackupHost = Pick<ShelfWorkspaceShellProps,
  "settings" | "settingsActions" | "uiScale" | "displayPrefs" | "commitThemeSettings" | "fontLibrary" | "platformPrefs" |
  "readerZenMode" | "onReaderZenModeChange" | "highlightPreferences" | "updateHighlightPreferences" | "setShelfNotice" |
  "organization"
>;

type PendingBackup = {
  payload: SettingsBackupPayload;
  summary: ReturnType<typeof summarizeSettingsBackup>;
  fontCount: number;
  fontBytes: number;
} & ({ mode: "export" } | { mode: "import"; source: SaveFileLocation | null });

export function useSettingsBackupFlow(host: BackupHost) {
  const { settings, uiScale, displayPrefs, platformPrefs, fontLibrary, setShelfNotice } = host;
  const { preference, setPreference } = useUiText();
  const [uiMotion] = useUiMotion();
  const [pending, setPending] = useState<PendingBackup | null>(null);
  const [busy, setBusy] = useState(false);

  function onExportSettingsBackup() {
    if (busy) return;
    const payload = collectSettingsBackupPayload({
      settings, uiScale, customThemes: displayPrefs.customThemes.stored,
      display: { textProjection: displayPrefs.textProjectionPreferences, visual: displayPrefs.visualPreferences },
      preferences: {
        uiLanguage: preference, uiMotion,
        tapRegions: platformPrefs.tapRegions.preferences,
        highlight: host.highlightPreferences,
        shareOptions: readShareOptions(),
        batteryIndicator: platformPrefs.batteryIndicatorEnabled,
        returnPromptAutoHide: platformPrefs.returnPromptAutoHide,
        titlebarAutoHide: host.readerZenMode,
        androidVolumeKeyTurn: platformPrefs.volumeKeyTurn,
        androidVolumeKeyReverse: platformPrefs.volumeKeyReverse,
        androidHideStatusBar: platformPrefs.hideReaderSystemStatusBar,
        androidKeepScreenOn: platformPrefs.keepScreenOnWhileReading,
        ...readShelfPreferences(host.organization),
      },
    });
    const fonts = isTauriEnv() ? fontLibrary.userFonts : [];
    setPending({ mode: "export", payload, summary: summarizeSettingsBackup(payload),
      fontCount: fonts.length, fontBytes: fonts.reduce((sum, font) => sum + font.size, 0) });
  }

  async function onImportSettingsBackup() {
    if (busy) return;
    setBusy(true);
    try {
      const preview = await inspectSettingsBackup();
      if (!preview) return;
      const { settingsJson, source, fontCount, fontBytes } = preview;
      try {
        setPending({ mode: "import", source, fontCount, fontBytes, ...parseSettingsBackupPayload(settingsJson) });
      } catch (error) {
        setShelfNotice({ kind: "error", text: uiText(error instanceof RangeError ? "shelfSettings.backup.unsupported" : "shelfSettings.backup.invalid") });
      }
    } catch (error) {
      setShelfNotice({ kind: "error", text: uiText("shelfSettings.backup.failed", { error: nativeErrorText(error) }) });
    } finally {
      setBusy(false);
    }
  }

  async function restore(backup: PendingBackup & { mode: "import" }, includeFonts: boolean) {
    const { readerSettings, customThemes, display, preferences: prefs } = backup.payload;
    let fonts = fontLibrary.userFonts;
    if (includeFonts && backup.source) {
      await importSettingsBackupFonts(backup.source);
      fonts = await fontLibrary.refreshFonts();
    }
    const saved = reconcileImportedFontSettings(readerSettings, new Set(fonts.map(font => font.id)));
    host.commitThemeSettings(() => host.settingsActions.replaceFromBackup(saved));
    displayPrefs.customThemes.replaceAll(customThemes);
    displayPrefs.updateTextProjectionPreferences(display.textProjection);
    displayPrefs.updateVisualPreferences(display.visual);
    platformPrefs.changeTapRegionPreferences(prefs.tapRegions);
    platformPrefs.changeBatteryIndicatorEnabled(prefs.batteryIndicator);
    platformPrefs.changeReturnPromptAutoHide(prefs.returnPromptAutoHide);
    platformPrefs.changeVolumeKeyTurn(prefs.androidVolumeKeyTurn);
    platformPrefs.changeVolumeKeyReverse(prefs.androidVolumeKeyReverse);
    platformPrefs.changeHideReaderSystemStatusBar(prefs.androidHideStatusBar);
    platformPrefs.changeKeepScreenOnWhileReading(prefs.androidKeepScreenOn);
    host.onReaderZenModeChange(prefs.titlebarAutoHide);
    host.updateHighlightPreferences(prefs.highlight);
    writeShareOptions(prefs.shareOptions);
    setUiMotion(prefs.uiMotion);
    setPreference(prefs.uiLanguage);
    if (Array.isArray(prefs.customShelves) && prefs.customShelves.length > 0) {
      clearLegacyCustomShelvesMigrated();
    }
    const customShelfRestores = trackCustomShelfRestores(() => {
      restoreShelfPreferences(prefs);
    });
    if (customShelfRestores.length > 0) {
      await Promise.all(customShelfRestores);
    }
    setShelfNotice({ kind: "ok", text: uiText("shelfSettings.backup.imported") });
  }

  async function confirm(includeFonts: boolean) {
    if (!pending || busy) return;
    setBusy(true);
    try {
      if (pending.mode === "import") {
        await restore(pending, includeFonts);
      } else {
        const result = await exportSettingsBackup(pending.payload, includeFonts);
        if (result) setShelfNotice(result.skippedFonts
          ? { kind: "warn", text: uiText("shelfSettings.backup.skipped", { count: result.skippedFonts }) }
          : { kind: "ok", text: uiText("shelfSettings.backup.exported") });
      }
    } catch (error) {
      setShelfNotice({ kind: "error", text: uiText("shelfSettings.backup.failed", { error: nativeErrorText(error) }) });
    } finally {
      setBusy(false);
      setPending(null);
    }
  }

  return {
    onExportSettingsBackup, onImportSettingsBackup, busy,
    dialog: pending && createElement(pending.mode === "export" ? SettingsBackupExportDialog : SettingsBackupImportDialog, {
      summary: pending.summary, fontBytes: pending.fontBytes, fontCount: pending.fontCount, busy,
      onCancel: () => setPending(null), onConfirm: confirm,
    }),
  };
}
