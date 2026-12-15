import { useEffect, useRef } from "react";
import { isComposingKey } from "./keyboard";

// Workspace navigation sits below panels, which can themselves open dialogs or menus.
const layers = { workspace: new Set<() => void>(), panel: new Set<() => void>(), overlay: new Set<() => void>() };

export const hasDismissOverlay = () => layers.overlay.size > 0;
export const dismissOverlayCount = () => layers.overlay.size;

export function dismissTopLayer(): boolean {
  for (const stack of [layers.overlay, layers.panel, layers.workspace]) {
    const dismiss = [...stack].at(-1);
    if (dismiss) { dismiss(); return true; }
  }
  return false;
}

function onEscape(event: KeyboardEvent): void {
  if (event.key !== "Escape" || event.defaultPrevented || isComposingKey(event)) return;
  if (dismissTopLayer()) {
    event.preventDefault();
    event.stopImmediatePropagation();
  }
}

export function useDismissLayer(active: boolean, dismiss: () => void, level: keyof typeof layers = "overlay"): void {
  const latest = useRef(dismiss);
  latest.current = dismiss;
  useEffect(() => {
    if (!active) return;
    const close = () => latest.current();
    layers[level].add(close);
    window.addEventListener("keydown", onEscape, true);
    return () => {
      layers[level].delete(close);
      if (!layers.workspace.size && !layers.panel.size && !layers.overlay.size) window.removeEventListener("keydown", onEscape, true);
    };
  }, [active, level]);
}
