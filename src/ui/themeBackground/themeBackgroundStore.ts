import { useEffect, useState } from "react";

/**
 * Local persistent storage for custom theme background images (#65).
 *
 * Images are downscaled to at most 2560px on the long edge and stored as compact
 * blobs in IndexedDB (never base64 inside localStorage), with an automatic
 * in-memory fallback for environments where IndexedDB is unavailable.
 */

const DB_NAME = "epub-reader-theme-bg-v1";
const STORE_NAME = "images";
const MAX_INPUT_BYTES = 25 * 1024 * 1024;
const MAX_STORED_BYTES = 4 * 1024 * 1024;
const MAX_LONG_EDGE_PX = 2560;
const ALLOWED_MIME = new Set(["image/png", "image/jpeg", "image/webp", "image/gif", "image/avif", "image/bmp"]);

export interface StoredThemeBackgroundImage {
  readonly id: string;
  readonly blob: Blob;
  readonly mimeType: string;
  readonly width: number;
  readonly height: number;
  readonly byteLength: number;
  readonly createdAt: number;
}

export type ThemeBackgroundImportErrorCode = "invalid-type" | "too-large" | "decode-failed" | "storage-failed";

export class ThemeBackgroundImportError extends Error {
  constructor(public readonly code: ThemeBackgroundImportErrorCode, message?: string) {
    super(message ?? code);
    this.name = "ThemeBackgroundImportError";
  }
}

const memoryFallback = new Map<string, StoredThemeBackgroundImage>();
const urlCache = new Map<string, { url: string; refs: number }>();
const listeners = new Set<() => void>();

function notifyListeners(): void {
  for (const fn of listeners) fn();
}

function hasIndexedDb(): boolean {
  return typeof indexedDB !== "undefined";
}

function openDb(): Promise<IDBDatabase | null> {
  if (!hasIndexedDb()) return Promise.resolve(null);
  return new Promise((resolve) => {
    try {
      const req = indexedDB.open(DB_NAME, 1);
      req.onupgradeneeded = () => {
        const db = req.result;
        if (!db.objectStoreNames.contains(STORE_NAME)) {
          db.createObjectStore(STORE_NAME, { keyPath: "id" });
        }
      };
      req.onsuccess = () => resolve(req.result);
      req.onerror = () => resolve(null);
    } catch {
      resolve(null);
    }
  });
}

function generateImageId(): string {
  const rand = Math.random().toString(36).slice(2, 10);
  const stamp = Date.now().toString(36);
  return `bg_${stamp}_${rand}`;
}

async function putRecord(record: StoredThemeBackgroundImage): Promise<void> {
  memoryFallback.set(record.id, record);
  const db = await openDb();
  if (!db) {
    notifyListeners();
    return;
  }
  await new Promise<void>((resolve, reject) => {
    const tx = db.transaction(STORE_NAME, "readwrite");
    tx.objectStore(STORE_NAME).put(record);
    tx.oncomplete = () => { db.close(); resolve(); };
    tx.onerror = () => { db.close(); reject(tx.error ?? new Error("IndexedDB write failed")); };
  });
  notifyListeners();
}

export async function getThemeBackgroundRecord(id: string): Promise<StoredThemeBackgroundImage | null> {
  const mem = memoryFallback.get(id);
  if (mem) return mem;
  const db = await openDb();
  if (!db) return null;
  return new Promise((resolve) => {
    const tx = db.transaction(STORE_NAME, "readonly");
    const req = tx.objectStore(STORE_NAME).get(id);
    req.onsuccess = () => {
      db.close();
      const result = (req.result as StoredThemeBackgroundImage | undefined) ?? null;
      if (result) memoryFallback.set(id, result);
      resolve(result);
    };
    req.onerror = () => {
      db.close();
      resolve(null);
    };
  });
}

