import { spineItemPath } from "../../core/book";
import { buildDocument, extractVisibleText, parseCorpusDocument, type SearchDocument } from "../../core/corpus";
import { normalizePath, resolvePath, splitHref } from "../../core/paths";
import type { SearchResult } from "../../core/search";
import { compileBookQuery, mayMatchChapter } from "../../core/searchChapterText";
import { matchesForDocument, resolveChapterHits } from "../../core/searchMatches";
import type { Book, TocNode } from "../../core/types";
import { isElement, localNameOf, type XmlElementLike, type XmlNodeLike } from "../../core/xml";

/** Hard spoiler boundary for every local text tool. */
export interface BookToolScope {
  readonly currentSpineIndex: number;
  readonly allowSpoiler?: boolean;
}

export type BookContextErrorCode = "spoiler-cutoff" | "chapter-out-of-range";

export class BookContextError extends Error {
  readonly code: BookContextErrorCode;
  constructor(code: BookContextErrorCode, message: string) {
    super(message);
    this.name = "BookContextError";
    this.code = code;
  }
}

export interface ChapterSummary {
  readonly spineIndex: number;
  readonly title: string;
  readonly linear: boolean;
}

export interface BookSearchHit {
  /** Chapter number, 0-based spine index. */
  readonly spineIndex: number;
  readonly chapterTitle: string;
  readonly snippet: string;
  /** UTF-16 offset inside the same compact plain text read_chapter_slice() serves. */
  readonly charOffset: number;
  readonly score: number;
  /** Canonical reader SearchResult produced by core/search so jumps use the exact same navigator. */
  readonly searchResult?: SearchResult;
  /** Original query string for reconstructing exact SearchResult hits from persisted citations. */
  readonly searchQuery?: string;
}

export interface ChapterSlice {
  readonly spineIndex: number;
  readonly chapterTitle: string;
  readonly text: string;
  readonly charOffset: number;
  readonly charCount: number;
  readonly truncated: boolean;
}

export interface CitationJumpDescriptor {
  readonly spineIndex: number;
  readonly chapterTitle: string;
  readonly snippet: string;
  readonly charOffset: number;
  readonly textOffset?: number;
  readonly searchQuery?: string;
  readonly searchResult?: SearchResult;
}

interface CachedChapterText {
  readonly raw: string;
  readonly compact: string;
  readonly doc: SearchDocument;
}

const chapterTextCache = new WeakMap<Book, Map<number, Promise<CachedChapterText>>>();
const EMPTY_CHAPTER: CachedChapterText = {
  raw: "",
  compact: "",
  doc: buildDocument(""),
};

function decodeBytes(data: Uint8Array): string {
  if (data.length >= 2) {
    if (data[0] === 0xff && data[1] === 0xfe) return new TextDecoder("utf-16le").decode(data.slice(2));
    if (data[0] === 0xfe && data[1] === 0xff) return new TextDecoder("utf-16be").decode(data.slice(2));
  }
  return new TextDecoder("utf-8").decode(data);
}

function decodeSafely(value: string): string {
  try {
    return decodeURIComponent(value);
  } catch {
    return value;
  }
}

function resolveTocNodePath(book: Book, href: string): string[] {
  const trimmed = href.trim();
  if (!trimmed) return [];
  const candidates: string[] = [];
  if (book.archiveReferences) {
    // resolveTocHrefs stores archive-root hrefs (often starting with "/"); try root first
    // before falling back to OPF-relative resolution for raw synthetic TOC entries.
    const rootHref = trimmed.startsWith("/") ? trimmed : `/${trimmed}`;
    const fromRoot = book.archiveReferences.resolve("", rootHref).path;
    if (fromRoot) candidates.push(fromRoot);
    const fromOpf = book.archiveReferences.resolve(book.opfPath, trimmed).path;
    if (fromOpf && fromOpf !== fromRoot) candidates.push(fromOpf);
    return candidates;
  }
  const rawPath = splitHref(trimmed).path;
  if (!rawPath) return [];
  const direct = normalizePath(rawPath);
  if (direct) candidates.push(direct);
  const decoded = normalizePath(decodeSafely(rawPath));
  if (decoded && !candidates.includes(decoded)) candidates.push(decoded);
  const fromOpf = resolvePath(book.opfPath, rawPath);
  if (fromOpf && !candidates.includes(fromOpf)) candidates.push(fromOpf);
  return candidates;
}

function tocTitleFor(book: Book, path: string): string {
  const target = book.archiveReferences ? path : normalizePath(splitHref(path).path);
  const targetDecoded = decodeSafely(target);
  const visit = (nodes: readonly TocNode[]): string | undefined => {
    for (const node of nodes) {
      if (!node.disabled && node.href) {
        const candidates = resolveTocNodePath(book, node.href);
        const matched = candidates.some((candidate) => candidate === target || decodeSafely(candidate) === targetDecoded);
        if (matched && node.label.trim()) return node.label.trim();
      }
      const nested = visit(node.children);
      if (nested) return nested;
    }
    return undefined;
  };
  const found = visit(book.toc);
  if (found) return found;
  const base = target.split("/").pop() ?? target;
  return base.replace(/\.[^.]+$/, "");
}

/** Whether a spine item is a normal readable chapter (`linear !== false`). */
export function isLinearChapter(book: Book, spineIndex: number): boolean {
  if (!Number.isInteger(spineIndex) || spineIndex < 0 || spineIndex >= book.spine.length) return false;
  return book.spine[spineIndex]?.linear !== false;
}

/** 1-based display order among readable linear chapters (0 if non-linear or out of range). */
export function linearChapterOrder(book: Book, spineIndex: number): number {
  if (!isLinearChapter(book, spineIndex)) return 0;
  let order = 0;
  for (let i = 0; i <= spineIndex; i += 1) {
    if (book.spine[i]?.linear !== false) order += 1;
  }
  return order;
}

/** Total count of readable linear chapters (`linear !== false`). */
export function linearChapterCount(book: Book): number {
  let count = 0;
  for (let i = 0; i < book.spine.length; i += 1) {
    if (book.spine[i]?.linear !== false) count += 1;
  }
  return count;
}

