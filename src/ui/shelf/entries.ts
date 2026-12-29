// Pure shelf entry, filter and progress helpers.

import { sanitizePersistedTextAnchor } from "../../render/textAnchor";
import { normalizeReaderNotes } from "../notes";
import { currentUiLocale } from "../localization/UiLanguageProvider";
import { formatCachedRelativeYearDate } from "../../features/reader-chrome/dateFormatCache";
import type { MediaReadingAnchor } from "../../render/paginator";
import type { ShelfEntry, ShelfProgressPatch, Bookmark } from "./types";
import { displaySeriesName, entryAuthorRoles, normalizeSeriesName, normalizeShelfAuthor, SHELF_NUMERIC_COLLATOR } from "./bookMetaDisplay";

export { UNKNOWN_SHELF_AUTHOR, normalizeShelfAuthor, SHELF_NUMERIC_COLLATOR, sortShelfEntries, type ShelfSort } from "./bookMetaDisplay";

/** P1-05: 预编译排序器单例，消除每次排序/按键搜索在 O(N log N) 比较器内重复构造 ICU localeCompare。 */
export const SHELF_COLLATOR = new Intl.Collator("zh-Hans-CN");

export function compareShelfText(a: string, b: string): number {
  return SHELF_COLLATOR.compare(a, b);
}

export function compareShelfNumericText(a: string, b: string): number {
  return SHELF_NUMERIC_COLLATOR.compare(a, b);
}

export function filterShelfEntries(entries: ShelfEntry[], query: string): ShelfEntry[] {
  const q = query.trim().normalize("NFKC").toLocaleLowerCase();
  if (!q) return entries;
  return entries.filter((e) => getCachedShelfEntryNorm(e).searchText.includes(q));
}

/** Alias matching the terminology used by the shelf UI. */
export const normalizeShelfCreator = normalizeShelfAuthor;

export const UNKNOWN_SHELF_LANGUAGE = "未知语言";

const LANGUAGE_GROUPS: Readonly<Record<string, string>> = {
  zh: "中文",
  zho: "中文",
  chi: "中文",
  ja: "日语",
  jpn: "日语",
  en: "英语",
  eng: "英语",
  ko: "韩语",
  kor: "韩语",
  fr: "法语",
  fra: "法语",
  fre: "法语",
  de: "德语",
  deu: "德语",
  ger: "德语",
  es: "西班牙语",
  spa: "西班牙语",
  ru: "俄语",
  rus: "俄语",
};

/** Collapse BCP-47 language tags into stable, user-facing shelf groups. */
export function normalizeShelfLanguage(value?: string | null): string {
  const raw = value?.trim();
  if (!raw) return UNKNOWN_SHELF_LANGUAGE;
  const normalized = raw.replace(/_/g, "-");
  const primary = normalized.split("-", 1)[0].toLowerCase();
  return LANGUAGE_GROUPS[primary] ?? normalized;
}

export type ShelfRatingBucket = "rated" | "high" | "unrated";

export const SHELF_RATING_BUCKETS: readonly ShelfRatingBucket[] = [
  "rated",
  "high",
  "unrated",
];

export const SHELF_RATING_BUCKET_LABELS: Readonly<Record<ShelfRatingBucket, string>> = {
  rated: "已评分",
  high: "高分 8+",
  unrated: "未评价",
};

interface CachedShelfEntryNorm extends Pick<ShelfEntry, "title" | "creator" | "language" | "richMeta" | "tags" | "review"> {
  values: Omit<IndexedShelfEntry, "entry" | "timeSegment">;
}

/** P1-05: 预缓存每本不可变书目的归一化作者、语言与 NFKC 检索键，避免每次按键重跑全库 NFKC。 */
const entryNormCache = new WeakMap<ShelfEntry, CachedShelfEntryNorm>();

