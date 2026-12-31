import { parseRgba } from "../darkThemeContrast";
import { pageAxisSign, readPageScroll, type PageProgression } from "../pagedDirection";
import { paperBackground } from "../pageOverlay";
import { pixelSize } from "./curlGeometry";
import {
  advanceCulledListChild,
  buildDisplayNoneHintMatcher,
  consumeListItemOrdinal,
  createOrderedListCounter,
  paintListItemMarker,
} from "./snapshotListMarker";

export interface PageCanvasSnapshotInput {
  readonly viewer: HTMLElement;
  readonly iframe?: HTMLIFrameElement | null;
  readonly progression: PageProgression;
  readonly targetOffset: number;
  readonly surfaceWidth: number;
  readonly surfaceHeight: number;
  readonly contentOffsetX: number;
  readonly contentOffsetY: number;
  readonly contentWidth: number;
  readonly contentHeight: number;
  readonly dpr: number;
  readonly maxPixels?: number;
  readonly paperColor?: string;
  /** Paint only this reading-order lane, preserving the other document's pixels. */
  readonly lane?: 0 | 1;
}

interface BoxRect {
  readonly left: number;
  readonly top: number;
  readonly right: number;
  readonly bottom: number;
  readonly width: number;
  readonly height: number;
}

type CanvasSpacingContext = CanvasRenderingContext2D & {
  letterSpacing?: string;
  wordSpacing?: string;
  lang?: string;
};

type ExtendedStyle = CSSStyleDeclaration & {
  readonly textCombineUpright?: string;
  readonly textOrientation?: string;
  readonly textSpacingTrim?: string;
  readonly rubyAlign?: string;
};

interface PaintContext {
  readonly doc: Document;
  readonly ctx: CanvasSpacingContext;
  readonly win: Window | null;
  readonly fullRange: Range | null;
  readonly probeRange: Range | null;
  readonly shiftX: number;
  readonly contentOffsetX: number;
  readonly contentOffsetY: number;
  readonly contentWidth: number;
  readonly contentHeight: number;
  readonly allowBinarySearch: boolean;
  readonly mayHaveStyleDisplayNone: (el: Element) => boolean;
  lastFont: string;
  lastLang: string;
}

interface BlinkBaselineMetrics {
  readonly ascent: number;
  readonly height: number;
  /**
   * When Chromium Canvas 2D resolves U+2014 (`—`) to a narrower/broken Latin fallback glyph
   * while Blink DOM renders full-width connected CJK em-dashes (e.g. Samsung SEC CJK SC),
   * substitute the width-matched box-drawing dash (`\u2500`) so both glyph shape and line
   * width match live Blink to <0.01 CSS px.
   */
  readonly emDashReplacement: string | null;
  /** Vertical-rl central-axis horizontal shift when primary Latin font metrics are smaller than CJK fallback. */
  readonly verticalXAdjust: number;
  /** Vertical offset to align Canvas `textBaseline="middle"` to the CJK glyph's true em-box center. */
  readonly verticalYAdjust: number;
  /** Whether the font renders true top-right Unicode vertical corner punctuation (U+FE10-FE12). */
  readonly hasVerticalCornerForms: boolean;
  /** Whether the font renders true vertical Unicode bracket forms (U+FE35-FE48). */
  readonly hasVerticalBracketForms: boolean;
  /** Whether the font renders CJK vertical ellipsis/em-dash forms (U+FE19/FE30/FE31) rather than Latin glyphs. */
  readonly hasVerticalEllipsisForms: boolean;
}

const CJK_BASELINE_RE = /[\u2E80-\u9FFF\uAC00-\uD7AF\uF900-\uFAFF\uFE30-\uFE4F\uFF00-\uFFEF]/;
const CJK_SHARED_PUNCT_RE = /[\u2014\u2015\u2026\u2018-\u201D]/;
const CJK_LANG_RE = /^(?:zh|ja|ko)\b/i;
const blinkBaselineCacheByDoc = new WeakMap<Document, Map<string, BlinkBaselineMetrics | null>>();
const MAX_BASELINE_CACHE_PER_DOC = 64;

const EMPTY_STYLE = {} as ExtendedStyle;

const SKIP_TAGS = new Set([
  "SCRIPT",
  "STYLE",
  "NOSCRIPT",
  "TEMPLATE",
  "HEAD",
  "META",
  "LINK",
  "TITLE",
]);

const CULL_MARGIN = 8;
const SUBTREE_CULL_MARGIN = 64;
const BINARY_SEARCH_CHILD_THRESHOLD = 64;

const FLOW_LEAF_CULL_TAGS = new Set([
  "A",
  "P",
  "H1",
  "H2",
  "H3",
  "H4",
  "H5",
  "H6",
  "LI",
  "BLOCKQUOTE",
  "PRE",
  "TR",
  "FIGURE",
  "FIGCAPTION",
  "DT",
  "DD",
  "HR",
  "BR",
  "ASIDE",
  "HEADER",
  "FOOTER",
]);

const FLOW_CONTAINER_CULL_TAGS = new Set([
  "DIV",
  "SECTION",
  "ARTICLE",
  "UL",
  "OL",
  "DL",
  "TABLE",
  "TBODY",
  "THEAD",
  "TFOOT",
]);
const VERTICAL_ROTATE_CJK_RE = /[「」『』（）［］｛｝〈〉《》【】〔〕—―…‥ー〜～\-–]/u;
const VERTICAL_WAVE_DASH_RE = /^[〜～]$/;
const ASCII_PRINTABLE_RE = /^[!-~]$/;
const CORNER_PUNCT_RE = /^[、。，．]$/;
const SMALL_KANA_RE = /^[ぁぃぅぇぉっゃゅょゎァィゥェォッャュョヮヵヶ]$/;
const OPENING_CJK_PUNCT_RE = /[「『（［｛〈《【〔]/;
const CLOSING_CJK_PUNCT_RE = /[、。，．」』）］｝〉》】〕？！：；]/;
const TRIM_CJK_PUNCT_RE = /[、。，．「」『』（）［］｛｝〈〉《》【】〔〕？！：；]/;
const VERTICAL_CORNER_FORM_MAP: Record<string, string> = {
  "\u3001": "\uFE11", // 、 -> ︑
  "\u3002": "\uFE12", // 。 -> ︒
  "\uFF0C": "\uFE10", // ， -> ︐
};
const VERTICAL_BRACKET_FORM_MAP: Record<string, string> = {
  "\u300C": "\uFE41", // 「 -> ﹁
  "\u300D": "\uFE42", // 」 -> ﹂
  "\u300E": "\uFE43", // 『 -> ﹃
  "\u300F": "\uFE44", // 』 -> ﹄
  "\uFF08": "\uFE35", // （ -> ︵
  "\uFF09": "\uFE36", // ） -> ︶
  "\uFF5B": "\uFE37", // ｛ -> ︷
  "\uFF5D": "\uFE38", // ｝ -> ︸
  "\u3014": "\uFE39", // 〔 -> ︹
  "\u3015": "\uFE3A", // 〕 -> ︺
  "\u3010": "\uFE3B", // 【 -> ︻
  "\u3011": "\uFE3C", // 】 -> ︼
  "\u300A": "\uFE3D", // 《 -> ︽
  "\u300B": "\uFE3E", // 》 -> ︾
  "\u3008": "\uFE3F", // 〈 -> ︿
  "\u3009": "\uFE40", // 〉 -> ﹀
  "\uFF3B": "\uFE47", // ［ -> ﹇
  "\uFF3D": "\uFE48", // ］ -> ﹈
};
const VERTICAL_ELLIPSIS_DASH_FORM_MAP: Record<string, string> = {
  "\u2026": "\uFE19", // … -> ︙
  "\u2025": "\uFE30", // ‥ -> ︰
  "\u2014": "\uFE31", // — -> ︱
  "\u2015": "\uFE31", // ― -> ︱
};
const SVG_NS = "http://www.w3.org/2000/svg";

let cachedSegmenter: Intl.Segmenter | null | undefined;

function getGraphemeSegmenter(): Intl.Segmenter | null {
  if (cachedSegmenter !== undefined) return cachedSegmenter;
  if (typeof Intl !== "undefined" && typeof Intl.Segmenter === "function") {
    try {
      cachedSegmenter = new Intl.Segmenter(undefined, { granularity: "grapheme" });
    } catch {
      cachedSegmenter = null;
    }
  } else {
    cachedSegmenter = null;
  }
  return cachedSegmenter;
}

function parsePx(value: string | undefined | null): number {
  if (!value) return 0;
  const parsed = Number.parseFloat(value);
  return Number.isFinite(parsed) ? parsed : 0;
}

function isVisibleColor(color: string | undefined | null): boolean {
  if (!color) return false;
  const trimmed = color.trim().toLowerCase();
  if (!trimmed || trimmed === "transparent" || trimmed === "none") return false;
  const parsed = parseRgba(trimmed);
  return parsed ? parsed.a > 0 : true;
}

function isLowSurrogate(code: number): boolean {
  return code >= 0xdc00 && code <= 0xdfff;
}

function isCollapsibleSpace(code: number): boolean {
  return code === 32 || code === 9 || code === 10 || code === 12 || code === 13;
}

function toBoxRect(
  rect: (Pick<DOMRect, "left" | "top" | "width" | "height"> & Partial<Pick<DOMRect, "right" | "bottom">>) | null | undefined,
): BoxRect | null {
  if (!rect) return null;
  const { width, height } = rect;
  if (!(width > 0.1 && height > 0.1)) return null;
  const { left, top } = rect;
  const right = rect.right ?? left + width;
  const bottom = rect.bottom ?? top + height;
  if (
    !Number.isFinite(left) ||
    !Number.isFinite(top) ||
    !Number.isFinite(right) ||
    !Number.isFinite(bottom)
  ) {
    return null;
  }
  return {
    left,
    top,
    right,
    bottom,
    width,
    height,
  };
}

function collectNonEmptyRects(list: DOMRectList | readonly DOMRect[] | null | undefined): BoxRect[] {
  const out: BoxRect[] = [];
  if (!list) return out;
  for (let i = 0; i < list.length; i++) {
    const box = toBoxRect(list[i]);
    if (box) out.push(box);
  }
  return out;
}

function getRangeRects(range: Range): BoxRect[] {
  if (typeof range.getClientRects === "function") {
    const rects = collectNonEmptyRects(range.getClientRects());
    if (rects.length > 0) return rects;
  }
  if (typeof range.getBoundingClientRect === "function") {
    const box = toBoxRect(range.getBoundingClientRect());
    if (box) return [box];
  }
  return [];
}

function unionRects(rects: readonly BoxRect[]): BoxRect | null {
  if (rects.length === 0) return null;
  let left = rects[0].left;
  let top = rects[0].top;
  let right = rects[0].right;
  let bottom = rects[0].bottom;
  for (let i = 1; i < rects.length; i++) {
    const r = rects[i];
    if (r.left < left) left = r.left;
    if (r.top < top) top = r.top;
    if (r.right > right) right = r.right;
    if (r.bottom > bottom) bottom = r.bottom;
  }
  return { left, top, right, bottom, width: right - left, height: bottom - top };
}

function isRectVisible(
  rect: BoxRect,
  shiftX: number,
  contentWidth: number,
  contentHeight: number,
  margin = CULL_MARGIN,
): boolean {
  return (
    rect.right + shiftX >= -margin &&
    rect.left + shiftX <= contentWidth + margin &&
    rect.bottom >= -margin &&
    rect.top <= contentHeight + margin
  );
}

/** 2-column-safe same-line predicate: never merges Col 0 Line 1 with Col 1 Line 1 at identical top. */
function isSingleVisualLine(rects: readonly BoxRect[], maxInlineGap: number): boolean {
  if (rects.length <= 1) return true;
  const lineTop = rects[0].top;
  let prevLeft = rects[0].left;
  let prevRight = rects[0].right;
  for (let i = 1; i < rects.length; i++) {
    const r = rects[i];
    if (
      Math.abs(r.top - lineTop) > 2 ||
      r.left < prevLeft - 2 ||
      r.left - prevRight > maxInlineGap
    ) {
      return false;
    }
    prevLeft = r.left;
    prevRight = Math.max(prevRight, r.right);
  }
  return true;
}

