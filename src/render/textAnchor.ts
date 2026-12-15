/**
 * Content-text anchors are deliberately independent of pagination.  This
 * module only observes the chapter DOM and maps normalized text positions to
 * text nodes; it never writes DOM/style values or changes layout.
 */
import { RUBY_ANNOTATION_SELECTOR } from "../core/rubyText";
import { projectRubyQuote, type RubyQuote, type SourceTextSlice } from "./rubyQuote";
import type { NodeProjection } from "./textProjection/nodeProjection";

export const MAX_ANCHOR_SNIPPET_CODE_POINTS = 32;
export const MAX_ANCHOR_TEXT_OFFSET = Number.MAX_SAFE_INTEGER;

export interface TextAnchorData {
  textOffset: number | null;
  textSnippet: string | null;
  /** Transient search/chunk coordinates. Saved reader positions use DOM coordinates. */
  textCoordinates?: "corpus";
}

/** A persisted text range used by annotations (end is exclusive). */
export interface TextRangeAnchorData {
  startTextOffset: number;
  endTextOffset: number;
  startTextSnippet: string | null;
  endTextSnippet: string | null;
}

export interface TextSelectionPayload extends TextRangeAnchorData {
  /** Immediate display text; default copy uses this. */
  selectedText: string;
  /**
   * Canonical original quote for notes. It is absent only for legacy/identity
   * hosts that cannot produce it.
   */
  originalSelectedText?: string;
  rubyQuote?: RubyQuote;
  rect: { left: number; top: number; right: number; bottom: number };
}

export interface TextNodePosition {
  node: Text;
  /** DOM Range offsets are UTF-16 code units. */
  rawOffset: number;
}

/** Read-only projection source supplied by the owning document session. */
export interface TextNodeProjectionSource {
  projectionForNode(node: Text): NodeProjection | undefined;
}

export interface IndexedTextNode {
  readonly node: Text;
  readonly start: number;
  readonly end: number;
  /** UTF-16 offset for each normalized Unicode code point. */
  readonly rawStarts: readonly number[];
  readonly rawEnds: readonly number[];
  readonly rawEnd: number;
  /** Present only when the DOM node currently carries a projected display string. */
  readonly projection?: NodeProjection;
}

const WHITESPACE = /\p{White_Space}/u;

function isWhitespace(value: string): boolean {
  return WHITESPACE.test(value);
}

/** The stable persisted representation: Unicode code points, no whitespace. */
export function normalizeAnchorText(value: string): string {
  return Array.from(value).filter((codePoint) => !isWhitespace(codePoint)).join("");
}

export function codePointLength(value: string): number {
  return Array.from(value).length;
}

function validOffset(value: unknown): value is number {
  return (
    typeof value === "number" &&
    Number.isSafeInteger(value) &&
    value >= 0 &&
    value <= MAX_ANCHOR_TEXT_OFFSET
  );
}

function validSnippet(value: unknown): value is string {
  return (
    typeof value === "string" &&
    value.length > 0 &&
    codePointLength(value) <= MAX_ANCHOR_SNIPPET_CODE_POINTS &&
    normalizeAnchorText(value) === value
  );
}

/**
 * Old JSON may omit these optional keys. New writes use null, while invalid
 * values are discarded as a pair so a hostile snippet cannot affect recovery.
 */
export function sanitizePersistedTextAnchor(value: unknown): TextAnchorData {
  const input = value && typeof value === "object" ? (value as Record<string, unknown>) : {};
  const textOffset = input.textOffset;
  const textSnippet = input.textSnippet;
  if (textOffset === undefined && textSnippet === undefined) {
    return { textOffset: null, textSnippet: null };
  }
  if (textOffset !== null && !validOffset(textOffset)) {
    return { textOffset: null, textSnippet: null };
  }
  if (textSnippet !== null && !validSnippet(textSnippet)) {
    return { textOffset: null, textSnippet: null };
  }
  if (textOffset === null && textSnippet !== null) {
    return { textOffset: null, textSnippet: null };
  }
  return {
    textOffset: textOffset === undefined || textOffset === null ? null : textOffset,
    textSnippet: textSnippet === undefined || textSnippet === null ? null : textSnippet,
  };
}

