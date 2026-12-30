import { createElement } from "react";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { parseHTML } from "linkedom";
import type { Book } from "../core/types";
import { createReactDomHarness } from "../test/reactDomHarness";
import { ChapterPaginator, type ChapterPaginatorOptions, type ReadingAnchor } from "./paginator";
import { ResourceServer } from "./resources";
import { DEFAULT_SETTINGS, type ReaderSettings } from "./settings";
import {
  buildFontFallbackCss,
  buildOverrideCss,
  fontFallbackCssChanged,
  overrideStylesheetChanged,
} from "./sanitize";
import { buildThemeCss, createReaderTheme } from "./readerTheme";
import { buildVisibleTextIndex, type VisibleTextIndex } from "./textAnchor";
import { SEARCH_HIGHLIGHT_NAME } from "./searchHighlight";
import { TTS_HIGHLIGHT_NAME } from "./ttsHighlight";
import { selectSettingsReloadKeys } from "../ui/ContinuousReaderView";
import { ContinuousChapterLayout } from "../ui/continuousChapterLayout";

function createAnchor(): ReadingAnchor {
  return {
    index: 0,
    ratio: 0.25,
    charsRead: 4,
    totalChars: 24,
    textOffset: 4,
    textSnippet: "内容第二",
  };
}

function createFakeHighlightApi() {
  const registry = new Map<string, { priority?: number; ranges: unknown[] }>();
  class FakeHighlight {
    priority?: number;
    ranges: unknown[];
    constructor(...ranges: unknown[]) {
      this.ranges = ranges;
    }
  }
  return { registry, FakeHighlight };
}

interface TypographyFixtureOptions {
  settings?: ReaderSettings;
  scrollMode?: boolean;
  withTextIndex?: boolean;
  withHighlightsApi?: boolean;
}