const AI_EXCLUDED_TAGS = new Set(["script", "style", "noscript", "template", "head"]);
const AI_BLOCK_TAGS = new Set([
  "address", "article", "aside", "blockquote", "body", "caption", "dd", "div", "dl",
  "dt", "figcaption", "figure", "footer", "form", "h1", "h2", "h3", "h4", "h5", "h6",
  "header", "hr", "li", "main", "nav", "ol", "p", "pre", "section", "table", "tbody",
  "td", "tfoot", "th", "thead", "tr", "ul",
]);

function hasHiddenAttribute(element: XmlElementLike): boolean {
  const candidate = element as XmlNodeLike & { hasAttribute?: (name: string) => boolean };
  if (typeof candidate.hasAttribute === "function") {
    if (candidate.hasAttribute("hidden")) return true;
  } else {
    for (let i = 0; i < (element.attributes?.length ?? 0); i += 1) {
      if (element.attributes?.[i]?.name.toLowerCase() === "hidden") return true;
    }
  }
  return (element.getAttribute("aria-hidden") ?? "").trim().toLowerCase() === "true";
}

function isAiExcluded(element: XmlElementLike, tag: string): boolean {
  if (AI_EXCLUDED_TAGS.has(tag)) return true;
  // Preserve <aside> notes/footnotes for AI context even when visually hidden until tapped (#68).
  if (tag === "aside") return false;
  return hasHiddenAttribute(element);
}

function collectPlainText(node: XmlNodeLike): string {
  if (node.nodeType === 3) return node.textContent ?? "";
  if (!isElement(node)) return "";
  const tag = localNameOf(node).toLowerCase();
  if (tag === "rp" || isAiExcluded(node, tag)) return "";
  let text = "";
  for (let i = 0; i < node.childNodes.length; i += 1) {
    text += collectPlainText(node.childNodes[i]);
  }
  return text;
}

/**
 * Format `<ruby>` as `base（annotation）` so AI receives both the base text and
 * furigana / gloss `<rt>` / `<rtc>` annotations without duplicate `<rp>` parens (#68).
 */
function formatRubyElement(ruby: XmlElementLike): string {
  const segments: Array<{ base: string; rt: string }> = [];
  let pendingBase = "";
  const flushBase = () => {
    if (pendingBase) {
      segments.push({ base: pendingBase, rt: "" });
      pendingBase = "";
    }
  };
  for (let i = 0; i < ruby.childNodes.length; i += 1) {
    const child = ruby.childNodes[i];
    if (child.nodeType === 3) {
      pendingBase += child.textContent ?? "";
      continue;
    }
    if (!isElement(child)) continue;
    const tag = localNameOf(child).toLowerCase();
    if (tag === "rp" || isAiExcluded(child, tag)) continue;
    if (tag === "rt" || tag === "rtc") {
      const annotation = collectPlainText(child).replace(/\s+/gu, " ").trim();
      if (pendingBase) {
        segments.push({ base: pendingBase, rt: annotation });
        pendingBase = "";
      } else if (annotation) {
        const last = segments.at(-1);
        if (last && !last.rt) {
          last.rt = annotation;
        } else if (last) {
          last.rt = `${last.rt} ${annotation}`.trim();
        } else {
          segments.push({ base: "", rt: annotation });
        }
      }
      continue;
    }
    if (tag === "rb" || tag === "rbc") {
      flushBase();
      pendingBase = collectPlainText(child);
      continue;
    }
    pendingBase += collectPlainText(child);
  }
  flushBase();
  return segments
    .map(({ base, rt }) => {
      const cleanBase = base.replace(/[ \t\r\n\u00a0]+/g, " ");
      const trimmedBase = cleanBase.trim();
      if (!rt || rt === trimmedBase) return cleanBase;
      if (!trimmedBase) return `（${rt}）`;
      return `${cleanBase.trimEnd()}（${rt}）`;
    })
    .join("");
}

/**
 * Extract AI-facing chapter plain text from a parsed XHTML/HTML document (#68):
 * preserves `<ruby>` base + `<rt>`/`<rtc>` annotations and `<aside>` notes/footnotes
 * while keeping compact newline-delimited paragraphs.
 */
export function extractAiTextFromDocument(root: XmlNodeLike): string {
  const blocks: string[] = [];
  let current = "";
  const flush = (): void => {
    const cleaned = current
      .replace(/\r\n?/g, "\n")
      .split("\n")
      .map((line) => line.replace(/[ \t\u00a0]+/g, " ").trim())
      .filter(Boolean)
      .join(" ");
    if (cleaned) blocks.push(cleaned);
    current = "";
  };
  const walk = (node: XmlNodeLike): void => {
    if (node.nodeType === 3) {
      current += node.textContent ?? "";
      return;
    }
    if (!isElement(node)) return;
    const tag = localNameOf(node).toLowerCase();
    if (isAiExcluded(node, tag)) return;
    if (tag === "ruby") {
      current += formatRubyElement(node);
      return;
    }
    if (tag === "br" || tag === "hr") {
      flush();
      return;
    }
    const block = AI_BLOCK_TAGS.has(tag);
    if (block) flush();
    for (let i = 0; i < node.childNodes.length; i += 1) {
      walk(node.childNodes[i]);
    }
    if (block) flush();
  };
  const documentElement = (root as unknown as { documentElement?: XmlNodeLike }).documentElement;
  walk(documentElement ?? root);
  flush();
  return blocks.join("\n");
}

export interface LineSliceResult {
  readonly text: string;
  readonly charOffset: number;
  readonly endOffset: number;
  readonly truncated: boolean;
}

interface TextLineSpan {
  readonly start: number;
  readonly end: number;
}

function scanLineSpans(text: string): TextLineSpan[] {
  if (!text) return [];
  const spans: TextLineSpan[] = [];
  let start = 0;
  for (let i = 0; i < text.length; i += 1) {
    if (text[i] === "\n") {
      spans.push({ start, end: i });
      start = i + 1;
    }
  }
  spans.push({ start, end: text.length });
  return spans;
}

function findLineIndexAt(spans: readonly TextLineSpan[], offset: number): number {
  if (spans.length === 0) return -1;
  const clamped = Math.max(0, Math.min(offset, spans[spans.length - 1]!.end));
  let lo = 0;
  let hi = spans.length - 1;
  while (lo < hi) {
    const mid = (lo + hi) >> 1;
    if (spans[mid]!.end < clamped) lo = mid + 1;
    else hi = mid;
  }
  return lo;
}

