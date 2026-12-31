import {
  restoreInlineStyleProperty,
  snapshotInlineStyleProperty,
  type InlineStyleValue,
} from "./inlineStyleSnapshot";
import { walkActiveCssRules } from "./paginator/cssFastPaths";

export interface ListMarkerEstimateInput {
  readonly listStyleType: string;
  readonly listStyleImage?: string;
  readonly fontSizePx: number;
  readonly itemCount: number;
  readonly start?: number | null;
  readonly reversed?: boolean;
}

export interface ListMarkerCompatOptions {
  readonly scrollMode?: boolean;
  readonly fixedLayout?: boolean;
  readonly columnWidth?: number;
  readonly measureWidth?: number;
}

export interface ListMarkerCompatSession {
  readonly applied: boolean;
  preApply(
    doc: Document | null | undefined,
    viewer: HTMLElement | null | undefined,
    options?: Pick<ListMarkerCompatOptions, "scrollMode" | "fixedLayout">,
  ): void;
  apply(
    doc: Document | null | undefined,
    viewer: HTMLElement | null | undefined,
    options?: ListMarkerCompatOptions,
  ): void;
  restore(): void;
}

const SYMBOLIC_TYPES = new Set([
  "disc",
  "circle",
  "square",
  "disclosure-open",
  "disclosure-closed",
]);

const ALPHA_TYPES = new Set([
  "lower-alpha",
  "lower-latin",
  "upper-alpha",
  "upper-latin",
  "lower-greek",
]);

const CJK_IDEOGRAPHIC_TYPES = new Set([
  "cjk-ideographic",
  "trad-chinese-informal",
  "trad-chinese-formal",
  "simp-chinese-informal",
  "simp-chinese-formal",
  "japanese-informal",
  "japanese-formal",
  "korean-hangul-formal",
  "korean-hanja-informal",
  "korean-hanja-formal",
]);

const KANA_TYPES = new Set([
  "hiragana",
  "katakana",
  "hiragana-iroha",
  "katakana-iroha",
]);

const ROMAN_PEAKS = [3, 8, 18, 28, 38, 88, 188, 288, 388, 888, 1888, 2888, 3888] as const;
const ROMAN_DIGIT_LEN = [0, 1, 2, 3, 2, 1, 2, 3, 4, 2] as const;

function romanNumeralLength(n: number): number {
  const clamped = Math.max(1, Math.min(3999, Math.trunc(n)));
  const thousands = Math.floor(clamped / 1000);
  const hundreds = Math.floor((clamped % 1000) / 100);
  const tens = Math.floor((clamped % 100) / 10);
  const ones = clamped % 10;
  return (
    thousands +
    ROMAN_DIGIT_LEN[hundreds] +
    ROMAN_DIGIT_LEN[tens] +
    ROMAN_DIGIT_LEN[ones]
  );
}

function maxRomanLengthUpTo(maxAbs: number): number {
  if (maxAbs <= 0) return 1;
  const bound = Math.min(3999, maxAbs);
  let maxLen = romanNumeralLength(bound);
  for (let i = 0; i < ROMAN_PEAKS.length; i++) {
    const peak = ROMAN_PEAKS[i];
    if (peak > bound) break;
    const len = romanNumeralLength(peak);
    if (len > maxLen) maxLen = len;
  }
  return maxLen;
}

function alphaDigitCount(n: number): number {
  if (n <= 26) return 1;
  if (n <= 702) return 2;
  if (n <= 18278) return 3;
  return 4;
}

/**
 * O(1) conservative estimate of the widest CSS `::marker` inline advance (in px)
 * for an `<ol>` or `<ul>` without walking every `<li>`.
 */
