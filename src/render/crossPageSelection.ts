/**
 * Same-chapter cross-page selection extension for paginated reading (#33).
 *
 * Paginated chapters keep the entire chapter DOM in one iframe split by CSS
 * multi-column scrolling, so one native DOM Selection can span consecutive pages.
 * After flipping to an adjacent page, this helper locates the visible text span
 * on that page via viewport intersection and moves the active selection boundary
 * onto it so Android WebView renders a reachable handle on the new page.
 */
import type { PageProgression } from "./pagedDirection";
import type { IndexedTextNode, VisibleTextIndex } from "./textAnchor";

export type ExtendSelectionPageResult =
  | "extended"
  | "preserved"
  | "boundary"
  | "limit"
  | "no-selection"
  | "unsupported";

export interface SelectionOffsetSpan {
  readonly start: number;
  readonly end: number;
}

export interface SelectionRectBox {
  readonly left: number;
  readonly top: number;
  readonly right: number;
  readonly bottom: number;
}

export interface CrossPageSelectionVisual {
  /** Visible highlight line boxes inside the chapter iframe viewport. */
  readonly rects: readonly SelectionRectBox[];
  /** Movable teardrop handle anchor inside the iframe viewport. */
  readonly handle: { readonly x: number; readonly y: number; readonly edge: "end" | "start" };
}

export interface CrossPageSelectionPlan extends SelectionOffsetSpan {
  /** True when the fixed anchor sits at `end` (extending or shrinking from the start). */
  readonly anchorAtEnd: boolean;
}

type RectRelation = "before" | "inside" | "after";

const CLAUSE_END = /[。！？；.!?;，,]/;
const ASCII_WORD = /[A-Za-z0-9]/;
const EXTENSION_CLAUSE_LOOKAHEAD = 36;
const EXTENSION_MIN_CLAUSE_CHARS = 4;
const EXTENSION_FALLBACK_CHARS = 18;
const EXTENSION_WORD_SNAP_LIMIT = 12;

function usableRects(list: ArrayLike<DOMRectReadOnly> | null | undefined): DOMRectReadOnly[] {
  const out: DOMRectReadOnly[] = [];
  if (!list) return out;
  for (let i = 0; i < list.length; i++) {
    const r = list[i];
    if (!r) continue;
    if (![r.left, r.top, r.right, r.bottom].every(Number.isFinite)) continue;
    if (r.right - r.left <= 0 && r.bottom - r.top <= 0) continue;
    out.push(r);
  }
  return out;
}

function classifyRects(
  rects: readonly DOMRectReadOnly[],
  viewport: SelectionRectBox,
  progression: PageProgression,
): RectRelation | null {
  if (rects.length === 0) return null;
  const tol = 1;
  let hasBefore = false;
  let hasAfter = false;
  for (const r of rects) {
    if (
      r.right > viewport.left + tol &&
      r.left < viewport.right - tol &&
      r.bottom > viewport.top + tol &&
      r.top < viewport.bottom - tol
    ) {
      return "inside";
    }
    const isBefore = progression === "rtl" ? r.left >= viewport.right - tol : r.right <= viewport.left + tol;
    if (isBefore) hasBefore = true;
    else hasAfter = true;
  }
  if (hasBefore && !hasAfter) return "before";
  if (hasAfter && !hasBefore) return "after";
  return "inside";
}

/**
 * Compute the truly visible viewport box inside the chapter iframe.
 * TransformPageMotion temporarily expands `<epub-viewer>` to a K-screen
 * horizontal window (e.g. left = -2560, right = +3840) clipped by `body`, so
 * `viewer.getBoundingClientRect()` alone includes off-screen pages. Intersecting
 * with the iframe document viewport `[0, clientWidth] x [0, clientHeight]`
 * isolates the single currently visible screen.
 */