/**
 * Slice newline-delimited text strictly on complete line boundaries (#68):
 * never truncates mid-line and always returns at least one complete line.
 */
export function sliceCompleteLines(
  text: string,
  startOffset = 0,
  maxChars = 4000,
  options?: { readonly align?: "start" | "end" },
): LineSliceResult {
  if (!text) return { text: "", charOffset: 0, endOffset: 0, truncated: false };
  const bound = Number.isFinite(maxChars) ? Math.max(1, Math.floor(maxChars)) : 4000;
  const spans = scanLineSpans(text);
  if (spans.length === 0) return { text: "", charOffset: 0, endOffset: 0, truncated: false };

  if (options?.align === "end") {
    const lastIdx = spans.length - 1;
    let firstIdx = lastIdx;
    const endOffset = spans[lastIdx]!.end;
    while (firstIdx > 0 && endOffset - spans[firstIdx - 1]!.start <= bound) {
      firstIdx -= 1;
    }
    const charOffset = spans[firstIdx]!.start;
    return {
      text: text.slice(charOffset, endOffset),
      charOffset,
      endOffset,
      truncated: charOffset > 0 || endOffset < text.length,
    };
  }

  const safeOffset = Number.isFinite(startOffset) ? Math.max(0, Math.min(text.length, Math.floor(startOffset))) : 0;
  const firstIdx = findLineIndexAt(spans, safeOffset);
  const charOffset = spans[firstIdx]!.start;
  let lastIdx = firstIdx;
  while (lastIdx + 1 < spans.length && spans[lastIdx + 1]!.end - charOffset <= bound) {
    lastIdx += 1;
  }
  const endOffset = spans[lastIdx]!.end;
  return {
    text: text.slice(charOffset, endOffset),
    charOffset,
    endOffset,
    truncated: charOffset > 0 || endOffset < text.length,
  };
}

/**
 * Slice complete lines centered around `anchorOffset` (#68): always keeps the
 * anchor's full line intact, then adds complete surrounding lines within `maxChars`.
 */
export function sliceCompleteLinesAround(
  text: string,
  anchorOffset: number,
  maxChars = 2400,
): LineSliceResult {
  if (!text) return { text: "", charOffset: 0, endOffset: 0, truncated: false };
  const bound = Number.isFinite(maxChars) ? Math.max(1, Math.floor(maxChars)) : 2400;
  if (text.length <= bound) {
    return { text, charOffset: 0, endOffset: text.length, truncated: false };
  }
  const spans = scanLineSpans(text);
  const anchorIdx = findLineIndexAt(spans, Number.isFinite(anchorOffset) ? Math.floor(anchorOffset) : 0);
  let startIdx = anchorIdx;
  let endIdx = anchorIdx;
  const anchorLen = spans[anchorIdx]!.end - spans[anchorIdx]!.start;
  const leadTarget = Math.floor(Math.max(0, bound - anchorLen) * 0.45);

  while (startIdx > 0 && spans[anchorIdx]!.start - spans[startIdx - 1]!.start <= leadTarget) {
    startIdx -= 1;
  }
  while (endIdx + 1 < spans.length && spans[endIdx + 1]!.end - spans[startIdx]!.start <= bound) {
    endIdx += 1;
  }
  while (startIdx > 0 && spans[endIdx]!.end - spans[startIdx - 1]!.start <= bound) {
    startIdx -= 1;
  }

  const charOffset = spans[startIdx]!.start;
  const endOffset = spans[endIdx]!.end;
  return {
    text: text.slice(charOffset, endOffset),
    charOffset,
    endOffset,
    truncated: charOffset > 0 || endOffset < text.length,
  };
}

/** Compact NUL-separated extracted corpus text so raw XHTML indentation/blank lines never waste LLM tokens. */
export function compactExtractedText(raw: string): string {
  const blocks = raw
    .split("\u0000")
    .map((block) => block
      .replace(/\r\n?/g, "\n")
      .split("\n")
      .map((line) => line.replace(/[ \t\u00a0]+/g, " ").trim())
      .filter(Boolean)
      .join(" "))
    .filter(Boolean);
  return blocks.join("\n");
}

export function chapterTitleAt(book: Book, spineIndex: number): string {
  const path = spineItemPath(book, spineIndex);
  if (!path) return "";
  return tocTitleFor(book, path);
}

async function loadChapterTextEntry(book: Book, spineIndex: number): Promise<CachedChapterText> {
  const path = spineItemPath(book, spineIndex);
  if (!path) return EMPTY_CHAPTER;
  let perBook = chapterTextCache.get(book);
  if (!perBook) {
    perBook = new Map();
    chapterTextCache.set(book, perBook);
  }
  const cached = perBook.get(spineIndex);
  if (cached) return cached;
  const task = (async (): Promise<CachedChapterText> => {
    const resource = book.resources.get(path);
    if (!resource) return EMPTY_CHAPTER;
    if (resource.loaded === false) {
      try {
        await book.ensureResources?.([path]);
      } catch {
        return EMPTY_CHAPTER;
      }
    }
    const loaded = book.resources.get(path);
    if (!loaded?.data || loaded.data.byteLength === 0) return EMPTY_CHAPTER;
    const source = decodeBytes(loaded.data);
    try {
      const parsed = await parseCorpusDocument(source);
      const raw = extractVisibleText(parsed);
      return {
        raw,
        compact: extractAiTextFromDocument(parsed),
        doc: buildDocument(raw),
      };
    } catch {
      return EMPTY_CHAPTER;
    }
  })();
  perBook.set(spineIndex, task);
  return task;
}

function lastSpineIndex(book: Book): number {
  return book.spine.length - 1;
}

