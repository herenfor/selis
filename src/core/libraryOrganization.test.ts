import { describe, expect, it } from "vitest";
import {
  MAX_CUSTOM_SHELF_BOOKS, MAX_STORED_CUSTOM_SHELVES, applyCommand, effectiveFolderDepth, effectiveFolderId, effectiveFolderParent,
  emptyOrganization, maxObservedCounter, mergeIntoEnvelope, mergeOrganization, nextStamp, organizationForCustomShelf,
  validateOrganization, type OrganizationCommand, type OrganizationEnvelope,
} from "./libraryOrganization";
import { shelfFolderPathLabel } from "../ui/shelfFolderTree";

const uuid = (n: number) => `00000000-0000-4000-8000-${String(n).padStart(12, "0")}`;
const shelfId = uuid(20);
const hash = "a".repeat(64);
const otherHash = "b".repeat(64);
const known = new Set([hash, otherHash]);
const apply = (env: OrganizationEnvelope, cmd: OrganizationCommand) => applyCommand(env, cmd, known);
const fresh = (): OrganizationEnvelope => ({ deviceId: uuid(100), counter: 0, state: emptyOrganization() });
const start = (kind: "manual" | "smart" = "manual") => apply(fresh(), { type: "upsertCustomShelf", shelfId, kind, name: "Curated" });
const create = (env: OrganizationEnvelope, id: number, parent: number | null = null, name = `Folder ${id}`) =>
  apply(env, { type: "createFolder", shelfId, folderId: uuid(id), parentId: parent === null ? null : uuid(parent), name });
const view = (env: OrganizationEnvelope) => organizationForCustomShelf(env.state, shelfId);

