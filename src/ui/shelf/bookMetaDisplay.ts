import type { BookCreator, BookSeries } from "../../core/types";
import type { Translate } from "../localization/UiLanguageProvider";
import type { ShelfEntry } from "./types";

const ROLES = ["aut", "ill", "trl", "edt", "adp", "crr", "bnd", "plt", "pbl"] as const;

export function creatorRoleShort(role: string | undefined, t: Translate): string | undefined {
  const code = ROLES.find(value => value === role);
  return code && code !== "aut" ? t(`shelf.role.${code}.short`) : undefined;
}

export function creatorRoleName(role: string | undefined, t: Translate): string | undefined {
  const code = ROLES.find(value => value === role);
  return code && t(`shelf.role.${code}`);
}

export function entryCreators(entry: ShelfEntry): BookCreator[] {
  const creators = entry.richMeta?.creators;
  return creators?.length ? creators : entry.creator.split(" · ").map(name => name.trim()).filter(Boolean).map(name => ({ name }));
}

export function formatEntryCreators(entry: ShelfEntry, t: Translate): string {
  return entryCreators(entry).map(({ name, role }) => {
    const short = creatorRoleShort(role, t);
    return short ? t("shelf.creator.withRole", { name, role: short }) : name;
  }).join(" · ");
}

export const SHELF_NUMERIC_COLLATOR = new Intl.Collator("zh-Hans-CN", { numeric: true });
export const UNKNOWN_SHELF_AUTHOR = "未知作者";
const CJK_INNER_SPACE_RE =
  /(?<=[\p{Script=Han}\p{Script=Hiragana}\p{Script=Katakana}])[\p{White_Space}\p{Cf}]+(?=[\p{Script=Han}\p{Script=Hiragana}\p{Script=Katakana}])/gu;

export function displaySeriesName(name: string): string {
  return name.replace(CJK_INNER_SPACE_RE, "").trim();
}

export function normalizeSeriesName(name: string): string {
  return name.normalize("NFKC").replace(CJK_INNER_SPACE_RE, "").trim();
}

export function normalizeShelfAuthor(name: string): string {
  return normalizeSeriesName(name) || UNKNOWN_SHELF_AUTHOR;
}

interface CachedAuthorRoles {
  readonly creator: string;
  readonly richMeta: ShelfEntry["richMeta"];
  readonly roles: Map<string, string[]>;
}

const authorRolesCache = new WeakMap<ShelfEntry, CachedAuthorRoles>();

/** One bucket per author per book, even when the same person has several roles. */
export function entryAuthorRoles(entry: ShelfEntry): Map<string, string[]> {
  const hit = authorRolesCache.get(entry);
  if (hit && hit.creator === entry.creator && hit.richMeta === entry.richMeta) {
    return hit.roles;
  }
  const authors = new Map<string, string[]>();
  for (const { name, role } of entryCreators(entry)) {
    const key = normalizeShelfAuthor(name);
    const roles = authors.get(key) ?? [];
    if (role && role !== "aut" && !roles.includes(role)) roles.push(role);
    authors.set(key, roles);
  }
  if (!authors.size) authors.set(UNKNOWN_SHELF_AUTHOR, []);
  authorRolesCache.set(entry, { creator: entry.creator, richMeta: entry.richMeta, roles: authors });
  return authors;
}

export function formatSeriesLabel(series: BookSeries): string {
  const { name, positionNum } = series;
  return positionNum != null && Number.isFinite(positionNum) && positionNum >= 0 ? `${name} #${positionNum}` : name;
}

function chineseVolume(text: string): number | undefined {
  let total = 0;
  let digit = 0;
  for (const char of text) {
    if (char === "十" || char === "百") {
      total += (digit || 1) * (char === "十" ? 10 : 100);
      digit = 0;
    } else {
      digit = char === "两" ? 2 : "零一二三四五六七八九".indexOf(char);
    }
  }
  return total + digit || undefined;
}

export function extractTitleVolumeNumber(title: string, seriesName = ""): number | undefined {
  const text = normalizeSeriesName(title);
  const prefix = normalizeSeriesName(seriesName);
  const stripped = Boolean(prefix) && text.startsWith(prefix);
  const rest = stripped ? text.slice(prefix.length) : text;
  const marked = rest.match(/vol\.?\s*(\d+(?:\.\d+)?)(?!\d|\.\d)/i)
    ?? rest.match(/#\s*(\d+(?:\.\d+)?)(?!\d|\.\d)/)
    ?? rest.match(/第\s*(\d+(?:\.\d+)?)\s*[卷册部集话篇]/);
  if (marked) return Number(marked[1]);
  const chinese = rest.match(/第([一二三四五六七八九十百零两]+)[卷册部集话篇]/);
  if (chinese) return chineseVolume(chinese[1]);
  // Don't re-interpret the tail of a date or a dotted version as a volume.
  if (/(?:\d+\.\d+\.\d+|\d{4,}[._-]\d+(?:[._-]\d+)?)[\])】]?$/.test(rest)) return undefined;
  if (stripped) {
    const afterSeries = rest.match(/^[\s._(\[【-]*(\d{1,3}(?:\.\d+)?)[\])】]?(?=$|[\s~～\-—·:：])/);
    if (afterSeries) return Number(afterSeries[1]);
  }
  const tail = rest.match(/[\s._(\[【](\d{1,3}(?:\.\d+)?)[\])】]?$/);
  return tail ? Number(tail[1]) : undefined;
}

function seriesKey(entry: ShelfEntry): string {
  return normalizeSeriesName(entry.richMeta?.series?.name ?? "");
}

function position(entry: ShelfEntry): number | undefined {
  const series = entry.richMeta?.series;
  const num = series?.positionNum;
  return num != null && Number.isFinite(num) && num >= 0 ? num : extractTitleVolumeNumber(entry.title, series?.name);
}