function getCachedShelfEntryNorm(entry: ShelfEntry): CachedShelfEntryNorm["values"] {
  const hit = entryNormCache.get(entry);
  if (
    hit &&
    hit.title === entry.title &&
    hit.creator === entry.creator &&
    hit.language === entry.language && hit.richMeta === entry.richMeta && hit.tags === entry.tags
    && hit.review === entry.review
  ) {
    return hit.values;
  }
  const { title, creator, language, richMeta, tags, review } = entry;
  const authorRoles = entryAuthorRoles(entry);
  const authors = [...authorRoles.keys()];
  const series = normalizeSeriesName(richMeta?.series?.name ?? "");
  const subjects = [...new Set(richMeta?.subjects)];
  const names = richMeta?.creators.length ? richMeta.creators.map(c => c.name).join(" ") : creator;
  const searchText = [title, names, ...authors, richMeta?.series?.name, series, ...(tags ?? []), ...subjects]
    .join(" ").normalize("NFKC").toLocaleLowerCase();
  const score = review?.rating;
  const ratings: ShelfRatingBucket[] = typeof score === "number" && score >= 1
    ? (score >= 8 ? ["rated", "high"] : ["rated"])
    : ["unrated"];
  const values = { title, authors, authorRoles, series, tags: [...new Set(tags)], subjects, language: normalizeShelfLanguage(language), ratings, searchText };
  entryNormCache.set(entry, { title, creator, language, richMeta, tags, review, values });
  return values;
}

function hasFreshCachedShelfEntryNorm(entry: ShelfEntry): boolean {
  const hit = entryNormCache.get(entry);
  return Boolean(
    hit &&
    hit.title === entry.title &&
    hit.creator === entry.creator &&
    hit.language === entry.language &&
    hit.richMeta === entry.richMeta &&
    hit.tags === entry.tags &&
    hit.review === entry.review,
  );
}

/**
 * 空闲期分批预热 `entryNormCache`（NFKC 检索键、作者角色、语言与标签归一化缓存），
 * 避免首次切换文件夹或自定义书架时在点击帧同步归一化整库。
 * 返回本次实际新预热的条目数；返回 0 表示当前列表已全部命中缓存。
 */
export function warmShelfFilterIndex(entries: readonly ShelfEntry[], budget = 80): number {
  const limit = budget === Infinity
    ? entries.length
    : Number.isFinite(budget)
      ? Math.max(0, Math.floor(budget))
      : 80;
  if (limit === 0 || entries.length === 0) return 0;
  let warmed = 0;
  for (let i = 0; i < entries.length && warmed < limit; i++) {
    const entry = entries[i];
    if (hasFreshCachedShelfEntryNorm(entry)) continue;
    getCachedShelfEntryNorm(entry);
    warmed += 1;
  }
  return warmed;
}

export type ShelfTimeSegment = "today" | "last7Days" | "last30Days" | "thisYear" | "older";

export const SHELF_TIME_SEGMENTS: readonly ShelfTimeSegment[] = [
  "today",
  "last7Days",
  "last30Days",
  "thisYear",
  "older",
];

export const SHELF_TIME_SEGMENT_LABELS: Readonly<Record<ShelfTimeSegment, string>> = {
  today: "今天",
  last7Days: "最近 7 天",
  last30Days: "最近 30 天",
  thisYear: "今年",
  older: "更早",
};

export function startOfLocalDay(ms: number): number {
  const date = new Date(ms);
  date.setHours(0, 0, 0, 0);
  return date.getTime();
}

const DAY_MS = 24 * 60 * 60 * 1000;

interface TimeBoundaries {
  readonly today: number;
  readonly last7: number;
  readonly last30: number;
  readonly yearStart: number;
}

function computeTimeBoundaries(nowMs: number): TimeBoundaries {
  const today = startOfLocalDay(nowMs);
  return {
    today,
    last7: today - 6 * DAY_MS,
    last30: today - 29 * DAY_MS,
    yearStart: new Date(new Date(nowMs).getFullYear(), 0, 1).getTime(),
  };
}

function classifyTimeSegment(addedAtMs: number, bounds: TimeBoundaries): ShelfTimeSegment {
  if (!Number.isFinite(addedAtMs) || addedAtMs <= 0) return "older";
  if (addedAtMs >= bounds.today) return "today";
  if (addedAtMs >= bounds.last7) return "last7Days";
  if (addedAtMs >= bounds.last30) return "last30Days";
  if (addedAtMs >= bounds.yearStart) return "thisYear";
  return "older";
}

/** Assign a save time to one mutually-exclusive, display-friendly segment. */
export function shelfTimeSegment(addedAtMs: number, nowMs = Date.now()): ShelfTimeSegment {
  return classifyTimeSegment(addedAtMs, computeTimeBoundaries(nowMs));
}

