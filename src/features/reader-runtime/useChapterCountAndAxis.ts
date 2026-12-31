import { useCallback, useEffect, useMemo, useRef, type Dispatch, type MutableRefObject, type SetStateAction } from "react";
import { archiveHref } from "../../core/archiveReferences";
import { linearChapterNumber, spineItemPath, tocLabelsBySpine } from "../../core/book";
import type { Book } from "../../core/types";
import type { ResourceServer } from "../../render/resources";
import { indexToc } from "../../ui/sidebarToc";
import { createContentAxis, type AxisInput, type ContentAxis, type ScrubUiEvent, type ScrubUiState } from "../../ui/readerProgressAxis";
import type { WhisperFooterChapterTick } from "../../ui/WhisperFooter";
import { chapterLabelForIndex } from "../../ui/useBookmarksAndNotes";
import {
  applyChapterCount,
  applyChapterCountBatch,
  applyChapterCountError,
  summarizeLinearCounts,
  type ChapterCountCollection,
} from "../../ui/chapterCounts";
import { createChapterCountJob } from "../../ui/chapterCountJob";
import { writeChapterCountCache } from "../../ui/chapterCountCache";
import type { ActiveBookSession } from "../../ui/useBookSession";

/** Throttle interval for flushing background chapter count progress into React state. */
export const BACKGROUND_COUNT_FLUSH_MS = 1200;

function countIncompleteLinear(collection: ChapterCountCollection): number {
  let incomplete = 0;
  for (let i = 0; i < collection.counts.length; i += 1) {
    if (collection.linear[i] && collection.counts[i].value === null) incomplete += 1;
  }
  return incomplete;
}

function countVisibleProgress(
  collection: ChapterCountCollection,
  book: Book | null,
): { axisIncomplete: number; unknownLinear: number } {
  let axisIncomplete = 0;
  let unknownLinear = 0;
  for (let i = 0; i < collection.counts.length; i += 1) {
    if (!collection.linear[i]) continue;
    const item = collection.counts[i];
    if (item.source === "unknown") unknownLinear += 1;
    if (item.value === null && (!book || Boolean(spineItemPath(book, i)))) {
      axisIncomplete += 1;
    }
  }
  return { axisIncomplete, unknownLinear };
}

export interface UseChapterCountAndAxisOptions {
  readonly view: "shelf" | "reader";
  readonly book: Book | null;
  readonly server: ResourceServer | null;
  readonly bookKey: string;
  readonly spineIndex: number;
  readonly anchor: string | undefined;
  readonly ready: boolean;
  readonly restoreSettled: boolean;
  readonly activeSessionRef: MutableRefObject<ActiveBookSession | null>;
  readonly chapterCountsRef: MutableRefObject<ChapterCountCollection>;
  readonly chapterCountsState: ChapterCountCollection;
  readonly setChapterCountsState: Dispatch<SetStateAction<ChapterCountCollection>>;
  readonly chapterCountJobRef: MutableRefObject<{ cancel(): void } | null>;
  readonly baselineProgressPctRef: MutableRefObject<number>;
  readonly contentAxis: ContentAxis | null;
  readonly setContentAxis: Dispatch<SetStateAction<ContentAxis | null>>;
  readonly contentAxisRef: MutableRefObject<ContentAxis | null>;
  readonly scrubSessionRef: MutableRefObject<number>;
  readonly scrubUiStateRef: MutableRefObject<ScrubUiState>;
  readonly dispatchScrub: (event: ScrubUiEvent) => void;
  readonly readerBusy: () => boolean;
  readonly setRuntimeIssues: Dispatch<SetStateAction<string[]>>;
}

