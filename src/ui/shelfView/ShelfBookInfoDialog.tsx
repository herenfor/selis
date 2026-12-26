import { useEffect, useRef, useState, type ReactNode } from "react";
import { clampReviewScore, MIN_REVIEW_DIMENSIONS } from "../../core/bookReview/presets";
import type { BookCreator } from "../../core/types";
import { RadarChartSvg } from "../../features/book-review/RadarChartSvg";
import "../../features/book-review/bookReview.css";
import { getRuntimeCapabilities } from "../../platform/runtimeCapabilities";
import type { PlainMessageKey } from "../localization/core";
import { useUiText } from "../localization/UiLanguageProvider";
import { formatReadingDuration } from "../readingLetter/letterFormat";
import { CopyIcon } from "../readerIcons";
import { readShelfBookLocation, type BookLocationInfo, type ShelfEntry } from "../shelf";
import { creatorRoleName, entryCreators, formatSeriesLabel } from "../shelf/bookMetaDisplay";
import type { ThumbnailProvider } from "../thumbnail";
import { useDismissLayer } from "../useDismissLayer";
import { Cover, formatFileSize } from "./cards";
import { useMetadataRefresh } from "./useMetadataRefresh";
import { useModalFocus } from "./useModalFocus";
import "../saveFileDialogs.css";
import "./shelfBookInfoDialog.css";

interface Props {
  entry: ShelfEntry;
  provider: ThumbnailProvider;
  /** Recorded total reading seconds for this book in the normal library; omitted in private shelf. */
  readingSeconds?: number;
  hideLocation?: boolean;
  loadLocation?: typeof readShelfBookLocation;
  onManageTags?(): void;
  onEditReview?(): void;
  onShareReviewCard?(): void;
  onRefreshMetadata?(hash: string): Promise<number>;
  onClose(): void;
}

function languageName(code: string, locale: string) {
  try { return new Intl.DisplayNames(locale, { type: "language" }).of(code.replace(/_/g, "-")); }
  catch { return code; } // Some books contain a name instead of a language tag.
}

function CopyButton({ field, text }: { field: string; text: string }) {
  const { t } = useUiText();
  const label = t("shelf.info.copy", { field });
  const [message, setMessage] = useState("");
  useEffect(() => {
    if (!message) return;
    const timer = setTimeout(() => setMessage(""), 1500);
    return () => clearTimeout(timer);
  }, [message]);

  async function copy() {
    const copied = await navigator.clipboard?.writeText(text).then(() => true, () => false);
    setMessage(t(copied ? "shelf.info.copied" : "shelf.info.copyFailed"));
  }

  return <button className="shelf-info-copy" type="button" title={label} aria-label={label} onClick={copy}>
    {message ? <span role="status">{message}</span> : <CopyIcon size={16} />}
  </button>;
}

function row(label: string, value: ReactNode, copyText?: string) {
  return <div><dt>{label}</dt><dd>{value}{copyText && <CopyButton field={label} text={copyText} />}</dd></div>;
}

function LocationRows({ hash, load }: { hash: string; load: typeof readShelfBookLocation }) {
  const { t } = useUiText();
  const [location, setLocation] = useState<BookLocationInfo | null>(null);
  useEffect(() => {
    let cancelled = false;
    void load(hash).then(info => { if (!cancelled) setLocation(info); }).catch(() => null);
    return () => { cancelled = true; };
  }, [hash, load]);
  if (!location) return null;

  const { storageKind, originalPath, actualPath } = location;
  const mode = storageKind === "managed" && getRuntimeCapabilities().platform === "android"
    ? t("shelf.info.storage.androidManaged") : t(`shelf.info.storage.${storageKind}`);
  return <>
    {row(t("shelf.info.storage"), mode)}
    {originalPath && originalPath !== actualPath && row(
      t(storageKind === "android-document" ? "shelf.info.sourceLocation" : "shelf.info.originalPath"), originalPath, originalPath,
    )}
    {actualPath && row(t("shelf.info.actualPath"), actualPath, actualPath)}
  </>;
}