/** Alias using the field name used in some consumers. */
export const getShelfTimeSegment = shelfTimeSegment;

export interface ShelfFilterSelection {
  /** Normalized author values; all values in one facet are OR-ed. */
  authors?: readonly string[];
  series?: readonly string[];
  tags?: readonly string[];
  subjects?: readonly string[];
  titles?: readonly string[];
  timeSegments?: readonly ShelfTimeSegment[];
  languages?: readonly string[];
  ratings?: readonly string[];
  /** Optional free-text search, kept here so the menu can use one model. */
  query?: string;
}

export interface ShelfFacetOption {
  value: string;
  label: string;
  count: number;
  badges?: string[];
}

export interface ShelfFacet {
  options: ShelfFacetOption[];
  counts: Record<string, number>;
}

export interface ShelfFilterFacets {
  authors: ShelfFacet;
  series: ShelfFacet;
  tags: ShelfFacet;
  subjects: ShelfFacet;
  titles: ShelfFacet;
  timeSegments: ShelfFacet;
  languages: ShelfFacet;
  ratings: ShelfFacet;
}

const EMPTY_FACET: ShelfFacet = { options: [], counts: {} };
export const EMPTY_SHELF_FACETS: ShelfFilterFacets = {
  authors: EMPTY_FACET,
  series: EMPTY_FACET,
  tags: EMPTY_FACET,
  subjects: EMPTY_FACET,
  titles: EMPTY_FACET,
  timeSegments: EMPTY_FACET,
  languages: EMPTY_FACET,
  ratings: EMPTY_FACET,
};

export interface IndexedShelfEntry {
  entry: ShelfEntry;
  authors: string[];
  authorRoles: Map<string, string[]>;
  series: string;
  tags: string[];
  subjects: string[];
  title: string;
  timeSegment: ShelfTimeSegment;
  language: string;
  ratings: ShelfRatingBucket[];
  searchText: string;
}

export interface ShelfFilterIndex {
  entries: readonly IndexedShelfEntry[];
  nowMs: number;
}

export function indexShelfEntries(entries: ShelfEntry[], nowMs: number): IndexedShelfEntry[] {
  const bounds = computeTimeBoundaries(nowMs);
  return entries.map(entry => ({
    entry,
    ...getCachedShelfEntryNorm(entry),
    timeSegment: classifyTimeSegment(entry.addedAtMs, bounds),
  }));
}

/** Build the reusable metadata index in one pass over the shelf entries. */
export function buildShelfFilterIndex(entries: ShelfEntry[], nowMs = Date.now()): ShelfFilterIndex {
  return { entries: indexShelfEntries(entries, nowMs), nowMs };
}

export function selectedSet(values: readonly string[] | undefined, normalize?: (value: string) => string): Set<string> {
  return new Set((values ?? []).map((value) => normalize ? normalize(value) : value));
}

export interface CompiledShelfFilterSelection {
  authors: Set<string>;
  series: Set<string>;
  tags: Set<string>;
  subjects: Set<string>;
  titles: Set<string>;
  timeSegments: Set<ShelfTimeSegment>;
  languages: Set<string>;
  ratings: Set<string>;
  query: string;
}

export function compileSelection(selection: ShelfFilterSelection): CompiledShelfFilterSelection {
  return {
    authors: selectedSet(selection.authors, normalizeShelfAuthor),
    series: selectedSet(selection.series, normalizeSeriesName),
    tags: selectedSet(selection.tags),
    subjects: selectedSet(selection.subjects),
    titles: selectedSet(selection.titles),
    timeSegments: new Set(selection.timeSegments ?? []),
    languages: selectedSet(selection.languages, normalizeShelfLanguage),
    ratings: selectedSet(selection.ratings),
    query: selection.query?.trim().normalize("NFKC").toLocaleLowerCase() ?? "",
  };
}

