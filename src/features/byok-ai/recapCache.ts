import { spineItemPath } from "../../core/book";
import type { Book } from "../../core/types";
import { safeLocalStorage } from "../../platform/safeLocalStorage";
import { activeShelfSpace, shelfSpaceStorage } from "../../ui/shelfSpaces";

/**
 * Local BYOK AI cache keyed by book hash. It is deliberately local-only: no
 * chapter summary, explain answer, or Q&A turn enters `.epubsave`, cloud sync,
 * or logs. On the normal library it lives in localStorage (under the reader's
 * app data directory) with a bounded RAM mirror and cross-book byte budget; on
 * a non-persisting shelf (e.g. the private shelf) it stays in ephemeral shelf
 * memory and drops as soon as that shelf locks or closes.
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
  readonly textOffset?: number;
  readonly searchQuery?: string;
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

export interface StoredRecapEntry {
  readonly id: string;
  readonly kind: "quick" | "full";
  readonly upToSpineIndex: number;
  readonly chapterTitle: string;
  readonly text: string;
  readonly createdAtMs: number;
}

export interface BookRecapCache {
  version: 1;
  chapters: Record<string, ChapterRecapEntry>;
  explains: Record<string, SelectionExplainEntry>;
  qaTurns: StoredQaTurn[];
  recaps: StoredRecapEntry[];
}

export const MAX_STORED_QA_TURNS = 20;
export const MAX_STORED_RECAPS = 20;
export const MAX_STORED_EXPLAINS_PER_BOOK = 60;
export const MAX_MEMORY_BOOKS = 4;
export const MAX_TOTAL_BYOK_CACHE_BYTES = 1_500_000;
export const MAX_RECAP_CHAPTER_INPUT_CHARS = 6_000;

export interface ByokAiCacheStats {
  readonly bookCount: number;
  readonly totalBytes: number;
  readonly memoryBookCount: number;
}

export interface RecapWorkEstimate {
  readonly totalChapters: number;
  readonly cachedChapters: number;
  readonly missingChapters: number;
  readonly estimatedChars: number;
}

export const BYOK_AI_CACHE_PREFIX = "epub-reader:byok-ai-cache:";
const DEFAULT_CHAPTER_CHARS = 3_500;
const utf8Encoder = new TextEncoder();

const memory = new Map<string, string>();

interface StoredCacheEntry {
  readonly key: string;
  readonly raw: string;
  readonly bytes: number;
  readonly order: number;
}

function cacheKey(bookHash: string): string {
  return `${BYOK_AI_CACHE_PREFIX}${bookHash}`;
}

function utf8ByteLength(text: string): number {
  return utf8Encoder.encode(text).byteLength;
}

function isLocalStorageAvailable(): boolean {
  return safeLocalStorage.readItem(BYOK_AI_CACHE_PREFIX) !== undefined;
}

function touchMemory(key: string, value: string): void {
  memory.delete(key);
  memory.set(key, value);
}

function trimMemoryIfBacked(): void {
  if (!isLocalStorageAvailable()) return;
  while (memory.size > MAX_MEMORY_BOOKS) {
    const oldest = memory.keys().next().value;
    if (oldest === undefined) break;
    memory.delete(oldest);
  }
}

function cacheLastUpdatedAtMs(raw: string): number {
  try {
    const parsed = JSON.parse(raw) as Partial<BookRecapCache> | null;
    if (!parsed || typeof parsed !== "object") return 0;
    let latest = 0;
    if (parsed.chapters && typeof parsed.chapters === "object") {
      for (const entry of Object.values(parsed.chapters)) {
        if (entry && typeof entry.updatedAtMs === "number" && entry.updatedAtMs > latest) {
          latest = entry.updatedAtMs;
        }
      }
    }
    if (parsed.explains && typeof parsed.explains === "object") {
      for (const entry of Object.values(parsed.explains)) {
        if (entry && typeof entry.updatedAtMs === "number" && entry.updatedAtMs > latest) {
          latest = entry.updatedAtMs;
        }
      }
    }
    if (Array.isArray(parsed.qaTurns)) {
      for (const turn of parsed.qaTurns) {
        if (turn && typeof turn.updatedAtMs === "number" && turn.updatedAtMs > latest) {
          latest = turn.updatedAtMs;
        }
      }
    }
    if (Array.isArray(parsed.recaps)) {
      for (const recap of parsed.recaps) {
        if (recap && typeof recap.createdAtMs === "number" && recap.createdAtMs > latest) {
          latest = recap.createdAtMs;
        }
      }
    }
    return latest;
  } catch {
    return 0;
  }
}

function listOtherEntries(activeKey: string, useLocalStorage: boolean): StoredCacheEntry[] {
  const keys = useLocalStorage
    ? safeLocalStorage.keys().filter((k) => k.startsWith(BYOK_AI_CACHE_PREFIX) && k !== activeKey)
    : [...memory.keys()].filter((k) => k.startsWith(BYOK_AI_CACHE_PREFIX) && k !== activeKey);
  const entries: StoredCacheEntry[] = [];
  keys.forEach((key, order) => {
    const raw = useLocalStorage ? safeLocalStorage.getItem(key) : (memory.get(key) ?? null);
    if (raw === null) return;
    entries.push({ key, raw, bytes: utf8ByteLength(raw), order });
  });
  return entries;
}

function readRaw(key: string): string | null {
  if (!activeShelfSpace().policy.persistsBrowserState) {
    return shelfSpaceStorage.getItem(key);
  }
  const cached = memory.get(key);
  if (cached !== undefined) {
    touchMemory(key, cached);
    return cached;
  }
  const stored = safeLocalStorage.getItem(key);
  if (stored !== null) {
    touchMemory(key, stored);
    trimMemoryIfBacked();
  }
  return stored;
}

function writeRaw(key: string, value: string): void {
  if (!activeShelfSpace().policy.persistsBrowserState) {
    memory.delete(key);
    shelfSpaceStorage.setItem(key, value);
    return;
  }
  const useLocalStorage = isLocalStorageAvailable();
  const incomingBytes = utf8ByteLength(value);
  const others = listOtherEntries(key, useLocalStorage);
  let otherBytes = others.reduce((sum, item) => sum + item.bytes, 0);
  let rankedOldestFirst: StoredCacheEntry[] | null = null;
  let evictIndex = 0;

  const getRankedOldestFirst = (): StoredCacheEntry[] => {
    if (!rankedOldestFirst) {
      const stamped = others.map((item) => ({ item, ts: cacheLastUpdatedAtMs(item.raw) }));
      stamped.sort((a, b) => (a.ts - b.ts) || (a.item.order - b.item.order));
      rankedOldestFirst = stamped.map((entry) => entry.item);
    }
    return rankedOldestFirst;
  };

  if (otherBytes + incomingBytes > MAX_TOTAL_BYOK_CACHE_BYTES && others.length > 0) {
    const ranked = getRankedOldestFirst();
    while (evictIndex < ranked.length && otherBytes + incomingBytes > MAX_TOTAL_BYOK_CACHE_BYTES) {
      const victim = ranked[evictIndex];
      evictIndex += 1;
      removeRaw(victim.key);
      otherBytes -= victim.bytes;
    }
  }

  touchMemory(key, value);
  if (!useLocalStorage) return;

  let written = safeLocalStorage.setItem(key, value);
  if (!written && others.length > evictIndex) {
    const ranked = getRankedOldestFirst();
    while (!written && evictIndex < ranked.length) {
      const victim = ranked[evictIndex];
      evictIndex += 1;
      removeRaw(victim.key);
      written = safeLocalStorage.setItem(key, value);
    }
  }
  trimMemoryIfBacked();
}

function removeRaw(key: string): void {
  memory.delete(key);
  if (!activeShelfSpace().policy.persistsBrowserState) {
    shelfSpaceStorage.removeItem(key);
    return;
  }
  safeLocalStorage.removeItem(key);
}

function emptyCache(): BookRecapCache {
  return { version: 1, chapters: {}, explains: {}, qaTurns: [], recaps: [] };
}

function normalizeRecapEntry(value: unknown): StoredRecapEntry | null {
  if (!value || typeof value !== "object") return null;
  const item = value as Partial<StoredRecapEntry>;
  if (
    typeof item.id !== "string"
    || (item.kind !== "quick" && item.kind !== "full")
    || typeof item.upToSpineIndex !== "number"
    || !Number.isInteger(item.upToSpineIndex)
    || item.upToSpineIndex < 0
    || typeof item.text !== "string"
  ) {
    return null;
  }
  const text = item.text.trim();
  if (!text) return null;
  return {
    id: item.id,
    kind: item.kind,
    upToSpineIndex: item.upToSpineIndex,
    chapterTitle: typeof item.chapterTitle === "string" ? item.chapterTitle : "",
    text,
    createdAtMs: typeof item.createdAtMs === "number" && Number.isFinite(item.createdAtMs)
      ? item.createdAtMs
      : Date.now(),
  };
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
      ...(typeof c.textOffset === "number" && Number.isFinite(c.textOffset)
        ? { textOffset: Math.max(0, Math.floor(c.textOffset)) }
        : {}),
      ...(typeof c.searchQuery === "string" && c.searchQuery.trim()
        ? { searchQuery: c.searchQuery.trim().slice(0, 80) }
        : {}),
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
    if (Array.isArray(parsed.recaps)) {
      const normalized = parsed.recaps
        .map(normalizeRecapEntry)
        .filter((entry): entry is StoredRecapEntry => entry !== null);
      cache.recaps = normalized.slice(-MAX_STORED_RECAPS);
    }
    return cache;
  } catch {
    return emptyCache();
  }
}

function trimExplains(
  explains: Record<string, SelectionExplainEntry>,
): Record<string, SelectionExplainEntry> {
  const entries = Object.entries(explains);
  if (entries.length <= MAX_STORED_EXPLAINS_PER_BOOK) return explains;
  const ranked = entries.map((pair, index) => ({ pair, index }));
  ranked.sort((a, b) => (b.pair[1].updatedAtMs - a.pair[1].updatedAtMs) || (b.index - a.index));
  const trimmed: Record<string, SelectionExplainEntry> = {};
  for (const item of ranked.slice(0, MAX_STORED_EXPLAINS_PER_BOOK)) {
    trimmed[item.pair[0]] = item.pair[1];
  }
  return trimmed;
}

function isCacheEmpty(cache: BookRecapCache): boolean {
  return Object.keys(cache.chapters).length === 0
    && Object.keys(cache.explains).length === 0
    && cache.qaTurns.length === 0
    && cache.recaps.length === 0;
}

function writeBookRecapCache(bookHash: string, cache: BookRecapCache): void {
  if (!bookHash) return;
  const bounded: BookRecapCache = {
    version: 1,
    chapters: cache.chapters,
    explains: trimExplains(cache.explains),
    qaTurns: cache.qaTurns.slice(-MAX_STORED_QA_TURNS),
    recaps: cache.recaps.slice(-MAX_STORED_RECAPS),
  };
  if (isCacheEmpty(bounded)) {
    removeRaw(cacheKey(bookHash));
    return;
  }
  writeRaw(cacheKey(bookHash), JSON.stringify(bounded));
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

/** Per-book local recap history (persisted locally, capped at 20 entries). */
export function getBookRecapHistory(bookHash: string): StoredRecapEntry[] {
  return [...readBookRecapCache(bookHash).recaps];
}

