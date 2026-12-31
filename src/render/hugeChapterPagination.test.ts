import { describe, expect, it, vi } from "vitest";
import { parseHTML } from "linkedom";
import { ChapterPaginator } from "./paginator";
import {
  calibrateHorizontalColumnGeometry,
  createSpreadGeometry,
  createSpreadLayout,
  occupiedColumns,
  spreadStart,
} from "./pagedSpread";
import { TransformPageMotion } from "./transformPageMotion";
import { applyReaderBodyPercentageSpacing } from "./percentageSpacing";
import { createFloatWidthSession, documentMayHaveFloat } from "./floatCompensation";
import { rasterizePageToCanvas } from "./curl/pageCanvasSnapshot";
import {
  canCloneViewerForOverlay,
  DomCloneOverlayDeclinedError,
  MAX_OVERLAY_CLONE_ELEMENTS,
  populatePageClip,
} from "./pageOverlay";
import {
  applyDarkThemeContrastProgressive,
  DARK_THEME_CONTRAST_BATCHING_ATTR,
  DARK_THEME_MARKER,
} from "./darkThemeContrast";
import { ReaderViewportSnapshot } from "./readerViewportSnapshot";
import { readTypographyFrom } from "../ui/bookTypographyProbe";

describe("Issue #84 Item 3: huge-chapter horizontal drift calibration", () => {
  it("calibrates 108-page Blink 0.36px/col fractional-DPR drift so page 107 lands within <0.5px instead of 38.9px", () => {
    // 1080px physical width @ dpr=2.75 => ~0.3636px/col quantization drift across 108 columns.
    const nominalStep = 393;
    const paddingLeft = 22;
    const paddingRight = 22;
    const gap = paddingLeft + paddingRight;
    const columnWidth = nominalStep - gap;
    const actualStep = nominalStep - 1 / 2.75; // 392.63636...
    const totalCols = 108;

    const nominal = createSpreadGeometry(columnWidth, gap, 1, 320);
    expect(nominal.columnStep).toBe(nominalStep);

    // Build fragments for head (cols 0..2), midpoint (col 54), and tail (cols 105..107),
    // including a short 20px final line ("2210.") on col 107 that nominal floor would drop!
    const fragments: Array<{ left: number; right: number }> = [];
    for (const col of [0, 1, 2, 54, 105, 106]) {
      fragments.push({ left: col * actualStep, right: col * actualStep + 240 });
    }
    fragments.push({ left: 107 * actualStep, right: 107 * actualStep + 20 });

    // Without calibration, page 107 drifts by 38.9px and drops the short final column!
    const rawDrift = Math.abs(107 * nominal.columnStep - 107 * actualStep);
    expect(rawDrift).toBeGreaterThan(38);
    expect(occupiedColumns(fragments, nominal)?.last).toBe(106);

    const blinkScrollWidth = Math.round(totalCols * actualStep);
    const calibrated = calibrateHorizontalColumnGeometry({
      geometry: nominal,
      fragments,
      scrollWidth: blinkScrollWidth,
      paddingLeft,
      paddingRight,
    });

    expect(calibrated).not.toBe(nominal);
    const occupied = occupiedColumns(fragments, calibrated);
    expect(occupied).toEqual({ first: 0, last: 107 });
    const layout = createSpreadLayout(calibrated, occupied);
    expect(layout.pageCount).toBe(108);

    const page107Offset = spreadStart(layout, 107);
    const actualCol107Start = 107 * actualStep;
    expect(Math.abs(page107Offset - actualCol107Start)).toBeLessThan(0.5);
  });

  it("calibrates 2-column spread drift and ignores wide overflow tables or trailing blockquotes without real drift", () => {
    // 1. 2-column spread with -0.35px/col quantization over 100 physical columns (50 spreads).
    const nominalSpread = createSpreadGeometry(900, 48, 2, 280); // columnWidth=426, columnStep=474, spreadStep=948
    const actualColStep = nominalSpread.columnStep - 0.35;
    const spreadFrags = [0, 1, 2, 50, 97, 98, 99].map((c) => ({
      left: c * actualColStep,
      right: c * actualColStep + 300,
    }));
    const spreadScrollWidth = Math.round(100 * actualColStep);
    const calibratedSpread = calibrateHorizontalColumnGeometry({
      geometry: nominalSpread,
      fragments: spreadFrags,
      scrollWidth: spreadScrollWidth,
      paddingLeft: 24,
      paddingRight: 24,
    });
    const spreadLayout = createSpreadLayout(calibratedSpread, occupiedColumns(spreadFrags, calibratedSpread));
    expect(spreadLayout.pageCount).toBe(50);
    expect(Math.abs(spreadStart(spreadLayout, 49) - 98 * actualColStep)).toBeLessThan(0.5);

    // 2. Zero drift: exact geometry reference returned unchanged.
    const exactSingle = createSpreadGeometry(349, 44, 1, 320);
    const exactFrags = [0, 1, 2, 54, 106, 107].map((c) => ({ left: c * 393, right: c * 393 + 200 }));
    expect(
      calibrateHorizontalColumnGeometry({
        geometry: exactSingle,
        fragments: exactFrags,
        scrollWidth: 108 * 393,
        paddingLeft: 22,
        paddingRight: 22,
      }),
    ).toBe(exactSingle);

    // 3. Wide overflowing table stretching scrollWidth by +12,000px with zero column drift must NOT corrupt step.
    expect(
      calibrateHorizontalColumnGeometry({
        geometry: exactSingle,
        fragments: exactFrags,
        scrollWidth: 108 * 393 + 12_000,
        paddingLeft: 22,
        paddingRight: 22,
      }),
    ).toBe(exactSingle);

    // 4. Trailing indented blockquote (+32px on cols 106..107) with zero Blink drift must NOT trigger false calibration.
    const blockquoteFrags = [
      { left: 0, right: 200 },
      { left: 393, right: 593 },
      { left: 54 * 393, right: 54 * 393 + 200 },
      { left: 106 * 393 + 32, right: 106 * 393 + 232 },
      { left: 107 * 393 + 32, right: 107 * 393 + 232 },
    ];
    expect(
      calibrateHorizontalColumnGeometry({
        geometry: exactSingle,
        fragments: blockquoteFrags,
        scrollWidth: 108 * 393,
        paddingLeft: 22,
        paddingRight: 22,
      }),
    ).toBe(exactSingle);
  });

  it("fast-samples collectContentFragments() in O(1) and calibrates step inside recomputeInner() on a 2,200-node chapter", () => {
    const nominalStep = 393;
    const actualStep = nominalStep - 1 / 2.75;
    const totalCols = 108;
    const totalNodes = 2200;

    let getClientRectsCalls = 0;
    const textNodes = Array.from({ length: totalNodes }, (_, idx) => {
      const col = Math.min(totalCols - 1, Math.floor((idx * totalCols) / totalNodes));
      return {
        node: {
          nodeType: 3,
          data: `${idx + 1}. Entry`,
          parentElement: { closest: () => null },
          __col: col,
        },
        start: idx * 10,
        end: (idx + 1) * 10,
      };
    });

    let selectedNode: { __col: number } | null = null;
    const fakeDoc = {
      defaultView: {
        getComputedStyle: () => ({ paddingLeft: "22px", paddingRight: "22px" }),
      },
      createRange: () => ({
        selectNodeContents(node: { __col: number }) {
          selectedNode = node;
        },
        getClientRects() {
          getClientRectsCalls += 1;
          const col = selectedNode?.__col ?? 0;
          const left = 22 + col * actualStep;
          return [{ left, right: left + 180, top: 20, bottom: 40, width: 180, height: 20 }];
        },
      }),
    };

    let scrollLeft = 0;
    const fakeViewer = {
      clientLeft: 0,
      clientWidth: 393,
      scrollWidth: Math.round(totalCols * actualStep),
      get scrollLeft() { return scrollLeft; },
      set scrollLeft(v: number) { scrollLeft = v; },
      getBoundingClientRect: () => ({ left: 0, right: 393, top: 0, bottom: 800, width: 393, height: 800 }),
      querySelectorAll: () => [],
      querySelector: () => null,
      children: [],
    };

    const nominalGeometry = createSpreadGeometry(349, 44, 1, 320);
    const ctx = Object.assign(Object.create(ChapterPaginator.prototype), {
      loadSeq: 1,
      disposed: false,
      verticalMode: null,
      fixedLayout: false,
      flowProgression: "ltr",
      contentDoc: fakeDoc,
      viewer: fakeViewer,
      step: nominalGeometry.columnStep,
      pageWidth: nominalGeometry.columnWidth,
      spreadGeometry: nominalGeometry,
      effectiveColumns: 1,
      leadingColumnApplied: false,
      leadingColumnSupported: false,
      inlineClipFixes: [],
      floatLayoutFixes: [],
      bookmarkSpreadCache: new Map(),
      textIndex: { nodes: textNodes, totalChars: totalNodes * 10, mediaUnits: 0 },
      metrics: { pageCount: 1, currentPage: 0 },
      pendingFallbackPage: 107,
      restoreReport: null,
      tailSpacer: null,
      settings: { readingMode: "paginated", columnsPerView: 1, fontSizePx: 18, gapPx: 24 },
      emit: vi.fn(),
      captureAnchor: vi.fn(),
      settleRestoreReport: vi.fn(),
      ensureTailSpacer: vi.fn(),
      removeTailSpacer: vi.fn(),
      readyState: vi.fn(() => ({ status: "ready", pageCount: 108, currentPage: 107, empty: false })),
    }) as any;

    (ChapterPaginator.prototype as any).recomputeInner.call(ctx, false, 1);

    // O(1) sampling: ~40 range rect probes instead of 2,200!
    expect(getClientRectsCalls).toBeLessThan(60);
    expect(ctx.metrics.pageCount).toBe(108);
    expect(ctx.metrics.currentPage).toBe(107);
    expect(Math.abs(ctx.step - actualStep)).toBeLessThan(0.01);
    expect(Math.abs(scrollLeft - 107 * actualStep)).toBeLessThan(0.5);
  });

  it("measure() snaps fractional-DPR single-page insets and subtracts viewer horizontal borders", async () => {
    const dpr = 2.75;
    const preciseW = 1080 / dpr; // 392.727272...
    const styleStore = new Map<string, string>();
    const makeStyle = () =>
      new Proxy(
        {
          setProperty(prop: string, val: string) { styleStore.set(prop, val); },
          removeProperty(prop: string) { styleStore.delete(prop); },
          getPropertyValue(prop: string) { return styleStore.get(prop) ?? ""; },
          getPropertyPriority() { return ""; },
        },
        {
          set(target, prop, val) {
            if (typeof prop === "string") {
              styleStore.set(prop, String(val));
              (target as Record<string, unknown>)[prop] = val;
            }
            return true;
          },
        },
      );

    const parent = {
      clientWidth: Math.round(preciseW), // 393 (integer-rounded!)
      clientHeight: 800,
      getBoundingClientRect: () => ({ width: preciseW, height: 800 }),
      style: makeStyle(),
    };
    const viewer = {
      parentElement: parent,
      clientWidth: 393,
      clientHeight: 800,
      scrollWidth: 393,
      scrollHeight: 800,
      textContent: "Some chapter text",
      children: [],
      classList: { contains: () => false },
      hasAttribute: () => false,
      querySelector: () => null,
      style: makeStyle(),
      ownerDocument: null as unknown,
    };
    const defaultView = {
      devicePixelRatio: dpr,
      getComputedStyle: (el: unknown) => {
        if (el === parent) {
          return { paddingTop: "0px", paddingBottom: "0px", paddingLeft: "0px", paddingRight: "0px", borderLeftWidth: "0px", borderRightWidth: "0px" };
        }
        return {
          paddingTop: "0px",
          paddingBottom: "0px",
          paddingLeft: "0px",
          paddingRight: "0px",
          borderLeftWidth: "1px",
          borderRightWidth: "1px",
          writingMode: "horizontal-tb",
          direction: "ltr",
        };
      },
    };
    const doc = {
      defaultView,
      documentElement: { clientWidth: 393 },
      body: { clientWidth: 393 },
      fonts: { ready: Promise.resolve() },
    };
    viewer.ownerDocument = doc;
    const measureControllers = new Set<AbortController>();
    const context = Object.assign(Object.create(ChapterPaginator.prototype), {
      contentDoc: doc,
      viewer,
      disposed: false,
      loadSeq: 1,
      iframe: { clientWidth: 393, clientHeight: 800 },
      settings: {
        fontSizePx: 18,
        gapPx: 24,
        readingMode: "paginated",
        columnsPerView: 1,
        spreadGapMode: "auto",
      },
      leadingColumnGap: { dispose: vi.fn(), apply: vi.fn() },
      backdropCompatibilitySession: { apply: vi.fn(), restore: vi.fn() },
      restoreInlineBoxFixes: vi.fn(),
      restoreFloatLayoutFixes: vi.fn(),
      restoreBookMargins: vi.fn(),
      restoreContainedBlockFixes: vi.fn(),
      restoreContainedMediaFixes: vi.fn(),
      restoreContainedTableFixes: vi.fn(),
      restoreFitContentFix: vi.fn(),
      floatWidthSession: { apply: vi.fn(), restore: vi.fn() },
      trailingFloatSession: { apply: vi.fn(), restore: vi.fn() },
      percentageSpacingSession: { applyRoot: vi.fn(), applyBody: vi.fn(), restore: vi.fn() },
      measureControllers,
      fixedLayout: false,
    }) as any;

    const promise = (ChapterPaginator.prototype as any).measure.call(context, 1);

    const appliedW = parseFloat(styleStore.get("width") ?? "0");
    const appliedPadL = parseFloat(styleStore.get("paddingLeft") ?? "0");
    const appliedPadR = parseFloat(styleStore.get("paddingRight") ?? "0");
    const appliedGap = parseFloat(styleStore.get("columnGap") ?? "0");
    const appliedColW = parseFloat(styleStore.get("columnWidth") ?? "0");

    // Exact physical-pixel multiple width matching 1080/2.75 (not rounded 393!)
    expect(appliedW).toBeCloseTo(preciseW, 5);
    expect(Math.abs(appliedPadL * dpr - Math.round(appliedPadL * dpr))).toBeLessThan(1e-6);
    expect(Math.abs(appliedPadR * dpr - Math.round(appliedPadR * dpr))).toBeLessThan(1e-6);
    expect(appliedGap).toBeCloseTo(appliedPadL + appliedPadR, 6);
    // Border (1px + 1px = 2px) subtracted cleanly so columnWidth + columnGap === w - 2px.
    expect(appliedColW + appliedGap).toBeCloseTo(appliedW - 2, 6);

    for (const c of measureControllers) c.abort();
    await promise;
  });

  it("TransformPageMotion tolerates subpixel scrollWidth rounding on 108-page calibrated chapters", () => {
    const actualStep = 393 - 1 / 2.75;
    const offsets = Array.from({ length: 108 }, (_, i) => i * actualStep);
    const style = new Map<string, { value: string; priority: string }>();
    let scrollLeft = offsets[106];
    let expanded = false;
    const viewer = {
      style: {
        getPropertyValue: (k: string) => style.get(k)?.value ?? "",
        getPropertyPriority: (k: string) => style.get(k)?.priority ?? "",
        setProperty: (k: string, v: string, p = "") => {
          style.set(k, { value: v, priority: p });
          if (k === "column-count" && v === "3") expanded = true;
        },
        removeProperty: (k: string) => {
          style.delete(k);
          if (k === "column-count") expanded = false;
        },
      },
      get scrollLeft() { return scrollLeft; },
      set scrollLeft(v: number) { scrollLeft = v; },
      get clientWidth() { return Math.round(Number.parseFloat(style.get("width")?.value ?? "393")); },
      // Simulate Blink 3px cumulative sub-pixel rounding across 108 columns when expanding 1->3 columns.
      get scrollWidth() { return Math.round(108 * actualStep) + (expanded ? 3 : 0); },
      getBoundingClientRect: () => ({ width: actualStep, height: 800 }),
      ownerDocument: { defaultView: { getComputedStyle: () => ({ transform: "none", marginLeft: "0px" }) } },
      animate: () => ({ finished: new Promise(() => {}), cancel: () => {}, timeline: { currentTime: 0 } }),
    };
    style.set("width", { value: `${actualStep}px`, priority: "" });

    const faults: unknown[] = [];
    const driver = new TransformPageMotion(
      viewer as unknown as HTMLElement,
      { offsets, step: actualStep, columnsPerScreen: 1, windowScreens: 3 },
      offsets[106],
      (err) => faults.push(err),
    );
    driver.write(offsets[107]);
    expect(faults).toEqual([]);
    expect(driver.active).toBe(true);
    expect(driver.read().position).toBeCloseTo(offsets[107], 4);
    driver.dispose();
  });
});