function hasTemporaryOverlayMarker(el: Element, tag = el.tagName?.toUpperCase() ?? ""): boolean {
  if (SKIP_TAGS.has(tag)) return true;
  if (tag.startsWith("EPUB-FLIP-") || tag.startsWith("EPUB-COVER-")) return true;
  if (
    el.hasAttribute?.("data-reader-flip-layer") ||
    el.hasAttribute?.("data-reader-cover-layer") ||
    el.hasAttribute?.("data-reader-viewer-clone") ||
    el.hasAttribute?.("data-reader-cover-shadow")
  ) {
    return true;
  }
  if (el.getAttribute?.("aria-hidden") === "true") {
    if (el.hasAttribute?.("inert")) return true;
    const className = typeof el.className === "string" ? el.className : "";
    if (className.includes("reader-")) return true;
    if (el.attributes) {
      for (let i = 0; i < el.attributes.length; i++) {
        const attrName = el.attributes[i].name;
        if (attrName === "data-reader" || attrName.startsWith("data-reader-")) return true;
      }
    }
  }
  return false;
}

function roundedRectPath(
  ctx: CanvasRenderingContext2D,
  x: number,
  y: number,
  w: number,
  h: number,
  tl: number,
  tr: number,
  br: number,
  bl: number,
): void {
  const maxR = Math.min(w * 0.5, h * 0.5);
  const rTL = Math.max(0, Math.min(tl, maxR));
  const rTR = Math.max(0, Math.min(tr, maxR));
  const rBR = Math.max(0, Math.min(br, maxR));
  const rBL = Math.max(0, Math.min(bl, maxR));
  ctx.beginPath();
  ctx.moveTo(x + rTL, y);
  ctx.lineTo(x + w - rTR, y);
  if (rTR > 0) ctx.quadraticCurveTo(x + w, y, x + w, y + rTR);
  ctx.lineTo(x + w, y + h - rBR);
  if (rBR > 0) ctx.quadraticCurveTo(x + w, y + h, x + w - rBR, y + h);
  ctx.lineTo(x + rBL, y + h);
  if (rBL > 0) ctx.quadraticCurveTo(x, y + h, x, y + h - rBL);
  ctx.lineTo(x, y + rTL);
  if (rTL > 0) ctx.quadraticCurveTo(x, y, x + rTL, y);
  ctx.closePath();
}

function drawBorderSide(
  ctx: CanvasRenderingContext2D,
  x1: number,
  y1: number,
  x2: number,
  y2: number,
  width: number,
  style: string,
  color: string,
  horizontal: boolean,
): void {
  if (style === "dashed" || style === "dotted") {
    ctx.save();
    try {
      ctx.strokeStyle = color;
      ctx.lineWidth = width;
      if (typeof ctx.setLineDash === "function") {
        ctx.setLineDash(style === "dotted" ? [width, width * 1.5] : [width * 3, width * 2]);
      }
      ctx.beginPath();
      ctx.moveTo(x1, y1);
      ctx.lineTo(x2, y2);
      ctx.stroke();
    } finally {
      ctx.restore();
    }
    return;
  }
  ctx.fillStyle = color;
  if (horizontal) {
    ctx.fillRect(x1, y1 - width * 0.5, x2 - x1, width);
  } else {
    ctx.fillRect(x1 - width * 0.5, y1, width, y2 - y1);
  }
}

function getElementVisibleRects(el: Element, p: PaintContext, singleBox: boolean): BoxRect[] {
  let rects: BoxRect[];
  if (!singleBox && typeof el.getClientRects === "function") {
    rects = collectNonEmptyRects(el.getClientRects());
    if (rects.length === 0 && typeof el.getBoundingClientRect === "function") {
      const box = toBoxRect(el.getBoundingClientRect());
      rects = box ? [box] : [];
    }
  } else if (typeof el.getBoundingClientRect === "function") {
    const box = toBoxRect(el.getBoundingClientRect());
    rects = box ? [box] : [];
  } else {
    rects = [];
  }
  return rects.filter((r) => isRectVisible(r, p.shiftX, p.contentWidth, p.contentHeight, 4));
}

function parse2dTransformMatrix(
  transform: string | undefined,
): [number, number, number, number, number, number] | "3d" | null {
  const trimmed = transform?.trim();
  if (!trimmed || trimmed === "none") return null;
  if (trimmed.startsWith("matrix3d(")) return "3d";
  if (!trimmed.startsWith("matrix(") || !trimmed.endsWith(")")) return null;
  const parts = trimmed.slice(7, -1).split(",");
  if (parts.length !== 6) return null;
  const nums: number[] = [];
  for (let i = 0; i < 6; i++) {
    const token = parts[i].trim();
    if (!token) return null;
    const value = Number(token);
    if (!Number.isFinite(value)) return null;
    nums.push(value);
  }
  const [a, b, c, d, tx, ty] = nums;
  if (
    Math.abs(a - 1) < 1e-4 &&
    Math.abs(b) < 1e-4 &&
    Math.abs(c) < 1e-4 &&
    Math.abs(d - 1) < 1e-4
  ) {
    return null;
  }
  return [a, b, c, d, tx, ty];
}

function paintElementBox(el: Element, cs: ExtendedStyle, p: PaintContext): void {
  const hasBg = isVisibleColor(cs.backgroundColor);
  const topW = cs.borderTopStyle === "none" || cs.borderTopStyle === "hidden" ? 0 : parsePx(cs.borderTopWidth);
  const rightW = cs.borderRightStyle === "none" || cs.borderRightStyle === "hidden" ? 0 : parsePx(cs.borderRightWidth);
  const bottomW = cs.borderBottomStyle === "none" || cs.borderBottomStyle === "hidden" ? 0 : parsePx(cs.borderBottomWidth);
  const leftW = cs.borderLeftStyle === "none" || cs.borderLeftStyle === "hidden" ? 0 : parsePx(cs.borderLeftWidth);
  const hasTop = topW > 0 && isVisibleColor(cs.borderTopColor);
  const hasRight = rightW > 0 && isVisibleColor(cs.borderRightColor);
  const hasBottom = bottomW > 0 && isVisibleColor(cs.borderBottomColor);
  const hasLeft = leftW > 0 && isVisibleColor(cs.borderLeftColor);
  const hasBorder = hasTop || hasRight || hasBottom || hasLeft;
  const isHr = el.tagName?.toUpperCase() === "HR";

  if (!hasBg && !hasBorder && !isHr) return;

  const xform = parse2dTransformMatrix(cs.transform);
  if (xform === "3d") return;

  const { ctx, shiftX, contentOffsetX, contentOffsetY } = p;
  const fallbackRadius = parsePx(cs.borderRadius);
  const tl = parsePx(cs.borderTopLeftRadius) || fallbackRadius;
  const tr = parsePx(cs.borderTopRightRadius) || fallbackRadius;
  const br = parsePx(cs.borderBottomRightRadius) || fallbackRadius;
  const bl = parsePx(cs.borderBottomLeftRadius) || fallbackRadius;
  const hasRadius = tl > 0.5 || tr > 0.5 || br > 0.5 || bl > 0.5;

  const drawBox = (x: number, y: number, w: number, h: number): void => {
    if (hasBg) {
      ctx.fillStyle = cs.backgroundColor;
      if (hasRadius) {
        roundedRectPath(ctx, x, y, w, h, tl, tr, br, bl);
        ctx.fill();
      } else {
        ctx.fillRect(x, y, w, h);
      }
    }

    if (hasBorder) {
      if (hasTop) {
        drawBorderSide(ctx, x, y + topW * 0.5, x + w, y + topW * 0.5, topW, cs.borderTopStyle || "solid", cs.borderTopColor, true);
      }
      if (hasBottom) {
        drawBorderSide(ctx, x, y + h - bottomW * 0.5, x + w, y + h - bottomW * 0.5, bottomW, cs.borderBottomStyle || "solid", cs.borderBottomColor, true);
      }
      if (hasLeft) {
        drawBorderSide(ctx, x + leftW * 0.5, y, x + leftW * 0.5, y + h, leftW, cs.borderLeftStyle || "solid", cs.borderLeftColor, false);
      }
      if (hasRight) {
        drawBorderSide(ctx, x + w - rightW * 0.5, y, x + w - rightW * 0.5, y + h, rightW, cs.borderRightStyle || "solid", cs.borderRightColor, false);
      }
    } else if (isHr && !hasBg) {
      ctx.fillStyle = isVisibleColor(cs.color) ? cs.color : "rgba(128, 128, 128, 0.45)";
      ctx.fillRect(x, y + Math.max(0, (h - 1) * 0.5), w, Math.max(1, Math.min(2, h)));
    }
  };

  if (Array.isArray(xform)) {
    if (typeof ctx.transform !== "function") return;
    const ow = (el as HTMLElement).offsetWidth || 0;
    const oh = (el as HTMLElement).offsetHeight || 0;
    const bbox = typeof el.getBoundingClientRect === "function" ? toBoxRect(el.getBoundingClientRect()) : null;
    if (!(ow > 0 && oh > 0) || !bbox || !isRectVisible(bbox, shiftX, p.contentWidth, p.contentHeight, 4)) {
      return;
    }
    const cx = contentOffsetX + bbox.left + shiftX + bbox.width * 0.5;
    const cy = contentOffsetY + bbox.top + bbox.height * 0.5;
    const [a, b, c, d] = xform;
    ctx.save();
    try {
      ctx.translate(cx, cy);
      ctx.transform(a, b, c, d, 0, 0);
      drawBox(-ow * 0.5, -oh * 0.5, ow, oh);
    } finally {
      ctx.restore();
    }
    return;
  }

  const rects = getElementVisibleRects(el, p, isHr);
  if (rects.length === 0) return;

  for (const r of rects) {
    drawBox(contentOffsetX + r.left + shiftX, contentOffsetY + r.top, r.width, r.height);
  }
}

function parseAxisPosition(token: string | undefined, containerSpan: number, contentSpan: number): number {
  if (!token || token === "center") return 0.5;
  if (token === "left" || token === "top") return 0;
  if (token === "right" || token === "bottom") return 1;
  if (token.endsWith("%")) {
    const pct = Number.parseFloat(token);
    return Number.isFinite(pct) ? pct / 100 : 0.5;
  }
  const px = Number.parseFloat(token);
  const diff = containerSpan - contentSpan;
  if (Number.isFinite(px) && Math.abs(diff) > 0.001) return px / diff;
  return 0.5;
}

