import type { BookContentPermissions } from "../../render/bookContent/permissions";
import { normalizeIllustrationLayout, type ReaderSettings } from "../../render/settings";
import { sameLayoutSettings, sameRenderingSettings } from "../../render/readerTheme";

export interface ReaderCustomFontAsset {
  readonly family: string;
  readonly url: string;
}

/**
 * Unified 4-tier classification for reader settings changes (P0-05).
 *
 * Single source of truth shared by `ChapterPaginator`, `ReaderView`,
 * `ContinuousReaderView`, and `PagedLayoutTransactionCoordinator`:
 * - `"none"`: chrome/runtime-only changes (preload, turn animation, footnote font, etc.).
 * - `"theme-only"`: palette/contrast-only swap; zero reflow or document reload.
 * - `"style-reflow"`: typography, font, spacing, margin, column, direction, or custom CSS
 *   changes applied in-place on the mounted chapter document via stylesheet / CSS-variable
 *   sync + `measure()` / `recompute()` (ZERO `paginator.load()` / `Blob` rebuild).
 * - `"document-reload"`: structural sanitization changes (`readingMode`,
 *   `bookContentPermissions`) that require rebuilding the chapter HTML.
 */
export type SettingsUpdateAction =
  | "none"
  | "theme-only"
  | "style-reflow"
  | "document-reload";

export interface SettingsUpdatePlan {
  readonly action: SettingsUpdateAction;
  readonly themeChanged: boolean;
  readonly fontAssetsChanged: boolean;
  readonly customCssChanged: boolean;
  readonly affectsLayout: boolean;
}

export function sameUserFonts(
  a?: readonly ReaderCustomFontAsset[],
  b?: readonly ReaderCustomFontAsset[],
): boolean {
  if (a === b) return true;
  if (!a || !b) return (a?.length ?? 0) === 0 && (b?.length ?? 0) === 0;
  if (a.length !== b.length) return false;
  for (let i = 0; i < a.length; i++) {
    if (a[i].family !== b[i].family || a[i].url !== b[i].url) return false;
  }
  return true;
}

function sameFontSettings(
  previous: ReaderSettings,
  current: ReaderSettings,
  previousUserFonts?: readonly ReaderCustomFontAsset[],
  currentUserFonts?: readonly ReaderCustomFontAsset[],
): boolean {
  const prevFonts = previousUserFonts ?? previous.customFonts;
  const currFonts = currentUserFonts ?? current.customFonts;
  return (
    previous.fontFamily === current.fontFamily &&
    previous.customFontName === current.customFontName &&
    previous.fontSource === current.fontSource &&
    previous.customFontId === current.customFontId &&
    (previous.forceFontOverride === true) === (current.forceFontOverride === true) &&
    (previous.splitHeadingFont === true) === (current.splitHeadingFont === true) &&
    previous.headingFontName === current.headingFontName &&
    previous.headingFontSource === current.headingFontSource &&
    previous.headingFontId === current.headingFontId &&
    sameUserFonts(prevFonts, currFonts)
  );
}

function sameBookContentPermissions(
  a?: BookContentPermissions,
  b?: BookContentPermissions,
): boolean {
  if (a === b) return true;
  if (!a || !b) return false;
  return (
    (a.networkEnabled === true) === (b.networkEnabled === true) &&
    (a.javascriptEnabled === true) === (b.javascriptEnabled === true) &&
    a.signal === b.signal &&
    Boolean(a.signal?.aborted) === Boolean(b.signal?.aborted)
  );
}

const signalIdentityIds = new WeakMap<AbortSignal, number>();
let nextSignalIdentityId = 1;

function bookContentPermissionsIdentity(
  permissions?: BookContentPermissions,
): [boolean, boolean, string | null] | null {
  if (!permissions) return null;
  const signal = permissions.signal;
  let signalKey: string | null = null;
  if (signal) {
    let id = signalIdentityIds.get(signal);
    if (id === undefined) {
      id = nextSignalIdentityId++;
      signalIdentityIds.set(signal, id);
    }
    signalKey = `${id}:${Boolean(signal.aborted)}`;
  }
  return [
    permissions.networkEnabled === true,
    permissions.javascriptEnabled === true,
    signalKey,
  ];
}

/**
 * Returns true ONLY when the settings delta alters HTML sanitization structure
 * or view-mode document markup and therefore requires a full `paginator.load()`.
 */
