import { invoke } from "@tauri-apps/api/core";
import { selisProtocolOrigin } from "../platform/selisProtocol";
import { DEFAULT_MAX_PIXELS } from "./curl/curlGeometry";
import { CurlMeshRenderer } from "./curl/curlMeshRenderer";
import type { CurlRenderer } from "./curl/types";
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

function isTransientOverlayNode(node: Node | null): boolean {
  let current: Node | null = node;
  while (current) {
    if (current.nodeType === 1) {
      const el = current as Element;
      const tag = el.tagName?.toLowerCase() ?? "";
      if (
        tag.startsWith("epub-flip-") ||
        tag.startsWith("epub-cover-") ||
        el.hasAttribute?.("data-reader-flip-layer") ||
        el.hasAttribute?.("data-reader-cover-layer")
      ) {
        return true;
      }
    }
    current = current.parentNode;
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
  /** Host-owned signal: true while any outer UI overlay or transition covers the viewport. */
  snapshotBlocked?: boolean;
  /** Host-owned signal: true when an image wallpaper sits behind the reader surface. */
  hasPhotoBackground?: boolean;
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
  private readonly resize?: ResizeObserver;
  private timer?: ReturnType<typeof setTimeout>;
  private frame?: number;
  private pending?: AbortController;
  private canvas?: HTMLCanvasElement;
  private renderer?: CurlRenderer;
  private scope?: string;
  private retry = 0;
  private generation = 0;
  private captureGeneration = 0;
  private lost = false;
  private contact = false;
  private moving = false;
  private externalHold = false;
  private pendingInvalidate = false;
  private blocked: boolean;
  private photoBackground: boolean;
  private disabled = false;

  constructor(private readonly options: SnapshotOptions, private readonly onStale: () => void) {
    this.blocked = Boolean(options.snapshotBlocked);
    this.photoBackground = Boolean(options.hasPhotoBackground);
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
    }
    this.schedule();
  }

  private viewport(offset?: number): Viewport | undefined {
    const { iframe, viewer, read, offsets, layoutKey } = this.options;
    const doc = iframe.ownerDocument;
    const content = viewer.ownerDocument;
    if (this.blocked || this.photoBackground || !iframe.isConnected || !viewer.isConnected ||
        doc.hidden || iframe.style.visibility === "hidden" ||
        (iframe.contentDocument && iframe.contentDocument !== content) || content.fonts?.status === "loading" ||
        content.defaultView?.getSelection?.()?.isCollapsed === false) return;
    const box = iframe.getBoundingClientRect();
    const { left, top, width, height } = box;
    const win = doc.defaultView;
    const dpr = win?.devicePixelRatio || 1;
    // Fractional-DPR Chromium/WebView (e.g. 2560px @ dpr=2.125 -> 1204.7059 CSS px)
    // truncates window.innerWidth/innerHeight to integers while getBoundingClientRect()
    // reports the true sub-pixel layout box; prefer documentElement's box when larger so
    // full-bleed iframes are not rejected and native crop scaling stays sub-pixel exact.
    const rootBox = doc.documentElement?.getBoundingClientRect?.();
    const rawViewportWidth = win?.innerWidth;
    const rawViewportHeight = win?.innerHeight;
    const viewportWidth = rawViewportWidth !== undefined
      ? Math.max(rawViewportWidth, rootBox && rootBox.width > 0 ? rootBox.width : 0)
      : (rootBox && rootBox.width > 0 ? rootBox.width : undefined);
    const viewportHeight = rawViewportHeight !== undefined
      ? Math.max(rawViewportHeight, rootBox && rootBox.height > 0 ? rootBox.height : 0)
      : (rootBox && rootBox.height > 0 ? rootBox.height : undefined);
    if (!(width > 0 && height > 0) || left < -1 || top < -1 ||
        left + width > (viewportWidth ?? Infinity) + 1.5 || top + height > (viewportHeight ?? Infinity) + 1.5) return;
    const scope = [layoutKey(), this.generation, left, top, width, height, dpr, viewportWidth, viewportHeight].join(":");
    if (this.scope && this.scope !== scope) this.renderer?.clearPageTextures();
    this.scope = scope;
    if (offset === undefined) {
      const snap = readSnapPosition(offsets, read());
      if (!snap?.aligned) return;
      offset = snap.snapLeft;
      if (!this.pending && this.renderer?.usePageTexture(`${scope}:${offset}`)) return;
    }
    const rectLeft = Math.max(0, left);
    const rectTop = Math.max(0, top);
    const rectWidth = viewportWidth !== undefined ? Math.min(width, Math.max(1, viewportWidth - rectLeft)) : width;
    const rectHeight = viewportHeight !== undefined ? Math.min(height, Math.max(1, viewportHeight - rectTop)) : height;
    const rect = { left: rectLeft, top: rectTop, width: rectWidth, height: rectHeight, viewportWidth, viewportHeight };
    return { rect, dpr, key: `${scope}:${offset}` };
  }

  private unschedule(): void {
    clearTimeout(this.timer);
    this.timer = undefined;
    if (this.frame !== undefined) cancelAnimationFrame(this.frame);
    this.frame = undefined;
  }

  private schedule(delay?: number, frames: 1 | 2 = 2): void {
    if (!this.provider || this.disabled || this.moving || this.externalHold || this.contact || this.lost ||
        this.blocked || this.photoBackground) return;
    this.unschedule();
    const start = () => { this.timer = undefined; this.frame = undefined; void this.warm(); };
    if (delay) this.timer = setTimeout(start, delay);
    else if (frames === 1) this.frame = requestAnimationFrame(start);
    else this.frame = requestAnimationFrame(() => { this.frame = requestAnimationFrame(start); });
  }

  readonly invalidate = (): void => {
    this.generation++;
    this.captureGeneration++;
    this.scope = undefined;
    this.pending?.abort();
    this.retry = 0;
    if (this.externalHold) {
      this.pendingInvalidate = true;
      return;
    }
    this.renderer?.clearPageTextures();
    if (this.moving) this.onStale();
    this.schedule();
  };

  setBlocked(blocked: boolean): void {
    const next = Boolean(blocked);
    if (this.blocked === next) return;
    this.blocked = next;
    if (next) {
      this.captureGeneration++;
      this.retry = 0;
      this.unschedule();
      this.pending?.abort();
    } else {
      this.schedule();
    }
  }

  setHasPhotoBackground(active: boolean): void {
    const next = Boolean(active);
    if (this.photoBackground === next) return;
    this.photoBackground = next;
    if (next) this.invalidate();
    else this.schedule();
  }

  get hasPhotoBackground(): boolean {
    return this.photoBackground;
  }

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
    if (this.pending || this.disabled || this.moving || this.externalHold || this.contact || this.lost ||
        this.blocked || this.photoBackground || !this.provider) return;
    const viewport = this.viewport();
    if (!viewport) return;
    const captureGeneration = this.captureGeneration;
    const pending = this.pending = new AbortController();
    let bitmap: ImageBitmap | undefined;
    try {
      const renderer = this.renderer ??= this.create();
      bitmap = await this.provider(viewport, pending.signal);
      if (pending.signal.aborted || captureGeneration !== this.captureGeneration ||
          this.blocked || this.viewport()?.key !== viewport.key) return;
      if (!validSize(bitmap)) return;
      const { rect, dpr } = viewport;
      renderer.resize(rect.width, rect.height, dpr, DEFAULT_MAX_PIXELS);
      const uploaded: unknown = renderer.setPageTexture(bitmap, viewport.key);
      if (uploaded === false) return;
      this.retry = 0;
    } catch (error) {
      if (pending.signal.aborted || captureGeneration !== this.captureGeneration || this.disabled) return;
      if (!this.renderer && !this.lost) this.dispose();
      else if (this.retry < RETRY_MS.length && /busy|unavailable|timeout/i.test(String(error))) {
        this.schedule(RETRY_MS[this.retry++]);
      }
    } finally {
      bitmap?.close();
      if (this.pending === pending) this.pending = undefined;
      if (pending.signal.aborted && !this.blocked && !this.pending &&
          this.frame === undefined && this.timer === undefined) {
        this.schedule();
      }
    }
  }

  pause(): void {
    this.moving = true;
    this.unschedule();
    this.pending?.abort();
  }

  private hasRelevantMutation(records: readonly MutationRecord[]): boolean {
    for (const record of records) {
      if (record.type === "attributes" && record.attributeName === "data-reader-cursor-idle") continue;
      if (isTransientOverlayNode(record.target)) continue;
      if (record.type === "childList") {
        const added = Array.from(record.addedNodes ?? []);
        const removed = Array.from(record.removedNodes ?? []);
        if ((added.length > 0 || removed.length > 0) &&
            added.every(isTransientOverlayNode) &&
            removed.every(isTransientOverlayNode)) {
          continue;
        }
      }
      return true;
    }
    return false;
  }

  setExternalHold(held: boolean): void {
    const next = Boolean(held);
    if (this.externalHold === next) return;
    this.externalHold = next;
    if (next) {
      this.pause();
    } else if (this.pendingInvalidate) {
      this.pendingInvalidate = false;
      this.moving = false;
      this.invalidate();
    } else {
      this.settled();
    }
  }

  takeWarmSheet(offset?: number): WarmSheet | undefined {
    if (offset !== undefined) return this.take(offset);
    const snap = readSnapPosition(this.options.offsets, this.options.read());
    if (!snap?.aligned) return;
    return this.take(snap.snapLeft);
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
    // completion will rearm warmup if the frame window has already passed.
    this.pending?.abort();
    this.retry = 0;
    this.schedule(undefined, 1);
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
