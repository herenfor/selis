import { portableSchemaVersion } from "../../core/portableState/portable-state-types";
/**
 * CP-I ShelfStore facade over the portable v3 repository.
 *
 * Local byte/cover/thumbnail/binding operations stay on the existing
 * ShelfStore implementation. Portable metadata, progress, annotations and
 * organization are projected from the repository; the local store remains the
 * visibility/binding authority so a deleted local binding never resurrects a
 * portable record into the shelf.
 */
import type { BookReviewValue } from "../../core/bookReview/types";
import type {
  Bookmark,
  LinkedImportBatchResult,
  NoteEditContext,
  PortableProgressSelection,
  PortableRecordsImportResult,
  ShelfEntry,
  ShelfProgressPatch,
  ShelfSaveInput,
  ShelfSaveResult,
  ShelfStore,
} from "../shelf";
import {
  normalizeNoteColor,
  normalizeNoteContent,
  type NoteColor,
  type ReaderNote,
} from "../notes";
import type { LibraryRecord } from "../libraryArchive";
import type { LibraryOrganization } from "../libraryOrganization";
import type { DirectoryPlacementBatch, DirectoryPlacementBatchResult } from "../folderImport/placementBatch";
import type { ThumbnailAsset } from "../thumbnail";
import {
  legacyLocatorFromReadingFields,
  modernChapterStartLocator,
  modernMediaLocator,
  modernTextLocator,
  portableBookFromLegacySource,
} from "../../core/portableState/legacy";
import { annotationDisplayVersion } from "../../core/portableState/projection";
import type {
  BookmarkValue,
  Locator,
  NoteValue,
  PortableBook,
  PortableStateV3,
  ProgressValue,
} from "../../core/portableState/portable-state-types";
import { sameJsonValue, visibleVersions, type Stamp, type Version } from "../../core/portableState/portable-register-core";
import { planLegacyShelfMigration } from "./legacyShelf";
import { bookCatalogStore, mergeCatalogIntoEntries } from "../shelf/bookCatalogStore";
import { projectBookmarkAnnotation, projectShelfEntriesFromState, projectShelfEntry } from "./projection";
import { PortableStateError } from "./service";
import type { PortableActivationResult, PortableMergeOptions, PortableStateDataService } from "./dataService";
import type { ArchiveClient } from "../../core/selectiveArchive";
import { OwnedProgressSessions, type ProgressLease } from "./ownedProgressSessions";
import type { ProgressRuntimeStatus } from "./progressRuntimeGate";
import type { ConfirmedProgressWrite } from "../checkpointProgressRepair";
import { ProgressWriteUnconfirmed } from "../checkpointProgressRepair";
import { confirmedWrittenStamp } from "../progressOpenOrder";

const HASH_RE = /^[0-9a-f]{64}$/;
const TEXT_PROFILE = "visible-codepoints-no-whitespace-v1" as const;


function hashForLocalEntry(entry: Pick<ShelfEntry, "id" | "contentHash">): string | null {
  const candidates = [entry.contentHash, entry.id];
  for (const candidate of candidates) {
    if (typeof candidate === "string" && HASH_RE.test(candidate)) return candidate;
  }
  return null;
}

function mediaTag(value: unknown): "img" | "svg" | "video" | null {
  return value === "img" || value === "svg" || value === "video" ? value : null;
}

interface ReadingFields {
  readonly spineIndex: number;
  readonly page: number;
  readonly anchorIndex: number | null;
  readonly anchorRatio: number | null;
  readonly anchorTextOffset?: number | null;
  readonly anchorTextSnippet?: string | null;
  readonly mediaAnchor?: { readonly index: number; readonly tag: string; readonly signature: string; readonly ratio: number } | null;
}

function legacyLocatorFromFields(fields: ReadingFields): Locator {
  return legacyLocatorFromReadingFields({
    spineIndex: fields.spineIndex,
    page: fields.page,
    anchorIndex: fields.anchorIndex,
    anchorRatio: fields.anchorRatio,
    anchorTextOffset: fields.anchorTextOffset ?? null,
    anchorTextSnippet: fields.anchorTextSnippet ?? null,
    mediaAnchor: fields.mediaAnchor ?? null,
  });
}

function locatorFromReadingFields(fields: ReadingFields, chapterPath?: string | null): Locator {
  const media = fields.mediaAnchor;
  const tag = media ? mediaTag(media.tag) : null;
  if (chapterPath) {
    if (
      fields.anchorTextOffset !== undefined &&
      fields.anchorTextOffset !== null &&
      fields.anchorTextSnippet
    ) {
      return modernTextLocator({
        chapterPath,
        spineIndexHint: fields.spineIndex,
        offset: fields.anchorTextOffset,
        snippet: fields.anchorTextSnippet,
      });
    }
    if (media && tag) {
      return modernMediaLocator({
        chapterPath,
        spineIndexHint: fields.spineIndex,
        signature: media.signature,
        indexHint: media.index,
        tag,
        ratio: media.ratio,
      });
    }
    // B-237: no text/media identity is not proof of the chapter start. A real
    // mid-chapter element anchor or page keeps its version 0 fields, as the
    // legacy migration does; only a genuine start becomes chapter-start.
    const elementAnchor = fields.anchorIndex !== null && Number.isSafeInteger(fields.anchorIndex) && fields.anchorIndex >= 0;
    if (elementAnchor || fields.page > 0) {
      try {
        return legacyLocatorFromFields(fields);
      } catch {
        // Unparseable legacy fields: the modern start is still a valid record.
      }
    }
    return modernChapterStartLocator(chapterPath, fields.spineIndex);
  }
  return legacyLocatorFromFields(fields);
}

function bookmarkValueFromBookmark(input: Bookmark, fallbackChapterPath?: string | null): BookmarkValue {
  return {
    locator: locatorFromReadingFields(
      {
        spineIndex: input.spineIndex,
        page: input.page,
        anchorIndex: input.anchorIndex,
        anchorRatio: input.anchorRatio,
        anchorTextOffset: input.anchorTextOffset ?? null,
        anchorTextSnippet: input.anchorTextSnippet ?? null,
        mediaAnchor: input.mediaAnchor ?? null,
      },
      input.chapterPath ?? fallbackChapterPath ?? null,
    ),
    text: input.text,
    createdAtMs: input.createdAtMs,
  };
}