export function visibleViewportRect(doc: Document, viewer: HTMLElement): SelectionRectBox | null {
  const vr = viewer.getBoundingClientRect?.();
  if (!vr || vr.width <= 0 || vr.height <= 0) return null;
  const win = doc.defaultView;
  const winW = doc.documentElement?.clientWidth || win?.innerWidth || 0;
  const winH = doc.documentElement?.clientHeight || win?.innerHeight || 0;
  if (winW <= 0 || winH <= 0) {
    return { left: vr.left, top: vr.top, right: vr.right, bottom: vr.bottom };
  }
  const left = Math.max(0, vr.left);
  const top = Math.max(0, vr.top);
  const right = Math.min(winW, vr.right);
  const bottom = Math.min(winH, vr.bottom);
  if (right <= left || bottom <= top) return null;
  return { left, top, right, bottom };
}

/**
 * Locate the normalized text offset range [start, end) currently visible inside
 * the paginated viewer viewport. Returns null on illustration/blank pages.
 */
export function findVisiblePageTextSpan(
  doc: Document,
  viewer: HTMLElement,
  index: VisibleTextIndex,
  progression: PageProgression,
): SelectionOffsetSpan | null {
  const nodes = index.nodes;
  if (nodes.length === 0) return null;
  const viewport = visibleViewportRect(doc, viewer);
  if (!viewport) return null;

  const probe = doc.createRange();
  const classifySlice = (node: Text, rawStart: number, rawEnd: number): RectRelation | null => {
    try {
      probe.setStart(node, rawStart);
      probe.setEnd(node, rawEnd);
      return classifyRects(usableRects(probe.getClientRects?.()), viewport, progression);
    } catch {
      return null;
    }
  };
  const classifyNode = (item: IndexedTextNode): RectRelation | null =>
    classifySlice(item.node, item.rawStarts[0] ?? 0, item.rawEnd);

  // Binary search for the first node that is not strictly before the viewport.
  let lo = 0;
  let hi = nodes.length;
  while (lo < hi) {
    const mid = (lo + hi) >>> 1;
    let rel = classifyNode(nodes[mid]);
    if (rel === null) {
      // Rare zero-box node: scan right briefly to stay monotonic.
      let probeIdx = mid + 1;
      while (probeIdx < hi && rel === null) rel = classifyNode(nodes[probeIdx++]);
      if (rel === null) {
        hi = mid;
        continue;
      }
    }
    if (rel === "before") lo = mid + 1;
    else hi = mid;
  }

  let firstIdx = lo;
  while (firstIdx < nodes.length && classifyNode(nodes[firstIdx]) === null) firstIdx += 1;
  if (firstIdx >= nodes.length || classifyNode(nodes[firstIdx]) !== "inside") return null;

  // Binary search for the first node strictly after the viewport starting from firstIdx.
  let afterLo = firstIdx + 1;
  let afterHi = nodes.length;
  while (afterLo < afterHi) {
    const mid = (afterLo + afterHi) >>> 1;
    let rel = classifyNode(nodes[mid]);
    if (rel === null) {
      let probeIdx = mid + 1;
      while (probeIdx < afterHi && rel === null) rel = classifyNode(nodes[probeIdx++]);
      if (rel === null) {
        afterHi = mid;
        continue;
      }
    }
    if (rel === "after") afterHi = mid;
    else afterLo = mid + 1;
  }

  let lastIdx = afterLo - 1;
  while (lastIdx > firstIdx && classifyNode(nodes[lastIdx]) !== "inside") lastIdx -= 1;

  // Refine the exact first visible character when nodes[firstIdx] crosses the page break.
  const firstNode = nodes[firstIdx];
  const firstLen = firstNode.end - firstNode.start;
  let start = firstNode.start;
  if (firstLen > 1 && classifySlice(firstNode.node, firstNode.rawStarts[0], firstNode.rawEnds[0]) === "before") {
    let cLo = 0;
    let cHi = firstLen;
    while (cLo < cHi) {
      const cMid = (cLo + cHi) >>> 1;
      const rel = classifySlice(firstNode.node, firstNode.rawStarts[cMid], firstNode.rawEnds[cMid]);
      if (rel === "before") cLo = cMid + 1;
      else cHi = cMid;
    }
    if (cLo >= firstLen) return null;
    start = firstNode.start + cLo;
  }

  // Refine the exact last visible character when nodes[lastIdx] overflows onto the next page.
  const lastNode = nodes[lastIdx];
  const lastLen = lastNode.end - lastNode.start;
  let end = lastNode.end;
  if (
    lastLen > 1 &&
    classifySlice(lastNode.node, lastNode.rawStarts[lastLen - 1], lastNode.rawEnds[lastLen - 1]) === "after"
  ) {
    let cLo = lastIdx === firstIdx ? start - firstNode.start : 0;
    let cHi = lastLen;
    while (cLo < cHi) {
      const cMid = (cLo + cHi) >>> 1;
      const rel = classifySlice(lastNode.node, lastNode.rawStarts[cMid], lastNode.rawEnds[cMid]);
      if (rel === "after") cHi = cMid;
      else cLo = cMid + 1;
    }
    end = lastNode.start + cLo;
  }

  return end > start ? { start, end } : null;
}