export function ShelfBookInfoDialog({ entry, provider, readingSeconds, hideLocation, loadLocation = readShelfBookLocation,
  onManageTags, onEditReview, onShareReviewCard, onRefreshMetadata, onClose }: Props) {
  const { t, locale } = useUiText();
  const closeButton = useRef<HTMLButtonElement>(null);
  const { titleId, dialogProps } = useModalFocus(undefined, closeButton);
  useDismissLayer(true, onClose);
  const { refresh, refreshing, message } = useMetadataRefresh(
    onRefreshMetadata && (() => onRefreshMetadata(entry.contentHash ?? entry.id)), t("shelf.info.unreadable"),
  );
  const { series, contributors, subjects, publisher, description } = entry.richMeta ?? {};
  const seriesLabel = series && formatSeriesLabel(series);
  const language = entry.language?.trim();
  const creators = entryCreators(entry);
  const people = (list: BookCreator[]) => list.map(({ name, role }, index) => {
    const label = creatorRoleName(role, t);
    return <span key={index}>{name}{label && <span className="shelf-filter-role-pill">{label}</span>}</span>;
  });
  const pills = (list: string[]) => list.map(value => <span key={value} className="shelf-tag-pill">{value}</span>);

  return <div className="save-file-backdrop" onClick={onClose}>
    <div className="save-file-dialog shelf-book-info-dialog" {...dialogProps} onClick={event => event.stopPropagation()}>
      <div className="shelf-book-info-scroll">
        <header className="save-file-dialog-head">
          <span className="shelf-action-head-cover" aria-hidden="true"><Cover entry={entry} provider={provider} /></span>
          <div>
            <div className="shelf-info-title">
              <h2 id={titleId}>{entry.title}</h2>
              <CopyButton field={t("shelfMain.table.title")} text={entry.title} />
            </div>
            {seriesLabel && <p>{seriesLabel}</p>}
          </div>
        </header>
        <dl className="save-file-dialog-body">
          {creators.length > 0 && row(t("shelf.info.creators"), people(creators), creators.map(c => c.name).join(" · "))}
          {seriesLabel && row(t("shelfMenu.filter.series"), seriesLabel)}
          {(entry.tags?.length || onManageTags) && row(t("shelf.info.tags"), <>
            {pills(entry.tags ?? [])}
            {onManageTags && <button type="button" onClick={onManageTags}>{t("shelf.tags.manage")}</button>}
          </>)}
          {!!contributors?.length && row(t("shelf.info.contributors"), people(contributors))}
          {!!subjects?.length && row(t("shelfMenu.filter.subject"), pills(subjects))}
          {language && row(t("shelfMenu.filter.language"), languageName(language, locale))}
          {publisher && row(t("shelf.role.pbl"), publisher)}
          {entry.fileSize > 0 && row(t("shelf.info.fileSize"), formatFileSize(entry.fileSize))}
          {entry.fileName && row(t("shelf.info.fileName"), entry.fileName, entry.fileName)}
          {!hideLocation && entry.contentHash && <LocationRows key={entry.contentHash} hash={entry.contentHash} load={loadLocation} />}
          {typeof readingSeconds === "number" && Number.isFinite(readingSeconds) && row(
            t("shelf.info.readingTime"),
            readingSeconds <= 0
              ? t("shelf.info.readingTime.none")
              : readingSeconds < 60
                ? t("shelf.info.readingTime.underMinute")
                : formatReadingDuration(readingSeconds, t),
          )}
          {entry.addedAtMs > 0 && row(t("shelf.info.added"), new Date(entry.addedAtMs).toLocaleString(locale, { dateStyle: "medium", timeStyle: "short" }))}
          {(entry.review || onEditReview) && (
            <div className="shelf-book-description">
              <dt>{t("bookReview.info.title")}</dt>
              <dd>
                <div className="shelf-info-review-box">
                  {entry.review ? (
                    <>
                      <div className="shelf-info-review-head">
                        <div className="book-review-score-readout">
                          {typeof entry.review.rating === "number" ? (
                            <>
                              <span className="shelf-rating-badge">
                                {t("bookReview.score.badge", { score: entry.review.rating })}
                              </span>
                              <span className="book-review-verdict is-rated">
                                {t(`bookReview.verdict.${clampReviewScore(entry.review.rating)}` as PlainMessageKey)}
                              </span>
                            </>
                          ) : (
                            <span className="book-review-verdict">{t("bookReview.score.unrated")}</span>
                          )}
                        </div>
                        {entry.review.bangumi?.subjectId && (
                          <span className="book-review-meta">
                            {t("bookReview.info.bangumiLinked", { id: entry.review.bangumi.subjectId })}
                          </span>
                        )}
                      </div>
                      {(entry.review.dimensions?.length ?? 0) >= MIN_REVIEW_DIMENSIONS && (
                        <div className="book-review-radar-canvas">
                          <RadarChartSvg dimensions={entry.review.dimensions!} size={168} compact />
                        </div>
                      )}
                      {entry.review.comment && (
                        <p className="shelf-info-review-comment">{entry.review.comment}</p>
                      )}
                      {!!entry.review.tags?.length && (
                        <div className="book-review-tag-list">
                          {pills(entry.review.tags.map((tag) => `#${tag}`))}
                        </div>
                      )}
                    </>
                  ) : (
                    <p className="book-review-meta">{t("bookReview.info.empty")}</p>
                  )}
                  <div className="shelf-info-review-actions">
                    {onEditReview && (
                      <button type="button" className="ui-btn" onClick={onEditReview}>
                        {t(entry.review ? "bookReview.action.edit" : "bookReview.action.rate")}
                      </button>
                    )}
                    {onShareReviewCard && (
                      <button type="button" className="ui-btn" onClick={onShareReviewCard}>
                        {t("bookReview.action.shareCard")}
                      </button>
                    )}
                  </div>
                </div>
              </dd>
            </div>
          )}
          {description && <div className="shelf-book-description"><dt>{t("shelf.info.description")}</dt><dd>{description}</dd></div>}
        </dl>
      </div>
      {message && <p className="save-file-muted" role="status">{message}</p>}
      <footer className="save-file-dialog-actions">
        {onRefreshMetadata && <button type="button" disabled={refreshing || entry.available === false}
          onClick={() => void refresh()}>{t(refreshing ? "shelf.metadata.refreshing" : "shelf.info.refresh")}</button>}
        <button ref={closeButton} type="button" className="primary" onClick={onClose}>{t("common.close")}</button>
      </footer>
    </div>
  </div>;
}
