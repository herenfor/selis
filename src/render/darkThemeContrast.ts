import { PAGE_BACKGROUND_SOURCE_ATTR } from "./pageBackgroundLanes";

export interface DarkThemeComputedStyle {
  color: string;
  backgroundColor: string;
  backgroundImage: string;
  opacity: string;
  display?: string;
  visibility?: string;
}

export interface DarkThemeStyleAdapter {
  getComputedStyle(element: Element): DarkThemeComputedStyle;
  setColor(element: Element, color: string, priority?: string): void;
  mark(element: Element): void;
  unmark?(element: Element): void;
  getColor?(element: Element): { value: string; priority: string; hasInline: boolean } | null;
  restoreColor?(
    element: Element,
    originalValue: string,
    originalPriority: string,
    hadInlineColor: boolean,
    hadStyleAttribute: boolean,
  ): void;
}

export interface DarkThemeContrastRecord {
  element: Element;
  originalValue: string;
  originalPriority: string;
  hadInlineColor: boolean;
  hadStyleAttribute: boolean;
  appliedColor: string;
}

export interface DarkThemeContrastOptions {
  theme: "dark" | "light" | "sepia" | "gray";
  /** The theme's text color ("#rrggbb") when it is not the built-in one (user themes). */
  foreground?: string;
  adapter?: DarkThemeStyleAdapter;
  /**
   * 本轮用户自定义 CSS 是否明确声明了该元素的 color。
   * 由接线层识别规则来源，不从颜色值反推用户意图。
   */
  userOwnsColor?: (element: Element) => boolean;
  /**
   * 收集被修改元素的记录，供后续可撤销修补使用。
   */
  records?: DarkThemeContrastRecord[];
}

export const DARK_THEME_FOREGROUND = { r: 212, g: 212, b: 212, a: 1 } as const;
export const DARK_THEME_CANDIDATE = "#1a1a1a";
export const DARK_THEME_MARKER = "data-reader-dark-contrast";

interface Rgba {
  r: number;
  g: number;
  b: number;
  a: number;
}

const RGB = /^rgba?\(\s*([\d.]+)\s*,\s*([\d.]+)\s*,\s*([\d.]+)(?:\s*,\s*([\d.]+))?\s*\)$/i;
const MODERN_RGB = /^rgba?\(\s*([\d.]+)\s+([\d.]+)\s+([\d.]+)(?:\s*\/\s*([\d.]+%?))?\s*\)$/i;

const READER_OWNED_STYLE_MARKERS = new Set([
  "font-fallback",
  "overrides",
  "theme",
  "multi-image-groups",
  "linked-image-pages",
  "fullpage-image",
  "scroll-mode",
  "media-playback",
  "note-highlights",
  "leading-column",
]);

const INLINE_COLOR_RE = /(?:^|[;\s])(?:color|all)\s*:/i;
const INLINE_BG_OR_VISIBILITY_RE =
  /(?:^|[;\s])(?:background(?:-color|-image)?|opacity|display|visibility|all)\s*:/i;
const NON_WHITESPACE_RE = /\S/;

function channel(value: string): number | null {
  const parsed = Number(value);
  return Number.isFinite(parsed) ? Math.max(0, Math.min(255, parsed)) : null;
}

function alpha(value: string | undefined): number | null {
  if (value === undefined) return 1;
  const parsed = value.endsWith("%") ? Number(value.slice(0, -1)) / 100 : Number(value);
  return Number.isFinite(parsed) ? Math.max(0, Math.min(1, parsed)) : null;
}

/** Parse the computed RGB forms used by WebView2/Chromium, plus hex for tests. */
export function parseRgba(value: string): Rgba | null {
  const input = value.trim().toLowerCase();
  if (input === "transparent") return { r: 0, g: 0, b: 0, a: 0 };
  const hex = /^#([\da-f]{3,8})$/i.exec(input);
  if (hex) {
    const raw = hex[1];
    const expanded = raw.length <= 4 ? raw.split("").map((item) => item + item).join("") : raw;
    if (expanded.length !== 6 && expanded.length !== 8) return null;
    return {
      r: parseInt(expanded.slice(0, 2), 16),
      g: parseInt(expanded.slice(2, 4), 16),
      b: parseInt(expanded.slice(4, 6), 16),
      a: expanded.length === 8 ? parseInt(expanded.slice(6, 8), 16) / 255 : 1,
    };
  }
  const match = RGB.exec(input) ?? MODERN_RGB.exec(input);
  if (!match) return null;
  const r = channel(match[1]);
  const g = channel(match[2]);
  const b = channel(match[3]);
  const a = alpha(match[4]);
  return r === null || g === null || b === null || a === null ? null : { r, g, b, a };
}

