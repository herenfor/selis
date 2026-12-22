import type { ChapterCountCollection } from "../../ui/chapterCounts";
import type { UiLocale } from "../../ui/localization/core";

/**
 * C2 dynamic-density per-chapter ceiling page estimator & character-remaining
 * metrics for the reader footer.
 *
 * Complexity:
 * - Page turns within a chapter: O(1) (uses memoized `LaterChaptersRemaining`).
 * - Chapter switch or typography density update: O(N) over linear chapters
 *   (~0.02 ms even for 2,000 chapters), zero DOM work, zero extra disk IO.
 *
 * Purely a display projection: never feeds back into `ContentAxis`.
 */

export interface DensitySample {
  readonly chars: number;
  /** Page count in leaves (matches `leafRange.total` in spread mode, `pageCount` in single-page mode). */
  readonly pages: number;
}

export interface DensityTracker {
  readonly layoutKey: string;
  readonly samples: ReadonlyMap<number, DensitySample>;
  readonly totalChars: number;
  /** Sum of `(pages - 0.5)` across sampled multi-page prose chapters for unbiased full-page capacity. */
  readonly effectivePages: number;
}

export interface LaterChaptersRemaining {
  readonly complete: boolean;
  readonly chars: number;
  readonly pages: number;
  /** True when every remaining linear chapter with content has an exact measured page count. */
  readonly exactPages: boolean;
}

export interface FooterRemainingMetrics {
  /** Exact remaining pages in the current chapter (paginated) or null (scroll). */
  readonly chapterRemainingPages: number | null;
  /** Whole-book remaining pages (exact for PDF/comic/all-measured; C2 estimated for reflowable). */
  readonly bookRemainingPages: number | null;
  /** True when `bookRemainingPages` is exact (PDF, comic, or all remaining chapters measured). */
  readonly bookPagesExact: boolean;
  /** For physical-page formats (PDF / comic): current 1-based page and total pages. */
  readonly physicalPage: { readonly current: number; readonly total: number } | null;
  /** Remaining characters in the current chapter (null for PDF/comic or unknown). */
  readonly chapterRemainingChars: number | null;
  /** Remaining characters in the whole book (null for PDF/comic or while background count is incomplete). */
  readonly bookRemainingChars: number | null;
}

const MIN_SAMPLE_PAGES = 2;
const MIN_SAMPLE_CHARS = 400;
const MIN_CHARS_PER_PAGE = 80;
const MAX_CHARS_PER_PAGE = 5000;
const CJK_PATTERN = /[\u3040-\u30ff\u3400-\u9fff\uf900-\ufaff\uac00-\ud7af]/;

export function createDensityTracker(layoutKey = ""): DensityTracker {
  return {
    layoutKey,
    samples: new Map(),
    totalChars: 0,
    effectivePages: 0,
  };
}

export function buildDensityLayoutKey(params: {
  readonly bookKey: string;
  readonly fontSize: number;
  readonly lineHeight: number;
  readonly margin: number;
  readonly fontFamily: string;
  readonly writingMode?: string;
  readonly effectiveColumns: 1 | 2;
  readonly viewportWidth: number;
  readonly viewportHeight: number;
}): string {
  const bucketW = Math.max(1, Math.round(params.viewportWidth / 24));
  const bucketH = Math.max(1, Math.round(params.viewportHeight / 24));
  return [
    params.bookKey,
    Math.round(params.fontSize * 10),
    Math.round(params.lineHeight * 100),
    Math.round(params.margin),
    params.fontFamily,
    params.writingMode ?? "horizontal",
    params.effectiveColumns,
    bucketW,
    bucketH,
  ].join("|");
}

/**
 * Records a measured multi-page prose chapter for C2 calibration.
 * Excludes single-page covers/prefaces (`pages < 2`) and sparse/image chapters
 * (`chars < 400`) so they cannot distort whole-book estimates.
 * Uses `pages - 0.5` effective full pages per chapter to cancel the average
 * half-empty final page bias when later summing `Math.ceil(chars / charsPerPage)`.
 */
export function recordChapterDensitySample(
  tracker: DensityTracker,
  layoutKey: string,
  spineIndex: number,
  chars: number,
  pages: number,
): DensityTracker {
  const base = tracker.layoutKey === layoutKey ? tracker : createDensityTracker(layoutKey);
  if (
    !Number.isSafeInteger(spineIndex) ||
    spineIndex < 0 ||
    !Number.isFinite(chars) ||
    !Number.isFinite(pages) ||
    pages < MIN_SAMPLE_PAGES ||
    chars < MIN_SAMPLE_CHARS
  ) {
    return base;
  }
  const effective = pages - 0.5;
  const density = chars / effective;
  if (density < MIN_CHARS_PER_PAGE || density > MAX_CHARS_PER_PAGE) {
    return base;
  }
  const existing = base.samples.get(spineIndex);
  if (existing && existing.chars === chars && existing.pages === pages) {
    return base;
  }
  const nextSamples = new Map(base.samples);
  nextSamples.set(spineIndex, { chars, pages });
  const prevChars = existing ? existing.chars : 0;
  const prevEffective = existing ? existing.pages - 0.5 : 0;
  return {
    layoutKey,
    samples: nextSamples,
    totalChars: Math.max(0, base.totalChars - prevChars + chars),
    effectivePages: Math.max(0, base.effectivePages - prevEffective + effective),
  };
}

