import { describe, expect, it, vi } from "vitest";
import { emptyOrganization, type LibraryOrganization } from "../../ui/libraryOrganization";
import type { ShelfEntry } from "../../ui/shelf";
import {
  addBooksToCustomShelf,
  buildRestoreCustomShelfFolderCommands,
  buildUpsertCustomShelfCommand,
  canonicalizeCustomShelfId,
  canonicalizeCustomShelves,
  createCustomShelf,
  customShelfBookKey,
  deleteCustomShelf,
  filterEntriesByCustomShelf,
  hasLegacyCustomShelvesToMigrate,
  hasPendingCustomShelfBackupRestore,
  loadCustomShelves,
  markLegacyCustomShelvesMigrated,
  markPendingCustomShelfBackupRestore,
  matchesCustomShelf,
  normalizeCustomShelves,
  normalizeSmartShelfRule,
  projectCustomShelvesFromOrganization,
  purgeBooksFromCustomShelves,
  purgeBooksFromStoredCustomShelves,
  removeBooksFromCustomShelf,
  saveCustomShelves,
  updateCustomShelf,
  type CustomShelf,
} from "./customShelves";
import { validCanonicalUuid } from "../../ui/libraryOrganization";

const STORAGE_KEY = "epub_shelf_custom_shelves";

function entry(id: string, patch: Partial<ShelfEntry> = {}): ShelfEntry {
  return {
    id,
    title: `书 ${id}`,
    creator: "作者甲",
    fileName: `${id}.epub`,
    fileSize: 1,
    coverMime: "image/jpeg",
    addedAtMs: 1_000,
    lastReadAtMs: 0,
    spineIndex: 0,
    page: 0,
    progressPct: 0,
    anchorIndex: null,
    anchorRatio: null,
    contentHash: `hash-${id}`,
    isNew: false,
    ...patch,
  };
}

function organization(favorites: string[] = []): LibraryOrganization {
  const base = emptyOrganization();
  const stamp = { counter: 1, deviceId: "device" };
  return { ...base, books: Object.fromEntries(favorites.map(hash => [hash, { favorite: { value: true, stamp } }])) };
}

function storage(initial?: string) {
  const values = new Map<string, string>();
  if (initial !== undefined) values.set(STORAGE_KEY, initial);
  vi.stubGlobal("localStorage", {
    getItem: (key: string) => values.get(key) ?? null,
    setItem: (key: string, value: string) => { values.set(key, value); },
    removeItem: (key: string) => { values.delete(key); },
  });
  return values;
}

describe("custom shelf normalization", () => {
  it("keeps well-formed shelves and drops records that cannot be shown", () => {
    const shelves = normalizeCustomShelves([
      { id: " a ", name: " 睡前读物 ", kind: "manual", bookHashes: ["h1", "h1", " ", "h2"], createdAtMs: 5 },
      { id: "a", name: "重复 ID", kind: "manual" },
      { id: "", name: "没有 ID", kind: "smart" },
      { id: "b", name: "   ", kind: "smart" },
      "不是对象",
      null,
    ], 9);
    expect(shelves).toEqual([
      { id: "a", name: "睡前读物", kind: "manual", bookHashes: ["h1", "h2"], createdAtMs: 5 },
      { id: "b", name: "未命名书架", kind: "smart", rule: {}, createdAtMs: 9 },
    ]);
  });

  it("caps shelf names at 16 characters without splitting wide code points", () => {
    const long = createCustomShelf({ name: "轻小说与科幻推理经典收藏书架超长名称", kind: "manual" }, 1);
    expect(Array.from(long.name)).toHaveLength(16);
    expect(long.name).toBe("轻小说与科幻推理经典收藏书架超长");
  });

  it("reads the stored JSON text and never throws on broken data", () => {
    expect(normalizeCustomShelves(JSON.stringify([{ id: "a", name: "甲", kind: "manual" }]), 3))
      .toEqual([{ id: "a", name: "甲", kind: "manual", bookHashes: [], createdAtMs: 3 }]);
    expect(normalizeCustomShelves("{")).toEqual([]);
    expect(normalizeCustomShelves(undefined)).toEqual([]);
    expect(normalizeCustomShelves({ shelves: [] })).toEqual([]);
  });

  it("sanitizes every smart rule dimension and drops empty ones", () => {
    expect(normalizeSmartShelfRule({
      statuses: ["shelved", "nope", "reading", "reading"],
      favoritesOnly: "yes",
      tags: [" 历史 ", "历史", ""],
      authors: ["作者甲"],
      languages: [],
      query: "  三体  ",
    })).toEqual({
      statuses: ["reading", "shelved"],
      tags: ["历史"],
      authors: ["作者甲"],
      query: "三体",
    });
    expect(normalizeSmartShelfRule({ favoritesOnly: true, statuses: [], query: "   " })).toEqual({ favoritesOnly: true });
    expect(normalizeSmartShelfRule(null)).toEqual({});
  });
});

