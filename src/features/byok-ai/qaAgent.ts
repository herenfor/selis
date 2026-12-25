import type { SearchResult } from "../../core/search";
import type { Book } from "../../core/types";
import {
  buildSliceSearchResult,
  findMatchingChaptersForQuestion,
  linearChapterOrder,
  list_chapters,
  read_chapter_slice,
  search_book,
  search_book_multi,
  sliceCompleteLines,
  type BookToolScope,
  type ChapterSummary,
} from "./bookContext";
import { runByokChatStream } from "./chatTransport";
import type { ByokAiConfig } from "./config";
import { bookPromptContextFrom, buildBookQaMessages } from "./prompts";
import { getChapterRecap } from "./recapCache";

export interface BookQaToolTrace {
  readonly tool: "search_book" | "list_chapters" | "read_chapter_slice";
  readonly detail: string;
}

export interface BookQaCitation {
  readonly id: string;
  readonly spineIndex: number;
  readonly chapterTitle: string;
  readonly snippet: string;
  readonly charOffset: number;
  readonly text: string;
  readonly textOffset?: number;
  readonly searchQuery?: string;
  readonly searchResult?: SearchResult;
}

export interface BookQaHistoryMessage {
  readonly role: "user" | "assistant";
  readonly content: string;
}

export interface BookQaAgentOptions {
  readonly book: Book;
  readonly bookHash?: string;
  readonly currentSpineIndex: number;
  readonly allowSpoiler: boolean;
  readonly question: string;
  readonly locale?: string;
  readonly history?: readonly BookQaHistoryMessage[];
  readonly config?: ByokAiConfig;
  readonly signal?: AbortSignal;
  readonly onDelta?: (text: string) => void;
  readonly onReasoning?: (text: string) => void;
  readonly onTrace?: (entry: BookQaToolTrace) => void;
  readonly onCitations?: (citations: readonly BookQaCitation[]) => void;
}

export interface BookQaAgentResult {
  readonly answer: string;
  readonly reasoning: string;
  readonly citations: BookQaCitation[];
  readonly trace: BookQaToolTrace[];
  readonly cancelled: boolean;
}

const CHAPTER_REF_STRIP_RE = /(?:第\s*(?:\d+|[零〇一二两兩三四五六七八九十百千]+)\s*[章回节節卷篇话話幕部]|\b(?:chapter|ch\.?)\s*\d+\b|当前章|當前章|这一章|這一章|这章|這章|本章|本节|本節|这一节|這一節|这节|這節|这一回|這一回|这回|這回|目前这章|目前這章|正在读的(?:这一?)?章|正在讀的(?:這一?)?章|刚才那章|剛才那章|刚才(?:这|那)段|剛才(?:這|那)段|这一页|這一頁|这页|這頁|最后一章|最後一章|末章|序章|楔子|尾声|尾聲|终章|終章|后记|後記)/giu;

const ZH_QUESTION_FILLERS = /(?:到目前为止|目前为止|到现在为止|截至目前|请问|到底|为什么|怎么回事|怎么会|怎么|是不是|有没有|能不能|可不可以|什么时候|何时|何处|在哪|哪里|哪位|最后|后来|后面|前面|之前|之后|以前|以后|时候|什么|是谁|谁|怎样|如何|关系|结局|大结局|结尾|来历|背景|死了没|死没死|讲了|说了|写了|干了|做了|发生|遇见|遇到|碰到|找到|发现|提到|出现|出场|介绍|说明|描写|关于|里面|当中|之中|结果|真相|原因|经历|去向|下落|主要|大概|内容|剧情|故事|章节|这本书|本书|现在|已经|为止|目前|从|对|向|给|让|叫|去|到|来|里|中|上|下|都|吗|呢|啊|呀|吧|了|的|地|得|着|过|是|和|与|跟|及|并|或|也|就|才|又|再|还|很|太|最|在|被|把|这|那|个|位|些|名|人|事|话)/gu;

