import { invoke } from "@tauri-apps/api/core";
import { open as openFileDialog } from "@tauri-apps/plugin-dialog";
import { getRuntimeCapabilities } from "../../platform/runtimeCapabilities";
import { pickExportDestination, type SaveFileLocation } from "../../platform/saveFileNativeBridge";
import { isTauriEnv, type UserFont } from "../fontStore";
import { uiText } from "../localization/UiLanguageProvider";
import type { SettingsBackupPayload } from "./settingsSnapshot";

/** Arguments for settings_backup_export. */
export interface SettingsBackupExportInput {
  destination: SaveFileLocation;
  settingsJson: string;
  includeFonts: boolean;
}

export interface SettingsBackupExportResult {
  writtenFonts: number;
  skippedFonts: number;
  archiveBytes: number;
}

/** Result of settings_backup_inspect. Its source argument is a SaveFileLocation. */
export interface SettingsBackupInspectResult {
  version: number;
  createdAtMs: number;
  settingsJson: string;
  fontCount: number;
  fontBytes: number;
  fontFamilies: string[];
}

/** Result of settings_backup_import_fonts. Its source argument is a SaveFileLocation. */
export interface SettingsBackupFontsImportResult {
  importedCount: number;
  existingCount: number;
  fonts: UserFont[];
}

const MAX_SETTINGS_BYTES = 2 * 1024 * 1024;

export async function exportSettingsBackup(
  payload: SettingsBackupPayload, includeFonts: boolean,
): Promise<SettingsBackupExportResult | null> {
  const settingsJson = JSON.stringify(payload);
  const name = `SeLis-settings-${new Date().toISOString().slice(0, 10)}`;
  const blob = new Blob([settingsJson], { type: "application/json" });
  if (blob.size > MAX_SETTINGS_BYTES) throw new Error(uiText("shelfSettings.backup.tooLarge"));
  if (!isTauriEnv()) {
    const link = document.createElement("a");
    const url = URL.createObjectURL(blob);
    link.href = url;
    link.download = `${name}.json`;
    link.click();
    window.setTimeout(() => URL.revokeObjectURL(url), 0);
    return { writtenFonts: 0, skippedFonts: 0, archiveBytes: blob.size };
  }
  const destination = await pickExportDestination(
    uiText("shelfSettings.backup.export"), `${name}.zip`, uiText("shelfSettings.backup.filter"),
    getRuntimeCapabilities().platform === "android" ? "application/zip" : "zip",
  );
  if (!destination) return null;
  return invoke<SettingsBackupExportResult>("settings_backup_export", {
    destination, settingsJson, includeFonts,
  } satisfies SettingsBackupExportInput);
}

function pickWebBackup(): Promise<File | null> {
  return new Promise(resolve => {
    const input = document.createElement("input");
    input.type = "file";
    input.accept = "application/json,.json";
    input.onchange = () => resolve(input.files?.[0] ?? null);
    input.addEventListener("cancel", () => resolve(null), { once: true });
    input.click();
  });
}

export async function inspectSettingsBackup() {
  if (!isTauriEnv()) {
    const file = await pickWebBackup();
    if (!file) return null;
    if (file.size > MAX_SETTINGS_BYTES) throw new Error(uiText("shelfSettings.backup.tooLarge"));
    return { source: null, settingsJson: await file.text(), fontCount: 0, fontBytes: 0 };
  }
  const android = getRuntimeCapabilities().platform === "android";
  const selected = await openFileDialog({
    title: uiText("shelfSettings.backup.import"), multiple: false, directory: false,
    filters: android ? undefined : [{ name: uiText("shelfSettings.backup.filter"), extensions: ["zip"] }],
  });
  const picked = Array.isArray(selected) ? selected[0] : selected;
  if (typeof picked !== "string" || picked.length === 0) return null;
  const source: SaveFileLocation = android ? { kind: "uri", uri: picked } : { kind: "path", path: picked };
  const preview = await invoke<SettingsBackupInspectResult>("settings_backup_inspect", { source });
  return { source, ...preview };
}

export function importSettingsBackupFonts(source: SaveFileLocation) {
  return invoke<SettingsBackupFontsImportResult>("settings_backup_import_fonts", { source });
}
