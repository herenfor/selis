import { useCallback, useEffect, useRef, type MutableRefObject } from "react";
import { getShelfStore, type ShelfEntry } from "../../ui/shelf";
import { bookCatalogStore, mergeCatalogIntoEntries, type BookCatalog } from "../../ui/shelf/bookCatalogStore";
import { activeShelfSpaceToken, useActiveShelfSpace } from "../../ui/shelfSpaces";
import type { useShelfEntriesState } from "../../ui/useShelfLibrary";

export function useShelfMetadata(
  { shelfEntries, libraryLoad, setShelfEntries }: ReturnType<typeof useShelfEntriesState>,
  shelfEntriesRef: MutableRefObject<ShelfEntry[]>,
  entryByContentHashRef: MutableRefObject<Map<string, ShelfEntry>>,
) {
  const { token } = useActiveShelfSpace();
  const publish = useCallback((updated: BookCatalog) => {
    const count = Object.keys(updated).length;
    if (!count || activeShelfSpaceToken() !== token) return 0;
    const previous = shelfEntriesRef.current;
    const next = mergeCatalogIntoEntries(previous, updated);
    shelfEntriesRef.current = next;
    for (const entry of next) {
      const hash = entry.contentHash ?? entry.id;
      if (updated[hash]) entryByContentHashRef.current.set(hash, entry);
    }
    // Rebase on any progress or tag edits still queued in React.
    setShelfEntries(entries => entries === previous ? next : mergeCatalogIntoEntries(entries, updated));
    return count;
  }, [token, setShelfEntries, shelfEntriesRef, entryByContentHashRef]);

  const ready = libraryLoad.status === "ready" && shelfEntries.length > 0;
  const scanned = useRef(new Set<string | null>());
  useEffect(() => {
    if (!ready || scanned.current.has(token)) return;
    let cancelled = false;
    const timer = setTimeout(() => {
      if (activeShelfSpaceToken() !== token) return;
      scanned.current.add(token);
      void bookCatalogStore.refreshMetadata(undefined, true, getShelfStore()).then(updated => {
        if (!cancelled) publish(updated);
      }).catch(() => {});
    }, 600);
    return () => { cancelled = true; clearTimeout(timer); };
  }, [ready, token, publish]);

  return useCallback(async (hashes?: string[]) => {
    const updated = await bookCatalogStore.refreshMetadata(hashes, false, getShelfStore());
    return publish(updated);
  }, [publish]);
}
