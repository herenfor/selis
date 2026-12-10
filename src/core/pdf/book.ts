import type { PDFDocumentProxy, PDFDocumentLoadingTask } from "pdfjs-dist";
import type { Book, TocNode } from "../types";
import type { PdfSource } from "./range";

const CHAPTER = "__reader__/pdf.xhtml";
const CHUNK = 64 * 1024;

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
  let current: { doc: Promise<PDFDocumentProxy>; failed: Promise<never>; dispose(reason: unknown): void } | undefined;
  const lifetime = new AbortController();
  function close() {
    if (lifetime.signal.aborted) return;
    lifetime.abort();
    current?.dispose(lifetime.signal.reason);
    source.close();
  }
  try {
    const base = new URL("./pdfjs/", document.baseURI).href;
    const pdf = await loadPdfJs(base + "pdf.min.mjs");
    pdf.GlobalWorkerOptions.workerSrc = base + "pdf.worker.min.mjs";
    const initial = await source.read(0, Math.min(CHUNK, source.length));
    function openDocument() {
      let task: PDFDocumentLoadingTask | undefined;
      let rejectRead!: (reason: unknown) => void;
      const failed = new Promise<never>((_, reject) => { rejectRead = reject; });
      void failed.catch(() => {});
      let stopped = false;
      let pending = Promise.resolve();
      function dispose(reason: unknown) {
        if (stopped) return;
        stopped = true;
        current = undefined;
        rejectRead(reason);
        void task?.destroy().catch(console.error);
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
      const range = new Range(source.length, initial.slice(), true);
      task = pdf.getDocument({ range, rangeChunkSize: CHUNK, disableAutoFetch: true, disableStream: true,
        disableWorkerRendering: true, cMapUrl: base + "cmaps/", standardFontDataUrl: base + "standard_fonts/",
        wasmUrl: base + "wasm/", iccUrl: base + "iccs/" });
      return { doc: Promise.race([task.promise, failed]), failed, dispose };
    }
    const opened = current = openDocument();
    const doc = await opened.doc;
    if (doc.numPages < 1) throw new Error("PDF 没有可阅读的页面");
    const pages = Array.from({ length: doc.numPages }, (_, i) => ({ path: `pdf/page-${i + 1}`, doublePage: false }));
    const toc = await Promise.race([outline(doc), opened.failed]).catch(() => []);
    let renderTail = Promise.resolve();
    return { sourceFormat: "pdf", version: 3, opfPath: "", metadata: { title: fileName.replace(/\.pdf$/i, ""), identifier: "", language: "" },
      manifest: new Map([["pages", { id: "pages", href: CHAPTER, properties: [], mediaType: "application/xhtml+xml" }]]),
      spine: [{ idref: "pages", linear: true }], guide: [], toc, resources: new Map(), fixedLayout: true, issues: [], drmProtected: false,
      comicPages: pages, archive: { close },
      pdfPage(index, signal) {
        // Bound simultaneous canvas allocation even when the user scrubs through many pages.
        const result = renderTail.then(async () => {
          lifetime.signal.throwIfAborted();
          signal.throwIfAborted();
          const active = current ??= openDocument();
          return Promise.race([active.doc.then(doc => raster(doc, index, signal)), active.failed]);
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