export async function deleteThemeBackgroundImage(id: string): Promise<void> {
  memoryFallback.delete(id);
  const cached = urlCache.get(id);
  if (cached && cached.refs <= 0) {
    URL.revokeObjectURL(cached.url);
    urlCache.delete(id);
  }
  const db = await openDb();
  if (!db) {
    notifyListeners();
    return;
  }
  await new Promise<void>((resolve) => {
    const tx = db.transaction(STORE_NAME, "readwrite");
    tx.objectStore(STORE_NAME).delete(id);
    tx.oncomplete = () => { db.close(); resolve(); };
    tx.onerror = () => { db.close(); resolve(); };
  });
  notifyListeners();
}

/** Remove any stored background blobs no longer referenced by any saved custom theme. */
export async function pruneUnusedThemeBackgroundImages(activeIds: ReadonlySet<string>): Promise<void> {
  for (const id of [...memoryFallback.keys()]) {
    if (!activeIds.has(id)) memoryFallback.delete(id);
  }
  const db = await openDb();
  if (!db) return;
  await new Promise<void>((resolve) => {
    const tx = db.transaction(STORE_NAME, "readwrite");
    const store = tx.objectStore(STORE_NAME);
    const req = store.getAllKeys();
    req.onsuccess = () => {
      const keys = req.result as string[];
      for (const key of keys) {
        if (!activeIds.has(String(key))) store.delete(key);
      }
    };
    tx.oncomplete = () => { db.close(); resolve(); };
    tx.onerror = () => { db.close(); resolve(); };
  });
}

export async function clearAllThemeBackgroundImages(): Promise<void> {
  memoryFallback.clear();
  for (const [id, entry] of [...urlCache.entries()]) {
    if (entry.refs <= 0) {
      URL.revokeObjectURL(entry.url);
      urlCache.delete(id);
    }
  }
  const db = await openDb();
  if (!db) {
    notifyListeners();
    return;
  }
  await new Promise<void>((resolve) => {
    const tx = db.transaction(STORE_NAME, "readwrite");
    tx.objectStore(STORE_NAME).clear();
    tx.oncomplete = () => { db.close(); resolve(); };
    tx.onerror = () => { db.close(); resolve(); };
  });
  notifyListeners();
}

async function decodeAndOptimizeImage(file: Blob, mimeType: string): Promise<{ blob: Blob; width: number; height: number }> {
  if (typeof document === "undefined" || typeof URL === "undefined" || typeof URL.createObjectURL !== "function") {
    return { blob: file, width: 0, height: 0 };
  }
  const tempUrl = URL.createObjectURL(file);
  try {
    const img = await new Promise<HTMLImageElement>((resolve, reject) => {
      const el = new Image();
      el.onload = () => resolve(el);
      el.onerror = () => reject(new ThemeBackgroundImportError("decode-failed"));
      el.src = tempUrl;
    });
    const natW = img.naturalWidth;
    const natH = img.naturalHeight;
    if (!(natW > 0 && natH > 0)) {
      throw new ThemeBackgroundImportError("decode-failed");
    }
    const longEdge = Math.max(natW, natH);
    const scale = longEdge > MAX_LONG_EDGE_PX ? MAX_LONG_EDGE_PX / longEdge : 1;
    const targetW = Math.max(1, Math.round(natW * scale));
    const targetH = Math.max(1, Math.round(natH * scale));

    // Keep compact original when already within dimensions and size cap (preserves animated GIF / crisp PNG).
    if (scale === 1 && file.size <= MAX_STORED_BYTES && (mimeType === "image/webp" || mimeType === "image/png" || mimeType === "image/jpeg" || mimeType === "image/gif")) {
      return { blob: file, width: natW, height: natH };
    }

    const canvas = document.createElement("canvas");
    canvas.width = targetW;
    canvas.height = targetH;
    const ctx = canvas.getContext("2d");
    if (!ctx) {
      if (file.size <= MAX_STORED_BYTES) return { blob: file, width: natW, height: natH };
      throw new ThemeBackgroundImportError("decode-failed");
    }
    ctx.drawImage(img, 0, 0, targetW, targetH);

    const encode = (type: string, quality: number): Promise<Blob | null> =>
      new Promise((resolve) => canvas.toBlob((blob) => resolve(blob), type, quality));

    const preferredType = mimeType === "image/png" ? "image/webp" : "image/webp";
    let encoded = (await encode(preferredType, 0.86)) ?? (await encode("image/jpeg", 0.86));
    if (encoded && encoded.size > MAX_STORED_BYTES) {
      encoded = (await encode("image/webp", 0.72)) ?? (await encode("image/jpeg", 0.72));
    }
    if (!encoded || encoded.size === 0) {
      if (file.size <= MAX_STORED_BYTES) return { blob: file, width: natW, height: natH };
      throw new ThemeBackgroundImportError("decode-failed");
    }
    if (encoded.size > MAX_STORED_BYTES) {
      throw new ThemeBackgroundImportError("too-large");
    }
    return { blob: encoded, width: targetW, height: targetH };
  } finally {
    URL.revokeObjectURL(tempUrl);
  }
}

