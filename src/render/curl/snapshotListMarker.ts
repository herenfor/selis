export interface SnapshotBoxRect {
  readonly left: number;
  readonly top: number;
  readonly right: number;
  readonly bottom: number;
  readonly width: number;
  readonly height: number;
}

export interface ListMarkerBaseline {
  readonly ascent: number;
  readonly height: number;
}

export interface OrderedListCounter {
  readonly step: 1 | -1;
  nextOrdinal: number;
}

export interface PaintListItemMarkerParams {
  readonly el: Element;
  readonly cs: CSSStyleDeclaration;
  readonly ordinal: number;
  readonly ctx: CanvasRenderingContext2D;
  readonly probeRange: Range | null;
  readonly shiftX: number;
  readonly contentOffsetX: number;
  readonly contentOffsetY: number;
  readonly contentWidth: number;
  readonly contentHeight: number;
  readonly cullMargin: number;
  readonly toBoxRect: (rect: DOMRect | null | undefined) => SnapshotBoxRect | null;
  readonly collectNonEmptyRects: (
    list: DOMRectList | readonly DOMRect[] | null | undefined,
  ) => SnapshotBoxRect[];
  readonly isRectVisible: (
    rect: SnapshotBoxRect,
    shiftX: number,
    contentWidth: number,
    contentHeight: number,
    margin?: number,
  ) => boolean;
  readonly prepareTextAndBaseline: (fontSizePx: number) => ListMarkerBaseline | null;
}

const ROMAN_TABLE: ReadonlyArray<readonly [number, string]> = [
  [1000, "M"], [900, "CM"], [500, "D"], [400, "CD"],
  [100, "C"], [90, "XC"], [50, "L"], [40, "XL"],
  [10, "X"], [9, "IX"], [5, "V"], [4, "IV"], [1, "I"],
];

const ORDERED_LIST_STYLE_TYPES = new Set([
  "decimal",
  "decimal-leading-zero",
  "lower-alpha",
  "lower-latin",
  "upper-alpha",
  "upper-latin",
  "lower-roman",
  "upper-roman",
  "lower-greek",
  "cjk-decimal",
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
  "hiragana",
  "katakana",
  "hiragana-iroha",
  "katakana-iroha",
]);

function parsePx(value: string | undefined | null): number {
  if (!value) return 0;
  const parsed = Number.parseFloat(value);
  return Number.isFinite(parsed) ? parsed : 0;
}

function isCollapsibleSpace(code: number): boolean {
  return code === 32 || code === 9 || code === 10 || code === 12 || code === 13;
}

function toAlphaMarker(n: number, upper: boolean): string {
  if (!Number.isFinite(n) || n <= 0) return String(n);
  let value = Math.trunc(n);
  let out = "";
  const base = upper ? 65 : 97;
  while (value > 0) {
    value -= 1;
    out = String.fromCharCode(base + (value % 26)) + out;
    value = Math.floor(value / 26);
  }
  return out;
}

function toRomanMarker(n: number, upper: boolean): string {
  if (!Number.isFinite(n) || n <= 0 || n > 3999) return String(n);
  let value = Math.trunc(n);
  let out = "";
  for (let i = 0; i < ROMAN_TABLE.length; i++) {
    const [num, sym] = ROMAN_TABLE[i];
    while (value >= num) {
      out += sym;
      value -= num;
    }
  }
  return upper ? out : out.toLowerCase();
}

export function formatListMarkerText(listStyleType: string | undefined, ordinal: number): string | null {
  const raw = (listStyleType ?? "").trim();
  const type = raw.toLowerCase();
  if (!type || type === "none") return null;
  if (type === "disc") return "\u2022";
  if (type === "circle") return "\u25E6";
  if (type === "square") return "\u25AA";
  if (type === "decimal") return `${ordinal}.`;
  if (type === "decimal-leading-zero") {
    return `${ordinal >= 0 && ordinal < 10 ? "0" : ""}${ordinal}.`;
  }
  if (type === "lower-alpha" || type === "lower-latin") return `${toAlphaMarker(ordinal, false)}.`;
  if (type === "upper-alpha" || type === "upper-latin") return `${toAlphaMarker(ordinal, true)}.`;
  if (type === "lower-roman") return `${toRomanMarker(ordinal, false)}.`;
  if (type === "upper-roman") return `${toRomanMarker(ordinal, true)}.`;
  if (
    (raw.startsWith('"') && raw.endsWith('"') && raw.length >= 2) ||
    (raw.startsWith("'") && raw.endsWith("'") && raw.length >= 2)
  ) {
    return raw.slice(1, -1) || null;
  }
  return `${ordinal}.`;
}