function noteValueFromNote(input: ReaderNote): NoteValue {
  return {
    chapterPath: input.chapterPath,
    spineIndexHint: input.spineIndex,
    textProfile: TEXT_PROFILE,
    startTextOffset: input.startTextOffset,
    endTextOffset: input.endTextOffset,
    startTextSnippet: input.startTextSnippet,
    endTextSnippet: input.endTextSnippet,
    selectedText: input.selectedText,
    content: normalizeNoteContent(input.content),
    ...(input.style === undefined ? {} : { style: input.style }),
    ...(input.color === undefined
      ? {}
      : { color: normalizeNoteColor(input.color) as NoteColor }),
    createdAtMs: input.createdAtMs,
  };
}

export function progressValueFromPatch(patch: ShelfProgressPatch): ProgressValue {
  return {
    locator: locatorFromReadingFields({
      spineIndex: patch.spineIndex,
      page: patch.page,
      anchorIndex: patch.anchorIndex,
      anchorRatio: patch.anchorRatio,
      anchorTextOffset: patch.anchorTextOffset,
      anchorTextSnippet: patch.anchorTextSnippet,
      mediaAnchor: patch.mediaAnchor ?? null,
    }, patch.chapterPath ?? null),
    progressPctHint: Math.round(patch.progressPct),
  };
}

function totalAnnotations(book: PortableBook): number {
  return Object.keys(book.bookmarks).length + Object.keys(book.notes).length;
}

async function buildMigrationBooks(
  entries: readonly ShelfEntry[],
  data: PortableStateDataService,
): Promise<{ books: Record<string, PortableBook>; localEntryIds: Record<string, string>; annotations: number }> {
  const plan = planLegacyShelfMigration(entries, {});
  const books: Record<string, PortableBook> = {};
  const localEntryIds: Record<string, string> = {};
  let annotations = 0;
  for (const ready of plan.ready) {
    const stamp: Stamp = await data.reserveStamps(1);
    const migrated = portableBookFromLegacySource(ready.source, stamp);
    books[migrated.contentHash] = migrated.book;
    localEntryIds[migrated.contentHash] = migrated.localEntryId;
    annotations += totalAnnotations(migrated.book);
  }
  return { books, localEntryIds, annotations };
}

function stateWithBooks(
  books: Record<string, PortableBook>,
  organization: LibraryOrganization,
): PortableStateV3 {
  return { schemaVersion: portableSchemaVersion(books, organization), books, organization };
}

function hasBook(state: PortableStateV3, hash: string | null): boolean {
  return hash !== null && state.books[hash] !== undefined;
}

/**
 * Web migration needs the same service caller; native reaches the Rust
 * `portable_state_activate` command through `data.activate`.
 */
export async function activatePortableShelfStore(
  legacy: ShelfStore,
  data: PortableStateDataService,
): Promise<PortableActivationResult> {
  if (data.activate) return data.activate();

  // Ensure the legacy organization envelope exists and is reused as the
  // installation identity in the shared browser database.
  const organization = await legacy.getOrganization();
  const state = await data.snapshot();
  const localEntries = await legacy.list();

  const hasLocalHashes = localEntries.some((entry) => hashForLocalEntry(entry) !== null);
  if (Object.keys(state.books).length > 0 || !hasLocalHashes) {
    return {
      status: Object.keys(state.books).length > 0 ? "already-migrated" : "fresh",
      books: Object.keys(state.books).length,
      annotations: Object.values(state.books).reduce((sum, book) => sum + totalAnnotations(book), 0),
    };
  }

  const migrated = await buildMigrationBooks(localEntries, data);
  if (Object.keys(migrated.books).length === 0) {
    return { status: "fresh", books: 0, annotations: 0 };
  }
  await data.mergeValidatedState(stateWithBooks(migrated.books, organization), {
    migrationMark: "shelf-store-v1",
  });
  return {
    status: "migrated",
    books: Object.keys(migrated.books).length,
    annotations: migrated.annotations,
  };
}

interface ObservedAnnotationIds {
  bookmarks: Set<string>;
  notes: Set<string>;
}

interface ProgressReadingSessionValue {
  bookHash: string;
  readId: string;
  basisId: string;
  chosenStamp: Stamp | null;
  invalid: boolean;
  repositoryGeneration: string;
  localEntry: ShelfEntry;
  bookSnapshot: PortableBook;
  bookMissing: boolean;
}

export class PortableShelfStore implements ShelfStore {
  private readonly progressSessions = new OwnedProgressSessions<ProgressReadingSessionValue>();
  private readonly compatibilityProgressLeases = new Map<string, ProgressLease>();
  private readonly observedAnnotationIds = new Map<string, ObservedAnnotationIds>();
  private readonly localEntriesById = new Map<string, ShelfEntry>();
  private readonly localIdByHash = new Map<string, string>();
  private localCacheEpoch = 0;

  constructor(
    private readonly legacy: ShelfStore,
    private readonly data: PortableStateDataService,
  ) {}

  private cacheLocalEntry(entry: ShelfEntry): void {
    this.localCacheEpoch += 1;
    const previous = this.localEntriesById.get(entry.id);
    if (previous) {
      const previousHash = hashForLocalEntry(previous);
      if (
        previousHash === hashForLocalEntry(entry) &&
        ((!entry.richMeta && previous.richMeta) ||
          (!entry.tags && previous.tags) ||
          (entry.readingStatus === undefined && previous.readingStatus !== undefined))
      ) {
        entry = {
          ...entry,
          richMeta: entry.richMeta ?? previous.richMeta,
          tags: entry.tags ?? previous.tags,
          readingStatus: entry.readingStatus !== undefined ? entry.readingStatus : previous.readingStatus,
        };
      }
      if (previousHash && this.localIdByHash.get(previousHash) === entry.id) {
        this.localIdByHash.delete(previousHash);
      }
    }
    this.localEntriesById.set(entry.id, entry);
    const hash = hashForLocalEntry(entry);
    if (hash) {
      this.localIdByHash.set(hash, entry.id);
    }
  }