/** Validate, downscale, and persist a user-selected background image file. */
export async function importThemeBackgroundFile(file: File): Promise<StoredThemeBackgroundImage> {
  const mime = (file.type || "").toLowerCase();
  if (!file || file.size === 0 || (mime !== "" && !ALLOWED_MIME.has(mime))) {
    throw new ThemeBackgroundImportError("invalid-type");
  }
  if (file.size > MAX_INPUT_BYTES) {
    throw new ThemeBackgroundImportError("too-large");
  }
  const optimized = await decodeAndOptimizeImage(file, mime || "image/png");
  const record: StoredThemeBackgroundImage = {
    id: generateImageId(),
    blob: optimized.blob,
    mimeType: optimized.blob.type || mime || "image/webp",
    width: optimized.width,
    height: optimized.height,
    byteLength: optimized.blob.size,
    createdAt: Date.now(),
  };
  try {
    await putRecord(record);
  } catch {
    throw new ThemeBackgroundImportError("storage-failed");
  }
  return record;
}

/** Resolve an active object URL for a stored background image ID with automatic lifecycle cleanup. */
export function useThemeBackgroundImageUrl(imageId?: string): { url: string | null; missing: boolean } {
  const [state, setState] = useState<{ id: string | undefined; url: string | null; missing: boolean }>({
    id: imageId,
    url: imageId ? (urlCache.get(imageId)?.url ?? null) : null,
    missing: false,
  });

  useEffect(() => {
    if (!imageId) {
      setState({ id: undefined, url: null, missing: false });
      return;
    }
    let cancelled = false;
    let retainedId: string | null = null;

    const retain = (id: string, blob: Blob): string => {
      const existing = urlCache.get(id);
      if (existing) {
        existing.refs += 1;
        retainedId = id;
        return existing.url;
      }
      const url = URL.createObjectURL(blob);
      urlCache.set(id, { url, refs: 1 });
      retainedId = id;
      return url;
    };

    const load = async () => {
      const cached = urlCache.get(imageId);
      if (cached) {
        cached.refs += 1;
        retainedId = imageId;
        if (!cancelled) setState({ id: imageId, url: cached.url, missing: false });
        return;
      }
      const record = await getThemeBackgroundRecord(imageId);
      if (cancelled) return;
      if (!record) {
        setState({ id: imageId, url: null, missing: true });
        return;
      }
      const url = retain(imageId, record.blob);
      setState({ id: imageId, url, missing: false });
    };

    void load();
    const onChange = () => {
      if (!retainedId) void load();
    };
    listeners.add(onChange);

    return () => {
      cancelled = true;
      listeners.delete(onChange);
      if (retainedId) {
        const entry = urlCache.get(retainedId);
        if (entry) {
          entry.refs -= 1;
          if (entry.refs <= 0) {
            URL.revokeObjectURL(entry.url);
            urlCache.delete(retainedId);
          }
        }
      }
    };
  }, [imageId]);

  return {
    url: state.id === imageId ? state.url : (imageId ? (urlCache.get(imageId)?.url ?? null) : null),
    missing: state.id === imageId ? state.missing : false,
  };
}

/** Test-only helper to clear memory store between test cases. */
export function resetThemeBackgroundStoreForTest(): void {
  memoryFallback.clear();
  for (const [, entry] of urlCache) {
    try { URL.revokeObjectURL(entry.url); } catch { /* noop */ }
  }
  urlCache.clear();
}
