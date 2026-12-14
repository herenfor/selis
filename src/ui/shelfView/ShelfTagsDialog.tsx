import { useMemo, useRef, useState } from "react";
import { isComposingKey } from "../keyboard";
import { nativeErrorText } from "../localization/nativeErrorText";
import { useUiText } from "../localization/UiLanguageProvider";
import type { ShelfEntry } from "../shelf";
import type { TagEditMode } from "../shelf/bookCatalogStore";
import { useDismissLayer } from "../useDismissLayer";
import { useModalFocus } from "./useModalFocus";
import "../saveFileDialogs.css";

interface Props {
  entries: ShelfEntry[];
  library: ShelfEntry[];
  onUpdate(hashes: string[], mode: TagEditMode, tags: string[]): Promise<void>;
  onClose(): void;
}

export function ShelfTagsDialog({ entries, library, onUpdate, onClose }: Props) {
  const { t, tn } = useUiText();
  const single = entries.length === 1;
  const [selected, setSelected] = useState<string[]>(() => single ? entries[0].tags ?? [] : []);
  const [draft, setDraft] = useState("");
  const [saving, setSaving] = useState(false);
  const [error, setError] = useState("");
  const input = useRef<HTMLInputElement>(null);
  const { titleId, dialogProps } = useModalFocus(undefined, input);
  const close = () => { if (!saving) onClose(); };
  useDismissLayer(true, close);

  const tags = useMemo(() => {
    const counts = new Map<string, number>();
    for (const book of library) {
      for (const tag of new Set(book.tags)) counts.set(tag, (counts.get(tag) ?? 0) + 1);
    }
    return [...counts].sort((a, b) => b[1] - a[1]);
  }, [library]);
  const needle = draft.trim().toLocaleLowerCase();
  const suggestions = tags.length > 8 && needle ? tags.filter(([tag]) => tag.toLocaleLowerCase().includes(needle)) : tags;
  const full = single && selected.length >= 32;
  const pendingTag = Array.from(draft.trim()).slice(0, 32).join("");
  const effectiveSelected = pendingTag && !selected.includes(pendingTag) && !(single && selected.length >= 32)
    ? [...selected, pendingTag]
    : selected;
  const remove = (tag: string) => setSelected(selected.filter(value => value !== tag));
  const add = (tag: string) => {
    if (!full && tag && !selected.includes(tag)) setSelected([...selected, tag]);
    setDraft("");
  };
  const save = async (mode: TagEditMode) => {
    setSaving(true);
    try {
      await onUpdate(entries.map(e => e.contentHash ?? e.id), mode, effectiveSelected);
      onClose();
    } catch (err) {
      setError(nativeErrorText(err, t));
      setSaving(false);
    }
  };

  return <div className="save-file-backdrop" onClick={close}>
    <div className="save-file-dialog shelf-tags-dialog" {...dialogProps} onClick={e => e.stopPropagation()}>
      <header className="save-file-dialog-head">
        <h2 id={titleId}>{t("shelf.tags.manage")}</h2>
        <p>{single ? entries[0].title : tn("shelfMain.selection.count", entries.length, { count: entries.length })}</p>
      </header>
      <div className="save-file-dialog-body">
        <label className="shelf-filter-search">
          <input ref={input} type="text" value={draft} placeholder={t("shelf.tags.input")} aria-label={t("shelf.tags.input")}
            disabled={saving} onChange={e => setDraft(e.target.value)} onKeyDown={e => {
              if (e.key !== "Enter" || isComposingKey(e.nativeEvent)) return;
              e.preventDefault();
              add(Array.from(draft.trim()).slice(0, 32).join(""));
            }} />
        </label>
        <div className="save-file-muted">{t("shelf.tags.limit")}</div>
        <div className="shelf-tag-list" role="group" aria-label={t("shelf.tags.selected")}>
          {selected.map(tag => <button key={tag} type="button" disabled={saving} className="is-selected"
            aria-label={t("shelf.tags.unselect", { tag })} onClick={() => remove(tag)}>{tag} ×</button>)}
        </div>
        {tags.length > 0 && <>
          <div className="save-file-muted">{t("shelf.tags.library")}</div>
          <div className="shelf-tag-list">
            {suggestions.map(([tag, count]) => {
              const picked = selected.includes(tag);
              return <button key={tag} type="button" disabled={saving || (full && !picked)} aria-pressed={picked}
                onClick={() => picked ? remove(tag) : add(tag)}>{tag} <small>{count}</small></button>;
            })}
          </div>
        </>}
        {error && <div role="alert">{error}</div>}
      </div>
      <footer className="save-file-dialog-actions">
        <button type="button" disabled={saving} onClick={close}>{t("common.cancel")}</button>
        {!single && <button type="button" disabled={saving || !effectiveSelected.length} onClick={() => void save("remove")}>{t("shelf.tags.remove")}</button>}
        <button type="button" className="primary" disabled={saving || (!single && !effectiveSelected.length)}
          onClick={() => void save(single ? "set" : "add")}>{t(single ? "common.confirm" : "shelf.tags.add")}</button>
      </footer>
    </div>
  </div>;
}
