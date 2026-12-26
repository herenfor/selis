import type {
  BookReviewBangumiLink,
  BookReviewDimension,
  BookReviewValue,
  RadarPoint,
  ReviewPresetId,
  ReviewPresetSpec,
} from "./types";

export const MIN_REVIEW_RATING = 1;
export const MAX_REVIEW_RATING = 10;
export const MIN_REVIEW_DIMENSIONS = 3;
export const MAX_REVIEW_DIMENSIONS = 6;
export const MAX_REVIEW_DIMENSION_LABEL_CHARS = 24;
export const MAX_REVIEW_DIMENSION_ID_CHARS = 40;
export const MAX_REVIEW_COMMENT_CHARS = 4000;
export const MAX_REVIEW_QUOTE_CHARS = 600;
export const MAX_REVIEW_TAGS = 10;
export const MAX_REVIEW_TAG_CHARS = 32;
export const BANGUMI_COMMENT_MAX_CHARS = 380;

export const REVIEW_DIMENSION_PRESETS: readonly ReviewPresetSpec[] = [
  {
    id: "fiction",
    axes: [
      { id: "plot", defaultScore: 7 },
      { id: "writing", defaultScore: 7 },
      { id: "character", defaultScore: 7 },
      { id: "world", defaultScore: 7 },
      { id: "pacing", defaultScore: 7 },
      { id: "aftertaste", defaultScore: 7 },
    ],
  },
  {
    id: "light-novel",
    axes: [
      { id: "plot", defaultScore: 7 },
      { id: "character", defaultScore: 7 },
      { id: "world", defaultScore: 7 },
      { id: "writing", defaultScore: 7 },
      { id: "fun", defaultScore: 7 },
      { id: "illustration", defaultScore: 7 },
    ],
  },
  {
    id: "non-fiction",
    axes: [
      { id: "insight", defaultScore: 7 },
      { id: "depth", defaultScore: 7 },
      { id: "structure", defaultScore: 7 },
      { id: "clarity", defaultScore: 7 },
      { id: "practicality", defaultScore: 7 },
    ],
  },
  {
    id: "manga",
    axes: [
      { id: "art", defaultScore: 7 },
      { id: "panel", defaultScore: 7 },
      { id: "plot", defaultScore: 7 },
      { id: "character", defaultScore: 7 },
      { id: "atmosphere", defaultScore: 7 },
    ],
  },
];

export function getReviewPresetSpec(id: ReviewPresetId): ReviewPresetSpec {
  return REVIEW_DIMENSION_PRESETS.find((preset) => preset.id === id) ?? REVIEW_DIMENSION_PRESETS[0];
}

export function clampReviewScore(score: number): number {
  if (!Number.isFinite(score)) return 7;
  return Math.max(MIN_REVIEW_RATING, Math.min(MAX_REVIEW_RATING, Math.round(score)));
}

export function codePointSlice(text: string, maxCodePoints: number): string {
  const chars = Array.from(text);
  if (chars.length <= maxCodePoints) return text;
  return chars.slice(0, maxCodePoints).join("");
}

export function codePointLength(text: string): number {
  return Array.from(text).length;
}

export function hasMeaningfulReview(review: BookReviewValue | null | undefined): boolean {
  if (!review) return false;
  return (
    (typeof review.rating === "number" && review.rating >= MIN_REVIEW_RATING && review.rating <= MAX_REVIEW_RATING)
    || review.comment.trim().length > 0
    || (review.dimensions?.length ?? 0) >= MIN_REVIEW_DIMENSIONS
    || (review.tags?.length ?? 0) > 0
    || Boolean(review.featuredQuote?.trim())
    || Boolean(review.bangumi?.subjectId)
  );
}