export function matchesCompiledSelection(
  item: IndexedShelfEntry,
  selection: CompiledShelfFilterSelection,
  skip?: keyof CompiledShelfFilterSelection,
): boolean {
  const query = selection.query;
  if (skip !== "authors" && selection.authors.size && !item.authors.some(name => selection.authors.has(name))) return false;
  if (skip !== "series" && selection.series.size && !selection.series.has(item.series)) return false;
  if (skip !== "tags" && selection.tags.size && !item.tags.some(tag => selection.tags.has(tag))) return false;
  if (skip !== "subjects" && selection.subjects.size && !item.subjects.some(subject => selection.subjects.has(subject))) return false;
  if (skip !== "titles" && selection.titles.size > 0 && !selection.titles.has(item.title)) return false;
  if (skip !== "timeSegments" && selection.timeSegments.size > 0 && !selection.timeSegments.has(item.timeSegment)) return false;
  if (skip !== "languages" && selection.languages.size > 0 && !selection.languages.has(item.language)) return false;
  if (skip !== "ratings" && selection.ratings.size > 0 && !item.ratings.some(bucket => selection.ratings.has(bucket))) return false;
  if (skip !== "query" && query && !item.searchText.includes(query)) return false;
  return true;
}

export function matchesShelfFilterSelection(entry: ShelfEntry, selection: ShelfFilterSelection = {}, nowMs = Date.now()): boolean {
  return matchesCompiledSelection(indexShelfEntries([entry], nowMs)[0], compileSelection(selection));
}

export function facetFromValues(values: readonly string[], counts: Map<string, number>, label = (value: string): string => value): ShelfFacet {
  const options = values.map(value => ({ value, label: label(value), count: counts.get(value) ?? 0 }));
  return { options, counts: Object.fromEntries(counts) };
}

function hasActiveSelection(selection: CompiledShelfFilterSelection): boolean {
  return (
    selection.authors.size > 0 ||
    selection.series.size > 0 ||
    selection.tags.size > 0 ||
    selection.subjects.size > 0 ||
    selection.titles.size > 0 ||
    selection.timeSegments.size > 0 ||
    selection.languages.size > 0 ||
    selection.ratings.size > 0 ||
    selection.query.length > 0
  );
}

export interface BuildShelfFilterFacetsOptions {
  /** Whether to collect and collator-sort per-book titles (unused by ShelfFilterPanel; skipping saves O(N log N) collator work on 10k+ shelves). */
  readonly includeTitles?: boolean;
}

/**
 * Build all facet options and cross-filtered counts. Each entry is indexed
 * once, then contributes to each facet value at most once. This keeps
 * the operation linear for normal book-sized shelves and makes it suitable
 * for a `useMemo` call.
 */
