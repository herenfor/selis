import { useEffect, useLayoutEffect, useRef, useState, type MutableRefObject, type RefObject } from "react";
import type { ChapterPaginator } from "../../render/paginator";
import type { SpreadLeafSlot } from "../../render/pagedSpread";
import type { PaginatorSlot } from "../chapterFillCoordinator";
import type { JoinedSpreads } from "../joinedSpreads";
import { pageRibbonLeft, type RibbonBookmark, type RibbonMark } from "../bookmarkRibbons";
import type { SeamSessionEntry } from "./types";

export interface UsePagedBookmarkRibbonsOptions {
  readonly bookmarks: readonly RibbonBookmark[] | undefined;
  readonly leafSlot: SpreadLeafSlot | undefined;
  readonly readerContainerRef: RefObject<HTMLDivElement>;
  readonly paginatorRef: MutableRefObject<ChapterPaginator | null>;
  readonly activeSlotRef: MutableRefObject<PaginatorSlot | null>;
  readonly joinsRef: MutableRefObject<JoinedSpreads | null>;
  readonly liveSeam: () => SeamSessionEntry | null;
}

export function usePagedBookmarkRibbons({
  bookmarks,
  leafSlot,
  readerContainerRef,
  paginatorRef,
  activeSlotRef,
  joinsRef,
  liveSeam,
}: UsePagedBookmarkRibbonsOptions) {
  const [ribbonMarks, setRibbonMarks] = useState<RibbonMark[]>([]);
  const ribbonLayerRef = useRef<HTMLDivElement>(null);
  const ribbonMotionRef = useRef(false);
  const ribbonSettleTimerRef = useRef<ReturnType<typeof setTimeout> | null>(null);
  const bookmarksRef = useRef(bookmarks);
  bookmarksRef.current = bookmarks;
  const leafSlotRef = useRef(leafSlot);
  leafSlotRef.current = leafSlot;

  const setRibbonMotionDom = (active: boolean): void => {
    ribbonMotionRef.current = active;
    const layer = ribbonLayerRef.current;
    if (!layer) return;
    if (active) layer.setAttribute("data-motion", "true");
    else layer.removeAttribute("data-motion");
  };

  useLayoutEffect(() => {
    // The host shift is committed after both leaves have measured, and can
    // change without any further pagination callback from this iframe.
    paginatorRef.current?.setLeafSlot?.(leafSlotRef.current);
  }, [leafSlot?.side, leafSlot?.shift, paginatorRef]);

  const readScreenBookmarks = (sourceBookmarks: readonly RibbonBookmark[]) => {
    const p = paginatorRef.current;
    const slot = activeSlotRef.current;
    const joins = joinsRef.current;
    if (!p || !slot || slot.state.status !== "ready" || slot.spineIndex === null) return null;
    const placed = p.bookmarkPageFrames?.(leafSlotRef.current);
    if (!placed) return null;
    const page = p.currentPage;
    const spineIndex = slot.spineIndex;
    const own = sourceBookmarks.filter((bookmark) => bookmark.spineIndex === spineIndex);
    const pages = placed.frames.map((frame) => ({
      lane: frame.lane,
      side: frame.side,
      outerX: frame.outerX + slot.iframe.offsetLeft,
      spineIndex,
      ids: own.filter((bookmark) => {
        const placement = p.resolveBookmarkPlacement?.(bookmark);
        return placement?.page === page && placement.lane === frame.lane;
      }).map((bookmark) => bookmark.id),
    }));
    // A13-2：拼接屏上另一半页属于另一章：按它自己的章、屏与书签计算。
    if (joins) {
      for (const join of joins.attachments) {
        const other = join.slot.paginator;
        const otherIndex = join.slot.spineIndex;
        const lane = join.side === 1 ? 1 : 0;
        if (!other || otherIndex === null || !joins.live(join.slot) || pages.some((item) => item.lane === lane)) continue;
        const frame = other.bookmarkPageFrames?.(leafSlotRef.current)?.frames.find((item) => item.lane === lane);
        if (!frame) continue;
        const otherPage = other.currentPage;
        pages.push({
          lane,
          side: frame.side,
          outerX: frame.outerX + join.slot.iframe.offsetLeft,
          spineIndex: otherIndex,
          ids: sourceBookmarks.filter((bookmark) => {
            if (bookmark.spineIndex !== otherIndex) return false;
            const placement = other.resolveBookmarkPlacement?.(bookmark);
            return placement?.page === otherPage && placement.lane === lane;
          }).map((bookmark) => bookmark.id),
        });
      }
    }
    pages.sort((a, b) => a.lane - b.lane);
    return { page, top: placed.top + slot.iframe.offsetTop, columns: placed.columns, pages };
  };

  /** 翻页途中丝带先淡出；没有落到新页（回弹）时稍后按原页恢复。直接写 data-motion，避免首帧触发 React 重渲染。 */
  const markRibbonMotion = (settleMs = 0): void => {
    if (!ribbonMotionRef.current) {
      setRibbonMotionDom(true);
    }
    if (ribbonSettleTimerRef.current) clearTimeout(ribbonSettleTimerRef.current);
    ribbonSettleTimerRef.current = settleMs > 0 ? setTimeout(() => refreshRibbonsRef.current(), settleMs) : null;
  };

  const refreshRibbonsRef = useRef<() => void>(() => {});
  refreshRibbonsRef.current = () => {
    if (ribbonSettleTimerRef.current) clearTimeout(ribbonSettleTimerRef.current);
    ribbonSettleTimerRef.current = null;
    // 运动在途时画出来的是半路位置（会在新页某处闪一下）；保持隐藏，等落定的 ready 再画。
    const host = readerContainerRef.current;
    const joins = joinsRef.current;
    if (paginatorRef.current?.pageMotionIdle === false || liveSeam() || joins?.moving ||
      host?.dataset.turnExit || host?.dataset.turnEnter) {
      markRibbonMotion();
      return;
    }
    if (ribbonMotionRef.current) setRibbonMotionDom(false);
    const activeBookmarks = bookmarksRef.current;
    if (!host || !activeBookmarks?.length) {
      setRibbonMarks((marks) => marks.length === 0 ? marks : []);
      return;
    }
    const screen = readScreenBookmarks(activeBookmarks);
    if (!screen) {
      setRibbonMarks((marks) => marks.length === 0 ? marks : []);
      return;
    }
    const nextMarks: RibbonMark[] = screen.pages.filter((page) => page.ids.length > 0).map((page) => ({
      // 带页号：换页后是新的节点，不沿用上一页丝带的动画状态。
      key: `${page.spineIndex}:${screen.page}:${page.lane}`,
      ids: page.ids,
      x: pageRibbonLeft(page.side, page.outerX),
      y: screen.top,
      kind: "page",
      side: page.side,
    }));
    setRibbonMarks((marks) => {
      if (marks.length === 0 && nextMarks.length === 0) return marks;
      if (
        marks.length === nextMarks.length &&
        marks.every((m, idx) => {
          const n = nextMarks[idx];
          return m.key === n.key && m.x === n.x && m.y === n.y && m.side === n.side &&
            m.ids.length === n.ids.length && m.ids.every((id, j) => id === n.ids[j]);
        })
      ) {
        return marks;
      }
      return nextMarks;
    });
  };

  useEffect(() => {
    refreshRibbonsRef.current();
  }, [bookmarks, leafSlot?.side, leafSlot?.shift]);

  useEffect(() => () => {
    if (ribbonSettleTimerRef.current) clearTimeout(ribbonSettleTimerRef.current);
  }, []);

  return {
    ribbonMarks,
    ribbonLayerRef,
    ribbonMotionRef,
    leafSlotRef,
    readScreenBookmarks,
    refreshRibbonsRef,
    markRibbonMotion,
  };
}
