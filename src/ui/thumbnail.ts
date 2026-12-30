import {
  getShelfStore,
  type ShelfEntry,
} from "./shelf";

/** A short-lived image payload. Callers must not retain source cover bytes. */
export interface ThumbnailAsset {
  bytes: Uint8Array;
  mime: string;
}

/** Fields the native provider needs to find cache and source cover data. */
export interface ThumbnailDescriptor {
  id: string;
  contentHash?: string;
  coverMime?: string;
  thumbnailMime?: string;
}

/**
 * The UI deliberately knows nothing about the cache directory or EPUB paths.
 * Native implementations may use contentHash for the derived cache key and id
 * for their validated device binding.
 */
export interface ThumbnailProvider {
  readCachedThumbnail(descriptor: ThumbnailDescriptor): Promise<ThumbnailAsset | null>;
  readSourceCover(descriptor: ThumbnailDescriptor): Promise<ThumbnailAsset | null>;
  writeDerivedThumbnail(
    descriptor: ThumbnailDescriptor,
    asset: ThumbnailAsset
  ): Promise<void>;
}

export function descriptorForEntry(entry: ShelfEntry): ThumbnailDescriptor {
  return {
    id: entry.id,
    contentHash: entry.contentHash,
    coverMime: entry.coverMime,
    thumbnailMime: entry.thumbnailMime,
  };
}

/** The browser/old-store compatibility bridge used until App wires a native provider. */
export const legacyThumbnailProvider: ThumbnailProvider = {
  async readCachedThumbnail() {
    return null;
  },
  // The old ShelfStore has one cover read operation. Treat it as the source
  // fallback as well, while retaining the same provider boundary.
  async readSourceCover(descriptor) {
    const bytes = await getShelfStore().readCover(descriptor.id);
    return bytes && bytes.byteLength > 0
      ? { bytes, mime: descriptor.coverMime || "image/jpeg" }
      : null;
  },
  async writeDerivedThumbnail() {
    // The old IndexedDB schema has no derived-thumbnail store. Native/cache
    // providers implement this method; the compatibility bridge is a no-op.
  },
};

export class ThumbnailTaskQueue {
  readonly concurrency: number;
  private active = 0;
  private pending: Array<{
    task: (signal: AbortSignal) => Promise<unknown>;
    signal: AbortSignal;
    resolve(value: unknown): void;
    reject(reason?: unknown): void;
    onAbort: () => void;
  }> = [];

  constructor(concurrency = 4) {
    if (!Number.isInteger(concurrency) || concurrency < 1) {
      throw new Error("缩略图队列并发数必须是正整数");
    }
    this.concurrency = concurrency;
  }

  get activeCount(): number {
    return this.active;
  }

  get pendingCount(): number {
    return this.pending.length;
  }

  enqueue<T>(
    task: (signal: AbortSignal) => Promise<T>,
    signal: AbortSignal = new AbortController().signal
  ): Promise<T> {
    if (signal.aborted) return Promise.reject(abortError());
    return new Promise<T>((resolve, reject) => {
      const item = {
        task: task as (signal: AbortSignal) => Promise<unknown>,
        signal,
        resolve: resolve as (value: unknown) => void,
        reject,
        onAbort: (): void => {
          const index = this.pending.indexOf(item);
          if (index < 0) return;
          this.pending.splice(index, 1);
          item.reject(abortError());
          this.drain();
        },
      };
      signal.addEventListener("abort", item.onAbort, { once: true });
      this.pending.push(item);
      this.drain();
    });
  }

  private drain(): void {
    while (this.active < this.concurrency && this.pending.length > 0) {
      const item = this.pending.shift();
      if (!item) return;
      if (item.signal.aborted) {
        item.reject(abortError());
        continue;
      }
      this.active += 1;
      item.signal.removeEventListener("abort", item.onAbort);
      void Promise.resolve()
        .then(() => item.task(item.signal))
        .then(item.resolve, item.reject)
        .finally(() => {
          this.active -= 1;
          this.drain();
        });
    }
  }
}

export const thumbnailTaskQueue = new ThumbnailTaskQueue(4);
export const thumbnailDerivationQueue = new ThumbnailTaskQueue(2);

export function abortError(): Error {
  return new DOMException("缩略图读取已取消", "AbortError");
}

export function isAbortError(error: unknown): boolean {
  return error instanceof DOMException && error.name === "AbortError";
}

export interface ThumbnailSize {
  width: number;
  height: number;
}

