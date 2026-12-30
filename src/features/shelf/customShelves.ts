/**
 * Custom & Smart Shelves: projected from `LibraryOrganization` v3 CRDT state so
 * shelves participate in `.epubsave` backups, LAN transfers and WebDAV cloud
 * sync. Legacy `safeLocalStorage` helpers remain for one-time migration from
 * pre-v3 installs, isolated tests and standalone settings backups.
 */
import { safeLocalStorage } from "../../platform/safeLocalStorage";
import { matchesShelfFilterSelection, type ShelfFilterSelection } from "../../ui/shelf/entries";
import {
  MAX_FOLDER_DEPTH,
  ORGANIZATION_SCHEMA_VERSION,
  effectiveFolderId,
  generateFolderId,
  isFavorite,
  normalizeFolderName,
  projectFolderTree,
  validCanonicalUuid,
  validContentHash,
  validateShelfFolderFields,
  type CustomShelfState,
  type LibraryOrganization,
  type OrganizationCommand,
} from "../../ui/libraryOrganization";
import type { ShelfEntry } from "../../ui/shelf/types";
import { shelfReadingStatus, type ShelfReadingStatus } from "../../ui/shelfProgressDisplay";

export type CustomShelfKind = "manual" | "smart";

/** Every configured (non-empty) dimension must match. An empty rule matches the whole library. */
export interface SmartShelfRule {
  statuses?: ShelfReadingStatus[];
  favoritesOnly?: boolean;
  tags?: string[];
  authors?: string[];
  languages?: string[];
  query?: string;
}

type ShelfFolderFields = Pick<CustomShelfState, "folders" | "bookFolders">;

export interface CustomShelf extends ShelfFolderFields {
  id: string;
  name: string;
  kind: CustomShelfKind;
  /** Manual shelves only: `entry.contentHash ?? entry.id` of the books the user picked. */
  bookHashes?: string[];
  /** Smart shelves only: the saved rule. */
  rule?: SmartShelfRule;
  createdAtMs: number;
}

export interface CustomShelfDraft extends ShelfFolderFields {
  name: string;
  kind: CustomShelfKind;
  bookHashes?: readonly string[];
  rule?: SmartShelfRule;
}

const STORAGE_KEY = "epub_shelf_custom_shelves";
const MIGRATED_V3_KEY = "epub_shelf_custom_shelves_migrated_v3";
const PENDING_BACKUP_RESTORE_KEY = "epub_shelf_custom_shelves_pending_restore";
const LEGACY_SHELF_ID_PREFIX = "epub-read:custom-shelf-id:v1:";
const MAX_SHELVES = 64;
export const MAX_CUSTOM_SHELF_NAME = 16;
const MAX_SHELF_BOOKS = 5000;
const MAX_RULE_VALUES = 200;
const MAX_RULE_QUERY = 80;
const UNNAMED_SHELF = "未命名书架";
const READING_STATUSES: readonly ShelfReadingStatus[] = ["reading", "unread", "finished", "shelved"];

function isRecord(value: unknown): value is Record<string, unknown> {
  return Boolean(value) && typeof value === "object" && !Array.isArray(value);
}

/** Trimmed, non-empty, de-duplicated strings in first-seen order. */
function cleanStrings(values: unknown, limit: number): string[] {
  if (!Array.isArray(values)) return [];
  const seen = new Set<string>();
  for (const value of values) {
    if (typeof value !== "string") continue;
    const text = value.trim();
    if (!text || seen.has(text)) continue;
    seen.add(text);
    if (seen.size >= limit) break;
  }
  return [...seen];
}

/** The book key used by manual shelves, favorites and the shelf view alike. */
export function customShelfBookKey(entry: Pick<ShelfEntry, "id" | "contentHash">): string {
  return entry.contentHash ?? entry.id;
}

