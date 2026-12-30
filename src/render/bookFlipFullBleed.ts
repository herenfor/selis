import {
  flipPerspective,
  readFlipProgress,
  SINGLE_LIFT_DEGREES,
  spineLight,
  type FlipSurface,
  type FlipSurfaceTrack,
} from "./bookFlipSurface";
import type { PageSource } from "./chapterJoin";
import { DEFAULT_MAX_PIXELS, pixelSize } from "./curl/curlGeometry";
import { rasterizePageToCanvas } from "./curl/pageCanvasSnapshot";
import { readSnapPosition } from "./nativeSnapPosition";
import { pageAxisSign, type PageProgression } from "./pagedDirection";
import { bookTurn, paperBackground, reversePaperColor, type PageOverlayOptions } from "./pageOverlay";
import {
  buildCurlTextureKey,
  nativeProvider,
  resolveSurfaceLayoutForIframe,
  waitForVisibleMediaReady,
  type CurlPageSource,
  type SnapshotProvider,
  type SurfaceLayout,
} from "./readerViewportSnapshot";

export type FlipSnapshotQuality = "dom" | "native";

interface FlipBitmapEntry {
  bitmap: ImageBitmap;
  quality: FlipSnapshotQuality;
  bytes: number;
}

const MAX_FLIP_BITMAPS = 6;
const MAX_FLIP_BYTES = 96 * 1024 * 1024;
const RETRY_MS = [90, 240];

/**
 * Only mount a bitmap-backed full-bleed `.app` overlay for intra-chapter hardcover flips
 * when the iframe actually leaves top status-bar or bottom gesture-bar safe-area bands
 * uncovered. Devices with zero safe-area insets (e.g. fullscreen landscape tablets) get
 * 100% native vector sharpness via live DOM clones inside the iframe (`createFlipSurface`).
 */
export function needsSafeAreaBleed(layout: SurfaceLayout | undefined): boolean {
  if (!layout?.fullBleed) return false;
  const bottomGap = layout.fullBleed.height - (layout.contentOffsetY + layout.contentHeight);
  return layout.contentOffsetY > 1 || bottomGap > 1;
}

function validBitmapSize(bmp: { width: number; height: number }): boolean {
  return Number.isInteger(bmp.width) && Number.isInteger(bmp.height) &&
    bmp.width > 0 && bmp.height > 0 && bmp.width * bmp.height <= DEFAULT_MAX_PIXELS;
}

/**
 * Bounded per-document LRU of full-bleed 0..100vh page ImageBitmaps for mobile/tablet
 * hardcover flips (zero WebGL2 dependency; closed & freed cleanly on reader leave).
 */
export class FlipSnapshotPool {
  private readonly cache = new Map<string, FlipBitmapEntry>();
  private totalBytes = 0;
  private _sessionEpoch = 1;
  private scratchCanvas?: HTMLCanvasElement;
  private rasterTail: Promise<void> = Promise.resolve();

  get sessionEpoch(): number {
    return this._sessionEpoch;
  }

  has(key: string, minQuality: FlipSnapshotQuality = "dom"): boolean {
    const entry = this.cache.get(key);
    if (!entry) return false;
    return minQuality === "dom" || entry.quality === "native";
  }

  get(key: string): ImageBitmap | undefined {
    const entry = this.cache.get(key);
    if (!entry) return undefined;
    this.cache.delete(key);
    this.cache.set(key, entry);
    return entry.bitmap;
  }

  put(key: string, bitmap: ImageBitmap, quality: FlipSnapshotQuality): boolean {
    if (!validBitmapSize(bitmap)) {
      bitmap.close();
      return false;
    }
    const existing = this.cache.get(key);
    if (existing) {
      if (existing.quality === "native" && quality === "dom") {
        bitmap.close();
        this.cache.delete(key);
        this.cache.set(key, existing);
        return true;
      }
      this.totalBytes = Math.max(0, this.totalBytes - existing.bytes);
      existing.bitmap.close();
      this.cache.delete(key);
    }
    const bytes = bitmap.width * bitmap.height * 4;
    this.cache.set(key, { bitmap, quality, bytes });
    this.totalBytes += bytes;
    this.evictOverBudget();
    return true;
  }

  evictByPrefix(prefix: string): void {
    for (const [key, entry] of [...this.cache.entries()]) {
      if (!key.startsWith(prefix)) continue;
      this.cache.delete(key);
      this.totalBytes = Math.max(0, this.totalBytes - entry.bytes);
      entry.bitmap.close();
    }
  }

  resetSession(options?: { dispose?: boolean }): void {
    this._sessionEpoch++;
    for (const entry of this.cache.values()) entry.bitmap.close();
    this.cache.clear();
    this.totalBytes = 0;
    if (options?.dispose && this.scratchCanvas) {
      this.scratchCanvas.width = 0;
      this.scratchCanvas.height = 0;
      this.scratchCanvas = undefined;
    }
  }

  runSerializedRaster<T>(
    task: (
      getScratch: () => HTMLCanvasElement | undefined,
      setScratch: (canvas: HTMLCanvasElement | undefined) => void,
    ) => Promise<T>,
  ): Promise<T> {
    const prev = this.rasterTail;
    let release!: () => void;
    this.rasterTail = new Promise<void>((resolve) => { release = resolve; });
    return prev.then(async () => {
      try {
        return await task(
          () => this.scratchCanvas,
          (canvas) => { this.scratchCanvas = canvas; },
        );
      } finally {
        release();
      }
    });
  }

