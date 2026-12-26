import { compareVersions } from "./appUpdate";
import { setLocalPreference } from "./localPreferences";
import type { ReleaseNote } from "./releaseNotes";

/**
 * Startup "What's New / Welcome" policy and its one device-local marker.
 * The release note decides eligibility; a version is recorded only after the
 * reader dismisses (or acknowledges) the dialog, never while it is still queued
 * behind the reader or a blocking dialog.
 */

export const STORAGE_KEY = "epub-reader:whats-new-v1";
export const WHATS_NEW_STORAGE_KEY = STORAGE_KEY;

export type WhatsNewDecision =
  | { readonly show: false }
  | { readonly show: true; readonly kind: "welcome" }
  | { readonly show: true; readonly kind: "updated"; readonly fromVersion: string };

export interface WhatsNewDecisionInput {
  readonly currentVersion: string;
  /** Only a released note can auto-present the dialog. */
  readonly releaseNote?: ReleaseNote;
  /** The version whose dialog was already dismissed, if any. */
  readonly storedWhatsNewVersion?: string;
  /** Last launched version recorded by the update check before it was overwritten. */
  readonly previousLaunchedVersion?: string;
}

function cleanVersion(value: string | undefined): string | undefined {
  const trimmed = value?.trim();
  return trimmed ? trimmed.replace(/^v/iu, "") : undefined;
}

/**
 * - A released note is required; development builds stay quiet.
 * - An already dismissed version (or a newer one) never auto-opens again.
 * - No marker at all means this is the first launch: welcome.
 * - A marker older than the running version means this is an upgrade: updated.
 */
export function resolveWhatsNewDecision({
  currentVersion,
  releaseNote,
  storedWhatsNewVersion,
  previousLaunchedVersion,
}: WhatsNewDecisionInput): WhatsNewDecision {
  if (!releaseNote || releaseNote.status !== "released") return { show: false };
  const current = cleanVersion(currentVersion);
  const acknowledged = cleanVersion(storedWhatsNewVersion);
  if (!current) return { show: false };
  if (acknowledged !== undefined && compareVersions(current, acknowledged) <= 0) return { show: false };
  const previous = acknowledged ?? cleanVersion(previousLaunchedVersion);
  if (previous === undefined) return { show: true, kind: "welcome" };
  if (compareVersions(current, previous) > 0) return { show: true, kind: "updated", fromVersion: previous };
  return { show: false };
}

interface WhatsNewReadPort {
  getItem(key: string): string | null;
}

interface WhatsNewWritePort extends WhatsNewReadPort {
  setItem(key: string, value: string): unknown;
}

/** Never throws: unavailable storage simply means "not shown yet". */
export function readStoredWhatsNewVersion(storage?: WhatsNewReadPort): string | undefined {
  try {
    // Accessing localStorage itself can throw in a restricted webview.
    return cleanVersion((storage ?? localStorage).getItem(STORAGE_KEY) ?? undefined);
  } catch {
    return undefined;
  }
}

/** Records the acknowledged version; returns false when storage refused it. */
export function writeStoredWhatsNewVersion(version: string, storage?: WhatsNewWritePort): boolean {
  const value = cleanVersion(version);
  if (!value) return false;
  try {
    if (!storage) return setLocalPreference(STORAGE_KEY, value);
    return storage.setItem(STORAGE_KEY, value) !== false;
  } catch {
    return false;
  }
}
