// Shelf storage implementations: lazy browser IndexedDB fallback and native Tauri linked library.

import { invoke } from "@tauri-apps/api/core";
import { createNativeArchiveClient as createNativeLinkedArchiveClient } from "../../platform/nativeArchiveClient";
import { selisProtocolOrigin } from "../../platform/selisProtocol";
import { hasDuplicateReaderNoteIds, normalizeReaderNotes } from "../notes";
import type { ArchiveClient } from "../../core/selectiveArchive";
import type { LibraryRecord } from "../libraryArchive";
import type { ThumbnailAsset } from "../thumbnail";
import type { DirectoryPlacementBatch, DirectoryPlacementBatchResult } from "../folderImport/placementBatch";
import type { ReaderNote } from "../notes";
import type { LibraryOrganization, OrganizationCommand } from "../libraryOrganization";
import type {
  ShelfStore,
  ShelfEntry,
  ShelfSaveInput,
  ShelfSaveResult,
  LinkedImportBatchResult,
  ShelfProgressPatch,
  Bookmark,
  PortableRecordsImportResult,
} from "./types";
import { normalizeShelfEntryTextAnchors } from "./entries";
import { purgeBookCaches } from "./purgeBookCaches";

export const DB_NAME = "epub-reader-shelf";
export const DB_VERSION = 3;

type BrowserIndexedDbShelfStore = import("../portableState/browserIndexedDbShelfStore").BrowserIndexedDbShelfStore;

export async function openDb(): Promise<IDBDatabase> {
  const { openDb: openBrowserDb } = await import("../portableState/browserIndexedDbShelfStore");
  return openBrowserDb();
}

export class IndexedDbShelfStore implements ShelfStore {
  private instancePromise: Promise<BrowserIndexedDbShelfStore> | null = null;

  private impl(): Promise<BrowserIndexedDbShelfStore> {
    if (!this.instancePromise) {
      this.instancePromise = import("../portableState/browserIndexedDbShelfStore")
        .then(({ BrowserIndexedDbShelfStore }) => new BrowserIndexedDbShelfStore())
        .catch((error) => {
          this.instancePromise = null;
          throw error;
        });
    }
    return this.instancePromise;
  }

  async list(): Promise<ShelfEntry[]> {
    return (await this.impl()).list();
  }

  async save(input: ShelfSaveInput): Promise<ShelfSaveResult> {
    return (await this.impl()).save(input);
  }

  async importPaths(): Promise<LinkedImportBatchResult> {
    return (await this.impl()).importPaths();
  }

  async readBook(id: string): Promise<Uint8Array> {
    return (await this.impl()).readBook(id);
  }

  async readCover(id: string): Promise<Uint8Array | null> {
    return (await this.impl()).readCover(id);
  }

  async setContentHash(id: string, contentHash: string): Promise<ShelfEntry> {
    return (await this.impl()).setContentHash(id, contentHash);
  }

  async updateProgress(id: string, patch: ShelfProgressPatch): Promise<ShelfEntry> {
    return (await this.impl()).updateProgress(id, patch);
  }

  async markOpened(id: string): Promise<ShelfEntry> {
    return (await this.impl()).markOpened(id);
  }

  async setBookmarks(id: string, bookmarks: Bookmark[]): Promise<ShelfEntry> {
    return (await this.impl()).setBookmarks(id, bookmarks);
  }

  async setNotes(id: string, notes: ReaderNote[]): Promise<ShelfEntry> {
    return (await this.impl()).setNotes(id, notes);
  }

  async relink(): Promise<ShelfEntry> {
    return (await this.impl()).relink();
  }

  async replacePortableRecords(
    records: LibraryRecord[],
    organization?: LibraryOrganization,
  ): Promise<PortableRecordsImportResult> {
    return (await this.impl()).replacePortableRecords(records, organization);
  }

  async readThumbnail(): Promise<ThumbnailAsset | null> {
    return null;
  }

  async writeThumbnail(): Promise<void> {}

  async deleteThumbnail(): Promise<void> {}

  async deleteBook(id: string): Promise<void> {
    return (await this.impl()).deleteBook(id);
  }

  async getOrganization(): Promise<LibraryOrganization> {
    return (await this.impl()).getOrganization();
  }

  async applyOrganization(command: OrganizationCommand): Promise<LibraryOrganization> {
    return (await this.impl()).applyOrganization(command);
  }

  async commitDirectoryPlacementBatch(batch: DirectoryPlacementBatch): Promise<DirectoryPlacementBatchResult> {
    return (await this.impl()).commitDirectoryPlacementBatch(batch);
  }

  async mergeOrganization(incoming: LibraryOrganization): Promise<LibraryOrganization> {
    return (await this.impl()).mergeOrganization(incoming);
  }
}

// ---- Tauri 链接式实现（仅保存源路径绑定，不复制 EPUB 正文） ----

export class TauriShelfStore implements ShelfStore {
  async list(): Promise<ShelfEntry[]> {
    const entries = await invoke<ShelfEntry[]>("linked_library_list_records");
    return entries.map(normalizeShelfEntryTextAnchors);
  }

  async save(): Promise<ShelfSaveResult> {
    throw new Error("桌面版必须通过源文件路径导入，不能复制 EPUB 到应用目录");
  }

