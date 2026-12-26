/**
 * Browser-only IndexedDB legacy/bytes ShelfStore implementation.
 *
 * Dynamically loaded by `../shelf/stores` when `!isTauriEnv()`, keeping browser
 * IndexedDB transactions and web directory-placement merging out of native Tauri
 * cold-start bundles.
 */
import { applyDirectoryPlacementBatch, type DirectoryPlacementBatch, type DirectoryPlacementBatchResult } from "../folderImport/placementBatch";
import type { LibraryRecord } from "../libraryArchive";
import {
  applyCommand,
  emptyOrganization,
  mergeIntoEnvelope,
  validateEnvelope,
  validateOrganization,
  type LibraryOrganization,
  type OrganizationCommand,
  type OrganizationEnvelope,
} from "../libraryOrganization";
import { hasDuplicateReaderNoteIds, normalizeReaderNotes, type ReaderNote } from "../notes";
import { normalizeBookmarkTextAnchor, normalizeShelfEntryTextAnchors } from "../shelf/entries";
import { purgeBookCaches } from "../shelf/purgeBookCaches";
import type {
  Bookmark,
  LinkedImportBatchResult,
  PortableRecordsImportResult,
  ShelfEntry,
  ShelfProgressPatch,
  ShelfSaveInput,
  ShelfSaveResult,
  ShelfStore,
} from "../shelf/types";
import type { ThumbnailAsset } from "../thumbnail";

export const DB_NAME = "epub-reader-shelf";
export const DB_VERSION = 3;

export function openDb(): Promise<IDBDatabase> {
  return new Promise((resolve, reject) => {
    const req = indexedDB.open(DB_NAME, DB_VERSION);
    req.onupgradeneeded = () => {
      const db = req.result;
      if (!db.objectStoreNames.contains("meta")) {
        db.createObjectStore("meta", { keyPath: "id" });
      }
      if (!db.objectStoreNames.contains("books")) {
        db.createObjectStore("books", { keyPath: "id" });
      }
      if (!db.objectStoreNames.contains("covers")) {
        db.createObjectStore("covers", { keyPath: "id" });
      }
      if (!db.objectStoreNames.contains("organization")) {
        db.createObjectStore("organization");
      }
      if (!db.objectStoreNames.contains("portable_books")) {
        db.createObjectStore("portable_books", { keyPath: "hash" });
      }
      if (!db.objectStoreNames.contains("portable_progress")) {
        db.createObjectStore("portable_progress", { keyPath: "hash" });
      }
      if (!db.objectStoreNames.contains("portable_annotations")) {
        const store = db.createObjectStore("portable_annotations", { keyPath: ["hash", "kind", "id"] });
        store.createIndex("byBook", "hash");
      }
      if (!db.objectStoreNames.contains("portable_meta")) {
        db.createObjectStore("portable_meta", { keyPath: "key" });
      }
    };
    req.onsuccess = () => resolve(req.result);
    req.onerror = () => reject(req.error ?? new Error("无法打开书架数据库"));
  });
}

export function txDone(tx: IDBTransaction): Promise<void> {
  return new Promise((resolve, reject) => {
    tx.oncomplete = () => resolve();
    tx.onerror = () => reject(tx.error ?? new Error("书架数据库事务失败"));
    tx.onabort = () => reject(tx.error ?? new Error("书架数据库事务中止"));
  });
}

export function reqAsPromise<T>(req: IDBRequest<T>): Promise<T> {
  return new Promise((resolve, reject) => {
    req.onsuccess = () => resolve(req.result);
    req.onerror = () => reject(req.error ?? new Error("书架数据库请求失败"));
  });
}

export function blobToBytes(blob: Blob): Promise<Uint8Array> {
  return blob.arrayBuffer().then((b) => new Uint8Array(b));
}

export class BrowserIndexedDbShelfStore implements ShelfStore {
  async list(): Promise<ShelfEntry[]> {
    const db = await openDb();
    try {
      const all = await reqAsPromise(
        db.transaction("meta", "readonly").objectStore("meta").getAll(),
      );
      return (all as ShelfEntry[])
        .filter((e) => e && typeof e.id === "string")
        .map(normalizeShelfEntryTextAnchors);
    } finally {
      db.close();
    }
  }

