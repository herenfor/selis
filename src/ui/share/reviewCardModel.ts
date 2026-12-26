import type { BookReviewValue } from "../../core/bookReview/types";
import type { ShareRatio, ShareTemplate } from "./shareCardModel";

export type ReviewCardTemplate = Exclude<ShareTemplate, "vertical">;

export const REVIEW_CARD_TEMPLATES: readonly ReviewCardTemplate[] = ["paper", "cover", "night"];

export interface ReviewCardContent {
  readonly bookTitle: string;
  readonly author?: string;
  readonly verdictLabel?: string;
  readonly readingTimeLabel?: string;
  readonly dateLabel?: string;
  readonly review: BookReviewValue;
}

export interface ReviewCardOptions {
  readonly template: ReviewCardTemplate;
  readonly ratio: ShareRatio;
  readonly showRadar: boolean;
  readonly showQuote: boolean;
  readonly showTags: boolean;
  readonly showCover: boolean;
  readonly showBrand: boolean;
}

export const DEFAULT_REVIEW_CARD_OPTIONS: ReviewCardOptions = {
  template: "paper",
  ratio: "3:4",
  showRadar: true,
  showQuote: true,
  showTags: true,
  showCover: true,
  showBrand: true,
};

const STORAGE_KEY = "selis.reviewShareOptions.v1";

export function loadReviewCardOptions(): ReviewCardOptions {
  try {
    const raw = localStorage.getItem(STORAGE_KEY);
    if (!raw) return DEFAULT_REVIEW_CARD_OPTIONS;
    const parsed = JSON.parse(raw) as Partial<ReviewCardOptions>;
    const template: ReviewCardTemplate =
      parsed.template === "cover" || parsed.template === "night" || parsed.template === "paper"
        ? parsed.template
        : DEFAULT_REVIEW_CARD_OPTIONS.template;
    const ratio: ShareRatio =
      parsed.ratio === "3:4" || parsed.ratio === "1:1" || parsed.ratio === "9:16" || parsed.ratio === "long"
        ? parsed.ratio
        : DEFAULT_REVIEW_CARD_OPTIONS.ratio;
    return {
      template,
      ratio,
      showRadar: typeof parsed.showRadar === "boolean" ? parsed.showRadar : true,
      showQuote: typeof parsed.showQuote === "boolean" ? parsed.showQuote : true,
      showTags: typeof parsed.showTags === "boolean" ? parsed.showTags : true,
      showCover: typeof parsed.showCover === "boolean" ? parsed.showCover : true,
      showBrand: typeof parsed.showBrand === "boolean" ? parsed.showBrand : true,
    };
  } catch {
    return DEFAULT_REVIEW_CARD_OPTIONS;
  }
}

export function saveReviewCardOptions(options: ReviewCardOptions): void {
  try {
    localStorage.setItem(STORAGE_KEY, JSON.stringify(options));
  } catch {
    // Ignore storage quota or private-mode failures.
  }
}
