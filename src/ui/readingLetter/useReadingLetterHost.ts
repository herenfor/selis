import { useCallback, useEffect, useMemo, useState } from "react";
import { runPageTransition } from "../pageTransition";
import type { ShelfEntry } from "../shelf/types";
import {
  emptyLetterState,
  resolveActiveLetter,
  withoutAnnualChoices,
  type ActiveLetterDescriptor,
  type LetterPreviewMode,
  type ReadingLetterState,
} from "./letterSchedule";
import {
  loadReadingLetterSnapshot,
  persistReadingLetterState,
  READING_ACTIVITY_REFRESHED,
} from "./readingLetterStorage";
import { emptyReadingLog, READING_BOOKS_PURGED, withoutReadingBooks, type ReadingLogData } from "./readingLogStore";
import { useReadingActivityTracker } from "./useReadingActivityTracker";

export interface UseReadingLetterHostOptions {
  view: "shelf" | "reader";
  libraryServices: boolean;
  currentShelfId: string | null;
  shelfEntries: readonly ShelfEntry[];
}

export function useReadingLetterHost({
  view,
  libraryServices,
  currentShelfId,
  shelfEntries,
}: UseReadingLetterHostOptions) {
  const activeReadingEntry = useMemo(
    () => (view === "reader" && currentShelfId ? (shelfEntries.find((e) => e.id === currentShelfId) ?? null) : null),
    [view, currentShelfId, shelfEntries],
  );
  useReadingActivityTracker({ active: view === "reader", libraryServices, entry: activeReadingEntry });

  const [snapshot, setSnapshot] = useState<{
    log: ReadingLogData;
    state: ReadingLetterState;
    previewMode: LetterPreviewMode | null;
  }>(() => ({
    log: emptyReadingLog(),
    state: emptyLetterState(),
    previewMode: null,
  }));
  const [previewOverride, setPreviewOverride] = useState<LetterPreviewMode | null>(null);
  const [activeLetter, setActiveLetter] = useState<ActiveLetterDescriptor | null>(null);

  const reload = useCallback(() => {
    if (!libraryServices) return;
    let cancelled = false;
    const cancel = () => { cancelled = true; };
    window.addEventListener(READING_BOOKS_PURGED, cancel, { once: true });
    void loadReadingLetterSnapshot().then((next) => {
      if (!cancelled) setSnapshot(next);
    }).finally(() => window.removeEventListener(READING_BOOKS_PURGED, cancel));
    return cancel;
  }, [libraryServices]);

  useEffect(() => {
    if (!libraryServices || view !== "shelf") return;
    return reload();
  }, [libraryServices, view, reload]);

  useEffect(() => {
    const purge = (event: Event) => {
      const hashes = (event as CustomEvent<ReadonlySet<string>>).detail;
      setSnapshot(previous => ({ ...previous,
        log: withoutReadingBooks(previous.log, hashes),
        state: withoutAnnualChoices(previous.state, hashes),
      }));
    };
    window.addEventListener(READING_BOOKS_PURGED, purge);
    return () => window.removeEventListener(READING_BOOKS_PURGED, purge);
  }, []);

  useEffect(() => {
    if (!libraryServices) return;
    let cancelActive: (() => void) | undefined;
    const onRefreshed = () => {
      cancelActive?.();
      cancelActive = reload();
    };
    window.addEventListener(READING_ACTIVITY_REFRESHED, onRefreshed);
    return () => {
      cancelActive?.();
      window.removeEventListener(READING_ACTIVITY_REFRESHED, onRefreshed);
    };
  }, [libraryServices, reload]);

  useEffect(() => {
    if ((!libraryServices || view === "reader") && activeLetter) setActiveLetter(null);
  }, [libraryServices, view, activeLetter]);

  const effectivePreview = previewOverride ?? snapshot.previewMode;
  const pendingLetter = useMemo(() => {
    if (!libraryServices || view !== "shelf") return null;
    return resolveActiveLetter(new Date(), snapshot.state, snapshot.log, shelfEntries, effectivePreview);
  }, [libraryServices, view, snapshot.state, snapshot.log, shelfEntries, effectivePreview]);

  const openLetter = useCallback(() => {
    if (!pendingLetter) return;
    void runPageTransition("forward", () => setActiveLetter(pendingLetter));
  }, [pendingLetter]);

  const closeLetter = useCallback(() => {
    void runPageTransition("back", () => {
      setActiveLetter(null);
      reload();
    });
  }, [reload]);

  const switchPreviewMode = useCallback((mode: LetterPreviewMode) => {
    setPreviewOverride(mode);
    const next = resolveActiveLetter(new Date(), snapshot.state, snapshot.log, shelfEntries, mode);
    if (next) setActiveLetter(next);
  }, [snapshot.state, snapshot.log, shelfEntries]);

  const updateLetterState = useCallback((nextState: ReadingLetterState) => {
    setSnapshot((prev) => ({ ...prev, state: nextState }));
    void persistReadingLetterState(nextState);
  }, []);

  const slip = useMemo(
    () => (libraryServices && pendingLetter ? { letter: pendingLetter, onOpen: openLetter } : undefined),
    [libraryServices, openLetter, pendingLetter],
  );

  return useMemo(() => ({
    log: snapshot.log,
    letterState: snapshot.state,
    activeLetter,
    slip,
    closeLetter,
    switchPreviewMode,
    updateLetterState,
  }), [activeLetter, closeLetter, slip, snapshot.log, snapshot.state, switchPreviewMode, updateLetterState]);
}
