import { invoke } from "@tauri-apps/api/core";
import { resolveArchiveHref } from "../../core/archiveReferences";
import { chapterDomAttributeName, chapterElements } from "../chapterDocument";
import { cssResourceReferences } from "../cssRewrite";
import type { SanitizeOptions } from "../sanitize";
import { chapterResourceKind, isDangerousUri, stripChapterElement } from "../sanitizePolicy";
import { externalResource, remoteImageAddress } from "./permissions";

/** Per chapter: safety ceiling against pathological HTML while letting normal multi-image chapters load in full. */
const MAX_CHAPTER_IMAGES = 128;
/** Concurrent IPC downloads per chapter, matching the backend download semaphore. */
const MAX_CONCURRENT_FETCHES = 4;
/** Retained entries across the opened book; older entries evict via LRU instead of refusing later chapters. */
const MAX_SESSION_IMAGES = 128;
/** Retained bytes across the book; over-budget images evict older entries or stay uncached for this chapter. */
const MAX_SESSION_BYTES = 64 * 1024 * 1024;
const MAX_STYLESHEETS = 32;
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
  bytes: number;
  settled: boolean;
}

interface ImageSession {
  readonly images: Map<string, CachedImageEntry>;
  /** Bytes currently retained by settled entries in the session cache. */
  bytes: number;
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

function failureReason(error: unknown): string {
  const text = typeof error === "string" ? error.trim() : "";
  return text ? text.slice(0, 160) : "获取失败";
}

function loadImage(url: string, signal: AbortSignal): Promise<ImageLoad> {
  if (signal.aborted) return Promise.resolve(undefined);
  const requestId = crypto.randomUUID();
  const request = invoke<ArrayBuffer>("book_remote_image", { url, requestId })
    .then<ImageLoad, ImageLoad>(buffer => ({ buffer }), error => ({ error: failureReason(error) }));
  return new Promise(resolve => {
    const abort = () => {
      void invoke("cancel_book_remote_image", { requestId }).catch(() => {});
      resolve(undefined);
    };
    signal.addEventListener("abort", abort, { once: true });
    void request.then(result => {
      signal.removeEventListener("abort", abort);
      resolve(signal.aborted ? undefined : result);
    });
  });
}

export interface PreparedBookImages {
  /** Blob URLs keyed by the remote address they replace. */
  urls: Map<string, string>;
  /** Remote addresses that could not be fetched, so the reason reaches the log. */
  failures: { url: string; reason: string }[];
}

/** Leases for the resulting Blob URLs remain with the ChapterPaginator load. */
export async function prepareBookImages(doc: Document, options: SanitizeOptions, signal: AbortSignal): Promise<PreparedBookImages> {
  const urls = new Map<string, string>();
  const failures: { url: string; reason: string }[] = [];
  if (!options.makeImageUrl || signal.aborted) return { urls, failures };
  let opened = sessions.get(signal);
  if (!opened) {
    opened = { images: new Map(), bytes: 0 };
    sessions.set(signal, opened);
    signal.addEventListener("abort", () => sessions.delete(signal), { once: true });
  }
  const session = opened;
  const targets = imageAddresses(doc, options);
  let cursor = 0;
  const workers = Math.min(MAX_CONCURRENT_FETCHES, targets.length);
  await Promise.all(Array.from({ length: workers }, async () => {
    while (!signal.aborted) {
      const index = cursor++;
      if (index >= targets.length) break;
      const url = targets[index];
      let entry = session.images.get(url);
      if (entry) {
        touchSessionEntry(session, url, entry);
      } else {
        const current: CachedImageEntry = {
          bytes: 0,
          settled: false,
          promise: loadImage(url, signal).then(result => {
            if (!result) {
              if (session.images.get(url) === current) session.images.delete(url);
              return result;
            }
            current.settled = true;
            if ("buffer" in result) {
              const size = result.buffer.byteLength;
              if (size > MAX_SESSION_BYTES) {
                // Over budget: this chapter still gets its copy, but the book does not pin it.
                if (session.images.get(url) === current) session.images.delete(url);
                return result;
              }
              current.bytes = size;
              session.bytes += size;
            }
            touchSessionEntry(session, url, current);
            evictSessionCache(session, url);
            return result;
          }),
        };
        entry = current;
        session.images.set(url, current);
        evictSessionCache(session, url);
      }
      const result = await entry.promise;
      if (!result || signal.aborted) return;
      if ("buffer" in result) {
        if (result.buffer.byteLength) urls.set(url, options.makeImageUrl!(result.buffer));
      } else {
        failures.push({ url, reason: result.error });
      }
    }
  }));
  return { urls, failures };
}
