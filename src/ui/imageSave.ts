import type { ImageViewRequest } from "../render/imageActivation";
import { saveShareImage, saveShareImageToGallery, type ShareSurface } from "./share/shareOutput";

/** Matches src-tauri/src/android_image_share.rs MAX_IMAGE_BYTES. */
export const MAX_ANDROID_GALLERY_IMAGE_BYTES = 64 * 1024 * 1024;
/** Cap rasterization side length when converting non-gallery formats (e.g. SVG) for Android Photos. */
const MAX_RASTER_EDGE = 4096;
/** Keep filename stems safely below Android's 200-byte DISPLAY_NAME ceiling including extension. */
const MAX_STEM_UTF8_BYTES = 140;

export type ImageSaveErrorCode = "permission" | "unavailable" | "too_large" | "io";

export class ImageSaveError extends Error {
  readonly code: ImageSaveErrorCode;
  readonly detail?: string;

  constructor(code: ImageSaveErrorCode, detail?: string) {
    super(detail || code);
    this.name = "ImageSaveError";
    this.code = code;
    this.detail = detail;
  }
}

export interface ImageFormatInfo {
  readonly mime: string;
  readonly extension: string;
  readonly filterExtensions: readonly string[];
  /** Whether Android's save_image_to_gallery accepts these raw bytes directly without transcoding. */
  readonly androidGalleryNative: boolean;
}

export interface ResourceImageEntry {
  readonly path: string;
  readonly blob: Blob;
  readonly mediaType?: string;
}

export interface SaveOriginalImageResult {
  readonly status: "saved" | "cancelled";
  readonly target?: "gallery" | "file" | "download";
  readonly fileName?: string;
  readonly convertedToPng?: boolean;
}

export interface SaveOriginalImageAdapters {
  fetchBlob?: (src: string) => Promise<Blob>;
  saveToGallery?: (blob: Blob, fileName: string, mime: string) => Promise<void>;
  saveToFile?: (
    blob: Blob,
    fileName: string,
    surface: ShareSurface,
    labels: { title: string; filter: string; extensions: string[] },
  ) => Promise<boolean>;
  rasterizeToPng?: (blob: Blob, fallbackWidth: number, fallbackHeight: number) => Promise<Blob>;
}

import { isLocalBookResourceUrl } from "../platform/selisProtocol";

export interface SaveOriginalImageOptions {
  surface: ShareSurface;
  bookTitle?: string;
  /** 0-based index when viewing a multi-image gallery; used as a fallback discriminator if the resource has no file name. */
  galleryIndex?: number;
  lookupResource?: (src: string) => ResourceImageEntry | undefined | Promise<ResourceImageEntry | undefined>;
  labels: {
    dialogTitle: string;
    filterName: string;
  };
  date?: Date;
  adapters?: SaveOriginalImageAdapters;
}

const PNG_FORMAT: ImageFormatInfo = {
  mime: "image/png",
  extension: "png",
  filterExtensions: ["png"],
  androidGalleryNative: true,
};

const JPEG_FORMAT: ImageFormatInfo = {
  mime: "image/jpeg",
  extension: "jpg",
  filterExtensions: ["jpg", "jpeg"],
  androidGalleryNative: true,
};

const WEBP_FORMAT: ImageFormatInfo = {
  mime: "image/webp",
  extension: "webp",
  filterExtensions: ["webp"],
  androidGalleryNative: true,
};

const GIF_FORMAT: ImageFormatInfo = {
  mime: "image/gif",
  extension: "gif",
  filterExtensions: ["gif"],
  androidGalleryNative: true,
};

const AVIF_FORMAT: ImageFormatInfo = {
  mime: "image/avif",
  extension: "avif",
  filterExtensions: ["avif"],
  androidGalleryNative: false,
};

const BMP_FORMAT: ImageFormatInfo = {
  mime: "image/bmp",
  extension: "bmp",
  filterExtensions: ["bmp"],
  androidGalleryNative: false,
};

const SVG_FORMAT: ImageFormatInfo = {
  mime: "image/svg+xml",
  extension: "svg",
  filterExtensions: ["svg"],
  androidGalleryNative: false,
};

