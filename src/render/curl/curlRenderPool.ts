import { DEFAULT_MAX_PIXELS } from "./curlGeometry";
import { CurlMeshRenderer } from "./curlMeshRenderer";
import type { CurlRenderer } from "./types";

export interface CurlPoolLease {
  readonly id: number;
  readonly canvas: HTMLCanvasElement;
  readonly renderer: CurlRenderer;
  readonly contextEpoch: number;
  release(): void;
}

/**
 * Reader-session-scoped shared WebGL2 renderer pool (one per outer Document).
 *
 * Keeps ONE WebGL2 canvas, ONE compiled CurlMeshRenderer, ONE bounded GPU
 * texture LRU, and ONE shared scratch 2D canvas alive across chapter switches
 * within an active reading session, eliminating per-chapter context churn and
 * preserving warm textures for instant forward/backward chapter seams.
 * Fully releases WebGL2 resources when the user leaves the reader.
 */
export class CurlRenderPool {
  private canvasListeners?: AbortController;
  private canvas?: HTMLCanvasElement;
  private renderer?: CurlRenderer;
  private scratchCanvas?: HTMLCanvasElement;
  private pipelinesWarmed = false;
  private pipelinesWarmedSpread = false;
  private lost = false;
  private _sessionEpoch = 1;
  private _contextEpoch = 0;
  private nextLeaseId = 0;
  private activeLease: { id: number; onLost: () => void } | null = null;
  private rasterTail: Promise<void> = Promise.resolve();
  private readonly lostListeners = new Set<() => void>();
  private readonly restoredListeners = new Set<() => void>();

  constructor(private readonly doc: Document) {}

  get sessionEpoch(): number {
    return this._sessionEpoch;
  }

  get contextEpoch(): number {
    return this._contextEpoch;
  }

  get isContextLost(): boolean {
    return this.lost;
  }

  get isLeased(): boolean {
    return this.activeLease !== null;
  }

  get currentCanvas(): HTMLCanvasElement | undefined {
    return this.canvas;
  }

  get currentRenderer(): CurlRenderer | undefined {
    return this.renderer;
  }

  subscribeContextEvents(onLost: () => void, onRestored: () => void): () => void {
    this.lostListeners.add(onLost);
    this.restoredListeners.add(onRestored);
    return () => {
      this.lostListeners.delete(onLost);
      this.restoredListeners.delete(onRestored);
    };
  }

  private ensureCanvas(): HTMLCanvasElement {
    if (this.canvas) return this.canvas;
    const canvas = this.doc.createElement("canvas");
    canvas.style.cssText = "position:absolute;inset:0;width:100%;height:100%;pointer-events:none;z-index:5";
    canvas.setAttribute("aria-hidden", "true");
    this.canvasListeners?.abort();
    const canvasAbort = this.canvasListeners = new AbortController();
    canvas.addEventListener(
      "webglcontextlost",
      (event) => {
        if (this.canvas !== canvas) return;
        event.preventDefault();
        this.lost = true;
        this._contextEpoch++;
        this.pipelinesWarmed = false;
        this.pipelinesWarmedSpread = false;
        const lease = this.activeLease;
        this.activeLease = null;
        this.renderer?.dispose();
        this.renderer = undefined;
        lease?.onLost();
        for (const fn of this.lostListeners) fn();
      },
      { signal: canvasAbort.signal },
    );
    canvas.addEventListener(
      "webglcontextrestored",
      () => {
        if (this.canvas !== canvas) return;
        this.lost = false;
        this._contextEpoch++;
        for (const fn of this.restoredListeners) fn();
      },
      { signal: canvasAbort.signal },
    );
    this.canvas = canvas;
    return canvas;
  }

  ensureRenderer(): { canvas: HTMLCanvasElement; renderer: CurlRenderer; contextEpoch: number } | null {
    if (this.lost) return null;
    const canvas = this.ensureCanvas();
    if (!this.renderer) {
      this.renderer = new CurlMeshRenderer(canvas);
      this._contextEpoch++;
      this.pipelinesWarmed = false;
      this.pipelinesWarmedSpread = false;
    }
    return { canvas, renderer: this.renderer, contextEpoch: this._contextEpoch };
  }

