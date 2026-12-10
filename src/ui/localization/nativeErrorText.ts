import { uiText, type Translate } from "./UiLanguageProvider";
import type { PlainMessageKey } from "./core";

export const NATIVE_ERROR_KEYS: Readonly<Record<string, PlainMessageKey>> = {
  storage: "common.error.storage",
  "storage-error": "common.error.storage",
  locked: "common.error.locked",
  busy: "common.error.busy",
  "not-found": "common.error.notFound",
  "invalid-request": "common.error.invalidRequest",
  cancelled: "common.error.cancelled",
  permission: "common.error.permission",
  "permission-denied": "common.error.permission",
  "library-settings-unreadable": "libraryLocation.error.settings-unreadable",
  "library-folder-unavailable": "libraryLocation.error.library-folder-unavailable",
};

/** Prefer a translated IPC code; keep useful details for unrecognized errors. */
export function nativeErrorText(error: unknown, t: Translate = uiText): string {
  const detail = error as { code?: unknown; message?: unknown } | null | undefined;
  const code = typeof error === "string" ? error : detail?.code;
  if (typeof code === "string" && Object.hasOwn(NATIVE_ERROR_KEYS, code)) return t(NATIVE_ERROR_KEYS[code]);
  if (typeof detail?.message === "string" && detail.message) return detail.message;
  return typeof error === "string" && error ? error : t("common.failed");
}