  private cacheLocalEntries(entries: readonly ShelfEntry[]): void {
    this.localCacheEpoch += 1;
    this.localEntriesById.clear();
    this.localIdByHash.clear();
    for (const entry of entries) {
      this.localEntriesById.set(entry.id, entry);
      const hash = hashForLocalEntry(entry);
      if (hash) {
        this.localIdByHash.set(hash, entry.id);
      }
    }
  }

  private evictLocalEntry(id: string): void {
    this.localCacheEpoch += 1;
    const target = this.cachedLocalEntryFor(id);
    if (target) {
      const hash = hashForLocalEntry(target);
      if (hash && this.localIdByHash.get(hash) === target.id) {
        this.localIdByHash.delete(hash);
      }
      this.localEntriesById.delete(target.id);
    }
    this.localEntriesById.delete(id);
    if (this.localIdByHash.get(id) === (target?.id ?? id)) {
      this.localIdByHash.delete(id);
    }
  }

  private cachedLocalEntryFor(id: string): ShelfEntry | undefined {
    const direct = this.localEntriesById.get(id);
    if (direct) return direct;
    const mappedId = this.localIdByHash.get(id);
    return mappedId !== undefined ? this.localEntriesById.get(mappedId) : undefined;
  }

  private async cacheLegacyResult(promise: Promise<ShelfEntry>): Promise<ShelfEntry> {
    const entry = await promise;
    this.cacheLocalEntry(entry);
    return entry;
  }

  private async readSnapshot(hash: string): Promise<PortableBook> {
    const read = await this.data.read({ bookHash: hash });
    const book = read.book;
    await this.data.release({ readId: read.readId }).catch(() => undefined);
    if (!book) throw new Error("可移植资料库中没有这本书");
    return book;
  }

  private async localEntries(): Promise<ShelfEntry[]> {
    const epoch = this.localCacheEpoch;
    const [local, catalog] = await Promise.all([this.legacy.list(), bookCatalogStore.list(this)]);
    const entries = mergeCatalogIntoEntries(local, catalog);
    // 并发写/删已推进缓存代数时拒绝用迟到的旧列表快照覆盖缓存，避免复活已删条目。
    if (this.localCacheEpoch === epoch) {
      this.cacheLocalEntries(entries);
    }
    return entries;
  }

  private async localEntryFor(id: string): Promise<ShelfEntry | undefined> {
    const cached = this.cachedLocalEntryFor(id);
    if (cached) return cached;
    const entries = await this.localEntries();
    return entries.find((entry) => entry.id === id || entry.contentHash === id);
  }

  async readProgressEntryForOpen(id: string): Promise<ShelfEntry> {
    const entries = await this.localEntries();
    const local = entries.find((entry) => entry.id === id || entry.contentHash === id);
    if (!local) {
      throw Object.assign(new Error("书架中没有这本书"), {
        code: "shelf-record-missing", recordsCount: entries.length, targetFound: false,
      });
    }
    const hash = hashForLocalEntry(local);
    if (!hash) return local;
    return projectShelfEntry(hash, await this.readSnapshot(hash), local);
  }

  private async hashForId(id: string): Promise<string | null> {
    const entry = await this.localEntryFor(id);
    return entry ? hashForLocalEntry(entry) : null;
  }

  /** Merge one local row into v3 without replacing existing portable state. */
  private async mergeEntries(
    entries: readonly ShelfEntry[],
    organization?: LibraryOrganization,
    options: PortableMergeOptions = {},
  ): Promise<number> {
    const current = await this.data.snapshot();
    const missing = entries.filter((entry) => {
      const hash = hashForLocalEntry(entry);
      return hash !== null && !hasBook(current, hash);
    });
    if (missing.length === 0) return 0;
    const built = await buildMigrationBooks(missing, this.data);
    if (Object.keys(built.books).length === 0) return 0;
    await this.data.mergeValidatedState(
      stateWithBooks(built.books, organization ?? await this.data.getOrganization()),
      options,
    );
    return Object.keys(built.books).length;
  }

  /** One book's state; a repository without a cheap whole snapshot reads just this book. */
  private async bookState(hash: string): Promise<PortableBook | undefined> {
    if (this.data.bookSnapshot) return this.data.bookSnapshot(hash);
    const read = await this.data.read({ bookHash: hash });
    try {
      return read.book ?? undefined;
    } finally {
      await this.data.release({ readId: read.readId }).catch(() => undefined);
    }
  }

  private syncActiveSessionAnnotations(hash: string, book: PortableBook, localId?: string): void {
    const resolvedId = localId ?? this.localIdByHash.get(hash);
    if (!resolvedId) return;
    const activeLease = this.progressSessions.current(resolvedId);
    if (!activeLease) return;
    const activeSession = this.progressSessions.payload(activeLease);
    if (!activeSession || activeSession.bookHash !== hash) return;
    activeSession.bookSnapshot = {
      ...book,
      progress: activeSession.bookSnapshot.progress,
    };
  }

  private async currentProjectedEntry(hash: string): Promise<ShelfEntry> {
    const local = await this.localEntryFor(hash);
    const book = await this.bookState(hash);
    if (!book) {
      if (!local) throw new Error("资料库与本地绑定中都不存在这本书");
      return local;
    }
    this.syncActiveSessionAnnotations(hash, book, local?.id);
    if (!local) {
      // An archive-imported "waiting for source" row has no byte binding yet.
      return { ...projectShelfEntry(hash, book, undefined), id: hash, available: false };
    }
    return projectShelfEntry(hash, book, local);
  }