function normalizeBangumiLink(link: BookReviewBangumiLink | undefined): BookReviewBangumiLink | undefined {
  if (!link) return undefined;
  const subjectId = Math.floor(link.subjectId);
  if (!Number.isSafeInteger(subjectId) || subjectId < 1) return undefined;
  const subjectName = codePointSlice(link.subjectName.trim(), 256);
  if (!subjectName) return undefined;
  const subjectNameCn = link.subjectNameCn?.trim()
    ? codePointSlice(link.subjectNameCn.trim(), 256)
    : undefined;
  const collectionType =
    link.collectionType && link.collectionType >= 1 && link.collectionType <= 5
      ? link.collectionType
      : undefined;
  const lastSyncedAtMs =
    typeof link.lastSyncedAtMs === "number" && Number.isSafeInteger(link.lastSyncedAtMs) && link.lastSyncedAtMs >= 0
      ? link.lastSyncedAtMs
      : undefined;
  return {
    subjectId,
    subjectName,
    ...(subjectNameCn ? { subjectNameCn } : {}),
    ...(collectionType ? { collectionType } : {}),
    ...(lastSyncedAtMs !== undefined ? { lastSyncedAtMs } : {}),
  };
}

export function normalizeBookReview(
  input: BookReviewValue | null | undefined,
  nowMs = Date.now(),
): BookReviewValue | null {
  if (!input) return null;
  const rating =
    typeof input.rating === "number" && Number.isFinite(input.rating)
      ? clampReviewScore(input.rating)
      : undefined;
  const comment = codePointSlice(input.comment.trim(), MAX_REVIEW_COMMENT_CHARS);

  const seenIds = new Set<string>();
  const rawDimensions = (input.dimensions ?? [])
    .map((dim, index) => {
      const id = codePointSlice(dim.id.trim() || `dim_${index + 1}`, MAX_REVIEW_DIMENSION_ID_CHARS);
      const label = codePointSlice(dim.label.trim(), MAX_REVIEW_DIMENSION_LABEL_CHARS);
      return { id, label, score: clampReviewScore(dim.score) };
    })
    .filter((dim) => {
      if (!dim.id || !dim.label || seenIds.has(dim.id)) return false;
      seenIds.add(dim.id);
      return true;
    })
    .slice(0, MAX_REVIEW_DIMENSIONS);

  const dimensions = rawDimensions.length >= MIN_REVIEW_DIMENSIONS ? rawDimensions : undefined;
  const dimensionPreset =
    dimensions && input.dimensionPreset?.trim()
      ? codePointSlice(input.dimensionPreset.trim(), 40)
      : undefined;

  const seenTags = new Set<string>();
  const tags = (input.tags ?? [])
    .map((tag) => codePointSlice(tag.trim(), MAX_REVIEW_TAG_CHARS))
    .filter((tag) => {
      if (!tag) return false;
      const key = tag.toLowerCase();
      if (seenTags.has(key)) return false;
      seenTags.add(key);
      return true;
    })
    .slice(0, MAX_REVIEW_TAGS);

  const featuredQuote = input.featuredQuote?.trim()
    ? codePointSlice(input.featuredQuote.trim(), MAX_REVIEW_QUOTE_CHARS)
    : undefined;
  const featuredNoteId =
    featuredQuote && input.featuredNoteId?.trim()
      ? codePointSlice(input.featuredNoteId.trim(), 128)
      : undefined;
  const bangumi = normalizeBangumiLink(input.bangumi);

  const updatedAtMs =
    Number.isSafeInteger(input.updatedAtMs) && input.updatedAtMs >= 0
      ? input.updatedAtMs
      : Math.max(0, Math.floor(nowMs));

  const normalized: BookReviewValue = {
    ...(rating !== undefined ? { rating } : {}),
    comment,
    ...(dimensions ? { dimensions } : {}),
    ...(dimensionPreset ? { dimensionPreset } : {}),
    ...(tags.length > 0 ? { tags } : {}),
    ...(featuredNoteId ? { featuredNoteId } : {}),
    ...(featuredQuote ? { featuredQuote } : {}),
    ...(bangumi ? { bangumi } : {}),
    updatedAtMs,
  };

  return hasMeaningfulReview(normalized) ? normalized : null;
}

export function computeDimensionAverage(dimensions: readonly BookReviewDimension[] | undefined): number | null {
  if (!dimensions || dimensions.length === 0) return null;
  const sum = dimensions.reduce((acc, item) => acc + clampReviewScore(item.score), 0);
  return Math.round((sum / dimensions.length) * 10) / 10;
}

/**
 * Shared trigonometry for both interactive SVG radar chart and Canvas 2D share card.
 * Axis 0 points straight up (-90deg), proceeding clockwise.
 */