/** Pick a comfortable forward focus boundary on the newly turned page (first clause or ~18 chars). */
export function pickForwardExtensionEnd(index: VisibleTextIndex, pageStart: number, pageEnd: number): number {
  const lookaheadEnd = Math.min(pageEnd, pageStart + EXTENSION_CLAUSE_LOOKAHEAD);
  for (let offset = pageStart + EXTENSION_MIN_CLAUSE_CHARS; offset <= lookaheadEnd; offset++) {
    if (CLAUSE_END.test(index.codePoints[offset - 1] ?? "")) return offset;
  }
  let end = Math.min(pageEnd, pageStart + EXTENSION_FALLBACK_CHARS);
  let snap = 0;
  while (
    end < pageEnd &&
    snap < EXTENSION_WORD_SNAP_LIMIT &&
    ASCII_WORD.test(index.codePoints[end - 1] ?? "") &&
    ASCII_WORD.test(index.codePoints[end] ?? "")
  ) {
    end += 1;
    snap += 1;
  }
  return Math.max(pageStart + 1, Math.min(pageEnd, end));
}

/** Mirror of pickForwardExtensionEnd for extending backward onto the previous page. */
export function pickBackwardExtensionStart(index: VisibleTextIndex, pageStart: number, pageEnd: number): number {
  const lookbackStart = Math.max(pageStart, pageEnd - EXTENSION_CLAUSE_LOOKAHEAD);
  for (let offset = pageEnd - EXTENSION_MIN_CLAUSE_CHARS; offset > lookbackStart; offset--) {
    if (CLAUSE_END.test(index.codePoints[offset - 1] ?? "")) return offset;
  }
  let start = Math.max(pageStart, pageEnd - EXTENSION_FALLBACK_CHARS);
  let snap = 0;
  while (
    start > pageStart &&
    snap < EXTENSION_WORD_SNAP_LIMIT &&
    ASCII_WORD.test(index.codePoints[start] ?? "") &&
    ASCII_WORD.test(index.codePoints[start - 1] ?? "")
  ) {
    start -= 1;
    snap += 1;
  }
  return Math.min(pageEnd - 1, Math.max(pageStart, start));
}

/**
 * Compute the new selection span after stepping one page in `direction`.
 * Preserves the fixed anchor and supports both extending forward/backward and
 * stepping back to shrink an over-extended selection.
 */
