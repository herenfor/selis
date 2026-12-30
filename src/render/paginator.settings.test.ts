import { describe, expect, it, vi } from "vitest";
import { parseHTML } from "linkedom";
import { DEFAULT_SETTINGS, type ReaderSettings } from "./settings";
import { ChapterPaginator, type LoadOptions, type ReadingAnchor } from "./paginator";
import { buildFontFallbackCss, buildOverrideCss, buildUserCss } from "./sanitize";
import { buildThemeCss, createReaderTheme } from "./readerTheme";
import { READER_PALETTES } from "../config/readerPalette";

function iframe(): HTMLIFrameElement {
  return {
    style: {},
    src: "about:blank",
    clientWidth: 800,
    clientHeight: 600,
    addEventListener() {},
    removeEventListener() {},
    contentDocument: null,
  } as unknown as HTMLIFrameElement;
}

function anchor(): ReadingAnchor {
  return {
    index: -1,
    ratio: 0,
    charsRead: 12,
    totalChars: 80,
    textOffset: 12,
    textSnippet: "旧snippet",
  };
}

describe("settings reload snapshots", () => {
  it("passes an immutable anchor snapshot and current page fallback before load", async () => {
    const paginator = new ChapterPaginator({
      iframe: iframe(),
      server: { textFor: () => "chapter" } as never,
      settings: DEFAULT_SETTINGS,
      strictXml: true,
      onState: vi.fn()
    }) as unknown as {
      anchor: ReadingAnchor | null;
      anchorPath: string;
      _currentPath: string;
      metrics: { currentPage: number; pageCount: number };
      load(path: string, options?: LoadOptions): Promise<void>;
      reloadWithSettings(settings: typeof DEFAULT_SETTINGS, anchor?: string): Promise<void>;
    };
    paginator.anchor = anchor();
    paginator.anchorPath = "chapter.xhtml";
    paginator._currentPath = "chapter.xhtml";
    paginator.metrics = { currentPage: 2, pageCount: 3 };
    const load = vi.spyOn(paginator, "load").mockResolvedValue();
    await paginator.reloadWithSettings({ ...DEFAULT_SETTINGS, fontSizePx: 19 });
    expect(load).toHaveBeenCalledTimes(1);
    const [, options] = load.mock.calls[0] ?? [];
    expect(options).toMatchObject({ fallbackPage: 2, readingAnchor: anchor() });
    expect(options?.readingAnchor).not.toBe(paginator.anchor);
  });

  it("carries the committed search highlight identity across a settings reload", async () => {
    const paginator = new ChapterPaginator({
      iframe: iframe(),
      server: { textFor: () => "chapter" } as never,
      settings: DEFAULT_SETTINGS,
      strictXml: true,
      onState: vi.fn()
    }) as unknown as {
      anchor: ReadingAnchor | null;
      anchorPath: string;
      _currentPath: string;
      metrics: { currentPage: number; pageCount: number };
      searchHighlightTarget: { requestId: number; textHits: Array<{ start: number; end: number; exactText: string }> } | null;
      load(path: string, options?: LoadOptions): Promise<void>;
      reloadWithSettings(settings: typeof DEFAULT_SETTINGS, anchor?: string): Promise<void>;
    };
    paginator.anchor = anchor();
    paginator.anchorPath = "chapter.xhtml";
    paginator._currentPath = "chapter.xhtml";
    paginator.metrics = { currentPage: 2, pageCount: 3 };
    paginator.searchHighlightTarget = {
      requestId: 7,
      textHits: [{ start: 12, end: 14, exactText: "旧文" }],
    };
    const load = vi.spyOn(paginator, "load").mockResolvedValue();
    await paginator.reloadWithSettings({ ...DEFAULT_SETTINGS, fontSizePx: 19 });
    const [, options] = load.mock.calls[0] ?? [];
    expect(options?.preserveSearchHighlight).toEqual({
      requestId: 7,
      textHits: [{ start: 12, end: 14, exactText: "旧文" }],
    });
    expect(options?.preserveSearchHighlight).not.toBe(paginator.searchHighlightTarget);
    expect(options?.preserveSearchHighlight?.textHits[0]).not.toBe(paginator.searchHighlightTarget?.textHits[0]);
  });

  it("keeps an existing anchor when capture has no document", async () => {
    const paginator = new ChapterPaginator({
      iframe: iframe(),
      server: { textFor: () => "chapter" } as never,
      settings: DEFAULT_SETTINGS,
      strictXml: true,
      onState: vi.fn()
    }) as unknown as {
      anchor: ReadingAnchor | null;
      anchorPath: string;
      _currentPath: string;
      metrics: { currentPage: number; pageCount: number };
      load(path: string, options?: LoadOptions): Promise<void>;
      reloadWithSettings(settings: typeof DEFAULT_SETTINGS, anchor?: string): Promise<void>;
    };
    const existing = anchor();
    paginator.anchor = existing;
    paginator.anchorPath = "chapter.xhtml";
    paginator._currentPath = "chapter.xhtml";
    paginator.metrics = { currentPage: 1, pageCount: 3 };
    const load = vi.spyOn(paginator, "load").mockResolvedValue();
    await paginator.reloadWithSettings({ ...DEFAULT_SETTINGS, fontSizePx: 20 });
    expect(load.mock.calls[0][1]?.readingAnchor).toEqual(existing);
    expect(load.mock.calls[0][1]?.fallbackPage).toBe(1);
  });
});

