import { sanitizePersistedTextAnchor } from "../render/textAnchor";
import { normalizePageOptions } from "../render/pageLayout";
import { safeLocalStorage } from "../platform/safeLocalStorage";
import { isValidCustomCss } from "../features/reader-chrome/customCssTemplates";
import { isValidUiScale } from "./uiScale";
import type { MediaReadingAnchor } from "../render/paginator";
import { normalizeIllustrationLayout, normalizePageDirection, normalizeTurnAnimation, type BuiltinTheme, type IllustrationLayout, type PageMarginsPx, type ReadingMode, type ReaderSettings, type SpreadGapMode, type Theme } from "../render/settings";
import { isBuiltinTheme, isDarkReaderTheme } from "../config/readerPalette";
import { isCustomThemeKey, type CustomThemeKey } from "../config/customThemes";

const PREFIX = "epub-reader:";
export const READER_SETTINGS_KEY = PREFIX + "settings";

export interface SavedProgress {
  spineIndex: number;
  page: number;
  /** 内容锚点（精确恢复阅读位置；页码为兜底） */
  anchor?: {
    index: number;
    ratio: number;
    anchorTextOffset?: number | null;
    anchorTextSnippet?: string | null;
    /** B-155：纯图片页的媒体身份/比例；旧记录缺省可读。 */
    mediaAnchor?: MediaReadingAnchor | null;
  } | null;
}

export function readProgress(key: string): SavedProgress | null {
  try {
    const raw = safeLocalStorage.getItem(PREFIX + "progress:" + key);
    if (!raw) return null;
    const parsed = JSON.parse(raw) as SavedProgress;
    if (typeof parsed.spineIndex !== "number" || typeof parsed.page !== "number") return null;
    if (
      parsed.anchor &&
      (typeof parsed.anchor.index !== "number" || typeof parsed.anchor.ratio !== "number")
    ) {
      parsed.anchor = null;
    } else if (parsed.anchor) {
      const text = sanitizePersistedTextAnchor({
        textOffset: parsed.anchor.anchorTextOffset,
        textSnippet: parsed.anchor.anchorTextSnippet,
      });
      parsed.anchor.anchorTextOffset = text.textOffset;
      parsed.anchor.anchorTextSnippet = text.textSnippet;
    }
    return parsed;
  } catch {
    return null;
  }
}

export function writeProgress(key: string, p: SavedProgress): void {
  safeLocalStorage.setItem(PREFIX + "progress:" + key, JSON.stringify(p));
}

export interface SavedSettings {
  fontSizePx?: number;
  /** Always a built-in theme, so an older version reading these settings still gets a valid one. */
  theme?: BuiltinTheme;
  /** A user theme's colors ("c:…"); wins over theme when valid. */
  themeColors?: CustomThemeKey;
  /** 界面文字大小（uiScale，0.75–1.5），只缩放界面文字与图标，与正文字号相互独立 */
  uiScale?: number;
  lineHeight?: number;
  fontWeight?: number;
  letterSpacingPx?: number;
  wordSpacingPx?: number;
  /** 用户自定义字体（已上传字体 family） */
  customFontName?: string;
  fontSource?: "system" | "imported";
  customFontId?: string;
  /** 选定字体是否覆盖书的正文后代字体；旧设置缺省为 false */
  forceFontOverride?: boolean;
  /** 标题与正文分开设置字体；旧设置缺省为 false（标题与正文共用字体） */
  splitHeadingFont?: boolean;
  /** 标题（h1–h6）专用字体 family */
  headingFontName?: string;
  headingFontSource?: "system" | "imported";
  headingFontId?: string;
  /** Unset follows the book. These settings affect only the footnote popover. */
  footnoteFontName?: string;
  footnoteFontSource?: "system" | "imported";
  footnoteFontId?: string;
  /** 用户自定义 CSS 文本 */
  customCss?: string;
  /** 可重排章节是否强制覆盖为横排；旧设置缺省为 false */
  forceHorizontal?: boolean;
  /** TXT 段首缩进；旧设置缺省为 false。只存本机，不进存档。 */
  txtIndent?: boolean;
  /** 是否预先准备下一章以加快顺序切换；旧设置缺省为 false */
  preloadNextChapter?: boolean;
  /** 章节间连续滑动（需高性能预读）；旧设置缺省为 false。只存本机，不进存档。 */
  seamlessChapterTurn?: boolean;
  /** 翻页动画；旧设置缺省为滑动 */
  turnAnimation?: "slide" | "cover" | "fade" | "none";
  /** 翻页方向；旧设置缺省为跟随书籍。只存本机，不进存档。 */
  pageDirection?: "book" | "ltr";
  /** 正文内 `.illus` 插图排版；旧设置缺省为 auto。 */
  illustrationLayout?: IllustrationLayout;
  /** 阅读方式；旧设置缺省为分页 */
  readingMode?: ReadingMode;
  /** 阅读器视口四边留白；未设置的边沿用旧默认 */
  pageMarginsPx?: PageMarginsPx;
  /** 一屏列数；旧设置缺省为 1 */
  columnsPerView?: 1 | 2;
  /** 列间距 px（页面选项“额外边距”），与渲染设置同源 */
  gapPx?: number;
  /** 双页中缝模式；旧设置缺省，读取边界按 gap 迁移 */
  spreadGapMode?: SpreadGapMode;
}