describe("Issue #84 Item 3: O(N²) layout thrashing & CSSOM scan elimination", () => {
  it("applyBookMargins() performs zero per-element offsetWidth reads and strictly separates Pass 2 reads from writes on 2,200 elements", () => {
    const N = 2200;
    let viewerOffsetReads = 0;
    let childOffsetReads = 0;
    let pass2WriteStarted = false;
    let readsAfterWrite = 0;

    const children: any[] = [];
    for (let i = 0; i < N; i++) {
      const inline = new Map<string, { value: string; priority: string }>();
      const attrs = new Map<string, string>();
      const el: any = {
        nodeType: 1,
        localName: "p",
        tagName: "P",
        children: [],
        parentElement: null,
        classList: { contains: (c: string) => c === "reader-top" },
        get offsetWidth() {
          childOffsetReads += 1;
          return 300;
        },
        getAttribute: (name: string) => attrs.get(name) ?? null,
        setAttribute: (name: string, val: string) => { attrs.set(name, val); },
        hasAttribute: (name: string) => attrs.has(name),
        removeAttribute: (name: string) => { attrs.delete(name); },
        matches: (sel: string) => sel === ".toc-item",
        getBoundingClientRect: () => ({ width: 300, height: 24, left: 16, right: 316, top: i * 24, bottom: (i + 1) * 24 }),
        style: {
          margin: "",
          marginLeft: "",
          marginRight: "",
          getPropertyValue: (p: string) => inline.get(p)?.value ?? "",
          getPropertyPriority: (p: string) => inline.get(p)?.priority ?? "",
          setProperty: (p: string, v: string, pri = "") => {
            pass2WriteStarted = true;
            inline.set(p, { value: v, priority: pri });
          },
          removeProperty: (p: string) => { inline.delete(p); },
        },
        __inline: inline,
      };
      children.push(el);
    }

    const viewer: any = {
      clientWidth: 800,
      clientLeft: 0,
      scrollLeft: 0,
      children,
      classList: { contains: () => false },
      get offsetWidth() {
        viewerOffsetReads += 1;
        return 800;
      },
      getBoundingClientRect: () => ({ left: 0, right: 800, top: 0, bottom: 1000, width: 800, height: 1000 }),
    };
    for (const el of children) el.parentElement = viewer;

    const authorRule = {
      type: 1,
      selectorText: ".toc-item",
      style: {
        margin: "",
        marginLeft: "16px",
        marginRight: "",
        getPropertyValue: (p: string) => (p === "margin-left" ? "16px" : ""),
      },
    };
    const fakeSheet = {
      ownerNode: { getAttribute: () => null, hasAttribute: () => false },
      cssRules: [authorRule],
    };
    const childComputedStyle = {
      marginLeft: "16px",
      marginRight: "0px",
      width: "300px",
      maxWidth: "none",
      paddingLeft: "0px",
      paddingRight: "0px",
      borderLeftWidth: "0px",
      borderRightWidth: "0px",
      boxSizing: "border-box",
      float: "none",
      clear: "none",
      display: "block",
      position: "static",
      writingMode: "horizontal-tb",
      direction: "ltr",
      textAlign: "left",
    };
    const viewerComputedStyle = {
      paddingLeft: "0px",
      paddingRight: "0px",
      writingMode: "horizontal-tb",
    };
    const doc = {
      styleSheets: [fakeSheet],
      defaultView: {
        getComputedStyle: (el: unknown) => {
          if (pass2WriteStarted) readsAfterWrite += 1;
          return el === viewer ? viewerComputedStyle : childComputedStyle;
        },
      },
    };

    const ctx = Object.assign(Object.create(ChapterPaginator.prototype), {
      contentDoc: doc,
      viewer,
      fixedLayout: false,
      pageWidth: 800,
      spreadGeometry: createSpreadGeometry(800, 0, 1),
      step: 800,
      flowProgression: "ltr",
      fitContentFixes: [],
      marginFixes: [],
      floatLayoutFixes: [],
      settings: { readingMode: "paginated", fontSizePx: 16 },
    }) as any;

    (ChapterPaginator.prototype as any).applyBookMargins.call(ctx);

    expect(childOffsetReads).toBe(0);
    expect(viewerOffsetReads).toBe(1);
    expect(readsAfterWrite).toBe(0);
    expect(ctx.marginFixes).toHaveLength(N);
    // Verify C-04 indentation computed accurately for all 2,200 items: base=(800-300)/2=250, left=266.
    expect(children[0].__inline.get("margin-left")?.value).toBe("266px");
    expect(children[N - 1].__inline.get("margin-left")?.value).toBe("266px");
  });

  it("applyReaderBodyPercentageSpacing separates all reads from writes with zero thrashing", () => {
    let writeStarted = false;
    let readsAfterWrite = 0;
    const children = Array.from({ length: 100 }, () => {
      const written = new Map<string, string>();
      return {
        classList: { contains: (c: string) => c === "reader-top" },
        matches: () => false,
        computedStyleMap: () => ({
          get: (prop: string) => (prop === "margin-top" ? { toString: () => "10%" } : undefined),
        }),
        style: {
          getPropertyValue: (p: string) => written.get(p) ?? "",
          getPropertyPriority: () => "",
          setProperty: (p: string, v: string) => {
            writeStarted = true;
            written.set(p, v);
          },
          removeProperty: (p: string) => { written.delete(p); },
        },
        __written: written,
      };
    });
    const doc = {
      defaultView: {
        CSS: { supports: () => true },
        getComputedStyle: () => {
          if (writeStarted) readsAfterWrite += 1;
          return { width: "400px", writingMode: "horizontal-tb", position: "static", float: "none" };
        },
      },
    } as unknown as Document;
    const viewer = { children } as unknown as HTMLElement;

    const restore = applyReaderBodyPercentageSpacing(doc, viewer, 500, 640);
    expect(readsAfterWrite).toBe(0);
    expect(children[0].__written.get("margin-top")).toBe("50px");
    expect(children[99].__written.get("margin-top")).toBe("50px");
    restore();
    expect(children[0].__written.has("margin-top")).toBe(false);
  });

  it("floatCompensation skips full-DOM getComputedStyle scan when document has zero float declarations", () => {
    let queryAllCalls = 0;
    let computedStyleCalls = 0;
    const doc = {
      styleSheets: [
        {
          cssRules: [
            { style: { getPropertyValue: (p: string) => (p === "float" ? "" : "16px") } },
          ],
        },
      ],
      defaultView: {
        getComputedStyle: () => {
          computedStyleCalls += 1;
          return { float: "none" };
        },
      },
      createElement: () => { throw new Error("canvas should not be created when no floats exist"); },
    } as unknown as Document;
    const viewer = {
      querySelector: () => null,
      querySelectorAll: () => {
        queryAllCalls += 1;
        return [];
      },
    } as unknown as HTMLElement;

    expect(documentMayHaveFloat(doc, viewer)).toBe(false);
    const session = createFloatWidthSession();
    session.apply(doc, viewer);
    expect(queryAllCalls).toBe(0);
    expect(computedStyleCalls).toBe(0);
  });

  it("bookTypographyProbe caps DOM traversal via TreeWalker and avoids querySelectorAll('p') on huge chapters", () => {
    let qsaCalled = false;
    let walked = 0;
    const paragraphs = Array.from({ length: 2200 }, (_, i) => ({
      localName: "p",
      tagName: "P",
      textContent: i < 2 ? "序" : "This is a body paragraph with enough characters to sample.",
    }));
    const viewer = {
      firstChild: paragraphs[0],
      querySelectorAll: () => {
        qsaCalled = true;
        return paragraphs;
      },
    };
    const doc = {
      getElementById: () => viewer,
      body: viewer,
      createTreeWalker: () => {
        let idx = 0;
        return {
          nextNode() {
            if (idx >= paragraphs.length) return null;
            walked += 1;
            return paragraphs[idx++];
          },
        };
      },
      defaultView: {
        getComputedStyle: (el: unknown) =>
          el === paragraphs[2]
            ? { fontSize: "20px", lineHeight: "32px", fontWeight: "400", letterSpacing: "normal", wordSpacing: "normal" }
            : { fontSize: "16px", lineHeight: "normal", fontWeight: "400", letterSpacing: "normal", wordSpacing: "normal" },
      },
    } as unknown as Document;

    const result = readTypographyFrom(doc);
    expect(qsaCalled).toBe(false);
    expect(walked).toBe(3);
    expect(result).toEqual({ lineHeight: 1.6, fontWeight: 400, letterSpacingPx: 0, wordSpacingPx: 0 });
  });
});

