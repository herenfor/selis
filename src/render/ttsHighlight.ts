import { getHighlightSupport } from "./searchHighlight";

export const TTS_HIGHLIGHT_NAME = "reader-tts-sentence";
/** Above user note highlights, below active search hit highlights. */
export const TTS_HIGHLIGHT_PRIORITY = 500_000;

/** Highlight the currently spoken TTS sentence without mutating chapter DOM nodes. */
export function applyTtsHighlight(
  doc: Document | null | undefined,
  ranges: readonly Range[],
): "applied" | "unsupported" {
  const support = getHighlightSupport(doc);
  if (!support) return "unsupported";
  support.registry.delete(TTS_HIGHLIGHT_NAME);
  if (ranges.length > 0) {
    const highlight = new support.HighlightCtor(...ranges) as { priority?: number };
    highlight.priority = TTS_HIGHLIGHT_PRIORITY;
    support.registry.set(TTS_HIGHLIGHT_NAME, highlight);
  }
  return "applied";
}

/** Clear only the TTS sentence highlight entry. */
export function clearTtsHighlight(doc: Document | null | undefined): void {
  const support = getHighlightSupport(doc);
  if (!support) return;
  support.registry.delete(TTS_HIGHLIGHT_NAME);
}
