import { useEffect, useState } from "react";
import { useUiText } from "./localization/UiLanguageProvider";
import { CloseIcon } from "./readerIcons";
import { useReturnControlGesture } from "./useReturnControlGesture";
import "./readerReturn.css";

export interface ReaderReturnControlProps {
  /** Where "back" returns to: a chapter name, "" for the current chapter, null when there is nothing to return to. */
  back: string | null;
  forward: string | null;
  onBack(): void;
  onForward(): void;
  onDismiss(): void;
  onInteractionChange?(active: boolean): void;
  /** Phone: centred above the bottom bar (`raised` while the bar is shown). Desktop: bottom-left corner. */
  placement: "phone" | "desktop";
  raised?: boolean;
  aboveSearchNav?: boolean;
}

/**
 * Return to where a jump (footnote/link, search result, contents, note,
 * bookmark) started, and forward again after returning. Shown by the app
 * right after such a jump and, on phones, whenever the reading tools are out.
 */
export function ReaderReturnControl(props: ReaderReturnControlProps) {
  const { t } = useUiText();
  const { handlers, drag, tap } = useReturnControlGesture(props.onDismiss);
  const [hovered, setHovered] = useState(false);
  const [focused, setFocused] = useState(false);
  const interacting = hovered || focused || drag !== null;
  const { onInteractionChange } = props;
  useEffect(() => {
    if (!interacting) return;
    onInteractionChange?.(true);
    return () => onInteractionChange?.(false);
  }, [interacting, onInteractionChange]);
  if (props.back === null && props.forward === null) return null;
  return (
    <div
      className={`reader-return is-${props.placement}${props.raised ? " is-raised" : ""}${props.aboveSearchNav ? " is-above-search-nav" : ""}`}
      role="group"
      aria-label={t("readerMisc.return.group")}
    >
      <div className="reader-return-pill" {...handlers}
        style={drag ? {
          transform: `translate(${drag.x}px, ${props.aboveSearchNav ? Math.min(drag.y, 6) : drag.y}px)`,
          opacity: Math.max(0.45, 1 - Math.max(Math.abs(drag.x), drag.y) / 140), transition: "none",
        } : undefined}
        onPointerEnter={event => setHovered(event.pointerType !== "touch")}
        onPointerLeave={() => setHovered(false)}
        onFocus={event => setFocused(event.target.matches(":focus-visible"))}
        onBlur={event => { if (!event.currentTarget.contains(event.relatedTarget)) setFocused(false); }}
      >
        {props.back !== null && (
          <button type="button" className="reader-return-btn is-back" onClick={tap(props.onBack)} title={t("readerMisc.return.back.tip")}>
            <svg width="14" height="14" viewBox="0 0 16 16" fill="none" stroke="currentColor" strokeWidth="2" strokeLinecap="round" strokeLinejoin="round" aria-hidden="true">
              <path d="M10 12L6 8l4-4" />
            </svg>
            <span className="reader-return-label">
              {props.back ? t("readerMisc.return.backTo", { place: props.back }) : t("readerMisc.return.back")}
            </span>
          </button>
        )}
        {props.forward !== null && (
          <button type="button" className="reader-return-btn is-forward" onClick={tap(props.onForward)} title={t("readerMisc.return.forward.tip")}>
            <span className="reader-return-label">
              {props.forward ? t("readerMisc.return.forwardTo", { place: props.forward }) : t("readerMisc.return.forward")}
            </span>
            <svg width="14" height="14" viewBox="0 0 16 16" fill="none" stroke="currentColor" strokeWidth="2" strokeLinecap="round" strokeLinejoin="round" aria-hidden="true">
              <path d="M6 4l4 4-4 4" />
            </svg>
          </button>
        )}
        <button type="button" className="reader-return-btn is-dismiss" onClick={tap(props.onDismiss)}
          aria-label={t("readerMisc.return.dismiss")} title={t("readerMisc.return.dismiss")}><CloseIcon /></button>
      </div>
    </div>
  );
}
