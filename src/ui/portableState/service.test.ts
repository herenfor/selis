import { describe, expect, test } from "vitest";
import {
  MAX_CUSTOM_SHELF_BOOKS,
  effectiveFolderId,
  emptyOrganization,
  organizationForCustomShelf,
  type LibraryOrganization,
} from "../libraryOrganization";
import {
  annotationFromInitialStamp,
  versionFromInitialStamp,
} from "../../core/portableState/legacy";
import type { Annotation } from "../../core/portableState/portable-register-core";
import type {
  BookmarkValue,
  PortableStateV3,
  ProgressValue,
} from "../../core/portableState/portable-state-types";
import { MemoryPortableStateStorage } from "./memoryStorage";
import { migrateLegacyShelfEntries, planLegacyShelfMigration } from "./legacyShelf";
import {
  createBrowserPortableStateService,
  PortableStateError,
  PortableStateService,
  type PortableProgressEntityState,
} from "./service";

const A = "00000000-0000-4000-8000-000000000001";
const B = "00000000-0000-4000-8000-000000000002";
const HASH = "a".repeat(64);
const BOOKMARK_ID = "00000000-0000-4000-8000-000000000010";
const stamp = (deviceId: string, counter: number) => ({ deviceId, counter });

const locator = {
  locatorVersion: 1 as const,
  chapterPath: "OEBPS/chapter-1.xhtml",
  spineIndexHint: 0,
  target: {
    kind: "text" as const,
    textProfile: "visible-codepoints-no-whitespace-v1" as const,
    offset: 10,
    snippet: "hello",
  },
};

function progressValue(offset: number, progressPctHint = 10): ProgressValue {
  return {
    locator: { ...locator, target: { ...locator.target, offset } },
    progressPctHint,
  };
}

function metadata(stampValue = stamp(A, 1)) {
  return {
    value: { title: "Book", creator: "Author", fileName: "book.epub", addedAtMs: 1 },
    stamp: stampValue,
  };
}

function stateWithProgress(progress: ProgressValue, stampValue = stamp(B, 3), bookmark?: Annotation<BookmarkValue>): PortableStateV3 {
  return {
    schemaVersion: 3,
    books: {
      [HASH]: {
        metadata: metadata(),
        progress: { versions: [versionFromInitialStamp(stampValue, progress, 100)] },
        bookmarks: bookmark ? { [BOOKMARK_ID]: bookmark } : {},
        notes: {},
      },
    },
    organization: emptyOrganization(),
  };
}

function seeded() {
  const storage = new MemoryPortableStateStorage();
  storage.seed({
    envelope: { deviceId: A, counter: 3, state: emptyOrganization() },
    metadata: [{ hash: HASH, metadata: metadata() }],
    progress: [{ hash: HASH, versions: [versionFromInitialStamp(stamp(A, 2), progressValue(100), 100)], localRevision: 2 }],
  });
  return { storage, service: new PortableStateService(storage) };
}

