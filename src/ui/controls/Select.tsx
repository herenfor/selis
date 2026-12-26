import { useCallback, useEffect, useLayoutEffect, useRef, useState, type CSSProperties, type KeyboardEvent } from "react";
import { createPortal } from "react-dom";
import { CheckIcon, ChevronDownIcon } from "../readerIcons";
import { useDismissLayer } from "../useDismissLayer";
import { navigateByArrow } from "./arrowNavigation";
import { DropdownBackdrop, useDropdownMorph, useDropdownPresence } from "./dropdownMotion";
import "./select.css";

export interface SelectOption<T extends string = string> {
  readonly value: T;
  readonly label: string;
  readonly disabled?: boolean;
}

export interface SelectProps<T extends string = string> {
  readonly value: T;
  readonly options: readonly SelectOption<T>[];
  readonly onChange: (value: T) => void;
  readonly id?: string;
  readonly ariaLabel?: string;
  readonly title?: string;
  readonly placeholder?: string;
  readonly disabled?: boolean;
  /** Portal into `.app` / `document.body` so scroll containers never clip the menu. Defaults to true. */
  readonly portal?: boolean;
  readonly align?: "start" | "end";
  /** Visual styling preset: `"default"` uses `.ui-select*`, `"shelf"` emits shelf toolbar classes too. */
  readonly variant?: "default" | "shelf";
  readonly className?: string;
}

const VIEWPORT_MARGIN = 12;
const MENU_GAP = 5;
const MENU_MAX_HEIGHT = 280;

/**
 * Shared custom dropdown select (`src/ui/controls/Select`).
 *
 * Uses the reader's 120Hz pure-GPU 3-slice unfurl/fold shell (`dropdownMotion.ts`),
 * theme tokens, keyboard arrow navigation, and dismiss-layer integration (`Escape` /
 * Android Back closes only the open dropdown). Pair with a sibling `<label htmlFor={id}>`
 * instead of nesting inside `<label>`.
 */