describe("custom shelf storage", () => {
  it("preserves folder events in projections, local storage, and shelf kind changes", () => {
    storage();
    const id = "00000000-0000-4000-8000-000000000001";
    const stamp = { counter: 7, deviceId: id };
    const fields = {
      folders: { [id]: { name: { value: "Nested", stamp }, deleted: stamp } },
      bookFolders: { ["a".repeat(64)]: { value: null, stamp } },
    };
    const shelves = projectCustomShelvesFromOrganization({
      ...emptyOrganization(), shelves: { [id]: { name: { value: "Shelf", stamp }, kind: { value: "manual", stamp }, ...fields } },
    });
    const smart = updateCustomShelf(shelves, id, { kind: "smart" });
    saveCustomShelves(smart);
    expect(loadCustomShelves()[0]).toMatchObject({ ...fields, kind: "smart" });
    expect(normalizeCustomShelves([{ ...smart[0], bookFolders: null }])[0].bookFolders).toBeUndefined();
    vi.unstubAllGlobals();
  });

  it("round-trips through safeLocalStorage", () => {
    const values = storage();
    expect(loadCustomShelves()).toEqual([]);
    const shelves = [createCustomShelf({ name: "在读中", kind: "smart", rule: { statuses: ["reading"] } }, 100)];
    saveCustomShelves(shelves);
    expect(loadCustomShelves()).toEqual(shelves);
    expect(JSON.parse(values.get(STORAGE_KEY)!)).toHaveLength(1);
  });

  it("purges deleted books from the stored manual shelves only", () => {
    const values = storage();
    saveCustomShelves([
      { id: "m", name: "手选", kind: "manual", bookHashes: ["a", "b"], createdAtMs: 1 },
      { id: "s", name: "智能", kind: "smart", rule: { query: "a" }, createdAtMs: 2 },
    ]);
    purgeBooksFromStoredCustomShelves(["a"]);
    expect(loadCustomShelves()).toEqual([
      { id: "m", name: "手选", kind: "manual", bookHashes: ["b"], createdAtMs: 1 },
      { id: "s", name: "智能", kind: "smart", rule: { query: "a" }, createdAtMs: 2 },
    ]);
    // A hash no shelf holds leaves the stored value untouched.
    const before = values.get(STORAGE_KEY);
    purgeBooksFromStoredCustomShelves(["zzz"]);
    expect(values.get(STORAGE_KEY)).toBe(before);
  });
});