function paintMediaElement(el: Element, cs: CSSStyleDeclaration, p: PaintContext): void {
  const tag = el.tagName?.toUpperCase() ?? "";
  const isImg = tag === "IMG";
  const isCanvas = tag === "CANVAS";
  const isSvgImage = tag === "IMAGE" && el.namespaceURI === SVG_NS;
  if (!isImg && !isCanvas && !isSvgImage) return;

  const rects = getElementVisibleRects(el, p, true);
  if (rects.length === 0) return;

  const r = rects[0];
  const padLeft = parsePx(cs.paddingLeft) + parsePx(cs.borderLeftWidth);
  const padRight = parsePx(cs.paddingRight) + parsePx(cs.borderRightWidth);
  const padTop = parsePx(cs.paddingTop) + parsePx(cs.borderTopWidth);
  const padBottom = parsePx(cs.paddingBottom) + parsePx(cs.borderBottomWidth);
  const x = p.contentOffsetX + r.left + p.shiftX + padLeft;
  const y = p.contentOffsetY + r.top + padTop;
  const w = r.width - padLeft - padRight;
  const h = r.height - padTop - padBottom;
  if (!(w > 0.5 && h > 0.5)) return;

  const { ctx } = p;
  if (typeof ctx.drawImage !== "function") return;

  try {
    if (isSvgImage) {
      ctx.drawImage(el as unknown as CanvasImageSource, x, y, w, h);
      return;
    }

    let natW = 0;
    let natH = 0;
    if (isImg) {
      const img = el as HTMLImageElement;
      if (img.complete === false) return;
      natW = img.naturalWidth || img.width || 0;
      natH = img.naturalHeight || img.height || 0;
    } else {
      const c = el as HTMLCanvasElement;
      natW = c.width || 0;
      natH = c.height || 0;
    }
    if (!(natW > 0 && natH > 0)) return;

    const source = el as unknown as CanvasImageSource;
    const rawFit = (cs.objectFit || "fill").trim().toLowerCase();
    const fit = rawFit === "scale-down" ? (natW > w || natH > h ? "contain" : "none") : rawFit;
    const posTokens = (cs.objectPosition || "50% 50%").trim().split(/\s+/);

    if (fit === "contain") {
      const scale = Math.min(w / natW, h / natH);
      const dw = natW * scale;
      const dh = natH * scale;
      const posX = parseAxisPosition(posTokens[0], w, dw);
      const posY = parseAxisPosition(posTokens[1] ?? posTokens[0], h, dh);
      ctx.drawImage(source, x + (w - dw) * posX, y + (h - dh) * posY, dw, dh);
    } else if (fit === "cover") {
      const scale = Math.max(w / natW, h / natH);
      const sw = w / scale;
      const sh = h / scale;
      const posX = parseAxisPosition(posTokens[0], natW, sw);
      const posY = parseAxisPosition(posTokens[1] ?? posTokens[0], natH, sh);
      const sx = Math.max(0, Math.min(natW - sw, (natW - sw) * posX));
      const sy = Math.max(0, Math.min(natH - sh, (natH - sh) * posY));
      ctx.drawImage(source, sx, sy, sw, sh, x, y, w, h);
    } else if (fit === "none") {
      const posX = parseAxisPosition(posTokens[0], w, natW);
      const posY = parseAxisPosition(posTokens[1] ?? posTokens[0], h, natH);
      ctx.save();
      try {
        ctx.beginPath();
        ctx.rect(x, y, w, h);
        ctx.clip();
        ctx.drawImage(source, x + (w - natW) * posX, y + (h - natH) * posY, natW, natH);
      } finally {
        ctx.restore();
      }
    } else {
      ctx.drawImage(source, x, y, w, h);
    }
  } catch {
    // Ignore cross-origin, broken, or unsupported image sources.
  }
}

function applyTextTransform(text: string, transform: string | undefined): string {
  if (!transform || transform === "none") return text;
  if (transform === "uppercase") return text.toUpperCase();
  if (transform === "lowercase") return text.toLowerCase();
  if (transform === "capitalize") return text.replace(/\b\w/g, (ch) => ch.toUpperCase());
  return text;
}

function isPreservedWhiteSpace(whiteSpace: string): boolean {
  return whiteSpace === "pre" || whiteSpace === "pre-wrap" || whiteSpace === "break-spaces";
}

function normalizeWhitespace(
  text: string,
  whiteSpace: string,
  trimLeading: boolean,
  trimTrailing: boolean,
): string {
  let out = text.replace(/\r\n?/g, "\n");
  if (isPreservedWhiteSpace(whiteSpace)) {
    out = out.replace(/\n+$/g, "").replace(/\t/g, "    ");
    return out;
  }
  if (whiteSpace === "pre-line") {
    out = out.replace(/[ \t\f\v]+/g, " ").replace(/\n+$/g, "");
  } else {
    out = out.replace(/[\t\n\f\r ]+/g, " ");
  }
  if (trimLeading) out = out.replace(/^ +/, "");
  if (trimTrailing) out = out.replace(/ +$/, "");
  return out;
}

function buildFontString(cs: CSSStyleDeclaration): string {
  const style = cs.fontStyle && cs.fontStyle !== "normal" ? cs.fontStyle : "";
  const variant =
    cs.fontVariantCaps === "small-caps" || cs.fontVariant === "small-caps" ? "small-caps" : "";
  const weight = cs.fontWeight && cs.fontWeight !== "normal" && cs.fontWeight !== "400" ? cs.fontWeight : "";
  const stretch =
    cs.fontStretch && cs.fontStretch !== "normal" && cs.fontStretch !== "100%" ? cs.fontStretch : "";
  const size = cs.fontSize || "16px";
  const family = cs.fontFamily || "serif";
  return [style, variant, weight, stretch, size, family].filter(Boolean).join(" ");
}

function readElementLang(el: Element | null | undefined): string {
  if (!el || typeof el.getAttribute !== "function") return "";
  const raw = el.getAttribute("lang") || el.getAttribute("xml:lang") || "";
  return raw.trim();
}

function resolveInheritedLang(el: Element | null, doc: Document): string {
  let cur: Element | null = el;
  while (cur) {
    const lang = readElementLang(cur);
    if (lang) return lang;
    cur = cur.parentElement;
  }
  return readElementLang(doc.documentElement);
}

function setFontIfChanged(p: PaintContext, font: string): void {
  if (p.lastFont !== font) {
    p.ctx.font = font;
    p.lastFont = font;
  }
}

function setLangIfChanged(p: PaintContext, lang: string): void {
  const target = lang || "inherit";
  if (p.lastLang !== target) {
    p.lastLang = target;
    if ("lang" in p.ctx) {
      try {
        p.ctx.lang = target;
      } catch {
        // Unsupported in this engine.
      }
    }
  }
}

function hasTextDecoration(cs: ExtendedStyle): boolean {
  const deco = cs.textDecorationLine || cs.textDecoration || "";
  return Boolean(
    deco &&
      deco !== "none" &&
      (deco.includes("underline") || deco.includes("line-through") || deco.includes("overline")),
  );
}

function drawTextDecorations(
  ctx: CanvasRenderingContext2D,
  cs: ExtendedStyle,
  x: number,
  topY: number,
  baselineY: number,
  width: number,
  height: number,
  fontSizePx: number,
  vertical: boolean,
): void {
  if (!hasTextDecoration(cs)) return;
  const deco = cs.textDecorationLine || cs.textDecoration || "";
  const underline = deco.includes("underline");
  const lineThrough = deco.includes("line-through");
  const overline = deco.includes("overline");

  const thickness = Math.max(1, fontSizePx / 15);
  const color = isVisibleColor(cs.textDecorationColor) ? cs.textDecorationColor : (cs.color || "#000");
  ctx.fillStyle = color;

  if (vertical) {
    const isRl = (cs.writingMode || "").includes("rl");
    if (underline) {
      const ux = isRl ? x + width - thickness : x;
      ctx.fillRect(ux, topY, thickness, height);
    }
    if (lineThrough) {
      ctx.fillRect(x + (width - thickness) * 0.5, topY, thickness, height);
    }
    if (overline) {
      const ox = isRl ? x : x + width - thickness;
      ctx.fillRect(ox, topY, thickness, height);
    }
    return;
  }

  if (underline) {
    ctx.fillRect(x, baselineY + Math.max(1, fontSizePx * 0.12), width, thickness);
  }
  if (lineThrough) {
    ctx.fillRect(x, topY + height * 0.52, width, thickness);
  }
  if (overline) {
    ctx.fillRect(x, topY + 0.5, width, thickness);
  }
}

function countLoadedFonts(doc: Document): number {
  const fonts = doc.fonts;
  if (!fonts || typeof fonts[Symbol.iterator] !== "function") return 0;
  let loaded = 0;
  for (const face of fonts) {
    if (face?.status === "loaded") loaded++;
  }
  return loaded;
}

function measureBlinkBaseline(
  p: PaintContext,
  cs: ExtendedStyle,
  fontKey: string,
  fontSizePx: number,
  isCjk: boolean,
  lang: string,
): BlinkBaselineMetrics | null {
  const { doc } = p;
  const body = doc.body;
  if (!body || typeof doc.createElement !== "function" || typeof doc.createRange !== "function") {
    return null;
  }
  let docCache = blinkBaselineCacheByDoc.get(doc);
  if (!docCache) {
    docCache = new Map();
    blinkBaselineCacheByDoc.set(doc, docCache);
  }
  const fontStatus = doc.fonts?.status ?? "";
  const fontCount = doc.fonts?.size ?? 0;
  const loadedCount = countLoadedFonts(doc);
  const cacheKey = `${fontKey}|${lang}|${isCjk ? "1" : "0"}|${fontStatus}|${fontCount}|${loadedCount}`;
  if (docCache.has(cacheKey)) {
    return docCache.get(cacheKey) ?? null;
  }

  let result: BlinkBaselineMetrics | null = null;
  const probe = doc.createElement("span");
  probe.setAttribute("data-reader-flip-layer", "1");
  probe.setAttribute("aria-hidden", "true");
  if (lang) probe.setAttribute("lang", lang);
  probe.style.cssText =
    "position:fixed;left:-99999px;top:0;visibility:hidden;pointer-events:none;white-space:nowrap;line-height:normal;padding:0;margin:0;border:0;writing-mode:horizontal-tb";
  probe.style.fontStyle = cs.fontStyle || "normal";
  probe.style.fontWeight = cs.fontWeight || "400";
  probe.style.fontSize = cs.fontSize || "16px";
  probe.style.fontFamily = cs.fontFamily || "serif";
  if (cs.fontVariantCaps && cs.fontVariantCaps !== "normal") {
    probe.style.fontVariantCaps = cs.fontVariantCaps;
  }
  if (cs.fontStretch && cs.fontStretch !== "normal" && cs.fontStretch !== "100%") {
    probe.style.fontStretch = cs.fontStretch;
  }

  const strut = doc.createElement("span");
  strut.style.cssText = "display:inline-block;width:0;height:0;vertical-align:baseline";
  const sampleNode = doc.createTextNode(isCjk ? "中" : "Hg");
  probe.appendChild(strut);
  probe.appendChild(sampleNode);

  try {
    body.appendChild(probe);
    const range = doc.createRange();
    range.selectNodeContents(sampleNode);
    const textRect = typeof range.getBoundingClientRect === "function" ? range.getBoundingClientRect() : null;
    const strutRect = typeof strut.getBoundingClientRect === "function" ? strut.getBoundingClientRect() : null;
    if (
      textRect &&
      strutRect &&
      Number.isFinite(textRect.top) &&
      Number.isFinite(textRect.height) &&
      Number.isFinite(strutRect.top) &&
      textRect.height > 1
    ) {
      const ascent = strutRect.top - textRect.top;
      if (Number.isFinite(ascent) && ascent > 0 && ascent <= textRect.height + 2) {
        let emDashReplacement: string | null = null;
        let verticalXAdjust = 0;
        let verticalYAdjust = 0;
        let hasVerticalCornerForms = false;
        let hasVerticalBracketForms = false;
        let hasVerticalEllipsisForms = false;
        if (isCjk && typeof p.ctx.measureText === "function" && Number.isFinite(textRect.width) && textRect.width > 1) {
          const canvasEmW = p.ctx.measureText("\u2014\u2014").width;
          if (Number.isFinite(canvasEmW) && canvasEmW > 0) {
            sampleNode.data = "\u2014\u2014";
            range.selectNodeContents(sampleNode);
            const dashRect = range.getBoundingClientRect();
            const blinkEmW = dashRect?.width ?? 0;
            const shrink = blinkEmW - canvasEmW;
            // Only substitute when Blink clearly rendered a full-width CJK 2-em dash while
            // Canvas 2D fell back to a notably narrower Latin glyph, AND U+2500 matches Blink
            // tightly. Author/custom fonts that render their own U+2014 stay 100% untouched.
            if (
              Number.isFinite(blinkEmW) &&
              blinkEmW >= textRect.width * 1.85 &&
              shrink > Math.max(0.8, fontSizePx * 0.06)
            ) {
              const canvasBoxW = p.ctx.measureText("\u2500\u2500").width;
              if (Number.isFinite(canvasBoxW) && Math.abs(blinkEmW - canvasBoxW) <= 0.35) {
                emDashReplacement = "\u2500";
              }
            }
          }

          const prevAlign = p.ctx.textAlign;
          const prevBase = p.ctx.textBaseline;
          try {
            p.ctx.textAlign = "center";
            p.ctx.textBaseline = "alphabetic";
            const mAlpha = p.ctx.measureText("中");
            p.ctx.textBaseline = "middle";
            const mMid = p.ctx.measureText("中");
            if (
              typeof mMid.actualBoundingBoxAscent === "number" &&
              typeof mMid.actualBoundingBoxDescent === "number"
            ) {
              const rawY = (mMid.actualBoundingBoxAscent - mMid.actualBoundingBoxDescent) * 0.5;
              if (Number.isFinite(rawY) && Math.abs(rawY) < fontSizePx * 0.4) {
                verticalYAdjust = rawY;
              }
            }
            if (
              typeof mAlpha.actualBoundingBoxAscent === "number" &&
              typeof mAlpha.actualBoundingBoxDescent === "number"
            ) {
              const cjkInkMid = (mAlpha.actualBoundingBoxAscent - mAlpha.actualBoundingBoxDescent) * 0.5;
              const priHalf = (ascent - (textRect.height - ascent)) * 0.5;
              const rawX = cjkInkMid + fontSizePx * 0.015 - priHalf;
              if (Number.isFinite(rawX) && rawX > 0.35 && rawX < fontSizePx * 0.35) {
                verticalXAdjust = rawX;
              }
            }
            const mCorner = p.ctx.measureText("\uFE11");
            hasVerticalCornerForms =
              typeof mCorner.actualBoundingBoxAscent === "number" &&
              typeof mCorner.actualBoundingBoxDescent === "number" &&
              typeof mCorner.actualBoundingBoxLeft === "number" &&
              typeof mCorner.actualBoundingBoxRight === "number" &&
              mCorner.width > 0 &&
              mCorner.actualBoundingBoxAscent > mCorner.actualBoundingBoxDescent + fontSizePx * 0.15 &&
              mCorner.actualBoundingBoxRight > mCorner.actualBoundingBoxLeft + fontSizePx * 0.15;

            const mBrk = p.ctx.measureText("\uFE41");
            hasVerticalBracketForms =
              typeof mBrk.actualBoundingBoxAscent === "number" &&
              typeof mBrk.actualBoundingBoxDescent === "number" &&
              mBrk.width > 0 &&
              mBrk.actualBoundingBoxDescent > mBrk.actualBoundingBoxAscent + fontSizePx * 0.15;

            // Only substitute CJK vertical ellipsis/em-dash forms when Blink itself renders U+2026
            // with a CJK centered ellipsis (not a Latin primary font's baseline dots rotated sideways).
            if (hasVerticalBracketForms && verticalXAdjust === 0) {
              p.ctx.textBaseline = "alphabetic";
              const mEll = p.ctx.measureText("\u2026");
              hasVerticalEllipsisForms =
                typeof mEll.actualBoundingBoxDescent === "number" &&
                mEll.actualBoundingBoxDescent < -fontSizePx * 0.15;
            }
          } finally {
            p.ctx.textAlign = prevAlign;
            p.ctx.textBaseline = prevBase;
          }
        }
        result = {
          ascent,
          height: textRect.height,
          emDashReplacement,
          verticalXAdjust,
          verticalYAdjust,
          hasVerticalCornerForms,
          hasVerticalBracketForms,
          hasVerticalEllipsisForms,
        };
      }
    }
  } catch {
    result = null;
  } finally {
    probe.remove();
  }

  if (docCache.size >= MAX_BASELINE_CACHE_PER_DOC) {
    const oldest = docCache.keys().next().value;
    if (oldest !== undefined) docCache.delete(oldest);
  }
  docCache.set(cacheKey, result);
  return result;
}

