import { cancelBookRemoteImage, fetchBookRemoteImage } from "../../platform/bookRemoteImageBridge";
import { resolveArchiveHref } from "../../core/archiveReferences";
import { chapterDomAttributeName, chapterElements } from "../chapterDocument";
import { cssResourceReferences } from "../cssRewrite";
import type { SanitizeOptions } from "../sanitize";
import { chapterResourceKind, isDangerousUri, stripChapterElement } from "../sanitizePolicy";
import { externalResource, remoteImageAddress } from "./permissions";

/** Per chapter: safety ceiling against pathological HTML while letting normal multi-image chapters load in full. */
const MAX_CHAPTER_IMAGES = 128;
/** Concurrent IPC downloads across the opened book, matching the backend download semaphore. */
const MAX_CONCURRENT_FETCHES = 4;
/** Retained entries across the opened book; older entries evict via LRU instead of refusing later chapters. */
const MAX_SESSION_IMAGES = 128;
/** Retained bytes across the book; over-budget images evict older entries or stay uncached for this chapter. */
const MAX_SESSION_BYTES = 64 * 1024 * 1024;
const MAX_STYLESHEETS = 32;
const DEFAULT_RETRY_DELAYS_MS = [350, 900] as const;
const sessions = new WeakMap<AbortSignal, ImageSession>();

type ImageCandidate = { href: string; descriptor: string };
/** The URL token can include a comma (for example in data URLs). */
function imageCandidates(srcset: string): ImageCandidate[] {
  const candidates: ImageCandidate[] = [];
  let remaining = srcset;
  while (remaining && candidates.length < 32) {
    remaining = remaining.replace(/^[\s,]+/, "");
    const url = /^\S+/.exec(remaining)?.[0];
    if (!url) break;
    remaining = remaining.slice(url.length);
    const part = url.endsWith(",") ? "" : /^[^,]*/.exec(remaining)![0];
    remaining = remaining.slice(part.length);
    const descriptor = part.trim();
    if (!descriptor || /^(?:\d+w|\d+(?:\.\d+)?x|\.\d+x)$/.test(descriptor)) {
      candidates.push({ href: url.replace(/,+$/, ""), descriptor });
    }
  }
  return candidates;
}

export function rewriteChapterSrcset(srcset: string, resolve: (value: string, kind: "image") => string | undefined): string {
  return imageCandidates(srcset).flatMap(({ href, descriptor }) => {
    const url = resolve(href, "image");
    return url ? [`${url} ${descriptor}`.trim()] : [];
  }).join(", ");
}

/** Sniff the validated raster format so WebView Blob URLs always carry an explicit MIME type. */
export function sniffRemoteImageMime(buffer: ArrayBuffer): string {
  const bytes = new Uint8Array(buffer, 0, Math.min(12, buffer.byteLength));
  if (
    bytes.length >= 8 &&
    bytes[0] === 0x89 && bytes[1] === 0x50 && bytes[2] === 0x4e && bytes[3] === 0x47 &&
    bytes[4] === 0x0d && bytes[5] === 0x0a && bytes[6] === 0x1a && bytes[7] === 0x0a
  ) {
    return "image/png";
  }
  if (bytes.length >= 3 && bytes[0] === 0xff && bytes[1] === 0xd8 && bytes[2] === 0xff) {
    return "image/jpeg";
  }
  if (
    bytes.length >= 12 &&
    bytes[0] === 0x52 && bytes[1] === 0x49 && bytes[2] === 0x46 && bytes[3] === 0x46 &&
    bytes[8] === 0x57 && bytes[9] === 0x45 && bytes[10] === 0x42 && bytes[11] === 0x50
  ) {
    return "image/webp";
  }
  return "";
}

