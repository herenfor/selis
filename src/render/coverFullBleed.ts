import { paintFullBleedPageCanvas } from "./bookFlipFullBleed";
import { pageAxisSign, type PageProgression } from "./pagedDirection";
import {
  COVER_SHADOW_GRADIENT_NEXT,
  COVER_SHADOW_GRADIENT_PREV,
  COVER_SHADOW_WIDTH_PX,
  paperBackground,
  type PageOverlayOptions,
} from "./pageOverlay";
import {
  resolveSurfaceLayoutForIframe,
  type CurlPageSource,
  type SurfaceLayout,
} from "./readerViewportSnapshot";

const COVER_LAYER_ATTR = "data-reader-cover-layer";
const COVER_SHADOW_ATTR = "data-reader-cover-shadow";

export interface FullBleedCoverOptions extends PageOverlayOptions {
  readonly iframe?: HTMLIFrameElement;
  readonly layoutKey?: () => string;
  readonly sourceId?: () => number;
  readonly paintRevision?: () => number;
  readonly hasPhotoBackground?: boolean;
}

export interface FullBleedCoverSurface {
  /** Moving sheet node inside `.app` (read compositor transform / animate WAAPI directly on it). */
  readonly sheet: HTMLElement;
  align(origin: number, target: number, physicalNext: boolean): void;
  remove(): void;
}

export interface ChapterSeamCoverSurface {
  /** Moving sheet node inside `.app` (animate WAAPI directly on it). */
  readonly sheet: HTMLElement;
  paint(translateX: number): void;
  read(): number | null;
  remove(): void;
}

interface FullBleedCoverDom {
  readonly layer: HTMLElement;
  readonly sheet: HTMLElement;
  readonly canvas: HTMLCanvasElement;
  readonly shadow: HTMLElement;
  readonly paper: string;
}

function configureCoverBleedShadow(shadow: HTMLElement, physicalNext: boolean): void {
  shadow.setAttribute(COVER_SHADOW_ATTR, physicalNext ? "next" : "prev");
  shadow.style.setProperty("position", "absolute");
  shadow.style.setProperty("top", "0");
  shadow.style.setProperty("bottom", "0");
  shadow.style.setProperty("width", `${COVER_SHADOW_WIDTH_PX}px`);
  shadow.style.setProperty("pointer-events", "none");
  if (physicalNext) {
    shadow.style.setProperty("left", "100%");
    shadow.style.removeProperty("right");
    shadow.style.setProperty("background", COVER_SHADOW_GRADIENT_NEXT);
  } else {
    shadow.style.setProperty("right", "100%");
    shadow.style.removeProperty("left");
    shadow.style.setProperty("background", COVER_SHADOW_GRADIENT_PREV);
  }
}

function createFullBleedCoverDom(
  host: HTMLElement,
  width: number,
  height: number,
  paper: string,
): FullBleedCoverDom | null {
  const outerDoc = host.ownerDocument;
  if (!outerDoc || typeof outerDoc.createElement !== "function" || typeof host.appendChild !== "function") {
    return null;
  }

  const layer = outerDoc.createElement("div");
  layer.className = "reader-cover-bleed-layer";
  layer.setAttribute(COVER_LAYER_ATTR, "1");
  layer.setAttribute("aria-hidden", "true");
  Object.assign(layer.style, {
    display: "block",
    position: "fixed",
    left: "0px",
    top: "0px",
    width: `${width}px`,
    height: `${height}px`,
    zIndex: "30",
    overflow: "hidden",
    pointerEvents: "none",
    contain: "strict",
  });

  const sheet = outerDoc.createElement("div");
  sheet.className = "reader-cover-bleed-sheet";
  Object.assign(sheet.style, {
    display: "block",
    position: "absolute",
    inset: "0",
    overflow: "visible",
    willChange: "transform",
    backgroundColor: paper,
    pointerEvents: "none",
  });

  const canvas = outerDoc.createElement("canvas");
  Object.assign(canvas.style, {
    display: "block",
    position: "absolute",
    top: "0",
    left: "0",
    width: "100%",
    height: "100%",
    pointerEvents: "none",
  });

  const shadow = outerDoc.createElement("div");
  shadow.className = "reader-cover-bleed-shadow";
  shadow.setAttribute("aria-hidden", "true");

  sheet.appendChild(canvas);
  sheet.appendChild(shadow);
  layer.appendChild(sheet);

  return { layer, sheet, canvas, shadow, paper };
}

