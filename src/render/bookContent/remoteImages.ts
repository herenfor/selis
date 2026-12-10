import { invoke } from "@tauri-apps/api/core";
import { resolveArchiveHref } from "../../core/archiveReferences";
import { chapterDomAttributeName, chapterElements } from "../chapterDocument";
import { cssResourceReferences } from "../cssRewrite";
import type { SanitizeOptions } from "../sanitize";
import { chapterResourceKind, isDangerousUri, stripChapterElement } from "../sanitizePolicy";
import { externalResource, remoteImageAddress } from "./permissions";

/** Per chapter: enough for a spread's illustrations, small enough to stay fast. */
const MAX_CHAPTER_IMAGES = 4;
/** Per opened book: the grant (and this cache) lives until the book changes. */
const MAX_SESSION_IMAGES = 128;
/** Retained bytes across the book; over budget images are refetched per chapter. */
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

interface ImageSession {
  readonly images: Map<string, Promise<ImageLoad>>;
  /** Bytes currently retained by the session cache. */
  bytes: number;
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
  await Promise.all(imageAddresses(doc, options).map(async url => {
    let pending = session.images.get(url);
    if (!pending) {
      if (session.images.size >= MAX_SESSION_IMAGES) {
        failures.push({ url, reason: "本次阅读的外链图片数量已达上限" });
        return;
      }
      pending = loadImage(url, signal).then(result => {
        if (result && "buffer" in result) {
          if (session.bytes + result.buffer.byteLength <= MAX_SESSION_BYTES) session.bytes += result.buffer.byteLength;
          // Over budget: this chapter still gets its copy, but the book does not pin it.
          else session.images.delete(url);
        }
        return result;
      });
      session.images.set(url, pending);
    }
    const result = await pending;
    if (!result || signal.aborted) return;
    if ("buffer" in result) {
      if (result.buffer.byteLength) urls.set(url, options.makeImageUrl!(result.buffer));
    } else {
      failures.push({ url, reason: result.error });
    }
  }));
  return { urls, failures };
}
