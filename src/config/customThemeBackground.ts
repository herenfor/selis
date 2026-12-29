/**
 * Custom theme background textures & images (Issue #65).
 * Pure data types and sanitization: no DOM, storage, or UI dependency.
 */

export type ThemeBackgroundKind = "none" | "preset" | "image";
export type ThemeBackgroundFit = "cover" | "contain" | "fill" | "tile";
export type ThemeBackgroundScope = "both" | "shelf" | "reader";
/** Whether reader background media yields to explicit book `body` background colors or overrides them (#80). */
export type ThemeBackgroundPriority = "follow" | "force";
export type ThemeTexturePresetId = "paper" | "linen" | "inkwash" | "dotgrid" | "washi";

export const DEFAULT_SHELF_SURFACE_OPACITY = 0.72;
export const DEFAULT_THEME_BACKGROUND_PRIORITY: ThemeBackgroundPriority = "follow";

export interface CustomThemeBackground {
  readonly kind: ThemeBackgroundKind;
  readonly presetId?: ThemeTexturePresetId;
  readonly imageId?: string;
  readonly fit: ThemeBackgroundFit;
  /** Layer opacity of the texture/image itself: 0.05..1.0. */
  readonly opacity: number;
  /** Readability veil blended toward theme paper/dark tone: 0..0.85. */
  readonly scrimOpacity: number;
  /** Optional blur radius on the background media: 0..24 px. */
  readonly blurPx: number;
  readonly scope: ThemeBackgroundScope;
  /** Optional reader background override priority ("follow" = respect book body bg, "force" = override; defaults to "follow"). */
  readonly priority?: ThemeBackgroundPriority;
  /** Optional Grid mode card info backdrop opacity (0..1, defaults to 0.72). */
  readonly shelfGridOpacity?: number;
  /** Optional List mode table backdrop opacity (0..1, defaults to 0.72). */
  readonly shelfListOpacity?: number;
}

export interface ThemeTexturePresetMeta {
  readonly id: ThemeTexturePresetId;
  readonly nameKey: string;
  readonly defaultFit: ThemeBackgroundFit;
  readonly defaultOpacity: number;
  readonly defaultScrimOpacity: number;
}

export const THEME_TEXTURE_PRESETS: readonly ThemeTexturePresetMeta[] = [
  { id: "paper", nameKey: "aa.customTheme.bg.preset.paper", defaultFit: "tile", defaultOpacity: 0.32, defaultScrimOpacity: 0 },
  { id: "linen", nameKey: "aa.customTheme.bg.preset.linen", defaultFit: "tile", defaultOpacity: 0.28, defaultScrimOpacity: 0 },
  { id: "inkwash", nameKey: "aa.customTheme.bg.preset.inkwash", defaultFit: "cover", defaultOpacity: 0.35, defaultScrimOpacity: 0.08 },
  { id: "dotgrid", nameKey: "aa.customTheme.bg.preset.dotgrid", defaultFit: "tile", defaultOpacity: 0.30, defaultScrimOpacity: 0 },
  { id: "washi", nameKey: "aa.customTheme.bg.preset.washi", defaultFit: "tile", defaultOpacity: 0.34, defaultScrimOpacity: 0 },
];

export const THEME_BACKGROUND_FITS: readonly ThemeBackgroundFit[] = ["cover", "contain", "fill", "tile"];
export const THEME_BACKGROUND_SCOPES: readonly ThemeBackgroundScope[] = ["both", "shelf", "reader"];
export const THEME_BACKGROUND_PRIORITIES: readonly ThemeBackgroundPriority[] = ["follow", "force"];

const VALID_PRESETS = new Set<string>(THEME_TEXTURE_PRESETS.map((p) => p.id));
const VALID_FITS = new Set<string>(THEME_BACKGROUND_FITS);
const VALID_SCOPES = new Set<string>(THEME_BACKGROUND_SCOPES);
const VALID_PRIORITIES = new Set<string>(THEME_BACKGROUND_PRIORITIES);
const VALID_IMAGE_ID = /^[a-z0-9_-]{4,48}$/i;

function clampNumber(value: unknown, min: number, max: number, fallback: number): number {
  if (typeof value !== "number" || !Number.isFinite(value)) return fallback;
  return Math.min(max, Math.max(min, value));
}

export function defaultBackgroundForPreset(
  presetId: ThemeTexturePresetId,
  scope: ThemeBackgroundScope = "both",
): CustomThemeBackground {
  const meta = THEME_TEXTURE_PRESETS.find((p) => p.id === presetId) ?? THEME_TEXTURE_PRESETS[0];
  return {
    kind: "preset",
    presetId: meta.id,
    fit: meta.defaultFit,
    opacity: meta.defaultOpacity,
    scrimOpacity: meta.defaultScrimOpacity,
    blurPx: 0,
    scope,
  };
}