export function normalizeSmartShelfRule(raw: unknown): SmartShelfRule {
  const source = isRecord(raw) ? raw : {};
  const rule: SmartShelfRule = {};
  const statuses = Array.isArray(source.statuses)
    ? READING_STATUSES.filter(status => (source.statuses as unknown[]).includes(status))
    : [];
  if (statuses.length) rule.statuses = statuses;
  if (source.favoritesOnly === true) rule.favoritesOnly = true;
  const tags = cleanStrings(source.tags, MAX_RULE_VALUES);
  if (tags.length) rule.tags = tags;
  const authors = cleanStrings(source.authors, MAX_RULE_VALUES);
  if (authors.length) rule.authors = authors;
  const languages = cleanStrings(source.languages, MAX_RULE_VALUES);
  if (languages.length) rule.languages = languages;
  const query = typeof source.query === "string" ? source.query.trim().slice(0, MAX_RULE_QUERY) : "";
  if (query) rule.query = query;
  return rule;
}

/** One shelf, or null when the record cannot be shown (missing id or name). */
function normalizeCustomShelf(raw: unknown, nowMs: number): CustomShelf | null {
  if (!isRecord(raw)) return null;
  const id = typeof raw.id === "string" ? raw.id.trim() : "";
  if (!id) return null;
  const name = Array.from(typeof raw.name === "string" ? raw.name.trim() : "")
    .slice(0, MAX_CUSTOM_SHELF_NAME)
    .join("") || UNNAMED_SHELF;
  const createdAtMs = typeof raw.createdAtMs === "number" && Number.isFinite(raw.createdAtMs) && raw.createdAtMs >= 0
    ? raw.createdAtMs
    : nowMs;
  let folderFields: ShelfFolderFields = {};
  try {
    folderFields = validateShelfFolderFields(raw.folders, raw.bookFolders);
  } catch {
    // Legacy settings are best-effort: keep the shelf even if its tree is malformed.
  }
  const base = { id, name, createdAtMs, ...folderFields };
  return raw.kind === "smart"
    ? { ...base, kind: "smart", rule: normalizeSmartShelfRule(raw.rule) }
    : { ...base, kind: "manual", bookHashes: cleanStrings(raw.bookHashes, MAX_SHELF_BOOKS) };
}

/** Accepts the stored JSON text or an already parsed value; bad records are dropped, never thrown. */
export function normalizeCustomShelves(raw: unknown, nowMs = Date.now()): CustomShelf[] {
  let value = raw;
  if (typeof value === "string") {
    try { value = JSON.parse(value) as unknown; } catch { return []; }
  }
  if (!Array.isArray(value)) return [];
  const shelves: CustomShelf[] = [];
  const ids = new Set<string>();
  for (const item of value) {
    const shelf = normalizeCustomShelf(item, nowMs);
    if (!shelf || ids.has(shelf.id)) continue;
    ids.add(shelf.id);
    shelves.push(shelf);
    if (shelves.length >= MAX_SHELVES) break;
  }
  return shelves;
}

export function loadCustomShelves(): CustomShelf[] {
  const raw = safeLocalStorage.getItem(STORAGE_KEY);
  return raw ? normalizeCustomShelves(raw) : [];
}

export function saveCustomShelves(shelves: readonly CustomShelf[]): void {
  safeLocalStorage.setItem(STORAGE_KEY, JSON.stringify(normalizeCustomShelves(shelves)));
}

export function hasPendingCustomShelfBackupRestore(): boolean {
  return safeLocalStorage.getItem(PENDING_BACKUP_RESTORE_KEY) === "1"
    && loadCustomShelves().length > 0;
}

export function hasLegacyCustomShelvesToMigrate(): boolean {
  if (hasPendingCustomShelfBackupRestore()) return true;
  if (safeLocalStorage.getItem(MIGRATED_V3_KEY) === "1") return false;
  return loadCustomShelves().length > 0;
}

export function markPendingCustomShelfBackupRestore(): void {
  safeLocalStorage.setItem(PENDING_BACKUP_RESTORE_KEY, "1");
  safeLocalStorage.removeItem(MIGRATED_V3_KEY);
}

export function clearLegacyCustomShelvesMigrated(): void {
  safeLocalStorage.removeItem(MIGRATED_V3_KEY);
}

export function markLegacyCustomShelvesMigrated(): void {
  safeLocalStorage.setItem(MIGRATED_V3_KEY, "1");
  safeLocalStorage.removeItem(PENDING_BACKUP_RESTORE_KEY);
  safeLocalStorage.removeItem(STORAGE_KEY);
}

let activeRestorePromises: Promise<void>[] | null = null;