function ordinal(title: string): number {
  const part = title.match(/([上中下前后])[卷册部集篇编]?[\])】）]?$/)?.[1];
  return part ? "上中下前后".indexOf(part) : 5;
}

interface SeriesSortKey {
  readonly entry: ShelfEntry;
  readonly hasSeries: boolean;
  readonly primary: string;
  readonly position: number | undefined;
  readonly ordinal: number;
}

function buildSeriesSortKey(entry: ShelfEntry): SeriesSortKey {
  const series = seriesKey(entry);
  const hasSeries = Boolean(series);
  const pos = hasSeries ? position(entry) : undefined;
  return {
    entry,
    hasSeries,
    primary: series || entry.title,
    position: pos,
    ordinal: hasSeries && pos == null ? ordinal(entry.title) : 5,
  };
}

function compareSeriesSortKeys(a: SeriesSortKey, b: SeriesSortKey): number {
  if (a.primary !== b.primary) return SHELF_NUMERIC_COLLATOR.compare(a.primary, b.primary);
  if (!a.hasSeries || !b.hasSeries) return Number(b.hasSeries) - Number(a.hasSeries);
  if (a.position !== b.position) return (a.position ?? Infinity) - (b.position ?? Infinity);
  if (a.position == null) {
    const order = a.ordinal - b.ordinal;
    if (order) return order;
  }
  return SHELF_NUMERIC_COLLATOR.compare(a.entry.title, b.entry.title);
}

/** Schwartzian transform: computes NFKC + volume regexes O(N) once instead of O(N log N) inside comparator. */
function sortSeriesEntries(entries: readonly ShelfEntry[]): ShelfEntry[] {
  if (entries.length <= 1) return [...entries];
  const keyed = entries.map(buildSeriesSortKey);
  keyed.sort(compareSeriesSortKeys);
  return keyed.map((item) => item.entry);
}

export function compareSeriesEntries(a: ShelfEntry, b: ShelfEntry): number {
  return compareSeriesSortKeys(buildSeriesSortKey(a), buildSeriesSortKey(b));
}

export type ShelfSort = "recent" | "added" | "title" | "progress" | "series" | "rating";

export function sortShelfEntries(entries: readonly ShelfEntry[], sort: ShelfSort): ShelfEntry[] {
  if (sort === "series") return sortSeriesEntries(entries);
  const list = [...entries];
  switch (sort) {
    case "title": return list.sort((a, b) => SHELF_NUMERIC_COLLATOR.compare(a.title, b.title));
    case "added": return list.sort((a, b) => b.addedAtMs - a.addedAtMs);
    case "progress": return list.sort((a, b) => (b.progressPct ?? 0) - (a.progressPct ?? 0));
    case "rating": {
      const recent = (e: ShelfEntry) => e.lastReadAtMs > 0 ? e.lastReadAtMs : e.addedAtMs;
      return list.sort((a, b) => {
        const ra = typeof a.review?.rating === "number" ? a.review.rating : -1;
        const rb = typeof b.review?.rating === "number" ? b.review.rating : -1;
        if (ra !== rb) return rb - ra;
        return recent(b) - recent(a);
      });
    }
    case "recent": {
      const recent = (e: ShelfEntry) => e.lastReadAtMs > 0 ? e.lastReadAtMs : e.addedAtMs;
      return list.sort((a, b) => recent(b) - recent(a));
    }
  }
}

export type ShelfGroupBy = "folder" | "series" | "author" | "tag";
export interface ShelfVirtualGroup {
  kind: "group";
  groupBy: Exclude<ShelfGroupBy, "folder">;
  key: string;
  name: string;
  badges?: string[];
  books: ShelfEntry[];
}
export type ShelfVirtualItem = ShelfVirtualGroup | { kind: "book"; entry: ShelfEntry };

export function buildShelfVirtualGroups(entries: readonly ShelfEntry[], groupBy: ShelfGroupBy, sort: ShelfSort): ShelfVirtualItem[] {
  const groups = new Map<string, ShelfVirtualGroup>();
  const items: ShelfVirtualItem[] = [];
  // First appearance in descending book order gives each group its maximum time or progress.
  for (const entry of sortShelfEntries(entries, sort)) {
    const series = groupBy === "series" ? seriesKey(entry) : "";
    if (groupBy === "folder" || (groupBy === "series" && !series)) {
      items.push({ kind: "book", entry });
      continue;
    }
    const add = (key: string, name = key, roles?: string[]) => {
      let group = groups.get(key);
      if (!group) {
        group = { kind: "group", groupBy, key, name, books: [] };
        groups.set(key, group);
        items.push(group);
      }
      group.books.push(entry);
      if (roles?.length) group.badges = [...new Set([...(group.badges ?? []), ...roles])];
    };
    if (groupBy === "series") add(series, displaySeriesName(entry.richMeta?.series?.name ?? "") || series);
    if (groupBy === "author") entryAuthorRoles(entry).forEach((roles, key) => add(key, key, roles));
    if (groupBy === "tag") for (const tag of new Set(entry.tags)) add(tag);
  }
  if (groupBy === "series") {
    items.forEach((item, index) => {
      if (item.kind === "book") return;
      if (item.books.length === 1) items[index] = { kind: "book", entry: item.books[0] };
      else if (sort !== "series") item.books = sortSeriesEntries(item.books);
    });
  }
  if (sort === "title" || (sort === "series" && groupBy !== "series" && groupBy !== "folder")) {
    const label = (item: ShelfVirtualItem) => item.kind === "group" ? item.name : item.entry.title;
    items.sort((a, b) => SHELF_NUMERIC_COLLATOR.compare(label(a), label(b)));
  }
  return items;
}