export function estimateListMarkerWidthPx(input: ListMarkerEstimateInput): number {
  const { fontSizePx } = input;
  if (!Number.isFinite(fontSizePx) || fontSizePx <= 0) return 0;

  const type = input.listStyleType.trim().toLowerCase();
  const img = (input.listStyleImage ?? "").trim().toLowerCase();
  const hasImage = img !== "" && img !== "none";
  if (type === "none" && !hasImage) return 0;

  const imageMin = hasImage ? 1.5 * fontSizePx : 0;
  if (type === "none") return imageMin;

  if (SYMBOLIC_TYPES.has(type)) {
    return Math.max(imageMin, 1.2 * fontSizePx);
  }

  // Quoted string marker, e.g. `list-style-type: "— "` or `'- '`
  if (
    (type.startsWith('"') && type.endsWith('"') && type.length >= 2) ||
    (type.startsWith("'") && type.endsWith("'") && type.length >= 2)
  ) {
    const literal = input.listStyleType.trim().slice(1, -1);
    const chars = Array.from(literal).length;
    if (chars === 0) return imageMin;
    return Math.max(imageMin, (chars * 0.65 + 0.35) * fontSizePx);
  }

  const count = Math.max(1, Math.floor(input.itemCount || 1));
  const hasStart = typeof input.start === "number" && Number.isFinite(input.start);
  const reversed = input.reversed === true;
  const startNum = hasStart ? Math.trunc(input.start!) : reversed ? count : 1;
  const endNum = reversed ? startNum - (count - 1) : startNum + (count - 1);
  const maxAbs = Math.max(Math.abs(startNum), Math.abs(endNum));
  const hasNegative = startNum < 0 || endNum < 0;

  if (type === "decimal" || type === "decimal-leading-zero") {
    const baseDigits = String(maxAbs).length;
    const digits =
      (type === "decimal-leading-zero" ? Math.max(2, baseDigits) : baseDigits) +
      (hasNegative ? 1 : 0);
    return Math.max(imageMin, (digits * 0.6 + 0.65) * fontSizePx);
  }

  if (type === "lower-roman" || type === "upper-roman") {
    if (maxAbs > 3999) {
      const digits = String(maxAbs).length + (hasNegative ? 1 : 0);
      return Math.max(imageMin, (digits * 0.6 + 0.65) * fontSizePx);
    }
    const chars = maxRomanLengthUpTo(maxAbs) + (hasNegative ? 1 : 0);
    const factor = type === "upper-roman" ? 0.72 : 0.52;
    return Math.max(imageMin, (chars * factor + 0.65) * fontSizePx);
  }

  if (ALPHA_TYPES.has(type)) {
    const chars = alphaDigitCount(Math.max(1, maxAbs));
    const factor = type.startsWith("upper-") ? 0.72 : 0.58;
    return Math.max(imageMin, (chars * factor + 0.65) * fontSizePx);
  }

  if (type === "cjk-decimal") {
    const chars = String(maxAbs).length + (hasNegative ? 1 : 0);
    return Math.max(imageMin, (chars + 1.0) * fontSizePx);
  }

  if (KANA_TYPES.has(type)) {
    const chars = maxAbs <= 48 ? 1 : 2;
    return Math.max(imageMin, (chars + 1.0) * fontSizePx);
  }

  if (CJK_IDEOGRAPHIC_TYPES.has(type)) {
    const chars =
      maxAbs <= 10
        ? 1
        : maxAbs <= 19
          ? 2
          : maxAbs <= 99
            ? 3
            : maxAbs <= 999
              ? 5
              : String(maxAbs).length * 2 - 1;
    return Math.max(imageMin, (chars + 1.0) * fontSizePx);
  }

  const fallbackDigits = Math.max(2, String(maxAbs).length) + (hasNegative ? 1 : 0);
  return Math.max(imageMin, (fallbackDigits * 0.65 + 0.65) * fontSizePx);
}

/**
 * Switch a paginated list from `outside` to `inside` only when its widest
 * marker would extend past its inline-start column inset into the gutter or
 * viewport edge. Normal browser-indented lists (`padding-left: 40px`) stay
 * untouched until their markers actually exceed that inset.
 */
export function shouldUseInsideListMarker(input: {
  readonly estimatedMarkerWidthPx: number;
  readonly availableInsetPx: number;
}): boolean {
  const { estimatedMarkerWidthPx, availableInsetPx } = input;
  if (!Number.isFinite(estimatedMarkerWidthPx) || estimatedMarkerWidthPx <= 0) return false;
  const inset = Number.isFinite(availableInsetPx) ? Math.max(0, availableInsetPx) : 0;
  return estimatedMarkerWidthPx > inset + 0.5;
}

type PhysicalEdge = "left" | "right" | "top" | "bottom";

const EDGE_PROPS: Record<
  PhysicalEdge,
  {
    readonly padCss: string;
    readonly padKey: "paddingLeft" | "paddingRight" | "paddingTop" | "paddingBottom";
    readonly borderKey: "borderLeftWidth" | "borderRightWidth" | "borderTopWidth" | "borderBottomWidth";
    readonly marginCss: string;
    readonly marginKey: "marginLeft" | "marginRight" | "marginTop" | "marginBottom";
  }