export function isCjkBook(language?: string | null, fallbackTitle?: string | null): boolean {
  const norm = (language ?? "").trim().toLowerCase();
  if (/^(zh|ja|ko|cmn|yue)(?:[-_]|$)/.test(norm)) return true;
  if (/^[a-z]{2,3}(?:[-_]|$)/.test(norm)) return false;
  return Boolean(fallbackTitle && CJK_PATTERN.test(fallbackTitle));
}

/** Geometry-derived fallback density before any multi-page prose chapter is measured (or in scroll mode). */
export function estimateBaselineCharsPerPage(params: {
  readonly fontSize: number;
  readonly lineHeight: number;
  readonly margin: number;
  readonly effectiveColumns: 1 | 2;
  readonly viewportWidth: number;
  readonly viewportHeight: number;
  readonly cjk?: boolean;
}): number {
  const fontSize = Math.max(10, Number.isFinite(params.fontSize) ? params.fontSize : 18);
  const lineHeight = Math.max(1.1, Number.isFinite(params.lineHeight) ? params.lineHeight : 1.7);
  const margin = Math.max(8, Number.isFinite(params.margin) ? params.margin : 24);
  const vw = Math.max(280, Number.isFinite(params.viewportWidth) ? params.viewportWidth : 800);
  const vh = Math.max(320, Number.isFinite(params.viewportHeight) ? params.viewportHeight : 640);

  const leafWidth = params.effectiveColumns === 2
    ? Math.max(160, (Math.min(vw, 1280) - margin * 2 - 48) / 2)
    : Math.max(200, Math.min(vw - margin * 2, 720));
  const contentHeight = Math.max(220, vh - 110);
  const charWidth = fontSize * (params.cjk !== false ? 1.05 : 0.58);
  const charsPerLine = Math.max(12, Math.floor(leafWidth / charWidth));
  const linesPerPage = Math.max(6, Math.floor(contentHeight / (fontSize * lineHeight)));
  return Math.max(150, Math.min(4000, Math.round(charsPerLine * linesPerPage * 0.78)));
}

export function resolveCharsPerPage(tracker: DensityTracker, baseline: number): number {
  if (tracker.effectivePages > 0 && tracker.totalChars > 0) {
    const measured = tracker.totalChars / tracker.effectivePages;
    if (Number.isFinite(measured) && measured >= MIN_CHARS_PER_PAGE && measured <= MAX_CHARS_PER_PAGE) {
      return measured;
    }
  }
  return Math.max(MIN_CHARS_PER_PAGE, Math.min(MAX_CHARS_PER_PAGE, baseline));
}

/**
 * O(N) aggregation of all linear chapters strictly after `currentSpineIndex`.
 * Intended to be memoized per `(chapterCounts, currentSpineIndex, charsPerPage, measuredSamples)`
 * so page turns inside the current chapter stay strictly O(1).
 */
export function computeLaterChaptersRemaining(
  chapterCounts: ChapterCountCollection | null | undefined,
  currentSpineIndex: number,
  charsPerPage: number,
  measuredSamples?: ReadonlyMap<number, DensitySample>,
): LaterChaptersRemaining {
  if (!chapterCounts || chapterCounts.counts.length === 0) {
    return { complete: false, chars: 0, pages: 0, exactPages: false };
  }
  const safeCpp = Math.max(MIN_CHARS_PER_PAGE, charsPerPage);
  let chars = 0;
  let pages = 0;
  let exactPages = true;
  for (let i = 0; i < chapterCounts.counts.length; i++) {
    if (!chapterCounts.linear[i]) continue;
    const item = chapterCounts.counts[i];
    if (item.value === null) {
      return { complete: false, chars: 0, pages: 0, exactPages: false };
    }
    if (i <= currentSpineIndex) continue;
    const c = item.value;
    chars += c;
    const measured = measuredSamples?.get(i);
    if (measured) {
      pages += measured.pages;
    } else if (c > 0) {
      exactPages = false;
      pages += Math.max(1, Math.ceil(c / safeCpp));
    }
  }
  return { complete: true, chars, pages, exactPages };
}