/** Scale down without cropping, bounded by the 240×360 cache contract. */
export function thumbnailSize(
  width: number,
  height: number,
  maxWidth = 240,
  maxHeight = 360
): ThumbnailSize | null {
  if (!Number.isFinite(width) || !Number.isFinite(height) || width <= 0 || height <= 0) {
    return null;
  }
  const scale = Math.min(1, maxWidth / width, maxHeight / height);
  return {
    width: Math.max(1, Math.round(width * scale)),
    height: Math.max(1, Math.round(height * scale)),
  };
}

export function thumbnailMimeFor(sourceMime: string): "image/webp" | "image/jpeg" {
  return sourceMime.toLowerCase() === "image/jpeg" ? "image/jpeg" : "image/webp";
}

function blobFromAsset(asset: ThumbnailAsset): Blob {
  return new Blob([asset.bytes.slice().buffer as ArrayBuffer], {
    type: asset.mime || "application/octet-stream",
  });
}

function canvasBlob(canvas: HTMLCanvasElement, mime: string): Promise<Blob | null> {
  return new Promise((resolve) => canvas.toBlob(resolve, mime, 0.86));
}

async function decodeWithImage(
  url: string
): Promise<{ image: HTMLImageElement; width: number; height: number } | null> {
  if (typeof Image === "undefined") return null;
  const image = new Image();
  image.decoding = "async";
  image.src = url;
  try {
    if (typeof image.decode === "function") await image.decode();
    else {
      await new Promise<void>((resolve, reject) => {
        image.onload = () => resolve();
        image.onerror = () => reject(new Error("封面解码失败"));
      });
    }
  } catch {
    return null;
  }
  const width = image.naturalWidth || image.width;
  const height = image.naturalHeight || image.height;
  return { image, width, height };
}

/** 轻量零分配图像头尺寸探测（PNG/GIF/JPEG/WebP），供 `createImageBitmap` 直接指定目标解码尺寸。 */
/** 解析 TIFF 头中的 EXIF Orientation (0x0112)，返回 1..8；无效或缺失返回 null。 */
function parseTiffOrientation(
  bytes: Uint8Array,
  view: DataView,
  tiffStart: number,
  limit: number,
): number | null {
  if (tiffStart < 0 || tiffStart + 8 > limit) return null;
  let littleEndian: boolean;
  if (bytes[tiffStart] === 0x49 && bytes[tiffStart + 1] === 0x49) {
    littleEndian = true;
  } else if (bytes[tiffStart] === 0x4d && bytes[tiffStart + 1] === 0x4d) {
    littleEndian = false;
  } else {
    return null;
  }
  if (view.getUint16(tiffStart + 2, littleEndian) !== 0x002a) return null;
  const ifdOffset = view.getUint32(tiffStart + 4, littleEndian);
  const ifdStart = tiffStart + ifdOffset;
  if (ifdStart < tiffStart || ifdStart + 2 > limit) return null;
  const entryCount = view.getUint16(ifdStart, littleEndian);
  for (let i = 0; i < entryCount; i++) {
    const entryOffset = ifdStart + 2 + i * 12;
    if (entryOffset + 12 > limit) break;
    const tag = view.getUint16(entryOffset, littleEndian);
    if (tag !== 0x0112) continue;
    const type = view.getUint16(entryOffset + 2, littleEndian);
    const count = view.getUint32(entryOffset + 4, littleEndian);
    if (type !== 3 || count < 1) return null;
    const orientation = view.getUint16(entryOffset + 8, littleEndian);
    return orientation >= 1 && orientation <= 8 ? orientation : null;
  }
  return null;
}

function applyExifOrientation(width: number, height: number, orientation: number | null): { width: number; height: number } {
  if (orientation !== null && orientation >= 5 && orientation <= 8) {
    return { width: height, height: width };
  }
  return { width, height };
}

function readWebpExifOrientation(bytes: Uint8Array, view: DataView, len: number): number | null | "missing" {
  let offset = 12;
  while (offset + 8 <= len) {
    const chunkId = String.fromCharCode(bytes[offset], bytes[offset + 1], bytes[offset + 2], bytes[offset + 3]);
    const chunkSize = view.getUint32(offset + 4, true);
    const payloadStart = offset + 8;
    const payloadEnd = Math.min(len, payloadStart + chunkSize);
    if (chunkId === "EXIF") {
      if (payloadStart + 6 <= payloadEnd &&
        bytes[payloadStart] === 0x45 &&
        bytes[payloadStart + 1] === 0x78 &&
        bytes[payloadStart + 2] === 0x69 &&
        bytes[payloadStart + 3] === 0x66 &&
        bytes[payloadStart + 4] === 0x00 &&
        bytes[payloadStart + 5] === 0x00
      ) {
        return parseTiffOrientation(bytes, view, payloadStart + 6, payloadEnd);
      }
      return parseTiffOrientation(bytes, view, payloadStart, payloadEnd);
    }
    const padded = chunkSize + (chunkSize & 1);
    if (padded < 0 || payloadStart + padded <= offset) break;
    offset = payloadStart + padded;
  }
  return "missing";
}

