import { parseHTML } from "linkedom";
import { describe, expect, it, vi } from "vitest";
import { CurlGL } from "./curlGL";
import { pixelSize, type CurlState } from "./curlGeometry";
import { rasterizePageToCanvas, releaseDocumentScratchCanvases } from "./pageCanvasSnapshot";

interface RectSpec {
  left: number;
  top: number;
  width: number;
  height: number;
}

function makeDomRect(r: RectSpec): DOMRect {
  return {
    left: r.left,
    top: r.top,
    right: r.left + r.width,
    bottom: r.top + r.height,
    width: r.width,
    height: r.height,
    x: r.left,
    y: r.top,
    toJSON: () => r,
  };
}

function boundingOf(rects: readonly DOMRect[]): DOMRect {
  if (rects.length === 0) return makeDomRect({ left: 0, top: 0, width: 0, height: 0 });
  let left = rects[0].left;
  let top = rects[0].top;
  let right = rects[0].right;
  let bottom = rects[0].bottom;
  for (let i = 1; i < rects.length; i++) {
    left = Math.min(left, rects[i].left);
    top = Math.min(top, rects[i].top);
    right = Math.max(right, rects[i].right);
    bottom = Math.max(bottom, rects[i].bottom);
  }
  return makeDomRect({ left, top, width: right - left, height: bottom - top });
}

interface RecordedFillText {
  text: string;
  x: number;
  y: number;
  font: string;
  lang: string;
  fillStyle: string;
  textAlign: string;
  textBaseline: string;
  rotated: boolean;
  scaled: [number, number] | null;
  translate: [number, number] | null;
}

function createMock2dContext(options?: { ascent?: number; charWidth?: number; omitTransform?: boolean }) {
  const ascent = options?.ascent ?? 16;
  const charWidth = options?.charWidth ?? 8;
  const fillRects: Array<{ x: number; y: number; w: number; h: number; fillStyle: string; globalAlpha: number }> = [];
  const fillRectTransforms: Array<{
    x: number;
    y: number;
    w: number;
    h: number;
    fillStyle: string;
    translate: [number, number] | null;
    matrix: [number, number, number, number, number, number] | null;
  }> = [];
  const fillTexts: RecordedFillText[] = [];
  const clipRects: Array<{ x: number; y: number; w: number; h: number }> = [];
  const drawImages: Array<{ source: unknown; args: number[]; filter: string }> = [];
  const transforms: Array<{ sx: number; sy: number }> = [];
  const matrixTransforms: Array<{
    matrix: [number, number, number, number, number, number];
    translate: [number, number] | null;
  }> = [];

  interface State {
    translate: [number, number] | null;
    matrix: [number, number, number, number, number, number] | null;
    rotated: boolean;
    scaled: [number, number] | null;
    globalAlpha: number;
    fillStyle: string;
    filter: string;
    lang: string;
  }
  const stack: State[] = [];
  let current: State = {
    translate: null,
    matrix: null,
    rotated: false,
    scaled: null,
    globalAlpha: 1,
    fillStyle: "#000",
    filter: "none",
    lang: "inherit",
  };
  let lastPathRect: { x: number; y: number; w: number; h: number } | null = null;

  const ctx = {
    font: "",
    textAlign: "left",
    textBaseline: "alphabetic",
    strokeStyle: "#000",
    lineWidth: 1,
    letterSpacing: "0px",
    wordSpacing: "0px",
    get lang() {
      return current.lang;
    },
    set lang(v: string) {
      current.lang = v;
    },
    get globalAlpha() {
      return current.globalAlpha;
    },
    set globalAlpha(v: number) {
      current.globalAlpha = v;
    },
    get fillStyle() {
      return current.fillStyle;
    },
    set fillStyle(v: string) {
      current.fillStyle = v;
    },
    get filter() {
      return current.filter;
    },
    set filter(v: string) {
      current.filter = v;
    },
    save: vi.fn(() => {
      stack.push({
        translate: current.translate ? [...current.translate] : null,
        matrix: current.matrix ? [...current.matrix] : null,
        rotated: current.rotated,
        scaled: current.scaled ? [...current.scaled] : null,
        globalAlpha: current.globalAlpha,
        fillStyle: current.fillStyle,
        filter: current.filter,
        lang: current.lang,
      });
    }),
    restore: vi.fn(() => {
      const prev = stack.pop();
      if (prev) current = prev;
    }),
    setTransform: vi.fn((sx: number, _b: number, _c: number, sy: number) => {
      transforms.push({ sx, sy });
    }),
    scale: vi.fn((sx: number, sy: number) => {
      current.scaled = [sx, sy];
      transforms.push({ sx, sy });
    }),
    translate: vi.fn((x: number, y: number) => {
      current.translate = [x, y];
    }),
    rotate: vi.fn(() => {
      current.rotated = true;
    }),
    ...(options?.omitTransform
      ? {}
      : {
          transform: vi.fn((a: number, b: number, c: number, d: number, e: number, f: number) => {
            const m: [number, number, number, number, number, number] = [a, b, c, d, e, f];
            current.matrix = m;
            matrixTransforms.push({
              matrix: m,
              translate: current.translate ? [...current.translate] : null,
            });
          }),
        }),
    beginPath: vi.fn(() => {
      lastPathRect = null;
    }),
    closePath: vi.fn(),
    moveTo: vi.fn(),
    lineTo: vi.fn(),
    quadraticCurveTo: vi.fn(),
    rect: vi.fn((x: number, y: number, w: number, h: number) => {
      lastPathRect = { x, y, w, h };
    }),
    clip: vi.fn(() => {
      if (lastPathRect) clipRects.push(lastPathRect);
    }),
    fill: vi.fn(),
    stroke: vi.fn(),
    setLineDash: vi.fn(),
    fillRect: vi.fn((x: number, y: number, w: number, h: number) => {
      fillRects.push({ x, y, w, h, fillStyle: current.fillStyle, globalAlpha: current.globalAlpha });
      fillRectTransforms.push({
        x,
        y,
        w,
        h,
        fillStyle: current.fillStyle,
        translate: current.translate ? [...current.translate] : null,
        matrix: current.matrix ? [...current.matrix] : null,
      });
    }),
    fillText: vi.fn((text: string, x: number, y: number) => {
      fillTexts.push({
        text,
        x,
        y,
        font: ctx.font,
        lang: current.lang,
        fillStyle: current.fillStyle,
        textAlign: ctx.textAlign,
        textBaseline: ctx.textBaseline,
        rotated: current.rotated,
        scaled: current.scaled ? [...current.scaled] : null,
        translate: current.translate ? [...current.translate] : null,
      });
    }),
    drawImage: vi.fn((source: unknown, ...args: number[]) => {
      drawImages.push({ source, args, filter: current.filter });
    }),
    measureText: vi.fn((text: string): Partial<TextMetrics> & { width: number } => ({
      width: text.length * charWidth,
      fontBoundingBoxAscent: ascent,
    })),
  };

  return { ctx, fillRects, fillRectTransforms, fillTexts, clipRects, drawImages, transforms, matrixTransforms };
}

type RangeRectResolver = (node: Node, start: number, end: number) => RectSpec[];

type StyleOverrides = Partial<CSSStyleDeclaration> & {
  textOrientation?: string;
  textCombineUpright?: string;
};

function setupDocument(
  html: string,
  options: {
    rangeRects: RangeRectResolver;
    styles?: Map<Element, StyleOverrides>;
    defaultStyle?: StyleOverrides;
  },
) {
  const { document } = parseHTML(html);
  const baseStyle: StyleOverrides = {
    display: "block",
    visibility: "visible",
    opacity: "1",
    color: "#222222",
    backgroundColor: "rgba(0, 0, 0, 0)",
    fontStyle: "normal",
    fontWeight: "400",
    fontSize: "16px",
    fontFamily: "serif",
    whiteSpace: "normal",
    writingMode: "horizontal-tb",
    textAlign: "left",
    textTransform: "none",
    textDecorationLine: "none",
    borderTopWidth: "0px",
    borderRightWidth: "0px",
    borderBottomWidth: "0px",
    borderLeftWidth: "0px",
    borderTopStyle: "none",
    borderRightStyle: "none",
    borderBottomStyle: "none",
    borderLeftStyle: "none",
    borderTopColor: "transparent",
    borderRightColor: "transparent",
    borderBottomColor: "transparent",
    borderLeftColor: "transparent",
    borderRadius: "0px",
    paddingLeft: "0px",
    paddingRight: "0px",
    paddingTop: "0px",
    paddingBottom: "0px",
    ...options.defaultStyle,
  };

  Object.defineProperty(document, "defaultView", {
    configurable: true,
    value: {
      getComputedStyle: (el: Element) => ({
        ...baseStyle,
        ...(options.styles?.get(el) ?? {}),
      }),
    },
  });

  document.createRange = (() => {
    let target: Node | null = null;
    let startOffset = 0;
    let endOffset = 0;
    const range = {
      selectNodeContents(node: Node) {
        target = node;
        startOffset = 0;
        endOffset = node.nodeType === 3 ? (node as Text).data.length : node.childNodes.length;
      },
      setStart(node: Node, offset: number) {
        target = node;
        startOffset = offset;
      },
      setEnd(node: Node, offset: number) {
        target = node;
        endOffset = offset;
      },
      getClientRects() {
        if (!target) return [];
        return options.rangeRects(target, startOffset, endOffset).map(makeDomRect);
      },
      getBoundingClientRect() {
        if (!target) return makeDomRect({ left: 0, top: 0, width: 0, height: 0 });
        return boundingOf(options.rangeRects(target, startOffset, endOffset).map(makeDomRect));
      },
    };
    return range as unknown as Range;
  }) as typeof document.createRange;

  return document;
}

function makeMockCanvas(doc: Document, ctx: unknown): HTMLCanvasElement {
  const canvas = doc.createElement("canvas");
  Object.defineProperty(canvas, "getContext", {
    configurable: true,
    value: vi.fn((type: string) => (type === "2d" ? ctx : null)),
  });
  return canvas;
}