  async list(): Promise<ShelfEntry[]> {
    const [localEntries, state, visibleHashes] = await Promise.all([
      this.localEntries(),
      this.data.snapshot(),
      this.data.listLocalVisibleHashes().catch(() => [] as readonly string[]),
    ]);
    const visible = new Set(visibleHashes);
    const localHashes = new Set<string>();
    for (const entry of localEntries) {
      const hash = hashForLocalEntry(entry);
      if (hash) localHashes.add(hash);
    }
    const projected = projectShelfEntriesFromState(state, localEntries)
      .filter((entry) => {
        const hash = entry.contentHash ?? entry.id;
        return localHashes.has(hash) || visible.has(hash);
      })
      .map((entry) => {
        const hash = entry.contentHash ?? entry.id;
        if (!localHashes.has(hash) && visible.has(hash)) {
          return { ...entry, id: hash, fileSize: 0, coverMime: "", available: false } as ShelfEntry;
        }
        return entry;
      });
    const localOnly = localEntries.filter((entry) => {
      const hash = hashForLocalEntry(entry);
      return hash === null || !hasBook(state, hash);
    });
    // Local-only rows include pending-hash records and they remain visible in
    // the legacy path until hashing can supply identity.
    return [...projected, ...localOnly];
  }

  async save(input: ShelfSaveInput): Promise<ShelfSaveResult> {
    const result = await this.legacy.save(input);
    this.cacheLocalEntry(result.entry);
    // Duplicate imports may be legacy rows that never entered v3.
    await this.mergeEntries([result.entry]);
    const hash = hashForLocalEntry(result.entry);
    if (!hash) return result;
    return { ...result, entry: await this.currentProjectedEntry(hash) };
  }

  async importPaths(paths: string[], copyToLibrary?: boolean): Promise<LinkedImportBatchResult> {
    const batch = await this.legacy.importPaths(paths, copyToLibrary);
    const records = mergeCatalogIntoEntries(
      batch.results
        .filter((item) => item.record && (item.status === "saved" || item.status === "duplicate"))
        .map((item) => item.record!),
      await bookCatalogStore.list(this),
    );
    for (const record of records) {
      this.cacheLocalEntry(record);
    }
    if (records.length > 0) await this.mergeEntries(records);
    const projected = new Map<string, ShelfEntry>();
    for (const record of records) {
      const hash = hashForLocalEntry(record);
      if (!hash || projected.has(hash)) continue;
      projected.set(hash, await this.currentProjectedEntry(hash));
    }
    return {
      results: batch.results.map((item) => {
        if (!item.record) return item;
        const hash = hashForLocalEntry(item.record);
        const entry = hash ? projected.get(hash) : undefined;
        return entry ? { ...item, record: entry } : item;
      }),
    };
  }

  async importRecords(records: ShelfEntry[]): Promise<ShelfEntry[]> {
    if (records.length === 0) return [];
    records = mergeCatalogIntoEntries(records, await bookCatalogStore.list(this));
    for (const record of records) {
      this.cacheLocalEntry(record);
    }
    await this.mergeEntries(records);
    const state = await this.data.snapshot();
    return records.map((record) => {
      const hash = hashForLocalEntry(record);
      return hash ? projectShelfEntry(hash, state.books[hash], record) : record;
    });
  }

  private async observeBookAnnotations(id: string): Promise<void> {
    // Capture what this open session has actually seen. Later whole-array
    // bookmark/note calls may only tombstone ids from this observed set;
    // background-merged annotations never disappear as a stale-array side
    // effect.
    try {
      const hash = await this.hashForId(id);
      if (hash) {
        const book = await this.readSnapshot(hash);
        this.observedAnnotationIds.set(hash, {
          bookmarks: new Set(Object.keys(book.bookmarks)),
          notes: new Set(Object.keys(book.notes)),
        });
      }
    } catch {
      // Local binding/bytes remain readable; the repository may be between
      // migration attempts. Deletion safety falls back to the read snapshot.
    }
  }

  async readBook(id: string): Promise<Uint8Array> {
    await this.observeBookAnnotations(id);
    return this.legacy.readBook(id);
  }

  async openPdf(id: string) {
    if (!this.legacy.openPdf) throw new Error("PDF 请在普通原生书架中打开");
    await this.observeBookAnnotations(id);
    return this.legacy.openPdf(id);
  }

  async openArchive(id: string, textEncoding?: string): Promise<ArchiveClient> {
    await this.observeBookAnnotations(id);
    const create = this.legacy.openArchive?.bind(this.legacy);
    if (!create) throw new Error("当前书库后端不支持按需归档读取");
    return create(id, textEncoding);
  }

  async readCover(id: string): Promise<Uint8Array | null> {
    return this.legacy.readCover(id);
  }

  async setContentHash(id: string, contentHash: string): Promise<ShelfEntry> {
    const entry = await this.legacy.setContentHash(id, contentHash);
    this.cacheLocalEntry(entry);
    await this.mergeEntries([entry]);
    const hash = hashForLocalEntry(entry);
    if (!hash) return entry;
    return this.currentProjectedEntry(hash);
  }

  private async releaseProgressValue(value: ProgressReadingSessionValue): Promise<void> {
    let firstError: unknown;
    try {
      await this.data.release({ basisId: value.basisId });
    } catch (error) {
      firstError = error;
    }
    try {
      await this.data.release({ readId: value.readId });
    } catch (error) {
      if (firstError === undefined) firstError = error;
    }
    if (firstError !== undefined) throw firstError;
  }

