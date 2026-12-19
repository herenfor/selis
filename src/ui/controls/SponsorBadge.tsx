import { useUiText } from "../localization/UiLanguageProvider";
import "./sponsorBadge.css";

export interface SponsorBadgeProps {
  /** Optional sponsor nickname; when omitted renders a generic sponsor-request pill. */
  readonly name?: string;
  readonly className?: string;
}

/**
 * Shared compact starlight pill (`✦`) marking a release-note feature requested
 * by a sponsor (`src/ui/controls/SponsorBadge`). Shares the warm starlight
 * palette of the Afdian sponsor credits in What's New and About.
 */
export function SponsorBadge({ name, className = "" }: SponsorBadgeProps) {
  const { t } = useUiText();
  const cleanName = name?.trim() ?? "";
  return (
    <span
      className={`ui-sponsor-badge ${className}`.trim()}
      title={t("about.releaseNote.sponsoredTooltip")}
    >
      <span className="ui-sponsor-badge-star" aria-hidden="true">✦</span>
      <span>
        {cleanName
          ? t("about.releaseNote.sponsoredBy", { name: cleanName })
          : t("about.releaseNote.sponsored")}
      </span>
    </span>
  );
}