function imageAddresses(doc: Document, options: SanitizeOptions): string[] {
  const addresses = new Set<string>();
  const styles = new Set<string>();
  const collect = (raw: string | null) => {
    const href = remoteImageAddress(raw?.trim() ?? "");
    if (href && addresses.size < MAX_CHAPTER_IMAGES) addresses.add(href);
  };
  function stylesheet(path: string, href: string): void {
    if (isDangerousUri(href) || externalResource(href) || styles.size >= MAX_STYLESHEETS || addresses.size >= MAX_CHAPTER_IMAGES) return;
    const key = resolveArchiveHref(options.archiveReferences, path, href).path;
    if (styles.has(key)) return;
    styles.add(key);
    css(key, options.getText?.(key) ?? "");
  }
  function css(path: string, text: string): void {
    for (const ref of cssResourceReferences(text)) {
      if (ref.stylesheet) stylesheet(path, ref.href);
      else collect(ref.href);
    }
  }
  const stripped = new Set<Element>();
  for (const node of chapterElements(doc)) {
    if (addresses.size >= MAX_CHAPTER_IMAGES) break;
    const tag = node.localName.toLowerCase();
    // <noscript> 回退内容在 JavaScript 关闭时是可见的，里面的远程图也应参与取图；
    // 开启 JavaScript 时 sanitizeChapter 会先移除 <noscript>，这里不会再看到它。
    if ((node.parentElement && stripped.has(node.parentElement)) || stripChapterElement(tag, name => node.getAttribute(name))) {
      stripped.add(node);
      continue;
    }
    for (const attr of Array.from(node.attributes)) {
      if (chapterResourceKind(tag, chapterDomAttributeName(attr).toLowerCase()) === "image") collect(attr.value);
    }
    if (tag === "img" || tag === "source") {
      for (const candidate of imageCandidates(node.getAttribute("srcset") ?? "")) collect(candidate.href);
    }
    if (tag === "link" && /(?:^|\s)stylesheet(?:\s|$)/i.test(node.getAttribute("rel") ?? "")) {
      stylesheet(options.basePath, node.getAttribute("href") ?? "");
    }
    if (tag === "style") css(options.basePath, node.textContent ?? "");
    const style = node.getAttribute("style");
    if (style) css(options.basePath, style);
  }
  return [...addresses];
}

/** `undefined` means the request was cancelled; `error` means the backend refused it. */
type ImageLoad = { buffer: ArrayBuffer } | { error: string } | undefined;

interface CachedImageEntry {
  readonly promise: Promise<ImageLoad>;
  readonly abortController: AbortController;
  bytes: number;
  settled: boolean;
  waiters: number;
}

interface QueuedFetchSlot {
  readonly grant: () => void;
  cancelled: boolean;
}

interface ImageSession {
  readonly images: Map<string, CachedImageEntry>;
  /** Bytes currently retained by settled entries in the session cache. */
  bytes: number;
  activeFetches: number;
  readonly highQueue: QueuedFetchSlot[];
  readonly lowQueue: QueuedFetchSlot[];
}

function touchSessionEntry(session: ImageSession, url: string, entry: CachedImageEntry): void {
  if (session.images.get(url) !== entry) return;
  session.images.delete(url);
  session.images.set(url, entry);
}

function evictSessionCache(session: ImageSession, keepUrl: string): void {
  for (const [key, item] of session.images) {
    if (session.images.size <= MAX_SESSION_IMAGES && session.bytes <= MAX_SESSION_BYTES) break;
    if (key === keepUrl || !item.settled) continue;
    session.images.delete(key);
    session.bytes = Math.max(0, session.bytes - item.bytes);
  }
}

function acquireFetchSlot(session: ImageSession, priority: 0 | 1, signal: AbortSignal): Promise<boolean> {
  if (signal.aborted) return Promise.resolve(false);
  if (session.activeFetches < MAX_CONCURRENT_FETCHES) {
    session.activeFetches += 1;
    return Promise.resolve(true);
  }
  return new Promise(resolve => {
    const queue = priority === 0 ? session.highQueue : session.lowQueue;
    const onAbort = () => {
      slot.cancelled = true;
      const index = queue.indexOf(slot);
      if (index >= 0) queue.splice(index, 1);
      resolve(false);
    };
    const slot: QueuedFetchSlot = {
      cancelled: false,
      grant: () => {
        signal.removeEventListener("abort", onAbort);
        resolve(!signal.aborted);
      },
    };
    signal.addEventListener("abort", onAbort, { once: true });
    queue.push(slot);
  });
}

