export * from "../core/chapterCounts";
import type { ChapterCount, ChapterCountCollection, ChapterCountSource } from "../core/chapterCounts";

/**
 * Applies a batch of counts with a single shallow array copy and reports how
 * many linear chapters transitioned from `null` to a finite count.
 */
export function applyChapterCountBatch(
  collection: ChapterCountCollection,
  generation: number,
  values: readonly (readonly [number, number])[],
  source: Exclude<ChapterCountSource, "unknown" | "error">,
): { accepted: boolean; collection: ChapterCountCollection; newlyFilledLinear: number } {
  if (generation !== collection.generation || values.length === 0) {
    return { accepted: false, collection, newlyFilledLinear: 0 };
  }
  let counts: ChapterCount[] | null = null;
  let newlyFilledLinear = 0;
  for (const [index, value] of values) {
    if (
      !Number.isSafeInteger(index) ||
      index < 0 ||
      index >= collection.counts.length ||
      !Number.isSafeInteger(value) ||
      !Number.isFinite(value) ||
      value < 0
    ) {
      continue;
    }
    const previous = counts ? counts[index] : collection.counts[index];
    if (previous.source === "measured" && source === "estimated") {
      continue;
    }
    if (!counts) counts = collection.counts.slice();
    if (collection.linear[index] && previous.value === null) {
      newlyFilledLinear += 1;
    }
    counts[index] = { value, source };
  }
  if (!counts) return { accepted: false, collection, newlyFilledLinear: 0 };
  return {
    accepted: true,
    collection: { ...collection, counts },
    newlyFilledLinear,
  };
}
