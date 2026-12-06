import { safeLocalStorage } from "../platform/safeLocalStorage";

let connection: Promise<IDBDatabase> | undefined;
function database() {
  return connection ??= new Promise<IDBDatabase>((resolve, reject) => {
    const open = indexedDB.open("epub-reader-device-history", 1);
    open.onupgradeneeded = () => open.result.createObjectStore("history");
    open.onsuccess = () => resolve(open.result);
    open.onerror = () => reject(open.error);
  });
}

/** One atomic read/modify/write across windows. Only a committed row supersedes legacy storage. */
export function deviceHistory<T>(key: string, parseLegacy: (raw: string | null) => T) {
  let snapshot: T | undefined;
  let memoryOnly = false;
  let migrated = false;
  return async (change: (value: T) => T = value => value): Promise<T> => {
    const raw = migrated || memoryOnly ? null : safeLocalStorage.readItem(key);
    const changeInMemory = () => change(snapshot ?? parseLegacy(raw ?? null));
    if (memoryOnly) return snapshot = changeInMemory();
    let next: T | undefined;
    try {
      const db = await database();
      await new Promise<void>((resolve, reject) => {
        const tx = db.transaction("history", "readwrite");
        const store = tx.objectStore("history");
        const get = store.get(key);
        get.onsuccess = () => {
          // Without either source we can serve this session, but cannot seed a durable row.
          if (get.result === undefined && raw === undefined) memoryOnly = true;
          next = memoryOnly ? changeInMemory() : change(get.result ?? parseLegacy(raw ?? null));
          if (!memoryOnly && next !== get.result) store.put(next, key);
        };
        tx.oncomplete = () => resolve();
        tx.onabort = () => reject(tx.error);
      });
      if (!memoryOnly && !migrated && raw !== undefined) {
        if (raw !== null) safeLocalStorage.removeItem(key);
        migrated = true;
      }
    } catch {
      // Blocked/full IndexedDB: keep the list usable this session, leave the legacy copy alone.
      memoryOnly = true;
      next ??= changeInMemory();
    }
    return snapshot = next!;
  };
}
