import { useEffect, useRef, useState } from "react";
import type { KeyboardEvent } from "react";
import { ActionButton } from "./controls/ActionButton";
import { isComposingKey } from "./keyboard";
import { useUiText } from "./localization/UiLanguageProvider";

export const NOTE_CONTENT_MAX_CODE_POINTS = 10_000;

export function countCodePoints(value: string): number {
  return Array.from(value).length;
}

export function isNoteContentSavable(value: string): boolean {
  return getNoteContentError(value) === null;
}

export function getNoteContentError(value: string, count = countCodePoints(value)): "empty" | "too-long" | null {
  if (count > NOTE_CONTENT_MAX_CODE_POINTS) return "too-long";
  if (value.trim().length === 0) return "empty";
  return null;
}

export interface NoteComposerProps {
  selectedText: string;
  initialContent?: string;
  mode?: "create" | "edit";
  title?: string;
  onSave(content: string): void;
  onCancel(): void;
  /** 报告未保存编辑，供根 Back 协调者确认后再关闭。 */
  onDirtyChange?(dirty: boolean): void;
  /** P1-04: 退场动效状态 */
  closing?: boolean;
}

export function NoteComposer(props: NoteComposerProps) {
  const { t } = useUiText();
  const [content, setContent] = useState(() => props.initialContent ?? "");
  const textareaRef = useRef<HTMLTextAreaElement>(null);
  const count = countCodePoints(content);
  const editing = props.mode === "edit" || (props.mode === undefined && props.initialContent !== undefined);
  const title = props.title ?? (editing ? t("notes.edit") : t("notes.add"));
  const contentError = getNoteContentError(content, count);
  const valid = contentError === null;
  const dirty = content !== (props.initialContent ?? "");

  useEffect(() => {
    textareaRef.current?.focus();
  }, []);

  const { onDirtyChange } = props;
  useEffect(() => {
    onDirtyChange?.(dirty);
  }, [dirty, onDirtyChange]);

  const save = () => {
    if (valid) props.onSave(content.trim());
  };
  const handleKeyDown = (event: KeyboardEvent<HTMLTextAreaElement>) => {
    if (isComposingKey(event.nativeEvent)) return;
    if (event.key === "Escape") {
      event.preventDefault();
      event.stopPropagation();
      props.onCancel();
    } else if (event.key === "Enter" && (event.ctrlKey || event.metaKey)) {
      event.preventDefault();
      save();
    }
  };

  return (
    <div className={`note-composer${props.closing ? " is-closing" : ""}`} role="dialog" aria-modal="true" aria-label={title}>
      <div className="note-composer-head"><span>{title}</span><button type="button" className="tb-btn" onClick={props.onCancel} aria-label={t("notes.closeTitled", { title })}>✕</button></div>
      <div className="note-selected-text" title={props.selectedText}>{props.selectedText}</div>
      <textarea
        ref={textareaRef}
        className="note-composer-input"
        value={content}
        onChange={(event) => setContent(event.target.value)}
        onKeyDown={handleKeyDown}
        placeholder={t("notes.placeholder")}
        aria-label={t("notes.content")}
      />
      <div className={`note-composer-count${count >= NOTE_CONTENT_MAX_CODE_POINTS ? " is-limit" : ""}`}>
        {count}/{NOTE_CONTENT_MAX_CODE_POINTS}
      </div>
      {contentError === "empty" && content.length > 0 && <div className="note-composer-error">{t("notes.empty")}</div>}
      {contentError === "too-long" && <div className="note-composer-error">{t("notes.tooLong", { limit: NOTE_CONTENT_MAX_CODE_POINTS })}</div>}
      <div className="note-composer-actions">
        <ActionButton intent="cancel" size="sm" onClick={props.onCancel}>{t("notes.cancel")}</ActionButton>
        <ActionButton variant="primary" intent="confirm" size="sm" className="active" disabled={!valid} onClick={save}>{t("notes.save")}</ActionButton>
      </div>
    </div>
  );
}
