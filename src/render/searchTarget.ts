import { resolveExactTextHits, type RawTextRange } from "../core/exactTextHits";
import { RUBY_ANNOTATION_SELECTOR } from "../core/rubyText";
import { resolveSearchOccurrence } from "../core/searchOccurrence";
import type { PreciseNavigationRequest } from "./paginator/helpers";
import { buildVisibleTextIndex, rubySearchIndex, type IndexedTextNode, type VisibleTextIndex } from "./textAnchor";

interface Match extends RawTextRange {
  /** When crossing ruby, each piece ends inside its own base text node. */
  entry?: IndexedTextNode;
}

function resolveMatches(
  index: VisibleTextIndex,
  hasRuby: boolean,
  resolve: (points: readonly string[]) => RawTextRange[] | null,
): Match[] | null {
  const body = hasRuby ? rubySearchIndex(index) : null;
  const hits = resolve(body?.points ?? index.codePoints);
  if (!body || !hits) return hits;
  const matches: Match[] = [];
  let firstSpan = 0;
  for (const hit of hits) {
    while (firstSpan < body.spans.length && body.spans[firstSpan].end <= hit.start) firstSpan++;
    for (let i = firstSpan; i < body.spans.length; i++) {
      const span = body.spans[i];
      if (span.start >= hit.end) break;
      const delta = span.entry.start - span.start;
      matches.push({
        entry: span.entry,
        start: Math.max(span.start, hit.start) + delta,
        end: Math.min(span.end, hit.end) + delta,
      });
    }
  }
  return matches.length ? matches : null;
}

function rangeForMatch(doc: Document, index: VisibleTextIndex, match: Match): Range | null {
  const entry = match.entry;
  if (!entry) return index.rangeForOffsets(doc, match.start, match.end);
  const start = entry.rawStarts[match.start - entry.start];
  const end = entry.rawEnds[match.end - 1 - entry.start];
  try {
    const range = doc.createRange();
    range.setStart(entry.node, entry.projection?.toDisplay(start, "start") ?? start);
    range.setEnd(entry.node, entry.projection?.toDisplay(end, "end") ?? end);
    return range;
  } catch {
    // If the live text changed, reject the whole hit instead of painting a partial result.
    return null;
  }
}

export function dedupeHighlightRanges<T extends RawTextRange>(ranges: readonly T[]): T[] {
  const seen = new Set<string>();
  return ranges.filter(({ start, end }) => {
    const key = `${start}:${end}`;
    if (end <= start || seen.has(key)) return false;
    seen.add(key);
    return true;
  });
}

export type SearchTargetRequest = Pick<PreciseNavigationRequest, "textHits" | "occurrence" | "displayTarget">;

/** Match in base-text coordinates, then navigate in the existing chapter anchor coordinates.
 * For projected searches the canonical target and the painted display occurrence must both resolve. */
export function resolveSearchTarget(
  doc: Document,
  viewer: HTMLElement,
  index: VisibleTextIndex,
  request: SearchTargetRequest,
  projectionVersion?: string,
): { anchorOffset: number; ranges: Range[] | null } | null {
  const { occurrence, textHits, displayTarget } = request;
  if (displayTarget && displayTarget.projectionVersion !== projectionVersion) return null;
  const hasRuby = Boolean(viewer.querySelector?.(RUBY_ANNOTATION_SELECTOR));
  const canonical = resolveMatches(index, hasRuby, (points) => occurrence
    ? resolveSearchOccurrence(points, occurrence)
    : resolveExactTextHits(points, textHits ?? []));
  if (!canonical?.length) return null;
  let paintIndex = index;
  let matches: Match[] = canonical;
  if (displayTarget) {
    paintIndex = buildVisibleTextIndex(doc, viewer);
    const display = resolveMatches(paintIndex, hasRuby, (points) => resolveSearchOccurrence(points, displayTarget.occurrence));
    if (!display) return null;
    matches = display;
  }
  const anchorOffset = canonical[0].start;
  const ranges: Range[] = [];
  for (const match of dedupeHighlightRanges(matches)) {
    const range = rangeForMatch(doc, paintIndex, match);
    if (!range) return { anchorOffset, ranges: null };
    ranges.push(range);
  }
  return { anchorOffset, ranges };
}
