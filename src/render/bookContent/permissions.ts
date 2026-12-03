/** Live permissions belong to one opened book, never to saved preferences. */
export interface BookContentPermissions {
  readonly networkEnabled: boolean;
  readonly javascriptEnabled: boolean;
  readonly signal: AbortSignal;
}

/**
 * A grant covers every chapter of the opened book. The reader renders several
 * chapters at once (spread pair, standby layer, preload, seam), and they all
 * belong to the same book; scoping the grant to one chapter path silently
 * stripped the images of every neighbour. The signal is aborted when the book
 * changes or a switch is toggled, so a stale grant cannot leak into the next
 * book.
 */
export function liveBookContentPermissions(permissions: BookContentPermissions | undefined) {
  return permissions && !permissions.signal.aborted ? permissions : undefined;
}

export const BOOK_CHAPTER_CSP = [
  "default-src 'none'", "style-src 'unsafe-inline' blob:", "img-src blob: data:",
  "font-src blob: data:", "media-src blob:", "script-src 'none'", "connect-src 'none'",
  "object-src 'none'", "frame-src 'none'", "base-uri 'none'", "form-action 'none'",
].join("; ");

/**
 * Build the chapter iframe CSP. When a native Tauri `selis://` archive session
 * is active, allow ONLY that exact session's `<origin>/archive/<sessionId>/`
 * prefix for `img-src`, `font-src`, and `media-src`, preventing untrusted book
 * content from accessing `/thumbnail/` or any other open tab's archive session.
 */
export function buildBookChapterCsp(protocolScopePrefix?: string): string {
  const scope = protocolScopePrefix?.trim();
  if (!scope || !/^(?:selis:\/\/localhost\/archive\/|https?:\/\/selis\.localhost\/archive\/)[^\s;,'"]+$/i.test(scope)) {
    return BOOK_CHAPTER_CSP;
  }
  return [
    "default-src 'none'",
    "style-src 'unsafe-inline' blob:",
    `img-src blob: data: ${scope}`,
    `font-src blob: data: ${scope}`,
    `media-src blob: ${scope}`,
    "script-src 'none'",
    "connect-src 'none'",
    "object-src 'none'",
    "frame-src 'none'",
    "base-uri 'none'",
    "form-action 'none'",
  ].join("; ");
}

export function remoteImageAddress(raw: string): string | undefined {
  if (raw.length > 4096 || !/^(?:https:)?\/\//i.test(raw)) return;
  try {
    const url = new URL(raw.startsWith("//") ? `https:${raw}` : raw);
    if (url.protocol !== "https:" || url.port || url.username || url.password) return;
    url.hash = "";
    return url.href;
  } catch { return; }
}

export function externalResource(raw: string): boolean {
  return /^(?:[\w+.-]+:|\/\/)/.test(raw.replace(/[\t\n\r]/g, "").trim());
}