export function requiresDocumentReload(
  previous: ReaderSettings,
  current: ReaderSettings,
): boolean {
  return (
    previous.readingMode !== current.readingMode ||
    !sameBookContentPermissions(
      previous.bookContentPermissions,
      current.bookContentPermissions,
    )
  );
}

/**
 * Classifies a settings (and optional external `userFonts`) transition into
 * the cheapest sound update strategy.
 */
export function classifySettingsUpdate(
  previous: ReaderSettings,
  current: ReaderSettings,
  previousUserFonts?: readonly ReaderCustomFontAsset[],
  currentUserFonts?: readonly ReaderCustomFontAsset[],
): SettingsUpdatePlan {
  const themeChanged = previous.theme !== current.theme;
  const fontsMatch = sameUserFonts(
    previousUserFonts ?? previous.customFonts,
    currentUserFonts ?? current.customFonts,
  );
  const customCssChanged = (previous.customCss ?? "") !== (current.customCss ?? "");
  const fontAssetsChanged = !sameFontSettings(previous, current, previousUserFonts, currentUserFonts);
  const permissionsMatch = sameBookContentPermissions(
    previous.bookContentPermissions,
    current.bookContentPermissions,
  );

  // Align strictly with `sameRenderingSettings` / `sameLayoutSettings` on all
  // non-font fields while using structural comparison for `userFonts`,
  // `bookContentPermissions`, and empty `customCss`.
  let normalizedPrev = previous;
  if (fontsMatch && previous.customFonts !== current.customFonts) {
    normalizedPrev = { ...normalizedPrev, customFonts: current.customFonts };
  }
  if (permissionsMatch && previous.bookContentPermissions !== current.bookContentPermissions) {
    normalizedPrev = { ...normalizedPrev, bookContentPermissions: current.bookContentPermissions };
  }
  if (!customCssChanged && previous.customCss !== current.customCss) {
    normalizedPrev = { ...normalizedPrev, customCss: current.customCss };
  }

  if (sameRenderingSettings(normalizedPrev, current) && fontsMatch) {
    return {
      action: "none",
      themeChanged: false,
      fontAssetsChanged: false,
      customCssChanged: false,
      affectsLayout: false,
    };
  }

  if (sameLayoutSettings(normalizedPrev, current) && fontsMatch) {
    return {
      action: "theme-only",
      themeChanged,
      fontAssetsChanged: false,
      customCssChanged: false,
      affectsLayout: false,
    };
  }

  const action: SettingsUpdateAction = requiresDocumentReload(previous, current)
    ? "document-reload"
    : "style-reflow";

  return {
    action,
    themeChanged,
    fontAssetsChanged,
    customCssChanged,
    affectsLayout: true,
  };
}

/**
 * Builds a deterministic layout identity key containing ONLY geometry/document
 * fields that can change pagination, leaf counts, or image spreads.
 * Excludes `theme`, `turnAnimation`, `preloadNextChapter`, `seamlessChapterTurn`,
 * and footnote-only fields so chrome/theme toggles never invalidate layout caches.
 */
export function buildLayoutIdentityKey(
  width: number,
  height: number,
  settings: ReaderSettings,
  userFonts?: readonly ReaderCustomFontAsset[],
): string {
  const margins = settings.pageMarginsPx;
  const fonts = userFonts ?? settings.customFonts ?? [];
  return JSON.stringify([
    width,
    height,
    settings.readingMode,
    bookContentPermissionsIdentity(settings.bookContentPermissions),
    settings.fontSizePx,
    settings.fontFamily,
    settings.customFontName ?? null,
    settings.fontSource ?? null,
    settings.customFontId ?? null,
    settings.forceFontOverride === true,
    settings.splitHeadingFont === true,
    settings.headingFontName ?? null,
    settings.headingFontSource ?? null,
    settings.headingFontId ?? null,
    fonts.map((font) => [font.family, font.url]),
    settings.customCss ?? "",
    settings.gapPx,
    settings.columnsPerView,
    settings.spreadGapMode ?? "auto",
    margins?.top ?? null,
    margins?.right ?? null,
    margins?.bottom ?? null,
    margins?.left ?? null,
    settings.lineHeight ?? null,
    settings.fontWeight ?? null,
    settings.letterSpacingPx ?? null,
    settings.wordSpacingPx ?? null,
    settings.forceHorizontal === true,
    settings.txtIndent === true,
    settings.pageDirection ?? "book",
    normalizeIllustrationLayout(settings.illustrationLayout),
  ]);
}
