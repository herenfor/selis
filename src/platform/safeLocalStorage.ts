/** Best-effort device preferences. Never evict progress, notes or unmigrated history. */
const disposableKeys = ["epub-reader-chapter-counts-v1", "epub-reader-shelf-place-v1"];
export const STORAGE_QUOTA_NOTICE = "epub-reader:storage-full";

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
  setItem(key: string, value: string): boolean {
    try {
      localStorage.setItem(key, value);
    } catch (error) {
      if ((error as DOMException)?.name !== "QuotaExceededError") return false;
      try {
        for (const cache of disposableKeys) localStorage.removeItem(cache);
        localStorage.setItem(key, value);
      } catch {
        if (typeof window !== "undefined") window.dispatchEvent(new window.Event(STORAGE_QUOTA_NOTICE));
        return false;
      }
    }
    return true;
  },
  removeItem(key: string): void {
    try { localStorage.removeItem(key); } catch { /* Storage is blocked. */ }
  },
};