  /** Pre-compile GLSL programs, allocate capped drawing buffer, and run representative PSO draw. */
  warm(width?: number, height?: number, dpr?: number, spread = false): boolean {
    if (this.lost || this.activeLease) return false;
    let ready: { canvas: HTMLCanvasElement; renderer: CurlRenderer } | null;
    try {
      ready = this.ensureRenderer();
    } catch {
      this.releaseContext();
      return false;
    }
    if (!ready) return false;
    const win = this.doc.defaultView;
    const w = width && width > 0 ? width : Math.max(64, win?.innerWidth || 384);
    const h = height && height > 0 ? height : Math.max(64, win?.innerHeight || 640);
    const ratio = dpr && dpr > 0 ? dpr : (win?.devicePixelRatio || 1);
    try {
      ready.renderer.resize(w, h, ratio, DEFAULT_MAX_PIXELS);
      if (!this.pipelinesWarmed || (spread && !this.pipelinesWarmedSpread)) {
        const ok = ready.renderer.warmPipelines?.(spread) ?? true;
        if (ok) {
          this.pipelinesWarmed = true;
          if (spread) this.pipelinesWarmedSpread = true;
        }
        return ok;
      }
      return true;
    } catch {
      return false;
    }
  }

  acquireLease(onLost: () => void): CurlPoolLease | null {
    if (this.lost || this.activeLease) return null;
    let ready: { canvas: HTMLCanvasElement; renderer: CurlRenderer; contextEpoch: number } | null;
    try {
      ready = this.ensureRenderer();
    } catch {
      return null;
    }
    if (!ready) return null;
    const id = ++this.nextLeaseId;
    this.activeLease = { id, onLost };
    let released = false;
    return {
      id,
      canvas: ready.canvas,
      renderer: ready.renderer,
      contextEpoch: ready.contextEpoch,
      release: () => {
        if (released) return;
        released = true;
        if (this.activeLease?.id !== id) return;
        this.activeLease = null;
        this.renderer?.unpinPageTextures?.();
        this.canvas?.remove();
      },
    };
  }

  /** Direct scratch canvas access for synchronous fallback turns (outside async queue). */
  getScratchCanvas(): HTMLCanvasElement | undefined {
    return this.scratchCanvas;
  }

  setScratchCanvas(canvas: HTMLCanvasElement | undefined): void {
    this.scratchCanvas = canvas;
  }

  /** Serialize off-frame rasterize -> createImageBitmap work so scratch pixels are never clobbered. */
  runSerializedRaster<T>(
    task: (
      getScratch: () => HTMLCanvasElement | undefined,
      setScratch: (canvas: HTMLCanvasElement | undefined) => void,
    ) => Promise<T>,
  ): Promise<T> {
    const prev = this.rasterTail;
    let releaseQueue!: () => void;
    this.rasterTail = new Promise<void>((resolve) => {
      releaseQueue = resolve;
    });
    return prev.then(async () => {
      try {
        return await task(
          () => this.scratchCanvas,
          (canvas) => {
            this.scratchCanvas = canvas;
          },
        );
      } finally {
        releaseQueue();
      }
    });
  }

  /** Reset session boundary (book switch or leaving reader). */
  resetSession(options?: { dispose?: boolean }): void {
    this._sessionEpoch++;
    this.activeLease = null;
    this.renderer?.unpinPageTextures?.();
    this.canvas?.remove();
    if (options?.dispose) {
      this.releaseContext();
      this.releaseScratchCanvas();
    } else {
      this.renderer?.clearPageTextures();
    }
  }

  private releaseScratchCanvas(): void {
    if (this.scratchCanvas) {
      this.scratchCanvas.width = 0;
      this.scratchCanvas.height = 0;
      this.scratchCanvas = undefined;
    }
  }

  private releaseContext(): void {
    this.canvasListeners?.abort();
    this.canvasListeners = undefined;
    const canvas = this.canvas;
    const wasLost = this.lost;
    this.canvas = undefined;
    this.renderer?.dispose();
    this.renderer = undefined;
    this.pipelinesWarmed = false;
    this.pipelinesWarmedSpread = false;
    this.lost = false;
    this._contextEpoch++;
    canvas?.remove();
    if (canvas && !wasLost) {
      try {
        canvas.getContext("webgl2")?.getExtension("WEBGL_lose_context")?.loseContext();
      } catch { /* Non-WebGL test stub */ }
    }
  }
}

const poolsByDocument = new WeakMap<Document, CurlRenderPool>();

export function getCurlRenderPool(doc: Document): CurlRenderPool {
  let pool = poolsByDocument.get(doc);
  if (!pool) {
    pool = new CurlRenderPool(doc);
    poolsByDocument.set(doc, pool);
  }
  return pool;
}

export function warmCurlRendererPool(
  doc: Document | null | undefined,
  options?: { width?: number; height?: number; dpr?: number; spread?: boolean },
): boolean {
  if (!doc) return false;
  return getCurlRenderPool(doc).warm(options?.width, options?.height, options?.dpr, options?.spread === true);
}

export function resetCurlRendererPool(
  doc: Document | null | undefined,
  options?: { dispose?: boolean },
): void {
  if (!doc) return;
  poolsByDocument.get(doc)?.resetSession(options);
}
