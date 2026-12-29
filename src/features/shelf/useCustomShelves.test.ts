import { createElement, useRef } from "react";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { getRuntimeCapabilities } from "../../platform/runtimeCapabilities";
import { createReactDomHarness } from "../../test/reactDomHarness";
import {
  applyCommand,
  effectiveFolderId,
  effectiveFolderParent,
  emptyOrganization,
  organizationForCustomShelf,
  validCanonicalUuid,
  type LibraryOrganization,
  type OrganizationCommand,
  type OrganizationEnvelope,
} from "../../ui/libraryOrganization";
import type { ShelfEntry } from "../../ui/shelf/types";
import { useShelfOrganizationActions, useShelfOrganizationState } from "../../ui/useShelfLibrary";
import {
  canonicalizeCustomShelfId,
  hasLegacyCustomShelvesToMigrate,
  hasPendingCustomShelfBackupRestore,
  loadCustomShelves,
  markLegacyCustomShelvesMigrated,
  normalizeCustomShelves,
  projectCustomShelvesFromOrganization,
  saveCustomShelves,
  type CustomShelf,
} from "./customShelves";
import { useCustomShelves, type UseCustomShelvesOptions } from "./useCustomShelves";

const DEVICE_A = "00000000-0000-4000-8000-00000000000a";
const HASH_1 = "1".repeat(64);
const HASH_2 = "2".repeat(64);
const HASH_STALE = "3".repeat(64);

function makeEntry(id: string, contentHash: string): ShelfEntry {
  return {
    id,
    title: `Book ${id}`,
    creator: "Author",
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
    contentHash,
    isNew: false,
  };
}

const entries = [makeEntry("b1", HASH_1), makeEntry("b2", HASH_2)];
const knownHashes = new Set([HASH_1, HASH_2]);

function mountHook(
  dom: ReturnType<typeof createReactDomHarness>,
  initial: UseCustomShelvesOptions,
) {
  let latest!: ReturnType<typeof useCustomShelves>;
  function Harness(props: UseCustomShelvesOptions) {
    latest = useCustomShelves(props);
    return null;
  }
  const render = (props: UseCustomShelvesOptions) => dom.render(createElement(Harness, props));
  return {
    render,
    current: () => latest,
    ready: render(initial),
  };
}