/** Persist user choices only. Resolved fonts and session blob URLs stay in memory. */
export function toSavedReaderSettings(settings: ReaderSettings, uiScale: number): SavedSettings {
  return {
    fontSizePx: settings.fontSizePx,
    theme: isCustomThemeKey(settings.theme) ? (isDarkReaderTheme(settings.theme) ? "dark" : "light") : settings.theme,
    themeColors: isCustomThemeKey(settings.theme) ? settings.theme : undefined,
    uiScale,
    lineHeight: settings.lineHeight,
    fontWeight: settings.fontWeight,
    letterSpacingPx: settings.letterSpacingPx,
    wordSpacingPx: settings.wordSpacingPx,
    customFontName: settings.customFontName,
    fontSource: settings.fontSource,
    customFontId: settings.customFontId,
    forceFontOverride: settings.forceFontOverride === true,
    splitHeadingFont: settings.splitHeadingFont === true,
    headingFontName: settings.headingFontName,
    headingFontSource: settings.headingFontSource,
    headingFontId: settings.headingFontId,
    footnoteFontSource: settings.footnoteFontSource,
    footnoteFontId: settings.footnoteFontId,
    footnoteFontName: settings.footnoteFontName,
    customCss: settings.customCss,
    forceHorizontal: settings.forceHorizontal === true,
    txtIndent: settings.txtIndent === true,
    preloadNextChapter: settings.preloadNextChapter === true,
    seamlessChapterTurn: settings.seamlessChapterTurn === true,
    turnAnimation: normalizeTurnAnimation(settings.turnAnimation),
    pageDirection: normalizePageDirection(settings.pageDirection),
    illustrationLayout: normalizeIllustrationLayout(settings.illustrationLayout),
    readingMode: settings.readingMode === "scroll" ? "scroll" : "paginated",
    pageMarginsPx: settings.pageMarginsPx,
    columnsPerView: settings.columnsPerView === 2 ? 2 : 1,
    gapPx: settings.gapPx,
    spreadGapMode: settings.spreadGapMode ?? "auto",
  };
}

/** The theme saved settings describe; unknown values fall back to undefined (the default). */
export function savedTheme(saved: SavedSettings): Theme | undefined {
  if (isCustomThemeKey(saved.themeColors)) return saved.themeColors;
  return isBuiltinTheme(saved.theme) ? saved.theme : undefined;
}

const inRange = (min: number, max: number) => (v: unknown) => typeof v === "number" && v >= min && v <= max;
const text = (v: unknown) => typeof v === "string";
const flag = (v: unknown) => typeof v === "boolean";
const fontSource = (v: unknown) => v === "system" || v === "imported";
const settingsFields = {
  fontSizePx: inRange(12, 32), uiScale: isValidUiScale, lineHeight: inRange(1, 3),
  fontWeight: inRange(100, 900), letterSpacingPx: inRange(0, 32), wordSpacingPx: inRange(0, 64),
  theme: isBuiltinTheme, themeColors: isCustomThemeKey,
  customFontName: text, customFontId: text, fontSource, customCss: isValidCustomCss,
  headingFontName: text, headingFontId: text, headingFontSource: fontSource,
  footnoteFontName: text, footnoteFontId: text, footnoteFontSource: fontSource,
  forceFontOverride: flag, splitHeadingFont: flag, forceHorizontal: flag, txtIndent: flag,
  preloadNextChapter: flag, seamlessChapterTurn: flag,
  turnAnimation: (v) => normalizeTurnAnimation(v) === v,
  pageDirection: (v) => normalizePageDirection(v) === v,
  illustrationLayout: (v) => normalizeIllustrationLayout(v) === v,
} satisfies Record<Exclude<keyof SavedSettings, keyof ReturnType<typeof normalizePageOptions>>, (value: unknown) => boolean>;

export function sanitizeSavedSettings(raw: unknown): SavedSettings {
  if (!raw || typeof raw !== "object" || Array.isArray(raw)) return {};
  const source = raw as Record<string, unknown>;
  return {
    ...Object.fromEntries(Object.entries(settingsFields).flatMap(([key, valid]) => valid(source[key]) ? [[key, source[key]]] : [])),
    ...normalizePageOptions(source),
  };
}

export function readSavedSettings(): SavedSettings {
  try {
    return sanitizeSavedSettings(JSON.parse(safeLocalStorage.getItem(READER_SETTINGS_KEY) ?? "null"));
  } catch {
    return {};
  }
}

export function writeSavedSettings(s: SavedSettings): boolean {
  return safeLocalStorage.setItem(READER_SETTINGS_KEY, JSON.stringify(s));
}