export function planCrossPageSelection(
  current: SelectionOffsetSpan,
  targetPageSpan: SelectionOffsetSpan,
  direction: 1 | -1,
  index: VisibleTextIndex,
  maxCodePoints: number,
): CrossPageSelectionPlan | "limit" {
  if (direction === 1) {
    if (targetPageSpan.start >= current.start) {
      const desiredEnd = pickForwardExtensionEnd(index, targetPageSpan.start, targetPageSpan.end);
      const maxEnd = current.start + maxCodePoints;
      if (maxEnd <= targetPageSpan.start) return "limit";
      return { start: current.start, end: Math.min(desiredEnd, maxEnd), anchorAtEnd: false };
    }
    // Previously extended backward; stepping forward shrinks from the start toward anchor at end.
    const nextStart = Math.min(targetPageSpan.start, current.end - 1);
    return { start: nextStart, end: current.end, anchorAtEnd: true };
  }

  // direction === -1
  if (current.start < targetPageSpan.start) {
    // Previously extended forward; stepping back shrinks focus onto targetPageSpan.
    const desiredEnd = pickForwardExtensionEnd(index, targetPageSpan.start, targetPageSpan.end);
    const end = Math.min(desiredEnd, current.start + maxCodePoints);
    return { start: current.start, end: Math.max(current.start + 1, end), anchorAtEnd: false };
  }
  const desiredStart = pickBackwardExtensionStart(index, targetPageSpan.start, targetPageSpan.end);
  const minStart = current.end - maxCodePoints;
  if (minStart >= targetPageSpan.end) return "limit";
  return { start: Math.max(desiredStart, minStart), end: current.end, anchorAtEnd: true };
}

/** Apply a planned offset span back to the iframe document's native Selection. */
export function applySelectionOffsets(
  doc: Document,
  index: VisibleTextIndex,
  plan: CrossPageSelectionPlan,
): boolean {
  const selection = doc.getSelection?.();
  if (!selection) return false;
  const startPos = index.positionForOffset(plan.start, "start");
  const endPos = index.positionForOffset(plan.end, "end");
  if (!startPos || !endPos) return false;

  const anchor = plan.anchorAtEnd ? endPos : startPos;
  const focus = plan.anchorAtEnd ? startPos : endPos;
  if (typeof selection.setBaseAndExtent === "function") {
    try {
      selection.setBaseAndExtent(anchor.node, anchor.rawOffset, focus.node, focus.rawOffset);
      return !selection.isCollapsed;
    } catch {
      // Fall through to standard Range application.
    }
  }
  try {
    const range = doc.createRange();
    range.setStart(startPos.node, startPos.rawOffset);
    range.setEnd(endPos.node, endPos.rawOffset);
    selection.removeAllRanges();
    selection.addRange(range);
    return !selection.isCollapsed;
  } catch {
    return false;
  }
}

/**
 * Collect visible highlight rects and the movable teardrop handle anchor on the
 * current page viewport. Used to render a reliable host-layer highlight + drag
 * handle when Android Chromium WebView drops native touch handles after a
 * programmatic page turn (#33).
 */
export function collectVisibleSelectionVisual(
  doc: Document,
  viewer: HTMLElement,
  index: VisibleTextIndex,
  span: SelectionOffsetSpan,
  anchorAtEnd: boolean,
): CrossPageSelectionVisual | null {
  const viewport = visibleViewportRect(doc, viewer);
  if (!viewport) return null;
  const startPos = index.positionForOffset(span.start, "start");
  const endPos = index.positionForOffset(span.end, "end");
  if (!startPos || !endPos) return null;

  let rawRects: DOMRectReadOnly[];
  try {
    const range = doc.createRange();
    range.setStart(startPos.node, startPos.rawOffset);
    range.setEnd(endPos.node, endPos.rawOffset);
    rawRects = usableRects(range.getClientRects?.());
  } catch {
    return null;
  }

  const tol = 0.5;
  const visible: SelectionRectBox[] = [];
  for (const r of rawRects) {
    if (
      r.right > viewport.left + tol &&
      r.left < viewport.right - tol &&
      r.bottom > viewport.top + tol &&
      r.top < viewport.bottom - tol
    ) {
      visible.push({
        left: Math.max(viewport.left, r.left),
        top: Math.max(viewport.top, r.top),
        right: Math.min(viewport.right, r.right),
        bottom: Math.min(viewport.bottom, r.bottom),
      });
    }
  }
  if (visible.length === 0) return null;

  const anchorRect = anchorAtEnd ? visible[0] : visible[visible.length - 1];
  return {
    rects: visible,
    handle: {
      x: anchorAtEnd ? anchorRect.left : anchorRect.right,
      y: anchorRect.bottom,
      edge: anchorAtEnd ? "start" : "end",
    },
  };
}

