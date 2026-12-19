import { useEffect, useLayoutEffect, useRef, useState } from "react";
import { HelpCircleIcon } from "../readerIcons";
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
  readonly className?: string;
}

const VIEWPORT_MARGIN = 12;

/**
 * Shared compact `?` annotation trigger (`src/ui/controls/InfoTip`).
 *
 * Always place outside any `<label>` element: `<button>` is a labelable element
 * in HTML, so nesting it inside `<label>` causes clicks on the label text or
 * blank row area to toggle the tooltip instead of focusing the paired input.
 */
export function InfoTip({
  text,
  label,
  align = "start",
  size = 15,
  className = "",
}: InfoTipProps) {
  const [open, setOpen] = useState(false);
  const [shiftX, setShiftX] = useState(0);
  const wrapRef = useRef<HTMLSpanElement | null>(null);
  const popRef = useRef<HTMLSpanElement | null>(null);

  useEffect(() => {
    if (!open) return;
    const onPointerDown = (event: PointerEvent) => {
      if (!wrapRef.current?.contains(event.target as Node)) setOpen(false);
    };
    const onKeyDown = (event: KeyboardEvent) => {
      if (event.key === "Escape") setOpen(false);
    };
    window.addEventListener("pointerdown", onPointerDown);
    window.addEventListener("keydown", onKeyDown);
    return () => {
      window.removeEventListener("pointerdown", onPointerDown);
      window.removeEventListener("keydown", onKeyDown);
    };
  }, [open]);

  useLayoutEffect(() => {
    if (!open || !popRef.current) {
      setShiftX(0);
      return;
    }
    const rect = popRef.current.getBoundingClientRect();
    if (rect.width === 0) return;
    const maxRight = window.innerWidth - VIEWPORT_MARGIN;
    let delta = 0;
    if (rect.right > maxRight) delta = maxRight - rect.right;
    if (rect.left + delta < VIEWPORT_MARGIN) delta = VIEWPORT_MARGIN - rect.left;
    setShiftX(Math.round(delta));
  }, [open, text, align]);

  return (
    <span className={`ui-info-tip ${className}`.trim()} ref={wrapRef}>
      <button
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
      {open && (
        <span
          ref={popRef}
          className={`ui-info-tip-pop${align === "end" ? " is-end" : ""}`}
          role="tooltip"
          style={shiftX !== 0 ? { transform: `translateX(${shiftX}px)` } : undefined}
        >
          {text}
        </span>
      )}
    </span>
  );
}
