import { spineItemPath } from "../core/book";
import type { Book } from "../core/types";
import {
  countStructuralMarkup,
  getChapterPipelineClient,
  type ChapterPipelineClient,
  type CountChapterItem,
} from "../features/chapter-pipeline";
import { normalizeChapterMarkup } from "../render/chapterDocument";
import {
  hasStructurallyExcludedAncestor,
  isStructurallyHiddenElement,
  normalizeAnchorText,
} from "../render/textAnchor";
import { MEDIA_UNIT_CHAR_WEIGHT } from "./chapterCounts";

export interface IdleScheduler {
  request(callback: () => void, options?: { timeout?: number }): number;
  cancel(handle: number): void;
}

type IdleWindow = Window & {
  requestIdleCallback?: (callback: () => void, options?: { timeout?: number }) => number;
  cancelIdleCallback?: (handle: number) => void;
};

// Keep idle timeout short (60ms) so Android WebView does not stall when BeginMainFrame
// pauses on a static reading page; active gestures/turns are guarded by shouldYield() + 250ms backoff.
export const DEFAULT_IDLE_TIMEOUT_MS = 60;
const DEFAULT_YIELD_BACKOFF_MS = 250;

export function createDefaultIdleScheduler(): IdleScheduler {
  const host = globalThis as unknown as IdleWindow;
  if (typeof host.requestIdleCallback === "function") {
    return {
      request(callback, options) {
        return host.requestIdleCallback!(callback, options ?? { timeout: DEFAULT_IDLE_TIMEOUT_MS });
      },
      cancel(handle) {
        host.cancelIdleCallback?.(handle);
      },
    };
  }
  return {
    request(callback) {
      return globalThis.setTimeout(callback, 16) as unknown as number;
    },
    cancel(handle) {
      globalThis.clearTimeout(handle as unknown as ReturnType<typeof setTimeout>);
    },
  };
}

export interface ChapterCountJobServer {
  readonly bookSessionId?: string;
  textFor(path: string): string | undefined;
  /** On-demand read for lazily decompressed archives; preferred when present. */
  readTextFor?(path: string, signal?: AbortSignal): Promise<string>;
  /** Structural count already computed when this chapter was analyzed in the Worker. */
  cachedStructuralCount?(path: string): number | undefined;
}

export interface ChapterCountJobOptions {
  book: Book;
  server: ChapterCountJobServer;
  generation: number;
  scheduler?: IdleScheduler;
  /** Must verify the active session generation and exact book/server identity. */
  isCurrent?: (generation: number, book: Book, server: ChapterCountJobServer) => boolean;
  /** Cached structural estimates; these indices are not scheduled again. */
  skipIndices?: ReadonlySet<number>;
  /** Q5: the reader is busy (a page turn in flight); the next slice waits for another idle callback. */
  shouldYield?: () => boolean;
  /** Bounded number of chapters handled by one scheduler callback. */
  maxPerSlice?: number;
  /** Delay before re-scheduling after `shouldYield()` returns true (defaults to 250ms with default scheduler, 0ms with custom scheduler). */
  yieldBackoffMs?: number;
  /** HTML parser; it receives markup already normalized like the rendered chapter. */
  parse?: (text: string) => Document;
  /** Optional chapter-pipeline Worker client override (for tests). */
  pipeline?: ChapterPipelineClient;
  onCount(index: number, value: number): void;
  onCounts?(counts: Array<[number, number]>): void;
  onError?(index: number): void;
  onIssue?(message: string): void;
}

function countStructuralContent(doc: Document): { text: number; media: number } {
  const root = doc.body ?? doc.documentElement;
  if (!root) return { text: 0, media: 0 };
  const walker = doc.createTreeWalker(root, 4);
  let total = 0;
  for (let node = walker.nextNode(); node; node = walker.nextNode()) {
    if (hasStructurallyExcludedAncestor(node)) continue;
    total += Array.from(normalizeAnchorText(node.textContent ?? "")).length;
  }
  const mediaTags = new Set(["img", "video", "audio", "canvas", "svg", "object", "embed"]);
  let media = 0;
  for (const element of Array.from(root.querySelectorAll("*"))) {
    const tag = element.tagName.toLowerCase();
    if (!mediaTags.has(tag)) continue;
    if (isStructurallyHiddenElement(element) || hasStructurallyExcludedAncestor(element)) continue;
    // SVG is one media unit; its nested <image> must not be counted again.
    if (tag !== "svg" && element.closest("svg")) continue;
    media++;
  }
  const text = Number.isSafeInteger(total) ? total : Number.MAX_SAFE_INTEGER;
  return { text, media };
}

export function countStructuralChapter(doc: Document): number {
  const result = countStructuralContent(doc);
  if (result.text > 0) return result.text;
  return result.media > 0 ? result.media * MEDIA_UNIT_CHAR_WEIGHT : 0;
}