/** 轻量读取 PNG/JPEG/WebP/GIF 展示宽高（自动应用 EXIF Orientation 5–8 交换），用于解码线程安全缩放。 */
export function sniffImageDimensions(bytes: Uint8Array): { width: number; height: number } | null {
  const len = bytes.byteLength;
  if (len < 10) return null;

  // PNG: 89 50 4E 47 0D 0A 1A 0A + IHDR (width @ 16, height @ 20)
  if (
    len >= 24 &&
    bytes[0] === 0x89 &&
    bytes[1] === 0x50 &&
    bytes[2] === 0x4e &&
    bytes[3] === 0x47
  ) {
    const view = new DataView(bytes.buffer, bytes.byteOffset, len);
    const width = view.getUint32(16, false);
    const height = view.getUint32(20, false);
    if (width > 0 && height > 0) return { width, height };
    return null;
  }

  // GIF87a / GIF89a (width @ 6 LE, height @ 8 LE)
  if (bytes[0] === 0x47 && bytes[1] === 0x49 && bytes[2] === 0x46) {
    const view = new DataView(bytes.buffer, bytes.byteOffset, len);
    const width = view.getUint16(6, true);
    const height = view.getUint16(8, true);
    if (width > 0 && height > 0) return { width, height };
    return null;
  }

  // WebP: RIFF .... WEBP
  if (
    len >= 30 &&
    bytes[0] === 0x52 &&
    bytes[1] === 0x49 &&
    bytes[2] === 0x46 &&
    bytes[3] === 0x46 &&
    bytes[8] === 0x57 &&
    bytes[9] === 0x45 &&
    bytes[10] === 0x42 &&
    bytes[11] === 0x50
  ) {
    const chunk = String.fromCharCode(bytes[12], bytes[13], bytes[14], bytes[15]);
    const view = new DataView(bytes.buffer, bytes.byteOffset, len);
    if (chunk === "VP8X" && len >= 30) {
      const width = 1 + (bytes[24] | (bytes[25] << 8) | (bytes[26] << 16));
      const height = 1 + (bytes[27] | (bytes[28] << 8) | (bytes[29] << 16));
      if (width > 0 && height > 0) {
        // VP8X EXIF 位（0x08）置位时解析 EXIF 方向；若无法定位 EXIF 块则放弃预缩放，避免错误宽高比。
        if ((bytes[20] & 0x08) !== 0) {
          const orient = readWebpExifOrientation(bytes, view, len);
          if (orient === "missing") return null;
          return applyExifOrientation(width, height, orient);
        }
        return { width, height };
      }
    } else if (chunk === "VP8 " && len >= 30 && bytes[23] === 0x9d && bytes[24] === 0x01 && bytes[25] === 0x2a) {
      const width = view.getUint16(26, true) & 0x3fff;
      const height = view.getUint16(28, true) & 0x3fff;
      if (width > 0 && height > 0) return { width, height };
    } else if (chunk === "VP8L" && len >= 25 && bytes[20] === 0x2f) {
      const bits = view.getUint32(21, true);
      const width = (bits & 0x3fff) + 1;
      const height = ((bits >> 14) & 0x3fff) + 1;
      if (width > 0 && height > 0) return { width, height };
    }
    return null;
  }

  // JPEG: FF D8 ... APP1 (EXIF Orientation) & SOF0..SOF15
  if (bytes[0] === 0xff && bytes[1] === 0xd8) {
    const view = new DataView(bytes.buffer, bytes.byteOffset, len);
    let offset = 2;
    let sofWidth = 0;
    let sofHeight = 0;
    let orientation: number | null = null;
    while (offset + 4 < len) {
      if (bytes[offset] !== 0xff) break;
      while (offset < len && bytes[offset] === 0xff) offset++;
      if (offset >= len) break;
      const marker = bytes[offset++];
      if (marker === 0xd9 || marker === 0xda) break;
      if (marker === 0x01 || (marker >= 0xd0 && marker <= 0xd7)) continue;
      if (offset + 2 > len) break;
      const segLen = view.getUint16(offset, false);
      if (segLen < 2 || offset + segLen > len) break;
      if (
        marker === 0xe1 &&
        orientation === null &&
        segLen >= 16 &&
        bytes[offset + 2] === 0x45 &&
        bytes[offset + 3] === 0x78 &&
        bytes[offset + 4] === 0x69 &&
        bytes[offset + 5] === 0x66 &&
        bytes[offset + 6] === 0x00 &&
        bytes[offset + 7] === 0x00
      ) {
        orientation = parseTiffOrientation(bytes, view, offset + 8, offset + segLen);
      } else {
        const isSof =
          (marker >= 0xc0 && marker <= 0xc3) ||
          (marker >= 0xc5 && marker <= 0xc7) ||
          (marker >= 0xc9 && marker <= 0xcb) ||
          (marker >= 0xcd && marker <= 0xcf);
        if (isSof && segLen >= 7 && sofWidth === 0) {
          sofHeight = view.getUint16(offset + 3, false);
          sofWidth = view.getUint16(offset + 5, false);
        }
      }
      if (sofWidth > 0 && sofHeight > 0 && orientation !== null) break;
      offset += segLen;
    }
    if (sofWidth > 0 && sofHeight > 0) {
      return applyExifOrientation(sofWidth, sofHeight, orientation);
    }
  }
  return null;
}

