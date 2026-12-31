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
  /** The theme's paper background ("#rrggbb") used as canvas baseline when body is transparent for background media (#65). */
  background?: string;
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
/** Attribute placed on the contrast host while progressive rAF slices are running so snapshot observers batch invalidation. */
export const DARK_THEME_CONTRAST_BATCHING_ATTR = "data-contrast-batching";

function resolveContrastBatchHost(doc: Document): Element | null {
  return doc.getElementById?.("epub-viewer") ?? doc.body ?? doc.documentElement ?? null;
}

function createContrastBatchGuard(doc: Document): { set(active: boolean): void } {
  const host = resolveContrastBatchHost(doc);
  let marked = false;
  return {
    set(active: boolean) {
      if (!host) return;
      if (active && !marked) {
        if (typeof host.setAttribute === "function") {
          host.setAttribute(DARK_THEME_CONTRAST_BATCHING_ATTR, "1");
          marked = true;
        }
      } else if (!active && marked) {
        if (typeof host.removeAttribute === "function") {
          host.removeAttribute(DARK_THEME_CONTRAST_BATCHING_ATTR);
        }
        marked = false;
      }
    },
  };
}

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

interface CssRuleLike {
  readonly type?: number;
  readonly selectorText?: string;
  readonly style?: CSSStyleDeclaration;
  readonly cssRules?: ArrayLike<CSSRule>;
  readonly styleSheet?: CSSStyleSheet | null;
}

function classifyRuleStyle(style: CSSStyleDeclaration): { hasColor: boolean; hasBg: boolean } {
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
  return { hasColor, hasBg };
}

/** 检测嵌套在 CSSStyleRule 内部的子规则（CSS Nesting / CSSNestedDeclarations）是否含颜色或背景声明。 */
function hasNestedContrastDeclarations(rules: ArrayLike<CSSRule>): boolean {
  for (let i = 0; i < rules.length; i++) {
    const rule = rules[i] as CssRuleLike | null;
    if (!rule) continue;
    if (rule.style) {
      const { hasColor, hasBg } = classifyRuleStyle(rule.style);
      if (hasColor || hasBg) return true;
    }
    if (rule.cssRules && rule.cssRules.length > 0 && hasNestedContrastDeclarations(rule.cssRules)) {
      return true;
    }
  }
  return false;
}