function createTypographyFixture(options: TypographyFixtureOptions = {}) {
  const initialSettings: ReaderSettings = options.settings ?? {
    ...DEFAULT_SETTINGS,
    ...(options.scrollMode ? { readingMode: "scroll" as const } : {}),
  };
  const { document: doc } = parseHTML(`<!DOCTYPE html><html><head>
    <style data-reader="font-fallback">${buildFontFallbackCss(initialSettings)}</style>
    <style>p { line-height: 1.5; font-weight: 400; letter-spacing: 0.2px; word-spacing: 0.5px; }</style>
    <style data-reader="overrides">${buildOverrideCss(initialSettings)}</style>
    <style data-reader="theme">${buildThemeCss(initialSettings.theme)}</style>
  </head><body>
    <epub-viewer id="epub-viewer"><p id="p1">第一段正文内容</p><p id="p2">第二段测试内容在这里</p></epub-viewer>
  </body></html>`);

  const viewer = doc.getElementById("epub-viewer") as unknown as HTMLElement & {
    scrollTop: number;
    scrollLeft: number;
    scrollWidth: number;
    scrollHeight: number;
  };
  const styleProto = Object.getPrototypeOf(viewer.style) as {
    getPropertyPriority?: (property: string) => string;
  };
  if (typeof styleProto.getPropertyPriority !== "function") {
    styleProto.getPropertyPriority = () => "";
  }
  (doc as unknown as { createRange: () => Range }).createRange = () => {
    let startContainer: Node = viewer;
    let startOffset = 0;
    let endContainer: Node = viewer;
    let endOffset = 0;
    return {
      get startContainer() { return startContainer; },
      get startOffset() { return startOffset; },
      get endContainer() { return endContainer; },
      get endOffset() { return endOffset; },
      setStart(node: Node, offset: number) { startContainer = node; startOffset = offset; },
      setEnd(node: Node, offset: number) { endContainer = node; endOffset = offset; },
      selectNodeContents(node: Node) {
        startContainer = node;
        startOffset = 0;
        endContainer = node;
        endOffset = node.nodeType === 3 ? (node as Text).data.length : node.childNodes.length;
      },
      collapse(toStart?: boolean) {
        if (toStart) { endContainer = startContainer; endOffset = startOffset; }
        else { startContainer = endContainer; startOffset = endOffset; }
      },
      getClientRects: () => [] as unknown as DOMRectList,
      getBoundingClientRect: () => ({ left: 0, top: 0, right: 0, bottom: 0, width: 0, height: 0, x: 0, y: 0, toJSON() {} }),
    } as unknown as Range;
  };
  Object.defineProperty(viewer, "clientWidth", { value: 800, configurable: true });
  Object.defineProperty(viewer, "clientHeight", { value: 600, configurable: true });
  Object.defineProperty(viewer, "scrollWidth", { value: 2400, configurable: true });
  Object.defineProperty(viewer, "scrollHeight", { value: 1800, configurable: true });
  viewer.getBoundingClientRect = (() => ({
    left: 0,
    top: 0,
    right: 800,
    bottom: 600,
    width: 800,
    height: 600,
    x: 0,
    y: 0,
    toJSON() {},
  })) as typeof viewer.getBoundingClientRect;
  viewer.scrollTop = 0;
  viewer.scrollLeft = 0;

  const highlightApi = options.withHighlightsApi ? createFakeHighlightApi() : null;
  const view = Object.create(doc.defaultView ?? {}) as Window & {
    CSS?: { highlights?: Map<string, unknown> };
    Highlight?: unknown;
  };
  if (highlightApi) {
    view.CSS = { highlights: highlightApi.registry as unknown as Map<string, unknown> };
    view.Highlight = highlightApi.FakeHighlight;
  }
  view.getComputedStyle = (() => ({
    paddingLeft: "0",
    paddingRight: "0",
    paddingTop: "0",
    paddingBottom: "0",
    marginLeft: "0",
    marginRight: "0",
    marginTop: "0",
    marginBottom: "0",
    borderLeftWidth: "0",
    borderRightWidth: "0",
    direction: "ltr",
    writingMode: "horizontal-tb",
    color: "rgb(17, 17, 17)",
    backgroundColor: "rgba(0, 0, 0, 0)",
    backgroundImage: "none",
    backdropFilter: "none",
    webkitBackdropFilter: "none",
    opacity: "1",
    display: "block",
    visibility: "visible",
    columnCount: "1",
    position: "static",
    transform: "none",
    float: "none",
    boxSizing: "border-box",
    width: "800px",
    minWidth: "0px",
    maxWidth: "none",
  })) as unknown as typeof window.getComputedStyle;
  Object.defineProperty(doc, "defaultView", { value: view, configurable: true });
  Object.defineProperty(doc, "readyState", { value: "complete", configurable: true });
  Object.defineProperty(doc, "styleSheets", { value: [], configurable: true });
  Object.defineProperty(doc, "fonts", { value: { status: "loaded", ready: Promise.resolve() }, configurable: true });
  (doc as unknown as { elementFromPoint: () => Element | null }).elementFromPoint = () => null;

  const iframe = {
    style: {},
    src: "blob:chapter-1",
    clientWidth: 800,
    clientHeight: 600,
    addEventListener() {},
    removeEventListener() {},
    contentDocument: doc,
  } as unknown as HTMLIFrameElement;

  const paginator = new ChapterPaginator({
    iframe,
    server: { textFor: () => "chapter" } as never,
    settings: initialSettings,
    strictXml: true,
    onState: vi.fn(),
  });

  const p = paginator as unknown as Record<string, any>;
  const themeController = createReaderTheme({
    doc,
    theme: initialSettings.theme,
    userOwnsColor: p.userOwnsColorForDocument(doc),
  });

  let textIndex: VisibleTextIndex | null = null;
  if (options.withTextIndex) {
    textIndex = buildVisibleTextIndex(doc, viewer);
  }

  Object.assign(p, {
    contentDoc: doc,
    viewer,
    _currentPath: "Text/ch01.xhtml",
    loadSeq: 1,
    displayReadySeq: 1,
    displayReadyResult: true,
    themeController,
    anchor: createAnchor(),
    anchorPath: "Text/ch01.xhtml",
    metrics: { currentPage: 0, pageCount: 3 },
    step: options.scrollMode ? 0 : 800,
    pageWidth: 800,
    effectiveColumns: 1,
    verticalMode: null,
    lastScrollTop: 0,
    textIndex,
    noteHighlightsApplied: Boolean(options.withTextIndex),
  });

  return { paginator, p, doc, viewer, iframe, highlightApi, initialTextIndex: textIndex };
}

