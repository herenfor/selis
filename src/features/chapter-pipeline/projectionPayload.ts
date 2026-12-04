import type { Run } from "../../render/textProjection/core";

/**
 * Serializable per-unique-text projection computed in the chapter-pipeline
 * Worker. Main-thread TextProjectionSession hydrates live DOM Text nodes from
 * these exact stage runs without ever loading or compiling OpenCC dictionaries
 * on the UI thread.
 */
export interface PrecomputedTextEntry {
  readonly display: string;
  readonly stageRuns: readonly (readonly Run[])[];
}

/**
 * Chapter-scoped precomputed projection payload keyed by canonical original
 * text-node data. A `null` value records a verified pure-identity text node
 * (every stage run is identity), avoiding run-array serialization while still
 * distinguishing known identity nodes from cache misses.
 */
export interface PrecomputedChapterProjection {
  readonly version: string;
  readonly entries: Readonly<Record<string, PrecomputedTextEntry | null>>;
}

export function mergePrecomputedEntries(
  base: PrecomputedChapterProjection | null,
  extra: Readonly<Record<string, PrecomputedTextEntry | null>>,
  version: string,
): PrecomputedChapterProjection {
  if (!base || base.version !== version) {
    return { version, entries: { ...extra } };
  }
  return {
    version,
    entries: { ...base.entries, ...extra },
  };
}