const DARK_CANDIDATE_RGBA = parseRgba(DARK_THEME_CANDIDATE)!;

export function compositeRgba(foreground: Rgba, background: Rgba): Rgba {
  const outAlpha = foreground.a + background.a * (1 - foreground.a);
  if (outAlpha <= 0) return { r: 0, g: 0, b: 0, a: 0 };
  return {
    r: (foreground.r * foreground.a + background.r * background.a * (1 - foreground.a)) / outAlpha,
    g: (foreground.g * foreground.a + background.g * background.a * (1 - foreground.a)) / outAlpha,
    b: (foreground.b * foreground.a + background.b * background.a * (1 - foreground.a)) / outAlpha,
    a: outAlpha,
  };
}

function relativeLuminance(color: Rgba): number {
  const linear = (value: number): number => {
    const srgb = value / 255;
    return srgb <= 0.03928 ? srgb / 12.92 : ((srgb + 0.055) / 1.055) ** 2.4;
  };
  return 0.2126 * linear(color.r) + 0.7152 * linear(color.g) + 0.0722 * linear(color.b);
}

export function contrastRatio(foreground: Rgba, background: Rgba): number {
  const fg = relativeLuminance(foreground);
  const bg = relativeLuminance(background);
  return (Math.max(fg, bg) + 0.05) / (Math.min(fg, bg) + 0.05);
}

/** Lazy, zero-allocation check for whether an element subtree contains non-whitespace text. */
function hasNonWhitespaceText(root: Element): boolean {
  const stack: Node[] = [];
  for (let child = root.firstChild; child; child = child.nextSibling) {
    if (child.nodeType === 3) {
      if (NON_WHITESPACE_RE.test(child.nodeValue ?? "")) return true;
    } else if (child.nodeType === 1) {
      stack.push(child);
    }
  }
  while (stack.length > 0) {
    const node = stack.pop()!;
    for (let child = node.firstChild; child; child = child.nextSibling) {
      if (child.nodeType === 3) {
        if (NON_WHITESPACE_RE.test(child.nodeValue ?? "")) return true;
      } else if (child.nodeType === 1) {
        stack.push(child);
      }
    }
  }
  return false;
}

function defaultAdapter(doc: Document): DarkThemeStyleAdapter | null {
  const win = doc.defaultView;
  if (!win || typeof win.getComputedStyle !== "function") return null;
  const htmlEl = doc.documentElement;
  const bodyEl = doc.body;
  return {
    getComputedStyle: (element) => {
      const style = win.getComputedStyle(element);
      // A12 only places PAGE_BACKGROUND_SOURCE_ATTR on html/body; avoid attribute
      // lookups on every descendant during contrast inspection.
      const isRootBgHost = element === htmlEl || element === bodyEl;
      return {
        color: style.color,
        backgroundColor: style.backgroundColor,
        backgroundImage: (isRootBgHost ? element.getAttribute(PAGE_BACKGROUND_SOURCE_ATTR) : null) || style.backgroundImage,
        opacity: style.opacity,
        display: style.display,
        visibility: style.visibility,
      };
    },
    setColor: (element, color, priority = "") => {
      (element as HTMLElement).style.setProperty("color", color, priority);
    },
    mark: (element) => element.setAttribute(DARK_THEME_MARKER, "1"),
    unmark: (element) => element.removeAttribute(DARK_THEME_MARKER),
    getColor: (element) => {
      const el = element as HTMLElement;
      if (!el.style) return null;
      const value =
        typeof el.style.getPropertyValue === "function"
          ? el.style.getPropertyValue("color")
          : typeof el.style.color === "string"
            ? el.style.color
            : "";
      const priority =
        typeof el.style.getPropertyPriority === "function"
          ? el.style.getPropertyPriority("color")
          : "";
      const hasInline =
        value.trim() !== "" || (el.getAttribute?.("style")?.includes("color") ?? false);
      return { value, priority, hasInline };
    },
    restoreColor: (
      element,
      originalValue,
      originalPriority,
      hadInlineColor,
      hadStyleAttribute,
    ) => {
      const el = element as HTMLElement;
      if (!el.style) return;
      if (hadInlineColor) {
        el.style.setProperty("color", originalValue, originalPriority);
      } else {
        el.style.removeProperty("color");
        if (!hadStyleAttribute && el.getAttribute?.("style") === "") {
          el.removeAttribute("style");
        }
      }
    },
  };
}

