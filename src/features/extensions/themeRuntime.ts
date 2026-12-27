/**
 * Live CSS theme injector for enabled Extension Pack themes.
 *
 * Mounts a single `<style id="selis-ext-theme-style">` element on `document.head`
 * and manages all `blob:` object URLs created for packaged relative assets so
 * switching themes or enabling Safe Mode cleans up cleanly with zero leaks.
 */
import { decodeUtf8, extensionAssetMime, rewriteCssRelativeUrls } from "./manifest";
import type { ResolvedExtensionTheme } from "./types";

export const EXTENSION_THEME_STYLE_ID = "selis-ext-theme-style";

let activeBlobUrls: string[] = [];

function revokeActiveBlobs(): void {
  for (const url of activeBlobUrls) {
    try {
      URL.revokeObjectURL(url);
    } catch {
      /* ignore */
    }
  }
  activeBlobUrls = [];
}

export function clearExtensionThemeCss(doc: Document): void {
  revokeActiveBlobs();
  const existing = doc.getElementById(EXTENSION_THEME_STYLE_ID);
  if (existing) existing.remove();
  delete doc.documentElement.dataset.extTheme;
  delete doc.documentElement.dataset.extThemeScheme;
}

export function applyExtensionThemeCss(
  doc: Document,
  theme: ResolvedExtensionTheme | null,
  safeMode: boolean,
): void {
  if (!theme || safeMode) {
    clearExtensionThemeCss(doc);
    return;
  }

  const entryBytes = theme.pack.files[theme.contribution.entry];
  if (!entryBytes) {
    clearExtensionThemeCss(doc);
    return;
  }

  revokeActiveBlobs();
  const urlCache = new Map<string, string>();
  const resolveAssetUrl = (assetPath: string): string | null => {
    if (urlCache.has(assetPath)) return urlCache.get(assetPath)!;
    const bytes = theme.pack.files[assetPath];
    if (!bytes) return null;
    const copy = new Uint8Array(bytes.byteLength);
    copy.set(bytes);
    const blobUrl = URL.createObjectURL(new Blob([copy], { type: extensionAssetMime(assetPath) }));
    urlCache.set(assetPath, blobUrl);
    activeBlobUrls.push(blobUrl);
    return blobUrl;
  };

  const rawCss = decodeUtf8(entryBytes);
  const rewritten = rewriteCssRelativeUrls(rawCss, theme.contribution.entry, resolveAssetUrl);

  let styleEl = doc.getElementById(EXTENSION_THEME_STYLE_ID) as HTMLStyleElement | null;
  if (!styleEl) {
    styleEl = doc.createElement("style");
    styleEl.id = EXTENSION_THEME_STYLE_ID;
    doc.head.appendChild(styleEl);
  }
  styleEl.textContent = rewritten;
  doc.documentElement.dataset.extTheme = theme.key;
  doc.documentElement.dataset.extThemeScheme = theme.contribution.colorScheme;
}