function splitGraphemes(text: string): string[] {
  const seg = getGraphemeSegmenter();
  if (seg) {
    const out: string[] = [];
    for (const s of seg.segment(text)) out.push(s.segment);
    return out;
  }
  return Array.from(text);
}

function fillHorizontalSegment(
  ctx: CanvasSpacingContext,
  text: string,
  x: number,
  baselineY: number,
  targetWidth: number,
  fontSizePx: number,
  baseLetterSpacing: number,
  baseWordSpacing: number,
  justifyLine: boolean,
  premeasuredWidth?: number,
): void {
  if (!text) return;
  let appliedWordSpacing = false;
  let appliedLetterSpacing = false;
  try {
    if (Math.abs(baseLetterSpacing) > 0.01 && "letterSpacing" in ctx) {
      try {
        ctx.letterSpacing = `${baseLetterSpacing.toFixed(2)}px`;
        appliedLetterSpacing = true;
      } catch {
        // Unsupported in this engine.
      }
    }
    if (Math.abs(baseWordSpacing) > 0.01 && "wordSpacing" in ctx) {
      try {
        ctx.wordSpacing = `${baseWordSpacing.toFixed(2)}px`;
        appliedWordSpacing = true;
      } catch {
        // Unsupported in this engine.
      }
    }

    const measuredWidth =
      premeasuredWidth ??
      (typeof ctx.measureText === "function" ? ctx.measureText(text).width : 0);
    if (typeof measuredWidth === "number" && measuredWidth > 0) {
      const deficit = targetWidth - measuredWidth;
      if (justifyLine && deficit > 0.5 && deficit < targetWidth * 0.45) {
        const spaceMatches = text.match(/ /g);
        const spaceCount = spaceMatches ? spaceMatches.length : 0;
        if (spaceCount > 0 && "wordSpacing" in ctx) {
          const extra = Math.min(fontSizePx * 1.2, deficit / spaceCount);
          try {
            ctx.wordSpacing = `${(baseWordSpacing + extra).toFixed(2)}px`;
            appliedWordSpacing = true;
          } catch {
            // Unsupported in this engine.
          }
        } else if (text.length > 1 && "letterSpacing" in ctx) {
          const gaps = Math.max(1, Array.from(text).length - 1);
          const extra = Math.min(fontSizePx * 0.35, deficit / gaps);
          try {
            ctx.letterSpacing = `${(baseLetterSpacing + extra).toFixed(2)}px`;
            appliedLetterSpacing = true;
          } catch {
            // Unsupported in this engine.
          }
        }
      } else if (
        text.length > 1 &&
        "letterSpacing" in ctx &&
        ((justifyLine && deficit < -0.5 && deficit > -targetWidth * 0.15) ||
          (!justifyLine && deficit < -0.8 && deficit > -targetWidth * 0.12))
      ) {
        const gaps = Math.max(1, Array.from(text).length - 1);
        const extra = Math.max(-fontSizePx * 0.12, deficit / gaps);
        try {
          ctx.letterSpacing = `${(baseLetterSpacing + extra).toFixed(2)}px`;
          appliedLetterSpacing = true;
        } catch {
          // Unsupported in this engine.
        }
      }
    }
    ctx.fillText(text, x, baselineY);
  } finally {
    if (appliedWordSpacing) {
      try {
        ctx.wordSpacing = "0px";
      } catch {
        // Ignore reset failure.
      }
    }
    if (appliedLetterSpacing) {
      try {
        ctx.letterSpacing = "0px";
      } catch {
        // Ignore reset failure.
      }
    }
  }
}

interface TrimmedPunctItem {
  readonly idx: number;
  readonly ch: string;
  readonly pb: BoxRect;
  readonly cw: number;
  readonly isOpen: boolean;
}

function drawHorizontalLine(
  p: PaintContext,
  text: string,
  rect: BoxRect,
  cs: ExtendedStyle,
  fontSizePx: number,
  justifyLine: boolean,
  lang: string,
  sourceSlice?: {
    readonly textNode: Text;
    readonly start: number;
    readonly end: number;
    readonly whiteSpace: string;
    readonly trimLead: boolean;
    readonly trimTrail: boolean;
    readonly textTransform: string;
  },
): void {
  if (!text) return;
  const { ctx, shiftX, contentOffsetX, contentOffsetY } = p;
  const x = contentOffsetX + rect.left + shiftX;
  const topY = contentOffsetY + rect.top;

  const baseLetterSpacing =
    cs.letterSpacing && cs.letterSpacing !== "normal" ? parsePx(cs.letterSpacing) : 0;
  const baseWordSpacing =
    cs.wordSpacing && cs.wordSpacing !== "normal" ? parsePx(cs.wordSpacing) : 0;

  ctx.textAlign = "left";
  ctx.textBaseline = "alphabetic";
  ctx.fillStyle = cs.color || "#000";

  const isCjk =
    CJK_BASELINE_RE.test(text) ||
    (CJK_LANG_RE.test(lang) && CJK_SHARED_PUNCT_RE.test(text));
  const calibrated = measureBlinkBaseline(p, cs, p.lastFont, fontSizePx, isCjk, lang);
  const applyEmDash = (s: string): string =>
    calibrated?.emDashReplacement && s.includes("\u2014")
      ? s.replace(/\u2014/g, calibrated.emDashReplacement)
      : s;
  const renderText = applyEmDash(text);

  let appliedBaseSpacingForMeasure = false;
  if (Math.abs(baseLetterSpacing) > 0.01 && "letterSpacing" in ctx) {
    try {
      ctx.letterSpacing = `${baseLetterSpacing.toFixed(2)}px`;
      appliedBaseSpacingForMeasure = true;
    } catch {
      // Unsupported in this engine.
    }
  }
  const metrics = typeof ctx.measureText === "function" ? ctx.measureText(renderText) : undefined;
  if (appliedBaseSpacingForMeasure) {
    try {
      ctx.letterSpacing = "0px";
    } catch {
      // Ignore reset failure.
    }
  }

  let baselineY = topY + rect.height * 0.82;
  if (calibrated) {
    const extraHeight = rect.height - calibrated.height;
    const halfLeading =
      extraHeight > fontSizePx * 0.25 ? Math.min(extraHeight * 0.5, fontSizePx * 0.5) : 0;
    baselineY = topY + calibrated.ascent + halfLeading;
  } else {
    const fontAscent = metrics?.fontBoundingBoxAscent;
    const fontDescent = metrics?.fontBoundingBoxDescent;
    const hasFontAscent = typeof fontAscent === "number" && Number.isFinite(fontAscent) && fontAscent > 0;
    const hasFontDescent = typeof fontDescent === "number" && Number.isFinite(fontDescent) && fontDescent >= 0;
    const rawHalfLeading =
      hasFontAscent && hasFontDescent && rect.height > fontAscent + fontDescent
        ? (rect.height - (fontAscent + fontDescent)) * 0.5
        : 0;
    const halfLeading = Math.min(rawHalfLeading, fontSizePx * 0.5);
    const ascent = hasFontAscent ? fontAscent + halfLeading : rect.height * 0.82;
    baselineY = topY + ascent;
  }

  // Distribute `<rt>` furigana according to `ruby-align` (Blink defaults to `space-around`).
  if (
    cs.display === "ruby-text" &&
    metrics &&
    typeof metrics.width === "number" &&
    metrics.width > 0 &&
    rect.width - metrics.width > 0.6 &&
    rect.width - metrics.width < rect.width * 0.75
  ) {
    const deficit = rect.width - metrics.width;
    const rubyAlign = (cs.rubyAlign || "space-around").trim().toLowerCase();
    const graphemes = splitGraphemes(renderText);
    if (rubyAlign === "center" || graphemes.length === 1) {
      ctx.fillText(renderText, x + (rubyAlign === "start" ? 0 : deficit * 0.5), baselineY);
    } else if (rubyAlign === "start") {
      ctx.fillText(renderText, x, baselineY);
    } else {
      const gap = rubyAlign === "space-between" ? deficit / (graphemes.length - 1) : deficit / graphemes.length;
      let cursor = x + (rubyAlign === "space-between" ? 0 : gap * 0.5);
      for (const g of graphemes) {
        ctx.fillText(g, cursor, baselineY);
        cursor += ctx.measureText(g).width + gap;
      }
    }
    drawTextDecorations(ctx, cs, x, topY, baselineY, rect.width, rect.height, fontSizePx, false);
    return;
  }

  // Chromium enables `text-spacing-trim: normal` (CJK fullwidth punctuation trimming) in Blink
  // DOM, whereas Canvas 2D draws untrimmed fullwidth advances. Split only around punctuation
  // characters that Blink actually trimmed to ~half-width so normal lines stay on the 1-call path.
  if (
    sourceSlice &&
    p.probeRange &&
    typeof p.probeRange.getBoundingClientRect === "function" &&
    typeof ctx.measureText === "function" &&
    sourceSlice.textTransform === "none" &&
    !isPreservedWhiteSpace(sourceSlice.whiteSpace) &&
    cs.textSpacingTrim !== "space-all"
  ) {
    const rawSlice = sourceSlice.textNode.data.slice(sourceSlice.start, sourceSlice.end);
    if (TRIM_CJK_PUNCT_RE.test(rawSlice)) {
      const trimmed: TrimmedPunctItem[] = [];
      for (let i = 0; i < rawSlice.length; i++) {
        const ch = rawSlice[i];
        if (!TRIM_CJK_PUNCT_RE.test(ch)) continue;
        p.probeRange.setStart(sourceSlice.textNode, sourceSlice.start + i);
        p.probeRange.setEnd(sourceSlice.textNode, sourceSlice.start + i + 1);
        const pb = toBoxRect(p.probeRange.getBoundingClientRect());
        if (
          !pb ||
          Math.abs(pb.top - rect.top) > fontSizePx ||
          pb.left < rect.left - 1.5 ||
          pb.right > rect.right + 1.5
        ) {
          continue;
        }
        const cw = ctx.measureText(ch).width;
        if (cw > 1 && pb.width < cw * 0.72) {
          trimmed.push({ idx: i, ch, pb, cw, isOpen: OPENING_CJK_PUNCT_RE.test(ch) });
        }
      }
      if (trimmed.length > 0) {
        let segStart = 0;
        const paintSubSlice = (from: number, to: number): void => {
          if (from >= to) return;
          const sub = applyEmDash(
            normalizeWhitespace(
              rawSlice.slice(from, to),
              sourceSlice.whiteSpace,
              from === 0 && sourceSlice.trimLead,
              to === rawSlice.length && sourceSlice.trimTrail,
            ),
          );
          if (!sub) return;
          p.probeRange!.setStart(sourceSlice.textNode, sourceSlice.start + from);
          p.probeRange!.setEnd(sourceSlice.textNode, sourceSlice.start + to);
          const subBox = unionRects(getRangeRects(p.probeRange!));
          if (!subBox) return;
          fillHorizontalSegment(
            ctx,
            sub,
            contentOffsetX + subBox.left + shiftX,
            baselineY,
            subBox.width,
            fontSizePx,
            baseLetterSpacing,
            baseWordSpacing,
            justifyLine,
          );
        };
        for (const item of trimmed) {
          paintSubSlice(segStart, item.idx);
          const drawX = contentOffsetX + (item.isOpen ? item.pb.right - item.cw : item.pb.left) + shiftX;
          ctx.fillText(item.ch, drawX, baselineY);
          segStart = item.idx + 1;
        }
        paintSubSlice(segStart, rawSlice.length);
        drawTextDecorations(ctx, cs, x, topY, baselineY, rect.width, rect.height, fontSizePx, false);
        return;
      }
    }
  }

  fillHorizontalSegment(
    ctx,
    renderText,
    x,
    baselineY,
    rect.width,
    fontSizePx,
    baseLetterSpacing,
    baseWordSpacing,
    justifyLine,
    metrics?.width,
  );
  drawTextDecorations(ctx, cs, x, topY, baselineY, rect.width, rect.height, fontSizePx, false);
}