export function isOrderedListStyleType(listStyleType: string | undefined): boolean {
  const type = (listStyleType ?? "").trim().toLowerCase();
  return type !== "" && ORDERED_LIST_STYLE_TYPES.has(type);
}

/**
 * Build a fast stylesheet pre-filter for `display: none` so ordered-list
 * pre-scans skip hidden `<li>` items accurately without calling
 * `getComputedStyle` on thousands of visible preceding items.
 */
export function buildDisplayNoneHintMatcher(doc: Document): (el: Element) => boolean {
  const sheets = doc.styleSheets;
  if (!sheets || sheets.length === 0) return () => true;
  const selectors: string[] = [];
  const visited = new Set<CSSStyleSheet>();
  const walk = (rules: ArrayLike<CSSRule>): boolean => {
    for (let i = 0; i < rules.length; i++) {
      const rule = rules[i] as CSSRule & {
        selectorText?: string;
        style?: CSSStyleDeclaration;
        cssRules?: ArrayLike<CSSRule>;
        styleSheet?: CSSStyleSheet | null;
      };
      if (!rule) continue;
      if ("styleSheet" in rule || rule.type === 3) {
        let imported: CSSStyleSheet | null | undefined;
        try {
          imported = rule.styleSheet;
        } catch {
          return false;
        }
        if (!imported) return false;
        if (!visited.has(imported)) {
          visited.add(imported);
          try {
            if (imported.cssRules && !walk(imported.cssRules)) return false;
          } catch {
            return false;
          }
        }
        continue;
      }
      if (
        typeof rule.selectorText === "string" &&
        rule.selectorText &&
        rule.style &&
        typeof rule.style.getPropertyValue === "function"
      ) {
        const display = rule.style.getPropertyValue("display").trim().toLowerCase();
        if (display === "none" || display.includes("var(")) {
          selectors.push(rule.selectorText);
        }
      }
      if (rule.cssRules && rule.cssRules.length > 0 && !walk(rule.cssRules)) return false;
    }
    return true;
  };
  for (let i = 0; i < sheets.length; i++) {
    const sheet = sheets[i];
    if (!sheet || visited.has(sheet)) continue;
    visited.add(sheet);
    try {
      if (sheet.cssRules && !walk(sheet.cssRules)) return () => true;
    } catch {
      return () => true;
    }
  }
  if (selectors.length === 0) return () => false;
  const combined = selectors.join(",");
  let combinedWorks: boolean | null = null;
  return (el: Element): boolean => {
    if (typeof el.matches !== "function") return true;
    if (combinedWorks !== false) {
      try {
        const hit = el.matches(combined);
        combinedWorks = true;
        return hit;
      } catch {
        combinedWorks = false;
      }
    }
    for (let i = 0; i < selectors.length; i++) {
      try {
        if (el.matches(selectors[i])) return true;
      } catch {
        return true;
      }
    }
    return false;
  };
}

export function isHiddenListItem(
  el: Element,
  win: Window | null,
  mayHaveStyleDisplayNone: (el: Element) => boolean,
): boolean {
  const htmlEl = el as HTMLElement;
  if (htmlEl.style?.display === "none") return true;
  if (typeof el.hasAttribute === "function" && el.hasAttribute("hidden")) return true;
  if (!mayHaveStyleDisplayNone(el)) return false;
  const cs = win?.getComputedStyle?.(el);
  return cs?.display === "none";
}

export function advanceOrderedListItem(
  el: Element,
  nextOrdinal: number,
  listStep: number,
): number {
  const valAttr = typeof el.getAttribute === "function" ? el.getAttribute("value") : null;
  if (valAttr !== null && valAttr.trim() !== "") {
    const parsedVal = Number.parseInt(valAttr, 10);
    if (Number.isFinite(parsedVal)) return parsedVal + listStep;
  }
  return nextOrdinal + listStep;
}