export const GRAY_THEME_FOREGROUND = { r: 212, g: 212, b: 216, a: 1 } as const;

function nearThemeForeground(color: Rgba, target: Rgba): boolean {
  return Math.max(
    Math.abs(color.r - target.r),
    Math.abs(color.g - target.g),
    Math.abs(color.b - target.b),
  ) <= 8;
}

function chooseDarkThemeTextRepair(input: {
  foreground: Rgba;
  background: Rgba;
  themeForeground: string;
  themeForegroundRgba: Rgba;
  userOwnsColor: boolean;
}): { color: string; rgba: Rgba } | null {
  const { foreground, background, themeForeground, themeForegroundRgba, userOwnsColor } = input;
  if (userOwnsColor) return null;

  const current = contrastRatio(compositeRgba(foreground, background), background);
  if (current >= 4.5) return null;

  let candidate: string;
  let candidateRgba: Rgba;
  if (nearThemeForeground(foreground, themeForegroundRgba)) {
    // 保留已有方向：主题浅字落在作者浅色底上。
    candidate = DARK_THEME_CANDIDATE;
    candidateRgba = DARK_CANDIDATE_RGBA;
  } else {
    // 新方向仅处理不透明的黑/深灰正文，保留作者彩字/半透明装饰。
    const maxChannel = Math.max(foreground.r, foreground.g, foreground.b);
    const minChannel = Math.min(foreground.r, foreground.g, foreground.b);
    const neutral = maxChannel - minChannel <= 12;
    if (!neutral || foreground.a < 1 || maxChannel > 128) return null;
    candidate = themeForeground;
    candidateRgba = themeForegroundRgba;
  }

  const repaired = contrastRatio(candidateRgba, background);
  return repaired >= 4.5 && repaired >= current + 1.5
    ? { color: candidate, rgba: candidateRgba }
    : null;
}

interface BackgroundState {
  color: Rgba;
  unsafe: boolean;
}

interface PendingRepair {
  element: Element;
  repaired: string;
  originalValue: string;
  originalPriority: string;
  hadInlineColor: boolean;
  hadStyleAttribute: boolean;
}

function hasUnsafeOpacity(value: string): boolean {
  const normalized = value.trim();
  if (!normalized) return true;
  const parsed = Number(normalized);
  return !Number.isFinite(parsed) || parsed < 1;
}

/** Read one element's background contribution without walking its ancestors. */
function extendBackground(parent: BackgroundState, style: DarkThemeComputedStyle): BackgroundState {
  const hasBackgroundImage = style.backgroundImage.trim() !== "none";
  const background = parseRgba(style.backgroundColor);
  const unsafe = parent.unsafe || hasBackgroundImage || hasUnsafeOpacity(style.opacity) || !background;
  return unsafe || !background
    ? { color: parent.color, unsafe: true }
    : { color: compositeRgba(background, parent.color), unsafe: false };
}

function snapshotOriginalColor(
  element: Element,
  adapter: DarkThemeStyleAdapter,
): { originalValue: string; originalPriority: string; hadInlineColor: boolean; hadStyleAttribute: boolean } {
  let originalValue = "";
  let originalPriority = "";
  let hadInlineColor = false;
  const hasStyleAttr = typeof element.hasAttribute === "function" ? element.hasAttribute("style") : false;
  let hadStyleAttribute = hasStyleAttr;

  if (adapter.getColor) {
    const info = adapter.getColor(element);
    if (info) {
      originalValue = info.value;
      originalPriority = info.priority;
      hadInlineColor = info.hasInline;
      hadStyleAttribute = hasStyleAttr || info.hasInline;
    }
  } else {
    const el = element as HTMLElement;
    if (el.style) {
      originalValue =
        typeof el.style.getPropertyValue === "function"
          ? el.style.getPropertyValue("color")
          : typeof el.style.color === "string"
            ? el.style.color
            : "";
      originalPriority =
        typeof el.style.getPropertyPriority === "function"
          ? el.style.getPropertyPriority("color")
          : "";
      hadInlineColor =
        originalValue.trim() !== "" ||
        (typeof el.getAttribute === "function" && (el.getAttribute("style")?.includes("color") ?? false));
    }
  }
  return { originalValue, originalPriority, hadInlineColor, hadStyleAttribute };
}

interface ExtractedSheetSelectors {
  colorSelectors: string[];
  bgSelectors: string[];
  requiresFullWalk: boolean;
}

const sheetSelectorCache = new WeakMap<CSSStyleSheet, ExtractedSheetSelectors>();