function shouldTrimLeadingSpace(
  raw: string,
  textNode: Text,
  lineRect: BoxRect,
  probeRange: Range,
  whiteSpace: string,
): boolean {
  if (isPreservedWhiteSpace(whiteSpace)) return false;
  let firstNonWs = 0;
  while (firstNonWs < raw.length && isCollapsibleSpace(raw.charCodeAt(firstNonWs))) {
    firstNonWs++;
  }
  if (firstNonWs === 0) return false;
  try {
    probeRange.setStart(textNode, 0);
    probeRange.setEnd(textNode, firstNonWs);
    const leadBox = typeof probeRange.getBoundingClientRect === "function"
      ? toBoxRect(probeRange.getBoundingClientRect())
      : null;
    if (!leadBox) return true;
    return leadBox.width < 0.5 || leadBox.width >= lineRect.width - 0.5;
  } catch {
    return true;
  }
}

function shouldTrimTrailingSpace(
  raw: string,
  textNode: Text,
  lineRect: BoxRect,
  probeRange: Range,
  whiteSpace: string,
): boolean {
  if (isPreservedWhiteSpace(whiteSpace)) return false;
  let lastNonWs = raw.length;
  while (lastNonWs > 0 && isCollapsibleSpace(raw.charCodeAt(lastNonWs - 1))) {
    lastNonWs--;
  }
  if (lastNonWs === raw.length) return false;
  try {
    probeRange.setStart(textNode, lastNonWs);
    probeRange.setEnd(textNode, raw.length);
    const trailBox = typeof probeRange.getBoundingClientRect === "function"
      ? toBoxRect(probeRange.getBoundingClientRect())
      : null;
    if (!trailBox) return true;
    return trailBox.width < 0.5 || trailBox.width >= lineRect.width - 0.5;
  } catch {
    return true;
  }
}

function hasNonWhitespaceAfter(raw: string, index: number): boolean {
  for (let i = index; i < raw.length; i++) {
    if (!isCollapsibleSpace(raw.charCodeAt(i))) return true;
  }
  return false;
}

function paintVerticalText(
  textNode: Text,
  raw: string,
  cs: ExtendedStyle,
  fontSizePx: number,
  lang: string,
  p: PaintContext,
): void {
  const { ctx, fullRange, probeRange, shiftX, contentOffsetX, contentOffsetY, contentWidth, contentHeight } = p;
  if (!fullRange || !probeRange) return;

  const writingMode = cs.writingMode || "vertical-rl";
  const isVerticalRl = writingMode === "vertical-rl" || writingMode === "sideways-rl";
  const textOrientation = cs.textOrientation || "mixed";
  const whiteSpace = cs.whiteSpace || "normal";
  const textTransform = cs.textTransform || "none";

  ctx.fillStyle = cs.color || "#000";

  const calibrated = measureBlinkBaseline(p, cs, p.lastFont, fontSizePx, true, lang);
  const cjkXAdjust = isVerticalRl ? (calibrated?.verticalXAdjust ?? 0) : -(calibrated?.verticalXAdjust ?? 0);
  const cjkYAdjust = calibrated?.verticalYAdjust ?? 0;

  if (cs.textCombineUpright && cs.textCombineUpright !== "none") {
    const rects = getRangeRects(fullRange);
    const box = unionRects(rects);
    if (!box || !isRectVisible(box, shiftX, contentWidth, contentHeight)) return;
    const text = applyTextTransform(normalizeWhitespace(raw, whiteSpace, true, true), textTransform);
    if (!text) return;
    const cx = contentOffsetX + box.left + shiftX + box.width * 0.5;
    const tcyBaselineY =
      contentOffsetY +
      box.top +
      (calibrated
        ? calibrated.ascent - Math.max(0, (calibrated.height - box.height) * 0.5)
        : box.height * 0.85);
    ctx.save();
    try {
      ctx.translate(cx, tcyBaselineY);
      ctx.textAlign = "center";
      ctx.textBaseline = "alphabetic";
      const measured = typeof ctx.measureText === "function" ? ctx.measureText(text).width : 0;
      const maxSpan = Math.min(box.width, fontSizePx * 1.15);
      if (measured > maxSpan * 1.05 && maxSpan > 0) {
        ctx.scale(maxSpan / measured, 1);
      }
      ctx.fillText(text, 0, 0);
    } finally {
      ctx.restore();
    }
    return;
  }

  const rotateAngle = writingMode === "sideways-lr" ? -Math.PI / 2 : Math.PI / 2;
  const forceSideways = writingMode.startsWith("sideways-") || textOrientation === "sideways";
  const textAlign = cs.textAlign || "";
  const hasVerticalExpand =
    textAlign === "justify" ||
    textAlign === "justify-all" ||
    (cs.letterSpacing && cs.letterSpacing !== "normal" && parsePx(cs.letterSpacing) > 0.1);

  const drawGrapheme = (segment: string, start: number, end: number): void => {
    if (!segment || /^\s+$/.test(segment)) return;
    probeRange.setStart(textNode, start);
    probeRange.setEnd(textNode, end);
    const box = typeof probeRange.getBoundingClientRect === "function"
      ? toBoxRect(probeRange.getBoundingClientRect())
      : null;
    if (!box || !isRectVisible(box, shiftX, contentWidth, contentHeight)) return;

    const ch = applyTextTransform(segment, textTransform);
    const baseCx = contentOffsetX + box.left + shiftX + box.width * 0.5;
    const isAscii = ASCII_PRINTABLE_RE.test(ch);
    const isLatinEllipsisDash =
      Boolean(VERTICAL_ELLIPSIS_DASH_FORM_MAP[ch]) && !calibrated?.hasVerticalEllipsisForms;
    const cx = isAscii || isLatinEllipsisDash ? baseCx : baseCx + cjkXAdjust;

    // Blink trims vertical punctuation advances to ~0.5em (`text-spacing-trim: normal`), and
    // appends justify/letter-spacing after the glyph (`box.height > fontSizePx`). Anchor to the
    // true 1em glyph cell rather than the expanded/trimmed advance midpoint.
    let cy = contentOffsetY + box.top + box.height * 0.5;
    if (!isAscii && !forceSideways) {
      if (box.height < fontSizePx * 0.72) {
        if (OPENING_CJK_PUNCT_RE.test(ch)) {
          cy = contentOffsetY + box.bottom - fontSizePx * 0.5;
        } else if (CLOSING_CJK_PUNCT_RE.test(ch)) {
          cy = contentOffsetY + box.top + fontSizePx * 0.5;
        }
      } else if (hasVerticalExpand && box.height > fontSizePx && box.height < fontSizePx * 1.4) {
        cy = contentOffsetY + box.top + fontSizePx * 0.5;
      }
    }

    if (!forceSideways) {
      const vCorner = isVerticalRl && calibrated?.hasVerticalCornerForms ? VERTICAL_CORNER_FORM_MAP[ch] : undefined;
      if (vCorner) {
        ctx.textAlign = "center";
        ctx.textBaseline = "middle";
        ctx.fillText(vCorner, cx, cy + cjkYAdjust);
        return;
      }
      const vBracket = calibrated?.hasVerticalBracketForms ? VERTICAL_BRACKET_FORM_MAP[ch] : undefined;
      if (vBracket) {
        ctx.textAlign = "center";
        ctx.textBaseline = "middle";
        ctx.fillText(vBracket, cx, cy + cjkYAdjust);
        return;
      }
      const vEllDash = calibrated?.hasVerticalEllipsisForms ? VERTICAL_ELLIPSIS_DASH_FORM_MAP[ch] : undefined;
      if (vEllDash) {
        ctx.textAlign = "center";
        ctx.textBaseline = "middle";
        ctx.fillText(vEllDash, cx, cy + cjkYAdjust);
        return;
      }
      if (VERTICAL_WAVE_DASH_RE.test(ch)) {
        ctx.save();
        try {
          ctx.translate(cx, cy);
          ctx.scale(1, -1);
          ctx.rotate(rotateAngle);
          ctx.textAlign = "center";
          ctx.textBaseline = "middle";
          ctx.fillText(ch, 0, cjkYAdjust);
        } finally {
          ctx.restore();
        }
        return;
      }
    }

    const shouldRotate =
      forceSideways ||
      (textOrientation !== "upright" && isAscii) ||
      VERTICAL_ROTATE_CJK_RE.test(ch);

    if (shouldRotate) {
      ctx.save();
      try {
        ctx.translate(cx, cy);
        ctx.rotate(rotateAngle);
        ctx.textAlign = "center";
        ctx.textBaseline = "middle";
        ctx.fillText(ch, 0, isAscii || isLatinEllipsisDash ? 0 : cjkYAdjust);
      } finally {
        ctx.restore();
      }
    } else {
      let drawX = cx;
      let drawY = cy + cjkYAdjust;
      if (isVerticalRl && CORNER_PUNCT_RE.test(ch)) {
        // Fallback for fonts without U+FE10-FE12 or U+FF0E (`．`): mirror bottom-left ink to top-right.
        ctx.textAlign = "center";
        ctx.textBaseline = "middle";
        const m = typeof ctx.measureText === "function" ? ctx.measureText(ch) : undefined;
        if (
          m &&
          typeof m.actualBoundingBoxLeft === "number" &&
          typeof m.actualBoundingBoxRight === "number" &&
          typeof m.actualBoundingBoxAscent === "number" &&
          typeof m.actualBoundingBoxDescent === "number" &&
          m.actualBoundingBoxLeft > m.actualBoundingBoxRight
        ) {
          const inkCx = (m.actualBoundingBoxRight - m.actualBoundingBoxLeft) * 0.5;
          const inkCy = (m.actualBoundingBoxDescent - m.actualBoundingBoxAscent) * 0.5;
          drawX -= inkCx * 1.85;
          drawY -= inkCy * 1.85;
        } else {
          drawX += 0.42 * fontSizePx;
          drawY -= 0.42 * fontSizePx;
        }
      } else if (isVerticalRl && SMALL_KANA_RE.test(ch)) {
        // Vertical Japanese (`vert`) positions small kana toward top-right of the 1em cell.
        drawX += 0.12 * fontSizePx;
        drawY -= 0.12 * fontSizePx;
      }
      ctx.textAlign = "center";
      ctx.textBaseline = "middle";
      ctx.fillText(ch, drawX, drawY);
    }
  };

  const segmenter = getGraphemeSegmenter();
  const canChunkCull = raw.length > 96 && typeof probeRange.getBoundingClientRect === "function";
  const CHUNK_SIZE = 64;
  let cachedChunkIndex = -1;
  let cachedChunkVisible = true;
  const isChunkVisible = (start: number): boolean => {
    if (!canChunkCull) return true;
    const chunkIndex = Math.floor(start / CHUNK_SIZE);
    if (chunkIndex === cachedChunkIndex) return cachedChunkVisible;
    cachedChunkIndex = chunkIndex;
    let cStart = chunkIndex * CHUNK_SIZE;
    let cEnd = Math.min(raw.length, cStart + CHUNK_SIZE);
    if (cStart > 0 && isLowSurrogate(raw.charCodeAt(cStart))) cStart++;
    if (cEnd < raw.length && isLowSurrogate(raw.charCodeAt(cEnd))) cEnd++;
    if (cStart >= cEnd) {
      cachedChunkVisible = false;
      return false;
    }
    probeRange.setStart(textNode, cStart);
    probeRange.setEnd(textNode, cEnd);
    const chunkBox = toBoxRect(probeRange.getBoundingClientRect());
    cachedChunkVisible = Boolean(chunkBox && isRectVisible(chunkBox, shiftX, contentWidth, contentHeight));
    return cachedChunkVisible;
  };
  if (segmenter) {
    for (const seg of segmenter.segment(raw)) {
      if (!isChunkVisible(seg.index)) continue;
      drawGrapheme(seg.segment, seg.index, seg.index + seg.segment.length);
    }
  } else {
    let idx = 0;
    for (const ch of raw) {
      const next = idx + ch.length;
      if (isChunkVisible(idx)) drawGrapheme(ch, idx, next);
      idx = next;
    }
  }

  if (hasTextDecoration(cs)) {
    const lineRects = getRangeRects(fullRange);
    for (const r of lineRects) {
      if (!isRectVisible(r, shiftX, contentWidth, contentHeight)) continue;
      drawTextDecorations(
        ctx,
        cs,
        contentOffsetX + r.left + shiftX,
        contentOffsetY + r.top,
        contentOffsetY + r.top,
        r.width,
        r.height,
        fontSizePx,
        true,
      );
    }
  }
}

