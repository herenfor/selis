import { safeLocalStorage } from "../../platform/safeLocalStorage";

export type ShelfStyleMode = "ledge" | "gallery";

export const SHELF_STYLE_MODE_KEY = "epub_shelf_style_mode";
export const SHELF_SIDEBAR_OPEN_KEY = "epub_shelf_sidebar_open";

const DEFAULT_SHELF_STYLE_MODE: ShelfStyleMode = "ledge";
const DEFAULT_SHELF_SIDEBAR_OPEN = true;

const styleModeListeners = new Set<(mode: ShelfStyleMode) => void>();

export function normalizeShelfStyleMode(value: unknown): ShelfStyleMode {
  return value === "gallery" ? "gallery" : DEFAULT_SHELF_STYLE_MODE;
}

export function readShelfStyleMode(): ShelfStyleMode {
  return normalizeShelfStyleMode(safeLocalStorage.getItem(SHELF_STYLE_MODE_KEY));
}

export function writeShelfStyleMode(mode: ShelfStyleMode): void {
  const normalized = normalizeShelfStyleMode(mode);
  safeLocalStorage.setItem(SHELF_STYLE_MODE_KEY, normalized);
  for (const listener of [...styleModeListeners]) {
    listener(normalized);
  }
}

export function subscribeShelfStyleMode(listener: (mode: ShelfStyleMode) => void): () => void {
  styleModeListeners.add(listener);
  return () => {
    styleModeListeners.delete(listener);
  };
}

export function readShelfSidebarOpen(): boolean {
  const raw = safeLocalStorage.getItem(SHELF_SIDEBAR_OPEN_KEY);
  if (raw === "false") return false;
  if (raw === "true") return true;
  return DEFAULT_SHELF_SIDEBAR_OPEN;
}

export function writeShelfSidebarOpen(open: boolean): void {
  safeLocalStorage.setItem(SHELF_SIDEBAR_OPEN_KEY, open ? "true" : "false");
}
