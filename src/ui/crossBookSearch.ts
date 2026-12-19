import { buildDocument, MAX_ANCHOR_SNIPPET_CODE_POINTS, normalizeQueryPart } from "../core/corpus";
import { buildExactTextHitsAndPoints, type ExactTextHit } from "../core/exactTextHits";
import { snippetFor } from "../core/searchMatches";
import { captureSearchOccurrence, type SearchOccurrence } from "../core/searchOccurrence";
import type { ResolvedCrossBookSearchHit } from "../features/library-search/indexStore";
import type { SearchPanelResult } from "./SearchPanel";

export interface CrossBookPanelResult extends SearchPanelResult {
  hit: ResolvedCrossBookSearchHit;
  /** Exact body ranges when the indexed block proves a contiguous match. */
  textHits?: ExactTextHit[];
  /** Runtime-only exact identity context for a new cross-book search. */
  occurrence?: SearchOccurrence;
}

function anchorSnippet(value: string): string {
  return Array.from(value)
    .filter((point) => !/\p{White_Space}/u.test(point))
    .slice(0, MAX_ANCHOR_SNIPPET_CODE_POINTS)
    .join("");
}

/** Build display/highlight data while retaining a reader-compatible exact hit anchor. */
export function presentCrossBookHit(
  hit: ResolvedCrossBookSearchHit,
  query: string,
  disabledReason?: string,
): CrossBookPanelResult {
  const document = buildDocument(hit.originalText);
  const normalizedQuery = normalizeQueryPart(query);
  const normalizedStart = normalizedQuery ? document.normalized.indexOf(normalizedQuery) : -1;
  let rawStart = 0;
  let rawEnd = 0;
  let localAnchorOffset = 0;
  if (normalizedStart >= 0) {
    const startEntry = document.normalizedUnitToEntry[normalizedStart] ?? 0;
    const endUnit = normalizedStart + normalizedQuery.length - 1;
    const endEntry = document.normalizedUnitToEntry[endUnit] ?? startEntry;
    rawStart = document.rawStarts[startEntry] ?? 0;
    rawEnd = document.rawEnds[endEntry] ?? rawStart;
    localAnchorOffset = document.anchorStarts[startEntry] ?? 0;
  }
  const textOffset = hit.textAnchor.start + localAnchorOffset;
  const exactRanges = rawEnd > rawStart ? [{ start: rawStart, end: rawEnd }] : [];
  const localExact = exactRanges.length > 0
    ? buildExactTextHitsAndPoints(hit.originalText, exactRanges)
    : null;
  // buildExactTextHitsAndPoints returns block-local code-point ranges. Convert
  // them exactly once to chapter coordinates by adding the raw block start;
  // never add the already-offset exactHit.textAnchor.start a second time.
  const textHits = localExact?.hits
    .map((range) => ({
      ...range,
      start: hit.textAnchor.start + range.start,
      end: hit.textAnchor.start + range.end,
    }))
    .filter((range) =>
      Number.isSafeInteger(range.start) &&
      Number.isSafeInteger(range.end) &&
      range.start >= 0 &&
      range.end > range.start
    );
  // Cross-book context is only available inside the indexed block. Keep the
  // capture block-local, then use the already-mapped chapter hits once.
  const localOccurrence = localExact ? captureSearchOccurrence(localExact.points, localExact.hits) : null;
  const occurrence = localOccurrence && textHits && textHits.length === localOccurrence.hits.length
    ? { ...localOccurrence, hits: textHits }
    : undefined;
  const exactHit = {
    ...hit,
    textAnchor: textHits && textHits.length > 0
      ? {
          start: textOffset,
          end: textOffset + textHits[0].end - textHits[0].start,
          snippet: anchorSnippet(hit.originalText.slice(rawStart)),
        }
      : hit.textAnchor,
  };
  return {
    id: `${hit.contentHash}:${hit.chunkId}`,
    bookTitle: hit.title,
    creator: hit.creator,
    chapterTitle: hit.chapterTitle || hit.chapterPath,
    chapterPath: hit.chapterPath,
    ...snippetFor(hit.originalText, exactRanges),
    disabledReason,
    hit: exactHit,
    textHits,
    occurrence,
  };
}
