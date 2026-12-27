import {
  useCallback,
  useEffect,
  useRef,
  useState,
  type Dispatch,
  type MutableRefObject,
  type SetStateAction,
} from "react";
import { nextLinearIndex, spineIndexForEntryKey, spineItemHref, spineItemPath } from "../../core/book";
import { splitHref } from "../../core/paths";
import type { Book } from "../../core/types";
import type { ChapterState, ReadingAnchor } from "../../render/paginator";
import type { ReaderSettings } from "../../render/settings";
import {
  computeProgressPct,
  resolveProgressPct,
  summarizeLinearCounts,
  type ChapterCountCollection,
} from "../../ui/chapterCounts";
import { writeChapterCountCache } from "../../ui/chapterCountCache";
import { stageCheckpointSample, type CheckpointedSample } from "../../ui/checkpointProgressRepair";
import { uiText } from "../../ui/localization/UiLanguageProvider";
import type { ProgressLease } from "../../ui/portableState/ownedProgressSessions";
import type { ScopedProgressWriter } from "../../ui/progressWriter";
import { currentChapterCharsRead } from "../../ui/readingProgress";
import type { ScrubToken, ScrubUiEvent, ScrubUiState } from "../../ui/readerProgressAxis";
import type { ReaderHandle } from "../../ui/ReaderView";
import { mayCommitRestoredProgress } from "../../ui/restoreCommitGate";
import {
  applyShelfProgressPatch,
  getShelfStore,
  type Bookmark,
  type ShelfEntry,
  type ShelfProgressPatch,
} from "../../ui/shelf";
import { writeShelfPlaceLabel } from "../../ui/shelfPlaceCache";
import type { SidebarNavigationMemory } from "../../ui/sidebarSwipe";
import { writeProgress } from "../../ui/storage";
import type { TocIndex } from "../../ui/sidebarToc";
import { computeCurrentPageBookmarked } from "../../ui/useBookmarksAndNotes";
import type { ReaderSessionHost } from "../../ui/useReaderSession";
import type { LocalProgressCheckpoints } from "./localProgressCheckpoint";
import { resolveVisibleTocState } from "./visibleSpreadToc";
import {
  ReadingProgressStore,
  sameChapterShellState,
  toChapterShellState,
  type ChapterShellState,
  type ProgressFlushReason,
} from "./readingProgressStore";

export type ReadReaderPosition = (withText?: boolean) => {
  chapterPath: string | null;
  state: ChapterState;
  readingAnchor: ReturnType<ReaderHandle["getReadingAnchor"]>;
  anchorText: string | null;
};

export interface ActiveCountSession {
  readonly countCacheKey: string | null;
  readonly structuralCounts: ChapterCountCollection;
}

export interface PersistedReaderAnchor {
  index: number;
  ratio: number;
  anchorTextOffset: number | null;
  anchorTextSnippet: string | null;
  mediaAnchor?: ReadingAnchor["mediaAnchor"];
}

export type PendingChapterSeek = {
  target: { key: string; spineIndex: number; fraction: number };
  token: ScrubToken;
};

/**
 * Tier 1 reading progress + scrub state host for `<App />`.
 * Keeps high-frequency chapter page/scroll/transient & scrubber updates inside
 * `ReadingProgressStore` so `<App />` only re-renders when Tier 2 `ChapterShellState`
 * structurally changes.
 */