export function appendBookRecapHistory(
  bookHash: string,
  entry: StoredRecapEntry,
): StoredRecapEntry[] {
  if (!bookHash) return [];
  const normalized = normalizeRecapEntry(entry);
  if (!normalized) return getBookRecapHistory(bookHash);
  const cache = readBookRecapCache(bookHash);
  cache.recaps = [...cache.recaps, normalized].slice(-MAX_STORED_RECAPS);
  writeBookRecapCache(bookHash, cache);
  return [...cache.recaps];
}

export function clearBookRecapHistory(bookHash: string): void {
  if (!bookHash) return;
  const cache = readBookRecapCache(bookHash);
  if (cache.recaps.length === 0) return;
  cache.recaps = [];
  writeBookRecapCache(bookHash, cache);
}

function decodeBytes(data: Uint8Array): string {
  if (data.length >= 2) {
    if (data[0] === 0xff && data[1] === 0xfe) return new TextDecoder("utf-16le").decode(data.slice(2));
    if (data[0] === 0xfe && data[1] === 0xff) return new TextDecoder("utf-16be").decode(data.slice(2));
  }
  return new TextDecoder("utf-8").decode(data);
}

/** Strip non-body XHTML markup, ruby readings, and entities to estimate actual visible characters sent to AI. */
export function stripMarkupForEstimate(source: string): string {
  const bodyMatch = source.match(/<body\b[^>]*>([\s\S]*?)<\/body>/i);
  const content = bodyMatch ? bodyMatch[1] : source;
  return content
    .replace(/<\?[\s\S]*?\?>/g, "")
    .replace(/<!DOCTYPE[\s\S]*?>/gi, "")
    .replace(/<!--[\s\S]*?-->/g, "")
    .replace(/<(head|script|style|noscript|template|rt|rp)\b[\s\S]*?<\/\1>/gi, "")
    .replace(/<[^>]*>/g, "")
    .replace(/&(?:nbsp|#160|#x0*a0);/gi, " ")
    .replace(/&(?:#\d+|#x[\da-f]+|[a-z][a-z0-9]+);/gi, " ")
    .replace(/\s+/g, "");
}

/** Approximate prompt characters for one chapter without parsing the full DOM on the main thread. */
function estimateChapterChars(book: Book, spineIndex: number, cache: BookRecapCache): { chars: number; knownEmpty: boolean } {
  const cached = cache.chapters[String(spineIndex)];
  if (cached && cached.charCount > 0) {
    return { chars: Math.min(cached.charCount, MAX_RECAP_CHAPTER_INPUT_CHARS), knownEmpty: false };
  }
  const path = spineItemPath(book, spineIndex);
  if (!path) return { chars: 0, knownEmpty: true };
  const resource = book.resources.get(path);
  if (!resource || resource.loaded === false || !resource.data || resource.data.byteLength === 0) {
    return { chars: DEFAULT_CHAPTER_CHARS, knownEmpty: false };
  }
  const source = decodeBytes(resource.data);
  const visibleChars = stripMarkupForEstimate(source).length;
  if (visibleChars === 0) return { chars: 0, knownEmpty: true };
  return { chars: Math.min(visibleChars, MAX_RECAP_CHAPTER_INPUT_CHARS), knownEmpty: false };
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

/** Scheme A work estimate: how many chapters remain and roughly how much text they will send. */
export function estimateFullRecapWork(
  book: Book,
  bookHash: string,
  currentSpineIndex: number,
): RecapWorkEstimate {
  const cache = readBookRecapCache(bookHash);
  const indices = recapChapterIndices(book, currentSpineIndex);
  let totalChapters = 0;
  let cachedChapters = 0;
  let missingChapters = 0;
  let estimatedChars = 0;
  for (const index of indices) {
    const cached = cache.chapters[String(index)];
    if (cached && cached.summary.trim()) {
      totalChapters += 1;
      cachedChapters += 1;
      continue;
    }
    const est = estimateChapterChars(book, index, cache);
    if (est.knownEmpty) continue;
    totalChapters += 1;
    missingChapters += 1;
    estimatedChars += est.chars;
  }
  return {
    totalChapters,
    cachedChapters,
    missingChapters,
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
  for (const key of keys) {
    memory.delete(key);
    safeLocalStorage.removeItem(key);
  }
  return keys.size;
}

/** Lightweight summary of persisted BYOK AI cache occupancy and RAM mirror size. */
export function getByokAiCacheStats(): ByokAiCacheStats {
  const useLocalStorage = isLocalStorageAvailable();
  const keys = useLocalStorage
    ? safeLocalStorage.keys().filter((k) => k.startsWith(BYOK_AI_CACHE_PREFIX))
    : [...memory.keys()].filter((k) => k.startsWith(BYOK_AI_CACHE_PREFIX));
  let totalBytes = 0;
  let bookCount = 0;
  for (const key of keys) {
    const raw = useLocalStorage ? safeLocalStorage.getItem(key) : (memory.get(key) ?? null);
    if (raw === null) continue;
    bookCount += 1;
    totalBytes += utf8ByteLength(raw);
  }
  return { bookCount, totalBytes, memoryBookCount: memory.size };
}
