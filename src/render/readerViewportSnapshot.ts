import { invoke } from "@tauri-apps/api/core";
import { selisProtocolOrigin } from "../platform/selisProtocol";
import { DEFAULT_MAX_PIXELS } from "./curl/curlGeometry";
import { CurlMeshRenderer } from "./curl/curlMeshRenderer";
import { getCurlRenderPool, type CurlPoolLease, type CurlRenderPool } from "./curl/curlRenderPool";
import { rasterizePageToCanvas } from "./curl/pageCanvasSnapshot";
import type { CurlRenderer } from "./curl/types";
import type { CompanionLeaf, PageSource } from "./chapterJoin";
import { DARK_THEME_CONTRAST_BATCHING_ATTR, DARK_THEME_MARKER } from "./darkThemeContrast";
import { readSnapPosition } from "./nativeSnapPosition";
import { pageAxisSign, type PageProgression } from "./pagedDirection";
import { paperBackground, reversePaperColor } from "./pageOverlay";

interface ViewportRect extends Pick<DOMRect, "left" | "top" | "width" | "height"> {
  viewportWidth?: number;
  viewportHeight?: number;
}
export interface SurfaceLayout {
  rect: ViewportRect;
  dpr: number;
  restLeft: number;
  top: number;
  boxWidth: number;
  boxHeight: number;
  swipeOffset: number;
  contentOffsetX: number;
  contentOffsetY: number;
  contentWidth: number;
  contentHeight: number;
  fullBleed?: CurlFullBleedMount;
}
interface Viewport {
  rect: ViewportRect;
  dpr: number;
  key: string;
  fullBleed?: CurlFullBleedMount;
}
interface SnapshotMeta { id: string; url: string; width: number; height: number; mime: string }
export type SnapshotProvider = (viewport: Viewport, signal: AbortSignal) => Promise<ImageBitmap>;

export interface CurlPageSource extends PageSource {
  readonly companion?: CompanionLeaf;
}

export interface CurlFullBleedMount {
  readonly host: HTMLElement;
  readonly width: number;
  readonly height: number;
}

const RETRY_MS = [90, 240];
const MEDIA_READY_TIMEOUT_MS = 700;
const MAX_DECODED_SVG_HREFS = 128;
const decodedSvgHrefs = new Set<string>();
let nextLocalSnapshotId = 0;

function round2(value: number): number {
  const rounded = Math.round(value * 100) / 100;
  return Object.is(rounded, -0) ? 0 : rounded;
}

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