describe("custom shelf CRUD", () => {
  it("creates, renames, retargets and deletes shelves", () => {
    const shelf = createCustomShelf({ name: " 手选 ", kind: "manual", bookHashes: ["h1"] }, 42);
    expect(shelf).toMatchObject({ name: "手选", kind: "manual", bookHashes: ["h1"], createdAtMs: 42 });
    expect(shelf.id).toBeTruthy();

    let shelves: CustomShelf[] = [shelf];
    shelves = updateCustomShelf(shelves, shelf.id, { name: "改过的名字" });
    expect(shelves[0].name).toBe("改过的名字");
    expect(shelves[0].bookHashes).toEqual(["h1"]);

    // Switching to a smart shelf keeps the name and replaces the manual hashes with a rule.
    shelves = updateCustomShelf(shelves, shelf.id, { kind: "smart", rule: { favoritesOnly: true, tags: [" 历史 "] } });
    expect(shelves[0]).toEqual({
      id: shelf.id, name: "改过的名字", kind: "smart", rule: { favoritesOnly: true, tags: ["历史"] }, createdAtMs: 42,
    });
    expect(shelves[0]).not.toHaveProperty("bookHashes");

    // Switching back to manual starts from the (now absent) hash list.
    shelves = updateCustomShelf(shelves, shelf.id, { kind: "manual", bookHashes: ["h2"] });
    expect(shelves[0]).toEqual({ id: shelf.id, name: "改过的名字", kind: "manual", bookHashes: ["h2"], createdAtMs: 42 });

    const unchanged = updateCustomShelf(shelves, shelf.id, { name: "改过的名字" });
    expect(unchanged).toBe(shelves);
    expect(deleteCustomShelf(shelves, "missing")).toBe(shelves);
    expect(deleteCustomShelf(shelves, shelf.id)).toEqual([]);
  });

  it("adds, de-duplicates and removes books without touching the book itself", () => {
    const manual: CustomShelf = { id: "m", name: "手选", kind: "manual", bookHashes: ["a"], createdAtMs: 1 };
    const smart: CustomShelf = { id: "s", name: "智能", kind: "smart", rule: {}, createdAtMs: 2 };
    const shelves = [manual, smart];

    const added = addBooksToCustomShelf(shelves, "m", ["a", "b", " b ", "", "c"]);
    expect(added[0].bookHashes).toEqual(["a", "b", "c"]);
    expect(added[1]).toBe(smart);
    expect(addBooksToCustomShelf(added, "m", ["a"])).toBe(added);
    expect(addBooksToCustomShelf(added, "s", ["a"])).toBe(added);
    expect(addBooksToCustomShelf(added, "m", ["  "])).toBe(added);

    const removed = removeBooksFromCustomShelf(added, "m", ["b"]);
    expect(removed[0].bookHashes).toEqual(["a", "c"]);
    expect(removeBooksFromCustomShelf(removed, "m", ["zzz"])).toBe(removed);
    expect(removeBooksFromCustomShelf(removed, "s", ["a"])).toBe(removed);
  });

  it("purges deleted books from every manual shelf and keeps smart shelves intact", () => {
    const shelves: CustomShelf[] = [
      { id: "m1", name: "手选一", kind: "manual", bookHashes: ["a", "b"], createdAtMs: 1 },
      { id: "m2", name: "手选二", kind: "manual", bookHashes: ["c"], createdAtMs: 2 },
      { id: "s", name: "智能", kind: "smart", rule: { query: "a" }, createdAtMs: 3 },
    ];
    const purged = purgeBooksFromCustomShelves(shelves, ["a"]);
    expect(purged[0].bookHashes).toEqual(["b"]);
    expect(purged[1]).toBe(shelves[1]);
    expect(purged[2]).toBe(shelves[2]);
    expect(purgeBooksFromCustomShelves(shelves, [])).toBe(shelves);
    expect(purgeBooksFromCustomShelves(shelves, ["missing"])).toBe(shelves);
  });

  it("purges bookFolders on both manual and smart shelves while preserving folder definitions and tombstones", () => {
    const dev = "00000000-0000-4000-8000-000000000001";
    const liveFolder = "00000000-0000-4000-8000-000000000011";
    const deletedFolder = "00000000-0000-4000-8000-000000000012";
    const hashA = "a".repeat(64);
    const hashB = "b".repeat(64);
    const stamp = { counter: 5, deviceId: dev };
    const folders = {
      [liveFolder]: { name: { value: "科幻", stamp }, parentId: { value: null, stamp } },
      [deletedFolder]: { name: { value: "已删", stamp }, parentId: { value: null, stamp }, deleted: stamp },
    };
    const shelves: CustomShelf[] = [
      {
        id: "m1",
        name: "手选",
        kind: "manual",
        bookHashes: [hashA, hashB],
        folders,
        bookFolders: {
          [hashA]: { value: liveFolder, stamp },
          [hashB]: { value: liveFolder, stamp },
        },
        createdAtMs: 1,
      },
      {
        id: "s1",
        name: "智能",
        kind: "smart",
        rule: { favoritesOnly: true },
        folders,
        bookFolders: {
          [hashA]: { value: liveFolder, stamp },
        },
        createdAtMs: 2,
      },
    ];

    const purged = purgeBooksFromCustomShelves(shelves, [hashA]);
    expect(purged[0].bookHashes).toEqual([hashB]);
    expect(purged[0].bookFolders).toEqual({ [hashB]: { value: liveFolder, stamp } });
    expect(purged[0].folders).toEqual(folders);
    expect(purged[1].rule).toEqual({ favoritesOnly: true });
    expect(purged[1].bookFolders).toBeUndefined();
    expect(purged[1].folders).toEqual(folders);

    storage();
    saveCustomShelves(shelves);
    purgeBooksFromStoredCustomShelves([hashA]);
    const stored = loadCustomShelves();
    expect(stored[0].bookHashes).toEqual([hashB]);
    expect(stored[0].bookFolders).toEqual({ [hashB]: { value: liveFolder, stamp } });
    expect(stored[0].folders).toEqual(folders);
    expect(stored[1].bookFolders).toBeUndefined();
    expect(stored[1].folders).toEqual(folders);
    vi.unstubAllGlobals();
  });
});

