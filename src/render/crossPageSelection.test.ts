import { parseHTML } from "linkedom";
import { describe, expect, it, vi } from "vitest";
import {
  applySelectionOffsets,
  collectVisibleSelectionVisual,
  findVisiblePageTextSpan,
  isSelectionNearPageEnd,
  pickBackwardExtensionStart,
  pickForwardExtensionEnd,
  planCrossPageSelection,
  resolveCaretOffsetAtPoint,
} from "./crossPageSelection";
import { buildVisibleTextIndex, captureTextSelection } from "./textAnchor";
import { ChapterPaginator } from "./paginator";

function rect(left: number, top: number, right: number, bottom: number): DOMRect {
  return {
    left,
    top,
    right,
    bottom,
    width: right - left,
    height: bottom - top,
    x: left,
    y: top,
    toJSON() { return this; },
  } as DOMRect;
}

function makeRectList(items: DOMRect[]): DOMRectList {
  const list = items as unknown as DOMRectList & { item(i: number): DOMRect | null };
  list.item = (i: number) => items[i] ?? null;
  return list;
}

interface FakeRange {
  startContainer: Node | null;
  startOffset: number;
  endContainer: Node | null;
  endOffset: number;
  collapsed: boolean;
  setStart(node: Node, offset: number): void;
  setEnd(node: Node, offset: number): void;
  getClientRects(): DOMRectList;
  intersectsNode?(): boolean;
  toString(): string;
}

function chapter(markup: string, rectsFor?: (range: FakeRange) => DOMRect[]): { document: Document; viewer: HTMLElement } {
  const { document } = parseHTML(`<html><body><epub-viewer id="epub-viewer">${markup}</epub-viewer></body></html>`);
  const doc = document as unknown as Document;
  const viewer = document.getElementById("epub-viewer") as HTMLElement;
  doc.createRange = () => {
    const range: FakeRange = {
      startContainer: null,
      startOffset: 0,
      endContainer: null,
      endOffset: 0,
      collapsed: false,
      setStart(node, offset) { this.startContainer = node; this.startOffset = offset; },
      setEnd(node, offset) { this.endContainer = node; this.endOffset = offset; },
      getClientRects() { return makeRectList(rectsFor ? rectsFor(this) : []); },
      intersectsNode: () => false,
      toString() {
        if (this.startContainer && this.startContainer === this.endContainer && this.startContainer.nodeType === 3) {
          return (this.startContainer as Text).data.slice(this.startOffset, this.endOffset);
        }
        return "";
      },
    };
    return range as unknown as Range;
  };
  return { document: doc, viewer };
}

