import { useEffect, useId, useRef } from "react";
import { APP_EDITION, appNameForEdition } from "../../../config/edition";
import type { ReleaseNote, ReleaseNoteCategory } from "../../../config/releaseNotes";
import {
  BUNDLED_SPONSORS_SNAPSHOT,
  selectCurrentYearFeaturedSponsors,
  type SponsorRecord,
  type SponsorsSnapshot,
} from "../../../config/sponsors";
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
  /** Injectable clock for deterministic tests; defaults to this device's year. */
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

function monogram(name: string): string {
  return [...name][0] ?? "✦";
}

function FeaturedSponsorBadges({ sponsors }: { sponsors: readonly SponsorRecord[] }) {
  return (
    <ul className="whats-new-sponsor-list">
      {sponsors.map((sponsor) => (
        <li key={sponsor.id} className="whats-new-sponsor-badge" data-sponsor-id={sponsor.id}>
          <span className="whats-new-sponsor-monogram" aria-hidden="true">{monogram(sponsor.name)}</span>
          <span className="whats-new-sponsor-name">{sponsor.name}</span>
        </li>
      ))}
    </ul>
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
  const product = appNameForEdition(APP_EDITION);
  const year = view.year ?? new Date().getFullYear();
  const featured = selectCurrentYearFeaturedSponsors(view.sponsorsSnapshot ?? BUNDLED_SPONSORS_SNAPSHOT, year);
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
                    {items.map(({ textKey }) => <li key={textKey}>{t(textKey)}</li>)}
                  </ul>
                </div>
              );
            })
            : <p className="whats-new-empty">{t("about.notesEmpty")}</p>}

          {featured.length > 0 && (
            <section className="whats-new-featured" aria-label={t("about.whatsNew.featuredHeading", { year: String(year) })}>
              <div className="whats-new-featured-head">
                <span className="whats-new-featured-spark" aria-hidden="true">✦</span>
                <div className="whats-new-featured-text">
                  <h3>{t("about.whatsNew.featuredHeading", { year: String(year) })}</h3>
                  <p>{t("about.whatsNew.featuredNote")}</p>
                </div>
              </div>
              <FeaturedSponsorBadges sponsors={featured} />
              <button type="button" className="whats-new-sponsored-action" onClick={props.onViewAllSponsors}>
                <span>{t("about.whatsNew.viewAllSponsors")}</span>
                <svg width="13" height="13" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="2"
                  strokeLinecap="round" strokeLinejoin="round" aria-hidden="true">
                  <path d="m9 6 6 6-6 6" />
                </svg>
              </button>
            </section>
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