function stripPseudoElements(selector: string): string {
  return selector.replace(/::?[\w-]+(?:\([^)]*\))?/g, (token) => {
    // Strip pseudo-elements (`::before`, `::first-line`, `:before`, etc.) that
    // cannot match in `querySelectorAll`, while keeping real structural pseudo-classes.
    if (token.startsWith("::")) return "";
    const lower = token.toLowerCase();
    if (
      lower === ":before" ||
      lower === ":after" ||
      lower === ":first-line" ||
      lower === ":first-letter"
    ) {
      return "";
    }
    return token;
  }).trim();
}

function collectCssRuleSelectors(
  rules: ArrayLike<CSSRule>,
  colorSelectors: Set<string>,
  bgSelectors: Set<string>,
): boolean {
  for (let i = 0; i < rules.length; i++) {
    const rule = rules[i] as CSSRule & {
      selectorText?: string;
      style?: CSSStyleDeclaration;
      cssRules?: ArrayLike<CSSRule>;
    };
    if (!rule) continue;
    if (typeof rule.selectorText === "string" && rule.style) {
      const style = rule.style;
      const getProp = (prop: string): string =>
        typeof style.getPropertyValue === "function" ? style.getPropertyValue(prop) : "";
      const hasAll = getProp("all").trim() !== "";
      const hasColor = hasAll || getProp("color").trim() !== "";
      const hasBg =
        hasAll ||
        getProp("background").trim() !== "" ||
        getProp("background-color").trim() !== "" ||
        getProp("background-image").trim() !== "" ||
        getProp("opacity").trim() !== "" ||
        getProp("display").trim() !== "" ||
        getProp("visibility").trim() !== "";
      if (hasColor || hasBg) {
        for (const rawPart of rule.selectorText.split(",")) {
          const cleaned = stripPseudoElements(rawPart);
          if (!cleaned) continue;
          if (cleaned === "*") return true; // Universal rule affects every node -> full 2-phase walk.
          if (hasColor) colorSelectors.add(cleaned);
          if (hasBg) bgSelectors.add(cleaned);
        }
      }
      continue;
    }
    if (rule.cssRules && rule.cssRules.length > 0) {
      if (collectCssRuleSelectors(rule.cssRules, colorSelectors, bgSelectors)) {
        return true;
      }
    }
  }
  return false;
}

function extractSheetSelectors(sheet: CSSStyleSheet): ExtractedSheetSelectors {
  const owner = sheet.ownerNode as Element | null;
  const isMutableUserCss = owner?.getAttribute?.("data-reader") === "user-css";
  if (!isMutableUserCss) {
    const cached = sheetSelectorCache.get(sheet);
    if (cached) return cached;
  }
  const colorSet = new Set<string>();
  const bgSet = new Set<string>();
  let requiresFullWalk = false;
  try {
    const rules = sheet.cssRules;
    if (rules) {
      requiresFullWalk = collectCssRuleSelectors(rules, colorSet, bgSet);
    }
  } catch {
    // Cross-origin / inaccessible CSSOM: fall back to full 2-phase walk safely.
    requiresFullWalk = true;
  }
  const result: ExtractedSheetSelectors = {
    colorSelectors: Array.from(colorSet),
    bgSelectors: Array.from(bgSet),
    requiresFullWalk,
  };
  if (!isMutableUserCss) {
    sheetSelectorCache.set(sheet, result);
  }
  return result;
}

function collectAuthorStyleSelectors(doc: Document): ExtractedSheetSelectors {
  const colorSelectors: string[] = [];
  const bgSelectors: string[] = [];
  const sheets = doc.styleSheets;

  const nonReaderStyleElements = typeof doc.getElementsByTagName === "function"
    ? Array.from(doc.getElementsByTagName("style")).filter((el) => {
        const marker = el.getAttribute?.("data-reader");
        return !marker || !READER_OWNED_STYLE_MARKERS.has(marker);
      })
    : [];
  const linkElements = typeof doc.getElementsByTagName === "function"
    ? Array.from(doc.getElementsByTagName("link")).filter(
        (el) => (el.getAttribute?.("rel") ?? "").toLowerCase().includes("stylesheet"),
      )
    : [];

  // Environments without CSSOM `doc.styleSheets` (e.g. linkedom) that still contain
  // author `<style>` or `<link rel="stylesheet">` fall back to full 2-phase walk.
  if (!sheets || (sheets.length === 0 && (nonReaderStyleElements.length > 0 || linkElements.length > 0))) {
    if (nonReaderStyleElements.length > 0 || linkElements.length > 0) {
      return { colorSelectors, bgSelectors, requiresFullWalk: true };
    }
    return { colorSelectors, bgSelectors, requiresFullWalk: false };
  }

  for (let i = 0; i < sheets.length; i++) {
    const sheet = sheets[i];
    if (!sheet) continue;
    const owner = sheet.ownerNode as Element | null;
    const marker = owner?.getAttribute?.("data-reader");
    if (marker && READER_OWNED_STYLE_MARKERS.has(marker)) continue;
    const extracted = extractSheetSelectors(sheet);
    if (extracted.requiresFullWalk) {
      return { colorSelectors: [], bgSelectors: [], requiresFullWalk: true };
    }
    for (const s of extracted.colorSelectors) colorSelectors.push(s);
    for (const s of extracted.bgSelectors) bgSelectors.push(s);
  }
  return { colorSelectors, bgSelectors, requiresFullWalk: false };
}

