import { useCallback, useEffect, useMemo, useRef, type Dispatch, type MutableRefObject, type SetStateAction } from "react";
import { archiveHref } from "../../core/archiveReferences";
import { spineIndexForEntryKey, spineItemHref } from "../../core/book";
import type { ExactTextHit } from "../../core/exactTextHits";
import type { SearchOccurrence } from "../../core/searchOccurrence";
import type { DisplaySearchTarget } from "../../core/search";
import type { Book } from "../../core/types";
import type { ChapterState } from "../../render/paginator";
import type { ProgressFlushReason } from "./readingProgressStore";
import {
  BOOKMARK_JUMP_GUARD_AFTER_LANDING_MS,
  BOOKMARK_JUMP_GUARD_MAX_MS,
  toPersistedReaderAnchor,
  type PersistedReaderAnchor,
  type ReaderHistoryPosition,
} from "./portableProgressHelpers";
import { addNoteRuby } from "../../ui/share/shareNoteRuby";
import { shareDraftForNote } from "../../ui/share/shareDraftBuilder";
import type { ReaderNote } from "../../ui/notes";
import {
  chapterLabelForIndex,
  useBookmarkToast,
  useNoteProjection,
  useNoteActions,
  useBookmarkProjection,
  useBookmarkSidebarToggle,
  useBookmarkRibbonActions,
  useNoteEditRelease,
  type useNoteBusyState,
  type useNoteEditRef,
} from "../../ui/useBookmarksAndNotes";
import { usePendingNoteDelete, useVisibleChapterNotes } from "../../ui/pendingNoteDelete";
import { useDeletedNotes } from "../../ui/deletedNotesBin";
import { useActiveShelfSpace } from "../../ui/shelfSpaces";
import { useHighlightPreferences } from "../../ui/highlightPreferences";
import { uiText } from "../../ui/localization/UiLanguageProvider";
import type { ReaderHandle } from "../../ui/ReaderView";
import type { ShelfEntry } from "../../ui/shelf";
import { sameChapterRoute } from "../../ui/sameChapterNavigation";
import type { NoteComposerDraft, ReaderForeground, ReaderPanelId, ShareDraft } from "../../ui/readerForeground";
import type { SidebarSide, SidebarTab } from "../../ui/SidebarDrawer";

type NoteBusyState = ReturnType<typeof useNoteBusyState>;
type NoteEditContextRef = ReturnType<typeof useNoteEditRef>;

export interface PreciseNavigationTarget {
  requestId: number;
  kind: "search" | "note";
  chapterPath: string;
  textHits?: ExactTextHit[];
  occurrence?: SearchOccurrence;
  displayTarget?: DisplaySearchTarget;
}

