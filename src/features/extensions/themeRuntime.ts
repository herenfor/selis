/**
 * Live CSS theme injector for enabled Extension Pack themes.
 *
 * Mounts a single `<style id="selis-ext-theme-style">` element on `document.head`
 * and manages all `blob:` object URLs created for packaged relative assets so
 * switching themes or enabling Safe Mode cleans up cleanly with zero leaks.
 *
 * Key compatibility guarantees:
 * 1. Prepends a `colorScheme`-aware base token layer on `:root, :root[data-theme],
 *    .app, .app[data-theme]` so dark community themes activated on a light built-in
 *    app (and vice versa) never leak contrasting `--panel-surface` / `--shelf-card-bg`
 *    surfaces.
 * 2. Expands bare `:root` selectors inside community CSS to also target `.app` and
 *    `.app[data-theme]`, ensuring community themes cleanly override SeLis's built-in
 *    `[data-theme="sepia" | "gray" | "dark"]` variables regardless of which built-in
 *    theme the user previously selected.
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

/**
 * Expands standalone `:root` selectors in community theme CSS to
 * `:root, :root[data-theme], .app, .app[data-theme]` while preserving
 * comments, quoted strings, and attribute/pseudo-qualified `:root[...]` selectors.
 */
export function rewriteExtensionThemeRootSelectors(css: string): string {
  // Tokenize comments and strings so we never rewrite `:root` inside them.
  const tokenRe = /\/\*[\s\S]*?\*\/|"(?:\\.|[^"\\])*"|'(?:\\.|[^'\\])*'|:root(?=\s*[,{])/g;
  return css.replace(tokenRe, (match) => {
    if (match === ":root") {
      return ":root, :root[data-theme], .app, .app[data-theme]";
    }
    return match;
  });
}

function buildSchemeBaseLayer(colorScheme: "light" | "dark"): string {
  const isDark = colorScheme === "dark";
  return [
    "/* SeLis Extension Pack v1 — colorScheme baseline & reactive surface derivations */",
    ":root, :root[data-theme], .app, .app[data-theme] {",
    `  color-scheme: ${isDark ? "dark" : "light"};`,
    isDark
      ? [
          "  --bg: #1e1e1e;",
          "  --fg: #d4d4d4;",
          "  --panel-bg: #262626;",
          "  --panel-border: #3a3a3a;",
          "  --panel-card: #2e2e2e;",
          "  --accent: #6ea8dc;",
          "  --accent-foreground: #1e1e1e;",
          "  --error: #ff8a80;",
          "  --muted: #999999;",
          "  --btn-tint: rgba(110, 168, 220, 0.14);",
          "  --btn-tint-hover: rgba(110, 168, 220, 0.28);",
          "  --shelf-card-shadow: 0 1px 4px rgba(0, 0, 0, 0.35);",
          "  --shelf-card-hover-shadow: 0 10px 24px -2px rgba(0, 0, 0, 0.55), 0 3px 8px -1px rgba(0, 0, 0, 0.3);",
          "  --shelf-badge-bg: rgba(0, 0, 0, 0.75);",
          "  --ui-control-selected: color-mix(in srgb, var(--panel-bg) 90%, #fff 10%);",
        ].join("\n")
      : [
          "  --bg: #ffffff;",
          "  --fg: #1a1a1a;",
          "  --panel-bg: #f5f5f5;",
          "  --panel-border: #e0e0e0;",
          "  --panel-card: #ffffff;",
          "  --accent: #2b5b9e;",
          "  --accent-foreground: #ffffff;",
          "  --error: #b3261e;",
          "  --muted: #777777;",
          "  --btn-tint: rgba(43, 91, 158, 0.12);",
          "  --btn-tint-hover: rgba(43, 91, 158, 0.26);",
          "  --shelf-card-shadow: 0 1px 4px rgba(0, 0, 0, 0.05), 0 1px 2px rgba(0, 0, 0, 0.03);",
          "  --shelf-card-hover-shadow: 0 10px 22px -2px rgba(0, 0, 0, 0.12), 0 3px 6px -1px rgba(0, 0, 0, 0.05);",
          "  --shelf-badge-bg: rgba(0, 0, 0, 0.65);",
          "  --ui-control-selected: var(--panel-bg);",
        ].join("\n"),
    "  /* Reactive secondary tokens automatically harmonize with author's core variables */",
    "  --panel-surface: color-mix(in srgb, var(--bg) 52%, var(--panel-bg));",
    "  --btn-hover: color-mix(in srgb, var(--fg) 10%, var(--panel-bg));",
    "  --menu-surface: color-mix(in srgb, var(--accent) 10%, var(--panel-bg));",
    "  --menu-surface-hover: color-mix(in srgb, var(--accent) 18%, var(--panel-bg));",
    "  --menu-surface-border: color-mix(in srgb, var(--accent) 26%, var(--panel-border));",
    "  --scroll-thumb: color-mix(in srgb, var(--fg) 26%, transparent);",
    "  --scroll-thumb-hover: color-mix(in srgb, var(--fg) 46%, transparent);",
    "  --shelf-card-bg: var(--panel-card);",
    "  --shelf-card-border: var(--panel-border);",
    "  --shelf-input-bg: color-mix(in srgb, var(--fg) 6%, transparent);",
    "  --ui-control-bg: color-mix(in srgb, var(--fg) 7%, transparent);",
    "  --ui-control-hover: color-mix(in srgb, var(--fg) 12%, transparent);",
    "  --ui-field-bg: color-mix(in srgb, var(--fg) 5%, transparent);",
    "  --ui-card-bg: color-mix(in srgb, var(--fg) 4%, transparent);",
    "  --ui-segment-bg: color-mix(in srgb, var(--fg) 9%, transparent);",
    "  --ui-border-subtle: color-mix(in srgb, var(--panel-border) 42%, transparent);",
    "  --ui-border-control: color-mix(in srgb, var(--panel-border) 68%, transparent);",
    "  --sheet-handle-bg: color-mix(in srgb, var(--fg) 24%, transparent);",
    "}",
  ].join("\n");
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
  const rewrittenAssets = rewriteCssRelativeUrls(rawCss, theme.contribution.entry, resolveAssetUrl);
  const scopedCss = rewriteExtensionThemeRootSelectors(rewrittenAssets);
  const finalCss = `${buildSchemeBaseLayer(theme.contribution.colorScheme)}\n\n${scopedCss}`;

  let styleEl = doc.getElementById(EXTENSION_THEME_STYLE_ID) as HTMLStyleElement | null;
  if (!styleEl) {
    styleEl = doc.createElement("style");
    styleEl.id = EXTENSION_THEME_STYLE_ID;
    doc.head.appendChild(styleEl);
  }
  styleEl.textContent = finalCss;
  doc.documentElement.dataset.extTheme = theme.key;
  doc.documentElement.dataset.extThemeScheme = theme.contribution.colorScheme;
}
