export type BangumiCollectionType = 1 | 2 | 3 | 4 | 5;

export interface BookReviewDimension {
  id: string;
  label: string;
  /** Integer 1..=10 */
  score: number;
}

export interface BookReviewBangumiLink {
  subjectId: number;
  subjectName: string;
  subjectNameCn?: string;
  collectionType?: BangumiCollectionType;
  lastSyncedAtMs?: number;
}

export interface BookReviewValue {
  /** Bangumi-style 1..=10 integer rating. Omitted when unrated. */
  rating?: number;
  comment: string;
  /** Empty (omitted) or 3..=6 dimension scores for radar chart. */
  dimensions?: BookReviewDimension[];
  dimensionPreset?: string;
  tags?: string[];
  featuredNoteId?: string;
  featuredQuote?: string;
  bangumi?: BookReviewBangumiLink;
  updatedAtMs: number;
}

export type ReviewRatingFilter = "all" | "rated" | "high" | "unrated";

export type ReviewPresetId = "fiction" | "light-novel" | "non-fiction" | "manga";

export interface ReviewPresetAxisSpec {
  id: string;
  defaultScore: number;
}

export interface ReviewPresetSpec {
  id: ReviewPresetId;
  axes: readonly ReviewPresetAxisSpec[];
}

export interface RadarPoint {
  x: number;
  y: number;
  angle: number;
  labelX: number;
  labelY: number;
}
