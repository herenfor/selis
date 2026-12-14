import { useRef, type ReactNode } from "react";
import type { BookCreator } from "../../core/types";
import { useUiText } from "../localization/UiLanguageProvider";
import type { ShelfEntry } from "../shelf";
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
  onManageTags?(): void;
  onRefreshMetadata?(hash: string): Promise<number>;
  onClose(): void;
}

function languageName(code: string, locale: string) {
  try { return new Intl.DisplayNames(locale, { type: "language" }).of(code.replace(/_/g, "-")); }
  catch { return code; } // Some books contain a name instead of a language tag.
}

export function ShelfBookInfoDialog({ entry, provider, onManageTags, onRefreshMetadata, onClose }: Props) {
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
  const row = (label: string, value: ReactNode) => <div><dt>{label}</dt><dd>{value}</dd></div>;

  return <div className="save-file-backdrop" onClick={onClose}>
    <div className="save-file-dialog shelf-book-info-dialog" {...dialogProps} onClick={event => event.stopPropagation()}>
      <div className="shelf-book-info-scroll">
        <header className="save-file-dialog-head">
          <span className="shelf-action-head-cover" aria-hidden="true"><Cover entry={entry} provider={provider} /></span>
          <div><h2 id={titleId}>{entry.title}</h2>{seriesLabel && <p>{seriesLabel}</p>}</div>
        </header>
        <dl className="save-file-dialog-body">
          {creators.length > 0 && row(t("shelf.info.creators"), people(creators))}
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
          {entry.fileName && row(t("shelf.info.fileName"), entry.fileName)}
          {entry.addedAtMs > 0 && row(t("shelf.info.added"), new Date(entry.addedAtMs).toLocaleString(locale, { dateStyle: "medium", timeStyle: "short" }))}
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
