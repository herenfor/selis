import { spineItemPath } from "../../core/book";
import type { Book } from "../../core/types";
import { safeLocalStorage } from "../../platform/safeLocalStorage";

/**
 * Local BYOK AI cache keyed by book hash. It is deliberately local-only: no
 * chapter summary or explain answer enters `.epubsave`, cloud sync, or logs.
 * The cache lives in localStorage when available and mirrors to memory so
 * tests and a locked-down webview still behave predictably.
 */

export interface ChapterRecapEntry {
  readonly title: string;
  readonly summary: string;
  readonly charCount: number;
  readonly updatedAtMs: number;
}

export interface SelectionExplainEntry {
  readonly answer: string;
  readonly updatedAtMs: number;
}

export interface StoredQaCitation {
  readonly id: string;
  readonly spineIndex: number;
  readonly chapterTitle: string;
  readonly snippet: string;
  readonly charOffset: number;
}

export interface StoredQaTrace {
  readonly tool: "search_book" | "list_chapters" | "read_chapter_slice";
  readonly detail: string;
}

export interface StoredQaTurn {
  readonly id: string;
  readonly question: string;
  readonly answer: string;
  readonly citations: readonly StoredQaCitation[];
  readonly trace: readonly StoredQaTrace[];
  readonly updatedAtMs: number;
}

export interface BookRecapCache {
  version: 1;
  chapters: Record<string, ChapterRecapEntry>;
  explains: Record<string, SelectionExplainEntry>;
  qaTurns: StoredQaTurn[];
}

export const MAX_STORED_QA_TURNS = 20;

export interface RecapWorkEstimate {
  readonly totalChapters: number;
  readonly cachedChapters: number;
  readonly missingChapters: number;
  readonly estimatedChars: number;
}

export const BYOK_AI_CACHE_PREFIX = "epub-reader:byok-ai-cache:";
const DEFAULT_CHAPTER_CHARS = 3_500;

const memory = new Map<string, string>();

function cacheKey(bookHash: string): string {
  return `${BYOK_AI_CACHE_PREFIX}${bookHash}`;
}

function readRaw(key: string): string | null {
  const cached = memory.get(key);
  if (cached !== undefined) return cached;
  const stored = safeLocalStorage.getItem(key);
  if (stored !== null) memory.set(key, stored);
  return stored;
}

function writeRaw(key: string, value: string): void {
  memory.set(key, value);
  safeLocalStorage.setItem(key, value);
}

function removeRaw(key: string): void {
  memory.delete(key);
  safeLocalStorage.removeItem(key);
}

function emptyCache(): BookRecapCache {
  return { version: 1, chapters: {}, explains: {}, qaTurns: [] };
}

function validQaCitation(value: unknown): value is StoredQaCitation {
  if (!value || typeof value !== "object") return false;
  const item = value as Partial<StoredQaCitation>;
  return typeof item.id === "string"
    && typeof item.spineIndex === "number"
    && Number.isInteger(item.spineIndex)
    && item.spineIndex >= 0
    && typeof item.chapterTitle === "string"
    && typeof item.snippet === "string"
    && typeof item.charOffset === "number"
    && Number.isFinite(item.charOffset);
}

function validQaTrace(value: unknown): value is StoredQaTrace {
  if (!value || typeof value !== "object") return false;
  const item = value as Partial<StoredQaTrace>;
  return (item.tool === "search_book" || item.tool === "list_chapters" || item.tool === "read_chapter_slice")
    && typeof item.detail === "string";
}

function normalizeQaTurn(value: unknown): StoredQaTurn | null {
  if (!value || typeof value !== "object") return null;
  const item = value as Partial<StoredQaTurn>;
  if (typeof item.id !== "string" || typeof item.question !== "string" || typeof item.answer !== "string") {
    return null;
  }
  const question = item.question.trim();
  const answer = item.answer.trim();
  if (!question || !answer) return null;
  const citations = Array.isArray(item.citations)
    ? item.citations.filter(validQaCitation).map((c) => ({
      id: c.id,
      spineIndex: c.spineIndex,
      chapterTitle: c.chapterTitle,
      snippet: c.snippet,
      charOffset: Math.max(0, Math.floor(c.charOffset)),
    }))
    : [];
  const trace = Array.isArray(item.trace)
    ? item.trace.filter(validQaTrace).map((entry) => ({
      tool: entry.tool,
      detail: entry.detail,
    }))
    : [];
  return {
    id: item.id,
    question,
    answer,
    citations,
    trace,
    updatedAtMs: typeof item.updatedAtMs === "number" && Number.isFinite(item.updatedAtMs)
      ? item.updatedAtMs
      : Date.now(),
  };
}

