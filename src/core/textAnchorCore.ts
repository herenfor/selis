/** Persisted text anchors and their normalization, independent of chapter DOM. */
export const MAX_ANCHOR_SNIPPET_CODE_POINTS = 32;
export const MAX_ANCHOR_TEXT_OFFSET = Number.MAX_SAFE_INTEGER;

export interface TextAnchorData {
  textOffset: number | null;
  textSnippet: string | null;
  /** Transient search/chunk coordinates. Saved reader positions use DOM coordinates. */
  textCoordinates?: "corpus";
}

/** A persisted text range used by annotations (end is exclusive). */
export interface TextRangeAnchorData {
  startTextOffset: number;
  endTextOffset: number;
  startTextSnippet: string | null;
  endTextSnippet: string | null;
}

const WHITESPACE = /\p{White_Space}/u;

export function isWhitespace(value: string): boolean {
  return WHITESPACE.test(value);
}

/** The stable persisted representation: Unicode code points, no whitespace. */
export function normalizeAnchorText(value: string): string {
  return Array.from(value).filter((codePoint) => !isWhitespace(codePoint)).join("");
}

export function codePointLength(value: string): number {
  return Array.from(value).length;
}

export function validOffset(value: unknown): value is number {
  return (
    typeof value === "number" &&
    Number.isSafeInteger(value) &&
    value >= 0 &&
    value <= MAX_ANCHOR_TEXT_OFFSET
  );
}

function validSnippet(value: unknown): value is string {
  return (
    typeof value === "string" &&
    value.length > 0 &&
    codePointLength(value) <= MAX_ANCHOR_SNIPPET_CODE_POINTS &&
    normalizeAnchorText(value) === value
  );
}

/**
 * Old JSON may omit these optional keys. New writes use null, while invalid
 * values are discarded as a pair so a hostile snippet cannot affect recovery.
 */
export function sanitizePersistedTextAnchor(value: unknown): TextAnchorData {
  const input = value && typeof value === "object" ? (value as Record<string, unknown>) : {};
  const textOffset = input.textOffset;
  const textSnippet = input.textSnippet;
  if (textOffset === undefined && textSnippet === undefined) {
    return { textOffset: null, textSnippet: null };
  }
  if (textOffset !== null && !validOffset(textOffset)) {
    return { textOffset: null, textSnippet: null };
  }
  if (textSnippet !== null && !validSnippet(textSnippet)) {
    return { textOffset: null, textSnippet: null };
  }
  if (textOffset === null && textSnippet !== null) {
    return { textOffset: null, textSnippet: null };
  }
  return {
    textOffset: textOffset === undefined || textOffset === null ? null : textOffset,
    textSnippet: textSnippet === undefined || textSnippet === null ? null : textSnippet,
  };
}
