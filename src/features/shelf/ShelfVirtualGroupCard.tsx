import { useUiText, type Translate } from "../../ui/localization/UiLanguageProvider";
import { UNKNOWN_SHELF_AUTHOR, type ShelfVirtualGroup } from "../../ui/shelf/bookMetaDisplay";
import { folderSelectionState } from "../../ui/shelfFolderSelection";
import { RolePills } from "../../ui/shelfView/CreatorLabels";
import { ArrowLeftIcon, CheckIcon, TagIcon } from "../../ui/shelfView/icons";
import type { ActiveVirtualGroup } from "../../ui/shelfView/useShelfGrouping";
import type { ThumbnailProvider } from "../../ui/thumbnail";
import { Cover, ShelfCoverMosaic } from "./shelfCards";

function groupName(group: ActiveVirtualGroup, t: Translate) {
  return group.groupBy === "author" && group.name === UNKNOWN_SHELF_AUTHOR ? t("shelf.unknownAuthor") : group.name;
}

export function ShelfGroupPath({ group, onBack }: { group: ActiveVirtualGroup; onBack(): void }) {
  const { t } = useUiText();
  const label = t(`shelfMenu.group.${group.groupBy}`);
  return <div className="shelf-folder-path-bar">
    <button type="button" className="shelf-folder-path-back" onClick={onBack} aria-label={t("shelfMain.folder.up")}><ArrowLeftIcon /></button>
    <button type="button" className="shelf-folder-path-crumb" onClick={onBack}>
      {t("shelf.group.path", { label, name: groupName(group, t) })}
    </button>
  </div>;
}

export function ShelfVirtualGroupCard({ group, provider, list, selected, onActivate }: {
  group: ShelfVirtualGroup;
  provider: ThumbnailProvider;
  list: boolean;
  selected?: ReadonlySet<string>;
  onActivate(): void;
}) {
  const { t, tn } = useUiText();
  const { groupBy, books, badges } = group;
  const name = groupName(group, t);
  const count = tn(groupBy === "series" ? "shelf.group.volumes" : "shelf.group.books", books.length, { count: books.length });
  const icon = groupBy === "tag" ? <TagIcon /> : (
    <svg className="shelf-svg-icon" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="1.75" strokeLinecap="round" aria-hidden="true">
      {groupBy === "author" ? <><circle cx="12" cy="7" r="4" /><path d="M4 21a8 8 0 0 1 16 0" /></>
        : <path d="M3 4v16h5V4zM11 4v16m3-15 5-1 3 15-5 1z" />}
    </svg>
  );
  const state = selected && folderSelectionState(books, selected);
  const button = <button type="button" className="shelf-card-primary" aria-label={`${name} · ${count}`}
    role={selected ? "checkbox" : undefined} aria-checked={selected && (state === "mixed" ? "mixed" : state === "all")} />;
  const check = selected && <span className={`shelf-card-checkbox ${state === "all" ? "checked" : state}`} aria-hidden="true">
    {state === "all" && <CheckIcon />}{state === "mixed" && <span className="shelf-card-checkbox-dash" />}
  </span>;
  const props = { "data-group-key": group.key, title: `${name} · ${count}`, onClick: onActivate };
  const highlight = state === "all" ? " selected" : "";
  if (list) {
    const thumb = (book: typeof books[number]) => <div key={book.id} className="shelf-table-thumb-box"><Cover entry={book} provider={provider} /></div>;
    return <tr {...props} className={`shelf-table-row shelf-group-row${highlight}`}>
      <td>{button}{check ?? icon}</td>
      <td className="shelf-table-cover-col">{thumb(books[0])}</td>
      <td><div className="shelf-table-title-cell">
        {books.length > 1 && <div className="shelf-group-thumbs">{books.slice(1, 4).map(thumb)}</div>}
        <span className="shelf-table-title">{name}<RolePills roles={badges} /></span>
      </div></td>
      <td /><td /><td /><td /><td className="shelf-table-action-cell"><span className="shelf-capsule-count">{count}</span></td>
    </tr>;
  }
  return <div {...props} className={`shelf-card shelf-folder-card shelf-group-card${highlight}`}>
    {button}
    <div className="shelf-cover-box shelf-folder-cover-box">
      {check}<ShelfCoverMosaic books={books} provider={provider} />
    </div>
    <div className="shelf-card-info">
      <div className="shelf-card-title">{icon}<span className="shelf-folder-card-title-text">{name}<RolePills roles={badges} /></span></div>
      <div className="shelf-card-meta"><span className="shelf-card-creator">{count}</span><span className="shelf-card-subline">&nbsp;</span></div>
    </div>
  </div>;
}