/** Registers an async custom-shelf restore promise launched inside `trackCustomShelfRestores`. */
export function registerCustomShelfRestorePromise(promise: Promise<void>): void {
  activeRestorePromises?.push(promise);
}

/**
 * Collects any async custom-shelf restore promises started synchronously by `run`
 * (e.g. via `restoreShelfPreferences` listeners) so callers can await completion
 * before announcing success.
 */
export function trackCustomShelfRestores(run: () => void): Promise<void>[] {
  const previous = activeRestorePromises;
  const collected: Promise<void>[] = [];
  activeRestorePromises = collected;
  try {
    run();
  } finally {
    activeRestorePromises = previous;
  }
  return collected;
}

/** Projects live (non-deleted) custom & smart shelves from `LibraryOrganization` v3 CRDT state. */
export function projectCustomShelvesFromOrganization(organization: LibraryOrganization): CustomShelf[] {
  const shelves: CustomShelf[] = [];
  for (const [id, state] of Object.entries(organization.shelves ?? {})) {
    if (state.deleted) continue;
    const name = Array.from(state.name.value.trim()).slice(0, MAX_CUSTOM_SHELF_NAME).join("") || UNNAMED_SHELF;
    const createdAtMs = typeof state.createdAtMs === "number" && Number.isFinite(state.createdAtMs) && state.createdAtMs >= 0
      ? state.createdAtMs
      : 0;
    const base = {
      id, name, createdAtMs,
      ...(state.folders ? { folders: state.folders } : {}),
      ...(state.bookFolders ? { bookFolders: state.bookFolders } : {}),
    };
    if (state.kind.value === "smart") {
      shelves.push({
        ...base,
        kind: "smart",
        rule: normalizeSmartShelfRule(state.rule?.value),
      });
    } else {
      const bookHashes = Object.entries(state.books ?? {})
        .filter(([, reg]) => reg.value === true)
        .map(([hash]) => hash)
        .sort();
      shelves.push({
        ...base,
        kind: "manual",
        bookHashes,
      });
    }
  }
  shelves.sort((a, b) => (a.createdAtMs - b.createdAtMs) || a.id.localeCompare(b.id));
  return shelves;
}

/** Pure synchronous SHA-1 (FIPS 180-4) used to derive RFC 4122 v5 UUIDs for legacy shelf IDs. */
function sha1Bytes(data: Uint8Array): Uint8Array {
  const bitLen = data.length * 8;
  const paddedLen = Math.ceil((data.length + 9) / 64) * 64;
  const padded = new Uint8Array(paddedLen);
  padded.set(data);
  padded[data.length] = 0x80;
  const view = new DataView(padded.buffer);
  view.setUint32(paddedLen - 8, Math.floor(bitLen / 0x100000000), false);
  view.setUint32(paddedLen - 4, bitLen >>> 0, false);

  let h0 = 0x67452301;
  let h1 = 0xefcdab89;
  let h2 = 0x98badcfe;
  let h3 = 0x10325476;
  let h4 = 0xc3d2e1f0;
  const w = new Int32Array(80);

  for (let offset = 0; offset < paddedLen; offset += 64) {
    for (let i = 0; i < 16; i += 1) {
      w[i] = view.getInt32(offset + i * 4, false);
    }
    for (let i = 16; i < 80; i += 1) {
      const x = w[i - 3] ^ w[i - 8] ^ w[i - 14] ^ w[i - 16];
      w[i] = (x << 1) | (x >>> 31);
    }
    let a = h0;
    let b = h1;
    let c = h2;
    let d = h3;
    let e = h4;
    for (let i = 0; i < 80; i += 1) {
      let f: number;
      let k: number;
      if (i < 20) {
        f = (b & c) | (~b & d);
        k = 0x5a827999;
      } else if (i < 40) {
        f = b ^ c ^ d;
        k = 0x6ed9eba1;
      } else if (i < 60) {
        f = (b & c) | (b & d) | (c & d);
        k = 0x8f1bbcdc;
      } else {
        f = b ^ c ^ d;
        k = 0xca62c1d6;
      }
      const temp = (((a << 5) | (a >>> 27)) + f + e + k + w[i]) | 0;
      e = d;
      d = c;
      c = (b << 30) | (b >>> 2);
      b = a;
      a = temp;
    }
    h0 = (h0 + a) | 0;
    h1 = (h1 + b) | 0;
    h2 = (h2 + c) | 0;
    h3 = (h3 + d) | 0;
    h4 = (h4 + e) | 0;
  }

  const out = new Uint8Array(20);
  const outView = new DataView(out.buffer);
  outView.setInt32(0, h0, false);
  outView.setInt32(4, h1, false);
  outView.setInt32(8, h2, false);
  outView.setInt32(12, h3, false);
  outView.setInt32(16, h4, false);
  return out;
}