function queryMatchesInto(root: Element, selectors: readonly string[], out: Set<Element>): void {
  if (selectors.length === 0 || typeof root.querySelectorAll !== "function") return;
  try {
    const nodes = root.querySelectorAll(selectors.join(","));
    for (let i = 0; i < nodes.length; i++) out.add(nodes[i]);
    return;
  } catch {
    // One exotic author selector in the batch failed; query individually so valid rules still apply.
  }
  for (const selector of selectors) {
    try {
      const nodes = root.querySelectorAll(selector);
      for (let i = 0; i < nodes.length; i++) out.add(nodes[i]);
    } catch {
      // Ignore unqueryable pseudo/vendor selectors.
    }
  }
}

function commitPendingRepairs(
  pendingRepairs: readonly PendingRepair[],
  adapter: DarkThemeStyleAdapter,
  records?: DarkThemeContrastRecord[],
): number {
  let fixed = 0;
  for (const item of pendingRepairs) {
    adapter.setColor(item.element, item.repaired, item.originalPriority);
    adapter.mark(item.element);
    fixed++;
    if (records) {
      records.push({
        element: item.element,
        originalValue: item.originalValue,
        originalPriority: item.originalPriority,
        hadInlineColor: item.hadInlineColor,
        hadStyleAttribute: item.hadStyleAttribute,
        appliedColor: item.repaired,
      });
    }
  }
  return fixed;
}

/**
 * Full-tree 2-phase walk:
 * - Phase 1: Pure read-only top-down DFS (reads `getComputedStyle` once per element).
 * - Phase 2: Pure write batch (zero `getComputedStyle` after first write).
 */
function applyTwoPhaseFullWalk(
  body: Element,
  rootBackground: BackgroundState,
  themeForeground: string,
  themeForegroundRgba: Rgba,
  adapter: DarkThemeStyleAdapter,
  options: DarkThemeContrastOptions,
): number {
  const pendingRepairs: PendingRepair[] = [];

  const visit = (element: Element, inheritedBackground: BackgroundState): void => {
    const style = adapter.getComputedStyle(element);
    if (style.display === "none" || style.visibility === "hidden") return;
    const background = extendBackground(inheritedBackground, style);
    if (!background.unsafe && element.getAttribute(DARK_THEME_MARKER) !== "1") {
      const foreground = parseRgba(style.color);
      if (foreground && hasNonWhitespaceText(element)) {
        const repair = chooseDarkThemeTextRepair({
          foreground,
          background: background.color,
          themeForeground,
          themeForegroundRgba,
          userOwnsColor: options.userOwnsColor?.(element) ?? false,
        });
        if (repair !== null) {
          const snapshot = snapshotOriginalColor(element, adapter);
          pendingRepairs.push({
            element,
            repaired: repair.color,
            ...snapshot,
          });
        }
      }
    }
    for (let child = element.firstElementChild; child; child = child.nextElementSibling) {
      visit(child, background);
    }
  };

  visit(body, rootBackground);
  return commitPendingRepairs(pendingRepairs, adapter, options.records);
}

/**
 * Narrowed 2-phase walk for real DOM documents (`options.adapter === undefined`):
 * Targets only elements with inline/legacy color or background declarations and
 * author stylesheet rule matches, reading memoized computed styles in Phase 1
 * and committing all inline color writes in Phase 2.
 */
