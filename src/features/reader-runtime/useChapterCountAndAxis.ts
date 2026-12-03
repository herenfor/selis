import { useCallback, useEffect, useMemo, type Dispatch, type MutableRefObject, type SetStateAction } from "react";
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
  applyChapterCountError,
  summarizeLinearCounts,
  type ChapterCountCollection,
} from "../../ui/chapterCounts";
import { createChapterCountJob } from "../../ui/chapterCountJob";
import { writeChapterCountCache } from "../../ui/chapterCountCache";
import type { ActiveBookSession } from "../../ui/useBookSession";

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
  const applyCount = useCallback(
    (generation: number, index: number, value: number, source: "estimated" | "measured"): boolean => {
      const result = applyChapterCount(
        chapterCountsRef.current,
        generation,
        index,
        value,
        source,
      );
      if (!result.accepted) return false;
      chapterCountsRef.current = result.collection;
      setChapterCountsState(result.collection);
      return true;
    },
    [chapterCountsRef, setChapterCountsState],
  );

  const applyCountBatch = useCallback(
    (generation: number, values: readonly (readonly [number, number])[]): void => {
      const active = activeSessionRef.current;
      if (!active || active.generation !== generation) return;
      let next = chapterCountsRef.current;
      let changed = false;
      for (const [index, value] of values) {
        // A visible chapter's measured weight wins in memory, but its
        // structural estimate is still needed for the next open's cache.
        active.structuralCounts = applyChapterCount(
          active.structuralCounts, generation, index, value, "estimated",
        ).collection;
        const result = applyChapterCount(next, generation, index, value, "estimated");
        if (!result.accepted) continue;
        next = result.collection;
        changed = true;
      }
      if (summarizeLinearCounts(active.structuralCounts, 0).complete) {
        writeChapterCountCache(active.countCacheKey, next, active.structuralCounts);
      }
      if (!changed) return;
      chapterCountsRef.current = next;
      setChapterCountsState(next);
    },
    [activeSessionRef, chapterCountsRef, setChapterCountsState],
  );

  const applyCountError = useCallback((generation: number, index: number): void => {
    const result = applyChapterCountError(chapterCountsRef.current, generation, index);
    if (!result.accepted) return;
    chapterCountsRef.current = result.collection;
    setChapterCountsState(result.collection);
  }, [chapterCountsRef, setChapterCountsState]);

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
    const job = createChapterCountJob({
      book,
      server,
      generation: active.generation,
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
        applyCountBatch(active.generation, values);
      },
      onCount: (index, value) => {
        applyCountBatch(active.generation, [[index, value]]);
      },
      onError: (index) => applyCountError(active.generation, index),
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
    };
  }, [
    view,
    book,
    server,
    bookKey,
    restoreSettled,
    applyCountBatch,
    applyCountError,
    readerBusy,
    activeSessionRef,
    chapterCountJobRef,
    chapterCountsRef,
    setRuntimeIssues,
  ]);

  // 统一固定内容轴：在本次书籍会话第一次得到完整有效 linear 章节权重时冻结一份轴
  useEffect(() => {
    if (view !== "reader" || !book || contentAxisRef.current) return;
    const linearSpine = book.spine
      .map((item, idx) => ({ item, idx, path: spineItemPath(book, idx) }))
      .filter((entry): entry is { item: typeof book.spine[0]; idx: number; path: string } =>
        entry.item.linear !== false && Boolean(entry.path),
      );
    if (linearSpine.length === 0) return;
    const counts = chapterCountsState.counts;
    const allAvailable = linearSpine.every(({ idx }) => {
      const c = counts[idx];
      return c && c.value !== null && Number.isFinite(c.value);
    });
    if (!allAvailable) return;

    const inputs: AxisInput[] = linearSpine.map(({ idx, path }) => ({
      key: `${idx}:${path}`,
      spineIndex: idx,
      weight: counts[idx]?.value ?? 0,
    }));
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
    const linearSpine = book.spine
      .map((item, idx) => ({ item, idx }))
      .filter(({ item }) => item.linear !== false);
    const count = linearSpine.length;
    if (count <= 1) return [];
    return linearSpine.map(({ idx }, i) => ({
      spineIndex: idx,
      title: chapterLabelForIndex(book, idx),
      positionPct: Math.round((i / (count - 1)) * 100),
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