export function computeRadarGeometry(
  count: number,
  cx: number,
  cy: number,
  radius: number,
  labelOffset: number,
  scores?: readonly number[],
): RadarPoint[] {
  if (count < MIN_REVIEW_DIMENSIONS) return [];
  const step = (Math.PI * 2) / count;
  const start = -Math.PI / 2;
  const points: RadarPoint[] = [];
  for (let i = 0; i < count; i += 1) {
    const angle = start + i * step;
    const cos = Math.cos(angle);
    const sin = Math.sin(angle);
    const ratio = scores ? clampReviewScore(scores[i] ?? 0) / MAX_REVIEW_RATING : 1;
    points.push({
      x: cx + cos * radius * ratio,
      y: cy + sin * radius * ratio,
      angle,
      labelX: cx + cos * (radius + labelOffset),
      labelY: cy + sin * (radius + labelOffset),
    });
  }
  return points;
}

export function formatDimensionsInline(dimensions: readonly BookReviewDimension[] | undefined): string {
  if (!dimensions || dimensions.length < MIN_REVIEW_DIMENSIONS) return "";
  return dimensions.map((dim) => `${dim.label} ${dim.score}`).join(" · ");
}

/**
 * Bangumi v0 collection comment has a hard 380-character cap.
 * Optionally appends a compact dimension summary like "[剧情9/文笔8/人物9]".
 */
export function formatBangumiCollectionComment(
  comment: string,
  dimensions?: readonly BookReviewDimension[],
  appendDimensions = false,
): { text: string; truncated: boolean } {
  const base = comment.trim();
  const suffix =
    appendDimensions && dimensions && dimensions.length >= MIN_REVIEW_DIMENSIONS
      ? `[${dimensions.map((d) => `${d.label}${d.score}`).join("/")}]`
      : "";
  const combined = base && suffix ? `${base}\n${suffix}` : base || suffix;
  if (codePointLength(combined) <= BANGUMI_COMMENT_MAX_CHARS) {
    return { text: combined, truncated: false };
  }
  if (suffix && codePointLength(suffix) < BANGUMI_COMMENT_MAX_CHARS - 4) {
    const budget = BANGUMI_COMMENT_MAX_CHARS - codePointLength(suffix) - 2;
    const clippedBase = `${codePointSlice(base, Math.max(0, budget - 1)).trimEnd()}…`;
    return { text: `${clippedBase}\n${suffix}`, truncated: true };
  }
  return {
    text: `${codePointSlice(combined, BANGUMI_COMMENT_MAX_CHARS - 1).trimEnd()}…`,
    truncated: true,
  };
}

export interface ReviewShareTextInput {
  title: string;
  author?: string;
  verdictLabel?: string;
  review: BookReviewValue;
  readingTimeLabel?: string;
}

export function formatReviewShareText(input: ReviewShareTextInput): string {
  const lines: string[] = [];
  const header = input.author?.trim()
    ? `《${input.title}》 — ${input.author.trim()}`
    : `《${input.title}》`;
  lines.push(header);

  if (typeof input.review.rating === "number") {
    const verdict = input.verdictLabel ? ` · ${input.verdictLabel}` : "";
    lines.push(`★ ${input.review.rating}/10${verdict}`);
  }
  if (input.review.dimensions && input.review.dimensions.length >= MIN_REVIEW_DIMENSIONS) {
    lines.push(formatDimensionsInline(input.review.dimensions));
  }
  if (input.review.comment.trim()) {
    lines.push("", input.review.comment.trim());
  }
  if (input.review.featuredQuote?.trim()) {
    lines.push("", `「${input.review.featuredQuote.trim()}」`);
  }
  const metaParts: string[] = [];
  if (input.readingTimeLabel?.trim()) metaParts.push(input.readingTimeLabel.trim());
  if (input.review.tags && input.review.tags.length > 0) {
    metaParts.push(input.review.tags.map((tag) => `#${tag}`).join(" "));
  }
  if (input.review.bangumi?.subjectId) {
    metaParts.push(`https://bgm.tv/subject/${input.review.bangumi.subjectId}`);
  }
  if (metaParts.length > 0) {
    lines.push("", metaParts.join(" · "));
  }
  return lines.join("\n");
}