export function nativeProvider(): SnapshotProvider | undefined {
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

export function resolveSurfaceLayoutForIframe(
  iframe: HTMLIFrameElement,
  viewer: HTMLElement,
  opts: { allowBlocked: boolean; blocked: boolean; photoBackground: boolean; checkOwnViewer: boolean },
): SurfaceLayout | undefined {
  const doc = iframe.ownerDocument;
  if ((!opts.allowBlocked && opts.blocked) || opts.photoBackground || !iframe.isConnected || !doc || doc.hidden) return;
  if (!opts.allowBlocked && iframe.style.visibility === "hidden") return;
  if (opts.checkOwnViewer) {
    const content = viewer.ownerDocument;
    if (!viewer.isConnected || !content || (iframe.contentDocument && iframe.contentDocument !== content)) return;
    if (!opts.allowBlocked && (content.fonts?.status === "loading" ||
        content.defaultView?.getSelection?.()?.isCollapsed === false)) return;
  }
  const box = iframe.getBoundingClientRect();
  const win = doc.defaultView;
  const swipeOffset = parseFloat(
    iframe.closest?.<HTMLElement>(".reader")?.style.getPropertyValue("--reader-swipe-offset") ?? "",
  ) || 0;
  // After resetSwipeStyles() clears --reader-swipe-offset, .reader-turn-surface still
  // animates back via `transition: translate 120ms ease-out`. Compensate for the live
  // computed translate so an immediate opposite-direction turn never fails restLeft < -1.
  const surface = iframe.closest?.<HTMLElement>(".reader-turn-surface") ?? null;
  const rawTranslate = surface ? win?.getComputedStyle?.(surface)?.translate : "";
  const surfaceTranslate = rawTranslate && rawTranslate !== "none" ? (parseFloat(rawTranslate) || 0) : 0;
  const activeSwipeOffset = Math.abs(surfaceTranslate) > Math.abs(swipeOffset) ? surfaceTranslate : swipeOffset;
  // A prewarmed or clipped companion can still be translated offscreen. DOM
  // rasterization is in iframe coordinates, not the compositor's coordinates.
  let rawRestLeft: number;
  if (opts.allowBlocked && (iframe.dataset.joinCompanion || iframe.dataset.seamPrewarm)) {
    const parent = iframe.parentElement;
    const parentLeft = parent && typeof parent.getBoundingClientRect === "function"
      ? parent.getBoundingClientRect().left - activeSwipeOffset
      : 0;
    rawRestLeft = parentLeft + iframe.offsetLeft;
  } else {
    rawRestLeft = box.left - activeSwipeOffset;
  }
  const restLeft = Math.abs(rawRestLeft) < 1e-3 ? 0 : rawRestLeft;
  const { top, width, height } = box;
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
  if (!(width > 0 && height > 0) || restLeft < -1 || top < -1 ||
      restLeft + width > (viewportWidth ?? Infinity) + 1.5 || top + height > (viewportHeight ?? Infinity) + 1.5) return;

  const appEl = iframe.closest?.<HTMLElement>(".app") ?? null;
  if (
    appEl &&
    appEl.dataset.mobileReader === "true" &&
    appEl.dataset.shell !== "desktop" &&
    !doc.querySelector?.(".titlebar-reader:not(.is-mobile-compact)") &&
    viewportWidth !== undefined && viewportWidth > 0 &&
    viewportHeight !== undefined && viewportHeight > 0 &&
    Math.abs(restLeft) <= 1.5 &&
    Math.abs(width - viewportWidth) <= 2 &&
    top >= -1 &&
    top + height <= viewportHeight + 1.5
  ) {
    const contentOffsetX = Math.max(0, restLeft);
    const contentOffsetY = Math.max(0, top);
    const surfaceWidth = viewportWidth;
    const surfaceHeight = viewportHeight;
    return {
      rect: {
        left: 0,
        top: 0,
        width: surfaceWidth,
        height: surfaceHeight,
        viewportWidth,
        viewportHeight,
      },
      dpr,
      restLeft,
      top,
      boxWidth: width,
      boxHeight: height,
      swipeOffset,
      contentOffsetX,
      contentOffsetY,
      contentWidth: Math.min(width, Math.max(1, surfaceWidth - contentOffsetX)),
      contentHeight: Math.min(height, Math.max(1, surfaceHeight - contentOffsetY)),
      fullBleed: { host: appEl, width: surfaceWidth, height: surfaceHeight },
    };
  }

  const rectLeft = Math.max(0, restLeft);
  const rectTop = Math.max(0, top);
  const rectWidth = viewportWidth !== undefined ? Math.min(width, Math.max(1, viewportWidth - rectLeft)) : width;
  const rectHeight = viewportHeight !== undefined ? Math.min(height, Math.max(1, viewportHeight - rectTop)) : height;
  return {
    rect: { left: rectLeft, top: rectTop, width: rectWidth, height: rectHeight, viewportWidth, viewportHeight },
    dpr,
    restLeft,
    top,
    boxWidth: width,
    boxHeight: height,
    swipeOffset,
    contentOffsetX: 0,
    contentOffsetY: 0,
    contentWidth: rectWidth,
    contentHeight: rectHeight,
  };
}

export function buildCurlTextureKey(
  sessionEpoch: number,
  page: PageSource,
  layout: SurfaceLayout,
  companion?: CompanionLeaf,
  localSourceTag?: string,
): string {
  const src = page.sourceId && page.sourceId > 0 ? `s${page.sourceId}` : (localSourceTag ?? "l0");
  const rev = page.paintRevision ?? 0;
  const lk = page.layoutKey ?? "";
  const surface = [
    layout.fullBleed ? 1 : 0,
    round2(layout.restLeft),
    round2(layout.top),
    round2(layout.boxWidth),
    round2(layout.boxHeight),
    layout.dpr,
    layout.rect.viewportWidth ?? "",
    layout.rect.viewportHeight ?? "",
  ].join(",");
  let key = `${sessionEpoch}:${src}:${rev}:${lk}:${surface}:${round2(page.offset)}`;
  if (companion) {
    const cSrc = companion.sourceId && companion.sourceId > 0 ? `s${companion.sourceId}` : "c";
    key += `|c:${cSrc}:${companion.paintRevision ?? 0}:${companion.layoutKey ?? ""}:${round2(companion.offset)}:${companion.lane}:${round2(companion.shift ?? 0)}`;
  }
  return key;
}

function raceWithTimeout<T>(promise: Promise<T>, timeoutMs: number, signal?: AbortSignal): Promise<T | "timeout"> {
  if (signal?.aborted) return Promise.resolve("timeout");
  return new Promise((resolve) => {
    let settled = false;
    const finish = (value: T | "timeout") => {
      if (settled) return;
      settled = true;
      clearTimeout(timer);
      signal?.removeEventListener("abort", onAbort);
      resolve(value);
    };
    const onAbort = () => finish("timeout");
    const timer = setTimeout(() => finish("timeout"), timeoutMs);
    signal?.addEventListener("abort", onAbort, { once: true });
    promise.then((val) => finish(val), () => finish("timeout"));
  });
}

const MAX_EAGER_PREWARM_FONTS = 12;

export async function waitForVisibleMediaReady(viewer: HTMLElement, signal?: AbortSignal): Promise<boolean> {
  if (signal?.aborted) return false;
  const doc = viewer.ownerDocument;
  if (!doc || !viewer.isConnected) return false;
  if (doc.fonts) {
    // Off-screen pages & preloaded chapters can reference author/user @font-face rules
    // that remain status === "unloaded" even while doc.fonts.status === "loaded".
    // Trigger their local loads before DOM->Canvas 2D rasterization so animation faces
    // always render with the book's own fonts instead of system fallbacks.
    const unloadedLoads: Array<Promise<unknown>> = [];
    if (typeof doc.fonts[Symbol.iterator] === "function") {
      for (const face of doc.fonts) {
        if (unloadedLoads.length >= MAX_EAGER_PREWARM_FONTS) break;
        if (face && face.status === "unloaded" && typeof face.load === "function") {
          unloadedLoads.push(Promise.resolve(face.load()).catch(() => {}));
        }
      }
    }
    if (unloadedLoads.length > 0) {
      const loadRes = await raceWithTimeout(Promise.all(unloadedLoads), MEDIA_READY_TIMEOUT_MS, signal);
      if (loadRes === "timeout" || signal?.aborted) return false;
    }
    if (doc.fonts.status === "loading" && doc.fonts.ready) {
      const res = await raceWithTimeout(doc.fonts.ready, MEDIA_READY_TIMEOUT_MS, signal);
      if (res === "timeout" || signal?.aborted || doc.fonts.status === "loading") return false;
    }
  }

  const imgs = Array.from(viewer.querySelectorAll?.("img") ?? []) as HTMLImageElement[];
  const pending: Array<Promise<unknown>> = [];
  for (const img of imgs) {
    if (isTransientOverlayNode(img)) continue;
    const rect = img.getBoundingClientRect?.();
    if (!rect || !(rect.width > 0 && rect.height > 0)) continue;
    if (!img.complete) {
      if (typeof img.decode === "function") {
        pending.push(img.decode().catch(() => {}));
      } else {
        pending.push(new Promise<void>((resolve) => {
          img.addEventListener("load", () => resolve(), { once: true });
          img.addEventListener("error", () => resolve(), { once: true });
        }));
      }
    }
  }

  // Probe SVG <image> hrefs once per run so full-page SVG illustrations are decoded before caching.
  if (typeof Image === "function" && typeof createImageBitmap === "function") {
    const svgImages = Array.from(viewer.querySelectorAll?.("image") ?? []);
    const outerOrigin = typeof location !== "undefined" ? location.origin : "";
    for (const el of svgImages) {
      if (isTransientOverlayNode(el)) continue;
      const rawHref = el.getAttribute("href") || el.getAttribute("xlink:href") || "";
      if (!rawHref) continue;
      let resolvedHref = rawHref;
      let crossOrigin = false;
      try {
        const parsed = new URL(rawHref, doc.baseURI || undefined);
        resolvedHref = parsed.href;
        crossOrigin =
          /^https?:$/i.test(parsed.protocol) &&
          Boolean(outerOrigin) &&
          parsed.origin !== outerOrigin &&
          !parsed.hostname.endsWith(".localhost");
      } catch {
        // Keep raw href when baseURI is absent in minimal DOM stubs.
      }
      if (decodedSvgHrefs.has(resolvedHref)) continue;
      const rect = el.getBoundingClientRect?.();
      if (!rect || !(rect.width > 0 && rect.height > 0)) continue;
      pending.push(new Promise<void>((resolve) => {
        const probe = new Image();
        if (crossOrigin) probe.crossOrigin = "anonymous";
        const done = (ok: boolean) => {
          if (ok) {
            if (decodedSvgHrefs.size >= MAX_DECODED_SVG_HREFS) {
              const oldest = decodedSvgHrefs.values().next().value;
              if (oldest !== undefined) decodedSvgHrefs.delete(oldest);
            }
            decodedSvgHrefs.add(resolvedHref);
          }
          resolve();
        };
        probe.onload = () => {
          if (typeof probe.decode === "function") {
            void probe.decode().then(() => done(true), () => done(true));
          } else {
            done(true);
          }
        };
        probe.onerror = () => done(false);
        probe.src = resolvedHref;
      }));
    }
  }

  if (pending.length > 0) {
    const res = await raceWithTimeout(Promise.all(pending), MEDIA_READY_TIMEOUT_MS, signal);
    if (res === "timeout" || signal?.aborted) return false;
  }

  for (const img of imgs) {
    if (isTransientOverlayNode(img)) continue;
    const rect = img.getBoundingClientRect?.();
    if (!rect || !(rect.width > 0 && rect.height > 0)) continue;
    if (!img.complete || !(img.naturalWidth > 0)) return false;
  }
  return !signal?.aborted && viewer.isConnected;
}

export interface WarmCurlPageOptions {
  readonly signal?: AbortSignal;
  readonly hasPhotoBackground?: boolean;
  readonly getLatestRevision?: () => number;
  readonly layoutOverride?: SurfaceLayout;
}

/**
 * Pure non-mutating check against the shared `CurlRenderPool` GPU LRU using the exact same
 * `resolveSurfaceLayoutForIframe` + `buildCurlTextureKey` contract as `warmCurlPageSource` and `take()`.
 */
export function hasCachedCurlSpread(
  iframe: HTMLIFrameElement,
  source: CurlPageSource,
  options?: { readonly layoutOverride?: SurfaceLayout },
): boolean {
  const outerDoc = iframe.ownerDocument;
  if (!outerDoc || !iframe.isConnected || !source.viewer.isConnected) return false;
  const pool = getCurlRenderPool(outerDoc);
  const renderer = pool.currentRenderer;
  if (pool.isContextLost || !renderer) return false;
  const layout = options?.layoutOverride ?? resolveSurfaceLayoutForIframe(iframe, source.viewer, {
    allowBlocked: true,
    blocked: false,
    photoBackground: false,
    checkOwnViewer: false,
  });
  if (!layout) return false;
  const key = buildCurlTextureKey(pool.sessionEpoch, source, layout, source.companion);
  return renderer.hasPageTexture ? renderer.hasPageTexture(key, "dom") : false;
}

/**
 * Off-frame async DOM -> ImageBitmap -> shared WebGL2 GPU LRU warm-up.
 * Runs during book-open loading (while native PixelCopy is blocked by the veil)
 * and in idle slices for adjacent pages & preloaded frontmatter/neighbor chapters.
 * Works identically for both full-bleed (mobile/tablet paged) and non-full-bleed
 * (`pair` inside `.reader-image-leaf` or desktop PC) layouts.
 */
export async function warmCurlPageSource(
  iframe: HTMLIFrameElement,
  source: CurlPageSource,
  options?: WarmCurlPageOptions,
): Promise<boolean> {
  const signal = options?.signal;
  if (signal?.aborted || options?.hasPhotoBackground || typeof createImageBitmap !== "function") return false;
  const outerDoc = iframe.ownerDocument;
  if (!outerDoc || !iframe.isConnected || !source.viewer.isConnected) return false;
  const pool = getCurlRenderPool(outerDoc);
  if (pool.isContextLost || pool.isLeased) return false;
  const sessionEpoch = pool.sessionEpoch;
  const expectedCompanionRev = source.companion?.paintRevision;

  const layout = options?.layoutOverride ?? resolveSurfaceLayoutForIframe(iframe, source.viewer, {
    allowBlocked: true,
    blocked: false,
    photoBackground: false,
    checkOwnViewer: false,
  });
  if (!layout) return false;

  const initialKey = buildCurlTextureKey(sessionEpoch, source, layout, source.companion);
  if (pool.currentRenderer?.hasPageTexture?.(initialKey, "dom")) return true;

  const mediaReady = await waitForVisibleMediaReady(source.viewer, signal);
  if (!mediaReady || signal?.aborted || pool.isContextLost || pool.isLeased || pool.sessionEpoch !== sessionEpoch) {
    return false;
  }
  if (source.companion) {
    const companionReady = await waitForVisibleMediaReady(source.companion.viewer, signal);
    if (!companionReady || signal?.aborted || pool.isContextLost || pool.isLeased || pool.sessionEpoch !== sessionEpoch) {
      return false;
    }
  }
  // Snapshot the revision AFTER media finishes decoding so image/font load events that
  // settled during waitForVisibleMediaReady() do not spuriously abort the initial warm.
  const latestRev = options?.getLatestRevision?.();
  if (latestRev !== undefined && latestRev < 0) return false;
  const stableRev = latestRev ?? source.paintRevision;
  const stableSource: CurlPageSource = stableRev !== undefined && stableRev !== source.paintRevision
    ? { ...source, paintRevision: stableRev }
    : source;
  const key = buildCurlTextureKey(sessionEpoch, stableSource, layout, source.companion);
  if (pool.currentRenderer?.hasPageTexture?.(key, "dom")) return true;

  return pool.runSerializedRaster(async (getScratch, setScratch) => {
    if (signal?.aborted || pool.isContextLost || pool.isLeased || pool.sessionEpoch !== sessionEpoch) return false;
    if (!iframe.isConnected || !source.viewer.isConnected) return false;
    if (options?.getLatestRevision && stableRev !== undefined && options.getLatestRevision() !== stableRev) {
      return false;
    }
    if (source.companion && expectedCompanionRev !== undefined && source.companion.paintRevision !== expectedCompanionRev) {
      return false;
    }
    if (pool.currentRenderer?.hasPageTexture?.(key, "dom")) return true;

    const paint = (page: PageSource, lane?: 0 | 1, shift = 0): HTMLCanvasElement | null => {
      const doc = page.viewer.ownerDocument;
      if (!doc || !page.viewer.isConnected) return null;
      const canvas = rasterizePageToCanvas({
        viewer: page.viewer,
        iframe: (doc.defaultView?.frameElement as HTMLIFrameElement | null) ?? iframe,
        progression: page.progression,
        targetOffset: page.offset - shift * pageAxisSign(page.progression),
        lane,
        surfaceWidth: layout.rect.width,
        surfaceHeight: layout.rect.height,
        contentOffsetX: layout.contentOffsetX,
        contentOffsetY: layout.contentOffsetY,
        contentWidth: layout.contentWidth,
        contentHeight: layout.contentHeight,
        dpr: layout.dpr,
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
    if (!scratch || !validSize(scratch)) return false;

    let bitmap: ImageBitmap | undefined;
    try {
      bitmap = await createImageBitmap(scratch);
      if (signal?.aborted || pool.isContextLost || pool.isLeased || pool.sessionEpoch !== sessionEpoch) return false;
      if (options?.getLatestRevision && stableRev !== undefined && options.getLatestRevision() !== stableRev) {
        return false;
      }
      if (!validSize(bitmap)) return false;
      const ready = pool.ensureRenderer();
      if (!ready) return false;
      ready.renderer.resize(layout.rect.width, layout.rect.height, layout.dpr, DEFAULT_MAX_PIXELS);
      const uploaded = ready.renderer.setPageTexture(bitmap, key, { quality: "dom", bind: false });
      return uploaded !== false;
    } catch {
      setScratch(undefined);
      return false;
    } finally {
      bitmap?.close();
    }
  });
}

export interface SnapshotOptions {
  iframe: HTMLIFrameElement;
  viewer: HTMLElement;
  readonly offsets: readonly number[];
  progression?: PageProgression;
  read(): number;
  layoutKey(): string;
  /** Persistent document identity surviving motion-driver disposal. */
  sourceId?: () => number;
  paintRevision?: () => number;
  bumpPaintRevision?: () => void;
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
  fullBleed?: CurlFullBleedMount;
  /** Dimensions and UVs remain those of the full viewport, not one leaf. */
  spread?: boolean;
}

export function mountCurlCanvas(sheet: WarmSheet, anchorEl: HTMLElement): boolean {
  const { style } = sheet.canvas;
  if (sheet.fullBleed) {
    const { host, width, height } = sheet.fullBleed;
    if (!host || typeof host.appendChild !== "function") return false;
    style.position = "fixed";
    style.inset = "auto";
    style.left = "0px";
    style.top = "0px";
    style.width = `${width}px`;
    style.height = `${height}px`;
    style.pointerEvents = "none";
    style.zIndex = "30";
    host.appendChild(sheet.canvas);
    return true;
  }
  const host = anchorEl.parentElement;
  if (!host || typeof host.appendChild !== "function") return false;
  style.position = "absolute";
  style.pointerEvents = "none";
  style.zIndex = "5";
  if (anchorEl.offsetWidth > 0 && anchorEl.offsetHeight > 0) {
    style.inset = "auto";
    style.left = `${anchorEl.offsetLeft}px`;
    style.top = `${anchorEl.offsetTop}px`;
    style.width = `${anchorEl.offsetWidth}px`;
    style.height = `${anchorEl.offsetHeight}px`;
  } else {
    style.inset = "0";
    style.removeProperty("left");
    style.removeProperty("top");
    style.width = "100%";
    style.height = "100%";
  }
  host.appendChild(sheet.canvas);
  return true;
}

/** Page textures bound to a chapter paginator, borrowing the reader session's
 * shared WebGL2 CurlRenderPool (or an isolated local renderer when injected). */
export class ReaderViewportSnapshot {
  private readonly provider: SnapshotProvider | undefined;
  private readonly pool?: CurlRenderPool;
  private readonly unsubscribePool?: () => void;
  private readonly localSourceTag: string;
  private readonly listeners = new AbortController();
  private readonly observer?: MutationObserver;
  private readonly resize?: ResizeObserver;
  private timer?: ReturnType<typeof setTimeout>;
  private frame?: number;
  private pending?: AbortController;
  private localCanvas?: HTMLCanvasElement;
  private localScratchCanvas?: HTMLCanvasElement;
  private localRenderer?: CurlRenderer;
  private activeLease: CurlPoolLease | null = null;
  private pinnedKeys: string[] = [];
  private scope?: string;
  private retry = 0;
  private generation = 0;
  private captureGeneration = 0;
  private localLost = false;
  private contact = false;
  private moving = false;
  private externalHold = false;
  private pendingInvalidate = false;
  private contrastBatchDirty = false;
  private blocked: boolean;
  private photoBackground: boolean;
  private disabled = false;

  constructor(private readonly options: SnapshotOptions, private readonly onStale: () => void) {
    this.localSourceTag = `l${++nextLocalSnapshotId}`;
    this.blocked = Boolean(options.snapshotBlocked);
    this.photoBackground = Boolean(options.hasPhotoBackground);
    this.provider = options.snapshotProvider ?? nativeProvider();
    if (!options.createRenderer && options.iframe.ownerDocument) {
      this.pool = getCurlRenderPool(options.iframe.ownerDocument);
      this.unsubscribePool = this.pool.subscribeContextEvents(
        () => {
          this.activeLease = null;
          this.pinnedKeys = [];
          this.invalidateInternal(false);
        },
        () => {
          this.invalidateInternal(false);
        },
      );
    }
    const { viewer, iframe } = options;
    const doc = viewer.ownerDocument;
    const outer = iframe.ownerDocument;
    const signal = this.listeners.signal;
    viewer.addEventListener?.("scroll", () => { if (!this.moving) this.settled(); }, { signal });
    const selected = () => doc?.defaultView?.getSelection?.()?.isCollapsed === false;
    let visible = selected();
    doc?.addEventListener?.("selectionchange", () => {
      const wasVisible = visible;
      visible = selected();
      if (visible || wasVisible) this.invalidate();
    }, { signal });
    const onResource = (event: Event) => {
      // A fallback flip's temporary media clones don't change the chapter.
      if (!(event.target as Element)?.closest?.("[data-reader-flip-layer], [data-reader-cover-layer]")) this.invalidate();
    };
    doc?.addEventListener?.("load", onResource, { signal, capture: true });
    doc?.addEventListener?.("error", onResource, { signal, capture: true });
    doc?.fonts?.addEventListener?.("loading", this.invalidate, { signal });
    doc?.fonts?.addEventListener?.("loadingdone", this.invalidate, { signal });
    doc?.fonts?.addEventListener?.("loadingerror", this.invalidate, { signal });
    outer?.addEventListener?.("visibilitychange", this.invalidate, { signal });
    // Only scrolling an ancestor of the frame changes the capture origin.
    outer?.addEventListener?.("scroll", event => {
      if ((event.target as Node | null)?.contains(iframe)) this.invalidate();
    }, { signal, capture: true });
    outer?.defaultView?.addEventListener?.("resize", this.invalidate, { signal });
    outer?.defaultView?.addEventListener?.("pageshow", this.invalidate, { signal });
    outer?.defaultView?.visualViewport?.addEventListener?.("resize", this.invalidate, { signal });
    outer?.defaultView?.visualViewport?.addEventListener?.("scroll", this.invalidate, { signal });
    if (typeof ResizeObserver !== "undefined") {
      this.resize = new ResizeObserver(this.invalidate);
      this.resize.observe(iframe);
      this.resize.observe(viewer);
    }
    if (typeof MutationObserver !== "undefined" && doc) {
      this.observer = new MutationObserver(records => {
        if (this.hasRelevantMutation(records)) this.invalidate();
      });
      const paint = { attributes: true, childList: true, characterData: true, subtree: true };
      if (doc.head) this.observer.observe(doc.head, paint);
      this.observer.observe(viewer, paint);
      if (doc.documentElement) this.observer.observe(doc.documentElement, { attributes: true });
      if (doc.body) this.observer.observe(doc.body, { attributes: true });
    }
    this.schedule();
  }

  private get lost(): boolean {
    return this.pool ? this.pool.isContextLost : this.localLost;
  }

  private get sessionEpoch(): number {
    return this.pool ? this.pool.sessionEpoch : 0;
  }

  private get currentRenderer(): CurlRenderer | undefined {
    return this.pool ? this.pool.currentRenderer : this.localRenderer;
  }

  private get currentCanvas(): HTMLCanvasElement | undefined {
    return this.pool ? this.pool.currentCanvas : this.localCanvas;
  }

  private ownSourceTag(): string {
    const id = this.options.sourceId?.();
    return id && id > 0 ? `s${id}` : this.localSourceTag;
  }

  private ownPage(offset: number): PageSource {
    const id = this.options.sourceId?.();
    const rev = this.options.paintRevision ? this.options.paintRevision() : this.generation;
    return {
      viewer: this.options.viewer,
      progression: this.options.progression ?? "ltr",
      offset,
      ...(id && id > 0 ? { sourceId: id } : {}),
      paintRevision: rev,
      layoutKey: this.options.layoutKey(),
    };
  }

  private resolveSurfaceLayout(allowBlocked = false, checkOwnViewer = true): SurfaceLayout | undefined {
    return resolveSurfaceLayoutForIframe(this.options.iframe, this.options.viewer, {
      allowBlocked,
      blocked: this.blocked,
      photoBackground: this.photoBackground,
      checkOwnViewer,
    });
  }

  private evictOwnTextures(): void {
    const renderer = this.currentRenderer;
    if (!renderer) return;
    if (!this.pool) {
      renderer.clearPageTextures();
      return;
    }
    const prefix = `${this.sessionEpoch}:${this.ownSourceTag()}:`;
    renderer.evictPageTexturesByPrefix?.(prefix);
  }

  private ownScope(layout: SurfaceLayout): string {
    const { rect, dpr, restLeft, top, boxWidth, boxHeight, fullBleed } = layout;
    const scopeLeft = Math.abs(restLeft) < 1e-3 ? 0 : round2(restLeft);
    const rev = this.options.paintRevision ? this.options.paintRevision() : this.generation;
    return [
      this.sessionEpoch,
      this.ownSourceTag(),
      rev,
      this.options.layoutKey(),
      fullBleed ? 1 : 0,
      scopeLeft,
      top,
      boxWidth,
      boxHeight,
      dpr,
      rect.viewportWidth,
      rect.viewportHeight,
    ].join(":");
  }

  private viewport(offset?: number): Viewport | undefined {
    const layout = this.resolveSurfaceLayout(false, true);
    if (!layout) return;
    if (offset === undefined && Math.abs(layout.swipeOffset) > 0.5) return;
    const { read, offsets } = this.options;
    const { rect, dpr, fullBleed } = layout;
    const scope = this.ownScope(layout);
    if (this.scope && this.scope !== scope) this.evictOwnTextures();
    this.scope = scope;
    if (offset === undefined) {
      const snap = readSnapPosition(offsets, read());
      if (!snap?.aligned) return;
      offset = snap.snapLeft;
      const key = buildCurlTextureKey(this.sessionEpoch, this.ownPage(offset), layout, undefined, this.localSourceTag);
      const renderer = this.currentRenderer;
      if (!this.pending && renderer) {
        const alreadyNative = renderer.hasPageTexture
          ? renderer.hasPageTexture(key, "native")
          : renderer.usePageTexture(key);
        if (alreadyNative) {
          renderer.touchPageTexture?.(key);
          return;
        }
      }
      return { rect, dpr, key, fullBleed };
    }
    const key = buildCurlTextureKey(this.sessionEpoch, this.ownPage(offset), layout, undefined, this.localSourceTag);
    return { rect, dpr, key, fullBleed };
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
    this.invalidateInternal(true);
  };

  private invalidateInternal(bumpSourceRevision: boolean): void {
    this.generation++;
    this.captureGeneration++;
    if (bumpSourceRevision) this.options.bumpPaintRevision?.();
    this.scope = undefined;
    this.pending?.abort();
    this.retry = 0;
    // A page already in flight owns immutable textures. Preload, font and
    // filter notifications must not delete them mid-frame or change drivers.
    if (this.externalHold || (this.moving && !this.lost)) {
      this.pendingInvalidate = true;
      return;
    }
    this.evictOwnTextures();
    if (this.moving) this.onStale();
    this.schedule();
  }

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

  private ensureRenderer(): { canvas: HTMLCanvasElement; renderer: CurlRenderer } | undefined {
    if (this.pool) {
      const ready = this.pool.ensureRenderer();
      return ready ? { canvas: ready.canvas, renderer: ready.renderer } : undefined;
    }
    if (!this.localCanvas) {
      const canvas = this.localCanvas = this.options.iframe.ownerDocument.createElement("canvas");
      canvas.style.cssText = "position:absolute;inset:0;width:100%;height:100%;pointer-events:none;z-index:5";
      canvas.setAttribute("aria-hidden", "true");
      canvas.addEventListener("webglcontextlost", event => {
        event.preventDefault();
        this.localLost = true;
        this.invalidate();
        this.localRenderer?.dispose();
        this.localRenderer = undefined;
      }, { signal: this.listeners.signal });
      canvas.addEventListener("webglcontextrestored", () => {
        this.localLost = false;
        this.invalidate();
      }, { signal: this.listeners.signal });
    }
    this.localRenderer ??= this.options.createRenderer?.(this.localCanvas) ?? new CurlMeshRenderer(this.localCanvas);
    return { canvas: this.localCanvas, renderer: this.localRenderer };
  }

  private async warm(): Promise<void> {
    if (this.pending || this.disabled || this.moving || this.externalHold || this.contact || this.lost ||
        this.blocked || this.photoBackground || !this.provider || this.pool?.isLeased) return;
    const viewport = this.viewport();
    if (!viewport) return;
    const captureGeneration = this.captureGeneration;
    const expectedContextEpoch = this.pool?.contextEpoch ?? 0;
    const pending = this.pending = new AbortController();
    let bitmap: ImageBitmap | undefined;
    try {
      const ready = this.ensureRenderer();
      if (!ready) return;
      const postEnsureContextEpoch = this.pool?.contextEpoch ?? expectedContextEpoch;
      bitmap = await this.provider(viewport, pending.signal);
      if (pending.signal.aborted || captureGeneration !== this.captureGeneration ||
          this.blocked || this.moving || this.externalHold || this.pool?.isLeased ||
          (this.pool && this.pool.contextEpoch !== postEnsureContextEpoch) ||
          this.viewport()?.key !== viewport.key) return;
      if (!validSize(bitmap)) return;
      const { rect, dpr } = viewport;
      ready.renderer.resize(rect.width, rect.height, dpr, DEFAULT_MAX_PIXELS);
      const uploaded: unknown = ready.renderer.setPageTexture(bitmap, viewport.key);
      if (uploaded === false) return;
      this.retry = 0;
    } catch (error) {
      if (pending.signal.aborted || captureGeneration !== this.captureGeneration || this.disabled) return;
      if (!this.currentRenderer && !this.lost) {
        if (!this.pool) this.dispose();
      } else if (this.retry < RETRY_MS.length && /busy|unavailable|timeout/i.test(String(error))) {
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

  releaseLease(): void {
    if (this.activeLease) {
      const lease = this.activeLease;
      this.activeLease = null;
      lease.release();
    } else {
      this.currentRenderer?.unpinPageTextures?.();
    }
    this.pinnedKeys = [];
  }

  private isContrastBatchActive(): boolean {
    const viewer = this.options.viewer;
    const doc = viewer.ownerDocument;
    return (
      viewer.getAttribute?.(DARK_THEME_CONTRAST_BATCHING_ATTR) === "1" ||
      doc?.body?.getAttribute?.(DARK_THEME_CONTRAST_BATCHING_ATTR) === "1" ||
      doc?.documentElement?.getAttribute?.(DARK_THEME_CONTRAST_BATCHING_ATTR) === "1"
    );
  }

  private hasRelevantMutation(records: readonly MutationRecord[]): boolean {
    const contrastBatching = this.isContrastBatchActive();
    let shouldInvalidate = false;
    for (const record of records) {
      if (record.type === "attributes" && record.attributeName === "data-reader-cursor-idle") continue;
      if (record.type === "attributes" && record.attributeName === DARK_THEME_CONTRAST_BATCHING_ATTR) {
        if (!contrastBatching && this.contrastBatchDirty) {
          this.contrastBatchDirty = false;
          shouldInvalidate = true;
        }
        continue;
      }
      if (isTransientOverlayNode(record.target)) continue;
      if (
        contrastBatching &&
        record.type === "attributes" &&
        (record.attributeName === "style" || record.attributeName === DARK_THEME_MARKER)
      ) {
        this.contrastBatchDirty = true;
        continue;
      }
      if (record.type === "childList") {
        const added = Array.from(record.addedNodes ?? []);
        const removed = Array.from(record.removedNodes ?? []);
        if ((added.length > 0 || removed.length > 0) &&
            added.every(isTransientOverlayNode) &&
            removed.every(isTransientOverlayNode)) {
          continue;
        }
      }
      if (!contrastBatching) this.contrastBatchDirty = false;
      return true;
    }
    return shouldInvalidate;
  }

  setExternalHold(held: boolean): void {
    const next = Boolean(held);
    if (this.externalHold === next) return;
    this.externalHold = next;
    if (next) {
      this.pause();
    } else {
      this.releaseLease();
      if (this.pendingInvalidate) {
        this.pendingInvalidate = false;
        this.moving = false;
        this.invalidate();
      } else {
        this.settled();
      }
    }
  }

  takeWarmSheet(
    offset?: number,
    sourceOverride?: CurlPageSource,
    options?: { readonly cacheOnly?: boolean },
  ): WarmSheet | undefined {
    if (sourceOverride) return this.take(offset ?? sourceOverride.offset, sourceOverride, "earlier", options);
    if (offset !== undefined) return this.take(offset, undefined, "earlier", options);
    const snap = readSnapPosition(this.options.offsets, this.options.read());
    if (!snap) return;
    return this.take(snap.snapLeft, undefined, "earlier", options);
  }

  private acquirePoolLeaseIfNeeded(face: "earlier" | "later"): { canvas: HTMLCanvasElement; renderer: CurlRenderer } | undefined {
    if (!this.pool) {
      try {
        return this.ensureRenderer();
      } catch {
        if (!this.localRenderer && !this.localLost) this.dispose();
        return undefined;
      }
    }
    if (this.activeLease) {
      return { canvas: this.activeLease.canvas, renderer: this.activeLease.renderer };
    }
    if (face === "later") return undefined;
    const lease = this.pool.acquireLease(() => {
      this.activeLease = null;
      this.pinnedKeys = [];
      this.onStale();
    });
    if (!lease) return undefined;
    this.activeLease = lease;
    return { canvas: lease.canvas, renderer: lease.renderer };
  }

  take(
    offset: number,
    sourceOverride?: CurlPageSource,
    face: "earlier" | "later" = "earlier",
    options?: { readonly cacheOnly?: boolean },
  ): WarmSheet | undefined {
    // A setting and a turn may arrive in the same task, before the observer fires.
    if (sourceOverride) {
      sourceOverride.flushMutations?.();
    } else if (this.hasRelevantMutation(this.observer?.takeRecords() ?? [])) {
      this.invalidate();
    }
    this.pause();
    if (this.disabled || this.lost || this.photoBackground) return;

    const viewer = sourceOverride ? sourceOverride.viewer : this.options.viewer;
    const activeDoc = viewer.ownerDocument;
    if (!viewer.isConnected || !activeDoc) return;
    if (activeDoc.defaultView?.getSelection?.()?.isCollapsed === false) return;

    const layout = this.resolveSurfaceLayout(true, !sourceOverride);
    if (!layout) return;
    if (!sourceOverride) {
      const scope = this.ownScope(layout);
      if (this.scope && this.scope !== scope) this.evictOwnTextures();
      this.scope = scope;
    }

    const companion = sourceOverride?.companion;
    const page: PageSource = sourceOverride ?? this.ownPage(offset);
    const textureKey = buildCurlTextureKey(this.sessionEpoch, page, layout, companion, this.localSourceTag);

    // 1. Fast Path: cross-chapter, face-aware GPU LRU hit (Native PixelCopy or off-frame DOM bitmap).
    const existingRenderer = this.currentRenderer;
    const existingCanvas = this.currentCanvas;
    if (existingCanvas && existingRenderer) {
      const canUseCache = !this.pool || !this.pool.isLeased || this.activeLease !== null;
      if (canUseCache) {
        const hit = existingRenderer.hasPageTexture
          ? existingRenderer.hasPageTexture(textureKey, "dom")
          : existingRenderer.usePageTexture(textureKey, face);
        if (hit) {
          const leased = this.acquirePoolLeaseIfNeeded(face);
          if (leased) {
            if (existingRenderer.hasPageTexture) {
              leased.renderer.usePageTexture(textureKey, face);
            }
            if (face === "earlier") this.pinnedKeys = [textureKey];
            else this.pinnedKeys.push(textureKey);
            leased.renderer.pinPageTextures?.(this.pinnedKeys);
            leased.renderer.resize(layout.rect.width, layout.rect.height, layout.dpr, DEFAULT_MAX_PIXELS);
            const backColor = reversePaperColor(paperBackground(activeDoc));
            return {
              canvas: leased.canvas,
              renderer: leased.renderer,
              aspect: layout.rect.height / layout.rect.width,
              backColor,
              fullBleed: layout.fullBleed,
            };
          }
        }
      }
    }

    if (options?.cacheOnly) return;

    // 2. Zero-Degrade Transient DOM->Canvas 2D Fallback (true cold miss only).
    const paperColor = paperBackground(activeDoc);
    const getScratch = () => (this.pool ? this.pool.getScratchCanvas() : this.localScratchCanvas);
    const setScratch = (c: HTMLCanvasElement | undefined) => {
      if (this.pool) this.pool.setScratchCanvas(c);
      else this.localScratchCanvas = c;
    };
    const paint = (targetPage: PageSource, lane?: 0 | 1, shift = 0) => {
      const doc = targetPage.viewer.ownerDocument;
      const canvas = rasterizePageToCanvas({
        viewer: targetPage.viewer,
        iframe: (doc.defaultView?.frameElement as HTMLIFrameElement | null) ?? this.options.iframe,
        progression: targetPage.progression,
        targetOffset: targetPage.offset - shift * pageAxisSign(targetPage.progression),
        lane,
        surfaceWidth: layout.rect.width,
        surfaceHeight: layout.rect.height,
        contentOffsetX: layout.contentOffsetX,
        contentOffsetY: layout.contentOffsetY,
        contentWidth: layout.contentWidth,
        contentHeight: layout.contentHeight,
        dpr: layout.dpr,
        maxPixels: DEFAULT_MAX_PIXELS,
        paperColor: paperBackground(doc),
      }, getScratch());
      if (canvas) setScratch(canvas);
      return canvas;
    };
    try {
      if (!paint(page, companion && (companion.lane === 0 ? 1 : 0))) return;
      if (companion && !paint(companion, companion.lane, companion.shift)) return;
    } catch { return; }
    const canvas2d = getScratch();
    if (!canvas2d) return;
    const leased = this.acquirePoolLeaseIfNeeded(face);
    if (!leased) return;
    try {
      leased.renderer.resize(layout.rect.width, layout.rect.height, layout.dpr, DEFAULT_MAX_PIXELS);
      if (leased.renderer.setTransientPageTexture?.(canvas2d, face) !== true) {
        setScratch(undefined);
        if (face === "earlier") this.releaseLease();
        return;
      }
    } catch {
      setScratch(undefined);
      if (face === "earlier") this.releaseLease();
      return;
    }

    const backColor = reversePaperColor(paperColor);
    return {
      canvas: leased.canvas,
      renderer: leased.renderer,
      aspect: layout.rect.height / layout.rect.width,
      backColor,
      fullBleed: layout.fullBleed,
    };
  }

  settled(): void {
    this.moving = false;
    if (!this.externalHold) this.releaseLease();
    if (this.pendingInvalidate && !this.externalHold) {
      this.pendingInvalidate = false;
      this.invalidate();
    }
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
    this.unsubscribePool?.();
    this.observer?.disconnect();
    this.resize?.disconnect();
    this.releaseLease();
    if (!this.pool) {
      this.localCanvas?.remove();
      this.localRenderer?.dispose();
      // The canvas belongs to this test/chapter only. Release even a partially built
      // mesh on shader failure, rather than exhausting WebView's context quota.
      if (this.localCanvas && !this.options.createRenderer && !this.localLost) {
        this.localCanvas.getContext("webgl2")?.getExtension("WEBGL_lose_context")?.loseContext();
      }
      if (this.localScratchCanvas) {
        this.localScratchCanvas.width = 0;
        this.localScratchCanvas.height = 0;
        this.localScratchCanvas = undefined;
      }
      this.localRenderer = undefined;
      this.localCanvas = undefined;
    }
  }
}