  private evictOverBudget(): void {
    while (this.cache.size > MAX_FLIP_BITMAPS || (this.totalBytes > MAX_FLIP_BYTES && this.cache.size > 1)) {
      const oldest = this.cache.entries().next().value;
      if (!oldest) break;
      const [key, entry] = oldest;
      this.cache.delete(key);
      this.totalBytes = Math.max(0, this.totalBytes - entry.bytes);
      entry.bitmap.close();
    }
  }
}

const poolsByDocument = new WeakMap<Document, FlipSnapshotPool>();

export function getFlipSnapshotPool(doc: Document): FlipSnapshotPool {
  let pool = poolsByDocument.get(doc);
  if (!pool) {
    pool = new FlipSnapshotPool();
    poolsByDocument.set(doc, pool);
  }
  return pool;
}

export function resetFlipSnapshotPool(
  doc: Document | null | undefined,
  options?: { dispose?: boolean },
): void {
  if (!doc) return;
  poolsByDocument.get(doc)?.resetSession(options);
}

export interface FullBleedFlipCaptureOptions {
  readonly iframe: HTMLIFrameElement;
  readonly viewer: HTMLElement;
  readonly offsets: readonly number[];
  readonly progression: PageProgression;
  readonly read: () => number;
  readonly layoutKey?: () => string;
  readonly sourceId?: () => number;
  readonly paintRevision?: () => number;
  readonly snapshotBlocked?: boolean;
  readonly hasPhotoBackground?: boolean;
  readonly spread?: boolean;
  /** Capture full-bleed mobile/tablet bitmaps even when safe-area insets are 0 (used by cover turns). */
  readonly alwaysFullBleed?: boolean;
  readonly snapshotProvider?: SnapshotProvider;
}

function frameOfSource(source: CurlPageSource | null | undefined): HTMLIFrameElement | null {
  return (source?.viewer?.ownerDocument?.defaultView?.frameElement as HTMLIFrameElement | null) ?? null;
}

/**
 * Resolve the shared anchor iframe for cross-layer hardcover flips and spread pre-warming.
 * Prefers a non-`.reader-image-leaf` iframe when available so mobile safe-area full-bleed
 * resolves consistently across `PagedReaderView <-> ImageSpreadReaderView`, falling back to
 * the primary unshifted left-leaf iframe for `pair <-> pair` seams.
 */
export function resolveFlipAnchorIframe(
  earlier: CurlPageSource | null | undefined,
  later: CurlPageSource | null | undefined,
  direction: 1 | -1,
): HTMLIFrameElement | null {
  const earlierFrame = frameOfSource(earlier);
  const laterFrame = frameOfSource(later);
  const primaryFrame = direction === 1 ? (earlierFrame ?? laterFrame) : (laterFrame ?? earlierFrame);
  const alternateFrame = primaryFrame === earlierFrame ? laterFrame : earlierFrame;
  if (primaryFrame && !primaryFrame.closest?.(".reader-image-leaf")) return primaryFrame;
  if (alternateFrame && !alternateFrame.closest?.(".reader-image-leaf")) return alternateFrame;
  return primaryFrame;
}

export interface WarmFlipPageOptions {
  readonly signal?: AbortSignal;
  readonly hasPhotoBackground?: boolean;
  readonly getLatestRevision?: () => number;
  /**
   * Set true for cross-layer / cross-chapter 2-column spread seams so devices without
   * safe-area insets (fullscreen landscape tablets, desktop PC, `pair <-> pair` layers)
   * also pre-warm into `FlipSnapshotPool`. Intra-chapter calls omit this so live DOM
   * clones stay untouched.
   */
  readonly spreadSeam?: boolean;
  /** Warm mobile/tablet full-bleed bitmaps even when safe-area insets are 0 (used by cover turns). */
  readonly alwaysFullBleed?: boolean;
  readonly layoutOverride?: SurfaceLayout;
}

export function hasCachedFlipSpread(
  iframe: HTMLIFrameElement,
  source: CurlPageSource,
  options?: {
    readonly spreadSeam?: boolean;
    readonly layoutOverride?: SurfaceLayout;
  },
): boolean {
  const outerDoc = iframe.ownerDocument;
  if (!outerDoc || !iframe.isConnected || !source.viewer.isConnected) return false;
  const pool = poolsByDocument.get(outerDoc);
  if (!pool) return false;
  const layout = options?.layoutOverride ?? resolveSurfaceLayoutForIframe(iframe, source.viewer, {
    allowBlocked: true,
    blocked: false,
    photoBackground: false,
    checkOwnViewer: false,
  });
  if (!layout) return false;
  if (options?.spreadSeam === false && !needsSafeAreaBleed(layout)) return false;
  const key = buildCurlTextureKey(pool.sessionEpoch, source, layout, source.companion);
  return pool.has(key, "dom");
}

/**
 * Off-frame full-bleed / spread-seam warm-up for hardcover flips so turns hit the
 * `FlipSnapshotPool` ImageBitmap cache in <1ms without synchronous DOM rasterization.
 */