export function isExplicitFootnote(element: Element): boolean {
  if (element.closest("note aside, aside[epub\\:type~='footnote']")) return true;
  const epubType = element.getAttribute("epub:type") ?? "";
  return /(?:^|\s)footnote(?:\s|$)/i.test(epubType);
}

/** Structural visibility shared by provisional chapter scans and measured anchors. */
export function isStructurallyHiddenElement(element: Element): boolean {
  const tag = element.tagName.toLowerCase();
  return (
    tag === "script" ||
    tag === "style" ||
    element.hasAttribute("hidden") ||
    element.getAttribute("aria-hidden")?.trim().toLowerCase() === "true" ||
    isExplicitFootnote(element)
  );
}

export function hasStructurallyExcludedAncestor(node: Node): boolean {
  let current = node.parentElement;
  while (current) {
    if (isStructurallyHiddenElement(current)) return true;
    current = current.parentElement;
  }
  return false;
}

function isVisibleTextNode(
  node: Text,
  doc: Document,
  hiddenCache: WeakMap<Element, boolean>,
  includeWhitespaceOnly = false,
): boolean {
  if (!node.data) return false;
  if (!includeWhitespaceOnly && normalizeAnchorText(node.data) === "") return false;
  let current = node.parentElement;
  while (current) {
    const cached = hiddenCache.get(current);
    if (cached === true) return false;
    if (cached === undefined) {
      let hidden = isStructurallyHiddenElement(current);
      if (!hidden) {
        try {
          const computed = doc.defaultView?.getComputedStyle(current);
          hidden =
            computed?.display === "none" ||
            computed?.visibility === "hidden" ||
            computed?.visibility === "collapse";
        } catch {
          // A detached/old document is handled by the paginator lifecycle.
        }
      }
      hiddenCache.set(current, hidden);
      if (hidden) return false;
    }
    current = current.parentElement;
  }
  return true;
}

const COPY_BLOCK_TAGS = new Set([
  "address", "article", "aside", "blockquote", "body", "caption", "dd", "div", "dl",
  "dt", "figcaption", "figure", "footer", "form", "h1", "h2", "h3", "h4", "h5", "h6",
  "header", "hr", "li", "main", "nav", "ol", "p", "pre", "section", "table", "tbody",
  "td", "tfoot", "th", "thead", "tr", "ul",
]);

function nearestCopyBlock(node: Node): Element | null {
  let current = node.parentElement;
  while (current) {
    if (COPY_BLOCK_TAGS.has(current.tagName.toLowerCase())) return current;
    current = current.parentElement;
  }
  return null;
}

export class VisibleTextIndex {
  readonly text: string;
  readonly codePoints: string[];
  readonly totalChars: number;
  readonly mediaUnits: number;
  readonly nodes: readonly IndexedTextNode[];
  private readonly sourceTextNodes: readonly Text[];
  private readonly nodeMap: Map<Text, IndexedTextNode>;
  private readonly elementIndexMap: Map<Element, number>;

  constructor(
    nodes: IndexedTextNode[],
    text: string,
    mediaUnits = 0,
    elementIndexMap: Map<Element, number> = new Map(),
    sourceTextNodes: readonly Text[] = nodes.map((item) => item.node),
  ) {
    this.nodes = nodes;
    this.sourceTextNodes = sourceTextNodes;
    this.nodeMap = new Map(nodes.map((item) => [item.node, item]));
    this.text = text;
    this.codePoints = Array.from(text);
    this.totalChars = this.codePoints.length;
    this.mediaUnits = mediaUnits;
    this.elementIndexMap = elementIndexMap;
  }

