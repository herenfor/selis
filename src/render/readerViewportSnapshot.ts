import { invoke } from "@tauri-apps/api/core";
import { selisProtocolOrigin } from "../platform/selisProtocol";
import { DEFAULT_MAX_PIXELS, pixelSize } from "./curlPoc/curlGeometry";
import { CurlMeshRenderer } from "./curlPoc/curlMeshRenderer";
import type { CurlRenderer } from "./curlPoc/types";

interface Viewport {
  rect: DOMRect;
  dpr: number;
  key: string;
}
interface SnapshotMeta { id: string; url: string; width: number; height: number; mime: string }
export type SnapshotProvider = (viewport: Viewport, signal: AbortSignal) => Promise<ImageBitmap>;

const IDLE_MS = 180;
const PHOTO = '.theme-bg-layer.is-reader[data-bg-kind="image"]';
const BLOCKED = '[data-overlay-input="true"], [data-chapter-seam], [data-turn-exit], [data-turn-enter]';

function validSize({ width, height }: { width: number; height: number }): boolean {
  return Number.isInteger(width) && Number.isInteger(height) && width > 0 && height > 0 &&
    width * height <= DEFAULT_MAX_PIXELS;
}

function nativeProvider(): SnapshotProvider | undefined {
  const origin = selisProtocolOrigin();
  if (!origin?.startsWith("http") || typeof createImageBitmap !== "function") return;
  return async ({ rect, dpr }, signal) => {
    const meta = await invoke<SnapshotMeta>("reader_capture_viewport_snapshot", {
      rect: {
        left: Math.max(0, Math.round(rect.left * dpr)), top: Math.max(0, Math.round(rect.top * dpr)),
        width: Math.round(rect.width * dpr), height: Math.round(rect.height * dpr),
      },
      maxPixels: DEFAULT_MAX_PIXELS,
    });
    let consumed = false;
    try {
      signal.throwIfAborted();
      const path = `/__reader_snapshot/${meta.id}`;
      if (!/^[a-f0-9]{48}$/.test(meta.id) || meta.url !== `selis://localhost${path}` ||
          meta.mime !== "image/jpeg" || !validSize(meta)) throw Error("Invalid snapshot");
      const response = await fetch(origin + path, {
        signal, credentials: "omit", cache: "no-store", redirect: "error", referrerPolicy: "no-referrer",
      });
      if (!response.ok) throw Error("Snapshot unavailable");
      consumed = true;
      const blob = await response.blob();
      signal.throwIfAborted();
      const size = pixelSize(rect.width, rect.height, dpr);
      return await createImageBitmap(blob, { resizeWidth: size.width, resizeHeight: size.height });
    } finally {
      if (!consumed) void invoke("reader_release_viewport_snapshot", { id: meta.id }).catch(() => {});
    }
  };
}

export interface SnapshotOptions {
  iframe: HTMLIFrameElement;
  viewer: HTMLElement;
  read(): number;
  layoutKey(): string;
  snapshotProvider?: SnapshotProvider;
  createRenderer?: (canvas: HTMLCanvasElement) => CurlRenderer;
}

export interface WarmSheet {
  renderer: CurlRenderer;
  canvas: HTMLCanvasElement;
  aspect: number;
}

/** A single texture, scoped to one paginator document (book/chapter) and layout.
 * Only the idle path may allocate/decode/upload. take() never starts work. */
export class ReaderViewportSnapshot {
  private readonly provider: SnapshotProvider | undefined;
  private readonly listeners = new AbortController();
  private readonly observer?: MutationObserver;
  private readonly visualHost: Element | null = null;
  private readonly resize?: ResizeObserver;
  private timer?: ReturnType<typeof setTimeout>;
  private pending?: AbortController;
  private canvas?: HTMLCanvasElement;
  private renderer?: CurlRenderer;
  private ready?: string;
  private generation = 0;
  private lost = false;
  private contact = false;
  private moving = false;
  private disabled = false;

