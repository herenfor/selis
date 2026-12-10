import type { KeyboardEvent } from "react";
import { isComposingKey } from "../keyboard";

/** Move among peers in DOM order. Tab keeps its normal behavior. */
export function navigateByArrow(
  event: KeyboardEvent<HTMLElement>,
  selector: string,
  vertical = false,
): HTMLButtonElement | undefined {
  if (event.defaultPrevented || event.altKey || event.ctrlKey || event.metaKey || isComposingKey(event.nativeEvent)) return;
  const { key, currentTarget, target } = event;
  const next = key === "ArrowRight" || (vertical && key === "ArrowDown");
  const previous = key === "ArrowLeft" || (vertical && key === "ArrowUp");
  if (!next && !previous && key !== "Home" && key !== "End") return;
  const buttons = Array.from(currentTarget.querySelectorAll<HTMLButtonElement>(selector)).filter((button) => !button.disabled);
  const index = buttons.findIndex((button) => button.contains(target as Node));
  if (index < 0) return;
  const destination = key === "Home" ? 0 : key === "End" ? buttons.length - 1
    : (index + (next ? 1 : -1) + buttons.length) % buttons.length;
  event.preventDefault();
  if (destination === index) return;
  buttons[destination].focus();
  return buttons[destination];
}