export function buildShelfFilterFacets(
  entriesOrIndex: ShelfEntry[] | ShelfFilterIndex,
  selection: ShelfFilterSelection = {},
  nowMs = Date.now(),
  options?: BuildShelfFilterFacetsOptions,
): ShelfFilterFacets {
  const index = Array.isArray(entriesOrIndex)
    ? buildShelfFilterIndex(entriesOrIndex, nowMs)
    : entriesOrIndex;
  const includeTitles = options?.includeTitles ?? true;
  const counts = {
    authors: new Map<string, number>(), series: new Map<string, number>(), tags: new Map<string, number>(),
    subjects: new Map<string, number>(), titles: new Map<string, number>(), timeSegments: new Map<string, number>(),
    languages: new Map<string, number>(), ratings: new Map<string, number>(),
  };
  const badges = new Map<string, Set<string>>();
  const seriesLabels = new Map<string, string>();
  const compiled = compileSelection(selection);
  const active = hasActiveSelection(compiled);
  const addOne = (map: Map<string, number>, value: string, increment: number) => {
    map.set(value, (map.get(value) ?? 0) + increment);
  };
  const addMany = (map: Map<string, number>, values: readonly string[], increment: number) => {
    for (let i = 0; i < values.length; i++) {
      const value = values[i];
      map.set(value, (map.get(value) ?? 0) + increment);
    }
  };

  for (let i = 0; i < index.entries.length; i++) {
    const item = index.entries[i];
    if (!active) {
      addMany(counts.authors, item.authors, 1);
      if (item.series) {
        addOne(counts.series, item.series, 1);
        if (!seriesLabels.has(item.series)) {
          seriesLabels.set(item.series, displaySeriesName(item.entry.richMeta?.series?.name ?? "") || item.series);
        }
      }
      if (item.tags.length) addMany(counts.tags, item.tags, 1);
      if (item.subjects.length) addMany(counts.subjects, item.subjects, 1);
      if (includeTitles) addOne(counts.titles, item.title, 1);
      addOne(counts.timeSegments, item.timeSegment, 1);
      addOne(counts.languages, item.language, 1);
      addMany(counts.ratings, item.ratings, 1);
    } else {
      addMany(counts.authors, item.authors, Number(matchesCompiledSelection(item, compiled, "authors")));
      if (item.series) {
        addOne(counts.series, item.series, Number(matchesCompiledSelection(item, compiled, "series")));
        if (!seriesLabels.has(item.series)) {
          seriesLabels.set(item.series, displaySeriesName(item.entry.richMeta?.series?.name ?? "") || item.series);
        }
      }
      if (item.tags.length) addMany(counts.tags, item.tags, Number(matchesCompiledSelection(item, compiled, "tags")));
      if (item.subjects.length) addMany(counts.subjects, item.subjects, Number(matchesCompiledSelection(item, compiled, "subjects")));
      if (includeTitles) addOne(counts.titles, item.title, Number(matchesCompiledSelection(item, compiled, "titles")));
      addOne(counts.timeSegments, item.timeSegment, Number(matchesCompiledSelection(item, compiled, "timeSegments")));
      addOne(counts.languages, item.language, Number(matchesCompiledSelection(item, compiled, "languages")));
      addMany(counts.ratings, item.ratings, Number(matchesCompiledSelection(item, compiled, "ratings")));
    }
    for (const [name, roles] of item.authorRoles) {
      if (!roles.length) continue;
      let codes = badges.get(name);
      if (!codes) {
        codes = new Set<string>();
        badges.set(name, codes);
      }
      for (const role of roles) codes.add(role);
    }
  }
  const facet = (map: Map<string, number>, compare = compareShelfText) => facetFromValues([...map.keys()].sort(compare), map);
  const authors = facet(counts.authors);
  for (const option of authors.options) {
    const roles = badges.get(option.value);
    if (roles) option.badges = [...roles];
  }
  const hasAnyRated = counts.ratings.has("rated");
  const ratingValues = hasAnyRated || compiled.ratings.size > 0
    ? SHELF_RATING_BUCKETS.filter(value => counts.ratings.has(value) || compiled.ratings.has(value))
    : [];
  return {
    authors,
    series: facetFromValues([...counts.series.keys()].sort(compareShelfNumericText), counts.series, value => seriesLabels.get(value) ?? value),
    tags: facet(counts.tags),
    subjects: facet(counts.subjects),
    titles: includeTitles ? facet(counts.titles, compareShelfNumericText) : EMPTY_FACET,
    timeSegments: facetFromValues(SHELF_TIME_SEGMENTS.filter(value => counts.timeSegments.has(value)), counts.timeSegments, value => SHELF_TIME_SEGMENT_LABELS[value as ShelfTimeSegment]),
    languages: facet(counts.languages),
    ratings: facetFromValues(ratingValues, counts.ratings, value => SHELF_RATING_BUCKET_LABELS[value as ShelfRatingBucket] ?? value),
  };
}

export function filterShelfEntriesByFacets(
  entriesOrIndex: ShelfEntry[] | ShelfFilterIndex,
  selection: ShelfFilterSelection = {},
  nowMs = Date.now(),
): ShelfEntry[] {
  const index = Array.isArray(entriesOrIndex)
    ? buildShelfFilterIndex(entriesOrIndex, nowMs)
    : entriesOrIndex;
  const compiled = compileSelection(selection);
  if (!hasActiveSelection(compiled)) {
    return index.entries.map((item) => item.entry);
  }
  return index.entries.filter((item) => matchesCompiledSelection(item, compiled)).map((item) => item.entry);
}

export interface ShelfFilterModel {
  index: ShelfFilterIndex;
  entries: ShelfEntry[];
  facets: ShelfFilterFacets;
}

/** One-call model for a memoized shelf view. */
export function createShelfFilterModel(
  entries: ShelfEntry[],
  selection: ShelfFilterSelection = {},
  nowMs = Date.now(),
): ShelfFilterModel {
  const index = buildShelfFilterIndex(entries, nowMs);
  return {
    index,
    entries: filterShelfEntriesByFacets(index, selection),
    facets: buildShelfFilterFacets(index, selection),
  };
}

export function applyShelfProgressPatch(
  entries: ShelfEntry[],
  id: string,
  patch: ShelfProgressPatch
): ShelfEntry[] {
  return entries.map((entry) => (entry.id === id ? { ...entry, ...patch, isNew: false } : entry));
}

