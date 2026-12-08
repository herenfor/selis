import { useId } from "react";
import {
  AFDIAN_SPONSOR_URL,
  BUNDLED_SPONSORS_SNAPSHOT,
  selectSponsorsForCredits,
  type SponsorRecord,
  type SponsorsSnapshot,
} from "../../../config/sponsors";
import { openExternalPage } from "../../../ui/appUpdate/appUpdateStore";
import { useUiText } from "../../../ui/localization/UiLanguageProvider";

/** The primary tester's public profile; the only hand-maintained credit entry. */
export const PRIMARY_TESTER_URL = "https://github.com/mcss1314";

const EXTERNAL_LINK = (
  <svg className="about-sponsor-external" width="14" height="14" viewBox="0 0 24 24" fill="none"
    stroke="currentColor" strokeWidth="2" strokeLinecap="round" strokeLinejoin="round" aria-hidden="true">
    <path d="M14 5h5v5M19 5l-8 8M18 14v4a1 1 0 0 1-1 1H6a1 1 0 0 1-1-1V7a1 1 0 0 1 1-1h4" />
  </svg>
);

function monogram(name: string): string {
  return [...name][0] ?? "✦";
}

function SponsorChips({ sponsors, featured }: { sponsors: readonly SponsorRecord[]; featured: boolean }) {
  return (
    <ul className={`about-sponsors-chips${featured ? " is-featured" : ""}`}>
      {sponsors.map((sponsor) => (
        <li key={sponsor.id} className={`about-sponsor-chip${featured ? " is-featured" : ""}`} data-sponsor-id={sponsor.id}>
          {featured && <span className="about-sponsor-monogram" aria-hidden="true">{monogram(sponsor.name)}</span>}
          <span className="about-sponsor-name">{sponsor.name}</span>
        </li>
      ))}
    </ul>
  );
}

/**
 * Thanks & Sponsors: the static Afdian wall bundled with this build, plus the
 * one hand-maintained contributor credit. Featured sponsors are always shown
 * above supporters, each group newest first; the app never fetches this list.
 */
export function SponsorsPanel({ snapshot = BUNDLED_SPONSORS_SNAPSHOT }: { readonly snapshot?: SponsorsSnapshot }) {
  const { t } = useUiText();
  const panelId = useId();
  const { featured, supporters } = selectSponsorsForCredits(snapshot);
  const empty = featured.length === 0 && supporters.length === 0;

  return (
    <div className="about-sponsors">
      <p className="about-sponsors-intro">{t("about.sponsors.intro")}</p>

      {featured.length > 0 && (
        <section className="about-sponsors-section is-featured" aria-labelledby={`${panelId}-featured`}>
          <div className="about-sponsors-head">
            <span className="about-sponsors-title" id={`${panelId}-featured`}>{t("about.sponsors.featuredSection")}</span>
            <span className="about-sponsors-hint">{t("about.sponsors.featuredHint")}</span>
          </div>
          <SponsorChips sponsors={featured} featured />
        </section>
      )}

      {supporters.length > 0 && (
        <section className="about-sponsors-section" aria-labelledby={`${panelId}-supporters`}>
          <div className="about-sponsors-head">
            <span className="about-sponsors-title" id={`${panelId}-supporters`}>{t("about.sponsors.supportersSection")}</span>
            <span className="about-sponsors-hint">{t("about.sponsors.supportersHint")}</span>
          </div>
          <SponsorChips sponsors={supporters} featured={false} />
        </section>
      )}

      {empty && <p className="about-sponsors-empty">{t("about.sponsors.empty")}</p>}

      <section className="about-sponsors-section is-contributors" aria-labelledby={`${panelId}-contributors`}>
        <div className="about-sponsors-head">
          <span className="about-sponsors-title" id={`${panelId}-contributors`}>{t("about.sponsors.contributorsSection")}</span>
        </div>
        <button type="button" className="about-sponsor-contributor" onClick={() => openExternalPage(PRIMARY_TESTER_URL)}>
          <span className="about-sponsor-contributor-text">
            <span className="about-sponsor-contributor-name">mcss1314</span>
            <span className="about-sponsor-contributor-role">{t("about.sponsors.primaryTesterRole")}</span>
          </span>
          {EXTERNAL_LINK}
        </button>
      </section>

      <footer className="about-sponsors-footer">
        <p className="about-sponsors-snapshot">
          {snapshot.syncedOn
            ? t("about.sponsors.snapshotSyncedOn", { date: snapshot.syncedOn })
            : t("about.sponsors.snapshotPending")}
        </p>
        <button type="button" className="about-sponsors-afdian" onClick={() => openExternalPage(AFDIAN_SPONSOR_URL)}>
          <span className="about-sponsors-afdian-icon" aria-hidden="true">
            <svg width="18" height="18" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="1.8"
              strokeLinecap="round" strokeLinejoin="round">
              <path d="M12 20s-7-4.4-7-9.5A4.5 4.5 0 0 1 12 7a4.5 4.5 0 0 1 7 3.5C19 15.6 12 20 12 20z" />
            </svg>
          </span>
          <span className="about-sponsors-afdian-text">
            <strong>{t("about.sponsors.afdianAction")}</strong>
            <small>{t("about.sponsors.afdianDetail")}</small>
          </span>
          {EXTERNAL_LINK}
        </button>
      </footer>
    </div>
  );
}