describe("custom shelf matching", () => {
  const org = organization(["hash-a", "hash-reading"]);

  it("matches a manual shelf by content hash and falls back to the entry id", () => {
    const shelf: CustomShelf = { id: "m", name: "手选", kind: "manual", bookHashes: ["hash-a", "legacy"], createdAtMs: 1 };
    expect(customShelfBookKey(entry("a"))).toBe("hash-a");
    expect(matchesCustomShelf(entry("a"), shelf, org)).toBe(true);
    expect(matchesCustomShelf(entry("legacy", { contentHash: undefined }), shelf, org)).toBe(true);
    expect(matchesCustomShelf(entry("b"), shelf, org)).toBe(false);
    expect(filterEntriesByCustomShelf([entry("a"), entry("b")], shelf, org).map(e => e.id)).toEqual(["a"]);
    expect(filterEntriesByCustomShelf([entry("a")], { ...shelf, bookHashes: [] }, org)).toEqual([]);
  });

  it("ANDs every configured smart rule dimension", () => {
    const books = [
      entry("reading", { progressPct: 30, lastReadAtMs: 5 }),
      entry("finished", { progressPct: 100 }),
      entry("unread"),
      entry("shelved", { readingStatus: "shelved" }),
      entry("history", { tags: ["历史"], richMeta: { creators: [{ name: "作者乙", role: "aut" }], subjects: [], language: "zh" } as ShelfEntry["richMeta"] }),
      entry("japanese", { language: "ja", tags: ["历史"] }),
    ];
    const filter = (rule: CustomShelf["rule"]) =>
      filterEntriesByCustomShelf(books, { id: "s", name: "智能", kind: "smart", rule: rule ?? {}, createdAtMs: 1 }, org).map(e => e.id);

    // An empty rule is "everything in the library".
    expect(filter({})).toHaveLength(books.length);
    expect(filter({ statuses: ["reading"] })).toEqual(["reading"]);
    expect(filter({ statuses: ["finished", "shelved"] })).toEqual(["finished", "shelved"]);
    expect(filter({ favoritesOnly: true })).toEqual(["reading"]);
    expect(filter({ tags: ["历史"] })).toEqual(["history", "japanese"]);
    expect(filter({ tags: ["历史"], languages: ["日语"] })).toEqual(["japanese"]);
    expect(filter({ authors: ["作者乙"], tags: ["历史"] })).toEqual(["history"]);
    // The keyword goes through the shared filter model, so it reads titles too.
    expect(filter({ query: " 书 history " })).toEqual(["history"]);
    expect(filter({ query: "japanese" })).toEqual(["japanese"]);
    expect(filter({ statuses: ["finished"], tags: ["历史"] })).toEqual([]);
  });

  it("uses a manual reading status over the derived progress, exactly like the status tabs", () => {
    const shelf: CustomShelf = { id: "s", name: "搁置", kind: "smart", rule: { statuses: ["shelved"] }, createdAtMs: 1 };
    expect(matchesCustomShelf(entry("a", { progressPct: 100, readingStatus: "shelved" }), shelf, org)).toBe(true);
    expect(matchesCustomShelf(entry("a", { progressPct: 100 }), shelf, org)).toBe(false);
  });

  it("re-evaluates a smart shelf when the book changes, keeping the saved rule untouched", () => {
    const shelf: CustomShelf = { id: "s", name: "收藏", kind: "smart", rule: { favoritesOnly: true }, createdAtMs: 1 };
    expect(matchesCustomShelf(entry("a"), shelf, org)).toBe(true);
    expect(matchesCustomShelf(entry("b"), shelf, org)).toBe(false);
    expect(matchesCustomShelf(entry("b"), shelf, organization(["hash-b"]))).toBe(true);
    expect(shelf.rule).toEqual({ favoritesOnly: true });
  });

  it("projects live shelves from LibraryOrganization v3 and skips tombstones and removed books", () => {
    const dev = "00000000-0000-4000-8000-000000000001";
    const s1 = "11111111-1111-4111-8111-111111111111";
    const s2 = "22222222-2222-4222-8222-222222222222";
    const sDel = "33333333-3333-4333-8333-333333333333";
    const h1 = "a".repeat(64);
    const h2 = "b".repeat(64);
    const orgV3: LibraryOrganization = {
      schemaVersion: 3,
      folders: {},
      books: {},
      shelves: {
        [s2]: {
          name: { value: "智能书架", stamp: { counter: 1, deviceId: dev } },
          kind: { value: "smart", stamp: { counter: 1, deviceId: dev } },
          rule: { value: { statuses: ["reading"], tags: ["科幻"] }, stamp: { counter: 1, deviceId: dev } },
          createdAtMs: 2_000,
        },
        [s1]: {
          name: { value: "手选书架", stamp: { counter: 1, deviceId: dev } },
          kind: { value: "manual", stamp: { counter: 1, deviceId: dev } },
          books: {
            [h1]: { value: true, stamp: { counter: 2, deviceId: dev } },
            [h2]: { value: false, stamp: { counter: 3, deviceId: dev } },
          },
          createdAtMs: 1_000,
        },
        [sDel]: {
          name: { value: "已删", stamp: { counter: 1, deviceId: dev } },
          kind: { value: "manual", stamp: { counter: 1, deviceId: dev } },
          createdAtMs: 500,
          deleted: { counter: 4, deviceId: dev },
        },
      },
    };
    const projected = projectCustomShelvesFromOrganization(orgV3);
    expect(projected.map((s) => s.id)).toEqual([s1, s2]);
    expect(projected[0].bookHashes).toEqual([h1]);
    expect(projected[1].rule).toEqual({ statuses: ["reading"], tags: ["科幻"] });

    const cmd = buildUpsertCustomShelfCommand({
      id: "legacy-id",
      name: "旧书架",
      kind: "manual",
      bookHashes: [h1],
      createdAtMs: 100,
    });
    expect(validCanonicalUuid(cmd.shelfId)).toBe(true);
    expect(cmd.bookHashes).toEqual([h1]);

    storage();
    saveCustomShelves([{ id: s1, name: "旧", kind: "manual", bookHashes: [], createdAtMs: 1 }]);
    expect(hasLegacyCustomShelvesToMigrate()).toBe(true);
    markLegacyCustomShelvesMigrated();
    expect(hasLegacyCustomShelvesToMigrate()).toBe(false);
    expect(loadCustomShelves()).toEqual([]);
    vi.unstubAllGlobals();
  });

  it("builds top-down folder and book placement commands while skipping tombstones and unknown hashes", () => {
    const dev = "00000000-0000-4000-8000-000000000001";
    const shelfId = "44444444-4444-4444-8444-444444444444";
    const rootFolder = "55555555-5555-4555-8555-555555555551";
    const childFolder = "55555555-5555-4555-8555-555555555552";
    const deletedFolder = "55555555-5555-4555-8555-555555555553";
    const promotedFolder = "55555555-5555-4555-8555-555555555554";
    const h1 = "a".repeat(64);
    const h2 = "b".repeat(64);
    const unknown = "c".repeat(64);
    const stamp = { counter: 1, deviceId: dev };

    const cmds = buildRestoreCustomShelfFolderCommands(
      {
        id: shelfId,
        name: "合集",
        kind: "manual",
        bookHashes: [h1, h2],
        createdAtMs: 1_000,
        folders: {
          [childFolder]: { name: { value: "子夹", stamp }, parentId: { value: rootFolder, stamp } },
          [rootFolder]: { name: { value: "根夹", stamp }, parentId: { value: null, stamp } },
          [deletedFolder]: { name: { value: "已删", stamp }, parentId: { value: rootFolder, stamp }, deleted: stamp },
          [promotedFolder]: { name: { value: "提升子夹", stamp }, parentId: { value: deletedFolder, stamp } },
        },
        bookFolders: {
          [h1]: { value: childFolder, stamp },
          [h2]: { value: deletedFolder, stamp },
          [unknown]: { value: rootFolder, stamp },
        },
      },
      shelfId,
      undefined,
      new Set([h1, h2]),
    );

    const creates = cmds.filter((c) => c.type === "createFolder");
    expect(creates).toEqual([
      { type: "createFolder", shelfId, folderId: rootFolder, name: "根夹", parentId: null },
      { type: "createFolder", shelfId, folderId: childFolder, name: "子夹", parentId: rootFolder },
      { type: "createFolder", shelfId, folderId: promotedFolder, name: "提升子夹", parentId: rootFolder },
    ]);
    const moves = cmds.filter((c) => c.type === "moveBooks");
    expect(moves).toEqual([
      { type: "moveBooks", shelfId, contentHashes: [h1], folderId: childFolder },
      { type: "moveBooks", shelfId, contentHashes: [h2], folderId: rootFolder },
    ]);
  });

  it("canonicalizes noncanonical legacy shelf IDs deterministically across retries and tracks pending backup restores", () => {
    const h1 = "a".repeat(64);
    const canonical = "11111111-1111-4111-8111-111111111111";
    const legacyShelf: CustomShelf = {
      id: "legacy-shelf-1",
      name: "旧书架",
      kind: "manual",
      bookHashes: [h1],
      createdAtMs: 100,
    };

    const cmd1 = buildUpsertCustomShelfCommand(legacyShelf);
    const cmd2 = buildUpsertCustomShelfCommand(legacyShelf);
    expect(validCanonicalUuid(cmd1.shelfId)).toBe(true);
    expect(cmd2.shelfId).toBe(cmd1.shelfId);
    expect(canonicalizeCustomShelfId("legacy-shelf-2")).not.toBe(cmd1.shelfId);
    expect(canonicalizeCustomShelfId(canonical)).toBe(canonical);
    expect(canonicalizeCustomShelfId(canonical.toUpperCase())).toBe(canonical);

    const alreadyCanonical: CustomShelf[] = [
      { id: canonical, name: "规范", kind: "manual", bookHashes: [], createdAtMs: 1 },
    ];
    expect(canonicalizeCustomShelves(alreadyCanonical)).toBe(alreadyCanonical);

    const canonicalized = canonicalizeCustomShelves([
      legacyShelf,
      { id: canonical.toUpperCase(), name: "大写", kind: "smart", rule: {}, createdAtMs: 2 },
    ]);
    expect(canonicalized.map((s) => s.id)).toEqual([cmd1.shelfId, canonical]);
    expect(canonicalizeCustomShelves(canonicalized)).toBe(canonicalized);

    storage();
    markLegacyCustomShelvesMigrated();
    expect(hasPendingCustomShelfBackupRestore()).toBe(false);
    expect(hasLegacyCustomShelvesToMigrate()).toBe(false);

    saveCustomShelves(canonicalized);
    markPendingCustomShelfBackupRestore();
    expect(hasPendingCustomShelfBackupRestore()).toBe(true);
    expect(hasLegacyCustomShelvesToMigrate()).toBe(true);

    markLegacyCustomShelvesMigrated();
    expect(hasPendingCustomShelfBackupRestore()).toBe(false);
    expect(hasLegacyCustomShelvesToMigrate()).toBe(false);
    expect(loadCustomShelves()).toEqual([]);
    vi.unstubAllGlobals();
  });
});