/** Strictly O(1) per page turn when supplied with memoized `later`. */
export function computeFooterRemainingMetrics(params: {
  readonly readingMode: "paginated" | "scroll";
  readonly currentPage: number;
  readonly pageCount: number;
  readonly leafRange: { readonly first: number; readonly last: number; readonly total: number } | null;
  readonly scrollProgress: number;
  readonly atEnd: boolean;
  readonly currentChapterChars: number | null;
  readonly charsPerPage: number;
  readonly later: LaterChaptersRemaining;
  /** True for CBZ comic books (pages are exact physical pages in a single spine item). */
  readonly isComic?: boolean;
  /** True for PDF books (each linear spine item is one physical PDF page). */
  readonly isPdf?: boolean;
  /** Linear 1-based chapter index and total linear chapters (used for PDF physical page count). */
  readonly linearChapter?: number | null;
  readonly linearTotal?: number;
}): FooterRemainingMetrics {
  const safeCpp = Math.max(MIN_CHARS_PER_PAGE, params.charsPerPage);

  // Comic: single spine containing physical pages.
  if (params.isComic) {
    const total = params.leafRange ? params.leafRange.total : Math.max(1, params.pageCount);
    const current = params.leafRange
      ? params.leafRange.last
      : Math.min(total, Math.max(1, params.currentPage + 1));
    const remaining = params.atEnd ? 0 : Math.max(0, total - current);
    return {
      chapterRemainingPages: remaining,
      bookRemainingPages: remaining,
      bookPagesExact: true,
      physicalPage: { current, total },
      chapterRemainingChars: null,
      bookRemainingChars: null,
    };
  }

  // PDF: each linear spine item is one physical PDF page.
  if (params.isPdf && params.linearTotal && params.linearTotal > 0) {
    const total = params.linearTotal;
    const current = Math.min(total, Math.max(1, params.linearChapter ?? 1));
    const remaining = params.atEnd ? 0 : Math.max(0, total - current);
    return {
      chapterRemainingPages: null,
      bookRemainingPages: remaining,
      bookPagesExact: true,
      physicalPage: { current, total },
      chapterRemainingChars: null,
      bookRemainingChars: null,
    };
  }

  const totalPagesInChapter = params.leafRange
    ? Math.max(1, params.leafRange.total)
    : Math.max(1, params.pageCount);
  const currentEndInChapter = params.leafRange
    ? Math.min(totalPagesInChapter, Math.max(1, params.leafRange.last))
    : Math.min(totalPagesInChapter, Math.max(1, params.currentPage + 1));

  const chapterRemainingPages = params.readingMode === "paginated"
    ? (params.atEnd ? 0 : Math.max(0, totalPagesInChapter - currentEndInChapter))
    : null;

  let chapterRemainingChars: number | null = null;
  if (params.currentChapterChars !== null && Number.isFinite(params.currentChapterChars) && params.currentChapterChars >= 0) {
    if (params.atEnd) {
      chapterRemainingChars = 0;
    } else if (params.readingMode === "scroll") {
      const clamped = Math.max(0, Math.min(1, params.scrollProgress));
      chapterRemainingChars = Math.max(0, Math.round(params.currentChapterChars * (1 - clamped)));
    } else {
      const readRatio = currentEndInChapter / totalPagesInChapter;
      chapterRemainingChars = Math.max(0, Math.round(params.currentChapterChars * (1 - readRatio)));
    }
  }

  if (!params.later.complete) {
    return {
      chapterRemainingPages,
      bookRemainingPages: null,
      bookPagesExact: false,
      physicalPage: null,
      chapterRemainingChars,
      bookRemainingChars: null,
    };
  }

  if (params.atEnd) {
    return {
      chapterRemainingPages: params.readingMode === "paginated" ? 0 : null,
      bookRemainingPages: 0,
      bookPagesExact: true,
      physicalPage: null,
      chapterRemainingChars: 0,
      bookRemainingChars: 0,
    };
  }

  const currentChapterRemPagesForBook = chapterRemainingPages !== null
    ? chapterRemainingPages
    : (chapterRemainingChars !== null && chapterRemainingChars > 0
        ? Math.ceil(chapterRemainingChars / safeCpp)
        : 0);

  const bookRemainingPages = currentChapterRemPagesForBook + params.later.pages;
  const bookPagesExact = params.readingMode === "paginated" && params.later.exactPages;
  const bookRemainingChars = (chapterRemainingChars ?? 0) + params.later.chars;

  return {
    chapterRemainingPages,
    bookRemainingPages,
    bookPagesExact,
    physicalPage: null,
    chapterRemainingChars,
    bookRemainingChars,
  };
}

function trimDecimalZero(value: number): string {
  const fixed = value.toFixed(1);
  return fixed.endsWith(".0") ? fixed.slice(0, -2) : fixed;
}

/** Compact, calm character count formatting matched to UI locale. */
export function formatCharCount(count: number, language: UiLocale): string {
  const safe = Math.max(0, Math.round(Number.isFinite(count) ? count : 0));
  if (language === "en") {
    if (safe >= 1000) return `${trimDecimalZero(safe / 1000)}k`;
    return String(safe);
  }
  const wan = language === "zh-TW" ? "萬字" : "万字";
  if (safe >= 10_000) return `${trimDecimalZero(safe / 10_000)} ${wan}`;
  if (safe >= 1_000) return `${trimDecimalZero(safe / 1_000)} 千字`;
  return `${safe} 字`;
}