  constructor(private readonly options: SnapshotOptions, private readonly onStale: () => void) {
    this.provider = options.snapshotProvider ?? nativeProvider();
    if (!this.provider) return;
    const { viewer, iframe } = options;
    const doc = viewer.ownerDocument;
    const outer = iframe.ownerDocument;
    const signal = this.listeners.signal;
    // The one intentional scroll while moving is the live target preview.
    viewer.addEventListener("scroll", () => { if (!this.moving) this.invalidate(); }, { signal });
    doc.addEventListener("selectionchange", this.invalidate, { signal });
    doc.addEventListener("load", this.invalidate, { signal, capture: true });
    doc.addEventListener("error", this.invalidate, { signal, capture: true });
    doc.fonts?.addEventListener("loading", this.invalidate, { signal });
    doc.fonts?.addEventListener("loadingdone", this.invalidate, { signal });
    doc.fonts?.addEventListener("loadingerror", this.invalidate, { signal });
    outer.addEventListener("visibilitychange", this.invalidate, { signal });
    // Only scrolling an ancestor of the frame changes the capture origin.
    outer.addEventListener("scroll", event => {
      if ((event.target as Node | null)?.contains(iframe)) this.invalidate();
    }, { signal, capture: true });
    outer.defaultView?.addEventListener("resize", this.invalidate, { signal });
    outer.defaultView?.addEventListener("pageshow", this.invalidate, { signal });
    outer.defaultView?.visualViewport?.addEventListener("resize", this.invalidate, { signal });
    outer.defaultView?.visualViewport?.addEventListener("scroll", this.invalidate, { signal });
    if (typeof ResizeObserver !== "undefined") {
      this.resize = new ResizeObserver(this.invalidate);
      this.resize.observe(iframe);
      this.resize.observe(viewer);
    }
    if (typeof MutationObserver !== "undefined") {
      this.observer = new MutationObserver(records => {
        if (this.hasRelevantMutation(records)) this.invalidate();
      });
      const paint = { attributes: true, childList: true, characterData: true, subtree: true };
      if (doc.head) this.observer.observe(doc.head, paint);
      this.observer.observe(viewer, paint);
      this.observer.observe(doc.documentElement, { attributes: true });
      if (doc.body) this.observer.observe(doc.body, { attributes: true });
      const stage = iframe.closest(".reader");
      if (stage) this.observer.observe(stage, { attributes: true, attributeFilter: [
        "data-overlay-input", "data-chapter-seam", "data-turn-exit", "data-turn-enter",
      ] });
      // The SVG filter can change without changing its URL on the iframe.
      const visual = stage?.querySelector(".reader-visual-overlay-host") ?? null;
      this.visualHost = visual;
      if (visual) this.observer.observe(visual, paint);
      const app = iframe.closest(".app");
      if (app) this.observer.observe(app, { childList: true, attributes: true, attributeFilter: [
        "data-reader-bg-media", "data-theme", "style", "class",
      ] });
      const background = outer.querySelector(".theme-bg-layer.is-reader");
      if (background) this.observer.observe(background, paint);
      this.observer.observe(iframe, { attributes: true, attributeFilter: ["data-frame-active", "class", "style"] });
    }
    this.schedule();
  }

  private viewport(): Viewport | undefined {
    const { iframe, viewer, read, layoutKey } = this.options;
    const doc = iframe.ownerDocument;
    const content = viewer.ownerDocument;
    if (!iframe.isConnected || !viewer.isConnected || doc.hidden || iframe.style.visibility === "hidden" ||
        (iframe.contentDocument && iframe.contentDocument !== content) || content.fonts?.status === "loading" ||
        iframe.closest(BLOCKED) || doc.querySelector(PHOTO) ||
        content.defaultView?.getSelection?.()?.isCollapsed === false) return;
    const rect = iframe.getBoundingClientRect();
    const dpr = doc.defaultView?.devicePixelRatio || 1;
    if (!(rect.width > 0 && rect.height > 0) || rect.left < -0.5 || rect.top < -0.5 ||
        rect.right > (doc.defaultView?.innerWidth ?? Infinity) + 0.5 ||
        rect.bottom > (doc.defaultView?.innerHeight ?? Infinity) + 0.5) return;
    const key = [layoutKey(), read(), this.generation, rect.left, rect.top, rect.width, rect.height, dpr].join(":");
    return { rect, dpr, key };
  }

  private cancel(): void {
    clearTimeout(this.timer);
    this.pending?.abort();
  }