export function Select<T extends string = string>({
  value,
  options,
  onChange,
  id,
  ariaLabel,
  title,
  placeholder,
  disabled = false,
  portal = true,
  align = "start",
  variant = "default",
  className = "",
}: SelectProps<T>) {
  const [open, setOpen] = useState(false);
  const { present, closing } = useDropdownPresence(open);
  const [portalPos, setPortalPos] = useState<{ style: CSSProperties; openUp: boolean } | null>(null);
  const wrapRef = useRef<HTMLDivElement | null>(null);
  const triggerRef = useRef<HTMLButtonElement | null>(null);
  const popRef = useRef<HTMLDivElement | null>(null);
  const isShelf = variant === "shelf";

  const close = useCallback((restoreFocus = false) => {
    setOpen(false);
    if (restoreFocus) triggerRef.current?.focus();
  }, []);

  useDismissLayer(open, () => close(true));

  const updatePosition = useCallback(() => {
    if (!portal || !wrapRef.current || typeof window === "undefined") {
      setPortalPos(null);
      return;
    }
    const rect = wrapRef.current.getBoundingClientRect();
    if (rect.width === 0 && rect.height === 0) {
      setPortalPos(null);
      return;
    }
    const minWidth = Math.max(140, Math.round(rect.width));
    const maxWidth = Math.min(360, Math.max(180, window.innerWidth - VIEWPORT_MARGIN * 2));
    const spaceBelow = Math.max(0, window.innerHeight - rect.bottom - VIEWPORT_MARGIN);
    const spaceAbove = Math.max(0, rect.top - VIEWPORT_MARGIN);
    const estHeight = Math.min(MENU_MAX_HEIGHT, Math.max(48, options.length * 34 + 10));
    const openUp = spaceBelow < estHeight && spaceAbove > spaceBelow;
    const maxHeight = Math.max(120, Math.min(MENU_MAX_HEIGHT, openUp ? spaceAbove : spaceBelow));
    const preferEnd = align === "end" || rect.left + minWidth > window.innerWidth - VIEWPORT_MARGIN;
    const style: CSSProperties = {
      minWidth: `${minWidth}px`,
      maxWidth: `${maxWidth}px`,
      maxHeight: `${Math.round(maxHeight)}px`,
      ...(preferEnd
        ? { right: `${Math.max(VIEWPORT_MARGIN, Math.round(window.innerWidth - rect.right))}px`, left: "auto" }
        : { left: `${Math.max(VIEWPORT_MARGIN, Math.round(rect.left))}px`, right: "auto" }),
      ...(openUp
        ? { bottom: `${Math.max(VIEWPORT_MARGIN, Math.round(window.innerHeight - rect.top + MENU_GAP))}px`, top: "auto", transformOrigin: "bottom center" }
        : { top: `${Math.round(rect.bottom + MENU_GAP)}px`, bottom: "auto", transformOrigin: "top center" }),
    };
    setPortalPos({ style, openUp });
  }, [align, options.length, portal]);

  useLayoutEffect(() => {
    if (!present) return;
    updatePosition();
  }, [present, updatePosition]);

  useDropdownMorph(popRef, {
    open: present,
    closing,
    openUp: portalPos?.openUp ?? false,
    ready: !portal || portalPos !== null,
  });

  useEffect(() => {
    if (!open) return;
    const onPointerDown = (event: PointerEvent) => {
      const target = event.target as Node | null;
      if (!target) return;
      if (!wrapRef.current?.contains(target) && !popRef.current?.contains(target)) {
        setOpen(false);
      }
    };
    const onScroll = (event: Event) => {
      if (!portal) return;
      const target = event.target as Node | null;
      if (target && popRef.current?.contains(target)) return;
      updatePosition();
    };
    window.addEventListener("pointerdown", onPointerDown);
    if (portal) {
      window.addEventListener("scroll", onScroll, true);
      window.addEventListener("resize", updatePosition);
    }
    return () => {
      window.removeEventListener("pointerdown", onPointerDown);
      if (portal) {
        window.removeEventListener("scroll", onScroll, true);
        window.removeEventListener("resize", updatePosition);
      }
    };
  }, [open, portal, updatePosition]);

  useEffect(() => {
    if (disabled && open) setOpen(false);
  }, [disabled, open]);

  useEffect(() => {
    if (!open) return;
    const pop = popRef.current;
    if (!pop) return;
    const active = pop.querySelector<HTMLButtonElement>(".ui-select-option.is-selected:not(:disabled)")
      ?? pop.querySelector<HTMLButtonElement>(".ui-select-option:not(:disabled)");
    active?.focus();
  }, [open]);

  const matched = options.find((option) => option.value === value);
  const displayLabel = matched?.label ?? placeholder ?? options[0]?.label ?? "";
  const isPlaceholder = !matched && placeholder !== undefined;

  const onTriggerKeyDown = (event: KeyboardEvent<HTMLButtonElement>) => {
    if (disabled) return;
    if (event.key === "ArrowDown" || event.key === "ArrowUp") {
      event.preventDefault();
      setOpen(true);
    }
  };

  const onListKeyDown = (event: KeyboardEvent<HTMLDivElement>) => {
    if (event.key === "Tab") {
      setOpen(false);
      return;
    }
    navigateByArrow(event, ".ui-select-option", true);
  };

  const popClass = [
    isShelf ? "shelf-select-pop" : "ui-select-pop",
    "ui-dropdown-surface",
    portal && portalPos ? "is-portal" : "",
    portalPos?.openUp ? "is-up" : "",
    align === "end" ? "is-end" : "",
    closing ? (isShelf ? "closing is-closing" : "is-closing") : "",
  ].filter(Boolean).join(" ");

  const popNode = present ? (
    <div
      ref={popRef}
      className={popClass}
      role="listbox"
      aria-label={ariaLabel}
      style={portal ? portalPos?.style : undefined}
      onKeyDown={onListKeyDown}
    >
      <DropdownBackdrop />
      <div className="ui-dropdown-content">
        {options.map((option) => {
          const selected = option.value === value;
          return (
            <button
              key={option.value}
              type="button"
              className={`${isShelf ? "shelf-select-option " : ""}ui-select-option${selected ? (isShelf ? " selected is-selected" : " is-selected") : ""}`}
              role="option"
              aria-selected={selected}
              disabled={option.disabled || closing}
              title={option.label}
              onClick={() => {
                onChange(option.value);
                close(true);
              }}
            >
              <span className="ui-select-option-label">{option.label}</span>
              {selected && (
                <span className={isShelf ? "shelf-select-check ui-select-check" : "ui-select-check"} aria-hidden="true">
                  <CheckIcon size={13} />
                </span>
              )}
            </button>
          );
        })}
      </div>
    </div>
  ) : null;

  const portalHost = portal && typeof document !== "undefined"
    ? ((wrapRef.current?.closest(".app") as HTMLElement | null) ?? document.body)
    : null;

  const wrapClass = [isShelf ? "shelf-select-wrap" : "ui-select", className].filter(Boolean).join(" ");
  const triggerClass = isShelf
    ? `shelf-select-btn${open ? " open" : ""}${isPlaceholder ? " is-placeholder" : ""}`
    : `ui-select-trigger${open ? " is-open" : ""}${isPlaceholder ? " is-placeholder" : ""}`;

  return (
    <div className={wrapClass} ref={wrapRef}>
      <button
        ref={triggerRef}
        id={id}
        type="button"
        className={triggerClass}
        title={title ?? displayLabel}
        aria-label={ariaLabel}
        aria-haspopup="listbox"
        aria-expanded={open}
        disabled={disabled}
        onKeyDown={onTriggerKeyDown}
        onClick={() => setOpen((previous) => !previous)}
      >
        <span className={isShelf ? undefined : "ui-select-value"}>{displayLabel}</span>
        {isShelf
          ? <span className="shelf-select-arrow" aria-hidden="true" />
          : <ChevronDownIcon size={14} className="ui-select-chevron" />}
      </button>
      {popNode && (portalHost ? createPortal(popNode, portalHost) : popNode)}
    </div>
  );
}
