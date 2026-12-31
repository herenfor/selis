import type { PDFDocumentProxy, PDFDocumentLoadingTask, PDFWorker } from "pdfjs-dist";
import type { Book, TocNode } from "../types";
import type { PdfSource } from "./range";

const CHAPTER = "__reader__/pdf.xhtml";
const CHUNK = 64 * 1024;
const OPEN_TIMEOUT_MS = 30_000;
const OUTLINE_TIMEOUT_MS = 10_000;
const PAGE_TIMEOUT_MS = 30_000;
const WORKER_DESTROY_GRACE_MS = 1_000;

type PromiseWithResolversFn = (<T>() => {
  promise: Promise<T>;
  resolve: (value: T | PromiseLike<T>) => void;
  reject: (reason?: unknown) => void;
}) & { __selisPolyfill?: true };

// PDF.js 6.x legacy builds assume Chrome >= 119 (Promise.withResolvers).
// Install a minimal polyfill on older WebViews (108-118) and report whether it
// was needed, because dedicated Web Workers in those engines also lack it.
function ensurePromiseWithResolvers(): boolean {
  const ctor = Promise as PromiseConstructor & { withResolvers?: PromiseWithResolversFn };
  if (typeof ctor.withResolvers !== "function") {
    const polyfill: PromiseWithResolversFn = function withResolvers<T>() {
      let resolve!: (value: T | PromiseLike<T>) => void;
      let reject!: (reason?: unknown) => void;
      const promise = new Promise<T>((res, rej) => { resolve = res; reject = rej; });
      return { promise, resolve, reject };
    };
    polyfill.__selisPolyfill = true;
    Object.defineProperty(Promise, "withResolvers", {
      configurable: true,
      writable: true,
      value: polyfill,
    });
  }
  return ctor.withResolvers?.__selisPolyfill === true;
}

function raceTimeout<T>(promise: Promise<T>, ms: number, onTimeout: () => Error): Promise<T> {
  let timer: ReturnType<typeof setTimeout> | undefined;
  const timeout = new Promise<never>((_, reject) => {
    timer = setTimeout(() => reject(onTimeout()), ms);
  });
  return Promise.race([promise, timeout]).finally(() => {
    if (timer !== undefined) clearTimeout(timer);
  });
}

interface PdfDocumentSession {
  doc: Promise<PDFDocumentProxy>;
  failed: Promise<never>;
  dispose(reason: unknown, workerBroken?: boolean): void;
  readonly stopped: boolean;
}

// Resolve the original outline hierarchy. Internal fragments use zero-based physical pages.
async function outline(doc: PDFDocumentProxy): Promise<TocNode[]> {
  type Items = NonNullable<Awaited<ReturnType<PDFDocumentProxy["getOutline"]>>>;
  async function convert(items: Items): Promise<TocNode[]> {
    const nodes: TocNode[] = [];
    for (const item of items) {
      let page = -1;
      try {
        const dest = typeof item.dest === "string" ? await doc.getDestination(item.dest) : item.dest;
        if (dest?.[0] != null) page = typeof dest[0] === "number" ? dest[0] : await doc.getPageIndex(dest[0]);
      } catch { /* A stale optional destination must not prevent reading. */ }
      const valid = Number.isInteger(page) && page >= 0 && page < doc.numPages;
      nodes.push({ label: item.title, href: valid ? `${CHAPTER}#page-${page}` : "", disabled: !valid, children: await convert(item.items) });
    }
    return nodes;
  }
  return convert(await doc.getOutline() ?? []);
}

async function raster(doc: PDFDocumentProxy, index: number, signal: AbortSignal): Promise<Blob> {
  signal.throwIfAborted();
  const page = await doc.getPage(index + 1);
  let canvas: HTMLCanvasElement | undefined;
  const validSize = (size: number) => Number.isFinite(size) && size > 0;
  try {
    signal.throwIfAborted();
    // PDF.js exposes the visible box (MediaBox clipped to CropBox) as view.
    const [left, bottom, right, top] = page.view;
    const base = page.getViewport({ scale: 1 });
    if (![right - left, top - bottom, base.width, base.height].every(validSize)) throw new Error("PDF 页面尺寸无效");
    const desiredWidth = Math.max(1024, Math.min(2400, window.innerWidth * window.devicePixelRatio));
    const scale = Math.min(desiredWidth / base.width, 2000 / Math.sqrt(base.width) / Math.sqrt(base.height), 8192 / Math.max(base.width, base.height));
    const viewport = page.getViewport({ scale });
    if (![viewport.width, viewport.height].every(validSize)) throw new Error("PDF 页面尺寸无效");
    const surface = canvas = document.createElement("canvas");
    surface.width = Math.ceil(viewport.width);
    surface.height = Math.ceil(viewport.height);
    const render = page.render({ canvas, viewport, background: "white" });
    const abort = () => render.cancel();
    signal.addEventListener("abort", abort, { once: true });
    try { await render.promise; } finally { signal.removeEventListener("abort", abort); }
    signal.throwIfAborted();
    const blob = await new Promise<Blob>((resolve, reject) => surface.toBlob(value => value ? resolve(value) : reject(new Error("PDF 页面绘制失败")), "image/png"));
    signal.throwIfAborted();
    return blob;
  } finally {
    if (canvas) canvas.width = canvas.height = 0;
    page.cleanup();
  }
}

