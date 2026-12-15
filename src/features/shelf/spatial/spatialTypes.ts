import type { BuiltinTheme, Theme } from "../../../render/settings";
import { contrastRatio, hexToRgb01, isDarkPaper, mixHex, parseCustomThemeKey, usableAccent } from "../../../config/customThemes";
import { isBuiltinTheme } from "../../../config/readerPalette";
import type { ShelfEntry } from "../../../ui/shelf";

export type SpatialStyle = "zheshan" | "foreedge";
export type ZheshanCamera = "spine" | "covers" | "aerial";
export type ForeEdgeCamera = "oblique" | "panorama" | "front";
export const SPATIAL_SEASONS = ["spring", "summer", "autumn", "winter"] as const;
export type ResolvedSpatialSeason = typeof SPATIAL_SEASONS[number];
export type SpatialSeason = "auto" | ResolvedSpatialSeason;

export function resolveSpatialSeason(season: SpatialSeason, date?: Date): ResolvedSpatialSeason {
  if (season !== "auto") return season;
  const month = (date ?? new Date()).getMonth();
  return SPATIAL_SEASONS[Math.floor(((month + 10) % 12) / 3)];
}

export type SpatialPalette = "goldSilver" | "monoGold";
export type SpatialThemeKind = BuiltinTheme;

type RGB = readonly [number, number, number];
export interface SpatialThemePalette {
  readonly kind: SpatialThemeKind;
  readonly night: boolean;
  readonly warm: boolean;
  readonly custom: boolean;
  readonly base: RGB;
  readonly ink: RGB;
  readonly gilt: RGB;
  readonly paper: RGB;
}

export const PER_ROW = 10;
export const ROW_STEP = 2.65;
export const WIN_ROWS = 5;
export const WIN_SLOTS = PER_ROW * WIN_ROWS;
export const DEFAULT_SPLATS = 28_000;
export const MIN_SPLATS = 2_000;
export const CONFIRM_SPLATS = 36_000;
export const SAFE_PERSIST_MAX_SPLATS = 300_000;
export const SPLAT_STRIDE = 8;
export const BUILD_CHUNK = 150_000;
export const SPLAT_PRESETS = [28_000, 100_000, 300_000, 1_000_000, 2_000_000, 5_000_000] as const;

export const ARC_ANGLE = 0.53;
export const ARC_RADIUS = 0.5 / Math.sin(ARC_ANGLE);

export interface SpatialPrefs {
  style: SpatialStyle;
  season: SpatialSeason;
  cam: ZheshanCamera;
  fcam: ForeEdgeCamera;
  palette: SpatialPalette;
  trace: boolean;
  dotScale: number;
  splats: number;
  highPerf: boolean;
}

export interface SpatialBookModel {
  readonly entry: ShelfEntry;
  readonly id: string;
  readonly index: number;
  readonly title: string;
  readonly author: string;
  readonly folderName: string;
  readonly progress: number;
  readonly bookmarks: number;
  readonly notes: number;
  readonly available: boolean;
  readonly favorite: boolean;
  readonly aspect: number;
  readonly h: number;
  readonly w: number;
  readonly d: number;
  readonly seed: number;
}

export interface SpatialTelemetry {
  totalRows: number;
  centerRow: number;
  building: boolean;
  buildDone: number;
  buildTotal: number;
}

const PREF_KEY = "epub_shelf_spatial_prefs";

export const DEFAULT_SPATIAL_PREFS: SpatialPrefs = {
  style: "zheshan",
  season: "auto",
  cam: "spine",
  fcam: "oblique",
  palette: "goldSilver",
  trace: true,
  dotScale: 1,
  splats: DEFAULT_SPLATS,
  highPerf: false,
};

export function clamp(v: number, lo = 0, hi = 1): number {
  return Math.max(lo, Math.min(hi, v));
}

export function mix(a: number, b: number, t: number): number {
  return a + (b - a) * t;
}