  elementIndex(el: Element, fallbackViewer?: HTMLElement): number {
    const cached = this.elementIndexMap.get(el);
    if (cached !== undefined) return cached;
    if (fallbackViewer && typeof fallbackViewer.querySelectorAll === "function") {
      const all = Array.from(fallbackViewer.querySelectorAll("*:not([data-reader-page-gap])"));
      return all.indexOf(el as HTMLElement);
    }
    return -1;
  }

  private offsetForOriginalRaw(item: IndexedTextNode, rawOffset: number): number {
    const raw = Math.max(0, Math.min(item.rawEnd, Math.floor(rawOffset)));
    for (let i = 0; i < item.rawStarts.length; i++) {
      // A defensive caller could hand us an offset in the middle of a
      // surrogate pair. Map it to the code point boundary before that pair;
      // persisted positions never split a Unicode character.
      if (raw <= item.rawStarts[i] || raw < item.rawEnds[i]) return item.start + i;
    }
    return item.end;
  }

  offsetForNode(node: Node, rawOffset: number, bias: "start" | "end" = "start"): number | null {
    if (node.nodeType !== 3) return null;
    const item = this.nodeMap.get(node as Text);
    if (!item || !Number.isFinite(rawOffset)) return null;
    const sourceRaw = item.projection
      ? item.projection.toSource(rawOffset, bias)
      : rawOffset;
    return this.offsetForOriginalRaw(item, sourceRaw);
  }

  /**
   * Normalized offsets where each target begins: the start of the first
   * indexed text at or after it in document order (the total when none
   * follows), so an empty `<a id>` before a heading resolves to the heading
   * text. One document-order walk for all targets, no layout: the result does
   * not change with font size or columns.
   */
  offsetsBeforeNodes(targets: readonly Node[]): number[] {
    const result = targets.map(() => this.totalChars);
    const wanted = new Map<Node, number[]>();
    targets.forEach((target, i) => wanted.set(target, [...(wanted.get(target) ?? []), i]));
    const root = targets[0]?.ownerDocument?.documentElement;
    if (!root || this.nodes.length === 0) return result;
    let waiting: number[] = [];
    const stack: Node[] = [root];
    while (stack.length > 0 && (wanted.size > 0 || waiting.length > 0)) {
      const node = stack.pop()!;
      const hit = wanted.get(node);
      if (hit) { waiting.push(...hit); wanted.delete(node); }
      const item = node.nodeType === 3 ? this.nodeMap.get(node as Text) : undefined;
      if (item && waiting.length > 0) {
        for (const i of waiting) result[i] = item.start;
        waiting = [];
      }
      for (let child = node.lastChild; child; child = child.previousSibling) stack.push(child);
    }
    return result;
  }

  /**
   * Offset of an element-type caret boundary (`node`, child index `offset`),
   * e.g. `(p, index of <br>)` when a point lies right of a `<br>`-broken line
   * or on its blank line. Resolved only inside `node`: the first indexed text
   * after the boundary, else the end of the last one before it. A block with
   * no indexed text of its own (an empty paragraph) gives null, so a caret
   * never borrows text from a neighbouring block or page.
   */
  offsetForElementBoundary(node: Node, offset: number, maxSteps = 512): number | null {
    if (node.nodeType !== 1 || !Number.isSafeInteger(offset) || offset < 0 || offset > node.childNodes.length) return null;
    const indexed = (candidate: Node) => candidate.nodeType === 3 ? this.nodeMap.get(candidate as Text) : undefined;
    let steps = 0;
    // Forward, pre-order, never leaving `node`.
    const next = (from: Node, descend: boolean): Node | null => {
      if (descend && from.firstChild) return from.firstChild;
      for (let cursor: Node | null = from; cursor && cursor !== node; cursor = cursor.parentNode) {
        if (cursor.nextSibling) return cursor.nextSibling;
      }
      return null;
    };
    for (let cursor: Node | null = node.childNodes[offset] ?? null; cursor && steps < maxSteps; steps++, cursor = next(cursor, true)) {
      const item = indexed(cursor);
      if (item) return item.start;
    }
    // Backward, reverse pre-order (deepest last descendant first), never leaving `node`.
    const last = (from: Node): Node => { let cursor = from; while (cursor.lastChild) cursor = cursor.lastChild; return cursor; };
    const previous = (from: Node): Node | null => {
      if (from === node) return null;
      if (from.previousSibling) return last(from.previousSibling);
      return from.parentNode === node ? null : from.parentNode;
    };
    for (let cursor: Node | null = offset > 0 ? last(node.childNodes[offset - 1]) : null; cursor && steps < maxSteps; steps++, cursor = previous(cursor)) {
      const item = indexed(cursor);
      if (item) return item.end;
    }
    return null;
  }