describe("Issue #84 Item 3: pageCanvasSnapshot binary search & <a> leaf culling", () => {
  it("uses O(log N + visible) rect/style calls on a 2,200-link chapter in both LTR and RTL and paints visible page items", () => {
    for (const progression of ["ltr", "rtl"] as const) {
      const N = 2200;
      const itemsPerPage = 20;
      const colStep = 393;
      const targetPage = 107;
      let rectReads = 0;
      let styleReads = 0;
      const paintedTexts: string[] = [];

      const linkStyle = {
        display: "block",
        visibility: "visible",
        opacity: "1",
        color: "#222222",
        backgroundColor: "transparent",
        fontSize: "16px",
        fontFamily: "serif",
        fontWeight: "400",
        fontStyle: "normal",
        writingMode: "horizontal-tb",
        whiteSpace: "normal",
        textTransform: "none",
        textAlign: "left",
        transform: "none",
        borderTopStyle: "none",
        borderRightStyle: "none",
        borderBottomStyle: "none",
        borderLeftStyle: "none",
      };

      const childNodes = Array.from({ length: N }, (_, idx) => {
        const col = Math.floor(idx / itemsPerPage);
        const row = idx % itemsPerPage;
        const left = progression === "ltr" ? col * colStep + 22 : -(col * colStep) + 22;
        const top = 24 + row * 32;
        const textNode: any = {
          nodeType: 3,
          data: `${idx + 1}. Chapter ${idx + 1}`,
          __rect: { left, top, right: left + 160, bottom: top + 20, width: 160, height: 20 },
        };
        const aEl: any = {
          nodeType: 1,
          tagName: "A",
          style: {},
          childNodes: [textNode],
          hasAttribute: () => false,
          getAttribute: () => null,
          getBoundingClientRect: () => {
            rectReads += 1;
            return { left, top, right: left + 160, bottom: top + 20, width: 160, height: 20 };
          },
        };
        return aEl;
      });

      const ctx2d = {
        globalAlpha: 1,
        fillStyle: "",
        font: "",
        textAlign: "left",
        textBaseline: "alphabetic",
        save: vi.fn(),
        restore: vi.fn(),
        setTransform: vi.fn(),
        beginPath: vi.fn(),
        rect: vi.fn(),
        clip: vi.fn(),
        fillRect: vi.fn(),
        measureText: (s: string) => ({ width: s.length * 8, fontBoundingBoxAscent: 12, fontBoundingBoxDescent: 4 }),
        fillText: (text: string) => { paintedTexts.push(text); },
      };

      const canvas = { width: 0, height: 0, ownerDocument: null as unknown, getContext: () => ctx2d };
      let activeRangeNode: any = null;
      const doc: any = {
        documentElement: { getAttribute: () => null },
        body: null,
        createElement: () => canvas,
        createRange: () => ({
          selectNodeContents(n: any) { activeRangeNode = n; },
          getBoundingClientRect: () => activeRangeNode?.__rect ?? { left: 0, top: 0, right: 0, bottom: 0, width: 0, height: 0 },
          getClientRects: () => (activeRangeNode?.__rect ? [activeRangeNode.__rect] : []),
        }),
        defaultView: {
          getComputedStyle: (el: unknown) => {
            if (el !== viewer) styleReads += 1;
            return el === viewer ? { display: "block", visibility: "visible" } : linkStyle;
          },
        },
      };
      canvas.ownerDocument = doc;

      const viewer: any = {
        ownerDocument: doc,
        scrollLeft: 0,
        childNodes,
        getBoundingClientRect: () => ({ left: 0, top: 0, right: colStep, bottom: 720, width: colStep, height: 720 }),
      };

      const result = rasterizePageToCanvas(
        {
          viewer,
          progression,
          targetOffset: targetPage * colStep,
          surfaceWidth: colStep,
          surfaceHeight: 720,
          contentOffsetX: 0,
          contentOffsetY: 0,
          contentWidth: colStep,
          contentHeight: 720,
          dpr: 1,
          paperColor: "#ffffff",
        },
        canvas as unknown as HTMLCanvasElement,
      );

      expect(result).toBe(canvas);
      // Binary search + visible slice (+ 64px cull margin): < 140 rect reads and <= 50 style reads instead of 2,200+!
      expect(rectReads).toBeLessThan(140);
      expect(styleReads).toBeLessThanOrEqual(50);
      expect(paintedTexts).toContain("2141. Chapter 2141");
      expect(paintedTexts).toContain("2160. Chapter 2160");
      expect(paintedTexts).not.toContain("1. Chapter 1");
    }
  });

  it("falls back safely to full walk when a large container contains out-of-order or abs-pos elements", () => {
    const N = 80;
    const colStep = 400;
    const paintedTexts: string[] = [];
    const baseStyle = {
      display: "block",
      visibility: "visible",
      opacity: "1",
      color: "#111111",
      backgroundColor: "transparent",
      fontSize: "16px",
      fontFamily: "serif",
      fontWeight: "400",
      fontStyle: "normal",
      writingMode: "horizontal-tb",
      whiteSpace: "normal",
      textTransform: "none",
      textAlign: "left",
      transform: "none",
      borderTopStyle: "none",
      borderRightStyle: "none",
      borderBottomStyle: "none",
      borderLeftStyle: "none",
    };

    const childNodes = Array.from({ length: N }, (_, idx) => {
      // Element #2 is out-of-order abs-pos placed on page 3 (x = 1220), while DOM order flows col 0..3.
      const isOutOfOrder = idx === 2;
      const col = isOutOfOrder ? 3 : Math.floor(idx / 20);
      const left = col * colStep + 20;
      const top = 20 + (idx % 20) * 28;
      const textNode: any = {
        nodeType: 3,
        data: isOutOfOrder ? "ABS-POS-ON-PAGE-3" : `Item ${idx}`,
        __rect: { left, top, right: left + 140, bottom: top + 20, width: 140, height: 20 },
      };
      return {
        nodeType: 1,
        tagName: "P",
        style: isOutOfOrder ? { position: "absolute" } : {},
        childNodes: [textNode],
        hasAttribute: (k: string) => isOutOfOrder && k === "style",
        getAttribute: () => null,
        getBoundingClientRect: () => ({ left, top, right: left + 140, bottom: top + 20, width: 140, height: 20 }),
      };
    });

    const ctx2d = {
      globalAlpha: 1,
      fillStyle: "",
      font: "",
      textAlign: "left",
      textBaseline: "alphabetic",
      save: vi.fn(),
      restore: vi.fn(),
      setTransform: vi.fn(),
      beginPath: vi.fn(),
      rect: vi.fn(),
      clip: vi.fn(),
      fillRect: vi.fn(),
      measureText: (s: string) => ({ width: s.length * 8, fontBoundingBoxAscent: 12, fontBoundingBoxDescent: 4 }),
      fillText: (text: string) => { paintedTexts.push(text); },
    };
    const canvas = { width: 0, height: 0, ownerDocument: null as unknown, getContext: () => ctx2d };
    let activeRangeNode: any = null;
    const doc: any = {
      documentElement: { getAttribute: () => null },
      body: null,
      createElement: () => canvas,
      createRange: () => ({
        selectNodeContents(n: any) { activeRangeNode = n; },
        getBoundingClientRect: () => activeRangeNode?.__rect ?? { left: 0, top: 0, right: 0, bottom: 0, width: 0, height: 0 },
        getClientRects: () => (activeRangeNode?.__rect ? [activeRangeNode.__rect] : []),
      }),
      defaultView: {
        getComputedStyle: (el: unknown) => (el === viewer ? { display: "block", visibility: "visible" } : baseStyle),
      },
    };
    canvas.ownerDocument = doc;
    const viewer: any = {
      ownerDocument: doc,
      scrollLeft: 0,
      childNodes,
      querySelectorAll: (selector: string) =>
        selector.includes("position") ? [childNodes[2]] : [],
      getBoundingClientRect: () => ({ left: 0, top: 0, right: colStep, bottom: 700, width: colStep, height: 700 }),
    };

    rasterizePageToCanvas(
      {
        viewer,
        progression: "ltr",
        targetOffset: 3 * colStep,
        surfaceWidth: colStep,
        surfaceHeight: 700,
        contentOffsetX: 0,
        contentOffsetY: 0,
        contentWidth: colStep,
        contentHeight: 700,
        dpr: 1,
        paperColor: "#ffffff",
      },
      canvas as unknown as HTMLCanvasElement,
    );

    expect(paintedTexts).toContain("ABS-POS-ON-PAGE-3");
    expect(paintedTexts).toContain("Item 60");
  });

  it("applyFitContentFix skips full-DOM scan when document has no fit-content rules or inline styles", () => {
    let queryAllCalls = 0;
    let computedStyleCalls = 0;
    const doc = {
      styleSheets: [
        {
          cssRules: [
            { style: { getPropertyValue: () => "" }, cssText: "p { margin: 0; }" },
          ],
        },
      ],
      defaultView: {
        getComputedStyle: () => {
          computedStyleCalls += 1;
          return { maxWidth: "none" };
        },
      },
    };
    const viewer = {
      querySelector: () => null,
      querySelectorAll: () => {
        queryAllCalls += 1;
        return [];
      },
    };
    const ctx = Object.assign(Object.create(ChapterPaginator.prototype), {
      contentDoc: doc,
      viewer,
      fitContentFixes: [],
      settings: { fontSizePx: 16 },
    }) as any;

    (ChapterPaginator.prototype as any).applyFitContentFix.call(ctx);
    expect(queryAllCalls).toBe(0);
    expect(computedStyleCalls).toBe(0);
  });
});

