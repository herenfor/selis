// Device-local reader footer progress display preference.
// Uses an external store so tapping the footer or changing Reading Settings
// stays in sync without routing extra state through App.
import { useCallback, useSyncExternalStore } from "react";

export const FOOTER_PROGRESS_DISPLAYS = ["default", "remainingPages", "remainingChars"] as const;
export type FooterProgressDisplay = typeof FOOTER_PROGRESS_DISPLAYS[number];

const STORAGE_KEY = "epub-reader:footer-progress-display";
const listeners = new Set<() => void>();
let cached: FooterProgressDisplay | null = null;

export function isFooterProgressDisplay(value: unknown): value is FooterProgressDisplay {
  return (FOOTER_PROGRESS_DISPLAYS as readonly unknown[]).includes(value);
}

export function normalizeFooterProgressDisplay(value: unknown): FooterProgressDisplay {
  return isFooterProgressDisplay(value) ? value : "default";
}

export function nextFooterProgressDisplay(current: FooterProgressDisplay): FooterProgressDisplay {
  const index = FOOTER_PROGRESS_DISPLAYS.indexOf(current);
  return FOOTER_PROGRESS_DISPLAYS[(index + 1) % FOOTER_PROGRESS_DISPLAYS.length];
}

export function readFooterProgressDisplay(): FooterProgressDisplay {
  if (cached !== null) return cached;
  try {
    const stored = typeof localStorage === "undefined" ? null : localStorage.getItem(STORAGE_KEY);
    if (isFooterProgressDisplay(stored)) {
      cached = stored;
      return stored;
    }
  } catch {
    // Storage unavailable: keep default for this session.
  }
  return "default";
}

export function setFooterProgressDisplay(next: FooterProgressDisplay): void {
  const normalized = normalizeFooterProgressDisplay(next);
  if (cached === normalized) {
    try {
      if (typeof localStorage !== "undefined" && localStorage.getItem(STORAGE_KEY) === normalized) return;
    } catch {
      return;
    }
  }
  cached = normalized;
  try {
    if (typeof localStorage !== "undefined") localStorage.setItem(STORAGE_KEY, normalized);
  } catch {
    // Storage unavailable: keep in memory for this session.
  }
  for (const listener of Array.from(listeners)) listener();
}

/** Test-only helper to clear the in-memory cache between isolated test runs. */
export function resetFooterProgressDisplayCache(): void {
  cached = null;
}

function subscribe(listener: () => void): () => void {
  listeners.add(listener);
  return () => {
    listeners.delete(listener);
  };
}

export function useFooterProgressDisplay(): readonly [
  FooterProgressDisplay,
  (next: FooterProgressDisplay) => void,
] {
  const mode = useSyncExternalStore<FooterProgressDisplay>(subscribe, readFooterProgressDisplay, () => "default");
  const choose = useCallback((next: FooterProgressDisplay) => {
    setFooterProgressDisplay(next);
  }, []);
  return [mode, choose] as const;
}