describe("1. CSS custom properties fast path for typography sliders", () => {
  it("updates lineHeight, fontWeight, letterSpacingPx, and wordSpacingPx via CSS vars without rewriting <style data-reader='overrides'> on subsequent drag ticks and restores exact follow-book on undefined", async () => {
    const f = createTypographyFixture();
    vi.spyOn(f.p, "measure").mockResolvedValue(true);
    vi.spyOn(f.p, "recompute").mockResolvedValue(true);
    vi.spyOn(f.p, "rebuildTextIndexForCurrentDoc").mockImplementation(() => {});

    const overridesEl = f.doc.querySelector('style[data-reader="overrides"]') as HTMLStyleElement;
    const fallbackEl = f.doc.querySelector('style[data-reader="font-fallback"]') as HTMLStyleElement;
    let overrideWrites = 0;
    let fallbackWrites = 0;
    const rawOverrideDesc = Object.getOwnPropertyDescriptor(Object.getPrototypeOf(overridesEl), "textContent")
      ?? Object.getOwnPropertyDescriptor(overridesEl, "textContent");
    const trackWrites = (el: HTMLStyleElement, onWrite: () => void) => {
      let current = el.textContent ?? "";
      Object.defineProperty(el, "textContent", {
        configurable: true,
        get: () => current,
        set: (value: string) => {
          onWrite();
          current = value;
          rawOverrideDesc?.set?.call(el, value);
        },
      });
    };
    trackWrites(overridesEl, () => { overrideWrites++; });
    trackWrites(fallbackEl, () => { fallbackWrites++; });

    // Initial transition undefined -> defined writes overrides ONCE per newly activated property.
    await f.paginator.updateSettingsInPlace({
      ...DEFAULT_SETTINGS,
      lineHeight: 1.5,
      fontWeight: 400,
      letterSpacingPx: 0,
      wordSpacingPx: 0,
    });
    expect(overrideWrites).toBe(1);
    expect(fallbackWrites).toBe(0);
    expect(overridesEl.textContent).toContain("line-height: var(--reader-line-height, 1.5) !important;");
    expect(overridesEl.textContent).toContain("font-weight: var(--reader-font-weight, 400) !important;");
    expect(overridesEl.textContent).toContain("letter-spacing: var(--reader-letter-spacing, 0px) !important;");
    expect(overridesEl.textContent).toContain("word-spacing: var(--reader-word-spacing, 0px) !important;");

    // Rapid slider sweeps across ALL typography sliders -> ZERO stylesheet rewrites!
    const sweeps: Array<Partial<ReaderSettings>> = [
      { fontSizePx: 18, lineHeight: 1.6 },
      { fontSizePx: 20, lineHeight: 1.8 },
      { fontSizePx: 22, lineHeight: 2.1 },
      { fontWeight: 500 },
      { fontWeight: 700 },
      { letterSpacingPx: 1 },
      { letterSpacingPx: 3 },
      { wordSpacingPx: 2 },
      { wordSpacingPx: 6 },
      { pageMarginsPx: { top: 30, right: 24, bottom: 30, left: 24 }, gapPx: 40 },
    ];
    let current: ReaderSettings = {
      ...DEFAULT_SETTINGS,
      lineHeight: 1.5,
      fontWeight: 400,
      letterSpacingPx: 0,
      wordSpacingPx: 0,
    };
    for (const delta of sweeps) {
      current = { ...current, ...delta };
      const ok = await f.paginator.updateSettingsInPlace(current);
      expect(ok).toBe(true);
    }
    expect(overrideWrites).toBe(1);
    expect(fallbackWrites).toBe(0);
    expect(f.doc.documentElement.style.getPropertyValue("--reader-font-size")).toBe("22px");
    expect(f.doc.documentElement.style.getPropertyValue("--reader-line-height")).toBe("2.1");
    expect(f.doc.documentElement.style.getPropertyValue("--reader-font-weight")).toBe("700");
    expect(f.doc.documentElement.style.getPropertyValue("--reader-letter-spacing")).toBe("3px");
    expect(f.doc.documentElement.style.getPropertyValue("--reader-word-spacing")).toBe("6px");

    // Resetting back to "follow book" (undefined) removes both CSS vars AND override rules.
    await f.paginator.updateSettingsInPlace({
      ...current,
      lineHeight: undefined,
      fontWeight: undefined,
      letterSpacingPx: undefined,
      wordSpacingPx: undefined,
    });
    expect(overrideWrites).toBe(2);
    expect(f.doc.documentElement.style.getPropertyValue("--reader-line-height")).toBe("");
    expect(f.doc.documentElement.style.getPropertyValue("--reader-font-weight")).toBe("");
    expect(f.doc.documentElement.style.getPropertyValue("--reader-letter-spacing")).toBe("");
    expect(f.doc.documentElement.style.getPropertyValue("--reader-word-spacing")).toBe("");
    expect(overridesEl.textContent).not.toContain("line-height:");
    expect(overridesEl.textContent).not.toContain("font-weight:");
    expect(overridesEl.textContent).not.toContain("letter-spacing:");
    expect(overridesEl.textContent).not.toContain("word-spacing:");
  });

  it("overrideStylesheetChanged and fontFallbackCssChanged accurately distinguish var-only ticks from structural stylesheet edits", () => {
    const base: ReaderSettings = {
      ...DEFAULT_SETTINGS,
      lineHeight: 1.6,
      fontWeight: 500,
      letterSpacingPx: 1,
      wordSpacingPx: 2,
    };
    // Pure numeric typography, margin, gap, column, direction, theme deltas require NO stylesheet rebuild.
    expect(overrideStylesheetChanged(base, {
      ...base,
      fontSizePx: 24,
      lineHeight: 2.0,
      fontWeight: 700,
      letterSpacingPx: 4,
      wordSpacingPx: 8,
      gapPx: 48,
      columnsPerView: 2,
      pageMarginsPx: { top: 40, right: 40, bottom: 40, left: 40 },
      theme: "dark",
      pageDirection: "ltr",
    })).toBe(false);
    expect(fontFallbackCssChanged(base, { ...base, fontSizePx: 24, lineHeight: 2.0 })).toBe(false);

    // Structural changes MUST trigger stylesheet rebuild.
    expect(overrideStylesheetChanged(base, { ...base, lineHeight: undefined })).toBe(true);
    expect(overrideStylesheetChanged(base, { ...base, fontWeight: undefined })).toBe(true);
    expect(overrideStylesheetChanged(base, { ...base, letterSpacingPx: undefined })).toBe(true);
    expect(overrideStylesheetChanged(base, { ...base, wordSpacingPx: undefined })).toBe(true);
    expect(overrideStylesheetChanged(base, { ...base, txtIndent: true })).toBe(true);
    expect(overrideStylesheetChanged(base, { ...base, forceHorizontal: true })).toBe(true);
    expect(overrideStylesheetChanged(base, { ...base, illustrationLayout: "inline" })).toBe(true);
    expect(overrideStylesheetChanged(base, { ...base, customFontName: "MyFont", forceFontOverride: true })).toBe(true);
    expect(fontFallbackCssChanged(base, { ...base, customFontName: "MyFont" })).toBe(true);
    expect(fontFallbackCssChanged(base, { ...base, splitHeadingFont: true, headingFontName: "HeadFont" })).toBe(true);

    // Switching a system fallback font (forceFontOverride=false) updates font-fallback ONLY, not overrides.
    expect(fontFallbackCssChanged(
      { ...base, fontSource: "system", customFontName: "FontA", forceFontOverride: false },
      { ...base, fontSource: "system", customFontName: "FontB", forceFontOverride: false },
    )).toBe(true);
    expect(overrideStylesheetChanged(
      { ...base, fontSource: "system", customFontName: "FontA", forceFontOverride: false },
      { ...base, fontSource: "system", customFontName: "FontB", forceFontOverride: false },
    )).toBe(false);
  });
});

