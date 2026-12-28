import {
  BLOCK_BOUNDARY,
  CORPUS_NORMALIZER_VERSION,
  anchorSnippet,
  type CorpusChapter,
  type CorpusBlock,
  type TextAnchor,
  normalizeCorpusText,
} from "./corpus";

/** Chunk version is intentionally separate from parser and normalizer versions. */
export const CORPUS_CHUNKER_VERSION = "structural-sentence-v1";
/**
 * Version of the embedding-bound chunk profile below. Bump it whenever the
 * derived size changes: a stored semantic index chunked differently is not the
 * same index, and the indexer must force a rebuild instead of mixing sizes.
 */
export const EMBEDDING_CHUNKER_VERSION = "embedding-token-budget-v1";
const DEFAULT_MAX_CODE_POINTS = 1200;
const DEFAULT_OVERLAP_CODE_POINTS = 120;

/** Ceiling of one passage inside the model's token budget, in code points. */
const EMBEDDING_MAX_CODE_POINTS = 400;
const EMBEDDING_OVERLAP_CODE_POINTS = 64;

export interface EmbeddingChunkProfile {
  maxCodePoints: number;
  overlapCodePoints: number;
  chunkerVersion: string;
}

/**
 * Derives the chunk profile for semantic indexing from the model identity.
 *
 * The lexical chunker is sized for search and defaults to 1200 code points.
 * An embedding model instead refuses any passage longer than its token limit,
 * and for Chinese text one code point is roughly one token, so a 1200-code-point
 * chunk is refused outright and the whole book fails to build. The budget here
 * is deliberately conservative: under one token per code point the model still
 * accepts the passage, and only pathological scripts (where a single code point
 * expands to several tokens) can reach the refusal path.
 */
export function embeddingChunkProfile(maxTokens: number): EmbeddingChunkProfile {
  const budget = Math.max(1, Math.floor(maxTokens) - Math.floor(maxTokens / 8) - 4);
  const maxCodePoints = Math.max(64, Math.min(EMBEDDING_MAX_CODE_POINTS, budget));
  return {
    maxCodePoints,
    overlapCodePoints: Math.min(EMBEDDING_OVERLAP_CODE_POINTS, Math.floor(maxCodePoints / 4)),
    chunkerVersion: EMBEDDING_CHUNKER_VERSION,
  };
}

export interface DocumentChunk {
  bookFingerprint: string;
  chunkId: string;
  chapterPath: string;
  chapterTitle: string;
  spineIndex: number;
  contentType: CorpusBlock["contentType"] | "mixed";
  originalText: string;
  normalizedText: string;
  textAnchor: TextAnchor;
  parserVersion: string;
  normalizerVersion: string;
  chunkerVersion: string;
  /** Structural unit indexes used to make the ID and explain overlap. */
  unitStart: number;
  unitEnd: number;
}

export interface ChunkingOptions {
  bookFingerprint: string;
  maxCodePoints?: number;
  overlapCodePoints?: number;
  parserVersion?: string;
  normalizerVersion?: string;
  chunkerVersion?: string;
}

interface Unit {
  text: string;
  contentType: CorpusBlock["contentType"];
  codePoints: number;
  anchorStart: number;
  anchorEnd: number;
}

const textEncoder = new TextEncoder();

function fnv1a64(value: string): string {
  let hash = 0xcbf29ce484222325n;
  for (const byte of textEncoder.encode(value)) {
    hash ^= BigInt(byte);
    hash = BigInt.asUintN(64, hash * 0x100000001b3n);
  }
  return hash.toString(16).padStart(16, "0");
}

/** Split a block only at sentence punctuation when it exceeds the target size. */
function splitBlock(block: CorpusBlock, maxCodePoints: number): Unit[] {
  const points = Array.from(block.originalText);
  if (points.length <= maxCodePoints) {
    return [{
      text: block.originalText,
      contentType: block.contentType,
      codePoints: points.length,
      anchorStart: block.textAnchor.start,
      anchorEnd: block.textAnchor.end,
    }];
  }
  const units: Unit[] = [];
  let startPoint = 0, scan = 0, sentenceEnd = 0;
  let sourceStart = 0, anchorStart = block.textAnchor.start;
  while (startPoint < points.length) {
    const hardEnd = Math.min(points.length, startPoint + maxCodePoints);
    // Keep the last boundary as the window advances; don't rescan its suffix.
    for (; scan < hardEnd; scan++) {
      if (/[。！？!?；;.!]/u.test(points[scan])) sentenceEnd = scan + 1;
    }
    const endPoint = sentenceEnd > startPoint ? sentenceEnd : hardEnd;
    let sourceEnd = sourceStart, anchorEnd = anchorStart;
    for (let i = startPoint; i < endPoint; i++) {
      const point = points[i];
      sourceEnd += point.length;
      if (point !== BLOCK_BOUNDARY && !/\p{White_Space}/u.test(point)) anchorEnd++;
    }
    units.push({
      text: block.originalText.slice(sourceStart, sourceEnd),
      contentType: block.contentType,
      codePoints: endPoint - startPoint,
      anchorStart,
      anchorEnd,
    });
    startPoint = endPoint;
    sourceStart = sourceEnd;
    anchorStart = anchorEnd;
  }
  return units;
}