async function encodeRasterCanvas(
  image: CanvasImageSource,
  width: number,
  height: number,
  preferredMime: string,
  useOffscreen: boolean,
): Promise<Blob | null> {
  if (useOffscreen && typeof OffscreenCanvas !== "undefined") {
    try {
      const offscreen = new OffscreenCanvas(width, height);
      const ctx = offscreen.getContext("2d");
      if (ctx) {
        ctx.drawImage(image, 0, 0, width, height);
        let blob = await offscreen.convertToBlob({ type: preferredMime, quality: 0.82 });
        if (!blob || blob.type !== preferredMime) {
          blob = await offscreen.convertToBlob({ type: "image/jpeg", quality: 0.82 });
        }
        return blob;
      }
    } catch {
      /* 回落主线程 DOM canvas */
    }
  }
  const canvas = document.createElement("canvas");
  canvas.width = width;
  canvas.height = height;
  const context = canvas.getContext("2d");
  if (!context) return null;
  context.drawImage(image, 0, 0, width, height);
  let output = await canvasBlob(canvas, preferredMime);
  if (!output || output.type !== preferredMime) {
    output = await canvasBlob(canvas, "image/jpeg");
  }
  return output;
}

/** Decode and derive a bounded image, returning null for unsupported/invalid covers. */
export async function deriveThumbnail(
  source: ThumbnailAsset,
  maxWidth = 240,
  maxHeight = 360
): Promise<ThumbnailAsset | null> {
  // SVG is intentionally decoded only through an image Blob URL. The browser
  // image decoder treats it as an image resource (scripts are not executed as
  // document content), and the pixels are immediately copied into our bounded
  // canvas; no SVG text or source URL escapes this function.
  if (!source.bytes.byteLength) return null;
  if (typeof document === "undefined" || typeof URL === "undefined" || typeof URL.createObjectURL !== "function") return null;
  const isSvg = (source.mime || "").toLowerCase().includes("svg");
  const sourceBlob = blobFromAsset(source);
  const sourceUrl = URL.createObjectURL(sourceBlob);
  let bitmap: ImageBitmap | null = null;
  try {
    let image: CanvasImageSource | null = null;
    let width = 0;
    let height = 0;
    const factory = globalThis.createImageBitmap;
    if (!isSvg && typeof factory === "function") {
      // P1-05: 探测含 EXIF 方向的展示尺寸后仅按单一受限轴传入 resizeWidth 或 resizeHeight，
      // 既在解码线程异步缩放减轻主线程负担，又从数学上杜绝双轴拉伸破坏宽高比。
      const probed = sniffImageDimensions(source.bytes);
      const preTarget = probed ? thumbnailSize(probed.width, probed.height, maxWidth, maxHeight) : null;
      const resizeOpts: ImageBitmapOptions | null =
        probed && preTarget && (probed.width > maxWidth || probed.height > maxHeight)
          ? maxWidth / probed.width <= maxHeight / probed.height
            ? { resizeWidth: preTarget.width, resizeQuality: "medium" }
            : { resizeHeight: preTarget.height, resizeQuality: "medium" }
          : null;
      try {
        bitmap = resizeOpts
          ? await factory(sourceBlob, resizeOpts)
          : await factory(sourceBlob);
        image = bitmap;
        width = bitmap.width;
        height = bitmap.height;
      } catch {
        try {
          bitmap = await factory(sourceBlob);
          image = bitmap;
          width = bitmap.width;
          height = bitmap.height;
        } catch {
          bitmap = null;
        }
      }
    }
    if (!image) {
      const decoded = await decodeWithImage(sourceUrl);
      if (!decoded) return null;
      image = decoded.image;
      width = decoded.width;
      height = decoded.height;
    }
    const size = thumbnailSize(width, height, maxWidth, maxHeight);
    if (!size) return null;
    const preferred = thumbnailMimeFor(source.mime);
    const output = await encodeRasterCanvas(image, size.width, size.height, preferred, !isSvg);
    if (!output || (output.type !== "image/webp" && output.type !== "image/jpeg")) return null;
    return { bytes: new Uint8Array(await output.arrayBuffer()), mime: output.type };
  } catch {
    return null;
  } finally {
    bitmap?.close();
    URL.revokeObjectURL(sourceUrl);
  }
}