  /**
   * Prepare a candidate against one repository read/adopt pair. The caller
   * owns it until activation; a failed operation closes only its candidate.
   */
  async prepareProgressSession(
    id: string,
    selection: PortableProgressSelection,
  ): Promise<ProgressLease> {
    const entry = await this.localEntryFor(id);
    if (!entry) throw new Error("书架中没有这本书");
    const hash = hashForLocalEntry(entry);
    if (!hash) throw new Error("这本书尚未取得内容指纹，无法建立可移植阅读进度会话");
    const status = await this.data.runtimeStatus();
    if (!status.repositoryReady) {
      throw new Error("阅读资料服务尚未就绪，请重试；书籍没有因此被删除");
    }
    return this.progressSessions.prepare(id, async () => {
      const read = await this.data.read({ bookHash: hash });
      if (!read.book) {
        await this.data.release({ readId: read.readId }).catch(() => undefined);
        throw new Error("可移植资料库中没有这本书");
      }
      try {
        const adopted = await this.data.adopt({
          readId: read.readId,
          entity: { bookHash: hash, kind: "progress" },
          selection,
        });
        return {
          bookHash: hash,
          readId: read.readId,
          basisId: adopted.basisId,
          chosenStamp: selection.kind === "chosen" ? selection.stamp : null,
          invalid: false,
          repositoryGeneration: status.repositoryGeneration,
          localEntry: entry,
          bookSnapshot: read.book,
          bookMissing: false,
        };
      } catch (error) {
        await this.data.release({ readId: read.readId }).catch(() => undefined);
        throw error;
      }
    }, (value) => this.releaseProgressValue(value));
  }

  /**
   * ER-0139: the reader picked one of several concurrent progress versions.
   * Supersede exactly the versions that were shown with the picked value, so
   * the same choice is not asked on every open. Returns the single resulting
   * version, or null when the repository no longer holds exactly the shown
   * versions (an unseen version arrived); the caller then opens with a
   * one-off "chosen" basis as before and nothing unseen is discarded.
   */
  async resolveProgressChoice(
    id: string,
    chosen: Version<ProgressValue>,
    shown: readonly Stamp[],
  ): Promise<Version<ProgressValue> | null> {
    const entry = await this.localEntryFor(id);
    const hash = entry ? hashForLocalEntry(entry) : null;
    if (!hash) return null;
    const read = await this.data.read({ bookHash: hash });
    try {
      const current = visibleVersions(read.book?.progress.versions ?? []);
      const key = (stamp: Stamp) => `${stamp.deviceId}:${stamp.counter}`;
      const shownKeys = new Set(shown.map(key));
      if (current.length !== shownKeys.size || !current.every((version) => shownKeys.has(key(version.stamp)))
          || !shownKeys.has(key(chosen.stamp))) {
        return null;
      }
      const adopted = await this.data.adopt({
        readId: read.readId,
        entity: { bookHash: hash, kind: "progress" },
        selection: { kind: "shown-all" },
      });
      try {
        const result = await this.data.write({
          basisId: adopted.basisId,
          intent: "resolve",
          value: chosen.value,
          updatedAtMs: Math.max(Date.now(), chosen.updatedAtMs),
        });
        const versions = (result.state as { readonly versions: readonly Version<ProgressValue>[] }).versions;
        return versions.length === 1 ? versions[0] : null;
      } finally {
        await this.data.release({ basisId: adopted.basisId }).catch(() => undefined);
      }
    } finally {
      await this.data.release({ readId: read.readId }).catch(() => undefined);
    }
  }

  activateProgressSession(lease: ProgressLease): void {
    this.progressSessions.activate(lease);
  }

  progressSessionBookHash(lease: ProgressLease): string | undefined {
    return this.progressSessions.payload(lease)?.bookHash;
  }

  progressSessionChosenStamp(lease: ProgressLease): Stamp | null | undefined {
    return this.progressSessions.payload(lease)?.chosenStamp;
  }

  private progressSessionInvalidForCompat(lease: ProgressLease): boolean {
    return this.progressSessions.payload(lease)?.invalid === true;
  }

  progressSessionRepositoryGeneration(lease: ProgressLease): string | undefined {
    return this.progressSessions.payload(lease)?.repositoryGeneration;
  }

  hasProgressSession(lease: ProgressLease): boolean {
    return this.progressSessions.has(lease);
  }

  async closeProgressLease(lease: ProgressLease): Promise<void> {
    await this.progressSessions.close(lease);
  }

  private async rebindProgressSessionValue(session: ProgressReadingSessionValue): Promise<void> {
    await this.data.release({ basisId: session.basisId }).catch(() => undefined);
    await this.data.release({ readId: session.readId }).catch(() => undefined);
    const read = await this.data.read({ bookHash: session.bookHash });
    if (!read.book) {
      await this.data.release({ readId: read.readId }).catch(() => undefined);
      session.invalid = true;
      session.bookMissing = true;
      return;
    }
    session.bookMissing = false;
    session.bookSnapshot = read.book;
    const cachedLocal = this.cachedLocalEntryFor(session.localEntry.id) ?? this.cachedLocalEntryFor(session.bookHash);
    if (cachedLocal) session.localEntry = cachedLocal;
    const selection: PortableProgressSelection = session.chosenStamp
      ? { kind: "chosen", stamp: session.chosenStamp }
      : { kind: "empty" };
    try {
      const adopted = await this.data.adopt({
        readId: read.readId,
        entity: { bookHash: session.bookHash, kind: "progress" },
        selection,
      });
      session.readId = read.readId;
      session.basisId = adopted.basisId;
      session.invalid = false;
      const status = await this.data.runtimeStatus();
      if (status.repositoryReady) session.repositoryGeneration = status.repositoryGeneration;
    } catch (error) {
      await this.data.release({ readId: read.readId }).catch(() => undefined);
      if (error instanceof PortableStateError &&
          (error.code === "stale-basis" || error.code === "stale-choice" || error.code === "invalid-choice")) {
        session.invalid = true;
        return;
      }
      throw error;
    }
  }

  async rebindProgressSession(lease: ProgressLease): Promise<void> {
    await this.progressSessions.run(lease, async (session) => {
      await this.rebindProgressSessionValue(session);
      if (session.invalid) throw new ProgressWriteUnconfirmed("progress-needs-choice");
    });
  }