export function useReadingProgressState() {
  const [progressStore] = useState(() => new ReadingProgressStore());
  const [chapterShellState, setChapterShellState] = useState<ChapterShellState>(() => ({
    status: "loading",
  }));
  const chapterShellStateRef = useRef<ChapterShellState>(chapterShellState);
  const chapterStateRef = useRef<ChapterState>(progressStore.getChapterState());

  const scrubSessionRef = useRef(0);
  const scrubRequestIdRef = useRef(0);
  /**
   * 分页模式进度条跨章：先换章，目标章显示就绪后再按章内比例定位一次。
   * 一次性；就绪的不是目标章（期间又跳到别处）则丢弃。
   */
  const pendingChapterSeekRef = useRef<PendingChapterSeek | null>(null);
  /** Latest progress-bar jump and the book's sidebar memory it was made in; only its real landing moves the TOC. */
  const tocFollowSeekRef = useRef<{
    token: ScrubToken;
    fromHref?: string;
    memory: SidebarNavigationMemory;
  } | null>(null);
  const tocFollowGenerationRef = useRef(0);
  // The pending target lives in the book's sidebar memory; this only re-renders the drawer.
  const [tocFollowRequest, setTocFollowRequest] = useState(0);
  const activeHrefRef = useRef<string | undefined>(undefined);
  const scrubUiStateRef = useRef<ScrubUiState>(progressStore.getScrubUiState());

  const publishChapterState = useCallback(
    (next: ChapterState): void => {
      chapterStateRef.current = next;
      progressStore.setChapterState(next);
      const nextShell = toChapterShellState(next);
      if (!sameChapterShellState(chapterShellStateRef.current, nextShell)) {
        chapterShellStateRef.current = nextShell;
        setChapterShellState(nextShell);
      }
    },
    [progressStore],
  );

  const dispatchScrub = useCallback(
    (event: ScrubUiEvent): void => {
      // Navigation may report synchronously before React renders a begin/reset.
      const next = progressStore.dispatchScrub(event);
      scrubUiStateRef.current = next;
    },
    [progressStore],
  );

  const acceptsScrubResult = useCallback(
    (token: ScrubToken): boolean => progressStore.acceptsScrubResult(token),
    [progressStore],
  );

  const resetProgressSession = useCallback(
    (
      session: number,
      initial?: {
        readonly progressPct?: number;
        readonly chapterLabel?: string;
        readonly activeHref?: string;
      },
    ): void => {
      progressStore.resetSession(session, initial);
      chapterStateRef.current = progressStore.getChapterState();
      scrubUiStateRef.current = progressStore.getScrubUiState();
      activeHrefRef.current = initial?.activeHref;
      const loadingShell: ChapterShellState = { status: "loading" };
      if (!sameChapterShellState(chapterShellStateRef.current, loadingShell)) {
        chapterShellStateRef.current = loadingShell;
        setChapterShellState(loadingShell);
      }
    },
    [progressStore],
  );

  // React 18 StrictMode double-mounts effects: cancel timer without poisoning the store.
  useEffect(() => () => {
    progressStore.cancelPendingPersist();
  }, [progressStore]);

  return {
    progressStore,
    chapterShellState,
    chapterShellStateRef,
    chapterStateRef,
    publishChapterState,
    resetProgressSession,
    scrubSessionRef,
    scrubRequestIdRef,
    pendingChapterSeekRef,
    tocFollowSeekRef,
    tocFollowGenerationRef,
    tocFollowRequest,
    setTocFollowRequest,
    activeHrefRef,
    scrubUiStateRef,
    dispatchScrub,
    acceptsScrubResult,
  };
}

export type ReadingProgressStateHost = ReturnType<typeof useReadingProgressState>;

interface ReadingProgressCommitArgs {
  progressStore: ReadingProgressStore;
  view: "shelf" | "reader";
  viewRef: MutableRefObject<"shelf" | "reader">;
  phaseKind: "idle" | "loading" | "ready" | "error";
  currentShelfId: string | null;
  currentShelfIdRef: MutableRefObject<string | null>;
  book: Book | null;
  bookRef: MutableRefObject<Book | null>;
  bookKey: string;
  spineIndex: number;
  spineIndexRef: MutableRefObject<number>;
  anchor: string | undefined;
  settings: ReaderSettings;
  linearIndices: number[];
  countSummary: ReturnType<typeof summarizeLinearCounts>;
  tocIndex: TocIndex | null;
  tocSpineLabels: readonly string[];
  currentBookmarks: readonly Bookmark[];
  readerRef: MutableRefObject<ReaderHandle | null>;
  chapterStateRef: MutableRefObject<ChapterState>;
  activeHrefRef: MutableRefObject<string | undefined>;
  readReaderPosition: ReadReaderPosition;
  readerDisplayReadyRef: ReaderSessionHost["readerDisplayReadyRef"];
  restoreGateRef: ReaderSessionHost["restoreGateRef"];
  suppressShelfProgressRef: ReaderSessionHost["suppressShelfProgressRef"];
  navigationPendingRef: ReaderSessionHost["navigationPendingRef"];
  setShelfEntries: Dispatch<SetStateAction<ShelfEntry[]>>;
  showReaderNotice: (text: string, kind?: "ok" | "warn" | "error") => void;
  activeSessionRef: MutableRefObject<ActiveCountSession | null>;
  chapterCountsRef: MutableRefObject<ChapterCountCollection>;
  baselineProgressPctRef: MutableRefObject<number>;
  lastCountProgressSignatureRef: MutableRefObject<string | null>;
  persistShelfProgressRef: MutableRefObject<(explicit?: boolean) => void>;
  progressWriterRef: MutableRefObject<ScopedProgressWriter<CheckpointedSample<ShelfProgressPatch>> | null>;
  activeProgressLeaseRef: MutableRefObject<ProgressLease | null>;
  localCheckpointsRef: MutableRefObject<LocalProgressCheckpoints<ShelfProgressPatch> | null>;
  toPersistedReaderAnchor: (value: {
    index?: number | null;
    ratio?: number | null;
    anchorTextOffset?: number | null;
    anchorTextSnippet?: string | null;
    mediaAnchor?: ReadingAnchor["mediaAnchor"];
  } | null | undefined) => PersistedReaderAnchor | null;
}