function paintTextNode(textNode: Text, cs: ExtendedStyle, lang: string, p: PaintContext): void {
  const { fullRange, probeRange, shiftX, contentWidth, contentHeight } = p;
  if (!fullRange || !probeRange) return;

  const raw = textNode.data;
  if (!raw) return;

  const whiteSpace = cs.whiteSpace || "normal";
  const preserveWs = isPreservedWhiteSpace(whiteSpace);
  if (!preserveWs && /^\s*$/.test(raw)) return;

  fullRange.selectNodeContents(textNode);
  if (typeof fullRange.getBoundingClientRect !== "function") return;
  const coarse = toBoxRect(fullRange.getBoundingClientRect());
  if (!coarse || !isRectVisible(coarse, shiftX, contentWidth, contentHeight)) return;

  const fontSizePx = parsePx(cs.fontSize) || 16;
  setLangIfChanged(p, lang);
  setFontIfChanged(p, buildFontString(cs));

  const writingMode = cs.writingMode || "horizontal-tb";
  if (writingMode.startsWith("vertical-") || writingMode.startsWith("sideways-")) {
    paintVerticalText(textNode, raw, cs, fontSizePx, lang, p);
    return;
  }

  const rects = getRangeRects(fullRange);
  if (rects.length === 0) return;

  const textTransform = cs.textTransform || "none";
  const maxInlineGap = Math.max(8, Math.min(20, fontSizePx * 0.9));
  const textAlign = cs.textAlign || "";

  if (rects.length === 1 || isSingleVisualLine(rects, maxInlineGap)) {
    const lineBox = rects.length === 1 ? rects[0] : unionRects(rects);
    if (!lineBox || !isRectVisible(lineBox, shiftX, contentWidth, contentHeight)) return;
    const trimLead = shouldTrimLeadingSpace(raw, textNode, lineBox, probeRange, whiteSpace);
    const trimTrail = shouldTrimTrailingSpace(raw, textNode, lineBox, probeRange, whiteSpace);
    const text = applyTextTransform(normalizeWhitespace(raw, whiteSpace, trimLead, trimTrail), textTransform);
    drawHorizontalLine(
      p,
      text,
      lineBox,
      cs,
      fontSizePx,
      textAlign === "justify" || textAlign === "justify-all",
      lang,
      { textNode, start: 0, end: raw.length, whiteSpace, trimLead, trimTrail, textTransform },
    );
    return;
  }

  const collapseSpaces = !preserveWs;
  const len = raw.length;
  let lineStart = 0;

  while (lineStart < len) {
    const firstCode = raw.charCodeAt(lineStart);
    if (firstCode === 10 || firstCode === 13) {
      lineStart++;
      continue;
    }
    if (lineStart > 0 && collapseSpaces) {
      while (lineStart < len && isCollapsibleSpace(raw.charCodeAt(lineStart))) {
        lineStart++;
      }
      if (lineStart >= len) break;
    }

    let lineEnd = len;
    let lineRects: BoxRect[] | null = null;

    if (lineStart > 0) {
      probeRange.setStart(textNode, lineStart);
      probeRange.setEnd(textNode, len);
      const tailRects = getRangeRects(probeRange);
      if (tailRects.length === 0) {
        break;
      }
      const tailBox = unionRects(tailRects);
      if (!tailBox || !isRectVisible(tailBox, shiftX, contentWidth, contentHeight)) {
        break;
      }
      if (isSingleVisualLine(tailRects, maxInlineGap)) {
        lineRects = tailRects;
      }
    }

    if (!lineRects) {
      let lo = lineStart + 1;
      let hi = len - 1;
      let bestEnd = lineStart + 1;
      let bestRects: BoxRect[] | null = null;

      while (lo <= hi) {
        let mid = (lo + hi) >> 1;
        if (mid > lineStart && mid < len && isLowSurrogate(raw.charCodeAt(mid))) {
          mid = mid + 1 <= hi ? mid + 1 : mid - 1;
        }
        if (mid < lo || mid > hi) break;

        probeRange.setStart(textNode, lineStart);
        probeRange.setEnd(textNode, mid);
        const midRects = getRangeRects(probeRange);
        if (isSingleVisualLine(midRects, maxInlineGap)) {
          bestEnd = mid;
          if (midRects.length > 0) bestRects = midRects;
          lo = mid + 1;
        } else {
          hi = mid - 1;
        }
      }

      lineEnd = Math.max(lineStart + 1, bestEnd);
      if (lineEnd < len && isLowSurrogate(raw.charCodeAt(lineEnd))) {
        lineEnd++;
      }
      if (!bestRects) {
        probeRange.setStart(textNode, lineStart);
        probeRange.setEnd(textNode, lineEnd);
        bestRects = getRangeRects(probeRange);
      }
      lineRects = bestRects;
    }

    const lineBox = unionRects(lineRects);
    if (lineBox && isRectVisible(lineBox, shiftX, contentWidth, contentHeight)) {
      const isFinalLine = lineEnd >= len || !hasNonWhitespaceAfter(raw, lineEnd);
      const trimLead =
        lineStart > 0
          ? collapseSpaces
          : shouldTrimLeadingSpace(raw.slice(0, lineEnd), textNode, lineBox, probeRange, whiteSpace);
      const slice = applyTextTransform(
        normalizeWhitespace(raw.slice(lineStart, lineEnd), whiteSpace, trimLead, !isFinalLine),
        textTransform,
      );
      const justify = textAlign === "justify-all" || (textAlign === "justify" && !isFinalLine);
      drawHorizontalLine(p, slice, lineBox, cs, fontSizePx, justify, lang, {
        textNode,
        start: lineStart,
        end: lineEnd,
        whiteSpace,
        trimLead,
        trimTrail: !isFinalLine,
        textTransform,
      });
    }

    lineStart = lineEnd;
  }
}

function hasUnsafeInlinePositionOrTransform(el: Element, htmlEl: HTMLElement): boolean {
  const style = htmlEl.style;
  if (!style) return false;
  if (typeof el.hasAttribute === "function" && !el.hasAttribute("style") && !style.position && !style.transform) {
    return false;
  }
  const rawPos = style.position || style.getPropertyValue?.("position") || "";
  const pos = rawPos.trim().toLowerCase();
  if (pos === "fixed" || pos === "absolute" || pos === "sticky") return true;
  const rawXform = style.transform || style.getPropertyValue?.("transform") || "";
  const xform = rawXform.trim().toLowerCase();
  return Boolean(xform && xform !== "none");
}

type SubtreeCullResult = "keep" | "cull" | "cull-past";

interface VisibleChildRange {
  readonly start: number;
  readonly dir: 1 | -1;
  readonly visMinX: number;
  readonly visMaxX: number;
}

const MONOTONIC_CONTAINER_DISPLAYS = new Set([
  "",
  "block",
  "flow-root",
  "list-item",
  "table-row-group",
  "table-header-group",
  "table-footer-group",
]);

function probeChildBox(node: Node, p: PaintContext): BoxRect | "unsafe" | null {
  if (node.nodeType === 1) {
    const el = node as Element;
    const tag = el.tagName?.toUpperCase() ?? "";
    if (hasTemporaryOverlayMarker(el, tag)) return null;
    const htmlEl = el as HTMLElement;
    if (htmlEl.style?.display === "none") return null;
    if (hasUnsafeInlinePositionOrTransform(el, htmlEl)) return "unsafe";
    if (typeof el.getBoundingClientRect !== "function") return "unsafe";
    return toBoxRect(el.getBoundingClientRect());
  }
  if (node.nodeType === 3) {
    const raw = (node as Text).data;
    if (!raw || /^\s*$/.test(raw)) return null;
    if (!p.fullRange || typeof p.fullRange.getBoundingClientRect !== "function") return "unsafe";
    p.fullRange.selectNodeContents(node);
    return toBoxRect(p.fullRange.getBoundingClientRect());
  }
  return null;
}

function probeNearChild(
  children: ArrayLike<Node>,
  center: number,
  maxRadius: number,
  p: PaintContext,
): { index: number; rect: BoxRect } | "unsafe" | null {
  const len = children.length;
  for (let delta = 0; delta <= maxRadius; delta++) {
    const offsets = delta === 0 ? [0] : [delta, -delta];
    for (const off of offsets) {
      const idx = center + off;
      if (idx < 0 || idx >= len) continue;
      const box = probeChildBox(children[idx], p);
      if (box === "unsafe") return "unsafe";
      if (box) return { index: idx, rect: box };
    }
  }
  return null;
}