export interface UseReaderAnnotationsOptions {
  readonly view: "shelf" | "reader";
  readonly book: Book | null;
  readonly bookRef: MutableRefObject<Book | null>;
  readonly spineIndex: number;
  readonly currentShelfId: string | null;
  readonly shelfEntries: ShelfEntry[];
  readonly shelfEntriesRef: MutableRefObject<ShelfEntry[]>;
  readonly setShelfEntries: Dispatch<SetStateAction<ShelfEntry[]>>;
  readonly setShelfError: Dispatch<SetStateAction<string | null>>;
  readonly setRuntimeIssues: Dispatch<SetStateAction<string[]>>;
  readonly readerRef: MutableRefObject<ReaderHandle | null>;
  readonly foreground: ReaderForeground;
  readonly foregroundRef: MutableRefObject<ReaderForeground>;
  readonly setForeground: Dispatch<SetStateAction<ReaderForeground>>;
  readonly openComposer: (draft: NoteComposerDraft) => void;
  readonly openShare: (draft: ShareDraft) => void;
  readonly closePanel: (panel: ReaderPanelId) => void;
  readonly closeForeground: () => void;
  readonly handleFootnoteClose: () => void;
  readonly noteComposer: NoteComposerDraft | null;
  readonly noteComposerDirtyRef: MutableRefObject<boolean>;
  readonly activeNoteEditContextRef: NoteEditContextRef;
  readonly noteBusyState: NoteBusyState;
  readonly isSidebarOpen: boolean;
  readonly sidebarSide: SidebarSide;
  readonly activeSidebarTab: SidebarTab;
  readonly handleSidebarClose: () => void;
  readonly handleOpenBookmarks: () => void;
  readonly readReaderPosition: (withText?: boolean) => {
    chapterPath: string | null;
    state: ChapterState;
    readingAnchor: ReturnType<ReaderHandle["getReadingAnchor"]>;
    anchorText: string | null;
  };
  readonly currentReaderPosition: () => ReaderHistoryPosition;
  readonly commitReaderHistorySnapshot: (snapshot: ReaderHistoryPosition) => void;
  readonly captureReaderHistory: (href: string) => void;
  readonly beginExplicitNavigation: () => void;
  readonly readerDisplayReadyRef: Readonly<MutableRefObject<boolean>>;
  readonly navigationPendingRef: Readonly<MutableRefObject<boolean>>;
  readonly latestPreciseRequestRef: MutableRefObject<number | null>;
  readonly preciseRequestRef: MutableRefObject<number>;
  readonly onFlushProgressRef: MutableRefObject<
    ((reason: ProgressFlushReason, options?: { readonly force?: boolean }) => void) | null
  >;
  readonly setPreciseTarget: Dispatch<SetStateAction<PreciseNavigationTarget | null>>;
  readonly setAnchor: Dispatch<SetStateAction<string | undefined>>;
  readonly setAnchorNonce: Dispatch<SetStateAction<number>>;
  readonly setSpineIndex: Dispatch<SetStateAction<number>>;
  readonly setInitialPage: Dispatch<SetStateAction<number | null>>;
  readonly setInitialAnchor: Dispatch<SetStateAction<PersistedReaderAnchor | null>>;
  readonly setInitialAlignment: Dispatch<SetStateAction<"reading-line" | "context">>;
  readonly showReaderNotice: (text: string, kind?: "ok" | "warn" | "error") => void;
  readonly mobileChrome: boolean;
  readonly setMobileMoreOpen: Dispatch<SetStateAction<boolean>>;
  readonly setReaderToolsVisible: Dispatch<SetStateAction<boolean>>;
}