const OVERVIEW_QUESTION_RE = /(?:到目前|目前为止|到现在|截至目前|截至现在|讲了什么|说了什么|写了什么|发生.*什么|主要内容|主要讲|剧情|前情|回顾|总结|概括|梳理|脉络|主线|故事梗概|出现.*(?:角色|人物)|(?:几个|哪些|所有|全部).*(?:角色|人物)|主要人物|人物.*(?:关系|列表|整理)|what\s+happened\s+so\s+far|story\s+so\s+far|characters\s+so\s+far|summary|recap|overview)/iu;

export function isBroadOverviewQuestion(question: string): boolean {
  return OVERVIEW_QUESTION_RE.test(question.trim());
}

export function extractBookQaTerms(
  question: string,
  excludeFragments: readonly string[] = [],
): string[] {
  let cleaned = question.replace(CHAPTER_REF_STRIP_RE, " ");
  for (const frag of excludeFragments) {
    const trimmed = frag.trim();
    if (trimmed.length >= 2) cleaned = cleaned.split(trimmed).join(" ");
  }
  const candidates: string[] = [];
  const rawChunks = cleaned
    .split(/[\s,，。.!?！？、;；:："'“”‘’()（）[\]【】《》「」『』]+/u)
    .map((term) => term.trim())
    .filter((term) => term.length >= 2);
  for (const chunk of rawChunks) {
    const stripped = chunk
      .replace(ZH_QUESTION_FILLERS, " ")
      .split(/\s+/u)
      .map((item) => item.trim())
      .filter((item) => item.length >= 2);
    for (const term of stripped) {
      candidates.push(term);
    }
  }
  return [...new Set(candidates)].slice(0, 6);
}

function expandFallbackSubTerms(terms: readonly string[]): string[] {
  const out: string[] = [];
  for (const term of terms) {
    if (!/^[\u3400-\u9fff]{5,}$/u.test(term)) continue;
    for (const piece of [term.slice(0, 4), term.slice(0, 3), term.slice(0, 2), term.slice(-3), term.slice(-2)]) {
      if (piece.length >= 2 && !out.includes(piece) && !terms.includes(piece)) {
        out.push(piece);
      }
    }
  }
  return out.slice(0, 6);
}

function formatChapterHeading(book: Book, spineIndex: number, title: string): string {
  const trimmed = title.trim();
  if (trimmed) return trimmed;
  return `第 ${chapterNumberLabel(book, spineIndex)} 章`;
}

function buildChapterOutline(
  book: Book,
  chapters: readonly ChapterSummary[],
  currentSpineIndex: number,
  allowSpoiler: boolean,
): string | undefined {
  if (chapters.length === 0) return undefined;
  const MAX_OUTLINE = 80;
  let picked: readonly ChapterSummary[];
  if (chapters.length <= MAX_OUTLINE) {
    picked = chapters;
  } else if (!allowSpoiler) {
    picked = chapters.slice(-MAX_OUTLINE);
  } else {
    const indices = new Set<number>();
    for (let i = 0; i < 20; i += 1) indices.add(i);
    const curPos = chapters.findIndex((c) => c.spineIndex >= currentSpineIndex);
    if (curPos >= 0) {
      for (let i = Math.max(0, curPos - 15); i <= Math.min(chapters.length - 1, curPos + 15); i += 1) {
        indices.add(i);
      }
    }
    for (let i = Math.max(0, chapters.length - 20); i < chapters.length; i += 1) indices.add(i);
    for (const pos of selectSampledChapterPositions(chapters.length, 20, true)) indices.add(pos);
    picked = [...indices].sort((a, b) => a - b).map((idx) => chapters[idx]!).filter(Boolean);
  }
  return picked
    .map((ch) => {
      const order = linearChapterOrder(book, ch.spineIndex) || (ch.spineIndex + 1);
      return ch.title.trim() ? `${order}. ${ch.title.trim()}` : `第 ${order} 章`;
    })
    .join("\n");
}

function clip(text: string, max: number): string {
  return text.length > max ? `${text.slice(0, max)}…` : text;
}

function chapterNumberLabel(book: Book, spineIndex: number): number {
  return linearChapterOrder(book, spineIndex) || (spineIndex + 1);
}

/**
 * Pick readable candidate chapters without pinning full-book lookups to the
 * end of the book: anti-spoiler mode focuses on chapters leading up to the
 * reader's current position, while spoiler-allowed mode samples evenly across
 * the whole book.
 */
export function selectSampledChapterPositions(
  total: number,
  targetCount: number,
  allowSpoiler: boolean,
): number[] {
  if (total <= 0 || targetCount <= 0) return [];
  if (total <= targetCount) {
    return Array.from({ length: total }, (_, idx) => idx);
  }
  if (!allowSpoiler) {
    const start = Math.max(0, total - targetCount);
    return Array.from({ length: total - start }, (_, idx) => start + idx);
  }
  if (targetCount === 1) return [0];
  const positions: number[] = [];
  const seen = new Set<number>();
  for (let i = 0; i < targetCount; i += 1) {
    const pos = Math.round((i * (total - 1)) / (targetCount - 1));
    if (!seen.has(pos)) {
      seen.add(pos);
      positions.push(pos);
    }
  }
  return positions;
}

/**
 * Keep only the citations the model actually referenced (`[E1]` / `【E1】`) in
 * its answer; when the model omitted explicit brackets, prefer verified search
 * hits or fallback chapters explicitly named in the answer rather than exposing
 * unreferenced sample pills.
 */
export function selectReferencedCitations(
  answer: string,
  citations: readonly BookQaCitation[],
  searchHitIds: ReadonlySet<string>,
): BookQaCitation[] {
  if (citations.length === 0) return [];
  const byId = new Map(citations.map((item) => [item.id, item]));
  const referenced: BookQaCitation[] = [];
  const seen = new Set<string>();
  for (const group of answer.matchAll(/(?:\[|【)\s*(E\d+(?:\s*[,，、]\s*E\d+)*)\s*(?:\]|】)/g)) {
    for (const part of group[1].matchAll(/E(\d+)/g)) {
      const id = `E${part[1]}`;
      const found = byId.get(id);
      if (found && !seen.has(id)) {
        seen.add(id);
        referenced.push(found);
      }
    }
  }
  if (referenced.length > 0) return referenced;
  if (searchHitIds.size > 0) {
    const searchOnly = citations.filter((item) => searchHitIds.has(item.id));
    if (searchOnly.length > 0) return searchOnly;
  }
  const mentionedByTitle = citations.filter((item) => {
    const title = item.chapterTitle.trim();
    return title.length >= 2 && answer.includes(title);
  });
  return mentionedByTitle;
}

/**
 * Minimal local tool-calling loop: search the book, inspect chapter slices on
 * demand, then stream a grounded answer with `[E1]` style citations. All local
 * tools receive the same hard spoiler cutoff as the Q&A mode switch.
 */
export async function runBookQaAgent(options: BookQaAgentOptions): Promise<BookQaAgentResult> {
  const question = options.question.trim();
  if (!question) throw new Error("invalid-request");
  const scope: BookToolScope = {
    currentSpineIndex: options.currentSpineIndex,
    allowSpoiler: options.allowSpoiler,
  };
  const maxIndex = options.allowSpoiler
    ? Math.max(0, options.book.spine.length - 1)
    : Math.max(0, options.currentSpineIndex);
  const trace: BookQaToolTrace[] = [];
  const record = (entry: BookQaToolTrace): void => {
    trace.push(entry);
    options.onTrace?.(entry);
  };

  const chapters = list_chapters(options.book, maxIndex, scope);
  const chapterRef = findMatchingChaptersForQuestion(
    options.book,
    question,
    chapters,
    options.currentSpineIndex,
    options.allowSpoiler,
  );
  const hasExplicitChapterRequest = chapterRef.matched.length > 0;
  const overview = !hasExplicitChapterRequest && isBroadOverviewQuestion(question);
  const terms = extractBookQaTerms(question, chapterRef.matchedTitleFragments);
  let hits: Awaited<ReturnType<typeof search_book>> = [];

  if (hasExplicitChapterRequest) {
    record({ tool: "list_chapters", detail: `${chapters.length}` });
    if (terms.length > 0 && !options.signal?.aborted) {
      const targetSpines = new Set(chapterRef.matched.map((ch) => ch.spineIndex));
      const scopedHits = await search_book_multi(options.book, terms, maxIndex, 4, scope, targetSpines);
      record({ tool: "search_book", detail: `${clip(terms.join(" / "), 40)} → ${scopedHits.length}` });
      hits = scopedHits;
    }
  } else if (overview) {
    record({ tool: "list_chapters", detail: `${chapters.length}` });
  } else {
    // Avoid searching a long conversational sentence verbatim before trying clean entity terms.
    const queries = question.length <= 12 && !/[？?！!。]/.test(question)
      ? [question, ...terms.filter((term) => term !== question)]
      : (terms.length > 0 ? terms : [question]);
    if (!options.signal?.aborted) {
      const multiHits = await search_book_multi(options.book, queries, maxIndex, 6, scope);
      record({ tool: "search_book", detail: `${clip(queries.join(" / "), 40)} → ${multiHits.length}` });
      hits = multiHits;
    }
    if (hits.length === 0 && !options.signal?.aborted) {
      const subTerms = expandFallbackSubTerms(queries);
      if (subTerms.length > 0) {
        const subHits = await search_book_multi(options.book, subTerms, maxIndex, 5, scope);
        record({ tool: "search_book", detail: `${clip(subTerms.join(" / "), 40)} → ${subHits.length}` });
        hits = subHits;
      }
    }
    if (hits.length === 0) {
      record({ tool: "list_chapters", detail: `${chapters.length}` });
    }
  }

  const citations: BookQaCitation[] = [];
  const citationRanges: Array<{ start: number; end: number; normalized: string }> = [];
  const seen = new Set<string>();
  const searchHitIds = new Set<string>();
  const normalizeForDedup = (value: string): string => value.replace(/\s+/gu, " ").trim();
  const pushCitation = (
    spineIndex: number,
    charOffset: number,
    chapterTitle: string,
    snippet: string,
    text: string,
    fromSearch = false,
    meta?: {
      readonly searchResult?: SearchResult;
      readonly searchQuery?: string;
      readonly sliceStart?: number;
      readonly sliceEnd?: number;
    },
    maxTextChars = 2200,
  ) => {
    const cleanText = text.length > maxTextChars
      ? sliceCompleteLines(text, 0, maxTextChars).text
      : text;
    const normalized = normalizeForDedup(cleanText);
    if (!normalized) return;
    const sliceStart = meta?.sliceStart ?? charOffset;
    const sliceEnd = meta?.sliceEnd ?? (sliceStart + cleanText.length);
    const key = `${spineIndex}:${charOffset}`;
    if (seen.has(key)) return;

    // #68 去重：同一章（或任意片段）文本完全一致或已被更宽片段完整覆盖时不再重复发送；
    // 若新片段严格覆盖旧片段，原地扩展旧片段文本并保留原跳转元数据。
    for (let i = 0; i < citations.length; i += 1) {
      const existing = citations[i]!;
      const existingRange = citationRanges[i]!;
      if (existingRange.normalized === normalized) {
        if (fromSearch) searchHitIds.add(existing.id);
        return;
      }
      if (existing.spineIndex === spineIndex) {
        if (
          (existingRange.start <= sliceStart && existingRange.end >= sliceEnd) ||
          existingRange.normalized.includes(normalized)
        ) {
          if (fromSearch) searchHitIds.add(existing.id);
          return;
        }
        if (
          (sliceStart <= existingRange.start && sliceEnd >= existingRange.end) ||
          normalized.includes(existingRange.normalized)
        ) {
          citations[i] = { ...existing, text: cleanText };
          citationRanges[i] = { start: sliceStart, end: sliceEnd, normalized };
          if (fromSearch) searchHitIds.add(existing.id);
          return;
        }
      }
    }

    seen.add(key);
    const id = `E${citations.length + 1}`;
    if (fromSearch) searchHitIds.add(id);
    citations.push({
      id,
      spineIndex,
      chapterTitle,
      snippet,
      charOffset,
      text: cleanText,
      textOffset: meta?.searchResult?.textOffset,
      searchQuery: meta?.searchQuery,
      searchResult: meta?.searchResult,
    });
    citationRanges.push({ start: sliceStart, end: sliceEnd, normalized });
  };

  for (const hit of hits.slice(0, 5)) {
    if (options.signal?.aborted) break;
    const slice = await read_chapter_slice(
      options.book,
      hit.spineIndex,
      hit.charOffset,
      2200,
      scope,
      { centerAround: true },
    );
    record({
      tool: "read_chapter_slice",
      detail: `${formatChapterHeading(options.book, hit.spineIndex, hit.chapterTitle)} @${hit.charOffset}`,
    });
    pushCitation(
      hit.spineIndex,
      hit.charOffset,
      hit.chapterTitle,
      hit.snippet,
      slice.text || hit.snippet,
      true,
      {
        searchResult: hit.searchResult,
        searchQuery: hit.searchQuery,
        sliceStart: slice.charOffset,
        sliceEnd: slice.charOffset + slice.text.length,
      },
      2200,
    );
  }

  // Always extract generous text for chapters explicitly named in the user's question.
  if (hasExplicitChapterRequest) {
    const perChapterBudget = chapterRef.matched.length === 1 ? 4800 : 2800;
    const hitSpines = new Set(hits.map((h) => h.spineIndex));
    for (const ch of chapterRef.matched) {
      if (options.signal?.aborted) break;
      const head = await read_chapter_slice(options.book, ch.spineIndex, 0, perChapterBudget, scope).catch(() => null);
      if (!head || !head.text.trim()) continue;
      if (chapterRef.wantsEnding && head.charCount > perChapterBudget) {
        const tail = await read_chapter_slice(
          options.book,
          ch.spineIndex,
          0,
          perChapterBudget,
          scope,
          { align: "end" },
        ).catch(() => null);
        if (tail && tail.text.trim()) {
          const tailTarget = await buildSliceSearchResult(options.book, ch.spineIndex, tail.charOffset);
          record({
            tool: "read_chapter_slice",
            detail: `${formatChapterHeading(options.book, ch.spineIndex, tail.chapterTitle)} @${tail.charOffset}`,
          });
          pushCitation(
            ch.spineIndex,
            tail.charOffset,
            tail.chapterTitle,
            tailTarget?.snippet || clip(tail.text, 240),
            tail.text,
            true,
            {
              searchResult: tailTarget ?? undefined,
              sliceStart: tail.charOffset,
              sliceEnd: tail.charOffset + tail.text.length,
            },
            perChapterBudget,
          );
          continue;
        }
      }
      const hitOffsetsInChapter = hits
        .filter((h) => h.spineIndex === ch.spineIndex)
        .map((h) => h.charOffset);
      const longSingleChapter = chapterRef.matched.length === 1 && head.charCount > perChapterBudget;
      if (!hitSpines.has(ch.spineIndex) || head.charCount <= perChapterBudget) {
        const headBudget = longSingleChapter ? 3000 : perChapterBudget;
        const headSlice = headBudget < perChapterBudget
          ? await read_chapter_slice(options.book, ch.spineIndex, 0, headBudget, scope).catch(() => head)
          : head;
        const headText = headSlice.text;
        const headTarget = await buildSliceSearchResult(options.book, ch.spineIndex, 0);
        record({
          tool: "read_chapter_slice",
          detail: `${formatChapterHeading(options.book, ch.spineIndex, headSlice.chapterTitle)} @0`,
        });
        pushCitation(
          ch.spineIndex,
          0,
          headSlice.chapterTitle,
          headTarget?.snippet || clip(headText, 240),
          headText,
          true,
          {
            searchResult: headTarget ?? undefined,
            sliceStart: headSlice.charOffset,
            sliceEnd: headSlice.charOffset + headSlice.text.length,
          },
          headBudget,
        );
      }
      // For a long explicitly requested chapter, also sample uncovered middle/tail sections
      // even when keyword search landed on one narrow hit near the beginning.
      if (longSingleChapter && !options.signal?.aborted) {
        const midOffset = Math.max(3000, Math.floor((head.charCount - 2000) / 2));
        const tailOffset = Math.max(midOffset + 2000, head.charCount - 2200);
        const probes: ReadonlyArray<readonly [number, number, "start" | "end"]> = hitSpines.has(ch.spineIndex)
          ? [[0, 2200, "start"], [midOffset, 2000, "start"], [tailOffset, 2200, "end"]]
          : [[midOffset, 2000, "start"], [tailOffset, 2200, "end"]];
        for (const [offset, size, align] of probes) {
          if (options.signal?.aborted || offset >= head.charCount) break;
          if (hitOffsetsInChapter.some((pos) => Math.abs(pos - offset) < 1200)) continue;
          const part = await read_chapter_slice(
            options.book,
            ch.spineIndex,
            offset,
            size,
            scope,
            { align },
          ).catch(() => null);
          if (!part || !part.text.trim()) continue;
          const partTarget = await buildSliceSearchResult(options.book, ch.spineIndex, part.charOffset);
          record({
            tool: "read_chapter_slice",
            detail: `${formatChapterHeading(options.book, ch.spineIndex, part.chapterTitle)} @${part.charOffset}`,
          });
          pushCitation(
            ch.spineIndex,
            part.charOffset,
            part.chapterTitle,
            partTarget?.snippet || clip(part.text, 240),
            part.text,
            true,
            {
              searchResult: partTarget ?? undefined,
              sliceStart: part.charOffset,
              sliceEnd: part.charOffset + part.text.length,
            },
            size,
          );
        }
      }
    }
  }

  // Pull cached chapter recaps (if any) for overview queries.
  const cachedNotes: string[] = [];
  if (overview && options.bookHash) {
    for (const ch of chapters) {
      const entry = getChapterRecap(options.bookHash, ch.spineIndex);
      if (entry?.summary.trim()) {
        cachedNotes.push(`${formatChapterHeading(options.book, ch.spineIndex, entry.title)}：${entry.summary.trim()}`);
      }
    }
  }
  const needsFallbackSamples =
    (overview || (citations.length === 0 && chapterRef.blockedBySpoiler.length === 0)) &&
    chapters.length > 0;
  if (needsFallbackSamples) {
    const targetChapters = overview ? 4 : 3;
    const sampledPositions = selectSampledChapterPositions(chapters.length, targetChapters, options.allowSpoiler);
    const sampledSlices: Array<{ spineIndex: number; title: string; text: string }> = [];
    const tried = new Set<number>();
    const tryChapterAt = async (pos: number): Promise<boolean> => {
      if (pos < 0 || pos >= chapters.length || tried.has(pos)) return false;
      tried.add(pos);
      const ch = chapters[pos];
      if (!ch) return false;
      const slice = await read_chapter_slice(options.book, ch.spineIndex, 0, 2000, scope).catch(() => null);
      if (slice && slice.text.trim().length >= 40) {
        sampledSlices.push({ spineIndex: ch.spineIndex, title: slice.chapterTitle, text: slice.text });
        return true;
      }
      return false;
    };
    for (const pos of sampledPositions) {
      if (options.signal?.aborted || sampledSlices.length >= targetChapters) break;
      const ok = await tryChapterAt(pos);
      if (!ok) {
        for (let delta = 1; delta < chapters.length && sampledSlices.length < targetChapters; delta += 1) {
          if (await tryChapterAt(pos + delta)) break;
          if (await tryChapterAt(pos - delta)) break;
        }
      }
    }
    sampledSlices.sort((a, b) => a.spineIndex - b.spineIndex);
    for (const item of sampledSlices) {
      const target = await buildSliceSearchResult(options.book, item.spineIndex, 0);
      record({
        tool: "read_chapter_slice",
        detail: `${formatChapterHeading(options.book, item.spineIndex, item.title)} @0`,
      });
      pushCitation(
        item.spineIndex,
        0,
        item.title,
        target?.snippet || clip(item.text, 240),
        item.text,
        false,
        { searchResult: target ?? undefined },
        2000,
      );
    }
  }

  // Always keep the reader's current chapter grounded in context for general questions
  // (e.g. "这里发生了什么", "他为什么生气"), without forcing an unreferenced jump pill.
  if (
    !hasExplicitChapterRequest &&
    chapterRef.blockedBySpoiler.length === 0 &&
    chapters.length > 0 &&
    !options.signal?.aborted
  ) {
    const currentChapter = chapters.find((ch) => ch.spineIndex === options.currentSpineIndex)
      ?? [...chapters].reverse().find((ch) => ch.spineIndex <= options.currentSpineIndex);
    if (currentChapter && !citations.some((c) => c.spineIndex === currentChapter.spineIndex)) {
      const currentSlice = await read_chapter_slice(options.book, currentChapter.spineIndex, 0, 2200, scope).catch(() => null);
      if (currentSlice && currentSlice.text.trim().length >= 20) {
        const currentTarget = await buildSliceSearchResult(options.book, currentChapter.spineIndex, 0);
        record({
          tool: "read_chapter_slice",
          detail: `${formatChapterHeading(options.book, currentChapter.spineIndex, currentSlice.chapterTitle)} @0`,
        });
        pushCitation(
          currentChapter.spineIndex,
          0,
          currentSlice.chapterTitle,
          currentTarget?.snippet || clip(currentSlice.text, 240),
          currentSlice.text,
          false,
          { searchResult: currentTarget ?? undefined },
          2200,
        );
      }
    }
  }
  if (searchHitIds.size > 0) {
    options.onCitations?.(citations.filter((item) => searchHitIds.has(item.id)));
  }

  const chapterOutline = buildChapterOutline(options.book, chapters, options.currentSpineIndex, options.allowSpoiler);
  const evidenceBlocks: string[] = [];
  if (chapterRef.blockedBySpoiler.length > 0) {
    const blockedNames = chapterRef.blockedBySpoiler
      .map((ch) => formatChapterHeading(options.book, ch.spineIndex, ch.title))
      .join("、");
    evidenceBlocks.push(`【防剧透边界提示】读者提到的章节（${blockedNames}）位于当前阅读进度之后；当前处于防剧透模式，未读取这些后续章节正文。`);
  }
  if (cachedNotes.length > 0) {
    evidenceBlocks.push(`【本地已缓存的较早章节摘要】\n${cachedNotes.join("\n")}`);
  }
  if (citations.length > 0) {
    evidenceBlocks.push(
      citations.map((citation) =>
        `[${citation.id}] ${formatChapterHeading(options.book, citation.spineIndex, citation.chapterTitle)}\n${citation.text}`,
      ).join("\n\n"),
    );
  }
  const evidence = evidenceBlocks.length > 0
    ? evidenceBlocks.join("\n\n")
    : "(当前允许范围内未检索到匹配片段。)";
  const messages = buildBookQaMessages({
    ctx: bookPromptContextFrom(options.book, options.currentSpineIndex, options.locale ?? "zh-CN"),
    allowSpoiler: options.allowSpoiler,
    question,
    evidence,
    chapterOutline,
    history: options.history,
  });
  const streamed = await runByokChatStream({
    messages,
    config: options.config,
    signal: options.signal,
    onDelta: (delta) => options.onDelta?.(delta),
    onReasoning: (delta) => options.onReasoning?.(delta),
  });
  const finalCitations = selectReferencedCitations(streamed.text, citations, searchHitIds);
  options.onCitations?.(finalCitations);
  return {
    answer: streamed.text,
    reasoning: streamed.reasoning,
    citations: finalCitations,
    trace,
    cancelled: streamed.cancelled,
  };
}