const FORMAT_BY_MIME: Record<string, ImageFormatInfo> = {
  "image/png": PNG_FORMAT,
  "image/jpeg": JPEG_FORMAT,
  "image/jpg": JPEG_FORMAT,
  "image/pjpeg": JPEG_FORMAT,
  "image/webp": WEBP_FORMAT,
  "image/gif": GIF_FORMAT,
  "image/avif": AVIF_FORMAT,
  "image/bmp": BMP_FORMAT,
  "image/x-ms-bmp": BMP_FORMAT,
  "image/svg+xml": SVG_FORMAT,
};

const FORMAT_BY_EXT: Record<string, ImageFormatInfo> = {
  png: PNG_FORMAT,
  jpg: JPEG_FORMAT,
  jpeg: JPEG_FORMAT,
  jpe: JPEG_FORMAT,
  jfif: JPEG_FORMAT,
  webp: WEBP_FORMAT,
  gif: GIF_FORMAT,
  avif: AVIF_FORMAT,
  bmp: BMP_FORMAT,
  svg: SVG_FORMAT,
};

const KNOWN_EXTENSIONS = [".jpeg", ".jfif", ".jpe", ".jpg", ".png", ".webp", ".gif", ".avif", ".bmp", ".svg"];

function asciiAt(bytes: Uint8Array, offset: number, expected: string): boolean {
  if (offset < 0 || offset + expected.length > bytes.length) return false;
  for (let i = 0; i < expected.length; i++) {
    if (bytes[offset + i] !== expected.charCodeAt(i)) return false;
  }
  return true;
}

function isAvifHeader(bytes: Uint8Array): boolean {
  if (bytes.length < 12 || !asciiAt(bytes, 4, "ftyp")) return false;
  if (asciiAt(bytes, 8, "avif") || asciiAt(bytes, 8, "avis")) return true;
  const view = new DataView(bytes.buffer, bytes.byteOffset, bytes.byteLength);
  const declared = view.getUint32(0);
  const limit = Math.min(bytes.length, declared >= 16 ? Math.min(declared, 64) : 64);
  for (let offset = 16; offset + 4 <= limit; offset += 4) {
    if (asciiAt(bytes, offset, "avif") || asciiAt(bytes, offset, "avis")) return true;
  }
  return false;
}

function isSvgHeader(bytes: Uint8Array): boolean {
  if (bytes.length < 4) return false;
  let start = 0;
  if (bytes.length >= 3 && bytes[0] === 0xef && bytes[1] === 0xbb && bytes[2] === 0xbf) start = 3;
  const sample = new TextDecoder("utf-8", { fatal: false }).decode(bytes.subarray(start, Math.min(bytes.length, start + 1024)));
  const trimmed = sample.trimStart();
  if (!trimmed.startsWith("<")) return false;
  return /<svg(?:\s|>|\/|$)/i.test(trimmed);
}

/**
 * Detect actual image format from file magic bytes first, falling back to
 * declared MIME type and path extension only when magic bytes are inconclusive.
 */
