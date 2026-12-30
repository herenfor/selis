import { useCallback, useEffect, useMemo, useRef, useState } from "react";
import {
  validCanonicalUuid,
  type LibraryOrganization,
  type OrganizationCommand,
} from "../../ui/libraryOrganization";
import type { ShelfEntry } from "../../ui/shelf/types";
import {
  addBooksToCustomShelf,
  buildRestoreCustomShelfFolderCommands,
  buildUpsertCustomShelfCommand,
  canonicalizeCustomShelves,
  deleteCustomShelf,
  filterEntriesByCustomShelf,
  hasLegacyCustomShelvesToMigrate,
  hasPendingCustomShelfBackupRestore,
  loadCustomShelves,
  markLegacyCustomShelvesMigrated,
  markPendingCustomShelfBackupRestore,
  normalizeCustomShelves,
  projectCustomShelvesFromOrganization,
  registerCustomShelfRestorePromise,
  removeBooksFromCustomShelf,
  saveCustomShelves,
  updateCustomShelf,
  type CustomShelf,
  type CustomShelfKind,
} from "./customShelves";

export type CustomShelfDialogRequest =
  | { mode: "create"; initialKind?: CustomShelfKind }
  | { mode: "edit"; shelfId: string }
  | { mode: "add"; bookHashes: readonly string[] };

export interface UseCustomShelvesOptions {
  readonly entries: readonly ShelfEntry[];
  readonly organization: LibraryOrganization;
  readonly migrationReady?: boolean;
  readonly isPrivateSpace: boolean;
  readonly onApplyOrganization?: (command: OrganizationCommand) => Promise<boolean | void>;
  readonly onEnterShelf?: () => void;
}

/**
 * Manages custom & smart shelves for `ShelfView`.
 *
 * When `onApplyOrganization` is available on the normal library shelf, shelves
 * live in `LibraryOrganization` v3 CRDT state (SQLite v13 + backups + WebDAV +
 * LAN) and any legacy `localStorage` shelves are migrated once automatically.
 * Isolated callers without `onApplyOrganization` keep the local-state fallback.
 */