function readSheetTranslateX(sheet: HTMLElement): number | null {
  const value = sheet.ownerDocument.defaultView?.getComputedStyle?.(sheet).transform;
  if (!value) return null;
  return value === "none" ? 0 : new DOMMatrixReadOnly(value).m41;
}

/**
 * Full-bleed mobile/tablet intra-chapter cover surface mounted on `.app` (`z-index: 30`),
 * covering `0..100vh` seamlessly across top status-bar and bottom gesture-bar safe areas
 * and reusing warm `FlipSnapshotPool` ImageBitmaps (`<1ms` drawImage) to eliminate
 * synchronous full-chapter `viewer.cloneNode(true)` lag and first-frame next-page flashes.
 *
 * Returns `null` on desktop / non-mobile / photo-background so those paths keep their
 * crisp vector DOM clone fallback.
 */
export function createFullBleedCoverSurface(options: FullBleedCoverOptions): FullBleedCoverSurface | null {
  const iframe = options.iframe;
  if (!iframe || options.hasPhotoBackground) return null;
  const layout = resolveSurfaceLayoutForIframe(iframe, options.viewer, {
    allowBlocked: true,
    blocked: false,
    photoBackground: false,
    checkOwnViewer: false,
  });
  const fullBleed = layout?.fullBleed;
  if (!layout || !fullBleed) return null;
  const contentDoc = options.viewer.ownerDocument;
  if (!contentDoc) return null;
  const paper = paperBackground(contentDoc);
  const dom = createFullBleedCoverDom(fullBleed.host, fullBleed.width, fullBleed.height, paper);
  if (!dom) return null;

  const resolvedLayout: SurfaceLayout = layout;
  const host = fullBleed.host;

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

  function align(origin: number, target: number, physicalNext: boolean): void {
    const originPage = pageFor(origin);
    if (!paintFullBleedPageCanvas(dom!.canvas, originPage, resolvedLayout, iframe!, paper, false)) {
      throw new Error("Full-bleed cover origin paint unavailable");
    }
    configureCoverBleedShadow(dom!.shadow, physicalNext);
    dom!.sheet.style.setProperty("transform", "translate3d(0px, 0, 0)");
    if (!dom!.layer.isConnected) host.appendChild(dom!.layer);
    // Only move the live underlying viewer to `target` AFTER the pre-painted canvas sheet is
    // connected and covering 0..100vh in the same compositor frame -> zero next-page flash.
    options.preview(target);
  }

  return {
    sheet: dom.sheet,
    align,
    remove: () => dom.layer.remove(),
  };
}

/**
 * Full-bleed mobile/tablet cross-chapter cover surface mounted on `.app` (`z-index: 30`),
 * keeping the sliding outgoing page and its vertical leading-edge shadow continuous across
 * top status-bar and bottom gesture-bar protection zones at chapter seams too.
 */
export function createChapterSeamFullBleedCover(options: {
  readonly iframe: HTMLIFrameElement;
  readonly outgoing: CurlPageSource;
  readonly progression: PageProgression;
  readonly direction: 1 | -1;
  readonly hasPhotoBackground?: boolean;
  readonly cacheOnly?: boolean;
}): ChapterSeamCoverSurface | null {
  const { iframe, outgoing, progression, direction, hasPhotoBackground, cacheOnly = false } = options;
  if (hasPhotoBackground) return null;
  const layout = resolveSurfaceLayoutForIframe(iframe, outgoing.viewer, {
    allowBlocked: true,
    blocked: false,
    photoBackground: false,
    checkOwnViewer: false,
  });
  const fullBleed = layout?.fullBleed;
  if (!layout || !fullBleed) return null;
  const contentDoc = outgoing.viewer.ownerDocument;
  if (!contentDoc) return null;
  const paper = paperBackground(contentDoc);
  const dom = createFullBleedCoverDom(fullBleed.host, fullBleed.width, fullBleed.height, paper);
  if (!dom) return null;

  if (!paintFullBleedPageCanvas(dom.canvas, outgoing, layout, iframe, paper, cacheOnly)) {
    dom.layer.remove();
    return null;
  }

  const physicalNext = direction * pageAxisSign(progression) === 1;
  configureCoverBleedShadow(dom.shadow, physicalNext);
  dom.sheet.style.setProperty("transform", "translate3d(0px, 0, 0)");
  fullBleed.host.appendChild(dom.layer);

  return {
    sheet: dom.sheet,
    paint(translateX: number) {
      dom.sheet.style.setProperty("transform", `translate3d(${translateX}px, 0, 0)`);
    },
    read: () => readSheetTranslateX(dom.sheet),
    remove: () => dom.layer.remove(),
  };
}