export function pad2(n: number): string {
  return String(n).padStart(2, "0");
}

export function seededRandom(seed: number): () => number {
  let s = seed >>> 0;
  return () => {
    s = (Math.imul(s, 1664525) + 1013904223) >>> 0;
    return s / 4294967296;
  };
}

export function hashKey(input: string): number {
  let h = 2166136261;
  for (let i = 0; i < input.length; i++) {
    h = Math.imul(h ^ input.charCodeAt(i), 16777619);
  }
  return h >>> 0;
}

export function compactCount(n: number): string {
  if (n >= 1_000_000) return `${+(n / 1_000_000).toFixed(2)}M`;
  if (n >= 1_000) return `${+(n / 1_000).toFixed(1)}K`;
  return String(n);
}

/** Extract trailing or mid-title volume tag (e.g. `01`, `(04)`, `vol.1`) for the spine badge. */
export function splitTitle(title: string): [name: string, volumeTag: string] {
  const clean = title.trim();
  const match =
    clean.match(/(?:vol\.?\s*\d+|[（(]\d+[）)]|\d+)$/i) ??
    clean.match(/\bvol\.?\s*\d+|(?<=\s)\d{2}(?=\s)/i);
  if (!match || match[0] === clean) return [clean, ""];
  const tag = match[0].replace(/[()（）]/g, "").trim();
  const base = clean.slice(0, match.index).trimEnd();
  const rest = clean.slice(match.index! + match[0].length).trimStart();
  return [rest ? `${base} ${rest}`.trim() : base, tag];
}

/** Shared point-cloud budget allocation used by both the VBO builder and confirmation modal. */
export function computeSplatAllocation(total: number): {
  mountain: number;
  perBook: number;
  layers: number;
  vboMB: number;
} {
  const safeTotal = Math.max(MIN_SPLATS, Math.floor(total));
  const t = clamp(Math.log10(safeTotal / MIN_SPLATS) / Math.log10(5_000_000 / MIN_SPLATS));
  const ratio = mix(0.22, 0.72, t ** 1.35);
  const mountain = Math.max(800, Math.round(safeTotal * ratio));
  const perBook = (safeTotal - mountain) / WIN_SLOTS;
  const layers = Math.max(3, Math.round(Math.sqrt(perBook) * 0.8));
  const vboMB = (safeTotal * SPLAT_STRIDE * 4) / (1024 * 1024);
  return { mountain, perBook, layers, vboMB };
}

const BUILTIN_PALETTES: Record<SpatialThemeKind, SpatialThemePalette> = {
  light: {
    kind: "light", night: false, warm: false, custom: false,
    base: [0.938, 0.944, 0.952], ink: [0.16, 0.28, 0.46], gilt: [0.72, 0.46, 0.19], paper: [0.891, 0.875, 0.832],
  },
  sepia: {
    kind: "sepia", night: false, warm: true, custom: false,
    base: [0.941, 0.895, 0.785], ink: [0.44, 0.25, 0.14], gilt: [0.64, 0.38, 0.11], paper: [0.88, 0.809, 0.693],
  },
  gray: {
    kind: "gray", night: true, warm: false, custom: false,
    base: [0.16, 0.17, 0.2], ink: [0.65, 0.75, 0.82], gilt: [0.93, 0.85, 0.68], paper: [0.35, 0.36, 0.417],
  },
  dark: {
    kind: "dark", night: true, warm: false, custom: false,
    base: [0.059, 0.065, 0.081], ink: [0.46, 0.61, 0.8], gilt: [0.96, 0.79, 0.5], paper: [0.248, 0.24, 0.235],
  },
};