function collectCssRuleSelectors(
  rules: ArrayLike<CSSRule>,
  colorSelectors: Set<string>,
  bgSelectors: Set<string>,
  visitedSheets: Set<CSSStyleSheet>,
  state: { uncacheable: boolean },
): boolean {
  for (let i = 0; i < rules.length; i++) {
    const rule = rules[i] as CssRuleLike | null;
    if (!rule) continue;
    // CSSImportRule: 递归遍历其 styleSheet.cssRules（防循环），不可读或尚未就绪时保守回退全树扫描。
    if ("styleSheet" in rule || rule.type === 3) {
      let imported: CSSStyleSheet | null | undefined;
      try {
        imported = rule.styleSheet;
      } catch {
        return true;
      }
      if (!imported) {
        state.uncacheable = true;
        return true;
      }
      if (!visitedSheets.has(imported)) {
        visitedSheets.add(imported);
        try {
          const importedRules = imported.cssRules;
          if (importedRules && collectCssRuleSelectors(importedRules, colorSelectors, bgSelectors, visitedSheets, state)) {
            return true;
          }
        } catch {
          return true;
        }
      }
      continue;
    }
    if (typeof rule.selectorText === "string" && rule.style) {
      const { hasColor, hasBg } = classifyRuleStyle(rule.style);
      if (hasColor || hasBg) {
        for (const rawPart of rule.selectorText.split(",")) {
          const cleaned = stripPseudoElements(rawPart);
          if (!cleaned) continue;
          if (cleaned === "*") return true; // Universal rule affects every node -> full 2-phase walk.
          if (hasColor) colorSelectors.add(cleaned);
          if (hasBg) bgSelectors.add(cleaned);
        }
      }
      // CSS Nesting: 处理完外层样式规则后继续检查嵌套子规则（& / 相对选择器不可直接交给 querySelectorAll）。
      if (rule.cssRules && rule.cssRules.length > 0) {
        if (hasNestedContrastDeclarations(rule.cssRules)) return true;
      }
      continue;
    }
    if (rule.cssRules && rule.cssRules.length > 0) {
      if (collectCssRuleSelectors(rule.cssRules, colorSelectors, bgSelectors, visitedSheets, state)) {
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
  const visitedSheets = new Set<CSSStyleSheet>([sheet]);
  const state = { uncacheable: false };
  let requiresFullWalk = false;
  try {
    const rules = sheet.cssRules;
    if (rules) {
      requiresFullWalk = collectCssRuleSelectors(rules, colorSet, bgSet, visitedSheets, state);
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
  if (!isMutableUserCss && !state.uncacheable) {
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

interface InheritedRepairState {
  readonly original: Rgba;
  readonly repaired: Rgba;
}

function rgbaEqual(a: Rgba, b: Rgba): boolean {
  return a.r === b.r && a.g === b.g && a.b === b.b && Math.abs(a.a - b.a) < 1e-4;
}

function hasExplicitInlineOrLegacyColor(element: Element): boolean {
  if (element.hasAttribute("color") || element.hasAttribute("text")) return true;
  const inlineStyle = element.getAttribute("style");
  return Boolean(inlineStyle && INLINE_COLOR_RE.test(inlineStyle));
}

function evaluateFullWalkNode(
  element: Element,
  style: DarkThemeComputedStyle,
  background: BackgroundState,
  inheritedRepair: InheritedRepairState | null,
  themeForeground: string,
  themeForegroundRgba: Rgba,
  adapter: DarkThemeStyleAdapter,
  options: DarkThemeContrastOptions,
  pendingRepairs: PendingRepair[],
): InheritedRepairState | null {
  if (background.unsafe || element.getAttribute(DARK_THEME_MARKER) === "1") {
    return null;
  }
  const foreground = parseRgba(style.color);
  if (!foreground) return inheritedRepair;

  const explicitColor = hasExplicitInlineOrLegacyColor(element);
  const inheritsAncestorRepair =
    inheritedRepair !== null && !explicitColor && rgbaEqual(foreground, inheritedRepair.original);

  let repair: { color: string; rgba: Rgba } | null = null;
  if (hasNonWhitespaceText(element)) {
    // 1) 先按 Phase-1 实际读到的前景色判定（保留 `* { color:#000 }` 与自定义 adapter 语义）。
    repair = chooseDarkThemeTextRepair({
      foreground,
      background: background.color,
      themeForeground,
      themeForegroundRgba,
      userOwnsColor: options.userOwnsColor?.(element) ?? false,
    });
    // 2) 若当前未触发修补，但祖先即将被批量改色且本元素继承了该前景色（如黑字祖先下有白底子框），
    //    按祖先即将写入的新前景色二次复核对比度，防止浅字落到白底子框上失明。
    if (repair === null && inheritsAncestorRepair && inheritedRepair) {
      repair = chooseDarkThemeTextRepair({
        foreground: inheritedRepair.repaired,
        background: background.color,
        themeForeground,
        themeForegroundRgba,
        userOwnsColor: options.userOwnsColor?.(element) ?? false,
      });
    }
    if (repair !== null) {
      pendingRepairs.push({
        element,
        repaired: repair.color,
        ...snapshotOriginalColor(element, adapter),
      });
    }
  }

  if (repair !== null) {
    return { original: foreground, repaired: repair.rgba };
  }
  return inheritsAncestorRepair ? inheritedRepair : null;
}

/**
 * Full-tree 2-phase walk:
 * - Phase 1: Pure read-only top-down DFS (reads `getComputedStyle` once per element)
 *   with top-down inherited-repair propagation so light child boxes inside a repaired
 *   dark-text ancestor are also protected.
 * - Phase 2: Pure write batch (zero `getComputedStyle` after first write).
 */
function applyTwoPhaseFullWalk(
  body: Element,
  rootBackground: BackgroundState,
  themeForeground: string,
  themeForegroundRgba: Rgba,
  adapter: DarkThemeStyleAdapter,
  options: DarkThemeContrastOptions,
  preReadBodyStyle?: DarkThemeComputedStyle,
): number {
  const pendingRepairs: PendingRepair[] = [];

  const visit = (
    element: Element,
    inheritedBackground: BackgroundState,
    inheritedRepair: InheritedRepairState | null,
    styleOverride?: DarkThemeComputedStyle,
  ): void => {
    const style = styleOverride ?? adapter.getComputedStyle(element);
    if (style.display === "none" || style.visibility === "hidden") return;
    const background = extendBackground(inheritedBackground, style);
    const nextInheritedRepair = evaluateFullWalkNode(
      element,
      style,
      background,
      inheritedRepair,
      themeForeground,
      themeForegroundRgba,
      adapter,
      options,
      pendingRepairs,
    );
    for (let child = element.firstElementChild; child; child = child.nextElementSibling) {
      visit(child, background, nextInheritedRepair);
    }
  };

  visit(body, rootBackground, null, preReadBodyStyle);
  return commitPendingRepairs(pendingRepairs, adapter, options.records);
}

interface VisibleBand {
  readonly minX: number;
  readonly maxX: number;
  readonly minY: number;
  readonly maxY: number;
}

const PROGRESSIVE_SYNC_THRESHOLD = 150;
const PROGRESSIVE_SLICE_BUDGET_MS = 4;

function computeVisibleBand(doc: Document): { readonly frameHidden: boolean; readonly band: VisibleBand | null } {
  const win = doc.defaultView;
  if (!win) return { frameHidden: false, band: null };
  const frameEl = win.frameElement as HTMLElement | null;
  if (frameEl) {
    const inlineVis = frameEl.style?.visibility;
    const inlineDisplay = frameEl.style?.display;
    if (inlineVis === "hidden" || inlineDisplay === "none") {
      return { frameHidden: true, band: null };
    }
  }
  const vw = win.innerWidth || doc.documentElement?.clientWidth || 0;
  const vh = win.innerHeight || doc.documentElement?.clientHeight || 0;
  if (vw <= 0 || vh <= 0) return { frameHidden: false, band: null };

  let minX = 0;
  let maxX = vw;
  let minY = 0;
  let maxY = vh;

  if (frameEl && typeof frameEl.getBoundingClientRect === "function") {
    const hostWin = frameEl.ownerDocument?.defaultView;
    const hostW = hostWin?.innerWidth || 0;
    const hostH = hostWin?.innerHeight || 0;
    if (hostW > 0 && hostH > 0) {
      const fRect = frameEl.getBoundingClientRect();
      minX = Math.max(0, -fRect.left);
      maxX = Math.min(vw, hostW - fRect.left);
      minY = Math.max(0, -fRect.top);
      maxY = Math.min(vh, hostH - fRect.top);
      if (maxX <= minX || maxY <= minY) {
        return { frameHidden: true, band: null };
      }
    }
  }

  // ±1 视口余量：确保当前屏与紧邻上一/下一页立即可见，无翻页闪色。
  const padX = Math.max(vw, 320);
  const padY = Math.max(vh, 320);
  return {
    frameHidden: false,
    band: {
      minX: minX - padX,
      maxX: maxX + padX,
      minY: minY - padY,
      maxY: maxY + padY,
    },
  };
}

function intersectsVisibleBand(element: Element, band: VisibleBand): boolean {
  if (typeof element.getBoundingClientRect !== "function") return true;
  const rect = element.getBoundingClientRect();
  if (rect.width === 0 && rect.height === 0) return false;
  return rect.right >= band.minX && rect.left <= band.maxX && rect.bottom >= band.minY && rect.top <= band.maxY;
}

export interface ProgressiveDarkContrastHandle {
  readonly appliedSync: number;
  cancel(): void;
}

function applyProgressiveFullWalk(
  doc: Document,
  body: Element,
  rootBackground: BackgroundState,
  bodyStyle: DarkThemeComputedStyle,
  themeForeground: string,
  themeForegroundRgba: Rgba,
  adapter: DarkThemeStyleAdapter,
  options: DarkThemeContrastOptions,
  frameHidden: boolean,
  band: VisibleBand | null,
): ProgressiveDarkContrastHandle {
  const win = doc.defaultView;
  const canSchedule = Boolean(win && typeof win.requestAnimationFrame === "function");
  if (!canSchedule || (!frameHidden && (!band || body.getElementsByTagName("*").length <= PROGRESSIVE_SYNC_THRESHOLD))) {
    return {
      appliedSync: applyTwoPhaseFullWalk(
        body,
        rootBackground,
        themeForeground,
        themeForegroundRgba,
        adapter,
        options,
        bodyStyle,
      ),
      cancel: () => {},
    };
  }

  interface WalkFrame {
    readonly element: Element;
    readonly inheritedBackground: BackgroundState;
    readonly inheritedRepair: InheritedRepairState | null;
    readonly styleOverride?: DarkThemeComputedStyle;
  }

  const deferredStack: WalkFrame[] = [];
  const syncRepairs: PendingRepair[] = [];

  if (frameHidden) {
    deferredStack.push({ element: body, inheritedBackground: rootBackground, inheritedRepair: null, styleOverride: bodyStyle });
  } else {
    const syncStack: WalkFrame[] = [
      { element: body, inheritedBackground: rootBackground, inheritedRepair: null, styleOverride: bodyStyle },
    ];
    while (syncStack.length > 0) {
      const frame = syncStack.pop()!;
      if (frame.element !== body && band && !intersectsVisibleBand(frame.element, band)) {
        deferredStack.push(frame);
        continue;
      }
      const style = frame.styleOverride ?? adapter.getComputedStyle(frame.element);
      if (style.display === "none" || style.visibility === "hidden") continue;
      const background = extendBackground(frame.inheritedBackground, style);
      const nextInheritedRepair = evaluateFullWalkNode(
        frame.element,
        style,
        background,
        frame.inheritedRepair,
        themeForeground,
        themeForegroundRgba,
        adapter,
        options,
        syncRepairs,
      );
      const children: Element[] = [];
      for (let child = frame.element.firstElementChild; child; child = child.nextElementSibling) {
        children.push(child);
      }
      for (let i = children.length - 1; i >= 0; i--) {
        syncStack.push({
          element: children[i],
          inheritedBackground: background,
          inheritedRepair: nextInheritedRepair,
        });
      }
    }
  }

  const appliedSync = commitPendingRepairs(syncRepairs, adapter, options.records);
  if (deferredStack.length === 0) {
    return { appliedSync, cancel: () => {} };
  }

  let cancelled = false;
  let rafId: number | null = null;
  const batchGuard = createContrastBatchGuard(doc);
  batchGuard.set(true);
  const nowMs = () => (typeof performance !== "undefined" ? performance.now() : Date.now());

  const runSlice = (): void => {
    rafId = null;
    if (cancelled || !doc.body?.isConnected) {
      batchGuard.set(false);
      return;
    }
    const deadline = nowMs() + PROGRESSIVE_SLICE_BUDGET_MS;
    const sliceRepairs: PendingRepair[] = [];
    let processed = 0;
    while (deferredStack.length > 0 && (processed === 0 || nowMs() < deadline) && processed < 200) {
      const frame = deferredStack.pop()!;
      if (!frame.element.isConnected) continue;
      const style = frame.styleOverride ?? adapter.getComputedStyle(frame.element);
      if (style.display === "none" || style.visibility === "hidden") continue;
      const background = extendBackground(frame.inheritedBackground, style);
      const nextInheritedRepair = evaluateFullWalkNode(
        frame.element,
        style,
        background,
        frame.inheritedRepair,
        themeForeground,
        themeForegroundRgba,
        adapter,
        options,
        sliceRepairs,
      );
      const children: Element[] = [];
      for (let child = frame.element.firstElementChild; child; child = child.nextElementSibling) {
        children.push(child);
      }
      for (let i = children.length - 1; i >= 0; i--) {
        deferredStack.push({
          element: children[i],
          inheritedBackground: background,
          inheritedRepair: nextInheritedRepair,
        });
      }
      processed += 1;
    }
    commitPendingRepairs(sliceRepairs, adapter, options.records);
    if (!cancelled && deferredStack.length > 0 && doc.body?.isConnected) {
      rafId = win!.requestAnimationFrame(runSlice);
    } else {
      batchGuard.set(false);
    }
  };

  rafId = win!.requestAnimationFrame(runSlice);
  return {
    appliedSync,
    cancel: () => {
      cancelled = true;
      deferredStack.length = 0;
      if (rafId !== null && typeof win?.cancelAnimationFrame === "function") {
        win.cancelAnimationFrame(rafId);
        rafId = null;
      }
      batchGuard.set(false);
    },
  };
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
  progressive = false,
): ProgressiveDarkContrastHandle {
  const bodyStyle = adapter.getComputedStyle(body);
  if (bodyStyle.display === "none" || bodyStyle.visibility === "hidden") {
    return { appliedSync: 0, cancel: () => {} };
  }
  const bodyBackground = extendBackground(rootBackground, bodyStyle);
  if (bodyBackground.unsafe) {
    return { appliedSync: 0, cancel: () => {} };
  }

  const visibility = progressive ? computeVisibleBand(doc) : { frameHidden: false, band: null };
  const extracted = collectAuthorStyleSelectors(doc);
  if (extracted.requiresFullWalk) {
    if (progressive) {
      return applyProgressiveFullWalk(
        doc,
        body,
        rootBackground,
        bodyStyle,
        themeForeground,
        themeForegroundRgba,
        adapter,
        options,
        visibility.frameHidden,
        visibility.band,
      );
    }
    return {
      appliedSync: applyTwoPhaseFullWalk(
        body,
        rootBackground,
        themeForeground,
        themeForegroundRgba,
        adapter,
        options,
        bodyStyle,
      ),
      cancel: () => {},
    };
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

  const evaluateCandidate = (
    element: Element,
    hasExplicitColorSource: boolean,
    outRepairs: PendingRepair[],
  ): void => {
    const state = readNodeState(element);
    if (state.hidden || state.bg.unsafe) return;
    if (element.getAttribute(DARK_THEME_MARKER) === "1") return;
    if (!hasNonWhitespaceText(element)) return;

    // Simulate top-down CSS color inheritance from already-scheduled ancestor repairs:
    // stop at any intermediate ancestor that declared its own explicit color.
    let effectiveForeground = parseRgba(state.style.color);
    if (!hasExplicitColorSource) {
      for (let ancestor = element.parentElement; ancestor; ancestor = ancestor.parentElement) {
        const inheritedRepair = repairedColorByElement.get(ancestor);
        if (inheritedRepair) {
          effectiveForeground = inheritedRepair;
          break;
        }
        if (colorCandidates.has(ancestor)) break;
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
      outRepairs.push({
        element,
        repaired: repair.color,
        ...snapshotOriginalColor(element, adapter),
      });
    }
  };

  evaluateCandidate(body, true, pendingRepairs);

  // Order candidates top-down (shallowest depth first) so parent repairs are
  // visible to descendants during inheritance simulation.
  const ordered = checkSet.size > 0 ? Array.from(checkSet) : [];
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

  const win = doc.defaultView;
  const shouldSlice =
    progressive &&
    Boolean(win && typeof win.requestAnimationFrame === "function") &&
    (visibility.frameHidden || (visibility.band !== null && ordered.length > PROGRESSIVE_SYNC_THRESHOLD));

  if (!shouldSlice) {
    for (const el of ordered) {
      if (el === body) continue;
      evaluateCandidate(el, colorCandidates.has(el), pendingRepairs);
    }
    return {
      appliedSync: commitPendingRepairs(pendingRepairs, adapter, options.records),
      cancel: () => {},
    };
  }

  const deferredQueue: Element[] = [];
  for (const el of ordered) {
    if (el === body) continue;
    if (visibility.frameHidden || (visibility.band && !intersectsVisibleBand(el, visibility.band))) {
      deferredQueue.push(el);
    } else {
      evaluateCandidate(el, colorCandidates.has(el), pendingRepairs);
    }
  }
  const appliedSync = commitPendingRepairs(pendingRepairs, adapter, options.records);
  if (deferredQueue.length === 0) {
    return { appliedSync, cancel: () => {} };
  }

  let cancelled = false;
  let rafId: number | null = null;
  let cursor = 0;
  const batchGuard = createContrastBatchGuard(doc);
  batchGuard.set(true);
  const nowMs = () => (typeof performance !== "undefined" ? performance.now() : Date.now());

  const runSlice = (): void => {
    rafId = null;
    if (cancelled || !doc.body?.isConnected) {
      batchGuard.set(false);
      return;
    }
    const deadline = nowMs() + PROGRESSIVE_SLICE_BUDGET_MS;
    const sliceRepairs: PendingRepair[] = [];
    let processed = 0;
    while (cursor < deferredQueue.length && (processed === 0 || nowMs() < deadline) && processed < 200) {
      const el = deferredQueue[cursor++];
      if (!el.isConnected) continue;
      evaluateCandidate(el, colorCandidates.has(el), sliceRepairs);
      processed += 1;
    }
    commitPendingRepairs(sliceRepairs, adapter, options.records);
    if (!cancelled && cursor < deferredQueue.length && doc.body?.isConnected) {
      rafId = win!.requestAnimationFrame(runSlice);
    } else {
      batchGuard.set(false);
    }
  };

  rafId = win!.requestAnimationFrame(runSlice);
  return {
    appliedSync,
    cancel: () => {
      cancelled = true;
      deferredQueue.length = 0;
      if (rafId !== null && typeof win?.cancelAnimationFrame === "function") {
        win.cancelAnimationFrame(rafId);
        rafId = null;
      }
      batchGuard.set(false);
    },
  };
}

function runDarkThemeContrastInternal(
  doc: Document,
  options: DarkThemeContrastOptions,
  progressive: boolean,
): ProgressiveDarkContrastHandle {
  if (options.theme !== "dark" && options.theme !== "gray") {
    return { appliedSync: 0, cancel: () => {} };
  }
  const themeForeground = options.foreground ?? (options.theme === "gray" ? "#d4d4d8" : "#d4d4d4");
  const themeForegroundRgba = parseRgba(themeForeground);
  if (!themeForegroundRgba) return { appliedSync: 0, cancel: () => {} };
  const adapter = options.adapter ?? defaultAdapter(doc);
  if (!adapter || !doc.body) return { appliedSync: 0, cancel: () => {} };

  // Compute the html ancestor baseline once (Phase 1 read).
  // When a custom theme background image/texture makes html/body transparent (#65),
  // seed rootBackground with the theme's underlying paper color instead of pure white,
  // otherwise dark-theme light text would be misclassified as light-on-white and inverted to black.
  const transparentMediaPaper = doc.documentElement?.getAttribute("data-reader-bg-media") === "true"
    ? parseRgba(options.background ?? doc.documentElement.getAttribute("data-reader-paper-bg") ?? "")
    : null;
  const ancestors: Element[] = [];
  for (let current = doc.body.parentElement; current; current = current.parentElement) ancestors.unshift(current);
  let rootBackground: BackgroundState = {
    color: transparentMediaPaper && transparentMediaPaper.a > 0
      ? transparentMediaPaper
      : { r: 255, g: 255, b: 255, a: 1 },
    unsafe: false,
  };
  for (const ancestor of ancestors) {
    const style = adapter.getComputedStyle(ancestor);
    if (style.display === "none" || style.visibility === "hidden") {
      return { appliedSync: 0, cancel: () => {} };
    }
    rootBackground = extendBackground(rootBackground, style);
  }

  // Custom adapters (unit test mocks) traverse the full tree in 2 strict phases so
  // mock style maps without real CSS rules/attributes keep exact read parity.
  if (options.adapter) {
    return {
      appliedSync: applyTwoPhaseFullWalk(
        doc.body,
        rootBackground,
        themeForeground,
        themeForegroundRgba,
        adapter,
        options,
      ),
      cancel: () => {},
    };
  }

  return applyNarrowedRealDomContrast(
    doc,
    doc.body,
    rootBackground,
    themeForeground,
    themeForegroundRgba,
    adapter,
    options,
    progressive,
  );
}

/** Apply conservative dark-theme contrast fixes once synchronously to one loaded chapter. */
export function applyDarkThemeContrast(doc: Document, options: DarkThemeContrastOptions): number {
  return runDarkThemeContrastInternal(doc, options, false).appliedSync;
}

/**
 * Progressive dark-theme contrast repair for live theme switches:
 * patches viewport-visible + ±1 viewport elements synchronously (avoiding flash),
 * defers hidden spare frames and large off-screen tails to ≤4ms rAF slices, and
 * returns a `cancel()` handle invoked on theme reversal, takeover, or chapter unload.
 */
export function applyDarkThemeContrastProgressive(
  doc: Document,
  options: DarkThemeContrastOptions,
): ProgressiveDarkContrastHandle {
  return runDarkThemeContrastInternal(doc, options, true);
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
