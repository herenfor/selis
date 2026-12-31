import { VIEWER_ID } from "../render/sanitize";

/** The book's own type values, read from the text on screen. Missing = unknown. */
export interface BookTypography {
  lineHeight?: number;
  fontWeight?: number;
  letterSpacingPx?: number;
  wordSpacingPx?: number;
}

/** A paragraph long enough to carry the body text's style. */
const MIN_SAMPLE_CHARS = 8;
/** Cap paragraph scanning so opening Aa on a huge chapter stays O(1). */
const MAX_SAMPLE_PARAGRAPHS = 24;
const MAX_WALKED_ELEMENTS = 256;

function sampleElement(contentDoc: Document, viewer: Element): Element {
  if (typeof contentDoc.createTreeWalker === "function" && viewer.firstChild !== undefined) {
    const walker = contentDoc.createTreeWalker(viewer, 1 /* NodeFilter.SHOW_ELEMENT */);
    let paragraphsChecked = 0;
    let elementsVisited = 0;
    for (let node = walker.nextNode(); node && elementsVisited < MAX_WALKED_ELEMENTS; node = walker.nextNode()) {
      elementsVisited += 1;
      const el = node as Element;
      if (el.localName === "p" || el.tagName?.toLowerCase() === "p") {
        paragraphsChecked += 1;
        if ((el.textContent ?? "").trim().length >= MIN_SAMPLE_CHARS) return el;
        if (paragraphsChecked >= MAX_SAMPLE_PARAGRAPHS) break;
      }
    }
    return viewer;
  }
  if (typeof viewer.querySelectorAll === "function") {
    const paragraphs = viewer.querySelectorAll("p");
    const limit = Math.min(paragraphs.length, MAX_SAMPLE_PARAGRAPHS);
    for (let i = 0; i < limit; i++) {
      const paragraph = paragraphs[i];
      if ((paragraph.textContent ?? "").trim().length >= MIN_SAMPLE_CHARS) return paragraph;
    }
  }
  return viewer;
}

function spacingPx(value: string): number | undefined {
  if (value === "normal") return 0;
  const px = parseFloat(value);
  return Number.isFinite(px) ? px : undefined;
}

/** Type values of one rendered section, from its first body paragraph. */
export function readTypographyFrom(contentDoc: Document): BookTypography | null {
  const view = contentDoc.defaultView;
  const viewer = contentDoc.getElementById(VIEWER_ID) ?? contentDoc.body;
  if (!view || !viewer || typeof view.getComputedStyle !== "function") return null;
  const style = view.getComputedStyle(sampleElement(contentDoc, viewer));
  const result: BookTypography = {};
  const fontSize = parseFloat(style.fontSize);
  const lineHeight = parseFloat(style.lineHeight);
  // "normal" depends on the font; leave it unknown rather than guess.
  if (fontSize > 0 && Number.isFinite(lineHeight)) result.lineHeight = Math.round((lineHeight / fontSize) * 100) / 100;
  const weight = parseInt(style.fontWeight, 10);
  if (Number.isFinite(weight)) result.fontWeight = weight;
  const letter = spacingPx(style.letterSpacing);
  if (letter !== undefined) result.letterSpacingPx = letter;
  const word = spacingPx(style.wordSpacing);
  if (word !== undefined) result.wordSpacingPx = word;
  return result;
}

/**
 * The book's type values from the first readable reader frame on the page.
 * Values the reader overrides read as the override, so callers keep only the
 * fields the reader leaves to the book.
 */
export function readBookTypography(doc: Document): BookTypography | null {
  for (const frame of Array.from(doc.querySelectorAll<HTMLIFrameElement>(".reader iframe"))) {
    try {
      const contentDoc = frame.contentDocument;
      if (!contentDoc || frame.getBoundingClientRect().width === 0) continue;
      const values = readTypographyFrom(contentDoc);
      if (values) return values;
    } catch {
      // A frame that is gone or not ours: try the next.
    }
  }
  return null;
}
