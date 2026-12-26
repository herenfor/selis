import type { useUiText } from "../../ui/localization/UiLanguageProvider";

type T = ReturnType<typeof useUiText>["t"];

export function bangumiErrorText(t: T, error: unknown): string {
  const raw = error instanceof Error ? error.message : String(error ?? "");
  const code = raw.trim();
  switch (code) {
    case "invalid-token":
      return t("bookReview.bangumi.error.invalidToken");
    case "unauthorized":
      return t("bookReview.bangumi.error.unauthorized");
    case "not-connected":
      return t("bookReview.bangumi.error.notConnected");
    case "not-found":
      return t("bookReview.bangumi.error.notFound");
    case "rate-limited":
      return t("bookReview.bangumi.error.rateLimited");
    case "timeout":
      return t("bookReview.bangumi.error.timeout");
    case "network":
      return t("bookReview.bangumi.error.network");
    case "secret-unavailable":
      return t("bookReview.bangumi.error.secretUnavailable");
    case "comment-too-long":
      return t("bookReview.bangumi.error.commentTooLong");
    default:
      return t("bookReview.bangumi.error.unknown", { error: code || "unknown" });
  }
}