function validEntry(value: unknown): value is ChapterRecapEntry {
  if (!value || typeof value !== "object") return false;
  const entry = value as Partial<ChapterRecapEntry>;
  return typeof entry.title === "string"
    && typeof entry.summary === "string"
    && typeof entry.charCount === "number"
    && Number.isFinite(entry.charCount)
    && typeof entry.updatedAtMs === "number"
    && Number.isFinite(entry.updatedAtMs);
}

export function readBookRecapCache(bookHash: string): BookRecapCache {
  if (!bookHash) return emptyCache();
  const raw = readRaw(cacheKey(bookHash));
  if (!raw) return emptyCache();
  try {
    const parsed = JSON.parse(raw) as Partial<BookRecapCache> | null;
    if (!parsed || parsed.version !== 1 || !parsed.chapters || typeof parsed.chapters !== "object") {
      return emptyCache();
    }
    const cache = emptyCache();
    for (const [key, entry] of Object.entries(parsed.chapters)) {
      if (validEntry(entry) && /^\d+$/.test(key)) cache.chapters[key] = {
        title: entry.title,
        summary: entry.summary,
        charCount: Math.max(0, Math.floor(entry.charCount)),
        updatedAtMs: entry.updatedAtMs,
      };
    }
    if (parsed.explains && typeof parsed.explains === "object") {
      for (const [key, entry] of Object.entries(parsed.explains)) {
        if (entry && typeof entry === "object") {
          const explain = entry as Partial<SelectionExplainEntry>;
          if (typeof explain.answer === "string" && typeof explain.updatedAtMs === "number") {
            cache.explains[key] = { answer: explain.answer, updatedAtMs: explain.updatedAtMs };
          }
        }
      }
    }
    if (Array.isArray(parsed.qaTurns)) {
      const normalized = parsed.qaTurns
        .map(normalizeQaTurn)
        .filter((turn): turn is StoredQaTurn => turn !== null);
      cache.qaTurns = normalized.slice(-MAX_STORED_QA_TURNS);
    }
    return cache;
  } catch {
    return emptyCache();
  }
}

function writeBookRecapCache(bookHash: string, cache: BookRecapCache): void {
  if (!bookHash) return;
  writeRaw(cacheKey(bookHash), JSON.stringify(cache));
}

export function getChapterRecap(bookHash: string, spineIndex: number): ChapterRecapEntry | null {
  return readBookRecapCache(bookHash).chapters[String(spineIndex)] ?? null;
}

export function saveChapterRecap(
  bookHash: string,
  spineIndex: number,
  entry: ChapterRecapEntry,
): void {
  if (!bookHash || !Number.isInteger(spineIndex) || spineIndex < 0) return;
  const summary = entry.summary.trim();
  if (!summary) return;
  const cache = readBookRecapCache(bookHash);
  cache.chapters[String(spineIndex)] = {
    title: entry.title,
    summary,
    charCount: Math.max(0, Math.floor(entry.charCount)),
    updatedAtMs: entry.updatedAtMs,
  };
  writeBookRecapCache(bookHash, cache);
}

function fnv1a(text: string): string {
  let hash = 0x811c9dc5;
  for (let i = 0; i < text.length; i += 1) {
    hash ^= text.charCodeAt(i);
    hash = Math.imul(hash, 0x01000193);
  }
  return (hash >>> 0).toString(16).padStart(8, "0");
}

/** Stable local cache key for one selected passage plus explanation mode. */
export function selectionExplainCacheKey(selectedText: string, mode: string): string {
  const body = `${mode}\u0000${selectedText.trim()}`;
  return `explain-${fnv1a(body)}-${body.length.toString(16)}`;
}

export function getCachedSelectionExplain(
  bookHash: string,
  selectedText: string,
  mode: string,
): string | null {
  const key = selectionExplainCacheKey(selectedText, mode);
  return readBookRecapCache(bookHash).explains[key]?.answer ?? null;
}

export function cacheSelectionExplain(
  bookHash: string,
  selectedText: string,
  mode: string,
  answer: string,
): void {
  const trimmed = answer.trim();
  if (!bookHash || !trimmed) return;
  const cache = readBookRecapCache(bookHash);
  cache.explains[selectionExplainCacheKey(selectedText, mode)] = {
    answer: trimmed,
    updatedAtMs: Date.now(),
  };
  writeBookRecapCache(bookHash, cache);
}

