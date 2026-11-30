import { useUiText } from "../localization/UiLanguageProvider";
import {
  structureIssues,
  type BookStructureReport,
} from "../../core/epubValidation";
import { BOOK_STRUCTURE_ISSUE_LABEL } from "./bookStructureLabels";
import "./bookStructure.css";

export interface BookStructureWarningDialogProps {
  report: BookStructureReport;
  /** 书名，只用于读屏标题；界面标题保持通用。 */
  title: string;
  dontAsk: boolean;
  onDontAskChange(value: boolean): void;
  onClose(): void;
  onOpenLog(): void;
}

function WarningTriangle() {
  return (
    <svg viewBox="0 0 24 24" aria-hidden="true">
      <path d="M12 3.5l9 16H3z" />
      <path d="M12 9.5v4.5" />
      <circle cx="12" cy="17" r="0.6" fill="currentColor" stroke="none" />
    </svg>
  );
}

/** 实质结构问题：首次打开时弹出，可勾选「这本书不再提示」。 */
export function BookStructureWarningDialog(props: BookStructureWarningDialogProps) {
  const { t } = useUiText();
  const issues = structureIssues(props.report);
  const count = issues.length;
  return (
    <div
      className="book-structure-backdrop"
      role="presentation"
      onClick={(event) => {
        if (event.target === event.currentTarget) props.onClose();
      }}
    >
      <div
        className="book-structure-dialog"
        role="dialog"
        aria-modal="true"
        aria-labelledby="book-structure-title"
        aria-describedby="book-structure-lead"
      >
        <button
          type="button"
          className="book-structure-close"
          aria-label={t("bookStructure.dialog.close")}
          onClick={props.onClose}
        >
          <svg viewBox="0 0 24 24" aria-hidden="true">
            <path d="M6 6l12 12M18 6L6 18" />
          </svg>
        </button>

        <div className="book-structure-head">
          <span className="book-structure-icon"><WarningTriangle /></span>
          <div className="book-structure-heading">
            <h2 id="book-structure-title">{t("bookStructure.dialog.title", { count })}</h2>
            <p id="book-structure-lead">{t("bookStructure.dialog.lead")}</p>
          </div>
        </div>

        <ul className="book-structure-issues" aria-label={props.title}>
          {issues.map((issue) => (
            <li key={issue.code} className="book-structure-issue">
              <span className={`book-structure-dot ${issue.severity}`} aria-hidden="true" />
              <div className="book-structure-issue-body">
                <div className="book-structure-issue-label">
                  <span>{t(BOOK_STRUCTURE_ISSUE_LABEL[issue.code])}</span>
                  {issue.count > 1 && (
                    <span className="book-structure-count">
                      {t("bookStructure.issue.count", { count: issue.count })}
                    </span>
                  )}
                </div>
                {issue.detail && <div className="book-structure-detail">{issue.detail}</div>}
              </div>
            </li>
          ))}
        </ul>

        <label className="book-structure-dont-ask">
          <input
            type="checkbox"
            checked={props.dontAsk}
            onChange={(event) => props.onDontAskChange(event.target.checked)}
          />
          <span>{t("bookStructure.dialog.dontAsk")}</span>
        </label>

        <div className="book-structure-actions">
          <button type="button" className="book-structure-btn ghost" onClick={props.onOpenLog}>
            {t("bookStructure.dialog.log")}
          </button>
          <button type="button" className="book-structure-btn primary" onClick={props.onClose}>
            {t("bookStructure.dialog.ok")}
          </button>
        </div>
      </div>
    </div>
  );
}

export interface BookStructureWarningBannerProps {
  count: number;
  onDetails(): void;
  onClose(): void;
}

/** 轻微问题/弹窗关闭后的常驻入口：不遮挡正文，不阻断阅读。 */
export function BookStructureWarningBanner(props: BookStructureWarningBannerProps) {
  const { t } = useUiText();
  return (
    <div className="book-structure-banner" role="status">
      <span className="book-structure-banner-icon"><WarningTriangle /></span>
      <span className="book-structure-banner-text">
        {t("bookStructure.banner.text", { count: props.count })}
      </span>
      <button type="button" className="book-structure-banner-link" onClick={props.onDetails}>
        {t("bookStructure.banner.details")}
      </button>
      <button
        type="button"
        className="book-structure-banner-close"
        aria-label={t("bookStructure.banner.close")}
        onClick={props.onClose}
      >
        <svg viewBox="0 0 24 24" aria-hidden="true">
          <path d="M6 6l12 12M18 6L6 18" />
        </svg>
      </button>
    </div>
  );
}
