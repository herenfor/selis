import type { CloudBookDownloadPhase, CloudBookDownloadResult } from "../../platform/cloudBookDownloadNative";
import type { CloudSyncFailure } from "../../platform/cloudSyncNative";
import type { useUiText } from "../localization/UiLanguageProvider";
import type { PlainMessageKey } from "../localization/core";

type UiText = ReturnType<typeof useUiText>;

/** Fixed wording per backend code; unknown codes stay explicit and never get guessed. */
const REASON: Readonly<Record<string, PlainMessageKey>> = {
  "not-uploaded": "cloudSync.download.reason.not-uploaded",
  "remote-incomplete": "cloudSync.download.reason.remote-incomplete",
  "already-local": "cloudSync.download.reason.already-local",
  "private-shelf": "cloudSync.download.reason.private-shelf",
  "hash-mismatch": "cloudSync.download.reason.hash-mismatch",
  "invalid-book": "cloudSync.download.reason.invalid-book",
  "insufficient-space": "cloudSync.download.reason.insufficient-space",
  "storage-error": "cloudSync.upload.reason.storage-error",
  "timeout": "cloudSync.upload.reason.timeout",
  "cancelled": "cloudSync.upload.reason.cancelled",
  "remote-conflict": "cloudSync.download.reason.remote-conflict",
  "space-mismatch": "cloudSync.upload.reason.space-mismatch",
  "connection-changed": "cloudSync.upload.reason.connection-changed",
  "authentication": "cloudSync.upload.reason.authentication",
  "permission-denied": "cloudSync.download.reason.permission-denied",
  "rate-limited": "cloudSync.upload.reason.rate-limited",
  "locked": "cloudSync.upload.reason.locked",
  "network": "cloudSync.upload.reason.network",
  "server-error": "cloudSync.upload.reason.server-error",
  "unsupported": "cloudSync.download.reason.unsupported",
  "invalid-response": "cloudSync.upload.reason.invalid-response",
  "invalid-config": "cloudSync.upload.reason.invalid-config",
  "not-found": "cloudSync.upload.reason.not-found",
  "conflict": "cloudSync.upload.reason.conflict",
  "unsafe-redirect": "cloudSync.upload.reason.unsafe-redirect",
  "size-limit": "cloudSync.download.reason.size-limit",
};

const STOP_TITLE: Readonly<Record<string, PlainMessageKey>> = {
  "insufficient-space": "cloudSync.download.stopped.insufficient-space",
  "authentication": "cloudSync.download.stopped.authentication",
  "permission-denied": "cloudSync.download.stopped.permission-denied",
  "unsupported": "cloudSync.download.stopped.unsupported",
  "space-mismatch": "cloudSync.download.stopped.space-mismatch",
  "connection-changed": "cloudSync.download.stopped.connection-changed",
};

const PHASE: Readonly<Record<CloudBookDownloadPhase, PlainMessageKey>> = {
  preparing: "cloudSync.download.phase.preparing",
  checking: "cloudSync.download.phase.checking",
  downloading: "cloudSync.download.phase.downloading",
  retrying: "cloudSync.download.phase.retrying",
  verifying: "cloudSync.download.phase.verifying",
  importing: "cloudSync.download.phase.importing",
};

function own<T>(table: Readonly<Record<string, T>>, code: string): T | undefined {
  return Object.prototype.hasOwnProperty.call(table, code) ? table[code] : undefined;
}

export function downloadReasonText(t: UiText["t"], code: string | null): string {
  if (!code) return t("cloudSync.upload.reason.notAttempted");
  const key = own(REASON, code);
  return key ? t(key) : t("cloudSync.download.reason.unknown", { code });
}

export function downloadPhaseText(t: UiText["t"], phase: string | null): string {
  const key = phase ? own(PHASE, phase) : undefined;
  return t(key ?? "cloudSync.download.phase.preparing");
}

export function downloadStopCode(result: CloudBookDownloadResult): string | null {
  const find = (outcome: CloudBookDownloadResult["books"][number]["outcome"]): string | null =>
    result.books.find((book) => book.outcome === outcome && book.code && own(STOP_TITLE, book.code))?.code ?? null;
  return find("failed") ?? find("not-attempted");
}

export function downloadResultTitle({ t, tn }: Pick<UiText, "t" | "tn">, result: CloudBookDownloadResult): string {
  const missed = result.failed + result.cancelled + result.notAttempted;
  switch (result.status) {
    case "cancelled":
      return t("cloudSync.download.title.cancelled");
    case "stopped": {
      const code = downloadStopCode(result);
      const key = code ? own(STOP_TITLE, code) : undefined;
      return t(key ?? "cloudSync.download.stopped.other");
    }
    case "completed":
      if (missed === 0) {
        if (result.downloaded === 0 && result.alreadyLocal > 0) {
          return tn("cloudSync.download.title.allLocal", result.alreadyLocal, { count: result.alreadyLocal });
        }
        if (result.downloaded > 0 && result.alreadyLocal > 0) {
          return tn("cloudSync.download.title.completedMixed", result.downloaded, {
            downloaded: result.downloaded,
            alreadyLocal: result.alreadyLocal,
          });
        }
        return tn("cloudSync.download.title.completed", result.downloaded, { count: result.downloaded });
      }
      return tn("cloudSync.download.title.partial", missed, { count: missed });
    default:
      return tn("cloudSync.download.title.partial", missed, { count: missed });
  }
}

export function downloadFailureText(
  t: UiText["t"],
  failure: CloudSyncFailure,
  fallback: (failure: CloudSyncFailure) => string,
): string {
  if (failure.code === "busy") return t("cloudSync.download.error.busy");
  if (failure.code === "connection-required") return t("cloudSync.upload.error.connection-required");
  return fallback(failure);
}