export function computeInitialListOrdinal(
  listEl: Element,
  isOl: boolean,
  reversed: boolean,
  children: ArrayLike<Node>,
  win: Window | null,
  mayHaveStyleDisplayNone: (el: Element) => boolean,
): number {
  const rawStart =
    isOl && typeof listEl.getAttribute === "function" ? listEl.getAttribute("start") : null;
  const parsedStart =
    rawStart !== null && rawStart.trim() !== "" ? Number.parseInt(rawStart, 10) : NaN;
  if (Number.isFinite(parsedStart)) {
    return parsedStart;
  }
  if (reversed) {
    let liTotal = 0;
    for (let k = 0; k < children.length; k++) {
      const c = children[k];
      if (
        c.nodeType === 1 &&
        ((c as Element).tagName?.toUpperCase() ?? "") === "LI" &&
        !isHiddenListItem(c as Element, win, mayHaveStyleDisplayNone)
      ) {
        liTotal++;
      }
    }
    return liTotal;
  }
  return 1;
}

export function createOrderedListCounter(
  parent: Node,
  parentStyle: Pick<Partial<CSSStyleDeclaration>, "listStyleType">,
  children: ArrayLike<Node>,
  startIndex: number,
  win: Window | null,
  mayHaveStyleDisplayNone: (el: Element) => boolean,
): OrderedListCounter | null {
  if (parent.nodeType !== 1) return null;
  const listEl = parent as Element;
  const isOl = (listEl.tagName?.toUpperCase() ?? "") === "OL";
  if (!isOl && !isOrderedListStyleType(parentStyle.listStyleType)) return null;

  const reversed =
    isOl && typeof listEl.hasAttribute === "function" && listEl.hasAttribute("reversed");
  const step: 1 | -1 = reversed ? -1 : 1;
  let nextOrdinal = computeInitialListOrdinal(
    listEl,
    isOl,
    reversed,
    children,
    win,
    mayHaveStyleDisplayNone,
  );
  if (startIndex > 0) {
    for (let k = 0; k < startIndex; k++) {
      const c = children[k];
      if (
        c.nodeType === 1 &&
        ((c as Element).tagName?.toUpperCase() ?? "") === "LI" &&
        !isHiddenListItem(c as Element, win, mayHaveStyleDisplayNone)
      ) {
        nextOrdinal = advanceOrderedListItem(c as Element, nextOrdinal, step);
      }
    }
  }
  return { step, nextOrdinal };
}

export function advanceCulledListChild(
  counter: OrderedListCounter,
  el: Element,
  tag: string,
  win: Window | null,
  mayHaveStyleDisplayNone: (el: Element) => boolean,
): void {
  if (tag === "LI" && !isHiddenListItem(el, win, mayHaveStyleDisplayNone)) {
    counter.nextOrdinal = advanceOrderedListItem(el, counter.nextOrdinal, counter.step);
  }
}

export function consumeListItemOrdinal(
  counter: OrderedListCounter | null,
  el: Element,
  tag: string,
  display: string | undefined,
): number {
  if (!counter || (tag !== "LI" && display !== "list-item")) return 1;
  const valAttr = tag === "LI" && typeof el.getAttribute === "function" ? el.getAttribute("value") : null;
  if (valAttr !== null && valAttr.trim() !== "") {
    const parsedVal = Number.parseInt(valAttr, 10);
    if (Number.isFinite(parsedVal)) counter.nextOrdinal = parsedVal;
  }
  const itemOrdinal = counter.nextOrdinal;
  counter.nextOrdinal += counter.step;
  return itemOrdinal;
}

function firstVisibleTextGlyphBox(
  el: Element,
  probeRange: Range | null,
  toBoxRect: (rect: DOMRect | null | undefined) => SnapshotBoxRect | null,
): SnapshotBoxRect | null {
  if (!probeRange || typeof probeRange.getBoundingClientRect !== "function") return null;
  let cur: Node | null = el.firstChild;
  let depth = 0;
  while (cur && depth < 12) {
    if (cur.nodeType === 3) {
      const data = (cur as Text).data;
      let idx = 0;
      while (idx < data.length && isCollapsibleSpace(data.charCodeAt(idx))) idx++;
      if (idx < data.length) {
        try {
          probeRange.setStart(cur, idx);
          probeRange.setEnd(cur, Math.min(data.length, idx + 1));
          const box = toBoxRect(probeRange.getBoundingClientRect());
          if (box) return box;
        } catch {
          return null;
        }
      }
      cur = cur.nextSibling;
    } else if (cur.nodeType === 1) {
      if (cur.firstChild) {
        cur = cur.firstChild;
        depth++;
      } else {
        cur = cur.nextSibling;
      }
    } else {
      cur = cur.nextSibling;
    }
  }
  return null;
}