> = {
  left: {
    padCss: "padding-left",
    padKey: "paddingLeft",
    borderKey: "borderLeftWidth",
    marginCss: "margin-left",
    marginKey: "marginLeft",
  },
  right: {
    padCss: "padding-right",
    padKey: "paddingRight",
    borderKey: "borderRightWidth",
    marginCss: "margin-right",
    marginKey: "marginRight",
  },
  top: {
    padCss: "padding-top",
    padKey: "paddingTop",
    borderKey: "borderTopWidth",
    marginCss: "margin-top",
    marginKey: "marginTop",
  },
  bottom: {
    padCss: "padding-bottom",
    padKey: "paddingBottom",
    borderKey: "borderBottomWidth",
    marginCss: "margin-bottom",
    marginKey: "marginBottom",
  },
};

function resolveInlineStartEdge(writingMode: string, direction: string): PhysicalEdge {
  const wm = writingMode.trim().toLowerCase();
  const rtl = direction.trim().toLowerCase() === "rtl";
  if (wm === "sideways-lr") return rtl ? "top" : "bottom";
  if (wm.startsWith("vertical-") || wm.startsWith("sideways-")) return rtl ? "bottom" : "top";
  return rtl ? "right" : "left";
}

interface TypedCssUnitLike {
  readonly value?: number;
  readonly unit?: string;
  toString(): string;
}

function readTypedStyleValue(el: HTMLElement, property: string): TypedCssUnitLike | undefined {
  const styled = el as HTMLElement & {
    computedStyleMap?: () => { get(prop: string): TypedCssUnitLike | undefined };
  };
  if (typeof styled.computedStyleMap !== "function") return undefined;
  try {
    return styled.computedStyleMap().get(property);
  } catch {
    return undefined;
  }
}

/**
 * Read inline-start margin without triggering Blink layout when L3's
 * `.reader-top { margin-left: auto }` sits inside a narrow column where `auto`
 * is guaranteed to resolve to 0px.
 */
function readMarginEdgePx(
  el: HTMLElement,
  cs: CSSStyleDeclaration,
  edge: PhysicalEdge,
  options?: ListMarkerCompatOptions,
): number {
  const spec = EDGE_PROPS[edge];
  const typed = readTypedStyleValue(el, spec.marginCss);
  if (typed) {
    if (typed.unit === "px" && typeof typed.value === "number" && Number.isFinite(typed.value)) {
      return typed.value;
    }
    const raw = typed.toString().trim().toLowerCase();
    if (
      raw === "auto" &&
      (edge === "left" || edge === "right") &&
      options?.columnWidth !== undefined &&
      options?.measureWidth !== undefined &&
      options.columnWidth > 0 &&
      options.measureWidth > 0 &&
      options.columnWidth <= options.measureWidth + 0.5
    ) {
      return 0;
    }
  }
  const parsed = Number.parseFloat(cs[spec.marginKey]);
  return Number.isFinite(parsed) ? parsed : 0;
}

function readPaddingEdgePx(
  el: HTMLElement,
  cs: CSSStyleDeclaration,
  edge: PhysicalEdge,
): number {
  const spec = EDGE_PROPS[edge];
  const typed = readTypedStyleValue(el, spec.padCss);
  if (typed && typed.unit === "px" && typeof typed.value === "number" && Number.isFinite(typed.value)) {
    return typed.value;
  }
  const parsed = Number.parseFloat(cs[spec.padKey]);
  return Number.isFinite(parsed) ? parsed : 0;
}

