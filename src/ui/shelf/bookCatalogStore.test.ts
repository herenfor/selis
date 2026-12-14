import { afterEach, expect, it, vi } from "vitest";
import { strToU8, zipSync } from "fflate";
import { bookCatalogStore, mergeCatalogIntoEntries } from "./bookCatalogStore";
import { purgeBookCaches } from "./purgeBookCaches";
import type { ShelfEntry, ShelfStore } from "./types";

const invoke = vi.hoisted(() => vi.fn());
vi.mock("@tauri-apps/api/core", () => ({ invoke }));
afterEach(() => vi.unstubAllGlobals());

it("sends the current private session with each native catalog operation", async () => {
  vi.stubGlobal("window", { __TAURI_INTERNALS__: {} });
  const store = { privateSessionId: "session" } as ShelfStore;
  await bookCatalogStore.list(store);
  await bookCatalogStore.setTags(["a"], "add", ["tag"], store);
  await bookCatalogStore.refreshMetadata(["a"], true, store);
  expect(invoke.mock.calls).toEqual([
    ["book_catalog_list", { sessionId: "session" }],
    ["book_catalog_set_tags", { sessionId: "session", hashes: ["a"], mode: "add", tags: ["tag"] }],
    ["book_catalog_refresh_metadata", { sessionId: "session", hashes: ["a"], onlyMissing: true }],
  ]);
});

it("merges only scanned entries, keeping progress and tag edits made during the scan", () => {
  const old = { id: "a", progressPct: 76, tags: ["edited"] } as ShelfEntry;
  const cleared = { ...old, id: "b", tags: [] };
  const untouched = { ...old, id: "c" };
  const row = { metaVersion: 1, richMeta: { creators: [{ name: "A" }] }, tags: ["stale"] };
  const result = mergeCatalogIntoEntries([old, cleared, untouched], { a: row, b: row });
  expect(result[0]).toEqual({ ...old, richMeta: row.richMeta });
  expect(result[1].tags).toEqual([]);
  expect(result[2]).toBe(untouched);
});

it("refreshes web metadata by hash, preserves tags and purges both on deletion", async () => {
  const storage: Record<string, string> = {};
  vi.stubGlobal("localStorage", Object.assign(storage, {
    getItem: (key: string) => storage[key] ?? null,
    setItem: (key: string, value: string) => { storage[key] = value; },
    removeItem: (key: string) => { delete storage[key]; },
  }));
  const entry = { id: "legacy", contentHash: "a", fileName: "A.EPUB" } as ShelfEntry;
  const readBook = vi.fn(async () => zipSync({
    "META-INF/container.xml": strToU8('<container><rootfiles><rootfile full-path="a.opf"/></rootfiles></container>'),
    "a.opf": strToU8("<package><metadata><creator>A</creator></metadata></package>"),
  }));
  const store = { list: async () => [entry], readBook } as unknown as ShelfStore;
  await bookCatalogStore.setTags(["a"], "set", [" x ", "x", "", "𠮷".repeat(33)], store);
  await bookCatalogStore.setTags(["a"], "add", ["x", " y "], store);
  await bookCatalogStore.setTags(["a"], "remove", ["𠮷".repeat(32)], store);
  const expected = { metaVersion: 1, richMeta: { creators: [{ name: "A" }] }, tags: ["x", "y"] };
  expect(await bookCatalogStore.refreshMetadata(undefined, true, store)).toEqual({ a: expected });
  expect(await bookCatalogStore.refreshMetadata(undefined, true, store)).toEqual({});
  expect(await bookCatalogStore.refreshMetadata(["a"], true, store)).toEqual({ a: expected });
  expect(readBook).toHaveBeenCalledTimes(2);
  expect(readBook).toHaveBeenCalledWith("legacy");
  expect(mergeCatalogIntoEntries([entry], await bookCatalogStore.list(store))).toEqual([
    { ...entry, richMeta: expected.richMeta, tags: expected.tags },
  ]);
  expect(entry).not.toHaveProperty("tags");
  await purgeBookCaches(["a"]);
  expect(await bookCatalogStore.list(store)).toEqual({});
});