describe("Issue #84 Item 3: P2 contrast batching storm guard & huge-DOM cloneNode guard", () => {
  it("suppresses per-slice MutationObserver invalidations during progressive dark-theme contrast and invalidates once on completion", () => {
    const rafQueue: Array<() => void> = [];
    const attrs = new Map<string, string>();
    const mutationCallbacks: Array<(records: MutationRecord[]) => void> = [];

    const origMO = globalThis.MutationObserver;
    class MockMutationObserver {
      constructor(cb: (records: MutationRecord[]) => void) {
        mutationCallbacks.push(cb);
      }
      observe() {}
      disconnect() {}
      takeRecords() { return []; }
    }
    (globalThis as unknown as Record<string, unknown>).MutationObserver = MockMutationObserver;

    try {
      const dispatchMutation = (target: Element, attributeName: string) => {
        const record = { type: "attributes", target, attributeName } as unknown as MutationRecord;
        for (const cb of mutationCallbacks) cb([record]);
      };

      const makeChild = () => {
        const elAttrs = new Map<string, string>();
        const el: any = {
          nodeType: 1,
          isConnected: true,
          firstChild: { nodeType: 3, nodeValue: "dark text", nextSibling: null },
          firstElementChild: null,
          nextElementSibling: null,
          parentElement: null,
          style: {
            setProperty: (_p: string, _v: string) => { dispatchMutation(el, "style"); },
            getPropertyValue: () => "",
            getPropertyPriority: () => "",
            removeProperty: () => {},
          },
          hasAttribute: (k: string) => elAttrs.has(k),
          getAttribute: (k: string) => elAttrs.get(k) ?? null,
          setAttribute: (k: string, v: string) => {
            elAttrs.set(k, v);
            dispatchMutation(el, k);
          },
          removeAttribute: (k: string) => {
            elAttrs.delete(k);
            dispatchMutation(el, k);
          },
          getBoundingClientRect: () => ({ left: 5000, right: 5200, top: 0, bottom: 20, width: 200, height: 20 }),
        };
        return el;
      };

      const items = Array.from({ length: 450 }, () => makeChild());
      for (let i = 0; i < items.length - 1; i++) items[i].nextElementSibling = items[i + 1];

      const viewer: any = {
        isConnected: true,
        firstElementChild: items[0],
        firstChild: items[0],
        nextElementSibling: null,
        hasAttribute: (k: string) => attrs.has(k),
        getAttribute: (k: string) => attrs.get(k) ?? null,
        setAttribute: (k: string, v: string) => {
          attrs.set(k, v);
          dispatchMutation(viewer, k);
        },
        removeAttribute: (k: string) => {
          attrs.delete(k);
          dispatchMutation(viewer, k);
        },
        getElementsByTagName: () => items,
        querySelectorAll: () => items,
        ownerDocument: null as unknown,
      };
      for (const item of items) item.parentElement = viewer;

      const win: any = {
        innerWidth: 400,
        innerHeight: 800,
        requestAnimationFrame: (cb: () => void) => {
          rafQueue.push(cb);
          return rafQueue.length;
        },
        cancelAnimationFrame: () => {},
        getComputedStyle: (el: unknown) => {
          if (el === viewer || el === doc.documentElement) {
            return { color: "rgb(212, 212, 212)", backgroundColor: "rgb(18, 18, 18)", backgroundImage: "none", opacity: "1", display: "block", visibility: "visible" };
          }
          return { color: "rgb(0, 0, 0)", backgroundColor: "transparent", backgroundImage: "none", opacity: "1", display: "block", visibility: "visible" };
        },
      };
      const doc: any = {
        defaultView: win,
        documentElement: {
          getAttribute: () => null,
          parentElement: null,
        },
        body: viewer,
        head: null,
        styleSheets: [],
        getElementsByTagName: (tag: string) => (tag === "style" ? [{ getAttribute: () => null }] : []),
        getElementById: (id: string) => (id === "epub-viewer" ? viewer : null),
      };
      viewer.ownerDocument = doc;
      viewer.parentElement = doc.documentElement;

      let invalidations = 0;
      const snapshot = new ReaderViewportSnapshot(
        {
          iframe: { ownerDocument: null, isConnected: false, style: {} } as unknown as HTMLIFrameElement,
          viewer,
          offsets: [0, 400],
          read: () => 0,
          layoutKey: () => "test",
          bumpPaintRevision: () => { invalidations += 1; },
          snapshotBlocked: true,
        },
        () => {},
      );

      // Start progressive dark-theme contrast over 450 off-screen elements (3 rAF slices of <=200 each).
      const handle = applyDarkThemeContrastProgressive(doc, { theme: "dark" });
      expect(viewer.getAttribute(DARK_THEME_CONTRAST_BATCHING_ATTR)).toBe("1");
      expect(invalidations).toBe(0);
      expect(rafQueue.length).toBe(1);

      // Drain rAF slices (each bounded by <=200 nodes and 6ms wall-clock budget, so >=3 slices):
      // intermediate slices must suppress invalidations; completion removes the attribute and fires once.
      let slices = 0;
      while (rafQueue.length > 0 && slices < 32) {
        rafQueue.shift()!();
        slices += 1;
        if (rafQueue.length > 0) {
          expect(viewer.getAttribute(DARK_THEME_CONTRAST_BATCHING_ATTR)).toBe("1");
          expect(invalidations).toBe(0);
        }
      }
      expect(slices).toBeGreaterThanOrEqual(3);
      expect(rafQueue.length).toBe(0);
      expect(viewer.getAttribute(DARK_THEME_CONTRAST_BATCHING_ATTR)).toBeNull();
      expect(invalidations).toBe(1);
      expect(items[449].getAttribute(DARK_THEME_MARKER)).toBe("1");

      handle.cancel();
      snapshot.dispose();
    } finally {
      (globalThis as unknown as Record<string, unknown>).MutationObserver = origMO;
    }
  });

  it("populatePageClip declines DOM cloning when viewer exceeds MAX_OVERLAY_CLONE_ELEMENTS without calling cloneNode", () => {
    const cloneNode = vi.fn(() => { throw new Error("cloneNode must not run on huge chapters"); });
    const hugeViewer = {
      getElementsByTagName: () => ({ length: MAX_OVERLAY_CLONE_ELEMENTS + 500 }),
      cloneNode,
      ownerDocument: { defaultView: null, body: null, documentElement: null },
    } as unknown as HTMLElement;
    const clip = { style: { setProperty: vi.fn() }, appendChild: vi.fn() } as unknown as HTMLElement;

    expect(canCloneViewerForOverlay(hugeViewer)).toBe(false);
    expect(() => populatePageClip(clip, hugeViewer)).toThrow(DomCloneOverlayDeclinedError);
    expect(cloneNode).not.toHaveBeenCalled();

    // Small chapters continue cloning normally.
    const clonedNode = {
      removeAttribute: vi.fn(),
      setAttribute: vi.fn(),
      querySelectorAll: () => [],
      style: { setProperty: vi.fn() },
    };
    const smallViewer = {
      getElementsByTagName: () => ({ length: 200 }),
      cloneNode: vi.fn(() => clonedNode),
      ownerDocument: { defaultView: null, body: null, documentElement: null },
    } as unknown as HTMLElement;

    expect(canCloneViewerForOverlay(smallViewer)).toBe(true);
    expect(populatePageClip(clip, smallViewer)).toBe(clonedNode);
    expect(smallViewer.cloneNode).toHaveBeenCalledWith(true);
  });
});