function yieldDerivationSlice(signal: AbortSignal): Promise<void> {
  if (signal.aborted) return Promise.reject(abortError());
  return new Promise<void>((resolve, reject) => {
    const win = typeof window !== "undefined"
      ? (window as Window & {
          requestIdleCallback?: (cb: () => void, opts?: { timeout: number }) => number;
          cancelIdleCallback?: (id: number) => void;
        })
      : null;
    let settled = false;
    let timer: ReturnType<typeof setTimeout> | null = null;
    let idleId: number | null = null;
    const cleanup = () => {
      signal.removeEventListener("abort", onAbort);
      if (timer !== null) {
        clearTimeout(timer);
        timer = null;
      }
      if (idleId !== null) {
        win?.cancelIdleCallback?.(idleId);
        idleId = null;
      }
    };
    const onAbort = () => {
      if (settled) return;
      settled = true;
      cleanup();
      reject(abortError());
    };
    const done = () => {
      if (settled) return;
      settled = true;
      cleanup();
      resolve();
    };
    signal.addEventListener("abort", onAbort, { once: true });
    if (win && typeof win.requestIdleCallback === "function") {
      idleId = win.requestIdleCallback(done, { timeout: 60 });
    } else {
      timer = setTimeout(done, 0);
    }
  });
}

function deriveAndCacheThumbnail(
  provider: ThumbnailProvider,
  descriptor: ThumbnailDescriptor,
  signal: AbortSignal,
): Promise<ThumbnailAsset | null> {
  return thumbnailDerivationQueue.enqueue(async (deriveSignal) => {
    if (deriveSignal.aborted) throw abortError();
    const source = await provider.readSourceCover(descriptor);
    if (deriveSignal.aborted) throw abortError();
    if (!source?.bytes.byteLength) return null;
    await yieldDerivationSlice(deriveSignal);
    const derived = await deriveThumbnail(source);
    if (deriveSignal.aborted) throw abortError();
    if (!derived) return null;
    try {
      await provider.writeDerivedThumbnail(descriptor, derived);
    } catch {
      // A cache write failure must not hide a usable derived cover.
    }
    return derived;
  }, signal);
}

/** Read cached thumbnail at concurrency 4, handing cache misses to the bounded concurrency-2 derivation gate. */
export async function enqueueThumbnailLoad(
  provider: ThumbnailProvider,
  descriptor: ThumbnailDescriptor,
  signal: AbortSignal,
): Promise<ThumbnailAsset | null> {
  const cached = await thumbnailTaskQueue.enqueue(async (readSignal) => {
    if (readSignal.aborted) throw abortError();
    return provider.readCachedThumbnail(descriptor);
  }, signal);
  if (signal.aborted) throw abortError();
  if (cached?.bytes.byteLength) return cached;
  return deriveAndCacheThumbnail(provider, descriptor, signal);
}

export async function loadThumbnailAsset(
  provider: ThumbnailProvider,
  descriptor: ThumbnailDescriptor,
  signal: AbortSignal
): Promise<ThumbnailAsset | null> {
  if (signal.aborted) throw abortError();
  const cached = await provider.readCachedThumbnail(descriptor);
  if (signal.aborted) throw abortError();
  if (cached?.bytes.byteLength) return cached;
  return deriveAndCacheThumbnail(provider, descriptor, signal);
}