export function resolveSpatialPalette(theme: Theme): SpatialThemePalette {
  if (isBuiltinTheme(theme)) return BUILTIN_PALETTES[theme];
  const custom = parseCustomThemeKey(theme);
  if (!custom) return BUILTIN_PALETTES.light;
  const { background, foreground } = custom;
  const accent = usableAccent(custom);
  const base = hexToRgb01(background);
  const night = isDarkPaper(background);
  const warm = !night && base[0] - base[2] > 0.06;
  const pigment = night ? mixHex(background, mixHex(foreground, accent, 0.36), 0.56) : mixHex(foreground, accent, 0.24);
  let ink = pigment;
  for (let step = 1; step <= 10 && contrastRatio(ink, background) < (night ? 2.4 : 3); step++) {
    ink = mixHex(pigment, night ? "#d8e2ee" : "#111111", step / 10);
  }
  return {
    kind: night ? "dark" : warm ? "sepia" : "light", night, warm, custom: true, base,
    ink: hexToRgb01(ink),
    gilt: hexToRgb01(mixHex(accent, night ? "#f5c980" : "#b87630", 0.3)),
    paper: hexToRgb01(mixHex(background, foreground, night ? 0.22 : 0.08)),
  };
}

export function buildSpatialBookModel(
  entry: ShelfEntry,
  index: number,
  favorite: boolean,
  folderName: string,
): SpatialBookModel {
  const key = entry.contentHash || entry.id;
  const seed = hashKey(key);
  const rand = seededRandom(seed);
  const aspect = 0.7;
  const h = 1.48 + 0.36 * rand();
  const w = h * aspect;
  const size = Math.max(entry.fileSize || 0, 16_000);
  const d = 0.17 + 0.26 * clamp((Math.log10(size) - Math.log10(16_000)) / Math.log10(293_000_000 / 16_000));
  return {
    entry,
    id: entry.id,
    index,
    title: entry.title || entry.fileName || "",
    author: (entry.creator || "").replace(/\u3000/g, " ").trim(),
    folderName,
    progress: clamp(Math.round(entry.progressPct || 0), 0, 100),
    bookmarks: entry.bookmarks?.length ?? 0,
    notes: entry.notes?.length ?? 0,
    available: entry.available !== false,
    favorite,
    aspect,
    h,
    w,
    d,
    seed,
  };
}

export function sanitizeSpatialPrefs(value: unknown): SpatialPrefs {
  const p = (value ?? {}) as Partial<SpatialPrefs>;
  const splats =
    typeof p.splats === "number" && Number.isInteger(p.splats) && p.splats >= MIN_SPLATS
      ? Math.min(p.splats, SAFE_PERSIST_MAX_SPLATS)
      : DEFAULT_SPLATS;
  return {
    season: SPATIAL_SEASONS.find(s => s === p.season) ?? "auto",
    style: p.style === "foreedge" ? "foreedge" : "zheshan",
    cam: p.cam === "covers" || p.cam === "aerial" ? p.cam : "spine",
    fcam: p.fcam === "panorama" || p.fcam === "front" ? p.fcam : "oblique",
    palette: p.palette === "monoGold" ? "monoGold" : "goldSilver",
    trace: p.trace !== false,
    dotScale: typeof p.dotScale === "number" ? clamp(p.dotScale, 0.6, 1.8) : 1,
    splats,
    highPerf: p.highPerf === true && splats > CONFIRM_SPLATS,
  };
}

export function loadSpatialPrefs(): SpatialPrefs {
  try {
    return sanitizeSpatialPrefs(JSON.parse(localStorage.getItem(PREF_KEY) ?? "null"));
  } catch {
    return { ...DEFAULT_SPATIAL_PREFS };
  }
}

export function saveSpatialPrefs(prefs: SpatialPrefs): void {
  try {
    // Cap persisted cold-start budget at SAFE_PERSIST_MAX_SPLATS so extreme custom budgets can never trap restart.
    const toStore: SpatialPrefs = {
      ...prefs,
      splats: Math.min(prefs.splats, SAFE_PERSIST_MAX_SPLATS),
    };
    localStorage.setItem(PREF_KEY, JSON.stringify(toStore));
  } catch {
    // ignore storage quota errors
  }
}