/**
 * Converged progress commit & derived-display coordinator for `<App />`.
 * - Active scroll / page-turn transients / scrub update `ReadingProgressStore` in memory only.
 * - After 600ms quiet (owned by `ReadingProgressStore`), samples `getReadingAnchor()` once, refreshes
 *   exact progress %, multi-anchor TOC href/label, bookmark indicator, shelf place cache, and persists
 *   to `localStorage` checkpoint + IPC (or legacy `writeProgress` for temporary non-shelf books).
 * - Immediately flushes uncommitted progress synchronously on chapter switch, display ready,
 *   return to shelf, tab switch, `visibilitychange (hidden)`, and `pagehide`.
 */
export function useReadingProgressCommit({
  progressStore,
  view,
  viewRef,
  phaseKind,
  currentShelfId,
  currentShelfIdRef,
  book,
  bookRef,
  bookKey,
  spineIndex,
  spineIndexRef,
  anchor,
  settings,
  linearIndices,
  countSummary,
  tocIndex,
  tocSpineLabels,
  currentBookmarks,
  readerRef,
  chapterStateRef,
  activeHrefRef,
  readReaderPosition,
  readerDisplayReadyRef,
  restoreGateRef,
  suppressShelfProgressRef,
  navigationPendingRef,
  setShelfEntries,
  showReaderNotice,
  activeSessionRef,
  chapterCountsRef,
  baselineProgressPctRef,
  lastCountProgressSignatureRef,
  persistShelfProgressRef,
  progressWriterRef,
  activeProgressLeaseRef,
  localCheckpointsRef,
  toPersistedReaderAnchor,
}: ReadingProgressCommitArgs) {
  const phaseKindRef = useRef(phaseKind);
  phaseKindRef.current = phaseKind;
  const bookKeyRef = useRef(bookKey);
  bookKeyRef.current = bookKey;
  const anchorRef = useRef(anchor);
  anchorRef.current = anchor;
  const settingsRef = useRef(settings);
  settingsRef.current = settings;
  const linearIndicesRef = useRef(linearIndices);
  linearIndicesRef.current = linearIndices;
  const tocIndexRef = useRef(tocIndex);
  tocIndexRef.current = tocIndex;
  const tocSpineLabelsRef = useRef(tocSpineLabels);
  tocSpineLabelsRef.current = tocSpineLabels;
  const currentBookmarksRef = useRef(currentBookmarks);
  currentBookmarksRef.current = currentBookmarks;
  const readReaderPositionRef = useRef(readReaderPosition);
  readReaderPositionRef.current = readReaderPosition;
  const showReaderNoticeRef = useRef(showReaderNotice);
  showReaderNoticeRef.current = showReaderNotice;
  const toPersistedReaderAnchorRef = useRef(toPersistedReaderAnchor);
  toPersistedReaderAnchorRef.current = toPersistedReaderAnchor;
  const lastWrittenPlaceRef = useRef<string | null>(null);

  const maybeWriteShelfPlaceLabel = useCallback(
    (targetSpineIndex: number, label: string): void => {
      const key = activeSessionRef.current?.countCacheKey ?? null;
      if (!key) return;
      const sig = `${key}:${targetSpineIndex}:${label}`;
      if (lastWrittenPlaceRef.current === sig) return;
      lastWrittenPlaceRef.current = sig;
      writeShelfPlaceLabel(key, targetSpineIndex, label);
    },
    [activeSessionRef],
  );

  const computeProgressFromState = useCallback(
    (
      state: ChapterState,
      targetSpineIndex: number,
      textOffset?: number | null,
    ): { exactProgressPct: number | null; progressPct: number } => {
      const currentBook = bookRef.current;
      if (!currentBook || state.status !== "ready" || state.empty) {
        return { exactProgressPct: null, progressPct: baselineProgressPctRef.current };
      }
      const currentSummary = summarizeLinearCounts(chapterCountsRef.current, targetSpineIndex);
      const chapterFraction = currentBook.comicPages
        ? state.totalScrollProgress
        : textOffset === undefined && state.mode === "scroll"
          ? state.scrollProgress
          : undefined;
      const exactChars = currentChapterCharsRead({
        textOffset,
        chapterFraction,
        page: state.currentPage,
        pageCount: state.pageCount,
        chapterChars: currentSummary.current ?? 0,
      });
      const indices = linearIndicesRef.current;
      const lastLinear = indices.at(-1);
      const isLastLinear =
        lastLinear === targetSpineIndex || nextLinearIndex(currentBook, targetSpineIndex, 1) === -1;
      const atBookEnd =
        settingsRef.current.readingMode === "scroll"
          ? state.atEnd === true
          : state.atEnd === true || (isLastLinear && state.currentPage >= state.pageCount - 1);
      const exactProgressPct = atBookEnd
        ? 100
        : (() => {
            const pct = computeProgressPct(currentSummary, exactChars);
            return pct === null ? null : Math.min(99, pct);
          })();
      const progressPct = resolveProgressPct(exactProgressPct, baselineProgressPctRef.current);
      return { exactProgressPct, progressPct };
    },
    [baselineProgressPctRef, bookRef, chapterCountsRef],
  );

  const resolveChapterHrefAndLabel = useCallback(
    (
      state: ChapterState,
      targetSpineIndex: number,
      readingAnchor?: ReturnType<ReaderHandle["getReadingAnchor"]>,
      targets = readerRef.current?.getVisibleTargets?.(),
    ) => {
      const reader = readerRef.current;
      // Continuous reading exposes the sampled chapter's text offsets without a paginated screen.
      const visibleTargets = targets ?? (readingAnchor && reader ? [{
        spineIndex: targetSpineIndex, path: readingAnchor.path, page: null,
        containsFragment: (f: string) => reader.fragmentOnCurrentPage?.(readingAnchor.path, f) ?? false,
        fragmentTextOffsets: (fs: readonly string[]) => reader.fragmentTextOffsets?.(readingAnchor.path, fs) ?? null,
      }] : null);
      return resolveVisibleTocState({
        book: bookRef.current, state, targetSpineIndex, readingAnchor, visibleTargets,
        tocIndex: tocIndexRef.current, tocSpineLabels: tocSpineLabelsRef.current, navigationAnchor: anchorRef.current,
      });
    },
    [bookRef, readerRef],
  );

  const refreshVisibleToc = useCallback(() => {
    const state = chapterStateRef.current;
    const targetSpineIndex = spineIndexRef.current;
    const toc = resolveChapterHrefAndLabel(state, targetSpineIndex);
    activeHrefRef.current = toc.activeHref;
    const settled = state.status === "ready" && !state.transient;
    const bookmarks = currentBookmarksRef.current;
    const isCurrentPageBookmarked = settled
      ? (bookmarks.length === 0
          ? false
          : computeCurrentPageBookmarked({
              currentBookmarks: bookmarks,
              chapterState: state,
              reader: readerRef.current,
              spineIndex: targetSpineIndex,
            }))
      : undefined;
    progressStore.patchDerived(
      isCurrentPageBookmarked === undefined
        ? toc
        : { ...toc, isCurrentPageBookmarked },
    );
  }, [activeHrefRef, chapterStateRef, progressStore, readerRef, resolveChapterHrefAndLabel, spineIndexRef]);

  /** Live scroll and transient frames skip layout reads. Resolve a spread only once it settles. */
  const syncDerivedFromChapterState = useCallback(
    (state: ChapterState, options?: { readonly forceHref?: boolean }): void => {
      const currentBook = bookRef.current;
      const targetSpineIndex = spineIndexRef.current;
      if (!currentBook) return;
      const { progressPct } = computeProgressFromState(state, targetSpineIndex);
      const patch: {
        progressPct: number;
        activeHref?: string | undefined;
        activeHrefs?: readonly string[];
        chapterLabel?: string;
        isCurrentPageBookmarked?: boolean;
      } = { progressPct };

      const settled = state.status === "ready" && !state.transient;
      const targets = settled && state.mode !== "scroll" && !currentBook.comicPages
        ? readerRef.current?.getVisibleTargets?.() ?? null : null;
      const chapter = spineItemHref(currentBook, targetSpineIndex);
      const currentHref = activeHrefRef.current;
      const sameFile = currentHref && splitHref(currentHref).path === chapter;
      const spread = targets && (targets.length > 1 || targets[0]?.effectiveColumns === 2);
      if (options?.forceHref || !sameFile || currentBook.comicPages || spread ||
          (settled && progressStore.getSnapshot().activeHrefs.length > 1)) {
        const toc = resolveChapterHrefAndLabel(state, targetSpineIndex, undefined, targets);
        Object.assign(patch, toc);
        activeHrefRef.current = toc.activeHref;
      }

      if (settled) {
        const bookmarks = currentBookmarksRef.current;
        if (bookmarks.length === 0) {
          patch.isCurrentPageBookmarked = false;
        } else if (state.mode !== "scroll") {
          patch.isCurrentPageBookmarked = computeCurrentPageBookmarked({
            currentBookmarks: bookmarks,
            chapterState: state,
            reader: readerRef.current,
            spineIndex: targetSpineIndex,
          });
        }
      }

      progressStore.patchDerived(patch);
    },
    [
      activeHrefRef,
      bookRef,
      computeProgressFromState,
      progressStore,
      readerRef,
      resolveChapterHrefAndLabel,
      spineIndexRef,
    ],
  );

  /**
   * Authoritative sync using a sampled `ReadingAnchor` (invoked only outside render:
   * on 600ms quiet timer, display-ready, explicit flush, or sidebar open).
   */
  const syncDerivedFromAnchor = useCallback(
    (
      state: ChapterState,
      readingAnchor: ReturnType<ReaderHandle["getReadingAnchor"]>,
      options?: { readonly writePlaceLabel?: boolean },
    ): void => {
      const currentBook = bookRef.current;
      const targetSpineIndex = spineIndexRef.current;
      if (!currentBook) return;
      const { progressPct } = computeProgressFromState(
        state,
        targetSpineIndex,
        readingAnchor?.textOffset ?? null,
      );
      const { activeHref, activeHrefs, chapterLabel } = resolveChapterHrefAndLabel(
        state,
        targetSpineIndex,
        readingAnchor,
      );
      activeHrefRef.current = activeHref;
      const isCurrentPageBookmarked = computeCurrentPageBookmarked({
        currentBookmarks: currentBookmarksRef.current,
        chapterState: state,
        reader: readerRef.current,
        spineIndex: targetSpineIndex,
        readingAnchor,
      });
      progressStore.patchDerived({
        progressPct,
        activeHref,
        activeHrefs,
        chapterLabel,
        isCurrentPageBookmarked,
      });
      if (options?.writePlaceLabel && phaseKindRef.current === "ready") {
        maybeWriteShelfPlaceLabel(targetSpineIndex, chapterLabel);
      }
    },
    [
      activeHrefRef,
      bookRef,
      computeProgressFromState,
      maybeWriteShelfPlaceLabel,
      progressStore,
      readerRef,
      resolveChapterHrefAndLabel,
      spineIndexRef,
    ],
  );

  const refreshBookmarkedState = useCallback(
    (readingAnchor?: ReturnType<ReaderHandle["getReadingAnchor"]>): void => {
      const state = chapterStateRef.current;
      const bookmarks = currentBookmarksRef.current;
      const isCurrentPageBookmarked =
        bookmarks.length === 0 || state.status !== "ready"
          ? false
          : computeCurrentPageBookmarked({
              currentBookmarks: bookmarks,
              chapterState: state,
              reader: readerRef.current,
              spineIndex: spineIndexRef.current,
              readingAnchor,
            });
      progressStore.patchDerived({ isCurrentPageBookmarked });
    },
    [chapterStateRef, progressStore, readerRef, spineIndexRef],
  );

  /**
   * Core synchronous persistence step.
   * `explicit=false`: auto/quiet commit — skips transient page motion.
   * `explicit=true`: chapter-switch / leave-reader / tab-switch / visibility-hidden / pagehide / window-close / export.
   */
  const commitActiveProgress = useCallback(
    (
      explicit: boolean,
      reason: ProgressFlushReason,
      preSampled?: {
        readonly state: ChapterState;
        readonly readingAnchor: ReturnType<ReaderHandle["getReadingAnchor"]>;
      },
    ): boolean => {
      // 自动与显式（返回书架/后台/关窗）入口同样受恢复门约束：未结算或失败的
      // 恢复不能用当前（可能是章首）位置覆盖原进度与本机检查点。
      if (restoreGateRef.current && !mayCommitRestoredProgress(restoreGateRef.current)) return false;
      if (
        suppressShelfProgressRef.current ||
        navigationPendingRef.current ||
        !readerDisplayReadyRef.current ||
        viewRef.current !== "reader"
      ) {
        return false;
      }
      // 自动保存不会消费运动预览或拖动中帧；先跳过，避免为了丢弃它而强制同步采样正文（触发 50–90ms 主线程掉帧）。
      if (
        !explicit &&
        ((chapterStateRef.current.status === "ready" && chapterStateRef.current.transient === true) ||
          readerRef.current?.pageMotionIdle?.() === false)
      ) {
        return false;
      }
      const currentBook = bookRef.current;
      let targetSpineIndex = spineIndexRef.current;
      const position = preSampled
        ? {
            chapterPath: preSampled.readingAnchor?.path ?? null,
            state: preSampled.state,
            readingAnchor: preSampled.readingAnchor,
            anchorText: null,
          }
        : readReaderPositionRef.current();
      const state = position.state;
      if (state.status !== "ready") return false;
      if (state.transient === true && !explicit) return false;
      const a = position.readingAnchor;
      const effectiveChapterPath = position.chapterPath ?? a?.path ?? null;
      // 连续滚动下若退出/隐藏发生在原生 scroll 与可见章 rAF 之间，原子快照的 chapterPath
      // 已指向新章：同步校正 targetSpineIndex，避免把新章锚点写到旧章号上或丢弃该次保存。
      if (state.mode === "scroll" && effectiveChapterPath !== null && currentBook) {
        const resolved = spineIndexForEntryKey(currentBook, effectiveChapterPath);
        if (resolved >= 0 && resolved !== targetSpineIndex) {
          targetSpineIndex = resolved;
          spineIndexRef.current = resolved;
        }
      }
      if (
        effectiveChapterPath !== null &&
        currentBook &&
        effectiveChapterPath !== spineItemPath(currentBook, targetSpineIndex)
      ) {
        return false;
      }
      const { exactProgressPct } = computeProgressFromState(
        state,
        targetSpineIndex,
        a?.textOffset ?? null,
      );
      if (exactProgressPct !== null) {
        baselineProgressPctRef.current = resolveProgressPct(
          exactProgressPct,
          baselineProgressPctRef.current,
        );
      }
      const finalProgressPct = resolveProgressPct(exactProgressPct, baselineProgressPctRef.current);

      // Refresh Tier 1 derived fields + shelf place label using this exact single anchor sample.
      const { activeHref, activeHrefs, chapterLabel } = resolveChapterHrefAndLabel(state, targetSpineIndex, a);
      activeHrefRef.current = activeHref;
      const isCurrentPageBookmarked = computeCurrentPageBookmarked({
        currentBookmarks: currentBookmarksRef.current,
        chapterState: state,
        reader: readerRef.current,
        spineIndex: targetSpineIndex,
        readingAnchor: a,
      });
      progressStore.patchDerived({
        progressPct: finalProgressPct,
        activeHref,
        activeHrefs,
        chapterLabel,
        isCurrentPageBookmarked,
      });
      if (phaseKindRef.current === "ready") {
        maybeWriteShelfPlaceLabel(targetSpineIndex, chapterLabel);
      }

      const shelfId = currentShelfIdRef.current;
      const lease = activeProgressLeaseRef.current;
      if (shelfId) {
        const validAnchorIndex =
          a && Number.isFinite(a.index) && a.index >= 0 ? a.index : null;
        const validAnchorRatio =
          validAnchorIndex !== null && typeof a?.ratio === "number" && Number.isFinite(a.ratio)
            ? a.ratio
            : null;
        const patch: ShelfProgressPatch = {
          lastReadAtMs: Date.now(),
          spineIndex: targetSpineIndex,
          page: state.currentPage,
          progressPct: finalProgressPct,
          // -1 is an internal text-only anchor sentinel, never persisted.
          anchorIndex: validAnchorIndex,
          anchorRatio: validAnchorRatio,
          anchorTextOffset: a?.textOffset ?? null,
          anchorTextSnippet: a?.textSnippet ?? null,
          mediaAnchor: a?.mediaAnchor ?? null,
          // R5: this is an actually displayed chapter, so a modern locator can be
          // built even for image-only/media and chapter-start positions.
          chapterPath: currentBook ? spineItemPath(currentBook, targetSpineIndex) ?? null : null,
        };
        // 先更新内存态：即使用户立刻返回并重新打开，也不会读到旧位置。
        setShelfEntries((prev) => applyShelfProgressPatch(prev, shelfId, patch));
        if (lease) {
          const writer = progressWriterRef.current;
          // Drop late/re-entrant commits if the lease has already been retired from the writer:
          // never stage an orphaned local checkpoint or misreport a closed session as storage I/O failure.
          const leaseOwnedByWriter =
            !writer || typeof writer.current !== "function" || writer.current(lease.bookId) === lease;
          if (leaseOwnedByWriter) {
            const store = getShelfStore();
            const bookHash = store.progressSessionBookHash?.(lease);
            const shownStamp = store.progressSessionChosenStamp?.(lease) ?? null;
            const checkpoints = localCheckpointsRef.current;
            if (bookHash && checkpoints) {
              let sample: CheckpointedSample<ShelfProgressPatch> | null = null;
              try {
                // Stage the local recovery record before enqueueing any native IPC.
                sample = stageCheckpointSample(checkpoints, bookHash, shownStamp, patch);
              } catch {
                showReaderNoticeRef.current(uiText("notice.progress.localWriteFailed"), "error");
              }
              if (sample) {
                try {
                  writer?.enqueue(lease, sample);
                  if (
                    reason === "visibility-hidden" ||
                    reason === "pagehide" ||
                    reason === "chapter-switch"
                  ) {
                    void writer?.flush(lease).catch(() => {
                      /* Best effort on hide/switch; explicit close/reopen surfaces errors. */
                    });
                  }
                } catch (error) {
                  showReaderNoticeRef.current(
                    uiText("notice.progress.saveFailed", { error: String(error) }),
                    "error",
                  );
                }
              }
            }
          }
        }
      }

      // Temporary/non-shelf books keep the legacy localStorage recovery record.
      if (!lease && phaseKindRef.current === "ready" && currentBook && !state.empty) {
        writeProgress(bookKeyRef.current, {
          spineIndex: targetSpineIndex,
          page: state.currentPage,
          anchor: toPersistedReaderAnchorRef.current(
            a
              ? {
                  index: a.index,
                  ratio: a.ratio,
                  anchorTextOffset: a.textOffset,
                  anchorTextSnippet: a.textSnippet,
                  mediaAnchor: a.mediaAnchor ?? null,
                }
              : null,
          ),
        });
      }
      return true;
    },
    [
      activeHrefRef,
      activeProgressLeaseRef,
      baselineProgressPctRef,
      bookRef,
      chapterStateRef,
      computeProgressFromState,
      currentShelfIdRef,
      localCheckpointsRef,
      maybeWriteShelfPlaceLabel,
      navigationPendingRef,
      progressStore,
      progressWriterRef,
      readerDisplayReadyRef,
      readerRef,
      resolveChapterHrefAndLabel,
      restoreGateRef,
      setShelfEntries,
      spineIndexRef,
      suppressShelfProgressRef,
      viewRef,
    ],
  );

  // Bind store's quiet/flush handler once so timer expiry & lifecycle flushes invoke commitActiveProgress.
  useEffect(() => {
    progressStore.setPersistHandler((reason) => {
      const explicit = reason !== "quiet" && reason !== "display-ready";
      commitActiveProgress(explicit, reason);
    });
    return () => {
      progressStore.setPersistHandler(null);
    };
  }, [progressStore, commitActiveProgress]);

  const flushProgressNow = useCallback(
    (
      reason: ProgressFlushReason,
      options?: {
        readonly force?: boolean;
        readonly preSampled?: {
          readonly state: ChapterState;
          readonly readingAnchor: ReturnType<ReaderHandle["getReadingAnchor"]>;
        };
      },
    ): boolean => {
      const explicit = reason !== "quiet" && reason !== "display-ready";
      if (options?.preSampled) {
        const committed = commitActiveProgress(explicit, reason, options.preSampled);
        if (committed) progressStore.cancelPendingPersist();
        return committed;
      }
      const hadPending = progressStore.hasPendingPersist();
      if (!hadPending && !(options?.force ?? true)) {
        return false;
      }
      const committed = commitActiveProgress(explicit, reason);
      if (committed) {
        progressStore.cancelPendingPersist();
      } else if (
        viewRef.current !== "reader" ||
        (restoreGateRef.current !== null && !mayCommitRestoredProgress(restoreGateRef.current))
      ) {
        progressStore.cancelPendingPersist();
      } else if (hadPending) {
        // 门控暂时拒绝（如导航中/瞬态动画）时保留待保存标记，避免静默丢失未提交样本。
        progressStore.scheduleQuietPersist();
      }
      return committed;
    },
    [commitActiveProgress, progressStore, restoreGateRef, viewRef],
  );

  const scheduleQuietPersist = useCallback((): void => {
    progressStore.scheduleQuietPersist();
  }, [progressStore]);

  const persistShelfProgress = useCallback(
    (explicit = false): void => {
      if (explicit) {
        progressStore.flushPersistNow("explicit", { force: true });
      } else {
        progressStore.cancelPendingPersist();
        commitActiveProgress(false, "explicit");
      }
    },
    [commitActiveProgress, progressStore],
  );
  persistShelfProgressRef.current = persistShelfProgress;

  // Keep book/chapter structural metadata (default label, href, bookmark flag) synced on low-freq Tier 2 changes.
  useEffect(() => {
    if (view !== "reader" || !book) {
      lastWrittenPlaceRef.current = null;
      return;
    }
    syncDerivedFromChapterState(chapterStateRef.current, { forceHref: true });
  }, [view, book, spineIndex, anchor, tocSpineLabels, syncDerivedFromChapterState, chapterStateRef]);

  useEffect(() => {
    if (view !== "reader" || !book) return;
    refreshBookmarkedState();
  }, [view, book, currentShelfId, spineIndex, currentBookmarks, refreshBookmarkedState]);

  // 未完成的扫描始终保持同一个 pending 状态；只有完成/可计算摘要变化时
  // 才补写一次进度，避免每章 estimated 回调反复 enqueue 相同 baseline。
  const countProgressSignature = !book
    ? "none"
    : countSummary.complete
      ? `${countSummary.total}:${countSummary.before}:${countSummary.current ?? ""}`
      : "pending";
  const persistChapterCountCache = useCallback(() => {
    const active = activeSessionRef.current;
    if (!active?.countCacheKey) return;
    writeChapterCountCache(active.countCacheKey, chapterCountsRef.current, active.structuralCounts);
  }, [activeSessionRef, chapterCountsRef]);

  useEffect(() => {
    if (lastCountProgressSignatureRef.current === countProgressSignature) return;
    lastCountProgressSignatureRef.current = countProgressSignature;
    syncDerivedFromChapterState(chapterStateRef.current);
    // 复用静置队列而非绕过防抖直写，避免后台字数扫描完成时打断活跃滚动或进度条擦洗。
    if (viewRef.current === "reader" && readerDisplayReadyRef.current) {
      scheduleQuietPersist();
    }
    if (countSummary.complete) persistChapterCountCache();
  }, [
    countProgressSignature,
    countSummary.complete,
    persistChapterCountCache,
    syncDerivedFromChapterState,
    scheduleQuietPersist,
    chapterStateRef,
    lastCountProgressSignatureRef,
    readerDisplayReadyRef,
    viewRef,
  ]);

  return {
    persistShelfProgress,
    flushProgressNow,
    scheduleQuietPersist,
    syncDerivedFromChapterState,
    syncDerivedFromAnchor,
    refreshVisibleToc,
    refreshBookmarkedState,
    persistChapterCountCache,
  };
}