function unitsFor(chapter: CorpusChapter, maxCodePoints: number): Unit[] {
  return chapter.blocks.flatMap((block) => splitBlock(block, maxCodePoints));
}

function makeId(
  chapter: CorpusChapter,
  options: Required<Pick<ChunkingOptions, "bookFingerprint" | "parserVersion" | "normalizerVersion" | "chunkerVersion">>,
  unitStart: number,
  unitEnd: number,
  text: string,
): string {
  return `chunk_${fnv1a64(JSON.stringify([
    options.bookFingerprint, chapter.chapterPath, chapter.spineIndex,
    unitStart, unitEnd, text, options.parserVersion, options.normalizerVersion, options.chunkerVersion,
  ]))}`;
}

function chunkChapter(chapter: CorpusChapter, input: ChunkingOptions): DocumentChunk[] {
  const maxCodePoints = Math.max(1, Math.floor(input.maxCodePoints ?? DEFAULT_MAX_CODE_POINTS));
  const overlap = Math.max(0, Math.min(maxCodePoints - 1, Math.floor(input.overlapCodePoints ?? DEFAULT_OVERLAP_CODE_POINTS)));
  const options = {
    bookFingerprint: input.bookFingerprint,
    parserVersion: input.parserVersion ?? chapter.parserVersion,
    normalizerVersion: input.normalizerVersion ?? chapter.normalizerVersion ?? CORPUS_NORMALIZER_VERSION,
    chunkerVersion: input.chunkerVersion ?? CORPUS_CHUNKER_VERSION,
  };
  const units = unitsFor(chapter, maxCodePoints);
  const result: DocumentChunk[] = [];
  let start = 0;
  while (start < units.length) {
    let end = start;
    let size = 0;
    while (end < units.length) {
      const added = units[end].codePoints + (end > start ? 1 : 0);
      if (end > start && size + added > maxCodePoints) break;
      size += added;
      end++;
      if (size >= maxCodePoints) break;
    }
    const selected = units.slice(start, end);
    const originalText = selected.map((unit) => unit.text).join("\n");
    const first = selected[0];
    const last = selected[selected.length - 1];
    const contentTypes = new Set(selected.map((unit) => unit.contentType));
    const textAnchor: TextAnchor = {
      start: first.anchorStart,
      end: last.anchorEnd,
      snippet: anchorSnippet(originalText),
    };
    result.push({
      bookFingerprint: options.bookFingerprint,
      chunkId: makeId(chapter, options, start, end, originalText),
      chapterPath: chapter.chapterPath,
      chapterTitle: chapter.chapterTitle,
      spineIndex: chapter.spineIndex,
      contentType: contentTypes.size === 1 ? first.contentType : "mixed",
      originalText,
      normalizedText: normalizeCorpusText(originalText),
      textAnchor,
      parserVersion: options.parserVersion,
      normalizerVersion: options.normalizerVersion,
      chunkerVersion: options.chunkerVersion,
      unitStart: start,
      unitEnd: end,
    });
    if (end >= units.length) break;
    let overlapSize = 0;
    let nextStart = end;
    while (nextStart > start && overlapSize < overlap) {
      const candidate = units[nextStart - 1];
      const added = candidate.codePoints + (nextStart < end ? 1 : 0);
      if (overlapSize + added > overlap && nextStart < end - 1) break;
      overlapSize += added;
      nextStart--;
    }
    start = Math.max(start + 1, nextStart);
  }
  return result;
}

export function chunkCorpus(chapter: CorpusChapter, options: ChunkingOptions): DocumentChunk[];
export function chunkCorpus(chapters: readonly CorpusChapter[], options: ChunkingOptions): DocumentChunk[];
export function chunkCorpus(
  chapterOrChapters: CorpusChapter | readonly CorpusChapter[],
  options: ChunkingOptions,
): DocumentChunk[] {
  const chapters = Array.isArray(chapterOrChapters) ? chapterOrChapters : [chapterOrChapters];
  return chapters.flatMap((chapter) => chunkChapter(chapter, options));
}
