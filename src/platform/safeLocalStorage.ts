import { setLocalPreference } from "../config/localPreferences";
export { STORAGE_QUOTA_NOTICE } from "../config/localPreferences";

/** A migration must distinguish a missing key (null) from an unreadable one. */
function readItem(key: string): string | null | undefined {
  try { return localStorage.getItem(key); } catch { return undefined; }
}

export const safeLocalStorage = {
  readItem,
  keys(): string[] {
    try { return Object.keys(localStorage); } catch { return []; }
  },
  getItem(key: string): string | null {
    return readItem(key) ?? null;
  },
  setItem: setLocalPreference,
  removeItem(key: string): void {
    try { localStorage.removeItem(key); } catch { /* Storage is blocked. */ }
  },
};