type CaretHitDocument = Document & {
  caretPositionFromPoint?: (x: number, y: number) => { offsetNode: Node; offset: number } | null;
  caretRangeFromPoint?: (x: number, y: number) => Range | null;
};

/**
 * Map an iframe viewport point (from dragging our teardrop handle) to a
 * normalized character offset in `index`. Clamps to the viewer box so dragging
 * into page margins still tracks smoothly along the nearest line.
 */
export function resolveCaretOffsetAtPoint(
  doc: Document,
  viewer: HTMLElement,
  index: VisibleTextIndex,
  iframeX: number,
  iframeY: number,
): number | null {
  const viewport = visibleViewportRect(doc, viewer);
  if (!viewport) return null;
  const clampedX = Math.max(viewport.left + 2, Math.min(viewport.right - 2, iframeX));
  const clampedY = Math.max(viewport.top + 2, Math.min(viewport.bottom - 2, iframeY));
  const caretDoc = doc as CaretHitDocument;

  const resolveAt = (x: number, y: number): number | null => {
    let node: Node | null = null;
    let offset = 0;
    const pos = caretDoc.caretPositionFromPoint?.(x, y);
    if (pos) {
      node = pos.offsetNode;
      offset = pos.offset;
    } else {
      const range = caretDoc.caretRangeFromPoint?.(x, y);
      if (range) {
        node = range.startContainer;
        offset = range.startOffset;
      }
    }
    if (!node || !viewer.contains(node)) return null;
    if (node.nodeType === 3) {
      return index.offsetForNode(node as Text, offset);
    }
    if (node.nodeType === 1 && node !== viewer) {
      return index.offsetForElementBoundary(node as Element, offset);
    }
    return null;
  };

  // Probe the exact point first; when dragging in blank margin beside a short line,
  // step inward left first (avoiding jumping across a two-page center gutter), then right.
  const direct = resolveAt(clampedX, clampedY);
  if (direct !== null) return direct;
  for (const dx of [-16, -40, -80, 16, 40]) {
    const px = Math.max(viewport.left + 2, Math.min(viewport.right - 2, clampedX + dx));
    const hit = resolveAt(px, clampedY);
    if (hit !== null) return hit;
  }
  return null;
}

const NEAR_PAGE_END_HEIGHT_RATIO = 0.72;
const NEAR_PAGE_END_TRAILING_CHARS = 25;

/**
 * Detect whether the user's current selection reaches near the bottom/end of the
 * visible page — the natural intent signal to surface the contextual
 * "Extend to next page" cue without cluttering ordinary mid-page selections.
 */
export function isSelectionNearPageEnd(
  doc: Document,
  viewer: HTMLElement,
  index: VisibleTextIndex,
  progression: PageProgression,
  endTextOffset: number,
  terminalRect: SelectionRectBox,
): boolean {
  const viewport = visibleViewportRect(doc, viewer);
  if (!viewport) return false;
  const height = viewport.bottom - viewport.top;
  if (terminalRect.bottom >= viewport.top + height * NEAR_PAGE_END_HEIGHT_RATIO) {
    return true;
  }
  // Short pages (e.g. a few lines above an illustration or page break): check remaining visible chars.
  const pageSpan = findVisiblePageTextSpan(doc, viewer, index, progression);
  if (!pageSpan) return false;
  return pageSpan.end - endTextOffset <= NEAR_PAGE_END_TRAILING_CHARS;
}