export async function warmFlipPageSource(
  iframe: HTMLIFrameElement,
  source: CurlPageSource,
  options?: WarmFlipPageOptions,
): Promise<boolean> {
  const signal = options?.signal;
  if (signal?.aborted || options?.hasPhotoBackground || typeof createImageBitmap !== "function") return false;
  const outerDoc = iframe.ownerDocument;
  if (!outerDoc || !iframe.isConnected || !source.viewer.isConnected) return false;
  const layout = options?.layoutOverride ?? resolveSurfaceLayoutForIframe(iframe, source.viewer, {
    allowBlocked: true,
    blocked: false,
    photoBackground: false,
    checkOwnViewer: false,
  });
  if (!layout) return false;
  if (!options?.spreadSeam && !options?.alwaysFullBleed && !needsSafeAreaBleed(layout)) return false;
  const resolvedLayout = layout;
  const pool = getFlipSnapshotPool(outerDoc);
  const sessionEpoch = pool.sessionEpoch;
  const initialKey = buildCurlTextureKey(sessionEpoch, source, resolvedLayout, source.companion);
  if (pool.has(initialKey, "dom")) return true;

  const mediaReady = await waitForVisibleMediaReady(source.viewer, signal);
  if (!mediaReady || signal?.aborted || pool.sessionEpoch !== sessionEpoch) return false;
  if (source.companion) {
    const companionReady = await waitForVisibleMediaReady(source.companion.viewer, signal);
    if (!companionReady || signal?.aborted || pool.sessionEpoch !== sessionEpoch) return false;
  }
  const latestRev = options?.getLatestRevision?.();
  if (latestRev !== undefined && latestRev < 0) return false;
  const stableRev = latestRev ?? source.paintRevision;
  const stableSource: CurlPageSource =
    stableRev !== undefined && stableRev !== source.paintRevision ? { ...source, paintRevision: stableRev } : source;
  const key = buildCurlTextureKey(sessionEpoch, stableSource, resolvedLayout, source.companion);
  if (pool.has(key, "dom")) return true;

  return pool.runSerializedRaster(async (getScratch, setScratch) => {
    if (signal?.aborted || pool.sessionEpoch !== sessionEpoch || !iframe.isConnected || !source.viewer.isConnected) {
      return false;
    }
    if (options?.getLatestRevision && stableRev !== undefined && options.getLatestRevision() !== stableRev) return false;
    if (pool.has(key, "dom")) return true;
    const paint = (page: PageSource, lane?: 0 | 1, shift = 0): HTMLCanvasElement | null => {
      const doc = page.viewer.ownerDocument;
      if (!doc || !page.viewer.isConnected) return null;
      const canvas = rasterizePageToCanvas({
        viewer: page.viewer,
        iframe: (doc.defaultView?.frameElement as HTMLIFrameElement | null) ?? iframe,
        progression: page.progression,
        targetOffset: page.offset - shift * pageAxisSign(page.progression),
        lane,
        surfaceWidth: resolvedLayout.rect.width,
        surfaceHeight: resolvedLayout.rect.height,
        contentOffsetX: resolvedLayout.contentOffsetX,
        contentOffsetY: resolvedLayout.contentOffsetY,
        contentWidth: resolvedLayout.contentWidth,
        contentHeight: resolvedLayout.contentHeight,
        dpr: resolvedLayout.dpr,
        maxPixels: DEFAULT_MAX_PIXELS,
        paperColor: paperBackground(doc),
      }, getScratch());
      if (canvas) setScratch(canvas);
      return canvas;
    };
    const companion = stableSource.companion;
    try {
      if (!paint(stableSource, companion && (companion.lane === 0 ? 1 : 0))) return false;
      if (companion && !paint(companion, companion.lane, companion.shift)) return false;
    } catch {
      return false;
    }
    const scratch = getScratch();
    if (!scratch || !validBitmapSize(scratch)) return false;
    try {
      const bitmap = await createImageBitmap(scratch);
      if (signal?.aborted || pool.sessionEpoch !== sessionEpoch) {
        bitmap.close();
        return false;
      }
      if (options?.getLatestRevision && stableRev !== undefined && options.getLatestRevision() !== stableRev) {
        bitmap.close();
        return false;
      }
      return pool.put(key, bitmap, "dom");
    } catch {
      setScratch(undefined);
      return false;
    }
  });
}

/**
 * Lightweight idle Native PixelCopy capturer for mobile/tablet full-bleed hardcover flips.
 * Dormant (zero IPC, zero work) on desktop or whenever `layout.fullBleed` is absent.
 */
export class FlipViewportCapture {
  private readonly provider: SnapshotProvider | undefined;
  private readonly pool: FlipSnapshotPool;
  private timer?: ReturnType<typeof setTimeout>;
  private frame?: number;
  private pending?: AbortController;
  private retry = 0;
  private generation = 0;
  private moving = false;
  private contact = false;
  private blocked: boolean;
  private photoBackground: boolean;
  private disposed = false;

  constructor(private readonly options: FullBleedFlipCaptureOptions) {
    this.blocked = Boolean(options.snapshotBlocked);
    this.photoBackground = Boolean(options.hasPhotoBackground);
    this.provider = options.snapshotProvider ?? nativeProvider();
    this.pool = getFlipSnapshotPool(options.iframe.ownerDocument);
    this.schedule();
  }