function deterministicLegacyShelfUuid(rawId: string): string {
  const bytes = sha1Bytes(new TextEncoder().encode(`${LEGACY_SHELF_ID_PREFIX}${rawId}`)).slice(0, 16);
  bytes[6] = (bytes[6] & 0x0f) | 0x50;
  bytes[8] = (bytes[8] & 0x3f) | 0x80;
  const hex = Array.from(bytes, (b) => b.toString(16).padStart(2, "0")).join("");
  return `${hex.slice(0, 8)}-${hex.slice(8, 12)}-${hex.slice(12, 16)}-${hex.slice(16, 20)}-${hex.slice(20, 32)}`;
}

/**
 * Returns a guaranteed canonical lowercase UUID for a shelf ID.
 * Noncanonical legacy IDs map deterministically to the same UUID across retries.
 */
export function canonicalizeCustomShelfId(id: string): string {
  const trimmed = id.trim();
  if (!trimmed) return generateFolderId();
  const lowered = trimmed.toLowerCase();
  if (validCanonicalUuid(lowered)) return lowered;
  return deterministicLegacyShelfUuid(trimmed);
}

/** Canonicalizes all shelf IDs in place (returning the same array when already canonical). */
export function canonicalizeCustomShelves(shelves: readonly CustomShelf[]): CustomShelf[] {
  let changed = false;
  const seen = new Set<string>();
  const result: CustomShelf[] = [];
  for (const shelf of shelves) {
    const id = canonicalizeCustomShelfId(shelf.id);
    if (id !== shelf.id) changed = true;
    if (seen.has(id)) {
      changed = true;
      continue;
    }
    seen.add(id);
    result.push(id === shelf.id ? shelf : { ...shelf, id });
  }
  return changed ? result : shelves as CustomShelf[];
}

/** Builds a v3 `upsertCustomShelf` CRDT command with a guaranteed canonical lowercase UUID. */
export function buildUpsertCustomShelfCommand(
  shelf: CustomShelf,
  bookHashesOverride?: readonly string[],
): Extract<OrganizationCommand, { type: "upsertCustomShelf" }> {
  const shelfId = canonicalizeCustomShelfId(shelf.id);
  if (shelf.kind === "smart") {
    const normalized = normalizeSmartShelfRule(shelf.rule);
    return {
      type: "upsertCustomShelf",
      shelfId,
      name: shelf.name,
      kind: "smart",
      rule: {
        ...(normalized.statuses ? { statuses: normalized.statuses } : {}),
        ...(normalized.favoritesOnly ? { favoritesOnly: true as const } : {}),
        ...(normalized.tags ? { tags: normalized.tags } : {}),
        ...(normalized.authors ? { authors: normalized.authors } : {}),
        ...(normalized.languages ? { languages: normalized.languages } : {}),
        ...(normalized.query ? { query: normalized.query } : {}),
      },
      createdAtMs: shelf.createdAtMs,
    };
  }
  return {
    type: "upsertCustomShelf",
    shelfId,
    name: shelf.name,
    kind: "manual",
    bookHashes: [...(bookHashesOverride ?? shelf.bookHashes ?? [])],
    createdAtMs: shelf.createdAtMs,
  };
}

/**
 * Builds deterministic `createFolder` and `moveBooks` commands to restore a
 * custom shelf's nested folder tree and book placements from a Settings Backup
 * or legacy localStorage snapshot.
 */
