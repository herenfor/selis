import { useUiText } from "../../ui/localization/UiLanguageProvider";
import { CloseIcon } from "../../ui/readerIcons";
import "./bookReview.css";

export interface BookEndReviewSlipProps {
  visible: boolean;
  onQuickRate(score: number): void;
  onOpenFull(): void;
  onDismiss(): void;
}

const QUICK_SCORES = [1, 2, 3, 4, 5, 6, 7, 8, 9, 10] as const;

/**
 * Quiet, non-blocking book-end rating slip shown once when reaching the end
 * of an unrated book. Tapping a score saves immediately or opens the full review
 * dialog without interrupting navigation.
 */
export function BookEndReviewSlip({
  visible,
  onQuickRate,
  onOpenFull,
  onDismiss,
}: BookEndReviewSlipProps) {
  const { t } = useUiText();
  if (!visible) return null;

  return (
    <aside className="book-end-review-slip" aria-label={t("bookReview.bookEnd.prompt")}>
      <span className="book-end-review-prompt">{t("bookReview.bookEnd.prompt")}</span>
      <div className="book-end-review-scores" role="group" aria-label={t("bookReview.score.label")}>
        {QUICK_SCORES.map((score) => (
          <button
            key={score}
            type="button"
            className="book-end-review-score"
            aria-label={t("bookReview.score.outOf", { score })}
            onClick={() => onQuickRate(score)}
          >
            {score}
          </button>
        ))}
      </div>
      <div className="book-end-review-actions">
        <button type="button" className="ui-btn" onClick={onOpenFull}>
          {t("bookReview.bookEnd.openFull")}
        </button>
        <button
          type="button"
          className="ui-quiet-btn"
          aria-label={t("bookReview.bookEnd.dismiss")}
          title={t("bookReview.bookEnd.dismiss")}
          onClick={onDismiss}
        >
          <CloseIcon size={14} />
        </button>
      </div>
    </aside>
  );
}