  positionForOffset(offset: number, bias: "start" | "end" = "start"): TextNodePosition | null {
    if (!validOffset(offset) || offset > this.totalChars || this.nodes.length === 0) return null;
    const item = this.nodes.find((candidate) => offset >= candidate.start && offset < candidate.end)
      ?? (offset === this.totalChars ? this.nodes.at(-1) : undefined);
    if (!item) return null;
    const local = offset - item.start;
    const sourceRaw = offset === item.end
      ? item.rawEnd
      : item.rawStarts[local] ?? item.rawEnd;
    const rawOffset = item.projection ? item.projection.toDisplay(sourceRaw, bias) : sourceRaw;
    return { node: item.node, rawOffset };
  }

  /** Convert any Range boundary (text node or element node) to our normalized offset. */
  offsetForBoundary(
    doc: Document,
    node: Node,
    rawOffset: number,
    bias: "start" | "end" = "start",
  ): number | null {
    if (!validOffset(rawOffset) || !this.nodes.length) return null;
    if (node.nodeType === 3) return this.offsetForNode(node, rawOffset, bias);
    if (!Number.isSafeInteger(rawOffset) || rawOffset < 0) return null;
    try {
      const boundary = doc.createRange();
      boundary.setStart(node, Math.min(rawOffset, node.nodeType === 1 ? node.childNodes.length : rawOffset));
      boundary.collapse(true);
      let normalizedOffset = 0;
      for (const item of this.nodes) {
        const itemEnd = doc.createRange();
        // The comparison is against the live DOM, which may be projected.
        itemEnd.setStart(item.node, item.projection ? item.node.data.length : item.rawEnd);
        itemEnd.collapse(true);
        const startToStart = doc.defaultView?.Range.START_TO_START ?? 0;
        if (itemEnd.compareBoundaryPoints(startToStart, boundary) <= 0) {
          normalizedOffset = item.end;
          continue;
        }
        break;
      }
      return normalizedOffset;
    } catch {
      return null;
    }
  }

  /** Build a DOM Range from normalized offsets without inserting marker nodes. */
  rangeForOffsets(doc: Document, start: number, end: number): Range | null {
    if (!validOffset(start) || !validOffset(end) || end <= start || end > this.totalChars) return null;
    const from = this.positionForOffset(start, "start");
    const to = this.positionForOffset(end, "end");
    if (!from || !to) return null;
    try {
      const range = doc.createRange();
      range.setStart(from.node, from.rawOffset);
      range.setEnd(to.node, to.rawOffset);
      return range;
    } catch {
      return null;
    }
  }

  /**
   * Original raw text for a canonical range. Canonical offsets stay
   * whitespace-free; this method walks only intersecting source nodes and
   * slices their original strings, preserving internal spaces/newlines.
   */
  originalTextForOffsets(start: number, end: number): string | null {
    return this.sourceSlicesForOffsets(start, end)?.map(({ text }) => text).join("") || null;
  }

