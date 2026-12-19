import { useEffect, useId, useRef } from "react";
import { APP_PRODUCT_NAME } from "../../../config/edition";
import type { ReleaseNote, ReleaseNoteCategory } from "../../../config/releaseNotes";
import {
  BUNDLED_SPONSORS_SNAPSHOT,
  selectCurrentYearFeaturedSponsors,
  snapshotDisplayYear,
  type SponsorRecord,
  type SponsorsSnapshot,
} from "../../../config/sponsors";
import { openExternalPage } from "../../../ui/appUpdate/appUpdateStore";
import { SponsorBadge } from "../../../ui/controls";
import { useExitPresence } from "../../../ui/menuMotion";
import { useDismissLayer } from "../../../ui/useDismissLayer";
import { useUiText } from "../../../ui/localization/UiLanguageProvider";
import type { PlainMessageKey } from "../../../ui/localization/core";
import "./whatsNew.css";

export type WhatsNewKind = "welcome" | "updated" | "manual";

/** Which card is on screen; the release note itself follows the running version. */
export interface WhatsNewPresentation {
  readonly kind: WhatsNewKind;
  /** Present for "updated": the version this copy upgraded from. */
  readonly fromVersion?: string;
}

export interface WhatsNewDialogProps {
  /** Kept mounted during the exit animation by useExitPresence; defaults to visible. */
  readonly open?: boolean;
  readonly kind: WhatsNewKind;
  readonly version: string;
  readonly releaseNote: ReleaseNote | null;
  /** Present for "updated": the version this copy upgraded from. */
  readonly fromVersion?: string;
  /** Optional heading and legacy credit year; defaults to the snapshot year. */
  readonly year?: number;
  readonly sponsorsSnapshot?: SponsorsSnapshot;
  /** Primary button: Start Reading (welcome) or Got It. */
  readonly onAcknowledge: () => void;
  /** Any dismissal: close button, Escape, Android back or the backdrop. */
  readonly onClose: () => void;
  /** "View Full Credits": dismiss and open Settings › About with Sponsors expanded. */
  readonly onViewAllSponsors: () => void;
}

const RELEASE_CATEGORIES: readonly ReleaseNoteCategory[] = ["new", "improved", "fixed"];
const RELEASE_CATEGORY_KEYS: Readonly<Record<ReleaseNoteCategory, PlainMessageKey>> = {
  new: "about.category.new",
  improved: "about.category.improved",
  fixed: "about.category.fixed",
};

interface DialogView {
  readonly kind: WhatsNewKind;
  readonly version: string;
  readonly releaseNote: ReleaseNote | null;
  readonly fromVersion?: string;
  readonly year?: number;
  readonly sponsorsSnapshot?: SponsorsSnapshot;
}

function SpotlightCard({ sponsor, wide }: { sponsor: SponsorRecord; wide: boolean }) {
  const { t } = useUiText();
  const { name, note, url } = sponsor;
  return (
    <li className={`whats-new-sponsor-card${url ? " has-link" : ""}${note ? "" : " is-compact"}`} data-sponsor-id={sponsor.id}>
      <span className="whats-new-sponsor-monogram" aria-hidden="true">{[...name][0] ?? "✦"}</span>
      <div className="whats-new-sponsor-identity">
        <span className="whats-new-sponsor-name" title={name}>{name}</span>
        <span className="whats-new-sponsor-badge">{t("about.whatsNew.featuredBadge")}</span>
      </div>
      {url && (
        <button type="button" className={`whats-new-sponsor-link ${wide ? "is-pill" : "is-icon"}`}
          aria-label={t("about.whatsNew.featuredVisitSite", { name })} onClick={() => openExternalPage(url)}>
          {wide && t("about.whatsNew.featuredSiteShort")}
          <svg width="13" height="13" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="2"
            strokeLinecap="round" strokeLinejoin="round" aria-hidden="true">
            <path d="M14 5h5v5M19 5l-8 8M18 14v4a1 1 0 0 1-1 1H6a1 1 0 0 1-1-1V7a1 1 0 0 1 1-1h4" />
          </svg>
        </button>
      )}
      {note && <p className="whats-new-sponsor-note">{note}</p>}
    </li>
  );
}

function SponsorSpotlight({ sponsors, year, onViewAll }: {
  sponsors: readonly SponsorRecord[];
  year: number;
  onViewAll: () => void;
}) {
  const { t } = useUiText();
  const headingId = useId();
  const wide = sponsors.length <= 2;
  return (
    <section className="whats-new-featured" aria-labelledby={headingId}>
      <div className="whats-new-featured-head">
        <span className="whats-new-featured-spark" aria-hidden="true">✦</span>
        <div className="whats-new-featured-text">
          <h3 id={headingId}>{t("about.whatsNew.featuredHeading", { year: String(year) })}</h3>
          <p>{t("about.whatsNew.featuredNote")}</p>
        </div>
      </div>
      <ul className={`whats-new-sponsor-list ${wide ? "is-single" : "is-double"}`}>
        {sponsors.map((sponsor) => <SpotlightCard key={sponsor.id} sponsor={sponsor} wide={wide} />)}
      </ul>
      <div className="whats-new-featured-actions">
        <button type="button" className="whats-new-sponsored-action" onClick={onViewAll}>
          <span>{t("about.whatsNew.viewAllSponsors")}</span>
          <svg width="13" height="13" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="2"
            strokeLinecap="round" strokeLinejoin="round" aria-hidden="true">
            <path d="m9 6 6 6-6 6" />
          </svg>
        </button>
        <span className="whats-new-featured-origin">{t("about.whatsNew.featuredAfdianHint")}</span>
      </div>
    </section>
  );
}

