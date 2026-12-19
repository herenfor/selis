import { spineItemPath } from "../../core/book";
import { extractSearchText } from "../../core/corpus";
import { splitHref } from "../../core/paths";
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
  /** UTF-16 offset inside the same extracted plain text read_chapter_slice() serves. */
  readonly charOffset: number;
  readonly score: number;
}

export interface ChapterSlice {
  readonly spineIndex: number;
  readonly chapterTitle: string;
  readonly text: string;
  readonly charOffset: number;
  readonly charCount: number;
  readonly truncated: boolean;
}

const chapterTextCache = new WeakMap<Book, Map<number, Promise<string>>>();

function decodeBytes(data: Uint8Array): string {
  if (data.length >= 2) {
    if (data[0] === 0xff && data[1] === 0xfe) return new TextDecoder("utf-16le").decode(data.slice(2));
    if (data[0] === 0xfe && data[1] === 0xff) return new TextDecoder("utf-16be").decode(data.slice(2));
  }
  return new TextDecoder("utf-8").decode(data);
}

function normalizedPath(book: Book, path: string): string {
  return book.archiveReferences ? path : splitHref(path).path;
}

function tocTitleFor(book: Book, path: string): string {
  const target = normalizedPath(book, path);
  const visit = (nodes: readonly TocNode[]): string | undefined => {
    for (const node of nodes) {
      const nodePath = book.archiveReferences
        ? book.archiveReferences.resolve(book.opfPath, node.href).path
        : splitHref(node.href).path;
      if (nodePath === target && node.label.trim()) return node.label.trim();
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

export function chapterTitleAt(book: Book, spineIndex: number): string {
  const path = spineItemPath(book, spineIndex);
  if (!path) return "";
  return tocTitleFor(book, path);
}

async function loadChapterPlainText(book: Book, spineIndex: number): Promise<string> {
  const path = spineItemPath(book, spineIndex);
  if (!path) return "";
  let perBook = chapterTextCache.get(book);
  if (!perBook) {
    perBook = new Map();
    chapterTextCache.set(book, perBook);
  }
  const cached = perBook.get(spineIndex);
  if (cached) return cached;
  const task = (async () => {
    const resource = book.resources.get(path);
    if (!resource) return "";
    if (resource.loaded === false) {
      try {
        await book.ensureResources?.([path]);
      } catch {
        return "";
      }
    }
    const loaded = book.resources.get(path);
    if (!loaded?.data || loaded.data.byteLength === 0) return "";
    const source = decodeBytes(loaded.data);
    try {
      const visible = await extractSearchText(source);
      // Corpus uses NUL block boundaries; replacing them one-for-one keeps offsets stable.
      return visible.replace(/\u0000/g, "\n");
    } catch {
      return "";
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

/** Lightweight table of contents, bounded by the spoiler-safe maximum. */
export function list_chapters(book: Book, maxSpineIndex: number, scope?: BookToolScope): ChapterSummary[] {
  const max = clampMaxSpineIndex(book, maxSpineIndex, scope);
  if (max < 0) return [];
  const chapters: ChapterSummary[] = [];
  for (let index = 0; index <= max; index += 1) {
    chapters.push({
      spineIndex: index,
      title: chapterTitleAt(book, index),
      linear: book.spine[index].linear,
    });
  }
  return chapters;
}

function countOccurrences(haystack: string, needle: string): number {
  if (!needle) return 0;
  let count = 0;
  let from = 0;
  for (;;) {
    const found = haystack.indexOf(needle, from);
    if (found < 0) return count;
    count += 1;
    from = found + needle.length;
  }
}

function snippetAround(text: string, offset: number, length: number): string {
  const start = Math.max(0, offset - 60);
  const end = Math.min(text.length, offset + length + 120);
  return text.slice(start, end).replace(/\s+/g, " ").trim();
}

/**
 * Keyword/term scoring over extracted chapter plain text. The returned
 * charOffset is in the same coordinate space as read_chapter_slice().
 */
export async function search_book(
  book: Book,
  query: string,
  maxSpineIndex: number,
  limit = 6,
  scope?: BookToolScope,
): Promise<BookSearchHit[]> {
  const needle = query.trim().toLowerCase();
  const max = clampMaxSpineIndex(book, maxSpineIndex, scope);
  if (!needle || max < 0) return [];
  const tokens = needle.split(/\s+/u).filter(Boolean);
  const hits: BookSearchHit[] = [];
  for (let index = 0; index <= max; index += 1) {
    const title = chapterTitleAt(book, index);
    const titleLower = title.toLowerCase();
    const plain = await loadChapterPlainText(book, index);
    const haystack = plain.toLowerCase();
    let first = -1;
    let score = 0;
    if (titleLower.includes(needle)) score += 4;
    const phraseCount = countOccurrences(haystack, needle);
    if (phraseCount > 0) {
      first = haystack.indexOf(needle);
      score += 8 + phraseCount * 2;
    }
    if (tokens.length > 1) {
      let allTokens = true;
      for (const token of tokens) {
        const count = countOccurrences(haystack, token);
        if (count === 0) allTokens = false;
        score += count;
        if (first < 0) {
          const found = haystack.indexOf(token);
          if (found >= 0) first = found;
        }
      }
      if (!allTokens) score = titleLower.includes(needle) ? 4 : 0;
    }
    if (score <= 0) continue;
    const snippet = first >= 0
      ? snippetAround(plain, first, needle.length)
      : title;
    hits.push({
      spineIndex: index,
      chapterTitle: title,
      snippet,
      charOffset: Math.max(0, first),
      score,
    });
  }
  hits.sort((a, b) => b.score - a.score || a.spineIndex - b.spineIndex || a.charOffset - b.charOffset);
  const boundedLimit = Number.isFinite(limit) ? Math.max(1, Math.min(32, Math.floor(limit))) : 6;
  return hits.slice(0, boundedLimit);
}

/** Full extracted chapter text under the same hard spoiler boundary. */
export async function read_chapter_text(book: Book, spineIndex: number, scope?: BookToolScope): Promise<string> {
  assertChapterAllowed(book, spineIndex, scope);
  return loadChapterPlainText(book, spineIndex);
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
  const plain = await loadChapterPlainText(book, spineIndex);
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