/** Hard-clamp a requested chapter bound. Future chapters are unreachable without spoiler mode. */
export function clampMaxSpineIndex(book: Book, maxSpineIndex: number, scope?: BookToolScope): number {
  const last = lastSpineIndex(book);
  if (last < 0) return -1;
  const requested = Number.isFinite(maxSpineIndex) ? Math.floor(maxSpineIndex) : last;
  let bound = Math.max(0, Math.min(requested, last));
  if (scope && scope.allowSpoiler !== true) {
    const current = Number.isFinite(scope.currentSpineIndex) ? Math.floor(scope.currentSpineIndex) : 0;
    bound = Math.max(0, Math.min(bound, Math.min(current, last)));
  }
  return bound;
}

function assertChapterAllowed(book: Book, spineIndex: number, scope?: BookToolScope): void {
  if (!Number.isInteger(spineIndex) || spineIndex < 0 || spineIndex >= book.spine.length) {
    throw new BookContextError("chapter-out-of-range", `chapter ${spineIndex} is outside this book`);
  }
  if (!scope || scope.allowSpoiler === true) return;
  const current = Number.isFinite(scope.currentSpineIndex) ? Math.floor(scope.currentSpineIndex) : 0;
  if (spineIndex > current) {
    throw new BookContextError(
      "spoiler-cutoff",
      `chapter ${spineIndex} is beyond current progress ${current} while spoilers are off`,
    );
  }
}

/** Lightweight table of contents (readable linear chapters only), bounded by the spoiler-safe maximum. */
export function list_chapters(book: Book, maxSpineIndex: number, scope?: BookToolScope): ChapterSummary[] {
  const max = clampMaxSpineIndex(book, maxSpineIndex, scope);
  if (max < 0) return [];
  const chapters: ChapterSummary[] = [];
  for (let index = 0; index <= max; index += 1) {
    if (!isLinearChapter(book, index)) continue;
    chapters.push({
      spineIndex: index,
      title: chapterTitleAt(book, index),
      linear: true,
    });
  }
  return chapters;
}

function compactOffsetForRawStart(raw: string, compact: string, rawStart: number, hintText?: string): number {
  if (rawStart <= 0 || !compact) return 0;
  const rawCompactPrefixLen = compactExtractedText(raw.slice(0, Math.min(raw.length, rawStart))).length;
  const rawCompactTotalLen = Math.max(1, compactExtractedText(raw).length);
  const estimated = Math.max(0, Math.min(compact.length, Math.round((rawCompactPrefixLen / rawCompactTotalLen) * compact.length)));
  const cleanHint = hintText?.replace(/\s+/gu, " ").trim() ?? "";
  if (cleanHint.length >= 2) {
    const probe = cleanHint.slice(0, Math.min(cleanHint.length, 32));
    let bestPos = -1;
    let bestDist = Number.POSITIVE_INFINITY;
    let from = 0;
    while (from < compact.length) {
      const idx = compact.indexOf(probe, from);
      if (idx < 0) break;
      const dist = Math.abs(idx - estimated);
      if (dist < bestDist) {
        bestDist = dist;
        bestPos = idx;
      }
      from = idx + 1;
    }
    if (bestPos >= 0) return bestPos;
  }
  return estimated;
}

function stripInlineRubyParens(text: string): string {
  return text.replace(/（[^（）\n]{1,40}）/gu, "");
}

function rawStartForCompactOffset(raw: string, compact: string, targetCompactOffset: number): number {
  if (targetCompactOffset <= 0 || !raw) return 0;
  const clamped = Math.max(0, Math.min(compact.length, Math.floor(targetCompactOffset)));
  const ratio = compact.length > 0 ? clamped / compact.length : 0;
  const rawCompactTotal = compactExtractedText(raw).length;
  const targetRawCompact = Math.round(ratio * rawCompactTotal);
  let lo = 0;
  let hi = raw.length;
  while (lo < hi) {
    const mid = (lo + hi) >> 1;
    if (compactExtractedText(raw.slice(0, mid)).length < targetRawCompact) {
      lo = mid + 1;
    } else {
      hi = mid;
    }
  }
  while (lo < raw.length && (raw[lo] === "\u0000" || /\s/u.test(raw[lo]))) {
    lo += 1;
  }
  return Math.min(lo, raw.length);
}

function searchResultAtRawOffset(
  spineIndex: number,
  chapterPath: string,
  chapterTitle: string,
  raw: string,
  rawOffset = 0,
): SearchResult | null {
  let start = Math.max(0, Math.min(raw.length, Math.floor(rawOffset)));
  while (start < raw.length && (raw[start] === "\u0000" || /\s/u.test(raw[start]))) {
    start += 1;
  }
  if (start >= raw.length) {
    start = 0;
    while (start < raw.length && (raw[start] === "\u0000" || /\s/u.test(raw[start]))) {
      start += 1;
    }
  }
  if (start >= raw.length) return null;
  let end = start;
  while (end < raw.length && end - start < 24 && raw[end] !== "\u0000" && raw[end] !== "\n") {
    end += 1;
  }
  if (end <= start) return null;
  const build = resolveChapterHits({ spineIndex, chapterPath, chapterTitle }, raw);
  return build({ matchType: "phrase", ranges: [{ start, end }] });
}

function chapterLeadingSearchResult(
  spineIndex: number,
  chapterPath: string,
  chapterTitle: string,
  raw: string,
): SearchResult | null {
  return searchResultAtRawOffset(spineIndex, chapterPath, chapterTitle, raw, 0);
}

const ZH_DIGIT_MAP: Record<string, number> = {
  "零": 0, "〇": 0, "一": 1, "二": 2, "两": 2, "兩": 2, "三": 3, "四": 4,
  "五": 5, "六": 6, "七": 7, "八": 8, "九": 9,
};
const ZH_UNIT_MAP: Record<string, number> = {
  "十": 10, "百": 100, "千": 1000,
};

/** Parse Arabic (`"12"`) or Chinese (`"十二"`, `"一百零三"`) positive chapter numbers. */
export function parseChapterOrdinal(raw: string): number | null {
  const trimmed = raw.trim();
  if (!trimmed) return null;
  if (/^\d+$/.test(trimmed)) {
    const n = Number.parseInt(trimmed, 10);
    return Number.isFinite(n) && n > 0 && n <= 9999 ? n : null;
  }
  let total = 0;
  let current = 0;
  let sawAny = false;
  for (const ch of trimmed) {
    if (ch in ZH_DIGIT_MAP) {
      current = ZH_DIGIT_MAP[ch];
      sawAny = true;
    } else if (ch in ZH_UNIT_MAP) {
      const unit = ZH_UNIT_MAP[ch];
      total += (current || 1) * unit;
      current = 0;
      sawAny = true;
    } else {
      return null;
    }
  }
  const value = total + current;
  return sawAny && value > 0 && value <= 9999 ? value : null;
}

