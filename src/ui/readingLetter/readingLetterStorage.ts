import { invoke } from "@tauri-apps/api/core";
import { safeLocalStorage } from "../../platform/safeLocalStorage";
import { noteCloudSyncChange } from "../cloudSync/cloudSyncStore";
import { isTauriEnv } from "../shelf";
import {
  emptyLetterState,
  readLetterPreviewOverride,
  readLetterState,
  writeLetterState,
  type LetterPreviewMode,
  type ReadingLetterState,
} from "./letterSchedule";
import {
  markBookFinishedInLog,
  READING_LOG_STORAGE_KEY,
  recordReadingDelta,
  toDateKey,
  toMonthKey,
  updateReadingLog,
  type ReadingLogData,
} from "./readingLogStore";

export const READING_ACTIVITY_REFRESHED = "selis:reading-activity-refreshed";

/** Signals mounted shelf/letter hosts to reload reading activity after sync or archive import. */
export function notifyReadingActivityRefreshed(): void {
  if (typeof window !== "undefined") {
    window.dispatchEvent(new CustomEvent(READING_ACTIVITY_REFRESHED));
  }
}

export interface ReadingLetterSnapshot {
  log: ReadingLogData;
  state: ReadingLetterState;
  previewMode: LetterPreviewMode | null;
}

/**
 * Loads Reading Letter activity + state from native SQLite (`v13`, summed across
 * synced device buckets) when running inside Tauri, with a device-local IndexedDB
 * activity log for web/fallback.
 */
export async function loadReadingLetterSnapshot(): Promise<ReadingLetterSnapshot> {
  const localPreview = readLetterPreviewOverride();
  const snap = isTauriEnv() ? await invoke<ReadingLetterSnapshot>("reading_letter_load").catch(() => null) : null;
  if (!snap) return { log: await updateReadingLog(), state: readLetterState(), previewMode: localPreview };
  // Migrate the old native mirror without loading a second log on subsequent shelf visits.
  if (safeLocalStorage.getItem(READING_LOG_STORAGE_KEY) !== null) void updateReadingLog();
  const dbPreview = snap.previewMode === "monthly" || snap.previewMode === "annual" || snap.previewMode === "empty"
    ? snap.previewMode : null;
  return { log: snap.log, state: snap.state ?? emptyLetterState(), previewMode: localPreview ?? dbPreview };
}

export async function recordReadingActivityDelta(input: {
  bookKey: string;
  title: string;
  creator: string;
  seconds: number;
  sessionSeconds: number;
  now: Date;
}): Promise<void> {
  const local = updateReadingLog(log => recordReadingDelta(log, input));
  if (isTauriEnv()) {
    await invoke("reading_letter_record_delta", {
      input: {
        dateKey: toDateKey(input.now),
        monthKey: toMonthKey(input.now.getFullYear(), input.now.getMonth() + 1),
        hourKey: String(input.now.getHours()),
        minuteOfDay: input.now.getHours() * 60 + input.now.getMinutes(),
        dayOfMonth: input.now.getDate(),
        bookKey: input.bookKey,
        title: input.title,
        creator: input.creator,
        seconds: Math.floor(input.seconds),
        sessionSeconds: Math.floor(input.sessionSeconds),
      },
    })
      .then(() => { noteCloudSyncChange("progress-changed"); })
      .catch(() => { /* The device copy still records this delta. */ });
  }
  await local;
}

export async function markReadingBookFinished(
  bookKey: string,
  title: string,
  creator: string,
  now: Date,
): Promise<void> {
  const local = updateReadingLog(log => markBookFinishedInLog(log, bookKey, title, creator, now));
  if (isTauriEnv()) {
    await invoke("reading_letter_mark_finished", {
      input: {
        bookKey,
        title,
        creator,
        monthKey: toMonthKey(now.getFullYear(), now.getMonth() + 1),
      },
    }).catch(() => { /* The device copy still records completion. */ });
  }
  await local;
}

export async function persistReadingLetterState(state: ReadingLetterState): Promise<void> {
  writeLetterState(state);
  if (!isTauriEnv()) return;
  try {
    await invoke("reading_letter_save_state", { state });
  } catch {
    /* non-fatal */
  }
}