export async function loadPdfBook(source: PdfSource, fileName: string,
  loadPdfJs: (url: string) => Promise<typeof import("pdfjs-dist")> = url => import(/* @vite-ignore */ url),
): Promise<Book> {
  let current: PdfDocumentSession | undefined;
  const lifetime = new AbortController();
  function close() {
    if (lifetime.signal.aborted) return;
    lifetime.abort();
    current?.dispose(lifetime.signal.reason);
    source.close();
  }
  try {
    const useMainThreadWorker = ensurePromiseWithResolvers();
    const base = new URL("./pdfjs/", document.baseURI).href;
    const pdf = await loadPdfJs(base + "pdf.min.mjs");
    const workerSrc = base + "pdf.worker.min.mjs";
    pdf.GlobalWorkerOptions.workerSrc = workerSrc;
    if (useMainThreadWorker && typeof pdf.PDFWorker === "function"
      && !(globalThis as { pdfjsWorker?: unknown }).pdfjsWorker) {
      // Preload the worker module on the polyfilled main thread so PDF.js routes through
      // its built-in fake worker instead of spawning a worker missing Promise.withResolvers.
      await (loadPdfJs as (url: string) => Promise<unknown>)(workerSrc);
    }
    const initial = await source.read(0, Math.min(CHUNK, source.length));
    function openDocument(): PdfDocumentSession {
      let task: PDFDocumentLoadingTask | undefined;
      let webWorker: Worker | undefined;
      let pdfWorker: PDFWorker | undefined;
      let rejectRead!: (reason: unknown) => void;
      const failed = new Promise<never>((_, reject) => { rejectRead = reject; });
      void failed.catch(() => {});
      let stopped = false;
      let pending = Promise.resolve();
      let session: PdfDocumentSession | undefined;
      function cleanupWorker() {
        if (webWorker) {
          webWorker.removeEventListener("error", onWorkerError);
          webWorker.removeEventListener("messageerror", onWorkerError);
        }
        pdfWorker?.destroy();
        webWorker?.terminate();
        pdfWorker = undefined;
        webWorker = undefined;
      }
      function dispose(reason: unknown, workerBroken = false) {
        if (stopped) return;
        stopped = true;
        if (current === session) current = undefined;
        rejectRead(reason);
        if (webWorker) {
          webWorker.removeEventListener("error", onWorkerError);
          webWorker.removeEventListener("messageerror", onWorkerError);
        }
        let destroy: Promise<void> | undefined;
        try {
          destroy = task?.destroy().catch(workerBroken ? () => {} : console.error);
        } catch (error) {
          if (!workerBroken) console.error(error);
        }
        if (workerBroken || !destroy) {
          cleanupWorker();
        } else {
          let timer: ReturnType<typeof setTimeout> | undefined;
          const finish = () => {
            if (timer !== undefined) { clearTimeout(timer); timer = undefined; }
            cleanupWorker();
          };
          timer = setTimeout(finish, WORKER_DESTROY_GRACE_MS);
          void destroy.finally(finish);
        }
      }
      function onWorkerError(event: Event) {
        const detail = "message" in event && typeof (event as ErrorEvent).message === "string"
          ? (event as ErrorEvent).message.trim()
          : "";
        dispose(new Error(detail ? `PDF 解析进程异常：${detail}` : "PDF 解析进程异常，请重试"), true);
      }
      class Range extends pdf.PDFDataRangeTransport {
        requestDataRange(begin: number, end: number) {
          pending = pending.then(async () => {
            if (stopped) return;
            const chunk = await source.read(begin, end);
            if (!stopped) this.onDataRange(begin, chunk);
          }).catch(reason => {
            // PDF.js has no way to reject a PDFDataRangeTransport request. Discard
            // this worker's stalled reader, not the source used by later pages.
            dispose(new Error(reason?.message ?? String(reason)));
          });
        }
      }
      if (!useMainThreadWorker && typeof Worker === "function" && typeof pdf.PDFWorker?.create === "function") {
        try {
          webWorker = new Worker(workerSrc, { type: "module" });
          webWorker.addEventListener("error", onWorkerError);
          webWorker.addEventListener("messageerror", onWorkerError);
          pdfWorker = pdf.PDFWorker.create({ port: webWorker });
        } catch {
          cleanupWorker();
        }
      }
      if (stopped) {
        session = { doc: failed, failed, dispose, get stopped() { return stopped; } };
        return session;
      }
      const range = new Range(source.length, initial.slice(), true);
      try {
        task = pdf.getDocument({
          range, rangeChunkSize: CHUNK, disableAutoFetch: true, disableStream: true,
          disableWorkerRendering: true, cMapUrl: base + "cmaps/", standardFontDataUrl: base + "standard_fonts/",
          wasmUrl: base + "wasm/", iccUrl: base + "iccs/",
          ...(pdfWorker ? { worker: pdfWorker } : {}),
        });
      } catch (error) {
        cleanupWorker();
        throw error;
      }
      session = {
        doc: Promise.race([task.promise, failed]),
        failed,
        dispose,
        get stopped() { return stopped; },
      };
      return session;
    }
    const opened = current = openDocument();
    const doc = await raceTimeout(opened.doc, OPEN_TIMEOUT_MS, () => {
      const error = new Error("PDF 打开超时，请重试");
      opened.dispose(error, true);
      return error;
    });
    if (doc.numPages < 1) throw new Error("PDF 没有可阅读的页面");
    const pages = Array.from({ length: doc.numPages }, (_, i) => ({ path: `pdf/page-${i + 1}`, doublePage: false }));
    const toc = await raceTimeout(
      Promise.race([outline(doc), opened.failed]),
      OUTLINE_TIMEOUT_MS,
      () => {
        const error = new Error("PDF 目录读取超时");
        opened.dispose(error, true);
        return error;
      },
    ).catch(() => []);
    let renderTail = Promise.resolve();
    return {
      sourceFormat: "pdf", version: 3, opfPath: "", metadata: { title: fileName.replace(/\.pdf$/i, ""), identifier: "", language: "" },
      manifest: new Map([["pages", { id: "pages", href: CHAPTER, properties: [], mediaType: "application/xhtml+xml" }]]),
      spine: [{ idref: "pages", linear: true }], guide: [], toc, resources: new Map(), fixedLayout: true, issues: [], drmProtected: false,
      comicPages: pages, archive: { close },
      pdfPage(index, signal) {
        // Bound simultaneous canvas allocation even when the user scrubs through many pages.
        const result = renderTail.then(async () => {
          lifetime.signal.throwIfAborted();
          signal.throwIfAborted();
          const active = current && !current.stopped ? current : (current = openDocument());
          const pageAbort = new AbortController();
          const forwardAbort = () => pageAbort.abort(signal.reason);
          const forwardClose = () => pageAbort.abort(lifetime.signal.reason);
          signal.addEventListener("abort", forwardAbort, { once: true });
          lifetime.signal.addEventListener("abort", forwardClose, { once: true });
          const aborted = new Promise<never>((_, reject) => {
            const rejectAbort = () => reject(pageAbort.signal.reason ?? new DOMException("Aborted", "AbortError"));
            if (pageAbort.signal.aborted) rejectAbort();
            else pageAbort.signal.addEventListener("abort", rejectAbort, { once: true });
          });
          void aborted.catch(() => {});
          try {
            return await raceTimeout(
              Promise.race([
                active.doc.then(doc => raster(doc, index, pageAbort.signal)),
                active.failed,
                aborted,
              ]),
              PAGE_TIMEOUT_MS,
              () => {
                const error = new Error("PDF 页面渲染超时，请重试");
                pageAbort.abort(error);
                active.dispose(error, true);
                return error;
              },
            );
          } catch (error) {
            if (!pageAbort.signal.aborted) pageAbort.abort(error);
            throw error;
          } finally {
            signal.removeEventListener("abort", forwardAbort);
            lifetime.signal.removeEventListener("abort", forwardClose);
          }
        });
        renderTail = result.then(() => {}, () => {});
        return result;
      },
    };
  } catch (error) {
    close();
    if ((error as Error)?.name === "PasswordException") throw new Error("暂不支持需要密码的 PDF");
    throw error;
  }
}
