import { parseRgba } from "./darkThemeContrast";
import { pageAxisSign, type PageProgression } from "./pagedDirection";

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
  clone.setAttribute("aria-hidden", "true");
  clone.setAttribute("inert", "");
  clone.style.setProperty("pointer-events", "none");
  for (const media of clone.querySelectorAll?.("video, audio") ?? []) media.removeAttribute("autoplay");
  clip.appendChild(clone);
  return clone;
}