/** Validate a persisted media anchor. Invalid/legacy-missing values degrade to null. */
export function normalizeMediaReadingAnchor(value: unknown): MediaReadingAnchor | null {
  if (!value || typeof value !== "object") return null;
  const media = value as Partial<MediaReadingAnchor>;
  if (
    !Number.isSafeInteger(media.index) ||
    (media.index as number) < 0 ||
    typeof media.tag !== "string" ||
    media.tag.length === 0 ||
    typeof media.signature !== "string" ||
    media.signature.length === 0 ||
    typeof media.ratio !== "number" ||
    !Number.isFinite(media.ratio) ||
    media.ratio < 0 ||
    media.ratio > 1
  ) {
    return null;
  }
  return {
    index: media.index as number,
    tag: media.tag,
    signature: media.signature,
    ratio: media.ratio,
  };
}

/** Normalize legacy IndexedDB rows at the storage boundary; new writes use null. */
export function normalizeBookmarkTextAnchor(bookmark: Bookmark): Bookmark {
  const text = sanitizePersistedTextAnchor({
    textOffset: bookmark.anchorTextOffset,
    textSnippet: bookmark.anchorTextSnippet,
  });
  return {
    ...bookmark,
    anchorTextOffset: text.textOffset,
    anchorTextSnippet: text.textSnippet,
    mediaAnchor: normalizeMediaReadingAnchor(bookmark.mediaAnchor),
  };
}

export function normalizeShelfEntryTextAnchors(entry: ShelfEntry): ShelfEntry {
  const text = sanitizePersistedTextAnchor({
    textOffset: entry.anchorTextOffset,
    textSnippet: entry.anchorTextSnippet,
  });
  return {
    ...entry,
    anchorTextOffset: text.textOffset,
    anchorTextSnippet: text.textSnippet,
    mediaAnchor: normalizeMediaReadingAnchor(entry.mediaAnchor),
    bookmarks: entry.bookmarks?.map(normalizeBookmarkTextAnchor),
    notes: normalizeReaderNotes(entry.notes),
  };
}

/** Convert persisted shelf fields to a renderer restore anchor. Never persist -1. */
export function readingAnchorFromShelfEntry(entry: Pick<
  ShelfEntry,
  "anchorIndex" | "anchorRatio" | "anchorTextOffset" | "anchorTextSnippet" | "mediaAnchor"
>): {
  index: number;
  ratio: number;
  anchorTextOffset: number | null;
  anchorTextSnippet: string | null;
  mediaAnchor?: MediaReadingAnchor | null;
} | null {
  const text = sanitizePersistedTextAnchor({
    textOffset: entry.anchorTextOffset,
    textSnippet: entry.anchorTextSnippet,
  });
  const mediaAnchor = normalizeMediaReadingAnchor(entry.mediaAnchor);
  const legacy =
    typeof entry.anchorIndex === "number" &&
    Number.isSafeInteger(entry.anchorIndex) &&
    entry.anchorIndex >= 0 &&
    typeof entry.anchorRatio === "number" &&
    Number.isFinite(entry.anchorRatio) &&
    entry.anchorRatio >= 0 &&
    entry.anchorRatio <= 1;
  if (!legacy && text.textOffset === null && !mediaAnchor) return null;
  const restored = {
    index: legacy ? entry.anchorIndex! : -1,
    ratio: legacy ? entry.anchorRatio! : (mediaAnchor?.ratio ?? 0),
    anchorTextOffset: text.textOffset,
    anchorTextSnippet: text.textSnippet,
  };
  return mediaAnchor ? { ...restored, mediaAnchor } : restored;
}

/** 只清除新书标记；异步 markOpened 的旧返回值不能覆盖更新后的进度。 */
export function markShelfEntryOpened(entries: ShelfEntry[], id: string): ShelfEntry[] {
  return entries.map((entry) => (entry.id === id ? { ...entry, isNew: false } : entry));
}

export function formatShelfTime(ms: number): string {
  if (!Number.isFinite(ms) || ms <= 0) return "";
  // zh-CN renders "10月10日" / "2025/03/04"; other UI languages get their own order.
  return formatCachedRelativeYearDate(ms, currentUiLocale(), "shelfSameYear", "shelfOtherYear");
}

// ---- IndexedDB（浏览器 dev / 非 Tauri 环境回退） ----