export function defaultBackgroundForImage(
  imageId: string,
  scope: ThemeBackgroundScope = "both",
): CustomThemeBackground {
  return {
    kind: "image",
    imageId,
    fit: "cover",
    opacity: 0.65,
    scrimOpacity: 0.45,
    blurPx: 0,
    scope,
  };
}

/** Validate and clamp a stored background entry; returns undefined when disabled or invalid. */
export function sanitizeCustomThemeBackground(raw: unknown): CustomThemeBackground | undefined {
  if (!raw || typeof raw !== "object") return undefined;
  const entry = raw as Record<string, unknown>;
  const kind = entry.kind;
  if (kind !== "preset" && kind !== "image") return undefined;

  const fit: ThemeBackgroundFit = typeof entry.fit === "string" && VALID_FITS.has(entry.fit)
    ? (entry.fit as ThemeBackgroundFit)
    : (kind === "preset" ? "tile" : "cover");
  const scope: ThemeBackgroundScope = typeof entry.scope === "string" && VALID_SCOPES.has(entry.scope)
    ? (entry.scope as ThemeBackgroundScope)
    : "both";
  const opacity = Math.round(clampNumber(entry.opacity, 0.05, 1, kind === "preset" ? 0.32 : 0.65) * 100) / 100;
  const scrimOpacity = Math.round(clampNumber(entry.scrimOpacity, 0, 0.85, kind === "preset" ? 0 : 0.45) * 100) / 100;
  const blurPx = Math.round(clampNumber(entry.blurPx, 0, 24, 0));
  const shelfGridOpacity = entry.shelfGridOpacity !== undefined
    ? Math.round(clampNumber(entry.shelfGridOpacity, 0, 1, DEFAULT_SHELF_SURFACE_OPACITY) * 100) / 100
    : undefined;
  const shelfListOpacity = entry.shelfListOpacity !== undefined
    ? Math.round(clampNumber(entry.shelfListOpacity, 0, 1, DEFAULT_SHELF_SURFACE_OPACITY) * 100) / 100
    : undefined;
  const priority: ThemeBackgroundPriority | undefined =
    typeof entry.priority === "string" && VALID_PRIORITIES.has(entry.priority)
      ? (entry.priority as ThemeBackgroundPriority)
      : undefined;
  const optionalOverrides = {
    ...(priority !== undefined ? { priority } : {}),
    ...(shelfGridOpacity !== undefined ? { shelfGridOpacity } : {}),
    ...(shelfListOpacity !== undefined ? { shelfListOpacity } : {}),
  };

  if (kind === "preset") {
    const presetId = typeof entry.presetId === "string" && VALID_PRESETS.has(entry.presetId)
      ? (entry.presetId as ThemeTexturePresetId)
      : "paper";
    return { kind: "preset", presetId, fit, opacity, scrimOpacity, blurPx, scope, ...optionalOverrides };
  }

  const imageId = typeof entry.imageId === "string" && VALID_IMAGE_ID.test(entry.imageId)
    ? entry.imageId
    : undefined;
  return { kind: "image", ...(imageId ? { imageId } : {}), fit, opacity, scrimOpacity, blurPx, scope, ...optionalOverrides };
}

/** Effective reader background priority ("follow" when unset, #80). */
export function resolveThemeBackgroundPriority(
  background: CustomThemeBackground | undefined,
): ThemeBackgroundPriority {
  return background?.priority === "force" ? "force" : DEFAULT_THEME_BACKGROUND_PRIORITY;
}

/** CSS custom properties controlling shelf Grid & List backdrop opacity over custom backgrounds (#78). */
export function shelfBackgroundSurfaceVars(
  background: CustomThemeBackground | undefined,
): Record<string, string> | undefined {
  if (!isThemeBackgroundActiveForView(background, "shelf") || !background) return undefined;
  const gridPct = Math.round(
    clampNumber(background.shelfGridOpacity, 0, 1, DEFAULT_SHELF_SURFACE_OPACITY) * 100,
  );
  const listPct = Math.round(
    clampNumber(background.shelfListOpacity, 0, 1, DEFAULT_SHELF_SURFACE_OPACITY) * 100,
  );
  return {
    "--shelf-bg-grid-opacity": `${gridPct}%`,
    "--shelf-bg-grid-blur": gridPct === 0 ? "0px" : "8px",
    "--shelf-bg-list-opacity": `${listPct}%`,
    "--shelf-bg-list-blur": listPct === 0 ? "0px" : "8px",
  };
}

/** Whether a theme's background media is active on the given surface. */
export function isThemeBackgroundActiveForView(
  background: CustomThemeBackground | undefined,
  view: "shelf" | "reader",
): boolean {
  if (!background || background.kind === "none") return false;
  if (background.kind === "image" && !background.imageId) return false;
  return background.scope === "both" || background.scope === view;
}
