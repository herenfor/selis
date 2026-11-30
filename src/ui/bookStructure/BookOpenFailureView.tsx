import { useState } from "react";
import { APP_VERSION } from "../../config/appVersion";
import type { EpubIssueCode } from "../../core/epubValidation";
import { useUiText } from "../localization/UiLanguageProvider";
import { BOOK_STRUCTURE_REASON_LABEL } from "./bookStructureLabels";
import "./bookStructure.css";

export interface BookOpenFailureViewProps {
  title: string;
  code: EpubIssueCode;
  detail: string;
  onBack(): void;
}

type CopyState = "idle" | "ok" | "failed";

function FailureIcon() {
  return (
    <svg viewBox="0 0 24 24" aria-hidden="true">
      <path d="M12 3.5l9 16H3z" />
      <path d="M12 9.5v4.5" />
      <circle cx="12" cy="17" r="0.6" fill="currentColor" stroke="none" />
    </svg>
  );
}

/** 无法打开：整页错误，替代阅读区；背后没有可读内容，所以不用弹窗。 */
export function BookOpenFailureView(props: BookOpenFailureViewProps) {
  const { t } = useUiText();
  const [copyState, setCopyState] = useState<CopyState>("idle");

  const copyDiagnostics = async () => {
    const text = [
      `SeLis ${APP_VERSION}`,
      `book: ${props.title}`,
      `code: ${props.code}`,
      `detail: ${props.detail}`,
    ].join("\n");
    try {
      await navigator.clipboard.writeText(text);
      setCopyState("ok");
    } catch {
      setCopyState("failed");
    }
  };

  const copyLabel = copyState === "ok"
    ? t("bookStructure.openFailed.copied")
    : copyState === "failed"
      ? t("bookStructure.openFailed.copyFailed")
      : t("bookStructure.openFailed.copy");

  return (
    <div className="book-open-failure" role="alert">
      <div className="book-open-failure-card">
        <span className="book-open-failure-icon"><FailureIcon /></span>
        <h1>{t("bookStructure.openFailed.title", { title: props.title })}</h1>
        <span className="book-open-failure-badge">{t("bookStructure.openFailed.badge")}</span>
        <p className="book-open-failure-reason">{t(BOOK_STRUCTURE_REASON_LABEL[props.code])}</p>
        {props.detail && <p className="book-open-failure-detail"><code>{props.detail}</code></p>}
        <p className="book-open-failure-explain">{t("bookStructure.openFailed.explain")}</p>

        <div className="book-open-failure-hints">
          <div className="book-open-failure-hints-title">{t("bookStructure.openFailed.hint.title")}</div>
          <ul>
            <li>{t("bookStructure.openFailed.hint.convert")}</li>
            <li>{t("bookStructure.openFailed.hint.redownload")}</li>
            <li>{t("bookStructure.openFailed.hint.drm")}</li>
          </ul>
        </div>

        <details className="book-open-failure-tech">
          <summary>{t("bookStructure.openFailed.tech")}</summary>
          <pre>{t("bookStructure.openFailed.code", { code: props.code })}</pre>
          {props.detail && <pre>{props.detail}</pre>}
        </details>

        <div className="book-open-failure-actions">
          <button type="button" className="book-structure-btn ghost" onClick={() => void copyDiagnostics()}>
            {copyLabel}
          </button>
          <button type="button" className="book-structure-btn primary" onClick={props.onBack}>
            {t("bookStructure.openFailed.back")}
          </button>
        </div>
      </div>
    </div>
  );
}
