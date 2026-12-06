import { useCallback, useEffect, useRef, useState } from "react";
import { deviceHistory } from "./deviceHistory";
import { validateReaderNote, type ReaderNote } from "./notes";
import type { ShelfSpaceSnapshot } from "./shelfSpaces";

/** Notes and highlights kept per book after their delete was written. */
export const DELETED_NOTES_PER_BOOK = 10;
/** Books remembered at once; the one untouched longest is dropped first. */
const DELETED_NOTES_BOOKS = 40;
const KEY = "epub-reader:deleted-notes";

export interface DeletedNote {
  note: ReaderNote;
  deletedAtMs: number;
}

type Bin = Record<string, DeletedNote[]>;

function parseBin(raw: string | null): Bin {
  if (!raw) return {};
  let value: unknown;
  try {
    value = JSON.parse(raw);
  } catch {
    return {};
  }
  if (!value || typeof value !== "object" || Array.isArray(value)) return {};
  const bin: Bin = {};
  for (const [shelfId, list] of Object.entries(value).slice(-DELETED_NOTES_BOOKS)) {
    if (!Array.isArray(list)) continue;
    const items = list.filter((item): item is DeletedNote =>
      Boolean(item) && Number.isFinite(item.deletedAtMs) && validateReaderNote(item.note).valid);
    if (items.length) bin[shelfId] = items.slice(0, DELETED_NOTES_PER_BOOK);
  }
  return bin;
}

/** Recently deleted notes live on this device only (ER-0180): never synced. */
export const updateDeletedNotes = deviceHistory(KEY, parseBin);

/** Newest first, capped per book; the book just touched moves to the end of the object. */
export function withDeletedNote(bin: Bin, shelfId: string, note: ReaderNote, deletedAtMs: number): Bin {
  const { [shelfId]: previous = [], ...rest } = bin;
  const items = [{ note, deletedAtMs }, ...previous.filter((item) => item.note.id !== note.id)]
    .slice(0, DELETED_NOTES_PER_BOOK);
  const next: Bin = { ...rest, [shelfId]: items };
  const books = Object.keys(next);
  for (const stale of books.slice(0, Math.max(0, books.length - DELETED_NOTES_BOOKS))) delete next[stale];
  return next;
}

export function withoutDeletedNote(bin: Bin, shelfId: string, noteId: string): Bin {
  const previous = bin[shelfId];
  if (!previous?.some((item) => item.note.id === noteId)) return bin;
  const { [shelfId]: _dropped, ...rest } = bin;
  const items = previous.filter((item) => item.note.id !== noteId);
  return items.length ? { ...rest, [shelfId]: items } : rest;
}

const NONE: readonly DeletedNote[] = [];
// Each unlock gets its own snapshot. Closing it drops access to its in-memory bin.
const privateBins = new WeakMap<ShelfSpaceSnapshot, Bin>();

export function useDeletedNotes(currentShelfId: string | null, shelf: ShelfSpaceSnapshot) {
  const current = useRef(shelf);
  current.current = shelf;
  const [snapshot, setSnapshot] = useState<{ shelf: ShelfSpaceSnapshot; bin: Bin }>();
  const update = useCallback(async (change: (bin: Bin) => Bin = bin => bin) => {
    let bin: Bin;
    if (shelf.space.policy.persistsBrowserState) {
      bin = await updateDeletedNotes(change);
    } else {
      bin = change(privateBins.get(shelf) ?? {});
      privateBins.set(shelf, bin);
    }
    if (current.current === shelf) setSnapshot({ shelf, bin });
  }, [shelf]);
  useEffect(() => { void update(); }, [update]);
  const rememberDeleted = useCallback((shelfId: string, note: ReaderNote) => {
    const at = Date.now();
    void update(bin => withDeletedNote(bin, shelfId, note, at));
  }, [update]);
  const forgetDeleted = useCallback((shelfId: string, noteId: string) => {
    void update(bin => withoutDeletedNote(bin, shelfId, noteId));
  }, [update]);
  const deletedNotes = currentShelfId && snapshot?.shelf === shelf ? snapshot.bin[currentShelfId] ?? NONE : NONE;
  return { deletedNotes, rememberDeleted, forgetDeleted };
}
