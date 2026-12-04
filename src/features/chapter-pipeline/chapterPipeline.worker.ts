import {
  compileTextProjection,
  isIdentityTextProjection,
  textProjectionVersion,
} from "../../render/textProjection/compile";
import {
  analyzeChapterMarkup,
  countStructuralMarkup,
  precomputeTextEntries,
  sanitizeChapterFromData,
} from "./chapterAstEngine";
import { cloneP5Document, parseChapterAst, type P5Document } from "./parse5Adapter";
import {
  CHAPTER_PIPELINE_PROTOCOL,
  type ChapterPipelineRequest,
  type ChapterPipelineResponse,
  type CountChapterResultItem,
} from "./protocol";

interface CachedAstEntry {
  readonly bookSessionId: string;
  readonly path: string;
  readonly rawHtml: string;
  readonly strictXml: boolean;
  readonly doc: P5Document;
  readonly downgraded: boolean;
  readonly structuralCount: number;
}

const MAX_AST_CACHE_ENTRIES = 8;
const MAX_COUNT_CACHE_ENTRIES = 512;

export class ChapterPipelineRuntime {
  private readonly astCache = new Map<string, CachedAstEntry>();
  private readonly countCache = new Map<string, number>();
  private readonly activeRequests = new Set<number>();
  private readonly cancelled = new Set<number>();

  private cacheKey(bookSessionId: string, path: string): string {
    return `${bookSessionId}\0${path}`;
  }

  private putAst(entry: CachedAstEntry): void {
    const key = this.cacheKey(entry.bookSessionId, entry.path);
    this.astCache.delete(key);
    this.astCache.set(key, entry);
    while (this.astCache.size > MAX_AST_CACHE_ENTRIES) {
      const oldest = this.astCache.keys().next().value as string | undefined;
      if (oldest === undefined) break;
      this.astCache.delete(oldest);
    }
    this.putCount(entry.bookSessionId, entry.path, entry.structuralCount);
  }

  private getAst(
    bookSessionId: string | undefined,
    path: string,
    rawHtml: string,
    strictXml: boolean,
  ): CachedAstEntry | undefined {
    if (!bookSessionId) return undefined;
    const key = this.cacheKey(bookSessionId, path);
    const cached = this.astCache.get(key);
    if (!cached) return undefined;
    if (cached.strictXml !== strictXml || cached.rawHtml !== rawHtml) return undefined;
    // Refresh LRU order.
    this.astCache.delete(key);
    this.astCache.set(key, cached);
    return cached;
  }

  private putCount(bookSessionId: string | undefined, path: string | undefined, count: number): void {
    if (!bookSessionId || !path) return;
    const key = this.cacheKey(bookSessionId, path);
    this.countCache.delete(key);
    this.countCache.set(key, count);
    while (this.countCache.size > MAX_COUNT_CACHE_ENTRIES) {
      const oldest = this.countCache.keys().next().value as string | undefined;
      if (oldest === undefined) break;
      this.countCache.delete(oldest);
    }
  }

  private getCount(bookSessionId: string | undefined, path: string | undefined): number | undefined {
    if (!bookSessionId || !path) return undefined;
    const key = this.cacheKey(bookSessionId, path);
    const cached = this.countCache.get(key);
    if (cached === undefined) return undefined;
    this.countCache.delete(key);
    this.countCache.set(key, cached);
    return cached;
  }

  cancel(requestId: number): void {
    if (this.activeRequests.has(requestId)) {
      this.cancelled.add(requestId);
    }
  }

  evictBook(bookSessionId: string): void {
    const prefix = `${bookSessionId}\0`;
    for (const key of [...this.astCache.keys()]) {
      if (key.startsWith(prefix)) this.astCache.delete(key);
    }
    for (const key of [...this.countCache.keys()]) {
      if (key.startsWith(prefix)) this.countCache.delete(key);
    }
  }