function normalizeChapterMatchText(text: string): string {
  return text
    .toLowerCase()
    .replace(/[《》「」『』"'“”‘’【】[\]()（）·•・—–\-:：、，,。.!?！？\s]+/gu, "")
    .trim();
}

function extractTitleOrdinal(title: string): number | null {
  const t = title.trim();
  if (!t) return null;
  const zhOrNum = t.match(/第\s*(\d+|[零〇一二两兩三四五六七八九十百千]+)\s*[章回节節卷篇话話幕部]/u);
  if (zhOrNum) return parseChapterOrdinal(zhOrNum[1]);
  const en = t.match(/\b(?:chapter|ch\.?|part)\s*(\d+)\b/i);
  if (en) return parseChapterOrdinal(en[1]);
  const leadingNum = t.match(/^(\d+)(?:\s|[.、:：\-—])/u);
  if (leadingNum) return parseChapterOrdinal(leadingNum[1]);
  const leadingZh = t.match(/^([一二两兩三四五六七八九十百]+)(?:\s|[.、:：\-—　])/u);
  if (leadingZh) return parseChapterOrdinal(leadingZh[1]);
  return null;
}

function stripLeadingChapterPrefix(title: string): string {
  return title
    .replace(/^第\s*(?:\d+|[零〇一二两兩三四五六七八九十百千]+)\s*[章回节節卷篇话話幕部]\s*[·•・:：\-—\s]*/u, "")
    .replace(/^(?:chapter|ch\.?|part)\s*\d+\s*[:\-—.\s]*/i, "")
    .replace(/^(?:\d+|[一二两兩三四五六七八九十百]+)\s*[.、:：\-—　\s]+/u, "")
    .trim();
}

export interface QuestionChapterResolution {
  /** Matching chapters inside the allowed spoiler scope. */
  readonly matched: ChapterSummary[];
  /** Explicit chapter references from the question that lie beyond current progress when spoilers are off. */
  readonly blockedBySpoiler: ChapterSummary[];
  /** Whether the user explicitly asked for the book ending / final chapter. */
  readonly wantsEnding: boolean;
  /** Matched title substrings so keyword search does not redundantly search chapter titles. */
  readonly matchedTitleFragments: string[];
}

const FRONTMATTER_TITLE_RE = /^(?:封面|cover|插图|插圖|彩插|彩页|彩頁|目录|目錄|contents|table of contents|版权|版權|copyright|扉页|扉頁|title\s*page|书名页|書名頁|制作信息|製作資訊|说明|說明)$/iu;
const BACKMATTER_TITLE_RE = /(?:后记|後記|特典|番外|附录|附錄|版权|版權|奥付|奧付|致谢|致謝|afterword|bonus|appendix|colophon)/iu;
const PROLOGUE_QUESTION_RE = /(?:序章|楔子|引子|序言|前言|prologue)/iu;
const PROLOGUE_TITLE_RE = /(?:^序(?:\s|[·•・:：\-—　]|$)|序章|楔子|引子|序言|前言|prologue)/iu;
const EPILOGUE_QUESTION_RE = /(?:尾声|尾聲|终章|終章|后记|後記|番外|特典|epilogue|afterword)/iu;
const ENDING_QUESTION_RE = /(?:最后一章|最後一章|末章|大结局|大結局|结局|結局|结尾|結尾|final\s+chapter|last\s+chapter|ending)/iu;
const CURRENT_CHAPTER_RE = /(?:当前章|當前章|这一章|這一章|这章|這章|本章|本节|本節|这一节|這一節|这节|這節|这一回|這一回|这回|這回|目前这章|目前這章|正在读的(?:这一?)?章|正在讀的(?:這一?)?章|刚才那章|剛才那章|刚才(?:这|那)段|剛才(?:這|那)段|这一页|這一頁|这页|這頁|this\s+chapter|current\s+chapter|this\s+section|this\s+page)/iu;

/**
 * Resolve explicit chapter references in a user's question (chapter titles,
 * Chinese/Arabic chapter ordinals, prologue/epilogue/ending, or current chapter)
 * against linear book chapters, prioritizing real TOC chapter titles over raw
 * spine index so frontmatter covers/illustrations never shift chapter numbers.
 */
export function findMatchingChaptersForQuestion(
  book: Book,
  question: string,
  allowedChapters: readonly ChapterSummary[],
  currentSpineIndex: number,
  allowSpoiler: boolean,
): QuestionChapterResolution {
  const allChapters = list_chapters(book, Math.max(0, book.spine.length - 1), {
    currentSpineIndex,
    allowSpoiler: true,
  });
  const allowedSet = new Set(allowedChapters.map((c) => c.spineIndex));
  const matched: ChapterSummary[] = [];
  const blockedBySpoiler: ChapterSummary[] = [];
  const seen = new Set<number>();
  const matchedTitleFragments: string[] = [];

  const addCandidate = (ch: ChapterSummary | undefined, fragment?: string) => {
    if (!ch || seen.has(ch.spineIndex)) return;
    seen.add(ch.spineIndex);
    if (fragment) matchedTitleFragments.push(fragment);
    if (allowedSet.has(ch.spineIndex)) {
      matched.push(ch);
    } else if (!allowSpoiler) {
      blockedBySpoiler.push(ch);
    }
  };

  const normQuestion = normalizeChapterMatchText(question);

  // 1. Direct chapter title or subtitle match (longest title first to avoid short accidental hits).
  const titleRanked = [...allChapters]
    .map((ch) => {
      const fullNorm = normalizeChapterMatchText(ch.title);
      const sub = stripLeadingChapterPrefix(ch.title);
      const subNorm = normalizeChapterMatchText(sub);
      return { ch, fullNorm, sub, subNorm };
    })
    .sort((a, b) => Math.max(b.fullNorm.length, b.subNorm.length) - Math.max(a.fullNorm.length, a.subNorm.length));

  for (const item of titleRanked) {
    if (item.fullNorm.length >= 2 && !FRONTMATTER_TITLE_RE.test(item.ch.title.trim()) && normQuestion.includes(item.fullNorm)) {
      addCandidate(item.ch, item.ch.title.trim());
    } else if (item.subNorm.length >= 2 && !FRONTMATTER_TITLE_RE.test(item.sub) && normQuestion.includes(item.subNorm)) {
      addCandidate(item.ch, item.sub);
    }
  }

  // 2. Explicit chapter ordinal mentions (e.g. "第3章", "第三章", "Chapter 5").
  const ordinals: number[] = [];
  for (const m of question.matchAll(/第\s*(\d+|[零〇一二两兩三四五六七八九十百千]+)\s*[章回节節卷篇话話幕部]/gu)) {
    const num = parseChapterOrdinal(m[1]);
    if (num !== null && !ordinals.includes(num)) ordinals.push(num);
  }
  for (const m of question.matchAll(/\b(?:chapter|ch\.?)\s*(\d+)\b/giu)) {
    const num = parseChapterOrdinal(m[1]);
    if (num !== null && !ordinals.includes(num)) ordinals.push(num);
  }

  const contentChapters = allChapters.filter((ch) => !FRONTMATTER_TITLE_RE.test(ch.title.trim()));
  for (const num of ordinals) {
    // Priority A: TOC title explicitly carries that chapter number (handles frontmatter offsets cleanly).
    const byTitle = allChapters.find((ch) => extractTitleOrdinal(ch.title) === num);
    if (byTitle) {
      addCandidate(byTitle);
      continue;
    }
    // Priority B: 1-based ordinal among non-frontmatter chapters, then all linear chapters.
    const fallbackPool = contentChapters.length >= num ? contentChapters : allChapters;
    addCandidate(fallbackPool[num - 1]);
  }

  // 3. Explicit current chapter / prologue / epilogue / ending references.
  if (CURRENT_CHAPTER_RE.test(question)) {
    const current = allowedChapters.find((ch) => ch.spineIndex === currentSpineIndex)
      ?? [...allowedChapters].reverse().find((ch) => ch.spineIndex <= currentSpineIndex)
      ?? allowedChapters[0];
    addCandidate(current);
  }

  if (PROLOGUE_QUESTION_RE.test(question)) {
    const prologue = allChapters.find((ch) => PROLOGUE_TITLE_RE.test(ch.title.trim()))
      ?? contentChapters[0]
      ?? allChapters[0];
    addCandidate(prologue);
  }

  if (EPILOGUE_QUESTION_RE.test(question)) {
    const epilogue = [...allChapters].reverse().find((ch) => EPILOGUE_QUESTION_RE.test(ch.title));
    addCandidate(epilogue);
  }

  const wantsEnding = ENDING_QUESTION_RE.test(question);
  if (wantsEnding) {
    const storyChapters = contentChapters.filter((ch) => !BACKMATTER_TITLE_RE.test(ch.title.trim()));
    const pool = storyChapters.length > 0 ? storyChapters : (contentChapters.length > 0 ? contentChapters : allChapters);
    const last = pool.at(-1);
    addCandidate(last);
  }

  return {
    matched: matched.slice(0, 3),
    blockedBySpoiler: blockedBySpoiler.slice(0, 3),
    wantsEnding,
    matchedTitleFragments,
  };
}

/** Build a canonical reader SearchResult for an arbitrary slice inside a chapter. */
export async function buildSliceSearchResult(
  book: Book,
  spineIndex: number,
  charOffset = 0,
  preferPhrase?: string,
): Promise<SearchResult | null> {
  const chapterPath = spineItemPath(book, spineIndex);
  if (!chapterPath) return null;
  const entry = await loadChapterTextEntry(book, spineIndex);
  if (!entry.raw) return null;
  const chapterTitle = chapterTitleAt(book, spineIndex);
  if (preferPhrase && preferPhrase.trim().length >= 2) {
    const compiled = compileBookQuery(preferPhrase.trim());
    if (compiled.phrase && mayMatchChapter(entry.doc.normalized, compiled)) {
      const found = matchesForDocument(entry.doc, compiled, spineIndex, chapterPath, chapterTitle, 8);
      if (found.length > 0) {
        if (charOffset > 0) {
          const targetRaw = rawStartForCompactOffset(entry.raw, entry.compact, charOffset);
          return [...found].sort(
            (a, b) => Math.abs(a.originalRange.start - targetRaw) - Math.abs(b.originalRange.start - targetRaw),
          )[0] ?? found[0];
        }
        return found[0];
      }
    }
  }
  const rawOffset = rawStartForCompactOffset(entry.raw, entry.compact, charOffset);
  return searchResultAtRawOffset(spineIndex, chapterPath, chapterTitle, entry.raw, rawOffset);
}

/**
 * Multi-term search using core/search that ranks chapters by distinct matched
 * terms and selects the best co-occurring hit position inside each chapter so
 * full-book citations land on the exact relevant paragraph instead of always
 * jumping to the first mention on page 1.
 */
export async function search_book_multi(
  book: Book,
  queries: readonly string[],
  maxSpineIndex: number,
  limit = 6,
  scope?: BookToolScope,
  onlySpineIndices?: ReadonlySet<number>,
): Promise<BookSearchHit[]> {
  const cleaned = [...new Set(queries.map((q) => q.trim()).filter((q) => q.length >= 2))].slice(0, 6);
  const compiledQueries = cleaned
    .map((query) => ({ query, needle: query.toLowerCase(), compiled: compileBookQuery(query) }))
    .filter((item) => Boolean(item.compiled.phrase));
  const max = clampMaxSpineIndex(book, maxSpineIndex, scope);
  if (compiledQueries.length === 0 || max < 0) return [];

  const hits: BookSearchHit[] = [];
  for (let index = 0; index <= max; index += 1) {
    if (!isLinearChapter(book, index)) continue;
    if (onlySpineIndices && !onlySpineIndices.has(index)) continue;
    const chapterPath = spineItemPath(book, index);
    if (!chapterPath) continue;
    const title = chapterTitleAt(book, index);
    const lowerTitle = title.toLowerCase();
    const entry = await loadChapterTextEntry(book, index);

    const perQueryMatches: Array<{ query: string; matches: SearchResult[] }> = [];
    let titleMatches = 0;
    for (const q of compiledQueries) {
      if (lowerTitle.includes(q.needle)) titleMatches += 1;
      const bodyMatches = entry.raw && mayMatchChapter(entry.doc.normalized, q.compiled)
        ? matchesForDocument(entry.doc, q.compiled, index, chapterPath, title, 12)
        : [];
      if (bodyMatches.length > 0) {
        perQueryMatches.push({ query: q.query, matches: bodyMatches });
      }
    }
    if (perQueryMatches.length === 0 && titleMatches === 0) continue;

    let bestMatch: SearchResult | null = null;
    let bestQuery = compiledQueries[0]!.query;
    let proximityBonus = 0;
    if (perQueryMatches.length === 1) {
      bestMatch = perQueryMatches[0]!.matches[0] ?? null;
      bestQuery = perQueryMatches[0]!.query;
    } else if (perQueryMatches.length > 1) {
      // Pick the hit whose position sits closest to matches of the other query terms.
      let bestPairDistance = Number.POSITIVE_INFINITY;
      for (let i = 0; i < perQueryMatches.length; i += 1) {
        for (const cand of perQueryMatches[i]!.matches) {
          let sumNearest = 0;
          for (let j = 0; j < perQueryMatches.length; j += 1) {
            if (i === j) continue;
            let nearest = Number.POSITIVE_INFINITY;
            for (const other of perQueryMatches[j]!.matches) {
              const dist = Math.abs(cand.originalRange.start - other.originalRange.start);
              if (dist < nearest) nearest = dist;
            }
            sumNearest += nearest;
          }
          if (sumNearest < bestPairDistance) {
            bestPairDistance = sumNearest;
            bestMatch = cand;
            bestQuery = perQueryMatches[i]!.query;
          }
        }
      }
      if (bestPairDistance <= 600) proximityBonus = 14;
      else if (bestPairDistance <= 2000) proximityBonus = 7;
    }

    const chosen = bestMatch ?? chapterLeadingSearchResult(index, chapterPath, title, entry.raw);
    const totalOccurrences = perQueryMatches.reduce((acc, item) => acc + Math.min(item.matches.length, 6), 0);
    const score =
      perQueryMatches.length * 20 +
      proximityBonus +
      totalOccurrences * 2 +
      titleMatches * 6;
    const charOffset = bestMatch
      ? compactOffsetForRawStart(entry.raw, entry.compact, bestMatch.originalRange.start, bestMatch.matchedText)
      : 0;
    hits.push({
      spineIndex: index,
      chapterTitle: title,
      snippet: chosen?.snippet || title,
      charOffset,
      score,
      searchResult: chosen ?? undefined,
      searchQuery: bestQuery,
    });
  }

  hits.sort((a, b) => b.score - a.score || a.spineIndex - b.spineIndex || a.charOffset - b.charOffset);
  const boundedLimit = Number.isFinite(limit) ? Math.max(1, Math.min(32, Math.floor(limit))) : 6;
  return hits.slice(0, boundedLimit);
}

/**
 * Search readable chapters within the hard spoiler boundary using the exact
 * same query compiler and corpus matcher (`core/search`) as in-book search, so
 * every hit carries a canonical `SearchResult` for precise reader navigation.
 */
export async function search_book(
  book: Book,
  query: string,
  maxSpineIndex: number,
  limit = 6,
  scope?: BookToolScope,
): Promise<BookSearchHit[]> {
  const trimmed = query.trim();
  const compiled = compileBookQuery(trimmed);
  const needle = trimmed.toLowerCase();
  const max = clampMaxSpineIndex(book, maxSpineIndex, scope);
  if (!compiled.phrase || max < 0) return [];
  const hits: BookSearchHit[] = [];
  for (let index = 0; index <= max; index += 1) {
    if (!isLinearChapter(book, index)) continue;
    const chapterPath = spineItemPath(book, index);
    if (!chapterPath) continue;
    const title = chapterTitleAt(book, index);
    const titleMatched = title.toLowerCase().includes(needle);
    const entry = await loadChapterTextEntry(book, index);
    const bodyMatches = entry.raw && mayMatchChapter(entry.doc.normalized, compiled)
      ? matchesForDocument(entry.doc, compiled, index, chapterPath, title, 8)
      : [];
    if (bodyMatches.length === 0 && !titleMatched) continue;
    const best = bodyMatches[0] ?? chapterLeadingSearchResult(index, chapterPath, title, entry.raw);
    const score = (titleMatched ? 4 : 0) + (bodyMatches.length > 0 ? 8 + bodyMatches.length * 2 : 0);
    const charOffset = bodyMatches[0]
      ? compactOffsetForRawStart(entry.raw, entry.compact, bodyMatches[0].originalRange.start, bodyMatches[0].matchedText)
      : 0;
    hits.push({
      spineIndex: index,
      chapterTitle: title,
      snippet: best?.snippet || title,
      charOffset,
      score,
      searchResult: best ?? undefined,
      searchQuery: trimmed,
    });
  }
  hits.sort((a, b) => b.score - a.score || a.spineIndex - b.spineIndex || a.charOffset - b.charOffset);
  const boundedLimit = Number.isFinite(limit) ? Math.max(1, Math.min(32, Math.floor(limit))) : 6;
  return hits.slice(0, boundedLimit);
}

/**
 * Resolve any AI citation (live search hit, persisted Q&A turn from storage,
 * or sampled chapter slice) into a canonical `SearchResult` so clicking it uses
 * the reader's unified `handleSearchNavigate` jump & highlight path.
 */
export async function resolveCitationSearchResult(
  book: Book,
  citation: CitationJumpDescriptor,
): Promise<SearchResult | null> {
  if (citation.searchResult && citation.searchResult.spineIndex === citation.spineIndex) {
    return citation.searchResult;
  }
  const chapterPath = spineItemPath(book, citation.spineIndex);
  if (!chapterPath) return null;
  const entry = await loadChapterTextEntry(book, citation.spineIndex);
  if (!entry.raw) return null;
  const chapterTitle = citation.chapterTitle || chapterTitleAt(book, citation.spineIndex);
  const pickClosest = (candidates: readonly SearchResult[]): SearchResult | null => {
    if (candidates.length === 0) return null;
    if (typeof citation.textOffset === "number" && Number.isFinite(citation.textOffset)) {
      return [...candidates].sort(
        (a, b) => Math.abs(a.textOffset - citation.textOffset!) - Math.abs(b.textOffset - citation.textOffset!),
      )[0] ?? null;
    }
    return candidates[0] ?? null;
  };

  if (citation.searchQuery) {
    const compiled = compileBookQuery(citation.searchQuery);
    if (compiled.phrase && mayMatchChapter(entry.doc.normalized, compiled)) {
      const found = matchesForDocument(entry.doc, compiled, citation.spineIndex, chapterPath, chapterTitle, 16);
      const picked = pickClosest(found);
      if (picked) return picked;
    }
  }

  // Split on line breaks first so a snippet never spans a corpus BLOCK_BOUNDARY (\u0000).
  const lines = citation.snippet
    .split(/\r?\n/u)
    .map((line) => line.replace(/^…+|…+$/g, "").replace(/\s+/g, " ").trim())
    .filter((line) => line.length >= 2)
    .sort((a, b) => b.length - a.length);
  for (const line of lines.slice(0, 3)) {
    const candidates = [line];
    const strippedRuby = stripInlineRubyParens(line).trim();
    if (strippedRuby.length >= 2 && strippedRuby !== line) candidates.push(strippedRuby);
    for (const candidate of candidates) {
      const phrase = candidate.slice(0, Math.min(candidate.length, 32)).trim();
      const compiled = compileBookQuery(phrase);
      if (compiled.phrase && mayMatchChapter(entry.doc.normalized, compiled)) {
        const found = matchesForDocument(entry.doc, compiled, citation.spineIndex, chapterPath, chapterTitle, 8);
        const picked = pickClosest(found);
        if (picked) return picked;
      }
    }
  }

  if (citation.charOffset > 0) {
    const rawOffset = rawStartForCompactOffset(entry.raw, entry.compact, citation.charOffset);
    const byOffset = searchResultAtRawOffset(citation.spineIndex, chapterPath, chapterTitle, entry.raw, rawOffset);
    if (byOffset) return byOffset;
  }

  return chapterLeadingSearchResult(citation.spineIndex, chapterPath, chapterTitle, entry.raw);
}

/** Full extracted chapter text under the same hard spoiler boundary. */
export async function read_chapter_text(book: Book, spineIndex: number, scope?: BookToolScope): Promise<string> {
  assertChapterAllowed(book, spineIndex, scope);
  return (await loadChapterTextEntry(book, spineIndex)).compact;
}

/** Read a bounded, complete-line slice of chapter plain text for grounding or recap work (#68). */
export async function read_chapter_slice(
  book: Book,
  spineIndex: number,
  charOffset = 0,
  maxChars = 4000,
  scope?: BookToolScope,
  options?: { readonly align?: "start" | "end"; readonly centerAround?: boolean },
): Promise<ChapterSlice> {
  assertChapterAllowed(book, spineIndex, scope);
  const plain = (await loadChapterTextEntry(book, spineIndex)).compact;
  const bound = Number.isFinite(maxChars) ? Math.max(1, Math.min(20_000, Math.floor(maxChars))) : 4000;
  const sliced = options?.centerAround
    ? sliceCompleteLinesAround(plain, charOffset, bound)
    : sliceCompleteLines(plain, charOffset, bound, { align: options?.align });
  return {
    spineIndex,
    chapterTitle: chapterTitleAt(book, spineIndex),
    text: sliced.text,
    charOffset: sliced.charOffset,
    charCount: plain.length,
    truncated: sliced.truncated,
  };
}

/**
 * Read a bounded, complete-line slice centered around a user's selected passage
 * inside the current chapter so selection-explain prompts always include intact
 * surrounding paragraphs even deep inside long chapters (#68).
 */
export async function read_chapter_context_around_selection(
  book: Book,
  spineIndex: number,
  selectedText: string,
  maxChars = 2400,
  scope?: BookToolScope,
): Promise<ChapterSlice> {
  assertChapterAllowed(book, spineIndex, scope);
  const entry = await loadChapterTextEntry(book, spineIndex);
  const plain = entry.compact;
  const bound = Number.isFinite(maxChars) ? Math.max(1, Math.min(20_000, Math.floor(maxChars))) : 2400;
  if (plain.length <= bound) {
    return {
      spineIndex,
      chapterTitle: chapterTitleAt(book, spineIndex),
      text: plain,
      charOffset: 0,
      charCount: plain.length,
      truncated: false,
    };
  }
  const normalizedSel = selectedText.replace(/\s+/gu, " ").trim();
  let matchCompactOffset = -1;
  if (normalizedSel.length > 0) {
    const direct = plain.indexOf(normalizedSel);
    if (direct >= 0) {
      matchCompactOffset = direct;
    } else {
      const probe = normalizedSel.slice(0, Math.min(normalizedSel.length, 32)).trim();
      const directProbe = probe.length >= 2 ? plain.indexOf(probe) : -1;
      if (directProbe >= 0) {
        matchCompactOffset = directProbe;
      } else if (entry.raw && probe.length >= 2) {
        const chapterPath = spineItemPath(book, spineIndex) ?? "";
        const compiled = compileBookQuery(probe);
        if (compiled.phrase && mayMatchChapter(entry.doc.normalized, compiled)) {
          const found = matchesForDocument(entry.doc, compiled, spineIndex, chapterPath, "", 1);
          if (found[0]) {
            matchCompactOffset = compactOffsetForRawStart(
              entry.raw,
              plain,
              found[0].originalRange.start,
              found[0].matchedText,
            );
          }
        }
      }
    }
  }
  const sliced = matchCompactOffset >= 0
    ? sliceCompleteLinesAround(plain, matchCompactOffset, bound)
    : sliceCompleteLines(plain, 0, bound);
  return {
    spineIndex,
    chapterTitle: chapterTitleAt(book, spineIndex),
    text: sliced.text,
    charOffset: sliced.charOffset,
    charCount: plain.length,
    truncated: sliced.truncated,
  };
}