describe("shelf-scoped organization", () => {
  it.each(["manual", "smart"] as const)("isolates %s edits and projects a dissolved folder through its live parent", kind => {
    let env = start(kind);
    env = apply(env, { type: "createFolder", shelfId: null, folderId: uuid(1), name: "Main" });
    env = apply(env, { type: "moveBooks", contentHashes: [hash], folderId: uuid(1) });
    env = apply(env, { type: "setFavorite", contentHashes: [hash], value: true });
    const { books, folders } = env.state;
    env = create(env, 1); // Same UUID in an independent namespace.
    expect(effectiveFolderId(view(env), hash)).toBeNull();
    env = create(create(env, 2), 3, 2);
    env = apply(env, { type: "renameFolder", shelfId, folderId: uuid(2), name: "  Renamed  " });
    env = apply(env, { type: "moveFolder", shelfId, folderId: uuid(2), parentId: uuid(1) });
    env = apply(env, { type: "moveBooks", shelfId, contentHashes: [hash, otherHash, hash], folderId: uuid(2) });
    const tree = view(env);
    expect(tree.books[hash].favorite).toEqual(books[hash].favorite);
    expect(tree.books[otherHash].folderId).toEqual(tree.books[hash].folderId);
    expect(shelfFolderPathLabel(tree, uuid(2), "Curated")).toBe("Curated › Folder 1 › Renamed");
    expect(shelfFolderPathLabel(tree, null)).toBe("书架");
    expect(effectiveFolderDepth(tree, uuid(3))).toBe(3);
    env = apply(env, { type: "deleteFolder", shelfId, folderId: uuid(2) });
    expect(apply(env, { type: "deleteFolder", shelfId, folderId: uuid(2) })).toBe(env);
    expect(effectiveFolderParent(view(env), uuid(3))).toBe(uuid(1));
    expect(effectiveFolderId(view(env), hash)).toBe(uuid(1));
    expect(env.state.shelves![shelfId].bookFolders![hash].value).toBe(uuid(2));
    env = apply(env, { type: "moveBooks", shelfId, contentHashes: [hash], folderId: null });
    env = apply(env, { type: "upsertCustomShelf", shelfId, kind, name: "Edited" });
    expect(view(env).folders[uuid(2)].deleted).toBeDefined();
    expect(view(env).books[hash].folderId?.value).toBeNull();
    expect(env.state.books).toBe(books);
    expect(env.state.folders).toBe(folders);
    expect(validateOrganization(JSON.parse(JSON.stringify(env.state)))).toEqual(env.state);
  });

  it("enforces five levels, valid names, no cycles, and unique effective sibling names", () => {
    let env = create(start(), 1);
    for (let i = 2; i <= 5; i++) env = create(env, i, i - 1);
    expect(() => create(env, 6, 5)).toThrow(/5/);
    expect(() => apply(env, { type: "moveFolder", shelfId, folderId: uuid(1), parentId: uuid(5) })).toThrow(/环/);
    expect(() => create(env, 6, 1, " ")).toThrow(/名称/);
    expect(() => create(env, 6, 1, " Folder 2 ")).toThrow(/同名/);
    env = create(env, 6, null, "Folder 2"); // Allowed under a different parent.
    expect(() => apply(env, { type: "moveFolder", shelfId, folderId: uuid(6), parentId: uuid(1) })).toThrow(/同名/);
    expect(() => apply(env, { type: "renameFolder", shelfId, folderId: uuid(6), name: "Folder 1" })).toThrow(/同名/);
    env = apply(env, { type: "deleteFolder", shelfId, folderId: uuid(2) });
    expect(() => create(env, 7, 1, "Folder 3")).toThrow(/同名/);
    expect(() => create(env, 2)).toThrow(); // Permanent tombstone reserves the ID.
  });

  it("rejects invalid scopes, cross-shelf targets and invalid/unknown book hashes without a partial write", () => {
    let env = create(start(), 1);
    env = apply(env, { type: "upsertCustomShelf", shelfId: uuid(21), kind: "smart", name: "Other" });
    expect(() => apply(env, { type: "moveBooks", shelfId: uuid(21), contentHashes: [hash], folderId: uuid(1) })).toThrow(/不存在/);
    expect(() => apply(env, { type: "moveBooks", shelfId: uuid(22), contentHashes: [], folderId: null })).toThrow(/书架不存在/);
    expect(() => apply(env, { type: "deleteFolder", shelfId: "", folderId: uuid(1) })).toThrow(/书架 ID/);
    for (const bad of ["bad-hash", "c".repeat(64)]) {
      expect(() => apply(env, { type: "moveBooks", shelfId, contentHashes: [hash, bad], folderId: null })).toThrow();
    }
    expect(env.state.shelves![shelfId].bookFolders).toBeUndefined();
    env = apply(env, { type: "deleteCustomShelf", shelfId });
    expect(() => create(env, 2)).toThrow(/书架已删除/);
    expect(view(env).folders).toEqual({});
  });

  it("merges concurrent shelf folder fields, assignment registers, and permanent tombstones", () => {
    const common = create(create(start(), 1), 2);
    let left = apply(common, { type: "renameFolder", shelfId, folderId: uuid(2), name: "Renamed" });
    let right = apply({ ...common, deviceId: uuid(101) }, { type: "moveFolder", shelfId, folderId: uuid(2), parentId: uuid(1) });
    left = apply(left, { type: "deleteFolder", shelfId, folderId: uuid(2) });
    right = apply(right, { type: "moveBooks", shelfId, contentHashes: [hash], folderId: uuid(2) });
    const merged = mergeOrganization(left.state, right.state);
    expect(merged).toEqual(mergeOrganization(right.state, left.state));
    expect(mergeOrganization(merged, common.state)).toEqual(merged);
    const tree = organizationForCustomShelf(merged, shelfId);
    expect(tree.folders[uuid(2)]).toMatchObject({ name: { value: "Renamed" }, parentId: { value: uuid(1) }, deleted: { counter: left.counter } });
    expect(effectiveFolderId(tree, hash)).toBe(uuid(1));
    const newer = apply({ ...right, state: merged }, { type: "moveBooks", shelfId, contentHashes: [hash], folderId: null });
    expect(mergeOrganization(newer.state, merged)).toEqual(newer.state);
    expect(nextStamp({ ...left, state: newer.state, counter: 0 }).counter).toBe(newer.counter + 1);
    expect(maxObservedCounter(merged)).toBe(right.counter);
  });

  it("upgrades legacy v1/v2/v3 shapes, gates shelf folders to v4, rejects future v5 and unknown keys", () => {
    const current = start().state;
    expect(current.schemaVersion).toBe(4);
    const shelf = current.shelves![shelfId];
    const withFields = (fields: object, schemaVersion: number = 4) => ({
      ...current,
      schemaVersion,
      shelves: { [shelfId]: { ...shelf, ...fields } },
    });

    // Legacy v1, v2, v3 upgrade cleanly to v4.
    expect(validateOrganization({ schemaVersion: 1, folders: {}, books: {} }).schemaVersion).toBe(4);
    expect(validateOrganization({ schemaVersion: 2, folders: {}, books: {} }).schemaVersion).toBe(4);
    expect(validateOrganization({ ...current, schemaVersion: 3 })).toEqual(current);

    // v3 must reject folders/bookFolders on custom shelves (even empty maps).
    expect(() => validateOrganization(withFields({ folders: {} }, 3))).toThrow();
    expect(() => validateOrganization(withFields({ bookFolders: {} }, 3))).toThrow();

    // v4 allows empty or populated folders/bookFolders and rejects malformed inputs.
    expect(validateOrganization(withFields({ folders: {}, bookFolders: {} }, 4))).toEqual(current);
    for (const fields of [
      { folders: null }, { folders: [] }, { folders: { bad: {} } }, { folders: { [uuid(1)]: { name: shelf.name, parentId: null } } },
      { bookFolders: null }, { bookFolders: [] }, { bookFolders: { bad: { value: null, stamp: shelf.name.stamp } } },
      { bookFolders: { [hash]: null } }, { bookFolders: { [hash]: { stamp: shelf.name.stamp } } },
      { bookFolders: { [hash]: { value: "not-a-uuid", stamp: shelf.name.stamp } } },
      { bookFolders: { [hash]: { value: null, stamp: { ...shelf.name.stamp, counter: 0 } } } },
    ]) expect(() => validateOrganization(withFields(fields, 4))).toThrow();

    // Future version > 4 is rejected.
    expect(() => validateOrganization({ ...current, schemaVersion: 5 })).toThrow();

    // Unknown-key rejection parity with Rust wire.rs across organization, folders, books, shelves, registers, and stamps.
    expect(() => validateOrganization({ ...current, extraKey: 1 })).toThrow(/未知字段/);
    expect(() => validateOrganization(withFields({ extraShelfKey: true }, 4))).toThrow(/未知字段/);
    expect(() => validateOrganization({
      schemaVersion: 4,
      folders: { [uuid(1)]: { name: shelf.name, unknownFolderKey: 1 } },
      books: {},
    })).toThrow(/未知字段/);
    expect(() => validateOrganization({
      schemaVersion: 4,
      folders: {},
      books: { [hash]: { favorite: { value: true, stamp: shelf.name.stamp }, unknownBookKey: 1 } },
    })).toThrow(/未知字段/);
    expect(() => validateOrganization({
      schemaVersion: 4,
      folders: {},
      books: { [hash]: { favorite: { value: true, stamp: shelf.name.stamp, extraRegKey: 1 } } },
    })).toThrow(/未知字段/);
    expect(() => validateOrganization({
      schemaVersion: 4,
      folders: {},
      books: { [hash]: { favorite: { value: true, stamp: { ...shelf.name.stamp, extraStampKey: 1 } } } },
    })).toThrow(/未知字段/);
  });

  it("enforces the 5,000 stored membership register limit atomically in setCustomShelfBooks and upsertCustomShelf", () => {
    const hashAt = (n: number) => n.toString(16).padStart(64, "0");
    const initialHashes = Array.from({ length: MAX_CUSTOM_SHELF_BOOKS }, (_, i) => hashAt(i + 1));
    const removedHash = initialHashes[MAX_CUSTOM_SHELF_BOOKS - 1];
    const overflowHash = hashAt(MAX_CUSTOM_SHELF_BOOKS + 1);
    const allKnown = new Set([...initialHashes, overflowHash]);

    let env = applyCommand(
      fresh(),
      { type: "upsertCustomShelf", shelfId, kind: "manual", name: "Cap", bookHashes: initialHashes },
      allKnown,
    );
    // Flip one existing membership register to false: CRDT history retains all 5,000 stored keys.
    env = applyCommand(
      env,
      { type: "setCustomShelfBooks", shelfId, contentHashes: [removedHash], member: false },
      allKnown,
    );
    expect(Object.keys(env.state.shelves![shelfId].books!)).toHaveLength(MAX_CUSTOM_SHELF_BOOKS);
    expect(validateOrganization(JSON.parse(JSON.stringify(env.state)))).toEqual(env.state);

    // Pushing past 5,000 stored registers via setCustomShelfBooks (even batched with an existing key) rejects atomically.
    const snapshotBefore = JSON.stringify(env);
    expect(() => applyCommand(
      env,
      { type: "setCustomShelfBooks", shelfId, contentHashes: [removedHash, overflowHash], member: true },
      allKnown,
    )).toThrow(/5000/);
    expect(JSON.stringify(env)).toBe(snapshotBefore);
    expect(env.state.shelves![shelfId].books![removedHash].value).toBe(false);
    expect(env.state.shelves![shelfId].books![overflowHash]).toBeUndefined();

    // Pushing past 5,000 stored registers via upsertCustomShelf (even replacing live books) rejects atomically.
    expect(() => applyCommand(
      env,
      { type: "upsertCustomShelf", shelfId, kind: "manual", name: "Cap", bookHashes: [overflowHash] },
      allKnown,
    )).toThrow(/5000/);
    expect(JSON.stringify(env)).toBe(snapshotBefore);

    // Creating a new shelf with > 5,000 distinct known books also rejects atomically rather than truncating.
    expect(() => applyCommand(
      fresh(),
      { type: "upsertCustomShelf", shelfId, kind: "manual", name: "TooMany", bookHashes: [...initialHashes, overflowHash] },
      allKnown,
    )).toThrow(/5000/);

    // Operations at the 5,000 cap that reuse existing stored keys or only edit metadata still succeed and validate.
    const reenabled = applyCommand(
      env,
      { type: "setCustomShelfBooks", shelfId, contentHashes: [removedHash], member: true },
      allKnown,
    );
    expect(reenabled.state.shelves![shelfId].books![removedHash].value).toBe(true);
    const renamed = applyCommand(
      reenabled,
      { type: "upsertCustomShelf", shelfId, kind: "manual", name: "Renamed" },
      allKnown,
    );
    expect(renamed.state.shelves![shelfId].name.value).toBe("Renamed");
    expect(Object.keys(renamed.state.shelves![shelfId].books!)).toHaveLength(MAX_CUSTOM_SHELF_BOOKS);
    expect(validateOrganization(JSON.parse(JSON.stringify(renamed.state)))).toEqual(renamed.state);
  });

  it("rejects merging two valid 5,000-register replicas whose union reaches 5,001 without corrupting inputs", () => {
    const hashAt = (n: number) => n.toString(16).padStart(64, "0");
    const sharedHashes = Array.from({ length: MAX_CUSTOM_SHELF_BOOKS - 1 }, (_, i) => hashAt(i + 1));
    const hashA = hashAt(MAX_CUSTOM_SHELF_BOOKS);
    const hashB = hashAt(MAX_CUSTOM_SHELF_BOOKS + 1);
    const allKnown = new Set([...sharedHashes, hashA, hashB]);

    let base = applyCommand(
      fresh(),
      { type: "upsertCustomShelf", shelfId, kind: "manual", name: "Shared", bookHashes: sharedHashes },
      allKnown,
    );
    // Include a false membership register in the shared 4,999 set to prove stored registers (not only live ones) are enforced.
    base = applyCommand(
      base,
      { type: "setCustomShelfBooks", shelfId, contentHashes: [sharedHashes[0]], member: false },
      allKnown,
    );

    const replicaA = applyCommand(
      base,
      { type: "setCustomShelfBooks", shelfId, contentHashes: [hashA], member: true },
      allKnown,
    );
    const replicaB = applyCommand(
      { ...base, deviceId: uuid(101) },
      { type: "setCustomShelfBooks", shelfId, contentHashes: [hashB], member: true },
      allKnown,
    );

    expect(Object.keys(replicaA.state.shelves![shelfId].books!)).toHaveLength(MAX_CUSTOM_SHELF_BOOKS);
    expect(Object.keys(replicaB.state.shelves![shelfId].books!)).toHaveLength(MAX_CUSTOM_SHELF_BOOKS);
    expect(validateOrganization(JSON.parse(JSON.stringify(replicaA.state)))).toEqual(replicaA.state);
    expect(validateOrganization(JSON.parse(JSON.stringify(replicaB.state)))).toEqual(replicaB.state);

    const beforeA = JSON.stringify(replicaA);
    const beforeB = JSON.stringify(replicaB);
    expect(() => mergeOrganization(replicaA.state, replicaB.state)).toThrow(/5000/);
    expect(() => mergeOrganization(replicaB.state, replicaA.state)).toThrow(/5000/);
    expect(() => mergeIntoEnvelope(replicaA, replicaB.state)).toThrow(/5000/);
    expect(JSON.stringify(replicaA)).toBe(beforeA);
    expect(JSON.stringify(replicaB)).toBe(beforeB);

    // Merging two 5,000-register replicas with the same 5,000 keys still succeeds and validates cleanly.
    const replicaBSameKey = applyCommand(
      { ...base, deviceId: uuid(101) },
      { type: "setCustomShelfBooks", shelfId, contentHashes: [hashA], member: false },
      allKnown,
    );
    const mergedAtCap = mergeOrganization(replicaA.state, replicaBSameKey.state);
    expect(Object.keys(mergedAtCap.shelves![shelfId].books!)).toHaveLength(MAX_CUSTOM_SHELF_BOOKS);
    expect(validateOrganization(JSON.parse(JSON.stringify(mergedAtCap)))).toEqual(mergedAtCap);
  });

  it("rejects creating a new shelf when 512 stored tombstoned shelves already exist", () => {
    const tombstonedShelves = Object.fromEntries(
      Array.from({ length: MAX_STORED_CUSTOM_SHELVES }, (_, i) => [
        uuid(1000 + i),
        {
          name: { value: `Old ${i}`, stamp: { counter: 1, deviceId: uuid(100) } },
          kind: { value: "manual" as const, stamp: { counter: 1, deviceId: uuid(100) } },
          createdAtMs: 1_700_000_000_000 + i,
          deleted: { counter: 2, deviceId: uuid(100) },
        },
      ]),
    );
    const env: OrganizationEnvelope = {
      deviceId: uuid(100),
      counter: 2,
      state: { ...emptyOrganization(), shelves: tombstonedShelves },
    };
    expect(validateOrganization(JSON.parse(JSON.stringify(env.state)))).toEqual(env.state);
    expect(() => applyCommand(
      env,
      { type: "upsertCustomShelf", shelfId: uuid(9999), kind: "manual", name: "Overflow" },
      known,
    )).toThrow(/512/);
  });
});
