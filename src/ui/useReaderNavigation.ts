import { useCallback, useEffect, useRef, type Dispatch, type MutableRefObject, type RefObject, type SetStateAction } from "react";
import { archiveHref } from "../core/archiveReferences";
import { spineIndexForEntryKey, spineIndexForPath, spineItemHref } from "../core/book";
import { isFragmentOnly, splitHref } from "../core/paths";
import type { SearchResult } from "../core/search";
import type { Book } from "../core/types";
import type { PersistedNavigationAnchor as PersistedReaderAnchor } from "../render/navigationAnchor";
import type { ChapterState, MediaReadingAnchor } from "../render/paginator";
import type { ReaderSettings } from "../render/settings";
import { uiText } from "./localization/UiLanguageProvider";
import { commitDirectHistory, commitHistoryTransition, sameChapterRoute } from "./sameChapterNavigation";
import { createScrubHistoryCooldown } from "../features/reader-navigation/scrubHistoryCooldown";
import {
  readerHistoryBack,
  readerHistoryForward,
  recordReaderNavigation,
  type ReaderNavigationHistory,
  type ReaderNavigationPosition,
} from "./readerNavigationHistory";
import type { ContentAxis, ScrubToken, ScrubUiEvent, ScrubUiState } from "./readerProgressAxis";
import type { ProgressFlushReason } from "../features/reader-runtime/readingProgressStore";
import { isHrefOnVisibleScreen } from "../features/reader-runtime/visibleSpreadToc";
import type { ReaderHandle } from "./ReaderView";
import type { SidebarNavigationMemory } from "./sidebarSwipe";
import type { ReaderSessionHost } from "./useReaderSession";
import type { useReaderSettings } from "./useReaderSettings";
import { CHAPTER_START_TARGET } from "../features/reader-navigation/navigationCommand";
import type { ChapterNavigationActions } from "../features/reader-navigation/useChapterNavigationState";

type ReaderHistoryPosition = ReaderNavigationPosition;
type ReaderSettingsActions = ReturnType<typeof useReaderSettings>["settingsActions"];
type ReaderNotice = { kind: "ok" | "warn" | "error"; text: string } | null;
type ReadReaderPosition = (withText?: boolean) => {
  chapterPath: string | null;
  state: ChapterState;
  readingAnchor: ReturnType<ReaderHandle["getReadingAnchor"]>;
  anchorText: string | null;
};
type ToPersistedReaderAnchor = (value: {
  index?: number | null;
  ratio?: number | null;
  anchorTextOffset?: number | null;
  anchorTextSnippet?: string | null;
  mediaAnchor?: MediaReadingAnchor | null;
} | null | undefined) => PersistedReaderAnchor | null;
type PendingChapterSeek = {
  target: { key: string; spineIndex: number; fraction: number };
  token: ScrubToken;
};
type TocFollowSeek = { token: ScrubToken; fromHref?: string; memory: SidebarNavigationMemory };

/** Whether a clicked search result actually moved the reader. */
export type SearchNavigationOutcome =
  | { readonly status: "committed"; readonly requestId: number }
  | { readonly status: "pending"; readonly requestId: number }
  | { readonly status: "failed" };

