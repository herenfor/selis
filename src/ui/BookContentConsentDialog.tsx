import { useEffect, useRef } from "react";
import { createPortal } from "react-dom";
import { useDismissLayer } from "./useDismissLayer";
import { isComposingKey } from "./keyboard";
import { useUiText } from "./localization/UiLanguageProvider";

export type BookContentConsentKind = "network" | "javascript";

export interface BookContentConsentDialogProps {
  kind: BookContentConsentKind;
  onConfirm(): void;
  onCancel(): void;
}

/**
 * Turning on book network access or JavaScript execution is a deliberate
 * choice: external images reveal the reader's address to a third-party host,
 * and book scripts run code taken from the file. The switch only turns on
 * after this dialog is confirmed; cancelling leaves it off. Rendered in a
 * portal so the fixed backdrop is not clipped by the settings layer.
 */
export function BookContentConsentDialog(props: BookContentConsentDialogProps) {
  const { t } = useUiText();
  const dialogRef = useRef<HTMLDivElement>(null);
  const cancelRef = useRef<HTMLButtonElement>(null);
  const confirmRef = useRef<HTMLButtonElement>(null);
  const { onCancel } = props;
  useDismissLayer(true, onCancel);

  // The safe action owns the initial focus: Enter cancels, and granting the
  // capability needs a deliberate Tab to Confirm (or a click).
  useEffect(() => {
    cancelRef.current?.focus();
  }, []);

  useEffect(() => {
    const onKey = (event: KeyboardEvent): void => {
      event.stopPropagation();
      if (event.key !== "Tab" || isComposingKey(event)) return;
      // Keep focus inside the alert: Tab and Shift+Tab cycle the two actions
      // instead of reaching the settings controls behind the backdrop.
      event.preventDefault();
      const target = event.target as Node | null;
      const inside = !!target && !!dialogRef.current?.contains(target);
      if (!inside) {
        (event.shiftKey ? confirmRef : cancelRef).current?.focus();
        return;
      }
      const next = target === cancelRef.current ? confirmRef.current : cancelRef.current;
      next?.focus();
    };
    window.addEventListener("keydown", onKey, true);
    return () => window.removeEventListener("keydown", onKey, true);
  }, [onCancel]);

  const network = props.kind === "network";
  const dialog = <div className="shelf-confirm-backdrop" onClick={onCancel}>
    <div
      ref={dialogRef}
      className="shelf-confirm"
      role="alertdialog"
      aria-modal="true"
      aria-labelledby="book-content-consent-title"
      aria-describedby="book-content-consent-body"
      onClick={event => event.stopPropagation()}
    >
      <div className="shelf-confirm-title" id="book-content-consent-title">
        {t(network ? "shelfSettings.bookNetwork.consent.title" : "shelfSettings.bookJavascript.consent.title")}
      </div>
      <div className="shelf-confirm-hint" id="book-content-consent-body">
        {t(network ? "shelfSettings.bookNetwork.consent.body" : "shelfSettings.bookJavascript.consent.body")}
      </div>
      <div className="shelf-confirm-hint">{t("shelfSettings.bookContent.consent.remember")}</div>
      <div className="shelf-confirm-actions">
        <button ref={cancelRef} className="shelf-selection-cancel" type="button" onClick={onCancel}>
          {t("shelfSettings.bookContent.consent.cancel")}
        </button>
        <button ref={confirmRef} className="shelf-confirm-primary" type="button" onClick={props.onConfirm}>
          {t("shelfSettings.bookContent.consent.confirm")}
        </button>
      </div>
    </div>
  </div>;
  return typeof document === "undefined" ? null : createPortal(dialog, document.body);
}