  private schedule(): void {
    if (!this.provider || this.disabled || this.moving || this.contact || this.lost || this.ready) return;
    clearTimeout(this.timer);
    this.timer = setTimeout(() => void this.warm(), IDLE_MS);
  }

  readonly invalidate = (): void => {
    this.generation++;
    this.ready = undefined;
    this.cancel();
    if (this.moving) this.onStale();
    this.schedule();
  };

  setContact(active: boolean): void {
    this.contact = active;
    if (active) this.cancel();
    else this.schedule();
  }

  private create(): CurlRenderer {
    if (!this.canvas) {
      const canvas = this.canvas = this.options.iframe.ownerDocument.createElement("canvas");
      canvas.style.cssText = "position:absolute;inset:0;width:100%;height:100%;pointer-events:none;z-index:5";
      canvas.setAttribute("aria-hidden", "true");
      canvas.addEventListener("webglcontextlost", event => {
        event.preventDefault();
        this.lost = true;
        this.invalidate();
        this.renderer?.dispose();
        this.renderer = undefined;
      }, { signal: this.listeners.signal });
      canvas.addEventListener("webglcontextrestored", () => {
        this.lost = false;
        this.invalidate();
      }, { signal: this.listeners.signal });
    }
    return this.options.createRenderer?.(this.canvas) ?? new CurlMeshRenderer(this.canvas);
  }

  private async warm(): Promise<void> {
    if (this.pending || this.disabled || this.moving || this.contact || this.lost || !this.provider) return;
    const viewport = this.viewport();
    if (!viewport) return;
    const pending = this.pending = new AbortController();
    let bitmap: ImageBitmap | undefined;
    try {
      const renderer = this.renderer ??= this.create();
      bitmap = await this.provider(viewport, pending.signal);
      if (pending.signal.aborted || this.viewport()?.key !== viewport.key) return;
      if (!validSize(bitmap)) return;
      const { rect, dpr } = viewport;
      renderer.resize(rect.width, rect.height, dpr, DEFAULT_MAX_PIXELS);
      renderer.setPageTexture(bitmap);
      this.ready = viewport.key;
    } catch {
      // No WebGL or native bridge: keep ordinary turns usable without diagnostics.
      if (!this.renderer && !this.lost) this.dispose();
    } finally {
      bitmap?.close();
      this.pending = undefined;
      if (pending.signal.aborted) this.schedule();
    }
  }

  pause(): void {
    this.moving = true;
    this.ready = undefined;
    this.cancel();
  }

  private hasRelevantMutation(records: readonly MutationRecord[]): boolean {
    if (!records.length) return false;
    const { iframe } = this.options;
    const visual = this.visualHost;
    const visualDegraded = visual?.getAttribute("data-visual-degraded") === "true";
    for (const record of records) {
      if (record.type === "attributes" && record.attributeName === "data-reader-cursor-idle") continue;
      if (record.type === "attributes" && record.attributeName === "data-visual-degraded") continue;
      if (visualDegraded) {
        if (visual && (record.target === visual || visual.contains(record.target))) continue;
        if (record.target === iframe && record.type === "attributes" && record.attributeName === "style") continue;
      }
      return true;
    }
    return false;
  }

  take(): WarmSheet | undefined {
    const key = this.ready;
    this.pause();
    // A setting and a turn may arrive in the same task, before the observer fires.
    if (!key || this.hasRelevantMutation(this.observer?.takeRecords() ?? []) || !this.canvas || !this.renderer) return;
    const viewport = this.viewport();
    if (!viewport || key !== viewport.key) return;
    return { canvas: this.canvas, renderer: this.renderer, aspect: viewport.rect.height / viewport.rect.width };
  }

  settled(): void {
    this.moving = false;
    this.invalidate();
  }

  dispose(): void {
    this.disabled = true;
    this.cancel();
    this.ready = undefined;
    this.listeners.abort();
    this.observer?.disconnect();
    this.resize?.disconnect();
    this.canvas?.remove();
    this.renderer?.dispose();
    // The canvas belongs to this chapter only. Release even a partially built
    // mesh on shader failure, rather than exhausting WebView's context quota.
    if (this.canvas && !this.options.createRenderer && !this.lost) {
      this.canvas.getContext("webgl2")?.getExtension("WEBGL_lose_context")?.loseContext();
    }
    this.renderer = undefined;
    this.canvas = undefined;
  }
}