  sourceSlicesForOffsets(start: number, end: number): SourceTextSlice[] | null {
    if (
      !validOffset(start) ||
      !validOffset(end) ||
      end <= start ||
      end > this.totalChars
    ) {
      return null;
    }
    const startItem = this.nodes.find((item) => start >= item.start && start < item.end);
    const endProbe = end - 1;
    const endItem = this.nodes.find((item) => endProbe >= item.start && endProbe < item.end);
    if (!startItem || !endItem) return null;
    const startNodeIndex = this.sourceTextNodes.indexOf(startItem.node);
    const endNodeIndex = this.sourceTextNodes.indexOf(endItem.node);
    if (startNodeIndex < 0 || endNodeIndex < startNodeIndex) return null;
    const startRaw = startItem.rawStarts[start - startItem.start];
    const endRaw = endItem.rawEnds[endProbe - endItem.start];
    // These offsets belong to different Text nodes when the selection crosses markup.
    if (startRaw === undefined || endRaw === undefined) return null;

    const pieces: SourceTextSlice[] = [];
    let previousBlock: Element | null = null;
    for (let index = startNodeIndex; index <= endNodeIndex; index++) {
      const node = this.sourceTextNodes[index];
      if (!node) continue;
      const item = this.nodeMap.get(node);
      const source = item?.projection?.original ?? node.data;
      let from = index === startNodeIndex ? startRaw : 0;
      let to = index === endNodeIndex ? endRaw : source.length;
      if (to <= from) continue;
      from = Math.max(0, Math.min(from, source.length));
      to = Math.max(0, Math.min(to, source.length));
      if (to <= from) continue;
      const text = source.slice(from, to);
      if (!text) continue;
      const block = nearestCopyBlock(node);
      if (pieces.length && block !== previousBlock) pieces.push({ text: "\n" });
      pieces.push({
        text, node, offset: item && this.offsetForOriginalRaw(item, from),
        complete: !!item && from <= item.rawStarts[0] && to >= item.rawEnds[item.rawEnds.length - 1],
      });
      previousBlock = block;
    }
    return pieces.length ? pieces : null;
  }

  snippetAt(offset: number): string | null {
    if (!validOffset(offset) || offset >= this.totalChars) return null;
    return this.codePoints.slice(offset, offset + MAX_ANCHOR_SNIPPET_CODE_POINTS).join("") || null;
  }

  snippetBefore(offset: number): string | null {
    if (!validOffset(offset) || offset <= 0 || offset > this.totalChars) return null;
    return this.codePoints
      .slice(Math.max(0, offset - MAX_ANCHOR_SNIPPET_CODE_POINTS), offset)
      .join("") || null;
  }

  get textNodes(): ReadonlyArray<Text> {
    return this.nodes.map((item) => item.node);
  }

  collectTextRanges(doc: Document): Range[] {
    const ranges: Range[] = [];
    for (const item of this.nodes) {
      try {
        const range = doc.createRange();
        range.selectNodeContents(item.node);
        ranges.push(range);
      } catch {
        // ignore
      }
    }
    return ranges;
  }
}

interface RubySearchIndex {
  points: string[];
  spans: Array<{ entry: IndexedTextNode; start: number; end: number }>;
}

const rubyIndexes = new WeakMap<VisibleTextIndex, RubySearchIndex | null>();

/** Search and chunk offsets omit ruby readings; the live anchor index retains them. */
export function rubySearchIndex(index: VisibleTextIndex): RubySearchIndex | null {
  const cached = rubyIndexes.get(index);
  if (cached !== undefined) return cached;
  const entries = index.nodes.filter(({ node }) => !node.parentElement?.closest(RUBY_ANNOTATION_SELECTOR));
  if (entries.length === index.nodes.length) {
    rubyIndexes.set(index, null);
    return null;
  }
  const points: string[] = [];
  const spans = entries.map((entry) => {
    const start = points.length;
    for (let i = entry.start; i < entry.end; i++) points.push(index.codePoints[i]);
    return { entry, start, end: points.length };
  });
  const result = { points, spans };
  rubyIndexes.set(index, result);
  return result;
}

