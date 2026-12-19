import { useState } from "react";
import { nativeErrorText } from "../localization/nativeErrorText";
import type { PlainMessageKey } from "../localization/core";
import { useUiText } from "../localization/UiLanguageProvider";
import type { ShelfEntry } from "../shelf";
import type { ManualReadingStatus } from "../shelf/bookCatalogStore";
import { useDismissLayer } from "../useDismissLayer";
import { useModalFocus } from "./useModalFocus";
import "../saveFileDialogs.css";

/** `null` means automatic: the status follows the saved reading progress again. */
export type ReadingStatusChoice = ManualReadingStatus | null;

interface Props {
  entries: ShelfEntry[];
  onUpdate(hashes: string[], status: ReadingStatusChoice): Promise<void>;
  onClose(): void;
}

const OPTIONS: ReadonlyArray<{ status: ReadingStatusChoice; label: PlainMessageKey }> = [
  { status: null, label: "shelfMain.readingStatus.auto" },
  { status: "reading", label: "shelfMain.readingStatus.reading" },
  { status: "unread", label: "shelfMain.readingStatus.unread" },
  { status: "finished", label: "shelfMain.readingStatus.finished" },
  { status: "shelved", label: "shelfMain.readingStatus.shelved" },
];

export function ShelfReadingStatusDialog({ entries, onUpdate, onClose }: Props) {
  const { t, tn } = useUiText();
  const single = entries.length === 1;
  const [saving, setSaving] = useState(false);
  const [error, setError] = useState("");
  const { titleId, dialogProps } = useModalFocus();
  const close = () => { if (!saving) onClose(); };
  useDismissLayer(true, close);
  // Only one book can show its current manual status; a mixed selection shows none.
  const current = single ? entries[0].readingStatus ?? null : null;
  const pickedStatus = (status: ReadingStatusChoice) => single && current === status;

  const choose = async (status: ReadingStatusChoice) => {
    setSaving(true);
    setError("");
    try {
      await onUpdate(entries.map(e => e.contentHash ?? e.id), status);
      setSaving(false);
      onClose();
    } catch (err) {
      setError(nativeErrorText(err, t));
      setSaving(false);
    }
  };

  return <div className="save-file-backdrop" onClick={close}>
    <div className="save-file-dialog shelf-status-dialog" {...dialogProps} onClick={e => e.stopPropagation()}>
      <header className="save-file-dialog-head">
        <h2 id={titleId}>{t("shelfMain.readingStatus.manage")}</h2>
        <p>{single ? entries[0].title : tn("shelfMain.selection.count", entries.length, { count: entries.length })}</p>
      </header>
      <div className="save-file-dialog-body">
        <div className="shelf-status-list" role="group" aria-label={t("shelfMain.readingStatus.options")}>
          {OPTIONS.map(({ status, label }) => {
            const picked = pickedStatus(status);
            return <button key={label} type="button" disabled={saving} className={picked ? "is-selected" : undefined}
              aria-pressed={picked} onClick={() => void choose(status)}>{t(label)}</button>;
          })}
        </div>
        <div className="save-file-muted">{t("shelfMain.readingStatus.restartHint")}</div>
        {error && <div role="alert">{error}</div>}
      </div>
      <footer className="save-file-dialog-actions">
        <button type="button" disabled={saving} onClick={close}>{t("common.cancel")}</button>
      </footer>
    </div>
  </div>;
}