describe("2. Single applyContainedContentFit() pass on horizontal updateSettingsInPlace", () => {
  it("runs applyContainedContentFit exactly once (not twice) during horizontal updateSettingsInPlace, while still refitting when backdrop compensation applied", async () => {
    const f = createTypographyFixture({ withTextIndex: true });
    const fitSpy = vi.spyOn(f.p, "applyContainedContentFit").mockImplementation(() => {});
    vi.spyOn(f.p, "recomputeInner").mockImplementation(() => {});
    vi.spyOn(f.p, "prepareMotion").mockImplementation(() => {});

    // Normal horizontal typography reflow: measure() runs applyContainedContentFit once,
    // recompute(true, loadSeq, { contentFitFresh: true }) skips the redundant second pass.
    const ok = await f.paginator.updateSettingsInPlace({
      ...DEFAULT_SETTINGS,
      fontSizePx: 20,
    });
    expect(ok).toBe(true);
    expect(fitSpy).toHaveBeenCalledTimes(1);

    // When backdrop compensation WAS applied during measure(), recompute() STILL runs a refit pass.
    fitSpy.mockClear();
    f.p.backdropCompatibilitySession = {
      applied: true,
      apply() { this.applied = true; },
      restore() {},
    };
    const okBackdrop = await f.paginator.updateSettingsInPlace({
      ...DEFAULT_SETTINGS,
      fontSizePx: 22,
    });
    expect(okBackdrop).toBe(true);
    expect(fitSpy).toHaveBeenCalledTimes(2);
  });
});