function applyNarrowedRealDomContrast(
  doc: Document,
  body: Element,
  rootBackground: BackgroundState,
  themeForeground: string,
  themeForegroundRgba: Rgba,
  adapter: DarkThemeStyleAdapter,
  options: DarkThemeContrastOptions,
): number {
  const bodyStyle = adapter.getComputedStyle(body);
  if (bodyStyle.display === "none" || bodyStyle.visibility === "hidden") return 0;
  const bodyBackground = extendBackground(rootBackground, bodyStyle);
  if (bodyBackground.unsafe) return 0;

  const extracted = collectAuthorStyleSelectors(doc);
  if (extracted.requiresFullWalk) {
    // Reuse already-read bodyStyle by running a full 2-phase walk starting at body's children.
    const pendingRepairs: PendingRepair[] = [];
    if (body.getAttribute(DARK_THEME_MARKER) !== "1") {
      const bodyFg = parseRgba(bodyStyle.color);
      if (bodyFg && hasNonWhitespaceText(body)) {
        const bodyRepair = chooseDarkThemeTextRepair({
          foreground: bodyFg,
          background: bodyBackground.color,
          themeForeground,
          themeForegroundRgba,
          userOwnsColor: options.userOwnsColor?.(body) ?? false,
        });
        if (bodyRepair !== null) {
          pendingRepairs.push({
            element: body,
            repaired: bodyRepair.color,
            ...snapshotOriginalColor(body, adapter),
          });
        }
      }
    }
    const visit = (element: Element, inheritedBackground: BackgroundState): void => {
      const style = adapter.getComputedStyle(element);
      if (style.display === "none" || style.visibility === "hidden") return;
      const background = extendBackground(inheritedBackground, style);
      if (!background.unsafe && element.getAttribute(DARK_THEME_MARKER) !== "1") {
        const foreground = parseRgba(style.color);
        if (foreground && hasNonWhitespaceText(element)) {
          const repair = chooseDarkThemeTextRepair({
            foreground,
            background: background.color,
            themeForeground,
            themeForegroundRgba,
            userOwnsColor: options.userOwnsColor?.(element) ?? false,
          });
          if (repair !== null) {
            pendingRepairs.push({
              element,
              repaired: repair.color,
              ...snapshotOriginalColor(element, adapter),
            });
          }
        }
      }
      for (let child = element.firstElementChild; child; child = child.nextElementSibling) {
        visit(child, background);
      }
    };
    for (let child = body.firstElementChild; child; child = child.nextElementSibling) {
      visit(child, bodyBackground);
    }
    return commitPendingRepairs(pendingRepairs, adapter, options.records);
  }

  // Collect narrowed candidate sets in a single DOM query pass.
  const colorCandidates = new Set<Element>();
  const bgCandidates = new Set<Element>();

  if (typeof body.querySelectorAll === "function") {
    const inlineOrLegacy = body.querySelectorAll("[style], [color], [bgcolor], [text]");
    for (let i = 0; i < inlineOrLegacy.length; i++) {
      const el = inlineOrLegacy[i];
      if (el.hasAttribute("color") || el.hasAttribute("text")) colorCandidates.add(el);
      if (el.hasAttribute("bgcolor")) bgCandidates.add(el);
      const inlineStyle = el.getAttribute("style");
      if (inlineStyle) {
        if (INLINE_COLOR_RE.test(inlineStyle)) colorCandidates.add(el);
        if (INLINE_BG_OR_VISIBILITY_RE.test(inlineStyle)) bgCandidates.add(el);
      }
    }
    queryMatchesInto(body, extracted.colorSelectors, colorCandidates);
    queryMatchesInto(body, extracted.bgSelectors, bgCandidates);
  }

  // Memoized read cache up to `body` (zero duplicate getComputedStyle reads).
  interface CachedNodeState {
    style: DarkThemeComputedStyle;
    bg: BackgroundState;
    hidden: boolean;
  }
  const cache = new Map<Element, CachedNodeState>([
    [body, { style: bodyStyle, bg: bodyBackground, hidden: false }],
  ]);

  const readNodeState = (element: Element): CachedNodeState => {
    const existing = cache.get(element);
    if (existing) return existing;
    const chain: Element[] = [];
    let cursor: Element | null = element;
    while (cursor && !cache.has(cursor)) {
      chain.push(cursor);
      cursor = cursor.parentElement;
    }
    let parentState: CachedNodeState =
      (cursor ? cache.get(cursor) : undefined) ?? {
        style: bodyStyle,
        bg: bodyBackground,
        hidden: false,
      };
    for (let i = chain.length - 1; i >= 0; i--) {
      const node = chain[i];
      if (parentState.hidden) {
        const state: CachedNodeState = {
          style: parentState.style,
          bg: parentState.bg,
          hidden: true,
        };
        cache.set(node, state);
        parentState = state;
        continue;
      }
      const style = adapter.getComputedStyle(node);
      const hidden = style.display === "none" || style.visibility === "hidden";
      const bg = hidden ? parentState.bg : extendBackground(parentState.bg, style);
      const state: CachedNodeState = { style, bg, hidden };
      cache.set(node, state);
      parentState = state;
    }
    return cache.get(element)!;
  };

  // Expand subtrees ONLY for safe, visible, non-transparent background boxes
  // (e.g. light callout panels where inherited theme light text needs dark repair).
  const checkSet = new Set<Element>(colorCandidates);
  const expandBgSubtree = (root: Element): void => {
    const state = readNodeState(root);
    if (state.hidden || state.bg.unsafe) return;
    checkSet.add(root);
    for (let child = root.firstElementChild; child; child = child.nextElementSibling) {
      expandBgSubtree(child);
    }
  };
  for (const bgEl of bgCandidates) {
    const state = readNodeState(bgEl);
    if (state.hidden || state.bg.unsafe) continue;
    const ownBg = parseRgba(state.style.backgroundColor);
    if (ownBg && ownBg.a > 0) {
      expandBgSubtree(bgEl);
    }
  }

  // Evaluate body itself + all narrowed candidates in Phase 1 (pure read).
  const pendingRepairs: PendingRepair[] = [];
  const repairedColorByElement = new Map<Element, Rgba>();

  const evaluateCandidate = (element: Element, hasExplicitColorSource: boolean): void => {
    const state = readNodeState(element);
    if (state.hidden || state.bg.unsafe) return;
    if (element.getAttribute(DARK_THEME_MARKER) === "1") return;
    if (!hasNonWhitespaceText(element)) return;

    // Simulate top-down CSS color inheritance from already-scheduled ancestor repairs:
    // if an element has no explicit color source of its own, it will inherit its
    // repaired ancestor's color once Phase 2 commits, avoiding redundant inline writes.
    let effectiveForeground = parseRgba(state.style.color);
    if (!hasExplicitColorSource) {
      for (let ancestor = element.parentElement; ancestor; ancestor = ancestor.parentElement) {
        const inheritedRepair = repairedColorByElement.get(ancestor);
        if (inheritedRepair) {
          effectiveForeground = inheritedRepair;
          break;
        }
        if (ancestor === body) break;
      }
    }
    if (!effectiveForeground) return;

    const repair = chooseDarkThemeTextRepair({
      foreground: effectiveForeground,
      background: state.bg.color,
      themeForeground,
      themeForegroundRgba,
      userOwnsColor: options.userOwnsColor?.(element) ?? false,
    });
    if (repair !== null) {
      repairedColorByElement.set(element, repair.rgba);
      pendingRepairs.push({
        element,
        repaired: repair.color,
        ...snapshotOriginalColor(element, adapter),
      });
    }
  };

  evaluateCandidate(body, true);

  // Order candidates top-down (shallowest depth first) so parent repairs are
  // visible to descendants during inheritance simulation.
  if (checkSet.size > 0) {
    const ordered = Array.from(checkSet);
    if (ordered.length > 1) {
      const depthCache = new Map<Element, number>();
      const depthOf = (el: Element): number => {
        const cached = depthCache.get(el);
        if (cached !== undefined) return cached;
        let d = 0;
        for (let cur = el.parentElement; cur && cur !== body; cur = cur.parentElement) d++;
        depthCache.set(el, d);
        return d;
      };
      ordered.sort((a, b) => depthOf(a) - depthOf(b));
    }
    for (const el of ordered) {
      if (el === body) continue;
      evaluateCandidate(el, colorCandidates.has(el));
    }
  }

  // Phase 2: Pure write batch (zero getComputedStyle calls after first write).
  return commitPendingRepairs(pendingRepairs, adapter, options.records);
}

