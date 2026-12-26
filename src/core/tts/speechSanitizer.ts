import type { TtsSpokenReplacement } from "./types";

const DASH_RUN_RE = /[\u2500\u2014\u2015]{2,}/g;
const DECORATIVE_RUN_RE = /[*=~_\-#◆◇■□●○★☆※]{3,}/g;
const URL_RE = /\bhttps?:\/\/\S+|\bwww\.\S+/gi;
const MULTISPACE_RE = /\s+/g;

/**
 * Build the TTS-ready spoken text for a single sentence span without altering
 * display offsets used for highlighting:
 * 1. Applies any inline `<ruby>` spoken substitutions within `[start, end)`.
 * 2. Normalizes light-novel box-drawing dashes (`──`, `——`) into natural pauses,
 *    strips long decorative symbol runs and bare URLs.
 */
export function buildSpokenSentenceText(
  source: string,
  startOffset: number,
  endOffset: number,
  replacements?: readonly TtsSpokenReplacement[],
): string {
  let raw: string;
  if (!replacements || replacements.length === 0) {
    raw = source.slice(startOffset, endOffset);
  } else {
    let cursor = startOffset;
    const parts: string[] = [];
    for (const rep of replacements) {
      if (rep.endOffset <= startOffset) continue;
      if (rep.startOffset >= endOffset) break;
      const clampedStart = Math.max(startOffset, rep.startOffset);
      const clampedEnd = Math.min(endOffset, rep.endOffset);
      if (clampedStart > cursor) {
        parts.push(source.slice(cursor, clampedStart));
      }
      parts.push(rep.spoken);
      cursor = Math.max(cursor, clampedEnd);
    }
    if (cursor < endOffset) {
      parts.push(source.slice(cursor, endOffset));
    }
    raw = parts.join("");
  }

  return raw
    .replace(URL_RE, " ")
    .replace(DECORATIVE_RUN_RE, " ")
    .replace(DASH_RUN_RE, "，")
    .replace(MULTISPACE_RE, " ")
    .trim();
}
