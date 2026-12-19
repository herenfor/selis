import { invoke } from "@tauri-apps/api/core";
import { readEpubRichMetadata } from "../../core/book";
import type { BookRichMetadata } from "../../core/types";
import { safeLocalStorage } from "../../platform/safeLocalStorage";
import { getShelfStore, isTauriEnv } from "../shelf";
import type { ManualReadingStatus, ShelfEntry, ShelfStore } from "./types";

export type { ManualReadingStatus } from "./types";

export interface BookCatalogEntry {
  metaVersion: number;
  richMeta?: BookRichMetadata;
  tags: string[];
  readingStatus?: ManualReadingStatus | null;
}

export type BookCatalog = Record<string, BookCatalogEntry>;
export type TagEditMode = "set" | "add" | "remove";
const CURRENT_META_VERSION = 1;
const META = "selis:book-meta:";
const TAGS = "selis:book-tags:";
const STATUS = "selis:book-status:";

export function mergeCatalogIntoEntries(entries: readonly ShelfEntry[], catalog: BookCatalog): ShelfEntry[] {
  return entries.map((entry) => {
    const row = catalog[entry.contentHash ?? entry.id];
    // A scan can finish after the user has edited (or cleared) tags or readingStatus.
    return row
      ? {
          ...entry,
          richMeta: row.richMeta,
          tags: entry.tags ?? row.tags,
          readingStatus: entry.readingStatus !== undefined ? entry.readingStatus : (row.readingStatus ?? null),
        }
      : entry;
  });
}

function read<T>(key: string, fallback: T): T {
  const raw = safeLocalStorage.getItem(key);
  try { return raw ? JSON.parse(raw) : fallback; } catch { return fallback; }
}

function webEntry(hash: string): BookCatalogEntry {
  return {
    ...read(META + hash, { metaVersion: 0 }),
    tags: read(TAGS + hash, []),
    readingStatus: read<ManualReadingStatus | null>(STATUS + hash, null),
  };
}

function saveWebMetadata(hash: string, richMeta?: BookRichMetadata): BookCatalogEntry {
  const meta = { metaVersion: CURRENT_META_VERSION, richMeta };
  safeLocalStorage.setItem(META + hash, JSON.stringify(meta));
  return { ...meta, tags: read(TAGS + hash, []), readingStatus: read<ManualReadingStatus | null>(STATUS + hash, null) };
}

function purgeWeb(hashes: ReadonlySet<string>): void {
  if (isTauriEnv()) return;
  for (const hash of hashes) {
    safeLocalStorage.removeItem(META + hash);
    safeLocalStorage.removeItem(TAGS + hash);
    safeLocalStorage.removeItem(STATUS + hash);
  }
}

async function list(store = getShelfStore()): Promise<BookCatalog> {
  if (isTauriEnv()) return invoke("book_catalog_list", { sessionId: store.privateSessionId });
  const catalog: BookCatalog = {};
  for (const key of safeLocalStorage.keys()) {
    if (!key.startsWith(META) && !key.startsWith(TAGS) && !key.startsWith(STATUS)) continue;
    const hash = key.slice(key.lastIndexOf(":") + 1);
    catalog[hash] ??= webEntry(hash);
  }
  return catalog;
}

async function setTags(hashes: string[], mode: TagEditMode, tags: string[], store = getShelfStore()): Promise<Record<string, string[]>> {
  if (isTauriEnv()) return invoke("book_catalog_set_tags", { sessionId: store.privateSessionId, hashes, mode, tags });
  const edits = new Set(tags.map((t) => Array.from(t.trim()).slice(0, 32).join("")).filter(Boolean));
  const updated: Record<string, string[]> = {};
  for (const hash of hashes) {
    const current = read<string[]>(TAGS + hash, []);
    const next = mode === "set" ? [...edits] : mode === "add" ? [...new Set([...current, ...edits])]
      : current.filter((t) => !edits.has(t));
    updated[hash] = next.slice(0, 32);
    safeLocalStorage.setItem(TAGS + hash, JSON.stringify(updated[hash]));
  }
  return updated;
}

async function setReadingStatus(hashes: string[], status: ManualReadingStatus | null, store = getShelfStore())
  : Promise<Record<string, ManualReadingStatus | null>> {
  if (isTauriEnv()) return invoke("book_catalog_set_reading_status", { sessionId: store.privateSessionId, hashes, status });
  const updated: Record<string, ManualReadingStatus | null> = {};
  for (const hash of hashes) {
    if (status) safeLocalStorage.setItem(STATUS + hash, JSON.stringify(status));
    else safeLocalStorage.removeItem(STATUS + hash);
    updated[hash] = status;
  }
  return updated;
}

async function refreshMetadata(hashes?: string[], onlyMissing = false, store: ShelfStore = getShelfStore()): Promise<BookCatalog> {
  if (isTauriEnv()) return invoke("book_catalog_refresh_metadata", { sessionId: store.privateSessionId, hashes, onlyMissing });
  const selected = hashes && new Set(hashes);
  const updated: BookCatalog = {};
  for (const entry of await store.list()) {
    const hash = entry.contentHash ?? entry.id;
    if (!/\.epub$/i.test(entry.fileName) || entry.available === false) continue;
    if (selected ? !selected.has(hash) : onlyMissing && webEntry(hash).metaVersion >= CURRENT_META_VERSION) continue;
    try {
      const rich = await readEpubRichMetadata(await store.readBook(entry.id));
      updated[hash] = saveWebMetadata(hash, rich);
    } catch { /* 缺失或无法解析的书不影响其余书籍。 */ }
  }
  return updated;
}

export const bookCatalogStore = { list, setTags, setReadingStatus, refreshMetadata, saveWebMetadata, purgeWeb };
