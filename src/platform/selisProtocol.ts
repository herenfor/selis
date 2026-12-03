import { convertFileSrc } from "@tauri-apps/api/core";
import { isProtocolStreamableMediaType } from "../core/mime";

export { isProtocolStreamableMediaType };

const SELIS_PROTOCOL_SCHEME = "selis";
const SELIS_URL_RE = /^(?:selis:\/\/localhost\/|https?:\/\/selis\.localhost\/)/i;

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