export function buildRestoreCustomShelfFolderCommands(
  shelf: CustomShelf,
  shelfId: string,
  existingShelf: CustomShelfState | undefined,
  knownBookKeys: ReadonlySet<string>,
): OrganizationCommand[] {
  if (!validCanonicalUuid(shelfId) || existingShelf?.deleted) return [];
  const backupFolders = shelf.folders ?? {};
  const backupBookFolders = shelf.bookFolders ?? {};
  if (Object.keys(backupFolders).length === 0 && Object.keys(backupBookFolders).length === 0) {
    return [];
  }

  const commands: OrganizationCommand[] = [];
  const existingFolders = existingShelf?.folders ?? {};
  const existingOrg: LibraryOrganization = {
    schemaVersion: ORGANIZATION_SCHEMA_VERSION,
    folders: existingFolders,
    books: {},
  };
  const existingProjection = projectFolderTree(existingOrg);

  const liveTargetIds = new Set<string>(existingProjection.depthById.keys());
  const depthByTargetId = new Map<string, number>(existingProjection.depthById);
  const siblingNameToId = new Map<string | null, Map<string, string>>();
  const recordSibling = (parent: string | null, name: string, id: string): void => {
    let map = siblingNameToId.get(parent);
    if (!map) {
      map = new Map<string, string>();
      siblingNameToId.set(parent, map);
    }
    if (!map.has(name)) map.set(name, id);
  };
  for (const [id, parent] of existingProjection.parentById) {
    const name = existingFolders[id]?.name.value;
    if (name !== undefined) recordSibling(parent, name, id);
  }

  const backupOrg: LibraryOrganization = {
    schemaVersion: ORGANIZATION_SCHEMA_VERSION,
    folders: backupFolders,
    books: {},
  };
  const backupProjection = projectFolderTree(backupOrg);
  const liveBackupIds = [...backupProjection.depthById.keys()].sort((a, b) => {
    const depthDiff = (backupProjection.depthById.get(a) ?? 0) - (backupProjection.depthById.get(b) ?? 0);
    if (depthDiff !== 0) return depthDiff;
    return a === b ? 0 : a < b ? -1 : 1;
  });

  const resolvedFolderId = new Map<string, string | null>();
  for (const folderId of liveBackupIds) {
    const backupFolder = backupFolders[folderId];
    if (!backupFolder || !validCanonicalUuid(folderId)) continue;
    const rawParent = backupProjection.parentById.get(folderId) ?? null;
    const effectiveParent = rawParent === null ? null : (resolvedFolderId.get(rawParent) ?? null);

    const existingFolder = existingFolders[folderId];
    if (existingFolder) {
      resolvedFolderId.set(folderId, existingFolder.deleted ? effectiveParent : folderId);
      continue;
    }

    let name: string;
    try {
      name = normalizeFolderName(backupFolder.name.value);
    } catch {
      resolvedFolderId.set(folderId, effectiveParent);
      continue;
    }

    const parentDepth = effectiveParent === null ? 0 : (depthByTargetId.get(effectiveParent) ?? 0);
    if (effectiveParent !== null && (!liveTargetIds.has(effectiveParent) || parentDepth >= MAX_FOLDER_DEPTH)) {
      resolvedFolderId.set(folderId, effectiveParent);
      continue;
    }

    const existingSiblingId = siblingNameToId.get(effectiveParent)?.get(name);
    if (existingSiblingId) {
      resolvedFolderId.set(folderId, existingSiblingId);
      continue;
    }

    commands.push({
      type: "createFolder",
      shelfId,
      folderId,
      name,
      parentId: effectiveParent,
    });
    liveTargetIds.add(folderId);
    depthByTargetId.set(folderId, parentDepth + 1);
    recordSibling(effectiveParent, name, folderId);
    resolvedFolderId.set(folderId, folderId);
  }

  const existingBookFolders = existingShelf?.bookFolders ?? {};
  const movesByTarget = new Map<string | null, string[]>();
  for (const hash of Object.keys(backupBookFolders).sort()) {
    if (!validContentHash(hash) || !knownBookKeys.has(hash)) continue;
    const reg = backupBookFolders[hash];
    if (!reg) continue;
    let targetFolderId: string | null = null;
    if (reg.value !== null) {
      if (resolvedFolderId.has(reg.value)) {
        targetFolderId = resolvedFolderId.get(reg.value) ?? null;
      } else if (backupFolders[reg.value]) {
        const lifted = effectiveFolderId(
          { ...backupOrg, books: { [hash]: { folderId: reg } } },
          hash,
        );
        targetFolderId = lifted ? (resolvedFolderId.get(lifted) ?? null) : null;
      } else if (liveTargetIds.has(reg.value)) {
        targetFolderId = reg.value;
      }
    }
    if (targetFolderId !== null && !liveTargetIds.has(targetFolderId)) {
      targetFolderId = null;
    }
    const currentReg = existingBookFolders[hash];
    if (targetFolderId === null && reg.value !== null && currentReg === undefined) continue;
    if (currentReg !== undefined && currentReg.value === targetFolderId) continue;

    let list = movesByTarget.get(targetFolderId);
    if (!list) {
      list = [];
      movesByTarget.set(targetFolderId, list);
    }
    list.push(hash);
  }

  for (const [folderId, contentHashes] of movesByTarget) {
    commands.push({
      type: "moveBooks",
      shelfId,
      contentHashes,
      folderId,
    });
  }

  return commands;
}