  async save(input: ShelfSaveInput): Promise<ShelfSaveResult> {
    const db = await openDb();
    try {
      const all = (await reqAsPromise(
        db.transaction("meta", "readonly").objectStore("meta").getAll(),
      )) as ShelfEntry[];
      const contentHash = input.entry.contentHash;
      const duplicate = contentHash
        ? all.find((entry) => entry.contentHash === contentHash)
        : undefined;
      if (duplicate && duplicate.available !== false) {
        return { status: "duplicate", entry: duplicate };
      }
      const existing = all.find((entry) => entry.id === input.entry.id);
      if (existing && existing.contentHash !== contentHash) {
        throw new Error("书本 ID 冲突，已拒绝覆盖现有书籍");
      }
      const entry: ShelfEntry = {
        id: input.entry.id,
        title: input.entry.title,
        creator: input.entry.creator,
        language: existing?.language ?? input.entry.language,
        fileName: input.entry.fileName,
        fileSize: input.entry.fileSize,
        coverMime:
          input.coverMime ??
          input.entry.coverMime ??
          existing?.coverMime ??
          "",
        addedAtMs: existing?.addedAtMs ?? input.entry.addedAtMs ?? Date.now(),
        lastReadAtMs: existing?.lastReadAtMs ?? input.entry.lastReadAtMs ?? 0,
        spineIndex: existing?.spineIndex ?? input.entry.spineIndex ?? 0,
        page: existing?.page ?? input.entry.page ?? 0,
        progressPct: existing?.progressPct ?? input.entry.progressPct ?? 0,
        anchorIndex: existing?.anchorIndex ?? input.entry.anchorIndex ?? null,
        anchorRatio: existing?.anchorRatio ?? input.entry.anchorRatio ?? null,
        anchorTextOffset: existing?.anchorTextOffset ?? input.entry.anchorTextOffset ?? null,
        anchorTextSnippet: existing?.anchorTextSnippet ?? input.entry.anchorTextSnippet ?? null,
        mediaAnchor: existing?.mediaAnchor ?? input.entry.mediaAnchor ?? null,
        contentHash:
          contentHash ??
          (/^[a-f0-9]{64}$/i.test(input.entry.id) ? input.entry.id : undefined),
        isNew: existing?.isNew ?? input.entry.isNew ?? true,
        bookmarks: (existing?.bookmarks ?? input.entry.bookmarks ?? []).map(normalizeBookmarkTextAnchor),
        notes: normalizeReaderNotes(existing?.notes ?? input.entry.notes),
        available: true,
      };
      const tx = db.transaction(["meta", "books", "covers"], "readwrite");
      tx.objectStore("meta").put(entry);
      tx.objectStore("books").put({
        id: entry.id,
        bytes: new Blob([input.bytes.slice().buffer as ArrayBuffer]),
      });
      if (input.coverBytes && input.coverBytes.byteLength > 0) {
        tx.objectStore("covers").put({
          id: entry.id,
          mime: entry.coverMime,
          bytes: new Blob([input.coverBytes.slice().buffer as ArrayBuffer]),
        });
      } else if (!existing) {
        tx.objectStore("covers").delete(entry.id);
      }
      await txDone(tx);
      return { status: "saved", entry };
    } finally {
      db.close();
    }
  }

  async importPaths(): Promise<LinkedImportBatchResult> {
    throw new Error("浏览器预览无法持久引用本地路径，请使用文件选择器导入测试副本");
  }

  async readBook(id: string): Promise<Uint8Array> {
    const db = await openDb();
    try {
      const row = (await reqAsPromise(
        db.transaction("books", "readonly").objectStore("books").get(id),
      )) as { bytes?: Blob } | undefined;
      if (!row?.bytes) throw new Error("书架中没有这本书的数据");
      return await blobToBytes(row.bytes);
    } finally {
      db.close();
    }
  }

  async readCover(id: string): Promise<Uint8Array | null> {
    const db = await openDb();
    try {
      const row = (await reqAsPromise(
        db.transaction("covers", "readonly").objectStore("covers").get(id),
      )) as { bytes?: Blob } | undefined;
      return row?.bytes ? await blobToBytes(row.bytes) : null;
    } finally {
      db.close();
    }
  }

  async setContentHash(id: string, contentHash: string): Promise<ShelfEntry> {
    const db = await openDb();
    try {
      const tx = db.transaction("meta", "readwrite");
      const store = tx.objectStore("meta");
      const current = (await reqAsPromise(store.get(id))) as ShelfEntry | undefined;
      if (!current) throw new Error("书架中没有这本书");
      const next: ShelfEntry = { ...current, contentHash };
      store.put(next);
      await txDone(tx);
      return next;
    } finally {
      db.close();
    }
  }