function findRepresentativeListItem(
  list: HTMLElement,
  win: Window,
): { li: HTMLElement; cs: CSSStyleDeclaration } | null {
  const children = list.children;
  if (!children || children.length === 0) return null;

  let firstLi: HTMLElement | null = null;
  let firstCs: CSSStyleDeclaration | null = null;
  for (let i = 0; i < children.length; i++) {
    const child = children[i] as HTMLElement;
    if ((child.localName ?? child.tagName?.toLowerCase()) === "li") {
      firstLi = child;
      firstCs = win.getComputedStyle(child);
      break;
    }
  }
  if (!firstLi || !firstCs) return null;

  const firstType = (firstCs.listStyleType || "").trim().toLowerCase();
  const firstImg = (firstCs.listStyleImage || "").trim().toLowerCase();
  const firstDisplay = (firstCs.display || "").trim().toLowerCase();
  if (firstDisplay === "list-item" && (firstType !== "none" || (firstImg && firstImg !== "none"))) {
    return { li: firstLi, cs: firstCs };
  }

  // If the first item suppresses its marker (e.g. a decorative header item),
  // check the last direct <li> in O(1) before concluding the whole list has none.
  for (let i = children.length - 1; i >= 0; i--) {
    const child = children[i] as HTMLElement;
    if (child === firstLi) break;
    if ((child.localName ?? child.tagName?.toLowerCase()) === "li") {
      const lastCs = win.getComputedStyle(child);
      return { li: child, cs: lastCs };
    }
  }
  return { li: firstLi, cs: firstCs };
}

function computeAvailableInlineStartInsetPx(
  list: HTMLElement,
  sampleLi: HTMLElement,
  sampleLiCs: CSSStyleDeclaration,
  viewer: HTMLElement,
  win: Window,
  edge: PhysicalEdge,
  options?: ListMarkerCompatOptions,
): number {
  const spec = EDGE_PROPS[edge];
  let sum = readMarginEdgePx(sampleLi, sampleLiCs, edge, options);
  for (let cur: HTMLElement | null = list; cur && cur !== viewer; cur = cur.parentElement) {
    const cs = win.getComputedStyle(cur);
    const pad = readPaddingEdgePx(cur, cs, edge);
    const border = Number.parseFloat(cs[spec.borderKey]) || 0;
    const margin = readMarginEdgePx(cur, cs, edge, options);
    sum += pad + border + margin;
  }
  return Math.max(0, sum);
}

function parseStartAttribute(list: HTMLElement): number | null {
  const raw = list.getAttribute?.("start");
  if (raw === null || raw === undefined || raw.trim() === "") return null;
  const parsed = Number.parseInt(raw, 10);
  return Number.isFinite(parsed) ? parsed : null;
}

const ZERO_PADDING_RE = /^0(?:[a-z%]+)?$/iu;
const PREAPPLY_MIN_ITEMS = 100;
const PREAPPLY_HUGE_ITEMS = 1000;

interface PreApplyCssIndex {
  readonly skipSelectors: string[];
  readonly zeroPadSelectors: string[];
  readonly nonZeroPadSelectors: string[];
}

function buildPreApplyCssIndex(doc: Document): PreApplyCssIndex | null {
  const skipSelectors: string[] = [];
  const zeroPadSelectors: string[] = [];
  const nonZeroPadSelectors: string[] = [];

  const ok = walkActiveCssRules(doc, (selectorText, s) => {
    const display = s.getPropertyValue("display").trim().toLowerCase();
    const lst = s.getPropertyValue("list-style-type").trim().toLowerCase();
    const lsp = s.getPropertyValue("list-style-position").trim().toLowerCase();
    const wm = s.getPropertyValue("writing-mode").trim().toLowerCase();
    const dir = s.getPropertyValue("direction").trim().toLowerCase();
    if (wm && wm !== "horizontal-tb") return false;
    if (dir === "rtl") return false;
    if (display === "none" || lst === "none" || lsp === "inside") {
      skipSelectors.push(selectorText);
    }
    // Only inspect inline-start horizontal padding so vertical padding
    // (e.g. `padding: 8px 0`) does not disqualify an overflowing list.
    const padLeft = s.getPropertyValue("padding-left").trim();
    const padStart = s.getPropertyValue("padding-inline-start").trim();
    if (
      (padLeft !== "" && ZERO_PADDING_RE.test(padLeft)) ||
      (padStart !== "" && ZERO_PADDING_RE.test(padStart))
    ) {
      zeroPadSelectors.push(selectorText);
    }
    if (
      (padLeft !== "" && !ZERO_PADDING_RE.test(padLeft)) ||
      (padStart !== "" && !ZERO_PADDING_RE.test(padStart))
    ) {
      nonZeroPadSelectors.push(selectorText);
    }
  });

  return ok ? { skipSelectors, zeroPadSelectors, nonZeroPadSelectors } : null;
}