function matchesEnding(haystack: readonly string[], needle: readonly string[], end: number): boolean {
  if (end < needle.length || end > haystack.length) return false;
  const start = end - needle.length;
  for (let i = 0; i < needle.length; i++) if (haystack[start + i] !== needle[i]) return false;
  return true;
}

/** Resolve an annotation range, preferring the full selected text when present. */
export function resolveTextRangeOffsets(
  index: VisibleTextIndex,
  anchor: TextRangeAnchorData,
  selectedText?: string
): { start: number; end: number } | null {
  if (
    !validOffset(anchor.startTextOffset) ||
    !validOffset(anchor.endTextOffset) ||
    anchor.endTextOffset <= anchor.startTextOffset
  ) return null;
  const selected = selectedText ? normalizeAnchorText(selectedText) : "";
  const endNeedle = anchor.endTextSnippet ? Array.from(anchor.endTextSnippet) : [];
  const expectedStart = Math.min(anchor.startTextOffset, index.totalChars);
  const start = anchor.startTextSnippet
    ? resolveTextAnchorOffset(index, { textOffset: anchor.startTextOffset, textSnippet: anchor.startTextSnippet })
    : expectedStart;
  if (selected) {
    const needle = Array.from(selected);
    const best = nearestSnippet(index.codePoints, needle, start ?? expectedStart, 4096);
    if (best !== null) return { start: best, end: best + needle.length };
  }
  if (start === null) return null;
  let end = anchor.endTextOffset;
  if (endNeedle.length && !matchesEnding(index.codePoints, endNeedle, end)) {
    let nearest: number | null = null;
    for (let candidate = endNeedle.length; candidate <= index.totalChars; candidate++) {
      if (!matchesEnding(index.codePoints, endNeedle, candidate)) continue;
      if (nearest === null || Math.abs(candidate - end) < Math.abs(nearest - end)) nearest = candidate;
    }
    if (nearest === null) return null;
    end = nearest;
  }
  return end > start && end <= index.totalChars ? { start, end } : null;
}

export const MAX_SELECTION_CODE_POINTS = 4096;

function rangeRect(
  range: Range,
  doc?: Document,
  viewer?: HTMLElement,
): { left: number; top: number; right: number; bottom: number } | null {
  const rects = Array.from(range.getClientRects?.() ?? []).filter((r) =>
    [r.left, r.top, r.right, r.bottom].every(Number.isFinite)
  );
  const fallback = rects.length > 0 ? null : range.getBoundingClientRect?.();
  const all = rects.length > 0 ? rects : fallback ? [fallback] : [];
  if (!all.length) return null;
  // Range client rects follow document order. Anchor the context menu to the
  // final visible fragment in the current page viewport (clipped by the iframe
  // window when TransformPageMotion expands `viewer` across multiple screens).
  const vr = viewer?.getBoundingClientRect?.();
  const winW = doc?.documentElement?.clientWidth || doc?.defaultView?.innerWidth || 0;
  const winH = doc?.documentElement?.clientHeight || doc?.defaultView?.innerHeight || 0;
  const left = vr && vr.width > 0 ? (winW > 0 ? Math.max(0, vr.left) : vr.left) : 0;
  const top = vr && vr.height > 0 ? (winH > 0 ? Math.max(0, vr.top) : vr.top) : 0;
  const right = vr && vr.width > 0 ? (winW > 0 ? Math.min(winW, vr.right) : vr.right) : 0;
  const bottom = vr && vr.height > 0 ? (winH > 0 ? Math.min(winH, vr.bottom) : vr.bottom) : 0;
  const visible = right > left && bottom > top
    ? all.filter((r) => r.right > left + 0.5 && r.left < right - 0.5 && r.bottom > top + 0.5 && r.top < bottom - 0.5)
    : [];
  const terminal = (visible.length > 0 ? visible : all).at(-1)!;
  return { left: terminal.left, top: terminal.top, right: terminal.right, bottom: terminal.bottom };
}