export function detectImageFormat(
  bytes: Uint8Array,
  hints: { mime?: string; path?: string } = {},
): ImageFormatInfo | null {
  if (
    bytes.length >= 8 &&
    bytes[0] === 0x89 &&
    bytes[1] === 0x50 &&
    bytes[2] === 0x4e &&
    bytes[3] === 0x47 &&
    bytes[4] === 0x0d &&
    bytes[5] === 0x0a &&
    bytes[6] === 0x1a &&
    bytes[7] === 0x0a
  ) {
    return PNG_FORMAT;
  }
  if (bytes.length >= 3 && bytes[0] === 0xff && bytes[1] === 0xd8 && bytes[2] === 0xff) {
    return JPEG_FORMAT;
  }
  if (bytes.length >= 6 && (asciiAt(bytes, 0, "GIF87a") || asciiAt(bytes, 0, "GIF89a"))) {
    return GIF_FORMAT;
  }
  if (bytes.length >= 12 && asciiAt(bytes, 0, "RIFF") && asciiAt(bytes, 8, "WEBP")) {
    return WEBP_FORMAT;
  }
  if (isAvifHeader(bytes)) {
    return AVIF_FORMAT;
  }
  if (bytes.length >= 14 && bytes[0] === 0x42 && bytes[1] === 0x4d) {
    return BMP_FORMAT;
  }
  if (isSvgHeader(bytes)) {
    return SVG_FORMAT;
  }

  const normalizedMime = hints.mime?.split(";", 1)[0]?.trim().toLowerCase() ?? "";
  if (normalizedMime && FORMAT_BY_MIME[normalizedMime]) {
    return FORMAT_BY_MIME[normalizedMime];
  }

  const path = hints.path?.split(/[?#]/, 1)[0] ?? "";
  const dot = path.lastIndexOf(".");
  if (dot >= 0 && dot < path.length - 1) {
    const ext = path.slice(dot + 1).toLowerCase();
    if (FORMAT_BY_EXT[ext]) return FORMAT_BY_EXT[ext];
  }

  return null;
}

function sanitizeSegment(raw: string): string {
  const cleaned = raw
    .replace(/[\\/:*?"<>|\u0000-\u001f]+/g, " ")
    .replace(/\s+/g, " ")
    .trim()
    .replace(/^\.+|\.+$/g, "")
    .trim();
  if (!cleaned || cleaned === "." || cleaned === "..") return "";
  return cleaned;
}

function stripKnownExtension(segment: string): string {
  const lower = segment.toLowerCase();
  for (const ext of KNOWN_EXTENSIONS) {
    if (lower.endsWith(ext)) return segment.slice(0, segment.length - ext.length);
  }
  return segment;
}

function truncateUtf8(value: string, maxBytes: number): string {
  const encoder = new TextEncoder();
  if (encoder.encode(value).byteLength <= maxBytes) return value;
  let used = 0;
  let out = "";
  for (const ch of value) {
    const len = encoder.encode(ch).byteLength;
    if (used + len > maxBytes) break;
    out += ch;
    used += len;
  }
  return out.trim().replace(/^\.+|\.+$/g, "").trim();
}

function dateStamp(date: Date): string {
  return `${date.getFullYear()}${String(date.getMonth() + 1).padStart(2, "0")}${String(date.getDate()).padStart(2, "0")}`;
}

/** Build a filesystem- and Android MediaStore-safe file name preserving original book/resource context. */
export function buildOriginalImageFileName(options: {
  resourcePath?: string;
  bookTitle?: string;
  galleryIndex?: number;
  extension: string;
  date?: Date;
}): string {
  const ext = options.extension.replace(/^\.+/, "").toLowerCase() || "png";
  const stamp = dateStamp(options.date ?? new Date());
  const rawBook = sanitizeSegment(options.bookTitle ?? "");
  const bookStem = truncateUtf8(rawBook, 72);

  let resourceStem = "";
  if (options.resourcePath) {
    const cleanPath = options.resourcePath.split(/[?#]/, 1)[0] ?? "";
    const lastPart = cleanPath.split(/[\\/]/).filter(Boolean).pop() ?? "";
    if (lastPart) {
      resourceStem = sanitizeSegment(stripKnownExtension(lastPart));
    }
  }

  let stem: string;
  if (resourceStem) {
    if (bookStem && !resourceStem.toLowerCase().startsWith(bookStem.toLowerCase())) {
      stem = `${bookStem}-${resourceStem}`;
    } else {
      stem = resourceStem;
    }
  } else {
    const indexSuffix =
      typeof options.galleryIndex === "number" && Number.isInteger(options.galleryIndex) && options.galleryIndex >= 0
        ? `-${options.galleryIndex + 1}`
        : "";
    stem = bookStem ? `SeLis-${bookStem}${indexSuffix}-${stamp}` : `SeLis${indexSuffix}-${stamp}`;
  }

  const bounded = truncateUtf8(stem, MAX_STEM_UTF8_BYTES);
  const finalStem = bounded && bounded !== "." && bounded !== ".." ? bounded : `SeLis-${stamp}`;
  return `${finalStem}.${ext}`;
}

/** Decode an inline data: URL without network access. */
export function decodeDataImageUrl(src: string): { bytes: Uint8Array; mime?: string } | null {
  if (!/^data:/i.test(src)) return null;
  const comma = src.indexOf(",");
  if (comma < 0) return null;
  const meta = src.slice(5, comma);
  const payload = src.slice(comma + 1);
  const parts = meta.split(";").map((part) => part.trim()).filter(Boolean);
  const isBase64 = parts.some((part) => part.toLowerCase() === "base64");
  const mime = parts[0] && parts[0].includes("/") ? parts[0].toLowerCase() : undefined;

  if (isBase64) {
    const clean = payload.replace(/\s+/g, "");
    const binary = atob(clean);
    const bytes = new Uint8Array(binary.length);
    for (let i = 0; i < binary.length; i++) bytes[i] = binary.charCodeAt(i);
    return { bytes, mime };
  }

  const decoded = decodeURIComponent(payload);
  return { bytes: new TextEncoder().encode(decoded), mime };
}

export function classifyImageSaveError(error: unknown): ImageSaveError {
  if (error instanceof ImageSaveError) return error;
  const raw = (error instanceof Error ? error.message : String(error ?? "")).trim();
  const normalized = raw.toLowerCase();
  if (normalized === "permission") return new ImageSaveError("permission", raw);
  if (normalized === "unavailable") return new ImageSaveError("unavailable", raw);
  return new ImageSaveError("io", raw || "io");
}

async function defaultFetchBlob(src: string): Promise<Blob> {
  const response = await fetch(src);
  if (!response.ok) throw new ImageSaveError("io", `HTTP ${response.status}`);
  return response.blob();
}

async function defaultRasterizeToPng(blob: Blob, fallbackWidth: number, fallbackHeight: number): Promise<Blob> {
  if (typeof document === "undefined" || typeof Image === "undefined" || typeof URL === "undefined") {
    throw new ImageSaveError("io", "canvas unavailable");
  }
  const objectUrl = URL.createObjectURL(blob);
  try {
    const loaded = await new Promise<HTMLImageElement>((resolve, reject) => {
      const img = new Image();
      img.onload = () => resolve(img);
      img.onerror = () => reject(new ImageSaveError("io", "image decode failed"));
      img.src = objectUrl;
    });
    const rawW = loaded.naturalWidth > 0 ? loaded.naturalWidth : fallbackWidth;
    const rawH = loaded.naturalHeight > 0 ? loaded.naturalHeight : fallbackHeight;
    if (!(rawW > 0 && rawH > 0)) throw new ImageSaveError("io", "invalid image dimensions");

    const scale = Math.min(1, MAX_RASTER_EDGE / Math.max(rawW, rawH));
    const width = Math.max(1, Math.round(rawW * scale));
    const height = Math.max(1, Math.round(rawH * scale));

    const canvas = document.createElement("canvas");
    canvas.width = width;
    canvas.height = height;
    const ctx = canvas.getContext("2d");
    if (!ctx) throw new ImageSaveError("io", "canvas context unavailable");
    ctx.drawImage(loaded, 0, 0, width, height);

    const png = await new Promise<Blob | null>((resolve) => canvas.toBlob(resolve, "image/png"));
    if (!png || png.size === 0) throw new ImageSaveError("io", "png encode failed");
    return png;
  } finally {
    URL.revokeObjectURL(objectUrl);
  }
}

async function readOriginalImagePayload(
  src: string,
  lookupResource?: (src: string) => ResourceImageEntry | undefined | Promise<ResourceImageEntry | undefined>,
  fetchBlob: (src: string) => Promise<Blob> = defaultFetchBlob,
): Promise<{ bytes: Uint8Array; path?: string; hintMime?: string }> {
  const resource = await lookupResource?.(src);
  if (resource) {
    const bytes = new Uint8Array(await resource.blob.arrayBuffer());
    return {
      bytes,
      path: resource.path,
      hintMime: resource.mediaType || resource.blob.type || undefined,
    };
  }

  const trimmed = src.trim();
  if (/^data:/i.test(trimmed)) {
    const decoded = decodeDataImageUrl(trimmed);
    if (!decoded) throw new ImageSaveError("io", "invalid data url");
    return { bytes: decoded.bytes, hintMime: decoded.mime };
  }

  // Only local blob: or selis:// archive URLs (book resources or authorized remote image blobs) may be read.
  if (!isLocalBookResourceUrl(trimmed)) {
    throw new ImageSaveError("io", "unsupported image source");
  }

  const blob = await fetchBlob(trimmed);
  const bytes = new Uint8Array(await blob.arrayBuffer());
  return { bytes, hintMime: blob.type || undefined };
}

/**
 * Save the unmodified original image bytes from ImageViewer to the platform destination:
 * - Android: Photos gallery (Pictures/SeLis) via save_image_to_gallery; PNG/JPEG/WebP/GIF go through
 *   losslessly without re-encoding, while non-gallery formats (e.g. SVG/AVIF/BMP) rasterize to PNG.
 * - Desktop: OS save dialog with original format filter and lossless original bytes.
 * - Browser: direct file download with original bytes.
 */
export async function saveOriginalImage(
  image: ImageViewRequest,
  options: SaveOriginalImageOptions,
): Promise<SaveOriginalImageResult> {
  const adapters = options.adapters ?? {};
  const fetchBlob = adapters.fetchBlob ?? defaultFetchBlob;
  const saveToGallery = adapters.saveToGallery ?? saveShareImageToGallery;
  const saveToFile = adapters.saveToFile ?? saveShareImage;
  const rasterizeToPng = adapters.rasterizeToPng ?? defaultRasterizeToPng;

  try {
    const payload = await readOriginalImagePayload(image.src, options.lookupResource, fetchBlob);
    if (payload.bytes.byteLength === 0) {
      throw new ImageSaveError("io", "empty image");
    }

    const detected = detectImageFormat(payload.bytes, { mime: payload.hintMime, path: payload.path });
    const rawMime = detected?.mime ?? payload.hintMime ?? "application/octet-stream";
    let exportBlob: Blob = new Blob([payload.bytes as BlobPart], { type: rawMime });
    let format = detected;
    let convertedToPng = false;

    if (options.surface === "android") {
      if (!format || !format.androidGalleryNative) {
        exportBlob = await rasterizeToPng(exportBlob, image.naturalWidth, image.naturalHeight);
        format = PNG_FORMAT;
        convertedToPng = true;
      }
      if (exportBlob.size === 0) {
        throw new ImageSaveError("io", "empty image");
      }
      if (exportBlob.size > MAX_ANDROID_GALLERY_IMAGE_BYTES) {
        throw new ImageSaveError("too_large");
      }
      const fileName = buildOriginalImageFileName({
        resourcePath: payload.path,
        bookTitle: options.bookTitle,
        galleryIndex: options.galleryIndex,
        extension: format.extension,
        date: options.date,
      });
      await saveToGallery(exportBlob, fileName, format.mime);
      return { status: "saved", target: "gallery", fileName, convertedToPng };
    }

    if (!format) {
      exportBlob = await rasterizeToPng(exportBlob, image.naturalWidth, image.naturalHeight);
      format = PNG_FORMAT;
      convertedToPng = true;
    }

    const fileName = buildOriginalImageFileName({
      resourcePath: payload.path,
      bookTitle: options.bookTitle,
      galleryIndex: options.galleryIndex,
      extension: format.extension,
      date: options.date,
    });

    const saved = await saveToFile(exportBlob, fileName, options.surface, {
      title: options.labels.dialogTitle,
      filter: options.labels.filterName,
      extensions: [...format.filterExtensions],
    });
    if (!saved) return { status: "cancelled" };
    return {
      status: "saved",
      target: options.surface === "browser" ? "download" : "file",
      fileName,
      convertedToPng,
    };
  } catch (error) {
    throw classifyImageSaveError(error);
  }
}