  async updateProgress(id: string, patch: ShelfProgressPatch): Promise<ShelfEntry> {
    const db = await openDb();
    try {
      const tx = db.transaction("meta", "readwrite");
      const store = tx.objectStore("meta");
      const current = (await reqAsPromise(store.get(id))) as ShelfEntry | undefined;
      if (!current) throw new Error("书架中没有这本书");
      const next: ShelfEntry = { ...current, ...patch, isNew: false };
      store.put(next);
      await txDone(tx);
      return next;
    } finally {
      db.close();
    }
  }

  async markOpened(id: string): Promise<ShelfEntry> {
    const db = await openDb();
    try {
      const tx = db.transaction("meta", "readwrite");
      const store = tx.objectStore("meta");
      const current = (await reqAsPromise(store.get(id))) as ShelfEntry | undefined;
      if (!current) throw new Error("书架中没有这本书");
      const next: ShelfEntry = { ...current, isNew: false };
      store.put(next);
      await txDone(tx);
      return next;
    } finally {
      db.close();
    }
  }

  async setBookmarks(id: string, bookmarks: Bookmark[]): Promise<ShelfEntry> {
    const db = await openDb();
    try {
      const tx = db.transaction("meta", "readwrite");
      const store = tx.objectStore("meta");
      const current = (await reqAsPromise(store.get(id))) as ShelfEntry | undefined;
      if (!current) throw new Error("书架中没有这本书");
      const next: ShelfEntry = { ...current, bookmarks };
      store.put(next);
      await txDone(tx);
      return next;
    } finally {
      db.close();
    }
  }

  async setNotes(id: string, notes: ReaderNote[]): Promise<ShelfEntry> {
    const normalized = normalizeReaderNotes(notes);
    if (normalized.length !== notes.length || hasDuplicateReaderNoteIds(normalized)) {
      throw new Error("笔记数据无效或包含重复 ID，已拒绝保存");
    }
    const db = await openDb();
    try {
      const tx = db.transaction("meta", "readwrite");
      const store = tx.objectStore("meta");
      const current = (await reqAsPromise(store.get(id))) as ShelfEntry | undefined;
      if (!current) throw new Error("书架中没有这本书");
      const next: ShelfEntry = { ...current, notes: normalized };
      store.put(next);
      await txDone(tx);
      return next;
    } finally {
      db.close();
    }
  }

  async relink(): Promise<ShelfEntry> {
    throw new Error("浏览器预览不支持重新定位本地源文件");
  }

  async replacePortableRecords(
    records: LibraryRecord[],
    organization?: LibraryOrganization,
  ): Promise<PortableRecordsImportResult> {
    const db = await openDb();
    try {
      const tx = db.transaction(["meta", "organization"], "readwrite");
      const store = tx.objectStore("meta");
      const current = (await reqAsPromise(store.getAll())) as ShelfEntry[];
      const byHash = new Map(
        current
          .filter((entry) => typeof entry.contentHash === "string")
          .map((entry) => [entry.contentHash as string, entry]),
      );
      const next = records.map((record): ShelfEntry => {
        const local = byHash.get(record.contentHash);
        return {
          ...record,
          id: local?.id ?? record.contentHash,
          fileSize: local?.fileSize ?? 0,
          coverMime: local?.coverMime ?? "",
          available: local ? local.available !== false : false,
          notes: normalizeReaderNotes(record.notes),
        };
      });
      for (const entry of next) store.put(entry);
      if (organization) {
        const orgStore = tx.objectStore("organization");
        const existing = await reqAsPromise<OrganizationEnvelope | undefined>(orgStore.get("current"));
        const envelope = existing ?? {
          deviceId: typeof crypto !== "undefined" && typeof crypto.randomUUID === "function"
            ? crypto.randomUUID()
            : "00000000-0000-4000-8000-000000000000",
          counter: 0,
          state: emptyOrganization(),
        };
        orgStore.put(mergeIntoEnvelope(validateEnvelope(envelope), organization), "current");
      }
      await txDone(tx);
      return { entries: next, skippedBookCount: 0, skippedBooks: [] };
    } finally {
      db.close();
    }
  }

  async readThumbnail(): Promise<ThumbnailAsset | null> {
    return null;
  }

  async writeThumbnail(): Promise<void> {}

  async deleteThumbnail(): Promise<void> {}

  async deleteBook(id: string): Promise<void> {
    const db = await openDb();
    try {
      const entry = await reqAsPromise<ShelfEntry | undefined>(db.transaction("meta").objectStore("meta").get(id));
      await purgeBookCaches([entry?.contentHash ?? id, id]);
      const tx = db.transaction(["meta", "books", "covers"], "readwrite");
      tx.objectStore("meta").delete(id);
      tx.objectStore("books").delete(id);
      tx.objectStore("covers").delete(id);
      await txDone(tx);
    } finally {
      db.close();
    }
  }