describe("3. Preserve textIndex and highlights across pure typography updateSettingsInPlace", () => {
  it("preserves VisibleTextIndex, anchor, and note/search/TTS CSS Custom Highlights across rapid typography sweeps without rebuilding textIndex", async () => {
    const f = createTypographyFixture({ withTextIndex: true, withHighlightsApi: true });
    const initialIndex = f.initialTextIndex!;
    const rebuildSpy = vi.spyOn(f.p, "rebuildTextIndexForCurrentDoc");
    vi.spyOn(f.p, "applyContainedContentFit").mockImplementation(() => {});
    vi.spyOn(f.p, "recomputeInner").mockImplementation(() => {});
    vi.spyOn(f.p, "prepareMotion").mockImplementation(() => {});

    // Register note, search, and TTS highlights against the chapter DOM before dragging sliders.
    f.paginator.setNotes([
      {
        id: "n1",
        startTextOffset: 0,
        endTextOffset: 4,
        startTextSnippet: "第一段正",
        endTextSnippet: "第一段正",
        selectedText: "第一段正",
        style: "highlight",
        color: "#ffee88",
      },
    ]);
    const searchRange = initialIndex.rangeForOffsets(f.doc, 4, 7)!;
    const ttsRange = initialIndex.rangeForOffsets(f.doc, 7, 12)!;
    const hlRegistry = f.highlightApi!.registry;
    hlRegistry.set(SEARCH_HIGHLIGHT_NAME, new f.highlightApi!.FakeHighlight(searchRange));
    hlRegistry.set(TTS_HIGHLIGHT_NAME, new f.highlightApi!.FakeHighlight(ttsRange));
    const noteHighlightBefore = hlRegistry.get("reader-hl-highlight-ffee88");
    const searchHighlightBefore = hlRegistry.get(SEARCH_HIGHLIGHT_NAME);
    const ttsHighlightBefore = hlRegistry.get(TTS_HIGHLIGHT_NAME);
    expect(noteHighlightBefore).toBeDefined();

    // Sweep fontSize, lineHeight, pageMargins, fontWeight, letterSpacing, wordSpacing, gapPx, customFontName.
    const steps: ReaderSettings[] = [
      { ...DEFAULT_SETTINGS, fontSizePx: 18 },
      { ...DEFAULT_SETTINGS, fontSizePx: 20, lineHeight: 1.8 },
      { ...DEFAULT_SETTINGS, fontSizePx: 20, lineHeight: 2.0, pageMarginsPx: { top: 32, right: 32, bottom: 32, left: 32 } },
      { ...DEFAULT_SETTINGS, fontSizePx: 20, lineHeight: 2.0, fontWeight: 600, letterSpacingPx: 1, wordSpacingPx: 2, gapPx: 40 },
      { ...DEFAULT_SETTINGS, fontSizePx: 22, lineHeight: 2.0, customFontName: "Noto Serif SC" },
    ];
    for (const next of steps) {
      expect(await f.paginator.updateSettingsInPlace(next)).toBe(true);
    }

    expect(rebuildSpy).not.toHaveBeenCalled();
    expect(f.p.textIndex).toBe(initialIndex);
    expect(f.p.anchor).toEqual(createAnchor());
    expect(hlRegistry.get("reader-hl-highlight-ffee88")).toBe(noteHighlightBefore);
    expect(hlRegistry.get(SEARCH_HIGHLIGHT_NAME)).toBe(searchHighlightBefore);
    expect(hlRegistry.get(TTS_HIGHLIGHT_NAME)).toBe(ttsHighlightBefore);

    // customCss change CAN alter element visibility (display:none), so it MUST rebuild textIndex.
    expect(
      await f.paginator.updateSettingsInPlace({
        ...steps.at(-1)!,
        customCss: "#p2 { display: none; }",
      }),
    ).toBe(true);
    expect(rebuildSpy).toHaveBeenCalledTimes(1);
    expect(f.p.textIndex).not.toBe(initialIndex);
  });

  it("still rebuilds textIndex when verticalMode is active or on scroll-mode chapter-end change, while preserving it across pure scroll typography ticks", async () => {
    const scrollFix = createTypographyFixture({ scrollMode: true, withTextIndex: true });
    const scrollRebuildSpy = vi.spyOn(scrollFix.p, "rebuildTextIndexForCurrentDoc");
    vi.spyOn(scrollFix.p, "applyContainedContentFit").mockImplementation(() => {});
    vi.spyOn(scrollFix.p, "applyScrollRestore").mockReturnValue(true);
    vi.spyOn(scrollFix.paginator, "getContinuousContentHeight").mockReturnValue(1200);
    const initialScrollIndex = scrollFix.initialTextIndex!;

    // Pure typography change in scroll mode preserves textIndex.
    expect(await scrollFix.paginator.updateSettingsInPlace({
      ...DEFAULT_SETTINGS,
      readingMode: "scroll",
      fontSizePx: 20,
    })).toBe(true);
    expect(scrollRebuildSpy).not.toHaveBeenCalled();
    expect(scrollFix.p.textIndex).toBe(initialScrollIndex);

    // Custom CSS change in scroll mode rebuilds textIndex inside recomputeScroll().
    expect(await scrollFix.paginator.updateSettingsInPlace({
      ...DEFAULT_SETTINGS,
      readingMode: "scroll",
      fontSizePx: 20,
      customCss: "p { visibility: hidden; }",
    })).toBe(true);
    expect(scrollRebuildSpy).toHaveBeenCalledTimes(1);

    // Vertical mode paginator always rebuilds textIndex.
    const vertFix = createTypographyFixture({ withTextIndex: true });
    vertFix.p.verticalMode = "vertical-rl";
    const vertMeasureSpy = vi.spyOn(vertFix.p, "measure").mockImplementation(async () => {
      vertFix.p.textIndex = null;
      return true;
    });
    const vertRecomputeSpy = vi.spyOn(vertFix.p, "recompute").mockResolvedValue(true);
    expect(await vertFix.paginator.updateSettingsInPlace({ ...DEFAULT_SETTINGS, fontSizePx: 19 })).toBe(true);
    // Called without preserveTextIndex option because verticalMode is active.
    expect(vertMeasureSpy).toHaveBeenCalledWith(1);
    expect(vertRecomputeSpy).toHaveBeenCalledWith(true, 1, { contentFitFresh: true });
  });
});

