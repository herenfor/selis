import type { VisibleTextIndex } from "./textAnchor";

const BLOCK_TAGS = new Set([
  "address", "article", "aside", "blockquote", "body", "caption", "dd", "div", "dl",
  "dt", "figcaption", "figure", "footer", "form", "h1", "h2", "h3", "h4", "h5", "h6",
  "header", "hr", "li", "main", "nav", "ol", "p", "pre", "section", "table", "tbody",
  "td", "tfoot", "th", "thead", "tr", "ul",
]);

export interface TtsNodeSpan {
  readonly node: Text;
  readonly start: number;
  readonly end: number;
}

export interface TtsChapterTextMap {
  readonly text: string;
  readonly spans: readonly TtsNodeSpan[];
  readonly nodeToSpan: ReadonlyMap<Text, TtsNodeSpan>;
}

function isRubyAnnotationNode(node: Node): boolean {
  let cursor = node.parentElement;
  while (cursor) {
    const tag = cursor.tagName.toLowerCase();
    if (tag === "rt" || tag === "rp") return true;
    cursor = cursor.parentElement;
  }
  return false;
}

function nearestBlockElement(node: Node): Element | null {
  let cursor = node.parentElement;
  while (cursor) {
    if (BLOCK_TAGS.has(cursor.tagName.toLowerCase())) return cursor;
    cursor = cursor.parentElement;
  }
  return null;
}

/**
 * Build a flat display-text map from an already-constructed `VisibleTextIndex`,
 * skipping `<rt>`/`<rp>` ruby glosses and inserting `\n` across block boundaries.
 */
export function buildTtsChapterTextMap(index: VisibleTextIndex): TtsChapterTextMap {
  const parts: string[] = [];
  const spans: TtsNodeSpan[] = [];
  const nodeToSpan = new Map<Text, TtsNodeSpan>();
  let offset = 0;
  let lastBlock: Element | null = null;

  for (const item of index.nodes) {
    const node = item.node;
    if (node.isConnected === false || isRubyAnnotationNode(node)) continue;
    const raw = node.data;
    if (!raw) continue;
    const block = nearestBlockElement(node);
    if (spans.length > 0 && block !== lastBlock) {
      parts.push("\n");
      offset += 1;
    }
    const start = offset;
    const end = start + raw.length;
    parts.push(raw);
    const span: TtsNodeSpan = { node, start, end };
    spans.push(span);
    nodeToSpan.set(node, span);
    offset = end;
    lastBlock = block;
  }

  return { text: parts.join(""), spans, nodeToSpan };
}

/** Map a UTF-16 offset range from `TtsChapterTextMap` back into a live DOM Range. */
export function buildTtsRange(
  doc: Document,
  map: TtsChapterTextMap,
  startOffset: number,
  endOffset: number,
): Range | null {
  if (map.spans.length === 0 || endOffset <= startOffset) return null;
  let startNode: Text | null = null;
  let startLocal = 0;
  let endNode: Text | null = null;
  let endLocal = 0;

  for (const span of map.spans) {
    if (!startNode && span.end > startOffset) {
      startNode = span.node;
      startLocal = Math.max(0, Math.min(span.node.data.length, startOffset - span.start));
    }
    if (span.start < endOffset && span.end >= endOffset) {
      endNode = span.node;
      endLocal = Math.max(0, Math.min(span.node.data.length, endOffset - span.start));
      break;
    }
    if (span.start < endOffset) {
      endNode = span.node;
      endLocal = span.node.data.length;
    }
  }

  if (!startNode || !endNode || startNode.isConnected === false || endNode.isConnected === false) return null;
  try {
    const range = doc.createRange();
    range.setStart(startNode, startLocal);
    range.setEnd(endNode, endLocal);
    return range;
  } catch {
    return null;
  }
}

/** Resolve the reader's current visible text anchor into a UTF-16 offset in `map`. */
export function resolveVisibleTtsOffset(
  index: VisibleTextIndex,
  map: TtsChapterTextMap,
  anchorTextOffset: number | null | undefined,
): number {
  if (anchorTextOffset === null || anchorTextOffset === undefined || anchorTextOffset <= 0) {
    return 0;
  }
  const pos = index.positionForOffset(anchorTextOffset, "start");
  if (!pos) return 0;
  const span = map.nodeToSpan.get(pos.node);
  if (span) {
    return Math.min(span.end, span.start + Math.max(0, pos.rawOffset));
  }
  // Anchor fell inside ruby/skipped node: find the nearest following indexed node.
  const idx = index.nodes.findIndex((item) => item.node === pos.node);
  if (idx >= 0) {
    for (let i = idx + 1; i < index.nodes.length; i += 1) {
      const nextSpan = map.nodeToSpan.get(index.nodes[i].node);
      if (nextSpan) return nextSpan.start;
    }
  }
  return 0;
}