export function paintListItemMarker(params: PaintListItemMarkerParams): void {
  const {
    el,
    cs,
    ordinal,
    ctx,
    probeRange,
    shiftX,
    contentOffsetX,
    contentOffsetY,
    contentWidth,
    contentHeight,
    cullMargin,
    toBoxRect,
    collectNonEmptyRects,
    isRectVisible,
    prepareTextAndBaseline,
  } = params;

  if ((cs.display ?? "").trim().toLowerCase() !== "list-item") return;
  const writingMode = cs.writingMode || "horizontal-tb";
  if (writingMode.startsWith("vertical-") || writingMode.startsWith("sideways-")) return;
  const listStyleImg = (cs.listStyleImage ?? "").trim().toLowerCase();
  if (listStyleImg && listStyleImg !== "none") return;
  const marker = formatListMarkerText(cs.listStyleType, ordinal);
  if (!marker) return;

  // Use the element's true first fragmentation box across all pages so a
  // multi-line `<li>` split across page N -> N+1 only paints its marker on
  // page N and never duplicates it over continuation text on page N+1.
  let allRects: SnapshotBoxRect[];
  if (typeof el.getClientRects === "function") {
    allRects = collectNonEmptyRects(el.getClientRects());
    if (allRects.length === 0 && typeof el.getBoundingClientRect === "function") {
      const box = toBoxRect(el.getBoundingClientRect());
      allRects = box ? [box] : [];
    }
  } else if (typeof el.getBoundingClientRect === "function") {
    const box = toBoxRect(el.getBoundingClientRect());
    allRects = box ? [box] : [];
  } else {
    allRects = [];
  }
  if (allRects.length === 0) return;
  const firstRect = allRects[0];
  if (!isRectVisible(firstRect, shiftX, contentWidth, contentHeight, 4)) return;
  const fontSizePx = parsePx(cs.fontSize) || 16;

  const calibrated = prepareTextAndBaseline(fontSizePx);
  const glyphBox = firstVisibleTextGlyphBox(el, probeRange, toBoxRect);
  const validGlyphBox =
    glyphBox !== null &&
    Math.abs(glyphBox.top - firstRect.top) < fontSizePx * 2.2 &&
    glyphBox.right + shiftX >= -cullMargin &&
    glyphBox.left + shiftX <= contentWidth + cullMargin
      ? glyphBox
      : null;
  const lineTop = validGlyphBox
    ? validGlyphBox.top
    : firstRect.top + parsePx(cs.paddingTop) + parsePx(cs.borderTopWidth);
  const lineHeight = validGlyphBox ? validGlyphBox.height : Math.min(firstRect.height, fontSizePx * 1.35);

  let baselineY: number;
  if (calibrated) {
    const extra = lineHeight - calibrated.height;
    const halfLeading = extra > fontSizePx * 0.25 ? Math.min(extra * 0.5, fontSizePx * 0.5) : 0;
    baselineY = contentOffsetY + lineTop + calibrated.ascent + halfLeading;
  } else {
    baselineY = contentOffsetY + lineTop + lineHeight * 0.82;
  }

  const inside = (cs.listStylePosition || "").trim().toLowerCase() === "inside";
  const rtl = (cs.direction || "").trim().toLowerCase() === "rtl";
  const textIndent = parsePx(cs.textIndent);
  ctx.fillStyle = cs.color || "#000";
  ctx.textBaseline = "alphabetic";
  if (inside) {
    if (rtl) {
      ctx.textAlign = "right";
      const x =
        contentOffsetX +
        firstRect.right -
        parsePx(cs.borderRightWidth) -
        parsePx(cs.paddingRight) -
        textIndent +
        shiftX;
      ctx.fillText(marker, x, baselineY);
    } else {
      ctx.textAlign = "left";
      const x =
        contentOffsetX +
        firstRect.left +
        parsePx(cs.borderLeftWidth) +
        parsePx(cs.paddingLeft) +
        textIndent +
        shiftX;
      ctx.fillText(marker, x, baselineY);
    }
  } else {
    const gap = fontSizePx * 0.42;
    if (rtl) {
      ctx.textAlign = "left";
      ctx.fillText(marker, contentOffsetX + firstRect.right + shiftX + gap, baselineY);
    } else {
      ctx.textAlign = "right";
      ctx.fillText(marker, contentOffsetX + firstRect.left + shiftX - gap, baselineY);
    }
  }
  ctx.textAlign = "left";
}