  async importPaths(paths: string[], copyToLibrary = false): Promise<LinkedImportBatchResult> {
    return invoke<LinkedImportBatchResult>("linked_library_import_paths", { paths, copyToLibrary });
  }

  async readBook(id: string): Promise<Uint8Array> {
    const buf = await invoke<ArrayBuffer>("linked_library_read_source_raw", {
      contentHash: id,
    });
    return new Uint8Array(buf);
  }

  async openPdf(id: string) {
    const { openPdfSource } = await import("../../core/pdf/range");
    return openPdfSource(id);
  }

  async openArchive(id: string, textEncoding?: string): Promise<ArchiveClient> {
    return createNativeLinkedArchiveClient(
      id,
      invoke,
      undefined,
      textEncoding,
      true,
      selisProtocolOrigin(),
    );
  }

  async readCover(id: string): Promise<Uint8Array | null> {
    const buf = await invoke<ArrayBuffer>("linked_library_read_cover_raw", {
      contentHash: id,
    });
    return buf.byteLength > 0 ? new Uint8Array(buf) : null;
  }

  async setContentHash(id: string, contentHash: string): Promise<ShelfEntry> {
    if (id !== contentHash) throw new Error("链接式书库的 ID 必须等于内容指纹");
    const entry = (await this.list()).find((item) => item.id === id);
    if (!entry) throw new Error("书架中没有这本书");
    return entry;
  }

  async updateProgress(id: string, patch: ShelfProgressPatch): Promise<ShelfEntry> {
    return invoke<ShelfEntry>("linked_library_update_progress", {
      contentHash: id,
      lastReadAtMs: patch.lastReadAtMs,
      spineIndex: patch.spineIndex,
      page: patch.page,
      progressPct: patch.progressPct,
      anchorIndex: patch.anchorIndex,
      anchorRatio: patch.anchorRatio,
      anchorTextOffset: patch.anchorTextOffset,
      anchorTextSnippet: patch.anchorTextSnippet,
      mediaAnchor: patch.mediaAnchor ?? null,
    });
  }

  async markOpened(id: string): Promise<ShelfEntry> {
    return invoke<ShelfEntry>("linked_library_mark_opened", { contentHash: id });
  }

  async setBookmarks(id: string, bookmarks: Bookmark[]): Promise<ShelfEntry> {
    return invoke<ShelfEntry>("linked_library_update_bookmarks", {
      contentHash: id,
      bookmarks,
    });
  }

  async setNotes(id: string, notes: ReaderNote[]): Promise<ShelfEntry> {
    const normalized = normalizeReaderNotes(notes);
    if (normalized.length !== notes.length || hasDuplicateReaderNoteIds(normalized)) {
      throw new Error("笔记数据无效或包含重复 ID，已拒绝保存");
    }
    return invoke<ShelfEntry>("linked_library_update_notes", {
      contentHash: id,
      notes: normalized,
    });
  }

  async relink(id: string, sourcePath: string): Promise<ShelfEntry> {
    return invoke<ShelfEntry>("linked_library_relink", {
      contentHash: id,
      sourcePath,
    });
  }

  async replacePortableRecords(records: LibraryRecord[], organization?: LibraryOrganization): Promise<PortableRecordsImportResult> {
    const entries = await invoke<ShelfEntry[]>("linked_library_replace_records", { records });
    if (organization) await this.mergeOrganization(organization);
    return { entries, skippedBookCount: 0, skippedBooks: [] };
  }

  async readThumbnail(contentHash: string, mime?: string): Promise<ThumbnailAsset | null> {
    const buf = await invoke<ArrayBuffer>("linked_library_thumbnail_read", { contentHash });
    if (buf.byteLength === 0) return null;
    return { bytes: new Uint8Array(buf), mime: mime || "image/webp" };
  }

  async writeThumbnail(contentHash: string, asset: ThumbnailAsset): Promise<void> {
    await invoke("linked_library_thumbnail_write_raw", asset.bytes, {
      headers: {
        "x-content-hash": contentHash,
        "x-thumbnail-mime": asset.mime,
      },
    });
  }

  async deleteThumbnail(contentHash: string): Promise<void> {
    await invoke("linked_library_thumbnail_delete", { contentHash });
  }

  async deletableSources(ids: string[]): Promise<string[]> {
    return invoke("linked_library_deletable_sources", { contentHashes: ids });
  }

  async deleteBook(id: string, deleteSourceFiles = false): Promise<string[]> {
    await purgeBookCaches([id]);
    return invoke("linked_library_delete_record", { contentHash: id, deleteSourceFiles });
  }

  async deleteBooks(ids: string[], deleteSourceFiles = false): Promise<string[]> {
    await purgeBookCaches(ids);
    return invoke("linked_library_delete_records", { contentHashes: ids, deleteSourceFiles });
  }

  async getOrganization(): Promise<LibraryOrganization> {
    return invoke<LibraryOrganization>("linked_library_get_organization");
  }

  async applyOrganization(command: OrganizationCommand): Promise<LibraryOrganization> {
    return invoke<LibraryOrganization>("linked_library_apply_organization", { command });
  }

  async mergeOrganization(incoming: LibraryOrganization): Promise<LibraryOrganization> {
    return invoke<LibraryOrganization>("linked_library_merge_organization", { incoming });
  }
}
