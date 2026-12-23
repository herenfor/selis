// Device-local extra top/bottom screen edge inset compensation (#59).
// Additive on top of automatic system safe-area insets (`env(safe-area-inset-*)`),
// applied globally to both the shelf and the reader via root CSS custom properties.
import { useCallback, useSyncExternalStore } from "react";

export interface ScreenInsets {
  readonly topPx: number;
  readonly bottomPx: number;
}

export const SCREEN_INSET_MIN_PX = 0;
export const SCREEN_INSET_MAX_PX = 80;
export const SCREEN_INSET_STEP_PX = 4;
export const DEFAULT_SCREEN_INSETS: ScreenInsets = Object.freeze({ topPx: 0, bottomPx: 0 });

const STORAGE_KEY = "epub-reader:screen-insets";
const listeners = new Set<() => void>();
let cached: ScreenInsets | null = null;

export function clampScreenInset(value: unknown): number {
  const num = typeof value === "number" ? value : Number(value);
  if (!Number.isFinite(num)) return 0;
  return Math.min(SCREEN_INSET_MAX_PX, Math.max(SCREEN_INSET_MIN_PX, Math.round(num)));
}

export function normalizeScreenInsets(raw: unknown): ScreenInsets {
  if (!raw || typeof raw !== "object") return DEFAULT_SCREEN_INSETS;
  const obj = raw as { topPx?: unknown; bottomPx?: unknown };
  const topPx = clampScreenInset(obj.topPx);
  const bottomPx = clampScreenInset(obj.bottomPx);
  if (topPx === 0 && bottomPx === 0) return DEFAULT_SCREEN_INSETS;
  return Object.freeze({ topPx, bottomPx });
}

export function applyScreenInsets(
  insets: ScreenInsets,
  root: HTMLElement | null = typeof document !== "undefined" ? document.documentElement : null,
): void {
  if (!root) return;
  root.style.setProperty("--user-inset-top", `${insets.topPx}px`);
  root.style.setProperty("--user-inset-bottom", `${insets.bottomPx}px`);
}

export function readScreenInsets(): ScreenInsets {
  if (cached !== null) return cached;
  try {
    const raw = typeof localStorage === "undefined" ? null : localStorage.getItem(STORAGE_KEY);
    if (raw) {
      cached = normalizeScreenInsets(JSON.parse(raw));
      return cached;
    }
  } catch {
    // Storage unavailable or malformed: fall back to default 0/0.
  }
  cached = DEFAULT_SCREEN_INSETS;
  return cached;
}

export function setScreenInsets(patch: Partial<ScreenInsets>): ScreenInsets {
  const current = readScreenInsets();
  const next = normalizeScreenInsets({
    topPx: patch.topPx ?? current.topPx,
    bottomPx: patch.bottomPx ?? current.bottomPx,
  });
  if (next.topPx === current.topPx && next.bottomPx === current.bottomPx) return current;
  cached = next;
  try {
    if (typeof localStorage !== "undefined") {
      if (next.topPx === 0 && next.bottomPx === 0) localStorage.removeItem(STORAGE_KEY);
      else localStorage.setItem(STORAGE_KEY, JSON.stringify(next));
    }
  } catch {
    // Keep in-memory setting for this session when storage is unavailable.
  }
  applyScreenInsets(next);
  for (const listener of Array.from(listeners)) listener();
  return next;
}

export function resetScreenInsets(): ScreenInsets {
  return setScreenInsets(DEFAULT_SCREEN_INSETS);
}

/** Test-only helper to clear cached state between isolated test cases. */
export function resetScreenInsetsCache(): void {
  cached = null;
}

function subscribe(listener: () => void): () => void {
  listeners.add(listener);
  return () => {
    listeners.delete(listener);
  };
}

export function useScreenInsets(): readonly [
  ScreenInsets,
  (patch: Partial<ScreenInsets>) => void,
  () => void,
] {
  const insets = useSyncExternalStore<ScreenInsets>(subscribe, readScreenInsets, () => DEFAULT_SCREEN_INSETS);
  const update = useCallback((patch: Partial<ScreenInsets>) => {
    setScreenInsets(patch);
  }, []);
  const reset = useCallback(() => {
    resetScreenInsets();
  }, []);
  return [insets, update, reset] as const;
}
