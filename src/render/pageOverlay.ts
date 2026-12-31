import { parseRgba } from "./darkThemeContrast";
import { pageAxisSign, type PageProgression } from "./pagedDirection";

export const CLONE_VIEWER_ATTR = "data-reader-viewer-clone";
export const MAX_OVERLAY_CLONE_ELEMENTS = 1200;
export const COVER_SHADOW_WIDTH_PX = 28;
export const COVER_SHADOW_GRADIENT_NEXT =
  "linear-gradient(to right, rgba(0, 0, 0, 0.24), rgba(0, 0, 0, 0.07) 45%, transparent)";
export const COVER_SHADOW_GRADIENT_PREV =
  "linear-gradient(to left, rgba(0, 0, 0, 0.24), rgba(0, 0, 0, 0.07) 45%, transparent)";

export class DomCloneOverlayDeclinedError extends Error {
  readonly elementCount: number;

  constructor(elementCount: number) {
    super(`DOM clone overlay declined: viewer has ${elementCount} elements (> ${MAX_OVERLAY_CLONE_ELEMENTS})`);
    this.name = "DomCloneOverlayDeclinedError";
    this.elementCount = elementCount;
  }
}

export function canCloneViewerForOverlay(viewer: HTMLElement): boolean {
  if (typeof viewer.getElementsByTagName !== "function") return true;
  return viewer.getElementsByTagName("*").length <= MAX_OVERLAY_CLONE_ELEMENTS;
}

export interface PageOverlayOptions {
  readonly viewer: HTMLElement;
  readonly offsets: readonly number[];
  readonly step: number;
  readonly progression: PageProgression;
  /** Position the live sheet without committing the page. */
  readonly preview: (position: number) => void;
  readonly writeRest: (position: number) => void;
  readonly read: () => number;
  readonly onFault: (error: unknown) => void;
}

/** Offsets are in reading order. Determine the physical side of a spread
 * separately from whether a single leaf is lifting or coming back down. */
export function bookTurn(from: number, to: number, progression: PageProgression) {
  const axis = pageAxisSign(progression);
  const origin = from * axis, target = to * axis;
  return { bookRtl: axis < 0, forward: (target - origin) * axis > 0, rightLeaf: target > origin };
}

export function paperBackground(doc: Document): string {
  const win = doc.defaultView;
  const host = win?.frameElement?.parentElement;
  const colors = [
    doc.body && win?.getComputedStyle(doc.body).backgroundColor,
    doc.documentElement?.getAttribute("data-reader-paper-bg")?.trim(),
    host?.ownerDocument.defaultView?.getComputedStyle(host).backgroundColor,
  ];
  return colors.find(c => c && c !== "transparent" && c !== "rgba(0, 0, 0, 0)") ?? "#fff";
}

/** Nudge the reverse toward matte gray, keeping the stock's hue and brightness. */
export function reversePaperColor(paper: string): [number, number, number] {
  const { r, g, b } = parseRgba(paper) ?? { r: 255, g: 255, b: 255 };
  const tint = (channel: number) => 0.90 * channel / 255 + 0.045;
  return [tint(r), tint(g), tint(b)];
}

/** Same containing block as the live viewer, even when only half the clone is exposed. */
export function populatePageClip(clip: HTMLElement, viewer: HTMLElement): HTMLElement {
  if (typeof viewer.getElementsByTagName === "function") {
    const elementCount = viewer.getElementsByTagName("*").length;
    if (elementCount > MAX_OVERLAY_CLONE_ELEMENTS) {
      throw new DomCloneOverlayDeclinedError(elementCount);
    }
  }
  const doc = viewer.ownerDocument;
  // The clip spans the full viewport (200% of a spread face). Insets must
  // consume that space, not increase the clone's column width or height.
  clip.style.setProperty("box-sizing", "border-box");
  const style = doc.defaultView?.getComputedStyle(doc.body ?? doc.documentElement);
  if (style) {
    for (const side of ["Top", "Right", "Bottom", "Left"] as const) {
      const padding = parseFloat(style[`padding${side}`]) || 0;
      const border = parseFloat(style[`border${side}Width`]) || 0;
      clip.style.setProperty(`padding-${side.toLowerCase()}`, `${Math.max(0, padding + border)}px`);
    }
  }
  const clone = viewer.cloneNode(true) as HTMLElement;
  clone.removeAttribute("id");
  clone.setAttribute(CLONE_VIEWER_ATTR, "1");
  for (const el of clone.querySelectorAll?.("[id]") ?? []) el.removeAttribute("id");
  clone.setAttribute("aria-hidden", "true");
  clone.setAttribute("inert", "");
  clone.style.setProperty("pointer-events", "none");
  for (const media of clone.querySelectorAll?.("video, audio") ?? []) media.removeAttribute("autoplay");
  clip.appendChild(clone);
  return clone;
}

/** Mirror reader `#epub-viewer` rules onto `[data-reader-viewer-clone]` inside the
 * ephemeral overlay layer so clones drop duplicate IDs without mutating `<head>`. */
export function appendCloneViewerStyle(layer: HTMLElement, doc: Document): void {
  const styles = doc.head?.querySelectorAll?.("style[data-reader]");
  if (!styles?.length) return;
  const parts: string[] = [];
  for (const node of styles) {
    const css = node.textContent;
    if (css && css.includes("#epub-viewer")) {
      parts.push(css.replace(/#epub-viewer\b/g, `[${CLONE_VIEWER_ATTR}]`));
    }
  }
  if (!parts.length) return;
  const styleEl = doc.createElement("style");
  styleEl.setAttribute("data-reader-clone-style", "1");
  styleEl.textContent = parts.join("\n");
  layer.appendChild(styleEl);
}
