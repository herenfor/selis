import { memo } from "react";
import { UndoPill, undoDetail } from "../../ui/controls/UndoPill";
import { NOTE_UNDO_MS } from "../../ui/pendingNoteDelete";
import { BOOKMARK_UNDO_MS } from "../../ui/useBookmarksAndNotes";
import type { ShelfNotice } from "../../ui/useShelfLibrary";
import type { useReaderAnnotations } from "../reader-runtime/useReaderAnnotations";
import { useUiText } from "../../ui/localization/UiLanguageProvider";
import { useRegisterReaderSnapshotBlocker } from "./ReaderStageShell";

type ToastAnnotations = ReturnType<typeof useReaderAnnotations>["toastAnnotations"];

export interface AppToastHostProps {
  readonly shelfNotice: ShelfNotice;
  readonly shelfNoticeFading: boolean;
  readonly readerNotice: { readonly kind: "ok" | "warn" | "error"; readonly text: string } | null;
  readonly readerNoticeFading: boolean;
  readonly exitBackHint: boolean;
  readonly annotations: ToastAnnotations;
}

export const AppToastHost = memo(function AppToastHost({
  shelfNotice,
  shelfNoticeFading,
  readerNotice,
  readerNoticeFading,
  exitBackHint,
  annotations,
}: AppToastHostProps) {
  const { t } = useUiText();
  const {
    showNoteUndo,
    floatingDelete,
    floatingDeletedNote,
    undoNoteDelete,
    bookmarkUndoToast,
    undoBookmarkRemoval,
    bookmarkToast,
  } = annotations;

  const hasToastOverlay = Boolean(
    shelfNotice ||
    readerNotice ||
    exitBackHint ||
    (showNoteUndo && floatingDelete && floatingDeletedNote) ||
    (bookmarkUndoToast && !showNoteUndo) ||
    (bookmarkToast && !bookmarkToast.undo),
  );
  useRegisterReaderSnapshotBlocker(hasToastOverlay);

  return (
    <>
      {(shelfNotice || readerNotice) && (
        <div
          className={`shelf-toast ${(shelfNotice ?? readerNotice)!.kind}${(shelfNotice ? shelfNoticeFading : readerNoticeFading) ? " fading" : ""}`}
          role="status"
        >
          {(shelfNotice ?? readerNotice)!.text}
        </div>
      )}
      {exitBackHint && (
        <div className="reader-bookmark-toast exit-back-hint" role="status" aria-live="polite">
          <span className="bookmark-toast-text">{t("appUi.exitHint")}</span>
        </div>
      )}
      {showNoteUndo && floatingDelete && floatingDeletedNote && (
        <UndoPill
          key={floatingDeletedNote.id}
          className="reader-undo-pill"
          message={floatingDeletedNote.content ? t("sidebar.note.deleted") : t("sidebar.highlight.deleted")}
          detail={undoDetail(floatingDeletedNote.content || floatingDeletedNote.selectedText)}
          undoLabel={t("sidebar.note.undo")}
          onUndo={() => undoNoteDelete(floatingDeletedNote.id)}
          durationMs={NOTE_UNDO_MS}
          startedAtMs={floatingDelete.atMs}
        />
      )}
      {bookmarkUndoToast && !showNoteUndo && (
        <UndoPill
          key={`bookmark-${bookmarkUndoToast.id}`}
          className="reader-undo-pill"
          message={bookmarkUndoToast.text}
          undoLabel={t("notice.bookmark.undo")}
          onUndo={() => {
            undoBookmarkRemoval();
          }}
          durationMs={BOOKMARK_UNDO_MS}
          startedAtMs={bookmarkUndoToast.atMs}
        />
      )}
      {bookmarkToast && !bookmarkToast.undo && (
        <div
          key={bookmarkToast.id}
          className={`reader-bookmark-toast ${bookmarkToast.action}${bookmarkToast.closing ? " is-closing" : ""}`}
          role="status"
          aria-live="polite"
        >
          <span className="bookmark-toast-icon" aria-hidden="true">
            {bookmarkToast.action === "add" ? (
              <svg viewBox="0 0 24 24" width="16" height="16" fill="currentColor">
                <path d="M19 21l-7-5-7 5V5a2 2 0 0 1 2-2h10a2 2 0 0 1 2 2z" />
              </svg>
            ) : (
              <svg viewBox="0 0 24 24" width="16" height="16" fill="none" stroke="currentColor" strokeWidth="2" strokeLinecap="round" strokeLinejoin="round">
                <path d="M19 21l-7-5-7 5V5a2 2 0 0 1 2-2h10a2 2 0 0 1 2 2z" />
                <line x1="3" y1="3" x2="21" y2="21" />
              </svg>
            )}
          </span>
          <span className="bookmark-toast-text">{bookmarkToast.text}</span>
        </div>
      )}
    </>
  );
});