describe("4. livePreview fast path on ChapterPaginator", () => {
  it("defers prepareMotion during slider drag and immediately restores + invalidates snapshots on release", async () => {
    const f = createTypographyFixture({ withTextIndex: true });
    vi.spyOn(f.p, "applyContainedContentFit").mockImplementation(() => {});
    vi.spyOn(f.p, "recomputeInner").mockImplementation(() => {});
    const prepareSpy = vi.spyOn(f.p, "prepareMotion").mockImplementation(() => {});
    const invalidateSpy = vi.spyOn(f.paginator, "invalidateSnapshot");
    const driverInvalidate = vi.fn();
    f.p.pageMotion = {
      driver: { active: false, invalidateSnapshot: driverInvalidate, dispose() {} },
      session: { state: { kind: "idle" }, dispose() {} },
      lease: { dispose() {} },
      key: "k1",
      viewer: f.viewer,
    };
    const revBefore = f.p.curlPaintRevision as number;

    f.paginator.setLivePreview(true);
    // Multiple rapid drag ticks must NOT call prepareMotion().
    for (const fontSizePx of [18, 19, 20, 21, 22]) {
      expect(await f.paginator.updateSettingsInPlace({ ...DEFAULT_SETTINGS, fontSizePx })).toBe(true);
    }
    expect(prepareSpy).not.toHaveBeenCalled();

    // Release slider -> invalidates snapshots (bumping curlPaintRevision) and restores prepareMotion() ONCE.
    const revBeforeRelease = f.p.curlPaintRevision as number;
    invalidateSpy.mockClear();
    f.paginator.setLivePreview(false);
    expect(invalidateSpy).toHaveBeenCalledTimes(1);
    expect(f.p.curlPaintRevision).toBeGreaterThan(revBeforeRelease);
    expect(f.p.curlPaintRevision).toBeGreaterThan(revBefore);
    expect(prepareSpy).toHaveBeenCalledTimes(1);

    // Calling setLivePreview(false) again is a no-op.
    f.paginator.setLivePreview(false);
    expect(prepareSpy).toHaveBeenCalledTimes(1);
    expect(invalidateSpy).toHaveBeenCalledTimes(1);

    // Subsequent non-preview reflow resumes normal prepareMotion() behavior.
    expect(await f.paginator.updateSettingsInPlace({ ...DEFAULT_SETTINGS, fontSizePx: 23 })).toBe(true);
    expect(prepareSpy).toHaveBeenCalledTimes(2);
  });

  it("defers prepareMotion until in-flight measure() settles if setLivePreview(false) arrives mid-measure", async () => {
    const f = createTypographyFixture({ withTextIndex: true });
    vi.spyOn(f.p, "applyContainedContentFit").mockImplementation(() => {});
    vi.spyOn(f.p, "recomputeInner").mockImplementation(() => {});
    const prepareSpy = vi.spyOn(f.p, "prepareMotion").mockImplementation(() => {});
    let finishMeasure!: (ok: boolean) => void;
    vi.spyOn(f.p, "measure").mockImplementation(
      () => new Promise<boolean>((resolve) => { finishMeasure = resolve; }),
    );

    f.paginator.setLivePreview(true);
    const pendingReflow = f.paginator.updateSettingsInPlace({ ...DEFAULT_SETTINGS, fontSizePx: 21 });
    expect(f.p.measuringViewport).not.toBeNull();

    // Release slider while measure() is still awaiting: must NOT prematurely call prepareMotion().
    f.paginator.setLivePreview(false);
    expect(prepareSpy).not.toHaveBeenCalled();

    // Once measure() resolves, recompute() runs with livePreview === false and calls prepareMotion() once.
    finishMeasure(true);
    expect(await pendingReflow).toBe(true);
    expect(prepareSpy).toHaveBeenCalledTimes(1);
  });
});