/** Capture a valid current-document selection as a stable normalized range. */
export function captureTextSelection(
  doc: Document,
  viewer: HTMLElement,
  index: VisibleTextIndex,
  selection = doc.getSelection?.()
): TextSelectionPayload | null {
  if (!selection || selection.rangeCount === 0 || selection.isCollapsed) return null;
  let range: Range;
  try {
    range = selection.getRangeAt(0);
  } catch {
    return null;
  }
  if (range.collapsed || !viewer.contains(range.startContainer) || !viewer.contains(range.endContainer)) return null;
  if (hasStructurallyExcludedAncestor(range.startContainer) || hasStructurallyExcludedAncestor(range.endContainer)) return null;
  // A selection can begin/end in normal text while spanning an excluded
  // aside/script in between. Do not create an ambiguous anchor in that case.
  for (const element of Array.from(viewer.querySelectorAll("*"))) {
    if (!isStructurallyHiddenElement(element)) continue;
    try {
      if (range.intersectsNode(element)) return null;
    } catch {
      return null;
    }
  }
  const start = index.offsetForBoundary(doc, range.startContainer, range.startOffset, "start");
  const end = index.offsetForBoundary(doc, range.endContainer, range.endOffset, "end");
  if (start === null || end === null || end <= start) return null;
  const selectedText = range.toString();
  if (
    !selectedText ||
    codePointLength(selectedText) > MAX_SELECTION_CODE_POINTS ||
    codePointLength(normalizeAnchorText(selectedText)) > MAX_SELECTION_CODE_POINTS
  ) return null;
  const rect = rangeRect(range, doc, viewer);
  if (!rect) return null;
  const slices = index.sourceSlicesForOffsets(start, end);
  const rubyQuote = slices ? projectRubyQuote(slices) : undefined;
  return {
    selectedText,
    originalSelectedText: slices?.map(({ text }) => text).join(""),
    ...(rubyQuote && { rubyQuote }),
    startTextOffset: start,
    endTextOffset: end,
    startTextSnippet: index.snippetAt(start),
    endTextSnippet: index.snippetBefore(end),
    rect,
  };
}

export interface CollectVisibleTextNodesOptions {
  /** Copy paths need pure-whitespace nodes for inter-node spacing; anchor paths do not. */
  includeWhitespaceOnly?: boolean;
}

/** Visible text nodes in the same walker/exclusion order used by the anchor index. */
export function collectVisibleTextNodes(
  doc: Document,
  viewer: HTMLElement,
  options: CollectVisibleTextNodesOptions = {},
): Text[] {
  // SHOW_TEXT is 4. Referencing the numeric DOM constant keeps this helper
  // usable in minimal DOM test implementations that do not expose NodeFilter.
  const walker = doc.createTreeWalker(viewer, 4);
  const nodes: Text[] = [];
  const hiddenCache = new WeakMap<Element, boolean>();
  for (let node = walker.nextNode(); node; node = walker.nextNode()) {
    const text = node as Text;
    if (!isVisibleTextNode(text, doc, hiddenCache, options.includeWhitespaceOnly === true)) continue;
    nodes.push(text);
  }
  return nodes;
}