  async getOrganization(): Promise<LibraryOrganization> {
    const db = await openDb();
    try {
      const tx = db.transaction("organization", "readonly");
      const existing = await reqAsPromise<OrganizationEnvelope | undefined>(
        tx.objectStore("organization").get("current"),
      );
      if (existing) {
        return validateEnvelope(existing).state;
      }
    } finally {
      db.close();
    }
    const dbWrite = await openDb();
    try {
      const tx = dbWrite.transaction("organization", "readwrite");
      const store = tx.objectStore("organization");
      const existing = await reqAsPromise<OrganizationEnvelope | undefined>(
        store.get("current"),
      );
      if (existing) {
        return validateEnvelope(existing).state;
      }
      const initial: OrganizationEnvelope = {
        deviceId: typeof crypto !== "undefined" && typeof crypto.randomUUID === "function"
          ? crypto.randomUUID()
          : "00000000-0000-4000-8000-000000000000",
        counter: 0,
        state: emptyOrganization(),
      };
      store.put(initial, "current");
      await txDone(tx);
      return initial.state;
    } finally {
      dbWrite.close();
    }
  }

  async applyOrganization(command: OrganizationCommand): Promise<LibraryOrganization> {
    return this.writeOrganization((envelope, knownHashes) => {
      const next = applyCommand(envelope, command, knownHashes);
      return { envelope: next, value: next.state };
    });
  }

  async commitDirectoryPlacementBatch(batch: DirectoryPlacementBatch): Promise<DirectoryPlacementBatchResult> {
    return this.writeOrganization((envelope, knownHashes) => {
      const applied = applyDirectoryPlacementBatch(envelope, batch, knownHashes);
      return { envelope: applied.envelope, value: applied.result };
    });
  }

  private async writeOrganization<T>(
    compute: (envelope: OrganizationEnvelope, knownHashes: ReadonlySet<string>) => { envelope: OrganizationEnvelope; value: T },
  ): Promise<T> {
    const db = await openDb();
    try {
      const tx = db.transaction(["meta", "organization"], "readwrite");
      const metaStore = tx.objectStore("meta");
      const orgStore = tx.objectStore("organization");

      let envelope = await reqAsPromise<OrganizationEnvelope | undefined>(
        orgStore.get("current"),
      );
      if (!envelope) {
        envelope = {
          deviceId: typeof crypto !== "undefined" && typeof crypto.randomUUID === "function"
            ? crypto.randomUUID()
            : "00000000-0000-4000-8000-000000000000",
          counter: 0,
          state: emptyOrganization(),
        };
      } else {
        envelope = validateEnvelope(envelope);
      }

      const allEntries = (await reqAsPromise(metaStore.getAll())) as ShelfEntry[];
      const knownHashes = new Set<string>();
      for (const entry of allEntries) {
        const hash =
          typeof entry.contentHash === "string" && entry.contentHash.length > 0
            ? entry.contentHash
            : typeof entry.id === "string" && /^[a-f0-9]{64}$/i.test(entry.id)
            ? entry.id
            : undefined;
        if (hash) {
          knownHashes.add(hash.toLowerCase());
        }
      }

      let computed: { envelope: OrganizationEnvelope; value: T };
      try {
        computed = compute(envelope, knownHashes);
      } catch (error) {
        try { tx.abort(); } catch { /* already finished */ }
        throw error;
      }
      orgStore.put(computed.envelope, "current");
      await txDone(tx);
      return computed.value;
    } finally {
      db.close();
    }
  }

  async mergeOrganization(incoming: LibraryOrganization): Promise<LibraryOrganization> {
    const validatedIncoming = validateOrganization(incoming);
    const db = await openDb();
    try {
      const tx = db.transaction("organization", "readwrite");
      const orgStore = tx.objectStore("organization");

      let envelope = await reqAsPromise<OrganizationEnvelope | undefined>(
        orgStore.get("current"),
      );
      if (!envelope) {
        envelope = {
          deviceId: typeof crypto !== "undefined" && typeof crypto.randomUUID === "function"
            ? crypto.randomUUID()
            : "00000000-0000-4000-8000-000000000000",
          counter: 0,
          state: emptyOrganization(),
        };
      } else {
        envelope = validateEnvelope(envelope);
      }

      const nextEnvelope = mergeIntoEnvelope(envelope, validatedIncoming);
      orgStore.put(nextEnvelope, "current");
      await txDone(tx);
      return nextEnvelope.state;
    } finally {
      db.close();
    }
  }
}
