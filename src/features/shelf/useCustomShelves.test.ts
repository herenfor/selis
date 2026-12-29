import { createElement } from "react";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { createReactDomHarness } from "../../test/reactDomHarness";
import {
  applyCommand,
  emptyOrganization,
  validCanonicalUuid,
  type LibraryOrganization,
  type OrganizationCommand,
  type OrganizationEnvelope,
} from "../../ui/libraryOrganization";
import type { ShelfEntry } from "../../ui/shelf/types";
import {
  hasLegacyCustomShelvesToMigrate,
  loadCustomShelves,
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
});
