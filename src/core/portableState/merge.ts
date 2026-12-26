import { portableSchemaVersion } from "./portable-state-types";
/**
 * Shared v3 merge helpers.
 *
 * These functions assume both inputs were produced by the strict parser or by
 * the repository; they do not parse untrusted JSON by themselves. The counter
 * scanner deliberately observes the RAW pre-merge state so a tombstone cannot
 * hide an edit counter.
 */
import { mergeOrganization, type LibraryOrganization, type Register } from "../libraryOrganization";
import {
  compareStamp,
  compareJsonValue,
  mergeAnnotation,
  mergeVersions,
  type Annotation,
  type Json,
  type Stamp,
  type Version,
} from "./portable-register-core";
import type {
  BookMetadata,
  PortableBook,
  PortablePreferences,
  PortableReadingActivity,
  PortableStateV3,
  ReadingActivityBucket,
} from "./portable-state-types";
import { maximumReceivedCounter } from "./portable-write-core";

/**
 * Same deterministic rule as the existing organization registers:
 * larger `(counter, deviceId ASCII)` wins, with a stable value tie-break.
 */
export function mergeRegister<T extends Json>(a: Register<T>, b: Register<T>): Register<T> {
  const order = compareStamp(a.stamp, b.stamp) || compareJsonValue(a.value, b.value);
  return order >= 0 ? a : b;
}

function mergeAnnotations<T extends Json>(
  a: Annotation<T> | undefined,
  b: Annotation<T> | undefined,
): Annotation<T> | undefined {
  if (!a) return b;
  if (!b) return a;
  return mergeAnnotation(a, b);
}

export function mergePortableBook(a: PortableBook, b: PortableBook): PortableBook {
  const bookmarks: Record<string, Annotation<PortableBook["bookmarks"][string] extends Annotation<infer V> ? V : never>> = {};
  const bookmarkIds = new Set([...Object.keys(a.bookmarks), ...Object.keys(b.bookmarks)]);
  for (const id of bookmarkIds) {
    const merged = mergeAnnotations(a.bookmarks[id], b.bookmarks[id]);
    if (merged) bookmarks[id] = merged;
  }

  const notes: Record<string, Annotation<PortableBook["notes"][string] extends Annotation<infer V> ? V : never>> = {};
  const noteIds = new Set([...Object.keys(a.notes), ...Object.keys(b.notes)]);
  for (const id of noteIds) {
    const merged = mergeAnnotations(a.notes[id], b.notes[id]);
    if (merged) notes[id] = merged;
  }

  const review =
    a.review && b.review
      ? (mergeRegister(a.review as Register<Json>, b.review as Register<Json>) as PortableBook["review"])
      : (a.review ?? b.review);

  return {
    metadata: mergeRegister(a.metadata, b.metadata) as Register<BookMetadata>,
    progress: { versions: mergeVersions(a.progress.versions, b.progress.versions) },
    bookmarks: bookmarks as PortableBook["bookmarks"],
    notes: notes as PortableBook["notes"],
    ...(review === undefined ? {} : { review }),
  };
}

function copyBookmarks(value: PortableBook["bookmarks"]): PortableBook["bookmarks"] {
  const out: Record<string, Annotation<PortableBook["bookmarks"][string] extends Annotation<infer V> ? V : never>> = {};
  for (const [id, annotation] of Object.entries(value)) {
    out[id] = annotation.deleted ? { versions: [], deleted: annotation.deleted } : { versions: [...annotation.versions] };
  }
  return out as PortableBook["bookmarks"];
}

function copyNotes(value: PortableBook["notes"]): PortableBook["notes"] {
  const out: Record<string, Annotation<PortableBook["notes"][string] extends Annotation<infer V> ? V : never>> = {};
  for (const [id, annotation] of Object.entries(value)) {
    out[id] = annotation.deleted ? { versions: [], deleted: annotation.deleted } : { versions: [...annotation.versions] };
  }
  return out as PortableBook["notes"];
}

function mergePreferences(a: PortablePreferences | undefined, b: PortablePreferences | undefined): PortablePreferences | undefined {
  if (!a) return b;
  if (!b) return a;
  return { ...a, ...b };
}

export interface PortableStateMergeOptions {
  /** Preferences are never applied implicitly; import UI must opt in explicitly. */
  readonly applyPreferences?: boolean;
}

function mergeReadingActivityBucket(a: ReadingActivityBucket, b: ReadingActivityBucket): ReadingActivityBucket {
  const hours: Record<string, number> = {};
  for (const [hour, seconds] of Object.entries(a.hours ?? {})) {
    hours[hour] = seconds;
  }
  for (const [hour, seconds] of Object.entries(b.hours ?? {})) {
    hours[hour] = Math.max(hours[hour] ?? 0, seconds);
  }
  const firstMinute =
    a.firstMinute !== undefined && b.firstMinute !== undefined
      ? Math.min(a.firstMinute, b.firstMinute)
      : (a.firstMinute ?? b.firstMinute);
  const lastMinute =
    a.lastMinute !== undefined && b.lastMinute !== undefined
      ? Math.max(a.lastMinute, b.lastMinute)
      : (a.lastMinute ?? b.lastMinute);
  return {
    seconds: Math.max(a.seconds, b.seconds),
    ...(Object.keys(hours).length === 0 ? {} : { hours }),
    ...(firstMinute === undefined ? {} : { firstMinute }),
    ...(lastMinute === undefined ? {} : { lastMinute }),
  };
}