export function useReaderNavigation({
  readReaderPosition,
  readerRef,
  bookRef,
  spineIndexRef,
  lastStablePositionRef,
  navigationPendingRef,
  readerDisplayReadyRef,
  historyCaptureAllowedRef,
  latestPreciseRequestRef,
  preciseRequestRef,
  contentAxisRef,
  chapterStateRef,
  sidebarNavigationMemoryRef,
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
  book,
  spineIndex,
  view,
  settings,
  settingsActions,
  readerHistory,
  setReaderHistory,
  searchNavigationBusy,
  setSearchNavigationBusy,
  dispatchExplicitJump,
  settleNavigation,
  setReaderNotice,
  showReaderNotice,
  closePanel,
  closeForeground,
  handleFootnoteClose,
  beginExplicitNavigation,
  releaseRestoreForExplicitNavigation,
  dispatchReaderSession,
  toPersistedReaderAnchor,
  onFlushProgressRef,
  onScrubCooldownRefresh,
}: {
  readReaderPosition: ReadReaderPosition;
  readerRef: RefObject<ReaderHandle>;
  bookRef: MutableRefObject<Book | null>;
  spineIndexRef: MutableRefObject<number>;
  lastStablePositionRef: MutableRefObject<ReaderHistoryPosition>;
  navigationPendingRef: Readonly<MutableRefObject<boolean>>;
  readerDisplayReadyRef: Readonly<MutableRefObject<boolean>>;
  historyCaptureAllowedRef: Readonly<MutableRefObject<boolean>>;
  latestPreciseRequestRef: MutableRefObject<number | null>;
  preciseRequestRef: MutableRefObject<number>;
  contentAxisRef: MutableRefObject<ContentAxis | null>;
  chapterStateRef: MutableRefObject<ChapterState>;
  sidebarNavigationMemoryRef: MutableRefObject<SidebarNavigationMemory>;
  scrubSessionRef: MutableRefObject<number>;
  scrubRequestIdRef: MutableRefObject<number>;
  pendingChapterSeekRef: MutableRefObject<PendingChapterSeek | null>;
  tocFollowSeekRef: MutableRefObject<TocFollowSeek | null>;
  tocFollowGenerationRef: MutableRefObject<number>;
  tocFollowRequest: number;
  setTocFollowRequest: Dispatch<SetStateAction<number>>;
  activeHrefRef: MutableRefObject<string | undefined>;
  scrubUiStateRef: MutableRefObject<ScrubUiState>;
  dispatchScrub: (event: ScrubUiEvent) => void;
  acceptsScrubResult: (token: ScrubToken) => boolean;
  book: Book | null;
  spineIndex: number;
  view: "shelf" | "reader";
  settings: ReaderSettings;
  settingsActions: ReaderSettingsActions;
  readerHistory: ReaderNavigationHistory;
  setReaderHistory: Dispatch<SetStateAction<ReaderNavigationHistory>>;
  searchNavigationBusy: boolean;
  setSearchNavigationBusy: Dispatch<SetStateAction<boolean>>;
  dispatchExplicitJump: ChapterNavigationActions["dispatchExplicitJump"];
  settleNavigation: ChapterNavigationActions["settleNavigation"];
  setReaderNotice: Dispatch<SetStateAction<ReaderNotice>>;
  showReaderNotice: (text: string, kind?: "ok" | "warn" | "error") => void;
  closePanel: (panel: "bookmarks" | "notes") => void;
  closeForeground: () => void;
  handleFootnoteClose: () => void;
  beginExplicitNavigation: ReaderSessionHost["beginExplicitNavigation"];
  releaseRestoreForExplicitNavigation: ReaderSessionHost["releaseRestoreForExplicitNavigation"];
  dispatchReaderSession: ReaderSessionHost["dispatchReaderSession"];
  toPersistedReaderAnchor: ToPersistedReaderAnchor;
  onFlushProgressRef?: MutableRefObject<((reason: ProgressFlushReason, options?: { readonly force?: boolean }) => void) | null>;
  /** Keeps the return prompt visible when a consecutive scrub lands inside the 10s cooldown window. */
  onScrubCooldownRefresh?: () => void;
}) {
  const scrubCooldownRef = useRef(createScrubHistoryCooldown());
  const onScrubCooldownRefreshRef = useRef(onScrubCooldownRefresh);
  onScrubCooldownRefreshRef.current = onScrubCooldownRefresh;
  const resetScrubHistoryCooldown = useCallback(() => {
    scrubCooldownRef.current.reset();
  }, []);
  useEffect(() => {
    scrubCooldownRef.current.reset();
  }, [book]);
  const followTocAfterSeek = useCallback((token: ScrubToken) => {
    const seek = tocFollowSeekRef.current;
    if (!seek || seek.token.session !== token.session || seek.token.request !== token.request) return;
    tocFollowSeekRef.current = null;
    // A landing from a book session that has since been replaced belongs to no open TOC.
    const memory = seek.memory;
    if (token.session !== scrubSessionRef.current || memory !== sidebarNavigationMemoryRef.current) return;
    const generation = ++tocFollowGenerationRef.current;
    // An unconsumed earlier jump keeps its origin: A→B→B still follows to B.
    memory.tocFollow = { generation, fromHref: memory.tocFollow ? memory.tocFollow.fromHref : seek.fromHref };
    setTocFollowRequest(generation);
  }, []);
  /** A cancelled, failed or replaced jump drops only its own pending follow. */
  const dropTocFollowSeek = useCallback((token: ScrubToken) => {
    const seek = tocFollowSeekRef.current;
    if (seek && seek.token.session === token.session && seek.token.request === token.request) tocFollowSeekRef.current = null;
  }, []);
  useEffect(() => {
    // The render that carried the landing names the landed entry; the drawer drops the follow once the reader leaves it.
    const follow = sidebarNavigationMemoryRef.current.tocFollow;
    if (follow?.generation === tocFollowRequest && follow.toHref === undefined) follow.toHref = activeHrefRef.current;
  }, [tocFollowRequest]);
  // ---- 目录/书内链接跳转 ----
  /** 当前稳定阅读位置；同步 ref 避免 ready 更新尚未完成 React render 的竞态。 */
  const currentReaderPosition = useCallback((): ReaderHistoryPosition => {
    const { state, readingAnchor } = readReaderPosition();
    const currentBook = bookRef.current;
    let targetSpineIndex = spineIndex;
    if (readingAnchor?.path && currentBook) {
      const resolved = spineIndexForEntryKey(currentBook, readingAnchor.path);
      if (resolved >= 0) {
        targetSpineIndex = resolved;
      }
    }
    return {
      spineIndex: targetSpineIndex,
      page: state.status === "ready" ? state.currentPage : lastStablePositionRef.current.page,
      anchor: toPersistedReaderAnchor(
        readingAnchor
          ? {
              index: readingAnchor.index,
              ratio: readingAnchor.ratio,
              anchorTextOffset: readingAnchor.textOffset,
              anchorTextSnippet: readingAnchor.textSnippet,
              mediaAnchor: readingAnchor.mediaAnchor ?? null,
            }
          : null
      ) ?? lastStablePositionRef.current.anchor,
    };
  }, [spineIndex, readReaderPosition]);

  const handlePresentationChange = useCallback(
    (patch: { readingMode?: "paginated" | "scroll"; columnsPerView?: 1 | 2 }) => {
      const isModeChange = patch.readingMode !== undefined && patch.readingMode !== settings.readingMode;
      const isColChange = patch.columnsPerView !== undefined && patch.columnsPerView !== settings.columnsPerView;
      if (!isModeChange && !isColChange) return;

      const pos = currentReaderPosition();
      if (pos) {
        lastStablePositionRef.current = pos;
        if (isModeChange) {
          const targetSpine = typeof pos.spineIndex === "number" ? pos.spineIndex : spineIndexRef.current;
          const anchor = pos.anchor ? toPersistedReaderAnchor(pos.anchor) : null;
          const page = typeof pos.page === "number" ? pos.page : null;
          dispatchExplicitJump(
            targetSpine,
            anchor || (page !== null && page > 0)
              ? { kind: "anchor", readingAnchor: anchor, fallbackPage: page, alignment: "context" }
              : CHAPTER_START_TARGET,
          );
        }
      }
      settingsActions.setPresentation(patch);
    },
    [currentReaderPosition, dispatchExplicitJump, settings.columnsPerView, settings.readingMode]
  );

  /** 捕获当前位置供一次普通书内跳转撤销；调用方负责保证一次点击只调用一次。 */
  const captureReaderHistory = useCallback((href: string): void => {
    const state = chapterStateRef.current;
    if (!book || view !== "reader" || !historyCaptureAllowedRef.current) return;
    if (state.status === "ready" && state.empty) return;
    // 跨章链接必须确实命中 spine；纯 fragment 则必须属于当前有效章节。
    // 这样 paginator 的通用 before 通知不会把无效 href 变成假历史。
    if (
      isFragmentOnly(href)
        ? spineIndex < 0 || spineIndex >= book.spine.length
        : spineIndexForPath(book, href) < 0
    ) {
      return;
    }
    const snapshot =
      !navigationPendingRef.current && state.status === "ready"
        ? currentReaderPosition()
        : {
            spineIndex: lastStablePositionRef.current.spineIndex,
            page: lastStablePositionRef.current.page,
            anchor: lastStablePositionRef.current.anchor
              ? { ...lastStablePositionRef.current.anchor }
              : null,
          };
    lastStablePositionRef.current = snapshot;
    dispatchReaderSession({ type: "history-captured" });
    setReaderHistory((prev) => recordReaderNavigation(prev, snapshot));
  }, [book, view, spineIndex, currentReaderPosition]);

  /** Commit a previously captured snapshot only after direct navigation succeeds. */
  const commitReaderHistorySnapshot = useCallback((snapshot: ReaderHistoryPosition): void => {
    setReaderHistory((prev) => commitDirectHistory(prev, snapshot, true));
    // Same-chapter navigation never enters the display gate. The paginator
    // settles synchronously, so the next explicit jump may be captured now.
    dispatchReaderSession({ type: "direct-settled" });
  }, [dispatchReaderSession]);

  /**
   * 弹注里的本章锚点：与其他书内跳转一样可以返回。只有确实换了页才记历史；
   * 很多书整段注释就是指回引用处的链接，点它常常还在同一页。
   */
  const handleFootnoteAnchor = useCallback((anchor: string) => {
    scrubCooldownRef.current.reset();
    const snapshot = currentReaderPosition();
    if (readerRef.current?.navigateWithinCurrentChapter({ fragment: anchor })) {
      const landed = currentReaderPosition();
      if (landed.spineIndex !== snapshot.spineIndex || landed.page !== snapshot.page) commitReaderHistorySnapshot(snapshot);
    } else {
      readerRef.current?.jumpToAnchor(anchor);
    }
    handleFootnoteClose();
  }, [commitReaderHistorySnapshot, currentReaderPosition, handleFootnoteClose]);

  /** 只执行 href 跳转，不记录历史；UI 入口和 paginator 通知入口共用。 */
  const navigateReaderHref = useCallback((href: string): boolean => {
    if (!book) return false;
    latestPreciseRequestRef.current = null;
    const idx = spineIndexForPath(book, href);
    const a = book.archiveReferences ? book.archiveReferences.resolve(book.opfPath, href).anchor : splitHref(href).anchor;
    if (idx < 0) return false;
    if (
      sameChapterRoute({
        currentSpineIndex: spineIndex,
        targetSpineIndex: idx,
        readerDisplayReady: readerDisplayReadyRef.current,
        navigationPending: navigationPendingRef.current,
      }) === "direct"
    ) {
      const direct = readerRef.current?.navigateWithinCurrentChapter(
        a ? { fragment: a } : { toStart: true }
      );
      if (direct) {
        settleNavigation();
        closePanel("bookmarks");
        return true;
      }
      return false;
    }
    if (idx >= 0) {
      onFlushProgressRef?.current?.("chapter-switch", { force: false });
      beginExplicitNavigation();
      closePanel("bookmarks");
      dispatchExplicitJump(idx, a ? { kind: "fragment", fragment: a } : CHAPTER_START_TARGET);
      // 保持目录展开：方便连续选择章节；用 ✕/遮罩/Esc 关闭
      return true;
    }
    return false;
  }, [book, dispatchExplicitJump, settleNavigation, spineIndex]);

  const navigateHrefWithHistory = useCallback((href: string): boolean => {
    scrubCooldownRef.current.reset();
    if (!book) return false;
    const target = spineIndexForPath(book, href);
    if (target < 0) return false;
    if (
      sameChapterRoute({
        currentSpineIndex: spineIndex,
        targetSpineIndex: target,
        readerDisplayReady: readerDisplayReadyRef.current,
        navigationPending: navigationPendingRef.current,
      }) === "direct"
    ) {
      const snapshot = currentReaderPosition();
      if (!navigateReaderHref(href)) return false;
      commitReaderHistorySnapshot(snapshot);
      return true;
    }
    captureReaderHistory(href);
    return navigateReaderHref(href);
  }, [book, captureReaderHistory, navigateReaderHref, spineIndex, currentReaderPosition, commitReaderHistorySnapshot,
    readerDisplayReadyRef, navigationPendingRef]);

  const handleTocNavigate = useCallback((href: string): boolean => {
    if (book && readerDisplayReadyRef.current && !navigationPendingRef.current &&
        isHrefOnVisibleScreen(book, href, readerRef.current?.getVisibleTargets?.() ?? null)) return false;
    return navigateHrefWithHistory(href);
  }, [book, readerDisplayReadyRef, navigationPendingRef, readerRef, navigateHrefWithHistory]);

  const handleCommitSeek = useCallback((ratio: number) => {
    const r = Math.max(0, Math.min(1, ratio));
    const axis = contentAxisRef.current;
    // #63：进度条跳转前自动记录原位置；连续 10 秒内再次拖动不覆盖初始原位，也不堆叠中间点。
    // 必须在 begin-scrub 把 historyCaptureAllowed 置为 false 之前采样快照，
    // 并在目标确实有效并提交时写入返回栈，避免被 begin-scrub 的防重入门误拦。
    const state = chapterStateRef.current;
    const canCaptureFreshOrigin = Boolean(
      bookRef.current &&
      view === "reader" &&
      historyCaptureAllowedRef.current &&
      readerDisplayReadyRef.current &&
      !(state.status === "ready" && state.empty),
    );
    const preSeekSnapshot = canCaptureFreshOrigin ? currentReaderPosition() : null;
    const commitScrubOriginHistory = () => {
      const now = Date.now();
      if (scrubCooldownRef.current.isActive(now)) {
        scrubCooldownRef.current.recordCommit(now);
        onScrubCooldownRefreshRef.current?.();
        return;
      }
      if (!preSeekSnapshot) return;
      if (scrubCooldownRef.current.recordCommit(now)) {
        lastStablePositionRef.current = preSeekSnapshot;
        // #67 灵动岛进度跳转静默记入历史，不弹出独立的悬浮前后跳转胶囊避免重复与遮挡。
        setReaderHistory((prev) => recordReaderNavigation(prev, preSeekSnapshot, { suppressPrompt: true }));
        onScrubCooldownRefreshRef.current?.();
      }
    };

    scrubRequestIdRef.current += 1;
    const token: ScrubToken = {
      session: scrubSessionRef.current,
      request: scrubRequestIdRef.current,
    };
    // 必须在 begin-scrub 置位 navigationPending 之前同步刷出旧章已落定的未提交进度，
    // 否则目标章未就绪就返回书架/隐藏/刷新时会丢失旧章最后阅读位置。
    onFlushProgressRef?.current?.("chapter-switch", { force: false });
    dispatchReaderSession({ type: "begin-scrub" });
    releaseRestoreForExplicitNavigation();
    dispatchScrub({ type: "begin", token, ratio: r });
    // No axis means no reported landing to follow; scrollToRatio keeps the TOC as it is.
    tocFollowSeekRef.current = axis ? { token, fromHref: activeHrefRef.current, memory: sidebarNavigationMemoryRef.current } : null;

    if (settings.readingMode === "scroll") {
      if (axis) {
        const target = axis.locate(r);
        if (target) {
          commitScrubOriginHistory();
          readerRef.current?.seekContentFraction?.(
            { key: target.key, spineIndex: target.spineIndex, fraction: target.fraction },
            token
          );
          return;
        }
      }
      commitScrubOriginHistory();
      readerRef.current?.scrollToRatio?.(r);
    } else {
      if (axis) {
        const target = axis.locate(r);
        if (target) {
          // Requested chapter index can change before its paginator is ready.
          // Keep a later fraction queued instead of applying it to the old document.
          if (target.spineIndex === spineIndexRef.current && readerDisplayReadyRef.current) {
            commitScrubOriginHistory();
            readerRef.current?.seekContentFraction?.(
              { key: target.key, spineIndex: target.spineIndex, fraction: target.fraction },
              token
            );
          } else {
            const currentBook = bookRef.current;
            const href = currentBook ? spineItemHref(currentBook, target.spineIndex) : undefined;
            if (href) {
              pendingChapterSeekRef.current = {
                target: { key: target.key, spineIndex: target.spineIndex, fraction: target.fraction },
                token,
              };
              if (navigateReaderHref(href)) {
                commitScrubOriginHistory();
                return; // Settle only after the target chapter and page are ready.
              }
            }
            pendingChapterSeekRef.current = null;
            dropTocFollowSeek(token);
            dispatchScrub({ type: "failed", token });
            dispatchReaderSession({ type: "scrub-local-settled" });
            setReaderNotice({ kind: "warn", text: uiText("notice.reader.progressNotFound") });
            return;
          }
          dispatchScrub({
            type: "settled",
            token,
            actual: { ratio: r, atEnd: r >= 1 },
          });
          dispatchReaderSession({ type: "scrub-local-settled" });
          return;
        }
      }
      commitScrubOriginHistory();
      readerRef.current?.scrollToRatio?.(r);
      dispatchScrub({
        type: "settled",
        token,
        actual: { ratio: r, atEnd: r >= 1 },
      });
      dispatchReaderSession({ type: "scrub-local-settled" });
    }
  }, [settings.readingMode, view, currentReaderPosition, navigateReaderHref,
    dispatchScrub, dispatchReaderSession, releaseRestoreForExplicitNavigation, dropTocFollowSeek,
    activeHrefRef, bookRef, chapterStateRef, contentAxisRef, historyCaptureAllowedRef,
    lastStablePositionRef, onFlushProgressRef, pendingChapterSeekRef, readerDisplayReadyRef,
    readerRef, scrubRequestIdRef, scrubSessionRef, setReaderHistory, setReaderNotice,
    sidebarNavigationMemoryRef, spineIndexRef, tocFollowSeekRef]);

  const handleScrubPreviewChange = useCallback((ratio: number | null) => {
    dispatchScrub({
      type: "preview",
      session: scrubSessionRef.current,
      ratio,
    });
  }, [dispatchScrub]);

  const handleContentFractionSettled = useCallback((
    token: ScrubToken,
    location: { key: string; spineIndex: number; fraction: number; atEnd: boolean }
  ) => {
    // A paged comic settles the bar optimistically first; its later real landing still moves the TOC.
    followTocAfterSeek(token);
    if (!acceptsScrubResult(token)) return;
    dispatchReaderSession({ type: "scrub-reader-settled" });
    const axis = contentAxisRef.current;
    const ratio = axis ? axis.ratioAt({ key: location.key, fraction: location.fraction }) : null;
    const actualRatio = ratio !== null ? ratio : (scrubUiStateRef.current.pending?.ratio ?? 0);
    dispatchScrub({
      type: "settled",
      token,
      actual: { ratio: actualRatio, atEnd: location.atEnd },
    });
  }, [acceptsScrubResult, dispatchScrub, dispatchReaderSession, followTocAfterSeek]);

  const handleContentFractionCancelled = useCallback((token: ScrubToken) => {
    dropTocFollowSeek(token);
    if (!acceptsScrubResult(token)) return;
    dispatchReaderSession({ type: "scrub-reader-aborted" });
    dispatchScrub({ type: "cancelled", token });
  }, [acceptsScrubResult, dispatchScrub, dispatchReaderSession, dropTocFollowSeek]);

  const handleContentFractionFailed = useCallback((token: ScrubToken) => {
    dropTocFollowSeek(token);
    if (!acceptsScrubResult(token)) return;
    dispatchReaderSession({ type: "scrub-reader-aborted" });
    dispatchScrub({ type: "failed", token });
    setReaderNotice({ kind: "warn", text: uiText("notice.reader.progressNotFound") });
  }, [acceptsScrubResult, dispatchScrub, dispatchReaderSession, dropTocFollowSeek]);

  const handleUserProgressSample = useCallback((
    location: { key: string; spineIndex: number; fraction: number; atEnd: boolean }
  ) => {
    const axis = contentAxisRef.current;
    if (!axis) return;
    const ratio = axis.ratioAt({ key: location.key, fraction: location.fraction });
    if (ratio !== null) {
      dispatchScrub({
        type: "sample",
        session: scrubSessionRef.current,
        actual: { ratio, atEnd: location.atEnd },
      });
    }
  }, [dispatchScrub]);

  /**
   * 搜索结果使用文本锚点定位；预览不写进度，只有用户点击才进入历史。
   * `committed` 表示当前章已定位；`pending` 表示已请求跨章定位，要等
   * display-ready / 精确目标结算后才算命中；`failed` 表示这次点击没有生效。
   */
  const handleSearchNavigate = useCallback((result: SearchResult): SearchNavigationOutcome => {
    scrubCooldownRef.current.reset();
    if (!book || searchNavigationBusy || result.spineIndex < 0 || result.spineIndex >= book.spine.length) {
      return { status: "failed" };
    }
    const targetAnchor: PersistedReaderAnchor = {
      index: -1,
      ratio: 0,
      anchorTextOffset: result.textOffset,
      anchorTextSnippet: result.textSnippet,
      textCoordinates: "corpus",
    };
    const requestId = ++preciseRequestRef.current;
    const textHits = result.textHits ?? [];
    const occurrence = result.occurrence;
    const displayTarget = result.display
      ? {
          projectionVersion: result.display.projectionVersion,
          textHits: result.display.textHits,
          occurrence: result.display.occurrence,
        }
      : undefined;
    if (
      sameChapterRoute({
        currentSpineIndex: spineIndex,
        targetSpineIndex: result.spineIndex,
        readerDisplayReady: readerDisplayReadyRef.current,
        navigationPending: navigationPendingRef.current,
      }) === "direct"
    ) {
      const snapshot = currentReaderPosition();
      if (textHits.length > 0 || occurrence) {
        const status = readerRef.current?.navigateToSearchTarget({
          requestId,
          kind: "search",
          textHits,
          occurrence,
          displayTarget,
          chapterPath: result.chapterPath,
        });
        if (status === "located" || status === "unsupported-highlight") {
          settleNavigation();
          commitReaderHistorySnapshot(snapshot);
          if (status === "unsupported-highlight") {
            showReaderNotice(uiText("notice.reader.noHighlight"), "warn");
          }
          handleFootnoteClose();
          closeForeground();
          return { status: "committed", requestId };
        }
        showReaderNotice(uiText("notice.reader.sourceNotFound"), "warn");
        return { status: "failed" };
      }
      const direct = readerRef.current?.navigateWithinCurrentChapter({
        readingAnchor: targetAnchor,
        fallbackPage: null,
      });
      if (direct) {
        settleNavigation();
        commitReaderHistorySnapshot(snapshot);
        showReaderNotice(uiText("notice.reader.paragraphOnly"), "warn");
        handleFootnoteClose();
        closeForeground();
        return { status: "committed", requestId };
      }
      showReaderNotice(uiText("notice.reader.sourceNotFound"), "warn");
      return { status: "failed" };
    }

    // 跨章先进入目标章节；精确范围/高亮在显示门内解析，失败不冒充命中。
    onFlushProgressRef?.current?.("chapter-switch", { force: false });
    captureReaderHistory(archiveHref(book.archiveReferences, result.chapterPath));
    beginExplicitNavigation();
    setSearchNavigationBusy(true);
    latestPreciseRequestRef.current = requestId;
    dispatchExplicitJump(result.spineIndex, {
      kind: "precise",
      target: {
        requestId,
        kind: "search",
        chapterPath: result.chapterPath,
        textHits: textHits.length > 0 ? textHits : undefined,
        occurrence,
        displayTarget,
      },
      referenceAnchor: targetAnchor,
      alignment: "context",
    });
    handleFootnoteClose();
    closeForeground();
    return { status: "pending", requestId };
  }, [
    book,
    searchNavigationBusy,
    spineIndex,
    currentReaderPosition,
    commitReaderHistorySnapshot,
    captureReaderHistory,
    dispatchExplicitJump,
    handleFootnoteClose,
    settleNavigation,
    showReaderNotice,
  ]);

  /** iframe 普通书内链接：历史由 paginator 的 before 通知记录一次。 */
  const handleInternalNavigate = useCallback((href: string): void => {
    scrubCooldownRef.current.reset();
    navigateReaderHref(href);
  }, [navigateReaderHref]);


  const handleHistoryBack = useCallback((options?: { readonly suppressPrompt?: boolean }) => {
    scrubCooldownRef.current.reset();
    latestPreciseRequestRef.current = null;
    const current = currentReaderPosition();
    const transition = readerHistoryBack(readerHistory, current, options);
    if (!transition.target) return;
    const pos = transition.target;
    if (
      sameChapterRoute({
        currentSpineIndex: spineIndex,
        targetSpineIndex: pos.spineIndex,
        readerDisplayReady: readerDisplayReadyRef.current,
        navigationPending: navigationPendingRef.current,
      }) === "direct"
    ) {
      const direct = readerRef.current?.navigateWithinCurrentChapter({
        readingAnchor: pos.anchor
          ? {
              index: pos.anchor.index,
              ratio: pos.anchor.ratio,
              anchorTextOffset: pos.anchor.anchorTextOffset ?? null,
              anchorTextSnippet: pos.anchor.anchorTextSnippet ?? null,
            }
          : null,
        mediaAnchor: pos.anchor?.mediaAnchor ?? null,
        fallbackPage: pos.page,
      });
      if (direct) {
        settleNavigation();
        setReaderHistory(commitHistoryTransition(readerHistory, transition, true));
        dispatchReaderSession({ type: "direct-settled" });
        return;
      }
    }
    onFlushProgressRef?.current?.("chapter-switch", { force: false });
    lastStablePositionRef.current = transition.target;
    beginExplicitNavigation();
    setReaderHistory(transition.history);
    // 恢复跳转前位置：章节 + 页码 + 内容锚点
    dispatchExplicitJump(pos.spineIndex, {
      kind: "anchor",
      readingAnchor: toPersistedReaderAnchor(pos.anchor),
      fallbackPage: pos.page ?? 0,
      alignment: "context",
    });
    handleFootnoteClose();
    closeForeground();
  }, [readerHistory, currentReaderPosition, dispatchExplicitJump, settleNavigation, spineIndex, handleFootnoteClose]);

  const handleHistoryForward = useCallback((options?: { readonly suppressPrompt?: boolean }) => {
    scrubCooldownRef.current.reset();
    latestPreciseRequestRef.current = null;
    const current = currentReaderPosition();
    const transition = readerHistoryForward(readerHistory, current, options);
    if (!transition.target) return;
    const pos = transition.target;
    if (
      sameChapterRoute({
        currentSpineIndex: spineIndex,
        targetSpineIndex: pos.spineIndex,
        readerDisplayReady: readerDisplayReadyRef.current,
        navigationPending: navigationPendingRef.current,
      }) === "direct"
    ) {
      const direct = readerRef.current?.navigateWithinCurrentChapter({
        readingAnchor: pos.anchor
          ? {
              index: pos.anchor.index,
              ratio: pos.anchor.ratio,
              anchorTextOffset: pos.anchor.anchorTextOffset ?? null,
              anchorTextSnippet: pos.anchor.anchorTextSnippet ?? null,
            }
          : null,
        mediaAnchor: pos.anchor?.mediaAnchor ?? null,
        fallbackPage: pos.page,
      });
      if (direct) {
        settleNavigation();
        setReaderHistory(commitHistoryTransition(readerHistory, transition, true));
        dispatchReaderSession({ type: "direct-settled" });
        return;
      }
    }
    onFlushProgressRef?.current?.("chapter-switch", { force: false });
    lastStablePositionRef.current = transition.target;
    beginExplicitNavigation();
    setReaderHistory(transition.history);
    dispatchExplicitJump(pos.spineIndex, {
      kind: "anchor",
      readingAnchor: toPersistedReaderAnchor(pos.anchor),
      fallbackPage: pos.page,
      alignment: "context",
    });
    handleFootnoteClose();
    closeForeground();
  }, [readerHistory, currentReaderPosition, dispatchExplicitJump, settleNavigation, spineIndex, handleFootnoteClose]);
  return {
    currentReaderPosition,
    handlePresentationChange,
    captureReaderHistory,
    commitReaderHistorySnapshot,
    handleFootnoteAnchor,
    navigateReaderHref,
    navigateHrefWithHistory,
    handleTocNavigate,
    handleCommitSeek,
    handleScrubPreviewChange,
    handleContentFractionSettled,
    handleContentFractionCancelled,
    handleContentFractionFailed,
    handleUserProgressSample,
    handleSearchNavigate,
    handleInternalNavigate,
    handleHistoryBack,
    handleHistoryForward,
    followTocAfterSeek,
    dropTocFollowSeek,
    resetScrubHistoryCooldown,
  };
}
