/**
 * 按语言（locale）与预设缓存 `Intl.DateTimeFormat` 单例（P1-04）。
 *
 * 在书架、侧栏书签／笔记与同步列表的渲染循环中，直接 `new Intl.DateTimeFormat(...)`
 * 每次都会触发昂贵的 ICU 构造开销。集中缓存后，同一 `(locale, preset)` 只初始化一次，
 * 语言切换时按新 `locale` 键自然命中新实例。
 */

export type DateFormatPreset =
  | "shortDateTime"
  | "shelfSameYear"
  | "shelfOtherYear"
  | "syncSameYear"
  | "syncOtherYear"
  | "monthDayNumeric"
  | "fullDateTime";

const PRESET_OPTIONS: Record<DateFormatPreset, Intl.DateTimeFormatOptions> = {
  shortDateTime: { dateStyle: "short", timeStyle: "short" },
  shelfSameYear: { month: "short", day: "numeric" },
  shelfOtherYear: { year: "numeric", month: "2-digit", day: "2-digit" },
  syncSameYear: { month: "short", day: "numeric", hour: "2-digit", minute: "2-digit" },
  syncOtherYear: { year: "numeric", month: "short", day: "numeric", hour: "2-digit", minute: "2-digit" },
  monthDayNumeric: { month: "numeric", day: "numeric" },
  fullDateTime: { dateStyle: "medium", timeStyle: "medium" },
};

const MAX_CACHE_ENTRIES = 64;
const formatterCache = new Map<string, Intl.DateTimeFormat>();

/** 缓存的当前年份（每 60s 刷新一次，避免循环里每张卡片都分配 `new Date()`）。 */
let cachedYearValue = new Date().getFullYear();
let cachedYearAt = Date.now();
const YEAR_CACHE_TTL_MS = 60_000;

export function getCachedCurrentYear(nowMs = Date.now()): number {
  if (Math.abs(nowMs - cachedYearAt) >= YEAR_CACHE_TTL_MS) {
    cachedYearValue = new Date(nowMs).getFullYear();
    cachedYearAt = nowMs;
  }
  return cachedYearValue;
}

/** 获取指定语言与预设的缓存 `Intl.DateTimeFormat` 实例。 */
export function getCachedDateTimeFormat(locale: string, preset: DateFormatPreset): Intl.DateTimeFormat {
  const normalizedLocale = locale || "en";
  const key = `${normalizedLocale}:${preset}`;
  let formatter = formatterCache.get(key);
  if (formatter) return formatter;

  if (formatterCache.size >= MAX_CACHE_ENTRIES) {
    const oldest = formatterCache.keys().next().value;
    if (oldest !== undefined) formatterCache.delete(oldest);
  }
  formatter = new Intl.DateTimeFormat(normalizedLocale, PRESET_OPTIONS[preset]);
  formatterCache.set(key, formatter);
  return formatter;
}

/** 通用日期格式化（复用按语言缓存的 `Intl.DateTimeFormat` 单例）。 */
export function formatCachedDate(
  timestamp: number,
  locale: string,
  preset: DateFormatPreset,
): string {
  return getCachedDateTimeFormat(locale, preset).format(timestamp);
}

/** 同年与跨年自适应格式化（书架时间、同步时间戳复用）。 */
export function formatCachedRelativeYearDate(
  timestamp: number,
  locale: string,
  sameYearPreset: DateFormatPreset,
  otherYearPreset: DateFormatPreset,
  nowMs = Date.now(),
): string {
  const date = new Date(timestamp);
  const preset = date.getFullYear() === getCachedCurrentYear(nowMs) ? sameYearPreset : otherYearPreset;
  return getCachedDateTimeFormat(locale, preset).format(date);
}

/** 仅供测试重置缓存统计。 */
export function clearDateFormatCacheForTest(): void {
  formatterCache.clear();
  cachedYearAt = 0;
}

export function dateFormatCacheSizeForTest(): number {
  return formatterCache.size;
}