describe("useCustomShelves (LibraryOrganization v3 sync & migration)", () => {
  beforeEach(() => {
    const values = new Map<string, string>();
    vi.stubGlobal("localStorage", {
      getItem: (key: string) => values.get(key) ?? null,
      setItem: (key: string, value: string) => { values.set(key, value); },
      removeItem: (key: string) => { values.delete(key); },
    });
  });

  afterEach(() => {
    vi.unstubAllGlobals();
  });

  it("retains the fallback tree and explicit root assignment through a metadata-only edit", async () => {
    const stamp = { counter: 1, deviceId: DEVICE_A };
    const fields = {
      folders: { [DEVICE_A]: { name: { value: "Nested", stamp } } },
      bookFolders: { [HASH_1]: { value: null, stamp } },
    };
    const shelf: CustomShelf = { id: DEVICE_A, name: "Shelf", kind: "manual", createdAtMs: 1 };
    saveCustomShelves([{ ...shelf, ...fields }]);
    const dom = createReactDomHarness();
    try {
      const host = mountHook(dom, { entries, organization: emptyOrganization(), isPrivateSpace: false });
      await host.ready;
      await dom.run(() => host.current().enterCustomShelf(shelf.id));
      await dom.run(() => host.current().saveCustomShelf({ ...shelf, name: "Renamed" }));
      expect(host.current().activeCustomShelf).toMatchObject({ ...fields, name: "Renamed" });
      expect(loadCustomShelves()[0]).toEqual(host.current().activeCustomShelf);
    } finally {
      await dom.dispose();
    }
  });

  it("migrates legacy localStorage shelves once after migrationReady and strips deleted books", async () => {
    const legacyManual: CustomShelf = {
      id: "legacy-non-uuid-id",
      name: "旧手选书架",
      kind: "manual",
      bookHashes: [HASH_1, HASH_STALE],
      createdAtMs: 1_000,
    };
    const legacySmart: CustomShelf = {
      id: "11111111-1111-4111-8111-111111111111",
      name: "旧智能书架",
      kind: "smart",
      rule: { statuses: ["reading"], tags: ["科幻"] },
      createdAtMs: 2_000,
    };
    saveCustomShelves([legacyManual, legacySmart]);
    expect(hasLegacyCustomShelvesToMigrate()).toBe(true);

    let env: OrganizationEnvelope = { deviceId: DEVICE_A, counter: 0, state: emptyOrganization() };
    const commands: OrganizationCommand[] = [];
    const onApplyOrganization = vi.fn(async (cmd: OrganizationCommand) => {
      commands.push(cmd);
      env = applyCommand(env, cmd, knownHashes);
    });

    const dom = createReactDomHarness();
    try {
      const host = mountHook(dom, {
        entries: [],
        organization: env.state,
        migrationReady: false,
        isPrivateSpace: false,
        onApplyOrganization,
      });
      await host.ready;
      // Must not migrate before library entries & organization are ready.
      expect(onApplyOrganization).not.toHaveBeenCalled();

      await host.render({
        entries,
        organization: env.state,
        migrationReady: true,
        isPrivateSpace: false,
        onApplyOrganization,
      });
      await new Promise((r) => setTimeout(r, 10));

      expect(commands).toHaveLength(2);
      expect(commands[0].type).toBe("upsertCustomShelf");
      if (commands[0].type === "upsertCustomShelf") {
        expect(validCanonicalUuid(commands[0].shelfId)).toBe(true);
        expect(commands[0].name).toBe("旧手选书架");
        expect(commands[0].bookHashes).toEqual([HASH_1]);
      }
      expect(commands[1].type).toBe("upsertCustomShelf");
      if (commands[1].type === "upsertCustomShelf") {
        expect(commands[1].shelfId).toBe("11111111-1111-4111-8111-111111111111");
        expect(commands[1].kind).toBe("smart");
      }
      // Legacy storage cleared and marked migrated so deleted shelves never resurrect.
      expect(hasLegacyCustomShelvesToMigrate()).toBe(false);
      expect(loadCustomShelves()).toEqual([]);

      await host.render({
        entries,
        organization: env.state,
        migrationReady: true,
        isPrivateSpace: false,
        onApplyOrganization,
      });
      expect(host.current().customShelves).toHaveLength(2);
      expect(host.current().customShelves[0].bookHashes).toEqual([HASH_1]);
    } finally {
      await dom.dispose();
    }
  });

  it("serializes CRUD commands through onApplyOrganization and respects permanent delete tombstones", async () => {
    let env: OrganizationEnvelope = { deviceId: DEVICE_A, counter: 0, state: emptyOrganization() };
    const order: string[] = [];
    const onApplyOrganization = vi.fn(async (cmd: OrganizationCommand) => {
      order.push(`start:${cmd.type}`);
      await new Promise((r) => setTimeout(r, 5));
      env = applyCommand(env, cmd, knownHashes);
      order.push(`end:${cmd.type}`);
    });

    const dom = createReactDomHarness();
    try {
      const shelfId = "22222222-2222-4222-8222-222222222222";
      const host = mountHook(dom, {
        entries,
        organization: env.state,
        migrationReady: true,
        isPrivateSpace: false,
        onApplyOrganization,
      });
      await host.ready;

      await dom.run(() => {
        host.current().saveCustomShelf({
          id: shelfId,
          name: "轻小说",
          kind: "manual",
          bookHashes: [HASH_1],
          createdAtMs: 5_000,
        });
        host.current().addBooksToCustomShelves([shelfId], [HASH_2]);
      });
      await new Promise((r) => setTimeout(r, 30));

      // Commands ran strictly in sequence without interleaving.
      expect(order).toEqual([
        "start:upsertCustomShelf",
        "end:upsertCustomShelf",
        "start:setCustomShelfBooks",
        "end:setCustomShelfBooks",
      ]);

      await host.render({
        entries,
        organization: env.state,
        migrationReady: true,
        isPrivateSpace: false,
        onApplyOrganization,
      });
      expect(host.current().customShelves[0].bookHashes).toEqual([HASH_1, HASH_2]);

      await dom.run(() => {
        host.current().removeBooksFromActiveCustomShelf(shelfId, [HASH_1]);
        host.current().removeCustomShelf(shelfId);
      });
      await new Promise((r) => setTimeout(r, 30));

      await host.render({
        entries,
        organization: env.state,
        migrationReady: true,
        isPrivateSpace: false,
        onApplyOrganization,
      });
      expect(host.current().customShelves).toEqual([]);

      // Restoring a legacy settings backup must NOT resurrect a tombstoned UUID.
      await dom.run(() => {
        host.current().importRestoredCustomShelves([
          { id: shelfId, name: "已删书架", kind: "manual", bookHashes: [HASH_1], createdAtMs: 5_000 },
        ]);
      });
      await new Promise((r) => setTimeout(r, 20));
      const org: LibraryOrganization = env.state;
      expect(org.shelves?.[shelfId]?.deleted).toBeDefined();
    } finally {
      await dom.dispose();
    }
  });

  it("restores custom-shelf nested folders and book placements through Settings-Backup export -> restore and legacy migration", async () => {
    const manualShelfId = "33333333-3333-4333-8333-333333333331";
    const smartShelfId = "33333333-3333-4333-8333-333333333332";
    const deletedShelfId = "33333333-3333-4333-8333-333333333333";
    const rootFolderId = "44444444-4444-4444-8444-444444444441";
    const nestedFolderId = "44444444-4444-4444-8444-444444444442";
    const smartFolderId = "44444444-4444-4444-8444-444444444443";

    // 1. Build a source organization with nested custom-shelf folders & placements on both manual and smart shelves.
    let sourceEnv: OrganizationEnvelope = { deviceId: DEVICE_A, counter: 0, state: emptyOrganization() };
    const sourceKnown = new Set([HASH_1, HASH_2, HASH_STALE]);
    for (const cmd of [
      { type: "upsertCustomShelf", shelfId: manualShelfId, name: "手选专题", kind: "manual", bookHashes: [HASH_1, HASH_2, HASH_STALE], createdAtMs: 1_000 },
      { type: "createFolder", shelfId: manualShelfId, folderId: rootFolderId, name: "科幻", parentId: null },
      { type: "createFolder", shelfId: manualShelfId, folderId: nestedFolderId, name: "硬科幻", parentId: rootFolderId },
      { type: "moveBooks", shelfId: manualShelfId, contentHashes: [HASH_1], folderId: nestedFolderId },
      { type: "moveBooks", shelfId: manualShelfId, contentHashes: [HASH_2, HASH_STALE], folderId: rootFolderId },
      { type: "upsertCustomShelf", shelfId: smartShelfId, name: "在读智能", kind: "smart", rule: { statuses: ["reading"] }, createdAtMs: 2_000 },
      { type: "createFolder", shelfId: smartShelfId, folderId: smartFolderId, name: "精选", parentId: null },
      { type: "moveBooks", shelfId: smartShelfId, contentHashes: [HASH_1], folderId: smartFolderId },
    ] satisfies OrganizationCommand[]) {
      sourceEnv = applyCommand(sourceEnv, cmd, sourceKnown);
    }

    // Export to Settings-Backup JSON and parse back via normalizeCustomShelves.
    const backupJson = JSON.stringify([
      ...projectCustomShelvesFromOrganization(sourceEnv.state),
      {
        id: deletedShelfId,
        name: "已删书架",
        kind: "manual",
        bookHashes: [HASH_1],
        folders: { [rootFolderId]: { name: { value: "不应复活", stamp: { counter: 1, deviceId: DEVICE_A } } } },
        createdAtMs: 3_000,
      },
    ]);
    const restoredPayload = normalizeCustomShelves(backupJson);

    // 2. Restore into a fresh target organization where deletedShelfId is tombstoned and HASH_STALE is unknown.
    let targetEnv: OrganizationEnvelope = { deviceId: DEVICE_A, counter: 0, state: emptyOrganization() };
    targetEnv = applyCommand(
      targetEnv,
      { type: "upsertCustomShelf", shelfId: deletedShelfId, name: "已删", kind: "manual", bookHashes: [], createdAtMs: 10 },
      knownHashes,
    );
    targetEnv = applyCommand(
      targetEnv,
      { type: "deleteCustomShelf", shelfId: deletedShelfId },
      knownHashes,
    );

    const onApplyOrganization = vi.fn(async (cmd: OrganizationCommand) => {
      targetEnv = applyCommand(targetEnv, cmd, knownHashes);
    });

    const dom = createReactDomHarness();
    try {
      const host = mountHook(dom, {
        entries,
        organization: targetEnv.state,
        migrationReady: true,
        isPrivateSpace: false,
        onApplyOrganization,
      });
      await host.ready;

      await dom.run(() => {
        host.current().importRestoredCustomShelves(restoredPayload);
      });
      await new Promise((r) => setTimeout(r, 30));

      const manualView = organizationForCustomShelf(targetEnv.state, manualShelfId);
      expect(manualView.folders[rootFolderId]?.name.value).toBe("科幻");
      expect(manualView.folders[nestedFolderId]?.name.value).toBe("硬科幻");
      expect(effectiveFolderParent(manualView, nestedFolderId)).toBe(rootFolderId);
      expect(effectiveFolderId(manualView, HASH_1)).toBe(nestedFolderId);
      expect(effectiveFolderId(manualView, HASH_2)).toBe(rootFolderId);
      // Unknown hash from backup must be filtered out without failing restore.
      expect(targetEnv.state.shelves?.[manualShelfId]?.bookFolders?.[HASH_STALE]).toBeUndefined();

      const smartView = organizationForCustomShelf(targetEnv.state, smartShelfId);
      expect(smartView.folders[smartFolderId]?.name.value).toBe("精选");
      expect(effectiveFolderId(smartView, HASH_1)).toBe(smartFolderId);

      // Tombstoned shelf stays deleted and receives no restored folders.
      expect(targetEnv.state.shelves?.[deletedShelfId]?.deleted).toBeDefined();
      expect(targetEnv.state.shelves?.[deletedShelfId]?.folders).toBeUndefined();
    } finally {
      await dom.dispose();
    }
  });

  it("preserves custom-shelf nested folders and book placements during legacy localStorage migration", async () => {
    const manualShelfId = "33333333-3333-4333-8333-333333333341";
    const smartShelfId = "33333333-3333-4333-8333-333333333342";
    const rootFolderId = "44444444-4444-4444-8444-444444444451";
    const nestedFolderId = "44444444-4444-4444-8444-444444444452";
    const smartFolderId = "44444444-4444-4444-8444-444444444453";

    let sourceEnv: OrganizationEnvelope = { deviceId: DEVICE_A, counter: 0, state: emptyOrganization() };
    const sourceKnown = new Set([HASH_1, HASH_2, HASH_STALE]);
    for (const cmd of [
      { type: "upsertCustomShelf", shelfId: manualShelfId, name: "手选专题", kind: "manual", bookHashes: [HASH_1, HASH_2, HASH_STALE], createdAtMs: 1_000 },
      { type: "createFolder", shelfId: manualShelfId, folderId: rootFolderId, name: "科幻", parentId: null },
      { type: "createFolder", shelfId: manualShelfId, folderId: nestedFolderId, name: "硬科幻", parentId: rootFolderId },
      { type: "moveBooks", shelfId: manualShelfId, contentHashes: [HASH_1], folderId: nestedFolderId },
      { type: "moveBooks", shelfId: manualShelfId, contentHashes: [HASH_2, HASH_STALE], folderId: rootFolderId },
      { type: "upsertCustomShelf", shelfId: smartShelfId, name: "在读智能", kind: "smart", rule: { statuses: ["reading"] }, createdAtMs: 2_000 },
      { type: "createFolder", shelfId: smartShelfId, folderId: smartFolderId, name: "精选", parentId: null },
      { type: "moveBooks", shelfId: smartShelfId, contentHashes: [HASH_1], folderId: smartFolderId },
    ] satisfies OrganizationCommand[]) {
      sourceEnv = applyCommand(sourceEnv, cmd, sourceKnown);
    }

    saveCustomShelves(projectCustomShelvesFromOrganization(sourceEnv.state));
    let migratedEnv: OrganizationEnvelope = { deviceId: DEVICE_A, counter: 0, state: emptyOrganization() };
    const onMigrate = vi.fn(async (cmd: OrganizationCommand) => {
      migratedEnv = applyCommand(migratedEnv, cmd, knownHashes);
    });
    const dom = createReactDomHarness();
    try {
      const host = mountHook(dom, {
        entries,
        organization: migratedEnv.state,
        migrationReady: true,
        isPrivateSpace: false,
        onApplyOrganization: onMigrate,
      });
      await host.ready;
      await new Promise((r) => setTimeout(r, 30));
      const manualView = organizationForCustomShelf(migratedEnv.state, manualShelfId);
      expect(effectiveFolderParent(manualView, nestedFolderId)).toBe(rootFolderId);
      expect(effectiveFolderId(manualView, HASH_1)).toBe(nestedFolderId);
      expect(effectiveFolderId(manualView, HASH_2)).toBe(rootFolderId);
      expect(migratedEnv.state.shelves?.[manualShelfId]?.bookFolders?.[HASH_STALE]).toBeUndefined();
      const smartView = organizationForCustomShelf(migratedEnv.state, smartShelfId);
      expect(effectiveFolderId(smartView, HASH_1)).toBe(smartFolderId);
    } finally {
      await dom.dispose();
    }
  });

  it("retains legacy payload on interrupted or busy restoration and resumes missing folders on retry while respecting tombstones", async () => {
    const manualShelfId = "33333333-3333-4333-8333-333333333361";
    const smartShelfId = "33333333-3333-4333-8333-333333333362";
    const deletedShelfId = "33333333-3333-4333-8333-333333333363";
    const rootFolderId = "44444444-4444-4444-8444-444444444461";
    const nestedFolderId = "44444444-4444-4444-8444-444444444462";
    const tombstonedFolderId = "44444444-4444-4444-8444-444444444463";
    const smartFolderId = "44444444-4444-4444-8444-444444444464";
    const stamp = { counter: 1, deviceId: DEVICE_A };

    const backupShelves: CustomShelf[] = [
      {
        id: manualShelfId,
        name: "手选专题",
        kind: "manual",
        bookHashes: [HASH_1, HASH_2],
        createdAtMs: 1_000,
        folders: {
          [rootFolderId]: { name: { value: "科幻", stamp }, parentId: { value: null, stamp } },
          [nestedFolderId]: { name: { value: "硬科幻", stamp }, parentId: { value: rootFolderId, stamp } },
          [tombstonedFolderId]: { name: { value: "已删子夹", stamp }, parentId: { value: rootFolderId, stamp } },
        },
        bookFolders: {
          [HASH_1]: { value: nestedFolderId, stamp },
          [HASH_2]: { value: tombstonedFolderId, stamp },
        },
      },
      {
        id: smartShelfId,
        name: "在读智能",
        kind: "smart",
        rule: { statuses: ["reading"] },
        createdAtMs: 2_000,
        folders: {
          [smartFolderId]: { name: { value: "精选", stamp }, parentId: { value: null, stamp } },
        },
        bookFolders: {
          [HASH_1]: { value: smartFolderId, stamp },
        },
      },
      {
        id: deletedShelfId,
        name: "已删书架",
        kind: "manual",
        bookHashes: [HASH_1],
        createdAtMs: 3_000,
      },
    ];

    // Simulate an install that previously completed migration before importing a settings backup.
    markLegacyCustomShelvesMigrated();
    expect(hasLegacyCustomShelvesToMigrate()).toBe(false);

    let env: OrganizationEnvelope = { deviceId: DEVICE_A, counter: 0, state: emptyOrganization() };
    env = applyCommand(
      env,
      { type: "upsertCustomShelf", shelfId: deletedShelfId, name: "已删书架", kind: "manual", bookHashes: [], createdAtMs: 1 },
      knownHashes,
    );
    env = applyCommand(env, { type: "deleteCustomShelf", shelfId: deletedShelfId }, knownHashes);

    // Attempt 1: shelf upsert succeeds, then folder creation hits a busy rejection (returns false).
    const busyApply = vi.fn(async (cmd: OrganizationCommand): Promise<boolean | void> => {
      if (cmd.type === "createFolder") return false;
      env = applyCommand(env, cmd, knownHashes);
      return true;
    });

    const dom = createReactDomHarness();
    try {
      let latest!: ReturnType<typeof useCustomShelves>;
      function Harness(props: UseCustomShelvesOptions) {
        latest = useCustomShelves(props);
        return null;
      }
      await dom.render(createElement(Harness, {
        key: "attempt-1",
        entries,
        organization: env.state,
        migrationReady: true,
        isPrivateSpace: false,
        onApplyOrganization: busyApply,
      }));

      await dom.run(async () => {
        await expect(latest.importRestoredCustomShelves(backupShelves)).rejects.toMatchObject({ code: "busy" });
      });

      // Manual shelf now exists live with zero folders; legacy payload MUST be retained for retry.
      expect(env.state.shelves?.[manualShelfId]).toBeDefined();
      expect(env.state.shelves?.[manualShelfId]?.folders).toBeUndefined();
      expect(hasLegacyCustomShelvesToMigrate()).toBe(true);
      expect(loadCustomShelves().map((s) => s.id)).toEqual([manualShelfId, smartShelfId, deletedShelfId]);

      // Add a live folder tombstone on the existing manual shelf before retry to prove tombstones stay respected.
      env = applyCommand(
        env,
        { type: "createFolder", shelfId: manualShelfId, folderId: tombstonedFolderId, name: "已删子夹", parentId: null },
        knownHashes,
      );
      env = applyCommand(
        env,
        { type: "deleteFolder", shelfId: manualShelfId, folderId: tombstonedFolderId },
        knownHashes,
      );

      // Attempt 2: remount (next shelf load) resumes migration, restores missing folders on the existing live shelf,
      // creates the remaining smart shelf + folders, preserves tombstones, and only then clears legacy storage.
      const resumeApply = vi.fn(async (cmd: OrganizationCommand) => {
        env = applyCommand(env, cmd, knownHashes);
      });
      await dom.render(createElement(Harness, {
        key: "attempt-2",
        entries,
        organization: env.state,
        migrationReady: true,
        isPrivateSpace: false,
        onApplyOrganization: resumeApply,
      }));
      await dom.run(() => new Promise<void>((r) => setTimeout(r, 30)));

      const manualView = organizationForCustomShelf(env.state, manualShelfId);
      expect(manualView.folders[rootFolderId]?.name.value).toBe("科幻");
      expect(manualView.folders[nestedFolderId]?.name.value).toBe("硬科幻");
      expect(effectiveFolderParent(manualView, nestedFolderId)).toBe(rootFolderId);
      expect(effectiveFolderId(manualView, HASH_1)).toBe(nestedFolderId);
      // Tombstoned folder stays deleted and HASH_2 lifts to its live ancestor rootFolderId.
      expect(manualView.folders[tombstonedFolderId]?.deleted).toBeDefined();
      expect(effectiveFolderId(manualView, HASH_2)).toBe(rootFolderId);

      const smartView = organizationForCustomShelf(env.state, smartShelfId);
      expect(smartView.folders[smartFolderId]?.name.value).toBe("精选");
      expect(effectiveFolderId(smartView, HASH_1)).toBe(smartFolderId);

      expect(env.state.shelves?.[deletedShelfId]?.deleted).toBeDefined();
      expect(hasLegacyCustomShelvesToMigrate()).toBe(false);
      expect(loadCustomShelves()).toEqual([]);
    } finally {
      await dom.dispose();
    }
  });

  it("rejects busy organization commands in handleApplyOrganization instead of silently succeeding", async () => {
    const dom = createReactDomHarness();
    const shelfBusyRef = { current: true };
    const setShelfEntries = vi.fn();
    const setShelfNotice = vi.fn();
    let actions!: ReturnType<typeof useShelfOrganizationActions>;
    let orgState!: ReturnType<typeof useShelfOrganizationState>;

    function Harness() {
      orgState = useShelfOrganizationState();
      const entriesRef = useRef([...entries]);
      actions = useShelfOrganizationActions({
        runtime: getRuntimeCapabilities(),
        shelfEntriesRef: entriesRef,
        shelfBusyRef,
        organizationState: orgState,
        setShelfEntries,
        setShelfNotice,
      });
      return null;
    }

    try {
      await dom.render(createElement(Harness));
      await expect(
        actions.handleApplyOrganization({ type: "setFavorite", contentHashes: [HASH_1], value: true }),
      ).rejects.toMatchObject({ code: "busy" });

      shelfBusyRef.current = false;
      orgState.organizationBusyRef.current = true;
      await expect(
        actions.handleApplyOrganization({ type: "setFavorite", contentHashes: [HASH_1], value: true }),
      ).rejects.toMatchObject({ code: "busy" });
    } finally {
      await dom.dispose();
    }
  });

  it("replays upsertCustomShelf for an existing manual shelf with modified membership on remount after busy-failed backup restore", async () => {
    const existingShelfId = "33333333-3333-4333-8333-333333333371";
    const folderId = "44444444-4444-4444-8444-444444444471";
    const stamp = { counter: 1, deviceId: DEVICE_A };

    // Existing live manual shelf currently contains only HASH_1 under an older name.
    let env: OrganizationEnvelope = { deviceId: DEVICE_A, counter: 0, state: emptyOrganization() };
    env = applyCommand(
      env,
      { type: "upsertCustomShelf", shelfId: existingShelfId, name: "当前书架", kind: "manual", bookHashes: [HASH_1], createdAtMs: 1_000 },
      knownHashes,
    );
    markLegacyCustomShelvesMigrated();

    // Settings Backup restores the SAME shelf UUID with modified membership ([HASH_2]), updated name, and a folder placement.
    const backupShelves: CustomShelf[] = [
      {
        id: existingShelfId,
        name: "备份书架",
        kind: "manual",
        bookHashes: [HASH_2],
        createdAtMs: 1_000,
        folders: {
          [folderId]: { name: { value: "精选", stamp }, parentId: { value: null, stamp } },
        },
        bookFolders: {
          [HASH_2]: { value: folderId, stamp },
        },
      },
    ];

    // Attempt 1: upsertCustomShelf itself fails with busy before applying the restored membership.
    const busyUpsertApply = vi.fn(async (cmd: OrganizationCommand): Promise<boolean | void> => {
      if (cmd.type === "upsertCustomShelf") return false;
      env = applyCommand(env, cmd, knownHashes);
      return true;
    });

    const dom = createReactDomHarness();
    try {
      let latest!: ReturnType<typeof useCustomShelves>;
      function Harness(props: UseCustomShelvesOptions) {
        latest = useCustomShelves(props);
        return null;
      }
      await dom.render(createElement(Harness, {
        key: "backup-busy-1",
        entries,
        organization: env.state,
        migrationReady: true,
        isPrivateSpace: false,
        onApplyOrganization: busyUpsertApply,
      }));

      await dom.run(async () => {
        await expect(latest.importRestoredCustomShelves(backupShelves)).rejects.toMatchObject({ code: "busy" });
      });

      // Membership was not applied yet; pending backup flag & payload must stay persisted.
      expect(projectCustomShelvesFromOrganization(env.state)[0]).toMatchObject({
        id: existingShelfId,
        name: "当前书架",
        bookHashes: [HASH_1],
      });
      expect(hasPendingCustomShelfBackupRestore()).toBe(true);
      expect(hasLegacyCustomShelvesToMigrate()).toBe(true);

      // Attempt 2: remount replays unfinished upsertCustomShelf AND folder commands, then clears flag & payload.
      const replayedTypes: OrganizationCommand["type"][] = [];
      const resumeApply = vi.fn(async (cmd: OrganizationCommand) => {
        replayedTypes.push(cmd.type);
        env = applyCommand(env, cmd, knownHashes);
      });
      await dom.render(createElement(Harness, {
        key: "backup-busy-2",
        entries,
        organization: env.state,
        migrationReady: true,
        isPrivateSpace: false,
        onApplyOrganization: resumeApply,
      }));
      await dom.run(() => new Promise<void>((r) => setTimeout(r, 30)));

      expect(replayedTypes).toEqual(["upsertCustomShelf", "createFolder", "moveBooks"]);
      expect(projectCustomShelvesFromOrganization(env.state)).toEqual([
        expect.objectContaining({
          id: existingShelfId,
          name: "备份书架",
          bookHashes: [HASH_2],
        }),
      ]);
      const view = organizationForCustomShelf(env.state, existingShelfId);
      expect(view.folders[folderId]?.name.value).toBe("精选");
      expect(effectiveFolderId(view, HASH_2)).toBe(folderId);
      expect(hasPendingCustomShelfBackupRestore()).toBe(false);
      expect(hasLegacyCustomShelvesToMigrate()).toBe(false);
      expect(loadCustomShelves()).toEqual([]);

      // Initial legacy migration (without pending backup flag) must still NOT overwrite an existing live shelf's membership.
      saveCustomShelves([{ id: existingShelfId, name: "旧本地缓存", kind: "manual", bookHashes: [HASH_1], createdAtMs: 1_000 }]);
      localStorage.removeItem("epub_shelf_custom_shelves_migrated_v3");
      expect(hasPendingCustomShelfBackupRestore()).toBe(false);
      const legacyCommands: OrganizationCommand["type"][] = [];
      await dom.render(createElement(Harness, {
        key: "legacy-no-overwrite",
        entries,
        organization: env.state,
        migrationReady: true,
        isPrivateSpace: false,
        onApplyOrganization: async (cmd) => {
          legacyCommands.push(cmd.type);
          env = applyCommand(env, cmd, knownHashes);
        },
      }));
      await dom.run(() => new Promise<void>((r) => setTimeout(r, 30)));
      expect(legacyCommands).not.toContain("upsertCustomShelf");
      expect(projectCustomShelvesFromOrganization(env.state)[0]).toMatchObject({
        id: existingShelfId,
        name: "备份书架",
        bookHashes: [HASH_2],
      });
    } finally {
      await dom.dispose();
    }
  });

  it("keeps the same canonical UUID across retries for noncanonical legacy shelf IDs without creating duplicates", async () => {
    const legacyId = "legacy-noncanonical-shelf-42";
    const expectedUuid = canonicalizeCustomShelfId(legacyId);
    expect(validCanonicalUuid(expectedUuid)).toBe(true);
    const folderId = "44444444-4444-4444-8444-444444444481";
    const stamp = { counter: 1, deviceId: DEVICE_A };

    const legacyShelf: CustomShelf = {
      id: legacyId,
      name: "旧非规范书架",
      kind: "manual",
      bookHashes: [HASH_1],
      createdAtMs: 1_500,
      folders: {
        [folderId]: { name: { value: "子分类", stamp }, parentId: { value: null, stamp } },
      },
      bookFolders: {
        [HASH_1]: { value: folderId, stamp },
      },
    };

    const dom = createReactDomHarness();
    try {
      let latest!: ReturnType<typeof useCustomShelves>;
      function Harness(props: UseCustomShelvesOptions) {
        latest = useCustomShelves(props);
        return null;
      }

      // Case 1: Initial legacy migration interrupted after upsert succeeds and before folder creation completes.
      saveCustomShelves([legacyShelf]);
      let legacyEnv: OrganizationEnvelope = { deviceId: DEVICE_A, counter: 0, state: emptyOrganization() };
      const attempt1Applied: OrganizationCommand[] = [];
      const busyAfterUpsert = vi.fn(async (cmd: OrganizationCommand): Promise<boolean | void> => {
        if (cmd.type === "createFolder") return false;
        attempt1Applied.push(cmd);
        legacyEnv = applyCommand(legacyEnv, cmd, knownHashes);
        return true;
      });

      await dom.render(createElement(Harness, {
        key: "noncanonical-legacy-1",
        entries,
        organization: legacyEnv.state,
        migrationReady: true,
        isPrivateSpace: false,
        onApplyOrganization: busyAfterUpsert,
      }));
      await dom.run(() => new Promise<void>((r) => setTimeout(r, 30)));

      expect(attempt1Applied).toHaveLength(1);
      expect(attempt1Applied[0]).toMatchObject({ type: "upsertCustomShelf", shelfId: expectedUuid });
      // Retained payload MUST already hold the canonical UUID before retry.
      expect(loadCustomShelves().map((s) => s.id)).toEqual([expectedUuid]);
      expect(Object.keys(legacyEnv.state.shelves ?? {})).toEqual([expectedUuid]);

      // Retry on remount must NOT create a second shelf; it resumes folders on the exact same UUID.
      const retryCommands: OrganizationCommand[] = [];
      await dom.render(createElement(Harness, {
        key: "noncanonical-legacy-2",
        entries,
        organization: legacyEnv.state,
        migrationReady: true,
        isPrivateSpace: false,
        onApplyOrganization: async (cmd) => {
          retryCommands.push(cmd);
          legacyEnv = applyCommand(legacyEnv, cmd, knownHashes);
        },
      }));
      await dom.run(() => new Promise<void>((r) => setTimeout(r, 30)));

      expect(retryCommands.map((c) => c.type)).toEqual(["createFolder", "moveBooks"]);
      expect(Object.keys(legacyEnv.state.shelves ?? {})).toEqual([expectedUuid]);
      expect(projectCustomShelvesFromOrganization(legacyEnv.state)).toHaveLength(1);
      expect(effectiveFolderId(organizationForCustomShelf(legacyEnv.state, expectedUuid), HASH_1)).toBe(folderId);
      expect(hasLegacyCustomShelvesToMigrate()).toBe(false);

      // Case 2: Settings-Backup restore of a noncanonical legacy ID interrupted after upsert before folder creation.
      let backupEnv: OrganizationEnvelope = { deviceId: DEVICE_A, counter: 0, state: emptyOrganization() };
      markLegacyCustomShelvesMigrated();
      await dom.render(createElement(Harness, {
        key: "noncanonical-backup-1",
        entries,
        organization: backupEnv.state,
        migrationReady: true,
        isPrivateSpace: false,
        onApplyOrganization: async (cmd): Promise<boolean | void> => {
          if (cmd.type === "createFolder") return false;
          backupEnv = applyCommand(backupEnv, cmd, knownHashes);
          return true;
        },
      }));
      await dom.run(async () => {
        await expect(latest.importRestoredCustomShelves([legacyShelf])).rejects.toMatchObject({ code: "busy" });
      });
      expect(loadCustomShelves().map((s) => s.id)).toEqual([expectedUuid]);
      expect(hasPendingCustomShelfBackupRestore()).toBe(true);
      expect(Object.keys(backupEnv.state.shelves ?? {})).toEqual([expectedUuid]);

      await dom.render(createElement(Harness, {
        key: "noncanonical-backup-2",
        entries,
        organization: backupEnv.state,
        migrationReady: true,
        isPrivateSpace: false,
        onApplyOrganization: async (cmd) => {
          backupEnv = applyCommand(backupEnv, cmd, knownHashes);
        },
      }));
      await dom.run(() => new Promise<void>((r) => setTimeout(r, 30)));

      expect(Object.keys(backupEnv.state.shelves ?? {})).toEqual([expectedUuid]);
      expect(projectCustomShelvesFromOrganization(backupEnv.state)).toHaveLength(1);
      expect(effectiveFolderId(organizationForCustomShelf(backupEnv.state, expectedUuid), HASH_1)).toBe(folderId);
      expect(hasPendingCustomShelfBackupRestore()).toBe(false);
      expect(hasLegacyCustomShelvesToMigrate()).toBe(false);
    } finally {
      await dom.dispose();
    }
  });
});
