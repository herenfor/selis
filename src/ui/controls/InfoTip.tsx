import { useCallback, useEffect, useLayoutEffect, useRef, useState, type CSSProperties } from "react";
import { createPortal } from "react-dom";
import { HelpCircleIcon } from "../readerIcons";
import { useDismissLayer } from "../useDismissLayer";
import "./infoTip.css";

export interface InfoTipProps {
  /** Explanation shown in the floating annotation popover and native hover title. */
  readonly text: string;
  /** Optional short accessible label; defaults to `text`. */
  readonly label?: string;
  /** Horizontal alignment relative to the icon button. */
  readonly align?: "start" | "end";
  /** Icon size in pixels; matches compact control typography by default. */
  readonly size?: number;
  /** Portal into `.app` / `document.body` so overflow-hidden cards never clip the popover. Defaults to true. */
  readonly portal?: boolean;
  readonly className?: string;
}

const VIEWPORT_MARGIN = 12;
const POPOVER_GAP = 6;
const MAX_POPOVER_WIDTH = 280;

/**
 * Shared compact `?` annotation trigger (`src/ui/controls/InfoTip`).
 *
 * Always place outside any `<label>` or `<button>` element: `<button>` is a
 * labelable interactive element in HTML, so nesting it inside `<label>` or
 * another `<button>` causes click routing conflicts.
 */
export function InfoTip({
  text,
  label,
  align = "start",
  size = 15,
  portal = true,
  className = "",
}: InfoTipProps) {
  const [open, setOpen] = useState(false);
  const [shiftX, setShiftX] = useState(0);
  const [portalPos, setPortalPos] = useState<{ style: CSSProperties; openUp: boolean } | null>(null);
  const wrapRef = useRef<HTMLSpanElement | null>(null);
  const btnRef = useRef<HTMLButtonElement | null>(null);
  const popRef = useRef<HTMLSpanElement | null>(null);

  useDismissLayer(open, () => setOpen(false));

  const updatePosition = useCallback(() => {
    if (!open || !btnRef.current || typeof window === "undefined") {
      setShiftX(0);
      setPortalPos(null);
      return;
    }
    const rect = btnRef.current.getBoundingClientRect();
    if (!portal || (rect.width === 0 && rect.height === 0)) {
      setPortalPos(null);
      if (!popRef.current) {
        setShiftX(0);
        return;
      }
      const popRect = popRef.current.getBoundingClientRect();
      if (popRect.width === 0) {
        setShiftX(0);
        return;
      }
      const maxRight = window.innerWidth - VIEWPORT_MARGIN;
      let delta = 0;
      if (popRect.right > maxRight) delta = maxRight - popRect.right;
      if (popRect.left + delta < VIEWPORT_MARGIN) delta = VIEWPORT_MARGIN - popRect.left;
      setShiftX(Math.round(delta));
      return;
    }

    const maxWidth = Math.min(MAX_POPOVER_WIDTH, Math.max(160, window.innerWidth - VIEWPORT_MARGIN * 2));
    const measuredWidth = popRef.current?.offsetWidth ?? 0;
    const popWidth = measuredWidth > 0 ? Math.min(measuredWidth, maxWidth) : maxWidth;
    const popHeight = popRef.current?.offsetHeight || 88;
    const spaceBelow = Math.max(0, window.innerHeight - rect.bottom - VIEWPORT_MARGIN);
    const spaceAbove = Math.max(0, rect.top - VIEWPORT_MARGIN);
    const openUp = spaceBelow < popHeight + POPOVER_GAP && spaceAbove > spaceBelow;
    const rawLeft = align === "end" ? rect.right - popWidth : rect.left;
    const clampedLeft = Math.max(
      VIEWPORT_MARGIN,
      Math.min(window.innerWidth - VIEWPORT_MARGIN - popWidth, rawLeft),
    );
    const style: CSSProperties = {
      left: `${Math.round(clampedLeft)}px`,
      right: "auto",
      maxWidth: `${Math.round(maxWidth)}px`,
      ...(openUp
        ? { bottom: `${Math.max(VIEWPORT_MARGIN, Math.round(window.innerHeight - rect.top + POPOVER_GAP))}px`, top: "auto" }
        : { top: `${Math.round(rect.bottom + POPOVER_GAP)}px`, bottom: "auto" }),
    };
    setShiftX(0);
    setPortalPos({ style, openUp });
  }, [align, open, portal]);

  useLayoutEffect(() => {
    updatePosition();
  }, [updatePosition, text]);

  useEffect(() => {
    if (!open) return;
    const onPointerDown = (event: PointerEvent) => {
      const target = event.target as Node | null;
      if (!target) return;
      if (!wrapRef.current?.contains(target) && !popRef.current?.contains(target)) {
        setOpen(false);
      }
    };
    window.addEventListener("pointerdown", onPointerDown);
    if (portal) {
      window.addEventListener("scroll", updatePosition, true);
      window.addEventListener("resize", updatePosition);
    }
    return () => {
      window.removeEventListener("pointerdown", onPointerDown);
      if (portal) {
        window.removeEventListener("scroll", updatePosition, true);
        window.removeEventListener("resize", updatePosition);
      }
    };
  }, [open, portal, updatePosition]);

  const portalHost = portal && portalPos !== null && typeof document !== "undefined"
    ? ((wrapRef.current?.closest(".app") as HTMLElement | null) ?? document.body)
    : null;

  const popNode = open ? (
    <span
      ref={popRef}
      className={`ui-info-tip-pop${portalPos ? " is-portal" : ""}${portalPos?.openUp ? " is-up" : ""}${!portalPos && align === "end" ? " is-end" : ""}`}
      role="tooltip"
      style={portalPos ? portalPos.style : (shiftX !== 0 ? { transform: `translateX(${shiftX}px)` } : undefined)}
    >
      {text}
    </span>
  ) : null;

  return (
    <span className={`ui-info-tip ${className}`.trim()} ref={wrapRef}>
      <button
        ref={btnRef}
        type="button"
        className="ui-info-tip-btn"
        title={open ? undefined : text}
        aria-label={label ?? text}
        aria-expanded={open}
        onClick={(event) => {
          event.stopPropagation();
          setOpen((previous) => !previous);
        }}
      >
        <HelpCircleIcon size={size} />
      </button>
      {popNode && (portalHost ? createPortal(popNode, portalHost) : popNode)}
    </span>
  );
}