describe("Issue #84 Item 3: zero-thrash huge-chapter entry & snapshot regressions", () => {
  it("syncPageBackgroundSafe skips reading scrollLeft/visualOffset when spreadLayout is null or 1-column", () => {
    const visualOffset = vi.fn(() => 0);
    const readPagedScroll = vi.fn(() => 0);
    const ctx = Object.assign(Object.create(ChapterPaginator.prototype), {
      contentDoc: {},
      viewer: {},
      spreadLayout: null,
      settings: { readingMode: "paginated" },
      fixedLayout: false,
      pageBackground: null,
      visualOffset,
      readPagedScroll,
    }) as any;

    (ChapterPaginator.prototype as any).syncPageBackgroundSafe.call(ctx);
    expect(visualOffset).not.toHaveBeenCalled();
    expect(readPagedScroll).not.toHaveBeenCalled();

    // 1-column layout also bails out without touching scrollLeft.
    ctx.spreadLayout = createSpreadLayout(createSpreadGeometry(300, 60, 1, 200), { first: 0, last: 93 });
    (ChapterPaginator.prototype as any).syncPageBackgroundSafe.call(ctx);
    expect(visualOffset).not.toHaveBeenCalled();
    expect(readPagedScroll).not.toHaveBeenCalled();
  });

  it("applyBookMargins fast-skips disableReaderTopMarginRules and offsetWidth flush on flush-width zero-margin top-level containers", () => {
    const disableReaderTopMarginRules = vi.fn(() => vi.fn());
    let offsetWidthReads = 0;
    const nav: any = {
      nodeType: 1,
      localName: "nav",
      tagName: "NAV",
      children: [],
      classList: { contains: (c: string) => c === "reader-top" },
      hasAttribute: () => false,
      getAttribute: () => null,
      matches: () => false,
      style: {
        margin: "",
        marginLeft: "",
        marginRight: "",
        getPropertyValue: () => "",
        getPropertyPriority: () => "",
      },
    };
    const viewer: any = {
      clientWidth: 360,
      children: [nav],
      classList: { contains: () => false },
      get offsetWidth() {
        offsetWidthReads += 1;
        return 360;
      },
    };
    nav.parentElement = viewer;
    const overridesSheet = {
      ownerNode: { getAttribute: (a: string) => (a === "data-reader" ? "overrides" : null), hasAttribute: () => true },
      cssRules: [
        {
          type: 1,
          selectorText: ":where(#epub-viewer:not([data-reader-vertical]) .reader-top)",
          style: {
            margin: "",
            marginLeft: "",
            marginRight: "",
            getPropertyValue: (p: string) => (p === "max-width" ? "40rem" : ""),
          },
        },
        {
          type: 1,
          selectorText: ":where(#epub-viewer:not([data-reader-vertical])) .reader-top",
          style: {
            margin: "",
            marginLeft: "auto",
            marginRight: "auto",
            getPropertyValue: (p: string) => (p === "margin-left" || p === "margin-right" ? "auto" : ""),
          },
        },
      ],
    };
    const doc = {
      styleSheets: [overridesSheet],
      defaultView: {
        getComputedStyle: (el: unknown) =>
          el === viewer
            ? { paddingLeft: "30px", paddingRight: "30px", writingMode: "horizontal-tb" }
            : {
                display: "block",
                float: "none",
                maxWidth: "640px",
                marginLeft: "0px",
                marginRight: "0px",
                width: "300px",
                boxSizing: "border-box",
                paddingLeft: "0px",
                paddingRight: "0px",
                borderLeftWidth: "0px",
                borderRightWidth: "0px",
                writingMode: "horizontal-tb",
              },
      },
    };
    const ctx = Object.assign(Object.create(ChapterPaginator.prototype), {
      contentDoc: doc,
      viewer,
      fixedLayout: false,
      spreadGeometry: createSpreadGeometry(300, 60, 1, 200),
      step: 360,
      pageWidth: 300,
      fitContentFixes: [],
      marginFixes: [],
      floatLayoutFixes: [],
      settings: { readingMode: "paginated", fontSizePx: 16 },
      disableReaderTopMarginRules,
    }) as any;

    (ChapterPaginator.prototype as any).applyBookMargins.call(ctx);
    expect(disableReaderTopMarginRules).not.toHaveBeenCalled();
    expect(offsetWidthReads).toBe(0);
  });

  it("applyContainedBlockWidth skips color-only inline <a> leaves and propagates parentBudget across 2,200 <li> items", () => {
    const N = 2200;
    let liRectReads = 0;
    let anchorStyleReads = 0;

    const listItems: any[] = [];
    for (let i = 0; i < N; i++) {
      const a: any = {
        localName: "a",
        childElementCount: 0,
        children: [],
        hasAttribute: (attr: string) => attr === "style",
        style: { display: "", width: "", minWidth: "", color: "#2563EB" },
      };
      const li: any = {
        localName: "li",
        childElementCount: 1,
        children: [a],
        className: "",
        hasAttribute: () => false,
        getClientRects: () => {
          liRectReads += 1;
          return [{ left: 30, right: 330, width: 300 }];
        },
      };
      listItems.push(li);
    }
    const ol: any = {
      localName: "ol",
      childElementCount: N,
      children: listItems,
      className: "",
      hasAttribute: () => false,
      getClientRects: () => [{ left: 30, right: 330, width: 300 }],
    };
    const viewer: any = {
      children: [ol],
      classList: { contains: () => false },
    };
    ol.parentElement = viewer;
    for (const li of listItems) li.parentElement = ol;

    const doc = {
      styleSheets: [],
      getElementsByTagName: () => [],
      defaultView: {
        getComputedStyle: (el: any) => {
          if (el.localName === "a") anchorStyleReads += 1;
          return {
            display: el.localName === "ol" ? "block" : el.localName === "li" ? "list-item" : "inline",
            visibility: "visible",
            writingMode: "horizontal-tb",
            position: "static",
            transform: "none",
            float: "none",
            direction: "ltr",
            marginLeft: "0px",
            marginRight: "0px",
            width: "300px",
            boxSizing: "border-box",
            paddingLeft: "0px",
            paddingRight: "0px",
            borderLeftWidth: "0px",
            borderRightWidth: "0px",
            minWidth: "0px",
          };
        },
      },
    };
    const ctx = Object.assign(Object.create(ChapterPaginator.prototype), {
      contentDoc: doc,
      viewer,
      fixedLayout: false,
      spreadGeometry: createSpreadGeometry(300, 60, 1, 200),
      step: 360,
      pageWidth: 300,
      settings: { readingMode: "paginated" },
    }) as any;

    (ChapterPaginator.prototype as any).applyContainedBlockWidth.call(ctx);
    expect(anchorStyleReads).toBe(0);
    expect(liRectReads).toBe(0);
  });

  it("pageCanvasSnapshot keeps binary search active when tail-spacer exists, paints <ol><li> markers, and avoids docScratch blit when doc.fonts is empty", () => {
    const N = 200;
    const itemsPerPage = 20;
    const colStep = 360;
    const targetPage = 9;
    let rectReads = 0;
    let scratchBlits = 0;
    const paintedTexts: string[] = [];

    const liStyle = {
      display: "list-item",
      visibility: "visible",
      opacity: "1",
      color: "#111111",
      backgroundColor: "transparent",
      fontSize: "14.4px",
      fontFamily: "serif",
      fontWeight: "400",
      fontStyle: "normal",
      writingMode: "horizontal-tb",
      direction: "ltr",
      whiteSpace: "normal",
      textTransform: "none",
      textAlign: "left",
      transform: "none",
      listStyleType: "decimal",
      listStylePosition: "inside",
      paddingLeft: "0px",
      paddingRight: "0px",
      paddingTop: "0px",
      borderLeftWidth: "0px",
      borderRightWidth: "0px",
      borderTopWidth: "0px",
      borderTopStyle: "none",
      borderRightStyle: "none",
      borderBottomStyle: "none",
      borderLeftStyle: "none",
    };

    const liNodes = Array.from({ length: N }, (_, idx) => {
      const col = Math.floor(idx / itemsPerPage);
      const row = idx % itemsPerPage;
      const left = col * colStep + 30;
      const top = 24 + row * 28;
      const textNode: any = {
        nodeType: 3,
        data: ` 第${idx + 1}章`,
        __rect: { left: left + 36, top, right: left + 220, bottom: top + 18, width: 184, height: 18 },
      };
      const liEl: any = {
        nodeType: 1,
        tagName: "LI",
        style: {},
        firstChild: textNode,
        childNodes: [textNode],
        hasAttribute: () => false,
        getAttribute: () => null,
        getClientRects: () => [{ left, top, right: left + 280, bottom: top + 18, width: 280, height: 18 }],
        getBoundingClientRect: () => {
          rectReads += 1;
          return { left, top, right: left + 280, bottom: top + 18, width: 280, height: 18 };
        },
      };
      return liEl;
    });

    const olEl: any = {
      nodeType: 1,
      tagName: "OL",
      style: {},
      childNodes: liNodes,
      hasAttribute: () => false,
      getAttribute: () => null,
      getBoundingClientRect: () => ({ left: 30, top: 24, right: 10 * colStep, bottom: 600, width: 10 * colStep, height: 576 }),
    };

    const tailSpacer: any = {
      nodeType: 1,
      tagName: "DIV",
      style: { position: "absolute", left: "3599px" },
      attributes: [{ name: "data-reader", value: "tail-spacer" }, { name: "aria-hidden", value: "true" }],
      hasAttribute: (n: string) => n === "data-reader" || n === "aria-hidden" || n === "style",
      getAttribute: (n: string) => (n === "aria-hidden" ? "true" : n === "data-reader" ? "tail-spacer" : null),
    };

    const outCtx2d = {
      globalAlpha: 1,
      fillStyle: "",
      font: "",
      textAlign: "left",
      textBaseline: "alphabetic",
      save: vi.fn(),
      restore: vi.fn(),
      setTransform: vi.fn(),
      beginPath: vi.fn(),
      rect: vi.fn(),
      clip: vi.fn(),
      fillRect: vi.fn(),
      drawImage: () => { scratchBlits += 1; },
      measureText: (s: string) => ({ width: s.length * 8, fontBoundingBoxAscent: 11, fontBoundingBoxDescent: 3 }),
      fillText: (text: string) => { paintedTexts.push(text); },
    };

    const outerDoc = { createElement: () => outCanvas };
    const outCanvas: any = { width: 0, height: 0, ownerDocument: outerDoc, getContext: () => outCtx2d };

    let activeRangeNode: any = null;
    const doc: any = {
      fonts: { size: 0 },
      documentElement: { getAttribute: () => null },
      body: null,
      styleSheets: [],
      createElement: () => { throw new Error("docScratch canvas must not be allocated when doc.fonts.size === 0"); },
      createRange: () => ({
        selectNodeContents(n: any) { activeRangeNode = n; },
        setStart(n: any) { activeRangeNode = n; },
        setEnd() {},
        getBoundingClientRect: () => activeRangeNode?.__rect ?? { left: 0, top: 0, right: 0, bottom: 0, width: 0, height: 0 },
        getClientRects: () => (activeRangeNode?.__rect ? [activeRangeNode.__rect] : []),
      }),
      defaultView: {
        getComputedStyle: (el: unknown) => {
          if (el === viewer || el === olEl) return { display: "block", visibility: "visible", opacity: "1", transform: "none" };
          return liStyle;
        },
      },
    };

    const viewer: any = {
      ownerDocument: doc,
      scrollLeft: 0,
      childNodes: [olEl, tailSpacer],
      querySelectorAll: (sel: string) => (sel.includes("position") ? [tailSpacer] : []),
      getBoundingClientRect: () => ({ left: 0, top: 0, right: colStep, bottom: 636, width: colStep, height: 636 }),
    };

    const result = rasterizePageToCanvas(
      {
        viewer,
        progression: "ltr",
        targetOffset: targetPage * colStep,
        surfaceWidth: colStep,
        surfaceHeight: 636,
        contentOffsetX: 0,
        contentOffsetY: 0,
        contentWidth: colStep,
        contentHeight: 636,
        dpr: 1,
        paperColor: "#ffffff",
      },
      outCanvas,
    );

    expect(result).toBe(outCanvas);
    // Binary search stayed enabled despite tail-spacer (<< 200 rect reads)!
    expect(rectReads).toBeLessThan(80);
    // Zero docScratch blit when doc.fonts.size === 0!
    expect(scratchBlits).toBe(0);
    // Visible page 9 items (181..200) have BOTH their decimal markers and text painted!
    expect(paintedTexts).toContain("181.");
    expect(paintedTexts).toContain("200.");
    expect(paintedTexts).not.toContain("1.");
  });

  it("applyContainedBlockWidth skips getComputedStyle on 2,200 simple <li> items while still checking wide descendants", () => {
    const N = 2200;
    let liStyleReads = 0;
    let wideDivStyleReads = 0;

    const listItems: any[] = [];
    for (let i = 0; i < N; i++) {
      const a: any = {
        localName: "a",
        childElementCount: 0,
        children: [],
        hasAttribute: (attr: string) => attr === "style",
        style: { display: "", width: "", minWidth: "", color: "#2563EB" },
      };
      const wideDiv: any =
        i === 500
          ? {
              localName: "div",
              childElementCount: 0,
              children: [],
              className: "",
              hasAttribute: () => false,
              getClientRects: () => [{ left: 30, right: 330, width: 300 }],
            }
          : null;
      const li: any = {
        localName: "li",
        childElementCount: wideDiv ? 2 : 1,
        children: wideDiv ? [a, wideDiv] : [a],
        className: "",
        hasAttribute: () => false,
        matches: () => false,
      };
      listItems.push(li);
    }
    const ol: any = {
      localName: "ol",
      childElementCount: N,
      children: listItems,
      className: "",
      hasAttribute: () => false,
      getClientRects: () => [{ left: 30, right: 330, width: 300 }],
    };
    const viewer: any = {
      children: [ol],
      classList: { contains: () => false },
    };
    ol.parentElement = viewer;
    for (const li of listItems) li.parentElement = ol;

    const authorSheet = {
      ownerNode: { getAttribute: () => null, hasAttribute: () => false },
      cssRules: [
        {
          selectorText: "nav li",
          style: {
            getPropertyValue: (p: string) =>
              p === "font-size"
                ? "0.9em"
                : p === "margin-top" || p === "margin-bottom"
                  ? "2px"
                  : p === "margin-left" || p === "margin-right"
                    ? "0px"
                    : p === "text-align"
                      ? "left"
                      : "",
          },
        },
      ],
    };
    const doc = {
      styleSheets: [authorSheet],
      getElementsByTagName: () => [],
      defaultView: {
        getComputedStyle: (el: any) => {
          if (el.localName === "li") liStyleReads += 1;
          if (el.localName === "div") wideDivStyleReads += 1;
          return {
            display: el.localName === "ol" || el.localName === "div" ? "block" : el.localName === "li" ? "list-item" : "inline",
            visibility: "visible",
            writingMode: "horizontal-tb",
            position: "static",
            transform: "none",
            float: "none",
            direction: "ltr",
            marginLeft: "0px",
            marginRight: "0px",
            width: "300px",
            boxSizing: "border-box",
            paddingLeft: "0px",
            paddingRight: "0px",
            borderLeftWidth: "0px",
            borderRightWidth: "0px",
            minWidth: "0px",
          };
        },
      },
    };
    const ctx = Object.assign(Object.create(ChapterPaginator.prototype), {
      contentDoc: doc,
      viewer,
      fixedLayout: false,
      spreadGeometry: createSpreadGeometry(300, 60, 1, 200),
      step: 360,
      pageWidth: 300,
      settings: { readingMode: "paginated", fontSizePx: 16 },
    }) as any;

    (ChapterPaginator.prototype as any).applyContainedBlockWidth.call(ctx);
    expect(liStyleReads).toBe(0);
    // Still descends into <li> children to inspect non-trivial blocks like <div>.
    expect(wideDivStyleReads).toBe(1);
  });

  it("collectContentFragments anchors list-style-position:inside text to its <li> edge so growing 1..2239 markers never cause false column drift", () => {
    const nominalStep = 360;
    const totalCols = 94;
    const totalNodes = 2239;

    const textNodes = Array.from({ length: totalNodes }, (_, idx) => {
      const col = Math.min(totalCols - 1, Math.floor((idx * totalCols) / totalNodes));
      const row = idx % 24;
      const top = 30 + row * 24;
      const liLeft = 30 + col * nominalStep;
      // Marker width grows linearly from ~16px ("1. ") to ~40px ("2239. ").
      const markerWidth = 16 + (idx / totalNodes) * 24;
      const liEl = {
        getClientRects: () => [{ left: liLeft, right: liLeft + 300, top, bottom: top + 20, width: 300, height: 20 }],
      };
      return {
        node: {
          nodeType: 3,
          data: `第${idx + 1}章`,
          parentElement: {
            closest: (sel: string) => (sel === "li" ? liEl : null),
          },
          __rect: {
            left: liLeft + markerWidth,
            right: liLeft + 260,
            top,
            bottom: top + 20,
            width: 260 - markerWidth,
            height: 20,
          },
        },
        start: idx * 8,
        end: (idx + 1) * 8,
      };
    });

    let selectedNode: { __rect: any } | null = null;
    const fakeDoc = {
      defaultView: {
        getComputedStyle: (el: unknown) =>
          el === fakeViewer
            ? { paddingLeft: "30px", paddingRight: "30px" }
            : {
                listStylePosition: "inside",
                textAlign: "left",
                direction: "ltr",
                paddingLeft: "0px",
                paddingRight: "0px",
                borderLeftWidth: "0px",
                borderRightWidth: "0px",
              },
      },
      createRange: () => ({
        selectNodeContents(node: { __rect: any }) {
          selectedNode = node;
        },
        getClientRects: () => (selectedNode ? [selectedNode.__rect] : []),
      }),
    };

    let scrollLeft = 0;
    const fakeViewer: any = {
      clientLeft: 0,
      clientWidth: 360,
      scrollWidth: totalCols * nominalStep,
      get scrollLeft() { return scrollLeft; },
      set scrollLeft(v: number) { scrollLeft = v; },
      getBoundingClientRect: () => ({ left: 0, right: 360, top: 0, bottom: 636, width: 360, height: 636 }),
      querySelectorAll: () => [],
      querySelector: () => null,
      children: [],
    };

    const nominalGeometry = createSpreadGeometry(300, 60, 1, 200);
    const ctx = Object.assign(Object.create(ChapterPaginator.prototype), {
      loadSeq: 1,
      disposed: false,
      verticalMode: null,
      fixedLayout: false,
      flowProgression: "ltr",
      contentDoc: fakeDoc,
      viewer: fakeViewer,
      step: nominalGeometry.columnStep,
      pageWidth: nominalGeometry.columnWidth,
      spreadGeometry: nominalGeometry,
      effectiveColumns: 1,
      leadingColumnApplied: false,
      leadingColumnSupported: false,
      inlineClipFixes: [],
      floatLayoutFixes: [],
      bookmarkSpreadCache: new Map(),
      textIndex: { nodes: textNodes, totalChars: totalNodes * 8, mediaUnits: 0 },
      metrics: { pageCount: 1, currentPage: 0 },
      pendingFallbackPage: totalCols - 1,
      restoreReport: null,
      tailSpacer: null,
      settings: { readingMode: "paginated", columnsPerView: 1, fontSizePx: 16, gapPx: 24 },
      emit: vi.fn(),
      captureAnchor: vi.fn(),
      settleRestoreReport: vi.fn(),
      ensureTailSpacer: vi.fn(),
      removeTailSpacer: vi.fn(),
      readyState: vi.fn(() => ({ status: "ready", pageCount: totalCols, currentPage: totalCols - 1, empty: false })),
    }) as any;

    (ChapterPaginator.prototype as any).recomputeInner.call(ctx, false, 1);

    // Exact nominal 360.00px step preserved (0.00px false drift from growing markers)!
    expect(ctx.step).toBe(360);
    expect(ctx.pageWidth).toBe(300);
    expect(ctx.metrics.pageCount).toBe(totalCols);
    expect(scrollLeft).toBe((totalCols - 1) * 360);
  });

  it("measure() reads host iframe dimensions without forcing un-paginated body layout when html/body use standard border-box + border-style:none", async () => {
    let bodyLayoutReads = 0;
    let htmlLayoutReads = 0;

    const makeTypedMap = (padPx: number) => {
      const entries: Record<string, { value?: number; unit?: string; toString(): string }> = {
        display: { toString: () => "block" },
        "box-sizing": { toString: () => "border-box" },
        "writing-mode": { toString: () => "horizontal-tb" },
        position: { toString: () => "relative" },
        float: { toString: () => "none" },
        width: { toString: () => "auto" },
        "max-width": { toString: () => "none" },
        "min-width": { toString: () => "auto" },
        height: { value: 100, unit: "percent", toString: () => "100%" },
        "max-height": { toString: () => "none" },
        "min-height": { toString: () => "auto" },
      };
      for (const side of ["left", "right", "top", "bottom"]) {
        entries[`margin-${side}`] = { value: 0, unit: "px", toString: () => "0px" };
        // Match Blink Typed OM: border-*-width reports initial 3px (`medium`) when border-*-style is `none`.
        entries[`border-${side}-style`] = { toString: () => "none" };
        entries[`border-${side}-width`] = { value: 3, unit: "px", toString: () => "3px" };
        entries[`padding-${side}`] = { value: padPx, unit: "px", toString: () => `${padPx}px` };
      }
      return { get: (k: string) => entries[k] };
    };

    const styleStore = new Map<string, string>();
    const makeStyle = () =>
      new Proxy(
        {
          setProperty(prop: string, val: string) { styleStore.set(prop, val); },
          removeProperty(prop: string) { styleStore.delete(prop); },
          getPropertyValue(prop: string) { return styleStore.get(prop) ?? ""; },
          getPropertyPriority() { return ""; },
        },
        {
          set(target, prop, val) {
            if (typeof prop === "string") {
              styleStore.set(prop, String(val));
              (target as Record<string, unknown>)[prop] = val;
            }
            return true;
          },
        },
      );

    const htmlEl = {
      computedStyleMap: () => makeTypedMap(0),
      get clientWidth() {
        htmlLayoutReads += 1;
        return 360;
      },
    };
    const bodyEl = {
      computedStyleMap: () => makeTypedMap(10),
      get clientWidth() {
        bodyLayoutReads += 1;
        return 360;
      },
      get clientHeight() {
        bodyLayoutReads += 1;
        return 636;
      },
      getBoundingClientRect: () => {
        bodyLayoutReads += 1;
        return { width: 360, height: 636 };
      },
      style: makeStyle(),
    };
    const viewer = {
      parentElement: bodyEl,
      clientWidth: 360,
      clientHeight: 616,
      scrollWidth: 360,
      scrollHeight: 616,
      textContent: "Some chapter text",
      children: [],
      classList: { contains: () => false },
      hasAttribute: () => false,
      querySelector: () => null,
      style: makeStyle(),
      ownerDocument: null as unknown,
    };
    const doc = {
      documentElement: htmlEl,
      body: bodyEl,
      fonts: { ready: Promise.resolve() },
      defaultView: {
        devicePixelRatio: 3,
        getComputedStyle: () => ({
          paddingTop: "0px",
          paddingBottom: "0px",
          paddingLeft: "0px",
          paddingRight: "0px",
          borderLeftWidth: "0px",
          borderRightWidth: "0px",
          writingMode: "horizontal-tb",
          direction: "ltr",
        }),
      },
    };
    viewer.ownerDocument = doc;
    const measureControllers = new Set<AbortController>();
    const context = Object.assign(Object.create(ChapterPaginator.prototype), {
      contentDoc: doc,
      viewer,
      disposed: false,
      loadSeq: 1,
      iframe: {
        clientWidth: 360,
        clientHeight: 636,
        getBoundingClientRect: () => ({ width: 360, height: 636 }),
        ownerDocument: { defaultView: { getComputedStyle: () => ({ borderLeftWidth: "0px", borderRightWidth: "0px" }) } },
      },
      settings: {
        fontSizePx: 16,
        gapPx: 24,
        readingMode: "paginated",
        columnsPerView: 1,
        spreadGapMode: "auto",
      },
      leadingColumnGap: { dispose: vi.fn(), apply: vi.fn() },
      backdropCompatibilitySession: { apply: vi.fn(), restore: vi.fn() },
      restoreInlineBoxFixes: vi.fn(),
      restoreFloatLayoutFixes: vi.fn(),
      restoreBookMargins: vi.fn(),
      restoreContainedBlockFixes: vi.fn(),
      restoreContainedMediaFixes: vi.fn(),
      restoreContainedTableFixes: vi.fn(),
      restoreFitContentFix: vi.fn(),
      floatWidthSession: { apply: vi.fn(), restore: vi.fn() },
      trailingFloatSession: { apply: vi.fn(), restore: vi.fn() },
      listMarkerCompatSession: { preApply: vi.fn(), apply: vi.fn(), restore: vi.fn(), applied: false },
      percentageSpacingSession: { applyRoot: vi.fn(), applyBody: vi.fn(), restore: vi.fn() },
      measureControllers,
      fixedLayout: false,
    }) as any;

    const promise = (ChapterPaginator.prototype as any).measure.call(context, 1);

    // Zero un-paginated iframe html/body layout reads before multicol setup!
    expect(htmlLayoutReads).toBe(0);
    expect(bodyLayoutReads).toBe(0);
    // Body's 10px padding was folded into viewer padding (20px auto + 10px body = 30px) and height (636 - 20 = 616).
    expect(styleStore.get("width")).toBe("360px");
    expect(styleStore.get("height")).toBe("616px");
    expect(styleStore.get("paddingLeft")).toBe("30px");
    expect(styleStore.get("paddingRight")).toBe("30px");

    for (const c of measureControllers) c.abort();
    await promise;
  });

  it("pageCanvasSnapshot does not duplicate marker on page N+1 continuation fragment of a split multi-line <li>", () => {
    const colStep = 360;
    const paintedByPage: Record<number, string[]> = { 0: [], 1: [] };

    const liStyle = {
      display: "list-item",
      visibility: "visible",
      opacity: "1",
      color: "#111",
      backgroundColor: "transparent",
      fontSize: "16px",
      fontFamily: "serif",
      fontWeight: "400",
      fontStyle: "normal",
      writingMode: "horizontal-tb",
      direction: "ltr",
      whiteSpace: "normal",
      textTransform: "none",
      textAlign: "left",
      transform: "none",
      listStyleType: "decimal",
      listStylePosition: "inside",
      listStyleImage: "none",
      textIndent: "0px",
      paddingLeft: "0px",
      paddingRight: "0px",
      paddingTop: "0px",
      borderLeftWidth: "0px",
      borderRightWidth: "0px",
      borderTopWidth: "0px",
      borderTopStyle: "none",
      borderRightStyle: "none",
      borderBottomStyle: "none",
      borderLeftStyle: "none",
    };

    const page0Rect = { left: 30, top: 580, right: 330, bottom: 604, width: 300, height: 24 };
    const page1Rect = { left: colStep + 30, top: 30, right: colStep + 330, bottom: 54, width: 300, height: 24 };
    const textNode: any = {
      nodeType: 3,
      data: "First line on page 0 and continuation line on page 1",
    };
    const liEl: any = {
      nodeType: 1,
      tagName: "LI",
      style: {},
      firstChild: textNode,
      childNodes: [textNode],
      hasAttribute: () => false,
      getAttribute: () => null,
      getClientRects: () => [page0Rect, page1Rect],
      getBoundingClientRect: () => ({ left: 30, top: 30, right: colStep + 330, bottom: 604, width: colStep + 300, height: 574 }),
    };
    const olEl: any = {
      nodeType: 1,
      tagName: "OL",
      style: {},
      childNodes: [liEl],
      hasAttribute: () => false,
      getAttribute: () => null,
      getBoundingClientRect: () => ({ left: 30, top: 30, right: colStep + 330, bottom: 604, width: colStep + 300, height: 574 }),
    };

    for (const targetPage of [0, 1] as const) {
      const ctx2d: any = {
        lang: "zh-CN",
        globalAlpha: 1,
        fillStyle: "",
        font: "",
        textAlign: "left",
        textBaseline: "alphabetic",
        save: vi.fn(),
        restore: vi.fn(),
        setTransform: vi.fn(),
        beginPath: vi.fn(),
        rect: vi.fn(),
        clip: vi.fn(),
        fillRect: vi.fn(),
        measureText: (s: string) => ({ width: s.length * 8, fontBoundingBoxAscent: 12, fontBoundingBoxDescent: 4 }),
        fillText: (text: string) => { paintedByPage[targetPage].push(text); },
      };
      const outCanvas: any = { width: 0, height: 0, ownerDocument: { documentElement: { lang: "zh-CN" } }, getContext: () => ctx2d };
      const doc: any = {
        fonts: { size: 0 },
        documentElement: { lang: "zh-CN", getAttribute: () => null },
        body: null,
        styleSheets: [],
        createRange: () => ({
          selectNodeContents() {},
          setStart() {},
          setEnd() {},
          getBoundingClientRect: () => page0Rect,
          getClientRects: () => [page0Rect, page1Rect],
        }),
        defaultView: {
          getComputedStyle: (el: unknown) =>
            el === liEl
              ? liStyle
              : { display: "block", visibility: "visible", opacity: "1", transform: "none" },
        },
      };
      const viewer: any = {
        ownerDocument: doc,
        scrollLeft: 0,
        childNodes: [olEl],
        getBoundingClientRect: () => ({ left: 0, top: 0, right: colStep, bottom: 636, width: colStep, height: 636 }),
      };

      rasterizePageToCanvas(
        {
          viewer,
          progression: "ltr",
          targetOffset: targetPage * colStep,
          surfaceWidth: colStep,
          surfaceHeight: 636,
          contentOffsetX: 0,
          contentOffsetY: 0,
          contentWidth: colStep,
          contentHeight: 636,
          dpr: 1,
          paperColor: "#fff",
        },
        outCanvas,
      );
    }

    expect(paintedByPage[0]).toContain("1.");
    expect(paintedByPage[1]).not.toContain("1.");
  });

  it("pageCanvasSnapshot skips display:none <li> in counters, counts ordered <ul>, skips list-style-image, applies text-indent, and keeps docScratch on lang mismatch without ctx.lang", () => {
    const paintedCalls: Array<{ text: string; x: number }> = [];
    const baseLiStyle = {
      display: "list-item",
      visibility: "visible",
      opacity: "1",
      color: "#111",
      backgroundColor: "transparent",
      fontSize: "16px",
      fontFamily: "serif",
      fontWeight: "400",
      fontStyle: "normal",
      writingMode: "horizontal-tb",
      direction: "ltr",
      whiteSpace: "normal",
      textTransform: "none",
      textAlign: "left",
      transform: "none",
      listStyleType: "decimal",
      listStylePosition: "inside",
      listStyleImage: "none",
      textIndent: "24px",
      paddingLeft: "0px",
      paddingRight: "0px",
      paddingTop: "0px",
      borderLeftWidth: "0px",
      borderRightWidth: "0px",
      borderTopWidth: "0px",
      borderTopStyle: "none",
      borderRightStyle: "none",
      borderBottomStyle: "none",
      borderLeftStyle: "none",
    };

    const makeLi = (idx: number, hiddenInline: boolean, hiddenComputed: boolean, hasImgMarker: boolean) => {
      const top = 30 + idx * 28;
      const rect = { left: 30, top, right: 300, bottom: top + 20, width: 270, height: 20 };
      const textNode: any = { nodeType: 3, data: ` Item ${idx}`, __rect: { ...rect, left: 80, width: 220 } };
      return {
        nodeType: 1,
        tagName: "LI",
        style: hiddenInline ? { display: "none" } : {},
        firstChild: textNode,
        childNodes: [textNode],
        hasAttribute: () => false,
        getAttribute: () => null,
        getClientRects: () => [rect],
        getBoundingClientRect: () => rect,
        __hiddenComputed: hiddenComputed,
        __hasImgMarker: hasImgMarker,
      };
    };

    // Ordered <ul> with 4 items: #0 visible -> 1., #1 inline display:none -> skipped, #2 computed display:none -> skipped, #3 visible with image marker -> counted (2.) but image marker skips text fallback, #4 visible -> 3.
    const lis = [
      makeLi(0, false, false, false),
      makeLi(1, true, false, false),
      makeLi(2, false, true, false),
      makeLi(3, false, false, true),
      makeLi(4, false, false, false),
    ];
    const ulEl: any = {
      nodeType: 1,
      tagName: "UL",
      style: {},
      childNodes: lis,
      hasAttribute: () => false,
      getAttribute: () => null,
      getBoundingClientRect: () => ({ left: 30, top: 30, right: 300, bottom: 200, width: 270, height: 170 }),
    };

    let docScratchCreated = 0;
    const makeCtx = () => ({
      // Intentionally omit `lang` property to simulate WebViews lacking ctx.lang.
      globalAlpha: 1,
      fillStyle: "",
      font: "",
      textAlign: "left",
      textBaseline: "alphabetic",
      save: vi.fn(),
      restore: vi.fn(),
      setTransform: vi.fn(),
      beginPath: vi.fn(),
      rect: vi.fn(),
      clip: vi.fn(),
      fillRect: vi.fn(),
      drawImage: vi.fn(),
      measureText: (s: string) => ({ width: s.length * 8, fontBoundingBoxAscent: 12, fontBoundingBoxDescent: 4 }),
      fillText: (text: string, x: number) => { paintedCalls.push({ text, x }); },
    });

    const outCtx = makeCtx();
    const scratchCtx = makeCtx();
    const scratchCanvas: any = { width: 0, height: 0, ownerDocument: null as unknown, getContext: () => scratchCtx };
    const outCanvas: any = {
      width: 0,
      height: 0,
      ownerDocument: { documentElement: { lang: "zh-CN" } },
      getContext: () => outCtx,
    };

    let activeRangeNode: any = null;
    const doc: any = {
      fonts: { size: 0 },
      documentElement: { lang: "ja", getAttribute: () => null },
      body: null,
      styleSheets: [],
      createElement: () => {
        docScratchCreated += 1;
        return scratchCanvas;
      },
      createRange: () => ({
        selectNodeContents(n: any) { activeRangeNode = n; },
        setStart(n: any) { activeRangeNode = n; },
        setEnd() {},
        getBoundingClientRect: () => activeRangeNode?.__rect ?? { left: 0, top: 0, right: 0, bottom: 0, width: 0, height: 0 },
        getClientRects: () => (activeRangeNode?.__rect ? [activeRangeNode.__rect] : []),
      }),
      defaultView: {
        getComputedStyle: (el: any) => {
          if (el === ulEl) {
            return { display: "block", visibility: "visible", opacity: "1", transform: "none", listStyleType: "decimal" };
          }
          if (el?.tagName === "LI") {
            return {
              ...baseLiStyle,
              display: el.__hiddenComputed ? "none" : "list-item",
              listStyleImage: el.__hasImgMarker ? 'url("bullet.png")' : "none",
            };
          }
          return { display: "block", visibility: "visible", opacity: "1", transform: "none" };
        },
      },
    };
    scratchCanvas.ownerDocument = doc;
    const viewer: any = {
      ownerDocument: doc,
      scrollLeft: 0,
      childNodes: [ulEl],
      getBoundingClientRect: () => ({ left: 0, top: 0, right: 360, bottom: 636, width: 360, height: 636 }),
    };

    rasterizePageToCanvas(
      {
        viewer,
        progression: "ltr",
        targetOffset: 0,
        surfaceWidth: 360,
        surfaceHeight: 636,
        contentOffsetX: 0,
        contentOffsetY: 0,
        contentWidth: 360,
        contentHeight: 636,
        dpr: 1,
        paperColor: "#fff",
      },
      outCanvas,
    );

    // P1 #4: `lang` mismatch ("ja" vs "zh-CN") without `ctx.lang` keeps docScratch enabled even when doc.fonts.size === 0!
    expect(docScratchCreated).toBe(1);
    expect(outCtx.drawImage).toHaveBeenCalledTimes(1);
    // P1 #2: hidden items skipped; image marker skipped; 5th item is numbered "3." (not "5."!); text-indent shifts x from 30 -> 54!
    const marker1 = paintedCalls.find((c) => c.text === "1.");
    const marker2 = paintedCalls.find((c) => c.text === "2.");
    const marker3 = paintedCalls.find((c) => c.text === "3.");
    expect(marker1).toBeDefined();
    expect(marker1!.x).toBe(54); // 30 (rect.left) + 24 (text-indent)
    expect(marker2).toBeUndefined(); // had list-style-image
    expect(marker3).toBeDefined();
    expect(paintedCalls.some((c) => c.text === "4." || c.text === "5.")).toBe(false);
  });

  it("lazy themeController materializes an in-flight light->dark updateTheme() before displayGate release", () => {
    const { document: doc, window: view } = parseHTML(
      `<!doctype html><html><head><style data-reader="theme">body { color: #111; background-color: #fff; }</style></head><body><div id="epub-viewer"><p>Hello</p></div></body></html>`,
    );
    const viewer = doc.getElementById("epub-viewer")!;
    (view as any).getComputedStyle = () => ({
      color: "rgb(17, 17, 17)",
      backgroundColor: "rgba(0, 0, 0, 0)",
      backgroundImage: "none",
      backgroundClip: "border-box",
      opacity: "1",
      mixBlendMode: "normal",
      filter: "none",
      backdropFilter: "none",
      display: "block",
      visibility: "visible",
    });
    Object.defineProperty(doc, "defaultView", { configurable: true, value: view });
    const styleEl = doc.querySelector('style[data-reader="theme"]')!;
    const ctx = Object.assign(Object.create(ChapterPaginator.prototype), {
      contentDoc: doc,
      viewer,
      themeController: null,
      noteHighlightGroups: [],
      loadSeq: 1,
      displayReadySeq: -1,
      displayReadyResult: false,
      settings: { theme: "light", fontSizePx: 16, gapPx: 24, readingMode: "paginated" },
      curlPaintRevision: 0,
      pageMotion: null,
    }) as any;

    // 1. In-flight switch to dark during measuring: settings updated, returns false while not displayReady.
    expect(ctx.updateTheme("dark")).toBe(false);
    expect(ctx.settings.theme).toBe("dark");
    expect(ctx.themeController).toBeNull();

    // 2. Right before displayGate.release(), ensureThemeControllerForDocument materializes dark theme!
    const materialized = (ChapterPaginator.prototype as any).ensureThemeControllerForDocument.call(ctx, doc);
    expect(materialized).toBe(true);
    expect(ctx.themeController).not.toBeNull();
    expect(styleEl.textContent).not.toContain("#fff");
  });

  it("P2 fast-path guards reject var() shorthands, floated inline leaves, and zoomed root boxes", async () => {
    // 1. `margin: var(--m)` shorthand on `li` and `float: left` on `a` must NOT be skipped in applyContainedBlockWidth.
    let liStyleReads = 0;
    let anchorStyleReads = 0;
    const a: any = {
      localName: "a",
      childElementCount: 0,
      children: [],
      hasAttribute: (attr: string) => attr === "style",
      style: { display: "", width: "", minWidth: "", float: "left", getPropertyValue: (p: string) => (p === "float" ? "left" : "") },
    };
    const li: any = {
      localName: "li",
      childElementCount: 1,
      children: [a],
      className: "",
      hasAttribute: () => false,
      matches: (sel: string) => sel.includes("li"),
      getClientRects: () => [{ left: 0, right: 300, width: 300 }],
    };
    const viewer: any = { children: [li], classList: { contains: () => false } };
    li.parentElement = viewer;
    const sheet = {
      ownerNode: { getAttribute: () => null, hasAttribute: () => false },
      cssRules: [
        {
          selectorText: "li",
          style: { getPropertyValue: (p: string) => (p === "margin" ? "var(--custom-margin)" : "") },
        },
      ],
    };
    const doc = {
      styleSheets: [sheet],
      getElementsByTagName: () => [],
      defaultView: {
        getComputedStyle: (el: any) => {
          if (el === li) liStyleReads += 1;
          if (el === a) anchorStyleReads += 1;
          return {
            display: el === li ? "list-item" : "inline",
            visibility: "visible",
            writingMode: "horizontal-tb",
            position: "static",
            transform: "none",
            float: el === a ? "left" : "none",
            direction: "ltr",
            marginLeft: "0px",
            marginRight: "0px",
            width: "300px",
            boxSizing: "border-box",
            paddingLeft: "0px",
            paddingRight: "0px",
            borderLeftWidth: "0px",
            borderRightWidth: "0px",
            minWidth: "0px",
          };
        },
      },
    };
    const ctx = Object.assign(Object.create(ChapterPaginator.prototype), {
      contentDoc: doc,
      viewer,
      fixedLayout: false,
      spreadGeometry: createSpreadGeometry(300, 60, 1, 200),
      step: 360,
      pageWidth: 300,
      settings: { readingMode: "paginated", fontSizePx: 16 },
    }) as any;
    (ChapterPaginator.prototype as any).applyContainedBlockWidth.call(ctx);
    expect(liStyleReads).toBe(1);
    expect(anchorStyleReads).toBe(1);
  });
});
