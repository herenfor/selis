import { spineItemPath } from "../../core/book";
import { buildDocument, extractSearchText, type SearchDocument } from "../../core/corpus";
import { normalizePath, resolvePath, splitHref } from "../../core/paths";
import type { SearchResult } from "../../core/search";
import { compileBookQuery, mayMatchChapter } from "../../core/searchChapterText";
import { matchesForDocument, resolveChapterHits } from "../../core/searchMatches";
import type { Book, TocNode } from "../../core/types";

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
      const raw = await extractSearchText(source);
      return {
        raw,
        compact: compactExtractedText(raw),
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

function compactOffsetForRawStart(raw: string, rawStart: number): number {
  if (rawStart <= 0) return 0;
  return compactExtractedText(raw.slice(0, Math.min(raw.length, rawStart))).length;
}

function chapterLeadingSearchResult(
  spineIndex: number,
  chapterPath: string,
  chapterTitle: string,
  raw: string,
): SearchResult | null {
  let start = 0;
  while (start < raw.length && (raw[start] === "\u0000" || /\s/u.test(raw[start]))) {
    start += 1;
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
      ? compactOffsetForRawStart(entry.raw, bodyMatches[0].originalRange.start)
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

  const cleanSnippet = citation.snippet.replace(/^…+|…+$/g, "").replace(/\s+/g, " ").trim();
  if (cleanSnippet.length >= 2) {
    const phrase = cleanSnippet.slice(0, Math.min(cleanSnippet.length, 32)).trim();
    const compiled = compileBookQuery(phrase);
    if (compiled.phrase && mayMatchChapter(entry.doc.normalized, compiled)) {
      const found = matchesForDocument(entry.doc, compiled, citation.spineIndex, chapterPath, chapterTitle, 8);
      const picked = pickClosest(found);
      if (picked) return picked;
    }
  }

  return chapterLeadingSearchResult(citation.spineIndex, chapterPath, chapterTitle, entry.raw);
}

/** Full extracted chapter text under the same hard spoiler boundary. */
export async function read_chapter_text(book: Book, spineIndex: number, scope?: BookToolScope): Promise<string> {
  assertChapterAllowed(book, spineIndex, scope);
  return (await loadChapterTextEntry(book, spineIndex)).compact;
}

/** Read a bounded slice of chapter plain text for grounding or recap work. */
export async function read_chapter_slice(
  book: Book,
  spineIndex: number,
  charOffset = 0,
  maxChars = 4000,
  scope?: BookToolScope,
): Promise<ChapterSlice> {
  assertChapterAllowed(book, spineIndex, scope);
  const plain = (await loadChapterTextEntry(book, spineIndex)).compact;
  const offset = Number.isFinite(charOffset) ? Math.max(0, Math.min(plain.length, Math.floor(charOffset))) : 0;
  const bound = Number.isFinite(maxChars) ? Math.max(1, Math.min(20_000, Math.floor(maxChars))) : 4000;
  const text = plain.slice(offset, offset + bound);
  return {
    spineIndex,
    chapterTitle: chapterTitleAt(book, spineIndex),
    text,
    charOffset: offset,
    charCount: plain.length,
    truncated: offset + text.length < plain.length,
  };
}