export function createChapterCountJob(options: ChapterCountJobOptions): { cancel(): void } {
  const scheduler = options.scheduler ?? createDefaultIdleScheduler();
  const controller = new AbortController();
  const indices = options.book.spine
    .map((item, index) => (item.linear ? index : -1))
    .filter((index) => index >= 0 && !options.skipIndices?.has(index));
  let cursor = 0;
  let scheduled: number | null = null;
  let yieldTimer: ReturnType<typeof setTimeout> | null = null;
  const yieldBackoffMs = Math.max(
    0,
    options.yieldBackoffMs ?? (options.scheduler ? 0 : DEFAULT_YIELD_BACKOFF_MS),
  );
  const asyncRead = typeof options.server.readTextFor === "function";
  const pipeline = options.pipeline ?? getChapterPipelineClient();
  const useWorkerBatch = !options.parse && pipeline.hasWorker;
  const asyncSlice = asyncRead || useWorkerBatch;
  // Async Worker batches read up to 4 chapters sequentially (checking shouldYield
  // before each read so foreground chapter loads keep priority); main-thread async parses stay at 1.
  const defaultMaxPerSlice = asyncRead && !useWorkerBatch ? 1 : 4;
  const maxPerSlice = Math.max(1, Math.min(4, Math.floor(options.maxPerSlice ?? defaultMaxPerSlice)));
  /** Exactly one slice runs at a time; a new idle callback is requested only after it settles. */
  let running = false;

  const current = (): boolean =>
    !controller.signal.aborted &&
    (options.isCurrent?.(options.generation, options.book, options.server) ?? true);

  const readText = (path: string): string | undefined | Promise<string> =>
    asyncRead ? options.server.readTextFor!(path, controller.signal) : options.server.textFor(path);

  const reportError = (index: number, issue?: string): void => {
    // A failed read stays an error (incomplete weights), never a counted 0.
    options.onError?.(index);
    if (issue) options.onIssue?.(issue);
  };

  /** Runs synchronously for a sync server without Worker; async reads & Worker batches yield cleanly. */
  const runSlice = async (): Promise<void> => {
    const counts: Array<[number, number]> = [];
    const workerItems: CountChapterItem[] = [];
    for (let processed = 0; processed < maxPerSlice && cursor < indices.length; processed++) {
      if (processed > 0 && options.shouldYield?.()) break;
      const index = indices[cursor++];
      let value: number | null = null;
      let issue: string | undefined;
      let queuedForWorker = false;
      try {
        const item = options.book.spine[index];
        const manifest = options.book.manifest.get(item.idref);
        if (!manifest) {
          issue = `chapter ${index}: manifest item missing`;
        } else {
          const path = spineItemPath(options.book, index) ?? "";
          const cached = !options.parse ? options.server.cachedStructuralCount?.(path) : undefined;
          if (cached !== undefined) {
            value = cached;
          } else {
            const raw = readText(path);
            const text = typeof raw === "string" || raw === undefined ? raw : await raw;
            if (!current()) return;
            if (text === undefined) {
              issue = `chapter ${index}: text resource missing (${path})`;
            } else if (options.parse) {
              // Same self-closing normalization as the rendered chapter: a raw
              // `<script/>` would otherwise swallow the body and count as 0.
              value = countStructuralChapter(options.parse(normalizeChapterMarkup(text)));
            } else if (useWorkerBatch) {
              workerItems.push({ index, path, html: text });
              queuedForWorker = true;
            } else {
              value = countStructuralMarkup(text);
            }
          }
        }
      } catch (error) {
        if (!current()) return;
        issue = `chapter ${index}: ${error instanceof Error ? error.message : String(error)}`;
      }
      if (!current()) return;
      if (queuedForWorker) continue;
      if (value === null) {
        reportError(index, issue);
      } else {
        counts.push([index, value]);
        if (!options.onCounts) options.onCount(index, value);
      }
    }

    if (workerItems.length > 0) {
      try {
        const batchResults = await pipeline.countBatch({
          bookSessionId: options.server.bookSessionId,
          items: workerItems,
          signal: controller.signal,
        });
        if (!current()) return;
        for (const item of batchResults) {
          if (item.value === undefined) {
            reportError(item.index, item.error ? `chapter ${item.index}: ${item.error}` : undefined);
          } else {
            counts.push([item.index, item.value]);
            if (!options.onCounts) options.onCount(item.index, item.value);
          }
        }
      } catch (error) {
        if (!current()) return;
        const message = error instanceof Error ? error.message : String(error);
        for (const item of workerItems) {
          reportError(item.index, `chapter ${item.index}: ${message}`);
        }
      }
    }

    if (!current()) return;
    if (counts.length > 0 && options.onCounts) options.onCounts(counts);
  };

  const scheduleAfterYield = (): void => {
    if (!current() || cursor >= indices.length || scheduled !== null || yieldTimer !== null || running) return;
    if (yieldBackoffMs <= 0) {
      schedule();
      return;
    }
    yieldTimer = globalThis.setTimeout(() => {
      yieldTimer = null;
      schedule();
    }, yieldBackoffMs);
  };

  const schedule = (): void => {
    if (!current() || cursor >= indices.length || scheduled !== null || yieldTimer !== null || running) return;
    scheduled = scheduler.request(() => {
      scheduled = null;
      if (!current() || running) return;
      if (options.shouldYield?.()) {
        scheduleAfterYield();
        return;
      }
      running = true;
      const settle = (): void => {
        running = false;
        if (options.shouldYield?.()) scheduleAfterYield();
        else schedule();
      };
      if (!asyncSlice) {
        // Sync source: the whole slice already ran inside runSlice's first tick.
        void runSlice().catch(() => undefined);
        settle();
        return;
      }
      void runSlice()
        .catch(() => { /* per-chapter errors are reported above; cancellation is silent */ })
        .finally(settle);
    }, { timeout: DEFAULT_IDLE_TIMEOUT_MS });
  };

  const cancel = (): void => {
    if (controller.signal.aborted) return;
    controller.abort();
    if (scheduled !== null) {
      scheduler.cancel(scheduled);
      scheduled = null;
    }
    if (yieldTimer !== null) {
      globalThis.clearTimeout(yieldTimer);
      yieldTimer = null;
    }
  };
  schedule();
  return { cancel };
}
