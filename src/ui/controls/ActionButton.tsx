import { forwardRef, useEffect, useState, type ButtonHTMLAttributes, type ReactNode } from "react";
import { CheckIcon, CloseIcon, TrashIcon } from "../readerIcons";
import "./actionButton.css";

export type ActionButtonVariant = "default" | "primary" | "danger";
export type ActionButtonIntent = "confirm" | "delete" | "cancel";
export type ActionButtonShape = "pill" | "rounded";
export type ActionButtonSize = "sm" | "md";

export interface ActionButtonProps extends ButtonHTMLAttributes<HTMLButtonElement> {
  /** Visual hierarchy: neutral outline, solid primary accent, or danger tint. */
  readonly variant?: ActionButtonVariant;
  /** Semantic intent that supplies a universal vector icon (`CheckIcon` / `TrashIcon` / `CloseIcon`). */
  readonly intent?: ActionButtonIntent;
  /** Optional custom leading icon; overrides the icon implied by `intent`. Pass `null` to omit icon. */
  readonly icon?: ReactNode | null;
  /** Capsule pill by default so confirm/delete actions share one cohesive visual language. */
  readonly shape?: ActionButtonShape;
  /** Compact (`sm`) or standard (`md`) height. */
  readonly size?: ActionButtonSize;
  /** Render as a compact circular icon-only pill (requires `aria-label`). */
  readonly iconOnly?: boolean;
  /** Visual emphasis for armed destructive confirmation (solid danger fill). */
  readonly armed?: boolean;
}

function defaultIntentIcon(intent: ActionButtonIntent | undefined, size: number): ReactNode {
  switch (intent) {
    case "confirm":
      return <CheckIcon size={size} />;
    case "delete":
      return <TrashIcon size={size} />;
    case "cancel":
      return <CloseIcon size={size} />;
    default:
      return null;
  }
}

/**
 * Shared capsule action button (`src/ui/controls/ActionButton`).
 * Pairs universal icons (`CheckIcon`, `TrashIcon`, `CloseIcon`) with crisp
 * pill styling so confirm/delete actions remain recognizable across locales.
 */
export const ActionButton = forwardRef<HTMLButtonElement, ActionButtonProps>(function ActionButton(
  {
    variant = "default",
    intent,
    icon,
    shape = "pill",
    size = "md",
    iconOnly = false,
    armed = false,
    className = "",
    type = "button",
    children,
    ...rest
  },
  ref,
) {
  const iconPx = size === "sm" ? 13 : 14;
  const resolvedIcon = icon === undefined ? defaultIntentIcon(intent, iconPx) : icon;
  const classes = [
    "ui-action-btn",
    shape === "pill" ? "is-pill" : "is-rounded",
    size === "sm" ? "is-sm" : "is-md",
    variant !== "default" ? `is-${variant}` : "",
    armed ? "is-armed" : "",
    iconOnly ? "is-icon-only" : "",
    className,
  ].filter(Boolean).join(" ");

  return (
    <button ref={ref} type={type} className={classes} {...rest}>
      {resolvedIcon && <span className="ui-action-btn-icon" aria-hidden="true">{resolvedIcon}</span>}
      {!iconOnly && children !== undefined && children !== null && (
        <span className="ui-action-btn-label">{children}</span>
      )}
    </button>
  );
});

export interface ConfirmDeleteButtonProps {
  /** Accessible / visible label at rest (e.g. "删除主题"). */
  readonly label: string;
  /** Accessible / visible label after the first tap while armed (e.g. "再点一次删除"). */
  readonly confirmLabel: string;
  /** Fired only on the second tap while armed. */
  readonly onConfirm: () => void;
  /** Auto-disarm timeout in ms (default 3000ms). */
  readonly timeoutMs?: number;
  readonly size?: ActionButtonSize;
  readonly iconOnly?: boolean;
  readonly disabled?: boolean;
  readonly className?: string;
  readonly title?: string;
}

/**
 * Reusable two-step safe-delete capsule button (`src/ui/controls/ConfirmDeleteButton`).
 * First tap arms with solid danger fill; second tap executes `onConfirm`.
 */
export function ConfirmDeleteButton({
  label,
  confirmLabel,
  onConfirm,
  timeoutMs = 3000,
  size = "md",
  iconOnly = false,
  disabled = false,
  className = "",
  title,
}: ConfirmDeleteButtonProps) {
  const [armed, setArmed] = useState(false);

  useEffect(() => {
    if (!armed) return;
    const timer = window.setTimeout(() => setArmed(false), timeoutMs);
    return () => window.clearTimeout(timer);
  }, [armed, timeoutMs]);

  useEffect(() => {
    if (disabled && armed) setArmed(false);
  }, [disabled, armed]);

  const activeText = armed ? confirmLabel : label;
  return (
    <ActionButton
      variant="danger"
      intent="delete"
      size={size}
      armed={armed}
      iconOnly={iconOnly}
      disabled={disabled}
      className={className}
      title={title ?? activeText}
      aria-label={activeText}
      aria-live="polite"
      data-haptic={armed ? "confirm" : undefined}
      onClick={() => {
        if (armed) {
          setArmed(false);
          onConfirm();
        } else {
          setArmed(true);
        }
      }}
    >
      {activeText}
    </ActionButton>
  );
}
