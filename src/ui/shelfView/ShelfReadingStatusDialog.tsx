import { useRef, useState } from "react";
import { nativeErrorText } from "../localization/nativeErrorText";
import type { PlainMessageKey } from "../localization/core";
import { useUiText } from "../localization/UiLanguageProvider";
import type { ShelfEntry } from "../shelf";
import type { ManualReadingStatus } from "../shelf/bookCatalogStore";
import { useSheetDrag } from "../sheetDrag";
import { useDismissLayer } from "../useDismissLayer";
import { CloseIcon } from "./icons";
import { useModalFocus } from "./useModalFocus";
import "../shelfSettings.css";

/** `null` means automatic: the status follows the saved reading progress again. */
export type ReadingStatusChoice = ManualReadingStatus | null;

interface Props {
  entries: ShelfEntry[];
  /** "sheet": phone bottom sheet with swipe-to-dismiss; "dialog": compact desktop panel. */
  presentation?: "dialog" | "sheet";
  onUpdate(hashes: string[], status: ReadingStatusChoice): Promise<void>;
  onClose(): void;
}

const OPTIONS: ReadonlyArray<{
  status: ReadingStatusChoice;
  label: PlainMessageKey;
  desc: PlainMessageKey;
}> = [
  { status: null, label: "shelfMain.readingStatus.auto", desc: "shelfMain.readingStatus.auto.desc" },
  { status: "reading", label: "shelfMain.readingStatus.reading", desc: "shelfMain.readingStatus.reading.desc" },
  { status: "unread", label: "shelfMain.readingStatus.unread", desc: "shelfMain.readingStatus.restartHint" },
  { status: "finished", label: "shelfMain.readingStatus.finished", desc: "shelfMain.readingStatus.finished.desc" },
  { status: "shelved", label: "shelfMain.readingStatus.shelved", desc: "shelfMain.readingStatus.shelved.desc" },
];

function StatusOptionIcon({ status }: { status: ReadingStatusChoice }) {
  switch (status) {
    case null:
      return (
        <svg width="16" height="16" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="1.8" strokeLinecap="round" strokeLinejoin="round" aria-hidden="true">
          <path d="M4 8h16M4 16h16" />
          <circle cx="9" cy="8" r="2.2" fill="var(--panel-surface, var(--panel-bg))" />
          <circle cx="15" cy="16" r="2.2" fill="var(--panel-surface, var(--panel-bg))" />
        </svg>
      );
    case "reading":
      return (
        <svg width="16" height="16" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="1.8" strokeLinecap="round" strokeLinejoin="round" aria-hidden="true">
          <path d="M2 5.5A2.5 2.5 0 0 1 4.5 3H12v16H4.5A2.5 2.5 0 0 0 2 21V5.5Z" />
          <path d="M22 5.5A2.5 2.5 0 0 0 19.5 3H12v16h7.5A2.5 2.5 0 0 1 22 21V5.5Z" />
        </svg>
      );
    case "unread":
      return (
        <svg width="16" height="16" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="1.8" strokeLinecap="round" strokeLinejoin="round" aria-hidden="true">
          <path d="M3 12a9 9 0 1 0 3-6.7L3 8" />
          <path d="M3 3v5h5" />
        </svg>
      );
    case "finished":
      return (
        <svg width="16" height="16" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="1.8" strokeLinecap="round" strokeLinejoin="round" aria-hidden="true">
          <circle cx="12" cy="12" r="9" />
          <path d="m8.5 12.2 2.4 2.4 4.8-5.1" />
        </svg>
      );
    case "shelved":
      return (
        <svg width="16" height="16" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="1.8" strokeLinecap="round" strokeLinejoin="round" aria-hidden="true">
          <rect x="3" y="4" width="18" height="4" rx="1.2" />
          <path d="M5 8v10a2 2 0 0 0 2 2h10a2 2 0 0 0 2-2V8" />
          <path d="M10 12h4" />
        </svg>
      );
  }
}

function SelectedCheckIcon() {
  return (
    <svg width="16" height="16" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="2.4" strokeLinecap="round" strokeLinejoin="round" aria-hidden="true">
      <path d="m5 12.5 4.5 4.5L19 7.5" />
    </svg>
  );
}

export function ShelfReadingStatusDialog({ entries, presentation = "dialog", onUpdate, onClose }: Props) {
  const { t, tn } = useUiText();
  const single = entries.length === 1;
  const sheet = presentation === "sheet";
  const [saving, setSaving] = useState(false);
  const [error, setError] = useState("");
  const backdropRef = useRef<HTMLDivElement>(null);
  const panelRef = useRef<HTMLDivElement>(null);
  const listRef = useRef<HTMLDivElement>(null);
  const { titleId, dialogProps } = useModalFocus(panelRef);
  const close = () => { if (!saving) onClose(); };
  useDismissLayer(true, close);
  const { dragging, grip } = useSheetDrag({
    sheetRef: panelRef,
    backdropRef,
    contentRef: listRef,
    disabled: !sheet || saving,
    onDismiss: close,
  });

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

  const subtitle = single
    ? entries[0].title
    : tn("shelfMain.selection.count", entries.length, { count: entries.length });

  return (
    <div className={`shelf-status-layer${sheet ? " is-sheet" : ""}`}>
      <div ref={backdropRef} className="shelf-status-backdrop" aria-hidden="true" onClick={close} />
      <div
        className={`shelf-status-dialog${dragging ? " is-dragging" : ""}`}
        {...dialogProps}
        onClick={e => e.stopPropagation()}
      >
        {sheet && (
          <div className="shelf-status-grip" aria-hidden="true" {...grip}>
            <span className="shelf-status-grip-handle" />
          </div>
        )}
        <header className="shelf-status-head" {...(sheet ? grip : {})}>
          <div className="shelf-status-head-copy">
            <h2 id={titleId}>{t("shelfMain.readingStatus.manage")}</h2>
            <p title={subtitle}>{subtitle}</p>
          </div>
          <button
            type="button"
            className="shelf-status-close"
            disabled={saving}
            aria-label={t("common.close")}
            onPointerDown={e => e.stopPropagation()}
            onClick={close}
          >
            <CloseIcon />
          </button>
        </header>
        <div ref={listRef} className="shelf-status-body">
          <div className="shelf-status-list" role="group" aria-label={t("shelfMain.readingStatus.options")}>
            {OPTIONS.map(({ status, label, desc }) => {
              const picked = pickedStatus(status);
              return (
                <button
                  key={label}
                  type="button"
                  disabled={saving}
                  className={`shelf-status-option${picked ? " is-selected" : ""}`}
                  aria-pressed={picked}
                  onClick={() => void choose(status)}
                >
                  <span className="shelf-status-option-icon" aria-hidden="true">
                    <StatusOptionIcon status={status} />
                  </span>
                  <span className="shelf-status-option-copy">
                    <span className="shelf-status-option-title">{t(label)}</span>
                    <span className="shelf-status-option-desc">{t(desc)}</span>
                  </span>
                  <span className="shelf-status-option-check" aria-hidden="true">
                    {picked && <SelectedCheckIcon />}
                  </span>
                </button>
              );
            })}
          </div>
          {error && <div className="shelf-status-error" role="alert">{error}</div>}
        </div>
      </div>
    </div>
  );
}
