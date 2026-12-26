/** Only retry with disposable caches. Never evict progress, notes or unmigrated history. */
const disposableKeys = ["epub-reader-chapter-counts-v1", "epub-reader-shelf-place-v1"];
export const STORAGE_QUOTA_NOTICE = "epub-reader:storage-full";

export function setLocalPreference(key: string, value: string): boolean {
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
}