  async updateProgressForSession(
    lease: ProgressLease,
    patch: ShelfProgressPatch,
  ): Promise<ConfirmedProgressWrite<ShelfEntry>> {
    return this.progressSessions.run(lease, async (session) => {
      if (session.invalid) {
        return { status: "unconfirmed", code: "progress-needs-choice" } as const;
      }
      const value = progressValueFromPatch(patch);
      const updatedAtMs = Math.max(patch.lastReadAtMs, Date.now());
      try {
        const basisId = session.basisId;
        const result = await this.data.write({
          basisId,
          intent: "auto",
          value,
          updatedAtMs,
        });
        session.basisId = result.nextBasisId;
        if (result.status === "written") {
          // Match this transaction's written version by value + write time.
          // Never infer the displayed stamp from a UI projection that may have
          // merged a different branch.
          session.chosenStamp = confirmedWrittenStamp(
            result.state.versions as readonly Version<ProgressValue>[], value, updatedAtMs,
          );
        }
        const local = this.cachedLocalEntryFor(session.localEntry.id) ?? session.localEntry;
        session.localEntry = local;
        session.bookSnapshot = {
          ...session.bookSnapshot,
          progress: result.state as PortableBook["progress"],
        };
        const entry = projectShelfEntry(session.bookHash, session.bookSnapshot, local);
        return { status: "saved", entry, shownStamp: session.chosenStamp } as const;
      } catch (error) {
        if (
          error instanceof PortableStateError &&
          (error.code === "stale-basis" || error.code === "stale-choice")
        ) {
          await this.rebindProgressSessionValue(session);
          return {
            status: "unconfirmed",
            code: session.invalid ? "progress-needs-choice" : "progress-write-interrupted",
          } as const;
        }
        throw error;
      }
    });
  }

  /** Compatibility wrapper for callers that still use book IDs internally. */
  async beginProgressSession(id: string, selection: PortableProgressSelection): Promise<void> {
    const lease = await this.prepareProgressSession(id, selection);
    this.activateProgressSession(lease);
    this.compatibilityProgressLeases.set(id, lease);
  }

  async closeProgressSession(id: string): Promise<void> {
    const lease = this.compatibilityProgressLeases.get(id);
    if (!lease) return;
    this.compatibilityProgressLeases.delete(id);
    await this.closeProgressLease(lease);
  }

  async updateProgress(id: string, patch: ShelfProgressPatch): Promise<ShelfEntry> {
    const lease = this.compatibilityProgressLeases.get(id);
    if (lease) {
      const wasInvalid = this.progressSessionInvalidForCompat(lease);
      const result = await this.updateProgressForSession(lease, patch);
      if (result.status === "saved") return result.entry;
      const isInvalid = this.progressSessionInvalidForCompat(lease);
      if (isInvalid && wasInvalid) {
        throw new PortableStateError("stale-basis", "进度基线已过期，请关闭并重新打开书籍");
      }
      // Compatibility path only: a first-rebind failure may return the current
      // projection as before. Product writers must use updateProgressForSession
      // and must not infer saved status from this wrapper.
      const session = this.progressSessions.payload(lease);
      if (session) {
        if (session.bookMissing) {
          throw new PortableStateError("deleted-entity", "可移植资料库中没有这本书");
        }
        const local = this.cachedLocalEntryFor(session.localEntry.id) ?? session.localEntry;
        session.localEntry = local;
        return projectShelfEntry(session.bookHash, session.bookSnapshot, local);
      }
      const entry = await this.localEntryFor(id);
      const hash = entry ? hashForLocalEntry(entry) : null;
      if (!hash) {
        return entry ?? this.cacheLegacyResult(this.legacy.updateProgress(id, patch));
      }
      return this.currentProjectedEntry(hash);
    }
    const entry = await this.localEntryFor(id);
    if (!entry) throw new Error("书架中没有这本书");
    const hash = hashForLocalEntry(entry);
    if (!hash) return this.cacheLegacyResult(this.legacy.updateProgress(id, patch));
    throw new Error("阅读进度会话未开始");
  }

  /** Reset reading progress to page 1 via portable v3 Reset intent, keeping all annotations. */
  async resetProgress(id: string): Promise<ShelfEntry> {
    const entry = await this.localEntryFor(id);
    if (!entry) throw new Error("书架中没有这本书");
    const hash = hashForLocalEntry(entry);
    if (!hash) {
      return this.cacheLegacyResult(this.legacy.updateProgress(id, {
        lastReadAtMs: 0,
        spineIndex: 0,
        page: 0,
        progressPct: 0,
        anchorIndex: null,
        anchorRatio: null,
        anchorTextOffset: null,
        anchorTextSnippet: null,
        mediaAnchor: null,
        chapterPath: null,
      }));
    }
    const read = await this.data.read({ bookHash: hash });
    try {
      if (!read.book) throw new Error("可移植资料库中没有这本书");
      const adopted = await this.data.adopt({
        readId: read.readId,
        entity: { bookHash: hash, kind: "progress" },
        selection: { kind: "shown-all" },
      });
      try {
        await this.data.write({
          basisId: adopted.basisId,
          intent: "reset",
          value: null,
          updatedAtMs: Date.now(),
        });
      } finally {
        await this.data.release({ basisId: adopted.basisId }).catch(() => undefined);
      }
    } finally {
      await this.data.release({ readId: read.readId }).catch(() => undefined);
    }
    return this.currentProjectedEntry(hash);
  }

  async markOpened(id: string): Promise<ShelfEntry> {
    const entry = await this.legacy.markOpened(id);
    this.cacheLocalEntry(entry);
    const hash = hashForLocalEntry(entry);
    if (!hash) return entry;
    return this.currentProjectedEntry(hash);
  }

  private async writeAnnotation(
    readId: string,
    entity: { bookHash: string; kind: "bookmark" | "note"; id: string },
    stamp: Stamp,
    value: BookmarkValue | NoteValue,
    updatedAtMs: number,
  ): Promise<void> {
    const adopted = await this.data.adopt({ readId, entity, selection: { kind: "chosen", stamp } });
    let basisId = adopted.basisId;
    try {
      const result = await this.data.write({
        basisId,
        intent: "edit",
        value,
        updatedAtMs,
      });
      basisId = result.nextBasisId;
    } finally {
      await this.data.release({ basisId }).catch(() => undefined);
    }
  }

