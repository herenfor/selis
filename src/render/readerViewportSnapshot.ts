import { invoke } from "@tauri-apps/api/core";
import { selisProtocolOrigin } from "../platform/selisProtocol";
import { DEFAULT_MAX_PIXELS } from "./curlPoc/curlGeometry";
import { CurlMeshRenderer } from "./curlPoc/curlMeshRenderer";
import type { CurlRenderer } from "./curlPoc/types";
import { readSnapPosition } from "./nativeSnapPosition";
import { paperBackground, reversePaperColor } from "./pageOverlay";

interface ViewportRect extends Pick<DOMRect, "left" | "top" | "width" | "height"> {
  viewportWidth?: number;
  viewportHeight?: number;
}
interface Viewport {
  rect: ViewportRect;
  dpr: number;
  key: string;
}
interface SnapshotMeta { id: string; url: string; width: number; height: number; mime: string }
export type SnapshotProvider = (viewport: Viewport, signal: AbortSignal) => Promise<ImageBitmap>;

const RETRY_MS = [90, 240];
export const PHOTO = '.theme-bg-layer.is-reader[data-bg-kind="image"]';
const BLOCKED = "[data-chapter-seam], [data-turn-exit], [data-turn-enter]";
const CHROME = `.aa-popover:not(.is-warm), .reader-toast, .reader-bookmark-toast, .shelf-toast,
  .mobile-reader-header.is-visible, .whisper-footer.is-mobile, .reader-top-bar.is-visible,
  .titlebar-reader, .tts-player-bar, [data-overlay-input="true"]`;

function covered(doc: Document, rect: DOMRect): boolean {
  for (const node of doc.querySelectorAll(CHROME)) {
    const box = node.getBoundingClientRect();
    if (!box.width || !box.height || box.left >= rect.left + rect.width || box.top >= rect.top + rect.height ||
        box.left + box.width <= rect.left || box.top + box.height <= rect.top) continue;
    const style = doc.defaultView?.getComputedStyle(node);
    if (style?.display !== "none" && style?.visibility !== "hidden" && style?.opacity !== "0") return true;
  }
  return false;
}

function validSize({ width, height }: { width: number; height: number }): boolean {
  return Number.isInteger(width) && Number.isInteger(height) && width > 0 && height > 0 &&
    width * height <= DEFAULT_MAX_PIXELS;
}