function hasOutOfFlowPositionRules(rules: ArrayLike<CSSRule>, visited: Set<CSSStyleSheet>): boolean {
  for (let i = 0; i < rules.length; i++) {
    const rule = rules[i] as (CSSRule & {
      style?: CSSStyleDeclaration;
      cssRules?: ArrayLike<CSSRule>;
      styleSheet?: CSSStyleSheet | null;
    }) | null;
    if (!rule) continue;
    if ("styleSheet" in rule || rule.type === 3) {
      let imported: CSSStyleSheet | null | undefined;
      try { imported = rule.styleSheet; } catch { return true; }
      if (!imported) return true;
      if (!visited.has(imported)) {
        visited.add(imported);
        try {
          if (imported.cssRules && hasOutOfFlowPositionRules(imported.cssRules, visited)) return true;
        } catch {
          return true;
        }
      }
      continue;
    }
    if (rule.style && typeof rule.style.getPropertyValue === "function") {
      const pos = rule.style.getPropertyValue("position").trim().toLowerCase();
      if (pos === "absolute" || pos === "fixed" || pos === "sticky") return true;
    }
    if (rule.cssRules && rule.cssRules.length > 0 && hasOutOfFlowPositionRules(rule.cssRules, visited)) {
      return true;
    }
  }
  return false;
}

function documentAllowsBinarySearchCull(doc: Document, viewer: HTMLElement): boolean {
  if (typeof viewer.querySelectorAll === "function") {
    try {
      const positioned = viewer.querySelectorAll('[style*="position" i]');
      for (let i = 0; i < positioned.length; i++) {
        const el = positioned[i];
        if (hasTemporaryOverlayMarker(el)) continue;
        if (hasUnsafeInlinePositionOrTransform(el, el as HTMLElement)) return false;
      }
    } catch {
      try {
        const positioned = viewer.querySelectorAll('[style*="position"]');
        for (let i = 0; i < positioned.length; i++) {
          const el = positioned[i];
          if (hasTemporaryOverlayMarker(el)) continue;
          if (hasUnsafeInlinePositionOrTransform(el, el as HTMLElement)) return false;
        }
      } catch {
        return false;
      }
    }
  }
  const sheets = doc.styleSheets;
  if (sheets) {
    const visited = new Set<CSSStyleSheet>();
    for (let i = 0; i < sheets.length; i++) {
      const sheet = sheets[i];
      if (!sheet || visited.has(sheet)) continue;
      visited.add(sheet);
      const owner = sheet.ownerNode as Element | null;
      const marker = owner?.getAttribute?.("data-reader");
      if (marker && marker !== "user-css") continue;
      try {
        if (sheet.cssRules && hasOutOfFlowPositionRules(sheet.cssRules, visited)) return false;
      } catch {
        return false;
      }
    }
  }
  return true;
}

function findVisibleChildRange(
  children: ArrayLike<Node>,
  parentStyle: ExtendedStyle,
  p: PaintContext,
): VisibleChildRange | null {
  const len = children.length;
  if (!p.allowBinarySearch || len <= BINARY_SEARCH_CHILD_THRESHOLD) return null;
  const display = (parentStyle.display ?? "").trim().toLowerCase();
  if (!MONOTONIC_CONTAINER_DISPLAYS.has(display)) return null;

  const samples: Array<{ index: number; rect: BoxRect }> = [];
  const sampleCount = 7;
  for (let k = 0; k < sampleCount; k++) {
    const idx = Math.floor((k * (len - 1)) / (sampleCount - 1));
    const probed = probeNearChild(children, idx, 8, p);
    if (probed === "unsafe") return null;
    if (!probed) continue;
    if (samples.length === 0 || samples[samples.length - 1].index !== probed.index) {
      samples.push(probed);
    }
  }
  if (samples.length < 3) return null;
  const first = samples[0];
  const last = samples[samples.length - 1];
  const spanX = last.rect.left - first.rect.left;
  if (Math.abs(spanX) <= p.contentWidth * 0.5) return null;
  const dir: 1 | -1 = spanX > 0 ? 1 : -1;

  for (let i = 1; i < samples.length; i++) {
    const prev = samples[i - 1].rect;
    const curr = samples[i].rect;
    if (dir === 1) {
      if (curr.left < prev.left - p.contentWidth || curr.right < prev.left - 4) return null;
    } else {
      if (curr.right > prev.right + p.contentWidth || curr.left > prev.right + 4) return null;
    }
  }

  const visMinX = -p.shiftX - SUBTREE_CULL_MARGIN;
  const visMaxX = p.contentWidth - p.shiftX + SUBTREE_CULL_MARGIN;
  const isStrictlyBefore = (rect: BoxRect): boolean =>
    dir === 1
      ? Math.max(rect.right, rect.left + p.contentWidth) < visMinX
      : Math.min(rect.left, rect.right - p.contentWidth) > visMaxX;

  let lo = 0;
  let hi = len;
  while (lo < hi) {
    const mid = (lo + hi) >>> 1;
    const probed = probeNearChild(children, mid, 8, p);
    if (probed === "unsafe" || probed === null) return null;
    if (isStrictlyBefore(probed.rect)) {
      lo = Math.max(mid + 1, probed.index + 1);
    } else {
      hi = mid;
    }
  }

  return {
    start: Math.max(0, lo - 4),
    dir,
    visMinX,
    visMaxX,
  };
}

function classifySubtreeCullBeforeStyle(
  el: Element,
  htmlEl: HTMLElement,
  tag: string,
  p: PaintContext,
  range: VisibleChildRange | null,
): SubtreeCullResult {
  const isLeafFlow = FLOW_LEAF_CULL_TAGS.has(tag);
  if (!isLeafFlow && !FLOW_CONTAINER_CULL_TAGS.has(tag)) return "keep";
  if (typeof el.getBoundingClientRect !== "function") return "keep";
  if (hasUnsafeInlinePositionOrTransform(el, htmlEl)) return "keep";

  const rect = toBoxRect(el.getBoundingClientRect());
  if (!rect) return "keep";

  const culled = isLeafFlow
    ? !isRectVisible(rect, p.shiftX, p.contentWidth, p.contentHeight, SUBTREE_CULL_MARGIN)
    : rect.right + p.shiftX < -SUBTREE_CULL_MARGIN ||
      rect.left + p.shiftX > p.contentWidth + SUBTREE_CULL_MARGIN;
  if (!culled) return "keep";

  if (range) {
    const past = range.dir === 1 ? rect.left > range.visMaxX : rect.right < range.visMinX;
    if (past) return "cull-past";
  }
  return "cull";
}

function walkChildren(parent: Node, parentStyle: ExtendedStyle, parentLang: string, p: PaintContext): void {
  const children = parent.childNodes;
  const range = findVisibleChildRange(children, parentStyle, p);
  const startIndex = range ? range.start : 0;
  let consecutivePast = 0;

  const listCounter = createOrderedListCounter(
    parent,
    parentStyle,
    children,
    startIndex,
    p.win,
    p.mayHaveStyleDisplayNone,
  );

  for (let i = startIndex; i < children.length; i++) {
    const child = children[i];
    if (child.nodeType === 3) {
      if (parentStyle.visibility !== "hidden" && parentStyle.visibility !== "collapse") {
        paintTextNode(child as Text, parentStyle, parentLang, p);
      }
      continue;
    }
    if (child.nodeType !== 1) continue;

    const el = child as Element;
    const tag = el.tagName?.toUpperCase() ?? "";
    if (hasTemporaryOverlayMarker(el, tag)) continue;
    const htmlEl = el as HTMLElement;
    if (htmlEl.style?.display === "none") continue;
    const cull = classifySubtreeCullBeforeStyle(el, htmlEl, tag, p, range);
    if (cull === "cull-past") {
      consecutivePast += 1;
      if (consecutivePast >= 4) break;
      continue;
    }
    consecutivePast = 0;
    if (cull === "cull") {
      if (listCounter) {
        advanceCulledListChild(listCounter, el, tag, p.win, p.mayHaveStyleDisplayNone);
      }
      continue;
    }

    const cs = (p.win?.getComputedStyle?.(el) as ExtendedStyle | undefined) ?? parentStyle;
    if (cs.display === "none") continue;
    const itemOrdinal = consumeListItemOrdinal(listCounter, el, tag, cs.display);
    const elLang = readElementLang(el) || parentLang;

    const opacity = cs.opacity !== undefined && cs.opacity !== "" ? Number.parseFloat(cs.opacity) : 1;
    if (Number.isFinite(opacity) && opacity <= 0) continue;

    const hasOpacity = Number.isFinite(opacity) && opacity < 0.999;
    const prevAlpha = p.ctx.globalAlpha;
    if (hasOpacity) {
      p.ctx.globalAlpha = prevAlpha * opacity;
    }

    try {
      const visible = cs.visibility !== "hidden" && cs.visibility !== "collapse";
      if (visible) {
        paintElementBox(el, cs, p);
        paintMediaElement(el, cs, p);
        if (cs.display === "list-item") {
          paintListItemMarker({
            el,
            cs,
            ordinal: itemOrdinal,
            ctx: p.ctx,
            probeRange: p.probeRange,
            shiftX: p.shiftX,
            contentOffsetX: p.contentOffsetX,
            contentOffsetY: p.contentOffsetY,
            contentWidth: p.contentWidth,
            contentHeight: p.contentHeight,
            cullMargin: CULL_MARGIN,
            toBoxRect,
            collectNonEmptyRects,
            isRectVisible,
            prepareTextAndBaseline: (fontSizePx) => {
              setLangIfChanged(p, elLang);
              setFontIfChanged(p, buildFontString(cs));
              return measureBlinkBaseline(p, cs, p.lastFont, fontSizePx, false, elLang);
            },
          });
        }
      }
      if (el.childNodes && el.childNodes.length > 0) {
        walkChildren(el, cs, elLang, p);
      }
    } finally {
      if (hasOpacity) {
        p.ctx.globalAlpha = prevAlpha;
      }
    }
  }
}

function readIframeFilter(iframe: HTMLIFrameElement | null | undefined): string {
  if (!iframe) return "";
  const inline = iframe.style?.filter?.trim() ?? "";
  if (inline && inline !== "none") return inline;
  const computed = iframe.ownerDocument?.defaultView?.getComputedStyle?.(iframe)?.filter?.trim() ?? "";
  return computed && computed !== "none" ? computed : "";
}

function applyIframeFilter(
  canvasDoc: Document,
  canvas: HTMLCanvasElement,
  ctx: CanvasRenderingContext2D,
  filter: string,
  surfaceWidth: number,
  surfaceHeight: number,
  contentOffsetX: number,
  contentOffsetY: number,
  contentWidth: number,
  contentHeight: number,
): void {
  if (typeof canvasDoc.createElement !== "function") return;
  const scratch = canvasDoc.createElement("canvas");
  try {
    scratch.width = canvas.width;
    scratch.height = canvas.height;
    const scratchCtx =
      typeof scratch.getContext === "function"
        ? (scratch.getContext("2d", { alpha: false }) ?? scratch.getContext("2d"))
        : null;
    if (!scratchCtx || typeof scratchCtx.drawImage !== "function") return;
    scratchCtx.drawImage(canvas, 0, 0);
    ctx.save();
    try {
      ctx.beginPath();
      ctx.rect(contentOffsetX, contentOffsetY, contentWidth, contentHeight);
      ctx.clip();
      ctx.filter = filter;
      ctx.drawImage(scratch, 0, 0, surfaceWidth, surfaceHeight);
    } finally {
      ctx.filter = "none";
      ctx.restore();
    }
  } catch {
    // Ignore unsupported canvas filter syntax or headless mock limitations.
  } finally {
    scratch.width = 0;
    scratch.height = 0;
  }
}