/** Per-book local Q&A history (Scheme A: persisted locally, capped at 20 turns). */
export function getBookQaTurns(bookHash: string): StoredQaTurn[] {
  return [...readBookRecapCache(bookHash).qaTurns];
}

export function saveBookQaTurns(
  bookHash: string,
  turns: readonly StoredQaTurn[],
): void {
  if (!bookHash) return;
  const cache = readBookRecapCache(bookHash);
  cache.qaTurns = turns
    .map(normalizeQaTurn)
    .filter((turn): turn is StoredQaTurn => turn !== null)
    .slice(-MAX_STORED_QA_TURNS);
  writeBookRecapCache(bookHash, cache);
}

export function clearBookQaTurns(bookHash: string): void {
  if (!bookHash) return;
  const cache = readBookRecapCache(bookHash);
  if (cache.qaTurns.length === 0) return;
  cache.qaTurns = [];
  writeBookRecapCache(bookHash, cache);
}

function decodeBytes(data: Uint8Array): string {
  if (data.length >= 2) {
    if (data[0] === 0xff && data[1] === 0xfe) return new TextDecoder("utf-16le").decode(data.slice(2));
    if (data[0] === 0xfe && data[1] === 0xff) return new TextDecoder("utf-16be").decode(data.slice(2));
  }
  return new TextDecoder("utf-8").decode(data);
}

/** Approximate visible text characters without parsing the chapter on the main thread. */
function estimateChapterChars(book: Book, spineIndex: number, cache: BookRecapCache): number {
  const cached = cache.chapters[String(spineIndex)];
  if (cached && cached.charCount > 0) return cached.charCount;
  const path = spineItemPath(book, spineIndex);
  if (!path) return DEFAULT_CHAPTER_CHARS;
  const resource = book.resources.get(path);
  if (!resource || !resource.data || resource.data.byteLength === 0) return DEFAULT_CHAPTER_CHARS;
  const source = decodeBytes(resource.data);
  const withoutMarkup = source
    .replace(/<script[\s\S]*?<\/script>/gi, "")
    .replace(/<style[\s\S]*?<\/style>/gi, "")
    .replace(/<[^>]*>/g, "")
    .replace(/\s+/g, "");
  if (withoutMarkup.length > 0) return withoutMarkup.length;
  return DEFAULT_CHAPTER_CHARS;
}

/** Chapters a "from the start" recap covers: linear chapters up to the reader's place. */
function recapChapterIndices(book: Book, currentSpineIndex: number): number[] {
  const last = book.spine.length - 1;
  if (last < 0) return [];
  const boundary = Number.isFinite(currentSpineIndex)
    ? Math.max(0, Math.min(last, Math.floor(currentSpineIndex)))
    : last;
  const indices: number[] = [];
  for (let index = 0; index <= boundary; index += 1) {
    if (book.spine[index]?.linear !== false) indices.push(index);
  }
  return indices;
}

/** Scheme A work estimate: how many chapters remain and roughly how much text they hold. */
export function estimateFullRecapWork(
  book: Book,
  bookHash: string,
  currentSpineIndex: number,
): RecapWorkEstimate {
  const cache = readBookRecapCache(bookHash);
  const indices = recapChapterIndices(book, currentSpineIndex);
  let cachedChapters = 0;
  let estimatedChars = 0;
  for (const index of indices) {
    const cached = cache.chapters[String(index)];
    if (cached && cached.summary.trim()) cachedChapters += 1;
    else estimatedChars += estimateChapterChars(book, index, cache);
  }
  return {
    totalChapters: indices.length,
    cachedChapters,
    missingChapters: indices.length - cachedChapters,
    estimatedChars,
  };
}

export function purgeByokAiBookCache(bookHashes: readonly string[]): void {
  for (const hash of bookHashes) {
    if (!hash) continue;
    removeRaw(cacheKey(hash));
  }
}

/** Settings action: clear every book's BYOK AI local cache. */
export function clearAllByokAiCache(): number {
  const keys = new Set<string>();
  for (const key of memory.keys()) {
    if (key.startsWith(BYOK_AI_CACHE_PREFIX)) keys.add(key);
  }
  for (const key of safeLocalStorage.keys()) {
    if (key.startsWith(BYOK_AI_CACHE_PREFIX)) keys.add(key);
  }
  for (const key of keys) removeRaw(key);
  return keys.size;
}
