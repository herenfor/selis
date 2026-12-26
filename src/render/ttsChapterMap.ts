import type { TtsReadOptions, TtsRubyMode, TtsSpokenReplacement } from "../core/tts/types";
import { isFootnoteLink } from "./footnotes";
import type { VisibleTextIndex } from "./textAnchor";

const BLOCK_TAGS = new Set([
  "address", "article", "aside", "blockquote", "body", "caption", "dd", "div", "dl",
  "dt", "figcaption", "figure", "footer", "form", "h1", "h2", "h3", "h4", "h5", "h6",
  "header", "hr", "li", "main", "nav", "ol", "p", "pre", "section", "table", "tbody",
  "td", "tfoot", "th", "thead", "tr", "ul",
]);

const FOOTNOTE_MARKER_TEXT_RE = /^[\s[\]()（）【】*†‡§#0-9①-⑳⑴-⑿注註]+$/;
const KANA_RE = /[\u3040-\u30ff\u31f0-\u31ff]/;
const PURE_KANA_OR_PUNCT_RE = /^[\u3040-\u30ff\u31f0-\u31ff\u3000-\u303f\u30fc\s・･\-ー]+$/;

export interface TtsNodeSpan {
  readonly node: Text;
  readonly start: number;
  readonly end: number;
}

export interface TtsChapterTextMap {
  readonly text: string;
  readonly spans: readonly TtsNodeSpan[];
  readonly nodeToSpan: ReadonlyMap<Text, TtsNodeSpan>;
  readonly replacements: readonly TtsSpokenReplacement[];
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

function nearestRubyElement(node: Node): Element | null {
  let cursor = node.parentElement;
  while (cursor) {
    if (cursor.tagName.toLowerCase() === "ruby") return cursor;
    cursor = cursor.parentElement;
  }
  return null;
}

function isFootnoteContainer(el: Element): boolean {
  const tag = el.tagName.toLowerCase();
  const epubType = (el.getAttribute("epub:type") ?? "").toLowerCase();
  const role = (el.getAttribute("role") ?? "").toLowerCase();
  if (
    epubType.includes("footnote") ||
    epubType.includes("endnote") ||
    epubType.includes("rearnote") ||
    role === "doc-footnote" ||
    role === "doc-endnotes" ||
    role === "doc-endnote"
  ) {
    return true;
  }
  if (el.classList.contains("duokan-footnote-content") || el.classList.contains("zhangyue-footnote-content")) {
    return true;
  }
  // LK / script.js convention: `<note>` wraps inline `<sup><a>` plus `<aside>` note body.
  if (tag === "aside" && el.closest("note") !== null) {
    return true;
  }
  return false;
}

function isFootnoteNode(node: Node): boolean {
  let cursor = node.parentElement;
  while (cursor) {
    const tag = cursor.tagName.toLowerCase();
    if (tag === "a" && isFootnoteLink(cursor as HTMLAnchorElement)) {
      return true;
    }
    if (isFootnoteContainer(cursor)) {
      return true;
    }
    if (tag === "sup") {
      const supText = (cursor.textContent ?? "").trim();
      if (supText.length > 0 && supText.length <= 8 && FOOTNOTE_MARKER_TEXT_RE.test(supText)) {
        return true;
      }
    }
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

function extractRubyAnnotationText(rubyEl: Element): string {
  const parts: string[] = [];
  for (const rt of Array.from(rubyEl.querySelectorAll("rt"))) {
    const txt = (rt.textContent ?? "").trim();
    if (txt) parts.push(txt);
  }
  return parts.join("");
}

function shouldSpeakRubyInsteadOfBase(
  rubyMode: TtsRubyMode,
  rtText: string,
  chapterIsJapanese: boolean,
): boolean {
  if (!rtText) return false;
  if (rubyMode === "base") return false;
  if (rubyMode === "ruby") return true;
  // Auto mode: speak Japanese kana furigana on Japanese text so names & special
  // readings pronounce accurately; keep base text on Chinese books (where <rt>
  // is commonly an English word, gloss, or comedic subtitle).
  return chapterIsJapanese && KANA_RE.test(rtText) && PURE_KANA_OR_PUNCT_RE.test(rtText);
}

/**
 * Build a flat display-text map from an already-constructed `VisibleTextIndex`:
 * - Always skips `<rt>`/`<rp>` from the visible text stream so base text never doubles.
 * - Optionally skips footnote reference markers and footnote bodies (`skipFootnotes`).
 * - Records spoken replacements for `<ruby>` elements according to `rubyMode`
 *   while preserving exact DOM highlight ranges on the base text.
 */
export function buildTtsChapterTextMap(
  index: VisibleTextIndex,
  options?: TtsReadOptions & { lang?: string },
): TtsChapterTextMap {
  const skipFootnotes = options?.skipFootnotes !== false;
  const rubyMode: TtsRubyMode = options?.rubyMode ?? "auto";
  const langLower = (options?.lang ?? "").trim().toLowerCase();

  const parts: string[] = [];
  const spans: TtsNodeSpan[] = [];
  const nodeToSpan = new Map<Text, TtsNodeSpan>();
  const rubyRanges = new Map<Element, { start: number; end: number }>();

  let offset = 0;
  let lastBlock: Element | null = null;

  for (const item of index.nodes) {
    const node = item.node;
    if (node.isConnected === false || isRubyAnnotationNode(node)) continue;
    if (skipFootnotes && isFootnoteNode(node)) continue;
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

    const rubyEl = nearestRubyElement(node);
    if (rubyEl) {
      const existing = rubyRanges.get(rubyEl);
      if (existing) {
        existing.end = end;
      } else {
        rubyRanges.set(rubyEl, { start, end });
      }
    }

    offset = end;
    lastBlock = block;
  }

  const text = parts.join("");
  const chapterIsJapanese =
    langLower.startsWith("ja") || (!langLower.startsWith("zh") && KANA_RE.test(text));

  const replacements: TtsSpokenReplacement[] = [];
  for (const [rubyEl, range] of rubyRanges.entries()) {
    const rtText = extractRubyAnnotationText(rubyEl);
    if (shouldSpeakRubyInsteadOfBase(rubyMode, rtText, chapterIsJapanese)) {
      replacements.push({
        startOffset: range.start,
        endOffset: range.end,
        spoken: rtText,
      });
    }
  }
  replacements.sort((a, b) => a.startOffset - b.startOffset);

  return { text, spans, nodeToSpan, replacements };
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
  const idx = index.nodes.findIndex((item) => item.node === pos.node);
  if (idx >= 0) {
    for (let i = idx + 1; i < index.nodes.length; i += 1) {
      const nextSpan = map.nodeToSpan.get(index.nodes[i].node);
      if (nextSpan) return nextSpan.start;
    }
  }
  return 0;
}