describe("crossPageSelection (#33)", () => {
  it("finds exact visible text span on a paginated page including split nodes (LTR and RTL)", () => {
    let rtl = false;
    let t0!: Text;
    let t1!: Text;
    let t2!: Text;
    const splitIndex = 7; // "跨页段落前半，" (7 chars) on page 0; "第二页首句继续。第二页末尾。" on page 1.

    const { document: doc, viewer } = chapter(
      "<p>第一页前半段文字。</p><p>跨页段落前半，第二页首句继续。第二页末尾。</p><p>第三页内容。</p>",
      (range) => {
        const pageX = (page: 0 | 1 | 2) => {
          if (!rtl) return page === 0 ? [-380, -20] : page === 1 ? [20, 360] : [420, 760];
          return page === 0 ? [420, 760] : page === 1 ? [20, 360] : [-380, -20];
        };
        if (range.startContainer === t0) {
          const [l, r] = pageX(0);
          return [rect(l, 20, r, 40)];
        }
        if (range.startContainer === t2) {
          const [l, r] = pageX(2);
          return [rect(l, 20, r, 40)];
        }
        if (range.startContainer === t1) {
          const out: DOMRect[] = [];
          if (range.startOffset < splitIndex) {
            const [l, r] = pageX(0);
            out.push(rect(l, 40, r, 60));
          }
          if (range.endOffset > splitIndex) {
            const [l, r] = pageX(1);
            out.push(rect(l, 20, r, 40));
          }
          return out;
        }
        return [];
      },
    );

    const ps = Array.from(doc.querySelectorAll("p"));
    t0 = ps[0].firstChild as Text;
    t1 = ps[1].firstChild as Text;
    t2 = ps[2].firstChild as Text;
    viewer.getBoundingClientRect = () => rect(0, 0, 400, 600);

    const index = buildVisibleTextIndex(doc, viewer);

    const ltrSpan = findVisiblePageTextSpan(doc, viewer, index, "ltr");
    expect(ltrSpan).not.toBeNull();
    expect(index.codePoints.slice(ltrSpan!.start, ltrSpan!.end).join("")).toBe("第二页首句继续。第二页末尾。");

    rtl = true;
    const rtlSpan = findVisiblePageTextSpan(doc, viewer, index, "rtl");
    expect(rtlSpan).toEqual(ltrSpan);
  });

  it("returns null on a pure illustration page with no visible text", () => {
    let firstText!: Text;
    const { document: doc, viewer } = chapter(
      "<p>上一页文字</p><img alt='art'/><p>下一页文字</p>",
      (range) => [range.startContainer === firstText ? rect(-360, 20, -20, 40) : rect(420, 20, 760, 40)],
    );
    firstText = doc.querySelector("p")!.firstChild as Text;
    viewer.getBoundingClientRect = () => rect(0, 0, 400, 600);

    const index = buildVisibleTextIndex(doc, viewer);
    expect(findVisiblePageTextSpan(doc, viewer, index, "ltr")).toBeNull();
  });

  it("picks natural clause boundaries and respects page bounds", () => {
    const { document: doc, viewer } = chapter(
      "<p>第二页开头第一句。后续还有很多正文内容可以继续拖动选择。</p><p>Understanding pagination boundaries cleanly without splitting identifiers</p>",
    );
    const index = buildVisibleTextIndex(doc, viewer);

    const cnEnd = pickForwardExtensionEnd(index, 0, 28);
    expect(index.codePoints.slice(0, cnEnd).join("")).toBe("第二页开头第一句。");

    const enStart = 28;
    const enEnd = pickForwardExtensionEnd(index, enStart, index.totalChars);
    expect(enEnd - enStart).toBeGreaterThanOrEqual(18);
    expect(enEnd).toBeLessThanOrEqual(index.totalChars);

    const cnBackStart = pickBackwardExtensionStart(index, 0, 28);
    expect(index.codePoints.slice(cnBackStart, 28).join("")).toBe("后续还有很多正文内容可以继续拖动选择。");
  });

  it("plans forward extend, multi-page extend, step-back shrink, backward extend, and limit guard", () => {
    const { document: doc, viewer } = chapter(
      "<p>第一页末尾选中的文字。</p><p>第二页第一句。第二页剩余文字。</p><p>第三页开头内容。更多内容。</p>",
    );
    const index = buildVisibleTextIndex(doc, viewer);
    const p1 = { start: 0, end: 11 };
    const p2 = { start: 11, end: 26 };
    const p3 = { start: 26, end: index.totalChars };

    // 1. Forward from page 1 to page 2.
    const step1 = planCrossPageSelection({ start: 5, end: 11 }, p2, 1, index, 4096);
    expect(step1).not.toBe("limit");
    expect(step1).toMatchObject({ start: 5, anchorAtEnd: false });
    expect(index.codePoints.slice(11, (step1 as { end: number }).end).join("")).toBe("第二页第一句。");

    // 2. Continue forward to page 3 (multi-page span).
    const step2 = planCrossPageSelection(step1 as { start: number; end: number }, p3, 1, index, 4096);
    expect(step2).not.toBe("limit");
    expect((step2 as { start: number }).start).toBe(5);
    expect(index.codePoints.slice(26, (step2 as { end: number }).end).join("")).toBe("第三页开头内容。");

    // 3. Step back to page 2 (shrinks focus back onto page 2 while preserving start on page 1).
    const shrink = planCrossPageSelection(step2 as { start: number; end: number }, p2, -1, index, 4096);
    expect(shrink).toEqual(step1);

    // 4. Backward extend from page 2 onto page 1 (keeps end anchor on page 2).
    const backward = planCrossPageSelection({ start: 12, end: 18 }, p1, -1, index, 4096);
    expect(backward).not.toBe("limit");
    expect(backward).toMatchObject({ end: 18, anchorAtEnd: true });
    expect((backward as { start: number }).start).toBeLessThan(11);

    // 5. Max length limit blocks over-long extension cleanly.
    expect(planCrossPageSelection({ start: 0, end: 10 }, p3, 1, index, 20)).toBe("limit");
  });

  it("applies selection via setBaseAndExtent with direction and falls back to addRange", () => {
    const { document: doc, viewer } = chapter("<p>甲乙丙丁戊己</p>");
    const index = buildVisibleTextIndex(doc, viewer);

    const setBaseAndExtent = vi.fn();
    doc.getSelection = () => ({ isCollapsed: false, setBaseAndExtent }) as unknown as Selection;

    expect(applySelectionOffsets(doc, index, { start: 1, end: 4, anchorAtEnd: false })).toBe(true);
    expect(setBaseAndExtent).toHaveBeenCalledWith(index.nodes[0].node, 1, index.nodes[0].node, 4);

    setBaseAndExtent.mockClear();
    expect(applySelectionOffsets(doc, index, { start: 1, end: 4, anchorAtEnd: true })).toBe(true);
    expect(setBaseAndExtent).toHaveBeenCalledWith(index.nodes[0].node, 4, index.nodes[0].node, 1);

    // Fallback when setBaseAndExtent is unavailable.
    const removeAllRanges = vi.fn();
    const addRange = vi.fn();
    doc.getSelection = () => ({
      isCollapsed: false,
      removeAllRanges,
      addRange,
    }) as unknown as Selection;
    expect(applySelectionOffsets(doc, index, { start: 1, end: 4, anchorAtEnd: false })).toBe(true);
    expect(removeAllRanges).toHaveBeenCalledOnce();
    expect(addRange).toHaveBeenCalledOnce();
  });

  it("anchors captureTextSelection rect to the visible page fragment for multi-page selections", () => {
    const { document: doc, viewer } = chapter("<p>上一页片段</p><p>当前页片段</p>");
    viewer.getBoundingClientRect = () => rect(0, 0, 400, 600);
    const ps = Array.from(doc.querySelectorAll("p"));
    const range = {
      collapsed: false,
      startContainer: ps[0].firstChild!,
      endContainer: ps[1].firstChild!,
      startOffset: 0,
      endOffset: 5,
      toString: () => "上一页片段当前页片段",
      intersectsNode: () => false,
      // Simulate viewing page 1 while range extends onto page 2 off-screen to the right.
      getClientRects: () => makeRectList([rect(30, 500, 320, 524), rect(430, 20, 720, 44)]),
    } as unknown as Range;

    const index = buildVisibleTextIndex(doc, viewer);
    const payload = captureTextSelection(doc, viewer, index, {
      rangeCount: 1,
      isCollapsed: false,
      getRangeAt: () => range,
    } as unknown as Selection);

    expect(payload).not.toBeNull();
    expect(payload!.rect).toEqual({ left: 30, top: 500, right: 320, bottom: 524 });
  });

  it("Paginator.extendSelectionPage extends across pages, preserves across illustration pages, and guards chapter boundaries", () => {
    let currentPage = 0;
    let p0!: Text;
    let p2!: Text;
    const { document: doc, viewer } = chapter(
      "<p>第一页末句内容。</p><img alt='art'/><p>第三页开头第一句。后续正文。</p>",
      (range) => {
        // Page 0: p0 visible; Page 1: pure illustration; Page 2: p2 visible.
        const pos = (page: number) => (page === currentPage ? [20, 360] : page < currentPage ? [-360, -20] : [420, 760]);
        if (range.startContainer === p0 && range.endContainer === p2) {
          const [l0, r0] = pos(0);
          const [l2, r2] = pos(2);
          return [rect(l0, 20, r0, 40), rect(l2, 20, r2, 40)];
        }
        const [l, r] = range.startContainer === p0 ? pos(0) : pos(2);
        return [rect(l, 20, r, 40)];
      },
    );
    const ps = Array.from(doc.querySelectorAll("p"));
    p0 = ps[0].firstChild as Text;
    p2 = ps[1].firstChild as Text;
    viewer.getBoundingClientRect = () => rect(0, 0, 400, 600);

    // Live mutable Selection backed by a Range inside doc.
    const activeRange = {
      collapsed: false,
      startContainer: p0 as Node,
      startOffset: 3,
      endContainer: p0 as Node,
      endOffset: 8,
      intersectsNode: () => false,
      getClientRects() {
        const fake = doc.createRange();
        fake.setStart(this.startContainer, this.startOffset);
        fake.setEnd(this.endContainer, this.endOffset);
        return fake.getClientRects();
      },
      toString() {
        if (this.startContainer === p0 && this.endContainer === p0) return p0.data.slice(this.startOffset, this.endOffset);
        if (this.startContainer === p0 && this.endContainer === p2) {
          return p0.data.slice(this.startOffset) + p2.data.slice(0, this.endOffset);
        }
        return "";
      },
    };
    const selection = {
      rangeCount: 1,
      isCollapsed: false,
      getRangeAt: () => activeRange as unknown as Range,
      setBaseAndExtent(anchorNode: Node, anchorOffset: number, focusNode: Node, focusOffset: number) {
        activeRange.startContainer = anchorNode;
        activeRange.startOffset = anchorOffset;
        activeRange.endContainer = focusNode;
        activeRange.endOffset = focusOffset;
      },
    };
    doc.getSelection = () => selection as unknown as Selection;

    const emitted: unknown[] = [];
    const guardPagedScroll = vi.fn();
    const paginator = Object.create(ChapterPaginator.prototype) as ChapterPaginator;
    Object.assign(paginator as unknown as Record<string, unknown>, {
      settings: { readingMode: "paginated" },
      contentDoc: doc,
      viewer,
      _currentPath: "OEBPS/ch1.xhtml",
      flowProgression: "ltr",
      metrics: { pageCount: 3, currentPage: 0 },
      selectionContextMenuOpen: true,
      extendingSelectionPage: false,
      selectionContextMenuHandler: (payload: unknown) => emitted.push(payload),
      guardPagedScroll,
      setPage(page: number) {
        currentPage = page;
        (this as { metrics: { currentPage: number } }).metrics.currentPage = page;
      },
    });

    // At start of chapter, stepping backward hits boundary without moving or clearing selection.
    expect(paginator.extendSelectionPage(-1)).toBe("boundary");
    expect(currentPage).toBe(0);
    expect(emitted).toHaveLength(0);

    // Step forward onto pure illustration page 1: stays preserved, ready for one more step.
    expect(paginator.extendSelectionPage(1)).toBe("preserved");
    expect(currentPage).toBe(1);
    expect(emitted.at(-1)).toMatchObject({ selectedText: "末句内容。", canExtendPrev: true, canExtendNext: true });

    // Step forward onto page 2: extends selection across pages to the first sentence of page 2.
    expect(paginator.extendSelectionPage(1)).toBe("extended");
    expect(currentPage).toBe(2);
    expect(guardPagedScroll).toHaveBeenCalled();
    expect(emitted.at(-1)).toMatchObject({
      selectedText: "末句内容。第三页开头第一句。",
      canExtendPrev: true,
      canExtendNext: false,
    });

    // At end of chapter, stepping forward hits boundary cleanly without losing selection.
    expect(paginator.extendSelectionPage(1)).toBe("boundary");
    expect(currentPage).toBe(2);

    // Scroll mode returns unsupported.
    Object.assign(paginator as unknown as Record<string, unknown>, { settings: { readingMode: "scroll" } });
    expect(paginator.extendSelectionPage(1)).toBe("unsupported");
  });

  it("collects visible highlight boxes, resolves handle drag caret points, and detects near-page-end intent", () => {
    let p0!: Text;
    let p1!: Text;
    const { document: doc, viewer } = chapter(
      "<p>上一页已经选中的内容。</p><p>第二页第一行。第二页第二行结尾。</p>",
      (range) => {
        const out: DOMRect[] = [];
        if (range.startContainer === p0) out.push(rect(-360, 520, -20, 544));
        if (range.endContainer === p1 || range.startContainer === p1) {
          out.push(rect(20, 24, 240, 48));
          if (range.endOffset > 7) out.push(rect(20, 54, 280, 78));
        }
        return out;
      },
    );
    const ps = Array.from(doc.querySelectorAll("p"));
    p0 = ps[0].firstChild as Text;
    p1 = ps[1].firstChild as Text;
    viewer.getBoundingClientRect = () => rect(0, 0, 400, 600);
    const index = buildVisibleTextIndex(doc, viewer);

    // Only page-2 rects inside [0, 400] appear in visual; handle sits at bottom-right of last visible line.
    const visual = collectVisibleSelectionVisual(doc, viewer, index, { start: 4, end: 24 }, false);
    expect(visual).not.toBeNull();
    expect(visual!.rects).toHaveLength(2);
    expect(visual!.handle).toEqual({ x: 280, y: 78, edge: "end" });

    // resolveCaretOffsetAtPoint maps iframe coords via caretPositionFromPoint.
    (doc as unknown as { caretPositionFromPoint: (x: number, y: number) => { offsetNode: Node; offset: number } }).caretPositionFromPoint =
      () => ({ offsetNode: p1, offset: 12 });
    expect(resolveCaretOffsetAtPoint(doc, viewer, index, 210, 62)).toBe(11 + 12);

    // Near-page-end detection fires both near viewport bottom AND on short pages near end of visible text.
    expect(isSelectionNearPageEnd(doc, viewer, index, "ltr", 15, rect(20, 450, 200, 474))).toBe(true);
    expect(isSelectionNearPageEnd(doc, viewer, index, "ltr", 24, rect(20, 54, 280, 78))).toBe(true);
  });

  it("clips viewer rect to the iframe window when TransformPageMotion expands viewer across K screens", () => {
    let p0!: Text;
    let p1!: Text;
    let p2!: Text;
    const { document: doc, viewer } = chapter(
      "<p>第零页内容。</p><p>第一页选中的结尾。</p><p>第二页开头第一句。第二页剩余文字。</p>",
      (range) => {
        const out: DOMRect[] = [];
        if (range.startContainer === p0) out.push(rect(-780, 20, -420, 44));
        if (range.startContainer === p1 || range.endContainer === p1) out.push(rect(-380, 500, -20, 524));
        if (range.startContainer === p2 || range.endContainer === p2) out.push(rect(20, 24, 340, 48));
        return out;
      },
    );
    const ps = Array.from(doc.querySelectorAll("p"));
    p0 = ps[0].firstChild as Text;
    p1 = ps[1].firstChild as Text;
    p2 = ps[2].firstChild as Text;

    // Simulate TransformPageMotion K-screen expanded viewer: left=-800, right=+1200,
    // while the actual iframe viewport is only [0, 400] x [0, 600].
    viewer.getBoundingClientRect = () => rect(-800, 0, 1200, 600);
    Object.defineProperty(doc.documentElement, "clientWidth", { value: 400, configurable: true });
    Object.defineProperty(doc.documentElement, "clientHeight", { value: 600, configurable: true });

    const index = buildVisibleTextIndex(doc, viewer);
    const visibleSpan = findVisiblePageTextSpan(doc, viewer, index, "ltr");
    expect(visibleSpan).not.toBeNull();
    expect(index.codePoints.slice(visibleSpan!.start, visibleSpan!.end).join("")).toBe("第二页开头第一句。第二页剩余文字。");

    const visual = collectVisibleSelectionVisual(doc, viewer, index, { start: 8, end: 24 }, false);
    expect(visual).not.toBeNull();
    expect(visual!.rects).toHaveLength(1);
    expect(visual!.handle).toEqual({ x: 340, y: 48, edge: "end" });
  });
});