export function useReaderAnnotations({
  view,
  book,
  bookRef,
  spineIndex,
  currentShelfId,
  shelfEntries,
  shelfEntriesRef,
  setShelfEntries,
  setShelfError,
  setRuntimeIssues,
  readerRef,
  foreground,
  foregroundRef,
  setForeground,
  openComposer,
  openShare,
  closePanel,
  closeForeground,
  handleFootnoteClose,
  noteComposer,
  noteComposerDirtyRef,
  activeNoteEditContextRef,
  noteBusyState,
  isSidebarOpen,
  sidebarSide,
  activeSidebarTab,
  handleSidebarClose,
  handleOpenBookmarks,
  readReaderPosition,
  currentReaderPosition,
  commitReaderHistorySnapshot,
  captureReaderHistory,
  beginExplicitNavigation,
  readerDisplayReadyRef,
  navigationPendingRef,
  latestPreciseRequestRef,
  preciseRequestRef,
  onFlushProgressRef,
  setPreciseTarget,
  setAnchor,
  setAnchorNonce,
  setSpineIndex,
  setInitialPage,
  setInitialAnchor,
  setInitialAlignment,
  showReaderNotice,
  mobileChrome,
  setMobileMoreOpen,
  setReaderToolsVisible,
}: UseReaderAnnotationsOptions) {
  const { bookmarkToast, showBookmarkToast } = useBookmarkToast(currentShelfId);

  const noteShareRequestRef = useRef(0);
  const { noteBusy } = noteBusyState;

  // ---- 正文笔记 ----
  const { currentNotes, currentChapterNotes, notesForChapter, noteViewModels } = useNoteProjection(
    shelfEntries,
    currentShelfId,
    book,
    spineIndex,
  );
  const { highlightPreferences, updateHighlightPreferences } = useHighlightPreferences();
  const newHighlight = useCallback(
    () => ({ style: highlightPreferences.style, color: highlightPreferences.color }),
    [highlightPreferences.style, highlightPreferences.color],
  );
  const { handleSaveNote, createHighlight, restoreNote, restyleNote, deleteNoteIn, handleEditNote } = useNoteActions({
    ...noteBusyState,
    currentShelfId,
    currentNotes,
    setShelfEntries,
    setRuntimeIssues,
    noteComposer,
    book,
    setForeground,
    shelfEntriesRef,
    openComposer,
    newHighlight,
  });

  // 最近删除（ER-0180）：删除真正写入后记到本机，可从侧栏恢复。
  const shelfSpace = useActiveShelfSpace();
  const { deletedNotes, rememberDeleted, forgetDeleted } = useDeletedNotes(currentShelfId, shelfSpace);
  const commitNoteDelete = useCallback(async (shelfId: string, noteId: string) => {
    const note = shelfEntriesRef.current.find((entry) => entry.id === shelfId)?.notes?.find((item) => item.id === noteId);
    const result = await deleteNoteIn(shelfId, noteId);
    if (result === "done" && note) rememberDeleted(shelfId, note);
    return result;
  }, [deleteNoteIn, rememberDeleted, shelfEntriesRef]);
  const { pendingDeletes, hiddenNoteIds, requestDelete: requestNoteDelete, undoDelete: undoNoteDelete } =
    usePendingNoteDelete({ currentShelfId, noteBusyRef: noteBusyState.noteBusyRef, commitDelete: commitNoteDelete });
  const { visibleChapterNotes, visibleNotesForChapter } =
    useVisibleChapterNotes(currentChapterNotes, notesForChapter, hiddenNoteIds);

  // 侧栏删的在原位显示撤销条；正文菜单删的浮在页面上，侧栏里直接不显示那张卡。
  const sidebarPendingDeletes = useMemo(
    () => new Map(pendingDeletes.filter((item) => item.origin === "sidebar").map((item) => [item.noteId, item.atMs])),
    [pendingDeletes],
  );
  const sidebarNotes = useMemo(() => {
    const floated = new Set(pendingDeletes.filter((item) => item.origin === "reader").map((item) => item.noteId));
    return floated.size ? noteViewModels.filter((note) => !floated.has(note.id)) : noteViewModels;
  }, [noteViewModels, pendingDeletes]);

  // 浮动撤销条只显示最近一条；撤销后露出上一条，按它自己剩下的时间继续走。
  const floatingDelete = useMemo(
    () => pendingDeletes.filter((item) => item.origin === "reader").at(-1) ?? null,
    [pendingDeletes],
  );
  const floatingDeletedNote = floatingDelete ? currentNotes.find((note) => note.id === floatingDelete.noteId) ?? null : null;
  const deletedNoteViews = useMemo(() => deletedNotes.map(({ note }) => ({
    id: note.id,
    content: note.content,
    selectedText: note.selectedText,
    chapterTitle: book ? chapterLabelForIndex(book, note.spineIndex) : "",
    createdAtMs: note.createdAtMs,
    ...(note.color ? { color: note.color } : {}),
    ...(note.style ? { style: note.style } : {}),
  })), [deletedNotes, book]);
  const bookmarkUndoToast = bookmarkToast?.undo && !bookmarkToast.closing ? bookmarkToast : null;
  // 书签和笔记的撤销条共用同一个位置：显示较新的那条。
  const showNoteUndo = Boolean(floatingDelete && floatingDeletedNote)
    && (!bookmarkUndoToast || floatingDelete!.atMs >= bookmarkUndoToast.atMs);

  const handleRestoreDeletedNote = useCallback((noteId: string) => {
    const item = deletedNotes.find((entry) => entry.note.id === noteId);
    const shelfId = currentShelfId;
    if (!item || !shelfId) return;
    void restoreNote(item.note).then((ok) => {
      if (ok) forgetDeleted(shelfId, noteId);
    });
  }, [deletedNotes, currentShelfId, restoreNote, forgetDeleted]);

  const handleNoteNavigate = useCallback((note: ReaderNote): void => {
    if (!book || noteBusy) return;
    const target = spineIndexForEntryKey(book, note.chapterPath);
    if (target < 0 || target !== note.spineIndex) {
      setRuntimeIssues((issues) => [...issues, uiText("appUi.issue.noteChapterGone")]);
      return;
    }
    const targetAnchor: PersistedReaderAnchor = {
      index: -1,
      ratio: 0,
      anchorTextOffset: note.startTextOffset,
      anchorTextSnippet: note.startTextSnippet,
    };
    const requestId = ++preciseRequestRef.current;
    if (
      sameChapterRoute({
        currentSpineIndex: spineIndex,
        targetSpineIndex: target,
        readerDisplayReady: readerDisplayReadyRef.current,
        navigationPending: navigationPendingRef.current,
      }) === "direct"
    ) {
      const snapshot = currentReaderPosition();
      if (readerRef.current?.navigateWithinCurrentChapter({
        readingAnchor: targetAnchor,
        fallbackPage: null,
      })) {
        setAnchor(undefined);
        commitReaderHistorySnapshot(snapshot);
        closePanel("notes");
        closeForeground();
        return;
      }
      showReaderNotice(uiText("notice.reader.noteAnchorNotFound"), "warn");
      return;
    }
    onFlushProgressRef.current?.("chapter-switch", { force: false });
    captureReaderHistory(archiveHref(book.archiveReferences, note.chapterPath));
    beginExplicitNavigation();
    setInitialPage(null);
    setInitialAnchor(targetAnchor);
    setInitialAlignment("context");
    latestPreciseRequestRef.current = requestId;
    setPreciseTarget({
      requestId,
      kind: "note",
      chapterPath: note.chapterPath,
    });
    setSpineIndex(target);
    setAnchor(undefined);
    setAnchorNonce((nonce) => nonce + 1);
    closePanel("notes");
    handleFootnoteClose();
    closeForeground();
  }, [
    book,
    noteBusy,
    spineIndex,
    currentReaderPosition,
    commitReaderHistorySnapshot,
    captureReaderHistory,
    handleFootnoteClose,
    showReaderNotice,
    beginExplicitNavigation,
    closeForeground,
    closePanel,
    latestPreciseRequestRef,
    navigationPendingRef,
    onFlushProgressRef,
    preciseRequestRef,
    readerDisplayReadyRef,
    readerRef,
    setAnchor,
    setAnchorNonce,
    setInitialAlignment,
    setInitialAnchor,
    setInitialPage,
    setPreciseTarget,
    setRuntimeIssues,
    setSpineIndex,
  ]);

  const handleNavigateNoteView = useCallback((viewNote: { id: string }): void => {
    const note = currentNotes.find((candidate) => candidate.id === viewNote.id);
    if (note) handleNoteNavigate(note);
  }, [currentNotes, handleNoteNavigate]);

  const handleEditNoteView = useCallback((viewNote: { id: string }): void => {
    void handleEditNote(viewNote.id);
  }, [handleEditNote]);

  const handleDeleteNoteView = useCallback((viewNote: { id: string }): void => {
    requestNoteDelete(viewNote.id);
  }, [requestNoteDelete]);

  const handleShareNoteView = useCallback((viewNote: { id: string }): void => {
    const draft = shareDraftForNote(viewNote.id, currentNotes, hiddenNoteIds);
    const note = currentNotes.find((candidate) => candidate.id === viewNote.id);
    if (!draft || !book || !note) return;
    const request = ++noteShareRequestRef.current;
    const foregroundAtClick = foregroundRef.current;
    void addNoteRuby(book, note, draft).then((readyDraft) => {
      if (request === noteShareRequestRef.current && bookRef.current === book && foregroundRef.current === foregroundAtClick) {
        openShare(readyDraft);
      }
    });
  }, [book, bookRef, currentNotes, foregroundRef, hiddenNoteIds, openShare]);

  useNoteEditRelease({ noteComposer, noteComposerDirtyRef, activeNoteEditContextRef });

  // ---- 书签 ----
  const { currentBookmarks, sortedBookmarks } = useBookmarkProjection({
    currentShelfId,
    shelfEntries,
    readerRef,
    spineIndex,
    book,
    deferMatch: true,
  });
  const handleToggleBookmarks = useBookmarkSidebarToggle({
    isSidebarOpen,
    sidebarSide,
    activeSidebarTab,
    handleSidebarClose,
    handleOpenBookmarks,
  });
  const {
    bookmarkCue,
    cueBookmarks,
    bookmarkPagesOpen,
    closeBookmarkPages,
    hintBookmarks,
    handleBookmarkButton,
    handleBookmarkCorner,
    addBookmark,
    removeBookmarks,
    undoBookmarkRemoval,
  } = useBookmarkRibbonActions({
    currentShelfId,
    readReaderPosition,
    currentBookmarks,
    spineIndex,
    book,
    readerRef,
    showBookmarkToast,
    setShelfEntries,
    setShelfError,
  });

  // 书签列表逐条删除也可撤销；丝带在屏上时一样先收回。
  const handleDeleteBookmark = useCallback(
    (bookmarkId: string) => removeBookmarks([bookmarkId], { animate: true }),
    [removeBookmarks],
  );
  // 缩略书页只在双页且这一屏没有变化时显示；翻页、换章、收起工具栏都关掉。
  const bookmarkPagesScreen = bookmarkPagesOpen && view === "reader"
    ? readerRef.current?.screenBookmarks?.(currentBookmarks) ?? null
    : null;
  const activeBookmarkPagesScreen = bookmarkPagesScreen?.kind === "paged" && bookmarkPagesScreen.columns === 2
    ? bookmarkPagesScreen
    : null;
  const bookmarkPagesOpenRef = useRef(bookmarkPagesOpen);
  bookmarkPagesOpenRef.current = bookmarkPagesOpen;
  const lastBookmarkPageRef = useRef(-1);
  useEffect(() => {
    lastBookmarkPageRef.current = -1;
    closeBookmarkPages();
  }, [spineIndex, view, closeBookmarkPages]);

  useEffect(() => {
    if (foreground.kind !== "none") closeBookmarkPages();
  }, [foreground.kind, closeBookmarkPages]);

  useEffect(() => {
    if (bookmarkPagesOpen && foregroundRef.current.kind === "panel") {
      closeForeground();
    }
  }, [bookmarkPagesOpen, foregroundRef, closeForeground]);

  // A17：角落点击的保护。
  // - 跳转/换章途中目标页还没显示：读不到这一屏的书签，会退回旧的切换、按加载中的位置增删。
  // - 从书签列表跳转后，落定到跳转光晕播完之前：连点多半是误触，会删掉刚跳到的书签。
  // 这两段时间角落点击一律吞掉（不增删、也不当普通点击）；跳转迟迟不落定时最多保护 8 秒。
  const bookmarkJumpRef = useRef<{ selectedAt: number; landedAt: number | null } | null>(null);
  const handleBookmarkCornerTap = useCallback((side: "left" | "right"): boolean => {
    if (navigationPendingRef.current || !readerDisplayReadyRef.current) return true;
    const jump = bookmarkJumpRef.current;
    if (jump) {
      const now = performance.now();
      const guarded = now - jump.selectedAt < BOOKMARK_JUMP_GUARD_MAX_MS &&
        (jump.landedAt === null || now - jump.landedAt < BOOKMARK_JUMP_GUARD_AFTER_LANDING_MS);
      if (guarded) return true;
      bookmarkJumpRef.current = null;
    }
    return handleBookmarkCorner(side);
  }, [handleBookmarkCorner, navigationPendingRef, readerDisplayReadyRef]);

  const handleSelectBookmark = useCallback(
    (bookmarkId: string) => {
      setPreciseTarget(null);
      latestPreciseRequestRef.current = null;
      const bookmark = currentBookmarks.find((item) => item.id === bookmarkId);
      if (!bookmark || !book) return;
      bookmarkJumpRef.current = { selectedAt: performance.now(), landedAt: null };
      // A17：触摸界面的工具栏盖在丝带上；跳转的同时收起（走原有收起动画），让跳转光晕露出来。
      if (mobileChrome) {
        setMobileMoreOpen(false);
        setReaderToolsVisible(false);
      }
      const bookmarkAnchor = toPersistedReaderAnchor({
        index: bookmark.anchorIndex,
        ratio: bookmark.anchorRatio,
        anchorTextOffset: bookmark.anchorTextOffset,
        anchorTextSnippet: bookmark.anchorTextSnippet,
        mediaAnchor: bookmark.mediaAnchor ?? null,
      });
      if (
        sameChapterRoute({
          currentSpineIndex: spineIndex,
          targetSpineIndex: bookmark.spineIndex,
          readerDisplayReady: readerDisplayReadyRef.current,
          navigationPending: navigationPendingRef.current,
        }) === "direct"
      ) {
        const snapshot = currentReaderPosition();
        const direct = readerRef.current?.navigateWithinCurrentChapter({
          readingAnchor: bookmarkAnchor
            ? {
                index: bookmarkAnchor.index,
                ratio: bookmarkAnchor.ratio,
                anchorTextOffset: bookmarkAnchor.anchorTextOffset,
                anchorTextSnippet: bookmarkAnchor.anchorTextSnippet,
              }
            : null,
          mediaAnchor: bookmarkAnchor?.mediaAnchor ?? null,
          fallbackPage: bookmark.page,
          alignment: "reading-line",
        });
        if (direct) {
          // 本章直达当场落定（目标就在这一页时不会再有新的页状态）。
          if (bookmarkJumpRef.current) bookmarkJumpRef.current.landedAt = performance.now();
          setAnchor(undefined);
          commitReaderHistorySnapshot(snapshot);
          closeForeground();
          cueBookmarks("peek", [bookmark.id]);
          return;
        }
      }
      onFlushProgressRef.current?.("chapter-switch", { force: false });
      cueBookmarks("peek", [bookmark.id]);
      captureReaderHistory(spineItemHref(book, spineIndex) ?? "");
      beginExplicitNavigation();
      setInitialAlignment("reading-line");
      setSpineIndex(bookmark.spineIndex);
      setAnchor(undefined);
      setAnchorNonce((n) => n + 1);
      setInitialPage(bookmark.page ?? 0);
      setInitialAnchor(bookmarkAnchor);
      closeForeground();
    },
    [
      currentBookmarks,
      spineIndex,
      book,
      captureReaderHistory,
      currentReaderPosition,
      commitReaderHistorySnapshot,
      closeForeground,
      cueBookmarks,
      mobileChrome,
      beginExplicitNavigation,
      latestPreciseRequestRef,
      navigationPendingRef,
      onFlushProgressRef,
      readerDisplayReadyRef,
      readerRef,
      setAnchor,
      setAnchorNonce,
      setInitialAlignment,
      setInitialAnchor,
      setInitialPage,
      setMobileMoreOpen,
      setPreciseTarget,
      setReaderToolsVisible,
      setSpineIndex,
    ],
  );

  const sidebarAnnotations = useMemo(() => ({
    sortedBookmarks,
    handleSelectBookmark,
    handleDeleteBookmark,
    sidebarNotes,
    handleNavigateNoteView,
    handleEditNoteView,
    handleDeleteNoteView,
    handleShareNoteView,
    sidebarPendingDeletes,
    undoNoteDelete,
    deletedNoteViews,
    handleRestoreDeletedNote,
  }), [
    sortedBookmarks,
    handleSelectBookmark,
    handleDeleteBookmark,
    sidebarNotes,
    handleNavigateNoteView,
    handleEditNoteView,
    handleDeleteNoteView,
    handleShareNoteView,
    sidebarPendingDeletes,
    undoNoteDelete,
    deletedNoteViews,
    handleRestoreDeletedNote,
  ]);

  const stageAnnotations = useMemo(() => ({
    visibleChapterNotes,
    visibleNotesForChapter,
    currentBookmarks,
    bookmarkCue,
    handleBookmarkCornerTap,
    currentNotes,
    hiddenNoteIds,
    highlightPreferences,
    updateHighlightPreferences,
    createHighlight,
    restyleNote,
    handleEditNote,
    requestNoteDelete,
    handleSaveNote,
  }), [
    visibleChapterNotes,
    visibleNotesForChapter,
    currentBookmarks,
    bookmarkCue,
    handleBookmarkCornerTap,
    currentNotes,
    hiddenNoteIds,
    highlightPreferences,
    updateHighlightPreferences,
    createHighlight,
    restyleNote,
    handleEditNote,
    requestNoteDelete,
    handleSaveNote,
  ]);

  const toastAnnotations = useMemo(() => ({
    showNoteUndo,
    floatingDelete,
    floatingDeletedNote,
    undoNoteDelete,
    bookmarkUndoToast,
    undoBookmarkRemoval,
    bookmarkToast,
  }), [
    showNoteUndo,
    floatingDelete,
    floatingDeletedNote,
    undoNoteDelete,
    bookmarkUndoToast,
    undoBookmarkRemoval,
    bookmarkToast,
  ]);

  return {
    sidebarAnnotations,
    stageAnnotations,
    toastAnnotations,
    currentNotes,
    highlightPreferences,
    updateHighlightPreferences,
    handleSaveNote,
    createHighlight,
    restyleNote,
    handleEditNote,
    requestNoteDelete,
    undoNoteDelete,
    hiddenNoteIds,
    visibleChapterNotes,
    visibleNotesForChapter,
    sidebarPendingDeletes,
    sidebarNotes,
    floatingDelete,
    floatingDeletedNote,
    deletedNoteViews,
    handleRestoreDeletedNote,
    handleNoteNavigate,
    handleNavigateNoteView,
    handleEditNoteView,
    handleDeleteNoteView,
    handleShareNoteView,
    currentBookmarks,
    sortedBookmarks,
    handleToggleBookmarks,
    bookmarkCue,
    bookmarkPagesOpen,
    closeBookmarkPages,
    hintBookmarks,
    handleBookmarkButton,
    addBookmark,
    removeBookmarks,
    undoBookmarkRemoval,
    handleDeleteBookmark,
    activeBookmarkPagesScreen,
    bookmarkPagesOpenRef,
    lastBookmarkPageRef,
    bookmarkJumpRef,
    handleBookmarkCornerTap,
    handleSelectBookmark,
    bookmarkToast,
    bookmarkUndoToast,
    showNoteUndo,
  };
}
