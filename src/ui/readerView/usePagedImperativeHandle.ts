import { useImperativeHandle, type ForwardedRef, type MutableRefObject, type RefObject } from "react";
import type { Book } from "../../core/types";
import type { ChapterPaginator } from "../../render/paginator";
import type { ReaderSettings } from "../../render/settings";
import type { VisibleScreenTarget } from "../../features/reader-runtime/visibleSpreadToc";
import { iframeRectToHost, mapSelectionPayloadToHost } from "../chapterPaginatorConfig";
import type { PaginatorSlot } from "../chapterFillCoordinator";
import type { JoinedSpreads } from "../joinedSpreads";
import type { ChapterTurn } from "../chapterTurn";
import type { ValueAnimation } from "../pagedSlide";
import type { WheelTurnRateLimiter } from "../turnIntent";
import type { WheelHitSurface } from "../handoffTrace";
import type { RibbonBookmark } from "../bookmarkRibbons";
import { uiText } from "../localization/UiLanguageProvider";
import type { MotionDragState, ReaderHandle, SeamSessionEntry, SlideDragState } from "./types";

export interface UsePagedImperativeHandleOptions {
  readonly ref: ForwardedRef<ReaderHandle>;
  readonly book: Book;
  readonly wheelTurnLimiter: WheelTurnRateLimiter;
  readonly readerContainerRef: RefObject<HTMLDivElement>;
  readonly paginatorRef: MutableRefObject<ChapterPaginator | null>;
  readonly activeSlotRef: MutableRefObject<PaginatorSlot | null>;
  readonly spareSlotsRef: MutableRefObject<PaginatorSlot[]>;
  readonly activeIframeRef: MutableRefObject<HTMLIFrameElement | null>;
  readonly slideAnimRef: MutableRefObject<ValueAnimation | null>;
  readonly slideDragRef: MutableRefObject<SlideDragState | null>;
  readonly motionDragRef: MutableRefObject<MotionDragState | null>;
  readonly turnAnimTimerRef: MutableRefObject<ReturnType<typeof setTimeout> | null>;
  readonly applyThemeInPlaceRef: MutableRefObject<(theme: ReaderSettings["theme"]) => void>;
  readonly updateSwipePreviewRef: MutableRefObject<(dx: number | null, velocityPxPerMs?: number) => void>;
  readonly commitSwipePreviewRef: MutableRefObject<(dx: number, velocityPxPerMs?: number) => void>;
  readonly turnPageRef: MutableRefObject<(dir: 1 | -1, source?: "wheel" | "key" | "ui", surface?: WheelHitSurface) => void>;
  readonly joins: JoinedSpreads;
  readonly chapterTurn: ChapterTurn;
  readonly isJoinHalf: (slot: PaginatorSlot) => boolean;
  readonly uiSlot: () => PaginatorSlot | null;
  readonly routeWheelTurn: (direction: 1 | -1, surface?: WheelHitSurface) => void;
  readonly triggerTurnAnimation: (dir: 1 | -1) => void;
  readonly pauseBackgroundWarmupForInput: () => void;
  readonly reportInternalNavigationSettled: () => void;
  readonly readScreenBookmarks: (bookmarks: readonly RibbonBookmark[]) => {
    page: number;
    top: number;
    columns: 1 | 2;
    pages: Array<{ lane: 0 | 1; side: "left" | "right"; outerX: number; spineIndex: number; ids: string[] }>;
  } | null;
  readonly liveSeam: () => SeamSessionEntry | null;
  readonly cancelSeam: () => void;
  readonly seamReady: (edge: "start" | "end") => boolean;
  readonly trackChain: (direction: 1 | -1) => Array<{ spineIndex: number; single: boolean; element: HTMLElement }> | null;
  readonly revealTrack: (spineIndices: number[] | null) => void;
  readonly promotePreparedChapter: (
    path: string,
    targetIndex: number,
    atEnd: boolean,
    options?: { fromTrack?: boolean; explicit?: boolean },
  ) => boolean;
}