function collectAuthoredInsideSelectors(doc: Document): string[] | null {
  if (!doc.styleSheets) return [];
  const selectors: string[] = [];
  const ok = walkActiveCssRules(doc, (selectorText, style) => {
    const lsp = style.getPropertyValue("list-style-position").trim().toLowerCase();
    if (lsp === "inside") selectors.push(selectorText);
  });
  return ok ? selectors : null;
}

function matchesAnySelector(el: HTMLElement, selectors: readonly string[]): boolean {
  if (selectors.length === 0 || typeof el.matches !== "function") return false;
  for (let i = 0; i < selectors.length; i++) {
    try {
      if (el.matches(selectors[i])) return true;
    } catch {
      // Ignore pseudo/complex selectors unsupported by matches().
    }
  }
  return false;
}

type ListMarkerMode = "inside" | "outside";

interface ListMarkerFixEntry {
  readonly el: HTMLElement;
  readonly original: InlineStyleValue;
  mode: ListMarkerMode;
}

function nearestAncestorMode(
  el: HTMLElement,
  viewer: HTMLElement,
  modes: ReadonlyMap<HTMLElement, ListMarkerMode>,
): ListMarkerMode | null {
  for (let cur = el.parentElement; cur && cur !== viewer; cur = cur.parentElement) {
    const mode = modes.get(cur);
    if (mode !== undefined) return mode;
  }
  return null;
}

/**
 * Multi-column list-marker overflow guard: switches `list-style-position` to
 * `inside` on paginated `<ol>`/`<ul>` lists whose `outside` markers would spill
 * outside their column inset into the inter-column gutter or viewport edge.
 * Non-overflowing nested lists inside an overridden outer list are pinned to
 * `outside` so CSS inheritance never strips their hanging indent. Every inline
 * mutation is snapshotted and restored cleanly on reflow/cleanup.
 */
