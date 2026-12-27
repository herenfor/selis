import { EpubFormatError, type EpubIssueCode } from "../core/epubValidation";
import { kindleFailureNotice, kindleOpenFailureKind } from "./kindleFormatNotice";
import { nativeErrorText } from "./localization/nativeErrorText";
import { uiText } from "./localization/UiLanguageProvider";

/** 开书失败的统一描述；UI 只按字段决定展示，不解析后端文案。 */
export interface BookOpenFailure {
  message: string;
  sourceUnavailable: boolean;
  /** 书名；开书入口能提供时填入，用于错误页标题。 */
  title?: string;
  /** 非标准 EPUB 的 fatal 错误；存在时显示整页错误页。 */
  format?: { code: EpubIssueCode; detail: string };
}

/** Native commands may reject with a string or `{ code, message }` object. */
export function bookOpenErrorMessage(error: unknown): string {
  if (typeof error === "string" && error.trim()) return nativeErrorText(error);
  if (typeof error === "object" && error !== null) {
    const record = error as { code?: unknown; message?: unknown };
    const hasCode = typeof record.code === "string" && record.code.trim().length > 0;
    const hasMsg = typeof record.message === "string" && record.message.trim().length > 0;
    if (hasCode || hasMsg) return nativeErrorText(error);
  }
  return uiText("notice.openFailure.noReason");
}

// Machine codes from the source commands' {code, message} rejection (C3a).
// Only these codes decide the notice; the backend message is never parsed.
const SOURCE_FAILURES = {
  "source-unbound": { key: "notice.openFailure.unbound", sourceUnavailable: true },
  "source-missing": { key: "notice.openFailure.missing", sourceUnavailable: true },
  "source-changed": { key: "notice.openFailure.changed", sourceUnavailable: true },
  "source-unavailable": { key: "notice.openFailure.unavailable", sourceUnavailable: true },
  "relink-mismatch": { key: "notice.openFailure.relinkMismatch", sourceUnavailable: false },
} as const;

function sourceFailureCode(error: unknown): keyof typeof SOURCE_FAILURES | null {
  if (typeof error !== "object" || error === null || !("code" in error)) return null;
  const { code } = error;
  return typeof code === "string" && Object.hasOwn(SOURCE_FAILURES, code)
    ? code as keyof typeof SOURCE_FAILURES
    : null;
}

export function describeBookOpenFailure(error: unknown): BookOpenFailure {
  // 非标准 EPUB：前端加载器抛出的可识别错误，直接带错误码给整页错误页。
  if (error instanceof EpubFormatError) {
    return {
      message: error.message,
      sourceUnavailable: false,
      format: { code: error.code, detail: error.detail },
    };
  }
  const code = sourceFailureCode(error);
  if (code) {
    const failure = SOURCE_FAILURES[code];
    return { message: uiText(failure.key), sourceUnavailable: failure.sourceUnavailable };
  }
  // A Kindle read failure is not a lost binding: never offer relink for it.
  const kindle = kindleOpenFailureKind(error);
  if (kindle) return { message: kindleFailureNotice(kindle).text, sourceUnavailable: false };
  // `failed`, unknown codes, repository, permission and transient IPC errors
  // are not proof of a lost source.
  return { message: bookOpenErrorMessage(error), sourceUnavailable: false };
}