function newShelfId(): string {
  return generateFolderId();
}

export function createCustomShelf(draft: CustomShelfDraft, nowMs = Date.now()): CustomShelf {
  const shelf = normalizeCustomShelf({ ...draft, id: newShelfId(), createdAtMs: nowMs }, nowMs);
  if (!shelf) throw new Error("无法创建自定义书架");
  return shelf;
}

/** Returns the same array when nothing changed, so callers can skip a storage write. */
function replaceCustomShelf(
  shelves: readonly CustomShelf[],
  id: string,
  update: (shelf: CustomShelf) => CustomShelf,
): CustomShelf[] {
  let changed = false;
  const next = shelves.map((shelf) => {
    if (shelf.id !== id) return shelf;
    const updated = update(shelf);
    if (updated !== shelf) changed = true;
    return updated;
  });
  return changed ? next : shelves as CustomShelf[];
}

export function updateCustomShelf(
  shelves: readonly CustomShelf[],
  id: string,
  patch: Partial<CustomShelfDraft>,
): CustomShelf[] {
  return replaceCustomShelf(shelves, id, (shelf) => {
    const kind = patch.kind ?? shelf.kind;
    const base = {
      id: shelf.id,
      name: patch.name === undefined ? shelf.name : patch.name,
      kind,
      createdAtMs: shelf.createdAtMs,
      folders: patch.folders ?? shelf.folders,
      bookFolders: patch.bookFolders ?? shelf.bookFolders,
    };
    const next = normalizeCustomShelf(kind === "smart"
      ? { ...base, rule: patch.rule ?? shelf.rule }
      : { ...base, bookHashes: patch.bookHashes ?? shelf.bookHashes }, shelf.createdAtMs);
    return next && sameShelfContent(shelf, next) ? shelf : next ?? shelf;
  });
}

function sameShelfContent(a: CustomShelf, b: CustomShelf): boolean {
  return a.id === b.id && a.name === b.name && a.kind === b.kind && a.createdAtMs === b.createdAtMs
    && JSON.stringify(a.bookHashes ?? []) === JSON.stringify(b.bookHashes ?? [])
    && JSON.stringify(a.folders) === JSON.stringify(b.folders)
    && JSON.stringify(a.bookFolders) === JSON.stringify(b.bookFolders)
    && JSON.stringify(normalizeSmartShelfRule(a.rule)) === JSON.stringify(normalizeSmartShelfRule(b.rule));
}

export function deleteCustomShelf(shelves: readonly CustomShelf[], id: string): CustomShelf[] {
  return shelves.some(shelf => shelf.id === id) ? shelves.filter(shelf => shelf.id !== id) : shelves as CustomShelf[];
}

/** Manual shelves only: a book joins the shelf without leaving its folder or file. */
export function addBooksToCustomShelf(
  shelves: readonly CustomShelf[],
  id: string,
  bookHashes: readonly string[],
): CustomShelf[] {
  const additions = cleanStrings(bookHashes, MAX_SHELF_BOOKS);
  if (!additions.length) return shelves as CustomShelf[];
  return replaceCustomShelf(shelves, id, (shelf) => {
    if (shelf.kind !== "manual") return shelf;
    const current = shelf.bookHashes ?? [];
    const next = cleanStrings([...current, ...additions], MAX_SHELF_BOOKS);
    return next.length === current.length ? shelf : { ...shelf, bookHashes: next };
  });
}