function releaseFetchSlot(session: ImageSession): void {
  session.activeFetches = Math.max(0, session.activeFetches - 1);
  while (session.activeFetches < MAX_CONCURRENT_FETCHES) {
    const next = session.highQueue.shift() ?? session.lowQueue.shift();
    if (!next) return;
    if (next.cancelled) continue;
    session.activeFetches += 1;
    next.grant();
    return;
  }
}

function failureReason(error: unknown): string {
  const text = typeof error === "string" ? error.trim() : "";
  return text ? text.slice(0, 160) : "获取失败";
}

/** Transient network, timeout or upstream throttling failures are safe to retry with backoff. */
export function isRetryableRemoteImageError(reason: string): boolean {
  return (
    reason.includes("超时") ||
    reason.includes("暂时繁忙") ||
    reason === "获取书籍图片失败" ||
    reason === "读取书籍图片失败" ||
    reason === "解析书籍图片域名失败" ||
    reason === "获取失败"
  );
}

function sleepWithSignal(delayMs: number, signal: AbortSignal): Promise<boolean> {
  if (signal.aborted) return Promise.resolve(false);
  if (delayMs <= 0) return Promise.resolve(true);
  return new Promise(resolve => {
    const onAbort = () => {
      clearTimeout(timer);
      resolve(false);
    };
    const timer = setTimeout(() => {
      signal.removeEventListener("abort", onAbort);
      resolve(!signal.aborted);
    }, delayMs);
    signal.addEventListener("abort", onAbort, { once: true });
  });
}

function loadImageOnce(url: string, signal: AbortSignal): Promise<ImageLoad> {
  if (signal.aborted) return Promise.resolve(undefined);
  const requestId = crypto.randomUUID();
  const request = fetchBookRemoteImage(url, requestId)
    .then<ImageLoad, ImageLoad>(buffer => ({ buffer }), error => ({ error: failureReason(error) }));
  return new Promise(resolve => {
    const abort = () => {
      void cancelBookRemoteImage(requestId).catch(() => {});
      resolve(undefined);
    };
    signal.addEventListener("abort", abort, { once: true });
    void request.then(result => {
      signal.removeEventListener("abort", abort);
      resolve(signal.aborted ? undefined : result);
    });
  });
}

async function loadImageWithRetry(
  session: ImageSession,
  url: string,
  priority: 0 | 1,
  signal: AbortSignal,
  retryDelaysMs: readonly number[],
): Promise<ImageLoad> {
  for (let attempt = 0; attempt <= retryDelaysMs.length; attempt += 1) {
    const acquired = await acquireFetchSlot(session, priority, signal);
    if (!acquired) return undefined;
    let result: ImageLoad;
    try {
      result = await loadImageOnce(url, signal);
    } finally {
      releaseFetchSlot(session);
    }
    if (!result || "buffer" in result) return result;
    if (attempt >= retryDelaysMs.length || !isRetryableRemoteImageError(result.error)) {
      return result;
    }
    const waited = await sleepWithSignal(retryDelaysMs[attempt], signal);
    if (!waited) return undefined;
  }
  return undefined;
}