export function createListMarkerCompatSession(): ListMarkerCompatSession {
  const fixesByEl = new Map<HTMLElement, ListMarkerFixEntry>();
  const preApplied = new Set<HTMLElement>();

  const inspectList = (
    list: HTMLElement,
    viewer: HTMLElement,
    win: Window,
    options: ListMarkerCompatOptions | undefined,
  ): {
    hasVisibleMarker: boolean;
    computedPosition: string;
    overflows: boolean;
    sampleLi: HTMLElement | null;
  } => {
    const listCs = win.getComputedStyle(list);
    if ((listCs.display || "").trim().toLowerCase() === "none") {
      return { hasVisibleMarker: false, computedPosition: "", overflows: false, sampleLi: null };
    }

    const sample = findRepresentativeListItem(list, win);
    if (!sample) {
      return { hasVisibleMarker: false, computedPosition: "", overflows: false, sampleLi: null };
    }
    const { li: sampleLi, cs: liCs } = sample;
    if ((liCs.display || "").trim().toLowerCase() !== "list-item") {
      return { hasVisibleMarker: false, computedPosition: "", overflows: false, sampleLi };
    }

    const computedPosition = (liCs.listStylePosition || listCs.listStylePosition || "").trim().toLowerCase();
    const listStyleType = liCs.listStyleType || listCs.listStyleType || "";
    const listStyleImage = liCs.listStyleImage || listCs.listStyleImage || "";
    const fontSizePx =
      Number.parseFloat(liCs.fontSize) || Number.parseFloat(listCs.fontSize) || 16;

    const itemCount =
      typeof list.childElementCount === "number"
        ? list.childElementCount
        : list.children?.length ?? 0;
    if (itemCount <= 0) {
      return { hasVisibleMarker: false, computedPosition, overflows: false, sampleLi };
    }

    const estimatedMarkerWidthPx = estimateListMarkerWidthPx({
      listStyleType,
      listStyleImage,
      fontSizePx,
      itemCount,
      start: parseStartAttribute(list),
      reversed: typeof list.hasAttribute === "function" && list.hasAttribute("reversed"),
    });
    if (estimatedMarkerWidthPx <= 0) {
      return { hasVisibleMarker: false, computedPosition, overflows: false, sampleLi };
    }

    const edge = resolveInlineStartEdge(
      liCs.writingMode || listCs.writingMode || "horizontal-tb",
      liCs.direction || listCs.direction || "ltr",
    );
    const availableInsetPx = computeAvailableInlineStartInsetPx(
      list,
      sampleLi,
      liCs,
      viewer,
      win,
      edge,
      options,
    );

    return {
      hasVisibleMarker: true,
      computedPosition,
      overflows: shouldUseInsideListMarker({ estimatedMarkerWidthPx, availableInsetPx }),
      sampleLi,
    };
  };

  const restoreEntry = (el: HTMLElement): void => {
    const fix = fixesByEl.get(el);
    if (!fix) return;
    restoreInlineStyleProperty(fix.el.style, "list-style-position", fix.original);
    fixesByEl.delete(el);
    preApplied.delete(el);
  };

  return {
    get applied(): boolean {
      for (const entry of fixesByEl.values()) {
        if (entry.mode === "inside") return true;
      }
      return false;
    },

    preApply(doc, viewer, options) {
      if (!doc || !viewer || options?.scrollMode || options?.fixedLayout) return;
      if (typeof viewer.getElementsByTagName !== "function") return;
      const htmlDir = doc.documentElement?.getAttribute?.("dir")?.trim().toLowerCase() ?? "";
      const bodyDir = doc.body?.getAttribute?.("dir")?.trim().toLowerCase() ?? "";
      if (htmlDir === "rtl" || bodyDir === "rtl") return;
      const ols = viewer.getElementsByTagName("ol");
      if (ols.length === 0) return;

      const candidates: HTMLElement[] = [];
      for (let i = 0; i < ols.length; i++) {
        const ol = ols[i] as HTMLElement;
        if (fixesByEl.has(ol)) continue;
        if (ol.getAttribute?.("dir")?.trim().toLowerCase() === "rtl") continue;
        const count = typeof ol.childElementCount === "number" ? ol.childElementCount : ol.children?.length ?? 0;
        if (count >= PREAPPLY_MIN_ITEMS) candidates.push(ol);
      }
      if (candidates.length === 0) return;

      const cssIndex = buildPreApplyCssIndex(doc);
      if (!cssIndex) return;

      for (let i = 0; i < candidates.length; i++) {
        const ol = candidates[i];
        const inlinePos = ol.style?.getPropertyValue?.("list-style-position")?.trim().toLowerCase() ?? "";
        const inlineType = ol.style?.getPropertyValue?.("list-style-type")?.trim().toLowerCase() ?? "";
        const inlineDisplay = ol.style?.getPropertyValue?.("display")?.trim().toLowerCase() ?? "";
        if (inlinePos === "inside" || inlineType === "none" || inlineDisplay === "none") continue;
        if (matchesAnySelector(ol, cssIndex.skipSelectors)) continue;

        const inlinePadLeft = ol.style?.getPropertyValue?.("padding-left")?.trim() ?? "";
        const hasNonZeroPad =
          (inlinePadLeft !== "" && !ZERO_PADDING_RE.test(inlinePadLeft)) ||
          matchesAnySelector(ol, cssIndex.nonZeroPadSelectors);
        if (hasNonZeroPad) continue;

        const hasZeroPad =
          (inlinePadLeft !== "" && ZERO_PADDING_RE.test(inlinePadLeft)) ||
          matchesAnySelector(ol, cssIndex.zeroPadSelectors);
        const count = typeof ol.childElementCount === "number" ? ol.childElementCount : ol.children?.length ?? 0;
        if (!hasZeroPad && count < PREAPPLY_HUGE_ITEMS) continue;

        fixesByEl.set(ol, {
          el: ol,
          original: snapshotInlineStyleProperty(ol.style, "list-style-position"),
          mode: "inside",
        });
        preApplied.add(ol);
        ol.style.setProperty("list-style-position", "inside", "important");
      }
    },

    apply(doc, viewer, options) {
      if (!doc || !viewer || !doc.defaultView || options?.scrollMode || options?.fixedLayout) {
        if (fixesByEl.size > 0) this.restore();
        return;
      }

      const win = doc.defaultView;

      // Drop disconnected entries first.
      if (fixesByEl.size > 0) {
        for (const el of Array.from(fixesByEl.keys())) {
          if (typeof viewer.contains === "function" && !viewer.contains(el)) {
            restoreEntry(el);
          }
        }
      }

      // If a preApplied list already inherits `inside` from an un-overridden
      // ancestor (e.g. `body/nav { list-style-position: inside }`), revert the
      // speculative pin before evaluating so we never leave an unnecessary
      // `!important` override on it.
      if (preApplied.size > 0) {
        for (const el of Array.from(preApplied)) {
          preApplied.delete(el);
          const parent = el.parentElement;
          if (!parent) continue;
          const parentPos = (win.getComputedStyle(parent).listStylePosition || "").trim().toLowerCase();
          if (parentPos === "inside") {
            let fromUs = false;
            for (let cur: HTMLElement | null = parent; cur && cur !== viewer; cur = cur.parentElement) {
              if (fixesByEl.get(cur)?.mode === "inside") {
                fromUs = true;
                break;
              }
            }
            if (!fromUs) restoreEntry(el);
          }
        }
      }

      // Fast O(1) bailout for chapters without any lists.
      if (typeof viewer.getElementsByTagName === "function") {
        if (
          viewer.getElementsByTagName("ol").length === 0 &&
          viewer.getElementsByTagName("ul").length === 0
        ) {
          if (fixesByEl.size > 0) this.restore();
          return;
        }
      }
      if (typeof viewer.querySelectorAll !== "function") return;
      const lists = viewer.querySelectorAll("ol, ul");
      if (lists.length === 0) {
        if (fixesByEl.size > 0) this.restore();
        return;
      }

      // Phase 1: Pure READ in document (top-down) order.
      const intended = new Map<HTMLElement, ListMarkerMode>();
      let authoredInsideSelectors: string[] | null | undefined;
      const hasAuthoredInside = (list: HTMLElement, sampleLi: HTMLElement | null): boolean => {
        const existingFix = fixesByEl.get(list);
        const origInline = existingFix
          ? existingFix.original.value.trim().toLowerCase()
          : (list.style?.getPropertyValue?.("list-style-position")?.trim().toLowerCase() ?? "");
        if (origInline === "inside") return true;
        if (sampleLi?.style?.getPropertyValue?.("list-style-position")?.trim().toLowerCase() === "inside") {
          return true;
        }
        if (authoredInsideSelectors === undefined) {
          authoredInsideSelectors = collectAuthoredInsideSelectors(doc);
        }
        if (authoredInsideSelectors === null) return true; // Conservative when stylesheets are unreadable.
        if (matchesAnySelector(list, authoredInsideSelectors)) return true;
        if (sampleLi && matchesAnySelector(sampleLi, authoredInsideSelectors)) return true;
        return false;
      };

      for (let i = 0; i < lists.length; i++) {
        const list = lists[i] as HTMLElement;
        const info = inspectList(list, viewer, win, options);
        if (!info.hasVisibleMarker) continue;

        const ancestorMode = nearestAncestorMode(list, viewer, intended);
        const alreadyPinned = fixesByEl.has(list);

        if (ancestorMode === "inside") {
          // An ancestor list is overridden to `inside !important`. Only keep
          // `inside` if this nested list itself overflows or explicitly authors
          // `inside`; otherwise pin `outside !important` so its hanging indent
          // is preserved against CSS inheritance.
          if (info.overflows) {
            if (!hasAuthoredInside(list, info.sampleLi)) {
              intended.set(list, "inside");
            }
          } else if (!hasAuthoredInside(list, info.sampleLi)) {
            intended.set(list, "outside");
          }
          continue;
        }

        if (!alreadyPinned && info.computedPosition === "inside") continue;
        if (info.overflows) {
          intended.set(list, "inside");
        }
      }

      // Phase 2: Reconcile DOM inline styles in one batched WRITE pass.
      // Lists whose intended mode matches their existing fix stay untouched
      // (zero style invalidation).
      for (const el of Array.from(fixesByEl.keys())) {
        if (!intended.has(el)) {
          restoreEntry(el);
        }
      }
      for (const [list, mode] of intended) {
        const existing = fixesByEl.get(list);
        if (existing) {
          if (existing.mode !== mode) {
            existing.mode = mode;
            list.style.setProperty("list-style-position", mode, "important");
          }
        } else {
          fixesByEl.set(list, {
            el: list,
            original: snapshotInlineStyleProperty(list.style, "list-style-position"),
            mode,
          });
          list.style.setProperty("list-style-position", mode, "important");
        }
      }
    },

    restore() {
      if (fixesByEl.size === 0) return;
      const entries = Array.from(fixesByEl.values());
      for (let i = entries.length - 1; i >= 0; i--) {
        const fix = entries[i];
        restoreInlineStyleProperty(fix.el.style, "list-style-position", fix.original);
      }
      fixesByEl.clear();
      preApplied.clear();
    },
  };
}