/** Removes books from one manual shelf. Never touches the book itself. */
export function removeBooksFromCustomShelf(
  shelves: readonly CustomShelf[],
  id: string,
  bookHashes: readonly string[],
): CustomShelf[] {
  const removed = new Set(bookHashes);
  if (!removed.size) return shelves as CustomShelf[];
  return replaceCustomShelf(shelves, id, (shelf) => {
    if (shelf.kind !== "manual" || !shelf.bookHashes?.some(hash => removed.has(hash))) return shelf;
    return { ...shelf, bookHashes: shelf.bookHashes.filter(hash => !removed.has(hash)) };
  });
}

/**
 * Drops deleted books from manual shelf memberships and from custom-shelf folder
 * placements on both manual and smart shelves, while preserving folder definitions,
 * folder tombstones, and smart-shelf rules.
 */
export function purgeBooksFromCustomShelves(
  shelves: readonly CustomShelf[],
  bookHashes: readonly string[],
): CustomShelf[] {
  const removed = new Set(bookHashes);
  if (!removed.size) return shelves as CustomShelf[];
  let changed = false;
  const next = shelves.map((shelf) => {
    const hasPurgedBook = Boolean(shelf.bookHashes?.some(hash => removed.has(hash)));
    const hasPurgedPlacement = Boolean(
      shelf.bookFolders && Object.keys(shelf.bookFolders).some(hash => removed.has(hash)),
    );
    if (!hasPurgedBook && !hasPurgedPlacement) return shelf;
    changed = true;
    const { bookFolders: prevBookFolders, ...rest } = shelf;
    const nextBookHashes = hasPurgedBook
      ? shelf.bookHashes!.filter(hash => !removed.has(hash))
      : shelf.bookHashes;
    const nextBookFolders = hasPurgedPlacement
      ? Object.fromEntries(Object.entries(prevBookFolders!).filter(([hash]) => !removed.has(hash)))
      : prevBookFolders;
    return {
      ...rest,
      ...(nextBookHashes !== undefined ? { bookHashes: nextBookHashes } : {}),
      ...(nextBookFolders && Object.keys(nextBookFolders).length > 0 ? { bookFolders: nextBookFolders } : {}),
    };
  });
  return changed ? next : shelves as CustomShelf[];
}

/** Storage wrapper for the deletion pipeline (`purgeBookCaches`). */
export function purgeBooksFromStoredCustomShelves(bookHashes: readonly string[]): void {
  if (!bookHashes.length) return;
  const shelves = loadCustomShelves();
  const next = purgeBooksFromCustomShelves(shelves, bookHashes);
  if (next !== shelves) saveCustomShelves(next);
}

/**
 * A manual shelf holds the books the user picked; a smart shelf re-runs its
 * saved rule through the same filter model the shelf menu uses, so tags,
 * authors, languages and keywords mean exactly the same thing in both places.
 */
export function matchesCustomShelf(
  entry: ShelfEntry,
  shelf: CustomShelf,
  organization: LibraryOrganization,
  nowMs = Date.now(),
): boolean {
  const key = customShelfBookKey(entry);
  if (shelf.kind === "manual") return (shelf.bookHashes ?? []).includes(key);
  const rule = shelf.rule ?? {};
  if (rule.statuses?.length && !rule.statuses.includes(shelfReadingStatus(entry))) return false;
  if (rule.favoritesOnly && !isFavorite(organization, key)) return false;
  const selection: ShelfFilterSelection = {
    authors: rule.authors,
    tags: rule.tags,
    languages: rule.languages,
    query: rule.query,
  };
  return matchesShelfFilterSelection(entry, selection, nowMs);
}

export function filterEntriesByCustomShelf(
  entries: readonly ShelfEntry[],
  shelf: CustomShelf,
  organization: LibraryOrganization,
  nowMs = Date.now(),
): ShelfEntry[] {
  if (shelf.kind !== "manual") return entries.filter(entry => matchesCustomShelf(entry, shelf, organization, nowMs));
  const hashes = new Set(shelf.bookHashes ?? []);
  if (!hashes.size) return [];
  return entries.filter(entry => hashes.has(customShelfBookKey(entry)));
}