  async handle(request: ChapterPipelineRequest): Promise<ChapterPipelineResponse | null> {
    if (request.type === "cancel") {
      this.cancel(request.requestId);
      return null;
    }
    if (request.type === "evict-book") {
      this.evictBook(request.bookSessionId);
      return null;
    }

    const { requestId } = request;
    this.activeRequests.add(requestId);
    try {
      if (request.type === "analyze") {
        const analyzed = analyzeChapterMarkup(request.html, request.strictXml);
        if (request.bookSessionId) {
          this.putAst({
            bookSessionId: request.bookSessionId,
            path: request.path,
            rawHtml: request.html,
            strictXml: request.strictXml,
            doc: analyzed.doc,
            downgraded: analyzed.downgraded,
            structuralCount: analyzed.structuralCount,
          });
        }
        return {
          protocol: CHAPTER_PIPELINE_PROTOCOL,
          type: "analyze:ok",
          requestId,
          result: {
            refs: analyzed.refs,
            tokens: analyzed.tokens,
            structuralCount: analyzed.structuralCount,
            downgraded: analyzed.downgraded,
          },
        };
      }

      if (request.type === "sanitize") {
        const cached = this.getAst(
          request.bookSessionId,
          request.path,
          request.html,
          request.input.strictXml,
        );
        const parsed = cached
          ? { doc: cloneP5Document(cached.doc), downgraded: cached.downgraded }
          : parseChapterAst(request.html, request.input.strictXml);
        const result = await sanitizeChapterFromData(parsed.doc, parsed.downgraded, request.input);
        this.putCount(request.bookSessionId, request.path, result.structuralCount);
        return {
          protocol: CHAPTER_PIPELINE_PROTOCOL,
          type: "sanitize:ok",
          requestId,
          result,
        };
      }

      if (request.type === "count-batch") {
        const results: CountChapterResultItem[] = [];
        let wasCancelled = false;
        for (const item of request.items) {
          if (this.cancelled.has(requestId)) {
            wasCancelled = true;
            break;
          }
          try {
            const cachedCount = this.getCount(request.bookSessionId, item.path);
            if (cachedCount !== undefined) {
              results.push({ index: item.index, value: cachedCount });
              continue;
            }
            if (item.html === undefined) {
              results.push({ index: item.index, error: "text resource missing" });
              continue;
            }
            const value = countStructuralMarkup(item.html);
            this.putCount(request.bookSessionId, item.path, value);
            results.push({ index: item.index, value });
          } catch (error) {
            results.push({
              index: item.index,
              error: error instanceof Error ? error.message : String(error),
            });
          }
        }
        return {
          protocol: CHAPTER_PIPELINE_PROTOCOL,
          type: "count-batch:ok",
          requestId,
          results,
          cancelled: wasCancelled || undefined,
        };
      }

      if (request.type === "project-texts") {
        const result = await precomputeTextEntries(request.texts, request.preferences);
        return {
          protocol: CHAPTER_PIPELINE_PROTOCOL,
          type: "project-texts:ok",
          requestId,
          result,
        };
      }

      if (request.type === "warm-projection") {
        const version = textProjectionVersion(request.preferences);
        if (!isIdentityTextProjection(request.preferences)) {
          await compileTextProjection(request.preferences);
        }
        return {
          protocol: CHAPTER_PIPELINE_PROTOCOL,
          type: "warm-projection:ok",
          requestId,
          version,
        };
      }

      return null;
    } catch (error) {
      return {
        protocol: CHAPTER_PIPELINE_PROTOCOL,
        type: "error",
        requestId,
        error: error instanceof Error ? error.message : String(error),
      };
    } finally {
      this.activeRequests.delete(requestId);
      this.cancelled.delete(requestId);
    }
  }
}

type WorkerGlobalScopeLike = {
  addEventListener?: (type: "message", listener: (event: { data: ChapterPipelineRequest }) => void) => void;
  postMessage?: (message: ChapterPipelineResponse) => void;
};

const scope = globalThis as unknown as WorkerGlobalScopeLike;

// Only attach global listener when running inside a real Web Worker scope
// (never when imported directly by unit tests or main-thread in-process fallback).
if (
  typeof self !== "undefined" &&
  typeof (globalThis as { window?: unknown }).window === "undefined" &&
  typeof scope.addEventListener === "function" &&
  typeof scope.postMessage === "function"
) {
  const runtime = new ChapterPipelineRuntime();
  scope.addEventListener("message", (event) => {
    const request = event.data;
    if (!request || request.protocol !== CHAPTER_PIPELINE_PROTOCOL) return;
    void runtime.handle(request).then((response) => {
      if (response) scope.postMessage?.(response);
    });
  });
}
