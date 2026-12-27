/**
 * Declarative DOM haptic feedback delegation (`[data-haptic]`).
 *
 * Completely decoupled from `App.tsx` and visual press feedback (`touchPressFeedback.ts`):
 * - Components opt in purely via `data-haptic` / `data-haptic="light" | "confirm" | "selection"`.
 * - On unsupported platforms (desktop/web), installs zero DOM listeners.
 * - Ignores disabled controls and non-primary clicks.
 */
import { isHapticsSupported, triggerHaptic, type HapticStyle } from "../../platform/haptics";

export const HAPTIC_ATTR = "data-haptic";
const HAPTIC_SELECTOR = `[${HAPTIC_ATTR}]`;

export interface DomHapticsTarget {
  addEventListener(type: string, listener: (event: Event) => void, options?: AddEventListenerOptions): void;
  removeEventListener(type: string, listener: (event: Event) => void, options?: EventListenerOptions): void;
}

export interface DomHapticsOptions {
  readonly isSupported?: () => boolean;
  readonly trigger?: (style: HapticStyle) => void;
}

export function parseHapticStyle(raw: string | null): HapticStyle {
  if (raw === "confirm" || raw === "selection") return raw;
  return "light";
}

function isDisabledControl(element: Element): boolean {
  if (element.hasAttribute("disabled") || element.getAttribute("aria-disabled") === "true") {
    return true;
  }
  const fieldset = element.closest?.("fieldset[disabled]");
  return fieldset !== null && fieldset !== undefined;
}

export function installDomHaptics(
  root: DomHapticsTarget,
  options: DomHapticsOptions = {},
): () => void {
  const supported = options.isSupported ?? isHapticsSupported;
  if (!supported()) return () => {};

  const trigger = options.trigger ?? ((style: HapticStyle) => triggerHaptic(style));
  const onClick = (event: Event) => {
    const target = event.target as Element | null;
    const host = target?.closest?.(HAPTIC_SELECTOR);
    if (!host || isDisabledControl(host)) return;
    trigger(parseHapticStyle(host.getAttribute(HAPTIC_ATTR)));
  };

  root.addEventListener("click", onClick, { capture: true, passive: true });
  return () => {
    root.removeEventListener("click", onClick, { capture: true });
  };
}