interface InPlaceFixtureOptions {
  settings?: ReaderSettings;
  withUserCss?: string;
  scrollMode?: boolean;
  displayReady?: boolean;
}

function createInPlaceFixture(options: InPlaceFixtureOptions = {}) {
  const initialSettings: ReaderSettings = options.settings ?? { ...DEFAULT_SETTINGS };
  const userCss = buildUserCss(options.withUserCss ?? initialSettings.customCss);
  const { document: doc } = parseHTML(`<!DOCTYPE html><html><head>
    <style data-reader="font-fallback">${buildFontFallbackCss(initialSettings)}</style>
    <style>p { color: #111111; }</style>
    <style data-reader="overrides">${buildOverrideCss(initialSettings)}</style>
    <style data-reader="theme">${buildThemeCss(initialSettings.theme)}</style>
    ${userCss ? `<style data-reader="user-css">${userCss}</style>` : ""}
  </head><body>
    <reader-viewer id="epub-viewer"><p id="p1" style="color: #111111;">第一段内容</p><p id="p2">第二段内容</p></reader-viewer>
  </body></html>`);

  const viewer = doc.getElementById("epub-viewer") as unknown as HTMLElement & {
    scrollTop: number;
    scrollLeft: number;
  };
  Object.defineProperty(viewer, "clientWidth", { value: 800, configurable: true });
  Object.defineProperty(viewer, "clientHeight", { value: 600, configurable: true });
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
  viewer.scrollLeft = options.scrollMode ? 0 : 1600;
  const view = Object.create(doc.defaultView ?? {}) as Window;
  view.getComputedStyle = ((el: Element) => {
    const ownerDoc = el.ownerDocument ?? doc;
    const themeCss = ownerDoc.querySelector('style[data-reader="theme"]')?.textContent ?? "";
    const isDarkBg = el === ownerDoc.body && themeCss.includes(READER_PALETTES.dark.background);
    return {
      paddingLeft: "0",
      paddingRight: "0",
      paddingTop: "0",
      paddingBottom: "0",
      borderLeftWidth: "0",
      borderRightWidth: "0",
      direction: "ltr",
      writingMode: "horizontal-tb",
      color: (el as HTMLElement)?.style?.color || "rgb(17, 17, 17)",
      backgroundColor: isDarkBg ? READER_PALETTES.dark.background : "rgba(0, 0, 0, 0)",
      backgroundImage: "none",
      opacity: "1",
      display: "block",
      visibility: "visible",
    };
  }) as unknown as typeof window.getComputedStyle;
  Object.defineProperty(doc, "defaultView", { value: view, configurable: true });

  const iframeEl = {
    style: {},
    src: "blob:chapter-1",
    clientWidth: 800,
    clientHeight: 600,
    addEventListener() {},
    removeEventListener() {},
    contentDocument: doc,
  } as unknown as HTMLIFrameElement;

  const paginator = new ChapterPaginator({
    iframe: iframeEl,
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

  const ready = options.displayReady ?? true;
  Object.assign(p, {
    contentDoc: doc,
    viewer,
    _currentPath: "Text/ch01.xhtml",
    loadSeq: 1,
    displayReadySeq: ready ? 1 : 0,
    displayReadyResult: ready,
    themeController,
    anchor: anchor(),
    anchorPath: "Text/ch01.xhtml",
    metrics: { currentPage: 2, pageCount: 5 },
    step: options.scrollMode ? 0 : 800,
    pageWidth: 800,
    effectiveColumns: 1,
    verticalMode: null,
    lastScrollTop: 0,
  });

  const loadSpy = vi.spyOn(p, "load").mockResolvedValue(undefined);
  const reloadSpy = vi.spyOn(paginator, "reloadWithSettingsAndWaitForDisplay");
  const captureAnchorSpy = vi.spyOn(p, "captureAnchor").mockImplementation(() => {
    p.anchor = {
      index: 0,
      ratio: 0,
      charsRead: 99,
      totalChars: 200,
      textOffset: 99,
      textSnippet: "漂移的新snippet",
    };
    p.anchorPath = "Text/ch01.xhtml";
  });
  const captureScrollAnchorSpy = vi.spyOn(p, "captureScrollAnchor").mockImplementation(() => {
    p.anchor = {
      index: 0,
      ratio: 0,
      charsRead: 55,
      totalChars: 200,
      textOffset: 55,
      textSnippet: "滚动新snippet",
    };
    p.anchorPath = "Text/ch01.xhtml";
  });
  const rebuildTextIndexSpy = vi.spyOn(p, "rebuildTextIndexForCurrentDoc").mockImplementation(() => {});
  const measureSpy = vi.spyOn(p, "measure").mockImplementation(async () => true);
  const recomputeSpy = vi.spyOn(p, "recompute").mockImplementation(async (...args: unknown[]) => {
    const useAnchor = Boolean(args[0]);
    if (useAnchor && p.settings.fontSizePx) {
      p.metrics = { currentPage: 2, pageCount: Math.max(5, Math.round(p.settings.fontSizePx / 3)) };
    }
    if (p.scrollMode) {
      p.lastScrollTop = viewer.scrollTop;
      p.pendingRestoreAnchor = null;
    }
    return true;
  });

  return {
    paginator,
    p,
    doc,
    viewer,
    loadSpy,
    reloadSpy,
    captureAnchorSpy,
    captureScrollAnchorSpy,
    rebuildTextIndexSpy,
    measureSpy,
    recomputeSpy,
  };
}

describe("updateSettingsInPlace", () => {
  it("handles 'none' settings deltas without load or reflow", async () => {
    const f = createInPlaceFixture();
    const ok = await f.paginator.updateSettingsInPlace({
      ...DEFAULT_SETTINGS,
      preloadNextChapter: true,
      seamlessChapterTurn: true,
      turnAnimation: "cover",
      footnoteFontName: "PingFang SC",
    });

    expect(ok).toBe(true);
    expect(f.loadSpy).not.toHaveBeenCalled();
    expect(f.measureSpy).not.toHaveBeenCalled();
    expect(f.recomputeSpy).not.toHaveBeenCalled();
    expect(f.p.settings.preloadNextChapter).toBe(true);
    expect(f.p.settings.turnAnimation).toBe("cover");
  });

  it("handles 'theme-only' deltas via updateTheme without load or reflow", async () => {
    const f = createInPlaceFixture();
    const themeSpy = vi.spyOn(f.paginator, "updateTheme");

    const ok = await f.paginator.updateSettingsInPlace({
      ...DEFAULT_SETTINGS,
      theme: "dark",
    });

    expect(ok).toBe(true);
    expect(themeSpy).toHaveBeenCalledWith("dark");
    expect(f.loadSpy).not.toHaveBeenCalled();
    expect(f.measureSpy).not.toHaveBeenCalled();
    expect(f.recomputeSpy).not.toHaveBeenCalled();
    expect(f.doc.querySelector('style[data-reader="theme"]')?.textContent).toContain(
      READER_PALETTES.dark.background,
    );

    // When document is not display-ready yet, keeps settings and reports false.
    f.p.displayReadyResult = false;
    f.p.themeController = null;
    const notReadyOk = await f.paginator.updateSettingsInPlace({
      ...DEFAULT_SETTINGS,
      theme: "sepia",
    });
    expect(notReadyOk).toBe(false);
    expect(f.p.settings.theme).toBe("sepia");
  });

  it("updates --reader-font-size on pure fontSizePx change without load() or rewriting overrides, preserving sticky anchor", async () => {
    const f = createInPlaceFixture();
    const overridesEl = f.doc.querySelector('style[data-reader="overrides"]')!;
    const fallbackEl = f.doc.querySelector('style[data-reader="font-fallback"]')!;
    const initialOverridesCss = overridesEl.textContent;
    const initialFallbackCss = fallbackEl.textContent;

    const ok = await f.paginator.updateSettingsInPlace({
      ...DEFAULT_SETTINGS,
      fontSizePx: 21,
    });

    expect(ok).toBe(true);
    expect(f.loadSpy).not.toHaveBeenCalled();
    expect(f.reloadSpy).not.toHaveBeenCalled();
    expect(f.doc.documentElement.style.getPropertyValue("--reader-font-size")).toBe("21px");
    expect(overridesEl.textContent).toBe(initialOverridesCss);
    expect(fallbackEl.textContent).toBe(initialFallbackCss);
    expect(f.p.anchor).toEqual(anchor());
    expect(f.captureAnchorSpy).not.toHaveBeenCalled();
    expect(f.measureSpy).toHaveBeenCalledWith(1);
    expect(f.rebuildTextIndexSpy).toHaveBeenCalledTimes(1);
    expect(f.recomputeSpy).toHaveBeenCalledWith(true, 1, { contentFitFresh: true });
    expect(f.paginator.pageCount).toBe(7);
    expect(f.p.settings.fontSizePx).toBe(21);
  });

  it("updates font-fallback, overrides, and user-css in place across typography, font, margin, column, and customCss changes", async () => {
    const f = createInPlaceFixture();

    // 1. Custom font fallback update (forceFontOverride=false)
    await f.paginator.updateSettingsInPlace({
      ...DEFAULT_SETTINGS,
      customFontName: "LXGW WenKai",
      splitHeadingFont: true,
      headingFontName: "Noto Serif SC",
    });
    expect(f.loadSpy).not.toHaveBeenCalled();
    expect(f.doc.querySelector('style[data-reader="font-fallback"]')?.textContent).toContain("LXGW WenKai");
    expect(f.doc.querySelector('style[data-reader="font-fallback"]')?.textContent).toContain("Noto Serif SC");

    // 2. Typography + margins + columns + txtIndent + forceHorizontal + font override
    await f.paginator.updateSettingsInPlace({
      ...f.p.settings,
      lineHeight: 1.9,
      fontWeight: 600,
      letterSpacingPx: 1,
      wordSpacingPx: 2,
      columnsPerView: 2,
      gapPx: 48,
      pageMarginsPx: { top: 32, right: 32, bottom: 32, left: 32 },
      forceFontOverride: true,
      txtIndent: true,
      forceHorizontal: true,
      pageDirection: "ltr",
    });
    expect(f.loadSpy).not.toHaveBeenCalled();
    const overridesCss = f.doc.querySelector('style[data-reader="overrides"]')?.textContent ?? "";
    expect(overridesCss).toContain("line-height: var(--reader-line-height, 1.9) !important;");
    expect(overridesCss).toContain("font-weight: var(--reader-font-weight, 600) !important;");
    expect(overridesCss).toContain("letter-spacing: var(--reader-letter-spacing, 1px) !important;");
    expect(overridesCss).toContain("word-spacing: var(--reader-word-spacing, 2px) !important;");
    expect(f.doc.documentElement.style.getPropertyValue("--reader-line-height")).toBe("1.9");
    expect(f.doc.documentElement.style.getPropertyValue("--reader-font-weight")).toBe("600");
    expect(f.doc.documentElement.style.getPropertyValue("--reader-letter-spacing")).toBe("1px");
    expect(f.doc.documentElement.style.getPropertyValue("--reader-word-spacing")).toBe("2px");
    expect(overridesCss).toContain('font-family: "LXGW WenKai" !important;');
    expect(overridesCss).toContain("--reader-txt-indent: 2em;");
    expect(overridesCss).toContain("writing-mode: horizontal-tb !important;");

    // 3. Add customCss -> creates <style data-reader="user-css"> right after <style data-reader="theme">
    await f.paginator.updateSettingsInPlace({
      ...f.p.settings,
      theme: "dark",
      customCss: "#p1 { color: #ff5500; }",
    });
    expect(f.loadSpy).not.toHaveBeenCalled();
    const styles = Array.from(f.doc.querySelectorAll("style"));
    const themeIdx = styles.findIndex((s) => s.getAttribute("data-reader") === "theme");
    const userIdx = styles.findIndex((s) => s.getAttribute("data-reader") === "user-css");
    expect(themeIdx).toBeGreaterThanOrEqual(0);
    expect(userIdx).toBe(themeIdx + 1);
    expect(styles[userIdx].textContent).toContain("#p1 { color: #ff5500; }");

    // 4. Clear customCss -> removes <style data-reader="user-css">
    await f.paginator.updateSettingsInPlace({
      ...f.p.settings,
      customCss: "",
    });
    expect(f.loadSpy).not.toHaveBeenCalled();
    expect(f.doc.querySelector('style[data-reader="user-css"]')).toBeNull();
  });

  it("keeps original sticky anchor across sequential slider ticks and aborts superseded in-flight measures", async () => {
    const f = createInPlaceFixture();
    // 1. Sequential slider drag: 18 -> 19 -> 20 -> 21
    for (const size of [18, 19, 20, 21]) {
      const ok = await f.paginator.updateSettingsInPlace({ ...DEFAULT_SETTINGS, fontSizePx: size });
      expect(ok).toBe(true);
      expect(f.p.anchor).toEqual(anchor());
    }
    expect(f.captureAnchorSpy).not.toHaveBeenCalled();
    expect(f.loadSpy).not.toHaveBeenCalled();

    // 2. Concurrent slider drag: ticks 22, 23, 24 overlap while measure() is async.
    const resolvers: Array<(ok: boolean) => void> = [];
    const controllers: AbortController[] = [];
    f.measureSpy.mockImplementation(async () => {
      const controller = new AbortController();
      controllers.push(controller);
      f.p.reflowMeasureController = controller;
      return new Promise<boolean>((resolve) => {
        controller.signal.addEventListener("abort", () => resolve(false), { once: true });
        resolvers.push(resolve);
      });
    });

    const p22 = f.paginator.updateSettingsInPlace({ ...DEFAULT_SETTINGS, fontSizePx: 22 });
    const p23 = f.paginator.updateSettingsInPlace({ ...DEFAULT_SETTINGS, fontSizePx: 23 });
    const p24 = f.paginator.updateSettingsInPlace({ ...DEFAULT_SETTINGS, fontSizePx: 24 });

    expect(controllers[0].signal.aborted).toBe(true);
    expect(controllers[1].signal.aborted).toBe(true);
    expect(controllers[2].signal.aborted).toBe(false);

    resolvers[2](true);
    expect(await p22).toBe(false);
    expect(await p23).toBe(false);
    expect(await p24).toBe(true);
    expect(f.doc.documentElement.style.getPropertyValue("--reader-font-size")).toBe("24px");
    expect(f.p.anchor).toEqual(anchor());
    expect(f.recomputeSpy).toHaveBeenLastCalledWith(true, 1, { contentFitFresh: true });
  });

  it("applies combined theme + fontSizePx changes in place (updating theme, note highlights, and layout without load)", async () => {
    const f = createInPlaceFixture();
    f.p.noteHighlightGroups = [
      {
        name: "reader-hl-underline-yellow",
        look: { style: "underline", color: "yellow" },
        priority: 1,
        items: [],
      },
    ];

    const ok = await f.paginator.updateSettingsInPlace({
      ...DEFAULT_SETTINGS,
      theme: "dark",
      fontSizePx: 22,
    });

    expect(ok).toBe(true);
    expect(f.loadSpy).not.toHaveBeenCalled();
    expect(f.doc.documentElement.style.getPropertyValue("--reader-font-size")).toBe("22px");
    expect(f.doc.querySelector('style[data-reader="theme"]')?.textContent).toContain(
      READER_PALETTES.dark.background,
    );
    expect(f.doc.getElementById("p1")?.getAttribute("data-reader-dark-contrast")).toBe("1");
    expect(f.doc.querySelector('style[data-reader="note-highlights"]')?.textContent).toContain(
      "reader-hl-underline-yellow",
    );
    expect(f.measureSpy).toHaveBeenCalledTimes(1);
    expect(f.recomputeSpy).toHaveBeenCalledTimes(1);
  });

  it("falls back to reloadWithSettingsAndWaitForDisplay for readingMode, bookContentPermissions, or explicit anchor", async () => {
    const f = createInPlaceFixture();
    f.reloadSpy.mockResolvedValue(true);

    expect(
      await f.paginator.updateSettingsInPlace({ ...DEFAULT_SETTINGS, readingMode: "scroll" }),
    ).toBe(true);
    expect(f.reloadSpy).toHaveBeenCalledTimes(1);

    const signal = new AbortController().signal;
    expect(
      await f.paginator.updateSettingsInPlace({
        ...DEFAULT_SETTINGS,
        bookContentPermissions: { networkEnabled: true, javascriptEnabled: false, signal },
      }),
    ).toBe(true);
    expect(f.reloadSpy).toHaveBeenCalledTimes(2);

    expect(
      await f.paginator.updateSettingsInPlace({ ...DEFAULT_SETTINGS, fontSizePx: 20 }, "section-2"),
    ).toBe(true);
    expect(f.reloadSpy).toHaveBeenCalledTimes(3);
    expect(f.reloadSpy).toHaveBeenLastCalledWith({ ...DEFAULT_SETTINGS, fontSizePx: 20 }, "section-2");
  });

  it("preserves sticky scroll anchor across continuous scroll reflows and captures only after real scroll", async () => {
    const f = createInPlaceFixture({
      settings: { ...DEFAULT_SETTINGS, readingMode: "scroll" },
      scrollMode: true,
    });

    // Tick 1 at unchanged scrollTop=0 keeps existing anchor.
    await f.paginator.updateSettingsInPlace({ ...DEFAULT_SETTINGS, readingMode: "scroll", fontSizePx: 19 });
    expect(f.captureScrollAnchorSpy).not.toHaveBeenCalled();
    expect(f.loadSpy).not.toHaveBeenCalled();

    // User scrolls down -> scrollTop diverges from lastScrollTop -> captures new scroll anchor.
    f.viewer.scrollTop = 320;
    await f.paginator.updateSettingsInPlace({ ...DEFAULT_SETTINGS, readingMode: "scroll", fontSizePx: 21 });
    expect(f.captureScrollAnchorSpy).toHaveBeenCalledTimes(1);
    expect(f.p.anchor.textOffset).toBe(55);
    expect(f.loadSpy).not.toHaveBeenCalled();
  });

  it("flushes pending anchor frame or samples transient visual position before mutating styles", async () => {
    const f = createInPlaceFixture();
    const flushSpy = vi.spyOn(f.p, "flushReadingAnchor").mockImplementation(() => {
      f.p.pendingAnchorFrame = null;
      f.p.anchor = { ...anchor(), textOffset: 77, textSnippet: "flush后的锚点" };
      return true;
    });
    f.p.pendingAnchorFrame = 42;
    await f.paginator.updateSettingsInPlace({ ...DEFAULT_SETTINGS, fontSizePx: 19 });
    expect(flushSpy).toHaveBeenCalledTimes(1);
    expect(f.p.anchor.textOffset).toBe(77);

    // Transient mid-animation state samples visual position & takes over paging.
    const visualSampled = { ...anchor(), textOffset: 88, textSnippet: "视觉位置锚点" };
    const sampleVisualSpy = vi.spyOn(f.p, "sampleAnchorAtVisualPosition").mockReturnValue(visualSampled);
    const takeOverSpy = vi.spyOn(f.p, "takeOverNativePaging");
    f.p.pageMotion = {
      driver: { active: true, read: () => ({ position: 2400 }), dispose() {} },
      session: { state: { kind: "settling" }, dispose() {} },
      lease: { dispose() {} },
    };
    f.p.visualOffset = () => 2400;
    await f.paginator.updateSettingsInPlace({ ...DEFAULT_SETTINGS, fontSizePx: 20 });
    expect(sampleVisualSpy).toHaveBeenCalledTimes(1);
    expect(takeOverSpy).toHaveBeenCalledTimes(1);
    expect(f.p.anchor).toEqual(visualSampled);
  });
});