export function usePagedImperativeHandle(opts: UsePagedImperativeHandleOptions): void {
  const { ref, book } = opts;

  useImperativeHandle(
    ref,
    () => ({
      applyTheme(theme) {
        opts.applyThemeInPlaceRef.current(theme);
      },
      previewSwipe(dx, velocityPxPerMs) {
        opts.updateSwipePreviewRef.current(dx, velocityPxPerMs);
      },
      commitSwipePreview(dx, velocityPxPerMs) {
        opts.commitSwipePreviewRef.current(dx, velocityPxPerMs);
      },
      nextPage() {
        opts.turnPageRef.current(1);
      },
      prevPage() {
        opts.turnPageRef.current(-1);
      },
      wheelTurn: opts.routeWheelTurn,
      setPage(i: number) {
        opts.pauseBackgroundWarmupForInput();
        opts.cancelSeam();
        opts.slideAnimRef.current?.finish();
        const p = opts.paginatorRef.current;
        if (p && i !== p.currentPage) {
          opts.triggerTurnAnimation(i > p.currentPage ? 1 : -1);
        }
        opts.paginatorRef.current?.setPage(i);
      },
      scrollToRatio(ratio: number) {
        opts.pauseBackgroundWarmupForInput();
        const p = opts.paginatorRef.current;
        if (!p || p.pageCount <= 1) return;
        const targetPage = Math.min(p.pageCount - 1, Math.max(0, Math.round(ratio * (p.pageCount - 1))));
        this.setPage(targetPage);
      },
      seekContentFraction(target, _token) {
        opts.pauseBackgroundWarmupForInput();
        const p = opts.paginatorRef.current;
        if (!p) return false;
        const lastPage = Math.max(0, p.pageCount - 1);
        const targetPage = Math.min(lastPage, Math.max(0, Math.round(target.fraction * lastPage)));
        this.setPage(targetPage);
        return p.currentPage === targetPage;
      },
      diagnose() {
        return opts.paginatorRef.current?.diagnose() ?? uiText("log.diagnostics.unavailable");
      },
      getReadingAnchor() {
        return opts.paginatorRef.current?.getReadingAnchor() ?? null;
      },
      fragmentTextOffsets(path, fragments) {
        return opts.paginatorRef.current?.fragmentTextOffsets(path, fragments) ?? null;
      },
      fragmentOnCurrentPage(path, fragment) {
        return opts.paginatorRef.current?.fragmentOnCurrentPage(path, fragment) ?? false;
      },
      getVisibleTargets() {
        const active = opts.activeSlotRef.current;
        const p = opts.paginatorRef.current;
        if (!active || !p || active.spineIndex === null || !active.path || !active.ready || active.state.status !== "ready") {
          return null;
        }
        const { path, spineIndex, state } = active;
        const primary: VisibleScreenTarget = {
          spineIndex,
          path,
          page: state.mode === "scroll" ? null : p.currentPage,
          effectiveColumns: state.effectiveColumns,
          containsFragment: (f) => p.fragmentOnCurrentPage(path, f),
          fragmentLane: (f) => p.fragmentLaneOnCurrentPage(path, f),
          fragmentTextOffsets: (fs) => p.fragmentTextOffsets(path, fs),
          get readingTextOffset() {
            return p.getReadingAnchor()?.textOffset ?? null;
          },
        };
        const join = opts.joins.attachments.find(({ slot }) => opts.isJoinHalf(slot));
        if (!join) return [primary];
        const other = join.slot.paginator!;
        const otherPath = join.slot.path!;
        const companion: VisibleScreenTarget = {
          spineIndex: join.slot.spineIndex!,
          path: otherPath,
          page: join.neighborPage,
          containsFragment: (f) => other.fragmentOnCurrentPage(otherPath, f),
          fragmentTextOffsets: (fs) => other.fragmentTextOffsets(otherPath, fs),
          get readingTextOffset() {
            return other.getReadingAnchor()?.textOffset ?? null;
          },
        };
        return join.side === -1 ? [companion, primary] : [primary, companion];
      },
      resolveBookmarkPage(bookmark) {
        return opts.paginatorRef.current?.resolveBookmarkPage?.(bookmark) ?? bookmark.page ?? null;
      },
      screenBookmarks(bookmarks) {
        const screen = opts.readScreenBookmarks(bookmarks);
        return screen
          ? {
              kind: "paged",
              columns: screen.columns,
              pages: screen.pages.map(({ lane, side, spineIndex, ids }) => ({ lane, side, spineIndex, ids })),
            }
          : null;
      },
      pageMotionIdle() {
        return (
          (opts.paginatorRef.current?.pageMotionIdle ?? true) &&
          opts.liveSeam() === null &&
          !opts.joins.moving &&
          !opts.joins.waiting &&
          !opts.slideAnimRef.current?.active &&
          opts.slideDragRef.current === null &&
          opts.motionDragRef.current === null &&
          !opts.chapterTurn.busy &&
          !opts.turnAnimTimerRef.current
        );
      },
      seamReady: opts.seamReady,
      trackChain: opts.trackChain,
      revealTrack: opts.revealTrack,
      landTrack(spineIndex) {
        const active = opts.activeSlotRef.current;
        if (active?.spineIndex === spineIndex) return true;
        const slot = opts.spareSlotsRef.current.find((candidate) => candidate.spineIndex === spineIndex);
        if (!slot?.path) return false;
        const promoted = opts.promotePreparedChapter(slot.path, spineIndex, false, { fromTrack: true });
        if (promoted) slot.iframe.style.setProperty("visibility", "visible", "important");
        return promoted;
      },
      takeCurlSheet(source, options) {
        return opts.paginatorRef.current?.takeChapterSeamSheet?.(source, options) ?? null;
      },
      getCurlSource() {
        return opts.paginatorRef.current?.getCurlSource?.() ?? null;
      },
      spreadLeafLayout() {
        const p = opts.paginatorRef.current;
        if (!p || p.isMeasuredForViewport?.() === false) return "pending";
        const geometry = p.spreadLayoutSnapshot?.geometry;
        return geometry && geometry.columns === 2 ? { columnStep: geometry.columnStep } : null;
      },
      captureBookmarkAnchor(lane) {
        const join = opts.joins.attachments.find((item) => (item.side === 1 ? 1 : 0) === lane && opts.isJoinHalf(item.slot));
        if (join) {
          const other = join.slot.paginator;
          const captured = other?.captureLaneAnchor?.(lane);
          return other && captured && join.slot.spineIndex !== null
            ? { spineIndex: join.slot.spineIndex, page: other.currentPage, ...captured }
            : null;
        }
        const p = opts.paginatorRef.current;
        const slot = opts.activeSlotRef.current;
        if (!p || !slot || slot.spineIndex === null || slot.state.status !== "ready") return null;
        const captured = p.captureLaneAnchor?.(lane);
        return captured ? { spineIndex: slot.spineIndex, page: p.currentPage, ...captured } : null;
      },
      getAnchorText() {
        return opts.paginatorRef.current?.getAnchorText() ?? null;
      },
      readPositionSnapshot(options) {
        return opts.paginatorRef.current?.readPositionSnapshot(options) ?? null;
      },
      jumpToAnchor(anchor) {
        opts.pauseBackgroundWarmupForInput();
        opts.cancelSeam();
        const paginator = opts.paginatorRef.current;
        if (!paginator) return;
        opts.wheelTurnLimiter.reset();
        paginator.jumpToAnchor(anchor);
      },
      navigateWithinCurrentChapter(options) {
        opts.pauseBackgroundWarmupForInput();
        opts.cancelSeam();
        const paginator = opts.paginatorRef.current;
        if (!paginator) return false;
        const navigated = paginator.navigateWithinCurrentChapter(options);
        if (navigated) opts.reportInternalNavigationSettled();
        return navigated;
      },
      navigateToSearchTarget(request) {
        opts.pauseBackgroundWarmupForInput();
        opts.cancelSeam();
        const chapterPath = request.chapterPath;
        const activePath = opts.activeSlotRef.current?.path;
        if (chapterPath && activePath && chapterPath !== activePath) return "unresolved";
        const status = opts.paginatorRef.current?.navigateToSearchTarget(request) ?? "unresolved";
        if (status === "located" || status === "located-reference" || status === "unsupported-highlight") {
          opts.wheelTurnLimiter.reset();
        }
        return status;
      },
      clearSearchHighlight() {
        opts.paginatorRef.current?.clearSearchHighlight();
      },
      readTtsChapterText(options) {
        const slot = opts.activeSlotRef.current;
        const raw = opts.paginatorRef.current?.readTtsChapterText(options);
        if (!raw || !slot || slot.spineIndex === null) return null;
        return { ...raw, spineIndex: slot.spineIndex };
      },
      setTtsHighlight(chapterPath, startOffset, endOffset, options) {
        const activePath = opts.activeSlotRef.current?.path;
        if (activePath && chapterPath !== activePath) return false;
        return opts.paginatorRef.current?.setTtsHighlight(startOffset, endOffset, options) ?? false;
      },
      clearTtsHighlight() {
        opts.paginatorRef.current?.clearTtsHighlight();
        for (const join of opts.joins.attachments) join.slot.paginator?.clearTtsHighlight();
      },
      getFootnoteMarkerRect() {
        const owner = opts.uiSlot();
        const p = owner?.paginator ?? opts.paginatorRef.current;
        const iframe = owner?.iframe ?? opts.activeIframeRef.current;
        const main = opts.readerContainerRef.current;
        const r = p?.getFootnoteMarkerRect();
        return iframe && main && r ? iframeRectToHost(r, iframe, main) : null;
      },
      dismissFootnote() {
        (opts.uiSlot()?.paginator ?? opts.paginatorRef.current)?.dismissFootnote();
      },
      pinFootnote() {
        (opts.uiSlot()?.paginator ?? opts.paginatorRef.current)?.pinFootnote();
      },
      setFootnoteOverlayHover(over: boolean) {
        (opts.uiSlot()?.paginator ?? opts.paginatorRef.current)?.setFootnoteOverlayHover(over);
      },
      clearTextSelection() {
        opts.paginatorRef.current?.clearTextSelection();
        for (const join of opts.joins.attachments) join.slot.paginator?.clearTextSelection();
      },
      extendSelectionPage(direction) {
        opts.pauseBackgroundWarmupForInput();
        opts.cancelSeam();
        const owner = opts.uiSlot();
        const target = owner?.paginator ?? opts.paginatorRef.current;
        return target?.extendSelectionPage?.(direction) ?? "no-selection";
      },
      moveCrossPageSelectionHandle(hostX, hostY, commit = false) {
        const owner = opts.uiSlot() ?? opts.activeSlotRef.current;
        const paginator = owner?.paginator ?? opts.paginatorRef.current;
        const iframe = owner?.iframe ?? opts.activeIframeRef.current;
        if (!paginator || !iframe) return null;
        const frame = iframe.getBoundingClientRect();
        const updated = paginator.moveCrossPageSelectionHandle(hostX - frame.left, hostY - frame.top, commit);
        return updated ? mapSelectionPayloadToHost(updated, iframe) : null;
      },
      scrollToStart() {
        opts.cancelSeam();
        opts.paginatorRef.current?.scrollToStart();
      },
      scrollToEnd() {
        opts.cancelSeam();
        opts.paginatorRef.current?.scrollToEnd();
      },
      atScrollBoundary(direction) {
        return opts.paginatorRef.current?.atScrollBoundary(direction) ?? true;
      },
      scrollByViewport(direction) {
        return opts.paginatorRef.current?.scrollByViewport(direction) ?? false;
      },
      scrollByDelta(deltaY) {
        opts.paginatorRef.current?.scrollByDelta(deltaY);
      },
    }),
    // eslint-disable-next-line react-hooks/exhaustive-deps -- Keep the public handle stable within a book; methods access the live paginator through refs.
    [book],
  );
}
