import { useEffect, useState, type CSSProperties } from "react";
import { useUiText } from "./localization/UiLanguageProvider";
import { CloseIcon } from "./readerIcons";
import { useReturnControlGesture } from "./useReturnControlGesture";
import { DOCK_DEFAULT_WIDTH, clampDockWidth } from "./sidebarDock";
import "./readerReturn.css";

interface ReaderReturnDockStyle extends CSSProperties {
  "--reader-return-dock-left": string;
  "--reader-return-dock-right": string;
}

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
  /** Desktop: edge occupied by a visible docked sidebar, if any. */
  dockedSide?: "left" | "right" | null;
  /** Desktop: committed dock width; the live `--sidebar-dock-width` wins during a resize drag. */
  dockedWidth?: number;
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
  // CSS reads the app root's live dock width so a pointer resize moves the
  // prompt in the same frame; the committed width is only the fallback before
  // that variable exists (and the deterministic value used by tests).
  const dockedSide = props.placement === "desktop" ? props.dockedSide ?? null : null;
  const dockWidth = clampDockWidth(props.dockedWidth ?? DOCK_DEFAULT_WIDTH);
  const dockStyle: ReaderReturnDockStyle | undefined = props.placement === "desktop" ? {
    "--reader-return-dock-left": dockedSide === "left" ? `var(--sidebar-dock-width, ${dockWidth}px)` : "0px",
    "--reader-return-dock-right": dockedSide === "right" ? `var(--sidebar-dock-width, ${dockWidth}px)` : "0px",
  } : undefined;
  return (
    <div
      className={`reader-return is-${props.placement}${props.raised ? " is-raised" : ""}${props.aboveSearchNav ? " is-above-search-nav" : ""}`}
      role="group"
      aria-label={t("readerMisc.return.group")}
      style={dockStyle}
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
