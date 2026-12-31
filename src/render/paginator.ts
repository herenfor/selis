import { effectivePageProgression } from "./settings";
import { canInsertLeadingColumn, canRetainLeadingColumn, chapterLeafLayout, LeadingColumnGap } from "./chapterFill";
import type { ChapterLeafLayout } from "./chapterFill";
import type { PageCompanion } from "./chapterJoin";
import { axisClientRect as resolveAxisClientRect, axisContentOrigin as resolveAxisContentOrigin, contentClientOrigin as resolveContentClientOrigin, pageAxisSign, pageContentX, readPageScroll, setPagedFlowDirection } from "./pagedDirection";
import type { PageProgression } from "./pagedDirection";
import { createPercentageSpacingSession } from "./percentageSpacing";
import { createFloatWidthSession, createTrailingFloatSession } from "./floatCompensation";
import { restoreInlineStyleProperty, snapshotInlineStyleProperty } from "./inlineStyleSnapshot";
import type { InlineStyleValue } from "./inlineStyleSnapshot";
import { sanitizeChapter, VIEWER_ID } from "./sanitize";
import { sniffRemoteImageMime } from "./bookContent/remoteImages";
import { planCenteredTitleBody } from "./titlePageLayout";
import type { PageMotionSession } from "./pageMotion";
import type { Direction as MotionDirection } from "./pageMotion";
import { TransformPageMotion, type MotionCompanion, type PageMotionSurfaceDriver } from "./transformPageMotion";
import type { MotionWindowIdleLease } from "./motionWindowIdleLease";
import type { ChapterSeamCurlSheet } from "./curlPageMotion";
import type { CurlPageSource } from "./readerViewportSnapshot";
import { visibleSnapColumnSampleX } from "./nativeSnapPosition";
import type { PagedStepPlan, SnapPosition } from "./nativeSnapPosition";
import type { FootnoteInfo } from "./footnotes";
import type { ResourceServer } from "./resources";
import { OwnedStylesheetUrls } from "./stylesheetCache";
import { TEXT_MEASURE } from "./settings";
import type { OverlayMotion, ReaderSettings, Theme } from "./settings";
import { VisibilityGate } from "./displayGate";
import { PagedScrollGuard, resetRootScrollOffsets } from "./selectionGuard";
import type { TtsChapterTextMap } from "./ttsChapterMap";
import type { TtsReadOptions, TtsSpokenReplacement } from "../core/tts/types";
import type { NoteHighlightGroup } from "./noteHighlights";
import { createBackdropCompatibilitySession } from "./backdropCompatibility";
import { clampMinDimensionCss, mediaFitCssSize, planBlockWidthFit, planMediaFit, planTableWidth, resolveAvailableInlineWidth, tableFitCssWidth, tableFitsInlineBounds } from "./contentFit";
import type { InlineContentBounds } from "./contentFit";
import { adaptNavigationAnchor } from "./navigationAnchor";
import type { PersistedNavigationAnchor } from "./navigationAnchor";
import { createReaderTheme } from "./readerTheme";
import type { ReaderThemeController } from "./readerTheme";
import { FootnoteHoverGate } from "./footnoteHoverGate";
import { waitForDoubleRaf, waitForFontsReady } from "./asyncWait";
import { isLayoutResourceLoad } from "./resourceLoadReflow";
import { observeFrameResize } from "./frameResize";
import {
  buildVisibleTextIndex,
  collectVisibleTextNodes,
  resolveTextAnchorOffset,
} from "./textAnchor";
import type { VisibleTextIndex } from "./textAnchor";
import type { ExtendSelectionPageResult } from "./crossPageSelection";
import { compileTextProjection, isIdentityTextProjection, textProjectionVersion } from "./textProjection/compile";
import type { CompiledTextProjection } from "./textProjection/compile";
import { isProjectionExcludedTextNode, TextProjectionSession } from "./textProjection/session";
import { sanitizeTextProjectionPreferences } from "./textProjection/preferences";
import { DEFAULT_TEXT_PROJECTION_PREFERENCES } from "./textProjection/types";
import type { TextProjectionPreferences } from "./textProjection/types";
import {
  getChapterPipelineClient,
  mergePrecomputedEntries,
  type PrecomputedChapterProjection,
} from "../features/chapter-pipeline";
import { isLocalBookResourceUrl } from "../platform/selisProtocol";
import { scrollByViewportCommand, scrollMaxTop, scrollRatio, scrollTopForRange, scrollViewerStyles } from "./scrollLayout";
import type { WheelInputClassifier } from "./dampedScroll";
import type { ScrollMetrics } from "./scrollLayout";
import { autoPageMarginsPx, COMPACT_PAGE_WIDTH_PX, DEFAULT_PAGE_GAP_PX, MIN_COLUMN_WIDTH_PX, resolveLegacyPagedGeometry, wideAutoSideMarginPx } from "./pageLayout";
import type { AppliedTextInsets } from "./pageLayout";
import { installPagedSwipe } from "./pagedSwipe";
import type { PagedSwipeHandlers } from "./pagedSwipe";
import { installPlainTap } from "./plainTap";
import type { PlainTapInfo, PlainTapPoint } from "./plainTap";
import { calibrateHorizontalColumnGeometry, clientXToColumnX, columnForContentPoint, commitSpreadPosition, createSpreadGeometry, createSpreadLayout, bookmarkPageFrames, laneForColumn, occupiedColumns, spreadForColumn, spreadStart, visibleColumnInterval, visibleLeafRange } from "./pagedSpread";
import type { BookmarkPageFrame, PagedViewportPort, SpreadGeometry, SpreadLayout, SpreadLeafSlot } from "./pagedSpread";
import { DomCloneOverlayDeclinedError } from "./pageOverlay";
import { hasAuthoredCssProperty } from "./cssRewrite";
import {
  preparePageBackground, releasePageBackgroundSlot,
  resolveStationarySpreadOrigin,
  syncDualPageBackground,
  type PageBackgroundSlot,
} from "./pageBackgroundLanes";
import { isImageBlankAtPoint, prepareImageHitAreas } from "./imageActivation";
import { columnAtPoint, containingFragmentAtPoint } from "./fragmentGeometry";
import type { FragmentSpace } from "./fragmentGeometry";
import { foldSpreadIntoPages, resolveSpreadReadingArea } from "./spreadReadingArea";
import type { SpreadReadingArea } from "./spreadReadingArea";
import { applyBasicVerticalShell, applyBasicVerticalMediaBounds, basicVerticalAutoMargins, basicVerticalGridBottom, basicVerticalMode, basicVerticalSingleSideMargins, verticalProgression } from "./basicVertical";
import type { VerticalWritingMode } from "./basicVertical";
import { VerticalPageGaps } from "./vertical/pageGaps";
import { installChapterMediaPlayback } from "./mediaPlayback";
import type { ChapterMediaPlayback, MediaPlaybackText } from "./mediaPlayback";
import type { InteractionIdleGate } from "../features/reader-runtime/interactionIdleGate";
import { DEFAULT_READER_END_TEXT, INITIAL_RENDER_GATE_TIMEOUT_MS, SPREAD_AREA_ROOT_STYLE_PROPERTIES, HORIZONTAL_SIZING_PROPERTIES, isChapterMeasurementCurrent, cloneSearchOccurrence, cloneExactTextHits, cloneDisplayTarget, visibleSamplePoints, captureAnchorAtPoint, verticalAnchorPoints, captureFirstAnchor, captureVisibleAnchor, hasModernReadingAnchor, hasSemanticRestoreTarget, resolveRestoredPage, columnToView, fragmentOffsetCache, getFragmentNavigation, syncFragmentHash, getBorderBoxWidth, hasPercentageHorizontalMargin, styleHasPercentageHorizontalMargin, hasAuthoredInlineHorizontalMargin, ruleHasHorizontalMargin, ruleHasHorizontalSizing, hasAuthoredHorizontalMargin, hasAuthoredSizingIntent, shouldApplyBookMarginCompensation, isMeaningfulHorizontalMargin, shouldProbeAuthoredHorizontalMargin, hasComputedPercentageHorizontalMargin, resolvedMarginKind, planAutoBlockBox, resolveBlockContainingContentWidth, readComputedHorizontalMarginSpecifiedValues, getActiveCssCondition, getAuthoredPercentageWidth, getPercentageFloatGroupMembers, getSafePercentageFloatGroupMembers, getPercentageFloatGroupTargetWidths, isPercentageFloatGroupGeometryValid, hasPercentageHorizontalMarginInRules, isPercentageMarginLayout, planColumnIndentMargins, shouldKeepContainingBlockMarginsWhenBaseWouldOverflow, isSymmetricHorizontalMargin, getReaderTopUaSymmetricInsetMaxWidth, isAutoLikeHorizontalMargin, shouldKeepSymmetricMarginsCentered, shouldKeepCenteredAuthorMargins, getReaderTopFloatLayoutMargins, getReaderAutoBlockInsets, getReaderTopFloatContainmentMargins, shouldRestoreReaderTopAutoMargin, createAutoMarginBatch, isAuthorFullWidthValue, hasAuthoredFullWidthIntentInRules, hasAuthorMediaBreakoutIntent, isInsideAny, horizontalPaddingBorder, writeContentFitStyles, restoreContentFitStyles, hasTrailingManualPaddingWhitespace, hasVisibleInlineBox, shouldApplyInlineBoxOverflowFix } from "./paginator/helpers";
import type { ReaderEndText, SpreadAreaSnapshot, ChapterState, ChapterMeasurementToken, FootnotePayload, ReaderNoteForPaginator, SelectionContextPayload, ImageActivationPayload, LoadOptions, RestoreReportTicket, RestoreReportResult, WithinChapterNavigationOptions, ReadingAnchor, ExternalScrollAdapter, ReadingAnchorAndContentY, MediaReadingAnchor, MediaAnchorAndContentY, ResolvedContentFraction, PreciseNavigationRequest, SearchHighlightTarget, PendingPreciseNavigation, VisibleSamplePoint, AnchorSampleOptions, VisibleMediaSample, PreciseNavigationStatus, ResolvedAnchorColumn, BookmarkPlacementInput, FragmentNavigation, AuthoredHorizontalMarginResult, AuthoredSizingIntentResult, BoxSizing, PercentageFloatGroupEntry, PercentageFloatGroupRect, ReaderTopUaSymmetricInsetInput, CenteredAuthorMarginInput, ReaderTopFloatContainmentInput, ReaderTopFloatLayoutInput, ReaderTopAutoMarginRestoreInput, AutoMarginFix, ContentFitWrite, ContentFitFix, CenteredTitleCandidate, CenteredTitleFix, ChapterPaginatorOptions } from "./paginator/helpers";


export { isChapterMeasurementCurrent, hasSemanticRestoreTarget, resolveRestoredPage, columnToView, getFragmentNavigation, syncFragmentHash, getBorderBoxWidth, hasPercentageHorizontalMargin, hasAuthoredHorizontalMargin, hasAuthoredSizingIntent, shouldApplyBookMarginCompensation, isMeaningfulHorizontalMargin, shouldProbeAuthoredHorizontalMargin, hasComputedPercentageHorizontalMargin, resolvedMarginKind, planAutoBlockBox, readComputedHorizontalMarginSpecifiedValues, getAuthoredPercentageWidth, getPercentageFloatGroupMembers, getSafePercentageFloatGroupMembers, getPercentageFloatGroupTargetWidths, isPercentageFloatGroupGeometryValid, hasPercentageHorizontalMarginInRules, isPercentageMarginLayout, planColumnIndentMargins, shouldKeepContainingBlockMarginsWhenBaseWouldOverflow, isSymmetricHorizontalMargin, getReaderTopUaSymmetricInsetMaxWidth, isAutoLikeHorizontalMargin, shouldKeepSymmetricMarginsCentered, shouldKeepCenteredAuthorMargins, getReaderTopFloatLayoutMargins, getReaderAutoBlockInsets, getReaderTopFloatContainmentMargins, shouldRestoreReaderTopAutoMargin, createAutoMarginBatch, isAuthorFullWidthValue, hasAuthoredFullWidthIntentInRules, hasTrailingManualPaddingWhitespace, hasVisibleInlineBox, shouldApplyInlineBoxOverflowFix };
export type { ReaderEndText, SpreadAreaSnapshot, ChapterState, ChapterMeasurementToken, FootnotePayload, ReaderNoteForPaginator, SelectionContextPayload, ImageActivationPayload, LoadOptions, RestoreReportTicket, RestoreReportResult, WithinChapterNavigationOptions, ReadingAnchor, ExternalScrollAdapter, ReadingAnchorAndContentY, MediaReadingAnchor, MediaAnchorAndContentY, ResolvedContentFraction, PreciseNavigationRequest, SearchHighlightTarget, PreciseNavigationStatus, BookmarkPlacementInput, FragmentNavigation, BoxSizing, PercentageFloatGroupEntry, PercentageFloatGroupRect, ReaderTopUaSymmetricInsetInput, CenteredAuthorMarginInput, ReaderTopFloatContainmentInput, ReaderTopFloatLayoutInput, ReaderTopAutoMarginRestoreInput, AutoMarginFix, ChapterPaginatorOptions };

import {
  applyCompositedPagedScroll,
  beginNativeSnapGesture,
  disarmNativeSnap,
  ensurePageMotion,
  exitIdlePageMotionWindow,
  nativeSnapOffsets,
  onPageMotionFault,
  pageMotionCapable,
  pageMotionStarted,
  positionCompanions,
  reportPageMotionLivePage,
  resolvedMotionCompanions,
  canNativeScroll,
  commitNativeSnap,
  commitPageMotion,
  disposePageMotion,
  endMotionContact,
  endNativeSnapGesture,
  getCurlSource,
  haltPageMotion,
  handleNativeSnapScroll,
  isPageMotionAvailable,
  isPageMotionIdle,
  isPageMotionMoving,
  motionBeginDrag,
  motionDrag,
  motionRelease,
  motionTurn,
  planPagedTurn,
  prefersTouchPaging,
  prepareMotion,
  readVisualPosition,
  restoreCompositedPagedScroll,
  setHasPhotoBackground,
  setMotionCompanions,
  setMotionWindowForeground,
  setSnapshotBlocked,
  setTurnMotion,
  takeChapterSeamSheet,
  takeOverNativePaging,
  visualOffset,
  type ActivePageMotionEntry,
  type NativeSnapAndMotionHost,
  type TurnMotionMode,
} from "./paginator/nativeSnapAndMotion";
export type { TurnMotionMode };
import {
  applyPaginatorNoteHighlights,
  applyPaginatorPendingPreciseNavigation,
  applyPaginatorSearchTargetHighlight,
  clearPaginatorNoteHighlights,
  clearPaginatorSearchHighlight,
  clearPaginatorTextSelection,
  clearPaginatorTtsHighlight,
  extendPaginatorSelectionPage,
  handlePaginatorContextMenu,
  handlePaginatorSelectionChange,
  movePaginatorCrossPageSelectionHandle,
  navigatePaginatorToSearchTarget,
  readPaginatorTtsChapterText,
  reapplyPaginatorSearchHighlight,
  reapplyPaginatorTtsHighlight,
  reportPreciseNavigationStatus,
  resolvePaginatorSearchTargetContentY,
  resolvePaginatorTtsContentY,
  setPaginatorNotes,
  setPaginatorTtsHighlight,
  type SelectionAndHighlightsHost,
} from "./paginator/selectionAndHighlights";
import {
  activatePaginatorImage,
  applyPaginatorExternalScrollOwnership,
  cancelPaginatorScrollAnimation,
  findPaginatorImageCandidate,
  getPaginatorFootnoteMarkerRect,
  handlePaginatorDocClick,
  handlePaginatorFootnoteHoverIn,
  handlePaginatorFootnoteHoverOut,
  handlePaginatorKey,
  handlePaginatorLinkClick,
  handlePaginatorWheel,
  isPaginatorAtScrollBoundary,
  isPaginatorFootnoteOpen,
  pinPaginatorFootnote,
  projectPaginatorContinuousScroll,
  renderPaginatorScrollChapterEnd,
  resetPaginatorFootnote,
  resetPaginatorWheelAccumulator,
  restorePaginatorExternalScrollOwnership,
  scrollPaginatorByDelta,
  scrollPaginatorByViewport,
  scrollPaginatorToEnd,
  scrollPaginatorToStart,
  setPaginatorEndText,
  setPaginatorFootnoteOverlayHover,
  showPaginatorFootnote,
  type InputAndFootnotesHost,
} from "./paginator/inputAndFootnotes";
import {
  clearPaginatorViewportReflowTimers,
  diagnosePaginator,
  flushPaginatorDeferredViewportReflow,
  reloadPaginatorWithSettings,
  reloadPaginatorWithSettingsAndWaitForDisplay,
  reloadPaginatorWithTextProjection,
  schedulePaginatorContentReflow,
  schedulePaginatorDeferredViewportReflow,
  schedulePaginatorFrameResizeReflow,
  updatePaginatorSettingsInPlace,
  updatePaginatorTheme,
  waitForPaginatorBackgroundDomPermission,
  wakePaginatorBackgroundGateWaiters,
  type SettingsAndDiagnosticsHost,
} from "./paginator/settingsAndDiagnostics";

/** 当前章位置的一次同步读数：页号、锚点与书签文字出自同一屏，不拼接旧采样。anchorText 仅在 withText 时计算。 */
export interface ReaderPositionSnapshot {
  chapterPath: string;
  state: ChapterState;
  readingAnchor: ReturnType<ChapterPaginator["getReadingAnchor"]>;
  anchorText: string | null;
}


function ensurePagedScrollGuard(host: object): PagedScrollGuard {
  const slot = host as { scrollGuardState?: PagedScrollGuard };
  return (slot.scrollGuardState ??= new PagedScrollGuard());
}

const LEAF_INLINE_TAGS = new Set([
  "a", "span", "em", "strong", "b", "i", "u", "small", "sup", "sub",
  "code", "cite", "q", "abbr", "mark", "time", "s", "del", "ins",
]);

interface CssRuleLikeForScan {
  readonly type?: number;
  readonly selectorText?: string;
  readonly style?: CSSStyleDeclaration;
  readonly cssRules?: ArrayLike<CSSRule>;
  readonly styleSheet?: CSSStyleSheet | null;
  readonly cssText?: string;
  readonly conditionText?: string;
  readonly media?: { readonly mediaText?: string };
}

interface BookMarginRuleIndex {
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
function buildBookMarginRuleIndex(doc: Document): BookMarginRuleIndex {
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

  const walkActive = (rules: CSSRuleList, readerSheet: boolean): void => {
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
            authoredMarginSelectors.push(selector);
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
        if (nested.cssRules) walkActive(nested.cssRules, readerSheet);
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
    const readerSheet =
      owner?.hasAttribute?.("data-reader") || owner?.getAttribute?.("data-reader") != null;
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
    walkActive(rules, readerSheet);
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

function documentMayHaveFitContent(doc: Document, viewer: HTMLElement): boolean {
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

function documentMayHaveBackgroundImage(doc: Document, viewer: HTMLElement): boolean {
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

/**
 * Build a fast leaf-inline skip predicate for `applyContainedBlockWidth`:
 * childless inline tags (`<a>`, `<span>`, etc.) without inline styles can never
 * become block/overflowing boxes unless a stylesheet rule sets display/width/min-width on them.
 */
function buildLeafInlineSkipMatcher(doc: Document): (el: HTMLElement) => boolean {
  const sheets = doc.styleSheets;
  if (!sheets || hasUnindexedAuthorStylesheets(doc)) return () => false;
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
      if (typeof rule.selectorText === "string" && rule.selectorText && rule.style && typeof rule.style.getPropertyValue === "function") {
        const display = rule.style.getPropertyValue("display").trim().toLowerCase();
        const width = rule.style.getPropertyValue("width").trim();
        const minWidth = rule.style.getPropertyValue("min-width").trim();
        if ((display && display !== "inline") || width !== "" || minWidth !== "") {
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
  if (unknown) return () => false;
  if (selectors.length === 0) {
    return (el: HTMLElement) =>
      LEAF_INLINE_TAGS.has(el.localName) &&
      (el.childElementCount ?? el.children?.length ?? 0) === 0 &&
      !el.hasAttribute?.("style") &&
      !el.hasAttribute?.("width");
  }
  const combined = selectors.join(",");
  let combinedWorks: boolean | null = null;
  return (el: HTMLElement): boolean => {
    if (
      !LEAF_INLINE_TAGS.has(el.localName) ||
      (el.childElementCount ?? el.children?.length ?? 0) > 0 ||
      el.hasAttribute?.("style") ||
      el.hasAttribute?.("width")
    ) {
      return false;
    }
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

function trailingTextForOverflowProbe(el: HTMLElement): string {
  const childNodes = el.childNodes;
  if (!childNodes) return el.textContent ?? "";
  if (childNodes.length === 1 && childNodes[0]?.nodeType === 3) {
    const data = (childNodes[0] as Text).data ?? "";
    return data.length > 64 ? data.slice(-64) : data;
  }
  return el.textContent ?? "";
}

let nextCurlSourceId = 0;

export class ChapterPaginator {
  private blobUrl?: string;
  /** Chapter-owned fallback URLs plus leases of server-owned external CSS. */
  private chapterCssUrls = new OwnedStylesheetUrls();
  /** 尚未提交给 iframe 的 sanitize 任务；换章时也必须取消其 URL 所有权。 */
  private pendingCssUrls = new Set<OwnedStylesheetUrls>();
  /** 章节级加载取消信号，供外链图片队列在快速翻章或销毁时及时让出并发槽位。 */
  private chapterLoadAbort: AbortController | null = null;
  private viewer: HTMLElement | null = null;
  /** 卷首页居中候选；只在当前 iframe 文档内有效。 */
  private centeredTitleCandidate: CenteredTitleCandidate | null = null;
  /** 已创建的 reader-owned 标题内层布局盒，用于重测和清理时精确恢复。 */
  private centeredTitleFix: CenteredTitleFix | null = null;
  private contentDoc: Document | null = null;
  /** A12：本文档双页时的分页背景层；lanes 为 null 表示书没有整页背景图。 */
  private pageBackground: PageBackgroundSlot | null = null;
  private leafSlot?: SpreadLeafSlot;
  private step = 0;
  private pageWidth = 0;
  /** 本次布局的分栏几何（B 的 computePagedGeometry 结果）。 */
  private spreadGeometry: SpreadGeometry | null = null;
  private spreadLayout: SpreadLayout | null = null;
  /** 本轮实际应用的舒适双页阅读区；回退/单页/滚动为 null。 */
  private spreadArea: SpreadReadingArea | null = null;
  private textInsets: AppliedTextInsets | undefined;
  /** 舒适双页根内联样式快照；restore 精确、仅限 reader-owned 属性。 */
  private spreadAreaStyleRestore: (() => void) | null = null;
  private tailSpacer: HTMLElement | null = null;
  private bookmarkSpreadCache = new Map<string, { page: number; lane: 0 | 1 }>();

  /** 本章实际翻页方向（竖排按书写方向决定，可能与书的元数据不同）；宿主的手势/按键换算以它为准。 */
  get pageProgression(): PageProgression {
    return this.flowProgression;
  }

  /** 本章按竖排原生流排版（宿主的章边联动等按横向屏步长的功能据此避让）。 */
  get flowsVertically(): boolean {
    return Boolean(this.verticalMode);
  }

  get spreadLayoutSnapshot(): SpreadLayout | null {
    return this.spreadLayout;
  }

  /** 这一次加载是否带了 chapterFill 选项（宿主据此判断能否把它的叶数记入索引）。 */
  get chapterFillRequested(): boolean {
    return this.chapterFill != null;
  }

  /** 当前版式实际保留的读者空栏（0 或 1）；未排好时为 0。 */
  get readerLeadingColumns(): 0 | 1 {
    return this.spreadLayout?.leadingBlankColumns ?? 0;
  }

  /** Exact leaves, after display-ready. Reader blank/tail padding never count as book content. */
  get contentLeafLayout(): (ChapterLeafLayout & { readonly joinable: boolean }) | null {
    // A timed-out display gate is usable reading content, not an exact layout
    // result yet. The ordinary load/layout callbacks can publish it when ready.
    if (this.contentDoc?.fonts?.status === "loading" ||
      Array.from(this.contentDoc?.images ?? []).some((image) => !image.complete)) return null;
    return this.displayLeafLayout;
  }

  /** Geometry already on screen can be clipped even while fonts/images are settling.
   * Only contentLeafLayout may feed the exact chapter fill index. */
  get displayLeafLayout(): (ChapterLeafLayout & { readonly joinable: boolean }) | null {
    const layout = this.spreadLayout;
    if (!this.isDisplayReady || !layout || this.scrollMode || this.verticalMode || this.fixedLayout) return null;
    const content = chapterLeafLayout(layout);
    return {
      ...content,
      joinable: this.chapterFill != null && this.leadingColumnSupported &&
        layout.geometry.columns === 2 && !layout.empty && content.authoredLeadingColumns === 0,
    };
  }

  private get geometry(): { columns: 1 | 2; columnWidth: number; columnStep: number; viewStep: number } | null {
    if (!this.spreadGeometry) return null;
    return {
      columns: this.spreadGeometry.columns,
      columnWidth: this.spreadGeometry.columnWidth,
      columnStep: this.spreadGeometry.columnStep,
      viewStep: this.spreadGeometry.spreadStep,
    };
  }

  private set geometry(
    g: { columns?: 1 | 2; columnWidth?: number; columnStep?: number; viewStep?: number } | null,
  ) {
    if (g) {
      const cols = g.columns ?? 1;
      const width = g.columnWidth ?? 0;
      const step = g.columnStep ?? width;
      this.spreadGeometry = {
        viewportWidth: width,
        columns: cols,
        gap: 0,
        columnWidth: width,
        columnStep: step,
        spreadStep: g.viewStep ?? cols * step,
      };
    } else {
      this.spreadGeometry = null;
    }
  }
  /** 最近一次完整 measure 使用的 iframe 视口；过滤 ResizeObserver 空转。 */
  private measuredViewport = { width: -1, height: -1 };
  /** 当前正在异步测量的视口，避免同尺寸重入、并在尺寸逆转时不误判为未变化。 */
  private measuringViewport: { loadSeq: number; width: number; height: number } | null = null;
  /** 进行中的 reflow measure 中止器；新尺寸到达时取消旧测量。 */
  private reflowMeasureController: AbortController | null = null;
  /** 首次显示准备期间收到的重排请求所属 loadSeq；同一轮只排一次补做。 */
  private deferredReflowLoadSeq = -1;
  /** 翻页运动进行期间收到的视口尺寸重排请求所属 loadSeq。 */
  protected deferredViewportReflowLoadSeq = -1;
  protected viewportReflowTimer: number | undefined;
  protected frameResizeTimer: number | undefined;
  /** 同上，针对图片/样式表 load 触发的内容重排。 */
  protected deferredContentReflowLoadSeq = -1;
  private metrics = { pageCount: 1, currentPage: 0 };
  private loadSeq = 0;
  protected ttsTextMap: TtsChapterTextMap | null = null;
  protected ttsTextMapKey = "";
  protected ttsHighlightSpan: { start: number; end: number } | null = null;
  /** loadSeq whose dropped Blob navigation was already requested again. */
  private renavigatedLoadSeq = -1;
  private disposed = false;
  /** 当前章节登记在 ResourceServer 的资源持有者；换章/销毁时释放。 */
  private resourceHolderId: number | null = null;
  /** Each measure owns its controller; lifecycle aborts all without cross-killing. */
  private measureControllers = new Set<AbortController>();
  private reflowTimer: number | undefined;
  private imgHandler = (event: Event): void => {
    if (isLayoutResourceLoad(event)) this.scheduleReflow();
  };
  private linkHandler = (e: Event): void => this.handleLinkClick(e);
  private wheelHandler = (e: WheelEvent): void => this.handleWheel(e);
  protected wheelClassifier?: WheelInputClassifier;
  protected wheelAcc = 0;
  protected scrollWheelAcc = 0;
  private scrollWheelResetTimer: number | undefined;
  private hasNextChapter = true;
  protected hasPrevChapter = true;
  protected endText: ReaderEndText = DEFAULT_READER_END_TEXT;
  protected lockedReverseDir: 1 | -1 | 0 = 0;
  protected reverseLockUntil = 0;
  protected sameDirThrottleUntil = 0;
  private keyHandler = (e: KeyboardEvent): void => this.handleKey(e);
  private footnoteHoverInHandler = (e: Event): void => this.handleFootnoteHoverIn(e);
  private footnoteHoverOutHandler = (e: MouseEvent): void => this.handleFootnoteHoverOut(e);
  private scrollHandler = (): void => this.handleScroll();
  private scrollEndHandler = (): void => {
    if (this.pendingWheelTarget !== null && Math.abs((this.viewer?.scrollTop ?? 0) - this.pendingWheelTarget) < 2) {
      this.cancelScrollAnimation();
    }
  };
  private pointerDownHandler = (): void => this.handleScrollPointerDown();
  private pendingWheelTarget: number | null = null;
  protected scrollAnimFrame: number | null = null;
  protected noteHighlightsApplied = false;
  private pendingAnchor: string | undefined;
  private pendingFallbackPage: number | null = null;
  private pendingPrecise: PendingPreciseNavigation | null = null;
  protected searchHighlightTarget: SearchHighlightTarget | null = null;
  /** Built once after current chapter layout is stable; never spans documents. */
  private textIndex: VisibleTextIndex | null = null;
  /** Current local display preference for this chapter. Defaults to original. */
  private textProjectionPreferences: TextProjectionPreferences = {
    mode: DEFAULT_TEXT_PROJECTION_PREFERENCES.mode,
    rules: [...DEFAULT_TEXT_PROJECTION_PREFERENCES.rules],
  };
  /** Per-document original snapshots and projection maps. Dropped with the document. */
  private textProjectionSession: TextProjectionSession | null = null;
  /** Incremented when preferences change so stale async compilation cannot apply. */
  private textProjectionGeneration = 0;
  /** Shared compiled snapshot for the current stable version, supplied by App/ReaderView. */
  private compiledTextProjection: CompiledTextProjection | null = null;
  /** Compiled snapshot actually applied to the current document (null = identity). */
  protected activeCompiledTextProjection: CompiledTextProjection | null = null;
  /** Worker-precomputed projection entries for the current document (zero main-thread OpenCC). */
  private precomputedTextProjection: PrecomputedChapterProjection | null = null;
  protected notes: ReaderNoteForPaginator[] = [];
  /** Note groups currently registered, for clearing and theme switches. */
  protected noteHighlightGroups: NoteHighlightGroup<ReaderNoteForPaginator>[] = [];
  private selectionContextMenuHandler?: (payload: SelectionContextPayload | null) => void;
  private contextMenuHandler = (e: MouseEvent): void => this.handleContextMenu(e);
  private selectionChangeHandler = (): void => this.handleSelectionChange();
  private selectionContextMenuOpen = false;
  protected extendingSelectionPage = false;
  protected crossPageSelectionState: { anchorOffset: number; anchorAtEnd: boolean } | null = null;
  /** 本次加载需要“停在最后一页且翻好页再显示”（回翻上一章防闪页） */
  private pendingStartAtEnd = false;
  private lastState: ChapterState = { status: "loading" };
  /** 最终 display-ready（而非中途 status=ready）结果，供预加载槽位等待。 */
  private displayReadySeq = -1;
  private displayReadyResult = false;
  private displayReadyPromise: Promise<boolean> = Promise.resolve(false);
  /** 章节布局提交完成通知；见 setLayoutSettledHandler。 */
  private onLayoutSettled?: () => void;
  private resolveDisplayReady: ((ready: boolean) => void) | null = null;
  private recomputeRetries = 0;
  /** reflow 序号：丢弃过期测量结果，防快速缩放时旧布局覆盖新布局 */
  private reflowSeq = 0;
  /** 最近点击的脚注标记元素（供弹层随重排重新定位） */
  protected lastFootnoteEl: HTMLElement | null = null;
  /** 最近显示的脚注内容；宿主点按卡片固定时原样重发。 */
  protected lastFootnoteInfo: FootnoteInfo | null = null;
  /** 当前脚注是否被点击固定（固定时不随 hover 移出关闭） */
  protected footnotePinned = false;
  /** iframe 标记与宿主弹层共享的短暂 hover 交接窗口。 */
  private footnoteHoverGate: FootnoteHoverGate;
  /** 第二遍 margin 处理写回过的元素与原始 inline 值（下次测量前恢复） */
  private marginFixes: Array<{
    el: HTMLElement;
    left: InlineStyleValue;
    right: InlineStyleValue;
    maxWidth?: InlineStyleValue;
  }> = [];
  /**
   * 正文块盒/图片（及其纯包裹盒）/顶层背景图盒的叶内适配快照：原 inline 值与优先级。
   * 每轮先恢复再量作者布局，不把上轮补丁当作者尺寸，字号往返不会越缩越小。
   */
  private containedBlockFixes: ContentFitFix[] = [];
  private containedMediaFixes: ContentFitFix[] = [];
  /** 普通表格（及其纯包裹盒）收窄快照；规则同上。 */
  private containedTableFixes: ContentFitFix[] = [];
  /** 本轮收窄后仍越界、已恢复作者布局的表格数（不可压缩的宽表）。 */
  unresolvedTableCount = 0;
  /** 页面级百分比间距的根+正文恢复会话；重排/换章前完整恢复。 */
  private percentageSpacingSession = createPercentageSpacingSession();
  private inlineClipFixes: Array<{ el: HTMLElement; overflowX: InlineStyleValue }> = [];
  /** fit-content 补偿写回过的元素与原始 inline max-width（下次测量前恢复） */
  private fitContentFixes: Array<{ el: HTMLElement; maxWidth: string }> = [];
  /** 文本 float 宽度收缩会话；下次测量前清除 width。 */
  private floatWidthSession = createFloatWidthSession();
  /**
   * 顶层浮动布局单元的完整事务快照。与 C-08 的 width 补偿分离，确保
   * margin/max-width/priority 和 marker 在重排、换章、异常路径都可恢复。
   */
  private floatLayoutFixes: Array<{
    el: HTMLElement;
    left: InlineStyleValue;
    right: InlineStyleValue;
    width: InlineStyleValue;
    maxWidth: InlineStyleValue;
  }> = [];
  /** 末尾媒体 float 的 margin-top 收缩会话；每轮测量前恢复。 */
  private trailingFloatSession = createTrailingFloatSession();
  /** 行尾悬挂空白导致越过 computed-right 包含块的可见行内盒写回。 */
  private inlineBoxFixes: Array<{
    el: HTMLElement;
    display: InlineStyleValue;
    textIndent: InlineStyleValue;
  }> = [];
  /** 首次布局显示门；token 与 loadSeq 一致，旧章不能揭示新章。 */
  private displayGate: VisibilityGate;
  /** L5 backdrop-filter 分片补偿会话；下一轮测量前必须恢复。 */
  private backdropCompatibilitySession = createBackdropCompatibilitySession();

  /** 滚动模式：viewer 是唯一正文 scroller；分页专用补偿在滚动下不执行。 */
  private scrollStyleRestore: (() => void) | null = null;
  /** 连续宿主接管纵向 pan 时，临时覆盖 viewer 用户滚动；保留原内联值和 priority。 */
  protected externalScrollOwnershipRestore: (() => void) | null = null;
  /** 单页分页折叠 body 左右 padding 前的内联值快照。 */
  private parentPaddingRestore: (() => void) | null = null;
  /** 连续滚动 iframe 上下缓冲（见 setContinuousBleed）。 */
  private continuousBleedPx = 0;
  /** 当前 iframe 文档上的横滑清理函数；换章/销毁时必须解除。 */
  private pagedSwipeCleanup: (() => void) | null = null;
  /** 触摸分页时 viewer 改为合成滚动的原内联值快照；null 表示未接管。 */
  protected compositedPagedScrollRestore: (() => void) | null = null;
  protected compositedPagedScrollViewer: HTMLElement | null = null;
  /**
   * 触摸“滑动”翻页交给原生横向滚动 + scroll-snap：拖动、惯性与落页都由合成线程
   * 逐帧推进。JS 逐帧写 scrollLeft 在 WebView 同步合成下约三成帧重复或跳两步。
   */
  protected nativeSnapEnabled = false;
  /** 仅在一次触摸手势内开启吸附，避免重排或程序化滚动被就近吸附。 */
  private nativeSnapArmed = false;
  protected nativeSnapScrolled = false;
  /** 原生吸附手势的手指仍在屏幕上。 */
  protected nativeSnapTouching = false;
  /** 取消无滚动抬手后的收尾计时器。 */
  protected nativeSnapSettleCancel: (() => void) | null = null;
  protected nativeSnapLayer: HTMLElement | null = null;
  protected nativeSnapKey = "";
  protected nativeSnapListenersViewer: HTMLElement | null = null;
  protected readonly nativeSnapScrollHandler = (): void => handleNativeSnapScroll(this as unknown as NativeSnapAndMotionHost);
  /** 原生滚动途中已向宿主报告的页（只用于页码显示）；null 表示未报告。 */
  protected nativeSnapLivePage: number | null = null;
  /** 本次触摸手势按下时的视觉位置；决定该手势归原生还是 JS（跨章）。 */
  protected nativeGestureOrigin: SnapPosition | null = null;
  /** 当前布局的吸附点缓存（scroll 热路径不重建数组）。 */
  protected snapOffsetsCache: { key: string; offsets: number[] } | null = null;
  /** JS 接管时采纳了视觉页但尚未发正式状态；下一次 setPage 即使不移动也要补发。 */
  private adoptedPageUncommitted = false;
  /**
   * 宿主想要的滑动模式。支持 WAAPI 时双端共用可中断合成运动；
   * 不支持时触摸退回原生吸附，桌面继续使用原有数值动画。
   */
  protected slideMotionWanted = false;
  /** 叠层翻页不扩展正文滚动窗口。 */
  protected overlayMotion: OverlayMotion | null = null;
  protected snapshotBlocked = false;
  protected hasPhotoBackground = false;
  protected motionWindowForeground = false;
  /** True while a typography/margin slider drag is in progress: defer motion-window prep until release. */
  protected livePreview = false;
  /** 当前布局的运动会话；布局/章节/视口改变时销毁。 */
  private pageMotion: {
    session: PageMotionSession;
    driver: PageMotionSurfaceDriver;
    lease: MotionWindowIdleLease;
    key: string;
    viewer: HTMLElement;
  } | null = null;
  private stopFrameResizeObserver: (() => void) | null = null;
  /** 该布局不满足窗口驱动前提（屏宽不均/栏数不定）时记下，避免反复尝试。 */
  protected pageMotionUnsupportedKey = "";
  protected pageMotionDragBase = 0;
  /** 运动途中向宿主报告过的视觉页（transient）；null 为未报告。 */
  private pageMotionLivePage: number | null = null;
  /** 去末屏途中又收到同向独立命令：落定后最多执行一次跨章。 */
  protected pageMotionPendingChapter: MotionDirection | null = null;
  protected pageMotionChapterHandler: ((direction: MotionDirection) => void) | null = null;
  /** A13-2：本章只是拼接屏上露出半页的另一章时，书内链接一律交给宿主（不在本 iframe 里跳）。 */
  protected routeLinksToHost = false;
  /** A13-2：随本章内容移动的另一章 iframe（宿主在章边拼接屏附近设置）。 */
  private motionCompanions: readonly PageCompanion[] = [];
  /** P0-02：后台预载/预备层的空闲门控；前台可见章为 null。 */
  private backgroundIdleGate: InteractionIdleGate | null = null;
  private backgroundHandoff = false;
  protected backgroundGateWaiters = new Set<() => void>();

  protected nativeSnapLiveFrame: number | null = null;
  protected readonly nativeSnapScrollEndHandler = (): void => this.commitNativeSnap();
  /** 普通轻点检测清理函数；用于手机工具栏显隐。 */
  private imageHitCleanup: (() => void) | null = null;
  private plainTapCleanup: (() => void) | null = null;
  private plainTapRepeatClaim: ((point: PlainTapPoint) => boolean) | null = null;
  /** 最近一次 scroll 事件的 rAF 合并句柄。 */
  private scrollFrame: number | undefined;
  private scrollFrameKind: "raf" | "timer" = "raf";
  /** 滚动进度只在真实变化时发布，同值事件不关闭弹注。 */
  private lastScrollTop = 0;

  /** 阅读位置锚点：中心只是采样坐标，不参与任何分页样式或结构。 */
  private anchor: ReadingAnchor | null = null;
  /** 普通翻页只登记一次下一帧采样；代次/页号不符时丢弃旧结果。 */
  private pendingAnchorFrame: number | null = null;
  private pendingAnchorFrameKind: "raf" | "timer" = "timer";
  private pendingAnchorLoadSeq = -1;
  private pendingAnchorPage = -1;
  /** 导航代次：显式位置提交会作废任何已排队/已出队的旧采样回调。 */
  private anchorSampleEpoch = 0;
  private pendingAnchorEpoch = -1;
  private anchorPath: string | undefined;
  /** 本次加载入口携带的不可变锚点副本（滚动入口定位用）。 */
  private pendingRestoreAnchor: ReadingAnchor | null = null;
  /** First-restore report for the current load; null when none is owed. */
  private restoreReport:
    | { readonly semantic: boolean; readonly modern: boolean; readonly ticket: RestoreReportTicket | null; readonly loadSeq: number }
    | null = null;
  private restoreResultHandler: ((result: RestoreReportResult) => void) | null = null;
  /**
   * Called only after an explicit movement/page-turn command commits a new
   * position. Presses, previews, reflow and restore do not emit it.
   */
  private userCommitHandler: (() => void) | null = null;
  /** 最近一次布局的有效列数（1/2）；窄窗回落结果。 */
  private effectiveColumns: 1 | 2 = 1;
  /** 前置空列数（page-break-before:always 等）；列→屏换算用。 */
  private leadingColumns = 0;
  private chapterFill: LoadOptions["chapterFill"] | null = null;
  private readonly leadingColumnGap = new LeadingColumnGap();
  private leadingColumnApplied = false;
  private leadingColumnSupported = false;
  private fillViewport: { width: number; height: number } | null = null;
  /** 滚动模式下的虚拟屏数（进度口径，不用于定位）。 */
  private scrollPageCount = 1;
  /** 宿主连续滚动投影状态门，防止投影滚动事件反向触发章内导航或重置。 */
  private isProjectingScroll = false;
  /** 主题原位更新控制器：管理当前加载文档的纯主题颜色与深色对比度修补生命周期。 */
  private themeController: ReaderThemeController | null = null;
  /** Persistent Curl document identity & paint revision surviving motion-driver disposal. */
  protected curlSourceId = 0;
  protected curlPaintRevision = 0;
  private curlRevisionAbort: AbortController | null = null;

  private iframe: HTMLIFrameElement;
  private server: ResourceServer;
  private settings: ReaderSettings;
  private strictXml: boolean;
  private mediaText?: () => MediaPlaybackText;
  private mediaPlayback: ChapterMediaPlayback | null = null;
  private onState: (s: ChapterState) => void;
  private onIssues?: (issues: string[], unresolvedResources: readonly string[]) => void;
  private fixedLayout: boolean;
  private bookPageProgression: PageProgression;
  private flowProgression: PageProgression = "ltr";
  private directionSnapshot: { viewer: HTMLElement; key: string; restore: () => void } | null = null;
  private verticalMode: VerticalWritingMode | null = null;
  private restoreVerticalShell: (() => void) | null = null;
  private restoreVerticalMediaBounds: (() => void) | null = null;
  private verticalPageGaps: VerticalPageGaps | null = null;
  private verticalLayoutGeneration = 0;
  protected onNavigate?: (href: string) => void;
  protected onBeforeInternalNavigate?: (href: string) => void;
  protected onInternalNavigationSettled?: () => void;
  protected onWheelNavigate?: (dir: 1 | -1) => void;
  protected onKeyNavigate?: (dir: 1 | -1, key?: string) => void;
  protected onFootnote?: (payload: FootnotePayload) => void;
  protected onFootnoteClose?: () => void;
  protected onExternalLink?: (url: string) => void;
  private onDisplayReady?: () => void;
  protected onPreciseNavigationStatus?: (status: {
      requestId: number;
      status: PreciseNavigationStatus;
      exact: boolean;
    }) => void;
  protected onImageActivation?: (image: ImageActivationPayload) => void;
  private externalScroll?: ExternalScrollAdapter;
  private pagedSwipe?: PagedSwipeHandlers;
  private onPlainTap?: (tap: PlainTapInfo) => void;
  private shouldIgnorePlainTap?: () => boolean;
  private scrollGuardState?: PagedScrollGuard;

  private readPagedScroll(): number {
    return this.viewer ? readPageScroll(this.viewer, this.flowProgression) : 0;
  }

  private writePagedScroll(value: number): void {
    ensurePagedScrollGuard(this).write(this.viewer, value, this.flowProgression);
  }

  private syncExpectedPagedScroll(): void {
    ensurePagedScrollGuard(this).syncFromViewer(this.viewer, this.scrollMode, this.flowProgression);
  }

  /** 分页态下重置意外的根/viewer 偏移（如选区拖向边缘触发 Blink 自滚）。 */
  private guardPagedScroll(): void {
    if (this.disposed) return;
    const motion = this.pageMotion;
    ensurePagedScrollGuard(this).guard({
      doc: this.contentDoc,
      viewer: this.viewer,
      scrollMode: this.scrollMode,
      displayReady: this.isDisplayReady,
      nativeSnapArmed: this.nativeSnapArmed,
      progression: this.flowProgression,
      windowScroll: motion?.driver.active ? motion.driver.windowScroll : null,
    });
  }

  private contentClientOrigin(): number {
    return resolveContentClientOrigin(this.viewer, this.contentDoc, this.flowProgression);
  }

  private axisClientRect(rect: { left: number; right: number }): { left: number; right: number } {
    return resolveAxisClientRect(this.viewer, this.flowProgression, rect);
  }

  private axisContentOrigin(): number {
    return resolveAxisContentOrigin(this.viewer, this.contentDoc, this.flowProgression);
  }

  private leadingClientX(rect: { left: number; right?: number; width?: number }): number {
    return this.flowProgression === "rtl" ? rect.right ?? rect.left + (rect.width ?? 0) : rect.left;
  }

  private configurePageProgression(viewer: HTMLElement, width: number, height: number): void {
    const progression = this.verticalMode ? verticalProgression(this.verticalMode)
      : this.scrollMode ? "ltr" : effectivePageProgression(this.bookPageProgression, this.settings, this.fixedLayout);
    const key = `${progression}:${this.verticalMode}:${this.scrollMode}:${width}:${height}`;
    if (this.directionSnapshot?.viewer === viewer && this.directionSnapshot.key === key) return;
    this.directionSnapshot?.restore();
    this.directionSnapshot = null;
    this.flowProgression = progression;
    // Vertical block progression is controlled by writing-mode, not the text's
    // inline direction. Preserve Japanese LTR glyph order within each column.
    if (!this.verticalMode && !this.scrollMode && (progression === "rtl" || viewer.ownerDocument.defaultView?.getComputedStyle(viewer).direction === "rtl")) {
      this.directionSnapshot = { viewer, key, restore: setPagedFlowDirection(viewer, progression) };
    }
  }

  constructor({
    iframe,
    server,
    settings,
    strictXml,
    mediaText,
    onState,
    onIssues,
    fixedLayout = false,
    pageProgression = "ltr",
    onNavigate,
    onBeforeInternalNavigate,
    onInternalNavigationSettled,
    onWheelNavigate,
    onKeyNavigate,
    onFootnote,
    onFootnoteClose,
    onExternalLink,
    onDisplayReady,
    onSelectionContextMenu,
    onPreciseNavigationStatus,
    onImageActivation,
    externalScroll,
    pagedSwipe,
    onPlainTap,
    shouldIgnorePlainTap,
    backgroundIdleGate = null,
  }: ChapterPaginatorOptions) {
    this.iframe = iframe;
    this.backgroundIdleGate = backgroundIdleGate;
    this.stopFrameResizeObserver = observeFrameResize(iframe, () => this.scheduleFrameResizeReflow());
    iframe.setAttribute?.("sandbox", "allow-same-origin");
    this.server = server;
    this.settings = settings;
    this.strictXml = strictXml;
    this.onState = onState;
    this.onIssues = onIssues;
    this.mediaText = mediaText;
    this.fixedLayout = fixedLayout;
    this.bookPageProgression = pageProgression;
    this.onNavigate = onNavigate;
    this.onBeforeInternalNavigate = onBeforeInternalNavigate;
    this.onInternalNavigationSettled = onInternalNavigationSettled;
    this.onWheelNavigate = onWheelNavigate;
    this.onKeyNavigate = onKeyNavigate;
    this.onFootnote = onFootnote;
    this.onFootnoteClose = onFootnoteClose;
    this.onExternalLink = onExternalLink;
    this.onDisplayReady = onDisplayReady;
    this.onPreciseNavigationStatus = onPreciseNavigationStatus;
    this.onImageActivation = onImageActivation;
    this.externalScroll = externalScroll;
    this.pagedSwipe = pagedSwipe;
    this.onPlainTap = onPlainTap;
    this.shouldIgnorePlainTap = shouldIgnorePlainTap;
    this.selectionContextMenuHandler = onSelectionContextMenu;
    this.displayGate = new VisibilityGate(this.iframe, {
      timeoutMs: INITIAL_RENDER_GATE_TIMEOUT_MS,
    });
    this.footnoteHoverGate = new FootnoteHoverGate(() =>
      this.resetFootnote({ notify: true, forceNotify: true })
    );
  }

  setExternalScroll(adapter?: ExternalScrollAdapter): void {
    this.externalScroll = adapter;
    this.applyExternalScrollOwnership();
  }

  /** Store a validated T-1 snapshot. Call reloadWithTextProjection to apply it to a live chapter. */
  setTextProjectionPreferences(
    preferences: TextProjectionPreferences,
    compiled: CompiledTextProjection | null = null,
  ): void {
    this.textProjectionPreferences = sanitizeTextProjectionPreferences(preferences);
    this.compiledTextProjection =
      compiled && compiled.version === textProjectionVersion(this.textProjectionPreferences)
        ? compiled
        : null;
    this.textProjectionGeneration++;
  }

  getTextProjectionPreferences(): TextProjectionPreferences {
    return {
      mode: this.textProjectionPreferences.mode,
      rules: this.textProjectionPreferences.rules.map((rule) => ({ ...rule })),
    };
  }

  /** Display-projection version used by display search caches. */
  getTextProjectionVersion(): string {
    return textProjectionVersion(this.textProjectionPreferences);
  }

  /**
   * 连续滚动：宿主让 iframe 比可见视口上下各高出 bleed 像素作缓冲。版面仍按
   * 可见视口排（整页图填满的是可见高度，不是含缓冲的 iframe 高度）；下次测量生效。
   */
  setContinuousBleed(px: number): void {
    this.continuousBleedPx = Number.isFinite(px) && px > 0 ? Math.round(px) : 0;
  }

  /**
   * 连续宿主是唯一用户纵向滚动者时，禁止 iframe viewer 自己消费手指 pan。
   * overflow-y:hidden 仍允许脚本设置 scrollTop，因此投影路径保持可用。
   * 仅在外部适配器存在时生效；原内联值和 !important priority 在退出时恢复。
   */
  private applyExternalScrollOwnership(): void {
    applyPaginatorExternalScrollOwnership(this as unknown as InputAndFootnotesHost);
  }

  private restoreExternalScrollOwnership(): void {
    restorePaginatorExternalScrollOwnership(this as unknown as InputAndFootnotesHost);
  }

  protected prefersTouchPaging(): boolean {
    return prefersTouchPaging(this as unknown as NativeSnapAndMotionHost);
  }

  protected pageMotionCapable(): boolean {
    return pageMotionCapable(this as unknown as NativeSnapAndMotionHost);
  }

  private applyCompositedPagedScroll(preserveOffset = true): void {
    applyCompositedPagedScroll(this as unknown as NativeSnapAndMotionHost, preserveOffset);
  }

  private restoreCompositedPagedScroll(discardDocument = false): void {
    restoreCompositedPagedScroll(this as unknown as NativeSnapAndMotionHost, discardDocument);
  }

  setTurnMotion(mode: TurnMotionMode): void {
    setTurnMotion(this as unknown as NativeSnapAndMotionHost, mode);
  }

  setSnapshotBlocked(blocked: boolean): void {
    setSnapshotBlocked(this as unknown as NativeSnapAndMotionHost, blocked);
  }

  setHasPhotoBackground(active: boolean): void {
    setHasPhotoBackground(this as unknown as NativeSnapAndMotionHost, active);
  }

  setMotionWindowForeground(foreground: boolean): void {
    setMotionWindowForeground(this as unknown as NativeSnapAndMotionHost, foreground);
  }

  /**
   * Live-preview fast path for typography/margin slider drags:
   * - While active (`true`), skips tearing down and rebuilding `prepareMotion()`
   *   (and its Curl/Flip render pool / expanded motion window) on intermediate ticks.
   * - On release (`false`), invalidates snapshots and restores `prepareMotion()`
   *   immediately so the next page turn uses fresh layout snapshots.
   */
  setLivePreview(active: boolean): void {
    const next = Boolean(active);
    if (this.livePreview === next) return;
    this.livePreview = next;
    if (!next) {
      this.invalidateSnapshot();
      if (!this.disposed && this.isDisplayReady && !this.scrollMode && !this.measuringViewport) {
        this.prepareMotion();
      }
    }
  }

  setRestoreResultHandler(handler: ((result: RestoreReportResult) => void) | null): void {
    this.restoreResultHandler = handler;
  }

  setUserCommitHandler(handler: (() => void) | null): void {
    this.userCommitHandler = handler;
  }

  private settleRestoreReport(semanticResolved: boolean): void {
    const report = this.restoreReport;
    if (!report || report.loadSeq !== this.loadSeq) return;
    this.restoreReport = null;
    this.restoreResultHandler?.({
      located: !report.semantic || semanticResolved,
      ticket: report.ticket,
      loadSeq: report.loadSeq,
    });
  }

  private notifyUserCommit(): void {
    this.userCommitHandler?.();
  }

  setPageMotionChapterHandler(handler: ((direction: MotionDirection) => void) | null): void {
    this.pageMotionChapterHandler = handler;
  }

  setPlainTapRepeatClaim(claim: ((point: PlainTapPoint) => boolean) | null): void {
    this.plainTapRepeatClaim = claim;
  }

  private readVisualPosition(): SnapPosition | null {
    return readVisualPosition(this as unknown as NativeSnapAndMotionHost);
  }

  private visualOffset(): number {
    return visualOffset(this as unknown as NativeSnapAndMotionHost);
  }

  canNativeScroll(direction: 1 | -1): boolean {
    return canNativeScroll(this as unknown as NativeSnapAndMotionHost, direction);
  }

  beginNativeSnapGesture(): void {
    beginNativeSnapGesture(this as unknown as NativeSnapAndMotionHost);
  }

  endNativeSnapGesture(): void {
    endNativeSnapGesture(this as unknown as NativeSnapAndMotionHost);
  }

  protected nativeSnapOffsets(): number[] {
    return nativeSnapOffsets(this as unknown as NativeSnapAndMotionHost);
  }

  protected disarmNativeSnap(discardDocument = false): void {
    disarmNativeSnap(this as unknown as NativeSnapAndMotionHost, discardDocument);
  }

  protected positionCompanions(resolved: readonly MotionCompanion[], position: number): void {
    positionCompanions(this as unknown as NativeSnapAndMotionHost, resolved, position);
  }

  protected resolvedMotionCompanions(offsets: readonly number[]): MotionCompanion[] {
    return resolvedMotionCompanions(this as unknown as NativeSnapAndMotionHost, offsets);
  }

  takeOverNativePaging(): SnapPosition | null {
    return takeOverNativePaging(this as unknown as NativeSnapAndMotionHost);
  }

  planPagedTurn(direction: 1 | -1, hasAdjacentChapter: boolean): PagedStepPlan | null {
    return planPagedTurn(this as unknown as NativeSnapAndMotionHost, direction, hasAdjacentChapter);
  }

  get pageMotionAvailable(): boolean {
    return isPageMotionAvailable(this as unknown as NativeSnapAndMotionHost);
  }

  get pageMotionIdle(): boolean {
    return isPageMotionIdle(this as unknown as NativeSnapAndMotionHost);
  }

  motionTurn(
    direction: MotionDirection,
    inputId: number,
    hasAdjacentChapter: boolean,
  ): "moving" | "chapter" | "book-edge" | "reserved" | "duplicate" | "unavailable" {
    try {
      return motionTurn(this as unknown as NativeSnapAndMotionHost, direction, inputId, hasAdjacentChapter);
    } catch (error) {
      if (error instanceof DomCloneOverlayDeclinedError) {
        this.onPageMotionFault(error);
        return "unavailable";
      }
      throw error;
    }
  }

  motionBeginDrag(direction: MotionDirection): number | null {
    return motionBeginDrag(this as unknown as NativeSnapAndMotionHost, direction);
  }

  motionDrag(ticket: number, dx: number): void {
    try {
      motionDrag(this as unknown as NativeSnapAndMotionHost, ticket, dx);
    } catch (error) {
      if (error instanceof DomCloneOverlayDeclinedError) {
        this.onPageMotionFault(error);
        return;
      }
      throw error;
    }
  }

  setPointerHint(anchorYNorm: number, currentYNorm: number): void {
    this.pageMotion?.driver.setPointerHint?.(anchorYNorm, currentYNorm);
  }

  invalidateSnapshot(): void {
    this.curlPaintRevision++;
    this.pageMotion?.driver.invalidateSnapshot?.();
  }

  getCurlSource(pageIndex?: number): CurlPageSource | null {
    return getCurlSource(this as unknown as NativeSnapAndMotionHost, pageIndex);
  }

  takeChapterSeamSheet(
    source?: CurlPageSource,
    options?: { readonly cacheOnly?: boolean },
  ): ChapterSeamCurlSheet | null {
    return takeChapterSeamSheet(this as unknown as NativeSnapAndMotionHost, source, options);
  }

  motionRelease(ticket: number, direction: -1 | 0 | 1, velocity: number | null): boolean {
    try {
      return motionRelease(this as unknown as NativeSnapAndMotionHost, ticket, direction, velocity);
    } catch (error) {
      if (error instanceof DomCloneOverlayDeclinedError) {
        this.onPageMotionFault(error);
        return false;
      }
      throw error;
    }
  }

  prepareMotion(touchContact = false): void {
    prepareMotion(this as unknown as NativeSnapAndMotionHost, touchContact);
  }

  endMotionContact(): void {
    endMotionContact(this as unknown as NativeSnapAndMotionHost);
  }

  setMotionCompanions(companions: readonly PageCompanion[]): void {
    setMotionCompanions(this as unknown as NativeSnapAndMotionHost, companions);
  }

  setRouteLinksToHost(enabled: boolean): void {
    this.routeLinksToHost = enabled;
  }

  spreadLaneSplitX(): number | null {
    const spread = this.visualSpreadOrigin();
    if (!spread || spread.geometry.columns !== 2) return null;
    return spread.contentLeft + (spread.geometry.columnWidth + spread.geometry.columnStep) / 2;
  }

  protected commitPageMotion(page: number): void {
    commitPageMotion(this as unknown as NativeSnapAndMotionHost, page);
  }

  protected ensurePageMotion(): ActivePageMotionEntry | null {
    return ensurePageMotion(this as unknown as NativeSnapAndMotionHost);
  }

  protected pageMotionStarted(targetPage: number | null): void {
    pageMotionStarted(this as unknown as NativeSnapAndMotionHost, targetPage);
  }

  protected reportPageMotionLivePage(page: number): void {
    reportPageMotionLivePage(this as unknown as NativeSnapAndMotionHost, page);
  }

  protected onPageMotionFault(error: unknown): void {
    onPageMotionFault(this as unknown as NativeSnapAndMotionHost, error);
  }

  protected exitIdlePageMotionWindow(): void {
    exitIdlePageMotionWindow(this as unknown as NativeSnapAndMotionHost);
  }

  protected haltPageMotion(): void {
    haltPageMotion(this as unknown as NativeSnapAndMotionHost);
  }

  protected disposePageMotion(): void {
    disposePageMotion(this as unknown as NativeSnapAndMotionHost);
  }

  private commitNativeSnap(): void {
    commitNativeSnap(this as unknown as NativeSnapAndMotionHost);
  }

  setLayoutSettledHandler(handler?: () => void): void {
    this.onLayoutSettled = handler;
  }

  isMeasuredForViewport(): boolean {
    return (
      this.iframe.clientWidth === this.measuredViewport.width &&
      this.iframe.clientHeight === this.measuredViewport.height
    );
  }

  setSelectionContextMenuHandler(handler?: (payload: SelectionContextPayload | null) => void): void {
    this.selectionContextMenuHandler = handler;
  }

  setEndText(text: ReaderEndText): void {
    setPaginatorEndText(this as unknown as InputAndFootnotesHost, text);
  }

  clearTextSelection(): void {
    clearPaginatorTextSelection(this as unknown as SelectionAndHighlightsHost);
  }

  extendSelectionPage(direction: 1 | -1): ExtendSelectionPageResult {
    return extendPaginatorSelectionPage(this as unknown as SelectionAndHighlightsHost, direction);
  }

  moveCrossPageSelectionHandle(iframeX: number, iframeY: number, commit = false): SelectionContextPayload | null {
    return movePaginatorCrossPageSelectionHandle(this as unknown as SelectionAndHighlightsHost, iframeX, iframeY, commit);
  }

  /** 当前设置是否为滚动模式（fixedLayout 由调用方归一化为 paginated）。 */
  private get scrollMode(): boolean {
    return this.settings?.readingMode === "scroll";
  }


  /**
   * 物理列宽：双栏时是单列宽，不是整屏宽；由 B 的几何唯一决定。
   */
  private get effectiveColumnWidth(): number {
    return this.spreadGeometry?.columnWidth ?? this.pageWidth;
  }


  private effectiveLegacyGapPx(): number {
    return this.settings.spreadGapMode === "auto" ? DEFAULT_PAGE_GAP_PX : this.settings.gapPx;
  }

  private get effectiveColumnStep(): number {
    return this.spreadGeometry?.columnStep ?? this.step ?? this.pageWidth + this.effectiveLegacyGapPx();
  }

  private get effectiveViewStep(): number {
    return this.spreadGeometry?.spreadStep ?? this.effectiveColumnStep;
  }

  private scrollMetrics(): ScrollMetrics {
    const viewer = this.viewer;
    if (!viewer) return { contentHeight: 0, viewportHeight: 0 };
    return { contentHeight: viewer.scrollHeight, viewportHeight: viewer.clientHeight };
  }

  setNotes(notes: ReaderNoteForPaginator[]): "applied" | "unsupported" | "deferred" {
    return setPaginatorNotes(this as unknown as SelectionAndHighlightsHost, notes);
  }

  setBackgroundIdleGate(gate: InteractionIdleGate | null): void {
    if (this.backgroundIdleGate === gate) return;
    this.backgroundIdleGate = gate;
    this.wakeBackgroundGateWaiters();
  }

  setBackgroundHandoff(active: boolean): void {
    if (this.backgroundHandoff === active) return;
    this.backgroundHandoff = active;
    this.wakeBackgroundGateWaiters();
  }

  private wakeBackgroundGateWaiters(): void {
    wakePaginatorBackgroundGateWaiters(this as unknown as SettingsAndDiagnosticsHost);
  }

  private waitForBackgroundDomPermission(seq: number, priority: 1 | 2 = 1): Promise<boolean> {
    return waitForPaginatorBackgroundDomPermission(this as unknown as SettingsAndDiagnosticsHost, seq, priority);
  }

  async load(path: string, opts: LoadOptions = {}): Promise<void> {
    this.disposePageMotion();
    this.pendingWheelTarget = null;
    this.noteHighlightsApplied = false;
    if (opts.settings) this.settings = opts.settings;
    if (opts.hasNextChapter !== undefined) {
      this.hasNextChapter = opts.hasNextChapter;
    }
    if (opts.hasPrevChapter !== undefined) {
      this.hasPrevChapter = opts.hasPrevChapter;
    }
    this.scrollWheelAcc = 0;
    this.clearViewportReflowTimers();
    this.deferredViewportReflowLoadSeq = -1;
    this.measuringViewport = null;
    this.reflowMeasureController = null;
    this.abortMeasureWaits();
    this.chapterLoadAbort?.abort();
    const loadAbort = new AbortController();
    this.chapterLoadAbort = loadAbort;
    const seq = ++this.loadSeq;
    this.wakeBackgroundGateWaiters();
    this.cancelPendingAnchorSample?.();
    this.displayReadySeq = -1;
    this.displayReadyResult = false;
    this.resolveDisplayReady?.(false);
    this.displayReadyPromise = new Promise<boolean>((resolve) => {
      this.resolveDisplayReady = resolve;
    });
    this.disposed = false;
    this.recomputeRetries = 0;
    // 换章加载：丢弃旧锚点与旧页号（页号只对同章重排有意义，
    // 否则新章会沿袭上一章的页号，如"上一章13页→下一章也跳到第13页"）。
    // 目录里点击当前章（同章 + resetPage）：同样从开头/锚点重新开始。
    if (path !== this._currentPath || opts.resetPage) {
      this.anchor = null;
      this.anchorPath = undefined;
      this.metrics.currentPage = 0;
    }
    let preciseAnchor: ReadingAnchor | null = null;
    if (opts.readingAnchor) {
      preciseAnchor = this.setReadingAnchor(path, opts.readingAnchor);
    }
    // Keep the report target/identity in a local until cleanupDoc() has run.
    // cleanupDoc clears the previous document's report exactly like it clears
    // pendingRestoreAnchor, so registering before it would erase this request.
    const restoreReport = opts.reportRestore && !opts.preciseNavigation
      ? {
          semantic: hasSemanticRestoreTarget(preciseAnchor) || hasModernReadingAnchor(opts.readingAnchor),
          modern: hasModernReadingAnchor(opts.readingAnchor),
          ticket: opts.restoreTicket ?? null,
          loadSeq: seq,
        }
      : null;
    this._currentPath = path;
    this.pendingAnchor = opts.anchor;
    const hasExplicitTarget = Boolean(
      opts.preciseNavigation ||
      opts.anchor ||
      opts.readingAnchor ||
      (typeof opts.fallbackPage === "number" && Number.isSafeInteger(opts.fallbackPage) && opts.fallbackPage >= 0),
    );
    this.pendingStartAtEnd = opts.startAtEnd === true && !hasExplicitTarget;
    // blob 文档可能在下一个绘制帧立刻出现；先隐藏整个 iframe，既保留
    // 布局测量，又避免普通入口先显示二阶段补偿前的中间位置。
    this.displayGate.hold(seq);
    this.emit({ status: "loading" });
    this.iframe.removeEventListener("load", this.onIframeLoad);
    if (this.backgroundIdleGate) {
      if (!(await this.waitForBackgroundDomPermission(seq))) return;
      this.displayGate.hold(seq);
    }
    this.cleanupDoc();
    this.chapterFill = opts.chapterFill ? { ...opts.chapterFill } : null;
    this.fillViewport = null;
    this.searchHighlightTarget = opts.preserveSearchHighlight
      ? {
          requestId: opts.preserveSearchHighlight.requestId,
          textHits: cloneExactTextHits(opts.preserveSearchHighlight.textHits),
          occurrence: cloneSearchOccurrence(opts.preserveSearchHighlight.occurrence),
          displayTarget: cloneDisplayTarget(opts.preserveSearchHighlight.displayTarget),
        }
      : null;
    this.pendingPrecise = opts.preciseNavigation
      ? {
          request: {
            ...opts.preciseNavigation,
            textHits: cloneExactTextHits(opts.preciseNavigation.textHits),
            occurrence: cloneSearchOccurrence(opts.preciseNavigation.occurrence),
            displayTarget: cloneDisplayTarget(opts.preciseNavigation.displayTarget),
          },
          anchor: preciseAnchor ? { ...preciseAnchor } : null,
        }
      : null;
    this.pendingFallbackPage =
      !restoreReport?.modern && typeof opts.fallbackPage === "number" && Number.isSafeInteger(opts.fallbackPage) && opts.fallbackPage >= 0
        ? opts.fallbackPage
        : null;
    // 恢复锚点与页码兜底一样，必须在 cleanupDoc() 之后写入：cleanupDoc 会清空
    // 上一份阅读态，写到它前面会被自己刚做的清理抹掉（滚动模式曾因此永远走页码兜底）。
    this.pendingRestoreAnchor = preciseAnchor ? { ...preciseAnchor } : null;
    this.restoreReport = restoreReport;
    this.iframe.src = "about:blank";
    // 旧 iframe 已开始卸载后才退还资源持有者：如果这是最后一个持有者，
    // LRU 淘汰不会撤销仍在显示的图片/字体 URL。
    this.releaseResourceHolder();

    // 资源准备与持有者登记必须是一次原子 acquire：递归发现 @import/url()
    // 期间，已经加载的依赖不会被预算淘汰；过期/失败时由原 ResourceServer 释放。
    const server = this.server;
    let holderId: number | null;
    try {
      holderId = server.acquireChapter ? await server.acquireChapter(path) : null;
    } catch (error) {
      if (seq === this.loadSeq && !this.disposed) {
        this.emit({ status: "error", message: `章节资源读取失败：${String(error)}` });
        this.finishDisplayReady(seq, false);
        this.displayGate.release(seq);
      }
      return;
    }
    if (seq !== this.loadSeq || this.disposed) {
      if (holderId !== null) server.releaseHolder?.(holderId);
      return;
    }
    this.resourceHolderId = holderId;

    if (this.backgroundIdleGate) {
      if (!(await this.waitForBackgroundDomPermission(seq))) {
        this.releaseResourceHolder(holderId);
        return;
      }
      this.displayGate.hold(seq);
    }

    const htmlText = this.server.textFor(path);
    if (htmlText === undefined) {
      this.releaseResourceHolder(holderId);
      this.emit({ status: "error", message: `章节资源缺失：${path}` });
      this.finishDisplayReady(seq, false);
      this.displayGate.release(seq);
      return;
    }

    // Shared CSS uses a server-owned lease; fallback URLs remain chapter-owned.
    // The same cleanup handles stale loads, failures and the active document.
    const ownedCssUrls = new OwnedStylesheetUrls();
    this.pendingCssUrls.add(ownedCssUrls);
    const closure = server.chapterClosureFor?.(path);
    let sanitized;
    try {
      sanitized = await sanitizeChapter(htmlText, {
        basePath: path,
        archiveReferences: this.server.archiveReferences,
        strictXml: this.strictXml,
        urlFor: (p) => this.server.urlFor(p),
        getText: (p) => this.server.textFor(p),
        stylesheetFor: (p) => {
          const lease = server.acquireStylesheet?.(p);
          return lease ? ownedCssUrls.share(lease) : undefined;
        },
        makeUrl: (text, mediaType) =>
          ownedCssUrls.add(URL.createObjectURL(new Blob([text], { type: mediaType }))),
        fixedLayout: this.fixedLayout,
        settings: this.settings,
        textProjection: this.textProjectionPreferences,
        protocolScopePrefix: server.protocolScopePrefix,
        workerPipeline: closure
          ? {
              bookSessionId: server.bookSessionId,
              dependencies: closure.dependencies,
              stylesheets: closure.stylesheets,
              peekStylesheet: (p, availableUrlFor) => {
                const lease = server.peekStylesheet?.(p, availableUrlFor ? { availableUrlFor } : undefined);
                return lease ? ownedCssUrls.share(lease) : undefined;
              },
              storeStylesheet: (p, rewritten, availableUrlFor) => {
                const lease = server.storeStylesheet?.(p, rewritten, availableUrlFor ? { availableUrlFor } : undefined);
                return lease ? ownedCssUrls.share(lease) : undefined;
              },
              priority: this.backgroundIdleGate ? 1 : 0,
            }
          : undefined,
        readScript: (p, signal) => /^(?:application|text)\/(?:x-)?(?:java|ecma)script$/i.test(server.resourceMediaType(p) ?? "")
          ? server.readTextFor(p, signal) : Promise.resolve(""),
        remoteImageSignal: loadAbort.signal,
        remoteImagePriority: this.backgroundIdleGate ? 1 : 0,
        makeImageUrl: bytes => {
          const mime = sniffRemoteImageMime(bytes);
          return ownedCssUrls.add(URL.createObjectURL(new Blob([bytes], mime ? { type: mime } : undefined)));
        },
      });
    } catch (e) {
      this.releaseResourceHolder(holderId);
      this.pendingCssUrls.delete(ownedCssUrls);
      ownedCssUrls.revokeAll();
      if (seq === this.loadSeq) {
        this.emit({ status: "error", message: `章节渲染失败：${(e as Error).message}` });
        this.finishDisplayReady(seq, false);
        this.displayGate.release(seq);
      }
      return;
    }
    if (seq !== this.loadSeq || this.disposed) {
      this.releaseResourceHolder(holderId);
      this.pendingCssUrls.delete(ownedCssUrls);
      ownedCssUrls.revokeAll();
      return;
    }
    if (this.backgroundIdleGate) {
      if (!(await this.waitForBackgroundDomPermission(seq))) {
        this.releaseResourceHolder(holderId);
        this.pendingCssUrls.delete(ownedCssUrls);
        ownedCssUrls.revokeAll();
        return;
      }
      this.displayGate.hold(seq);
    }
    let nextBlobUrl: string | undefined;
    try {
      nextBlobUrl = URL.createObjectURL(
        new Blob([sanitized.html], { type: "text/html; charset=utf-8" })
      );
      // iframe.src 提交是本次局部 CSS URL 转为当前章节所有权的边界。
      this.pendingCssUrls.delete(ownedCssUrls);
      this.chapterCssUrls = ownedCssUrls;
      this.precomputedTextProjection = sanitized.precomputedProjection ?? null;
      this.blobUrl = nextBlobUrl;
      this.iframe.addEventListener("load", this.onIframeLoad);
      this.iframe.src = nextBlobUrl;
      this.server.reportUnresolvedResources?.(sanitized.unresolvedResources);
      if (sanitized.issues.length > 0 || sanitized.unresolvedResources.length > 0) {
        this.onIssues?.(sanitized.issues, sanitized.unresolvedResources);
      }
    } catch (e) {
      this.releaseResourceHolder(holderId);
      this.pendingCssUrls.delete(ownedCssUrls);
      ownedCssUrls.revokeAll();
      if (nextBlobUrl) URL.revokeObjectURL(nextBlobUrl);
      this.iframe.removeEventListener("load", this.onIframeLoad);
      if (this.blobUrl === nextBlobUrl) this.blobUrl = undefined;
      if (this.chapterCssUrls === ownedCssUrls) this.chapterCssUrls = new OwnedStylesheetUrls();
      if (seq === this.loadSeq && !this.disposed) {
        this.emit({ status: "error", message: `章节渲染失败：${(e as Error).message}` });
        this.finishDisplayReady(seq, false);
        this.displayGate.release(seq);
      }
      return;
    }
    // sanitize 较慢或快速换章时重新计算兜底时间；原 visibility 快照保持不变。
    this.displayGate.hold(seq);
  }

  private onIframeLoad = (): void => {
    const seq = this.loadSeq;
    if (this.disposed || !this.blobUrl || this.iframe.src !== this.blobUrl) return; // 忽略 about:blank 或已被取代的过期 load
    const doc = this.iframe.contentDocument;
    if (!doc) {
      this.emit({ status: "error", message: "无法访问章节内容" });
      this.finishDisplayReady(seq, false);
      this.displayGate.release(seq);
      return;
    }
    // WebKitGTK can deliver the load of the about:blank unload step after src
    // already names this chapter's Blob, and then never commit that Blob.
    // Request the Blob once more, but never accept an old document as this
    // chapter even if it happens to contain its own reader container.
    if (doc.URL.split("#", 1)[0] !== this.blobUrl) {
      if (this.renavigatedLoadSeq !== seq) {
        this.renavigatedLoadSeq = seq;
        this.iframe.src = this.blobUrl;
        return;
      }
      this.emit({ status: "error", message: "章节缺少阅读器容器" });
      this.finishDisplayReady(seq, false);
      this.displayGate.release(seq);
      return;
    }
    const runDocumentReady = (): void => {
      if (seq !== this.loadSeq || this.disposed || !this.blobUrl || this.iframe.src !== this.blobUrl) return;
      if (this.iframe.contentDocument !== doc) return;
      this.contentDoc = doc;
      this.imageHitCleanup?.();
      this.imageHitCleanup = prepareImageHitAreas(doc);
      const viewer = doc.getElementById(VIEWER_ID);
      if (!viewer) {
        this.emit({ status: "error", message: "章节缺少阅读器容器" });
        this.finishDisplayReady(seq, false);
        this.displayGate.release(seq);
        return;
      }
      this.viewer = viewer;
      this.curlRevisionAbort?.abort();
      this.curlSourceId = ++nextCurlSourceId;
      this.curlPaintRevision = 0;
      const revAbort = this.curlRevisionAbort = new AbortController();
      const bumpOnResource = (event: Event) => {
        if (!(event.target as Element)?.closest?.("[data-reader-flip-layer], [data-reader-cover-layer]")) {
          this.curlPaintRevision++;
        }
      };
      const bumpRev = () => { this.curlPaintRevision++; };
      const onFontLoaded = () => {
        this.curlPaintRevision++;
        this.pageMotion?.driver.invalidateSnapshot?.();
      };
      doc.addEventListener?.("load", bumpOnResource, { signal: revAbort.signal, capture: true });
      doc.addEventListener?.("error", bumpOnResource, { signal: revAbort.signal, capture: true });
      doc.fonts?.addEventListener?.("loading", bumpRev, { signal: revAbort.signal });
      doc.fonts?.addEventListener?.("loadingdone", onFontLoaded, { signal: revAbort.signal });
      doc.fonts?.addEventListener?.("loadingerror", bumpRev, { signal: revAbort.signal });
      this.mediaPlayback = installChapterMediaPlayback(doc, this.server, {
        text: this.mediaText,
        onMetadata: () => this.scheduleReflow(),
      });
      this.identifyCenteredTitleCandidate();
      this.applyExternalScrollOwnership();
      if (this.pagedSwipe && !this.scrollMode) {
        this.pagedSwipeCleanup?.();
        this.pagedSwipeCleanup = installPagedSwipe(doc, {
          mouseEdges: () => this.overlayMotion === "flip" || this.overlayMotion === "curl",
          onPointerHint: (anchor, current) => {
            if (this.pagedSwipe?.onPointerHint) this.pagedSwipe.onPointerHint(anchor, current);
            else this.setPointerHint(anchor, current);
          },
          onNext: () => this.pagedSwipe?.onNext(),
          onPrev: () => this.pagedSwipe?.onPrev(),
          shouldIgnore: (event) => this.pagedSwipe?.shouldIgnore(event) ?? true,
          onPreview: (dx, velocityPxPerMs) => this.pagedSwipe?.onPreview?.(dx, velocityPxPerMs),
          onCommitPreview: this.pagedSwipe.onCommitPreview
            ? (dx, velocityPxPerMs) => this.pagedSwipe?.onCommitPreview?.(dx, velocityPxPerMs)
            : undefined,
          onGestureStart: () => {
            this.pagedSwipe?.onGestureStart?.();
            this.prepareMotion(true);
            this.beginNativeSnapGesture();
          },
          nativeScroll: (direction) => this.canNativeScroll(direction),
          onGestureEnd: () => this.endNativeSnapGesture(),
          gestureSurface: viewer,
        });
      }
      if (this.onPlainTap) {
        this.plainTapCleanup?.();
        this.plainTapCleanup = installPlainTap(doc, {
          onTap: (tap) => this.onPlainTap?.(tap),
          isBlankImageTap: isImageBlankAtPoint,
          claimsRepeatClick: (point) => this.plainTapRepeatClaim?.(point) ?? false,
          // The host claims taps on its turn bands; prepare the motion window on
          // press, as the old edge overlay did, so the first turn is not cold.
          onPress: (point) => { if (this.plainTapRepeatClaim?.(point)) this.prepareMotion(); },
          shouldIgnore: () => this.shouldIgnorePlainTap?.() ?? false,
        });
      }
      const atEnd = this.pendingStartAtEnd;
      // 从真实 iframe load 重新开始兜底计时。显示门挂在 iframe 而非 viewer，
      // 可保证 blob 文档的第一帧也不会漏出，同时 visibility:hidden 仍可测量。
      this.displayGate.hold(seq);
      this.emit({ status: "measuring" });
      this.themeController?.dispose();
      try {
        this.themeController = createReaderTheme({
          doc,
          theme: this.settings.theme,
          userOwnsColor: this.userOwnsColorForDocument(doc),
        });
      } catch {
        this.themeController = null;
      }
      doc.addEventListener("load", this.imgHandler, true);
      // 拦截书内链接：防止 iframe 自身导航导致内容丢失
      doc.addEventListener("click", this.linkHandler, true);
      // 固定脚注：点击正文空白处关闭（标记点击由 linkHandler 处理）
      doc.addEventListener("click", this.handleDocClick, true);
      // 桌面 hover 弹注（script.js 的鼠标行为）；移动端无 hover，走 click/touch
      doc.addEventListener("mouseover", this.footnoteHoverInHandler, true);
      doc.addEventListener("mouseout", this.footnoteHoverOutHandler, true);
      // 滚轮翻页（内容不可滚动，事件冒泡到文档即可捕获）
      doc.addEventListener("wheel", this.wheelHandler, { passive: false });
      // 键盘翻页：焦点在书页内时，方向键事件不会冒泡到主窗口，需在此监听
      doc.addEventListener("keydown", this.keyHandler);
      // 滚动模式：viewer 自身滚动，一帧一次更新位置；真实 pointerdown 关闭弹注。
      doc.addEventListener("scroll", this.scrollHandler, true);
      doc.addEventListener("scrollend", this.scrollEndHandler, true);
      doc.addEventListener("pointerdown", this.pointerDownHandler, true);
      // 原生菜单只放行文本编辑区域；只有有效正文选区才回调阅读器 UI。
      doc.addEventListener("contextmenu", this.contextMenuHandler);
      doc.addEventListener("selectionchange", this.selectionChangeHandler);
      void Promise.all([this.prepareChapterForDisplay(seq, atEnd), preparePageBackground(doc)])
        .then(([prepared]) => {
          if (!prepared || seq !== this.loadSeq || this.disposed) {
            if (seq === this.loadSeq && this.disposed === false) this.finishDisplayReady(seq, false);
            return;
          }
          // 先解除显示门，再通知 UI 消费加载期输入；这样缓冲翻页不会在
          // 锚点/章末定位之前执行，也不会依赖中途的 ready 状态事件。
          this.displayGate.release(seq);
          this.finishDisplayReady(seq, true);
          this.onDisplayReady?.();
        })
        .catch((error: unknown) => {
          if (seq === this.loadSeq && !this.disposed) {
            this.emit({
              status: "error",
              message: `章节布局失败：${error instanceof Error ? error.message : String(error)}`,
            });
            this.finishDisplayReady(seq, false);
          }
        })
        .finally(() => this.displayGate.release(seq));
    };
    if (this.backgroundIdleGate) {
      void this.waitForBackgroundDomPermission(seq).then((allowed) => {
        if (allowed) runDocumentReady();
      });
      return;
    }
    runDocumentReady();
  };

  /**
   * Apply the configured T-1 projection to the live document before the first
   * measurement. The session keeps original snapshots so a later preference
   * change can regenerate from source instead of converting already-displayed
   * text.
   */
  private async prepareTextProjection(seq: number): Promise<boolean> {
    const doc = this.contentDoc;
    const viewer = this.viewer;
    if (!doc || !viewer) return false;
    const generation = this.textProjectionGeneration;
    const isCurrent = (): boolean =>
      !this.disposed &&
      seq === this.loadSeq &&
      generation === this.textProjectionGeneration &&
      doc === this.contentDoc &&
      viewer === this.viewer;
    if (this.verticalPageGaps) this.cancelPendingAnchorSample?.();
    this.verticalPageGaps?.dispose();
    this.verticalPageGaps = null;
    const previous = this.textProjectionSession;
    if (isIdentityTextProjection(this.textProjectionPreferences)) {
      if (previous) {
        const nodes = collectVisibleTextNodes(doc, viewer).filter((node) => !isProjectionExcludedTextNode(node));
        previous.restore(nodes);
      }
      this.textProjectionSession = null;
      this.activeCompiledTextProjection = null;
      this.precomputedTextProjection = null;
      this.textIndex = null;
      return true;
    }
    const version = textProjectionVersion(this.textProjectionPreferences);
    const yieldToHost = async (): Promise<void> => {
      await new Promise<void>((resolve) => setTimeout(resolve, 0));
      if (this.backgroundIdleGate) {
        await this.waitForBackgroundDomPermission(seq);
      }
    };
    const nodes = collectVisibleTextNodes(doc, viewer).filter((node) => !isProjectionExcludedTextNode(node));
    const pipeline = getChapterPipelineClient();
    const canUsePrecomputed =
      this.precomputedTextProjection?.version === version ||
      (!this.compiledTextProjection && pipeline.hasWorker);

    if (canUsePrecomputed) {
      let precomputed = this.precomputedTextProjection?.version === version
        ? this.precomputedTextProjection
        : null;
      if (!precomputed) {
        const originals = [...new Set(nodes.map((node) => previous?.projectionForNode(node)?.original ?? node.data))];
        precomputed = await pipeline.projectTexts(this.textProjectionPreferences, originals);
        if (!isCurrent()) return false;
      }
      if (previous) previous.restore(nodes);
      const session = new TextProjectionSession();
      const extra = await session.applyPrecomputed(
        nodes,
        precomputed,
        async (missing) => {
          const computed = await pipeline.projectTexts(this.textProjectionPreferences, missing);
          return computed.entries;
        },
        { isCurrent, yieldToHost },
      );
      if (!isCurrent()) return false;
      this.precomputedTextProjection = extra
        ? mergePrecomputedEntries(precomputed, extra, version)
        : precomputed;
      this.textProjectionSession = session;
      this.activeCompiledTextProjection =
        this.compiledTextProjection?.version === version ? this.compiledTextProjection : null;
      this.textIndex = null;
      return true;
    }

    const compiled = this.compiledTextProjection?.version === version
      ? this.compiledTextProjection
      : await compileTextProjection(this.textProjectionPreferences);
    if (!isCurrent()) return false;
    if (previous) previous.restore(nodes);
    const session = new TextProjectionSession();
    await session.apply(nodes, compiled, {
      isCurrent,
      yieldToHost,
    });
    if (!isCurrent()) return false;
    this.textProjectionSession = session;
    this.activeCompiledTextProjection = compiled;
    this.textIndex = null;
    return true;
  }

  /** Build the anchor index from source text, using the live projection map when present. */
  private buildTextIndex(doc: Document, viewer: HTMLElement): VisibleTextIndex {
    return buildVisibleTextIndex(doc, viewer, this.textProjectionSession);
  }

  /**
   * 首次章节 ready 边界：后续预渲染可以复用同一顺序，但本轮仍只准备主 iframe。
   * 返回前已经完成自愈重试与最终入口定位，调用方随后才可揭示内容。
   */
  private async prepareChapterForDisplay(seq: number, atEnd: boolean): Promise<boolean> {
    if (!(await this.prepareTextProjection(seq))) return false;
    if (this.backgroundIdleGate) {
      if (!(await this.waitForBackgroundDomPermission(seq))) return false;
      this.displayGate.hold(seq);
    }
    if (!(await this.measure(seq))) return false;
    if (seq !== this.loadSeq || this.disposed) return false;
    if (!this.scrollMode && !this.verticalMode) {
      this.rebuildTextIndexForCurrentDoc();
    }
    // Images can change geometry while the background stage is suspended,
    // even if promotion to the foreground is what releases the wait.
    const contentFitFresh = !this.backgroundIdleGate;
    if (!contentFitFresh) {
      if (!(await this.waitForBackgroundDomPermission(seq))) return false;
      this.displayGate.hold(seq);
    }
    const ready = await this.recompute(true, seq, { contentFitFresh });
    if (!ready || seq !== this.loadSeq || this.disposed) return false;

    // Exact search/note targets must be resolved before the display gate is
    // released.  A failed exact match may remain at its reference anchor, but
    // it is never reported as a located highlight.
    const preciseStatus = this.applyPendingPreciseNavigation();
    // 目录跳转：最终页数稳定后定位到锚点所在页。
    const fragment = this.pendingAnchor;
    this.pendingAnchor = undefined;
    if (preciseStatus === null && fragment) this.jumpToAnchor(fragment);
    if (atEnd && !this.scrollMode && preciseStatus === null && !fragment) {
      this.pendingStartAtEnd = false;
      this.setPage(Math.max(0, this.metrics.pageCount - 1));
    }
    if (!this.pageMotion?.driver.active) this.syncExpectedPagedScroll();
    if (!this.livePreview) this.prepareMotion();
    if (atEnd && !this.scrollMode) this.flushReadingAnchor();
    return true;
  }

  /** 最终显示门已解除且入口定位完成。 */
  get isDisplayReady(): boolean {
    return this.displayReadySeq === this.loadSeq && this.displayReadyResult;
  }

  /** 等待当前（或指定代次）章节完成最终 display-ready。 */
  waitForDisplayReady(expectedLoadSeq: number = this.loadSeq): Promise<boolean> {
    if (expectedLoadSeq !== this.loadSeq) return Promise.resolve(false);
    if (this.displayReadySeq === expectedLoadSeq) return Promise.resolve(this.displayReadyResult);
    return this.displayReadyPromise;
  }

  /** 加载并等待最终 display-ready；预加载器不得只等待 iframe load。 */
  async loadAndWaitForDisplay(path: string, opts: LoadOptions = {}): Promise<boolean> {
    const loading = this.load(path, opts);
    const expectedLoadSeq = this.loadSeq;
    await loading;
    return this.waitForDisplayReady(expectedLoadSeq);
  }

  private finishDisplayReady(seq: number, ready: boolean): void {
    if (seq !== this.loadSeq || this.displayReadySeq === seq) return;
    this.displayReadySeq = seq;
    this.displayReadyResult = ready;
    const resolve = this.resolveDisplayReady;
    this.resolveDisplayReady = null;
    resolve?.(ready);
  }


  private async measure(
    expectedLoadSeq: number = this.loadSeq,
    options?: { preserveTextIndex?: boolean },
  ): Promise<boolean> {
    const doc = this.contentDoc;
    const viewer = this.viewer;
    const expectedReflowSeq = this.reflowSeq;
    if (
      !doc ||
      !viewer ||
      !isChapterMeasurementCurrent({
        disposed: this.disposed,
        loadSeq: this.loadSeq,
        expectedLoadSeq,
        contentDoc: this.contentDoc,
        expectedDoc: doc,
        viewer: this.viewer,
        expectedViewer: viewer,
      })
    ) {
      return false;
    }
    // Measurements must never read the expanded motion-window column geometry.
    this.disposePageMotion();
    this.textInsets = undefined;
    const hadVerticalPageGaps = Boolean(this.verticalPageGaps);
    if (this.verticalPageGaps) this.cancelPendingAnchorSample?.();
    this.verticalPageGaps?.dispose();
    this.verticalPageGaps = null;
    if (options?.preserveTextIndex !== true || hadVerticalPageGaps) {
      this.textIndex = null;
    }
    const win = doc.defaultView;
    const measuredWidth = this.iframe.clientWidth;
    const measuredHeight = this.iframe.clientHeight;
    this.leadingColumnGap.dispose();
    this.leadingColumnApplied = false;
    this.leadingColumnSupported = false;
    // A resize invalidates parity from the old geometry. Only a new entry/load
    // can acquire a fresh plan; never move the current chapter as counts arrive.
    if (this.fillViewport && (this.fillViewport.width !== measuredWidth || this.fillViewport.height !== measuredHeight)) {
      this.chapterFill = null;
    }
    if (this.chapterFill) this.fillViewport = { width: measuredWidth, height: measuredHeight };
    // Backdrop compensation is applied last, so it is undone first: a stale
    // avoid-column box must not take part in the new layout (ER-0126).
    this.backdropCompatibilitySession.restore();
    this.restoreVerticalShell?.();
    this.restoreVerticalShell = null;
    this.restoreVerticalMediaBounds?.();
    this.restoreVerticalMediaBounds = null;
    // 舒适双页的根内联样式先精确恢复，再恢复其余二阶段补偿。
    this.restoreSpreadReadingAreaStyles();
    // 第二遍 margin / fit-content 处理写回的 inline 值要先恢复，
    // 避免字号/窗口变化后按旧值布局
    this.restoreInlineBoxFixes();
    this.restoreFloatLayoutFixes();
    this.restoreBookMargins();
    this.restoreContainedBlockFixes();
    this.restoreContainedMediaFixes();
    this.restoreContainedTableFixes();
    this.restoreFitContentFix();
    this.floatWidthSession.restore();
    this.trailingFloatSession.restore();
    this.percentageSpacingSession.restore();
    this.verticalMode = basicVerticalMode(win?.getComputedStyle(viewer).writingMode ?? "", this.fixedLayout, this.scrollMode);
    if (this.verticalMode) this.textIndex = null;
    this.configurePageProgression(viewer, measuredWidth, measuredHeight);
    if (this.verticalMode) this.restoreVerticalShell = applyBasicVerticalShell(viewer, this.verticalMode);
    this.percentageSpacingSession.applyRoot(
      doc,
      viewer,
      TEXT_MEASURE.maxEm * this.settings.fontSizePx,
      !this.verticalMode,
    );
    const parent = viewer.parentElement;
    const parentCs = parent && doc.defaultView ? doc.defaultView.getComputedStyle(parent) : null;
    const dpr =
      win?.devicePixelRatio && Number.isFinite(win.devicePixelRatio) && win.devicePixelRatio > 0
        ? win.devicePixelRatio
        : 1;
    const readPreciseClientWidth = (el: HTMLElement | null | undefined, cs: CSSStyleDeclaration | null): number => {
      if (!el) return 0;
      const cw = el.clientWidth || 0;
      if (cw <= 0) return 0;
      if (typeof el.getBoundingClientRect === "function") {
        const rectW = el.getBoundingClientRect().width;
        if (Number.isFinite(rectW) && rectW > 0) {
          const borderW = cs
            ? (parseFloat(cs.borderLeftWidth) || 0) + (parseFloat(cs.borderRightWidth) || 0)
            : 0;
          const precise = Math.max(0, rectW - borderW);
          if (Math.abs(precise - cw) <= 1) return precise;
        }
      }
      return cw;
    };
    const baseW =
      readPreciseClientWidth(parent, parentCs) ||
      readPreciseClientWidth(this.iframe, null) ||
      readPreciseClientWidth(viewer, null);
    // 书可能声明 body padding（如 LK 的 0 5px），分页宽度要用内容区宽度，
    // 否则 viewer 会溢出 body 右侧，出现横向滚动条。
    const pageW = Math.max(
      0,
      baseW -
        (parseFloat(parentCs?.paddingLeft ?? "") || 0) -
        (parseFloat(parentCs?.paddingRight ?? "") || 0)
    );
    const baseH = parent?.clientHeight || this.iframe.clientHeight || viewer.clientHeight;
    const pageH = Math.max(
      0,
      baseH -
        (parseFloat(parentCs?.paddingTop ?? "") || 0) -
        (parseFloat(parentCs?.paddingBottom ?? "") || 0)
    );
    const em = this.settings.fontSizePx;
    // [页面选项] 四边距只在这里扣一次：left/right 缩小可用宽度，而不是额外
    // 给 viewer 再叠加一层水平留白；top/bottom 有显式值时取代旧 em 默认。
    const margins = this.settings.pageMarginsPx ?? {};
    const gap = this.settings.gapPx;
    const h = pageH;
    const scrollMode = this.scrollMode;
    // 纯图片页（封面/插图，无文字）：不加上下留白，整页显示
    const hasText = (viewer.textContent ?? "").trim().length > 0;
    const hasImg = viewer.querySelector("img") !== null;
    const imagePageSequence = viewer.hasAttribute("data-reader-image-pages");
    const pureImagePage = !this.fixedLayout && ((!hasText && hasImg) || imagePageSequence);
    const viewerClasses = viewer.classList;
    const fullpageVisual =
      viewerClasses?.contains?.("fullpage-image") === true ||
      viewerClasses?.contains?.("pure-image-page") === true || imagePageSequence;
    const onlyChildClass =
      viewer.children.length === 1
        ? (viewer.firstElementChild as HTMLElement | null)?.className ?? ""
        : "";
    const fullpageChild =
      typeof onlyChildClass === "string" &&
      /(?:^|\s)(?:illus|kuchie|cover|duokan-image-fullscreen)(?:\s|$)/u.test(onlyChildClass);
    // 旧单页/滚动语义保留：滚动左右默认 16px；分页左右无显式值时，
    // 窄屏（手机竖屏）用 autoPageMarginsPx 的紧凑口径，避免正文贴边。
    const compactAuto = !scrollMode && !this.fixedLayout && pageW > 0 && pageW < COMPACT_PAGE_WIDTH_PX;
    const baseAutoMargins = autoPageMarginsPx(em, compactAuto);
    const autoMargins = this.verticalMode ? basicVerticalAutoMargins(em, baseAutoMargins) : baseAutoMargins;
    // 宽屏横排单页（含双页预算不足的回退）：版心已居中留白时仍为 0；大字号/平板横屏让版心
    // 占满页宽时补到窄屏留白。纯图、整页插图保持整页贴边；手动边距、固定版式不经过这里。
    const wideAutoSide = !compactAuto && !this.verticalMode && pageW > 0 &&
      !pureImagePage && !fullpageVisual && !fullpageChild
      ? wideAutoSideMarginPx(em, pageW) : null;
    const verticalSingleSides = this.verticalMode && pageW > 0 &&
      !pureImagePage && !fullpageVisual && !fullpageChild &&
      margins.left === undefined && margins.right === undefined
      ? basicVerticalSingleSideMargins(em, pageW, autoMargins.left, autoMargins.right)
      : null;
    const autoLeft = wideAutoSide ?? verticalSingleSides?.left ?? autoMargins.left;
    const autoRight = wideAutoSide ?? verticalSingleSides?.right ?? autoMargins.right;
    const marginLeft = Math.max(0, margins.left ?? (scrollMode ? 16 : this.fixedLayout ? 0 : autoLeft));
    const marginRight = Math.max(0, margins.right ?? (scrollMode ? 16 : this.fixedLayout ? 0 : autoRight));
    const legacyW = scrollMode ? pageW : Math.max(0, pageW - marginLeft - marginRight);
    // 极窄/矮窗口只缩小有效留白以留出正文，不修改保存值。
    const requestedTop = margins.top !== undefined
      ? Math.max(0, margins.top)
      : this.fixedLayout ? 0 : scrollMode ? 12 : compactAuto ? autoMargins.top : TEXT_MEASURE.vTopEm * em;
    const requestedBottom = margins.bottom !== undefined
      ? Math.max(0, margins.bottom)
      : this.fixedLayout ? 0 : scrollMode ? 12 : this.verticalMode || compactAuto ? autoMargins.bottom : TEXT_MEASURE.vBottomEm * em;
    const verticalBudget = Math.max(0, pageH - 2 * em);
    const verticalScale = requestedTop + requestedBottom > verticalBudget && requestedTop + requestedBottom > 0
      ? verticalBudget / (requestedTop + requestedBottom)
      : 1;
    const padTop = pureImagePage ? 0 : Math.round(requestedTop * verticalScale);
    const minimumPadBottom = pureImagePage ? 0 : Math.round(requestedBottom * verticalScale);
    // An explicit character spacing preference has a different advance; keep
    // it rather than pretending those lines still use the unspaced em grid.
    const padBottom = this.verticalMode && !pureImagePage && !this.settings.letterSpacingPx && !this.settings.wordSpacingPx
      ? basicVerticalGridBottom(h, padTop, minimumPadBottom, em) : minimumPadBottom;
    // 竖排分页同样支持单页与横屏双页跨页（見開き）：永不交给 CSS multicol，
    // 由 VerticalPageGaps 按 SpreadGeometry 的每叶宽度与中缝步长插入页缝。
    const requestedColumns = this.fixedLayout || scrollMode ? 1 : this.settings.columnsPerView === 2 ? 2 : 1;

    // 舒适双页用于普通横排与竖排可重排正文；纯图/整页插图走原有单页路径，
    // 窄窗或大字号导致预算不足时由 resolveSpreadReadingArea 回退单页。
    const comfortSpreadRequested =
      requestedColumns === 2 && hasText && !pureImagePage && !fullpageVisual && !fullpageChild;
    let comfortEligible = false;
    if (comfortSpreadRequested) {
      if (this.verticalMode) {
        comfortEligible = true;
      } else {
        try {
          const viewerCs = win?.getComputedStyle(viewer);
          comfortEligible =
            viewerCs?.writingMode.trim().toLowerCase() === "horizontal-tb";
        } catch {
          comfortEligible = false;
        }
      }
    }
    let comfortArea: SpreadReadingArea | null = null;
    if (comfortEligible) {
      const viewerInsets = this.readViewerHorizontalInsets(viewer, win);
      comfortArea = resolveSpreadReadingArea({
        availableWidth: pageW,
        fontSizePx: em,
        viewerInsetLeft: viewerInsets.left,
        viewerInsetRight: viewerInsets.right,
        leftPx: margins.left,
        rightPx: margins.right,
        // auto 时忽略 gapPx；manual（含显式 0）才把数值交给核心。
        gapPx: this.settings.spreadGapMode === "manual" ? gap : undefined,
      });
    }

    // 统一列/屏换算的唯一来源：列宽、列步长、翻屏步长都来自本轮 geometry。
    let w = legacyW;
    let geometry: SpreadGeometry;
    // 双页同理：每页按 [左边距 | 正文 | 右边距] 排，中缝 = 左右边距之和（像实体书
    // 摊开），viewer 撑满整屏，一屏跨页的步长恰好等于整屏宽，翻页时整个跨页连同
    // 两侧空白一起滑动。正文仍受舒适栏宽上限约束，屏幕更宽时多出的空间按比例
    // 分给每页两侧（中缝随之变宽），不拉长行。手动中缝保持原有居中阅读区。
    // 书自带的 body 左右 padding（如 0.5em）同样折进每页（单页与双页共用）。
    const authorInsetLeft = parent ? parseFloat(parentCs?.paddingLeft ?? "") || 0 : 0;
    const authorInsetRight = parent ? parseFloat(parentCs?.paddingRight ?? "") || 0 : 0;
    let spreadInsets: { left: number; right: number } | null = null;
    if (comfortArea && this.settings.spreadGapMode !== "manual") {
      const viewerInsets = this.readViewerHorizontalInsets(viewer, win);
      const fold = viewerInsets.left + viewerInsets.right === 0
        ? foldSpreadIntoPages(comfortArea, {
          fullWidth: pageW + authorInsetLeft + authorInsetRight,
          fontSizePx: em,
          authorInsetLeft,
          authorInsetRight,
        })
        : null;
      if (fold) {
        comfortArea = { ...comfortArea, geometry: fold.geometry, viewerBorderBoxWidth: fold.viewerBorderBoxWidth };
        spreadInsets = { left: fold.paddingLeftPx, right: fold.paddingRightPx };
        if (parent && authorInsetLeft + authorInsetRight > 0) this.foldParentHorizontalPadding(parent);
      } else {
        // Auto spreads require the final per-page margins to fit as well.
        // Keeping the earlier centred pair here gives motion a shorter step
        // than the frame and exposes neighbouring columns at some font sizes.
        comfortArea = null;
      }
    }
    if (comfortArea) {
      geometry = comfortArea.geometry;
      w = comfortArea.viewerBorderBoxWidth;
      this.spreadArea = comfortArea;
    } else {
      // If the comfort budget failed, keep the single-page fallback.
      geometry = resolveLegacyPagedGeometry(legacyW, this.effectiveLegacyGapPx(), comfortEligible ? 1 : requestedColumns);
      this.spreadArea = null;
    }
    // 单页分页的左右边距属于“每一页”：viewer 撑满整屏，边距写成 viewer 的
    // 左右 padding，列间距 = 左边距 + 右边距，翻屏步长恰好等于整屏宽。
    // 若把边距留在 viewer 外（居中缩窄），翻页只在中间窗口里滑动，两侧是不动的长条。
    // 书自带的 body 左右 padding（如 0.5em）同理折进每页：body 横向 padding 清零、
    // 同宽加到 viewer padding，正文位置不变，滑动时两侧不再留不动的窄条。
    const insetLeft = marginLeft + authorInsetLeft;
    const insetRight = marginRight + authorInsetRight;
    const pageInsets = !scrollMode && !this.fixedLayout && !comfortArea && geometry.columns === 1 &&
      insetLeft + insetRight > 0 && legacyW > 0;
    let appliedInsetLeft = insetLeft;
    let appliedInsetRight = insetRight;
    if (pageInsets) {
      const viewerBorders = this.readViewerHorizontalBorders(viewer, win);
      const borderTotal = viewerBorders.left + viewerBorders.right;
      const fractionalDpr = dpr > 1 && Math.abs(dpr - Math.round(dpr)) > 1e-4;
      const snapPx = (value: number): number =>
        fractionalDpr ? Math.round(value * dpr) / dpr : value;
      const targetW = snapPx(pageW + authorInsetLeft + authorInsetRight);
      appliedInsetLeft = snapPx(insetLeft);
      appliedInsetRight = snapPx(insetRight);
      const snappedGap = appliedInsetLeft + appliedInsetRight;
      const contentW = Math.max(0, targetW - borderTotal - snappedGap);
      geometry = createSpreadGeometry(contentW, snappedGap, 1, MIN_COLUMN_WIDTH_PX);
      w = targetW;
      if (parent && authorInsetLeft + authorInsetRight > 0) this.foldParentHorizontalPadding(parent);
    }
    this.spreadGeometry = geometry;
    this.effectiveColumns = geometry.columns;
    this.step = geometry.columnStep;
    this.pageWidth = geometry.columnWidth;
    this.bookmarkSpreadCache?.clear();
    // 分页模式先快照 reader-owned 根属性；scroll 由自己的 restore 管理。
    if (!scrollMode) this.snapshotSpreadReadingAreaStyles(viewer);
    viewer.style.position = "relative";
    viewer.style.width = `${w}px`;
    if (comfortArea && spreadInsets) {
      viewer.style.boxSizing = "border-box";
      viewer.style.marginLeft = "0px";
      viewer.style.marginRight = "0px";
      viewer.style.paddingLeft = `${spreadInsets.left}px`;
      viewer.style.paddingRight = `${spreadInsets.right}px`;
    } else if (comfortArea) {
      viewer.style.boxSizing = "border-box";
      viewer.style.marginLeft = `${comfortArea.marginLeftPx}px`;
      viewer.style.marginRight = `${comfortArea.marginRightPx}px`;
    }
    if (pageInsets) {
      viewer.style.boxSizing = "border-box";
      viewer.style.paddingLeft = `${appliedInsetLeft}px`;
      viewer.style.paddingRight = `${appliedInsetRight}px`;
    }
    if (this.verticalMode) {
      if (!comfortArea || spreadInsets) {
        viewer.style.marginLeft = "0px";
        viewer.style.marginRight = "0px";
      }
      this.restoreVerticalMediaBounds = applyBasicVerticalMediaBounds(
        viewer,
        geometry.columnWidth,
        Math.max(em, h - padTop - padBottom),
      );
    }
    viewer.style.paddingTop = `${padTop}px`;
    viewer.style.paddingBottom = `${padBottom}px`;
    if (scrollMode || this.verticalMode) {
      viewer.style.columnCount = "auto";
      viewer.style.columnWidth = "auto";
      viewer.style.columnGap = "0px";
      viewer.style.columnFill = "auto";
    } else {
      viewer.style.columnCount = String(geometry.columns);
      // WebKitGTK treats count:1 + width:auto as an unfragmented block.
      // Use the measured leaf width so long single-page chapters form columns.
      viewer.style.columnWidth = geometry.columns === 1 ? `${geometry.columnWidth}px` : "auto";
      viewer.style.columnGap = `${geometry.gap}px`;
      viewer.style.columnFill = "auto";
    }
    // 明确写入内容高；不设 100%（父级高在 body padding>0 时会比内容区大）。
    if (h > 0) {
      viewer.style.height = `${h}px`;
    } else {
      viewer.style.height = "100%";
    }
    // 连续滚动的 iframe 含上下缓冲：整页图按可见高度填满（sanitize 的
    // fullpage-image 规则读取该变量，未设置时仍为 100%）。
    const bleed = scrollMode ? this.continuousBleedPx : 0;
    if (bleed > 0 && h > 0) {
      viewer.style.setProperty?.("--reader-fill-height", `${Math.max(0, h - padTop - padBottom - 2 * bleed)}px`);
    } else {
      viewer.style.removeProperty?.("--reader-fill-height");
    }
    // 多图组（Issue #15）每张图占一栏：图高要等于栏内容高，才能整页 contain
    // 且不被拆栏。分页栏高就是 viewer 的 border-box 高扣掉上下 padding；
    // 滚动模式不注入该规则，也不写这个变量。
    if (!scrollMode && h > 0) {
      viewer.style.setProperty?.("--reader-page-height", `${Math.max(0, h - padTop - padBottom)}px`);
    } else {
      viewer.style.removeProperty?.("--reader-page-height");
    }
    // Install overflow alongside column CSS. A new viewer has no page offset
    // to preserve, so its first layout can wait for the scrollWidth read.
    this.applyCompositedPagedScroll(this.isDisplayReady);
    // 同步回流一次，确保 scrollWidth 反映新布局
    void viewer.scrollWidth;
    const waitController = new AbortController();
    this.measureControllers.add(waitController);
    if (this.displayReadySeq === expectedLoadSeq) {
      this.reflowMeasureController = waitController;
    }
    try {
      // fonts.ready 极端情况下可能挂起（字体请求异常），5s 超时兜底；若字体已同步就绪则跳过等待。
      const fontsAlreadyLoaded = doc.fonts?.status === "loaded";
      const fonts = fontsAlreadyLoaded
        ? "ready"
        : await waitForFontsReady(doc.fonts?.ready ?? Promise.resolve(), {
            signal: waitController.signal,
            timeoutMs: 5000,
          });
      if (fonts === "aborted") return false;
      if (
        expectedReflowSeq !== this.reflowSeq ||
        !isChapterMeasurementCurrent({
          disposed: this.disposed,
          loadSeq: this.loadSeq,
          expectedLoadSeq,
          contentDoc: this.contentDoc,
          expectedDoc: doc,
          viewer: this.viewer,
          expectedViewer: viewer,
        })
      ) {
        return false;
      }
      // 目标文档、字体与同步回流布局已就绪时跳过多余的 2 帧空等，避免冷跨章/重排额外滞后 16–33ms。
      const layoutAlreadySettled =
        fontsAlreadyLoaded &&
        doc.readyState === "complete" &&
        (this.scrollMode
          ? viewer.scrollHeight > 0
          : viewer.scrollWidth > 0 &&
            viewer.clientWidth > 0 &&
            (viewer.scrollHeight <= viewer.clientHeight + 1 || viewer.scrollWidth > viewer.clientWidth + 1));
      if (!layoutAlreadySettled) {
        // 布局稳定后再读一次（rAF 同样加超时兜底）
        const frames = await waitForDoubleRaf({
          signal: waitController.signal,
          timeoutMs: 2000,
          requestAnimationFrame: doc.defaultView?.requestAnimationFrame?.bind(doc.defaultView),
          cancelAnimationFrame: doc.defaultView?.cancelAnimationFrame?.bind(doc.defaultView),
        });
        if (frames === "aborted") return false;
        if (
          expectedReflowSeq !== this.reflowSeq ||
          !isChapterMeasurementCurrent({
            disposed: this.disposed,
            loadSeq: this.loadSeq,
            expectedLoadSeq,
            contentDoc: this.contentDoc,
            expectedDoc: doc,
            viewer: this.viewer,
            expectedViewer: viewer,
          })
        ) {
          return false;
        }
      }
      // [L5-C18] fit-content 会改变最终 border-box 宽度，必须先稳定宽度再计算
      // 页面级 margin；反过来会把多栏中的异常旧宽度固化成错误横向位置。
      if (this.verticalMode) {
        // Physical-width and float compensation below assumes horizontal
        // multicol. Applying it to vertical paragraphs can force max-width:0.
        this.measuredViewport = { width: measuredWidth, height: measuredHeight };
        return true;
      }
      if (this.scrollMode) {
        // 滚动模式：分页专用的分片/尾部占位/backdrop 避免补偿都不执行。
        // viewer 是唯一纵向滚动容器，html/body 仍不承担正文滚动。
        const viewportHeight = Math.max(
          0,
          (parent?.clientHeight || this.iframe.clientHeight || viewer.clientHeight) -
            (parseFloat(parentCs?.paddingTop ?? "") || 0) -
            (parseFloat(parentCs?.paddingBottom ?? "") || 0)
        );
        this.applyScrollViewerStyles(viewportHeight, marginLeft, marginRight);
        this.applyOrUpdateCenteredTitleLayout(
          Math.max(0, viewer.clientHeight - padTop - padBottom)
        );
        this.percentageSpacingSession.applyBody(
          doc,
          viewer,
          Math.max(
            0,
            viewer.clientWidth -
              (parseFloat(win?.getComputedStyle(viewer).paddingLeft ?? "") || 0) -
              (parseFloat(win?.getComputedStyle(viewer).paddingRight ?? "") || 0),
          ),
          TEXT_MEASURE.maxEm * this.settings.fontSizePx,
        );
        this.applyFitContentFix();
        this.applyBookMargins();
        this.applyContainedContentFit();
        void viewer.scrollHeight;
        this.pageWidth = Math.max(0, viewer.clientWidth);
        this.step = 0;
        this.measuredViewport = { width: measuredWidth, height: measuredHeight };
        return (
          expectedReflowSeq === this.reflowSeq &&
          isChapterMeasurementCurrent({
            disposed: this.disposed,
            loadSeq: this.loadSeq,
            expectedLoadSeq,
            contentDoc: this.contentDoc,
            expectedDoc: doc,
            viewer: this.viewer,
            expectedViewer: viewer,
          })
        );
      }
      // [L5-C18] fit-content 会改变最终 border-box 宽度，必须先稳定宽度再计算
      // 页面级 margin；反过来会把多栏中的异常旧宽度固化成错误横向位置。
      const titleViewerStyle = win?.getComputedStyle?.(viewer);
      const titleContentHeight = titleViewerStyle
        ? Math.max(
            0,
            viewer.clientHeight -
              (parseFloat(titleViewerStyle.paddingTop) || 0) -
              (parseFloat(titleViewerStyle.paddingBottom) || 0)
          )
        : Math.max(0, h - padTop - padBottom);
      this.applyOrUpdateCenteredTitleLayout(titleContentHeight);
      this.percentageSpacingSession.applyBody(doc, viewer, this.effectiveColumnWidth, TEXT_MEASURE.maxEm * this.settings.fontSizePx);
      this.applyFitContentFix();
      this.applyBookMargins();
      this.floatWidthSession.apply(doc, viewer);
      this.trailingFloatSession.apply(doc, viewer, {
        step: this.step,
        pageWidth: this.pageWidth,
        flowProgression: this.flowProgression,
      });
      this.applyInlineBoxOverflowFix();
      this.applyContainedContentFit();
      if (!this.fixedLayout) {
        this.backdropCompatibilitySession.apply(doc, viewer, {
          // 双栏时传单列宽与列步长，不能传整屏宽。
          pageWidth: this.geometry?.columnWidth ?? this.pageWidth,
          step: this.geometry?.columnStep ?? this.step,
        });
      }
      if (this.chapterFill && !this.fixedLayout && geometry.columns === 2) {
        this.leadingColumnSupported = canInsertLeadingColumn(viewer);
        if (this.chapterFill.leadingBlankColumns === 1 && this.leadingColumnSupported) {
          this.leadingColumnApplied = this.leadingColumnGap.apply(viewer);
        }
      }
      // 只在整轮测量与二阶段补偿完成后提交尺寸；若测量期间窗口又变化，
      // ResizeObserver 仍会发现新尺寸并发起下一轮。
      this.measuredViewport = { width: measuredWidth, height: measuredHeight };
      // Publish normal geometry once per layout; the retained animation window
      // can later replace margin-left with a negative offset for several screens.
      if (!scrollMode && win) {
        const style = win.getComputedStyle(viewer);
        const px = (value: string): number => parseFloat(value) || 0;
        this.textInsets = {
          left: px(style.marginLeft) + px(style.paddingLeft),
          right: px(style.marginRight) + px(style.paddingRight),
          top: px(style.paddingTop),
          bottom: px(style.paddingBottom),
        };
      }
      return (
        expectedReflowSeq === this.reflowSeq &&
        isChapterMeasurementCurrent({
          disposed: this.disposed,
          loadSeq: this.loadSeq,
          expectedLoadSeq,
          contentDoc: this.contentDoc,
          expectedDoc: doc,
          viewer: this.viewer,
          expectedViewer: viewer,
        })
      );
    } finally {
      if (this.reflowMeasureController === waitController) {
        this.reflowMeasureController = null;
      }
      this.measureControllers.delete(waitController);
      waitController.abort();
    }
  }

  /** measure/cleanup 入口先恢复上一轮舒适双页的根内联样式。 */
  private restoreSpreadReadingAreaStyles(): void {
    const restore = this.spreadAreaStyleRestore;
    this.spreadAreaStyleRestore = null;
    restore?.();
    const restoreParent = this.parentPaddingRestore;
    this.parentPaddingRestore = null;
    restoreParent?.();
  }

  /** 单页分页把 viewer 父级（body）的左右 padding 折进页边距；下次测量前精确恢复。 */
  private foldParentHorizontalPadding(parent: HTMLElement): void {
    if (this.parentPaddingRestore) return;
    const style = parent.style as CSSStyleDeclaration | undefined;
    if (!style || typeof style.getPropertyValue !== "function") return;
    const snapshot = (["padding-left", "padding-right"] as const).map((property) => ({
      property,
      value: style.getPropertyValue(property),
      priority: style.getPropertyPriority(property),
    }));
    style.setProperty("padding-left", "0px", "important");
    style.setProperty("padding-right", "0px", "important");
    this.parentPaddingRestore = () => {
      for (const item of snapshot) {
        if (item.value) style.setProperty(item.property, item.value, item.priority);
        else style.removeProperty(item.property);
      }
    };
  }

  /** 只快照 reader-owned 根属性；不覆盖作者/用户对 viewer 的其他内联样式。 */
  private snapshotSpreadReadingAreaStyles(viewer: HTMLElement): void {
    if (this.spreadAreaStyleRestore) return;
    const style = viewer.style as CSSStyleDeclaration | undefined;
    if (!style || typeof style.getPropertyValue !== "function") return;
    const snapshot = SPREAD_AREA_ROOT_STYLE_PROPERTIES.map((property) => ({
      property,
      value: style.getPropertyValue(property),
      priority: style.getPropertyPriority(property),
    }));
    this.spreadAreaStyleRestore = () => {
      for (const item of snapshot) {
        if (item.value) style.setProperty(item.property, item.value, item.priority);
        else style.removeProperty(item.property);
      }
    };
  }

  /** viewer 自身 border+padding；作者 root padding 已在 pageW 前扣除，不能重复。 */
  private readViewerHorizontalInsets(
    viewer: HTMLElement,
    win: Window | null,
  ): { left: number; right: number } {
    try {
      const cs = win?.getComputedStyle(viewer);
      if (!cs) return { left: 0, right: 0 };
      const left =
        (parseFloat(cs.borderLeftWidth) || 0) + (parseFloat(cs.paddingLeft) || 0);
      const right =
        (parseFloat(cs.borderRightWidth) || 0) + (parseFloat(cs.paddingRight) || 0);
      return { left, right };
    } catch {
      return { left: 0, right: 0 };
    }
  }

  /** viewer 自身水平 border；单页 pageInsets 覆写 viewer padding，但必须保留并扣除 border。 */
  private readViewerHorizontalBorders(
    viewer: HTMLElement,
    win: Window | null,
  ): { left: number; right: number } {
    try {
      const cs = win?.getComputedStyle(viewer);
      if (!cs) return { left: 0, right: 0 };
      return {
        left: parseFloat(cs.borderLeftWidth) || 0,
        right: parseFloat(cs.borderRightWidth) || 0,
      };
    } catch {
      return { left: 0, right: 0 };
    }
  }

  /**
   * 只识别“作者 body 为竖向 Flex 双向 center + 唯一标题”的短卷首页。
   * 读的是当时书籍 CSS 已生效的 computed 值；作者结构在 sanitize 后位于
   * viewer 内，但 body 自身类名和作者样式仍保留。
   */
  private identifyCenteredTitleCandidate(): void {
    if (this.centeredTitleCandidate) return;
    const doc = this.contentDoc;
    const viewer = this.viewer;
    const win = doc?.defaultView;
    if (!doc || !viewer || !win || typeof win.getComputedStyle !== "function") return;

    const elements: HTMLElement[] = [];
    for (const node of Array.from(viewer.childNodes)) {
      if (node.nodeType === 3) {
        if ((node.textContent ?? "").trim() !== "") return;
        continue;
      }
      if (node.nodeType === 1) elements.push(node as HTMLElement);
    }
    if (elements.length !== 1) return;
    const heading = elements[0];
    if (!/^h[1-6]$/iu.test(heading.localName)) return;
    if (typeof heading.getBoundingClientRect !== "function") return;

    let bodyStyle: CSSStyleDeclaration;
    try {
      bodyStyle = win.getComputedStyle(doc.body);
    } catch {
      return;
    }
    const writingMode = bodyStyle.writingMode.trim().toLowerCase();
    this.centeredTitleCandidate = {
      heading,
      reflowableHorizontal:
        !this.fixedLayout && (writingMode === "" || writingMode === "horizontal-tb"),
      bodyDisplay: bodyStyle.display.trim().toLowerCase(),
      bodyFlexDirection: bodyStyle.flexDirection.trim().toLowerCase(),
      bodyFlexWrap: bodyStyle.flexWrap.trim().toLowerCase(),
      bodyJustifyContent: bodyStyle.justifyContent.trim().toLowerCase(),
      bodyAlignItems: bodyStyle.alignItems.trim().toLowerCase(),
    };
  }

  /** 标题外高 = 自身 rect 高度 + 上下 margin，供受限布局门控使用。 */
  private centeredTitleOuterHeight(heading: HTMLElement): number {
    let rectHeight: number;
    try {
      rectHeight = heading.getBoundingClientRect().height;
    } catch {
      return Number.NaN;
    }
    if (!Number.isFinite(rectHeight)) return Number.NaN;
    let marginTop = 0;
    let marginBottom = 0;
    try {
      const style = this.contentDoc?.defaultView?.getComputedStyle(heading);
      marginTop = parseFloat(style?.marginTop ?? "") || 0;
      marginBottom = parseFloat(style?.marginBottom ?? "") || 0;
    } catch {
      // 读不到 margin 时仍按 rect 外高保守判断。
    }
    return rectHeight + marginTop + marginBottom;
  }

  private resolveCenteredTitleHeight(
    candidate: CenteredTitleCandidate,
    columnContentHeight: number
  ): number | null {
    const plan = planCenteredTitleBody({
      reflowableHorizontal: candidate.reflowableHorizontal,
      singleHeading: true,
      bodyDisplay: candidate.bodyDisplay,
      bodyFlexDirection: candidate.bodyFlexDirection,
      bodyFlexWrap: candidate.bodyFlexWrap,
      bodyJustifyContent: candidate.bodyJustifyContent,
      bodyAlignItems: candidate.bodyAlignItems,
      titleOuterHeight: this.centeredTitleOuterHeight(candidate.heading),
      columnContentHeight,
    });
    return plan?.heightPx ?? null;
  }

  /**
   * 创建/更新 reader-owned 内层标题布局盒。原标题节点只移动，不复制文字、
   * 不改颜色；分页 viewer 仍是 block 多栏根。重测只更新盒高。
   */
  private applyOrUpdateCenteredTitleLayout(columnContentHeight: number): void {
    const candidate = this.centeredTitleCandidate;
    if (!candidate || !Number.isFinite(columnContentHeight) || columnContentHeight <= 0) return;

    if (this.centeredTitleFix) {
      const height = this.resolveCenteredTitleHeight(candidate, columnContentHeight);
      if (height !== null) this.centeredTitleFix.wrapper.style.height = `${height}px`;
      return;
    }

    const height = this.resolveCenteredTitleHeight(candidate, columnContentHeight);
    const doc = this.contentDoc;
    const parent = candidate.heading.parentNode;
    if (height === null || !doc || !parent) return;

    const wrapper = doc.createElement("reader-title-layout") as HTMLElement;
    wrapper.setAttribute("data-reader", "centered-title-layout");
    wrapper.setAttribute("data-reader-centered-title", "1");
    wrapper.style.setProperty("display", "flex");
    wrapper.style.setProperty("flex-direction", "column");
    wrapper.style.setProperty("justify-content", "center");
    wrapper.style.setProperty("align-items", "center");
    wrapper.style.setProperty("width", "100%");
    wrapper.style.setProperty("height", `${height}px`);
    wrapper.style.setProperty("box-sizing", "border-box");
    wrapper.style.setProperty("break-inside", "avoid");
    wrapper.style.setProperty("page-break-inside", "avoid");
    parent.insertBefore(wrapper, candidate.heading);
    wrapper.appendChild(candidate.heading);
    this.centeredTitleFix = { wrapper, heading: candidate.heading };
    this.textIndex = null;
  }

  /** 精确恢复 reader-owned 结构：标题回到原位置，内层盒移除。 */
  private restoreCenteredTitleLayout(): void {
    const fix = this.centeredTitleFix;
    this.centeredTitleFix = null;
    if (!fix) return;
    const parent = fix.wrapper.parentNode;
    if (!parent) return;
    try {
      parent.insertBefore(fix.heading, fix.wrapper);
      parent.removeChild(fix.wrapper);
    } catch {
      // 文档已卸载/结构被外部改动时，不回滚也不抛错。
    }
  }

  /**
   * 用户自定义 CSS 的单表来源识别：只扫描本轮 data-reader="user-css" 样式表，
   * 不遍历作者样式表。任何匹配且声明 color 的用户规则都视为用户拥有该元素颜色。
   */
  private userOwnsColorForDocument(doc: Document): (element: Element) => boolean {
    const styles = Array.from(doc.getElementsByTagName?.("style") ?? []);
    const userStyle = styles.find(
      (style) => style.getAttribute("data-reader") === "user-css"
    ) as HTMLStyleElement | undefined;
    const sheet = userStyle?.sheet;
    if (!sheet) return () => false;

    let rules: CSSRuleList;
    try {
      rules = sheet.cssRules;
    } catch {
      return () => true; // 读不到来源时保守保留用户规则。
    }

    const colorSelectors: string[] = [];
    let unknownGrouping = false;
    const walk = (list: CSSRuleList): void => {
      for (const rule of Array.from(list)) {
        const active = getActiveCssCondition(rule, doc.defaultView);
        if (active === false) continue;
        if (active === undefined) {
          unknownGrouping = true;
          continue;
        }
        if (rule.type === 1) {
          const styleRule = rule as CSSStyleRule;
          if (styleRule.style.getPropertyValue("color").trim() !== "") {
            colorSelectors.push(styleRule.selectorText);
          }
        }
        const nested = rule as CSSRule & { cssRules?: CSSRuleList };
        try {
          if (nested.cssRules) walk(nested.cssRules);
        } catch {
          unknownGrouping = true;
        }
      }
    };
    try {
      walk(rules);
    } catch {
      return () => true;
    }
    if (unknownGrouping) return () => true;

    const cache = new WeakMap<Element, boolean>();
    return (element: Element): boolean => {
      const cached = cache.get(element);
      if (cached !== undefined) return cached;
      let owns = false;
      for (const selector of colorSelectors) {
        if (!selector) continue;
        try {
          if (element.matches(selector)) {
            owns = true;
            break;
          }
        } catch {
          owns = true;
          break;
        }
      }
      cache.set(element, owns);
      return owns;
    };
  }

  private restoreScrollView(): void {
    this.scrollStyleRestore?.();
    this.scrollStyleRestore = null;
  }

  private applyScrollViewerStyles(viewportHeight: number, marginLeft = 0, marginRight = marginLeft): void {
    const viewer = this.viewer;
    if (!viewer) return;
    const styles = scrollViewerStyles(viewportHeight, marginLeft, marginRight);
    if (!this.scrollStyleRestore) {
      const snapshot = styles.map(([property]) => ({
        property,
        value: viewer.style.getPropertyValue(property),
        priority: viewer.style.getPropertyPriority(property),
      }));
      this.scrollStyleRestore = () => {
        for (const item of snapshot) {
          if (item.value) viewer.style.setProperty(item.property, item.value, item.priority);
          else viewer.style.removeProperty(item.property);
        }
      };
    }
    for (const [property, value] of styles) {
      viewer.style.setProperty(property, value);
    }
    this.applyExternalScrollOwnership();
    this.applyCompositedPagedScroll();
  }

  /** ready 状态的唯一构造入口，避免滚动字段散落在各调用点。 */
  private readyState(empty: boolean, page = this.metrics.currentPage): ChapterState {
    if (this.scrollMode) {
      const metrics = this.scrollMetrics();
      return {
        status: "ready",
        pageCount: this.metrics.pageCount,
        currentPage: this.metrics.currentPage,
        empty,
        mode: "scroll",
        scrollProgress: scrollRatio(metrics, this.viewer?.scrollTop ?? 0),
        effectiveColumns: 1,
      };
    }
    const leafRange = this.spreadLayout
      ? visibleLeafRange(this.spreadLayout, page)
      : null;
    const atEnd = !this.hasNextChapter && page >= this.metrics.pageCount - 1;
    return {
      status: "ready",
      pageCount: this.metrics.pageCount,
      currentPage: page,
      empty,
      mode: "paginated",
      effectiveColumns: (this.spreadGeometry?.columns ?? this.effectiveColumns) as 1 | 2,
      atEnd,
      leafRange,
      textInsets: this.textInsets,
      ...(this.spreadArea
        ? {
            spreadArea: {
              baseLeftPx: this.spreadArea.baseLeftPx,
              baseRightPx: this.spreadArea.baseRightPx,
              marginLeftPx: this.spreadArea.marginLeftPx,
              marginRightPx: this.spreadArea.marginRightPx,
              gapPx: this.spreadArea.geometry.gap,
            },
          }
        : {}),
    };
  }

  private scrollToElement(el: Element, desiredInset: number): void {
    const viewer = this.viewer;
    const doc = this.contentDoc;
    if (!viewer || !doc || this.scrollMode === false) return;
    const range = doc.createRange();
    try {
      range.selectNodeContents(el);
      const resolved = this.resolveScrollTopForRange(range, desiredInset);
      if (resolved !== null) viewer.scrollTop = resolved;
    } catch {
      const rect = (el as HTMLElement).getBoundingClientRect();
      const resolved = scrollTopForRange({
        rangeTop: rect.top,
        viewportTop: viewer.getBoundingClientRect().top,
        currentScrollTop: viewer.scrollTop,
        desiredInset,
        metrics: this.scrollMetrics(),
      }).scrollTop;
      viewer.scrollTop = resolved;
    }
  }

  /** 滚动位置与整章比例的唯一采样点：可见区域上方固定一点。 */
  private captureScrollAnchor(): void {
    const doc = this.contentDoc;
    const viewer = this.viewer;
    if (!doc || !viewer || !this.scrollMode) return;
    const index = this.textIndex ?? this.buildTextIndex(doc, viewer);
    this.textIndex = index;
    const anchor = captureVisibleAnchor({ viewer, doc, index, mode: "scroll", visibleRatio: 0.12 });
    if (!anchor) return;
    this.anchor = anchor;
    this.anchorPath = this._currentPath;
  }

  private syncScrollMetrics(capture: boolean): void {
    const viewer = this.viewer;
    if (!viewer) return;
    const metrics = this.scrollMetrics();
    const pageCount = this.scrollPageCount;
    const currentPage = Math.max(
      0,
      Math.min(pageCount - 1, Math.floor(scrollRatio(metrics, viewer.scrollTop) * pageCount))
    );
    this.lastScrollTop = viewer.scrollTop;
    this.metrics = { pageCount, currentPage };
    // 进度采样只在滚动中读取可见区域文字，不写回任何布局。
    if (capture) this.captureScrollAnchor();
    this.emit(this.readyState(false));
  }

  /** 滚动事件：分页态阻止根/viewer 意外滚动；滚动模式一帧一次更新位置。 */
  private handleScroll(): void {
    if (this.disposed) return;
    if (!this.scrollMode) {
      this.guardPagedScroll();
      return;
    }
    resetRootScrollOffsets(this.contentDoc);
    if (this.isProjectingScroll) return;
    const viewer = this.viewer;
    if (!viewer) return;
    if (this.pendingWheelTarget !== null && Math.abs(viewer.scrollTop - this.pendingWheelTarget) < 2) {
      this.cancelScrollAnimation();
    }
    if (this.scrollFrame !== undefined) return;
    const win = this.contentDoc?.defaultView;
    const raf = win?.requestAnimationFrame?.bind(win);
    const run = (): void => {
      this.scrollFrame = undefined;
      this.syncScrollMetrics(true);
    };
    if (raf) {
      this.scrollFrameKind = "raf";
      this.scrollFrame = raf(run);
    } else {
      this.scrollFrameKind = "timer";
      this.scrollFrame = globalThis.setTimeout(run, 16) as unknown as number;
    }
    // 真实滚动改变即关闭当前弹注；同值事件不关闭。
    if (Math.abs(viewer.scrollTop - this.lastScrollTop) > 0.5) {
      this.resetFootnoteForContentChange();
    }
  }

  private cancelScrollFrame(): void {
    if (this.scrollFrame === undefined) return;
    const win = this.contentDoc?.defaultView;
    if (this.scrollFrameKind === "raf") {
      win?.cancelAnimationFrame?.(this.scrollFrame);
    } else {
      globalThis.clearTimeout(this.scrollFrame);
    }
    this.scrollFrame = undefined;
  }

  private cancelScrollAnimation(): void {
    cancelPaginatorScrollAnimation(this as unknown as InputAndFootnotesHost);
  }

  /** 触摸/拖动开始不应沿用固定弹注（与滚动位置变化同一规则）。 */
  private handleScrollPointerDown(): void {
    if (!this.scrollMode || this.disposed) return;
    this.cancelScrollAnimation();
    this.resetFootnoteForContentChange();
  }

  /** 位置变化时关闭弹注并丢弃选区菜单，但保留搜索高亮。 */
  private resetFootnoteForContentChange(): void {
    this.closeFootnoteForNavigation();
    if (this.selectionContextMenuOpen) {
      this.selectionContextMenuOpen = false;
      this.crossPageSelectionState = null;
      this.selectionContextMenuHandler?.(null);
    }
  }

  /** 滚动模式下的入口定位：文字锚点 → 媒体锚点 → legacy 元素/页码兜底。 */
  /** Returns whether a semantic target (text/element/media) was located. */
  private applyScrollRestore(
    fallbackPage: number | null,
    preciseAnchor: ReadingAnchor | null
  ): boolean {
    const viewer = this.viewer;
    if (!viewer) return false;
    const index = this.textIndex;
    const metrics = this.scrollMetrics();
    const inset = Math.round(Math.min(24, Math.max(0, metrics.viewportHeight * 0.04)));
    const allowLegacy = this.restoreReport?.modern !== true;
    let rangeTop: number | null = null;
    let directTop: number | null = null;
    if (preciseAnchor && this.anchorPath === this._currentPath) {
      if (index && preciseAnchor.textOffset !== null) {
        const offset = resolveTextAnchorOffset(index, preciseAnchor);
        if (offset !== null) {
          const position = index.positionForOffset(offset);
          if (position) {
            const range = this.contentDoc?.createRange();
            if (range) {
              try {
                range.setStart(position.node, position.rawOffset);
                range.setEnd(position.node, position.rawOffset);
                const rect = range.getBoundingClientRect();
                if (Number.isFinite(rect.top)) {
                  rangeTop = rect.top;
                  this.anchor = {
                    ...preciseAnchor,
                    textOffset: offset,
                    textSnippet: index.snippetAt(offset),
                    charsRead: offset,
                    totalChars: index.totalChars,
                    mediaUnits: index.mediaUnits,
                  };
                  delete this.anchor.textCoordinates;
                  this.anchorPath = this._currentPath;
                }
              } catch {
                rangeTop = null;
              }
            }
          }
        }
      }
      if (allowLegacy && rangeTop === null && Number.isSafeInteger(preciseAnchor.index) && preciseAnchor.index >= 0) {
        const all = Array.from(viewer.querySelectorAll("*:not([data-reader-page-gap])"));
        const el = all[preciseAnchor.index] as HTMLElement | undefined;
        const rect = el?.getBoundingClientRect();
        if (rect && Number.isFinite(rect.top)) rangeTop = rect.top + preciseAnchor.ratio * rect.height;
      }
      if (rangeTop === null && preciseAnchor.mediaAnchor) {
        const mediaContentY = this.resolveMediaAnchorContentY(preciseAnchor.mediaAnchor);
        if (mediaContentY !== null) {
          directTop = Math.max(
            0,
            Math.min(scrollMaxTop(metrics), Math.round(mediaContentY - inset)),
          );
          this.anchor = {
            ...preciseAnchor,
            index: -1,
            ratio: preciseAnchor.mediaAnchor.ratio,
            charsRead: 0,
            totalChars: 0,
            textOffset: null,
            textSnippet: null,
            mediaUnits: this.collectMediaElements().length,
            mediaAnchor: { ...preciseAnchor.mediaAnchor },
          };
          delete this.anchor.textCoordinates;
          this.anchorPath = this._currentPath;
        }
      }
    }
    if (allowLegacy && rangeTop === null && directTop === null && fallbackPage !== null && fallbackPage > 0) {
      // 页码兜底只在同章内使用：按“可用屏高”近似旧位置。
      const max = scrollMaxTop(metrics);
      const ratio = Math.min(1, fallbackPage / Math.max(1, this.metrics.pageCount - 1));
      viewer.scrollTop = Math.round(max * ratio);
    } else if (rangeTop !== null) {
      const resolved = scrollTopForRange({
        rangeTop,
        viewportTop: viewer.getBoundingClientRect().top,
        currentScrollTop: viewer.scrollTop,
        desiredInset: inset,
        metrics,
      });
      viewer.scrollTop = resolved.scrollTop;
    } else if (directTop !== null) {
      viewer.scrollTop = directTop;
    } else if (allowLegacy && this.pendingStartAtEnd) {
      viewer.scrollTop = scrollMaxTop(metrics);
    } else if (!this.externalScroll || !this.isDisplayReady) {
      // A live continuous chapter keeps the host projection until its resize anchor settles.
      viewer.scrollTop = 0;
    }
    this.lastScrollTop = viewer.scrollTop;
    return rangeTop !== null || directTop !== null;
  }

  /** 滚动模式：一帧内的滚动范围换算与进度采样。 */
  private resolveScrollTopForRange(range: Range, desiredInset: number): number | null {
    const viewer = this.viewer;
    if (!viewer) return null;
    const rect = Array.from(range.getClientRects?.() ?? []).find(
      (candidate) => candidate.width > 0 || candidate.height > 0
    );
    const top = rect?.top ?? range.getBoundingClientRect?.().top;
    if (top === undefined || !Number.isFinite(top)) return null;
    return scrollTopForRange({
      rangeTop: top,
      viewportTop: viewer.getBoundingClientRect().top,
      currentScrollTop: viewer.scrollTop,
      desiredInset,
      metrics: this.scrollMetrics(),
    }).scrollTop;
  }

  private restoreContainedBlockFixes(): void {
    restoreContentFitStyles(this.containedBlockFixes ?? []);
    this.containedBlockFixes = [];
  }

  private restoreContainedMediaFixes(): void {
    restoreContentFitStyles(this.containedMediaFixes ?? []);
    this.containedMediaFixes = [];
  }

  private restoreContainedTableFixes(): void {
    restoreContentFitStyles(this.containedTableFixes ?? []);
    this.containedTableFixes = [];
  }

  /**
   * End-aligned floats (e.g. `float: right` in LTR) overflow past the start
   * edge of their column, so anchoring at `fragment.left` can look up the
   * previous column; anchor at the trailing edge inside the intended leaf.
   */
  private leafAnchorFragment(fragment: InlineContentBounds, floatValue: string): InlineContentBounds {
    if (!this.scrollMode && this.effectiveColumnWidth > 0 && fragment.right - fragment.left > this.effectiveColumnWidth) {
      const float = floatValue.trim().toLowerCase();
      const endAlignedFloat = this.flowProgression === "rtl" ? float === "left" : float === "right";
      if (endAlignedFloat) {
        return { left: fragment.right - 0.5, right: fragment.right };
      }
    }
    return fragment;
  }

  /**
   * 片段所在单叶的内容区（页面推进轴坐标，RTL 已镜像）。分页按列推算，
   * 双页时只取一列；滚动模式是 viewer 内容盒。几何不可用时返回 null。
   */
  private contentLeafFor(fragment: InlineContentBounds): InlineContentBounds | null {
    const viewer = this.viewer;
    const win = this.contentDoc?.defaultView;
    if (!viewer || !win) return null;
    if (this.scrollMode) {
      const rect = viewer.getBoundingClientRect();
      const cs = win.getComputedStyle(viewer);
      const left = rect.left + (viewer.clientLeft || 0) + (parseFloat(cs.paddingLeft) || 0);
      const right = left + Math.max(
        0,
        viewer.clientWidth - (parseFloat(cs.paddingLeft) || 0) - (parseFloat(cs.paddingRight) || 0),
      );
      return right > left ? this.axisClientRect({ left, right }) : null;
    }
    const width = this.effectiveColumnWidth;
    const step = this.effectiveColumnStep;
    if (!(width > 0) || !(step > 0)) return null;
    const origin = this.axisContentOrigin();
    const scroll = this.readPagedScroll();
    const column = Math.max(0, Math.floor((fragment.left + scroll - origin + 0.5) / step));
    const left = origin + column * step - scroll;
    return { left, right: left + width };
  }

  /** 元素在该叶内的片段（轴坐标）：跨列的块取与叶重叠最多的一段。 */
  private fragmentInLeaf(el: Element, leaf: InlineContentBounds): InlineContentBounds | null {
    let best: InlineContentBounds | null = null;
    let bestOverlap = 0;
    for (const raw of Array.from(el.getClientRects())) {
      if (!(raw.width > 0)) continue;
      const rect = this.axisClientRect(raw);
      const overlap = Math.min(rect.right, leaf.right) - Math.max(rect.left, leaf.left);
      if (overlap > bestOverlap) {
        best = rect;
        bestOverlap = overlap;
      }
    }
    return best;
  }

  /**
   * 元素 border-box 在当前叶里的可用宽：叶与各级块包含盒内容区求交，再减自身
   * 左右 margin（auto 按 0）。不能只信最近父盒——它自己可能已越出页面。
   */
  private inlineBudgetFor(
    el: HTMLElement,
    leaf: InlineContentBounds,
    win: Window,
    fragmentFor?: (el: Element, leaf: InlineContentBounds) => InlineContentBounds | null,
  ): number {
    const viewer = this.viewer;
    const rtl = !this.scrollMode && this.flowProgression === "rtl";
    const boxes: InlineContentBounds[] = [];
    for (let node = el.parentElement; node && node !== viewer; node = node.parentElement) {
      const cs = win.getComputedStyle(node);
      const display = cs.display.trim().toLowerCase();
      if (display === "inline" || display === "contents" || display === "ruby" || display === "ruby-text") continue;
      const fragment = fragmentFor ? fragmentFor(node, leaf) : this.fragmentInLeaf(node, leaf);
      if (!fragment) continue;
      const startInset = rtl
        ? (parseFloat(cs.borderRightWidth) || 0) + (parseFloat(cs.paddingRight) || 0)
        : (parseFloat(cs.borderLeftWidth) || 0) + (parseFloat(cs.paddingLeft) || 0);
      const endInset = rtl
        ? (parseFloat(cs.borderLeftWidth) || 0) + (parseFloat(cs.paddingLeft) || 0)
        : (parseFloat(cs.borderRightWidth) || 0) + (parseFloat(cs.paddingRight) || 0);
      boxes.push({ left: fragment.left + startInset, right: fragment.right - endInset });
    }
    const cs = win.getComputedStyle(el);
    const margins = readComputedHorizontalMarginSpecifiedValues(el);
    const marginLeft = margins?.left === "auto" ? 0 : Math.max(0, parseFloat(cs.marginLeft) || 0);
    const marginRight = margins?.right === "auto" ? 0 : Math.max(0, parseFloat(cs.marginRight) || 0);
    return resolveAvailableInlineWidth(leaf, boxes, marginLeft + marginRight);
  }

  /** One read of each ancestor's fragments per write-free block-fit wave. */
  private blockFitFragmentLookup(): (el: Element, leaf: InlineContentBounds) => InlineContentBounds | null {
    const step = this.scrollMode ? 0 : this.effectiveColumnStep;
    if (this.scrollMode) {
      // Scroll mode has a single, stable leaf.
      const cache = new WeakMap<Element, InlineContentBounds | null>();
      return (el, leaf) => {
        if (!cache.has(el)) cache.set(el, this.fragmentInLeaf(el, leaf));
        return cache.get(el) ?? null;
      };
    }
    if (!(step > 0) || !Number.isFinite(step)) return (el, leaf) => this.fragmentInLeaf(el, leaf);
    type Fragment = { rect: InlineContentBounds; order: number };
    const cache = new WeakMap<Element, { columns: Map<number, Fragment>; wide: Fragment[] }>();
    let origin: number | undefined;
    const overlap = (rect: InlineContentBounds, left: number, right: number) =>
      Math.min(rect.right, right) - Math.max(rect.left, left);
    return (el, leaf) => {
      const start = origin ??= leaf.left;
      const column = Math.round((leaf.left - start) / step);
      let index = cache.get(el);
      if (!index) {
        const width = leaf.right - leaf.left;
        const columns = new Map<number, Fragment>();
        const wide: Fragment[] = [];
        const rects = el.getClientRects();
        for (let order = 0; order < rects.length; order++) {
          const raw = rects[order];
          if (!(raw.width > 0)) continue;
          const rect = this.axisClientRect(raw);
          if (rect.right - rect.left > 4 * step) {
            // Do not allocate an entry for every column of a huge author box.
            wide.push({ rect, order });
            continue;
          }
          const first = Math.floor((rect.left - width - start) / step) + 1;
          const last = Math.ceil((rect.right - start) / step) - 1;
          for (let col = first; col <= last; col++) {
            const left = start + col * step;
            const best = columns.get(col);
            if (!best || overlap(rect, left, left + width) > overlap(best.rect, left, left + width)) {
              columns.set(col, { rect, order });
            }
          }
        }
        index = { columns, wide };
        cache.set(el, index);
      }
      let best = index.columns.get(column);
      let bestOverlap = best ? overlap(best.rect, leaf.left, leaf.right) : 0;
      for (const candidate of index.wide) {
        const amount = overlap(candidate.rect, leaf.left, leaf.right);
        if (amount > bestOverlap || (amount > 0 && amount === bestOverlap && best && candidate.order < best.order)) {
          best = candidate;
          bestOverlap = amount;
        }
      }
      return bestOverlap > 0 ? best!.rect : null;
    };
  }

  /**
   * 只包着这一个元素（可经 inline 链接）的外层块：16em 的标题图外框随字号变宽后，
   * 只缩图片会让它在超宽外框里居中而仍然出页。遇到混排正文即停止。
   */
  private soleContentWrappers(el: HTMLElement, win: Window): HTMLElement[] {
    const viewer = this.viewer;
    const wrappers: HTMLElement[] = [];
    let child: Node = el;
    for (let node = el.parentElement; node && node !== viewer; node = node.parentElement) {
      for (const sibling of Array.from(node.childNodes)) {
        if (sibling === child || sibling.nodeType === 8) continue;
        if (sibling.nodeType === 3 && !(sibling.textContent ?? "").trim()) continue;
        return wrappers;
      }
      const cs = win.getComputedStyle(node);
      const display = cs.display.trim().toLowerCase();
      if (display !== "inline") {
        if (!/^(?:block|flow-root|flex|grid|list-item)$/u.test(display)) return wrappers;
        if (cs.float.trim().toLowerCase() !== "none") return wrappers;
        if (/^(?:absolute|fixed)$/u.test(cs.position.trim().toLowerCase())) return wrappers;
        if (node.closest(".illus, .kuchie, .cover, .duokan-image-fullscreen")) return wrappers;
        wrappers.push(node);
      }
      child = node;
    }
    return wrappers;
  }

  /** 已越出当前叶的纯包裹盒写 max-width（border-box 预算换成 CSS 值）。 */
  private planWrapperWrites(
    el: HTMLElement,
    leaf: InlineContentBounds,
    win: Window,
    doc: Document,
    writes: ContentFitWrite[],
  ): void {
    for (const wrapper of this.soleContentWrappers(el, win)) {
      const fragment = this.fragmentInLeaf(wrapper, leaf);
      if (!fragment) continue;
      const budget = this.inlineBudgetFor(wrapper, leaf, win);
      if (!(budget > 0) || !(fragment.right - fragment.left > budget + 0.5)) continue;
      if (hasAuthorMediaBreakoutIntent(doc, wrapper)) continue;
      const cs = win.getComputedStyle(wrapper);
      const paddingBorder = horizontalPaddingBorder(cs);
      const value = cs.boxSizing === "border-box" ? budget : Math.max(0, budget - paddingBorder);
      const properties: Array<[string, number | string]> = [["max-width", value]];
      const minWidth = clampMinDimensionCss(cs.minWidth ?? "", value, "cap");
      if (minWidth !== null) properties.push(["min-width", minWidth]);
      writes.push({ el: wrapper, properties });
    }
  }

  /** 当前叶内容高（分页）；滚动模式返回 null，只限宽不限长图高度。 */
  private leafContentHeight(win: Window): number | null {
    const viewer = this.viewer;
    if (!viewer || this.scrollMode) return null;
    const cs = win.getComputedStyle(viewer);
    return Math.max(0, viewer.clientHeight - (parseFloat(cs.paddingTop) || 0) - (parseFloat(cs.paddingBottom) || 0));
  }

  /**
   * 叶内内容适配的唯一入口：块容器、表格与媒体互相影响宽度，先一起还原上一轮写入，
   * 再按依赖顺序处理——先约束超宽块容器，再处理表格，最后量表内与正文图片。
   */
  private applyContainedContentFit(): void {
    this.restoreContainedBlockFixes();
    this.restoreContainedMediaFixes();
    this.restoreContainedTableFixes();
    this.applyContainedBlockWidth();
    const unresolvedTables = this.applyContainedTableWidth();
    this.applyContainedMediaMaxWidth(unresolvedTables);
  }

  /**
   * 约束超出当前叶可用宽的普通流块容器（如设定了 width 与 min-width 的装饰盒/目录盒）。
   * 自顶向下分波处理：外盒收窄后跳过其子树，让内部 auto-width 子元素自然折行，
   * 下一波再处理自身仍声明了固定超宽或 min-width 的嵌套块。
   */
  private applyContainedBlockWidth(): void {
    const doc = this.contentDoc;
    const viewer = this.viewer;
    const win = doc?.defaultView;
    if (!doc || !viewer || !win || this.fixedLayout) return;
    if (
      viewer.classList.contains("fullpage-image") ||
      viewer.classList.contains("pure-image-page")
    ) {
      return;
    }

    const skipSubtreeTags = new Set(["table", "img", "svg", "video", "audio", "canvas", "ruby", "math", "br", "wbr"]);
    const blockDisplays = /^(?:block|flow-root|flex|grid|list-item|inline-block|inline-flex|inline-grid)$/u;
    const fullpageClassRe = /(?:^|\s)(?:illus|kuchie|cover|duokan-image-fullscreen)(?:\s|$)/u;
    const canSkipLeafInline = buildLeafInlineSkipMatcher(doc);
    const fixed = new Set<HTMLElement>();
    const allFixes: ContentFitFix[] = [];

    for (let wave = 0; wave < 4; wave++) {
      const writes: ContentFitWrite[] = [];
      const fragmentFor = this.blockFitFragmentLookup();
      const walk = (parent: Element): void => {
        for (const child of Array.from(parent.children ?? [])) {
          const el = child as HTMLElement;
          if (skipSubtreeTags.has(el.localName)) continue;
          if (canSkipLeafInline(el)) continue;
          if (
            el.hasAttribute?.("data-reader") ||
            el.hasAttribute?.("data-reader-image-group") ||
            el.hasAttribute?.("data-reader-image-page")
          ) {
            continue;
          }
          if (typeof el.className === "string" && fullpageClassRe.test(el.className)) continue;
          const cs = win.getComputedStyle(el);
          if (cs.display === "none" || cs.visibility === "hidden") continue;
          if (cs.writingMode !== "horizontal-tb") continue;
          if (/^(?:absolute|fixed)$/u.test(cs.position.trim().toLowerCase())) continue;
          if (cs.transform.trim().toLowerCase() !== "none") continue;

          if (!fixed.has(el) && blockDisplays.test(cs.display.trim().toLowerCase())) {
            const startMargin = cs.direction.trim().toLowerCase() === "rtl" ? cs.marginRight : cs.marginLeft;
            if ((parseFloat(startMargin) || 0) >= -0.5) {
              const borderBoxW = getBorderBoxWidth(cs);
              if (borderBoxW > 0.5) {
                let fastSkip = false;
                if (el.parentElement === viewer && !this.scrollMode && this.effectiveColumnWidth > 0) {
                  const ml = Math.max(0, parseFloat(cs.marginLeft) || 0);
                  const mr = Math.max(0, parseFloat(cs.marginRight) || 0);
                  const limit = this.effectiveColumnWidth + 0.5;
                  fastSkip = borderBoxW + ml + mr <= limit;
                  if (!fastSkip && borderBoxW <= limit) {
                    const margins = readComputedHorizontalMarginSpecifiedValues(el);
                    fastSkip = borderBoxW + (margins?.left === "auto" ? 0 : ml) + (margins?.right === "auto" ? 0 : mr) <= limit;
                  }
                }
                if (!fastSkip) {
                  const rects = el.getClientRects();
                  let first = 0;
                  while (first < rects.length && !(rects[first].width > 0)) first++;
                  if (first < rects.length) {
                    const leaf = this.contentLeafFor(this.leafAnchorFragment(this.axisClientRect(rects[first]), cs.float));
                    if (leaf) {
                      const budget = this.inlineBudgetFor(el, leaf, win, fragmentFor);
                      const plan = planBlockWidthFit({
                        authoredBorderBoxWidth: borderBoxW,
                        availableBorderBoxWidth: budget,
                        paddingBorderWidth: horizontalPaddingBorder(cs),
                        boxSizing: cs.boxSizing === "border-box" ? "border-box" : "content-box",
                        computedMinWidth: cs.minWidth ?? "",
                      });
                      if (plan && !hasAuthorMediaBreakoutIntent(doc, el)) {
                        const properties: Array<[string, number | string]> = [["max-width", plan.maxWidth]];
                        if (plan.minWidth !== undefined) {
                          properties.push(["min-width", plan.minWidth]);
                        }
                        writes.push({ el, properties });
                        fixed.add(el);
                        continue;
                      }
                    }
                  }
                }
              }
            }
          }
          walk(el);
        }
      };
      walk(viewer);
      if (writes.length === 0) break;
      allFixes.push(...writeContentFitStyles(writes));
      void viewer.offsetWidth;
    }

    this.containedBlockFixes = allFixes;
  }

  /**
   * 正文图片/顶层背景图盒按当前叶适配（入口已还原上一轮写入，这里量作者布局），
   * 再批量写回：图片随字号放大到叶内放得下的最大尺寸为止（宽高同比），只包着
   * 它的外框一起收窄；背景图盒只限宽。整页/固定版式/浮动/定位与明确出血
   * 意图继续走原布局；换页交给多栏自然排版，不写 break。仍越界的表格里，
   * 单元格不在本叶内，按它算出的预算会把图片压成几像素，保留作者尺寸。
   */
  private applyContainedMediaMaxWidth(unresolvedTables: ReadonlySet<Element> = new Set()): void {
    const doc = this.contentDoc;
    const viewer = this.viewer;
    const win = doc?.defaultView;
    if (!doc || !viewer || !win || this.fixedLayout) return;
    if (
      viewer.classList.contains("fullpage-image") ||
      viewer.classList.contains("pure-image-page")
    ) {
      return;
    }

    const writes: ContentFitWrite[] = [];
    const epsilon = 0.5;
    const pageHeight = this.leafContentHeight(win);
    const mediaSelector = documentMayHaveBackgroundImage(doc, viewer) ? "img, .reader-top" : "img";
    const media = Array.from(viewer.querySelectorAll(mediaSelector)) as HTMLElement[];

    for (const element of media) {
      if (!element.isConnected || !element.parentElement) continue;
      if (element.closest(".illus, .kuchie, .cover, .duokan-image-fullscreen")) continue;
      if (unresolvedTables.size > 0 && isInsideAny(element, unresolvedTables)) continue;

      const cs = win.getComputedStyle(element);
      if (cs.display === "none" || cs.visibility === "hidden") continue;
      const isImage = element.localName === "img";
      // 背景图片没有 <img>：只补普通顶层块，不改内联装饰和嵌套背景布局。
      if (!isImage && (
        element.parentElement !== viewer ||
        cs.backgroundImage === "none" ||
        !/^(?:block|flow-root)$/u.test(cs.display) ||
        cs.writingMode !== "horizontal-tb"
      )) continue;
      if (cs.float.trim().toLowerCase() !== "none") continue;
      const position = cs.position.trim().toLowerCase();
      if (position === "absolute" || position === "fixed") continue;
      if (cs.transform.trim().toLowerCase() !== "none") continue;

      const rects = Array.from(element.getClientRects()).filter((rect) => rect.width > 0);
      if (rects.length === 0) continue;
      const fragment = this.axisClientRect(rects[0]);
      const leaf = this.contentLeafFor(fragment);
      if (!leaf) continue;
      const budget = this.inlineBudgetFor(element, leaf, win);
      if (!(budget > 0)) continue;
      const paddingBorder = horizontalPaddingBorder(cs);
      const boxSizing: BoxSizing = cs.boxSizing === "border-box" ? "border-box" : "content-box";
      const elementWrites: ContentFitWrite[] = [];

      if (isImage) {
        const paddingBorderHeight =
          (parseFloat(cs.paddingTop) || 0) + (parseFloat(cs.paddingBottom) || 0) +
          (parseFloat(cs.borderTopWidth) || 0) + (parseFloat(cs.borderBottomWidth) || 0);
        const plan = planMediaFit({
          authored: { width: rects[0].width - paddingBorder, height: rects[0].height - paddingBorderHeight },
          availableWidth: budget - paddingBorder,
          pageHeight: pageHeight === null ? null : pageHeight - paddingBorderHeight,
        });
        if (plan && plan.scale < 1 - 1e-3) {
          const css = mediaFitCssSize(plan, { width: paddingBorder, height: paddingBorderHeight }, boxSizing);
          const properties: Array<[string, number | string]> = [
            ["max-width", css.width],
            ["max-height", css.height],
          ];
          if (clampMinDimensionCss(cs.minWidth ?? "", css.width, "zero") !== null) {
            properties.push(["min-width", 0]);
          }
          if (clampMinDimensionCss(cs.minHeight ?? "", css.height, "zero") !== null) {
            properties.push(["min-height", 0]);
          }
          elementWrites.push({ el: element, properties });
        }
        this.planWrapperWrites(element, leaf, win, doc, elementWrites);
      } else if (fragment.right - fragment.left > budget + epsilon) {
        const value = boxSizing === "border-box" ? budget : Math.max(0, budget - paddingBorder);
        const properties: Array<[string, number | string]> = [["max-width", value]];
        const minWidth = clampMinDimensionCss(cs.minWidth ?? "", value, "cap");
        if (minWidth !== null) properties.push(["min-width", minWidth]);
        elementWrites.push({ el: element, properties });
      }
      if (elementWrites.length === 0) continue;
      // 先筛实际溢出，再读取作者 CSSOM，普通图片不增加规则扫描。
      if (hasAuthorMediaBreakoutIntent(doc, element)) continue;
      writes.push(...elementWrites);
    }

    this.containedMediaFixes = writeContentFitStyles(writes);
  }

  /**
   * 普通表格越出当前叶时收窄外框：保留字号、table-layout 与列内容，让单元格
   * 换行。写完再量；网址这类没有断点的长串仍把最小内容宽撑出叶外时，只给
   * 这些表格补 overflow-wrap:anywhere（它的断点计入最小内容宽，break-word
   * 不计），再量最后一次。仍越界（nowrap、硬性最小宽等不可压缩）就恢复作者
   * 布局并返回这些表格，不缩字、不裁列，留给以后的完整查看方式。
   */
  private applyContainedTableWidth(): Set<HTMLTableElement> {
    const unresolved = new Set<HTMLTableElement>();
    const doc = this.contentDoc;
    const viewer = this.viewer;
    const win = doc?.defaultView;
    this.unresolvedTableCount = 0;
    if (!doc || !viewer || !win || this.fixedLayout) return unresolved;
    if (
      viewer.classList.contains("fullpage-image") ||
      viewer.classList.contains("pure-image-page")
    ) {
      return unresolved;
    }

    const planned: Array<{ table: HTMLTableElement; writes: ContentFitWrite[] }> = [];
    for (const table of Array.from(viewer.querySelectorAll("table")) as HTMLTableElement[]) {
      if (!table.isConnected || table.parentElement?.closest("table")) continue;
      if (table.closest(".illus, .kuchie, .cover, .duokan-image-fullscreen")) continue;
      const cs = win.getComputedStyle(table);
      if (!/^(?:table|inline-table)$/u.test(cs.display.trim().toLowerCase())) continue;
      if (/^(?:absolute|fixed)$/u.test(cs.position.trim().toLowerCase())) continue;
      if (cs.transform.trim().toLowerCase() !== "none" || cs.writingMode !== "horizontal-tb") continue;
      const rects = Array.from(table.getClientRects()).filter((rect) => rect.width > 0);
      if (rects.length === 0) continue;
      const leaf = this.contentLeafFor(this.leafAnchorFragment(this.axisClientRect(rects[0]), cs.float));
      if (!leaf) continue;
      const budget = this.inlineBudgetFor(table, leaf, win);
      const plan = planTableWidth(rects[0].width, budget);
      const writes: ContentFitWrite[] = [];
      if (plan.kind === "constrain") {
        const boxSizing: BoxSizing = cs.boxSizing === "border-box" ? "border-box" : "content-box";
        const cssWidth = tableFitCssWidth(plan.borderBoxWidth, horizontalPaddingBorder(cs), boxSizing);
        const properties: Array<[string, number | string]> = [["width", cssWidth]];
        if (clampMinDimensionCss(cs.minWidth ?? "", cssWidth, "zero") !== null) {
          properties.push(["min-width", 0]);
        }
        writes.push({ el: table, properties });
      }
      this.planWrapperWrites(table, leaf, win, doc, writes);
      if (writes.length > 0) planned.push({ table, writes });
    }
    if (planned.length === 0) return unresolved;

    // 批量写、批量量：每一轮只触发一次布局。
    const attempts = planned.map(({ table, writes }) => ({ table, fixes: writeContentFitStyles(writes) }));
    const overflowing = attempts.filter(({ table }) => !this.tableFitsCurrentLeaves(table));
    for (const attempt of overflowing) {
      attempt.fixes.push(...writeContentFitStyles([{ el: attempt.table, properties: [["overflow-wrap", "anywhere"]] }]));
    }
    const kept: ContentFitFix[] = [];
    for (const attempt of attempts) {
      if (!overflowing.includes(attempt) || this.tableFitsCurrentLeaves(attempt.table)) {
        kept.push(...attempt.fixes);
      } else {
        restoreContentFitStyles(attempt.fixes);
        unresolved.add(attempt.table);
      }
    }
    this.unresolvedTableCount = unresolved.size;
    this.containedTableFixes = kept;
    return unresolved;
  }

  /** 收窄后的二次检查：每个表格片段、各单元格都在自己所在的叶内，单元格无内容溢出。 */
  private tableFitsCurrentLeaves(table: HTMLTableElement): boolean {
    const tableFragments = Array.from(table.getClientRects())
      .filter((rect) => rect.width > 0)
      .map((rect) => this.axisClientRect(rect))
      .sort((a, b) => a.left - b.left);
    if (tableFragments.length === 0) return false;
    const leaves = tableFragments.map((fragment) => this.contentLeafFor(fragment));
    if (leaves.some((leaf) => !leaf)) return false;
    if (!tableFragments.every((fragment, i) => tableFitsInlineBounds(leaves[i]!, [fragment]))) return false;
    for (const row of Array.from(table.rows)) {
      for (const cell of Array.from(row.cells)) {
        if (cell.scrollWidth > cell.clientWidth + 1) return false;
        for (const raw of Array.from(cell.getClientRects())) {
          if (!(raw.width > 0)) continue;
          const rect = this.axisClientRect(raw);
          // 单元格归属于左缘不超过它的最后一个表格片段（即它所在的叶）。
          let owner = 0;
          for (let i = 1; i < tableFragments.length; i++) {
            if (tableFragments[i].left <= rect.left + 0.5) owner = i;
          }
          if (!tableFitsInlineBounds(leaves[owner]!, [rect])) return false;
        }
      }
    }
    return true;
  }

  private restoreBookMargins(): void {
    for (const fix of this.marginFixes) {
      fix.el.removeAttribute("data-reader-margin-fixed");
      restoreInlineStyleProperty(fix.el.style, "margin-left", fix.left);
      restoreInlineStyleProperty(fix.el.style, "margin-right", fix.right);
      if (fix.maxWidth) {
        restoreInlineStyleProperty(fix.el.style, "max-width", fix.maxWidth);
      }
    }
    this.marginFixes = [];
  }

  private applyBookMargins(): void {
    const doc = this.contentDoc;
    const viewer = this.viewer;
    if (!doc || !viewer || !doc.defaultView) return;
    const win = doc.defaultView;
    // applyFitContentFix 先于本阶段执行；记录原始 fit-content 意图，避免
    // inline 40rem 写回后丢失“无 margin 时左对齐正文列”的既有语义。
    const fitContentElements = new Set(this.fitContentFixes.map((fix) => fix.el));

    const readerSheet = Array.from(doc.styleSheets).find(
      (s) => (s.ownerNode as Element | null)?.getAttribute?.("data-reader") === "overrides"
    );
    const candidates = Array.from(viewer.children).filter(
      (c): c is HTMLElement =>
        c.nodeType === 1 &&
        (c as HTMLElement).getAttribute?.("data-reader-centered-title") !== "1" &&
        !c.classList.contains("illus") &&
        !c.classList.contains("kuchie") &&
        !c.classList.contains("cover") &&
        !c.classList.contains("duokan-image-fullscreen")
    );
    if (
      candidates.length === 0 ||
      viewer.classList.contains("fullpage-image") ||
      viewer.classList.contains("pure-image-page")
    ) return;
    const candidateSet = new Set(candidates);

    // 先暂时移除 L3 auto margin，再读取“作者/用户最终获胜的级联”。
    // getComputedStyle 会把百分比解析成 px，必须优先用 Typed OM 保留
    // 70% / calc(...%) 这类指定值；旧 WebView 才回退到 CSSOM 扫描。
    // 注意：多栏里元素若跨列碎片，getBoundingClientRect().width 会把碎片
    // 并成一个超宽矩形，必须用 computed width。
    const widths = new Map<HTMLElement, number>();
    const maxWidths = new Map<HTMLElement, string>();
    const percentageMargins = new Map<
      HTMLElement,
      {
        percentage: boolean | undefined;
        maxWidth?: InlineStyleValue;
        relaxedReaderMaxWidth: boolean;
      }
    >();
    const authoredHorizontalMargins = new Map<HTMLElement, AuthoredHorizontalMarginResult>();
    const authoredSizingIntents = new Map<HTMLElement, AuthoredSizingIntentResult>();
    const symmetricPercentageInsets = new Map<HTMLElement, { left: number; right: number; maxWidth: number }>();
    const contentBoxBudgetFixes: Array<{
      el: HTMLElement;
      containerWidth: number;
      marginLeft: number;
      marginRight: number;
      boxSizing: BoxSizing;
      paddingBorderWidth: number;
    }> = [];
    const restoreReaderMargins = readerSheet
      ? this.disableReaderTopMarginRules(readerSheet)
      : () => {};
    try {
      // Single style flush after disabling L3 reader-top auto margins, replacing per-element offsetWidth reads.
      void viewer.offsetWidth;
      const ruleIndex = buildBookMarginRuleIndex(doc);
      const viewerCs = win.getComputedStyle(viewer);
      const viewerContentWidth = resolveBlockContainingContentWidth(
        this.viewer,
        this.scrollMode,
        this.effectiveColumnWidth,
        this.contentDoc,
        viewer,
        viewerCs,
      );
      const parentWidthFor = (parent: HTMLElement | null): { cs: CSSStyleDeclaration | null; width: number } => {
        if (!parent || parent === viewer) return { cs: viewerCs, width: viewerContentWidth };
        const cs = win.getComputedStyle(parent);
        return {
          cs,
          width: resolveBlockContainingContentWidth(
            this.viewer,
            this.scrollMode,
            this.effectiveColumnWidth,
            this.contentDoc,
            parent,
            cs,
          ),
        };
      };

      // Pass 1A: Pure READ across all candidates (zero inline style mutations).
      const pass1Styles = new Map<HTMLElement, CSSStyleDeclaration>();
      const relaxedMaxWidthEls: HTMLElement[] = [];
      for (const el of candidates) {
        const cs = win.getComputedStyle(el);
        pass1Styles.set(el, cs);
        maxWidths.set(el, cs.maxWidth);

        const typedPercentage = hasComputedPercentageHorizontalMargin(el);
        const percentage =
          typedPercentage ??
          (hasPercentageHorizontalMargin(el.style) ||
            ruleIndex.hasPercentageMarginInRules(el));
        const marginProbe: {
          percentage: boolean | undefined;
          maxWidth?: InlineStyleValue;
          relaxedReaderMaxWidth: boolean;
        } = { percentage, relaxedReaderMaxWidth: false };

        // 水平百分比 margin 是相对包含块的页面布局。若作者没有自己的 inline
        // max-width，先记录下来批量解除 L3 的 40rem 默认值，避免循环内读写交错。
        if (percentage === true) {
          const { width: parentWidth } = parentWidthFor(el.parentElement);
          const symmetric = isSymmetricHorizontalMargin(cs.marginLeft, cs.marginRight);
          const insets = symmetric ? getReaderAutoBlockInsets({
            heading: /^h[1-6]$/iu.test(el.localName),
            percentage, authoredSizing: ruleIndex.hasAuthoredSizingIntent(el),
            float: cs.float, display: cs.display, position: cs.position, writingMode: cs.writingMode,
            parentWidth, contentWidth: TEXT_MEASURE.maxEm * this.settings.fontSizePx,
            marginLeft: parseFloat(cs.marginLeft), marginRight: parseFloat(cs.marginRight),
            borderBoxExtra: Math.max(0, getBorderBoxWidth(cs) - parseFloat(cs.width)),
          }) : null;
          if (insets) symmetricPercentageInsets.set(el, insets);
          const maxWidth = snapshotInlineStyleProperty(el.style, "max-width");
          const relaxedReaderMaxWidth = !insets && maxWidth.value === "";
          marginProbe.maxWidth = maxWidth;
          marginProbe.relaxedReaderMaxWidth = relaxedReaderMaxWidth;
          if (relaxedReaderMaxWidth) relaxedMaxWidthEls.push(el);
        }
        percentageMargins.set(el, marginProbe);
      }

      // Pass 1B: Batched max-width relaxation ONLY for percentage-margin candidates (usually 0).
      if (relaxedMaxWidthEls.length > 0) {
        for (const el of relaxedMaxWidthEls) {
          el.style.setProperty("max-width", "none");
        }
        void viewer.offsetWidth;
        for (const el of relaxedMaxWidthEls) {
          pass1Styles.set(el, win.getComputedStyle(el));
        }
      }

      // Pass 1C: Pure READ of authored margin/sizing sources and default content-box budget.
      const measureWidth = TEXT_MEASURE.maxEm * this.settings.fontSizePx;
      for (const el of candidates) {
        const cs = pass1Styles.get(el)!;
        const percentage = percentageMargins.get(el)?.percentage;

        if (shouldProbeAuthoredHorizontalMargin(percentage, cs.marginLeft, cs.marginRight)) {
          authoredHorizontalMargins.set(el, ruleIndex.hasAuthoredHorizontalMargin(el));
          if (
            isSymmetricHorizontalMargin(cs.marginLeft, cs.marginRight) ||
            Array.from(el.children).some((child) => /^(?:block|flow-root|flex|grid|table|list-item)$/u.test(win.getComputedStyle(child).display))
          ) {
            authoredSizingIntents.set(el, ruleIndex.hasAuthoredSizingIntent(el));
          }
        }

        const borderBoxW = getBorderBoxWidth(cs);
        widths.set(el, borderBoxW > 0 ? borderBoxW : el.getBoundingClientRect().width);

        const { width: containerWidth } = parentWidthFor(el.parentElement);
        const measure = Math.min(containerWidth, measureWidth);
        const contentWidthPx = Number.parseFloat(cs.width);
        const paddingBorderWidth =
          (parseFloat(cs.paddingLeft) || 0) +
          (parseFloat(cs.paddingRight) || 0) +
          (parseFloat(cs.borderLeftWidth) || 0) +
          (parseFloat(cs.borderRightWidth) || 0);
        const fullpage =
          el.classList.contains("illus") ||
          el.classList.contains("kuchie") ||
          el.classList.contains("cover") ||
          el.classList.contains("duokan-image-fullscreen");
        const tag = el.localName.toLowerCase();
        const horizontalMarginFree =
          !isMeaningfulHorizontalMargin(cs.marginLeft) &&
          !isMeaningfulHorizontalMargin(cs.marginRight);
        if (
          !this.fixedLayout &&
          el.classList.contains("reader-top") &&
          !fullpage &&
          horizontalMarginFree &&
          tag !== "img" &&
          tag !== "image" &&
          tag !== "svg" &&
          tag !== "video" &&
          tag !== "audio" &&
          tag !== "canvas" &&
          cs.float.trim().toLowerCase() === "none" &&
          /^(?:static|relative)$/u.test(cs.position.trim().toLowerCase()) &&
          cs.writingMode.trim().toLowerCase() === "horizontal-tb" &&
          /^(?:block|flow-root)$/u.test(cs.display.trim().toLowerCase()) &&
          percentage !== true &&
          cs.boxSizing === "content-box" &&
          paddingBorderWidth > 0.5 &&
          Number.isFinite(contentWidthPx) &&
          contentWidthPx <= measure + 0.5 &&
          borderBoxW > measure + 0.5 &&
          !/(?:fit-content|max-content)/u.test(cs.maxWidth)
        ) {
          if (ruleIndex.hasAuthoredSizingIntent(el) === false) {
            contentBoxBudgetFixes.push({
              el,
              containerWidth,
              marginLeft: parseFloat(cs.marginLeft) || 0,
              marginRight: parseFloat(cs.marginRight) || 0,
              boxSizing: "content-box",
              paddingBorderWidth,
            });
          }
        }
      }

      // 一次集中写回上述默认版心预算修正；随后继续现有边距判定。
      if (contentBoxBudgetFixes.length > 0) {
        for (const fix of contentBoxBudgetFixes) {
          const plan = planAutoBlockBox({
            containerWidth: fix.containerWidth,
            measureWidth,
            marginLeft: fix.marginLeft,
            marginRight: fix.marginRight,
            boxSizing: fix.boxSizing,
            paddingBorderWidth: fix.paddingBorderWidth,
          });
          this.marginFixes.push({
            el: fix.el,
            left: snapshotInlineStyleProperty(fix.el.style, "margin-left"),
            right: snapshotInlineStyleProperty(fix.el.style, "margin-right"),
            maxWidth: snapshotInlineStyleProperty(fix.el.style, "max-width"),
          });
          fix.el.setAttribute("data-reader-margin-fixed", "1");
          fix.el.style.setProperty("max-width", `${plan.maxWidth}px`);
          fix.el.style.setProperty("margin-left", `${plan.marginLeft}px`, "important");
          fix.el.style.setProperty("margin-right", `${plan.marginRight}px`, "important");
        }
        void viewer.offsetWidth;
      }

      const preserveFloatLayout = (el: HTMLElement, leftValue: string, rightValue: string): void => {
        const toPx = (value: string): string => {
          const parsed = Number.parseFloat(value);
          return Number.isFinite(parsed) ? `${parsed}px` : "0px";
        };
        this.floatLayoutFixes.push({
          el,
          left: snapshotInlineStyleProperty(el.style, "margin-left"),
          right: snapshotInlineStyleProperty(el.style, "margin-right"),
          width: snapshotInlineStyleProperty(el.style, "width"),
          maxWidth: snapshotInlineStyleProperty(el.style, "max-width"),
        });
        el.setAttribute("data-reader-float-layout-fixed", "1");
        el.style.setProperty("margin-left", toPx(leftValue), "important");
        el.style.setProperty("margin-right", toPx(rightValue), "important");
      };

      // C-31 must inspect the complete direct-child sequence rather than the
      // filtered candidate list: an excluded fullscreen element or any normal
      // block between two floats is a real sibling boundary and must end the
      // percentage grid group.
      const reusePass1Styles = contentBoxBudgetFixes.length === 0;
      const groupEntries: PercentageFloatGroupEntry[] = Array.from(viewer.children).map((child) => {
        const el = child as HTMLElement;
        const cs = (reusePass1Styles ? pass1Styles.get(el) : undefined) ?? win.getComputedStyle(el);
        const fullpage =
          el.classList.contains("illus") ||
          el.classList.contains("kuchie") ||
          el.classList.contains("cover") ||
          el.classList.contains("duokan-image-fullscreen");
        const eligible = candidateSet.has(el) && !fullpage;
        const isFloat = /^(?:left|right)$/u.test(cs.float.trim().toLowerCase());
        return {
          eligible,
          readerTop: el.classList.contains("reader-top"),
          float: cs.float,
          clear: cs.clear,
          percentageWidth:
            eligible && isFloat
              ? getAuthoredPercentageWidth(el, doc)
              : null,
          marginLeft: cs.marginLeft,
          marginRight: cs.marginRight,
          position: cs.position,
          writingMode: cs.writingMode,
          direction: cs.direction,
          authorFullWidthIntent: eligible && isFloat ? ruleIndex.hasAuthorFullWidthIntent(el) : false,
          percentageMargin: percentageMargins.get(el)?.percentage,
        };
      });
      const percentageFloatGroupMembers = new Set<HTMLElement>();
      getPercentageFloatGroupMembers(groupEntries).forEach((member, index) => {
        if (member) percentageFloatGroupMembers.add(viewer.children[index] as HTMLElement);
      });
      const safePercentageFloatGroupMembers = new Set<HTMLElement>();
      getSafePercentageFloatGroupMembers(groupEntries).forEach((member, index) => {
        if (member) safePercentageFloatGroupMembers.add(viewer.children[index] as HTMLElement);
      });

      // Stage 2: process each safe complete percentage group as one layout
      // unit. No wrapper is inserted; only existing direct children receive
      // temporary inline width/margin declarations.
      const groupEntriesByElement = new Map<HTMLElement, PercentageFloatGroupEntry>();
      groupEntries.forEach((entry, index) => {
        groupEntriesByElement.set(viewer.children[index] as HTMLElement, entry);
      });
      const children = Array.from(viewer.children) as HTMLElement[];
      let hadStage2FloatWrites = false;
      let groupIndex = 0;
      while (groupIndex < children.length) {
        const first = children[groupIndex];
        if (!percentageFloatGroupMembers.has(first)) {
          groupIndex += 1;
          continue;
        }
        const members: HTMLElement[] = [];
        while (
          groupIndex < children.length &&
          percentageFloatGroupMembers.has(children[groupIndex])
        ) {
          members.push(children[groupIndex++]);
        }
        if (!members.every((member) => safePercentageFloatGroupMembers.has(member))) continue;

        const firstEntry = groupEntriesByElement.get(members[0]);
        if (!firstEntry) continue;
        const { width: parentW } = parentWidthFor(members[0].parentElement);
        const contentWidth = measureWidth;
        const targetWidths = getPercentageFloatGroupTargetWidths(
          members.map((member) => groupEntriesByElement.get(member)?.percentageWidth ?? NaN),
          parentW,
          contentWidth
        );
        if (!targetWidths) continue;
        const inset = Math.max(0, (parentW - Math.min(parentW, contentWidth)) / 2);
        const originalMargins = members.map((member) => {
          const cs = win.getComputedStyle(member);
          return { left: cs.marginLeft, right: cs.marginRight };
        });
        const snapshotStart = this.floatLayoutFixes.length;
        const floatDirection = firstEntry.float.trim().toLowerCase();
        members.forEach((member, index) => {
          const snapshot = {
            el: member,
            left: snapshotInlineStyleProperty(member.style, "margin-left"),
            right: snapshotInlineStyleProperty(member.style, "margin-right"),
            width: snapshotInlineStyleProperty(member.style, "width"),
            maxWidth: snapshotInlineStyleProperty(member.style, "max-width"),
          };
          this.floatLayoutFixes.push(snapshot);
          member.setAttribute("data-reader-float-layout-fixed", "1");
          member.style.setProperty("width", `${targetWidths[index]}px`, "important");
          const sideInset = index === 0 ? inset : 0;
          member.style.setProperty(
            "margin-left",
            `${floatDirection === "left" ? sideInset : 0}px`,
            "important"
          );
          member.style.setProperty(
            "margin-right",
            `${floatDirection === "right" ? sideInset : 0}px`,
            "important"
          );
        });
        hadStage2FloatWrites = true;
        void viewer.offsetWidth;
        const viewerRect = viewer.getBoundingClientRect();
        let viewerPaddingLeft = 0;
        try {
          viewerPaddingLeft = parseFloat(doc.defaultView?.getComputedStyle(viewer).paddingLeft ?? "") || 0;
        } catch {
          viewerPaddingLeft = 0;
        }
        const rects = members.map((member) =>
          Array.from(member.getClientRects()).map((rect) => ({
            left: this.axisClientRect(rect).left,
            right: this.axisClientRect(rect).right,
            top: rect.top,
            width: rect.width,
          }))
        );
        const validGeometry = isPercentageFloatGroupGeometryValid({
          rects,
          viewerLeft: this.flowProgression === "rtl" ? this.axisContentOrigin() : viewerRect.left + (viewer.clientLeft || 0) + viewerPaddingLeft,
          scrollLeft: this.readPagedScroll(),
          step: this.step,
          parentWidth: parentW,
          contentWidth,
        });
        if (!validGeometry) {
          for (let index = snapshotStart; index < this.floatLayoutFixes.length; index += 1) {
            const fix = this.floatLayoutFixes[index];
            fix.el.removeAttribute("data-reader-float-layout-fixed");
            restoreInlineStyleProperty(fix.el.style, "margin-left", fix.left);
            restoreInlineStyleProperty(fix.el.style, "margin-right", fix.right);
            restoreInlineStyleProperty(fix.el.style, "width", fix.width);
            restoreInlineStyleProperty(fix.el.style, "max-width", fix.maxWidth);
          }
          this.floatLayoutFixes.splice(snapshotStart);
          // Keep the Stage 1 firewall in place after a failed group trial.
          members.forEach((member, index) =>
            preserveFloatLayout(member, originalMargins[index].left, originalMargins[index].right)
          );
        }
      }
      if (hadStage2FloatWrites) void viewer.offsetWidth;

      // Pass 2 READ PHASE: decide all layout fixes while DOM is clean (zero style mutations in loop).
      interface PendingMarginWrite {
        readonly el: HTMLElement;
        readonly marginLeft?: string;
        readonly marginRight?: string;
        readonly maxWidth?: string;
        readonly maxWidthPriority?: string;
        readonly preRelaxedMaxWidth?: InlineStyleValue;
        readonly trackMaxWidth?: boolean;
      }
      const pendingMaxWidthRestores: Array<{ el: HTMLElement; maxWidth: InlineStyleValue }> = [];
      const pendingFloatWrites: Array<{ el: HTMLElement; left: string; right: string }> = [];
      const pendingMarginWrites: PendingMarginWrite[] = [];
      const autoMarginBatch = createAutoMarginBatch();
      const canReusePass1InPass2 = reusePass1Styles && !hadStage2FloatWrites;

      for (const el of candidates) {
        if (
          el.hasAttribute("data-reader-margin-fixed") ||
          el.hasAttribute("data-reader-float-layout-fixed")
        ) continue;
        const cs = (canReusePass1InPass2 ? pass1Styles.get(el) : undefined) ?? win.getComputedStyle(el);
        const left = cs.marginLeft;
        const right = cs.marginRight;
        const { cs: parentCs, width: parentW } = parentWidthFor(el.parentElement);
        const width = widths.get(el) ?? el.getBoundingClientRect().width;
        const meaningful = isMeaningfulHorizontalMargin;
        const originalMaxWidth = maxWidths.get(el) ?? "";
        const hadFitContent =
          fitContentElements.has(el) || /(?:fit-content|max-content)/.test(originalMaxWidth);
        const percentage = percentageMargins.get(el);
        const fullpage =
          el.classList.contains("illus") ||
          el.classList.contains("kuchie") ||
          el.classList.contains("cover") ||
          el.classList.contains("duokan-image-fullscreen");
        const isTopFloat =
          el.classList.contains("reader-top") && /^(?:left|right)$/u.test(cs.float.trim().toLowerCase());

        if (isTopFloat) {
          const floatGroupMember = percentageFloatGroupMembers.has(el);
          const floatMargins = floatGroupMember
            ? null
            : getReaderTopFloatLayoutMargins({
                readerTop: true,
                float: cs.float,
                fullpage,
                parentWidth: parentW,
                width,
                contentWidth: measureWidth,
                marginLeft: left,
                marginRight: right,
                authorFullWidthIntent:
                  groupEntriesByElement.get(el)?.authorFullWidthIntent ??
                  ruleIndex.hasAuthorFullWidthIntent(el),
                authoredHorizontalMargin: authoredHorizontalMargins.get(el),
                percentageMargin: percentage?.percentage,
                position: cs.position,
                writingMode: cs.writingMode,
                parentWritingMode: parentCs?.writingMode,
                direction: cs.direction,
              });
          if (floatMargins) {
            pendingFloatWrites.push({ el, left: `${floatMargins.left}px`, right: `${floatMargins.right}px` });
          } else if (floatGroupMember || !fullpage) {
            pendingFloatWrites.push({ el, left, right });
          }
          continue;
        }

        if (isPercentageMarginLayout(percentage?.percentage === true, left, right)) {
          const insets = symmetricPercentageInsets.get(el);
          const ml = parseFloat(left) || 0;
          const mr = parseFloat(right) || 0;
          pendingMarginWrites.push({
            el,
            marginLeft: `${insets?.left ?? ml}px`,
            marginRight: `${insets?.right ?? mr}px`,
            maxWidth: insets ? `${insets.maxWidth}px` : undefined,
            preRelaxedMaxWidth: insets || percentage?.relaxedReaderMaxWidth ? percentage?.maxWidth : undefined,
            trackMaxWidth: Boolean(insets || percentage?.relaxedReaderMaxWidth),
          });
          continue;
        }

        let relaxedMaxWidthSnapshot: InlineStyleValue | undefined;
        if (percentage?.relaxedReaderMaxWidth && percentage.maxWidth) {
          pendingMaxWidthRestores.push({ el, maxWidth: percentage.maxWidth });
          relaxedMaxWidthSnapshot = percentage.maxWidth;
        }

        if (
          !meaningful(left) &&
          !meaningful(right) &&
          hadFitContent
        ) {
          const desiredLeft = Math.max(0, (parentW - measureWidth) / 2);
          pendingMarginWrites.push({
            el,
            marginLeft: `${desiredLeft}px`,
            marginRight: `${Math.max(0, parentW - desiredLeft - width)}px`,
          });
          continue;
        }

        const uaMargins = !hadFitContent && authoredHorizontalMargins.get(el) === false
          ? readComputedHorizontalMarginSpecifiedValues(el)
          : undefined;
        const uaSymmetricMaxWidth =
          !hadFitContent
            ? getReaderTopUaSymmetricInsetMaxWidth({
                readerTop: el.classList.contains("reader-top"),
                authoredHorizontalMargin: authoredHorizontalMargins.get(el),
                float: cs.float,
                fullpage,
                percentageMargin: percentage?.percentage,
                parentWidth: parentW,
                borderBoxWidth: width,
                cssWidth: Number.parseFloat(cs.width),
                boxSizing: cs.boxSizing,
                marginLeft: uaMargins?.left ?? left,
                marginRight: uaMargins?.right ?? right,
              })
            : null;
        if (uaSymmetricMaxWidth !== null) {
          pendingMarginWrites.push({
            el,
            maxWidth: `${uaSymmetricMaxWidth}px`,
            maxWidthPriority: "important",
            preRelaxedMaxWidth: relaxedMaxWidthSnapshot,
            trackMaxWidth: true,
          });
          continue;
        }

        if (
          shouldKeepCenteredAuthorMargins({
            readerTop: el.classList.contains("reader-top"),
            float: cs.float,
            writingMode: cs.writingMode,
            fullpage,
            intrinsicSize: hadFitContent,
            percentageMargin: percentage?.percentage,
            authoredHorizontalMargin: authoredHorizontalMargins.get(el),
            authoredSizingIntent: authoredSizingIntents.get(el),
            textAlign: cs.textAlign,
            marginLeft: left,
            marginRight: right,
          })
        ) {
          continue;
        }

        if (!meaningful(left) && !meaningful(right)) {
          if (
            !viewer.classList.contains("fullpage-image") &&
            !viewer.classList.contains("pure-image-page") &&
            shouldRestoreReaderTopAutoMargin({
              readerTop: el.classList.contains("reader-top"),
              float: cs.float,
              display: cs.display,
              position: cs.position,
              writingMode: cs.writingMode,
              fullpage: fullpage || viewer.classList.contains("fullpage-image") || viewer.classList.contains("pure-image-page"),
              percentageMargin: percentage?.percentage,
              borderBoxWidth: width,
              contentWidth: Math.min(parentW, measureWidth),
            })
          ) {
            autoMarginBatch.add(el);
          }
          continue;
        }

        const blockInsets = authoredHorizontalMargins.get(el) === true ? getReaderAutoBlockInsets({
          heading: /^h[1-6]$/iu.test(el.localName),
          groupedBlockContent: Array.from(el.children).some((child) =>
            /^(?:block|flow-root|flex|grid|table|list-item)$/u.test(win.getComputedStyle(child).display)),
          percentage: percentage?.percentage, authoredSizing: authoredSizingIntents.get(el),
          float: cs.float, display: cs.display, position: cs.position, writingMode: cs.writingMode,
          parentWidth: parentW, contentWidth: measureWidth,
          marginLeft: parseFloat(left), marginRight: parseFloat(right),
          borderBoxExtra: Math.max(0, width - parseFloat(cs.width)),
        }) : null;
        if (blockInsets) {
          pendingMarginWrites.push({
            el,
            marginLeft: `${blockInsets.left}px`,
            marginRight: `${blockInsets.right}px`,
            maxWidth: `${blockInsets.maxWidth}px`,
            preRelaxedMaxWidth: relaxedMaxWidthSnapshot,
            trackMaxWidth: true,
          });
          continue;
        }

        if (!shouldApplyBookMarginCompensation(authoredHorizontalMargins.get(el))) {
          continue;
        }

        const ml = parseFloat(left) || 0;
        const mr = parseFloat(right) || 0;

        const heading = /^h[1-6]$/iu.test(el.localName);
        if (
          !this.fixedLayout &&
          heading &&
          el.classList.contains("reader-top") &&
          !fullpage &&
          cs.textAlign.trim().toLowerCase() !== "center" &&
          cs.float.trim().toLowerCase() === "none" &&
          /^(?:static|relative)$/u.test(cs.position.trim().toLowerCase()) &&
          cs.writingMode.trim().toLowerCase() === "horizontal-tb" &&
          /^(?:block|flow-root)$/u.test(cs.display.trim().toLowerCase()) &&
          percentage?.percentage === false &&
          !hadFitContent &&
          authoredSizingIntents.get(el) === false
        ) {
          if (parentW <= measureWidth + 0.5) {
            const typedMargins = readComputedHorizontalMarginSpecifiedValues(el);
            const typedLeft = typedMargins?.left;
            const typedRight = typedMargins?.right;
            if (
              resolvedMarginKind(typedLeft) === "length" &&
              resolvedMarginKind(typedRight) === "length"
            ) {
              const typedMl = Number.parseFloat(typedLeft as string);
              const typedMr = Number.parseFloat(typedRight as string);
              if (
                Number.isFinite(typedMl) &&
                Number.isFinite(typedMr) &&
                typedMl >= 0 &&
                typedMr >= 0 &&
                typedMl + typedMr > 0 &&
                typedMl + typedMr < measureWidth
              ) {
                const paddingBorderWidth =
                  (parseFloat(cs.paddingLeft) || 0) +
                  (parseFloat(cs.paddingRight) || 0) +
                  (parseFloat(cs.borderLeftWidth) || 0) +
                  (parseFloat(cs.borderRightWidth) || 0);
                const plan = planAutoBlockBox({
                  containerWidth: parentW,
                  measureWidth,
                  marginLeft: typedMl,
                  marginRight: typedMr,
                  boxSizing: cs.boxSizing === "border-box" ? "border-box" : "content-box",
                  paddingBorderWidth,
                });
                if (plan.maxWidth > 0) {
                  pendingMarginWrites.push({
                    el,
                    marginLeft: `${plan.marginLeft}px`,
                    marginRight: `${plan.marginRight}px`,
                    maxWidth: `${plan.maxWidth}px`,
                    preRelaxedMaxWidth: relaxedMaxWidthSnapshot,
                    trackMaxWidth: true,
                  });
                  continue;
                }
              }
            }
          }
        }

        if (
          isAutoLikeHorizontalMargin({
            parentWidth: parentW,
            width,
            marginLeft: ml,
            marginRight: mr,
          })
        ) {
          continue;
        }

        if (shouldKeepSymmetricMarginsCentered(left, right, hadFitContent)) continue;

        if (
          percentage?.percentage === undefined &&
          shouldKeepContainingBlockMarginsWhenBaseWouldOverflow({
            parentWidth: parentW,
            width,
            marginLeft: ml,
            marginRight: mr,
          })
        ) {
          pendingMarginWrites.push({
            el,
            marginLeft: `${ml}px`,
            marginRight: `${mr}px`,
          });
          continue;
        }

        if (ml <= 0 && mr <= 0) continue;
        const { left: desiredLeft, right: desiredRight } = planColumnIndentMargins({
          parentWidth: parentW,
          width,
          marginLeft: ml,
          marginRight: mr,
        });

        pendingMarginWrites.push({
          el,
          marginLeft: `${desiredLeft}px`,
          marginRight: `${desiredRight}px`,
        });
      }

      // Pass 2 WRITE PHASE: flush all collected mutations in one tight pass with zero layout reads.
      for (const item of pendingMaxWidthRestores) {
        restoreInlineStyleProperty(item.el.style, "max-width", item.maxWidth);
      }
      for (const item of pendingFloatWrites) {
        preserveFloatLayout(item.el, item.left, item.right);
      }
      for (const item of pendingMarginWrites) {
        this.marginFixes.push({
          el: item.el,
          left: snapshotInlineStyleProperty(item.el.style, "margin-left"),
          right: snapshotInlineStyleProperty(item.el.style, "margin-right"),
          maxWidth: item.trackMaxWidth
            ? (item.preRelaxedMaxWidth ?? snapshotInlineStyleProperty(item.el.style, "max-width"))
            : undefined,
        });
        item.el.setAttribute("data-reader-margin-fixed", "1");
        if (item.maxWidth !== undefined) {
          if (item.maxWidthPriority) {
            item.el.style.setProperty("max-width", item.maxWidth, item.maxWidthPriority);
          } else {
            item.el.style.setProperty("max-width", item.maxWidth);
          }
        }
        if (item.marginLeft !== undefined) {
          item.el.style.setProperty("margin-left", item.marginLeft, "important");
        }
        if (item.marginRight !== undefined) {
          item.el.style.setProperty("margin-right", item.marginRight, "important");
        }
      }
      autoMarginBatch.flush((fix) => this.marginFixes.push(fix));
    } finally {
      restoreReaderMargins();
    }
  }

  private disableReaderTopMarginRules(sheet: CSSStyleSheet): () => void {
    const saved: Array<{
      style: CSSStyleDeclaration;
      left: string;
      leftPriority: string;
      right: string;
      rightPriority: string;
    }> = [];
    for (const rule of Array.from(sheet.cssRules)) {
      if (rule.type !== CSSRule.STYLE_RULE) continue;
      const style = (rule as CSSStyleRule).style;
      const selector = (rule as CSSStyleRule).selectorText ?? "";
      if (!selector.includes("reader-top")) continue;
      if (style.marginLeft !== "auto" && style.marginRight !== "auto") continue;
      saved.push({
        style,
        left: style.getPropertyValue("margin-left"),
        leftPriority: style.getPropertyPriority("margin-left"),
        right: style.getPropertyValue("margin-right"),
        rightPriority: style.getPropertyPriority("margin-right"),
      });
      style.removeProperty("margin-left");
      style.removeProperty("margin-right");
    }
    return () => {
      for (const item of saved) {
        item.style.setProperty("margin-left", item.left, item.leftPriority);
        item.style.setProperty("margin-right", item.right, item.rightPriority);
      }
    };
  }

  private restoreFitContentFix(): void {
    for (const fix of this.fitContentFixes) {
      fix.el.style.setProperty("max-width", fix.maxWidth);
    }
    this.fitContentFixes = [];
  }

  private applyFitContentFix(): void {
    const doc = this.contentDoc;
    const viewer = this.viewer;
    if (!doc || !viewer || !doc.defaultView) return;
    if (!documentMayHaveFitContent(doc, viewer)) return;
    const win = doc.defaultView;
    // Phase 1: Pure READ (no inline max-width writes inside loop).
    const matched: HTMLElement[] = [];
    for (const el of Array.from(viewer.querySelectorAll("*")) as HTMLElement[]) {
      if (el.closest(".illus, .kuchie, .cover, .duokan-image-fullscreen")) {
        continue;
      }
      const mw = win.getComputedStyle(el).maxWidth;
      if (!mw.includes("fit-content")) continue;
      matched.push(el);
    }
    // Phase 2: Batched WRITE.
    for (const el of matched) {
      this.fitContentFixes.push({ el, maxWidth: el.style.maxWidth });
      el.style.setProperty("max-width", `${TEXT_MEASURE.maxEm}rem`);
    }
  }

  private restoreFloatLayoutFixes(): void {
    for (const fix of this.floatLayoutFixes) {
      fix.el.removeAttribute("data-reader-float-layout-fixed");
      restoreInlineStyleProperty(fix.el.style, "margin-left", fix.left);
      restoreInlineStyleProperty(fix.el.style, "margin-right", fix.right);
      restoreInlineStyleProperty(fix.el.style, "width", fix.width);
      restoreInlineStyleProperty(fix.el.style, "max-width", fix.maxWidth);
    }
    this.floatLayoutFixes = [];
  }

  private restoreInlineBoxFixes(): void {
    for (const fix of this.inlineClipFixes ?? []) {
      restoreInlineStyleProperty(fix.el.style, "overflow-x", fix.overflowX);
    }
    this.inlineClipFixes = [];
    for (const fix of this.inlineBoxFixes) {
      // The marker is only a per-measure guard.  It must not survive the
      // restore phase or a later resize/reflow would skip the candidate.
      fix.el.removeAttribute("data-reader-inline-box-fixed");
      restoreInlineStyleProperty(fix.el.style, "display", fix.display);
      restoreInlineStyleProperty(fix.el.style, "text-indent", fix.textIndent);
    }
    this.inlineBoxFixes = [];
  }

  private applyInlineBoxOverflowFix(): void {
    const doc = this.contentDoc;
    const viewer = this.viewer;
    if (!doc || !viewer || !doc.defaultView) return;
    const win = doc.defaultView;
    const epsilon = 0.5;

    const isExcludedSemanticNode = (el: HTMLElement): boolean => {
      const tag = el.tagName.toLowerCase();
      if (tag === "a" || tag === "ruby" || tag === "rt" || tag === "rp" || tag === "sup") {
        return true;
      }
      return Boolean(el.closest("ruby, rt, rp, sup, .duokan-footnote, .zhangyue-footnote"));
    };

    type InlineFixRect = {
      left: number;
      right: number;
      top: number;
      bottom: number;
      width: number;
      height: number;
    };
    const toInlineFixRect = (r: DOMRect): InlineFixRect => ({
      left: r.left,
      right: r.right,
      top: r.top,
      bottom: r.bottom,
      width: r.width,
      height: r.height,
    });
    const validInlineFixRect = (r: InlineFixRect): boolean =>
      Number.isFinite(r.left) &&
      Number.isFinite(r.right) &&
      Number.isFinite(r.top) &&
      Number.isFinite(r.bottom) &&
      Number.isFinite(r.width) &&
      Number.isFinite(r.height) &&
      r.width > 0 &&
      r.height > 0;

    const geometry = this.spreadGeometry;
    let space: FragmentSpace | null = null;
    if (geometry && geometry.columnWidth > 0 && geometry.columnStep > 0) {
      try {
        space = {
          geometry,
          originClientX: this.contentClientOrigin(),
          scrollLeft: this.readPagedScroll(),
          progression: this.flowProgression,
        };
      } catch {
        space = null;
      }
    }
    // 分页正文片段必须按当前物理栏匹配；没有几何时不猜测整屏 union。
    if (!space) return;

    /** 目标 inline 必须只有一个可见 fragment；跨栏/多段目标留给原独立语义。 */
    const targetFragment = (el: HTMLElement): InlineFixRect | null => {
      const rects = Array.from(el.getClientRects()).map(toInlineFixRect).filter(validInlineFixRect);
      return rects.length === 1 ? rects[0] : null;
    };

    const lineContainer = (
      el: HTMLElement,
      target: InlineFixRect
    ): { el: HTMLElement; rect: InlineFixRect; textAlign: string } | null => {
      // 取目标片段左缘附近的内部点：右对齐盒可能向右越界，居中点会落到
      // 父片段/物理栏之外，反而让新匹配器拒绝正确目标。
      const point = {
        x: target.left + Math.min(1, target.width / 2),
        y: target.top + target.height / 2,
      };
      if (columnAtPoint(point, space) === null) return null;
      for (let parent = el.parentElement; parent; parent = parent.parentElement) {
        const cs = win.getComputedStyle(parent);
        if (/^(?:inline|ruby)$/u.test(cs.display)) continue;
        // 明确范围：横排 LTR、无 transform 的普通流父块。复杂坐标不套本匹配，
        // 保持原布局，不以整屏 union 兜底。
        if (
          cs.writingMode.trim().toLowerCase() !== "horizontal-tb" ||
          cs.direction.trim().toLowerCase() !== "ltr" ||
          cs.transform.trim().toLowerCase() !== "none" ||
          !/^(static|relative)$/u.test(cs.position.trim().toLowerCase()) ||
          cs.float.trim().toLowerCase() !== "none"
        ) {
          return null;
        }
        // 分页根自身 rect 跨整屏，不是可筛选的内容片段；直接取目标物理栏边界。
        if (parent === viewer) {
          const column = columnAtPoint(point, space);
          if (column === null) return null;
          const start = space.originClientX + pageAxisSign(this.flowProgression) * (column * space.geometry.columnStep - space.scrollLeft);
          const left = this.flowProgression === "rtl" ? start - space.geometry.columnWidth : start;
          return {
            el: parent,
            rect: {
              left,
              right: left + space.geometry.columnWidth,
              top: target.top,
              bottom: target.bottom,
              width: space.geometry.columnWidth,
              height: target.height,
            },
            textAlign: cs.textAlign,
          };
        }
        const rects = Array.from(parent.getClientRects()).map(toInlineFixRect).filter(validInlineFixRect);
        const matching = containingFragmentAtPoint(rects, point, space, epsilon);
        if (matching === null) return null;
        return { el: parent, rect: rects[matching], textAlign: cs.textAlign };
      }
      return null;
    };

    for (const el of Array.from(viewer.querySelectorAll("*")) as HTMLElement[]) {
      // Skip large container wrappers before touching el.textContent (which concatenates entire chapters).
      if ((el.childElementCount ?? 0) > 12) continue;
      const tag = el.tagName.toLowerCase();
      if (tag === "a" || tag === "br" || tag === "img" || tag === "hr" || tag === "svg") continue;
      if (!hasTrailingManualPaddingWhitespace(trailingTextForOverflowProbe(el))) continue;
      if (el.hasAttribute("data-reader-inline-box-fixed") || isExcludedSemanticNode(el)) {
        continue;
      }
      const cs = win.getComputedStyle(el);
      if (cs.display !== "inline") continue;
      const originalDisplay = cs.display;
      if (!hasVisibleInlineBox(cs)) continue;

      const before = targetFragment(el);
      if (!before) continue;
      const container = lineContainer(el, before);
      if (!container || container.textAlign.trim().toLowerCase() !== "right") {
        continue;
      }
      if (before.right <= container.rect.right + epsilon) continue;

      // C-25: preserve inline alignment and unequal painted lengths. Clip
      // only a simple line whose entire non-whitespace content is inside it;
      // overflow:clip does not create a BFC or alter column fragmentation.
      const line = container.el;
      if (this.inlineClipFixes.some((fix) => fix.el === line)) continue;
      const lineStyle = win.getComputedStyle(line);
      const simpleLine = lineStyle.display === "block" && lineStyle.writingMode === "horizontal-tb" &&
        lineStyle.direction === "ltr" && lineStyle.transform === "none" && lineStyle.overflowX === "visible" && lineStyle.overflowY === "visible" &&
        Array.from(line.querySelectorAll("*")).every((child) =>
          win.getComputedStyle(child).display === "inline" && !child.matches("img, svg, ruby, sup, input"));
      if (simpleLine) {
        const walker = doc.createTreeWalker(line, 4 /* SHOW_TEXT */);
        const range = doc.createRange();
        let safe = true;
        for (let node = walker.nextNode(); node; node = walker.nextNode()) {
          const text = node.textContent ?? "";
          const first = text.search(/\S/u);
          if (first < 0) continue;
          range.setStart(node, first);
          range.setEnd(node, text.trimEnd().length);
          if (Array.from(range.getClientRects()).some((r) => r.left < container.rect.left - epsilon || r.right > container.rect.right + epsilon)) {
            safe = false;
            break;
          }
        }
        if (safe && win.CSS.supports("overflow-x", "clip")) {
          this.inlineClipFixes.push({ el: line, overflowX: snapshotInlineStyleProperty(line.style, "overflow-x") });
          line.style.setProperty("overflow-x", "clip", "important");
          continue;
        }
      }

      const original = {
        display: snapshotInlineStyleProperty(el.style, "display"),
        textIndent: snapshotInlineStyleProperty(el.style, "text-indent"),
      };
      el.style.setProperty("display", "inline-block", "important");
      el.style.setProperty("text-indent", "0", "important");
      void el.offsetWidth;
      const after = targetFragment(el);
      if (!after) {
        restoreInlineStyleProperty(el.style, "display", original.display);
        restoreInlineStyleProperty(el.style, "text-indent", original.textIndent);
        continue;
      }
      const afterContainer = lineContainer(el, after) ?? container;
      const effective = shouldApplyInlineBoxOverflowFix({
        display: originalDisplay,
        trailingPaddingWhitespace: true,
        visibleBox: true,
        textAlign: container.textAlign,
        rectRight: before.right,
        containerRight: container.rect.right,
        fixedRectRight: after.right,
        fixedWidth: after.width,
        containerWidth: afterContainer.rect.width,
      });
      if (!effective) {
        restoreInlineStyleProperty(el.style, "display", original.display);
        restoreInlineStyleProperty(el.style, "text-indent", original.textIndent);
        continue;
      }
      el.setAttribute("data-reader-inline-box-fixed", "1");
      this.inlineBoxFixes.push({ el, ...original });
    }
  }

  private async recompute(
    useAnchor: boolean,
    loadSeq: number = this.loadSeq,
    options?: { contentFitFresh: boolean },
  ): Promise<boolean> {
    // 章节代号校验：切章后旧章的延迟重排（图片加载防抖等）一律丢弃，
    // 否则旧 DOM 的锚点/页数会污染新章（表现：卡死在上一章末页）
    if (this.disposed || loadSeq !== this.loadSeq) return false;
    // 测量必须在正常几何上进行：运动窗口会改变 viewer 宽度与栏数。
    this.disposePageMotion();
    if (this.verticalPageGaps) {
      this.verticalPageGaps.dispose();
      this.verticalPageGaps = null;
      this.textIndex = null;
    }
    const viewer = this.viewer;
    // 分页需要列步长；滚动模式由 viewer 自身滚动，不依赖列步长。
    if (!viewer || (!this.scrollMode && this.step <= 0)) return false;
    // 自愈：viewer 为空但 body 里还有内容（内容落在容器外）时，重新包裹
    if (viewer.children.length === 0) {
      const doc = this.contentDoc;
      const body = doc?.body;
      let moved = 0;
      if (body) {
        const nodes = Array.from(body.childNodes);
        for (const n of nodes) {
          if (n === viewer) continue;
          viewer.appendChild(n);
          moved++;
        }
      }
      if (moved > 0) {
        this.textIndex = null;
        if (!(await this.measure(loadSeq))) return false;
        if (this.disposed || loadSeq !== this.loadSeq) return false;
        this.rebuildTextIndexForCurrentDoc();
        return this.recompute(useAnchor, loadSeq, { contentFitFresh: true });
      }
    }
    // Backdrop compensation runs after the fit in measure() and can change
    // column fragments. Refit against that layout even without an idle wait.
    if (!this.fixedLayout && (!options?.contentFitFresh || this.verticalMode || this.backdropCompatibilitySession?.applied)) {
      this.applyContainedContentFit();
    }
    if (this.scrollMode) {
      this.recomputeScroll();
      const settled = !this.disposed && loadSeq === this.loadSeq;
      // 只有已稳定且仍属当前代次时才通知，过期结果不得触发宿主重测
      if (settled) this.onLayoutSettled?.();
      return settled;
    }
    const sw = viewer.scrollWidth;
    const hasContent =
      viewer.children.length > 0 || (viewer.textContent ?? "").trim().length > 0;
    if (sw <= 0 || !hasContent) {
      this.metrics = { pageCount: 1, currentPage: 0 };
      this.settleRestoreReport(false);
      this.emit({ status: "ready", pageCount: 1, currentPage: 0, empty: true });
      const settled = !this.disposed && loadSeq === this.loadSeq;
      if (settled) this.onLayoutSettled?.();
      return settled;
    }
    // 纵向裁剪检测：只有横向分栏尚未生效时才可能靠重测修复。若内容已横向
    // 溢出（scrollWidth > clientWidth），多栏已成立；此处的纵向差异重测不会
    // 改变几何，重复 measure/double-rAF 只是空转。仍保留最多 2 次自愈重试。
    if (
      viewer.scrollHeight > viewer.clientHeight + 1 &&
      sw <= viewer.clientWidth + 1
    ) {
      if (this.recomputeRetries < 2) {
        this.recomputeRetries++;
        if (!(await this.measure(loadSeq))) return false;
        if (this.disposed || loadSeq !== this.loadSeq) return false;
        this.rebuildTextIndexForCurrentDoc();
        return this.recompute(useAnchor, loadSeq, { contentFitFresh: true });
      }
    }
    this.recomputeInner(useAnchor, loadSeq);
    // Initial loading primes only after exact navigation. Later reflows prime
    // after restoration and anchor sampling have finished on normal geometry.
    // During live-preview slider drags, defer motion prep until slider release.
    if (this.isDisplayReady && !this.livePreview) this.prepareMotion();
    const settled = !this.disposed && loadSeq === this.loadSeq;
    if (settled) this.onLayoutSettled?.();
    return settled;
  }

  /**
   * 滚动模式的最终定位：入口锚点、章末标记与文本高亮都在显示门内完成。
   * 页数只是“把当前章按可用屏高切成几屏”的进度口径，不用于定位。
   */
  private recomputeScroll(): void {
    const viewer = this.viewer;
    if (!viewer) return;
    // B-151：先按真实内容判断空章，再决定是否追加“全书完”卡片。这样
    // 隐藏但非空的 nav/空白章节可以完成 ready(empty)，同时 H 不包含 reader 节点。
    if (this.getContinuousContentHeight() <= 0) {
      this.metrics = { pageCount: 1, currentPage: 0 };
      this.scrollPageCount = 1;
      this.pendingFallbackPage = null;
      this.pendingAnchor = undefined;
      this.pendingStartAtEnd = false;
      this.pendingRestoreAnchor = null;
      // An empty document cannot prove a saved text/media target resolved.
      // settleRestoreReport(false) still reports success for a no-target start.
      this.settleRestoreReport(false);
      this.lastScrollTop = viewer.scrollTop;
      this.emit(this.readyState(true));
      return;
    }
    if (this.renderScrollChapterEnd()) this.textIndex = null;
    const metrics = this.scrollMetrics();
    const pageCount = Math.max(1, Math.ceil(metrics.contentHeight / Math.max(1, metrics.viewportHeight)));
    // 索引、笔记与搜索高亮必须在入口定位前重建（F4 保持）；纯样式重排若已保留索引则免重建。
    if (!this.textIndex) {
      this.rebuildTextIndexForCurrentDoc();
    }
    const scrollLocated = this.applyScrollRestore(this.pendingFallbackPage, this.pendingRestoreAnchor);
    this.settleRestoreReport(scrollLocated);
    this.pendingFallbackPage = null;
    this.pendingStartAtEnd = false;
    this.scrollPageCount = pageCount;
    this.pendingRestoreAnchor = null;
    this.syncScrollMetrics(false);
  }

  private renderScrollChapterEnd(): boolean {
    return renderPaginatorScrollChapterEnd(this as unknown as InputAndFootnotesHost);
  }

  private recomputeInner(useAnchor: boolean, loadSeq: number): void {
    if (loadSeq !== this.loadSeq) return; // 过期章节：丢弃
    const viewer = this.viewer;
    if (!viewer || this.step <= 0) return;
    if (this.verticalMode) {
      const cs = this.contentDoc!.defaultView!.getComputedStyle(viewer);
      this.writePagedScroll(0);
      this.verticalPageGaps = new VerticalPageGaps();
      const leafGeometry = this.spreadGeometry;
      const result = this.verticalPageGaps.apply(
        viewer,
        this.verticalMode,
        viewer.clientWidth,
        parseFloat(cs.paddingLeft) || 0,
        parseFloat(cs.paddingRight) || 0,
        this.textProjectionSession,
        leafGeometry ? { width: leafGeometry.columnWidth, step: leafGeometry.columnStep } : undefined,
      );
      if (result.kind === "unsupported") console.warn("[reader] vertical page seams unavailable", result.reason);
      ++this.verticalLayoutGeneration;
      this.rebuildTextIndexForCurrentDoc();
    } else if (!this.textIndex) {
      this.rebuildTextIndexForCurrentDoc();
    }
    this.bookmarkSpreadCache.clear();

    let geometry = this.spreadGeometry ?? resolveLegacyPagedGeometry(
      this.pageWidth,
      this.effectiveLegacyGapPx(),
      this.fixedLayout ? 1 : this.settings.columnsPerView === 2 ? 2 : 1,
    );
    this.spreadGeometry = geometry;
    this.effectiveColumns = geometry.columns;

    // Hide any prior tail-spacer before reading viewer.scrollWidth or fragments
    // so a spacer from an earlier larger layout cannot skew column calibration.
    if (this.tailSpacer && this.tailSpacer.style.display !== "none") {
      this.tailSpacer.style.display = "none";
    }

    let fragments = this.collectContentFragments();
    if (!this.verticalMode && !this.fixedLayout && fragments.length >= 2) {
      let viewerPadLeft = 0;
      let viewerPadRight = 0;
      try {
        const viewerCs = this.contentDoc?.defaultView?.getComputedStyle(viewer);
        viewerPadLeft = parseFloat(viewerCs?.paddingLeft ?? "") || 0;
        viewerPadRight = parseFloat(viewerCs?.paddingRight ?? "") || 0;
      } catch {
        // ignore
      }
      const calibrated = calibrateHorizontalColumnGeometry({
        geometry,
        fragments,
        scrollWidth: viewer.scrollWidth,
        paddingLeft: viewerPadLeft,
        paddingRight: viewerPadRight,
      });
      if (calibrated !== geometry) {
        geometry = calibrated;
        this.spreadGeometry = geometry;
        this.step = geometry.columnStep;
        this.pageWidth = geometry.columnWidth;
      }
    }

    let occupied = occupiedColumns(fragments, geometry);
    if (this.leadingColumnApplied && occupied && !canRetainLeadingColumn(occupied)) {
      // An authored break/layout prevented exactly one-column displacement.
      // Preserve that chapter as an independent boundary instead of guessing.
      this.leadingColumnGap.dispose();
      this.leadingColumnApplied = false;
      this.leadingColumnSupported = false;
      fragments = this.collectContentFragments();
      occupied = occupiedColumns(fragments, geometry);
    }
    const layout = createSpreadLayout(geometry, occupied, this.leadingColumnApplied ? 1 : 0);
    this.spreadLayout = layout;

    if (layout.empty) {
      this.removeTailSpacer();
      this.metrics = { pageCount: 1, currentPage: 0 };
      // Nothing to locate in an empty chapter; only a request without a
      // semantic target may treat its start as the successfully located spot.
      this.settleRestoreReport(false);
      this.emit({
        status: "ready",
        pageCount: 1,
        currentPage: 0,
        empty: true,
        mode: "paginated",
        effectiveColumns: geometry.columns,
        leafRange: null,
      });
      return;
    }

    const pageCount = layout.pageCount;
    this.leadingColumns = layout.firstColumn;

    // 阅读位置保留：窗口缩放/设置变化用内容锚点定位；
    // 图片加载等内容变化保留当前页号（否则内容下移会把人拉到后几页）
    const modernRestore = this.restoreReport?.modern === true;
    const resolvedAnchor = useAnchor ? this.resolveAnchorCol({ allowLegacy: !modernRestore }) : null;
    const anchorCol = resolvedAnchor?.col ?? null;
    const restored = resolveRestoredPage({
      pageCount,
      anchorCol,
      fallbackPage: modernRestore ? null : this.pendingFallbackPage,
      currentPage: this.metrics.currentPage,
    });
    const current = restored.page;

    // 关键：唯一分页位置提交入口，并同步调整尾垫
    const commitResult = commitSpreadPosition(this.viewportPort, layout, current);
    const finalPage = commitResult.ok ? commitResult.page : current;
    this.metrics = { pageCount, currentPage: finalPage };

    // A legacy element anchor only chooses the column. Once there, observe
    // the current page centre to upgrade it to the text anchor used by new
    // progress writes; no layout rule is changed.
    if (resolvedAnchor?.source === "legacy") this.captureAnchor();
    // Only the anchored (load) pass settles the first restore; image reflow passes do not.
    // Resolving an identity is not sufficient if the viewport rejected its
    // position: only a successful commit can settle the restore as located.
    if (useAnchor) {
      const located = resolvedAnchor !== null && commitResult.ok;
      this.settleRestoreReport(located);
    }
    this.emit(this.readyState(false));
    // 粘性锚点：使用锚点恢复时不重新取样（否则恢复后页心可能是下一段，
    // 反复缩放会逐段漂移）；仅当无锚点（首次加载）时建立
    if (anchorCol === null) this.captureAnchor();
    // A failed content/legacy anchor must consume the saved page only after it
    // has really been applied. It cannot be overwritten by the fresh centre
    // sample above before this point.
    if (restored.consumeFallback) this.pendingFallbackPage = null;
  }

  /** @internal 供测试与历史布局边界校验复用 */
  contentExtent(): { minX: number; maxX: number } {
    const viewer = this.viewer as any;
    if (!viewer) return { minX: 0, maxX: 0 };
    const fixes = new Set<any>((this.inlineClipFixes ?? []).map((f) => f.el));
    const all = Array.from(viewer.querySelectorAll?.("*") ?? []) as any[];
    let minX = Infinity;
    let maxX = -Infinity;
    for (const el of all) {
      if (fixes.has(el)) {
        const r = el.getBoundingClientRect();
        if (r.width > 0 || r.height > 0) {
          const l = this.flowProgression === "rtl" ? this.contentX(r.right ?? r.left + r.width) : r.left + (viewer.scrollLeft || 0);
          const right = this.flowProgression === "rtl" ? this.contentX(r.left) : (r.right ?? r.left + r.width) + (viewer.scrollLeft || 0);
          if (l < minX) minX = l;
          if (right > maxX) maxX = right;
        }
        continue;
      }
      let skip = false;
      for (const fixEl of fixes) {
        const children = fixEl.querySelectorAll?.("*") ? Array.from(fixEl.querySelectorAll("*")) : [];
        if (children.includes(el)) {
          skip = true;
          break;
        }
      }
      if (skip) continue;
      const r = el.getBoundingClientRect();
      if (r.width > 0 || r.height > 0) {
        const l = this.flowProgression === "rtl" ? this.contentX(r.right ?? r.left + r.width) : r.left + (viewer.scrollLeft || 0);
        const right = this.flowProgression === "rtl" ? this.contentX(r.left) : (r.right ?? r.left + r.width) + (viewer.scrollLeft || 0);
        if (l < minX) minX = l;
        if (right > maxX) maxX = right;
      }
    }
    return minX === Infinity ? { minX: 0, maxX: 0 } : { minX, maxX };
  }

  private collectContentFragments(): Array<{ left: number; right: number }> {
    const viewer = this.viewer;
    const doc = this.contentDoc;
    if (!viewer || !doc) return [];
    const fragments: Array<{ left: number; right: number }> = [];
    const scrollLeft = this.readPagedScroll();
    const viewerRect = viewer.getBoundingClientRect();
    let paddingLeft = 0;
    try {
      const cs = doc.defaultView?.getComputedStyle(viewer);
      paddingLeft = parseFloat(cs?.paddingLeft ?? "") || 0;
    } catch {
      paddingLeft = 0;
    }
    const originClientX = this.flowProgression === "rtl" ? this.contentClientOrigin() : viewerRect.left + (viewer.clientLeft || 0) + paddingLeft;

    const clipBounds = new Map<Element, DOMRect>();
    for (const fix of this.inlineClipFixes) {
      const bounds = fix.el.getBoundingClientRect();
      clipBounds.set(fix.el, bounds);
      for (const child of Array.from(fix.el.querySelectorAll("*"))) {
        clipBounds.set(child, bounds);
      }
    }

    if (this.textIndex) {
      let range: Range | undefined;
      const nodes = this.textIndex.nodes;
      const collectNodeFragments = (node: Text): boolean => {
        try {
          const parent = node.parentElement;
          if (parent?.closest?.('[data-reader="tail-spacer"]')) return false;
          range ??= doc.createRange();
          range.selectNodeContents(node);
          const rects = range.getClientRects();
          const clip = parent ? clipBounds.get(parent) : undefined;
          let added = false;
          for (let i = 0; i < rects.length; i++) {
            const r = rects[i];
            if (r.width <= 0 && r.height <= 0) continue;
            const rLeft = Math.max(r.left, clip?.left ?? -Infinity);
            const rRight = Math.min(r.right, clip?.right ?? Infinity);
            if (rRight <= rLeft) continue;
            fragments.push({
              left: pageContentX(this.flowProgression === "rtl" ? rRight : rLeft, originClientX, scrollLeft, this.flowProgression),
              right: pageContentX(this.flowProgression === "rtl" ? rLeft : rRight, originClientX, scrollLeft, this.flowProgression),
            });
            added = true;
          }
          return added;
        } catch {
          return false;
        }
      };

      const canFastSample =
        nodes.length > 120 &&
        !this.verticalMode &&
        this.floatLayoutFixes.length === 0;
      if (canFastSample) {
        const sampledIndices = new Set<number>();
        const sampleAt = (idx: number): boolean => {
          if (idx < 0 || idx >= nodes.length || sampledIndices.has(idx)) return false;
          sampledIndices.add(idx);
          return collectNodeFragments(nodes[idx].node);
        };
        // Collect first 16 visible text nodes, 8 midpoint nodes (for column calibration
        // linearity verification), and last 16 visible text nodes in O(1).
        let headFound = 0;
        for (let i = 0; i < nodes.length && headFound < 16; i++) {
          if (sampleAt(i)) headFound++;
        }
        const midCenter = Math.floor(nodes.length / 2);
        let midFound = 0;
        for (let offset = 0; offset < 32 && midFound < 8; offset++) {
          const idx = offset % 2 === 0 ? midCenter + (offset >> 1) : midCenter - ((offset + 1) >> 1);
          if (sampleAt(idx)) midFound++;
        }
        let tailFound = 0;
        for (let i = nodes.length - 1; i >= 0 && tailFound < 16; i--) {
          if (sampleAt(i)) tailFound++;
        }
      } else {
        for (const { node } of nodes) {
          collectNodeFragments(node);
        }
      }
    }

    for (const el of this.collectMediaElements()) {
      try {
        if (el.closest?.('[data-reader="tail-spacer"]')) continue;
        const r = el.getBoundingClientRect();
        if (r.width <= 0 && r.height <= 0) continue;
        const clip = clipBounds.get(el);
        const rLeft = Math.max(r.left, clip?.left ?? -Infinity);
        const rRight = Math.min(r.right, clip?.right ?? Infinity);
        if (rRight <= rLeft) continue;
        fragments.push({
          left: pageContentX(this.flowProgression === "rtl" ? rRight : rLeft, originClientX, scrollLeft, this.flowProgression),
          right: pageContentX(this.flowProgression === "rtl" ? rLeft : rRight, originClientX, scrollLeft, this.flowProgression),
        });
      } catch {
        // ignore
      }
    }

    if (fragments.length === 0) {
      for (const el of Array.from(viewer.querySelectorAll("*"))) {
        if (el.getAttribute("data-reader") === "tail-spacer") continue;
        if (el.classList.contains("reader-chapter-end")) continue;
        const r = (el as HTMLElement).getBoundingClientRect();
        if (r.width <= 0 || r.height <= 0) continue;
        fragments.push({
          left: pageContentX(this.leadingClientX(r), originClientX, scrollLeft, this.flowProgression),
          right: pageContentX(this.flowProgression === "rtl" ? r.left : r.right, originClientX, scrollLeft, this.flowProgression),
        });
      }
    }

    return fragments;
  }

  private ensureTailSpacer(requiredScrollWidth: number): void {
    const viewer = this.viewer;
    const doc = this.contentDoc;
    if (!viewer || !doc || this.scrollMode) {
      this.removeTailSpacer();
      return;
    }
    let spacer = this.tailSpacer;
    if (!spacer || spacer.ownerDocument !== doc || !viewer.contains(spacer)) {
      spacer = viewer.querySelector<HTMLElement>(':scope > [data-reader="tail-spacer"]');
      if (!spacer) {
        spacer = doc.createElement("div");
        spacer.setAttribute("data-reader", "tail-spacer");
        spacer.setAttribute("aria-hidden", "true");
        spacer.style.position = "absolute";
        spacer.style.top = "0";
        spacer.style.width = "1px";
        spacer.style.height = "1px";
        spacer.style.pointerEvents = "none";
        spacer.style.opacity = "0";
        spacer.style.margin = "0";
        spacer.style.padding = "0";
        spacer.style.border = "none";
        viewer.appendChild(spacer);
      }
      this.tailSpacer = spacer;
    }
    // requiredScrollWidth 是 viewer 内容盒口径；绝对尾垫定位在 padding box，
    // 水平 padding 需补一次物理宽度（border 不参与 scrollable overflow）。
    let horizontalPadding = 0;
    try {
      const cs = doc.defaultView?.getComputedStyle(viewer);
      horizontalPadding =
        (parseFloat(cs?.paddingLeft ?? "") || 0) +
        (parseFloat(cs?.paddingRight ?? "") || 0);
    } catch {
      horizontalPadding = 0;
    }
    const physicalScrollWidth = requiredScrollWidth + horizontalPadding;
    if (physicalScrollWidth > viewer.clientWidth) {
      // RTL 页序的可滚动溢出在左侧：尾垫必须从右缘量起，否则奇数页章节的
      // 最后一屏没有足够的滚动宽度，提交位置被判为 unreachable、卡在倒数第二屏。
      const offset = `${Math.ceil(physicalScrollWidth - 1)}px`;
      const rtl = this.flowProgression === "rtl";
      spacer.style.left = rtl ? "auto" : offset;
      spacer.style.right = rtl ? offset : "auto";
      spacer.style.display = "block";
    } else {
      spacer.style.display = "none";
    }
  }

  private removeTailSpacer(): void {
    if (this.tailSpacer) {
      try {
        this.tailSpacer.remove();
      } catch {
        // ignore
      }
      this.tailSpacer = null;
    }
    const existing = this.viewer?.querySelector(':scope > [data-reader="tail-spacer"]');
    existing?.remove();
  }

  private get viewportPort(): PagedViewportPort {
    return {
      ensureScrollWidth: (width: number) => {
        this.ensureTailSpacer(width);
      },
      readScrollWidth: () => this.viewer?.scrollWidth ?? 0,
      readClientWidth: () => this.viewer?.clientWidth ?? 0,
      readScrollLeft: () => this.readPagedScroll(),
      writeScrollLeft: (value: number) => {
        if (this.viewer) {
          this.writePagedScroll(value);
        }
      },
    };
  }

  private rebuildTextIndexForCurrentDoc(): void {
    if (!this.contentDoc || !this.viewer || this.disposed) {
      this.textIndex = null;
      this.ttsTextMap = null;
      return;
    }
    this.textIndex = this.buildTextIndex(this.contentDoc, this.viewer);
    this.ttsTextMap = null;
    // F4：设置重载后重建笔记/搜索高亮；重建不是一次新的用户跳转。
    this.applyNoteHighlights();
    this.reapplySearchHighlight();
    this.reapplyTtsHighlight();
    this.noteHighlightsApplied = true;
  }

  private handleContextMenu(e: MouseEvent): void {
    handlePaginatorContextMenu(this as unknown as SelectionAndHighlightsHost, e);
  }

  private handleSelectionChange(): void {
    handlePaginatorSelectionChange(this as unknown as SelectionAndHighlightsHost);
  }

  private requestAnchorFrame(callback: () => void): number {
    const raf = globalThis.requestAnimationFrame;
    if (typeof raf === "function" && typeof globalThis.cancelAnimationFrame === "function") {
      this.pendingAnchorFrameKind = "raf";
      return raf(() => callback());
    }
    this.pendingAnchorFrameKind = "timer";
    return globalThis.setTimeout(callback, 0) as unknown as number;
  }

  private cancelAnchorFrame(frame: number): void {
    if (this.pendingAnchorFrameKind === "raf") globalThis.cancelAnimationFrame(frame);
    else globalThis.clearTimeout(frame as unknown as ReturnType<typeof setTimeout>);
  }

  /** 在发布 ready 前登记下一帧采样，订阅者同步读取时才能取到新页。连续翻页合并为最后一页。 */
  private scheduleAnchorSample(): void {
    const loadSeq = this.loadSeq;
    const page = this.metrics.currentPage;
    if (this.pendingAnchorFrame != null) {
      this.pendingAnchorLoadSeq = loadSeq;
      this.pendingAnchorPage = page;
      return;
    }
    const currentEpoch = this.anchorSampleEpoch ?? 0;
    this.pendingAnchorEpoch = currentEpoch;
    this.pendingAnchorLoadSeq = loadSeq;
    this.pendingAnchorPage = page;
    this.pendingAnchorFrame = this.requestAnchorFrame(() => {
      this.pendingAnchorFrame = null;
      const pendingEpoch = this.pendingAnchorEpoch;
      const pendingLoad = this.pendingAnchorLoadSeq;
      const pendingPage = this.pendingAnchorPage;
      this.pendingAnchorEpoch = -1;
      this.pendingAnchorLoadSeq = -1;
      this.pendingAnchorPage = -1;
      if (
        pendingEpoch === (this.anchorSampleEpoch ?? 0) &&
        pendingLoad === this.loadSeq &&
        pendingPage === this.metrics.currentPage &&
        !this.disposed
      ) {
        this.captureAnchor();
      }
    });
  }

  /** 丢弃未执行的下一帧采样，不写锚点；换章/销毁/显式提交用。 */
  private cancelPendingAnchorSample(): void {
    this.anchorSampleEpoch = (this.anchorSampleEpoch ?? 0) + 1;
    if (this.pendingAnchorFrame != null) {
      this.cancelAnchorFrame(this.pendingAnchorFrame);
      this.pendingAnchorFrame = null;
    }
    this.pendingAnchorEpoch = -1;
    this.pendingAnchorLoadSeq = -1;
    this.pendingAnchorPage = -1;
  }

  /** 同步补齐最新一页的采样；书签/进度/历史/关书前调用。返回是否实际采样。 */
  private flushReadingAnchor(): boolean {
    if (this.pendingAnchorFrame == null) return false;
    const frame = this.pendingAnchorFrame;
    this.pendingAnchorFrame = null;
    this.cancelAnchorFrame(frame);
    const previousEpoch = this.anchorSampleEpoch ?? 0;
    this.anchorSampleEpoch = previousEpoch + 1;
    const pendingEpoch = this.pendingAnchorEpoch;
    const pendingLoad = this.pendingAnchorLoadSeq;
    const pendingPage = this.pendingAnchorPage;
    this.pendingAnchorEpoch = -1;
    this.pendingAnchorLoadSeq = -1;
    this.pendingAnchorPage = -1;
    if (
      pendingEpoch === previousEpoch &&
      pendingLoad === this.loadSeq &&
      pendingPage === this.metrics.currentPage &&
      !this.disposed
    ) {
      this.captureAnchor();
      return true;
    }
    return false;
  }

  /**
   * Observe the current visible position only. This method never inserts spacers or
   * changes styles: pagination has already happened and remains natural from the
   * chapter's first page. Paginated mode samples the first visible column (not the
   * screen centre, which can be the inter-column gap); scroll mode samples the top
   * of the visible area.
   */
  private captureAnchor(): void {
    // 活窗口仍保持原栏宽；用视觉坐标采样，不为一次进度读取触发重排。
    if (this.pageMotion?.driver.active) {
      const position = this.readVisualPosition();
      const anchor = position ? this.sampleAnchorAtVisualPosition(position) : null;
      if (anchor) {
        this.anchor = anchor;
        this.anchorPath = this._currentPath;
      }
      return;
    }
    const doc = this.contentDoc;
    const viewer = this.viewer;
    if (!doc || !viewer || viewer.clientWidth <= 0) return;
    const index = this.textIndex ?? this.buildTextIndex(doc, viewer);
    this.textIndex = index;
    const anchor = captureVisibleAnchor({
      viewer,
      doc,
      index,
      mode: this.scrollMode ? "scroll" : "paginated",
      visibleRatio: this.scrollMode ? 0.12 : 0.5,
      geometry: this.scrollMode
        ? undefined
        : {
            progression: this.flowProgression,
            columnWidth: this.effectiveColumnWidth,
            columnStep: this.effectiveColumnStep,
            viewStep: this.effectiveViewStep,
            leadingColumns: this.leadingColumns,
            vertical: Boolean(this.verticalMode),
          },
      mediaAt: this.scrollMode ? undefined : (point) => this.visibleMediaAt(point),
    });
    if (!anchor) return;
    this.anchor = anchor;
    this.anchorPath = this._currentPath;
  }

  /** 内容坐标：先减 viewer 实际内容左原点（viewerRect.left + border + padding），再加 scrollLeft。 */
  private contentX(clientLeft: number): number {
    const viewer = this.viewer;
    if (!viewer) return clientLeft;
    let paddingLeft = 0;
    try {
      const computed = this.contentDoc?.defaultView?.getComputedStyle(viewer);
      paddingLeft = parseFloat(computed?.paddingLeft ?? "") || 0;
    } catch {
      paddingLeft = 0;
    }
    const viewerRect =
      typeof viewer.getBoundingClientRect === "function"
        ? viewer.getBoundingClientRect()
        : { left: 0, top: 0, width: (viewer as HTMLElement).clientWidth || 0, height: (viewer as HTMLElement).clientHeight || 0 };
    const originClientX = viewerRect.left + (viewer.clientLeft || 0) + paddingLeft;
    return this.flowProgression === "rtl"
      ? pageContentX(clientLeft, this.contentClientOrigin(), this.readPagedScroll(), "rtl")
      : clientXToColumnX(clientLeft, originClientX, viewer.scrollLeft || 0);
  }

  private resolveTextAnchorCol(index: VisibleTextIndex, textOffset: number): number | null {
    const x = this.textAnchorContentX(index, textOffset);
    if (x === null) return null;
    if (this.spreadLayout) {
      return spreadForColumn(this.spreadLayout, columnForContentPoint(x, this.spreadLayout.geometry));
    }
    // 分栏时同一屏内第二栏命中留在包含它的那一屏：物理列 → 屏号。
    const physical = Math.max(0, Math.floor(x / this.step));
    return Math.max(0, columnToView(physical, this.leadingColumns, this.effectiveColumns));
  }

  /** A15：文本锚点所在的物理列（舒适双页几何）；与 resolveTextAnchorCol 同一测量。 */
  private textAnchorPhysicalColumn(index: VisibleTextIndex, textOffset: number): number | null {
    const x = this.spreadLayout ? this.textAnchorContentX(index, textOffset) : null;
    return x === null || !this.spreadLayout ? null : columnForContentPoint(x, this.spreadLayout.geometry);
  }

  private textAnchorContentX(index: VisibleTextIndex, textOffset: number): number | null {
    const doc = this.contentDoc;
    const viewer = this.viewer;
    if (!doc || !viewer || this.step <= 0) return null;
    const start = index.positionForOffset(textOffset, "start");
    const end = index.positionForOffset(Math.min(index.totalChars, textOffset + 1), "end");
    if (!start || !end) return null;
    try {
      const range = doc.createRange();
      range.setStart(start.node, start.rawOffset);
      range.setEnd(end.node, end.rawOffset);
      const rect = Array.from(range.getClientRects()).find((candidate) => candidate.width > 0 || candidate.height > 0);
      if (!rect) return null;
      return this.contentX(this.leadingClientX(rect));
    } catch {
      return null;
    }
  }

  private resolveAnchorCol(options?: { allowLegacy?: boolean }): ResolvedAnchorColumn | null {
    const viewer = this.viewer;
    if (!viewer || !this.anchor || this.step <= 0 || this.anchorPath !== this._currentPath) return null;
    const index = this.textIndex;
    if (this.anchor.textOffset !== null) {
      if (index) {
        const offset = resolveTextAnchorOffset(index, this.anchor);
        if (offset !== null) {
          const col = this.resolveTextAnchorCol(index, offset);
          if (col !== null) {
            this.anchor.textOffset = offset;
            this.anchor.textSnippet = index.snippetAt(offset);
            this.anchor.charsRead = offset;
            this.anchor.totalChars = index.totalChars;
            this.anchor.mediaUnits = index.mediaUnits;
            delete this.anchor.textCoordinates;
            return { col, source: "text" };
          }
        }
      }
      // A stale/ambiguous text anchor must not remain sticky after legacy
      // fallback succeeds. It would otherwise keep preventing the upgrade.
      if (options?.allowLegacy !== false) {
        this.anchor.textOffset = null;
        this.anchor.textSnippet = null;
        this.anchor.charsRead = 0;
        delete this.anchor.textCoordinates;
      }
    }
    // B-155/R4: pure-media anchors resolve by index/tag/signature, not by
    // treating index=-1 as the chapter start. A zero-height/late image is not
    // a successful restore; later reflow may still repair the live layout.
    const mediaAnchor = this.anchor.mediaAnchor;
    if (mediaAnchor) {
      const mediaEl = this.resolveMediaAnchorElement(mediaAnchor);
      const mediaRect = mediaEl?.getBoundingClientRect();
      if (mediaEl && mediaRect && Number.isFinite(mediaRect.left) && mediaRect.height > 0) {
        const absX = this.contentX(this.leadingClientX(mediaRect));
        if (this.spreadLayout) {
          const physical = columnForContentPoint(absX, this.spreadLayout.geometry);
          return {
            col: spreadForColumn(this.spreadLayout, physical),
            source: "media",
          };
        }
        const physical = Math.max(0, Math.floor(absX / this.step));
        return {
          col: Math.max(0, columnToView(physical, this.leadingColumns, this.effectiveColumns)),
          source: "media",
        };
      }
    }
    if (options?.allowLegacy === false) return null;
    const all = Array.from(viewer.querySelectorAll("*:not([data-reader-page-gap])"));
    if (!Number.isSafeInteger(this.anchor.index) || this.anchor.index < 0 || this.anchor.index >= all.length) return null;
    const el = all[this.anchor.index] as HTMLElement;
    const rect = el.getBoundingClientRect();
    if (this.spreadLayout) {
      const absX = this.contentX(rect.left + this.anchor.ratio * rect.width);
      const physical = columnForContentPoint(absX, this.spreadLayout.geometry);
      return {
        col: spreadForColumn(this.spreadLayout, physical),
        source: "legacy",
      };
    }
    const absX = this.contentX(rect.left + this.anchor.ratio * rect.width);
    const physical = Math.max(0, Math.floor(absX / this.step));
    return {
      col: Math.max(0, columnToView(physical, this.leadingColumns, this.effectiveColumns)),
      source: "legacy",
    };
  }

  /** 提交一个已解析位置：分页对齐到屏边界，滚动由调用方先写入 scrollTop。 */
  private applyResolvedPosition(
    page: number,
    candidate: ReadingAnchor | null,
    options?: { preserveCandidate?: boolean },
  ): void {
    const viewer = this.viewer;
    if (!viewer) return;
    // R5：任何显式位置提交都必须撤销此前 setPage 留下的下一帧普通采样，
    // 否则旧 RAF 会用页内采样值覆盖精确搜索/笔记候选。
    this.cancelPendingAnchorSample?.();
    if (!this.scrollMode && this.spreadLayout) {
      const commitRes = commitSpreadPosition(this.viewportPort, this.spreadLayout, page);
      if (commitRes.ok) {
        page = commitRes.page;
      }
    } else if (!this.scrollMode) {
      this.writePagedScroll(page * this.viewStepPx);
    }
    if (candidate) {
      this.anchor = candidate;
      this.anchorPath = this._currentPath;
    } else {
      this.anchor = null;
      this.anchorPath = undefined;
    }
    const preserveCandidate = options?.preserveCandidate === true && candidate !== null;
    if (!preserveCandidate) {
      // Normal page turns and user scrolling refresh the reading-line sample.
      const preserved = candidate ? { ...candidate } : null;
      if (this.scrollMode) this.captureScrollAnchor();
      else this.captureAnchor();
      if (preserved && (!this.anchor || this.anchor.textOffset === null)) {
        this.anchor = preserved;
        this.anchorPath = this._currentPath;
      }
    }
    if (this.scrollMode) this.syncScrollMetrics(false);
    else this.emit(this.readyState(false));
  }

  /** 分页一次翻屏的像素步长（双栏 = 两列 + 中缝）。 */
  private get viewStepPx(): number {
    const columns = (this.geometry?.columns ?? this.effectiveColumns) as 1 | 2;
    return columns * (this.step || 0);
  }

  /** Commit a page without treating the center sample as a layout input. */
  private commitWithinChapterPage(
    page: number,
    candidate: ReadingAnchor | null,
    options?: { preserveCandidate?: boolean },
  ): void {
    const viewer = this.viewer;
    if (!viewer) return;
    this.haltPageMotion();
    this.closeFootnoteForNavigation();
    this.clearSearchHighlightForDocument();
    if (this.scrollMode) {
      // 滚动下命令语义是视口移动；真实边界由 UI 的上一章/下一章按钮负责。
      const direction: 1 | -1 = page > this.metrics.currentPage ? 1 : -1;
      const moved = scrollByViewportCommand(direction, this.scrollMetrics(), viewer.scrollTop);
      this.metrics.currentPage = page;
      viewer.scrollTop = moved.scrollTop;
      this.applyResolvedPosition(page, candidate, options);
      return;
    }
    this.metrics.currentPage = page;
    this.applyResolvedPosition(page, candidate, options);
  }

  /** Any real navigation/structure change closes the transient footnote. */
  private closeFootnoteForNavigation(): void {
    this.resetFootnote({ notify: true });
  }

  private resetFootnote(options: { notify: boolean; forceNotify?: boolean }): void {
    resetPaginatorFootnote(this as unknown as InputAndFootnotesHost, options);
  }

  private clearNoteHighlights(): void {
    clearPaginatorNoteHighlights(this as unknown as SelectionAndHighlightsHost);
  }

  private applyNoteHighlights(): "applied" | "unsupported" | "deferred" {
    return applyPaginatorNoteHighlights(this as unknown as SelectionAndHighlightsHost);
  }

  clearSearchHighlight(): void {
    clearPaginatorSearchHighlight(this as unknown as SelectionAndHighlightsHost);
  }

  readTtsChapterText(options?: TtsReadOptions): {
    chapterPath: string;
    lang: string;
    text: string;
    replacements: readonly TtsSpokenReplacement[];
    visibleStartOffset: number;
  } | null {
    return readPaginatorTtsChapterText(this as unknown as SelectionAndHighlightsHost, options);
  }

  setTtsHighlight(startOffset: number, endOffset: number, options?: { reveal?: boolean }): boolean {
    return setPaginatorTtsHighlight(this as unknown as SelectionAndHighlightsHost, startOffset, endOffset, options);
  }

  resolveTtsContentY(startOffset: number, endOffset: number): number | null {
    return resolvePaginatorTtsContentY(this as unknown as SelectionAndHighlightsHost, startOffset, endOffset);
  }

  clearTtsHighlight(): void {
    clearPaginatorTtsHighlight(this as unknown as SelectionAndHighlightsHost);
  }

  private reapplyTtsHighlight(): void {
    reapplyPaginatorTtsHighlight(this as unknown as SelectionAndHighlightsHost);
  }

  private clearSearchHighlightForDocument(): void {
    clearPaginatorSearchHighlight(this as unknown as SelectionAndHighlightsHost);
  }

  protected resolveTextRangeCol(range: Range): number | null {
    if (!this.contentDoc || !this.viewer || this.step <= 0) return null;
    try {
      const rects = Array.from(range.getClientRects())
        .filter((candidate) => candidate.width > 0 || candidate.height > 0);
      const rect = rects[0];
      if (!rect) return null;
      if (this.spreadLayout) {
        const colX = this.contentX(this.leadingClientX(rect));
        const physical = columnForContentPoint(colX, this.spreadLayout.geometry);
        return spreadForColumn(this.spreadLayout, physical);
      }
      const physical = Math.max(0, Math.floor(this.contentX(this.leadingClientX(rect)) / this.step));
      const col = columnToView(physical, this.leadingColumns, this.effectiveColumns);
      return Number.isFinite(col) ? Math.max(0, col) : null;
    } catch {
      return null;
    }
  }

  private reportPreciseStatus(
    request: PreciseNavigationRequest,
    status: PreciseNavigationStatus,
    exact: boolean,
  ): void {
    reportPreciseNavigationStatus(this as unknown as SelectionAndHighlightsHost, request, status, exact);
  }

  private reapplySearchHighlight(): void {
    reapplyPaginatorSearchHighlight(this as unknown as SelectionAndHighlightsHost);
  }

  /** Resolve an immutable request anchor without borrowing the live page sample. */
  protected resolveReferenceAnchor(anchor: ReadingAnchor | null): ResolvedAnchorColumn | null {
    if (!anchor || !this.contentDoc || !this.viewer || this.step <= 0) return null;
    const previousAnchor = this.anchor;
    const previousPath = this.anchorPath;
    try {
      this.anchor = { ...anchor };
      this.anchorPath = this._currentPath;
      const resolved = this.resolveAnchorCol({ allowLegacy: !hasModernReadingAnchor(anchor) });
      if (!resolved || resolved.col < 0 || resolved.col >= this.metrics.pageCount) return null;
      return resolved;
    } catch {
      return null;
    } finally {
      this.anchor = previousAnchor;
      this.anchorPath = previousPath;
    }
  }

  navigateToSearchTarget(request: PreciseNavigationRequest): PreciseNavigationStatus {
    return navigatePaginatorToSearchTarget(this as unknown as SelectionAndHighlightsHost, request);
  }

  private applyPendingPreciseNavigation(): PreciseNavigationStatus | null {
    return applyPaginatorPendingPreciseNavigation(this as unknown as SelectionAndHighlightsHost);
  }

  private getWithinChapterFragmentPage(fragmentValue: string): { hash: string; page: number; lane?: 0 | 1 } | null {
    const viewer = this.viewer;
    const doc = this.contentDoc;
    if (!viewer || !doc || this.lastState.status !== "ready") return null;
    if (!this.scrollMode && this.step <= 0) return null;
    const encoded = fragmentValue.startsWith("#") ? fragmentValue.slice(1) : fragmentValue;
    if (encoded.length === 0) return { hash: "", page: 0, lane: this.spreadLayout?.leadingBlankColumns ?? 0 };
    const fragment = getFragmentNavigation(`#${encoded}`);
    if (!fragment) return null;
    const target = doc.getElementById(fragment.anchor);
    if (!target) return null;
    if (this.scrollMode) {
      // 滚动模式不产生屏号；命中存在即视为可导航，实际位置在提交时计算。
      return { hash: fragment.hash, page: this.metrics.currentPage };
    }
    const rect = (target as HTMLElement).getBoundingClientRect();
    let page: number;
    let lane: 0 | 1 | undefined;
    if (this.spreadLayout) {
      const colX = this.contentX(this.leadingClientX(rect));
      const physical = columnForContentPoint(colX, this.spreadLayout.geometry);
      page = spreadForColumn(this.spreadLayout, physical);
      lane = laneForColumn(this.spreadLayout, physical);
    } else {
      const physical = Math.max(0, Math.floor(this.contentX(this.leadingClientX(rect)) / this.step));
      page = columnToView(physical, this.leadingColumns, this.effectiveColumns);
    }
    if (!Number.isFinite(page) || page < 0 || page >= this.metrics.pageCount) return null;
    return { hash: fragment.hash, page, lane };
  }

  /**
   * Navigate inside the currently laid-out chapter. This is intentionally a
   * synchronous, no-measure path: failed candidates are evaluated on a local
   * anchor copy and leave the current page/anchor/hash untouched.
   */
  navigateWithinCurrentChapter(options: WithinChapterNavigationOptions = {}): boolean {
    const viewer = this.viewer;
    const doc = this.contentDoc;
    if (
      this.disposed ||
      !this._currentPath ||
      !doc ||
      !viewer ||
      (!this.scrollMode && this.step <= 0) ||
      this.metrics.pageCount <= 0 ||
      this.lastState.status !== "ready"
    ) {
      return false;
    }

    // 分页模式才走列换算；滚动模式稍后统一按内容 y 定位。
    if (!this.scrollMode && options.fragment !== undefined) {
      const resolved = this.getWithinChapterFragmentPage(options.fragment);
      if (!resolved) return false;
      syncFragmentHash(this.iframe.contentWindow, resolved.hash);
      this.commitWithinChapterPage(resolved.page, null);
      return true;
    }

    if (!this.scrollMode && options.toStart) {
      syncFragmentHash(this.iframe.contentWindow, "");
      this.commitWithinChapterPage(0, null);
      return true;
    }

    if (this.scrollMode) {
      // 滚动模式：目录 fragment 与阅读锚点都走纵向 y，不经过列步长换算。
      const inset = Math.round(Math.min(24, Math.max(0, viewer.clientHeight * 0.04)));
      if (options.fragment !== undefined) {
        const raw = String(options.fragment);
        const encoded = raw.startsWith("#") ? raw.slice(1) : raw;
        if (encoded.length === 0) {
          syncFragmentHash(this.iframe.contentWindow, "");
          viewer.scrollTop = 0;
          this.syncScrollMetrics(false);
          return true;
        }
        const fragment = getFragmentNavigation(`#${encoded}`);
        const target = fragment ? doc.getElementById(fragment.anchor) : null;
        if (!fragment || !target) return false;
        this.cancelPendingAnchorSample?.();
        syncFragmentHash(this.iframe.contentWindow, fragment.hash);
        this.closeFootnoteForNavigation();
        this.clearSearchHighlightForDocument();
        this.scrollToElement(target, inset);
        this.syncScrollMetrics(false);
        return true;
      }
      if (options.toStart) {
        this.cancelPendingAnchorSample?.();
        syncFragmentHash(this.iframe.contentWindow, "");
        this.closeFootnoteForNavigation();
        this.clearSearchHighlightForDocument();
        viewer.scrollTop = 0;
        this.syncScrollMetrics(false);
        return true;
      }
      const mediaAnchor = options.mediaAnchor ?? options.readingAnchor?.mediaAnchor ?? null;
      const adapted = options.readingAnchor ? adaptNavigationAnchor(options.readingAnchor) : null;
      const targetAnchor: ReadingAnchor | null = adapted
        ? { ...adapted, ...(mediaAnchor ? { mediaAnchor } : {}) }
        : mediaAnchor
          ? {
              index: -1,
              ratio: mediaAnchor.ratio,
              charsRead: 0,
              totalChars: 0,
              textOffset: null,
              textSnippet: null,
              mediaAnchor,
            }
          : null;
      if (!targetAnchor) return false;
      const index = this.textIndex ?? this.buildTextIndex(doc, viewer);
      this.textIndex = index;
      const offset = resolveTextAnchorOffset(index, targetAnchor);
      if (offset === null) {
        if (!mediaAnchor) return false;
        const mediaContentY = this.resolveMediaAnchorContentY(mediaAnchor);
        if (mediaContentY === null) return false;
        this.cancelPendingAnchorSample?.();
        syncFragmentHash(this.iframe.contentWindow, "");
        this.closeFootnoteForNavigation();
        this.clearSearchHighlightForDocument();
        const max = scrollMaxTop(this.scrollMetrics());
        viewer.scrollTop = Math.round(Math.max(0, Math.min(max, mediaContentY - inset)));
        this.anchor = {
          ...targetAnchor,
          index: -1,
          ratio: mediaAnchor.ratio,
          charsRead: 0,
          totalChars: 0,
          textOffset: null,
          textSnippet: null,
          mediaUnits: this.collectMediaElements().length,
          mediaAnchor: { ...mediaAnchor },
        };
        delete this.anchor.textCoordinates;
        this.anchorPath = this._currentPath;
        this.syncScrollMetrics(false);
        return true;
      }
      const position = index.positionForOffset(offset);
      if (!position) return false;
      const range = doc.createRange();
      try {
        range.setStart(position.node, position.rawOffset);
        range.setEnd(position.node, position.rawOffset);
      } catch {
        return false;
      }
      const scrollTop = this.resolveScrollTopForRange(range, inset);
      if (scrollTop === null) return false;
      this.cancelPendingAnchorSample?.();
      syncFragmentHash(this.iframe.contentWindow, "");
      this.closeFootnoteForNavigation();
      this.clearSearchHighlightForDocument();
      viewer.scrollTop = scrollTop;
      this.anchor = {
        ...targetAnchor,
        textOffset: offset,
        textSnippet: index.snippetAt(offset),
        charsRead: offset,
        totalChars: index.totalChars,
        mediaUnits: index.mediaUnits,
      };
      delete this.anchor.textCoordinates;
      this.anchorPath = this._currentPath;
      this.syncScrollMetrics(false);
      return true;
    }

    let fallback: number | null = null;
    if (options.fallbackPage !== undefined && options.fallbackPage !== null) {
      if (!Number.isSafeInteger(options.fallbackPage) || options.fallbackPage < 0) return false;
      fallback = Math.min(options.fallbackPage, this.metrics.pageCount - 1);
    }

    // R4：请求若提供了文本或媒体身份，解析失败就不能用旧页码冒充成功。
    // 只有确实没有任何语义身份（例如旧的纯 page 记录）才允许走 fallbackPage。
    const hasSemanticTextAnchor = Boolean(
      options.readingAnchor &&
        (options.readingAnchor.anchorTextOffset !== null ||
          options.readingAnchor.anchorTextSnippet !== null),
    );
    const mediaAnchor = options.mediaAnchor ?? options.readingAnchor?.mediaAnchor ?? null;
    const semanticTarget = hasSemanticTextAnchor || Boolean(mediaAnchor);
    const adapted = options.readingAnchor ? adaptNavigationAnchor(options.readingAnchor) : null;
    const candidate: ReadingAnchor | null = adapted
      ? { ...adapted, ...(mediaAnchor ? { mediaAnchor } : {}) }
      : mediaAnchor
        ? {
            index: -1,
            ratio: mediaAnchor.ratio,
            charsRead: 0,
            totalChars: 0,
            textOffset: null,
            textSnippet: null,
            mediaAnchor,
          }
        : null;
    if (candidate) {
      // Resolve on a temporary candidate. resolveAnchorCol may clear a stale
      // text anchor while attempting legacy fallback; the live anchor is not
      // touched until the result is known to be usable.
      const previousAnchor = this.anchor;
      const previousPath = this.anchorPath;
      let resolved: ResolvedAnchorColumn | null = null;
      let resolvedCandidate: ReadingAnchor | null = null;
      let resolveFailed = false;
      try {
        this.anchor = candidate;
        this.anchorPath = this._currentPath;
        resolved = this.resolveAnchorCol({ allowLegacy: !semanticTarget });
        resolvedCandidate = this.anchor ? { ...this.anchor } : null;
      } catch {
        resolveFailed = true;
      } finally {
        this.anchor = previousAnchor;
        this.anchorPath = previousPath;
      }
      if (resolveFailed) return false;
      if (resolved && resolvedCandidate && resolved.col >= 0 && resolved.col < this.metrics.pageCount) {
        syncFragmentHash(this.iframe.contentWindow, "");
        this.commitWithinChapterPage(resolved.col, resolvedCandidate);
        return true;
      }
    }
    if (semanticTarget) return false;
    if (fallback === null) return false;
    syncFragmentHash(this.iframe.contentWindow, "");
    this.commitWithinChapterPage(fallback, null);
    return true;
  }

  /**
   * 滚动模式下的视口命令：向上/下移动约 0.9 个可用屏高。
   * 返回是否发生真实移动（未移动说明已在章内边界）。
   */
  scrollByViewport(direction: 1 | -1): boolean {
    return scrollPaginatorByViewport(this as unknown as InputAndFootnotesHost, direction);
  }

  scrollToStart(): void {
    scrollPaginatorToStart(this as unknown as InputAndFootnotesHost);
  }

  scrollToEnd(): void {
    scrollPaginatorToEnd(this as unknown as InputAndFootnotesHost);
  }

  scrollByDelta(deltaY: number): void {
    scrollPaginatorByDelta(this as unknown as InputAndFootnotesHost, deltaY);
  }

  atScrollBoundary(direction: 1 | -1): boolean {
    return isPaginatorAtScrollBoundary(this as unknown as InputAndFootnotesHost, direction);
  }

  projectContinuousScroll(innerTop: number): void {
    projectPaginatorContinuousScroll(this as unknown as InputAndFootnotesHost, innerTop);
  }

  /**
   * 测量真实连续内容高度。
   * 排除 clientHeight 强制下限：基于真实文本、图片、SVG、浮动和正外边距测量。
   * 短章返回真实内容高，纯图片保留尺寸，空章返回 0，长章结合 scrollHeight。
   *
   * B-151/B-154：
   * - 只有绘制盒（rect 宽或高 > 0）才算真实内容；不能用非空 textContent
   *   把 display:none 的隐藏 nav 判成正文；
   * - reader 自己的“全书完”提示不进入 contentHeight；
   * - 有内容时把 viewer 上下 padding 计入 H，尤其不能漏掉末尾 padding；
   * - 没有真实内容时返回 0，padding 不制造空章高度。
   */
  getContinuousContentHeight(): number {
    const viewer = this.viewer;
    const doc = this.contentDoc;
    if (!viewer || !doc) return 0;
    const viewerRect = viewer.getBoundingClientRect();
    if (viewerRect.height <= 0 && viewer.clientHeight <= 0) return 0;

    const win = doc.defaultView;
    // 极简测试替身/异常 DOM 没有 querySelector/children 时按真实滚动范围兜底；
    // 正式 iframe 文档始终走下面的绘制盒测量。
    if (typeof viewer.querySelector !== "function" || !viewer.children) {
      return Math.max(0, viewer.scrollHeight);
    }
    let maxBottom = 0;
    let hasValidContent = false;
    const endEl = viewer.querySelector('[data-reader="chapter-end"]');

    for (const rawChild of Array.from(viewer.children)) {
      if (rawChild === endEl) continue;
      const child = rawChild as Element;
      const rect = child.getBoundingClientRect();
      const hasPaintedBox = rect.height > 0 || rect.width > 0;
      if (!hasPaintedBox) continue;
      hasValidContent = true;
      const style = win?.getComputedStyle(child);
      const mb = style ? parseFloat(style.marginBottom) || 0 : 0;
      const bottom = (rect.bottom - viewerRect.top) + viewer.scrollTop + Math.max(0, mb);
      if (bottom > maxBottom) maxBottom = bottom;
    }

    // 没有元素子节点但存在直接可见文本/替换内容时，Range 的绘制矩形才是
    // 可见性证据；有 chapter-end 时不再用 Range 兜底，避免把“全书完”算成正文。
    if (!hasValidContent && !endEl && (viewer.textContent ?? "").trim().length > 0) {
      try {
        const range = doc.createRange();
        range.selectNodeContents(viewer);
        const rangeRect = range.getBoundingClientRect();
        if (rangeRect.height > 0 || rangeRect.width > 0) {
          hasValidContent = true;
          maxBottom = Math.max(maxBottom, (rangeRect.bottom - viewerRect.top) + viewer.scrollTop);
        }
      } catch {
        // ignore
      }
    }

    if (!hasValidContent) return 0;

    const viewerStyle = win?.getComputedStyle(viewer);
    const paddingBottom = viewerStyle ? Math.max(0, parseFloat(viewerStyle.paddingBottom) || 0) : 0;
    const scrollH = viewer.scrollHeight;
    const clientH = viewer.clientHeight;

    if (scrollH > clientH + 1) {
      const endH = endEl ? (endEl as HTMLElement).offsetHeight : 0;
      return Math.max(maxBottom, scrollH - endH);
    }

    return Math.ceil(maxBottom + paddingBottom);
  }

  /**
   * 给定 iframe 局部阅读线（视口坐标 viewportY），采样可持久化文本锚点及真实内容 y。
   */
  getReadingAnchorAt(viewportY: number): ReadingAnchorAndContentY | null {
    if (!this.viewer || !this.contentDoc) return null;
    const doc = this.contentDoc;
    const viewer = this.viewer;
    const index = this.textIndex ?? this.buildTextIndex(doc, viewer);
    this.textIndex = index;
    const viewerRect = viewer.getBoundingClientRect();
    const x = viewerRect.left + Math.round(viewer.clientWidth * 0.5);
    const y = viewerRect.top + viewportY;
    const anchor = captureAnchorAtPoint({ viewer, doc, index, mode: "scroll", visibleRatio: 0.12 }, { x, y });
    if (!anchor) {
      const fallback = captureVisibleAnchor({ viewer, doc, index, mode: "scroll", visibleRatio: 0.12 });
      if (!fallback) return null;
      return {
        anchor: fallback,
        contentY: viewer.scrollTop + viewportY,
      };
    }
    return {
      anchor,
      contentY: viewer.scrollTop + viewportY,
    };
  }

  /**
   * 重排补偿：把已保存的文本锚点解析回同一文本处的内容纵坐标。
   * 只读当前存活文档，不写任何持久化状态；解析失败返回 null，由调用方回退
   * 到像素锚点。纯图片页没有文字锚点时同样返回 null。
   */
  resolveAnchorContentY(anchor: ReadingAnchor): number | null {
    const doc = this.contentDoc;
    const viewer = this.viewer;
    if (!doc || !viewer) return null;
    const index = this.textIndex ?? this.buildTextIndex(doc, viewer);
    this.textIndex = index;
    const offset = resolveTextAnchorOffset(index, anchor);
    if (offset === null) return null;
    const pos = index.positionForOffset(offset);
    if (!pos) return null;
    const length = pos.node.nodeType === 3 ? (pos.node as Text).data.length : pos.node.childNodes.length;
    const raw = Math.max(0, Math.min(pos.rawOffset, length));
    try {
      const range = doc.createRange();
      range.setStart(pos.node, raw);
      range.collapse(true);
      const rect = range.getBoundingClientRect();
      if (rect.height === 0 && rect.width === 0 && rect.top === 0) return null;
      const viewerRect = viewer.getBoundingClientRect();
      return rect.top - viewerRect.top + viewer.scrollTop;
    } catch {
      return null;
    }
  }

  /**
   * A15 滚动丝带：正文内容盒左右缘（顶层窗口坐标）与半行高，只读。
   * 丝带纵坐标仍用跳转同一套 resolvePersistedAnchorContentY。
   */
  scrollTextEdges(): { left: number; right: number; lineHalf: number } | null {
    const doc = this.contentDoc;
    const viewer = this.viewer;
    if (!doc || !viewer) return null;
    const style = doc.defaultView?.getComputedStyle(viewer);
    const rect = viewer.getBoundingClientRect();
    const host = (doc.defaultView?.frameElement as HTMLElement | null)?.getBoundingClientRect();
    const dx = host?.left ?? 0;
    const body = doc.body ? doc.defaultView?.getComputedStyle(doc.body) : null;
    const fontSize = parseFloat(body?.fontSize ?? "") || 16;
    const lineHeight = parseFloat(body?.lineHeight ?? "") || fontSize * 1.6;
    const left = rect.left + (viewer.clientLeft || 0) + (parseFloat(style?.paddingLeft ?? "") || 0);
    const right = rect.right - (parseFloat(style?.borderRightWidth ?? "") || 0) - (parseFloat(style?.paddingRight ?? "") || 0);
    // 正文按限宽居中（与分页同一 TEXT_MEASURE），丝带挂在版心外侧而不是窗口边。
    const inset = Math.max(0, (right - left - TEXT_MEASURE.maxEm * this.settings.fontSizePx) / 2);
    return { left: left + inset + dx, right: right - inset + dx, lineHalf: lineHeight / 2 };
  }

  /**
   * B-155：只读解析 persisted 文本锚点到当前文档的内容纵坐标。
   * 不写 this.anchor、不滚 viewer、不切换 hash，供连续宿主自行提交外层 S。
   */
  resolvePersistedAnchorContentY(anchor: PersistedNavigationAnchor): number | null {
    const adapted = adaptNavigationAnchor(anchor);
    return adapted ? this.resolveAnchorContentY(adapted) : null;
  }

  /** Resolve a corpus target before a continuous host stores it as a reading position. */
  resolveCorpusNavigationAnchor(anchor: PersistedNavigationAnchor): PersistedNavigationAnchor | null {
    const index = this.textIndex;
    const adapted = adaptNavigationAnchor(anchor);
    if (!index || !adapted) return null;
    const offset = resolveTextAnchorOffset(index, adapted);
    if (offset === null) return null;
    return { ...anchor, anchorTextOffset: offset, anchorTextSnippet: index.snippetAt(offset), textCoordinates: undefined };
  }

  /**
   * ER-0145: canonical text offsets of in-chapter fragments (TOC anchors) for
   * `path`, in input order; null for a missing id. DOM order only, no layout,
   * cached per text index, so page turns and re-layout never re-measure.
   * Returns null when `path` is not the chapter laid out here.
   */
  fragmentTextOffsets(path: string, fragments: readonly string[]): Array<number | null> | null {
    const doc = this.contentDoc;
    const viewer = this.viewer;
    if (this.disposed || !doc || !viewer || path !== this._currentPath || this.lastState.status !== "ready") return null;
    const index = this.textIndex ?? this.buildTextIndex(doc, viewer);
    this.textIndex = index;
    let cache = fragmentOffsetCache.get(index);
    if (!cache) fragmentOffsetCache.set(index, (cache = new Map()));
    const raws = fragments.map((fragment) => fragment.startsWith("#") ? fragment.slice(1) : fragment);
    const missing = [...new Set(raws.filter((raw) => !cache.has(raw)))];
    if (missing.length > 0) {
      const targets = missing.map((raw) => {
        const parsed = raw ? getFragmentNavigation(`#${raw}`) : null;
        return parsed ? doc.getElementById(parsed.anchor) : null;
      });
      const found = targets.filter((target): target is HTMLElement => target !== null);
      const offsets = index.offsetsBeforeNodes(found);
      missing.forEach((raw, i) => {
        const target = targets[i];
        cache.set(raw, target ? offsets[found.indexOf(target)] : null);
      });
    }
    return raws.map((raw) => cache.get(raw) ?? null);
  }

  /**
   * ER-0145: whether a fragment of the laid-out chapter starts on the screen
   * now shown (paginated), or inside the viewport (scroll). One measurement;
   * callers memoize per page.
   */
  fragmentOnCurrentPage(path: string, fragment: string): boolean {
    if (this.disposed || path !== this._currentPath) return false;
    if (!this.scrollMode) return this.getWithinChapterFragmentPage(fragment)?.page === this.metrics.currentPage;
    const viewer = this.viewer;
    const y = this.resolveFragmentContentY(fragment);
    return viewer !== null && y !== null && y >= viewer.scrollTop && y < viewer.scrollTop + viewer.clientHeight;
  }

  fragmentLaneOnCurrentPage(path: string, fragment: string): 0 | 1 | null {
    if (this.disposed || path !== this._currentPath || this.scrollMode || this.spreadLayout?.geometry.columns !== 2) return null;
    const target = this.getWithinChapterFragmentPage(fragment);
    return target?.page === this.metrics.currentPage ? target.lane ?? null : null;
  }

  /**
   * B-155：把当前章 fragment 解析为未裁剪的内容纵坐标
   * （元素顶边 - viewer 内容顶边 + viewer.scrollTop）。绝不遍历其他槽位。
   */
  resolveFragmentContentY(fragment: string): number | null {
    const doc = this.contentDoc;
    const viewer = this.viewer;
    if (!doc || !viewer) return null;
    const raw = fragment.startsWith("#") ? fragment.slice(1) : fragment;
    if (raw.length === 0) return 0;
    const parsed = getFragmentNavigation(`#${raw}`);
    if (!parsed) return null;
    const target = doc.getElementById(parsed.anchor);
    if (!target) return null;
    const rect = target.getBoundingClientRect();
    if (!Number.isFinite(rect.top)) return null;
    return rect.top - viewer.getBoundingClientRect().top + viewer.scrollTop;
  }

  /**
   * B-155：只读解析精确搜索命中的内容纵坐标，供连续宿主统一提交外层 S。
   * 高亮应用仍由 navigateToSearchTarget 在提交时完成，本方法不改变位置/状态。
   */
  resolveSearchTargetContentY(request: PreciseNavigationRequest): number | null {
    return resolvePaginatorSearchTargetContentY(this as unknown as SelectionAndHighlightsHost, request);
  }

  applySearchTargetHighlight(request: PreciseNavigationRequest): PreciseNavigationStatus {
    return applyPaginatorSearchTargetHighlight(this as unknown as SelectionAndHighlightsHost, request);
  }

  /** 本文档中参与纵向定位的媒体元素；顺序即身份，重排后不改变。媒体为 svg 时不二次计嵌套 image。 */
  private collectMediaElements(): Element[] {
    const viewer = this.viewer;
    if (!viewer) return [];
    const elements = Array.from(viewer.querySelectorAll("img, svg, video"));
    return elements.filter((el) => !elements.some((parent) => parent !== el && parent.contains(el)));
  }

  /**
   * B-237: the media actually visible in the sampled column. A full-page image
   * has no text under the sample point, and its element index alone is not a
   * persistable identity. The rect is in the same viewport coordinates as the
   * point (a moving window's transform included), so this only reads layout.
   * The point's column is the media's horizontal span; one beside it is not borrowed.
   */
  private visibleMediaAt(point: VisibleSamplePoint): VisibleMediaSample | null {
    const doc = this.contentDoc;
    const viewer = this.viewer;
    if (!doc || !viewer) return null;
    const viewportHeight = doc.documentElement?.clientHeight || viewer.clientHeight;
    let fallback: VisibleMediaSample | null = null;
    const media = this.collectMediaElements();
    for (let index = 0; index < media.length; index += 1) {
      const element = media[index];
      const rect = element.getBoundingClientRect();
      if (!(rect.width > 0 && rect.height > 0) || point.x < rect.left || point.x > rect.right) continue;
      const top = Math.max(rect.top, 0);
      const bottom = Math.min(rect.bottom, viewportHeight);
      if (bottom <= top) continue;
      const y = Math.max(top, Math.min(bottom, point.y));
      const sample: VisibleMediaSample = {
        element,
        anchor: {
          index,
          tag: element.tagName.toLowerCase(),
          signature: this.mediaSignature(element),
          ratio: Math.max(0, Math.min(1, (y - rect.top) / rect.height)),
        },
      };
      if (point.y >= rect.top && point.y <= rect.bottom) return sample;
      fallback ??= sample;
    }
    return fallback;
  }

  private mediaSignature(el: Element): string {
    const rawSrc =
      el.getAttribute("src") ?? el.getAttribute("href") ?? el.getAttribute("xlink:href") ?? "";
    // ResourceServer 会话每次重启都会生成新的 blob / selis 会话 URL；会话地址
    // 不是可持久化媒体身份，必须排除，否则同一图片在书架重开后无法恢复。
    const src = isLocalBookResourceUrl(rawSrc) ? "" : rawSrc;
    return [
      el.tagName.toLowerCase(),
      el.getAttribute("id") ?? "",
      el.getAttribute("class") ?? "",
      el.getAttribute("viewBox") ?? "",
      src.slice(-96),
    ].join("|");
  }

  private mediaContentTop(viewer: HTMLElement, rect: DOMRect): number {
    const viewerRect = viewer.getBoundingClientRect();
    return rect.top - viewerRect.top + viewer.scrollTop;
  }

  /**
   * 纯图片页的图内锚点：给定 iframe 局部阅读线，返回包含它的媒体身份与
   * 图内纵向比例。阅读线不落在任何媒体内（图文混排、媒体尚未就绪）返回 null，
   * 由调用方回退到文本锚点或像素锚点。
   */
  getMediaAnchorAt(viewportY: number): MediaAnchorAndContentY | null {
    const viewer = this.viewer;
    if (!viewer) return null;
    const contentY = viewer.scrollTop + viewportY;
    const media = this.collectMediaElements();
    for (let index = 0; index < media.length; index += 1) {
      const el = media[index];
      const rect = el.getBoundingClientRect();
      if (rect.height <= 0) continue;
      const top = this.mediaContentTop(viewer, rect);
      if (contentY < top || contentY > top + rect.height) continue;
      return {
        anchor: {
          index,
          tag: el.tagName.toLowerCase(),
          signature: this.mediaSignature(el),
          ratio: Math.max(0, Math.min(1, (contentY - top) / rect.height)),
        },
        contentY,
      };
    }
    return null;
  }

  /** Resolve a saved media identity without guessing a replacement media. */
  private resolveMediaAnchorElement(anchor: MediaReadingAnchor): Element | null {
    const media = this.collectMediaElements();
    let el: Element | undefined = media[anchor.index];
    if (!el || el.tagName.toLowerCase() !== anchor.tag || this.mediaSignature(el) !== anchor.signature) {
      el = media.find((candidate) => this.mediaSignature(candidate) === anchor.signature);
    }
    return el ?? null;
  }

  /**
   * 重排补偿：把已保存的媒体锚点解析回同一图内比例的内容纵坐标。
   * 顺序身份与签名都失效（换文档、换图）时返回 null，不猜替代媒体。
   */
  resolveMediaAnchorContentY(anchor: MediaReadingAnchor): number | null {
    const viewer = this.viewer;
    if (!viewer) return null;
    const el = this.resolveMediaAnchorElement(anchor);
    if (!el) return null;
    const rect = el.getBoundingClientRect();
    if (rect.height <= 0) return null;
    return this.mediaContentTop(viewer, rect) + anchor.ratio * rect.height;
  }

  /**
   * B 树统一内容轴：只读解析章内内容比例 (0..1) 对应的纵向 contentY 与持久化锚点。
   * 不改变任何 DOM、不写内部 scrollTop/采样、不先调用 setPage。
   */
  resolveContentFraction(fraction: number): ResolvedContentFraction | null {
    const viewer = this.viewer;
    const doc = this.contentDoc;
    if (this.disposed || !viewer || !doc) return null;
    const f = Math.max(0, Math.min(1, Number.isFinite(fraction) ? fraction : 0));
    const index = this.textIndex ?? this.buildTextIndex(doc, viewer);
    this.textIndex = index;

    // 1. 有文字（文字章或混排章）：以文字索引为主要内容进度
    if (index && index.totalChars > 0) {
      const N = index.totalChars;
      let offset: number;
      if (f <= 0) {
        offset = 0;
      } else if (f >= 1) {
        offset = N - 1;
      } else {
        offset = Math.min(N - 1, Math.floor(f * N));
      }
      const pos = index.positionForOffset(offset);
      if (!pos) return null;
      const length = pos.node.nodeType === 3 ? (pos.node as Text).data.length : pos.node.childNodes.length;
      const raw = Math.max(0, Math.min(pos.rawOffset, length));
      let contentY: number | null = null;
      try {
        const range = doc.createRange();
        range.setStart(pos.node, raw);
        range.collapse(true);
        const rect = range.getBoundingClientRect();
        if (Number.isFinite(rect.top)) {
          contentY = rect.top - viewer.getBoundingClientRect().top + viewer.scrollTop;
        }
      } catch {
        contentY = null;
      }
      if (contentY === null) {
        const el = pos.node.parentElement;
        if (el) {
          const rect = el.getBoundingClientRect();
          if (Number.isFinite(rect.top)) {
            contentY = rect.top - viewer.getBoundingClientRect().top + viewer.scrollTop;
          }
        }
      }
      if (contentY === null) return null;
      const snippet = index.snippetAt(offset);
      const elementIdx = pos.node.parentElement ? index.elementIndex(pos.node.parentElement, viewer) : -1;
      return {
        contentY,
        anchor: {
          index: elementIdx >= 0 ? elementIdx : -1,
          ratio: 0,
          anchorTextOffset: offset,
          anchorTextSnippet: snippet,
        },
        mediaAnchor: null,
        fraction: N > 0 ? offset / N : 0,
      };
    }

    // 2. 纯媒体章节：按可见媒体列表划分区间
    const media = this.collectMediaElements();
    const M = media.length;
    if (M === 0) return null;

    const mediaIdx = Math.min(M - 1, Math.floor(f * M));
    const mediaRatio = Math.max(0, Math.min(1, f * M - mediaIdx));
    const el = media[mediaIdx];
    const rect = el.getBoundingClientRect();
    if (rect.height <= 0) return null;
    const top = this.mediaContentTop(viewer, rect);
    const contentY = top + mediaRatio * rect.height;
    const elementIdx = Array.from(viewer.querySelectorAll("*:not([data-reader-page-gap])")).indexOf(el as HTMLElement);
    const mediaAnchor: MediaReadingAnchor = {
      index: mediaIdx,
      tag: el.tagName.toLowerCase(),
      signature: this.mediaSignature(el),
      ratio: mediaRatio,
    };
    return {
      contentY,
      anchor: {
        index: elementIdx >= 0 ? elementIdx : -1,
        ratio: mediaRatio,
        anchorTextOffset: null,
        anchorTextSnippet: null,
      },
      mediaAnchor,
      fraction: (mediaIdx + mediaRatio) / M,
    };
  }

  /**
   * 翻到第 i 页（分页）；滚动模式的命令语义由 scrollByViewport 提供。
   * `userInitiated` 只由显式用户命令传入：真实提交后通知宿主，按下/预览/恢复/重排不传。
   */
  setPage(i: number, options?: { userInitiated?: boolean }): void {
    if (!this.viewer) return;
    if (
      !this.scrollMode &&
      this.pageMotion &&
      this.pageMotion.driver instanceof TransformPageMotion &&
      this.pageMotion.driver.active &&
      this.pageMotion.session.state.kind !== "disposed"
    ) {
      const { pageCount } = this.metrics;
      const target = Math.max(0, Math.min(pageCount - 1, Math.floor(i)));
      const sessionOffset =
        target < this.pageMotion.session.pageCount
          ? this.pageMotion.session.offsetOf(target)
          : undefined;
      const targetOffset = Number.isFinite(sessionOffset)
        ? (sessionOffset as number)
        : this.spreadLayout
          ? spreadStart(this.spreadLayout, target)
          : target * this.viewStepPx;
      const previousPage = this.metrics.currentPage;
      const previousLeft = this.pageMotion.driver.read().position;
      const adopted = this.adoptedPageUncommitted || this.pageMotionLivePage !== null;
      this.pageMotion.lease.endContact();
      if (this.pageMotion.session.state.kind !== "idle") {
        this.pageMotion.session.halt();
      }
      this.pageMotionPendingChapter = null;
      this.pageMotionLivePage = null;
      if (
        Number.isFinite(targetOffset) &&
        this.pageMotion.driver.jumpInWindow(targetOffset) &&
        this.pageMotion.session.jumpTo(target)
      ) {
        this.syncExpectedPagedScroll();
        this.pageMotion.lease.settled();
        const moved =
          target !== previousPage ||
          Math.abs(targetOffset - previousLeft) > 0.5 ||
          adopted;
        if (moved) {
          this.closeFootnoteForNavigation();
          this.clearSearchHighlightForDocument();
        }
        this.adoptedPageUncommitted = false;
        this.metrics.currentPage = target;
        if (moved) this.scheduleAnchorSample();
        this.emit(this.readyState(false));
        if (options?.userInitiated && moved) this.notifyUserCommit();
        this.syncPageBackgroundSafe();
        return;
      }
    }
    this.haltPageMotion();
    const { pageCount } = this.metrics;
    const target = Math.max(0, Math.min(pageCount - 1, Math.floor(i)));
    if (this.scrollMode) {
      const moved = this.scrollByViewport(target > this.metrics.currentPage ? 1 : -1);
      if (options?.userInitiated && moved) this.notifyUserCommit();
      return;
    }
    if (this.spreadLayout) {
      const previousPage = this.metrics.currentPage;
      const previousLeft = this.readPagedScroll();
      const adopted = this.adoptedPageUncommitted;
      this.closeFootnoteForNavigation();
      this.clearSearchHighlightForDocument();
      const res = commitSpreadPosition(this.viewportPort, this.spreadLayout, target);
      if (!res.ok) return;
      const moved = res.page !== previousPage || Math.abs(res.scrollLeft - previousLeft) > 0.5 || adopted;
      this.adoptedPageUncommitted = false;
      this.metrics.currentPage = res.page;
      if (moved) this.scheduleAnchorSample();
      this.emit(this.readyState(false));
      if (options?.userInitiated && moved) this.notifyUserCommit();
      if (this.isDisplayReady && !this.livePreview) this.prepareMotion();
      return;
    }
    const targetScrollLeft = target * this.viewStepPx;
    const actuallyMoved =
      target !== this.metrics.currentPage ||
      Math.abs(this.readPagedScroll() - targetScrollLeft) > 0.5;
    if (!actuallyMoved) {
      if (this.adoptedPageUncommitted) {
        this.adoptedPageUncommitted = false;
        this.scheduleAnchorSample();
        this.emit(this.readyState(false));
        if (options?.userInitiated) this.notifyUserCommit();
      }
      if (this.isDisplayReady && !this.livePreview) this.prepareMotion();
      return;
    }
    this.adoptedPageUncommitted = false;
    this.closeFootnoteForNavigation();
    this.clearSearchHighlightForDocument();
    this.writePagedScroll(targetScrollLeft);
    this.metrics.currentPage = target;
    // B-153：普通翻页热路径只登记一次下一帧采样；连续翻页合并为最后一页。
    this.scheduleAnchorSample();
    // 空章判定只由 recompute 负责（此处标记 false，避免误触发自动跳章）
    this.emit(this.readyState(false));
    if (options?.userInitiated) this.notifyUserCommit();
    if (this.isDisplayReady && !this.livePreview) this.prepareMotion();
  }

  /**
   * 拖动翻页的视口端点：当前视觉位置与同章相邻屏的 scrollLeft。会先接管原生
   * 滑动（采纳视觉屏，不移动视口）；滚动模式、无相邻屏或尚未布局时返回 null
   * （调用方回退到跨章过渡）。
   */
  pagedSlideFrame(direction: 1 | -1): { from: number; to: number; page: number } | null {
    if (!this.viewer || this.scrollMode) return null;
    // 原生滑动途中正式页号可能落后：先接管并采纳视觉屏，from 取真实 left。
    const position = this.takeOverNativePaging();
    if (!position) return null;
    const target = position.page + direction;
    if (target < 0 || target >= this.metrics.pageCount) return null;
    if (this.spreadLayout) this.viewportPort.ensureScrollWidth(this.spreadLayout.requiredScrollWidth);
    const offsets = this.nativeSnapOffsets();
    return { from: position.left, to: offsets[target], page: target };
  }

  /**
   * 拖动/动画中间帧：只写视觉 scrollLeft。不改页码、不关弹注、不采样锚点；
   * 结束时由调用方 setPage(目标) 提交，或写回 from 取消。
   */
  previewPagedScroll(scrollLeft: number): void {
    if (!this.viewer || this.scrollMode) return;
    if (this.footnoteOpen()) this.closeFootnoteForNavigation();
    // JS 动画接手时吸附必须关闭，否则中间帧会被就近吸到整页。
    this.disarmNativeSnap();
    this.writePagedScroll(scrollLeft);
    if (this.motionCompanions.length) {
      this.positionCompanions(this.resolvedMotionCompanions(this.nativeSnapOffsets()), scrollLeft);
    }
  }

  /** 跳到页内锚点（分页：元素所在屏；滚动：元素顶边）。 */
  jumpToAnchor(anchor: string): void {
    const doc = this.contentDoc;
    const viewer = this.viewer;
    if (!doc || !viewer) return;
    const el = doc.getElementById(anchor);
    if (!el) return;
    if (this.scrollMode) {
      this.cancelPendingAnchorSample?.();
      this.closeFootnoteForNavigation();
      this.clearSearchHighlightForDocument();
      this.scrollToElement(el, Math.round(Math.min(24, Math.max(0, viewer.clientHeight * 0.04))));
      this.syncScrollMetrics(false);
      return;
    }
    if (this.step <= 0) return;
    this.closeFootnoteForNavigation();
    this.clearSearchHighlightForDocument();
    const rect = el.getBoundingClientRect();
    if (this.spreadLayout) {
      const colX = this.contentX(this.leadingClientX(rect));
      const physical = columnForContentPoint(colX, this.spreadLayout.geometry);
      this.setPage(spreadForColumn(this.spreadLayout, physical));
      return;
    }
    const physical = Math.max(0, Math.floor(this.contentX(this.leadingClientX(rect)) / this.step));
    this.setPage(columnToView(physical, this.leadingColumns, this.effectiveColumns));
  }

  /**
   * 解析书签属于当前布局的哪一屏；缓存解析结果，布局变化时清空。
   * 支持文本 Range、媒体元素与旧页码兜底。
   */
  resolveBookmarkPage(bookmark: BookmarkPlacementInput): number | null {
    if (!this.spreadLayout) {
      return bookmark.page ?? null;
    }
    return this.resolveBookmarkPlacement(bookmark)?.page ?? null;
  }

  /**
   * A15：同一次解析同时给出屏号和它在这一屏的第几页（阅读顺序，0/1）。
   * 与图标变色共用缓存，不另算；旧页码兜底时记为第一页。
   */
  resolveBookmarkPlacement(bookmark: BookmarkPlacementInput): { page: number; lane: 0 | 1 } | null {
    const layout = this.spreadLayout;
    if (!layout) return null;
    const cacheKey = bookmark.id ?? `${bookmark.anchorTextOffset}:${bookmark.mediaAnchor?.index}:${bookmark.page}`;
    const cached = this.bookmarkSpreadCache.get(cacheKey);
    if (cached) return cached;
    let physical: number | null = null;
    if (this.textIndex && bookmark.anchorTextOffset !== undefined && bookmark.anchorTextOffset !== null) {
      const offset = resolveTextAnchorOffset(this.textIndex, {
        textOffset: bookmark.anchorTextOffset,
        textSnippet: bookmark.anchorTextSnippet ?? null,
      });
      if (offset !== null) {
        physical = this.textAnchorPhysicalColumn(this.textIndex, offset);
      }
    }
    if (physical === null && bookmark.mediaAnchor) {
      // Same identity check as restore: index, then signature; never another image.
      const el = this.resolveMediaAnchorElement(bookmark.mediaAnchor);
      if (el && el.getBoundingClientRect().height > 0) {
        const r = el.getBoundingClientRect();
        physical = columnForContentPoint(this.contentX(this.leadingClientX(r)), layout.geometry);
      }
    }
    let placement: { page: number; lane: 0 | 1 } | null = null;
    if (physical !== null) {
      placement = { page: spreadForColumn(layout, physical), lane: laneForColumn(layout, physical) };
    } else if (typeof bookmark.page === "number") {
      placement = { page: Math.max(0, Math.min(layout.pageCount - 1, bookmark.page)), lane: 0 };
    }
    if (placement) this.bookmarkSpreadCache.set(cacheKey, placement);
    return placement;
  }

  /**
   * A15：当前屏各页的外缘（iframe 内坐标）。只读已提交布局，与整开背景同一几何。
   * 宿主按 iframe 的布局位置挂丝带，不能叠加 iframe 翻页动画中的屏幕位移。
   * 滚动、固定版式或尚无布局时返回 null。
   */
  bookmarkPageFrames(slot?: SpreadLeafSlot): { top: number; columns: 1 | 2; frames: BookmarkPageFrame[] } | null {
    const spread = this.visualSpreadOrigin();
    const doc = this.contentDoc;
    const viewer = this.viewer;
    if (!spread || !doc || !viewer || this.fixedLayout || this.lastState.status !== "ready") return null;
    const frames = bookmarkPageFrames({
      contentLeft: spread.contentLeft,
      geometry: spread.geometry,
      measure: TEXT_MEASURE.maxEm * this.settings.fontSizePx,
      viewportLeft: 0,
      viewportRight: doc.documentElement.clientWidth || viewer.clientWidth,
      rtl: spread.rtl,
      present: spread.present,
      slot,
    });
    return {
      top: 0,
      columns: spread.geometry.columns,
      frames,
    };
  }

  /**
   * 当前屏（吸附后的那一屏）第一栏在 iframe 视口里的左缘。与锚点采样同一视觉换算：
   * 运动层窗口模式下 viewer 被加宽、平移，不能直接读它的矩形。
   */
  private visualSpreadOrigin(): {
    contentLeft: number;
    rtl: boolean;
    geometry: SpreadGeometry;
    present: [boolean, boolean];
  } | null {
    const layout = this.spreadLayout;
    if (!this.contentDoc || !this.viewer || !layout || this.scrollMode) return null;
    const page = this.metrics.currentPage;
    const present: [boolean, boolean] = [
      !layout.empty && visibleColumnInterval(layout, page, 0) !== null,
      !layout.empty && visibleColumnInterval(layout, page, 1) !== null,
    ];
    const position = this.readVisualPosition();
    const scroll = this.readPagedScroll();
    const geometry = layout.geometry;
    const origin = resolveStationarySpreadOrigin({
      contentOrigin: this.contentClientOrigin(),
      progression: this.flowProgression,
      visualOffset: position?.snapLeft ?? scroll,
      scrollOffset: scroll,
      columns: geometry.columns,
      columnWidth: geometry.columnWidth,
      columnStep: geometry.columnStep,
    });
    return { ...origin, geometry, present };
  }

  /**
   * A15：在当前屏第 lane 页取书签锚点：这一页的第一行（书签记“这一页从哪里开始”），
   * 页首留白时继续取点，只接受能按文本/媒体身份解析回所选页的位置。
   * 复用阅读进度的取点与视觉换算；不改阅读锚点，没有可定位内容时为 null。
   */
  captureLaneAnchor(lane: 0 | 1): { anchor: ReadingAnchor; text: string | null } | null {
    const doc = this.contentDoc;
    const viewer = this.viewer;
    const spread = this.visualSpreadOrigin();
    if (!doc || !viewer || !spread || viewer.clientWidth <= 0 || !spread.present[lane]) return null;
    const index = this.textIndex ?? this.buildTextIndex(doc, viewer);
    this.textIndex = index;
    const options: AnchorSampleOptions = {
      viewer,
      doc,
      index,
      mode: "paginated",
      visibleRatio: 0.5,
      geometry: {
        progression: this.flowProgression,
        columnWidth: this.effectiveColumnWidth,
        columnStep: this.effectiveColumnStep,
        viewStep: this.effectiveViewStep,
        leadingColumns: this.leadingColumns,
      },
      mediaAt: (point) => this.visibleMediaAt(point),
    };
    const { geometry, rtl } = spread;
    // 栏中线也是正文中线（限宽在栏内居中），与文字方向无关地落在第一行上。
    const physical = rtl ? geometry.columns - 1 - lane : lane;
    const x = spread.contentLeft + physical * geometry.columnStep + geometry.columnWidth / 2;
    const style = doc.defaultView?.getComputedStyle(viewer);
    const top = viewer.getBoundingClientRect().top + (viewer.clientTop || 0) + (parseFloat(style?.paddingTop ?? "") || 0);
    const body = doc.body ? doc.defaultView?.getComputedStyle(doc.body) : null;
    const fontSize = parseFloat(body?.fontSize ?? "") || this.settings.fontSizePx;
    const line = parseFloat(body?.lineHeight ?? "") || fontSize * 1.6;
    const height = viewer.clientHeight;
    const ys = [top + line * 0.5, top + line * 1.5, top + line * 2.5,
      height * 0.5, height * 0.5 - 40, height * 0.5 + 40, height * 0.5 - 80, height * 0.5 + 80]
      .map((y) => Math.round(Math.max(2, Math.min(height - 2, y))));
    for (const y of ys) {
      const anchor = captureAnchorAtPoint(options, { x, y });
      // 空节点只有旧元素索引，保存后会按页码回退到第一栏，右页便会被反复添加。
      if (!anchor || (anchor.textOffset === null && !anchor.mediaAnchor)) continue;
      const placement = this.resolveBookmarkPlacement({
        anchorTextOffset: anchor.textOffset,
        anchorTextSnippet: anchor.textSnippet,
        mediaAnchor: anchor.mediaAnchor,
      });
      // 浏览器 caret 也可能从留白吸附到相邻页；按最终显示书签的同一解析规则校验。
      if (placement?.page !== this.currentPage || placement.lane !== lane) continue;
      return { anchor, text: this.anchorTextFor(anchor) };
    }
    return null;
  }

  /** 当前阅读锚点（供阅读记录持久化与内容进度推算）。 */
  getReadingAnchor(): {
    path: string;
    index: number;
    ratio: number;
    charsRead: number;
    totalChars: number;
    mediaUnits: number;
    textOffset: number | null;
    textSnippet: string | null;
    /** B-237: stable and in-motion readings carry the same media identity. */
    mediaAnchor: MediaReadingAnchor | null;
  } | null {
    // 进度写入、书签、历史快照和关书前必须补齐最新一页采样，不能保存旧页。
    this.flushReadingAnchor();
    if (!this.anchor || !this.anchorPath || this.anchor.textCoordinates === "corpus") return null;
    return this.publicReadingAnchor(this.anchor, this.anchorPath);
  }

  /**
   * Canonical original text for a selection payload. The UI uses this for the
   * explicit "copy original" action, avoiding any inverse conversion of the
   * currently displayed string.
   */
  getOriginalTextForOffsets(start: number, end: number): string | null {
    const index = this.textIndex ?? (this.contentDoc && this.viewer ? this.buildTextIndex(this.contentDoc, this.viewer) : null);
    if (!index) return null;
    this.textIndex = index;
    return index.originalTextForOffsets(start, end);
  }

  /** 当前锚点元素的行文本（书签列表展示用）。 */
  getAnchorText(): string | null {
    this.flushReadingAnchor();
    return this.anchor ? this.anchorTextFor(this.anchor) : null;
  }

  private anchorTextFor(anchor: ReadingAnchor): string | null {
    if (!this.contentDoc || !this.viewer || anchor.textCoordinates === "corpus") return null;
    if (this.textIndex && anchor.textOffset !== null) {
      const pos = this.textIndex.positionForOffset(anchor.textOffset);
      const text = pos?.node.parentElement?.textContent?.replace(/\s+/g, " ").trim();
      if (text) return text.slice(0, 80);
    }
    const all = Array.from(this.viewer.querySelectorAll("*:not([data-reader-page-gap])"));
    if (!Number.isSafeInteger(anchor.index) || anchor.index < 0 || anchor.index >= all.length) return null;
    const el = all[anchor.index] as HTMLElement | undefined;
    if (!el) return null;
    const text = (el.textContent ?? "").replace(/\s+/g, " ").trim();
    return text ? text.slice(0, 80) : null;
  }

  /**
   * 进度/书签/历史的同步位置读数。原生吸附途中（视觉屏与正式页不同或未对齐）
   * 页号取视觉屏，并只在该屏真实可见的正文列内采样；不写 scrollLeft、不撤吸附、
   * 不 emit、不覆盖正式锚点。该状态标 transient：自动保存应跳过，显式保存可用。
   */
  readPositionSnapshot(options: { withText?: boolean } = {}): ReaderPositionSnapshot | null {
    if (this.disposed || !this.viewer || this.lastState.status !== "ready") return null;
    const chapterPath = this._currentPath;
    const empty = this.lastState.empty;
    if (!this.scrollMode) {
      const position = this.readVisualPosition();
      const transient = position && (position.page !== this.metrics.currentPage || !position.aligned ||
        (this.pageMotion && this.pageMotion.session.state.kind !== "idle"));
      if (position && transient) {
        const anchor = this.sampleAnchorAtVisualPosition(position);
        return {
          chapterPath,
          state: { ...this.readyState(empty, position.page), transient: true } as ChapterState,
          readingAnchor: anchor ? this.publicReadingAnchor(anchor, chapterPath) : null,
          anchorText: anchor && options.withText ? this.anchorTextFor(anchor) : null,
        };
      }
    }
    const readingAnchor = this.getReadingAnchor();
    return {
      chapterPath,
      state: this.scrollMode ? this.lastState : this.readyState(empty),
      readingAnchor,
      anchorText: this.anchor && options.withText ? this.anchorTextFor(this.anchor) : null,
    };
  }

  private publicReadingAnchor(anchor: ReadingAnchor, path: string): NonNullable<ReturnType<ChapterPaginator["getReadingAnchor"]>> {
    return {
      path,
      index: anchor.index,
      ratio: anchor.ratio,
      charsRead: anchor.charsRead,
      totalChars: anchor.totalChars,
      mediaUnits: anchor.mediaUnits ?? 0,
      textOffset: anchor.textOffset,
      textSnippet: anchor.textSnippet,
      mediaAnchor: anchor.mediaAnchor ? { ...anchor.mediaAnchor } : null,
    };
  }

  /** 在视觉屏真实可见的正文列内采样（两屏之间时避开另一屏和栏间距）。 */
  private sampleAnchorAtVisualPosition(position: SnapPosition): ReadingAnchor | null {
    const doc = this.contentDoc;
    const viewer = this.viewer;
    if (!doc || !viewer || viewer.clientWidth <= 0) return null;
    const index = this.textIndex ?? this.buildTextIndex(doc, viewer);
    this.textIndex = index;
    // 通用原点：viewer 矩形（含运动层 transform/窗口偏移）+ 内边距，再换算到视觉偏移；
    // 静止时 position.left 就是 scrollLeft。可视范围是 iframe 视口而非 viewer 盒。
    const x = visibleSnapColumnSampleX({
      position,
      contentOriginClientX: this.contentClientOrigin() +
        pageAxisSign(this.flowProgression) * (position.left - this.readPagedScroll()),
      progression: this.flowProgression,
      viewportLeft: 0,
      viewportRight: doc.documentElement.clientWidth || viewer.clientWidth,
      columnWidth: this.effectiveColumnWidth,
      columnStep: this.effectiveColumnStep,
      columns: (this.spreadGeometry?.columns ?? this.effectiveColumns) === 2 ? 2 : 1,
    });
    if (x === null) return null;
    const options: AnchorSampleOptions = {
      viewer,
      doc,
      index,
      mode: "paginated",
      visibleRatio: 0.5,
      geometry: {
        progression: this.flowProgression,
        columnWidth: this.effectiveColumnWidth,
        columnStep: this.effectiveColumnStep,
        viewStep: this.effectiveViewStep,
        leadingColumns: this.leadingColumns,
      },
      mediaAt: (point) => this.visibleMediaAt(point),
    };
    const ys = visibleSamplePoints(options).map(point => point.y);
    const points = this.verticalMode && position.aligned
      ? verticalAnchorPoints(x, ys, this.effectiveColumnWidth, doc.documentElement.clientWidth || viewer.clientWidth)
      : ys.map(y => ({ x, y }));
    return captureFirstAnchor(options, points, Boolean(this.verticalMode));
  }

  /** 恢复阅读锚点（打开书时定位到上次阅读处）。 */
  setReadingAnchor(
    path: string,
    a: PersistedNavigationAnchor | ReadingAnchor | null | undefined
  ): ReadingAnchor | null {
    const persisted: PersistedNavigationAnchor | null = a
      ? "anchorTextOffset" in a
        ? a
        : {
            index: a.index,
            ratio: a.ratio,
            anchorTextOffset: a.textOffset,
            anchorTextSnippet: a.textSnippet,
            textCoordinates: a.textCoordinates,
            mediaAnchor: a.mediaAnchor ?? null,
          }
      : null;
    const adapted = adaptNavigationAnchor(persisted);
    if (!adapted) {
      this.anchor = null;
      this.anchorPath = undefined;
      return null;
    }
    this.cancelPendingAnchorSample?.();
    this.anchor = {
      ...adapted,
      totalChars:
        a && "totalChars" in a && typeof a.totalChars === "number" && Number.isSafeInteger(a.totalChars) && a.totalChars >= 0
          ? a.totalChars
          : adapted.totalChars,
    };
    this.anchorPath = path;
    return { ...this.anchor };
  }

  get pageCount(): number {
    return this.metrics.pageCount;
  }

  get currentPage(): number {
    return this.metrics.currentPage;
  }

  get totalChars(): number {
    return this.textIndex?.totalChars ?? this.anchor?.totalChars ?? 0;
  }

  get mediaUnits(): number {
    return this.collectMediaElements().length;
  }

  /** 预渲染调度器只读快照；不得据此绕过 display-ready 准备边界。 */
  getStateSnapshot(): ChapterState {
    return { ...this.lastState };
  }

  /** 当前已提交章节路径，用于槽位命中校验。 */
  getCurrentPath(): string {
    return this._currentPath;
  }

  /**
   * T-1 preference change reuses the same sampled-anchor reload path as a
   * layout setting change. The old display snapshot is sampled in canonical
   * coordinates before the document is replaced and projected again.
   */
  reloadWithTextProjection(
    preferences: TextProjectionPreferences,
    anchor?: string,
    compiled: CompiledTextProjection | null = null,
  ): Promise<void> {
    return reloadPaginatorWithTextProjection(this as unknown as SettingsAndDiagnosticsHost, preferences, anchor, compiled);
  }

  updateTheme(theme: Theme): boolean {
    const changed = this.settings.theme !== theme;
    const updated = updatePaginatorTheme(this as unknown as SettingsAndDiagnosticsHost, theme);
    if (changed && updated) this.invalidateSnapshot();
    return updated;
  }

  updateSettingsInPlace(settings: ReaderSettings, anchor?: string): Promise<boolean> {
    this.invalidateSnapshot();
    return updatePaginatorSettingsInPlace(this as unknown as SettingsAndDiagnosticsHost, settings, anchor);
  }

  reloadWithSettings(settings: ReaderSettings, anchor?: string): Promise<void> {
    return reloadPaginatorWithSettings(this as unknown as SettingsAndDiagnosticsHost, settings, anchor);
  }

  reloadWithSettingsAndWaitForDisplay(settings: ReaderSettings, anchor?: string): Promise<boolean> {
    return reloadPaginatorWithSettingsAndWaitForDisplay(this as unknown as SettingsAndDiagnosticsHost, settings, anchor);
  }

  protected get currentPath(): string {
    return this._currentPath;
  }

  private _currentPath = "";

  private timerHost(): { setTimeout: typeof setTimeout; clearTimeout: typeof clearTimeout } {
    return typeof window !== "undefined" ? window : globalThis;
  }

  private isPageMotionMoving(): boolean {
    return isPageMotionMoving(this as unknown as NativeSnapAndMotionHost);
  }

  private clearViewportReflowTimers(): void {
    clearPaginatorViewportReflowTimers(this as unknown as SettingsAndDiagnosticsHost);
  }

  private scheduleFrameResizeReflow(): void {
    schedulePaginatorFrameResizeReflow(this as unknown as SettingsAndDiagnosticsHost);
  }

  private scheduleDeferredViewportReflow(loadSeq: number): void {
    schedulePaginatorDeferredViewportReflow(this as unknown as SettingsAndDiagnosticsHost, loadSeq);
  }

  protected flushDeferredViewportReflow(): void {
    flushPaginatorDeferredViewportReflow(this as unknown as SettingsAndDiagnosticsHost);
  }

  private scheduleReflow(): void {
    schedulePaginatorContentReflow(this as unknown as SettingsAndDiagnosticsHost);
  }

  /** 外部触发重排（窗口尺寸变化等）。
   *  不捕获锚点：直接使用上一次稳定状态存下的锚点（缩放前的位置）。 */
  reflow(): void {
    if (this.disposed) return;
    this.clearViewportReflowTimers?.();
    if (this.isPageMotionMoving()) {
      this.scheduleDeferredViewportReflow(this.loadSeq);
      return;
    }
    this.deferredViewportReflowLoadSeq = -1;
    // 本次加载还在首次显示准备中（测量→入口恢复）：不并行另起一轮 measure。
    // 两轮共用同一 loadSeq，互相还原/改写几何与文本索引，会把保存位置
    // 解析到章首并被当作恢复结果写回（ER-0090）。等这一轮结算后再按当时
    // 尺寸补一次；尺寸未变时下面的过滤会直接返回。
    if (this.loadSeq > 0 && this.displayReadySeq !== this.loadSeq) {
      const loadSeq = this.loadSeq;
      if (this.deferredReflowLoadSeq === loadSeq) return;
      this.deferredReflowLoadSeq = loadSeq;
      void this.waitForDisplayReady(loadSeq).then(() => {
        if (this.deferredReflowLoadSeq === loadSeq) this.deferredReflowLoadSeq = -1;
        // 失败结算也补一次：零尺寸等失败加载仍要靠真实尺寸重排恢复。
        if (!this.disposed && loadSeq === this.loadSeq) this.reflow();
      });
      return;
    }
    const targetW = this.iframe.clientWidth;
    const targetH = this.iframe.clientHeight;
    const inFlight = this.measuringViewport?.loadSeq === this.loadSeq ? this.measuringViewport : null;
    // ResizeObserver 在组件挂载和章节切换时也可能回调，即使 iframe 尺寸
    // 完全没变。重复 measure 会先恢复二阶段补偿，造成已稳定盒子短暂跳位。
    if (!inFlight && targetW === this.measuredViewport.width && targetH === this.measuredViewport.height) {
      return;
    }
    if (inFlight && inFlight.width === targetW && inFlight.height === targetH) {
      return;
    }
    if (this.pendingAnchorFrame != null) this.flushReadingAnchor();
    // A real resize can move the marker to another column/page.  Pinned
    // footnotes are position-scoped; same-size ResizeObserver no-ops above
    // must not close anything.
    this.closeFootnoteForNavigation();
    this.reflowMeasureController?.abort();
    this.reflowMeasureController = null;
    const seq = ++this.reflowSeq;
    const loadSeq = this.loadSeq;
    this.measuringViewport = { loadSeq, width: targetW, height: targetH };
    void Promise.resolve(this.measure(loadSeq)).then(
      (measured) => {
        if (this.measuringViewport?.loadSeq === loadSeq && seq === this.reflowSeq) {
          this.measuringViewport = null;
        }
        // 过期测量（更早发起、更晚完成/切章后）直接丢弃，防布局/位置被覆写
        if (!measured || this.disposed || seq !== this.reflowSeq || loadSeq !== this.loadSeq) return;
        if (!this.verticalMode) this.rebuildTextIndexForCurrentDoc();
        void Promise.resolve(this.recompute(true, loadSeq)).then(() => {
          if (
            !this.disposed &&
            seq === this.reflowSeq &&
            loadSeq === this.loadSeq &&
            (this.iframe.clientWidth !== targetW || this.iframe.clientHeight !== targetH)
          ) {
            this.reflow();
          }
        });
      },
      () => {
        if (this.measuringViewport?.loadSeq === loadSeq && seq === this.reflowSeq) {
          this.measuringViewport = null;
        }
      },
    );
  }

  private handleKey(e: KeyboardEvent): void {
    handlePaginatorKey(this as unknown as InputAndFootnotesHost, e);
  }

  private handleWheel(e: WheelEvent): void {
    handlePaginatorWheel(this as unknown as InputAndFootnotesHost, e);
  }

  private handleLinkClick(e: Event): void {
    handlePaginatorLinkClick(this as unknown as InputAndFootnotesHost, e);
  }

  protected showFootnote(a: HTMLAnchorElement, info: FootnoteInfo, pinned: boolean): void {
    showPaginatorFootnote(this as unknown as InputAndFootnotesHost, a, info, pinned);
  }

  private handleFootnoteHoverIn(e: Event): void {
    handlePaginatorFootnoteHoverIn(this as unknown as InputAndFootnotesHost, e);
  }

  private handleFootnoteHoverOut(e: MouseEvent): void {
    handlePaginatorFootnoteHoverOut(this as unknown as InputAndFootnotesHost, e);
  }

  private handleDocClick = (e: Event): void => {
    handlePaginatorDocClick(this as unknown as InputAndFootnotesHost, e);
  };

  protected activateImage(target: Element | null, point: MouseEvent): boolean {
    return activatePaginatorImage(this as unknown as InputAndFootnotesHost, target, point);
  }

  protected imageCandidate(target: Element): Element | null {
    return findPaginatorImageCandidate(target);
  }

  private footnoteOpen(): boolean {
    return isPaginatorFootnoteOpen(this as unknown as InputAndFootnotesHost);
  }

  pinFootnote(): void {
    pinPaginatorFootnote(this as unknown as InputAndFootnotesHost);
  }

  dismissFootnote(): void {
    this.resetFootnote({ notify: false });
  }

  closeForNavigation(): void {
    this.closeFootnoteForNavigation();
  }

  resetWheelAccumulator(): void {
    resetPaginatorWheelAccumulator(this as unknown as InputAndFootnotesHost);
  }

  setFootnoteOverlayHover(over: boolean): void {
    setPaginatorFootnoteOverlayHover(this as unknown as InputAndFootnotesHost, over);
  }

  getFootnoteMarkerRect(): { left: number; top: number; right: number; bottom: number } | null {
    return getPaginatorFootnoteMarkerRect(this as unknown as InputAndFootnotesHost);
  }

  diagnose(): string {
    return diagnosePaginator(this as unknown as SettingsAndDiagnosticsHost);
  }

  /**
   * 释放当前章节持有的资源。expected 用于异步 load 的过期路径：
   * 如果字段已被新 load 改写，则不再重复释放新持有者。
   */
  private releaseResourceHolder(expected?: number | null): void {
    if (this.resourceHolderId === null) return;
    if (expected !== undefined && expected !== null && this.resourceHolderId !== expected) return;
    this.server.releaseHolder?.(this.resourceHolderId);
    this.resourceHolderId = null;
  }

  private cleanupDoc(): void {
    this.mediaPlayback?.dispose();
    this.mediaPlayback = null;
    this.motionCompanions = [];
    this.leadingColumnGap.dispose();
    this.leadingColumnApplied = false;
    this.leadingColumnSupported = false;
    this.chapterFill = null;
    this.fillViewport = null;
    this.releasePageBackground();
    this.themeController?.dispose();
    this.themeController = null;
    this.abortMeasureWaits();
    this.backdropCompatibilitySession.restore();
    this.resetFootnote({ notify: true });
    this.wheelAcc = 0;
    this.scrollWheelAcc = 0;
    if (this.scrollWheelResetTimer !== undefined) {
      globalThis.clearTimeout(this.scrollWheelResetTimer);
      this.scrollWheelResetTimer = undefined;
    }
    this.selectionContextMenuOpen = false;
    this.crossPageSelectionState = null;
    this.selectionContextMenuHandler?.(null);
    this.restoreInlineBoxFixes();
    this.restoreFloatLayoutFixes();
    this.restoreContainedBlockFixes();
    this.restoreContainedMediaFixes();
    this.restoreContainedTableFixes();
    this.trailingFloatSession.restore();
    this.percentageSpacingSession.restore();
    this.restoreCenteredTitleLayout();
    this.centeredTitleCandidate = null;
    this.contentDoc?.removeEventListener("load", this.imgHandler, true);
    this.contentDoc?.removeEventListener("click", this.linkHandler, true);
    this.contentDoc?.removeEventListener("click", this.handleDocClick, true);
    this.contentDoc?.removeEventListener("wheel", this.wheelHandler);
    this.contentDoc?.removeEventListener("keydown", this.keyHandler);
    this.contentDoc?.removeEventListener("mouseover", this.footnoteHoverInHandler, true);
    this.contentDoc?.removeEventListener("mouseout", this.footnoteHoverOutHandler, true);
    this.contentDoc?.removeEventListener("contextmenu", this.contextMenuHandler);
    this.contentDoc?.removeEventListener("selectionchange", this.selectionChangeHandler);
    this.contentDoc?.removeEventListener("scroll", this.scrollHandler, true);
    this.contentDoc?.removeEventListener("scrollend", this.scrollEndHandler, true);
    this.contentDoc?.removeEventListener("pointerdown", this.pointerDownHandler, true);
    this.cancelScrollFrame();
    this.cancelScrollAnimation();
    this.restoreScrollView();
    this.restoreExternalScrollOwnership();
    // Both callers replace this document with about:blank. Drop the scroll
    // snapshot/listeners without a synchronous scrollLeft read/write on it.
    this.restoreCompositedPagedScroll(true);
    this.pagedSwipeCleanup?.();
    this.pagedSwipeCleanup = null;
    this.plainTapCleanup?.();
    this.plainTapCleanup = null;
    this.imageHitCleanup?.();
    this.imageHitCleanup = null;
    this.restoreSpreadReadingAreaStyles();
    this.restoreVerticalShell?.();
    this.restoreVerticalShell = null;
    this.restoreVerticalMediaBounds?.();
    this.restoreVerticalMediaBounds = null;
    this.verticalPageGaps?.dispose();
    this.verticalPageGaps = null;
    this.verticalMode = null;
    this.clearNoteHighlights();
    this.clearSearchHighlightForDocument();
    this.clearTtsHighlight();
    this.ttsTextMap = null;
    this.pendingPrecise = null;
    this.pendingRestoreAnchor = null;
    this.restoreReport = null;
    this.removeTailSpacer();
    this.bookmarkSpreadCache.clear();
    this.spreadLayout = null;
    this.spreadGeometry = null;
    this.spreadArea = null;
    this.curlRevisionAbort?.abort();
    this.curlRevisionAbort = null;
    this.curlPaintRevision++;
    this.contentDoc = null;
    this.viewer = null;
    this.textIndex = null;
    this.textProjectionSession = null;
    this.activeCompiledTextProjection = null;
    this.precomputedTextProjection = null;
    this.pendingFallbackPage = null;
    this.leadingColumns = 0;
    this.effectiveColumns = 1;
    this.scrollPageCount = 1;
    this.lastScrollTop = 0;
    this.scrollGuardState?.clear();
    this.scrollWheelAcc = 0;
    if (this.scrollWheelResetTimer !== undefined) {
      globalThis.clearTimeout(this.scrollWheelResetTimer);
      this.scrollWheelResetTimer = undefined;
    }
    this.chapterCssUrls.revokeAll();
    for (const owned of this.pendingCssUrls) owned.revokeAll();
    this.pendingCssUrls.clear();
    if (this.blobUrl) {
      URL.revokeObjectURL(this.blobUrl);
      this.blobUrl = undefined;
    }
  }

  dispose(): void {
    this.disposePageMotion();
    this.directionSnapshot?.restore();
    this.directionSnapshot = null;
    this.disposed = true;
    this.stopFrameResizeObserver?.();
    this.stopFrameResizeObserver = null;
    this.cancelPendingAnchorSample?.();
    if (this.pendingPrecise) {
      this.reportPreciseStatus(this.pendingPrecise.request, "cancelled", false);
      this.pendingPrecise = null;
    }
    this.loadSeq++;
    this.chapterLoadAbort?.abort();
    this.chapterLoadAbort = null;
    this.backgroundIdleGate = null;
    this.wakeBackgroundGateWaiters();
    this.resolveDisplayReady?.(false);
    this.resolveDisplayReady = null;
    this.clearViewportReflowTimers();
    this.deferredViewportReflowLoadSeq = -1;
    this.measuringViewport = null;
    this.reflowMeasureController = null;
    this.abortMeasureWaits();
    this.timerHost().clearTimeout(this.reflowTimer);
    this.displayGate.dispose();
    this.iframe.removeEventListener("load", this.onIframeLoad);
    this.cleanupDoc();
    this.footnoteHoverGate.dispose();
    this.iframe.src = "about:blank";
    this.releaseResourceHolder();
    this.server = null as any;
  }

  private abortMeasureWaits(): void {
    for (const controller of this.measureControllers) controller.abort();
    this.measureControllers.clear();
  }

  private releasePageBackground(): void {
    this.pageBackground = releasePageBackgroundSlot(this.pageBackground);
  }

  setLeafSlot(slot?: SpreadLeafSlot): void {
    if (this.leafSlot?.side === slot?.side && this.leafSlot?.shift === slot?.shift) return;
    this.leafSlot = slot;
    this.syncPageBackgroundSafe();
  }

  private syncPageBackgroundSafe(targetPage?: number): void {
    try {
      this.pageBackground = syncDualPageBackground(this.pageBackground, {
        doc: this.contentDoc,
        viewer: this.viewer,
        layout: this.spreadLayout,
        disabled: this.scrollMode || this.fixedLayout,
        page: targetPage ?? this.metrics.currentPage,
        progression: this.flowProgression,
        contentOrigin: () => this.contentClientOrigin(),
        visualOffset: this.visualOffset(),
        scrollOffset: this.readPagedScroll(),
        leafSlot: this.leafSlot,
      });
    } catch {
      // 背景层只影响观感；读不到几何时保持上一状态，不拦截阅读状态。
    }
  }

  private emit(s: ChapterState): void {
    // A loading state precedes cleanup of the previous iframe. Do not sample
    // that document's viewport just to update media or a background it is losing.
    if (s.status !== "loading") {
      this.mediaPlayback?.stopIfOutsideViewport();
      this.syncPageBackgroundSafe(s.status === "ready" ? s.currentPage : undefined);
    }
    this.lastState = s;
    if (!this.disposed) this.onState(s);
  }
}