  async createBookmark(id: string, bookmark: Bookmark): Promise<ShelfEntry> {
    const hash = await this.hashForId(id);
    if (!hash) {
      const current = await this.localEntryFor(id);
      return this.cacheLegacyResult(this.legacy.setBookmarks(id, [...(current?.bookmarks ?? []), bookmark]));
    }
    const created = await this.data.createAnnotation({
      bookHash: hash,
      kind: "bookmark",
      id: bookmark.id,
      value: bookmarkValueFromBookmark(bookmark),
      updatedAtMs: Math.max(bookmark.createdAtMs, Date.now()),
    });
    await this.data.release({ basisId: created.nextBasisId }).catch(() => undefined);
    return this.currentProjectedEntry(hash);
  }

  async deleteBookmark(id: string, bookmarkId: string): Promise<ShelfEntry> {
    const hash = await this.hashForId(id);
    if (!hash) {
      const current = await this.localEntryFor(id);
      return this.cacheLegacyResult(
        this.legacy.setBookmarks(id, (current?.bookmarks ?? []).filter((bookmark) => bookmark.id !== bookmarkId)),
      );
    }
    await this.data.deleteAnnotation({ entity: { bookHash: hash, kind: "bookmark", id: bookmarkId } });
    return this.currentProjectedEntry(hash);
  }

  async createNote(id: string, note: ReaderNote): Promise<ShelfEntry> {
    const hash = await this.hashForId(id);
    if (!hash) {
      const current = await this.localEntryFor(id);
      return this.cacheLegacyResult(this.legacy.setNotes(id, [...(current?.notes ?? []), note]));
    }
    const created = await this.data.createAnnotation({
      bookHash: hash,
      kind: "note",
      id: note.id,
      value: noteValueFromNote(note),
      updatedAtMs: Math.max(note.createdAtMs, note.updatedAtMs ?? note.createdAtMs),
    });
    await this.data.release({ basisId: created.nextBasisId }).catch(() => undefined);
    return this.currentProjectedEntry(hash);
  }

  /** B2: read/adopt the displayed note version once and keep the context. */
  async beginNoteEdit(
    id: string,
    noteId: string,
    chosenStamp: Stamp,
  ): Promise<NoteEditContext | null> {
    const hash = await this.hashForId(id);
    if (!hash) return null;
    const read = await this.data.read({ bookHash: hash });
    if (!read.book) {
      await this.data.release({ readId: read.readId }).catch(() => undefined);
      throw new Error("可移植资料库中没有这本书");
    }
    const entity = { bookHash: hash, kind: "note" as const, id: noteId };
    try {
      const adopted = await this.data.adopt({
        readId: read.readId,
        entity,
        selection: { kind: "chosen", stamp: chosenStamp },
      });
      return { readId: read.readId, basisId: adopted.basisId };
    } catch (error) {
      await this.data.release({ readId: read.readId }).catch(() => undefined);
      throw error;
    }
  }

  /** B2: write through the editor's adopted basis only. */
  async writeNoteEdit(id: string, note: ReaderNote, context: NoteEditContext): Promise<ShelfEntry> {
    const hash = await this.hashForId(id);
    if (!hash) throw new Error("笔记编辑上下文缺少内容指纹");
    const result = await this.data.write({
      basisId: context.basisId,
      intent: "edit",
      value: noteValueFromNote(note),
      updatedAtMs: Math.max(note.createdAtMs, note.updatedAtMs ?? note.createdAtMs),
    });
    if (result.nextBasisId !== context.basisId) context.basisId = result.nextBasisId;
    return this.currentProjectedEntry(hash);
  }

  async endNoteEdit(context: NoteEditContext): Promise<void> {
    await this.data.release({ basisId: context.basisId }).catch(() => undefined);
    await this.data.release({ readId: context.readId }).catch(() => undefined);
  }

  async deleteNote(id: string, noteId: string): Promise<ShelfEntry> {
    const hash = await this.hashForId(id);
    if (!hash) {
      const current = await this.localEntryFor(id);
      return this.cacheLegacyResult(
        this.legacy.setNotes(id, (current?.notes ?? []).filter((note) => note.id !== noteId)),
      );
    }
    await this.data.deleteAnnotation({ entity: { bookHash: hash, kind: "note", id: noteId } });
    return this.currentProjectedEntry(hash);
  }

  async writeBookReview(id: string, review: BookReviewValue | null): Promise<ShelfEntry> {
    const hash = await this.hashForId(id);
    if (!hash) throw new Error("这本书尚未取得内容指纹，无法保存评价");
    if (!this.data.writeBookReview) throw new Error("当前书库后端不支持保存书籍评价");
    await this.data.writeBookReview({ bookHash: hash, review });
    return this.currentProjectedEntry(hash);
  }

  async setBookmarks(id: string, bookmarks: Bookmark[]): Promise<ShelfEntry> {
    const hash = await this.hashForId(id);
    if (!hash) return this.cacheLegacyResult(this.legacy.setBookmarks(id, bookmarks));
    return this.syncAnnotations(hash, "bookmark", bookmarks, (bookmark, current) => {
      // A projected bookmark carries the original locator (including legacy
      // hints). Don't turn a projection round-trip into a location edit.
      const value = bookmarkValueFromBookmark(bookmark);
      let locator = value.locator;
      if (current && "locator" in current.value) {
        const projected = projectBookmarkAnnotation(bookmark.id, { versions: [{ ...current, value: current.value }] });
        if (projected && sameJsonValue(locator, bookmarkValueFromBookmark(projected).locator)) locator = current.value.locator;
      }
      return { value: { ...value, locator }, updatedAtMs: Math.max(bookmark.createdAtMs, Date.now()) };
    });
  }

  async setNotes(id: string, notes: ReaderNote[]): Promise<ShelfEntry> {
    const hash = await this.hashForId(id);
    if (!hash) return this.cacheLegacyResult(this.legacy.setNotes(id, notes));
    return this.syncAnnotations(hash, "note", notes, (note) => ({
      value: noteValueFromNote(note),
      updatedAtMs: Math.max(note.createdAtMs, note.updatedAtMs ?? note.createdAtMs),
    }));
  }