describe("rasterizePageToCanvas", () => {
  it("computes LTR and RTL multi-column shiftX without ever mutating viewer.scrollLeft", () => {
    // LTR: viewer sits on Page 1 (scrollLeft = 384). Page 0 is at [-384, 0], Page 2 is at [384, 768].
    const ltrDoc = setupDocument(
      '<html><body><div id="viewer"><p id="p0">PageZero</p><p id="p2">PageTwo</p></div></body></html>',
      {
        rangeRects: (node) => {
          const text = (node as Text).data;
          if (text === "PageZero") return [{ left: -360, top: 40, width: 80, height: 20 }];
          if (text === "PageTwo") return [{ left: 408, top: 40, width: 80, height: 20 }];
          return [];
        },
      },
    );
    const ltrViewer = ltrDoc.getElementById("viewer") as HTMLElement;
    let ltrScroll = 384;
    const ltrScrollSetter = vi.fn((v: number) => {
      ltrScroll = v;
    });
    Object.defineProperty(ltrViewer, "scrollLeft", {
      configurable: true,
      get: () => ltrScroll,
      set: ltrScrollSetter,
    });

    const mock0 = createMock2dContext({ ascent: 16 });
    const canvas0 = makeMockCanvas(ltrDoc, mock0.ctx);
    const out0 = rasterizePageToCanvas(
      {
        viewer: ltrViewer,
        progression: "ltr",
        targetOffset: 0,
        surfaceWidth: 384,
        surfaceHeight: 800,
        contentOffsetX: 0,
        contentOffsetY: 0,
        contentWidth: 384,
        contentHeight: 800,
        dpr: 2,
        paperColor: "#ffffff",
      },
      canvas0,
    );
    expect(out0).toBe(canvas0);
    expect(ltrScrollSetter).not.toHaveBeenCalled();
    expect(ltrViewer.scrollLeft).toBe(384);
    expect(mock0.fillTexts).toHaveLength(1);
    expect(mock0.fillTexts[0]).toMatchObject({ text: "PageZero", x: 24, y: 56 });

    const mock2 = createMock2dContext({ ascent: 16 });
    const canvas2 = makeMockCanvas(ltrDoc, mock2.ctx);
    rasterizePageToCanvas(
      {
        viewer: ltrViewer,
        progression: "ltr",
        targetOffset: 768,
        surfaceWidth: 384,
        surfaceHeight: 800,
        contentOffsetX: 0,
        contentOffsetY: 0,
        contentWidth: 384,
        contentHeight: 800,
        dpr: 2,
        paperColor: "#ffffff",
      },
      canvas2,
    );
    expect(ltrScrollSetter).not.toHaveBeenCalled();
    expect(mock2.fillTexts).toHaveLength(1);
    expect(mock2.fillTexts[0]).toMatchObject({ text: "PageTwo", x: 24, y: 56 });

    // RTL: viewer sits on Page 1 (scrollLeft = -384, logical = +384).
    // Page 0 sits to the RIGHT at [+384, +768]; Page 2 sits to the LEFT at [-384, 0].
    const rtlDoc = setupDocument(
      '<html><body><div id="viewer"><p id="p0">RtlZero</p><p id="p2">RtlTwo</p></div></body></html>',
      {
        rangeRects: (node) => {
          const text = (node as Text).data;
          if (text === "RtlZero") return [{ left: 408, top: 60, width: 70, height: 20 }];
          if (text === "RtlTwo") return [{ left: -360, top: 60, width: 70, height: 20 }];
          return [];
        },
      },
    );
    const rtlViewer = rtlDoc.getElementById("viewer") as HTMLElement;
    let rtlScroll = -384;
    const rtlScrollSetter = vi.fn((v: number) => {
      rtlScroll = v;
    });
    Object.defineProperty(rtlViewer, "scrollLeft", {
      configurable: true,
      get: () => rtlScroll,
      set: rtlScrollSetter,
    });

    const mockRtl0 = createMock2dContext({ ascent: 15 });
    rasterizePageToCanvas(
      {
        viewer: rtlViewer,
        progression: "rtl",
        targetOffset: 0,
        surfaceWidth: 384,
        surfaceHeight: 800,
        contentOffsetX: 0,
        contentOffsetY: 0,
        contentWidth: 384,
        contentHeight: 800,
        dpr: 2,
        paperColor: "#ffffff",
      },
      makeMockCanvas(rtlDoc, mockRtl0.ctx),
    );
    expect(rtlScrollSetter).not.toHaveBeenCalled();
    expect(rtlViewer.scrollLeft).toBe(-384);
    expect(mockRtl0.fillTexts).toHaveLength(1);
    expect(mockRtl0.fillTexts[0]).toMatchObject({ text: "RtlZero", x: 24, y: 75 });

    const mockRtl2 = createMock2dContext({ ascent: 15 });
    rasterizePageToCanvas(
      {
        viewer: rtlViewer,
        progression: "rtl",
        targetOffset: 768,
        surfaceWidth: 384,
        surfaceHeight: 800,
        contentOffsetX: 0,
        contentOffsetY: 0,
        contentWidth: 384,
        contentHeight: 800,
        dpr: 2,
        paperColor: "#ffffff",
      },
      makeMockCanvas(rtlDoc, mockRtl2.ctx),
    );
    expect(rtlScrollSetter).not.toHaveBeenCalled();
    expect(mockRtl2.fillTexts).toHaveLength(1);
    expect(mockRtl2.fillTexts[0]).toMatchObject({ text: "RtlTwo", x: 24, y: 75 });
  });

  it("aligns full-bleed contentOffsetY (34px), paper fill, and content clip", () => {
    const doc = setupDocument('<html><body><div id="viewer"><p>Hello Safe Area</p></div></body></html>', {
      rangeRects: () => [{ left: 20, top: 10, width: 120, height: 20 }],
    });
    const viewer = doc.getElementById("viewer") as HTMLElement;
    Object.defineProperty(viewer, "scrollLeft", { value: 0, writable: false });

    const mock = createMock2dContext({ ascent: 16 });
    const canvas = makeMockCanvas(doc, mock.ctx);
    const result = rasterizePageToCanvas(
      {
        viewer,
        progression: "ltr",
        targetOffset: 0,
        surfaceWidth: 384,
        surfaceHeight: 832,
        contentOffsetX: 0,
        contentOffsetY: 34,
        contentWidth: 384,
        contentHeight: 798,
        dpr: 2,
        paperColor: "#f8f4ec",
      },
      canvas,
    );

    const expectedSize = pixelSize(384, 832, 2);
    expect(result).toBe(canvas);
    expect(canvas.width).toBe(expectedSize.width);
    expect(canvas.height).toBe(expectedSize.height);
    expect(mock.transforms[0]).toEqual({
      sx: expectedSize.width / 384,
      sy: expectedSize.height / 832,
    });
    expect(mock.fillRects[0]).toEqual({
      x: 0,
      y: 0,
      w: 384,
      h: 832,
      fillStyle: "#f8f4ec",
      globalAlpha: 1,
    });
    expect(mock.clipRects[0]).toEqual({ x: 0, y: 34, w: 384, h: 798 });
    expect(mock.fillTexts).toHaveLength(1);
    expect(mock.fillTexts[0]).toMatchObject({
      text: "Hello Safe Area",
      x: 20,
      y: 34 + 10 + 16,
      textBaseline: "alphabetic",
    });
  });

  it("keeps 2-column spread lines separated even when Col 0 and Col 1 share identical top", () => {
    const fullText = "Left column text Right column text";
    const splitAt = "Left column text ".length; // 17
    const col0Rect: RectSpec = { left: 20, top: 40, width: 150, height: 20 };
    const col1Rect: RectSpec = { left: 210, top: 40, width: 150, height: 20 };

    const doc = setupDocument(`<html><body><div id="viewer"><p>${fullText}</p></div></body></html>`, {
      rangeRects: (_node, start, end) => {
        const rects: RectSpec[] = [];
        if (start < splitAt && end > 0) {
          const sliceEnd = Math.min(end, splitAt);
          const frac = (sliceEnd - start) / splitAt;
          rects.push({ ...col0Rect, width: Math.max(1, col0Rect.width * frac) });
        }
        if (end > splitAt) {
          const sliceStart = Math.max(start, splitAt);
          const frac = (end - sliceStart) / (fullText.length - splitAt);
          rects.push({ ...col1Rect, width: Math.max(1, col1Rect.width * frac) });
        }
        return rects;
      },
    });
    const viewer = doc.getElementById("viewer") as HTMLElement;
    Object.defineProperty(viewer, "scrollLeft", { value: 0, writable: false });

    const mock = createMock2dContext({ ascent: 16 });
    rasterizePageToCanvas(
      {
        viewer,
        progression: "ltr",
        targetOffset: 0,
        surfaceWidth: 400,
        surfaceHeight: 600,
        contentOffsetX: 0,
        contentOffsetY: 0,
        contentWidth: 400,
        contentHeight: 600,
        dpr: 1,
        paperColor: "#fff",
      },
      makeMockCanvas(doc, mock.ctx),
    );

    expect(mock.fillTexts.map((t) => ({ text: t.text, x: t.x, y: t.y }))).toEqual([
      { text: "Left column text", x: 20, y: 56 },
      { text: "Right column text", x: 210, y: 56 },
    ]);

    // Also verify RTL 2-column order (Col 0 at left=210, Col 1 at left=20, same top=40).
    const rtlDoc = setupDocument(`<html><body><div id="viewer"><p>${fullText}</p></div></body></html>`, {
      rangeRects: (_node, start, end) => {
        const rects: RectSpec[] = [];
        if (start < splitAt && end > 0) rects.push(col1Rect);
        if (end > splitAt) rects.push(col0Rect);
        return rects;
      },
    });
    const rtlViewer = rtlDoc.getElementById("viewer") as HTMLElement;
    Object.defineProperty(rtlViewer, "scrollLeft", { value: 0, writable: false });
    const rtlMock = createMock2dContext({ ascent: 16 });
    rasterizePageToCanvas(
      {
        viewer: rtlViewer,
        progression: "rtl",
        targetOffset: 0,
        surfaceWidth: 400,
        surfaceHeight: 600,
        contentOffsetX: 0,
        contentOffsetY: 0,
        contentWidth: 400,
        contentHeight: 600,
        dpr: 1,
        paperColor: "#fff",
      },
      makeMockCanvas(rtlDoc, rtlMock.ctx),
    );
    expect(rtlMock.fillTexts.map((t) => ({ text: t.text, x: t.x }))).toEqual([
      { text: "Left column text", x: 210 },
      { text: "Right column text", x: 20 },
    ]);
  });

  it("renders vertical-rl graphemes with CJK bracket/ASCII rotation and corner punctuation nudge", () => {
    const sample = "「漢A。」";
    const doc = setupDocument(`<html><body><div id="viewer"><p id="v">${sample}</p></div></body></html>`, {
      rangeRects: (_node, start, end) => {
        if (end - start === 1) {
          return [{ left: 300, top: 20 + start * 20, width: 20, height: 20 }];
        }
        return [{ left: 300, top: 20, width: 20, height: sample.length * 20 }];
      },
      defaultStyle: { writingMode: "vertical-rl", textOrientation: "mixed" },
    });
    const viewer = doc.getElementById("viewer") as HTMLElement;
    Object.defineProperty(viewer, "scrollLeft", { value: 0, writable: false });

    const mock = createMock2dContext();
    rasterizePageToCanvas(
      {
        viewer,
        progression: "rtl",
        targetOffset: 0,
        surfaceWidth: 384,
        surfaceHeight: 600,
        contentOffsetX: 0,
        contentOffsetY: 0,
        contentWidth: 384,
        contentHeight: 600,
        dpr: 1,
        paperColor: "#fff",
      },
      makeMockCanvas(doc, mock.ctx),
    );

    expect(mock.fillTexts.map((t) => t.text)).toEqual(["「", "漢", "A", "。", "」"]);
    // Brackets and ASCII rotate +90deg CW around grapheme center.
    expect(mock.fillTexts[0].rotated).toBe(true);
    expect(mock.fillTexts[0].translate).toEqual([310, 30]);
    expect(mock.fillTexts[1].rotated).toBe(false);
    expect(mock.fillTexts[1].x).toBe(310);
    expect(mock.fillTexts[1].y).toBe(50);
    expect(mock.fillTexts[2].rotated).toBe(true);
    // Fallback corner punctuation `。` (when font lacks U+FE12) nudges by (+0.42*fontSize, -0.42*fontSize) in vertical-rl.
    expect(mock.fillTexts[3].rotated).toBe(false);
    expect(mock.fillTexts[3].x).toBeCloseTo(310 + 0.42 * 16);
    expect(mock.fillTexts[3].y).toBeCloseTo(90 - 0.42 * 16);
    expect(mock.fillTexts[4].rotated).toBe(true);
  });

  it("returns a paper-filled canvas for blank pages and null when 2D context is unavailable (LinkeDOM)", () => {
    const doc = setupDocument('<html><body><div id="viewer"></div></body></html>', {
      rangeRects: () => [],
    });
    const viewer = doc.getElementById("viewer") as HTMLElement;
    Object.defineProperty(viewer, "scrollLeft", { value: 0, writable: false });

    const mock = createMock2dContext();
    const blankCanvas = makeMockCanvas(doc, mock.ctx);
    const out = rasterizePageToCanvas(
      {
        viewer,
        progression: "ltr",
        targetOffset: 0,
        surfaceWidth: 384,
        surfaceHeight: 800,
        contentOffsetX: 0,
        contentOffsetY: 0,
        contentWidth: 384,
        contentHeight: 800,
        dpr: 2,
        paperColor: "#141414",
      },
      blankCanvas,
    );
    expect(out).toBe(blankCanvas);
    expect(mock.fillRects).toEqual([
      { x: 0, y: 0, w: 384, h: 800, fillStyle: "#141414", globalAlpha: 1 },
    ]);
    expect(mock.fillTexts).toHaveLength(0);

    // LinkeDOM canvas has no 2D context -> must return null cleanly (both explicit and default canvas).
    const headlessCanvas = makeMockCanvas(doc, null);
    expect(
      rasterizePageToCanvas(
        {
          viewer,
          progression: "ltr",
          targetOffset: 0,
          surfaceWidth: 384,
          surfaceHeight: 800,
          contentOffsetX: 0,
          contentOffsetY: 0,
          contentWidth: 384,
          contentHeight: 800,
          dpr: 2,
          paperColor: "#141414",
        },
        headlessCanvas,
      ),
    ).toBeNull();
    expect(
      rasterizePageToCanvas({
        viewer,
        progression: "ltr",
        targetOffset: 0,
        surfaceWidth: 384,
        surfaceHeight: 800,
        contentOffsetX: 0,
        contentOffsetY: 0,
        contentWidth: 384,
        contentHeight: 800,
        dpr: 2,
        paperColor: "#141414",
      }),
    ).toBeNull();
  });

  it("skips temporary reader overlays and mirrors .reader-visual-dim-overlay", () => {
    const outer = parseHTML(
      '<html><body><div class="reader"><div class="reader-turn-surface"><iframe></iframe></div><div class="reader-visual-overlay-host"><div class="reader-visual-dim-overlay" style="display:block;background-color:#000;opacity:0.25"></div></div></div></body></html>',
    );
    const iframe = outer.document.querySelector("iframe") as HTMLIFrameElement;

    const innerDoc = setupDocument(
      '<html><body><div id="viewer"><p id="real">Visible</p><div data-reader-flip-layer="1">FlipSkip</div><div aria-hidden="true" inert>InertSkip</div></div></body></html>',
      {
        rangeRects: (node) => {
          const text = (node as Text).data;
          return text === "Visible" ? [{ left: 10, top: 20, width: 60, height: 20 }] : [{ left: 10, top: 50, width: 60, height: 20 }];
        },
      },
    );
    const viewer = innerDoc.getElementById("viewer") as HTMLElement;
    Object.defineProperty(viewer, "scrollLeft", { value: 0, writable: false });

    const mock = createMock2dContext({ ascent: 16 });
    rasterizePageToCanvas(
      {
        viewer,
        iframe,
        progression: "ltr",
        targetOffset: 0,
        surfaceWidth: 384,
        surfaceHeight: 832,
        contentOffsetX: 0,
        contentOffsetY: 34,
        contentWidth: 384,
        contentHeight: 798,
        dpr: 1,
        paperColor: "#ffffff",
      },
      makeMockCanvas(outer.document, mock.ctx),
    );

    expect(mock.fillTexts.map((t) => t.text)).toEqual(["Visible"]);
    // Last fillRect is the dim overlay covering the iframe content rect.
    expect(mock.fillRects.at(-1)).toEqual({
      x: 0,
      y: 34,
      w: 384,
      h: 798,
      fillStyle: "#000",
      globalAlpha: 0.25,
    });
  });

  it("renders text on viewer.ownerDocument's canvas (preserving iframe @font-face) and blits lane-accurately into an outer-document targetCanvas", () => {
    const outer = parseHTML("<html><body><iframe></iframe></body></html>");
    const iframe = outer.document.querySelector("iframe") as HTMLIFrameElement;

    const innerDoc = setupDocument(
      '<html><body><div id="viewer"><p>EmbeddedFontLine</p></div></body></html>',
      {
        rangeRects: () => [{ left: 20, top: 30, width: 140, height: 18 }],
        defaultStyle: {
          fontFamily: "main, sym",
          fontSize: "14px",
          letterSpacing: "1.2px",
        },
      },
    );
    const viewer = innerDoc.getElementById("viewer") as HTMLElement;
    Object.defineProperty(viewer, "scrollLeft", { value: 0, writable: false });

    // Give innerDoc a working 2D context so rasterizePageToCanvas renders on innerDoc's canvas.
    const innerMock = createMock2dContext({ ascent: 12 });
    const innerLetterSpacings: string[] = [];
    const origFillText = innerMock.ctx.fillText;
    innerMock.ctx.fillText = vi.fn((text: string, x: number, y: number) => {
      innerLetterSpacings.push(innerMock.ctx.letterSpacing);
      origFillText(text, x, y);
    });
    const origInnerCreate = innerDoc.createElement.bind(innerDoc);
    let innerCanvasCreated: HTMLCanvasElement | null = null;
    innerDoc.createElement = ((tag: string) => {
      const el = origInnerCreate(tag);
      if (tag.toLowerCase() === "canvas") {
        innerCanvasCreated = el as HTMLCanvasElement;
        Object.defineProperty(el, "getContext", {
          configurable: true,
          value: vi.fn((type: string) => (type === "2d" ? innerMock.ctx : null)),
        });
      }
      return el;
    }) as typeof innerDoc.createElement;

    const outerMock = createMock2dContext({ ascent: 15 });
    const outerTarget = makeMockCanvas(outer.document, outerMock.ctx);

    const out = rasterizePageToCanvas(
      {
        viewer,
        iframe,
        progression: "ltr",
        targetOffset: 0,
        lane: 1,
        surfaceWidth: 800,
        surfaceHeight: 600,
        contentOffsetX: 0,
        contentOffsetY: 0,
        contentWidth: 800,
        contentHeight: 600,
        dpr: 1,
        paperColor: "#fdfbf7",
      },
      outerTarget,
    );

    expect(out).toBe(outerTarget);
    // Text rendering must happen on innerDoc's canvas (resolving iframe @font-face), NEVER outerTarget!
    expect(innerCanvasCreated).not.toBeNull();
    expect(innerMock.fillTexts).toHaveLength(1);
    expect(innerMock.fillTexts[0]).toMatchObject({
      text: "EmbeddedFontLine",
      font: "14px main, sym",
    });
    expect(innerLetterSpacings).toEqual(["1.20px"]);
    expect(innerMock.ctx.letterSpacing).toBe("0px");
    expect(outerMock.fillTexts).toHaveLength(0);
    // Outer target receives strictly the lane-1 right half (sx=400, sw=400) blitted from innerCanvas.
    expect(outerMock.drawImages).toHaveLength(1);
    expect(outerMock.drawImages[0]).toMatchObject({
      source: innerCanvasCreated,
      args: [400, 0, 400, 600, 400, 0, 400, 600],
    });

    // When targetCanvas is omitted, the returned canvas MUST still be owned by iframe.ownerDocument
    // (persistent outer shell, never the transient chapter iframe) while drawing via innerDoc's canvas!
    const origOuterCreate = outer.document.createElement.bind(outer.document);
    const outerAllocMock = createMock2dContext({ ascent: 15 });
    outer.document.createElement = ((tag: string) => {
      const el = origOuterCreate(tag);
      if (tag.toLowerCase() === "canvas") {
        Object.defineProperty(el, "getContext", {
          configurable: true,
          value: vi.fn((type: string) => (type === "2d" ? outerAllocMock.ctx : null)),
        });
      }
      return el;
    }) as typeof outer.document.createElement;
    const allocated = rasterizePageToCanvas({
      viewer,
      iframe,
      progression: "ltr",
      targetOffset: 0,
      surfaceWidth: 800,
      surfaceHeight: 600,
      contentOffsetX: 0,
      contentOffsetY: 0,
      contentWidth: 800,
      contentHeight: 600,
      dpr: 1,
      paperColor: "#fdfbf7",
    });
    expect(allocated?.ownerDocument).toBe(outer.document);
    expect(outerAllocMock.fillTexts).toHaveLength(0);
    expect(outerAllocMock.drawImages).toHaveLength(1);
    expect(outerAllocMock.drawImages[0].source).toBe(innerCanvasCreated);
  });

  it("caps per-document scratch canvases at 2 (LRU eviction zeroes oldest) and prunes detached iframes", () => {
    releaseDocumentScratchCanvases();
    try {
      const outer = parseHTML("<html><body><iframe></iframe></body></html>");
      const iframe = outer.document.querySelector("iframe") as HTMLIFrameElement;
      const outerTarget = makeMockCanvas(outer.document, createMock2dContext().ctx);

      const makeChapterDoc = (label: string) => {
        const doc = setupDocument(`<html><body><div id="viewer"><p>${label}</p></div></body></html>`, {
          rangeRects: () => [{ left: 10, top: 20, width: 60, height: 18 }],
        });
        const viewer = doc.getElementById("viewer") as HTMLElement;
        Object.defineProperty(viewer, "scrollLeft", { value: 0, writable: false });

        const created: HTMLCanvasElement[] = [];
        const origCreate = doc.createElement.bind(doc);
        doc.createElement = ((tag: string) => {
          const el = origCreate(tag);
          if (tag.toLowerCase() === "canvas") {
            const c = el as HTMLCanvasElement;
            const ctx = createMock2dContext().ctx;
            Object.defineProperty(c, "getContext", {
              configurable: true,
              value: vi.fn((type: string) => (type === "2d" ? ctx : null)),
            });
            created.push(c);
          }
          return el;
        }) as typeof doc.createElement;

        return { doc, viewer, created };
      };

      const rasterize = (viewer: HTMLElement) =>
        rasterizePageToCanvas(
          {
            viewer,
            iframe,
            progression: "ltr",
            targetOffset: 0,
            surfaceWidth: 400,
            surfaceHeight: 600,
            contentOffsetX: 0,
            contentOffsetY: 0,
            contentWidth: 400,
            contentHeight: 600,
            dpr: 1,
            paperColor: "#fff",
          },
          outerTarget,
        );

      const ch1 = makeChapterDoc("ch1");
      const ch2 = makeChapterDoc("ch2");
      const ch3 = makeChapterDoc("ch3");
      const ch4 = makeChapterDoc("ch4");

      // Fill both LRU slots: [ch1, ch2].
      rasterize(ch1.viewer);
      rasterize(ch2.viewer);
      expect(ch1.created).toHaveLength(1);
      expect(ch2.created).toHaveLength(1);
      expect(ch1.created[0]).toMatchObject({ width: 400, height: 600 });
      expect(ch2.created[0]).toMatchObject({ width: 400, height: 600 });

      // Re-rasterizing ch1 hits cache (no new canvas) and refreshes LRU order to [ch2, ch1].
      rasterize(ch1.viewer);
      expect(ch1.created).toHaveLength(1);

      // Rasterizing ch3 evicts oldest (ch2) and immediately zeroes ch2's backing store.
      rasterize(ch3.viewer);
      expect(ch3.created).toHaveLength(1);
      expect(ch2.created[0]).toMatchObject({ width: 0, height: 0 });
      expect(ch1.created[0]).toMatchObject({ width: 400, height: 600 });
      expect(ch3.created[0]).toMatchObject({ width: 400, height: 600 });

      // Unloading ch1's iframe (defaultView -> null) causes ch1 to be pruned on next acquire
      // WITHOUT evicting live ch3.
      Object.defineProperty(ch1.doc, "defaultView", { configurable: true, value: null });
      rasterize(ch4.viewer);
      expect(ch1.created[0]).toMatchObject({ width: 0, height: 0 });
      expect(ch3.created[0]).toMatchObject({ width: 400, height: 600 });
      expect(ch4.created[0]).toMatchObject({ width: 400, height: 600 });

      // Explicit release clears all remaining cached canvases.
      releaseDocumentScratchCanvases();
      expect(ch3.created[0]).toMatchObject({ width: 0, height: 0 });
      expect(ch4.created[0]).toMatchObject({ width: 0, height: 0 });
    } finally {
      releaseDocumentScratchCanvases();
    }
  });

  it("paints 2D rotated element boxes via ctx.translate + ctx.transform around center and skips matrix3d AABB", () => {
    const doc = setupDocument(
      '<html><body><div id="viewer"><div id="rot"></div><div id="m3d"></div><div id="tr"></div><div id="plain"></div></div></body></html>',
      {
        rangeRects: () => [],
      },
    );
    const viewer = doc.getElementById("viewer") as HTMLElement;
    const rot = doc.getElementById("rot") as HTMLElement;
    const m3d = doc.getElementById("m3d") as HTMLElement;
    const tr = doc.getElementById("tr") as HTMLElement;
    const plain = doc.getElementById("plain") as HTMLElement;
    Object.defineProperty(viewer, "scrollLeft", { value: 0, writable: false });

    // Thin decorative bar (200x12) rotated -8deg produces an inflated 200x40 AABB.
    Object.defineProperty(rot, "offsetWidth", { configurable: true, value: 200 });
    Object.defineProperty(rot, "offsetHeight", { configurable: true, value: 12 });
    rot.getBoundingClientRect = () => makeDomRect({ left: 40, top: 80, width: 200, height: 40 });
    rot.getClientRects = () => [rot.getBoundingClientRect()] as unknown as DOMRectList;

    m3d.getBoundingClientRect = () => makeDomRect({ left: 10, top: 140, width: 180, height: 60 });
    m3d.getClientRects = () => [m3d.getBoundingClientRect()] as unknown as DOMRectList;

    tr.getBoundingClientRect = () => makeDomRect({ left: 22, top: 220, width: 90, height: 14 });
    tr.getClientRects = () => [tr.getBoundingClientRect()] as unknown as DOMRectList;

    plain.getBoundingClientRect = () => makeDomRect({ left: 30, top: 260, width: 100, height: 16 });
    plain.getClientRects = () => [plain.getBoundingClientRect()] as unknown as DOMRectList;

    const styles = new Map<Element, StyleOverrides>([
      [
        rot,
        {
          backgroundColor: "#333333",
          borderTopStyle: "solid",
          borderTopWidth: "2px",
          borderTopColor: "#111111",
          transform: "matrix(0.990268, -0.139173, 0.139173, 0.990268, 0, 0)",
        },
      ],
      [
        m3d,
        {
          backgroundColor: "#ff0000",
          transform: "matrix3d(1, 0, 0, 0, 0, 1, 0, 0, 0, 0, 1, 0, 0, 0, 0, 1)",
        },
      ],
      [
        tr,
        {
          backgroundColor: "#00aa00",
          transform: "matrix(1, 0, 0, 1, 12, 24)",
        },
      ],
      [
        plain,
        {
          backgroundColor: "#0000ff",
          transform: "none",
        },
      ],
    ]);

    const origGetComputedStyle = doc.defaultView!.getComputedStyle;
    Object.defineProperty(doc, "defaultView", {
      configurable: true,
      value: {
        getComputedStyle: (el: Element) => ({
          ...origGetComputedStyle(el),
          ...(styles.get(el) ?? {}),
        }),
      },
    });

    const mock = createMock2dContext();
    rasterizePageToCanvas(
      {
        viewer,
        progression: "ltr",
        targetOffset: 0,
        surfaceWidth: 400,
        surfaceHeight: 600,
        contentOffsetX: 10,
        contentOffsetY: 20,
        contentWidth: 380,
        contentHeight: 560,
        dpr: 1,
        paperColor: "#ffffff",
      },
      makeMockCanvas(doc, mock.ctx),
    );

    // Rotated element uses translate(cx, cy) + transform(a, b, c, d, 0, 0) and draws centered (-ow/2, -oh/2, ow, oh).
    expect(mock.matrixTransforms).toEqual([
      {
        translate: [150, 120],
        matrix: [0.990268, -0.139173, 0.139173, 0.990268, 0, 0],
      },
    ]);
    const rotBg = mock.fillRectTransforms.find((r) => r.fillStyle === "#333333");
    expect(rotBg).toEqual({
      x: -100,
      y: -6,
      w: 200,
      h: 12,
      fillStyle: "#333333",
      translate: [150, 120],
      matrix: [0.990268, -0.139173, 0.139173, 0.990268, 0, 0],
    });
    const rotBorder = mock.fillRectTransforms.find((r) => r.fillStyle === "#111111");
    expect(rotBorder).toEqual({
      x: -100,
      y: -6,
      w: 200,
      h: 2,
      fillStyle: "#111111",
      translate: [150, 120],
      matrix: [0.990268, -0.139173, 0.139173, 0.990268, 0, 0],
    });

    // matrix3d(...) skips painting the distorted AABB completely.
    expect(mock.fillRectTransforms.find((r) => r.fillStyle === "#ff0000")).toBeUndefined();

    // Pure translation and untransformed elements paint directly with clean restored state.
    expect(mock.fillRectTransforms.find((r) => r.fillStyle === "#00aa00")).toEqual({
      x: 32,
      y: 240,
      w: 90,
      h: 14,
      fillStyle: "#00aa00",
      translate: null,
      matrix: null,
    });
    expect(mock.fillRectTransforms.find((r) => r.fillStyle === "#0000ff")).toEqual({
      x: 40,
      y: 280,
      w: 100,
      h: 16,
      fillStyle: "#0000ff",
      translate: null,
      matrix: null,
    });

    // Headless fallback when ctx.transform is undefined: must not throw and must skip inflated AABB.
    const noTransformMock = createMock2dContext({ omitTransform: true });
    expect(() =>
      rasterizePageToCanvas(
        {
          viewer,
          progression: "ltr",
          targetOffset: 0,
          surfaceWidth: 400,
          surfaceHeight: 600,
          contentOffsetX: 10,
          contentOffsetY: 20,
          contentWidth: 380,
          contentHeight: 560,
          dpr: 1,
          paperColor: "#ffffff",
        },
        makeMockCanvas(doc, noTransformMock.ctx),
      ),
    ).not.toThrow();
    expect(noTransformMock.fillRects.find((r) => r.fillStyle === "#333333")).toBeUndefined();
    expect(noTransformMock.fillRects.find((r) => r.fillStyle === "#0000ff")).toBeDefined();
  });

  it("culls off-screen paragraphs and off-screen containers BEFORE getComputedStyle on a 200-paragraph chapter", () => {
    const PAGE_W = 384;
    const PAGE_H = 800;
    const PARAS_PER_PAGE = 10;
    const TOTAL_PARAS = 200; // 20 pages

    const paraHtml: string[] = [];
    for (let i = 0; i < TOTAL_PARAS; i++) {
      paraHtml.push(`<p id="p-${i}"><span id="s-${i}">Para ${i}</span></p>`);
    }
    const offscreenGroupHtml =
      '<div id="offscreen-group"><p id="og-p"><span>OffscreenGroupText</span></p></div>';
    const marginHtml =
      '<p id="near-margin">NearMargin</p><p id="past-margin">PastMargin</p>';

    const doc = setupDocument(
      `<html><body><div id="viewer"><section id="chapter">${paraHtml.join("")}${offscreenGroupHtml}${marginHtml}</section></div></body></html>`,
      {
        rangeRects: (node) => {
          const text = (node as Text).data;
          const m = /^Para (\d+)$/.exec(text);
          if (m) {
            const idx = Number(m[1]);
            const page = Math.floor(idx / PARAS_PER_PAGE);
            const row = idx % PARAS_PER_PAGE;
            return [{ left: page * PAGE_W + 24, top: 20 + row * 70, width: 336, height: 50 }];
          }
          if (text === "OffscreenGroupText") {
            return [{ left: 15 * PAGE_W + 24, top: 40, width: 200, height: 24 }];
          }
          if (text === "NearMargin") {
            return [{ left: 5 * PAGE_W + PAGE_W + 40, top: 40, width: 100, height: 24 }];
          }
          if (text === "PastMargin") {
            return [{ left: 5 * PAGE_W + PAGE_W + 80, top: 40, width: 100, height: 24 }];
          }
          return [];
        },
      },
    );

    const viewer = doc.getElementById("viewer") as HTMLElement;
    Object.defineProperty(viewer, "scrollLeft", { value: 0, writable: false });

    const chapter = doc.getElementById("chapter") as HTMLElement;
    chapter.getBoundingClientRect = () =>
      makeDomRect({ left: 0, top: 0, width: 20 * PAGE_W, height: PAGE_H });

    for (let i = 0; i < TOTAL_PARAS; i++) {
      const p = doc.getElementById(`p-${i}`) as HTMLElement;
      const page = Math.floor(i / PARAS_PER_PAGE);
      const row = i % PARAS_PER_PAGE;
      p.getBoundingClientRect = () =>
        makeDomRect({ left: page * PAGE_W + 24, top: 20 + row * 70, width: 336, height: 50 });
    }

    const offscreenGroup = doc.getElementById("offscreen-group") as HTMLElement;
    offscreenGroup.getBoundingClientRect = () =>
      makeDomRect({ left: 15 * PAGE_W + 24, top: 40, width: 336, height: 200 });

    const nearMargin = doc.getElementById("near-margin") as HTMLElement;
    nearMargin.getBoundingClientRect = () =>
      makeDomRect({ left: 5 * PAGE_W + PAGE_W + 40, top: 40, width: 100, height: 24 });

    const pastMargin = doc.getElementById("past-margin") as HTMLElement;
    pastMargin.getBoundingClientRect = () =>
      makeDomRect({ left: 5 * PAGE_W + PAGE_W + 80, top: 40, width: 100, height: 24 });

    const origGetComputedStyle = doc.defaultView!.getComputedStyle;
    const styledElements: Element[] = [];
    const getComputedStyleSpy = vi.fn((el: Element) => {
      styledElements.push(el);
      return origGetComputedStyle(el);
    });
    Object.defineProperty(doc, "defaultView", {
      configurable: true,
      value: { getComputedStyle: getComputedStyleSpy },
    });

    const mock = createMock2dContext({ ascent: 16 });
    rasterizePageToCanvas(
      {
        viewer,
        progression: "ltr",
        targetOffset: 5 * PAGE_W,
        surfaceWidth: PAGE_W,
        surfaceHeight: PAGE_H,
        contentOffsetX: 0,
        contentOffsetY: 0,
        contentWidth: PAGE_W,
        contentHeight: PAGE_H,
        dpr: 1,
        paperColor: "#ffffff",
      },
      makeMockCanvas(doc, mock.ctx),
    );

    // Exactly the 10 paragraphs on page 5 render (indices 50..59) at local page coordinates.
    expect(mock.fillTexts.map((t) => ({ text: t.text, x: t.x, y: t.y }))).toEqual(
      Array.from({ length: PARAS_PER_PAGE }, (_, row) => ({
        text: `Para ${50 + row}`,
        x: 24,
        y: 20 + row * 70 + 16,
      })),
    );

    // Spanning chapter container and near-margin (+40px <= 64px) paragraph are NOT pre-culled.
    expect(styledElements).toContain(chapter);
    expect(styledElements).toContain(nearMargin);

    // Off-screen paragraphs, off-screen container subtree, and past-margin (+80px > 64px) paragraph
    // are culled BEFORE getComputedStyle is ever called.
    expect(styledElements).not.toContain(pastMargin);
    expect(styledElements).not.toContain(offscreenGroup);
    expect(styledElements).not.toContain(doc.getElementById("og-p"));
    expect(styledElements).not.toContain(doc.getElementById("p-0"));
    expect(styledElements).not.toContain(doc.getElementById("s-0"));
    expect(styledElements).not.toContain(doc.getElementById("p-199"));
    expect(styledElements).not.toContain(doc.getElementById("s-199"));

    // Dramatically fewer getComputedStyle calls than walking all 405+ chapter nodes
    // (only viewer + chapter + page 4/5/6 within ±64px margin + near-margin = 63).
    expect(getComputedStyleSpy.mock.calls.length).toBeLessThan(80);
  });

  it("never culls spanning containers, structural roots, 0x0 unmeasured boxes, inline positioned/transformed elements, or rotated boxes", () => {
    const doc = setupDocument(
      '<html><body><div id="viewer">' +
        '<main id="main-root"><p id="in-main">InMain</p></main>' +
        '<div id="spanning"><p id="in-span">InSpanning</p></div>' +
        '<div id="zero-wrap"><p id="in-zero">InZeroWrap</p></div>' +
        '<p id="unmeasured">UnmeasuredPara</p>' +
        '<div id="abs-wrap" style="position: absolute"><p id="in-abs">InAbsWrap</p></div>' +
        '<div id="xform-wrap" style="transform: rotate(-8deg)"><p id="in-xform">InXformWrap</p></div>' +
        '<div id="css-rot"></div>' +
        "</div></body></html>",
      {
        rangeRects: (node) => {
          const text = (node as Text).data;
          const map: Record<string, RectSpec> = {
            InMain: { left: 20, top: 20, width: 80, height: 20 },
            InSpanning: { left: 20, top: 50, width: 100, height: 20 },
            InZeroWrap: { left: 20, top: 80, width: 100, height: 20 },
            UnmeasuredPara: { left: 20, top: 110, width: 120, height: 20 },
            InAbsWrap: { left: 20, top: 140, width: 100, height: 20 },
            InXformWrap: { left: 20, top: 170, width: 100, height: 20 },
          };
          return map[text] ? [map[text]] : [];
        },
      },
    );

    const viewer = doc.getElementById("viewer") as HTMLElement;
    Object.defineProperty(viewer, "scrollLeft", { value: 0, writable: false });

    // Structural <main> with an off-screen box must still be walked.
    (doc.getElementById("main-root") as HTMLElement).getBoundingClientRect = () =>
      makeDomRect({ left: 2000, top: 0, width: 300, height: 100 });

    // Multi-column container spanning pages [-384, +768] overlaps [0, 384] -> must be walked.
    (doc.getElementById("spanning") as HTMLElement).getBoundingClientRect = () =>
      makeDomRect({ left: -384, top: 0, width: 1152, height: 600 });

    // 0x0 wrapper even at off-screen coordinates must NEVER be culled.
    (doc.getElementById("zero-wrap") as HTMLElement).getBoundingClientRect = () =>
      makeDomRect({ left: 5000, top: 5000, width: 0, height: 0 });

    // Unmeasured 0x0 paragraph (default stub behavior) must NEVER be culled.
    (doc.getElementById("unmeasured") as HTMLElement).getBoundingClientRect = () =>
      makeDomRect({ left: 0, top: 0, width: 0, height: 0 });

    // Inline position: absolute wrapper even with off-screen rect must NOT be pre-culled.
    (doc.getElementById("abs-wrap") as HTMLElement).getBoundingClientRect = () =>
      makeDomRect({ left: 2000, top: 20, width: 100, height: 40 });

    // Inline transform wrapper even with off-screen rect must NOT be pre-culled.
    (doc.getElementById("xform-wrap") as HTMLElement).getBoundingClientRect = () =>
      makeDomRect({ left: 2000, top: 20, width: 100, height: 40 });

    // CSS-rotated box visible on page still paints via ctx.transform.
    const cssRot = doc.getElementById("css-rot") as HTMLElement;
    Object.defineProperty(cssRot, "offsetWidth", { configurable: true, value: 120 });
    Object.defineProperty(cssRot, "offsetHeight", { configurable: true, value: 12 });
    cssRot.getBoundingClientRect = () => makeDomRect({ left: 40, top: 220, width: 120, height: 30 });

    const origGetComputedStyle = doc.defaultView!.getComputedStyle;
    Object.defineProperty(doc, "defaultView", {
      configurable: true,
      value: {
        getComputedStyle: (el: Element) => ({
          ...origGetComputedStyle(el),
          ...(el === cssRot
            ? {
                backgroundColor: "#445566",
                transform: "matrix(0.990268, -0.139173, 0.139173, 0.990268, 0, 0)",
              }
            : {}),
        }),
      },
    });

    const mock = createMock2dContext({ ascent: 16 });
    rasterizePageToCanvas(
      {
        viewer,
        progression: "ltr",
        targetOffset: 0,
        surfaceWidth: 384,
        surfaceHeight: 600,
        contentOffsetX: 0,
        contentOffsetY: 0,
        contentWidth: 384,
        contentHeight: 600,
        dpr: 1,
        paperColor: "#ffffff",
      },
      makeMockCanvas(doc, mock.ctx),
    );

    expect(mock.fillTexts.map((t) => t.text)).toEqual([
      "InMain",
      "InSpanning",
      "InZeroWrap",
      "UnmeasuredPara",
      "InAbsWrap",
      "InXformWrap",
    ]);
    expect(mock.matrixTransforms).toHaveLength(1);
    expect(mock.fillRectTransforms.find((r) => r.fillStyle === "#445566")).toBeDefined();
  });

  it("calibrates CJK/Latin baselines against Blink strut metrics, caches per font, and tightens negative horizontal deficits", () => {
    const doc = setupDocument(
      '<html><body><div id="viewer"><p id="p1">第一行中文测试</p><p id="p2">第二行中文测试</p><p id="p3">LatinLine</p></div></body></html>',
      {
        defaultStyle: { fontSize: "14px", fontFamily: "Segoe UI, Noto Sans CJK SC, sans-serif", textAlign: "justify-all" },
        rangeRects: (node) => {
          const text = node.nodeType === 3 ? (node as Text).data : "";
          if (text === "中") return [{ left: -99999, top: 10, width: 14, height: 20.71 }];
          if (text === "Hg") return [{ left: -99999, top: 10, width: 16, height: 20 }];
          if (text === "第一行中文测试") return [{ left: 20, top: 50, width: 100, height: 20.71 }];
          if (text === "第二行中文测试") return [{ left: 20, top: 80, width: 100, height: 20.71 }];
          if (text === "LatinLine") return [{ left: 20, top: 110, width: 66, height: 20 }];
          return [];
        },
      },
    );

    // Instrument createElement to return Blink strut rects for the baseline probe.
    let probeCreates = 0;
    const origCreate = doc.createElement.bind(doc);
    doc.createElement = ((tag: string) => {
      const el = origCreate(tag);
      if (tag.toLowerCase() === "span") {
        (el as unknown as { getBoundingClientRect: () => DOMRect }).getBoundingClientRect = () => {
          const parentText = el.parentElement?.textContent ?? "";
          if (parentText.includes("中")) {
            return makeDomRect({ left: -99999, top: 10 + 16.47, width: 0, height: 0 });
          }
          return makeDomRect({ left: -99999, top: 10 + 15.0, width: 0, height: 0 });
        };
        const origSetAttr = el.setAttribute.bind(el);
        el.setAttribute = (k: string, v: string) => {
          if (k === "data-reader-flip-layer") probeCreates++;
          origSetAttr(k, v);
        };
      }
      return el;
    }) as typeof doc.createElement;

    const viewer = doc.getElementById("viewer")!;
    Object.defineProperty(viewer, "scrollLeft", { configurable: true, value: 0 });
    // charWidth = 15 -> 7 CJK chars measure 105px vs Blink rect.width = 100px (deficit = -5px)!
    const recordedSpacing: Array<{ text: string; letterSpacing: string }> = [];
    const mock = createMock2dContext({ ascent: 15, charWidth: 15 });
    const origFillText = mock.ctx.fillText;
    mock.ctx.fillText = vi.fn((text: string, x: number, y: number) => {
      recordedSpacing.push({ text, letterSpacing: mock.ctx.letterSpacing });
      origFillText(text, x, y);
    });

    rasterizePageToCanvas(
      {
        viewer,
        progression: "ltr",
        targetOffset: 0,
        surfaceWidth: 400,
        surfaceHeight: 300,
        contentOffsetX: 0,
        contentOffsetY: 0,
        contentWidth: 400,
        contentHeight: 300,
        dpr: 1,
        paperColor: "#ffffff",
      },
      makeMockCanvas(doc, mock.ctx),
    );

    // 1. CJK lines use calibrated Blink ascent (16.47) instead of Latin fontBoundingBoxAscent (15).
    expect(mock.fillTexts[0].y).toBeCloseTo(50 + 16.47, 2);
    expect(mock.fillTexts[1].y).toBeCloseTo(80 + 16.47, 2);
    // 2. Latin line uses Latin calibrated ascent (15.0).
    expect(mock.fillTexts[2].y).toBeCloseTo(110 + 15.0, 2);
    // 3. Probe ran once for CJK and once for Latin (cached across second CJK line!) and cleaned up.
    expect(probeCreates).toBe(2);
    expect(doc.body.querySelector("[data-reader-flip-layer]")).toBeNull();
    // 4. Negative deficit (-5px across 6 gaps = -0.83px) tightened CJK lines and reset to 0px afterward.
    expect(recordedSpacing[0].letterSpacing).toBe("-0.83px");
    expect(recordedSpacing[1].letterSpacing).toBe("-0.83px");
    expect(mock.ctx.letterSpacing).toBe("0px");
  });

  it("substitutes U+2014 em-dashes with U+2500 box-drawing dashes only when Canvas 2D falls back to a narrower Latin em-dash than Blink", () => {
    const doc = setupDocument(
      '<html lang="zh-CN"><body><div id="viewer"><p id="p1">因此——就拜托你</p><p id="p2">——</p></div></body></html>',
      {
        defaultStyle: { fontSize: "14px", fontFamily: "Segoe UI, Noto Sans CJK SC, sans-serif", textAlign: "justify" },
        rangeRects: (node) => {
          const text = node.nodeType === 3 ? (node as Text).data : "";
          if (text === "中") return [{ left: -99999, top: 10, width: 13.3, height: 20.71 }];
          if (text === "因此——就拜托你") return [{ left: 20, top: 50, width: 106.4, height: 20.71 }];
          if (text === "\u2014\u2014") {
            return (node.parentElement as Element | null)?.id === "p2"
              ? [{ left: 20, top: 80, width: 26.6, height: 20.71 }]
              : [{ left: -99999, top: 10, width: 26.6, height: 20.71 }];
          }
          return [];
        },
      },
    );
    const origCreate = doc.createElement.bind(doc);
    doc.createElement = ((tag: string) => {
      const el = origCreate(tag);
      if (tag.toLowerCase() === "span") {
        (el as unknown as { getBoundingClientRect: () => DOMRect }).getBoundingClientRect = () =>
          makeDomRect({ left: -99999, top: 10 + 16.47, width: 0, height: 0 });
      }
      return el;
    }) as typeof doc.createElement;

    const viewer = doc.getElementById("viewer")!;
    Object.defineProperty(viewer, "scrollLeft", { configurable: true, value: 0 });
    const mock = createMock2dContext({ ascent: 15, charWidth: 13.3 });
    mock.ctx.measureText = vi.fn((t: string) => {
      let width = 0;
      for (const ch of t) {
        width += ch === "\u2014" ? 11.886 : 13.3;
      }
      return { width, fontBoundingBoxAscent: 15 };
    });

    rasterizePageToCanvas(
      {
        viewer,
        progression: "ltr",
        targetOffset: 0,
        surfaceWidth: 400,
        surfaceHeight: 300,
        contentOffsetX: 0,
        contentOffsetY: 0,
        contentWidth: 400,
        contentHeight: 300,
        dpr: 1,
        paperColor: "#ffffff",
      },
      makeMockCanvas(doc, mock.ctx),
    );

    expect(mock.fillTexts.map((t) => t.text)).toEqual(["因此\u2500\u2500就拜托你", "\u2500\u2500"]);
  });

  it("preserves small-caps and font-stretch in ctx.font and invalidates baseline cache when doc.fonts loadedCount changes", () => {
    const doc = setupDocument(
      '<html><body><div id="viewer"><p id="p1">CustomFontSample</p></div></body></html>',
      {
        defaultStyle: {
          fontStyle: "italic",
          fontVariantCaps: "small-caps",
          fontWeight: "600",
          fontStretch: "condensed",
          fontSize: "18px",
          fontFamily: '"BookSerif", serif',
        },
        rangeRects: (node) => {
          const text = node.nodeType === 3 ? (node as Text).data : "";
          if (text === "Hg") return [{ left: -99999, top: 10, width: 18, height: 22 }];
          if (text === "CustomFontSample") return [{ left: 20, top: 40, width: 150, height: 22 }];
          return [];
        },
      },
    );

    let currentAscent = 14.0;
    let probeCreates = 0;
    const origCreate = doc.createElement.bind(doc);
    doc.createElement = ((tag: string) => {
      const el = origCreate(tag);
      if (tag.toLowerCase() === "span") {
        (el as unknown as { getBoundingClientRect: () => DOMRect }).getBoundingClientRect = () =>
          makeDomRect({ left: -99999, top: 10 + currentAscent, width: 0, height: 0 });
        const origSetAttr = el.setAttribute.bind(el);
        el.setAttribute = (k: string, v: string) => {
          if (k === "data-reader-flip-layer") probeCreates++;
          origSetAttr(k, v);
        };
      }
      return el;
    }) as typeof doc.createElement;

    const face = { status: "unloaded" };
    Object.defineProperty(doc, "fonts", {
      configurable: true,
      value: {
        status: "loaded",
        size: 1,
        [Symbol.iterator]: () => [face][Symbol.iterator](),
      },
    });

    const viewer = doc.getElementById("viewer")!;
    Object.defineProperty(viewer, "scrollLeft", { configurable: true, value: 0 });

    const mock1 = createMock2dContext({ ascent: 14 });
    rasterizePageToCanvas(
      {
        viewer,
        progression: "ltr",
        targetOffset: 0,
        surfaceWidth: 400,
        surfaceHeight: 300,
        contentOffsetX: 0,
        contentOffsetY: 0,
        contentWidth: 400,
        contentHeight: 300,
        dpr: 1,
        paperColor: "#ffffff",
      },
      makeMockCanvas(doc, mock1.ctx),
    );
    expect(mock1.fillTexts[0].font).toBe('italic small-caps 600 condensed 18px "BookSerif", serif');
    expect(mock1.fillTexts[0].y).toBeCloseTo(40 + 14.0, 2);
    expect(probeCreates).toBe(1);

    // Same loadedCount -> cached (no new probe).
    const mock2 = createMock2dContext({ ascent: 14 });
    rasterizePageToCanvas(
      {
        viewer,
        progression: "ltr",
        targetOffset: 0,
        surfaceWidth: 400,
        surfaceHeight: 300,
        contentOffsetX: 0,
        contentOffsetY: 0,
        contentWidth: 400,
        contentHeight: 300,
        dpr: 1,
        paperColor: "#ffffff",
      },
      makeMockCanvas(doc, mock2.ctx),
    );
    expect(probeCreates).toBe(1);

    // Font transitions unloaded -> loaded while doc.fonts.status remains "loaded" -> cache invalidates!
    face.status = "loaded";
    currentAscent = 17.5;
    const mock3 = createMock2dContext({ ascent: 14 });
    rasterizePageToCanvas(
      {
        viewer,
        progression: "ltr",
        targetOffset: 0,
        surfaceWidth: 400,
        surfaceHeight: 300,
        contentOffsetX: 0,
        contentOffsetY: 0,
        contentWidth: 400,
        contentHeight: 300,
        dpr: 1,
        paperColor: "#ffffff",
      },
      makeMockCanvas(doc, mock3.ctx),
    );
    expect(probeCreates).toBe(2);
    expect(mock3.fillTexts[0].y).toBeCloseTo(40 + 17.5, 2);
  });

  it("does NOT replace U+2014 when a custom font matches Blink or renders a narrow decorative dash", () => {
    const runCase = (opts: { cjkW: number; blinkEmW: number; canvasEmW: number; canvasBoxW: number }) => {
      const doc = setupDocument(
        '<html lang="zh-CN"><body><div id="viewer"><p id="p1">测试——内容</p></div></body></html>',
        {
          defaultStyle: { fontSize: "16px", fontFamily: '"CustomBook", serif' },
          rangeRects: (node) => {
            const text = node.nodeType === 3 ? (node as Text).data : "";
            if (text === "中") return [{ left: -99999, top: 10, width: opts.cjkW, height: 22 }];
            if (text === "\u2014\u2014") return [{ left: -99999, top: 10, width: opts.blinkEmW, height: 22 }];
            if (text === "测试——内容") return [{ left: 20, top: 50, width: opts.cjkW * 4 + opts.blinkEmW, height: 22 }];
            return [];
          },
        },
      );
      const origCreate = doc.createElement.bind(doc);
      doc.createElement = ((tag: string) => {
        const el = origCreate(tag);
        if (tag.toLowerCase() === "span") {
          (el as unknown as { getBoundingClientRect: () => DOMRect }).getBoundingClientRect = () =>
            makeDomRect({ left: -99999, top: 10 + 17, width: 0, height: 0 });
        }
        return el;
      }) as typeof doc.createElement;
      const viewer = doc.getElementById("viewer")!;
      Object.defineProperty(viewer, "scrollLeft", { configurable: true, value: 0 });
      const mock = createMock2dContext({ ascent: 17, charWidth: opts.cjkW });
      mock.ctx.measureText = vi.fn((t: string) => {
        if (t === "\u2014\u2014") return { width: opts.canvasEmW, fontBoundingBoxAscent: 17 };
        if (t === "\u2500\u2500") return { width: opts.canvasBoxW, fontBoundingBoxAscent: 17 };
        return { width: t.length * opts.cjkW, fontBoundingBoxAscent: 17 };
      });
      rasterizePageToCanvas(
        {
          viewer,
          progression: "ltr",
          targetOffset: 0,
          surfaceWidth: 400,
          surfaceHeight: 300,
          contentOffsetX: 0,
          contentOffsetY: 0,
          contentWidth: 400,
          contentHeight: 300,
          dpr: 1,
          paperColor: "#ffffff",
        },
        makeMockCanvas(doc, mock.ctx),
      );
      return mock.fillTexts.map((t) => t.text);
    };

    // 1. Custom font renders its own U+2014 matching Blink -> untouched.
    expect(runCase({ cjkW: 16, blinkEmW: 32, canvasEmW: 32, canvasBoxW: 32 })).toEqual(["测试——内容"]);
    // 2. Narrow decorative dash (< 1.85 * cjkW) -> untouched even if shrink > 0.8 and U+2500 matches.
    expect(runCase({ cjkW: 16, blinkEmW: 24, canvasEmW: 20, canvasBoxW: 24 })).toEqual(["测试——内容"]);
    // 3. U+2500 width mismatch (> 0.35px) -> untouched.
    expect(runCase({ cjkW: 16, blinkEmW: 32, canvasEmW: 26, canvasBoxW: 31.2 })).toEqual(["测试——内容"]);
  });

  it("propagates document and per-element lang/xml:lang to ctx.lang and baseline probes", () => {
    const doc = setupDocument(
      '<html xml:lang="ja"><body><div id="viewer"><p id="ja">日本語、。</p><p id="tw" lang="zh-TW">繁體、。</p></div></body></html>',
      {
        defaultStyle: { fontSize: "20px", fontFamily: '"Noto Sans CJK SC", sans-serif' },
        rangeRects: (node) => {
          const text = node.nodeType === 3 ? (node as Text).data : "";
          if (text === "中") return [{ left: -99999, top: 10, width: 20, height: 28 }];
          if (text === "日本語、。") return [{ left: 20, top: 30, width: 100, height: 28 }];
          if (text === "繁體、。") return [{ left: 20, top: 70, width: 80, height: 28 }];
          return [];
        },
      },
    );

    const probeLangs: string[] = [];
    const origCreate = doc.createElement.bind(doc);
    doc.createElement = ((tag: string) => {
      const el = origCreate(tag);
      if (tag.toLowerCase() === "span") {
        (el as unknown as { getBoundingClientRect: () => DOMRect }).getBoundingClientRect = () =>
          makeDomRect({ left: -99999, top: 10 + 22, width: 0, height: 0 });
        const origSetAttr = el.setAttribute.bind(el);
        el.setAttribute = (k: string, v: string) => {
          if (k === "lang") probeLangs.push(v);
          origSetAttr(k, v);
        };
      }
      return el;
    }) as typeof doc.createElement;

    const viewer = doc.getElementById("viewer")!;
    Object.defineProperty(viewer, "scrollLeft", { configurable: true, value: 0 });
    const mock = createMock2dContext({ ascent: 22, charWidth: 20 });
    rasterizePageToCanvas(
      {
        viewer,
        progression: "ltr",
        targetOffset: 0,
        surfaceWidth: 400,
        surfaceHeight: 300,
        contentOffsetX: 0,
        contentOffsetY: 0,
        contentWidth: 400,
        contentHeight: 300,
        dpr: 1,
        paperColor: "#ffffff",
      },
      makeMockCanvas(doc, mock.ctx),
    );

    expect(mock.fillTexts).toHaveLength(2);
    expect(mock.fillTexts[0]).toMatchObject({ text: "日本語、。", lang: "ja" });
    expect(mock.fillTexts[1]).toMatchObject({ text: "繁體、。", lang: "zh-TW" });
    expect(probeLangs).toEqual(["ja", "zh-TW"]);
  });

  it("splits horizontal lines around text-spacing-trim half-width CJK punctuation and distributes <rt> furigana with space-around", () => {
    const line = "（テスト）。次";
    // Char x positions: （:20..30 (trimmed open 10px), テ:30..50, ス:50..70, ト:70..90, ）:90..100 (trimmed close 10px), 。:100..120, 次:120..140
    const charBoxes: RectSpec[] = [
      { left: 20, top: 30, width: 10, height: 28 },
      { left: 30, top: 30, width: 20, height: 28 },
      { left: 50, top: 30, width: 20, height: 28 },
      { left: 70, top: 30, width: 20, height: 28 },
      { left: 90, top: 30, width: 10, height: 28 },
      { left: 100, top: 30, width: 20, height: 28 },
      { left: 120, top: 30, width: 20, height: 28 },
    ];
    const doc = setupDocument(
      `<html lang="ja"><body><div id="viewer"><p id="p1">${line}</p><ruby id="r1">真摯<rt id="rt1">しんし</rt></ruby></div></body></html>`,
      {
        defaultStyle: { fontSize: "20px", fontFamily: '"Noto Serif CJK JP", serif', textAlign: "justify" },
        rangeRects: (node, start, end) => {
          const text = node.nodeType === 3 ? (node as Text).data : "";
          if (text === line) {
            const slice = charBoxes.slice(start, end);
            if (slice.length === 0) return [];
            const left = slice[0].left;
            const right = slice[slice.length - 1].left + slice[slice.length - 1].width;
            return [{ left, top: 30, width: right - left, height: 28 }];
          }
          if (text === "真摯") return [{ left: 20, top: 90, width: 40, height: 28 }];
          if (text === "しんし") return [{ left: 20, top: 75, width: 40, height: 14 }];
          return [];
        },
      },
    );
    const rtEl = doc.getElementById("rt1")!;
    const origStyle = doc.defaultView!.getComputedStyle;
    Object.defineProperty(doc, "defaultView", {
      configurable: true,
      value: {
        getComputedStyle: (el: Element) => ({
          ...origStyle(el),
          ...(el === rtEl
            ? { display: "ruby-text", fontSize: "10px", textAlign: "start" }
            : {}),
        }),
      },
    });

    const viewer = doc.getElementById("viewer")!;
    Object.defineProperty(viewer, "scrollLeft", { configurable: true, value: 0 });
    const mock = createMock2dContext({ ascent: 22, charWidth: 20 });
    mock.ctx.measureText = vi.fn((t: string) => ({
      width: t.length * (mock.ctx.font.includes("10px") ? 10 : 20),
      fontBoundingBoxAscent: mock.ctx.font.includes("10px") ? 11 : 22,
    }));

    rasterizePageToCanvas(
      {
        viewer,
        progression: "ltr",
        targetOffset: 0,
        surfaceWidth: 400,
        surfaceHeight: 300,
        contentOffsetX: 0,
        contentOffsetY: 0,
        contentWidth: 400,
        contentHeight: 300,
        dpr: 1,
        paperColor: "#ffffff",
      },
      makeMockCanvas(doc, mock.ctx),
    );

    // Trimmed opening `（` shifts left by (cw - pb.width) -> 30 - 20 = 10; trimmed closing `）` stays at pb.left = 90.
    const p1Draws = mock.fillTexts.slice(0, 4);
    expect(p1Draws.map((t) => ({ text: t.text, x: t.x }))).toEqual([
      { text: "（", x: 10 },
      { text: "テスト", x: 30 },
      { text: "）", x: 90 },
      { text: "。次", x: 100 },
    ]);

    // `<rt>しんし</rt>` (30px in 40px box) distributes with space-around: gap = 10/3 -> starts at 20 + 5/3, 35, 48.33.
    const rtDraws = mock.fillTexts.filter((t) => t.text === "し" || t.text === "ん");
    expect(rtDraws.map((t) => t.text)).toEqual(["し", "ん", "し"]);
    expect(rtDraws[0].x).toBeCloseTo(20 + 10 / 6, 2);
    expect(rtDraws[1].x).toBeCloseTo(20 + 10 / 6 + 10 + 10 / 3, 2);
    expect(rtDraws[2].x).toBeCloseTo(20 + 10 / 6 + 20 + (2 * 10) / 3, 2);
  });

  it("renders vertical-rl Japanese using Unicode vertical forms, half-height trim anchoring, wave-dash flip+rotate, small kana nudge, and alphabetic tcy", () => {
    const sample = "「、。」〜っ…";
    // Trimmed `「` (h=10 at top=20..30), untrimmed `、` (h=20 at 30..50), trimmed `。` (h=10 at 50..60),
    // untrimmed `」` (h=20 at 60..80), `〜` (h=20 at 80..100), `っ` (h=20 at 100..120), `…` (h=20 at 120..140).
    const boxes: RectSpec[] = [
      { left: 300, top: 20, width: 29, height: 10 },
      { left: 300, top: 30, width: 29, height: 20 },
      { left: 300, top: 50, width: 29, height: 10 },
      { left: 300, top: 60, width: 29, height: 20 },
      { left: 300, top: 80, width: 29, height: 20 },
      { left: 300, top: 100, width: 29, height: 20 },
      { left: 300, top: 120, width: 29, height: 20 },
    ];
    const doc = setupDocument(
      `<html lang="ja"><body><div id="viewer"><p id="v">${sample}<span id="tcy">！？</span></p></div></body></html>`,
      {
        defaultStyle: { writingMode: "vertical-rl", fontSize: "20px", fontFamily: '"Noto Serif CJK JP", serif' },
        rangeRects: (node, start, end) => {
          const text = node.nodeType === 3 ? (node as Text).data : "";
          if (text === "中") return [{ left: -99999, top: 10, width: 20, height: 29 }];
          if (text === "\u2014\u2014") return [{ left: -99999, top: 10, width: 40, height: 29 }];
          if (text === "！？") return [{ left: 304.5, top: 140, width: 20, height: 20 }];
          if (text === sample) {
            if (end - start === 1 && boxes[start]) return [boxes[start]];
            return [{ left: 300, top: 20, width: 29, height: 120 }];
          }
          return [];
        },
      },
    );
    const tcyEl = doc.getElementById("tcy")!;
    const origStyle = doc.defaultView!.getComputedStyle;
    Object.defineProperty(doc, "defaultView", {
      configurable: true,
      value: {
        getComputedStyle: (el: Element) => ({
          ...origStyle(el),
          ...(el === tcyEl ? { textCombineUpright: "all" } : {}),
        }),
      },
    });
    const origCreate = doc.createElement.bind(doc);
    doc.createElement = ((tag: string) => {
      const el = origCreate(tag);
      if (tag.toLowerCase() === "span") {
        (el as unknown as { getBoundingClientRect: () => DOMRect }).getBoundingClientRect = () =>
          makeDomRect({ left: -99999, top: 10 + 23, width: 0, height: 0 });
      }
      return el;
    }) as typeof doc.createElement;

    const viewer = doc.getElementById("viewer")!;
    Object.defineProperty(viewer, "scrollLeft", { configurable: true, value: 0 });
    const mock = createMock2dContext({ ascent: 23, charWidth: 20 });
    mock.ctx.measureText = vi.fn((t: string) => {
      if (t === "\uFE11") {
        return { width: 20, actualBoundingBoxLeft: -3, actualBoundingBoxRight: 9, actualBoundingBoxAscent: 9.4, actualBoundingBoxDescent: -3.4 };
      }
      if (t === "\uFE41") {
        return { width: 20, actualBoundingBoxLeft: 5, actualBoundingBoxRight: 10, actualBoundingBoxAscent: -2.6, actualBoundingBoxDescent: 9.6 };
      }
      if (t === "\u2026") {
        return { width: 20, actualBoundingBoxAscent: 9, actualBoundingBoxDescent: -6 };
      }
      if (t === "中") {
        return mock.ctx.textBaseline === "middle"
          ? { width: 20, actualBoundingBoxAscent: 9.5, actualBoundingBoxDescent: 9.5 }
          : { width: 20, actualBoundingBoxAscent: 17.5, actualBoundingBoxDescent: 2.5 };
      }
      return { width: t.length * 20, fontBoundingBoxAscent: 23 };
    });

    rasterizePageToCanvas(
      {
        viewer,
        progression: "rtl",
        targetOffset: 0,
        surfaceWidth: 400,
        surfaceHeight: 300,
        contentOffsetX: 0,
        contentOffsetY: 0,
        contentWidth: 400,
        contentHeight: 300,
        dpr: 1,
        paperColor: "#ffffff",
      },
      makeMockCanvas(doc, mock.ctx),
    );

    expect(mock.fillTexts.map((t) => t.text)).toEqual([
      "\uFE41", // 「 -> ﹁
      "\uFE11", // 、 -> ︑
      "\uFE12", // 。 -> ︒
      "\uFE42", // 」 -> ﹂
      "〜",
      "っ",
      "\uFE19", // … -> ︙
      "！？",
    ]);
    // Trimmed opener `「` (top=20, bottom=30) anchors cy to bottom - 10 = 20.
    expect(mock.fillTexts[0]).toMatchObject({ rotated: false, x: 314.5, y: 20 });
    // Untrimmed `、` draws upright U+FE11 at center (314.5, 40).
    expect(mock.fillTexts[1]).toMatchObject({ rotated: false, x: 314.5, y: 40 });
    // Trimmed closer `。` (top=50, bottom=60) anchors cy to top + 10 = 60.
    expect(mock.fillTexts[2]).toMatchObject({ rotated: false, x: 314.5, y: 60 });
    // Wave dash `〜` (U+301C) applies scale(1, -1) + rotate(+90deg).
    expect(mock.fillTexts[4]).toMatchObject({ rotated: true, scaled: [1, -1], translate: [314.5, 90] });
    // Small kana `っ` nudges (+0.12*20, -0.12*20) toward top-right.
    expect(mock.fillTexts[5].x).toBeCloseTo(314.5 + 2.4, 2);
    expect(mock.fillTexts[5].y).toBeCloseTo(110 - 2.4, 2);
    // CJK ellipsis `…` draws upright U+FE19.
    expect(mock.fillTexts[6]).toMatchObject({ rotated: false, x: 314.5, y: 130 });
    // `text-combine-upright` (`！？`) uses alphabetic baseline at box.top + ascent - (height - box.h)/2 = 140 + 23 - 4.5 = 158.5.
    expect(mock.fillTexts[7]).toMatchObject({ textBaseline: "alphabetic", translate: [314.5, 158.5] });
  });

  it("calibrates Latin-primary vertical-rl CJK central-axis X/Y offsets without distorting Latin ellipsis/ASCII", () => {
    const sample = "漢…A";
    const doc = setupDocument(
      `<html lang="ja"><body><div id="viewer"><p id="v">${sample}</p></div></body></html>`,
      {
        defaultStyle: { writingMode: "vertical-rl", fontSize: "20px", fontFamily: '"Liberation Serif", serif' },
        rangeRects: (node, start, end) => {
          const text = node.nodeType === 3 ? (node as Text).data : "";
          if (text === "中") return [{ left: -99999, top: 10, width: 20, height: 22 }];
          if (text === "\u2014\u2014") return [{ left: -99999, top: 10, width: 40, height: 22 }];
          if (text === sample) {
            if (end - start === 1) return [{ left: 300, top: 20 + start * 20, width: 22, height: 20 }];
            return [{ left: 300, top: 20, width: 22, height: 60 }];
          }
          return [];
        },
      },
    );
    const origCreate = doc.createElement.bind(doc);
    doc.createElement = ((tag: string) => {
      const el = origCreate(tag);
      if (tag.toLowerCase() === "span") {
        (el as unknown as { getBoundingClientRect: () => DOMRect }).getBoundingClientRect = () =>
          makeDomRect({ left: -99999, top: 10 + 17, width: 0, height: 0 });
      }
      return el;
    }) as typeof doc.createElement;

    const viewer = doc.getElementById("viewer")!;
    Object.defineProperty(viewer, "scrollLeft", { configurable: true, value: 0 });
    const mock = createMock2dContext({ ascent: 17, charWidth: 20 });
    mock.ctx.measureText = vi.fn((t: string) => {
      if (t === "\uFE11") {
        return { width: 20, actualBoundingBoxLeft: -3, actualBoundingBoxRight: 9, actualBoundingBoxAscent: 9.4, actualBoundingBoxDescent: -3.4 };
      }
      if (t === "\uFE41") {
        return { width: 20, actualBoundingBoxLeft: 5, actualBoundingBoxRight: 10, actualBoundingBoxAscent: -2.6, actualBoundingBoxDescent: 9.6 };
      }
      if (t === "\u2026") {
        // Latin baseline ellipsis dots (actualBoundingBoxDescent = 0).
        return { width: 20, actualBoundingBoxAscent: 3, actualBoundingBoxDescent: 0 };
      }
      if (t === "中") {
        return mock.ctx.textBaseline === "middle"
          ? { width: 20, actualBoundingBoxAscent: 12.75, actualBoundingBoxDescent: 7.25 }
          : { width: 20, actualBoundingBoxAscent: 18, actualBoundingBoxDescent: 2 };
      }
      return { width: t.length * 20, fontBoundingBoxAscent: 17 };
    });

    rasterizePageToCanvas(
      {
        viewer,
        progression: "rtl",
        targetOffset: 0,
        surfaceWidth: 400,
        surfaceHeight: 300,
        contentOffsetX: 0,
        contentOffsetY: 0,
        contentWidth: 400,
        contentHeight: 300,
        dpr: 1,
        paperColor: "#ffffff",
      },
      makeMockCanvas(doc, mock.ctx),
    );

    // priHalf = (17 - 5)/2 = 6, cjkInkMid = (18 - 2)/2 = 8 -> verticalXAdjust = 8 + 0.3 - 6 = 2.3; verticalYAdjust = (12.75 - 7.25)/2 = 2.75.
    expect(mock.fillTexts[0].text).toBe("漢");
    expect(mock.fillTexts[0].x).toBeCloseTo(311 + 2.3, 2);
    expect(mock.fillTexts[0].y).toBeCloseTo(30 + 2.75, 2);
    // Latin `…` stays rotated around unshifted baseCx (311, 50) instead of substituting CJK U+FE19.
    expect(mock.fillTexts[1]).toMatchObject({ text: "…", rotated: true, translate: [311, 50], y: 0 });
    // ASCII `A` stays rotated around unshifted baseCx (311, 70).
    expect(mock.fillTexts[2]).toMatchObject({ text: "A", rotated: true, translate: [311, 70], y: 0 });
  });
});