export function useChapterCountAndAxis({
  view,
  book,
  server,
  bookKey,
  spineIndex,
  anchor,
  ready,
  restoreSettled,
  activeSessionRef,
  chapterCountsRef,
  chapterCountsState,
  setChapterCountsState,
  chapterCountJobRef,
  baselineProgressPctRef,
  contentAxis,
  setContentAxis,
  contentAxisRef,
  scrubSessionRef,
  scrubUiStateRef,
  dispatchScrub,
  readerBusy,
  setRuntimeIssues,
}: UseChapterCountAndAxisOptions) {
  const spineIndexRef = useRef(spineIndex);
  spineIndexRef.current = spineIndex;
  const mountedRef = useRef(true);
  const pendingFlushTimerRef = useRef<ReturnType<typeof setTimeout> | null>(null);
  const pendingFlushDirtyRef = useRef(false);
  const lastFlushAtRef = useRef(0);
  const countTrackingRef = useRef<{
    generation: number;
    structuralCollection: ChapterCountCollection | null;
    structuralIncomplete: number;
    visibleCollection: ChapterCountCollection | null;
    visibleAxisIncomplete: number;
    visibleUnknownLinear: number;
  }>({
    generation: -1,
    structuralCollection: null,
    structuralIncomplete: 0,
    visibleCollection: null,
    visibleAxisIncomplete: 0,
    visibleUnknownLinear: 0,
  });

  const clearPendingFlushTimer = useCallback(() => {
    if (pendingFlushTimerRef.current !== null) {
      clearTimeout(pendingFlushTimerRef.current);
      pendingFlushTimerRef.current = null;
    }
  }, []);

  useEffect(() => {
    mountedRef.current = true;
    return () => {
      mountedRef.current = false;
      clearPendingFlushTimer();
      pendingFlushDirtyRef.current = false;
    };
  }, [clearPendingFlushTimer]);

  const flushChapterCountsStateNow = useCallback((expectedGeneration: number) => {
    clearPendingFlushTimer();
    pendingFlushDirtyRef.current = false;
    if (!mountedRef.current) return;
    if (chapterCountsRef.current.generation !== expectedGeneration) return;
    lastFlushAtRef.current = Date.now();
    setChapterCountsState(chapterCountsRef.current);
  }, [chapterCountsRef, clearPendingFlushTimer, setChapterCountsState]);

  const flushPendingCountsOnTeardown = useCallback((jobGeneration: number) => {
    clearPendingFlushTimer();
    const wasDirty = pendingFlushDirtyRef.current;
    pendingFlushDirtyRef.current = false;
    if (
      wasDirty &&
      mountedRef.current &&
      activeSessionRef.current?.generation === jobGeneration &&
      chapterCountsRef.current.generation === jobGeneration
    ) {
      lastFlushAtRef.current = Date.now();
      setChapterCountsState(chapterCountsRef.current);
    }
  }, [activeSessionRef, chapterCountsRef, clearPendingFlushTimer, setChapterCountsState]);

  const scheduleBackgroundCountsFlush = useCallback((generation: number, immediate: boolean) => {
    if (immediate) {
      flushChapterCountsStateNow(generation);
      return;
    }
    pendingFlushDirtyRef.current = true;
    if (pendingFlushTimerRef.current !== null) return;
    const now = Date.now();
    const elapsed = lastFlushAtRef.current > 0 ? now - lastFlushAtRef.current : 0;
    const delay = lastFlushAtRef.current === 0
      ? BACKGROUND_COUNT_FLUSH_MS
      : Math.max(0, BACKGROUND_COUNT_FLUSH_MS - elapsed);
    if (delay === 0) {
      flushChapterCountsStateNow(generation);
      return;
    }
    pendingFlushTimerRef.current = setTimeout(() => {
      pendingFlushTimerRef.current = null;
      if (!pendingFlushDirtyRef.current) return;
      flushChapterCountsStateNow(generation);
    }, delay);
  }, [flushChapterCountsStateNow]);

  const applyCount = useCallback(
    (generation: number, index: number, value: number, source: "estimated" | "measured"): boolean => {
      const previous = chapterCountsRef.current;
      const result = applyChapterCount(previous, generation, index, value, source);
      if (!result.accepted) return false;
      const tracking = countTrackingRef.current;
      if (tracking.generation === generation && tracking.visibleCollection === previous) {
        if (previous.linear[index]) {
          const prevItem = previous.counts[index];
          const activeBook = activeSessionRef.current?.book ?? null;
          if (prevItem.value === null && (!activeBook || Boolean(spineItemPath(activeBook, index)))) {
            tracking.visibleAxisIncomplete = Math.max(0, tracking.visibleAxisIncomplete - 1);
          }
          if (prevItem.source === "unknown") {
            tracking.visibleUnknownLinear = Math.max(0, tracking.visibleUnknownLinear - 1);
          }
        }
        tracking.visibleCollection = result.collection;
      } else {
        tracking.visibleCollection = null;
      }
      chapterCountsRef.current = result.collection;
      clearPendingFlushTimer();
      pendingFlushDirtyRef.current = false;
      lastFlushAtRef.current = Date.now();
      setChapterCountsState(result.collection);
      return true;
    },
    [activeSessionRef, chapterCountsRef, clearPendingFlushTimer, setChapterCountsState],
  );

  const applyCountBatch = useCallback(
    (generation: number, values: readonly (readonly [number, number])[]): void => {
      const active = activeSessionRef.current;
      if (!active || active.generation !== generation || values.length === 0) return;

      const tracking = countTrackingRef.current;
      if (tracking.generation !== generation || tracking.structuralCollection !== active.structuralCounts) {
        tracking.structuralIncomplete = countIncompleteLinear(active.structuralCounts);
      }
      const structuralResult = applyChapterCountBatch(
        active.structuralCounts, generation, values, "estimated",
      );
      if (structuralResult.accepted) {
        active.structuralCounts = structuralResult.collection;
        tracking.structuralIncomplete = Math.max(0, tracking.structuralIncomplete - structuralResult.newlyFilledLinear);
      }
      tracking.structuralCollection = active.structuralCounts;

      const previousVisible = chapterCountsRef.current;
      if (tracking.generation !== generation || tracking.visibleCollection !== previousVisible) {
        const progress = countVisibleProgress(previousVisible, active.book);
        tracking.visibleAxisIncomplete = progress.axisIncomplete;
        tracking.visibleUnknownLinear = progress.unknownLinear;
      }
      const visibleResult = applyChapterCountBatch(previousVisible, generation, values, "estimated");
      if (visibleResult.accepted) {
        const nextCounts = visibleResult.collection.counts;
        const seen = values.length > 1 ? new Set<number>() : null;
        for (const [index] of values) {
          if (index < 0 || index >= previousVisible.counts.length) continue;
          if (!previousVisible.linear[index]) continue;
          if (seen) {
            if (seen.has(index)) continue;
            seen.add(index);
          }
          const prevItem = previousVisible.counts[index];
          if (nextCounts[index] === prevItem) continue;
          if (prevItem.value === null && Boolean(spineItemPath(active.book, index))) {
            tracking.visibleAxisIncomplete = Math.max(0, tracking.visibleAxisIncomplete - 1);
          }
          if (prevItem.source === "unknown") {
            tracking.visibleUnknownLinear = Math.max(0, tracking.visibleUnknownLinear - 1);
          }
        }
        chapterCountsRef.current = visibleResult.collection;
      }
      tracking.visibleCollection = chapterCountsRef.current;
      tracking.generation = generation;

      if (tracking.structuralIncomplete === 0 && structuralResult.accepted) {
        writeChapterCountCache(active.countCacheKey, chapterCountsRef.current, active.structuralCounts);
      }
      if (!visibleResult.accepted) return;

      const currentIdx = spineIndexRef.current;
      const touchedCurrentSpine =
        currentIdx >= 0 &&
        currentIdx < chapterCountsRef.current.counts.length &&
        chapterCountsRef.current.counts[currentIdx] !== previousVisible.counts[currentIdx];
      const settled = tracking.visibleAxisIncomplete === 0 || tracking.visibleUnknownLinear === 0;
      scheduleBackgroundCountsFlush(generation, settled || touchedCurrentSpine);
    },
    [activeSessionRef, chapterCountsRef, scheduleBackgroundCountsFlush],
  );

  const applyCountError = useCallback((generation: number, index: number): void => {
    const previous = chapterCountsRef.current;
    const result = applyChapterCountError(previous, generation, index);
    if (!result.accepted) return;
    const activeBook = activeSessionRef.current?.book ?? null;
    const tracking = countTrackingRef.current;
    if (tracking.generation !== generation || tracking.visibleCollection !== previous) {
      const progress = countVisibleProgress(result.collection, activeBook);
      tracking.visibleAxisIncomplete = progress.axisIncomplete;
      tracking.visibleUnknownLinear = progress.unknownLinear;
      tracking.generation = generation;
    } else if (previous.linear[index]) {
      const prevItem = previous.counts[index];
      if (prevItem.value !== null && (!activeBook || Boolean(spineItemPath(activeBook, index)))) {
        tracking.visibleAxisIncomplete += 1;
      }
      if (prevItem.source === "unknown") {
        tracking.visibleUnknownLinear = Math.max(0, tracking.visibleUnknownLinear - 1);
      }
    }
    tracking.visibleCollection = result.collection;
    chapterCountsRef.current = result.collection;
    const settled = tracking.visibleAxisIncomplete === 0 || tracking.visibleUnknownLinear === 0;
    scheduleBackgroundCountsFlush(generation, settled || index === spineIndexRef.current);
  }, [activeSessionRef, chapterCountsRef, scheduleBackgroundCountsFlush]);

  // 打开书后渐进统计章节字数；同一本书切章不重建该任务。
  useEffect(() => {
    chapterCountJobRef.current?.cancel();
    chapterCountJobRef.current = null;
    const active = activeSessionRef.current;
    // 前台开章与首次恢复优先：恢复结算后再开始后台按需读取统计。
    if (view !== "reader" || !book || !server || !active || !restoreSettled) return;
    const cachedIndices = new Set<number>();
    for (const [index, count] of chapterCountsRef.current.counts.entries()) {
      if (count.source === "estimated") cachedIndices.add(index);
    }
    const jobGeneration = active.generation;
    lastFlushAtRef.current = 0;
    const job = createChapterCountJob({
      book,
      server,
      generation: jobGeneration,
      isCurrent: (generation, candidateBook, candidateServer) => {
        const current = activeSessionRef.current;
        return (
          current?.generation === generation &&
          current.book === candidateBook &&
          current.server === candidateServer &&
          current.bookKey === bookKey
        );
      },
      skipIndices: cachedIndices,
      shouldYield: readerBusy,
      onCounts: (values) => {
        applyCountBatch(jobGeneration, values);
      },
      onCount: (index, value) => {
        applyCountBatch(jobGeneration, [[index, value]]);
      },
      onError: (index) => applyCountError(jobGeneration, index),
      onIssue: (message) => {
        setRuntimeIssues((previous) =>
          previous.includes(message) ? previous : [...previous, message],
        );
      },
    });
    chapterCountJobRef.current = job;
    return () => {
      job.cancel();
      if (chapterCountJobRef.current === job) chapterCountJobRef.current = null;
      flushPendingCountsOnTeardown(jobGeneration);
    };
  }, [
    view,
    book,
    server,
    bookKey,
    restoreSettled,
    applyCountBatch,
    applyCountError,
    flushPendingCountsOnTeardown,
    readerBusy,
    activeSessionRef,
    chapterCountJobRef,
    chapterCountsRef,
    setRuntimeIssues,
  ]);

  // 统一固定内容轴：在本次书籍会话第一次得到完整有效 linear 章节权重时冻结一份轴
  useEffect(() => {
    if (view !== "reader" || !book || contentAxisRef.current) return;
    const counts = chapterCountsState.counts;
    const spine = book.spine;
    let hasAnyLinear = false;
    for (let idx = 0; idx < spine.length; idx += 1) {
      if (spine[idx].linear === false) continue;
      const c = counts[idx];
      if (c && c.value !== null && Number.isFinite(c.value)) {
        hasAnyLinear = true;
        continue;
      }
      if (spineItemPath(book, idx)) return;
    }
    if (!hasAnyLinear) return;

    const inputs: AxisInput[] = [];
    for (let idx = 0; idx < spine.length; idx += 1) {
      if (spine[idx].linear === false) continue;
      const path = spineItemPath(book, idx);
      if (!path) continue;
      inputs.push({
        key: `${idx}:${path}`,
        spineIndex: idx,
        weight: counts[idx]?.value ?? 0,
      });
    }
    if (inputs.length === 0) return;
    const axis = createContentAxis(inputs);
    contentAxisRef.current = axis;
    setContentAxis(axis);
    if (!scrubUiStateRef.current.actual) {
      const baseRatio = Math.max(0, Math.min(1, baselineProgressPctRef.current / 100));
      dispatchScrub({
        type: "sample",
        session: scrubSessionRef.current,
        actual: { ratio: baseRatio, atEnd: false },
      });
    }
  }, [
    view,
    book,
    chapterCountsState,
    dispatchScrub,
    contentAxisRef,
    setContentAxis,
    scrubUiStateRef,
    baselineProgressPctRef,
    scrubSessionRef,
  ]);

  // Chapter numbers shown to the reader count linear items only (no trailing nav).
  const spineLinear = useMemo(() => book?.spine.map((item) => item.linear) ?? [], [book]);
  const linearChapter = linearChapterNumber(spineLinear, spineIndex);
  const currentPath = ready ? spineItemPath(book!, spineIndex) : undefined;
  const tocIndex = useMemo(() => (book ? indexToc(book.toc) : null), [book]);
  /** 每个 spine 项在目录里的名字：插图页、拆开的章节文件沿用上一个目录项；封面等目录之前的为空串。 */
  const tocSpineLabels = useMemo(() => (book ? tocLabelsBySpine(book) : []), [book]);
  const fallbackActiveHref = currentPath ? archiveHref(book?.archiveReferences, currentPath, anchor ?? "") : undefined;
  const chapterBaseLabel = ready ? (tocSpineLabels[spineIndex] ?? "") : "";

  // 阅读进度：以"标准页 = 1000 字"为尺度，按锚点所在字数位置推算
  // （标题页等短章节只占零点几个百分点，长章节按字数占大头）
  const linearIndices = useMemo(
    () => (book ? book.spine.map((item, i) => (item.linear ? i : -1)).filter((i) => i >= 0) : []),
    [book],
  );
  const countSummary = useMemo(
    () => (book
      ? summarizeLinearCounts(chapterCountsState, spineIndex)
      : { total: 0, before: 0, current: null, complete: false, approximate: false }),
    [book, chapterCountsState, spineIndex],
  );

  const chapterTicks: WhisperFooterChapterTick[] = useMemo(() => {
    if (!book) return [];
    if (contentAxis && contentAxis.segments.length > 0) {
      return contentAxis.segments.map((seg) => ({
        spineIndex: seg.spineIndex,
        title: chapterLabelForIndex(book, seg.spineIndex),
        positionPct: Math.round(seg.start * 100),
        startRatio: seg.start,
        endRatio: seg.end,
      }));
    }
    const linearSpineIndices: number[] = [];
    for (let idx = 0; idx < book.spine.length; idx += 1) {
      if (book.spine[idx].linear !== false) linearSpineIndices.push(idx);
    }
    const count = linearSpineIndices.length;
    if (count <= 1) return [];
    return linearSpineIndices.map((idx, i) => ({
      spineIndex: idx,
      title: chapterLabelForIndex(book, idx),
      positionPct: Math.round((i / (count - 1)) * 100),
      startRatio: i / count,
      endRatio: (i + 1) / count,
    }));
  }, [book, contentAxis]);

  return {
    applyCount,
    applyCountBatch,
    applyCountError,
    spineLinear,
    linearChapter,
    tocIndex,
    tocSpineLabels,
    fallbackActiveHref,
    chapterBaseLabel,
    linearIndices,
    countSummary,
    chapterTicks,
  };
}