export function mergeReadingActivity(
  a: PortableReadingActivity | undefined,
  b: PortableReadingActivity | undefined,
): PortableReadingActivity | undefined {
  if (!a && !b) return undefined;
  const out: Record<string, Record<string, Record<string, ReadingActivityBucket>>> = {};
  const deviceIds = new Set([...Object.keys(a ?? {}), ...Object.keys(b ?? {})]);
  for (const deviceId of deviceIds) {
    const datesA = a?.[deviceId];
    const datesB = b?.[deviceId];
    const dateKeys = new Set([...Object.keys(datesA ?? {}), ...Object.keys(datesB ?? {})]);
    const datesOut: Record<string, Record<string, ReadingActivityBucket>> = {};
    for (const dateKey of dateKeys) {
      const booksA = datesA?.[dateKey];
      const booksB = datesB?.[dateKey];
      const hashes = new Set([...Object.keys(booksA ?? {}), ...Object.keys(booksB ?? {})]);
      const booksOut: Record<string, ReadingActivityBucket> = {};
      for (const hash of hashes) {
        const bucketA = booksA?.[hash];
        const bucketB = booksB?.[hash];
        if (bucketA && bucketB) booksOut[hash] = mergeReadingActivityBucket(bucketA, bucketB);
        else if (bucketA) booksOut[hash] = mergeReadingActivityBucket(bucketA, bucketA);
        else if (bucketB) booksOut[hash] = mergeReadingActivityBucket(bucketB, bucketB);
      }
      if (Object.keys(booksOut).length > 0) datesOut[dateKey] = booksOut;
    }
    if (Object.keys(datesOut).length > 0) out[deviceId] = datesOut;
  }
  return Object.keys(out).length > 0 ? out : undefined;
}

export function mergePortableState(
  local: PortableStateV3,
  incoming: PortableStateV3,
  options: PortableStateMergeOptions = {},
): PortableStateV3 {
  const books: Record<string, PortableBook> = {};
  const hashes = new Set([...Object.keys(local.books), ...Object.keys(incoming.books)]);
  for (const hash of hashes) {
    const a = local.books[hash];
    const b = incoming.books[hash];
    if (a && b) books[hash] = mergePortableBook(a, b);
    else if (a) books[hash] = { metadata: a.metadata, progress: { versions: [...a.progress.versions] }, bookmarks: copyBookmarks(a.bookmarks), notes: copyNotes(a.notes), ...(a.review === undefined ? {} : { review: a.review }) };
    else if (b) books[hash] = { metadata: b.metadata, progress: { versions: [...b.progress.versions] }, bookmarks: copyBookmarks(b.bookmarks), notes: copyNotes(b.notes), ...(b.review === undefined ? {} : { review: b.review }) };
  }

  const organization: LibraryOrganization = mergeOrganization(local.organization, incoming.organization);
  const preferences = options.applyPreferences
    ? mergePreferences(local.preferences, incoming.preferences)
    : local.preferences;
  const readingActivity = mergeReadingActivity(local.readingActivity, incoming.readingActivity);
  return {
    schemaVersion: portableSchemaVersion(books, organization, readingActivity),
    books,
    organization,
    ...(preferences === undefined ? {} : { preferences }),
    ...(readingActivity === undefined ? {} : { readingActivity }),
  };
}

function observeRegister(stamp: Stamp | undefined, registerStamps: Stamp[]): void {
  if (stamp) registerStamps.push(stamp);
}

function observeAnnotation<T extends Json>(
  annotation: Annotation<T>,
  versions: Version<Json>[],
  tombstones: Stamp[],
): void {
  for (const version of annotation.versions) versions.push(version as Version<Json>);
  if (annotation.deleted) tombstones.push(annotation.deleted);
}

/**
 * Scan every raw pre-merge event in a validated state. Call this before any
 * edit is discarded by tombstone or causal domination.
 */
export function maximumPortableStateReceivedCounter(state: PortableStateV3): number {
  const versions: Version<Json>[] = [];
  const registerStamps: Stamp[] = [];
  const tombstones: Stamp[] = [];
  for (const book of Object.values(state.books)) {
    observeRegister(book.metadata.stamp, registerStamps);
    observeRegister(book.review?.stamp, registerStamps);
    for (const version of book.progress.versions) versions.push(version as Version<Json>);
    for (const annotation of Object.values(book.bookmarks)) observeAnnotation(annotation, versions, tombstones);
    for (const annotation of Object.values(book.notes)) observeAnnotation(annotation, versions, tombstones);
  }
  for (const folder of Object.values(state.organization.folders)) {
    observeRegister(folder.name.stamp, registerStamps);
    observeRegister(folder.parentId?.stamp, registerStamps);
    if (folder.deleted) tombstones.push(folder.deleted);
  }
  for (const book of Object.values(state.organization.books)) {
    observeRegister(book.favorite?.stamp, registerStamps);
    observeRegister(book.folderId?.stamp, registerStamps);
  }
  for (const shelf of Object.values(state.organization.shelves ?? {})) {
    observeRegister(shelf.name.stamp, registerStamps);
    observeRegister(shelf.kind.stamp, registerStamps);
    observeRegister(shelf.rule?.stamp, registerStamps);
    for (const member of Object.values(shelf.books ?? {})) {
      observeRegister(member.stamp, registerStamps);
    }
    if (shelf.deleted) tombstones.push(shelf.deleted);
  }
  return maximumReceivedCounter({ versions, registerStamps, tombstones });
}