describe("CurlGL.setTransientPageTexture", () => {
  function createTestRenderer() {
    let nextId = 0;
    let lost = false;
    let glError = 0;
    let throwOnUpload = false;
    const deleted: Array<{ id: number }> = [];
    const gl = {
      TEXTURE_2D: 0x0de1,
      TEXTURE_MIN_FILTER: 0x2801,
      TEXTURE_MAG_FILTER: 0x2800,
      TEXTURE_WRAP_S: 0x2802,
      TEXTURE_WRAP_T: 0x2803,
      LINEAR: 0x2601,
      CLAMP_TO_EDGE: 0x812f,
      RGBA8: 0x8058,
      RGBA: 0x1908,
      UNSIGNED_BYTE: 0x1401,
      NO_ERROR: 0,
      OUT_OF_MEMORY: 0x0505,
      viewport: vi.fn(),
      isContextLost: vi.fn(() => lost),
      useProgram: vi.fn(),
      createTexture: vi.fn(() => ({ id: ++nextId })),
      bindTexture: vi.fn(),
      deleteTexture: vi.fn((tex: { id: number }) => {
        deleted.push(tex);
      }),
      texParameteri: vi.fn(),
      texImage2D: vi.fn(() => {
        if (throwOnUpload) throw new Error("SecurityError: tainted canvas");
      }),
      getError: vi.fn(() => glError),
    };
    const renderer = new (class extends CurlGL {
      render = vi.fn((_state: CurlState) => {});
    })({ getContext: () => gl } as unknown as HTMLCanvasElement);

    return {
      gl,
      renderer,
      deleted,
      setLost: (v: boolean) => {
        lost = v;
      },
      setError: (e: number) => {
        glError = e;
      },
      setThrowOnUpload: (v: boolean) => {
        throwOnUpload = v;
      },
    };
  }

  it("uploads into a dedicated transient slot without evicting any of the 12 LRU textures and frees on clear/dispose", () => {
    const { gl, renderer, deleted } = createTestRenderer();
    const fakePage = {} as HTMLCanvasElement;

    // Fill all 12 native PixelCopy LRU slots.
    for (let i = 0; i < 12; i++) {
      expect(renderer.setPageTexture(fakePage, `page-${i}`)).toBe(true);
    }
    expect(gl.createTexture).toHaveBeenCalledTimes(12);
    expect(gl.deleteTexture).not.toHaveBeenCalled();

    // First transient upload allocates 1 dedicated texture (id = 13) without evicting any LRU entry.
    const transient1 = { kind: "t1" } as unknown as HTMLCanvasElement;
    expect(renderer.setTransientPageTexture(transient1)).toBe(true);
    expect(gl.createTexture).toHaveBeenCalledTimes(13);
    expect(gl.deleteTexture).not.toHaveBeenCalled();
    expect(gl.texImage2D).toHaveBeenLastCalledWith(
      gl.TEXTURE_2D,
      0,
      gl.RGBA8,
      gl.RGBA,
      gl.UNSIGNED_BYTE,
      transient1,
    );

    // Second transient upload reuses the SAME transient texture handle.
    const transient2 = { kind: "t2" } as unknown as HTMLCanvasElement;
    expect(renderer.setTransientPageTexture(transient2)).toBe(true);
    expect(gl.createTexture).toHaveBeenCalledTimes(13);
    expect(gl.deleteTexture).not.toHaveBeenCalled();

    // Every single one of the 12 LRU entries is still resident and bindable.
    for (let i = 0; i < 12; i++) {
      expect(renderer.usePageTexture(`page-${i}`)).toBe(true);
    }

    // clearPageTextures frees all 12 LRU textures + the 1 transient texture.
    renderer.clearPageTextures();
    expect(deleted.map((t) => t.id)).toContain(13);
    expect(deleted).toHaveLength(13);
    // Calling clearPageTextures again is a no-op (no double-delete).
    renderer.clearPageTextures();
    expect(deleted).toHaveLength(13);

    // Re-uploading after clear creates a fresh transient texture, which dispose() frees.
    expect(renderer.setTransientPageTexture(transient1)).toBe(true);
    expect(gl.createTexture).toHaveBeenCalledTimes(14);
    renderer.dispose();
    expect(deleted.map((t) => t.id)).toContain(14);
    expect(deleted).toHaveLength(14);
    renderer.dispose();
    expect(deleted).toHaveLength(14);
  });

  it("cleans up transientTexture and returns false on GL error, context loss, or upload throw", () => {
    const { gl, renderer, deleted, setError, setLost, setThrowOnUpload } = createTestRenderer();
    const fakePage = {} as HTMLCanvasElement;

    // Context lost upfront -> returns false without creating texture.
    setLost(true);
    expect(renderer.setTransientPageTexture(fakePage)).toBe(false);
    expect(gl.createTexture).not.toHaveBeenCalled();
    setLost(false);

    // GL error during upload -> deletes transient texture, resets to null, returns false.
    setError(gl.OUT_OF_MEMORY);
    expect(renderer.setTransientPageTexture(fakePage)).toBe(false);
    expect(deleted.map((t) => t.id)).toEqual([1]);
    setError(gl.NO_ERROR);

    // Next upload after failure lazily creates a fresh texture and succeeds.
    expect(renderer.setTransientPageTexture(fakePage)).toBe(true);
    expect(gl.createTexture).toHaveBeenCalledTimes(2);

    // Throw during texImage2D (e.g. tainted canvas) -> deletes transient texture and returns false without throwing.
    setThrowOnUpload(true);
    expect(renderer.setTransientPageTexture(fakePage)).toBe(false);
    expect(deleted.map((t) => t.id)).toEqual([1, 2]);
    setThrowOnUpload(false);

    // Dispose after failed upload does not double-delete.
    renderer.dispose();
    expect(deleted).toHaveLength(2);
  });
});