describe("Web portable-state service", () => {
  test("organization allocations do not inherit the reading counter", async () => {
    const { service } = seeded();
    await service.reserveStamps(1000);
    const organization = await service.applyOrganization({ type: "setFavorite", contentHashes: [HASH], value: true });
    expect(organization.books[HASH].favorite?.stamp.counter).toBe(1);
    expect((await service.reserveStamps(1)).counter).toBe(1004);
  });

  test("background merge keeps unseen branch and a stale basis is rejected", async () => {
    const { service } = seeded();
    const read = await service.read({ bookHash: HASH });
    expect(read.book).not.toBeNull();
    const { basisId } = await service.adopt({
      readId: read.readId,
      entity: { bookHash: HASH, kind: "progress" },
      selection: { kind: "chosen", stamp: stamp(A, 2) },
    });

    await service.mergeValidatedState(stateWithProgress(progressValue(300, 30), stamp(B, 3)));

    const written = await service.write({ basisId, intent: "auto", value: progressValue(220, 22), updatedAtMs: 1000 });
    expect(written.status).toBe("written");
    expect("versions" in written.state && written.state.versions).toHaveLength(2);
    const progressVersions = (written.state as PortableProgressEntityState).versions;
    const values = progressVersions.map((version) => {
      const value = version.value;
      const locatorValue = value?.locator;
      return locatorValue?.locatorVersion === 1 && locatorValue.target.kind === "text"
        ? locatorValue.target.offset
        : -1;
    });
    expect(values).toContain(300);
    expect(values).toContain(220);

    await expect(service.write({ basisId, intent: "auto", value: progressValue(230), updatedAtMs: 1001 }))
      .rejects.toMatchObject({ code: "stale-basis" });
  });

  test("a new background candidate invalidates an old shown-all resolve", async () => {
    const { service } = seeded();
    const first = await service.read({ bookHash: HASH });
    const { basisId } = await service.adopt({
      readId: first.readId,
      entity: { bookHash: HASH, kind: "progress" },
      selection: { kind: "shown-all" },
    });
    await service.mergeValidatedState(stateWithProgress(progressValue(300), stamp(B, 3)));
    await expect(service.write({ basisId, intent: "resolve", value: progressValue(200), updatedAtMs: 100 }))
      .rejects.toMatchObject({ code: "stale-choice" });
  });

  test("annotation create/edit/delete uses explicit IDs and tombstones never resurrect", async () => {
    const { service } = seeded();
    const created = await service.createAnnotation({
      bookHash: HASH,
      kind: "bookmark",
      id: BOOKMARK_ID,
      value: { locator: locator, text: "old", createdAtMs: 10 },
      updatedAtMs: 10,
    });
    expect(created.status).toBe("written");
    const versions = (created.state as { readonly versions: readonly { readonly value: BookmarkValue }[] }).versions;
    expect(versions[0].value.text).toBe("old");

    const edited = await service.write({
      basisId: created.nextBasisId,
      intent: "edit",
      value: { locator: locator, text: "new", createdAtMs: 10 },
      updatedAtMs: 20,
    });
    expect(edited.status).toBe("written");

    const deleted = await service.deleteAnnotation({ entity: { bookHash: HASH, kind: "bookmark", id: BOOKMARK_ID } });
    expect(deleted.status).toBe("deleted");
    await expect(service.createAnnotation({
      bookHash: HASH,
      kind: "bookmark",
      id: BOOKMARK_ID,
      value: { locator: locator, text: "again", createdAtMs: 30 },
      updatedAtMs: 30,
    })).rejects.toMatchObject({ code: "deleted-entity" });

    const old = stateWithProgress(progressValue(100), stamp(B, 3), annotationFromInitialStamp(stamp(B, 8), {
      locator: locator,
      text: "old-import",
      createdAtMs: 10,
    }, 10));
    await service.mergeValidatedState(old);
    const snapshot = await service.snapshot();
    expect(snapshot.books[HASH].bookmarks[BOOKMARK_ID]).toMatchObject({ versions: [] });
    expect(snapshot.books[HASH].bookmarks[BOOKMARK_ID].deleted).toMatchObject({ deviceId: A, counter: 6 });
  });

  test("storage transaction rolls back every write when the callback fails", async () => {
    const storage = new MemoryPortableStateStorage();
    await expect(storage.transaction(async (tx) => {
      await tx.putMetadata({ hash: HASH, metadata: metadata() });
      await tx.putMeta("probe", 1);
      throw new Error("commit-failed");
    })).rejects.toThrow("commit-failed");
    const after = await storage.transaction(async (tx) => ({
      rows: await tx.listMetadata(),
      probe: await tx.getMeta("probe"),
    }));
    expect(after.rows).toHaveLength(0);
    expect(after.probe).toBeUndefined();
  });

  test("empty progress entity can adopt an empty basis and project conflict state", async () => {
    const { storage } = seeded();
    const emptyService = new PortableStateService(storage);
    // The seeded service has one stored progress version; add a concurrent one through merge.
    await emptyService.mergeValidatedState(stateWithProgress(progressValue(400), stamp(B, 4)));
    const shelf = await emptyService.projectShelf();
    expect(shelf).toHaveLength(1);
    expect(shelf[0].portableProgressConflict).toBe(true);
    expect(shelf[0].portableProgressVersions.length).toBe(2);
    expect(shelf[0].title).toBe("Book");
  });

  test("legacy shelf adaptation preserves localEntryId, old annotation ids/times and pending hashes", () => {
    const plan = planLegacyShelfMigration([
      {
        id: "local-1",
        contentHash: HASH,
        title: "Old",
        creator: "Writer",
        fileName: "old.epub",
        addedAtMs: 1,
        lastReadAtMs: 50,
        spineIndex: 0,
        page: 3,
        progressPct: 12.5,
        anchorIndex: null,
        anchorRatio: null,
        anchorTextOffset: 4,
        anchorTextSnippet: "text",
        bookmarks: [{
          id: "bm_old",
          spineIndex: 0,
          page: 3,
          anchorIndex: null,
          anchorRatio: null,
          anchorTextOffset: 4,
          anchorTextSnippet: "text",
          text: "mark",
          createdAtMs: 40,
        }],
        notes: [],
      },
      { id: "local-2", title: "No hash" },
    ]);
    expect(plan.ready[0].localEntryId).toBe("local-1");
    expect(plan.ready[0].source.progress?.progressPctHint).toBe(13);
    expect(plan.ready[0].source.bookmarks?.[0].id).toBe("bm_old");
    expect(plan.pendingHash).toHaveLength(1);
    expect(plan.pendingHash[0].localEntryId).toBe("local-2");

    const migrated = migrateLegacyShelfEntries([
      {
        id: "local-1",
        contentHash: HASH,
        title: "Old",
        creator: "Writer",
        fileName: "old.epub",
        addedAtMs: 1,
        lastReadAtMs: 50,
        spineIndex: 0,
        page: 3,
        progressPct: 12,
        anchorIndex: null,
        anchorRatio: null,
        anchorTextOffset: 4,
        anchorTextSnippet: "text",
        bookmarks: [{
          id: "bm_old",
          spineIndex: 0,
          page: 3,
          anchorIndex: null,
          anchorRatio: null,
          anchorTextOffset: 4,
          anchorTextSnippet: "text",
          text: "mark",
          createdAtMs: 40,
        }],
      },
      { id: "local-2", title: "No hash" },
    ], stamp(A, 9));
    expect(migrated.books).toHaveLength(1);
    expect(migrated.books[0].localEntryId).toBe("local-1");
    expect(migrated.books[0].book.bookmarks.bm_old.versions[0].value.createdAtMs).toBe(40);
    expect(migrated.pendingHash[0].localEntryId).toBe("local-2");
  });

  test("invalid command values are reported with the contract code", async () => {
    const { service } = seeded();
    await expect(service.read({ bookHash: "nope" })).rejects.toBeInstanceOf(PortableStateError);
    await expect(service.write({ basisId: "missing", intent: "auto", value: progressValue(1), updatedAtMs: 1 }))
      .rejects.toMatchObject({ code: "stale-basis" });
    await expect(service.release({ basisId: "x", readId: "y" }))
      .rejects.toMatchObject({ code: "invalid-data" });
    await expect(service.mergeValidatedState({ schemaVersion: 1 } as unknown))
      .rejects.toMatchObject({ code: "invalid-data" });
  });

  test("writeBookReview persists review registers, merges via LWW, and clears with null tombstone", async () => {
    const { service } = seeded();
    const saved = await service.writeBookReview({
      bookHash: HASH,
      review: {
        rating: 9,
        comment: "节奏扎实，余韵悠长",
        dimensions: [
          { id: "plot", label: "剧情", score: 9 },
          { id: "writing", label: "文笔", score: 9 },
          { id: "character", label: "人物", score: 10 },
        ],
        tags: ["神作"],
        updatedAtMs: 500,
      },
    });
    expect(saved.value?.rating).toBe(9);
    expect(saved.value?.dimensions).toHaveLength(3);

    // Older remote write must not overwrite newer local review
    const staleRemote: PortableStateV3 = {
      schemaVersion: 11,
      books: {
        [HASH]: {
          metadata: metadata(),
          progress: { versions: [] },
          bookmarks: {},
          notes: {},
          review: {
            value: { rating: 3, comment: "old", updatedAtMs: 100 },
            stamp: stamp(B, 1),
          },
        },
      },
      organization: emptyOrganization(),
    };
    await service.mergeValidatedState(staleRemote);
    const afterStale = await service.snapshot();
    expect(afterStale.books[HASH].review?.value?.rating).toBe(9);

    // Clearing writes a null tombstone that beats older values
    const cleared = await service.writeBookReview({ bookHash: HASH, review: null });
    expect(cleared.value).toBeNull();
    const afterClear = await service.snapshot();
    expect(afterClear.books[HASH].review?.value).toBeNull();
  });

  test("createBrowserPortableStateService dynamically instantiates a stateful browser repository", async () => {
    const { storage } = seeded();
    const direct = await createBrowserPortableStateService(storage);
    const status = await direct.runtimeStatus();
    expect(status.repositoryReady).toBe(true);
    const read = await direct.read({ bookHash: HASH });
    expect(read.book?.metadata.value.title).toBe("Book");
    const adopted = await direct.adopt({
      readId: read.readId,
      entity: { bookHash: HASH, kind: "progress" },
      selection: { kind: "chosen", stamp: stamp(A, 2) },
    });
    const unchanged = await direct.write({
      basisId: adopted.basisId,
      intent: "auto",
      value: progressValue(100),
      updatedAtMs: 500,
    });
    expect(unchanged.status).toBe("unchanged");
    await direct.release({ basisId: unchanged.nextBasisId });
    await direct.release({ readId: read.readId });
  });

  test("purgeLocalBooks clears custom-shelf bookFolders on manual and smart shelves without reviving on reimport", async () => {
    const HASH_2 = "b".repeat(64);
    const MANUAL_SHELF = "00000000-0000-4000-8000-000000000101";
    const SMART_SHELF = "00000000-0000-4000-8000-000000000102";
    const MANUAL_FOLDER = "00000000-0000-4000-8000-000000000201";
    const MANUAL_DELETED = "00000000-0000-4000-8000-000000000202";
    const SMART_FOLDER = "00000000-0000-4000-8000-000000000203";
    const SMART_DELETED = "00000000-0000-4000-8000-000000000204";

    const storage = new MemoryPortableStateStorage();
    storage.seed({
      envelope: { deviceId: A, counter: 3, state: emptyOrganization() },
      metadata: [
        { hash: HASH, metadata: metadata() },
        { hash: HASH_2, metadata: metadata() },
      ],
      progress: [
        { hash: HASH, versions: [versionFromInitialStamp(stamp(A, 2), progressValue(100), 100)], localRevision: 2 },
        { hash: HASH_2, versions: [versionFromInitialStamp(stamp(A, 2), progressValue(100), 100)], localRevision: 2 },
      ],
    });
    const service = new PortableStateService(storage);

    await service.applyOrganization({
      type: "upsertCustomShelf",
      shelfId: MANUAL_SHELF,
      name: "手选",
      kind: "manual",
      bookHashes: [HASH, HASH_2],
      createdAtMs: 1_000,
    });
    await service.applyOrganization({
      type: "createFolder",
      shelfId: MANUAL_SHELF,
      folderId: MANUAL_FOLDER,
      name: "科幻",
      parentId: null,
    });
    await service.applyOrganization({
      type: "createFolder",
      shelfId: MANUAL_SHELF,
      folderId: MANUAL_DELETED,
      name: "已删",
      parentId: null,
    });
    await service.applyOrganization({
      type: "deleteFolder",
      shelfId: MANUAL_SHELF,
      folderId: MANUAL_DELETED,
    });
    await service.applyOrganization({
      type: "moveBooks",
      shelfId: MANUAL_SHELF,
      contentHashes: [HASH, HASH_2],
      folderId: MANUAL_FOLDER,
    });

    await service.applyOrganization({
      type: "upsertCustomShelf",
      shelfId: SMART_SHELF,
      name: "智能",
      kind: "smart",
      rule: { favoritesOnly: true },
      createdAtMs: 2_000,
    });
    await service.applyOrganization({
      type: "createFolder",
      shelfId: SMART_SHELF,
      folderId: SMART_FOLDER,
      name: "精选",
      parentId: null,
    });
    await service.applyOrganization({
      type: "createFolder",
      shelfId: SMART_SHELF,
      folderId: SMART_DELETED,
      name: "已删智能",
      parentId: null,
    });
    await service.applyOrganization({
      type: "deleteFolder",
      shelfId: SMART_SHELF,
      folderId: SMART_DELETED,
    });
    await service.applyOrganization({
      type: "moveBooks",
      shelfId: SMART_SHELF,
      contentHashes: [HASH, HASH_2],
      folderId: SMART_FOLDER,
    });

    await service.purgeLocalBooks([HASH]);

    const afterPurge = await service.getOrganization();
    expect(afterPurge.shelves?.[MANUAL_SHELF]?.books?.[HASH]).toBeUndefined();
    expect(afterPurge.shelves?.[MANUAL_SHELF]?.books?.[HASH_2]?.value).toBe(true);
    expect(afterPurge.shelves?.[MANUAL_SHELF]?.bookFolders?.[HASH]).toBeUndefined();
    expect(afterPurge.shelves?.[MANUAL_SHELF]?.bookFolders?.[HASH_2]?.value).toBe(MANUAL_FOLDER);
    expect(afterPurge.shelves?.[MANUAL_SHELF]?.folders?.[MANUAL_FOLDER]?.name.value).toBe("科幻");
    expect(afterPurge.shelves?.[MANUAL_SHELF]?.folders?.[MANUAL_DELETED]?.deleted).toBeDefined();

    expect(afterPurge.shelves?.[SMART_SHELF]?.bookFolders?.[HASH]).toBeUndefined();
    expect(afterPurge.shelves?.[SMART_SHELF]?.bookFolders?.[HASH_2]?.value).toBe(SMART_FOLDER);
    expect(afterPurge.shelves?.[SMART_SHELF]?.folders?.[SMART_FOLDER]?.name.value).toBe("精选");
    expect(afterPurge.shelves?.[SMART_SHELF]?.folders?.[SMART_DELETED]?.deleted).toBeDefined();

    // Reimporting the same content hash must NOT revive its old custom-shelf folder assignment.
    await service.mergeValidatedState(stateWithProgress(progressValue(10), stamp(B, 20)));
    const afterReimport = await service.getOrganization();
    expect(effectiveFolderId(organizationForCustomShelf(afterReimport, MANUAL_SHELF), HASH)).toBeNull();
    expect(effectiveFolderId(organizationForCustomShelf(afterReimport, SMART_SHELF), HASH)).toBeNull();
    expect(effectiveFolderId(organizationForCustomShelf(afterReimport, MANUAL_SHELF), HASH_2)).toBe(MANUAL_FOLDER);
    expect(effectiveFolderId(organizationForCustomShelf(afterReimport, SMART_SHELF), HASH_2)).toBe(SMART_FOLDER);
  });

  test("mergeOrganization and mergeValidatedState reject 5,000 + 5,000 -> 5,001 shelf unions without overwriting stored state", async () => {
    const SHELF_ID = "00000000-0000-4000-8000-000000000501";
    const hashAt = (n: number) => n.toString(16).padStart(64, "0");
    const shared = Array.from({ length: MAX_CUSTOM_SHELF_BOOKS - 1 }, (_, i) => hashAt(i + 1));
    const localExtra = hashAt(MAX_CUSTOM_SHELF_BOOKS);
    const remoteExtra = hashAt(MAX_CUSTOM_SHELF_BOOKS + 1);

    const makeBooks = (extra: string, deviceId: string, extraCounter: number) => {
      const books: Record<string, { value: boolean; stamp: { counter: number; deviceId: string } }> = {};
      for (const h of shared) books[h] = { value: true, stamp: stamp(A, 1) };
      books[extra] = { value: true, stamp: stamp(deviceId, extraCounter) };
      return books;
    };

    const localOrg: LibraryOrganization = {
      schemaVersion: 4,
      folders: {},
      books: {},
      shelves: {
        [SHELF_ID]: {
          name: { value: "满载书架", stamp: stamp(A, 1) },
          kind: { value: "manual", stamp: stamp(A, 1) },
          books: makeBooks(localExtra, A, 2),
          createdAtMs: 1_000,
        },
      },
    };
    const remoteOrg: LibraryOrganization = {
      schemaVersion: 4,
      folders: {},
      books: {},
      shelves: {
        [SHELF_ID]: {
          name: { value: "远端重命名", stamp: stamp(B, 99) },
          kind: { value: "manual", stamp: stamp(A, 1) },
          books: makeBooks(remoteExtra, B, 99),
          createdAtMs: 1_000,
        },
      },
    };

    const storage = new MemoryPortableStateStorage();
    storage.seed({
      envelope: { deviceId: A, counter: 3, state: localOrg },
      metadata: [{ hash: HASH, metadata: metadata() }],
      progress: [{ hash: HASH, versions: [versionFromInitialStamp(stamp(A, 2), progressValue(100), 100)], localRevision: 2 }],
    });
    const service = new PortableStateService(storage);

    await expect(service.mergeOrganization(remoteOrg)).rejects.toMatchObject({
      code: "invalid-data",
    });

    // Stored organization and organization counter remain completely untouched and reloadable.
    const afterOrgReject = await service.getOrganization();
    expect(afterOrgReject).toEqual(localOrg);
    const afterOrgCounter = await storage.transaction((tx) => tx.getMeta("organizationCounter"));
    expect(afterOrgCounter).toBeUndefined();

    // Whole-state sync merge (mergeValidatedState) must also reject atomically without mutating books or counters.
    const remoteState: PortableStateV3 = {
      schemaVersion: 12,
      books: {
        [HASH]: {
          metadata: metadata(),
          progress: { versions: [versionFromInitialStamp(stamp(B, 99), progressValue(500, 50), 200)] },
          bookmarks: {},
          notes: {},
        },
      },
      organization: remoteOrg,
    };
    await expect(service.mergeValidatedState(remoteState)).rejects.toMatchObject({
      code: "invalid-data",
    });

    const snap = await service.snapshot();
    expect(snap.organization).toEqual(localOrg);
    expect(snap.books[HASH].progress.versions).toHaveLength(1);
    expect((await service.reserveStamps(1)).counter).toBe(4);
  });
});