function applyDimOverlay(
  ctx: CanvasRenderingContext2D,
  iframe: HTMLIFrameElement | null | undefined,
  contentOffsetX: number,
  contentOffsetY: number,
  contentWidth: number,
  contentHeight: number,
): void {
  if (!iframe) return;
  const readerEl = iframe.closest?.(".reader") ?? iframe.parentElement?.parentElement;
  const overlay = readerEl?.querySelector?.<HTMLElement>(".reader-visual-dim-overlay");
  if (!overlay) return;
  const win = overlay.ownerDocument?.defaultView;
  const cs = win?.getComputedStyle?.(overlay);
  const display = cs?.display || overlay.style?.display || overlay.style?.getPropertyValue?.("display") || "";
  const visibility =
    cs?.visibility || overlay.style?.visibility || overlay.style?.getPropertyValue?.("visibility") || "";
  if (display === "none" || visibility === "hidden") return;
  const opacity = Number.parseFloat(
    cs?.opacity || overlay.style?.opacity || overlay.style?.getPropertyValue?.("opacity") || "0",
  );
  if (!Number.isFinite(opacity) || opacity <= 0) return;
  const bg =
    cs?.backgroundColor ||
    overlay.style?.backgroundColor ||
    overlay.style?.getPropertyValue?.("background-color") ||
    "#000";
  ctx.save();
  try {
    ctx.globalAlpha = Math.min(1, opacity);
    ctx.fillStyle = isVisibleColor(bg) ? bg : "#000";
    ctx.fillRect(contentOffsetX, contentOffsetY, contentWidth, contentHeight);
  } finally {
    ctx.restore();
  }
}

/**
 * Bounded per-document scratch canvas LRU cache so Canvas 2D `ctx.font` resolves `@font-face`
 * rules loaded in `viewer.ownerDocument.fonts` without retaining dead 10+ MiB backing stores
 * across resident chapter iframes. At most 2 documents are rasterized together during a spread.
 */
const MAX_DOC_SCRATCH_CANVASES = 2;
const docScratchCanvases = new Map<Document, HTMLCanvasElement>();

function releaseCanvasBackingStore(canvas: HTMLCanvasElement): void {
  canvas.width = 0;
  canvas.height = 0;
}

/** Release all cached per-document scratch canvas backing stores immediately. */
export function releaseDocumentScratchCanvases(): void {
  for (const canvas of docScratchCanvases.values()) {
    releaseCanvasBackingStore(canvas);
  }
  docScratchCanvases.clear();
}

function read2dContext(canvas: HTMLCanvasElement): CanvasSpacingContext | null {
  return (
    typeof canvas.getContext === "function"
      ? (canvas.getContext("2d", { alpha: false }) ?? canvas.getContext("2d"))
      : null
  ) as CanvasSpacingContext | null;
}

function acquireDocumentCanvas(
  doc: Document,
  width: number,
  height: number,
): { canvas: HTMLCanvasElement; ctx: CanvasSpacingContext } | null {
  for (const [entryDoc, entryCanvas] of docScratchCanvases) {
    if (!entryDoc.defaultView) {
      releaseCanvasBackingStore(entryCanvas);
      docScratchCanvases.delete(entryDoc);
    }
  }
  if (!doc.defaultView || typeof doc.createElement !== "function") return null;

  const existing = docScratchCanvases.get(doc);
  if (existing) {
    if (existing.width !== width || existing.height !== height) {
      existing.width = width;
      existing.height = height;
    }
    const ctx = read2dContext(existing);
    if (!ctx) {
      releaseCanvasBackingStore(existing);
      docScratchCanvases.delete(doc);
      return null;
    }
    docScratchCanvases.delete(doc);
    docScratchCanvases.set(doc, existing);
    return { canvas: existing, ctx };
  }

  const canvas = doc.createElement("canvas");
  const ctx = read2dContext(canvas);
  if (!ctx) return null;

  while (docScratchCanvases.size >= MAX_DOC_SCRATCH_CANVASES) {
    const oldest = docScratchCanvases.entries().next();
    if (oldest.done) break;
    const [oldDoc, oldCanvas] = oldest.value;
    releaseCanvasBackingStore(oldCanvas);
    docScratchCanvases.delete(oldDoc);
  }
  if (canvas.width !== width || canvas.height !== height) {
    canvas.width = width;
    canvas.height = height;
  }
  docScratchCanvases.set(doc, canvas);
  return { canvas, ctx };
}

/**
 * Synchronous, read-only DOM-to-Canvas 2D page rasterizer for zero-degrade 3D page curls.
 * Never mutates `viewer.scrollLeft`; returns `null` only when no 2D context is available.
 */
export function rasterizePageToCanvas(
  input: PageCanvasSnapshotInput,
  targetCanvas?: HTMLCanvasElement,
): HTMLCanvasElement | null {
  const {
    viewer,
    iframe,
    progression,
    targetOffset,
    surfaceWidth,
    surfaceHeight,
    contentOffsetX,
    contentOffsetY,
    contentWidth,
    contentHeight,
  } = input;

  if (
    !(surfaceWidth > 0 && surfaceHeight > 0) ||
    !Number.isFinite(surfaceWidth) ||
    !Number.isFinite(surfaceHeight)
  ) {
    return null;
  }

  const dpr = input.dpr > 0 && Number.isFinite(input.dpr) ? input.dpr : 1;
  const size = pixelSize(surfaceWidth, surfaceHeight, dpr, input.maxPixels);
  const doc = viewer.ownerDocument;
  // Always own long-lived/returned scratch canvases in the persistent outer shell document
  // (`iframe.ownerDocument`), NEVER in a transient chapter iframe whose unloading zeroes out
  // any canvas created by that iframe's document.
  const canvasDoc = iframe?.ownerDocument ?? doc;
  const outCanvas =
    targetCanvas ??
    (typeof canvasDoc.createElement === "function" ? canvasDoc.createElement("canvas") : null);
  if (!outCanvas) return null;

  if (outCanvas.width !== size.width || outCanvas.height !== size.height) {
    outCanvas.width = size.width;
    outCanvas.height = size.height;
  }
  const outCtx = read2dContext(outCanvas);
  if (!outCtx) return null;

  // Canvas 2D resolves `ctx.font` strictly against `canvas.ownerDocument.fonts`
  // and falls back to `canvas.ownerDocument` locale when `ctx.lang` is absent.
  // Keep a cached per-chapter scratch canvas when the chapter registers
  // `@font-face` rules (`doc.fonts.size > 0`) OR when `ctx.lang` is unavailable
  // and the chapter's document language differs from `outCanvas`'s document
  // (preventing Han-unification drift on ja/zh-Hant books). Otherwise paint
  // directly onto `outCanvas` to avoid a full-viewport 8 MiB `drawImage` blit.
  const hasDocFonts = typeof doc.fonts?.size === "number" ? doc.fonts.size > 0 : true;
  const docLang = (doc.documentElement?.lang ?? "").trim().toLowerCase();
  const outDocLang = (outCanvas.ownerDocument?.documentElement?.lang ?? "").trim().toLowerCase();
  const needsDocLangCanvas = !("lang" in outCtx) && docLang !== outDocLang;
  const needsDocScratch = outCanvas.ownerDocument !== doc && (hasDocFonts || needsDocLangCanvas);
  const docScratch = needsDocScratch ? acquireDocumentCanvas(doc, size.width, size.height) : null;
  const canvas = docScratch ? docScratch.canvas : outCanvas;
  const ctx = docScratch ? docScratch.ctx : outCtx;
  const drawDoc = canvas.ownerDocument ?? doc;

  const scaleX = size.width / surfaceWidth;
  const scaleY = size.height / surfaceHeight;
  const paper = input.paperColor ?? paperBackground(doc);
  const sign = pageAxisSign(progression);
  const currentLogical = readPageScroll(viewer, progression);
  const shiftX = -(targetOffset - currentLogical) * sign;

  const win = doc.defaultView;
  const fullRange = typeof doc.createRange === "function" ? doc.createRange() : null;
  const probeRange = typeof doc.createRange === "function" ? doc.createRange() : null;

  ctx.save();
  try {
    if (typeof ctx.setTransform === "function") {
      ctx.setTransform(scaleX, 0, 0, scaleY, 0, 0);
    } else if (typeof ctx.scale === "function") {
      ctx.scale(scaleX, scaleY);
    }
    ctx.globalAlpha = 1;

    if (input.lane !== undefined) {
      const left = (input.lane === 0) === (progression === "ltr");
      const half = Math.round(size.width / 2) / scaleX;
      ctx.beginPath();
      ctx.rect(left ? 0 : half, 0, left ? half : surfaceWidth - half, surfaceHeight);
      ctx.clip();
    }

    // Fill the entire surface (including mobile top/bottom safe areas) with paper color.
    ctx.fillStyle = paper;
    ctx.fillRect(0, 0, surfaceWidth, surfaceHeight);

    // Clip DOM rendering strictly to the visible viewer box inside the iframe content rect
    // so adjacent columns never bleed into centered wide-screen spread outer margins.
    if (contentWidth > 0 && contentHeight > 0) {
      const rawViewerBox = typeof viewer.getBoundingClientRect === "function"
        ? toBoxRect(viewer.getBoundingClientRect())
        : null;
      const vLeft = rawViewerBox ? Math.max(0, Math.min(contentWidth, rawViewerBox.left)) : 0;
      const vTop = rawViewerBox ? Math.max(0, Math.min(contentHeight, rawViewerBox.top)) : 0;
      const vRight = rawViewerBox ? Math.max(vLeft, Math.min(contentWidth, rawViewerBox.right)) : contentWidth;
      const vBottom = rawViewerBox ? Math.max(vTop, Math.min(contentHeight, rawViewerBox.bottom)) : contentHeight;
      const hasViewerClip = vRight > vLeft && vBottom > vTop;
      ctx.save();
      try {
        ctx.beginPath();
        ctx.rect(
          contentOffsetX + (hasViewerClip ? vLeft : 0),
          contentOffsetY + (hasViewerClip ? vTop : 0),
          hasViewerClip ? vRight - vLeft : contentWidth,
          hasViewerClip ? vBottom - vTop : contentHeight,
        );
        ctx.clip();

        const viewerStyle = (win?.getComputedStyle?.(viewer) as ExtendedStyle | undefined) ?? EMPTY_STYLE;
        const rootLang = resolveInheritedLang(viewer, doc);
        const paintCtx: PaintContext = {
          doc,
          ctx,
          win,
          fullRange,
          probeRange,
          shiftX,
          contentOffsetX,
          contentOffsetY,
          contentWidth,
          contentHeight,
          allowBinarySearch: documentAllowsBinarySearchCull(doc, viewer),
          mayHaveStyleDisplayNone: buildDisplayNoneHintMatcher(doc),
          lastFont: "",
          lastLang: "",
        };
        walkChildren(viewer, viewerStyle, rootLang, paintCtx);
      } finally {
        ctx.restore();
      }

      const activeFilter = readIframeFilter(iframe);
      if (activeFilter) {
        applyIframeFilter(
          drawDoc,
          canvas,
          ctx,
          activeFilter,
          surfaceWidth,
          surfaceHeight,
          contentOffsetX,
          contentOffsetY,
          contentWidth,
          contentHeight,
        );
      }

      applyDimOverlay(ctx, iframe, contentOffsetX, contentOffsetY, contentWidth, contentHeight);
    }
  } finally {
    ctx.restore();
  }

  if (docScratch) {
    outCtx.save();
    try {
      if (typeof outCtx.setTransform === "function") {
        outCtx.setTransform(1, 0, 0, 1, 0, 0);
      }
      outCtx.globalAlpha = 1;
      if (input.lane !== undefined) {
        const left = (input.lane === 0) === (progression === "ltr");
        const halfPx = Math.round(size.width / 2);
        const sx = left ? 0 : halfPx;
        const sw = left ? halfPx : size.width - halfPx;
        outCtx.drawImage(canvas, sx, 0, sw, size.height, sx, 0, sw, size.height);
      } else {
        outCtx.drawImage(canvas, 0, 0);
      }
    } finally {
      outCtx.restore();
    }
  }

  return outCanvas;
}