/** Apply conservative dark-theme contrast fixes once to one loaded chapter. */
export function applyDarkThemeContrast(doc: Document, options: DarkThemeContrastOptions): number {
  if (options.theme !== "dark" && options.theme !== "gray") return 0;
  const themeForeground = options.foreground ?? (options.theme === "gray" ? "#d4d4d8" : "#d4d4d4");
  const themeForegroundRgba = parseRgba(themeForeground);
  if (!themeForegroundRgba) return 0;
  const adapter = options.adapter ?? defaultAdapter(doc);
  if (!adapter || !doc.body) return 0;

  // Compute the html ancestor baseline once (Phase 1 read).
  const ancestors: Element[] = [];
  for (let current = doc.body.parentElement; current; current = current.parentElement) ancestors.unshift(current);
  let rootBackground: BackgroundState = {
    color: { r: 255, g: 255, b: 255, a: 1 },
    unsafe: false,
  };
  for (const ancestor of ancestors) {
    const style = adapter.getComputedStyle(ancestor);
    if (style.display === "none" || style.visibility === "hidden") return 0;
    rootBackground = extendBackground(rootBackground, style);
  }

  // Custom adapters (unit test mocks) traverse the full tree in 2 strict phases so
  // mock style maps without real CSS rules/attributes keep exact read parity.
  if (options.adapter) {
    return applyTwoPhaseFullWalk(
      doc.body,
      rootBackground,
      themeForeground,
      themeForegroundRgba,
      adapter,
      options,
    );
  }

  return applyNarrowedRealDomContrast(
    doc,
    doc.body,
    rootBackground,
    themeForeground,
    themeForegroundRgba,
    adapter,
    options,
  );
}

