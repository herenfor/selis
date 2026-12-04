import { convertFileSrc } from "@tauri-apps/api/core";
import { isProtocolStreamableMediaType } from "../core/mime";

export { isProtocolStreamableMediaType };

const SELIS_PROTOCOL_SCHEME = "selis";
const SELIS_URL_RE = /^(?:selis:\/\/localhost\/|https?:\/\/selis\.localhost\/)/i;

/** Must stay aligned with `src-tauri/src/selis_protocol.rs` & `native_zip_session.rs`. */
export const MAX_SELIS_PROTOCOL_ENTRY_BYTES = 64 * 1024 * 1024;
export const MAX_SELIS_DEFLATED_RANGE_BYTES = 16 * 1024 * 1024;

const SELIS_ALLOWED_EXTENSIONS = new Set([
  "jpg", "jpeg", "jpe", "png", "webp", "gif", "svg", "svgz", "avif", "bmp", "ico",
  "woff2", "woff", "ttf", "otf",
  "mp3", "m4a", "aac", "ogg", "oga", "opus", "wav", "flac",
  "mp4", "m4v", "webm", "ogv", "vtt",
]);

const SELIS_RANGE_MEDIA_EXTENSIONS = new Set([
  "mp3", "m4a", "aac", "ogg", "oga", "opus", "wav", "flac",
  "mp4", "m4v", "webm", "ogv",
]);

function lowercaseExtension(name: string): string {
  const base = name.split("/").pop() ?? name;
  const dot = base.lastIndexOf(".");
  if (dot <= 0 || dot === base.length - 1) return "";
  return base.slice(dot + 1).toLowerCase();
}

/**
 * Checks whether a native ZIP entry can be served reliably over `selis://`
 * without hitting Rust MIME-allowlist 403 or Range/GET 413 limits (P2-02 #01, #03).
 * Ineligible entries seamlessly fall back to the existing chunked IPC + Blob path.
 */
export function isSelisProtocolEligibleEntry(entry: {
  readonly name: string;
  readonly expandedBytes: number;
  readonly stored?: boolean;
}): boolean {
  if (!Number.isSafeInteger(entry.expandedBytes) || entry.expandedBytes <= 0) return false;
  if (entry.expandedBytes > MAX_SELIS_PROTOCOL_ENTRY_BYTES) return false;
  const ext = lowercaseExtension(entry.name);
  if (!ext || !SELIS_ALLOWED_EXTENSIONS.has(ext)) return false;
  if (
    SELIS_RANGE_MEDIA_EXTENSIONS.has(ext) &&
    entry.stored !== true &&
    entry.expandedBytes > MAX_SELIS_DEFLATED_RANGE_BYTES
  ) {
    return false;
  }
  return true;
}

let cachedOrigin: string | null | undefined;

function isTauriRuntime(): boolean {
  if (typeof window === "undefined") return false;
  return "__TAURI_INTERNALS__" in window || "__TAURI__" in window;
}

/**
 * Resolve the platform-specific origin for the registered Tauri `"selis"`
 * custom URI scheme protocol:
 * - Linux WebKitGTK / macOS WKWebView: `"selis://localhost"`
 * - Windows WebView2 / Android WebView (`useHttpsScheme = false`): `"http://selis.localhost"`
 * - Returns `undefined` outside Tauri (browser / Vitest Node).
 */
export function selisProtocolOrigin(): string | undefined {
  if (cachedOrigin !== undefined) return cachedOrigin ?? undefined;
  if (!isTauriRuntime()) {
    cachedOrigin = null;
    return undefined;
  }
  try {
    const raw = convertFileSrc("", SELIS_PROTOCOL_SCHEME);
    const origin = raw.replace(/\/+$/, "");
    if (/^(?:selis:\/\/localhost|https?:\/\/selis\.localhost)$/i.test(origin)) {
      cachedOrigin = origin;
      return origin;
    }
  } catch {
    // Non-Tauri or unsupported runtime: fall back cleanly to blob URLs.
  }
  cachedOrigin = null;
  return undefined;
}

export function resetSelisProtocolOriginCacheForTests(): void {
  cachedOrigin = undefined;
}

/** Per-session CSP prefix (`<origin>/archive/<sessionId>/`) scoping chapter subresources. */
export function selisArchiveScopePrefix(
  sessionId: string,
  origin: string | undefined = selisProtocolOrigin(),
): string | undefined {
  if (!origin || !sessionId) return undefined;
  const cleanOrigin = origin.replace(/\/+$/, "");
  return `${cleanOrigin}/archive/${encodeURIComponent(sessionId)}/`;
}

/**
 * Build a direct O(1) streaming URL for a verified ZIP entry served by Rust
 * `selis_protocol.rs`. Uses the integer `entryIndex` for traversal-free lookup
 * and appends the sanitized basename so media sniffers/DevTools keep the suffix.
 */
export function selisArchiveEntryUrl(
  sessionId: string,
  entryIndex: number,
  entryName: string,
  origin: string | undefined = selisProtocolOrigin(),
): string | undefined {
  if (!origin || !sessionId || !Number.isSafeInteger(entryIndex) || entryIndex < 0) {
    return undefined;
  }
  const cleanOrigin = origin.replace(/\/+$/, "");
  const rawBase = entryName.split("/").pop() ?? "";
  const safeBase = rawBase.replace(/[\0/\\]/g, "").slice(0, 128);
  const suffix = safeBase ? `/${encodeURIComponent(safeBase)}` : "";
  return `${cleanOrigin}/archive/${encodeURIComponent(sessionId)}/i/${entryIndex}${suffix}`;
}

/** Build a streaming URL for a cached shelf thumbnail served by Rust `selis_protocol.rs`. */
export function selisThumbnailUrl(
  contentHash: string,
  revision?: number,
  origin: string | undefined = selisProtocolOrigin(),
): string | undefined {
  if (!origin || !/^[a-f0-9]{64}$/i.test(contentHash)) return undefined;
  const cleanOrigin = origin.replace(/\/+$/, "");
  const query = revision !== undefined ? `?v=${encodeURIComponent(String(revision))}` : "";
  return `${cleanOrigin}/thumbnail/${contentHash.toLowerCase()}${query}`;
}

export function isSelisProtocolUrl(url: string): boolean {
  return SELIS_URL_RE.test(url.trim());
}

export function isLocalBookResourceUrl(url: string): boolean {
  const trimmed = url.trim();
  return /^blob:/i.test(trimmed) || SELIS_URL_RE.test(trimmed);
}