  setBlocked(blocked: boolean): void {
    const next = Boolean(blocked);
    if (this.blocked === next) return;
    this.blocked = next;
    if (next) {
      this.generation++;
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

  setContact(active: boolean): void {
    this.contact = active;
    if (active) this.unschedule();
    else this.schedule();
  }

  pause(): void {
    this.moving = true;
    this.unschedule();
    this.pending?.abort();
  }

  settled(): void {
    this.moving = false;
    this.pending?.abort();
    this.retry = 0;
    this.schedule(undefined, 1);
  }

  invalidate(): void {
    this.generation++;
    this.retry = 0;
    this.pending?.abort();
    const id = this.options.sourceId?.();
    if (id && id > 0) this.pool.evictByPrefix(`${this.pool.sessionEpoch}:s${id}:`);
    if (!this.moving) this.schedule();
  }

  dispose(): void {
    this.disposed = true;
    this.unschedule();
    this.pending?.abort();
  }

  private unschedule(): void {
    clearTimeout(this.timer);
    this.timer = undefined;
    if (this.frame !== undefined) cancelAnimationFrame(this.frame);
    this.frame = undefined;
  }

  private schedule(delay?: number, frames: 1 | 2 = 2): void {
    if (!this.provider || this.disposed || this.moving || this.contact || this.blocked || this.photoBackground) return;
    if (typeof requestAnimationFrame !== "function") return;
    this.unschedule();
    const start = () => { this.timer = undefined; this.frame = undefined; void this.warm(); };
    if (delay) this.timer = setTimeout(start, delay);
    else if (frames === 1) this.frame = requestAnimationFrame(start);
    else this.frame = requestAnimationFrame(() => { this.frame = requestAnimationFrame(start); });
  }

  private resolveKey(layout: SurfaceLayout): { key: string; offset: number } | null {
    const snap = readSnapPosition(this.options.offsets, this.options.read());
    if (!snap?.aligned) return null;
    const id = this.options.sourceId?.();
    const page: PageSource = {
      viewer: this.options.viewer,
      progression: this.options.progression,
      offset: snap.snapLeft,
      ...(id && id > 0 ? { sourceId: id } : {}),
      paintRevision: this.options.paintRevision?.() ?? 0,
      layoutKey: this.options.layoutKey?.() ?? "",
    };
    return {
      offset: snap.snapLeft,
      key: buildCurlTextureKey(this.pool.sessionEpoch, page, layout),
    };
  }

  private async warm(): Promise<void> {
    if (this.pending || this.disposed || this.moving || this.contact || this.blocked ||
        this.photoBackground || !this.provider) return;
    const layout = resolveSurfaceLayoutForIframe(this.options.iframe, this.options.viewer, {
      allowBlocked: false,
      blocked: this.blocked,
      photoBackground: this.photoBackground,
      checkOwnViewer: true,
    });
    const wantsFullBleedCapture = Boolean(layout?.fullBleed) && (
      Boolean(this.options.alwaysFullBleed) || needsSafeAreaBleed(layout) || Boolean(this.options.spread)
    );
    if (!wantsFullBleedCapture || Math.abs(layout!.swipeOffset) > 0.5) return;
    const resolvedLayout = layout!;
    const resolved = this.resolveKey(resolvedLayout);
    if (!resolved || this.pool.has(resolved.key, "native")) return;
    const gen = this.generation;
    const epoch = this.pool.sessionEpoch;
    const pending = this.pending = new AbortController();
    try {
      const bitmap = await this.provider(
        { rect: resolvedLayout.rect, dpr: resolvedLayout.dpr, key: resolved.key, fullBleed: resolvedLayout.fullBleed },
        pending.signal,
      );
      if (pending.signal.aborted || this.disposed || gen !== this.generation ||
          epoch !== this.pool.sessionEpoch || this.blocked || this.moving) {
        bitmap.close();
        return;
      }
      this.pool.put(resolved.key, bitmap, "native");
      this.retry = 0;
    } catch (error) {
      if (pending.signal.aborted || gen !== this.generation || this.disposed) return;
      if (this.retry < RETRY_MS.length && /busy|unavailable|timeout/i.test(String(error))) {
        this.schedule(RETRY_MS[this.retry++]);
      }
    } finally {
      if (this.pending === pending) this.pending = undefined;
    }
  }
}

type FlipFaceHalf = "full" | "left" | "right";

function drawCroppedFace(
  canvas: HTMLCanvasElement,
  source: CanvasImageSource & { readonly width: number; readonly height: number },
  half: FlipFaceHalf,
  fullW: number,
  fullH: number,
): boolean {
  const bmpW = source.width || fullW;
  const bmpH = source.height || fullH;
  if (half === "full") {
    const targetW = Math.max(1, bmpW);
    const targetH = Math.max(1, bmpH);
    if (canvas.width !== targetW || canvas.height !== targetH) {
      canvas.width = targetW;
      canvas.height = targetH;
    }
    const ctx = typeof canvas.getContext === "function"
      ? (canvas.getContext("2d", { alpha: false }) ?? canvas.getContext("2d"))
      : null;
    if (!ctx) return false;
    ctx.drawImage(source, 0, 0, targetW, targetH);
    return true;
  }
  const mid = Math.floor(bmpW / 2);
  const srcX = half === "right" ? mid : 0;
  const srcW = Math.max(1, half === "right" ? bmpW - mid : mid);
  const targetH = Math.max(1, bmpH);
  // Size canvas to the exact integer crop (srcW === canvas.width) to avoid bilinear resampling.
  if (canvas.width !== srcW || canvas.height !== targetH) {
    canvas.width = srcW;
    canvas.height = targetH;
  }
  const ctx = typeof canvas.getContext === "function"
    ? (canvas.getContext("2d", { alpha: false }) ?? canvas.getContext("2d"))
    : null;
  if (!ctx) return false;
  ctx.drawImage(source, srcX, 0, srcW, bmpH, 0, 0, srcW, targetH);
  return true;
}

function rasterizeSourceToCanvas(
  canvas: HTMLCanvasElement,
  page: CurlPageSource,
  layout: SurfaceLayout,
  fallbackIframe: HTMLIFrameElement,
  paper: string,
): boolean {
  const paintOne = (target: PageSource, lane?: 0 | 1, shift = 0): boolean => {
    const doc = target.viewer.ownerDocument;
    if (!doc || !target.viewer.isConnected) return false;
    return rasterizePageToCanvas({
      viewer: target.viewer,
      iframe: (doc.defaultView?.frameElement as HTMLIFrameElement | null) ?? fallbackIframe,
      progression: target.progression,
      targetOffset: target.offset - shift * pageAxisSign(target.progression),
      lane,
      surfaceWidth: layout.rect.width,
      surfaceHeight: layout.rect.height,
      contentOffsetX: layout.contentOffsetX,
      contentOffsetY: layout.contentOffsetY,
      contentWidth: layout.contentWidth,
      contentHeight: layout.contentHeight,
      dpr: layout.dpr,
      maxPixels: DEFAULT_MAX_PIXELS,
      paperColor: paper,
    }, canvas) !== null;
  };
  const companion = page.companion;
  if (!paintOne(page, companion && (companion.lane === 0 ? 1 : 0))) return false;
  if (companion && !paintOne(companion, companion.lane, companion.shift)) return false;
  return true;
}

function paintFlipFaceCanvases(
  targets: readonly { readonly canvas: HTMLCanvasElement; readonly half: FlipFaceHalf }[],
  page: CurlPageSource,
  layout: SurfaceLayout,
  fallbackIframe: HTMLIFrameElement,
  paper: string,
  cacheOnly = false,
): boolean {
  const outerDoc = fallbackIframe.ownerDocument;
  const pool = outerDoc ? getFlipSnapshotPool(outerDoc) : null;
  const size = pixelSize(layout.rect.width, layout.rect.height, layout.dpr, DEFAULT_MAX_PIXELS);

  if (pool) {
    const key = buildCurlTextureKey(pool.sessionEpoch, page, layout, page.companion);
    const cached = pool.get(key);
    if (cached) {
      try {
        let allOk = true;
        for (const target of targets) {
          if (!drawCroppedFace(target.canvas, cached, target.half, size.width, size.height)) {
            allOk = false;
            break;
          }
        }
        if (allOk) return true;
      } catch {
        // Fall through to synchronous rasterization if bitmap became detached.
      }
    }
  }

  if (cacheOnly) return false;

  if (targets.length === 1 && targets[0].half === "full") {
    const canvas = targets[0].canvas;
    if (canvas.width !== size.width || canvas.height !== size.height) {
      canvas.width = size.width;
      canvas.height = size.height;
    }
    const ctx = typeof canvas.getContext === "function"
      ? (canvas.getContext("2d", { alpha: false }) ?? canvas.getContext("2d"))
      : null;
    if (!ctx) return false;
    return rasterizeSourceToCanvas(canvas, page, layout, fallbackIframe, paper);
  }

  if (!outerDoc || typeof outerDoc.createElement !== "function") return false;
  const scratch = outerDoc.createElement("canvas");
  scratch.width = size.width;
  scratch.height = size.height;
  try {
    if (!rasterizeSourceToCanvas(scratch, page, layout, fallbackIframe, paper)) return false;
    for (const target of targets) {
      if (!drawCroppedFace(target.canvas, scratch, target.half, size.width, size.height)) return false;
    }
    return true;
  } finally {
    scratch.width = 0;
    scratch.height = 0;
  }
}

export function paintFullBleedPageCanvas(
  canvas: HTMLCanvasElement,
  page: CurlPageSource,
  layout: SurfaceLayout,
  fallbackIframe: HTMLIFrameElement,
  paper: string,
  cacheOnly = false,
): boolean {
  return paintFlipFaceCanvases([{ canvas, half: "full" }], page, layout, fallbackIframe, paper, cacheOnly);
}

interface FullBleedFlipDom {
  readonly layer: HTMLElement;
  readonly stationary: { readonly node: HTMLElement; readonly canvas: HTMLCanvasElement } | null;
  readonly shadow: HTMLElement;
  readonly leaf: HTMLElement;
  readonly front: { readonly node: HTMLElement; readonly canvas: HTMLCanvasElement };
  readonly back: HTMLElement;
  readonly verso: { readonly canvas: HTMLCanvasElement } | null;
  readonly light: HTMLElement;
  readonly reverseLight: HTMLElement;
  readonly paper: string;
}

interface FlipMountTarget {
  readonly host: HTMLElement;
  readonly width: number;
  readonly height: number;
  readonly fixed: boolean;
  readonly left?: number;
  readonly top?: number;
  readonly zIndex: string;
}

function mountFullBleedFlipDom(
  target: FlipMountTarget,
  paper: string,
  spread: boolean,
  mountImmediately = true,
): FullBleedFlipDom | null {
  const { host, width, height, fixed, left, top, zIndex } = target;
  const outerDoc = host.ownerDocument;
  if (!outerDoc || typeof outerDoc.createElement !== "function" || typeof host.appendChild !== "function") return null;
  const reverse = reversePaperColor(paper);
  const edge = `rgba(255,255,255,${0.09 + 0.36 * reverse[1]})`;

  function box(cls: string, parent?: HTMLElement): HTMLElement {
    const el = outerDoc.createElement("div");
    el.className = `reader-flip-bleed-${cls}`;
    el.style.cssText = "display:block;position:absolute;inset:0;box-sizing:border-box;pointer-events:none";
    parent?.appendChild(el);
    return el;
  }

  function makeFaceCanvas(parent: HTMLElement): HTMLCanvasElement {
    const canvas = outerDoc.createElement("canvas");
    canvas.style.cssText = "display:block;position:absolute;top:0;left:0;width:100%;height:100%;pointer-events:none";
    parent.appendChild(canvas);
    return canvas;
  }

  const layer = box("layer");
  layer.setAttribute("data-reader-flip-layer", "1");
  layer.setAttribute("aria-hidden", "true");
  if (fixed) {
    Object.assign(layer.style, {
      position: "fixed",
      inset: "auto",
      left: `${left ?? 0}px`,
      top: `${top ?? 0}px`,
      width: `${width}px`,
      height: `${height}px`,
      zIndex,
      overflow: "hidden",
      contain: "strict",
      perspectiveOrigin: "center center",
      perspective: flipPerspective(width, spread),
    });
  } else if (left !== undefined && top !== undefined && width > 0 && height > 0) {
    Object.assign(layer.style, {
      position: "absolute",
      inset: "auto",
      left: `${left}px`,
      top: `${top}px`,
      width: `${width}px`,
      height: `${height}px`,
      zIndex,
      overflow: "hidden",
      contain: "strict",
      perspectiveOrigin: "center center",
      perspective: flipPerspective(width, spread),
    });
  } else {
    Object.assign(layer.style, {
      position: "absolute",
      inset: "0",
      width: "100%",
      height: "100%",
      zIndex,
      overflow: "hidden",
      contain: "strict",
      perspectiveOrigin: "center center",
      perspective: flipPerspective(width, spread),
    });
  }

  const faceWidth = spread ? "50%" : "100%";
  let stationary: FullBleedFlipDom["stationary"] = null;
  if (spread) {
    const node = box("stationary", layer);
    Object.assign(node.style, { overflow: "hidden", contain: "strict", backgroundColor: paper, width: faceWidth, right: "auto" });
    stationary = { node, canvas: makeFaceCanvas(node) };
  }
  const shadow = box("shadow", layer);
  shadow.style.willChange = "opacity";
  const leaf = box("leaf", layer);
  Object.assign(leaf.style, { width: faceWidth, right: "auto", transformStyle: "preserve-3d", willChange: "transform" });
  const frontNode = box("front", leaf);
  Object.assign(frontNode.style, { overflow: "hidden", contain: "strict", backgroundColor: paper, backfaceVisibility: "hidden" });
  const frontCanvas = makeFaceCanvas(frontNode);
  const light = box("light", frontNode);
  light.style.willChange = "opacity";

  const back = box("back", leaf);
  Object.assign(back.style, {
    overflow: "hidden",
    contain: "strict",
    backgroundColor: spread ? paper : `rgb(${reverse.map(c => Math.round(c * 255)).join(",")})`,
    backfaceVisibility: "hidden",
    transform: "rotateY(180deg)",
  });
  const verso = spread ? { canvas: makeFaceCanvas(back) } : null;
  const reverseLight = box("light", back);
  reverseLight.style.willChange = "opacity";

  layer.dataset.flipEdge = edge;
  if (mountImmediately) host.appendChild(layer);
  return {
    layer,
    stationary,
    shadow,
    leaf,
    front: { node: frontNode, canvas: frontCanvas },
    back,
    verso,
    light,
    reverseLight,
    paper,
  };
}

function applyFlipLighting(dom: FullBleedFlipDom, right: boolean, spread: boolean): void {
  const edge = dom.layer.dataset.flipEdge ?? "rgba(255,255,255,0.4)";
  const direction = right ? "right" : "left";
  const shade = "rgba(0,0,0,.2)";
  dom.shadow.style.background = spread
    ? `linear-gradient(to ${direction},transparent 40%,${shade} 50%,transparent 68%)`
    : `linear-gradient(to ${direction},${shade},rgba(0,0,0,.08) 12%,transparent 36%)`;
  const lighting = `${shade},rgba(0,0,0,.04) 40%,rgba(0,0,0,.1) 99.6%,${edge}`;
  dom.light.style.background = `linear-gradient(to ${direction},${lighting})`;
  dom.reverseLight.style.background = `linear-gradient(to ${right ? "left" : "right"},${lighting})`;
}

export interface FullBleedBookFlipOptions extends PageOverlayOptions {
  readonly iframe?: HTMLIFrameElement;
  readonly layoutKey?: () => string;
  readonly sourceId?: () => number;
  readonly paintRevision?: () => number;
  readonly hasPhotoBackground?: boolean;
}

/**
 * Full-bleed mobile/tablet intra-chapter hardcover flip surface mounted on `.app` (`z-index: 30`),
 * covering 0..100vh seamlessly across top status-bar and bottom gesture-bar safe areas, and also
 * accelerating zero-safe-area 2-column mobile/tablet spreads when cached ImageBitmaps are warm in
 * `FlipSnapshotPool` (falling back cleanly to `createFlipSurface` on any cold miss with zero sync raster).
 * Returns `null` on desktop / non-mobile / photo-background / zero-safe-area 1-col.
 */
export function createFullBleedFlipSurface(
  options: FullBleedBookFlipOptions,
  spread: boolean,
): FlipSurface | null {
  const iframe = options.iframe;
  if (!iframe || options.hasPhotoBackground) return null;
  const layout = resolveSurfaceLayoutForIframe(iframe, options.viewer, {
    allowBlocked: true,
    blocked: false,
    photoBackground: Boolean(options.hasPhotoBackground),
    checkOwnViewer: false,
  });
  const fullBleed = layout?.fullBleed;
  if (!layout || !fullBleed) return null;
  const safeAreaBleed = needsSafeAreaBleed(layout);
  if (!safeAreaBleed && !spread) return null;
  const outerDoc = iframe.ownerDocument;
  if (!safeAreaBleed && (!outerDoc || !poolsByDocument.get(outerDoc))) return null;
  const resolvedLayout = layout;

  const contentDoc = options.viewer.ownerDocument;
  if (!contentDoc) return null;
  const paper = paperBackground(contentDoc);
  const fullBleedHost = fullBleed.host;
  const dom = mountFullBleedFlipDom(
    {
      host: fullBleedHost,
      width: fullBleed.width,
      height: fullBleed.height,
      fixed: true,
      left: 0,
      top: 0,
      zIndex: "30",
    },
    paper,
    spread,
    safeAreaBleed,
  );
  if (!dom) return null;

  const degrees = spread ? 180 : SINGLE_LIFT_DEGREES;
  let angle = -degrees;
  let incoming = false;
  const lift = (p: number) => (incoming ? 1 - p : p);
  const tracks: FlipSurfaceTrack[] = [
    { node: dom.leaf, property: "transform", value: (p: number) => `rotateY(${angle * lift(p)}deg)` },
    ...[dom.shadow, dom.light, dom.reverseLight].map((node): FlipSurfaceTrack => ({
      node, property: "opacity", value: (p: number) => String(spineLight(lift(p), spread)),
    })),
  ];

  const pageFor = (offset: number): CurlPageSource => {
    const id = options.sourceId?.();
    return {
      viewer: options.viewer,
      progression: options.progression,
      offset,
      ...(id && id > 0 ? { sourceId: id } : {}),
      paintRevision: options.paintRevision?.() ?? 0,
      layoutKey: options.layoutKey?.() ?? "",
    };
  };

  function align(origin: number, target: number): void {
    const { forward, bookRtl, rightLeaf } = bookTurn(origin, target, options.progression);
    incoming = !spread && !forward;
    const right = spread ? rightLeaf : !bookRtl;
    angle = right ? -degrees : degrees;
    const originPage = pageFor(origin);
    const targetPage = pageFor(target);
    const cacheOnly = !safeAreaBleed;

    if (dom!.stationary && dom!.verso) {
      if (cacheOnly) {
        const pool = outerDoc ? poolsByDocument.get(outerDoc) : undefined;
        if (
          !pool ||
          !pool.has(buildCurlTextureKey(pool.sessionEpoch, originPage, resolvedLayout, originPage.companion), "dom") ||
          !pool.has(buildCurlTextureKey(pool.sessionEpoch, targetPage, resolvedLayout, targetPage.companion), "dom")
        ) {
          throw new Error("Full-bleed flip spread cache miss");
        }
      }
      const stationaryHalf: FlipFaceHalf = right ? "left" : "right";
      const frontHalf: FlipFaceHalf = right ? "right" : "left";
      const versoHalf: FlipFaceHalf = right ? "left" : "right";
      if (
        !paintFlipFaceCanvases(
          [
            { canvas: dom!.stationary.canvas, half: stationaryHalf },
            { canvas: dom!.front.canvas, half: frontHalf },
          ],
          originPage,
          resolvedLayout,
          iframe!,
          paper,
          cacheOnly,
        )
      ) {
        throw new Error("Full-bleed flip origin paint unavailable");
      }
      if (
        !paintFlipFaceCanvases(
          [{ canvas: dom!.verso.canvas, half: versoHalf }],
          targetPage,
          resolvedLayout,
          iframe!,
          paper,
          cacheOnly,
        )
      ) {
        throw new Error("Full-bleed flip verso paint unavailable");
      }
      dom!.stationary.node.style.left = right ? "0%" : "50%";
    } else if (
      !paintFlipFaceCanvases(
        [{ canvas: dom!.front.canvas, half: "full" }],
        incoming ? targetPage : originPage,
        resolvedLayout,
        iframe!,
        paper,
        cacheOnly,
      )
    ) {
      throw new Error("Full-bleed flip front paint unavailable");
    }
    dom!.leaf.style.transformOrigin = right ? "left center" : "right center";
    dom!.leaf.style.left = spread && right ? "50%" : "0%";
    applyFlipLighting(dom!, right, spread);
    if (!dom!.layer.isConnected) fullBleedHost.appendChild(dom!.layer);
    if (!incoming) options.preview(target);
    else if (Math.abs(options.read() - origin) > 1) options.preview(origin);
  }

  return {
    align,
    tracks,
    read: (held: number) => readFlipProgress(dom.leaf, degrees, held, incoming),
    paint(progress: number) {
      for (const track of tracks) track.node.style.setProperty(track.property, track.value(progress));
    },
    remove: () => dom.layer.remove(),
  };
}

export interface ChapterSeamFlipSurface {
  readonly spread: boolean;
  readonly degrees: number;
  readonly tracks: readonly FlipSurfaceTrack[];
  paint(progress: number): void;
  read(held: number): number;
  remove(): void;
}

/**
 * Cross-chapter / cross-layer hardcover flip surface covering:
 * - 2-column 180° center-spine spread seams on ALL platforms (mobile/tablet full-bleed `.app`
 *   at `z-index: 30`, as well as desktop & `ImageSpreadReaderView` container mounts at `z-index: 5`,
 *   preventing any fallback to an outer-edge 96° single-leaf hinge).
 * - 1-column 96° full-bleed seams on mobile devices with top/bottom safe-area bands.
 * Progress `p ∈ [0, 1]` always runs in reading order (`0` = earlier chapter flat, `1` = later chapter revealed).
 */
export function createChapterSeamFullBleedFlip(options: {
  readonly iframe: HTMLIFrameElement;
  readonly mountAnchor?: HTMLElement | null;
  readonly earlier: CurlPageSource;
  readonly later?: CurlPageSource | null;
  readonly progression: PageProgression;
  readonly spread: boolean;
  readonly direction: 1 | -1;
  readonly hasPhotoBackground?: boolean;
  /** When true, require every needed face to already be warm in `FlipSnapshotPool` (zero sync raster). */
  readonly cacheOnly?: boolean;
}): ChapterSeamFlipSurface | null {
  const { iframe, mountAnchor, earlier, later, progression, spread, direction, hasPhotoBackground, cacheOnly = false } = options;
  if (hasPhotoBackground) return null;
  if (spread && !later) return null;

  const layout = resolveSurfaceLayoutForIframe(iframe, earlier.viewer, {
    allowBlocked: true,
    blocked: false,
    photoBackground: false,
    checkOwnViewer: false,
  });
  if (!layout) return null;
  if (!spread && !needsSafeAreaBleed(layout)) return null;

  if (cacheOnly) {
    const outerDoc = iframe.ownerDocument;
    const pool = outerDoc ? poolsByDocument.get(outerDoc) : undefined;
    if (!pool) return null;
    const isFaceWarm = (page: CurlPageSource): boolean =>
      pool.has(buildCurlTextureKey(pool.sessionEpoch, page, layout, page.companion), "dom");
    if (spread) {
      const originSource = direction === 1 ? earlier : later!;
      const targetSource = direction === 1 ? later! : earlier;
      if (!isFaceWarm(originSource) || !isFaceWarm(targetSource)) return null;
    } else if (!isFaceWarm(earlier)) {
      return null;
    }
  }

  let mountTarget: FlipMountTarget | null = null;
  if (layout.fullBleed) {
    mountTarget = {
      host: layout.fullBleed.host,
      width: layout.fullBleed.width,
      height: layout.fullBleed.height,
      fixed: true,
      left: 0,
      top: 0,
      zIndex: "30",
    };
  } else {
    const anchor = mountAnchor ?? iframe;
    const host = anchor?.parentElement ?? null;
    if (!host) return null;
    const hasBox = anchor.offsetWidth > 0 && anchor.offsetHeight > 0;
    mountTarget = hasBox
      ? {
          host,
          width: anchor.offsetWidth,
          height: anchor.offsetHeight,
          fixed: false,
          left: anchor.offsetLeft,
          top: anchor.offsetTop,
          zIndex: "5",
        }
      : {
          host,
          width: layout.rect.width,
          height: layout.rect.height,
          fixed: false,
          zIndex: "5",
        };
  }

  const contentDoc = (direction === 1 ? earlier : (later ?? earlier)).viewer.ownerDocument;
  if (!contentDoc) return null;
  const paper = paperBackground(contentDoc);
  const dom = mountFullBleedFlipDom(mountTarget, paper, spread);
  if (!dom) return null;

  const degrees = spread ? 180 : SINGLE_LIFT_DEGREES;
  const originPos = direction === 1 ? 0 : 1;
  const targetPos = direction === 1 ? 1 : 0;
  const { bookRtl, rightLeaf } = bookTurn(originPos, targetPos, progression);
  const right = spread ? rightLeaf : !bookRtl;
  const angle = right ? -degrees : degrees;
  const backwardSpread = spread && direction === -1;

  dom.leaf.style.transformOrigin = right ? "left center" : "right center";
  dom.leaf.style.left = spread && right ? "50%" : "0%";

  let ok = false;
  if (spread && dom.stationary && dom.verso && later) {
    const originSource = direction === 1 ? earlier : later;
    const targetSource = direction === 1 ? later : earlier;
    const stationaryHalf: FlipFaceHalf = right ? "left" : "right";
    const frontHalf: FlipFaceHalf = right ? "right" : "left";
    const versoHalf: FlipFaceHalf = right ? "left" : "right";
    dom.stationary.node.style.left = right ? "0%" : "50%";
    const originOk = paintFlipFaceCanvases(
      [
        { canvas: dom.stationary.canvas, half: stationaryHalf },
        { canvas: dom.front.canvas, half: frontHalf },
      ],
      originSource,
      layout,
      iframe,
      paper,
      cacheOnly,
    );
    ok =
      originOk &&
      paintFlipFaceCanvases(
        [{ canvas: dom.verso.canvas, half: versoHalf }],
        targetSource,
        layout,
        iframe,
        paper,
        cacheOnly,
      );
  } else {
    ok = paintFlipFaceCanvases([{ canvas: dom.front.canvas, half: "full" }], earlier, layout, iframe, paper, cacheOnly);
  }

  if (!ok) {
    dom.layer.remove();
    return null;
  }

  applyFlipLighting(dom, right, spread);
  // Progress `p` is always in reading order [0 -> 1]:
  // - 1-col (fwd & back) and 2-col forward: angle = angle * p (p=0 flat earlier, p=1 open later)
  // - 2-col backward: origin is p=1 (later flat -> 0°), target is p=0 (earlier flat -> ±180°), so lift = 1 - p.
  const lift = (p: number) => (backwardSpread ? 1 - p : p);
  const tracks: FlipSurfaceTrack[] = [
    { node: dom.leaf, property: "transform", value: (p: number) => `rotateY(${angle * lift(p)}deg)` },
    ...[dom.shadow, dom.light, dom.reverseLight].map((node): FlipSurfaceTrack => ({
      node, property: "opacity", value: (p: number) => String(spineLight(lift(p), spread)),
    })),
  ];

  return {
    spread,
    degrees,
    tracks,
    paint(progress: number) {
      for (const track of tracks) track.node.style.setProperty(track.property, track.value(progress));
    },
    read: (held: number) => readFlipProgress(dom.leaf, degrees, held, backwardSpread),
    remove: () => dom.layer.remove(),
  };
}
