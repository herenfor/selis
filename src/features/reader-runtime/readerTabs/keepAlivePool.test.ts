import { describe, expect, it } from "vitest";
import {
  DEFAULT_MAX_KEEP_ALIVE_TABS,
  ReaderTabKeepAlivePool,
  type KeptAliveTabSession,
} from "./keepAlivePool";
import type { Book } from "../../../core/types";
import type { ResourceServer } from "../../../render/resources";
import { createChapterCountCollection } from "../../../ui/chapterCounts";
import { emptyReaderNavigationHistory } from "../../../ui/readerNavigationHistory";

function makeSession(id: string, generation = 1): KeptAliveTabSession {
  const book = { metadata: { title: `Book ${id}` }, spine: [] } as unknown as Book;
  const server = { revokeAll: () => {} } as unknown as ResourceServer;
  return {
    id,
    bookKey: `key:${id}:${generation}`,
    book,
    server,
    countCacheKey: `hash:${id}`,
    generation,
    progressLease: { bookId: id, generation },
    spineIndex: 0,
    anchor: undefined,
    anchorNonce: 0,
    startAtEnd: { nonce: 0, atEnd: false },
    initialPage: 0,
    initialAnchor: null,
    initialAlignment: "reading-line",
    chapterCounts: createChapterCountCollection(generation, []),
    baselineProgressPct: 0,
    contentAxis: null,
    readerHistory: emptyReaderNavigationHistory(),
    lastStablePosition: { spineIndex: 0, page: 0, anchor: null },
    chapterState: { status: "ready", currentPage: 0, pageCount: 1, empty: false },
    displayReady: true,
    displayedOnce: true,
    readerHandle: null,
  };
}

describe("ReaderTabKeepAlivePool (P1-02)", () => {
  it("keeps up to 3 active tabs alive, evicts LRU on overflow, and preserves stable DOM mount order", () => {
    const pool = new ReaderTabKeepAlivePool(DEFAULT_MAX_KEEP_ALIVE_TABS);
    const a = makeSession("a", 1);
    const b = makeSession("b", 2);
    const c = makeSession("c", 3);
    const d = makeSession("d", 4);

    expect(pool.upsert(a)).toEqual({ replaced: null, evicted: [] });
    expect(pool.upsert(b)).toEqual({ replaced: null, evicted: [] });
    expect(pool.upsert(c)).toEqual({ replaced: null, evicted: [] });
    expect(pool.size).toBe(3);
    expect(pool.mountOrderedEntries().map((t) => t.id)).toEqual(["a", "b", "c"]);
    expect(pool.recencyOrder()).toEqual(["a", "b", "c"]);

    // Activating "a" moves it to MRU without reordering mountOrderedEntries() (no iframe reload!).
    expect(pool.activate("a")).toBe(a);
    expect(pool.recencyOrder()).toEqual(["b", "c", "a"]);
    expect(pool.mountOrderedEntries().map((t) => t.id)).toEqual(["a", "b", "c"]);

    // Opening a 4th tab "d" evicts "b" (least recently used), keeping "a", "c", "d".
    const result = pool.upsert(d);
    expect(result.replaced).toBeNull();
    expect(result.evicted.map((t) => t.id)).toEqual(["b"]);
    expect(pool.has("b")).toBe(false);
    expect(pool.ownsBook(b.book)).toBe(false);
    expect(pool.ownsServer(b.server)).toBe(false);
    expect(pool.ownsLease(b.progressLease)).toBe(false);
    expect(pool.ownsBook(a.book)).toBe(true);
    expect(pool.ownsServer(c.server)).toBe(true);
    expect(pool.mountOrderedEntries().map((t) => t.id)).toEqual(["a", "c", "d"]);
  });

  it("reports replaced sessions on same-id reload and releases entries cleanly on remove/prune/drainAll", () => {
    const pool = new ReaderTabKeepAlivePool(3);
    const a1 = makeSession("a", 1);
    const a2 = makeSession("a", 2);
    const b = makeSession("b", 3);

    pool.upsert(a1);
    pool.upsert(b);
    const reloaded = pool.upsert(a2);
    expect(reloaded.replaced).toBe(a1);
    expect(reloaded.evicted).toEqual([]);
    expect(pool.ownsBook(a1.book)).toBe(false);
    expect(pool.ownsBook(a2.book)).toBe(true);

    const pruned = pool.prune((id) => id === "a");
    expect(pruned).toEqual([b]);
    expect(pool.size).toBe(1);

    const drained = pool.drainAll();
    expect(drained).toEqual([a2]);
    expect(pool.size).toBe(0);
  });
});
