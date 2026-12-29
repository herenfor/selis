import type { PageProgression } from "./pagedDirection";

export interface PageOverlayOptions {
  readonly viewer: HTMLElement;
  readonly offsets: readonly number[];
  readonly step: number;
  readonly progression: PageProgression;
  /** Reveal the target without committing the page. */
  readonly preview: (position: number) => void;
  readonly writeRest: (position: number) => void;
  readonly read: () => number;
  readonly onFault: (error: unknown) => void;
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

/** Same containing block as the live viewer, even when only half the clone is exposed. */
export function populatePageClip(clip: HTMLElement, viewer: HTMLElement): HTMLElement {
  const doc = viewer.ownerDocument;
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