  private async syncAnnotations<T extends { id: string }>(
    hash: string,
    kind: "bookmark" | "note",
    items: T[],
    encode: (item: T, current: Version<BookmarkValue | NoteValue> | null) => {
      value: BookmarkValue | NoteValue;
      updatedAtMs: number;
    },
  ): Promise<ShelfEntry> {
    const read = await this.data.read({ bookHash: hash });
    try {
      if (!read.book) throw new Error("可移植资料库中没有这本书");
      const key = kind === "bookmark" ? "bookmarks" : "notes";
      const annotations = read.book[key];
      const observed = this.observedAnnotationIds.get(hash) ?? {
        bookmarks: new Set(Object.keys(read.book.bookmarks)),
        notes: new Set(Object.keys(read.book.notes)),
      };
      const incoming = new Set(items.map(({ id }) => id));
      for (const item of items) {
        const entity = { bookHash: hash, kind, id: item.id };
        const annotation = annotations[item.id];
        if (annotation?.deleted) continue;
        const current = annotation ? annotationDisplayVersion<BookmarkValue | NoteValue>(annotation) : null;
        const { value, updatedAtMs } = encode(item, current);
        if (!current) {
          const { nextBasisId } = await this.data.createAnnotation({ ...entity, value, updatedAtMs });
          await this.data.release({ basisId: nextBasisId }).catch(() => undefined);
        } else if (!sameJsonValue(current.value, value)) {
          await this.writeAnnotation(read.readId, entity, current.stamp, value, updatedAtMs);
        }
      }
      for (const id of observed[key]) {
        if (!incoming.has(id) && annotations[id] && !annotations[id].deleted) {
          await this.data.deleteAnnotation({ entity: { bookHash: hash, kind, id } });
        }
      }
      this.observedAnnotationIds.set(hash, { ...observed, [key]: incoming });
    } finally {
      await this.data.release({ readId: read.readId }).catch(() => undefined);
    }
    return this.currentProjectedEntry(hash);
  }

  async relink(id: string, sourcePath: string): Promise<ShelfEntry> {
    const entry = await this.legacy.relink(id, sourcePath);
    this.cacheLocalEntry(entry);
    await this.mergeEntries([entry]);
    // R4 short fix: relinking returns the v3 projection for this hash, so a
    // rebound book never opens with the legacy JSON's stale position.
    const hash = hashForLocalEntry(entry);
    if (!hash) return entry;
    return this.currentProjectedEntry(hash);
  }

  async replacePortableRecords(records: LibraryRecord[], organization?: LibraryOrganization): Promise<PortableRecordsImportResult> {
    // R3: the repository merges records, missing entities, organization and
    // local waiting-for-source visibility in one transaction. Do not touch the
    // legacy whole-record array first.
    const merged = await this.data.mergeLegacyRecords({ records, ...(organization ? { organization } : {}) });
    const skippedBooks = [...(merged.skippedBooks ?? [])];
    return {
      entries: await this.list(),
      skippedBookCount: merged.skippedBookCount ?? skippedBooks.length,
      skippedBooks,
    };
  }

  async readThumbnail(contentHash: string, mime?: string): Promise<ThumbnailAsset | null> {
    return this.legacy.readThumbnail(contentHash, mime);
  }

  async writeThumbnail(contentHash: string, asset: ThumbnailAsset): Promise<void> {
    await this.legacy.writeThumbnail(contentHash, asset);
    const cached = this.cachedLocalEntryFor(contentHash);
    if (cached && cached.thumbnailMime !== asset.mime) {
      this.cacheLocalEntry({ ...cached, thumbnailMime: asset.mime });
    }
  }

  async deleteThumbnail(contentHash: string): Promise<void> {
    await this.legacy.deleteThumbnail(contentHash);
    const cached = this.cachedLocalEntryFor(contentHash);
    if (cached && cached.thumbnailMime !== undefined) {
      const { thumbnailMime: _removed, ...rest } = cached;
      this.cacheLocalEntry(rest);
    }
  }

  deletableSources(ids: string[]): Promise<string[]> {
    return this.legacy.deletableSources?.(ids) ?? Promise.resolve([]);
  }

  async deleteBook(id: string, deleteSourceFiles = false): Promise<void | string[]> {
    // Archive entries without a legacy row are projected with their hash as the ID.
    const hash = this.data.purgeLocalBooks ? (await this.hashForId(id)) ?? hashForLocalEntry({ id }) : null;
    const skippedFiles = await this.legacy.deleteBook(id, deleteSourceFiles);
    this.evictLocalEntry(id);
    if (hash) await this.data.purgeLocalBooks?.([hash]);
    return skippedFiles;
  }

  async deleteBooks(ids: string[], deleteSourceFiles = false): Promise<void | string[]> {
    if (this.legacy.deleteBooks) {
      const skippedFiles = await this.legacy.deleteBooks(ids, deleteSourceFiles);
      for (const id of ids) this.evictLocalEntry(id);
      return skippedFiles;
    }
    for (const id of ids) await this.deleteBook(id, deleteSourceFiles);
  }

  async runtimeStatus(): Promise<ProgressRuntimeStatus> {
    return this.data.runtimeStatus();
  }

  async getOrganization(): Promise<LibraryOrganization> {
    return this.data.getOrganization();
  }

  async applyOrganization(command: Parameters<ShelfStore["applyOrganization"]>[0]): Promise<LibraryOrganization> {
    return this.data.applyOrganization(command);
  }

  async mergeOrganization(incoming: LibraryOrganization): Promise<LibraryOrganization> {
    return this.data.mergeOrganization(incoming);
  }

  async commitDirectoryPlacementBatch(batch: DirectoryPlacementBatch): Promise<DirectoryPlacementBatchResult> {
    if (!this.data.commitDirectoryPlacementBatch) {
      // Native directory jobs commit placement in the backend; never emulate it with separate writes.
      throw new Error("当前存储后端不支持网页目录归档");
    }
    return this.data.commitDirectoryPlacementBatch(batch);
  }
}
