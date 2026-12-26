import { uiText, type Translate } from "./UiLanguageProvider";
import type { PlainMessageKey } from "./core";

export const NATIVE_ERROR_KEYS: Readonly<Record<string, PlainMessageKey>> = {
  storage: "common.error.storage",
  "storage-error": "common.error.storage",
  storage_error: "common.error.storage",
  locked: "common.error.locked",
  busy: "common.error.busy",
  "not-found": "common.error.notFound",
  "invalid-request": "common.error.invalidRequest",
  invalid_request: "common.error.invalidRequest",
  "invalid-data": "common.error.invalidData",
  "invalid-entity": "common.error.invalidData",
  "invalid-choice": "common.error.invalidData",
  "invalid-intent": "common.error.invalidData",
  "invalid-event-clock": "common.error.invalidData",
  "corrupt-archive": "common.error.invalidData",
  "stale-basis": "common.error.staleState",
  "stale-choice": "common.error.staleState",
  "deleted-entity": "common.error.staleState",
  changed: "common.error.staleState",
  "unsupported-database-version": "common.error.unsupportedVersion",
  "unrecognized-database-format": "common.error.unsupportedVersion",
  "unsupported-version": "common.error.unsupportedVersion",
  "unsupported-platform": "common.error.unsupportedPlatform",
  unsupported_platform: "common.error.unsupportedPlatform",
  "session-closed": "common.error.sessionClosed",
  closed: "common.error.sessionClosed",
  "invalid-state": "common.error.sessionClosed",
  "commit-failed": "common.error.commitFailed",
  commit_failed: "common.error.commitFailed",
  "internal-error": "common.error.commitFailed",
  internal_error: "common.error.commitFailed",
  "clock-exhausted": "common.error.commitFailed",
  "duplicate-job": "common.error.commitFailed",
  "empty-selection": "notice.archive.emptySelection",
  "mobi.disabled": "notice.kindle.mobiDisabled",
  cancelled: "common.error.cancelled",
  permission: "common.error.permission",
  "permission-denied": "common.error.permission",
  "library-settings-unreadable": "libraryLocation.error.settings-unreadable",
  "library-folder-unavailable": "libraryLocation.error.library-folder-unavailable",
};

/** Prefer a translated IPC code; keep useful details for unrecognized errors. */
export function nativeErrorText(error: unknown, t: Translate = uiText): string {
  const detail = typeof error === "object" && error !== null
    ? (error as { code?: unknown; message?: unknown })
    : null;
  const message = typeof error === "string" ? error : typeof detail?.message === "string" ? detail.message : "";
  const rawCode = typeof detail?.code === "string" && detail.code !== "unknown"
    ? detail.code
    : message.split(/[:：]/, 1)[0].trim();
  if (rawCode && Object.hasOwn(NATIVE_ERROR_KEYS, rawCode)) return t(NATIVE_ERROR_KEYS[rawCode]);
  return message || t("common.failed");
}
