// Stateless CSSOM and DOM fast-path helpers shared by ChapterPaginator and
// layout compatibility passes (e.g. listMarkerCompat).

import { hasAuthoredCssProperty } from "../cssRewrite";
import { TEXT_MEASURE } from "../settings";
import {
  HORIZONTAL_SIZING_PROPERTIES,
  getActiveCssCondition,
  hasAuthoredInlineHorizontalMargin,
  isAuthorFullWidthValue,
  ruleHasHorizontalMargin,
  ruleHasHorizontalSizing,
  styleHasPercentageHorizontalMargin,
  type AuthoredHorizontalMarginResult,
  type AuthoredSizingIntentResult,
} from "./helpers";

/* ============================================================================
 * Shared CSSOM stylesheet traversal
 * ========================================================================== */

/** Structural subset of CSSRule properties inspected by fast-path scans. */
export interface CssRuleLikeForScan {
  readonly type?: number;
  readonly selectorText?: string;
  readonly style?: CSSStyleDeclaration;
  readonly cssRules?: ArrayLike<CSSRule>;
  readonly styleSheet?: CSSStyleSheet | null;
  readonly cssText?: string;
  readonly conditionText?: string;
  readonly media?: { readonly mediaText?: string };
}

/**
 * Walk every active style rule across `doc.styleSheets` (following `@import`
 * rules cycle-safely, evaluating `@media`/`@supports` via `getActiveCssCondition`,
 * and skipping `@keyframes` rules).
 *
 * Returns `true` when every stylesheet and conditional rule was readable and
 * `visitor` never aborted. Returns `false` when `doc.styleSheets` is missing,
 * any sheet or `@import` is unreadable, an unsupported grouping rule (e.g.
 * `@layer` / `@container`) is encountered, or `visitor` returns `false`.
 */
