import type { TtsSentence, TtsSpokenReplacement } from "./types";
import { buildSpokenSentenceText } from "./speechSanitizer";

const MAX_CHUNK_CHARS = 240;
const MIN_CLAUSE_SPLIT_CHARS = 60;
const SPEAKABLE_RE = /[\p{L}\p{N}]/u;
const CLAUSE_BREAK_RE = /[，、；：,;—–-]\s*|\s+/g;

interface RawSpan {
  readonly start: number;
  readonly end: number;
}

type SegmenterCtor = new (
  locales?: string | readonly string[],
  options?: { granularity?: "grapheme" | "word" | "sentence" },
) => {
  segment(input: string): Iterable<{ segment: string; index: number }>;
};

function getIntlSegmenter(): SegmenterCtor | null {
  const intlAny = Intl as unknown as { Segmenter?: SegmenterCtor };
  return typeof intlAny.Segmenter === "function" ? intlAny.Segmenter : null;
}

/**
 * Split a single paragraph into sentence spans using standard `Intl.Segmenter`
 * (Chromium WebView2 / Android WebView built-in), with a tiny punctuation
 * fallback for minimal runtimes.
 */
function segmentParagraph(paragraph: string, baseOffset: number, lang: string): RawSpan[] {
  const Segmenter = getIntlSegmenter();
  const spans: RawSpan[] = [];
  if (Segmenter) {
    let segmenter: InstanceType<SegmenterCtor>;
    try {
      segmenter = new Segmenter(lang || undefined, { granularity: "sentence" });
    } catch {
      segmenter = new Segmenter(undefined, { granularity: "sentence" });
    }
    for (const part of segmenter.segment(paragraph)) {
      spans.push({ start: baseOffset + part.index, end: baseOffset + part.index + part.segment.length });
    }
    return spans;
  }

  const fallback = /[^。！？!?…\n]+[。！？!?…]*["”’」』）)]*/g;
  let match: RegExpExecArray | null;
  while ((match = fallback.exec(paragraph)) !== null) {
    spans.push({ start: baseOffset + match.index, end: baseOffset + match.index + match[0].length });
  }
  return spans;
}

/** Split an overly long unpunctuated span at clause punctuation so TTS latency stays low. */
function splitLongSpan(source: string, span: RawSpan): RawSpan[] {
  if (span.end - span.start <= MAX_CHUNK_CHARS) return [span];
  const out: RawSpan[] = [];
  let cursor = span.start;
  while (span.end - cursor > MAX_CHUNK_CHARS) {
    const windowEnd = Math.min(span.end, cursor + MAX_CHUNK_CHARS);
    const slice = source.slice(cursor, windowEnd);
    let cutAt = -1;
    CLAUSE_BREAK_RE.lastIndex = 0;
    let match: RegExpExecArray | null;
    while ((match = CLAUSE_BREAK_RE.exec(slice)) !== null) {
      const candidate = match.index + match[0].length;
      if (candidate >= MIN_CLAUSE_SPLIT_CHARS) cutAt = candidate;
    }
    const nextEnd = cutAt > 0 ? cursor + cutAt : windowEnd;
    out.push({ start: cursor, end: nextEnd });
    cursor = nextEnd;
  }
  if (cursor < span.end) out.push({ start: cursor, end: span.end });
  return out;
}

function trimSpan(source: string, span: RawSpan): RawSpan | null {
  let start = span.start;
  let end = span.end;
  while (start < end && /\s/.test(source[start])) start += 1;
  while (end > start && /\s/.test(source[end - 1])) end -= 1;
  if (start >= end) return null;
  const text = source.slice(start, end);
  if (!SPEAKABLE_RE.test(text)) return null;
  return { start, end };
}

/**
 * Segment chapter text (paragraphs separated by `\n`) into clean TTS utterances
 * preserving exact UTF-16 offsets back into `source`.
 */
export function segmentChapterText(
  source: string,
  lang = "",
  replacements?: readonly TtsSpokenReplacement[],
): TtsSentence[] {
  if (!source) return [];
  const sentences: TtsSentence[] = [];
  let cursor = 0;
  while (cursor < source.length) {
    const nl = source.indexOf("\n", cursor);
    const paraEnd = nl === -1 ? source.length : nl;
    if (paraEnd > cursor) {
      const paragraph = source.slice(cursor, paraEnd);
      const rawSpans = segmentParagraph(paragraph, cursor, lang);
      for (const raw of rawSpans) {
        for (const bounded of splitLongSpan(source, raw)) {
          const trimmed = trimSpan(source, bounded);
          if (!trimmed) continue;
          const displayText = source.slice(trimmed.start, trimmed.end);
          const spokenText = buildSpokenSentenceText(
            source,
            trimmed.start,
            trimmed.end,
            replacements,
          );
          if (!SPEAKABLE_RE.test(spokenText)) continue;
          sentences.push({
            index: sentences.length,
            text: displayText,
            spokenText,
            startOffset: trimmed.start,
            endOffset: trimmed.end,
          });
        }
      }
    }
    cursor = nl === -1 ? source.length : nl + 1;
  }
  return sentences;
}

/** Locate the sentence covering (or immediately following) the given text offset. */
export function findSentenceIndexAtOffset(
  sentences: readonly TtsSentence[],
  offset: number,
): number {
  if (sentences.length === 0) return 0;
  if (offset <= 0) return 0;
  for (let i = 0; i < sentences.length; i += 1) {
    if (sentences[i].endOffset > offset) return i;
  }
  return sentences.length - 1;
}