/**
 * Startup release overview. Welcome greets a first launch; updated explains an
 * upgrade; manual replays the same card from Settings › About. When this year's
 * featured sponsors exist they sit above the primary action; otherwise the
 * whole block is omitted.
 */
export function WhatsNewDialog(props: WhatsNewDialogProps) {
  const { t } = useUiText();
  const titleId = useId();
  const leadId = useId();
  const dialogRef = useRef<HTMLDivElement>(null);
  const isOpen = props.open !== false;
  const lastView = useRef<DialogView>({
    kind: props.kind,
    version: props.version,
    releaseNote: props.releaseNote,
    fromVersion: props.fromVersion,
    year: props.year,
    sponsorsSnapshot: props.sponsorsSnapshot,
  });
  if (isOpen) {
    lastView.current = {
      kind: props.kind,
      version: props.version,
      releaseNote: props.releaseNote,
      fromVersion: props.fromVersion,
      year: props.year,
      sponsorsSnapshot: props.sponsorsSnapshot,
    };
  }
  const { present, closing } = useExitPresence(isOpen);
  useDismissLayer(isOpen, props.onClose);
  useEffect(() => {
    if (isOpen) dialogRef.current?.focus();
  }, [isOpen]);

  if (!present) return null;
  const view = lastView.current;
  const product = APP_PRODUCT_NAME;
  const snapshot = view.sponsorsSnapshot ?? BUNDLED_SPONSORS_SNAPSHOT;
  const headingYear = view.year ?? snapshotDisplayYear(snapshot, new Date().getFullYear());
  const featured = selectCurrentYearFeaturedSponsors(snapshot, headingYear);
  const title = view.kind === "welcome"
    ? t("about.whatsNew.welcomeTitle", { product })
    : view.kind === "updated"
      ? t("about.whatsNew.updatedTitle", { product, version: view.version })
      : t("about.whatsNew.versionTitle", { product, version: view.version });
  const lead = view.kind === "welcome"
    ? t("about.whatsNew.welcomeLead")
    : view.kind === "updated"
      ? t("about.whatsNew.updatedFrom", { from: view.fromVersion ?? "" })
      : null;

  return (
    <div className={`whats-new-layer${closing ? " is-closing" : ""}`}>
      <div className="whats-new-backdrop" aria-hidden="true" onClick={props.onClose} />
      <div className="whats-new-dialog" role="dialog" aria-modal="true" aria-labelledby={titleId}
        aria-describedby={lead ? leadId : undefined} ref={dialogRef} tabIndex={-1}>
        <header className="whats-new-head">
          <span className="whats-new-mark" aria-hidden="true">
            <svg width="24" height="24" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="1.8"
              strokeLinecap="round" strokeLinejoin="round">
              <path d="M4 5.5c2.7-1.2 5.3-1.2 8 .7v12.6c-2.7-1.9-5.3-1.9-8-.7z" />
              <path d="M20 5.5c-2.7-1.2-5.3-1.2-8 .7v12.6c2.7-1.9 5.3-1.9 8-.7z" />
            </svg>
          </span>
          <div className="whats-new-head-text">
            <h2 className="whats-new-title" id={titleId}>{title}</h2>
            <div className="whats-new-meta">
              <span className="whats-new-version">v{view.version}</span>
              {view.releaseNote?.releasedOn && <span>{t("about.releasedOn", { date: view.releaseNote.releasedOn })}</span>}
            </div>
          </div>
          <button type="button" className="whats-new-close" aria-label={t("about.whatsNew.close")} onClick={props.onClose}>
            <svg width="14" height="14" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="2.2"
              strokeLinecap="round" aria-hidden="true"><path d="M6 6l12 12M18 6 6 18" /></svg>
          </button>
        </header>

        <div className="whats-new-body">
          {lead && <p className="whats-new-lead" id={leadId}>{lead}</p>}
          <div className="whats-new-notes-heading">{t("about.whatsNew.notesHeading")}</div>
          {view.releaseNote && view.releaseNote.items.length > 0
            ? RELEASE_CATEGORIES.map((category) => {
              const items = view.releaseNote!.items.filter((item) => item.category === category);
              if (items.length === 0) return null;
              return (
                <div className="whats-new-group" key={category}>
                  <div className="whats-new-group-title">{t(RELEASE_CATEGORY_KEYS[category])}</div>
                  <ul className="whats-new-list">
                    {items.map(({ textKey, sponsoredBy }) => (
                      <li key={textKey}>
                        <span>{t(textKey)}</span>
                        {sponsoredBy && <SponsorBadge name={sponsoredBy.name} />}
                      </li>
                    ))}
                  </ul>
                </div>
              );
            })
            : <p className="whats-new-empty">{t("about.notesEmpty")}</p>}

          {featured.length > 0 && (
            <SponsorSpotlight sponsors={featured} year={headingYear} onViewAll={props.onViewAllSponsors} />
          )}
        </div>

        <footer className="whats-new-footer">
          <button type="button" className="ui-btn is-primary whats-new-primary" onClick={props.onAcknowledge}>
            {view.kind === "welcome" ? t("about.whatsNew.startReading") : t("about.whatsNew.gotIt")}
          </button>
        </footer>
      </div>
    </div>
  );
}