describe("5. ContinuousReaderView livePreview visible-slot prioritization", () => {
  it("selectSettingsReloadKeys selects only visible + anchor slots during livePreview and all projected slots on release", () => {
    const layout = new ContinuousChapterLayout([
      { key: "0:c0.xhtml", height: 600, measured: true },
      { key: "1:c1.xhtml", height: 600, measured: true },
      { key: "2:c2.xhtml", height: 600, measured: true },
      { key: "3:c3.xhtml", height: 600, measured: true },
      { key: "4:c4.xhtml", height: 600, measured: true },
    ]);
    // Viewport at c2 [1200, 1800) with overscan 1.5*V = 900 -> projects c0..c4, only c2 is visible.
    const projections = layout.project(1200, 600, 900, 0);
    expect(projections.map((p) => p.box.key)).toEqual([
      "0:c0.xhtml",
      "1:c1.xhtml",
      "2:c2.xhtml",
      "3:c3.xhtml",
      "4:c4.xhtml",
    ]);

    expect([...selectSettingsReloadKeys(projections, true, "2:c2.xhtml")]).toEqual(["2:c2.xhtml"]);
    expect([...selectSettingsReloadKeys(projections, false, "2:c2.xhtml")]).toEqual([
      "0:c0.xhtml",
      "1:c1.xhtml",
      "2:c2.xhtml",
      "3:c3.xhtml",
      "4:c4.xhtml",
    ]);

    // Across a chapter boundary (c1 + c2 both visible), includes both visible chapters and skips buffers.
    const boundaryProjections = layout.project(900, 600, 900, 0);
    expect([...selectSettingsReloadKeys(boundaryProjections, true, "1:c1.xhtml")]).toEqual([
      "1:c1.xhtml",
      "2:c2.xhtml",
    ]);
  });

  describe("ContinuousReaderView integration", () => {
    let dom: ReturnType<typeof createReactDomHarness>;

    beforeEach(() => {
      vi.useFakeTimers();
      dom = createReactDomHarness({ animationFrames: 16, resizeObserver: true });
    });

    afterEach(async () => {
      await dom.dispose();
      vi.useRealTimers();
      vi.resetModules();
    });

    it("reflows only visible chapter slot(s) during livePreview drag and syncs deferred buffer slots on release", async () => {
      vi.resetModules();
      interface FakeSlotPaginator {
        path: string;
        isDisplayReady: boolean;
        updateSettingsInPlace: ReturnType<typeof vi.fn>;
        reloadWithSettingsAndWaitForDisplay: ReturnType<typeof vi.fn>;
        ready: () => void;
      }
      const created: FakeSlotPaginator[] = [];
      class FakeContinuousPaginator implements FakeSlotPaginator {
        path = "";
        isDisplayReady = false;
        setNotes = vi.fn();
        setEndText = vi.fn();
        setContinuousBleed = vi.fn();
        setTextProjectionPreferences = vi.fn();
        setLayoutSettledHandler = vi.fn();
        dispose = vi.fn();
        projectContinuousScroll = vi.fn();
        closeForNavigation = vi.fn();
        isMeasuredForViewport = () => true;
        getContinuousContentHeight = () => 1200;
        getReadingAnchorAt = () => null;
        getMediaAnchorAt = () => null;
        getStateSnapshot = () => ({ status: "ready" as const, empty: false, pageCount: 1, currentPage: 0 });
        updateTheme = vi.fn(() => true);
        updateSettingsInPlace = vi.fn(async () => true);
        reloadWithSettingsAndWaitForDisplay = vi.fn(async () => true);
        load = vi.fn(async (path: string) => {
          this.path = path;
        });

        constructor(private readonly options: ChapterPaginatorOptions) {
          created.push(this);
        }

        ready() {
          this.isDisplayReady = true;
          this.options.onDisplayReady?.();
        }
      }

      vi.doMock("./paginator", () => ({
        ChapterPaginator: function (options: ChapterPaginatorOptions) {
          return new FakeContinuousPaginator(options);
        },
      }));
      vi.doMock("./visual/readerVisualPaint", () => ({
        attachReaderPaint: vi.fn(() => ({
          update: vi.fn(),
          setSurfaceBackground: vi.fn(),
          setInteractiveDegraded: vi.fn(),
          dispose: vi.fn(),
        })),
      }));

      const { ContinuousReaderView } = await import("../ui/ContinuousReaderView");
      const { createUiLanguageStore } = await import("../ui/localization/core");
      const { UiLanguageProvider } = await import("../ui/localization/UiLanguageProvider");

      const book: Book = {
        version: 2,
        opfPath: "book.opf",
        metadata: { title: "Scroll Perf Book", identifier: "scroll-perf", language: "zh" },
        spine: [
          { idref: "c0", linear: true },
          { idref: "c1", linear: true },
          { idref: "c2", linear: true },
        ],
        manifest: new Map(
          ["c0", "c1", "c2"].map((id) => [
            id,
            { id, href: `${id}.xhtml`, mediaType: "application/xhtml+xml", properties: [] },
          ]),
        ),
        guide: [],
        toc: [],
        resources: new Map(),
        issues: [],
        fixedLayout: false,
        drmProtected: false,
      };
      const baseProps = {
        book,
        server: new ResourceServer(book),
        spineIndex: 0,
        navigation: {
          id: 0,
          explicitEpoch: 0,
          spineIndex: 0,
          target: { kind: "chapter-start" as const },
          settled: true,
        },
        settings: { ...DEFAULT_SETTINGS, readingMode: "scroll" as const, preloadNextChapter: true },
        userFonts: [],
        notes: [],
        livePreview: false,
        onPageState: vi.fn(),
        onDisplayReady: vi.fn(),
        onRequestChapter: vi.fn(),
        onIssues: vi.fn(),
        onInternalLink: vi.fn(),
        onBeforeInternalNavigate: vi.fn(),
        onInternalNavigationSettled: vi.fn(),
        onExternalLink: vi.fn(),
        onFootnote: vi.fn(),
        onFootnoteClose: vi.fn(),
        onVisibleChapterChange: vi.fn(),
        onSelectionContextMenu: vi.fn(),
        onImageActivation: vi.fn(),
        onPlainTap: vi.fn(),
        onPreciseNavigationStatus: vi.fn(),
      };
      const store = createUiLanguageStore({ read: () => "zh-CN", write: () => {}, systemLanguages: () => [] });
      const renderView = (overrides: Partial<typeof baseProps> = {}) =>
        dom.render(
          createElement(UiLanguageProvider, {
            store,
            children: createElement(ContinuousReaderView, { ...baseProps, ...overrides }),
          }),
        );

      await renderView();
      const host = dom.container.querySelector<HTMLDivElement>(".reader-continuous")!;
      host.scrollTop = 0;
      dom.define(host, "clientHeight", { value: 600 });
      dom.define(host, "clientWidth", { value: 800 });
      // Initial mount loads c0 (visible [0..600)) and overscan buffer c1 ([600..1200)).
      for (let i = 0; i < 4; i++) {
        await dom.run(async () => {
          for (const p of created) {
            const iframe = (p as unknown as { options: ChapterPaginatorOptions }).options.iframe;
            if (iframe.parentElement) dom.define(iframe.parentElement, "offsetParent", { value: host });
            if (!p.isDisplayReady) p.ready();
          }
          vi.advanceTimersByTime(20);
          await Promise.resolve();
        });
      }
      const c0 = created.find((p) => p.path === "c0.xhtml");
      const c1 = created.find((p) => p.path === "c1.xhtml");
      expect(c0).toBeDefined();
      expect(c1).toBeDefined();
      expect(c0!.isDisplayReady).toBe(true);
      expect(c1!.isDisplayReady).toBe(true);
      c0!.updateSettingsInPlace.mockClear();
      c1!.updateSettingsInPlace.mockClear();

      // Begin livePreview drag and sweep fontSizePx: 18 -> 20 -> 22.
      await renderView({ livePreview: true, settings: { ...baseProps.settings, fontSizePx: 18 } });
      await dom.run(async () => {
        vi.advanceTimersByTime(16);
        await Promise.resolve();
      });
      await renderView({ livePreview: true, settings: { ...baseProps.settings, fontSizePx: 20 } });
      await dom.run(async () => {
        vi.advanceTimersByTime(16);
        await Promise.resolve();
      });
      await renderView({ livePreview: true, settings: { ...baseProps.settings, fontSizePx: 22 } });
      await dom.run(async () => {
        vi.advanceTimersByTime(16);
        await Promise.resolve();
      });

      // ONLY the visible chapter c0 reflowed during drag; off-screen buffer c1 was deferred!
      expect(c0!.updateSettingsInPlace).toHaveBeenCalled();
      expect(c0!.updateSettingsInPlace.mock.lastCall?.[0]?.fontSizePx).toBe(22);
      expect(c1!.updateSettingsInPlace).not.toHaveBeenCalled();
      const c0CallsBeforeRelease = c0!.updateSettingsInPlace.mock.calls.length;

      // Release slider (livePreview: false) -> off-screen buffer c1 syncs immediately to final fontSizePx=22,
      // while already-synced c0 is NOT redundantly reflowed!
      await renderView({ livePreview: false, settings: { ...baseProps.settings, fontSizePx: 22 } });
      await dom.run(async () => {
        vi.advanceTimersByTime(20);
        await Promise.resolve();
      });
      expect(c1!.updateSettingsInPlace).toHaveBeenCalledTimes(1);
      expect(c1!.updateSettingsInPlace.mock.lastCall?.[0]?.fontSizePx).toBe(22);
      expect(c0!.updateSettingsInPlace).toHaveBeenCalledTimes(c0CallsBeforeRelease);
    });
  });
});