/**
 * 撤销深色对比度修补：
 * 仅恢复自己写入的 inline color 及 marker（包括原 value、priority 与 style 属性是否存在）。
 * 中途外部改了颜色的元素不覆盖外部新值，仅移除 marker。
 * 严格两阶段先读后写，避免无 getColor 适配器时的读写交错回流。
 */
export function revertDarkThemeContrast(
  records: readonly DarkThemeContrastRecord[],
  adapter?: DarkThemeStyleAdapter,
): number {
  // Phase 1: Pure read of current colors for all marked records.
  const decisions: Array<{ record: DarkThemeContrastRecord; el: HTMLElement; unchanged: boolean }> = [];
  for (const record of records) {
    const el = record.element as HTMLElement;
    if (!el || typeof el.getAttribute !== "function") continue;
    if (el.getAttribute(DARK_THEME_MARKER) !== "1") continue;

    let currentColor = "";
    if (adapter?.getColor) {
      currentColor = adapter.getColor(el)?.value ?? "";
    } else if (adapter?.getComputedStyle) {
      currentColor = adapter.getComputedStyle(el).color;
    } else if (typeof el.style?.getPropertyValue === "function" && el.style.getPropertyValue("color")) {
      currentColor = el.style.getPropertyValue("color");
    } else if (typeof el.style?.color === "string" && el.style.color) {
      currentColor = el.style.color;
    }

    const currentRgba = parseRgba(currentColor);
    const appliedRgba = parseRgba(record.appliedColor);
    const unchanged =
      currentColor === record.appliedColor ||
      (currentRgba !== null &&
        appliedRgba !== null &&
        currentRgba.r === appliedRgba.r &&
        currentRgba.g === appliedRgba.g &&
        currentRgba.b === appliedRgba.b &&
        Math.abs(currentRgba.a - appliedRgba.a) < 0.01);

    decisions.push({ record, el, unchanged });
  }

  // Phase 2: Pure write batch.
  let reverted = 0;
  for (const { record, el, unchanged } of decisions) {
    if (unchanged) {
      if (adapter?.restoreColor) {
        adapter.restoreColor(
          el,
          record.originalValue,
          record.originalPriority,
          record.hadInlineColor,
          record.hadStyleAttribute,
        );
      } else {
        if (adapter) {
          adapter.setColor(el, record.originalValue, record.originalPriority);
        }
        if (el.style) {
          if (typeof el.style.setProperty === "function") {
            if (record.hadInlineColor) {
              el.style.setProperty("color", record.originalValue, record.originalPriority);
            } else {
              if (typeof el.style.removeProperty === "function") {
                el.style.removeProperty("color");
              } else {
                el.style.color = "";
              }
              if (
                !record.hadStyleAttribute &&
                (!el.getAttribute?.("style") ||
                  el.getAttribute("style") === "" ||
                  el.getAttribute("style") === "color:")
              ) {
                el.removeAttribute("style");
              }
            }
          } else if (record.hadInlineColor) {
            el.style.color = record.originalValue;
          } else {
            el.style.color = "";
            if (
              !record.hadStyleAttribute &&
              (!el.getAttribute?.("style") ||
                el.getAttribute("style") === "" ||
                el.getAttribute("style") === "color:")
            ) {
              el.removeAttribute("style");
            }
          }
        }
      }
      if (adapter?.unmark) {
        adapter.unmark(el);
      } else {
        el.removeAttribute(DARK_THEME_MARKER);
      }
      reverted++;
    } else {
      // 外部中途修改了颜色，保留外部新值，仅撤销 marker
      if (adapter?.unmark) {
        adapter.unmark(el);
      } else {
        el.removeAttribute(DARK_THEME_MARKER);
      }
    }
  }
  return reverted;
}
