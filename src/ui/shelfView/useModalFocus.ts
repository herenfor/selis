import { useId, useLayoutEffect, useRef, type RefObject } from "react";

const openDialogs = new Set<HTMLElement>();
const focusable = "button, input, select, textarea, a[href], [tabindex]";

function tabStops(dialog: HTMLElement): HTMLElement[] {
  return Array.from(dialog.querySelectorAll<HTMLElement>(focusable)).filter((element) =>
    !element.matches(':disabled, input[type="hidden"]') &&
    Number(element.getAttribute("tabindex")) >= 0 && !element.closest("[hidden], [inert]") &&
    element.getClientRects().length > 0 && getComputedStyle(element).visibility !== "hidden");
}

export function useModalFocus(externalRef?: RefObject<HTMLDivElement>, initialFocus?: RefObject<HTMLElement>) {
  const localRef = useRef<HTMLDivElement>(null);
  const ref = externalRef ?? localRef;
  const titleId = useId();

  useLayoutEffect(() => {
    const dialog = ref.current;
    if (!dialog) return;
    const doc = dialog.ownerDocument;
    const previous = doc.activeElement;
    openDialogs.add(dialog);
    const stops = tabStops(dialog);
    (stops.find((element) => element === initialFocus?.current) ?? stops[0] ?? dialog).focus({ preventScroll: true });

    const onTab = (event: KeyboardEvent) => {
      if (event.key !== "Tab" || event.defaultPrevented || [...openDialogs].at(-1) !== dialog) return;
      const active = doc.activeElement;
      const stops = tabStops(dialog);
      const edge = event.shiftKey ? stops[0] : stops.at(-1);
      if (active === edge || !stops.some((element) => element === active)) {
        event.preventDefault();
        ((event.shiftKey ? stops.at(-1) : stops[0]) ?? dialog).focus({ preventScroll: true });
      }
    };
    doc.addEventListener("keydown", onTab);
    return () => {
      doc.removeEventListener("keydown", onTab);
      openDialogs.delete(dialog);
      if (previous instanceof HTMLElement && previous.isConnected &&
        (doc.activeElement === doc.body || dialog.contains(doc.activeElement))) previous.focus({ preventScroll: true });
    };
  }, [ref, initialFocus]);

  return { titleId, dialogProps: { ref, role: "dialog", "aria-modal": true, "aria-labelledby": titleId, tabIndex: -1 } };
}