export function useCustomShelves({
  entries,
  organization,
  migrationReady = true,
  isPrivateSpace,
  onApplyOrganization,
  onEnterShelf,
}: UseCustomShelvesOptions) {
  const orgBacked = Boolean(!isPrivateSpace && onApplyOrganization);
  const [fallbackShelves, setFallbackShelves] = useState<CustomShelf[]>(loadCustomShelves);
  const [activeCustomShelfId, setActiveCustomShelfId] = useState<string | null>(null);
  const [customShelfDialog, setCustomShelfDialog] = useState<CustomShelfDialogRequest | null>(null);

  const organizationRef = useRef(organization);
  organizationRef.current = organization;
  const entriesRef = useRef(entries);
  entriesRef.current = entries;
  const onApplyOrgRef = useRef(onApplyOrganization);
  onApplyOrgRef.current = onApplyOrganization;
  const orgBackedRef = useRef(orgBacked);
  orgBackedRef.current = orgBacked;

  // Serialize organization writes so quick sequences (e.g. create+add or multi-shelf add) never drop on busyRef.
  const opQueueRef = useRef<Promise<void>>(Promise.resolve());
  const enqueueOrgCommand = useCallback((command: OrganizationCommand): Promise<void> => {
    const run = async (): Promise<void> => {
      const apply = onApplyOrgRef.current;
      if (!orgBackedRef.current || !apply) {
        throw Object.assign(new Error("busy"), { code: "busy" });
      }
      const applied = await apply(command);
      if (applied === false) {
        throw Object.assign(new Error("busy"), { code: "busy" });
      }
    };
    const next = opQueueRef.current.then(run, run);
    opQueueRef.current = next.catch(() => undefined);
    return next;
  }, []);

  const customShelves = useMemo(
    () => (orgBacked ? projectCustomShelvesFromOrganization(organization) : fallbackShelves),
    [orgBacked, organization, fallbackShelves],
  );

  // One-time seamless migration of pre-v3 localStorage custom shelves (or retry of an interrupted Settings Backup restore).
  const migrationAttemptedRef = useRef(false);
  useEffect(() => {
    if (!orgBacked || !migrationReady || migrationAttemptedRef.current) return;
    if (!hasLegacyCustomShelvesToMigrate()) return;
    migrationAttemptedRef.current = true;

    const isPendingBackupRestore = hasPendingCustomShelfBackupRestore();
    const rawLegacy = loadCustomShelves();
    if (!rawLegacy.length) {
      markLegacyCustomShelvesMigrated();
      return;
    }
    // Persist canonicalized IDs before issuing the first organization command so
    // any retry targets the exact same UUIDs instead of creating duplicates.
    const legacy = canonicalizeCustomShelves(rawLegacy);
    if (legacy !== rawLegacy) {
      saveCustomShelves(legacy);
    }

    const knownKeys = new Set<string>();
    for (const entry of entriesRef.current) {
      if (entry.contentHash) knownKeys.add(entry.contentHash);
      knownKeys.add(entry.id);
    }

    void (async () => {
      try {
        for (const shelf of legacy) {
          const existing = validCanonicalUuid(shelf.id) ? organizationRef.current.shelves?.[shelf.id] : undefined;
          if (existing?.deleted) continue;
          let targetShelfId: string;
          if (existing && !isPendingBackupRestore) {
            targetShelfId = shelf.id;
          } else {
            const keptBooks = shelf.kind === "manual"
              ? (shelf.bookHashes ?? []).filter((hash) => knownKeys.has(hash))
              : undefined;
            const upsertCmd = buildUpsertCustomShelfCommand(shelf, keptBooks);
            await enqueueOrgCommand(upsertCmd);
            targetShelfId = upsertCmd.shelfId;
          }
          const latestExisting = organizationRef.current.shelves?.[targetShelfId] ?? existing;
          if (latestExisting?.deleted) continue;
          for (const folderCmd of buildRestoreCustomShelfFolderCommands(shelf, targetShelfId, latestExisting, knownKeys)) {
            await enqueueOrgCommand(folderCmd);
          }
        }
        markLegacyCustomShelvesMigrated();
      } catch {
        // Leave retained payload & pending-restore flag intact so a transient error or busy rejection retries on the next shelf load.
      }
    })();
  }, [orgBacked, migrationReady, enqueueOrgCommand]);

  const activeCustomShelf = useMemo(
    () => (isPrivateSpace || !activeCustomShelfId ? null : customShelves.find((shelf) => shelf.id === activeCustomShelfId) ?? null),
    [isPrivateSpace, activeCustomShelfId, customShelves],
  );
  const manualCustomShelves = useMemo(
    () => customShelves.filter((shelf) => shelf.kind === "manual"),
    [customShelves],
  );
  const customShelfCounts = useMemo(
    () => (isPrivateSpace
      ? null
      : new Map(customShelves.map((shelf) => [shelf.id, filterEntriesByCustomShelf(entries, shelf, organization).length]))),
    [isPrivateSpace, customShelves, entries, organization],
  );
  const customShelfBooks = useMemo(
    () => (activeCustomShelf ? filterEntriesByCustomShelf(entries, activeCustomShelf, organization) : null),
    [activeCustomShelf, entries, organization],
  );

  useEffect(() => {
    if (!isPrivateSpace && activeCustomShelfId && !activeCustomShelf) setActiveCustomShelfId(null);
  }, [isPrivateSpace, activeCustomShelfId, activeCustomShelf]);

  const updateFallbackShelves = useCallback((updater: (current: CustomShelf[]) => CustomShelf[]): void => {
    setFallbackShelves((current) => {
      const next = updater(current);
      saveCustomShelves(next);
      return next;
    });
  }, []);

  const enterCustomShelf = useCallback((shelfId: string): void => {
    setActiveCustomShelfId(shelfId);
    onEnterShelf?.();
  }, [onEnterShelf]);

  const leaveCustomShelf = useCallback((): void => setActiveCustomShelfId(null), []);

  const saveCustomShelf = useCallback((shelf: CustomShelf): void => {
    const autoEnter = customShelfDialog?.mode === "create";
    if (orgBacked) {
      const command = buildUpsertCustomShelfCommand(shelf);
      void enqueueOrgCommand(command).then(() => {
        if (autoEnter) enterCustomShelf(command.shelfId);
      }).catch(() => undefined);
      return;
    }
    updateFallbackShelves((current) => (current.some((item) => item.id === shelf.id)
      ? updateCustomShelf(current, shelf.id, shelf)
      : [...current, shelf]));
    if (autoEnter) enterCustomShelf(shelf.id);
  }, [customShelfDialog?.mode, enqueueOrgCommand, enterCustomShelf, orgBacked, updateFallbackShelves]);

  const addBooksToCustomShelves = useCallback((shelfIds: readonly string[], bookHashes: readonly string[]): void => {
    if (!shelfIds.length || !bookHashes.length) return;
    if (orgBacked) {
      void (async () => {
        for (const shelfId of shelfIds) {
          if (!validCanonicalUuid(shelfId)) continue;
          await enqueueOrgCommand({
            type: "setCustomShelfBooks",
            shelfId,
            contentHashes: [...bookHashes],
            member: true,
          }).catch(() => undefined);
        }
      })();
      return;
    }
    updateFallbackShelves((current) => shelfIds.reduce((acc, shelfId) => addBooksToCustomShelf(acc, shelfId, bookHashes), current));
  }, [enqueueOrgCommand, orgBacked, updateFallbackShelves]);

  const removeBooksFromActiveCustomShelf = useCallback((shelfId: string, bookHashes: readonly string[]): void => {
    if (!bookHashes.length) return;
    if (orgBacked) {
      if (!validCanonicalUuid(shelfId)) return;
      void enqueueOrgCommand({
        type: "setCustomShelfBooks",
        shelfId,
        contentHashes: [...bookHashes],
        member: false,
      }).catch(() => undefined);
      return;
    }
    updateFallbackShelves((current) => removeBooksFromCustomShelf(current, shelfId, bookHashes));
  }, [enqueueOrgCommand, orgBacked, updateFallbackShelves]);

  const removeCustomShelf = useCallback((shelfId: string): void => {
    if (orgBacked) {
      if (!validCanonicalUuid(shelfId)) return;
      void enqueueOrgCommand({ type: "deleteCustomShelf", shelfId }).catch(() => undefined);
      return;
    }
    updateFallbackShelves((current) => deleteCustomShelf(current, shelfId));
  }, [enqueueOrgCommand, orgBacked, updateFallbackShelves]);

  const importRestoredCustomShelves = useCallback((restored: readonly CustomShelf[]): Promise<void> => {
    const normalized = normalizeCustomShelves(restored);
    if (!orgBacked) {
      setFallbackShelves(normalized);
      return Promise.resolve();
    }
    if (!normalized.length) {
      markLegacyCustomShelvesMigrated();
      return Promise.resolve();
    }
    // Canonicalize IDs and persist the pending Settings-Backup payload + flag before
    // writing CRDT commands so any interruption or busy rejection replays both upserts
    // and folders against the exact same UUIDs on retry.
    const canonicalized = canonicalizeCustomShelves(normalized);
    migrationAttemptedRef.current = true;
    saveCustomShelves(canonicalized);
    markPendingCustomShelfBackupRestore();

    const knownKeys = new Set<string>();
    for (const entry of entriesRef.current) {
      if (entry.contentHash) knownKeys.add(entry.contentHash);
      knownKeys.add(entry.id);
    }
    const task = (async () => {
      for (const shelf of canonicalized) {
        const existing = validCanonicalUuid(shelf.id) ? organizationRef.current.shelves?.[shelf.id] : undefined;
        if (existing?.deleted) continue;
        const keptBooks = shelf.kind === "manual"
          ? (shelf.bookHashes ?? []).filter((hash) => knownKeys.has(hash))
          : undefined;
        const upsertCmd = buildUpsertCustomShelfCommand(shelf, keptBooks);
        await enqueueOrgCommand(upsertCmd);
        const latestExisting = organizationRef.current.shelves?.[upsertCmd.shelfId] ?? existing;
        if (latestExisting?.deleted) continue;
        for (const folderCmd of buildRestoreCustomShelfFolderCommands(shelf, upsertCmd.shelfId, latestExisting, knownKeys)) {
          await enqueueOrgCommand(folderCmd);
        }
      }
      markLegacyCustomShelvesMigrated();
    })();
    registerCustomShelfRestorePromise(task);
    return task;
  }, [enqueueOrgCommand, orgBacked]);

  return {
    customShelves,
    activeCustomShelfId,
    activeCustomShelf,
    manualCustomShelves,
    customShelfCounts,
    customShelfBooks,
    customShelfDialog,
    setCustomShelfDialog,
    enterCustomShelf,
    leaveCustomShelf,
    saveCustomShelf,
    addBooksToCustomShelves,
    removeBooksFromActiveCustomShelf,
    removeCustomShelf,
    importRestoredCustomShelves,
  };
}