function awaitEntryForChapter(
  entry: CachedImageEntry,
  bookSignal: AbortSignal,
  chapterSignal?: AbortSignal,
): Promise<ImageLoad> {
  if (bookSignal.aborted || chapterSignal?.aborted) return Promise.resolve(undefined);
  if (entry.settled) return entry.promise;
  entry.waiters += 1;
  const watchChapter = Boolean(chapterSignal && chapterSignal !== bookSignal);
  return new Promise(resolve => {
    let done = false;
    const onChapterAbort = () => {
      if (done) return;
      done = true;
      entry.waiters = Math.max(0, entry.waiters - 1);
      if (!entry.settled && entry.waiters === 0) {
        entry.abortController.abort();
      }
      resolve(undefined);
    };
    if (watchChapter) chapterSignal!.addEventListener("abort", onChapterAbort, { once: true });
    void entry.promise.then(result => {
      if (done) return;
      done = true;
      if (watchChapter) chapterSignal!.removeEventListener("abort", onChapterAbort);
      entry.waiters = Math.max(0, entry.waiters - 1);
      resolve(bookSignal.aborted || chapterSignal?.aborted ? undefined : result);
    });
  });
}

export interface PreparedBookImages {
  /** Blob URLs keyed by the remote address they replace. */
  urls: Map<string, string>;
  /** Remote addresses that could not be fetched, so the reason reaches the log. */
  failures: { url: string; reason: string }[];
}

export interface PrepareBookImagesOptions {
  readonly retryDelaysMs?: readonly number[];
}

/** Leases for the resulting Blob URLs remain with the ChapterPaginator load. */
export async function prepareBookImages(
  doc: Document,
  options: SanitizeOptions,
  signal: AbortSignal,
  overrides?: PrepareBookImagesOptions,
): Promise<PreparedBookImages> {
  const urls = new Map<string, string>();
  const failures: { url: string; reason: string }[] = [];
  const chapterSignal = options.remoteImageSignal;
  if (!options.makeImageUrl || signal.aborted || chapterSignal?.aborted) return { urls, failures };
  let opened = sessions.get(signal);
  if (!opened) {
    opened = { images: new Map(), bytes: 0, activeFetches: 0, highQueue: [], lowQueue: [] };
    sessions.set(signal, opened);
    signal.addEventListener("abort", () => sessions.delete(signal), { once: true });
  }
  const session = opened;
  const targets = imageAddresses(doc, options);
  const priority: 0 | 1 = options.remoteImagePriority === 1 ? 1 : 0;
  const retryDelaysMs = overrides?.retryDelaysMs ?? DEFAULT_RETRY_DELAYS_MS;

  await Promise.all(targets.map(async (url) => {
    if (signal.aborted || chapterSignal?.aborted) return;
    let entry = session.images.get(url);
    if (entry) {
      touchSessionEntry(session, url, entry);
    } else {
      const abortController = new AbortController();
      const forwardBookAbort = () => abortController.abort();
      if (signal.aborted) {
        abortController.abort();
      } else {
        signal.addEventListener("abort", forwardBookAbort, { once: true });
      }
      const current: CachedImageEntry = {
        bytes: 0,
        settled: false,
        waiters: 0,
        abortController,
        promise: loadImageWithRetry(session, url, priority, abortController.signal, retryDelaysMs).then(result => {
          signal.removeEventListener("abort", forwardBookAbort);
          if (!result || !("buffer" in result)) {
            // Never permanently cache cancellations or failures: revisiting the chapter can retry.
            if (session.images.get(url) === current) session.images.delete(url);
            return result;
          }
          current.settled = true;
          const size = result.buffer.byteLength;
          if (size > MAX_SESSION_BYTES) {
            // Over budget: this chapter still gets its copy, but the book does not pin it.
            if (session.images.get(url) === current) session.images.delete(url);
            return result;
          }
          current.bytes = size;
          session.bytes += size;
          touchSessionEntry(session, url, current);
          evictSessionCache(session, url);
          return result;
        }),
      };
      entry = current;
      session.images.set(url, current);
      evictSessionCache(session, url);
    }
    const result = await awaitEntryForChapter(entry, signal, chapterSignal);
    if (!result || signal.aborted || chapterSignal?.aborted) return;
    if ("buffer" in result) {
      if (result.buffer.byteLength) urls.set(url, options.makeImageUrl!(result.buffer));
    } else {
      failures.push({ url, reason: result.error });
    }
  }));
  if (signal.aborted || chapterSignal?.aborted) return { urls: new Map(), failures: [] };
  return { urls, failures };
}