export function walkActiveCssRules(
  doc: Document,
  visitor: (
    selectorText: string,
    style: CSSStyleDeclaration,
    rule: CssRuleLikeForScan,
  ) => boolean | void,
): boolean {
  const sheets = doc.styleSheets;
  if (!sheets) return false;
  const win = doc.defaultView;
  const visited = new Set<CSSStyleSheet>();

  const walk = (rules: ArrayLike<CSSRule>): boolean => {
    for (let i = 0; i < rules.length; i++) {
      const rule = rules[i] as (CSSRule & CssRuleLikeForScan) | null;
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
      const active = getActiveCssCondition(rule, win);
      if (active === false) continue;
      if (active === undefined) {
        // @keyframes rules are not selector-matched style rules.
        if (rule.type === 7) continue;
        return false;
      }
      if (
        typeof rule.selectorText === "string" &&
        rule.selectorText &&
        rule.style &&
        typeof rule.style.getPropertyValue === "function"
      ) {
        if (visitor(rule.selectorText, rule.style, rule) === false) return false;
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
      if (sheet.cssRules && !walk(sheet.cssRules)) return false;
    } catch {
      return false;
    }
  }
  return true;
}

function hasUnindexedAuthorStylesheets(doc: Document): boolean {
  const sheets = doc.styleSheets;
  if (!sheets) return true;
  if (sheets.length > 0) return false;
  if (typeof doc.getElementsByTagName !== "function") return false;
  return doc.getElementsByTagName("style").length > 0 || doc.getElementsByTagName("link").length > 0;
}

function scanStylesheetsForRule(
  doc: Document,
  predicate: (rule: CssRuleLikeForScan, readerSheet: boolean) => boolean,
  skipReaderSheets = false,
): boolean {
  const sheets = doc.styleSheets;
  if (!sheets || hasUnindexedAuthorStylesheets(doc)) return true;
  const visited = new Set<CSSStyleSheet>();
  const walk = (rules: ArrayLike<CSSRule>, readerSheet: boolean): boolean => {
    for (let i = 0; i < rules.length; i++) {
      const rule = rules[i] as CssRuleLikeForScan | null;
      if (!rule) continue;
      if ("styleSheet" in rule || rule.type === 3) {
        let imported: CSSStyleSheet | null | undefined;
        try {
          imported = rule.styleSheet;
        } catch {
          return true;
        }
        if (!imported) return true;
        if (!visited.has(imported)) {
          visited.add(imported);
          try {
            if (imported.cssRules && walk(imported.cssRules, readerSheet)) return true;
          } catch {
            return true;
          }
        }
        continue;
      }
      if (predicate(rule, readerSheet)) return true;
      if (rule.cssRules && rule.cssRules.length > 0 && walk(rule.cssRules, readerSheet)) return true;
    }
    return false;
  };
  for (let i = 0; i < sheets.length; i++) {
    const sheet = sheets[i];
    if (!sheet || visited.has(sheet)) continue;
    visited.add(sheet);
    const owner = sheet.ownerNode as Element | null;
    const marker = owner?.getAttribute?.("data-reader");
    const isReaderSheet = Boolean(owner?.hasAttribute?.("data-reader") || marker != null);
    if (skipReaderSheets && isReaderSheet && marker !== "user-css") continue;
    try {
      if (sheet.cssRules && walk(sheet.cssRules, isReaderSheet)) return true;
    } catch {
      return true;
    }
  }
  return false;
}

/* ============================================================================
 * Book margin rule index (`applyBookMargins` fast path)
 * ========================================================================== */

/** HTML tags with non-zero default UA horizontal margins. */
export const UA_HORIZONTAL_MARGIN_TAGS = new Set([
  "blockquote",
  "figure",
  "dd",
  "ul",
  "ol",
  "dir",
  "menu",
  "hr",
]);

/** Pre-indexed stylesheet lookup for one `applyBookMargins()` pass. */
export interface BookMarginRuleIndex {
  hasPercentageMarginInRules(el: Element): boolean | undefined;
  hasAuthoredHorizontalMargin(el: HTMLElement): AuthoredHorizontalMarginResult;
  hasAuthoredSizingIntent(el: HTMLElement): AuthoredSizingIntentResult;
  hasAuthorFullWidthIntent(el: HTMLElement): boolean;
}

/**
 * Walk `doc.styleSheets` ONCE per `applyBookMargins()` call and index only the
 * selectors declaring horizontal margins, sizing, or full-width intent, turning
 * O(elements × rules) CSSOM walks into O(rules + elements × matched_subset).
 */
export function buildBookMarginRuleIndex(doc: Document): BookMarginRuleIndex {
  const win = doc.defaultView;
  const pctMarginSelectors: string[] = [];
  let pctMarginUnknown = false;

  const authoredMarginSelectors: string[] = [];
  let authoredMarginUnknown = false;

  const authorSizingSelectors: string[] = [];
  const readerSizingSelectors: string[] = [];
  let sizingUnknown = false;

  const fullWidthSelectors: string[] = [];
  let fullWidthUnknown = false;

  const fullWidthCondition = (rule: CSSRule): boolean | undefined => {
    const conditional = rule as CSSRule & {
      conditionText?: string;
      media?: { mediaText?: string };
    };
    if (rule.type === 4) {
      const query = conditional.media?.mediaText;
      if (!query || !win || typeof win.matchMedia !== "function") return undefined;
      try {
        return win.matchMedia(query).matches;
      } catch {
        return undefined;
      }
    }
    if (rule.type === 12) {
      const query = conditional.conditionText;
      const css = (win as (Window & { CSS?: { supports?: (condition: string) => boolean } }) | null)?.CSS;
      if (!query || typeof css?.supports !== "function") return undefined;
      try {
        return css.supports(query);
      } catch {
        return undefined;
      }
    }
    return true;
  };

  const walkPct = (rules: CSSRuleList): void => {
    for (let i = 0; i < rules.length; i++) {
      const rule = rules[i];
      const styleRule = rule as CSSStyleRule;
      if (typeof styleRule.selectorText === "string" && styleRule.selectorText && styleRule.style) {
        if (styleHasPercentageHorizontalMargin(styleRule.style)) {
          pctMarginSelectors.push(styleRule.selectorText);
        }
      }
      const nested = rule as CSSRule & { cssRules?: CSSRuleList };
      try {
        if (nested.cssRules) walkPct(nested.cssRules);
      } catch {
        // Matches hasPercentageHorizontalMarginInRules: nested error is non-fatal when outer sheet is readable.
      }
    }
  };

  const walkActive = (rules: CSSRuleList, readerSheet: boolean, isOverridesSheet: boolean): void => {
    for (let i = 0; i < rules.length; i++) {
      const rule = rules[i];
      const active = getActiveCssCondition(rule, win);
      if (active === false) continue;
      if (active === undefined) {
        authoredMarginUnknown = true;
        if (rule.type !== 7) sizingUnknown = true;
        continue;
      }
      if (rule.type === 1) {
        const styleRule = rule as CSSStyleRule;
        const selector = styleRule.selectorText ?? "";
        if (selector && styleRule.style) {
          if (ruleHasHorizontalMargin(styleRule.style)) {
            const isDefaultL3AutoMargin =
              isOverridesSheet &&
              selector.includes("reader-top") &&
              (styleRule.style.marginLeft === "auto" || styleRule.style.marginRight === "auto");
            if (!isDefaultL3AutoMargin) {
              authoredMarginSelectors.push(selector);
            }
          }
          if (ruleHasHorizontalSizing(styleRule.style)) {
            const isDefaultL3MaxWidth =
              readerSheet &&
              selector.includes("#epub-viewer") &&
              selector.includes(".reader-top") &&
              styleRule.style.getPropertyValue("width").trim() === "" &&
              styleRule.style.getPropertyValue("min-width").trim() === "" &&
              styleRule.style.getPropertyValue("max-width").trim() === `${TEXT_MEASURE.maxEm}rem`;
            if (!isDefaultL3MaxWidth) {
              if (readerSheet) readerSizingSelectors.push(selector);
              else authorSizingSelectors.push(selector);
            }
          }
        }
      }
      const nested = rule as CSSRule & { cssRules?: CSSRuleList };
      try {
        if (nested.cssRules) walkActive(nested.cssRules, readerSheet, isOverridesSheet);
      } catch {
        authoredMarginUnknown = true;
        sizingUnknown = true;
      }
    }
  };

  const walkFullWidth = (rules: CSSRuleList): void => {
    for (let i = 0; i < rules.length; i++) {
      const rule = rules[i];
      const active = fullWidthCondition(rule);
      if (active === false) continue;
      if (active === undefined) {
        fullWidthUnknown = true;
        continue;
      }
      const styleRule = rule as CSSStyleRule;
      if (typeof styleRule.selectorText === "string" && styleRule.selectorText && styleRule.style) {
        if (
          (["width", "max-width", "min-width"] as const).some((property) =>
            isAuthorFullWidthValue(styleRule.style.getPropertyValue(property), property),
          )
        ) {
          fullWidthSelectors.push(styleRule.selectorText);
        }
      }
      const nested = rule as CSSRule & { cssRules?: CSSRuleList };
      try {
        if (nested.cssRules) walkFullWidth(nested.cssRules);
      } catch {
        fullWidthUnknown = true;
      }
    }
  };

  for (const sheet of Array.from(doc.styleSheets ?? [])) {
    const owner = sheet.ownerNode as Element | null;
    const dataReader = owner?.getAttribute?.("data-reader");
    const readerSheet = owner?.hasAttribute?.("data-reader") || dataReader != null;
    const isOverridesSheet = dataReader === "overrides";
    let rules: CSSRuleList;
    try {
      rules = sheet.cssRules;
    } catch {
      pctMarginUnknown = true;
      authoredMarginUnknown = true;
      sizingUnknown = true;
      if (!readerSheet) fullWidthUnknown = true;
      continue;
    }
    walkPct(rules);
    walkActive(rules, readerSheet, isOverridesSheet);
    if (!readerSheet) walkFullWidth(rules);
  }

  return {
    hasPercentageMarginInRules(el: Element): boolean | undefined {
      for (let i = 0; i < pctMarginSelectors.length; i++) {
        try {
          if (el.matches(pctMarginSelectors[i])) return true;
        } catch {
          // Complex/pseudo selector mismatch is ignored.
        }
      }
      return pctMarginUnknown ? undefined : false;
    },
    hasAuthoredHorizontalMargin(el: HTMLElement): AuthoredHorizontalMarginResult {
      if (hasAuthoredInlineHorizontalMargin(el)) return true;
      let unknown = authoredMarginUnknown;
      for (let i = 0; i < authoredMarginSelectors.length; i++) {
        try {
          if (el.matches(authoredMarginSelectors[i])) return true;
        } catch {
          unknown = true;
        }
      }
      return unknown ? undefined : false;
    },
    hasAuthoredSizingIntent(el: HTMLElement): AuthoredSizingIntentResult {
      const inlineStyle = el.getAttribute("style") ?? "";
      if (HORIZONTAL_SIZING_PROPERTIES.some((property) => hasAuthoredCssProperty(inlineStyle, property))) {
        return true;
      }
      if (el.hasAttribute("width")) return true;
      let unknown = sizingUnknown;
      for (let i = 0; i < authorSizingSelectors.length; i++) {
        try {
          if (el.matches(authorSizingSelectors[i])) return true;
        } catch {
          unknown = true;
        }
      }
      for (let i = 0; i < readerSizingSelectors.length; i++) {
        try {
          if (el.matches(readerSizingSelectors[i])) unknown = true;
        } catch {
          unknown = true;
        }
      }
      return unknown ? undefined : false;
    },
    hasAuthorFullWidthIntent(el: HTMLElement): boolean {
      const inline = el.style;
      if (
        (["width", "max-width", "min-width"] as const).some((property) =>
          isAuthorFullWidthValue(inline.getPropertyValue(property), property),
        )
      ) {
        return true;
      }
      for (let i = 0; i < fullWidthSelectors.length; i++) {
        try {
          if (el.matches(fullWidthSelectors[i])) return true;
        } catch {
          // ignore
        }
      }
      return fullWidthUnknown;
    },
  };
}

/* ============================================================================
 * Document-level CSS feature & DOM content probes
 * ========================================================================== */

/** Conservative check for whether any element or stylesheet rule may use `fit-content`. */
export function documentMayHaveFitContent(doc: Document, viewer: HTMLElement): boolean {
  if (!doc.styleSheets || typeof viewer.querySelector !== "function") return true;
  try {
    if (viewer.querySelector('[style*="fit-content" i]')) return true;
  } catch {
    try {
      if (viewer.querySelector('[style*="fit-content"]')) return true;
    } catch {
      return true;
    }
  }
  return scanStylesheetsForRule(doc, (rule) => {
    if (!rule.style) return false;
    const mw = typeof rule.style.getPropertyValue === "function" ? rule.style.getPropertyValue("max-width") : "";
    if (mw.includes("fit-content")) return true;
    return typeof rule.cssText === "string" && rule.cssText.includes("fit-content");
  });
}

/** Conservative check for whether any author/user rule or inline style may set a background image/gradient. */
export function documentMayHaveBackgroundImage(doc: Document, viewer: HTMLElement): boolean {
  if (!doc.styleSheets || typeof viewer.querySelector !== "function") return true;
  try {
    if (viewer.querySelector('[style*="background" i]')) return true;
  } catch {
    try {
      if (viewer.querySelector('[style*="background"]')) return true;
    } catch {
      return true;
    }
  }
  return scanStylesheetsForRule(
    doc,
    (rule) => {
      if (!rule.style || typeof rule.style.getPropertyValue !== "function") return false;
      const bgImg = rule.style.getPropertyValue("background-image").trim().toLowerCase();
      if (bgImg && bgImg !== "none") return true;
      const bg = rule.style.getPropertyValue("background").trim().toLowerCase();
      return bg.includes("url(") || bg.includes("gradient(");
    },
    true,
  );
}

/** Conservative check for whether any author/user rule, inline style, or attribute may right-align text. */
export function documentMayHaveRightTextAlign(doc: Document, viewer: HTMLElement): boolean {
  if (!doc.styleSheets || typeof viewer.querySelector !== "function") return true;
  try {
    if (viewer.querySelector('[style*="text-align" i], [align="right" i]')) return true;
  } catch {
    try {
      if (viewer.querySelector('[style*="text-align"], [align]')) return true;
    } catch {
      return true;
    }
  }
  return scanStylesheetsForRule(
    doc,
    (rule) => {
      if (!rule.style || typeof rule.style.getPropertyValue !== "function") return false;
      const align = rule.style.getPropertyValue("text-align").trim().toLowerCase();
      return align === "right" || align.includes("var(");
    },
    true,
  );
}

/** Short-circuiting check for non-whitespace text inside `viewer` without materializing `textContent`. */
export function viewerHasNonWhitespaceText(doc: Document, viewer: HTMLElement): boolean {
  if (typeof doc.createTreeWalker === "function") {
    try {
      const walker = doc.createTreeWalker(viewer, 4 /* SHOW_TEXT */);
      for (let node = walker.nextNode(); node; node = walker.nextNode()) {
        if (((node as Text).data ?? "").trim().length > 0) return true;
      }
      return false;
    } catch {
      // Fallback for partial DOM shims.
    }
  }
  return (viewer.textContent ?? "").trim().length > 0;
}

/** Extract trailing text of an inline overflow probe candidate while avoiding full-subtree concatenation when possible. */
export function trailingTextForOverflowProbe(el: HTMLElement): string {
  const childNodes = el.childNodes;
  if (!childNodes) return el.textContent ?? "";
  if (childNodes.length === 1 && childNodes[0]?.nodeType === 3) {
    const data = (childNodes[0] as Text).data ?? "";
    return data.length > 64 ? data.slice(-64) : data;
  }
  return el.textContent ?? "";
}

/* ============================================================================
 * Contained-block width skip matchers (`applyContainedBlockWidth` fast paths)
 * ========================================================================== */

const LEAF_INLINE_TAGS = new Set([
  "a", "span", "em", "strong", "b", "i", "u", "small", "sup", "sub",
  "code", "cite", "q", "abbr", "mark", "time", "s", "del", "ins",
]);

const SIMPLE_FLOW_BLOCK_TAGS = new Set(["p", "li", "dt"]);
const ZERO_CSS_LENGTH_RE = /^0(?:[a-z%]+)?$/iu;

const SIMPLE_BLOCK_VAR_SHORTHANDS = [
  "margin",
  "margin-inline",
  "padding",
  "padding-inline",
  "border",
  "border-left",
  "border-right",
  "border-inline",
  "border-inline-start",
  "border-inline-end",
] as const;

function collectAuthorRuleSelectors(
  doc: Document,
  styleMatches: (style: CSSStyleDeclaration) => boolean,
  requireNonEmptySheets: boolean,
): string[] | null {
  const sheets = doc.styleSheets;
  if (!sheets || (requireNonEmptySheets && sheets.length === 0) || hasUnindexedAuthorStylesheets(doc)) {
    return null;
  }
  const selectors: string[] = [];
  let unknown = false;
  const visited = new Set<CSSStyleSheet>();
  const walk = (rules: ArrayLike<CSSRule>): void => {
    for (let i = 0; i < rules.length; i++) {
      const rule = rules[i] as CssRuleLikeForScan | null;
      if (!rule) continue;
      if ("styleSheet" in rule || rule.type === 3) {
        let imported: CSSStyleSheet | null | undefined;
        try {
          imported = rule.styleSheet;
        } catch {
          unknown = true;
          return;
        }
        if (!imported) {
          unknown = true;
          return;
        }
        if (!visited.has(imported)) {
          visited.add(imported);
          try {
            if (imported.cssRules) walk(imported.cssRules);
          } catch {
            unknown = true;
            return;
          }
        }
        continue;
      }
      if (typeof rule.selectorText === "string" && rule.selectorText && rule.style) {
        if (styleMatches(rule.style)) {
          selectors.push(rule.selectorText);
        }
      }
      if (rule.cssRules && rule.cssRules.length > 0) walk(rule.cssRules);
      if (unknown) return;
    }
  };
  for (let i = 0; i < sheets.length; i++) {
    const sheet = sheets[i];
    if (!sheet || visited.has(sheet)) continue;
    visited.add(sheet);
    const owner = sheet.ownerNode as Element | null;
    const marker = owner?.getAttribute?.("data-reader");
    if (marker && marker !== "user-css") continue;
    try {
      if (sheet.cssRules) walk(sheet.cssRules);
    } catch {
      unknown = true;
      break;
    }
    if (unknown) break;
  }
  return unknown ? null : selectors;
}

function buildSelectorExclusionMatcher(
  selectors: readonly string[],
  isEligible: (el: HTMLElement) => boolean,
): (el: HTMLElement) => boolean {
  if (selectors.length === 0) return isEligible;
  const combined = selectors.join(",");
  let combinedWorks: boolean | null = null;
  return (el: HTMLElement): boolean => {
    if (!isEligible(el)) return false;
    if (typeof el.matches !== "function") return false;
    if (combinedWorks !== false) {
      try {
        const hit = el.matches(combined);
        combinedWorks = true;
        return !hit;
      } catch {
        combinedWorks = false;
      }
    }
    for (let i = 0; i < selectors.length; i++) {
      try {
        if (el.matches(selectors[i])) return false;
      } catch {
        return false;
      }
    }
    return true;
  };
}

function leafInlineHasLayoutStyle(el: HTMLElement): boolean {
  if (!el.hasAttribute?.("style")) return false;
  const style = el.style;
  if (!style) return true;
  const get =
    typeof style.getPropertyValue === "function"
      ? (prop: string) => style.getPropertyValue(prop).trim()
      : () => "";
  const floatVal = (style.float || get("float")).trim().toLowerCase();
  return Boolean(
    style.display ||
      style.width ||
      style.minWidth ||
      (floatVal && floatVal !== "none") ||
      get("inline-size") ||
      get("min-inline-size"),
  );
}

function leafInlineStyleAffectsLayout(style: CSSStyleDeclaration): boolean {
  if (typeof style.getPropertyValue !== "function") return false;
  const display = style.getPropertyValue("display").trim().toLowerCase();
  const width = style.getPropertyValue("width").trim();
  const minWidth = style.getPropertyValue("min-width").trim();
  const floatVal = style.getPropertyValue("float").trim().toLowerCase();
  const inlineSize = style.getPropertyValue("inline-size").trim();
  const minInlineSize = style.getPropertyValue("min-inline-size").trim();
  return (
    (display !== "" && display !== "inline") ||
    width !== "" ||
    minWidth !== "" ||
    (floatVal !== "" && floatVal !== "none") ||
    inlineSize !== "" ||
    minInlineSize !== ""
  );
}

/**
 * Build a fast leaf-inline skip predicate for `applyContainedBlockWidth`:
 * childless inline tags (`<a>`, `<span>`, etc.) without display/width/min-width
 * inline styles can never become block/overflowing boxes unless a stylesheet rule
 * sets display/width/min-width on them.
 */
export function buildLeafInlineSkipMatcher(doc: Document): (el: HTMLElement) => boolean {
  const selectors = collectAuthorRuleSelectors(doc, leafInlineStyleAffectsLayout, false);
  if (!selectors) return () => false;
  return buildSelectorExclusionMatcher(
    selectors,
    (el: HTMLElement) =>
      LEAF_INLINE_TAGS.has(el.localName) &&
      (el.childElementCount ?? el.children?.length ?? 0) === 0 &&
      !leafInlineHasLayoutStyle(el) &&
      !el.hasAttribute?.("width"),
  );
}

function cssPropIsNonZeroLength(style: CSSStyleDeclaration, property: string): boolean {
  const val = style.getPropertyValue(property).trim();
  return val !== "" && !ZERO_CSS_LENGTH_RE.test(val);
}

function cssDeclAffectsSimpleBlockWidth(style: CSSStyleDeclaration): boolean {
  if (typeof style.getPropertyValue !== "function") return true;
  for (let i = 0; i < SIMPLE_BLOCK_VAR_SHORTHANDS.length; i++) {
    if (style.getPropertyValue(SIMPLE_BLOCK_VAR_SHORTHANDS[i]).includes("var(")) {
      return true;
    }
  }
  const display = style.getPropertyValue("display").trim().toLowerCase();
  if (display && display !== "block" && display !== "list-item") return true;
  if (
    style.getPropertyValue("width").trim() !== "" ||
    style.getPropertyValue("min-width").trim() !== "" ||
    style.getPropertyValue("max-width").trim() !== "" ||
    style.getPropertyValue("inline-size").trim() !== "" ||
    style.getPropertyValue("min-inline-size").trim() !== "" ||
    style.getPropertyValue("max-inline-size").trim() !== ""
  ) {
    return true;
  }
  if (
    cssPropIsNonZeroLength(style, "margin-left") ||
    cssPropIsNonZeroLength(style, "margin-right") ||
    cssPropIsNonZeroLength(style, "margin-inline-start") ||
    cssPropIsNonZeroLength(style, "margin-inline-end") ||
    cssPropIsNonZeroLength(style, "padding-left") ||
    cssPropIsNonZeroLength(style, "padding-right") ||
    cssPropIsNonZeroLength(style, "padding-inline-start") ||
    cssPropIsNonZeroLength(style, "padding-inline-end") ||
    cssPropIsNonZeroLength(style, "border-left-width") ||
    cssPropIsNonZeroLength(style, "border-right-width") ||
    cssPropIsNonZeroLength(style, "border-inline-start-width") ||
    cssPropIsNonZeroLength(style, "border-inline-end-width")
  ) {
    return true;
  }
  const floatVal = style.getPropertyValue("float").trim().toLowerCase();
  if (floatVal && floatVal !== "none") return true;
  const position = style.getPropertyValue("position").trim().toLowerCase();
  if (position && position !== "static" && position !== "relative") return true;
  const transform = style.getPropertyValue("transform").trim().toLowerCase();
  if (transform && transform !== "none") return true;
  const wm = style.getPropertyValue("writing-mode").trim().toLowerCase();
  if (wm && wm !== "horizontal-tb") return true;
  const vis = style.getPropertyValue("visibility").trim().toLowerCase();
  if (vis && vis !== "visible") return true;
  for (const prop of [
    "border-left-style",
    "border-right-style",
    "border-inline-start-style",
    "border-inline-end-style",
  ]) {
    const borderStyle = style.getPropertyValue(prop).trim().toLowerCase();
    if (borderStyle && borderStyle !== "none" && borderStyle !== "hidden") return true;
  }
  return false;
}

function simpleBlockHasLayoutStyle(el: HTMLElement): boolean {
  if (!el.hasAttribute?.("style")) return false;
  const style = el.style;
  if (!style) return true;
  return cssDeclAffectsSimpleBlockWidth(style);
}

/**
 * Build a fast skip predicate for plain flow blocks (`<p>`, `<li>`, `<dt>`) inside
 * `applyContainedBlockWidth`: when no author/user stylesheet rule or inline style
 * gives them explicit horizontal sizing, margins, padding, border, float, or
 * non-flow positioning, their auto border-box width is guaranteed to fit within
 * `parentBudget`, avoiding thousands of `getComputedStyle()` calls on long chapters.
 */
export function buildSimpleBlockSkipMatcher(doc: Document): (el: HTMLElement) => boolean {
  // Require at least one real indexed stylesheet (sanitized EPUBs always have
  // reader overrides/theme sheets) so synthetic DOM tests with mocked
  // getComputedStyle and no <style> tags never bypass their mocks.
  const selectors = collectAuthorRuleSelectors(doc, cssDeclAffectsSimpleBlockWidth, true);
  if (!selectors) return () => false;
  return buildSelectorExclusionMatcher(
    selectors,
    (el: HTMLElement) =>
      SIMPLE_FLOW_BLOCK_TAGS.has(el.localName) &&
      !el.hasAttribute?.("width") &&
      !simpleBlockHasLayoutStyle(el),
  );
}

/* ============================================================================
 * Root Typed OM geometry probes (`measure` fast paths)
 * ========================================================================== */

interface TypedCssValueLike {
  readonly value?: number;
  readonly unit?: string;
  toString(): string;
}

function readTypedCssPx(
  map: { get(prop: string): TypedCssValueLike | undefined },
  prop: string,
): number | null {
  const val = map.get(prop);
  if (!val) return null;
  if (val.unit === "px" && typeof val.value === "number" && Number.isFinite(val.value)) {
    return val.value;
  }
  return null;
}

/** Check via Typed OM whether `<html>` or `<body>` has percentage padding needing root normalization. */
export function rootMayNeedPercentagePadding(doc: Document): boolean {
  for (const el of [doc.documentElement, doc.body]) {
    if (!el) continue;
    const styled = el as HTMLElement & {
      computedStyleMap?: () => { get(prop: string): TypedCssValueLike | undefined };
    };
    if (typeof styled.computedStyleMap !== "function") return true;
    try {
      const map = styled.computedStyleMap();
      for (const prop of ["padding-top", "padding-bottom", "padding-left", "padding-right"]) {
        if ((map.get(prop)?.toString() ?? "").includes("%")) return true;
      }
    } catch {
      return true;
    }
  }
  return false;
}

/**
 * Read pixel padding from a standard full-viewport `border-box` root element via
 * Typed OM without forcing an un-paginated full-document layout before multicol setup.
 */
export function readSimpleRootPaddingBox(
  el: HTMLElement | null | undefined,
  allowPadding: boolean,
): { padLeft: number; padRight: number; padTop: number; padBottom: number } | null {
  if (!el) return null;
  const styled = el as HTMLElement & {
    computedStyleMap?: () => { get(prop: string): TypedCssValueLike | undefined };
  };
  if (typeof styled.computedStyleMap !== "function") return null;
  try {
    const map = styled.computedStyleMap();
    if (map.get("display")?.toString().trim().toLowerCase() !== "block") return null;
    if (map.get("box-sizing")?.toString().trim().toLowerCase() !== "border-box") return null;
    const wm = map.get("writing-mode")?.toString().trim().toLowerCase();
    if (wm && wm !== "horizontal-tb") return null;
    const pos = map.get("position")?.toString().trim().toLowerCase();
    if (pos && pos !== "static" && pos !== "relative") return null;
    const floatVal = map.get("float")?.toString().trim().toLowerCase();
    if (floatVal && floatVal !== "none") return null;
    const width = map.get("width")?.toString().trim().toLowerCase();
    if (width !== "auto" && width !== "100%") return null;
    const maxWidth = map.get("max-width")?.toString().trim().toLowerCase();
    if (maxWidth && maxWidth !== "none") return null;
    const minWidth = map.get("min-width")?.toString().trim().toLowerCase();
    if (minWidth && minWidth !== "auto" && minWidth !== "0px") return null;
    const height = map.get("height")?.toString().trim().toLowerCase();
    if (height !== "100%") return null;
    const maxHeight = map.get("max-height")?.toString().trim().toLowerCase();
    if (maxHeight && maxHeight !== "none") return null;
    const minHeight = map.get("min-height")?.toString().trim().toLowerCase();
    if (minHeight && minHeight !== "auto" && minHeight !== "0px") return null;
    const zoom = map.get("zoom")?.toString().trim().toLowerCase();
    if (zoom && zoom !== "1" && zoom !== "100%" && zoom !== "normal") return null;
    const colCount = map.get("column-count")?.toString().trim().toLowerCase();
    if (colCount && colCount !== "auto") return null;
    const colWidth = map.get("column-width")?.toString().trim().toLowerCase();
    if (colWidth && colWidth !== "auto") return null;

    for (const side of ["left", "right", "top", "bottom"] as const) {
      const marginPx = readTypedCssPx(map, `margin-${side}`);
      if (marginPx === null || Math.abs(marginPx) > 1e-4) return null;
      const borderStyle = map.get(`border-${side}-style`)?.toString().trim().toLowerCase();
      if (borderStyle !== "none" && borderStyle !== "hidden") {
        const borderPx = readTypedCssPx(map, `border-${side}-width`);
        if (borderPx === null || Math.abs(borderPx) > 1e-4) return null;
      }
    }

    const padLeft = readTypedCssPx(map, "padding-left");
    const padRight = readTypedCssPx(map, "padding-right");
    const padTop = readTypedCssPx(map, "padding-top");
    const padBottom = readTypedCssPx(map, "padding-bottom");
    if (padLeft === null || padRight === null || padTop === null || padBottom === null) {
      return null;
    }
    if (!allowPadding && (padLeft !== 0 || padRight !== 0 || padTop !== 0 || padBottom !== 0)) {
      return null;
    }
    return { padLeft, padRight, padTop, padBottom };
  } catch {
    return null;
  }
}