/** Build once per valid current chapter document; callers own invalidation. */
export function buildVisibleTextIndex(
  doc: Document,
  viewer: HTMLElement,
  projectionSource?: TextNodeProjectionSource | null,
): VisibleTextIndex {
  const textNodes = collectVisibleTextNodes(doc, viewer, { includeWhitespaceOnly: true });
  const nodes: IndexedTextNode[] = [];
  const pieces: string[] = [];
  let normalizedOffset = 0;
  for (const text of textNodes) {
    const projection = projectionSource?.projectionForNode(text);
    // The live DOM may already be display text. `projection.original` is the
    // immutable source snapshot for mapping; otherwise identity is the source.
    const sourceText = projection?.original ?? text.data;
    const rawStarts: number[] = [];
    const rawEnds: number[] = [];
    let rawOffset = 0;
    let normalized = "";
    for (const codePoint of sourceText) {
      if (!isWhitespace(codePoint)) {
        rawStarts.push(rawOffset);
        rawEnds.push(rawOffset + codePoint.length);
        normalized += codePoint;
      }
      rawOffset += codePoint.length;
    }
    if (!normalized) continue;
    nodes.push({
      node: text,
      start: normalizedOffset,
      end: normalizedOffset + rawStarts.length,
      rawStarts,
      rawEnds,
      rawEnd: sourceText.length,
      projection,
    });
    normalizedOffset += rawStarts.length;
    pieces.push(normalized);
  }
  const mediaTags = new Set(["img", "video", "audio", "canvas", "svg", "object", "embed"]);
  let mediaUnits = 0;
  const allElements = viewer.querySelectorAll("*:not([data-reader-page-gap])");
  const elementIndexMap = new Map<Element, number>();
  for (let i = 0; i < allElements.length; i++) {
    const element = allElements[i];
    elementIndexMap.set(element, i);
    const tag = element.tagName.toLowerCase();
    if (!mediaTags.has(tag) || isStructurallyHiddenElement(element) || hasStructurallyExcludedAncestor(element)) continue;
    if (tag !== "svg" && element.closest("svg")) continue;
    let hidden = false;
    try {
      const computed = doc.defaultView?.getComputedStyle(element);
      hidden = computed?.display === "none" || computed?.visibility === "hidden" || computed?.visibility === "collapse";
    } catch {
      // Structural visibility remains a conservative fallback.
    }
    if (!hidden) mediaUnits++;
  }
  return new VisibleTextIndex(nodes, pieces.join(""), mediaUnits, elementIndexMap, textNodes);
}

function matchesAt(haystack: readonly string[], needle: readonly string[], start: number): boolean {
  for (let i = 0; i < needle.length; i++) {
    if (haystack[start + i] !== needle[i]) return false;
  }
  return true;
}

function nearestSnippet(points: readonly string[], needle: readonly string[], offset: number, radius = Infinity): number | null {
  const min = Math.max(0, offset - radius);
  const max = Math.min(points.length - needle.length, offset + radius);
  let nearest: number | null = null;
  for (let start = min; start <= max; start++) {
    if (!matchesAt(points, needle, start)) continue;
    if (start === offset) return start;
    if (nearest === null || Math.abs(start - offset) < Math.abs(nearest - offset)) nearest = start;
  }
  return nearest;
}

/**
 * Validate and relocate in the anchor's own coordinate space, then return
 * a DOM offset. A bounded snippet keeps relocation linear in chapter length.
 */
export function resolveTextAnchorOffset(index: VisibleTextIndex, anchor: TextAnchorData): number | null {
  const { textOffset, textSnippet } = sanitizePersistedTextAnchor(anchor);
  if (textOffset === null) return null;
  const body = anchor.textCoordinates === "corpus" ? rubySearchIndex(index) : null;
  const points = body?.points ?? index.codePoints;
  const expected = Math.min(textOffset, points.length);
  const needle = textSnippet ? Array.from(textSnippet) : null;
  const offset = needle
    ? matchesAt(points, needle, expected) ? expected : nearestSnippet(points, needle, expected)
    : textOffset <= points.length ? textOffset : null;
  if (offset === null || !body) return offset;
  const span = body.spans.find(({ end }) => offset < end);
  if (span) return span.entry.start + offset - span.start;
  // At the end of base text, don't pick a trailing reading as the next glyph.
  const end = body.spans.at(-1)?.entry.end;
  return end === undefined ? null : end < index.totalChars ? end - 1 : end;
}
