import {
  codePointBoundary,
  mapBoundary,
  projectPipeline,
  utf16Boundaries,
  type Bias,
  type Projection,
  type Run,
} from "./core";
import type { CompiledTextProjection } from "./compile";

/**
 * Immutable per-Text-node snapshot. It keeps the original string, the display
 * string and explicit UTF-16↔code-point maps. Both directions are fragment
 * aware: non-identity replacement interiors always collapse to the fragment
 * edge selected by `bias`. Range edges exclude adjacent deleted source text.
 */
export interface NodeProjection {
  readonly original: string;
  readonly display: string;
  readonly sourceUtf16Boundaries: readonly number[];
  readonly displayUtf16Boundaries: readonly number[];
  toDisplay(sourceUtf16Offset: number, bias?: Bias): number;
  toSource(displayUtf16Offset: number, bias?: Bias): number;
}

function buildLazyBoundaryNodeProjection(
  original: string,
  display: string,
  mapToDisplay: (sourceCodePoint: number, bias: Bias) => number,
  mapToSource: (displayCodePoint: number, bias: Bias) => number,
): NodeProjection {
  let cachedSourceBoundaries: number[] | null = null;
  let cachedDisplayBoundaries: number[] | null = null;
  const getSourceBoundaries = (): number[] => {
    if (!cachedSourceBoundaries) cachedSourceBoundaries = utf16Boundaries(original);
    return cachedSourceBoundaries;
  };
  const getDisplayBoundaries = (): number[] => {
    if (!cachedDisplayBoundaries) {
      cachedDisplayBoundaries = display === original ? getSourceBoundaries() : utf16Boundaries(display);
    }
    return cachedDisplayBoundaries;
  };
  return {
    original,
    display,
    get sourceUtf16Boundaries() {
      return getSourceBoundaries();
    },
    get displayUtf16Boundaries() {
      return getDisplayBoundaries();
    },
    toDisplay(sourceUtf16Offset: number, bias: Bias = "start"): number {
      const sourceBoundaries = getSourceBoundaries();
      const displayBoundaries = getDisplayBoundaries();
      const sourceCodePoint = codePointBoundary(sourceBoundaries, sourceUtf16Offset);
      const displayCodePoint = mapToDisplay(sourceCodePoint, bias);
      const index = Math.max(0, Math.min(displayCodePoint, displayBoundaries.length - 1));
      return displayBoundaries[index] ?? 0;
    },
    toSource(displayUtf16Offset: number, bias: Bias = "start"): number {
      const sourceBoundaries = getSourceBoundaries();
      const displayBoundaries = getDisplayBoundaries();
      const displayCodePoint = codePointBoundary(displayBoundaries, displayUtf16Offset);
      const sourceCodePoint = mapToSource(displayCodePoint, bias);
      const index = Math.max(0, Math.min(sourceCodePoint, sourceBoundaries.length - 1));
      return sourceBoundaries[index] ?? 0;
    },
  };
}

export function createIdentityNodeProjection(source: string): NodeProjection {
  let cachedBoundaries: number[] | null = null;
  const getBoundaries = (): number[] => {
    if (!cachedBoundaries) cachedBoundaries = utf16Boundaries(source);
    return cachedBoundaries;
  };
  const snap = (utf16Offset: number): number => {
    const boundaries = getBoundaries();
    const index = codePointBoundary(boundaries, utf16Offset);
    return boundaries[Math.max(0, Math.min(index, boundaries.length - 1))] ?? 0;
  };
  return {
    original: source,
    display: source,
    get sourceUtf16Boundaries() {
      return getBoundaries();
    },
    get displayUtf16Boundaries() {
      return getBoundaries();
    },
    toDisplay(sourceUtf16Offset: number): number {
      return snap(sourceUtf16Offset);
    },
    toSource(displayUtf16Offset: number): number {
      return snap(displayUtf16Offset);
    },
  };
}

/**
 * Hydrate a per-Text-node projection directly from Worker-computed stage runs
 * without loading or compiling OpenCC dictionaries on the main thread.
 */
export function createNodeProjectionFromRuns(
  original: string,
  display: string,
  stageRuns: readonly (readonly Run[])[],
): NodeProjection {
  if (
    original === display &&
    stageRuns.every((runs) => runs.every((run) => run.identity))
  ) {
    return createIdentityNodeProjection(original);
  }
  const projections: Projection[] = stageRuns.map((runs) => ({
    source: "",
    display: "",
    runs: runs as Run[],
  }));
  return buildLazyBoundaryNodeProjection(
    original,
    display,
    (sourceCodePoint, bias) => {
      let offset = sourceCodePoint;
      for (const projection of projections) {
        offset = mapBoundary(projection, offset, "toDisplay", bias);
      }
      return offset;
    },
    (displayCodePoint, bias) => {
      let offset = displayCodePoint;
      for (let i = projections.length - 1; i >= 0; i--) {
        offset = mapBoundary(projections[i], offset, "toSource", bias);
      }
      return offset;
    },
  );
}

export function createNodeProjection(
  source: string,
  compiled: CompiledTextProjection,
): NodeProjection {
  const pipeline = projectPipeline(source, compiled.stages);
  if (
    pipeline.display === source &&
    pipeline.projections.every((projection) => projection.runs.every((run) => run.identity))
  ) {
    return createIdentityNodeProjection(source);
  }
  return buildLazyBoundaryNodeProjection(
    source,
    pipeline.display,
    (sourceCodePoint, bias) => pipeline.toDisplay(sourceCodePoint, bias),
    (displayCodePoint, bias) => pipeline.toSource(displayCodePoint, bias),
  );
}

/**
 * Map a display raw UTF-16 range back to the original raw UTF-16 range.
 * Start and end use opposite biases so the whole non-invertible fragment is
 * represented instead of silently pretending it can be reversed.
 */
export function sourceRangeForDisplayRange(
  source: string,
  compiled: CompiledTextProjection,
  start: number,
  end: number,
): { start: number; end: number } | null {
  if (!Number.isFinite(start) || !Number.isFinite(end) || end <= start) return null;
  const projection = createNodeProjection(source, compiled);
  const sourceStart = projection.toSource(start, "start");
  const sourceEnd = projection.toSource(end, "end");
  return sourceEnd > sourceStart ? { start: sourceStart, end: sourceEnd } : null;
}