function nativeProvider(): SnapshotProvider | undefined {
  const origin = selisProtocolOrigin();
  if (!origin?.startsWith("http") || typeof createImageBitmap !== "function") return;
  return async ({ rect }, signal) => {
    const meta = await invoke<SnapshotMeta>("reader_capture_viewport_snapshot", {
      rect, maxPixels: DEFAULT_MAX_PIXELS,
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
      // PixelCopy/WIC already cropped and capped the JPEG.
      return await createImageBitmap(blob);
    } finally {
      if (!consumed) void invoke("reader_release_viewport_snapshot", { id: meta.id }).catch(() => {});
    }
  };
}

export interface SnapshotOptions {
  iframe: HTMLIFrameElement;
  viewer: HTMLElement;
  readonly offsets: readonly number[];
  read(): number;
  layoutKey(): string;
  snapshotProvider?: SnapshotProvider;
  createRenderer?: (canvas: HTMLCanvasElement) => CurlRenderer;
}

export interface WarmSheet {
  renderer: CurlRenderer;
  canvas: HTMLCanvasElement;
  aspect: number;
  backColor: [number, number, number];
}

/** Page textures scoped to one paginator document (book/chapter) and layout.
 * Only the idle path may allocate/decode/upload. take() never starts work. */
export class ReaderViewportSnapshot {
  private readonly provider: SnapshotProvider | undefined;
  private readonly listeners = new AbortController();
  private readonly observer?: MutationObserver;
  private readonly visualHost: Element | null = null;
  private readonly resize?: ResizeObserver;
  private timer?: ReturnType<typeof setTimeout>;
  private frame?: number;
  private pending?: AbortController;
  private canvas?: HTMLCanvasElement;
  private renderer?: CurlRenderer;
  private scope?: string;
  private retry = 0;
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
    viewer.addEventListener("scroll", () => { if (!this.moving) this.settled(); }, { signal });
    const selected = () => doc.defaultView?.getSelection?.()?.isCollapsed === false;
    let visible = selected();
    doc.addEventListener("selectionchange", () => {
      const wasVisible = visible;
      visible = selected();
      if (visible || wasVisible) this.invalidate();
    }, { signal });
    const onResource = (event: Event) => {
      // A fallback flip's temporary media clones don't change the chapter.
      if (!(event.target as Element)?.closest?.("[data-reader-flip-layer], [data-reader-cover-layer]")) this.invalidate();
    };
    doc.addEventListener("load", onResource, { signal, capture: true });
    doc.addEventListener("error", onResource, { signal, capture: true });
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
        "data-chapter-seam", "data-turn-exit", "data-turn-enter",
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

  private viewport(offset?: number): Viewport | undefined {
    const { iframe, viewer, read, offsets, layoutKey } = this.options;
    const doc = iframe.ownerDocument;
    const content = viewer.ownerDocument;
    if (!iframe.isConnected || !viewer.isConnected || doc.hidden || iframe.style.visibility === "hidden" ||
        (iframe.contentDocument && iframe.contentDocument !== content) || content.fonts?.status === "loading" ||
        iframe.closest(BLOCKED) || doc.querySelector(PHOTO) ||
        content.defaultView?.getSelection?.()?.isCollapsed === false) return;
    const box = iframe.getBoundingClientRect();
    const { left, top, width, height } = box;
    const win = doc.defaultView;
    const dpr = win?.devicePixelRatio || 1;
    const viewportWidth = win?.innerWidth, viewportHeight = win?.innerHeight;
    if (!(width > 0 && height > 0) || left < -0.5 || top < -0.5 ||
        left + width > (viewportWidth ?? Infinity) + 0.5 || top + height > (viewportHeight ?? Infinity) + 0.5) return;
    const scope = [layoutKey(), this.generation, left, top, width, height, dpr, viewportWidth, viewportHeight].join(":");
    if (this.scope && this.scope !== scope) this.renderer?.clearPageTextures();
    this.scope = scope;
    if (offset === undefined) {
      const snap = readSnapPosition(offsets, read());
      if (!snap?.aligned) return;
      offset = snap.snapLeft;
      if (!this.pending && this.renderer?.usePageTexture(`${scope}:${offset}`)) return;
      // Check before capture and again before upload. Chrome can animate out
      // without a resize or a mutation inside the chapter.
      if (covered(doc, box)) {
        this.schedule(120);
        return;
      }
    }
    const rect = { left: Math.max(0, left), top: Math.max(0, top), width, height, viewportWidth, viewportHeight };
    return { rect, dpr, key: `${scope}:${offset}` };
  }

  private unschedule(): void {
    clearTimeout(this.timer);
    if (this.frame !== undefined) cancelAnimationFrame(this.frame);
    this.frame = undefined;
  }

  private schedule(delay?: number): void {
    if (!this.provider || this.disabled || this.moving || this.contact || this.lost) return;
    this.unschedule();
    const start = () => { this.frame = undefined; void this.warm(); };
    if (delay) this.timer = setTimeout(start, delay);
    else this.frame = requestAnimationFrame(() => { this.frame = requestAnimationFrame(start); });
  }

  readonly invalidate = (): void => {
    this.generation++;
    this.scope = undefined;
    this.renderer?.clearPageTextures();
    this.pending?.abort();
    this.retry = 0;
    if (this.moving) this.onStale();
    this.schedule();
  };

  setContact(active: boolean): void {
    this.contact = active;
    if (active) this.unschedule();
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
      renderer.setPageTexture(bitmap, viewport.key);
      this.retry = 0;
    } catch (error) {
      if (!this.renderer && !this.lost) this.dispose();
      else if (!pending.signal.aborted && this.retry < RETRY_MS.length && /busy|unavailable|timeout/i.test(String(error))) {
        this.schedule(RETRY_MS[this.retry++]);
      }
    } finally {
      bitmap?.close();
      this.pending = undefined;
      if (pending.signal.aborted) this.schedule();
    }
  }

  pause(): void {
    this.moving = true;
    this.unschedule();
    this.pending?.abort();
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

  take(offset: number): WarmSheet | undefined {
    this.pause();
    // A setting and a turn may arrive in the same task, before the observer fires.
    if (this.hasRelevantMutation(this.observer?.takeRecords() ?? [])) this.invalidate();
    if (!this.canvas || !this.renderer) return;
    const viewport = this.viewport(offset);
    if (!viewport || !this.renderer.usePageTexture(viewport.key)) return;
    const backColor = reversePaperColor(paperBackground(this.options.viewer.ownerDocument));
    return { canvas: this.canvas, renderer: this.renderer, aspect: viewport.rect.height / viewport.rect.width, backColor };
  }

  settled(): void {
    this.moving = false;
    // The old page may still be in native capture when a scroll lands. Its
    // completion will rearm warmup if the two-frame window has already passed.
    this.pending?.abort();
    this.retry = 0;
    this.schedule();
  }

  dispose(): void {
    this.disabled = true;
    this.unschedule();
    this.pending?.abort();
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
