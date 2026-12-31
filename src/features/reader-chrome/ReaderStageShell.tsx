import {
  memo,
  useCallback,
  useEffect,
  useLayoutEffect,
  useState,
  useSyncExternalStore,
  type Dispatch,
  type MutableRefObject,
  type SetStateAction,
} from "react";
import { isThemeBackgroundActiveForView } from "../../config/customThemeBackground";
import { archiveHref, resolveArchiveHref } from "../../core/archiveReferences";
import { spineIndexForEntryKey } from "../../core/book";
import { isExternalUrl, isFragmentOnly } from "../../core/paths";
import { structureIssueCount, type BookStructureReport } from "../../core/epubValidation";
import type { Book } from "../../core/types";
import type { ResourceServer } from "../../render/resources";
import type { ChapterState, FootnotePayload, SelectionContextPayload } from "../../render/paginator";
import { normalizeIllustrationLayout, normalizeTurnAnimation, type ReaderSettings } from "../../render/settings";
import type { ImageViewRequest } from "../../render/imageActivation";
import type { RuntimeCapabilities } from "../../platform/runtimeCapabilities";
import type { InteractionIdleGate } from "../reader-runtime/interactionIdleGate";
import type { ChapterShellState } from "../reader-runtime/readingProgressStore";
import { ReaderTabContainer, type KeptAliveTabSession } from "../reader-runtime/readerTabs";
import {
  isTauriEnv,
  type AppPhase,
  type ReaderHistoryPosition,
} from "../reader-runtime/portableProgressHelpers";
import type { useReaderAnnotations } from "../reader-runtime/useReaderAnnotations";
import type { useReaderDisplayPreferences } from "../reader-runtime/useReaderDisplayPreferences";
import type { useReaderChromeRuntime } from "../reader-runtime/useReaderChromeRuntime";
import type { useReaderInteractionControls } from "../reader-runtime/useReaderInteractionControls";
import { AaPopover } from "../../ui/AaPopover";
import { FontSettingsPanel } from "../../ui/FontSettingsPanel";
import { ReaderDisplaySettingsPopover } from "../../ui/ReaderDisplaySettingsPopover";
import { TextProjectionPanel } from "../../ui/textProjection/TextProjectionPanel";
import { ReaderVisualSettingsPanel } from "../../ui/visual/ReaderVisualSettingsPanel";
import { ColorAssistPanel } from "../../ui/colorAssist/ColorAssistPanel";
import { ReaderSearchPanel } from "../../ui/ReaderSearchPanel";
import { SearchNavigationBar } from "../../ui/SearchNavigationBar";
import { ImageViewer, type ImageViewerSaveNotice } from "../../ui/ImageViewer";
import { ReaderContextMenu } from "../../ui/ReaderContextMenu";
import { useByokAiReaderUi } from "../byok-ai/uiStore";
import { CrossPageSelectionOverlay } from "./CrossPageSelectionOverlay";
import { ShareSheet } from "../../ui/share/ShareSheet";
import { shareDraftForSelection } from "../../ui/share/shareDraftBuilder";
import { shareCoverUrl } from "../../ui/shelfView/cards";
import { NoteComposer } from "../../ui/NoteComposer";
import { FootnotePop } from "../../ui/FootnotePop";
import { PanelPaintWarmup, type PanelWarmStage } from "../../ui/panelPaintWarmup";
import { BookStructureWarningBanner, BookStructureWarningDialog, type useBookStructureWarning } from "../../ui/bookStructure";
import { dialogCloseMs, popoverCloseMs, subpageCloseMs, useExitPresence, useExitValue } from "../../ui/menuMotion";
import { highlightAtSelection } from "../../ui/highlightModel";
import { readSelectionSearchEngine, selectionSearchUrl } from "../../ui/selectionSearch";
import { chapterLabelForIndex } from "../../ui/useBookmarksAndNotes";
import {
  closeReaderForeground,
  openReaderPanel,
  type MenuSubview,
  type NoteComposerDraft,
  type ReaderForeground,
  type ReaderPanelId,
  type ShareDraft,
} from "../../ui/readerForeground";
import type { ReaderHandle, ReaderViewProps } from "../../ui/ReaderView";
import type { ShelfEntry } from "../../ui/shelf";
import type { RestoreTicket } from "../../ui/restoreCommitGate";
import type { useFontLibrary } from "../../ui/useFontLibrary";
import type { useReaderSettings } from "../../ui/useReaderSettings";
import type { useReaderSearchController } from "../../ui/useReaderSearchController";
import type { useReaderPlatformPreferences } from "../../ui/useReaderPlatformPreferences";
import type { useBookImport } from "../../ui/useBookImport";
import type { useReaderChapterCallbacks } from "../../ui/useReaderChapterCallbacks";
import type { ReaderLoadFeedback } from "../../ui/loadingFeedback";
import { uiText, useUiText } from "../../ui/localization/UiLanguageProvider";

type FontLibraryState = ReturnType<typeof useFontLibrary>;
type ReaderSettingsActions = ReturnType<typeof useReaderSettings>["settingsActions"];
type ReaderSearchUi = ReturnType<typeof useReaderSearchController>;
type PlatformPreferences = ReturnType<typeof useReaderPlatformPreferences>;
type BookWarningState = ReturnType<typeof useBookStructureWarning>;
type StageDisplayPrefs = ReturnType<typeof useReaderDisplayPreferences>["stageDisplayPrefs"];
type StageAnnotations = ReturnType<typeof useReaderAnnotations>["stageAnnotations"];
type ReaderChapterCallbacks = ReturnType<typeof useReaderChapterCallbacks>;
type SidebarDock = ReturnType<typeof useReaderChromeRuntime>["sidebarDock"];
type StageControls = ReturnType<typeof useReaderInteractionControls>["stageControls"];

interface ReaderSelectionMenuProps {
  readonly activeSelection: SelectionContextPayload;
  readonly closing: boolean;
  readonly touchUi: boolean;
  readonly book: Book | null;
  readonly spineIndex: number;
  readonly annotations: StageAnnotations;
  readonly setForeground: Dispatch<SetStateAction<ReaderForeground>>;
  readonly closeForeground: () => void;
  readonly openComposer: (draft: NoteComposerDraft) => void;
  readonly openShare: (draft: ShareDraft) => void;
  readonly handleExternalLink: (url: string) => void;
  readonly showReaderNotice: (text: string, kind?: "ok" | "warn" | "error") => void;
  readonly setRuntimeIssues: Dispatch<SetStateAction<string[]>>;
  readonly readerRef: MutableRefObject<ReaderHandle | null>;
}

function ReaderSelectionMenu({
  activeSelection,
  closing,
  touchUi,
  book,
  spineIndex,
  annotations,
  setForeground,
  closeForeground,
  openComposer,
  openShare,
  handleExternalLink,
  showReaderNotice,
  setRuntimeIssues,
  readerRef,
}: ReaderSelectionMenuProps) {
  const byokAi = useByokAiReaderUi();
  // 双页拼接屏上选的可能是另一章的半页：笔记按选中文字所在的章记。
  const selectedEntry = book ? spineIndexForEntryKey(book, activeSelection.chapterPath) : -1;
  const selectedIndex = selectedEntry >= 0 ? selectedEntry : spineIndex;
  const hidden = new Set(annotations.hiddenNoteIds);
  const target = highlightAtSelection(
    annotations.currentNotes.filter((note) => !hidden.has(note.id)),
    activeSelection,
    selectedIndex,
  );
  const [draggingHandle, setDraggingHandle] = useState(false);
  useEffect(() => {
    if (!activeSelection.crossPage) setDraggingHandle(false);
  }, [activeSelection.crossPage]);
  const endSelection = () => {
    setDraggingHandle(false);
    setForeground(closeReaderForeground());
    readerRef.current?.clearTextSelection();
  };
  const stepSelectionPage = (direction: 1 | -1) => {
    const result = readerRef.current?.extendSelectionPage?.(direction) ?? "no-selection";
    if (result === "boundary") {
      showReaderNotice(uiText(direction === 1 ? "readerMisc.selection.chapterEnd" : "readerMisc.selection.chapterStart"));
    } else if (result === "limit") {
      showReaderNotice(uiText("readerMisc.selection.tooLong"));
    }
  };
  const handleMoveCrossPageHandle = useCallback((hostX: number, hostY: number, commit: boolean) => {
    const updated = readerRef.current?.moveCrossPageSelectionHandle?.(hostX, hostY, commit);
    return updated?.crossPageVisual ?? null;
  }, [readerRef]);

  const showCrossPageBar = !target && Boolean(
    activeSelection.crossPage || (activeSelection.nearPageEnd && activeSelection.canExtendNext),
  );

  return (
    <>
      {activeSelection.crossPage && activeSelection.crossPageVisual && !closing && (
        <CrossPageSelectionOverlay
          visual={activeSelection.crossPageVisual}
          onMoveHandle={handleMoveCrossPageHandle}
          onDraggingChange={setDraggingHandle}
        />
      )}
      <ReaderContextMenu
        closing={closing}
        hidden={draggingHandle}
        highlight={{
        target,
        preferences: annotations.highlightPreferences,
        onHighlight: (style, color) => {
          annotations.updateHighlightPreferences({ style, color });
          void annotations.createHighlight(activeSelection, selectedIndex, { style, color });
          endSelection();
        },
        onRestyle: (note, patch) => {
          annotations.updateHighlightPreferences(patch);
          void annotations.restyleNote(note.id, patch);
        },
        onSetCustomColor: (hex) => annotations.updateHighlightPreferences({ custom: hex }),
        onEditNote: (note) => {
          void annotations.handleEditNote(note.id);
          readerRef.current?.clearTextSelection();
        },
        onDelete: (note) => {
          annotations.requestNoteDelete(note.id, "reader");
          endSelection();
        },
      }}
      selection={{
        ...activeSelection,
        text: activeSelection.selectedText,
        originalText: activeSelection.originalSelectedText,
      }}
      position={{
        x: activeSelection.rect.right + 6,
        y: activeSelection.rect.bottom + (touchUi || activeSelection.crossPage ? 36 : 10),
      }}
      anchorRect={activeSelection.bounds ?? activeSelection.rect}
      belowGap={touchUi || activeSelection.crossPage ? 36 : 10}
      aboveGap={touchUi ? 14 : 10}
      preferAboveOnTightFit={activeSelection.crossPageVisual?.handle.edge !== "start"}
      onCopy={(text) => {
        void navigator.clipboard.writeText(text).catch((error) =>
          setRuntimeIssues((issues) => [...issues, uiText("appUi.issue.copyFailed", { error: String(error) })]),
        );
        closeForeground();
        readerRef.current?.clearTextSelection();
      }}
      onCopyOriginal={(text) => {
        void navigator.clipboard.writeText(text).catch((error) =>
          setRuntimeIssues((issues) => [...issues, uiText("appUi.issue.copyOriginalFailed", { error: String(error) })]),
        );
        closeForeground();
        readerRef.current?.clearTextSelection();
      }}
      onAddNote={() => {
        openComposer({ mode: "create", selection: activeSelection, spineIndex: selectedIndex });
        readerRef.current?.clearTextSelection();
      }}
      onWebSearch={(text) => {
        const url = selectionSearchUrl(text, readSelectionSearchEngine());
        if (url) handleExternalLink(url);
        readerRef.current?.clearTextSelection();
      }}
      onExplainSelection={byokAi.ready ? (selection) => {
        const rect = activeSelection.rect;
        endSelection();
        byokAi.openExplain({ text: selection.text, spineIndex: selectedIndex, rect });
      } : undefined}
      crossPageBar={showCrossPageBar ? {
        active: Boolean(activeSelection.crossPage),
        canPrev: Boolean(activeSelection.canExtendPrev),
        canNext: Boolean(activeSelection.canExtendNext),
        onStep: stepSelectionPage,
      } : undefined}
      onShare={(_, shareTarget) => {
        const draft = shareDraftForSelection(activeSelection, selectedIndex, annotations.currentNotes, hidden, shareTarget?.id);
        if (draft.quote.trim()) openShare(draft);
        else closeForeground();
        readerRef.current?.clearTextSelection();
      }}
      onClose={endSelection}
    />
    </>
  );
}

const externalSnapshotBlockers = new Set<symbol>();
const externalSnapshotListeners = new Set<() => void>();
let externalSnapshotBlockedState = false;

function notifyExternalSnapshotBlockers(): void {
  const next = externalSnapshotBlockers.size > 0;
  if (next === externalSnapshotBlockedState) return;
  externalSnapshotBlockedState = next;
  for (const listener of externalSnapshotListeners) listener();
}

/** Register sibling reader overlays (including their exit animations) as native snapshot blockers. */
export function useRegisterReaderSnapshotBlocker(blocked: boolean): void {
  useLayoutEffect(() => {
    if (!blocked) return;
    const token = Symbol("reader-snapshot-blocker");
    externalSnapshotBlockers.add(token);
    notifyExternalSnapshotBlockers();
    return () => {
      if (externalSnapshotBlockers.delete(token)) {
        notifyExternalSnapshotBlockers();
      }
    };
  }, [blocked]);
}

function subscribeExternalSnapshotBlockers(listener: () => void): () => void {
  externalSnapshotListeners.add(listener);
  return () => {
    externalSnapshotListeners.delete(listener);
  };
}

function getExternalSnapshotBlocked(): boolean {
  return externalSnapshotBlockedState;
}

/** Reactive read of whether any sibling overlay currently blocks native viewport snapshots. */
export function useExternalReaderSnapshotBlocked(): boolean {
  return useSyncExternalStore(
    subscribeExternalSnapshotBlockers,
    getExternalSnapshotBlocked,
    getExternalSnapshotBlocked,
  );
}

export interface ReaderStageShellProps {
  readonly runtime: RuntimeCapabilities;
  readonly view: "shelf" | "reader";
  readonly hasActiveLetter: boolean;
  readonly returning?: boolean;
  readonly ready: boolean;
  readonly phase: AppPhase;
  readonly mobileChrome: boolean;
  readonly phoneChrome: boolean;
  readonly book: Book | null;
  readonly server: ResourceServer | null;
  readonly bookKey: string;
  readonly currentShelfId: string | null;
  readonly spineIndex: number;
  readonly navigation: import("../reader-navigation/navigationCommand").ChapterNavigationCommand;
  readonly initialRestoreTicket: RestoreTicket | null;
  readonly displayedOnce: boolean;
  readonly readerLoadFeedback: ReaderLoadFeedback | null;
  readonly chapterShellState: ChapterShellState;
  readonly settings: ReaderSettings;
  readonly settingsActions: ReaderSettingsActions;
  readonly sharedTabChapterSettings: ReaderViewProps["settings"];
  readonly readerChapterSettings: ReaderViewProps["settings"];
  readonly displayPrefs: StageDisplayPrefs;
  readonly stageControls: StageControls;
  readonly onPresentationChange: (patch: Partial<Pick<ReaderSettings, "columnsPerView" | "readingMode">>) => void;
  readonly onChooseBooks: ReturnType<typeof useBookImport>["handleChooseBooks"];
  readonly menuOpen: boolean;
  readonly displaySettingsOpen: boolean;
  readonly fontSettingsOpen: boolean;
  readonly searchOpen: boolean;
  readonly selectionContext: SelectionContextPayload | null;
  readonly footnote: FootnotePayload | null;
  readonly noteComposer: NoteComposerDraft | null;
  readonly shareDraft: ShareDraft | null;
  readonly bookWarning: BookWarningState;
  readonly bookWarningReport: BookStructureReport | null;
  readonly openingAa: boolean;
  readonly onPrepareAaPanel: () => void;
  readonly warming: (id: PanelWarmStage) => boolean;
  readonly onToggleLog: () => void;
  readonly logItemCount: number;
  readonly setForeground: Dispatch<SetStateAction<ReaderForeground>>;
  readonly openTransient: <K extends "selection" | "footnote">(
    kind: K,
    payload: K extends "selection" ? SelectionContextPayload : FootnotePayload,
  ) => void;
  readonly openComposer: (draft: NoteComposerDraft) => void;
  readonly openShare: (draft: ShareDraft) => void;
  readonly closePanel: (panel: ReaderPanelId) => void;
  readonly closeForeground: () => void;
  readonly requestCloseForeground: () => void;
  readonly showMenuSubview: (view: MenuSubview) => void;
  readonly fontLibrary: FontLibraryState;
  readonly fontNativeDragActive: boolean;
  readonly readerSearchUi: ReaderSearchUi;
  readonly shelfEntries: ShelfEntry[];
  readonly readerTabsVisible: boolean;
  readonly keptTabs: readonly KeptAliveTabSession[];
  readonly activeGeneration: number;
  readonly readerRef: MutableRefObject<ReaderHandle | null>;
  readonly onBindTabHandle: (tabId: string, handle: ReaderHandle | null) => void;
  readonly onBackgroundPageState: (tabId: string, state: ChapterState) => void;
  readonly onBackgroundDisplayReady: (tabId: string) => void;
  readonly sidebarDock: SidebarDock;
  readonly readerIdleGate: InteractionIdleGate;
  readonly tapRegions: PlatformPreferences["tapRegions"];
  readonly onPageState: ReaderChapterCallbacks["onPageState"];
  readonly onVisibleTargetsChange: ReaderViewProps["onVisibleTargetsChange"];
  readonly onVisibleChapterChange: ReaderChapterCallbacks["handleVisibleChapterChange"];
  readonly onReaderDisplayReady: ReaderChapterCallbacks["handleReaderDisplayReady"];
  readonly onRequestChapter: ReaderChapterCallbacks["handleRequestChapter"];
  readonly onIssues: (issues: string[]) => void;
  readonly onInternalNavigate: ReaderViewProps["onInternalLink"];
  readonly onCaptureReaderHistory: (href: string) => void;
  readonly onReaderNavigationUnresolved: ReaderChapterCallbacks["handleReaderNavigationUnresolved"];
  readonly onUserReadingPositionChange: ReaderChapterCallbacks["handleUserReadingPositionChange"];
  readonly onReaderRestoreResult: ReaderChapterCallbacks["handleReaderRestoreResult"];
  readonly onExternalLink: (rawUrl: string) => void;
  readonly onFootnoteClose: () => void;
  readonly onFootnoteAnchor: (href: string) => void;
  readonly overlayHoverRef: MutableRefObject<boolean>;
  readonly onImageActivation: (image: ImageViewRequest) => void;
  readonly imageRequest: ImageViewRequest | null;
  readonly onCloseImageOverlay: () => void;
  readonly onSaveViewerImage: (
    target: ImageViewRequest,
    context: { index: number; total: number },
  ) => Promise<ImageViewerSaveNotice | null>;
  readonly currentReaderPosition: () => ReaderHistoryPosition;
  readonly commitReaderHistorySnapshot: (snapshot: ReaderHistoryPosition) => void;
  readonly onTocNavigate: (href: string) => boolean;
  readonly onPreciseNavigationStatus: ReaderChapterCallbacks["handlePreciseNavigationStatus"];
  readonly onContentFractionSettled: ReaderViewProps["onContentFractionSettled"];
  readonly onContentFractionCancelled: ReaderViewProps["onContentFractionCancelled"];
  readonly onContentFractionFailed: ReaderViewProps["onContentFractionFailed"];
  readonly onUserProgressSample: ReaderViewProps["onUserProgressSample"];
  readonly annotations: StageAnnotations;
  readonly noteComposerDirtyRef: MutableRefObject<boolean>;
  readonly setRuntimeIssues: Dispatch<SetStateAction<string[]>>;
  readonly showReaderNotice: (text: string, kind?: "ok" | "warn" | "error") => void;
}

export const ReaderStageShell = memo(function ReaderStageShell({
  runtime,
  view,
  hasActiveLetter,
  returning = false,
  ready,
  phase,
  mobileChrome,
  phoneChrome,
  book,
  server,
  bookKey,
  currentShelfId,
  spineIndex,
  navigation,
  initialRestoreTicket,
  displayedOnce,
  readerLoadFeedback,
  chapterShellState,
  settings,
  settingsActions,
  sharedTabChapterSettings,
  readerChapterSettings,
  displayPrefs,
  stageControls,
  onPresentationChange,
  onChooseBooks,
  menuOpen,
  displaySettingsOpen,
  fontSettingsOpen,
  searchOpen,
  selectionContext,
  footnote,
  noteComposer,
  shareDraft,
  bookWarning,
  bookWarningReport,
  openingAa,
  onPrepareAaPanel,
  warming,
  onToggleLog,
  logItemCount,
  setForeground,
  openTransient,
  openComposer,
  openShare,
  closePanel,
  closeForeground,
  requestCloseForeground,
  showMenuSubview,
  fontLibrary,
  fontNativeDragActive,
  readerSearchUi,
  shelfEntries,
  readerTabsVisible,
  keptTabs,
  activeGeneration,
  readerRef,
  onBindTabHandle,
  onBackgroundPageState,
  onBackgroundDisplayReady,
  sidebarDock,
  readerIdleGate,
  tapRegions,
  onPageState,
  onVisibleTargetsChange,
  onVisibleChapterChange,
  onReaderDisplayReady,
  onRequestChapter,
  onIssues,
  onInternalNavigate,
  onCaptureReaderHistory,
  onReaderNavigationUnresolved,
  onUserReadingPositionChange,
  onReaderRestoreResult,
  onExternalLink,
  onFootnoteClose,
  onFootnoteAnchor,
  overlayHoverRef,
  onImageActivation,
  imageRequest,
  onCloseImageOverlay,
  onSaveViewerImage,
  currentReaderPosition,
  commitReaderHistorySnapshot,
  onTocNavigate,
  onPreciseNavigationStatus,
  onContentFractionSettled,
  onContentFractionCancelled,
  onContentFractionFailed,
  onUserProgressSample,
  annotations,
  noteComposerDirtyRef,
  setRuntimeIssues,
  showReaderNotice,
}: ReaderStageShellProps) {
  const { t } = useUiText();
  const byokAi = useByokAiReaderUi();
  const externalSnapshotBlocked = useExternalReaderSnapshotBlocked();

  // P2-03: 退出动效计时状态收敛至当前 memo 壳层，避免动画结束卸载时重渲染整个 App 树。
  // Leaving the reader (or during the shelf-return overlay) immediately clears transient popovers so a pinned
  // footnote cannot linger or flash above the shelf (#81).
  const suppressReaderTransient = hasActiveLetter || view !== "reader" || returning;
  const searchPresence = useExitPresence(searchOpen);
  const footnotePresence = useExitValue(footnote, popoverCloseMs, suppressReaderTransient);
  const selectionPresence = useExitValue(
    selectionContext,
    popoverCloseMs,
    suppressReaderTransient || Boolean(noteComposer || shareDraft),
  );
  const noteComposerPresence = useExitValue(noteComposer, dialogCloseMs, suppressReaderTransient);
  const shareDraftPresence = useExitValue(shareDraft, dialogCloseMs, suppressReaderTransient);

  const handleSelectionContextMenu = useCallback((payload: SelectionContextPayload | null) => {
    if (!payload) {
      setForeground((current) =>
        current.kind === "transient" && current.transient === "selection"
          ? closeReaderForeground()
          : current,
      );
      return;
    }
    openTransient("selection", payload);
  }, [openTransient, setForeground]);

  const handleOpenFootnote = useCallback(
    (payload: FootnotePayload) => openTransient("footnote", payload),
    [openTransient],
  );

  const handleFollowImageLink = useCallback((image: ImageViewRequest) => {
    // 带链接的图片：交回既有安全路由与历史路径，不直接 window.location。
    const href = image.linkHref;
    onCloseImageOverlay();
    if (!href) return;
    if (isExternalUrl(href) || href.startsWith("//")) {
      onExternalLink(href);
      return;
    }
    if (isFragmentOnly(href)) {
      const snapshot = currentReaderPosition();
      const fragment = book?.archiveReferences ? book.archiveReferences.resolve(image.chapterPath, href).anchor : href.slice(1);
      if (readerRef.current?.navigateWithinCurrentChapter({ fragment })) {
        commitReaderHistorySnapshot(snapshot);
      }
      return;
    }
    // ImageViewRequest keeps the original anchor href, which is
    // relative to its chapter. Resolve it before App routing.
    const { path: resolved, anchor: resolvedAnchor } = resolveArchiveHref(book?.archiveReferences, image.chapterPath, href);
    if (resolved) onTocNavigate(archiveHref(book?.archiveReferences, resolved, resolvedAnchor));
  }, [
    book?.archiveReferences,
    commitReaderHistorySnapshot,
    currentReaderPosition,
    onCloseImageOverlay,
    onExternalLink,
    onTocNavigate,
    readerRef,
  ]);

  const renderPlaceholder = () => (
    <div className={`placeholder ${phase.phase === "error" ? "error" : ""}`}>
      {phase.phase === "idle" && <div className="big">{t("appUi.preparingShelf")}</div>}
      {phase.phase === "loading" && <div>{t("appUi.openingFile", { name: phase.fileName })}</div>}
      {phase.phase === "error" && (
        <>
          <div className="big">{t("appUi.cannotOpen")}</div>
          <div>{phase.message}</div>
          <button onClick={() => void onChooseBooks()}>{t("appUi.chooseAgain")}</button>
        </>
      )}
    </div>
  );

  const liveMenuSubview: "display" | "fonts" | null =
    !hasActiveLetter && view === "reader" && menuOpen
      ? displaySettingsOpen
        ? "display"
        : fontSettingsOpen
          ? "fonts"
          : null
      : null;
  const menuSubviewExit = useExitValue(liveMenuSubview, subpageCloseMs);
  const menuSubviewClosing = liveMenuSubview === null && menuSubviewExit.closing;
  const activeMenuSubview =
    menuOpen || menuSubviewClosing
      ? menuSubviewExit.value
      : warming("display")
        ? "display"
        : warming("fonts")
          ? "fonts"
          : null;

  const activeBgMedia = hasActiveLetter ? undefined : displayPrefs.customThemes.activeTheme?.backgroundMedia;
  const readerBgActive = view === "reader" && isThemeBackgroundActiveForView(activeBgMedia, "reader");
  const hasPhotoBackground = readerBgActive && activeBgMedia?.kind === "image";
  const backgroundMediaKey = readerBgActive && activeBgMedia
    ? `${activeBgMedia.kind}:${activeBgMedia.presetId ?? ""}:${activeBgMedia.imageId ?? ""}:${activeBgMedia.opacity}:${activeBgMedia.blurPx}:${activeBgMedia.scrimOpacity}:${activeBgMedia.fit}:${activeBgMedia.priority ?? ""}`
    : "";
  const snapshotBlocked =
    view !== "reader" ||
    hasActiveLetter ||
    returning ||
    menuOpen ||
    menuSubviewClosing ||
    displaySettingsOpen ||
    fontSettingsOpen ||
    searchOpen ||
    searchPresence.present ||
    Boolean(selectionContext || selectionPresence.value) ||
    Boolean(footnote || footnotePresence.value) ||
    Boolean(noteComposer || noteComposerPresence.value) ||
    Boolean(shareDraft || shareDraftPresence.value) ||
    Boolean(bookWarningReport || bookWarning.banner) ||
    imageRequest !== null ||
    Boolean(readerLoadFeedback) ||
    (sidebarDock.isSidebarOpen && !sidebarDock.isDockedSidebarVisible) ||
    sidebarDock.dockExiting ||
    sidebarDock.dockResizing ||
    stageControls.toolsRevealed ||
    stageControls.searchNavVisible ||
    byokAi.explain !== null ||
    externalSnapshotBlocked;

  return (
    <>
      {!hasActiveLetter && view === "reader" && (
        <>
          {bookWarning.banner && !bookWarningReport && (
            <BookStructureWarningBanner
              count={structureIssueCount(bookWarning.banner)}
              onDetails={bookWarning.openDetails}
              onClose={bookWarning.dismissBanner}
            />
          )}
          {(menuOpen || menuSubviewClosing || warming("display") || warming("fonts")) && (
            <PanelPaintWarmup active={!menuOpen && !menuSubviewClosing}>
              {(menuOpen || menuSubviewClosing) && (
                <div
                  className={`menu-backdrop${!menuOpen && menuSubviewClosing ? " is-closing" : ""}`}
                  onClick={closeForeground}
                />
              )}
              {activeMenuSubview === "display" ? (
                <ReaderDisplaySettingsPopover
                  closing={menuSubviewClosing}
                  onBack={() => showMenuSubview("main")}
                  onSliderFocusChange={displayPrefs.setVisualSliderRow}
                >
                  <TextProjectionPanel
                    preferences={displayPrefs.textProjectionPreferences}
                    onChange={displayPrefs.updateTextProjectionPreferences}
                  />
                  <ReaderVisualSettingsPanel
                    value={displayPrefs.visualPreferences}
                    onChange={displayPrefs.updateVisualPreferences}
                    compareOriginal={displayPrefs.visualCompareOriginal}
                    onCompareOriginalChange={displayPrefs.setVisualCompareOriginal}
                    colorAssistSlot={
                      <ColorAssistPanel
                        value={displayPrefs.visualPreferences.colorAssist}
                        onChange={(colorAssist) =>
                          displayPrefs.updateVisualPreferences({ ...displayPrefs.visualPreferences, colorAssist })
                        }
                      />
                    }
                  />
                </ReaderDisplaySettingsPopover>
              ) : activeMenuSubview === "fonts" ? (
                <FontSettingsPanel
                  closing={menuSubviewClosing}
                  source={settings.fontSource}
                  customFontId={settings.customFontId}
                  customFontName={settings.customFontName}
                  forceFontOverride={settings.forceFontOverride === true}
                  onForceFontOverrideChange={settingsActions.setForceFontOverride}
                  splitHeadingFont={settings.splitHeadingFont === true}
                  headingFontSource={settings.headingFontSource}
                  headingFontId={settings.headingFontId}
                  headingFontName={settings.headingFontName}
                  onSplitHeadingFontChange={settingsActions.setSplitHeadingFont}
                  footnoteFontSource={settings.footnoteFontSource}
                  footnoteFontId={settings.footnoteFontId}
                  footnoteFontName={settings.footnoteFontName}
                  onSelectFootnoteSystem={settingsActions.selectSystemFootnoteFont}
                  onSelectFootnoteImported={settingsActions.selectImportedFootnoteFont}
                  onSelectFootnoteBook={settingsActions.selectFootnoteBookFont}
                  onSelectHeadingSystem={settingsActions.selectSystemHeadingFont}
                  onSelectHeadingBook={settingsActions.selectHeadingBookFont}
                  onSelectHeadingImported={settingsActions.selectImportedHeadingFont}
                  systemFonts={fontLibrary.systemFonts}
                  userFonts={fontLibrary.userFonts}
                  systemFontsStatus={fontLibrary.systemFontsStatus}
                  systemFontsError={fontLibrary.systemFontsError}
                  onLoadSystemFonts={() => void fontLibrary.loadSystemFonts()}
                  busy={fontLibrary.fontBusy}
                  onSelectSystem={settingsActions.selectSystemFont}
                  onSelectBook={settingsActions.selectBookFont}
                  onSelectImported={settingsActions.selectImportedFont}
                  onDelete={(id) => void fontLibrary.handleDeleteFont(id)}
                  onImport={fontLibrary.handleImportFonts}
                  nativeDragActive={fontNativeDragActive}
                  onClose={() => showMenuSubview("main")}
                />
              ) : null}
            </PanelPaintWarmup>
          )}
          {((menuOpen && !displaySettingsOpen && !fontSettingsOpen) || openingAa) && (
            <AaPopover
              key={bookKey}
              open={menuOpen && !displaySettingsOpen && !fontSettingsOpen}
              suspended={menuOpen && (displaySettingsOpen || fontSettingsOpen)}
              onPrepared={onPrepareAaPanel}
              paintWarm={warming("aa-detailed") ? "detailed" : warming("aa") ? "quick" : undefined}
              phoneLayout={phoneChrome}
              fontSize={settings.fontSizePx}
              onFontSizeChange={settingsActions.setFontSize}
              onFontDec={settingsActions.decreaseFont}
              onFontInc={settingsActions.increaseFont}
              theme={settings.theme}
              onThemeChange={displayPrefs.changeTheme}
              customThemes={displayPrefs.customThemes}
              customFontName={settings.customFontName}
              onOpenFontSettings={stageControls.openAaFonts}
              onOpenDisplaySettings={stageControls.openAaDisplay}
              displaySummary={displayPrefs.aaDisplaySummary}
              onLivePreviewChange={displayPrefs.setTypographyPreview}
              layoutStamp={chapterShellState.status === "ready" ? chapterShellState : null}
              lineHeight={settings.lineHeight}
              onLineHeightChange={settingsActions.setLineHeight}
              onResetLineHeight={settingsActions.resetLineHeight}
              fontWeight={settings.fontWeight}
              onFontWeightChange={settingsActions.setFontWeight}
              letterSpacingPx={settings.letterSpacingPx}
              onLetterSpacingChange={settingsActions.setLetterSpacing}
              wordSpacingPx={settings.wordSpacingPx}
              onWordSpacingChange={settingsActions.setWordSpacing}
              gapPx={settings.gapPx}
              spreadGapMode={settings.spreadGapMode ?? "auto"}
              onGapPxChange={settingsActions.setGap}
              onSpreadGapModeChange={settingsActions.setSpreadGapMode}
              spreadArea={chapterShellState.status === "ready" ? chapterShellState.spreadArea : undefined}
              pageMargins={settings.pageMarginsPx}
              onPageMarginsChange={settingsActions.setPageMargins}
              columnsPerView={settings.columnsPerView === 2 ? 2 : 1}
              onColumnsChange={stageControls.changeAaColumns}
              readingMode={settings.readingMode === "scroll" ? "scroll" : "paginated"}
              onReadingModeChange={stageControls.changeAaReadingMode}
              effectiveColumns={chapterShellState.status === "ready" ? chapterShellState.effectiveColumns : undefined}
              onPresentationChange={onPresentationChange}
              turnAnimation={normalizeTurnAnimation(settings.turnAnimation)}
              onTurnAnimationChange={settingsActions.setTurnAnimation}
              forceHorizontal={settings.forceHorizontal === true}
              onForceHorizontalChange={settingsActions.setForceHorizontal}
              txtIndent={settings.txtIndent === true}
              onTxtIndentChange={book?.sourceFormat === "txt" ? settingsActions.setTxtIndent : undefined}
              pageDirection={settings.pageDirection}
              onPageDirectionChange={settingsActions.setPageDirection}
              illustrationLayout={normalizeIllustrationLayout(settings.illustrationLayout)}
              onIllustrationLayoutChange={settingsActions.setIllustrationLayout}
              customCss={settings.customCss}
              onCustomCssChange={settingsActions.setCustomCss}
              onResetDefaults={displayPrefs.resetDefaults}
              onToggleLog={onToggleLog}
              issueCount={logItemCount}
              onOpenFile={stageControls.chooseBookFromAa}
              onClose={closeForeground}
            />
          )}
          {ready && (
            <>
              <SearchNavigationBar {...readerSearchUi.barProps} hidden={!stageControls.searchNavVisible}
                placement={mobileChrome ? "phone" : "desktop"} raised={stageControls.toolsRevealed} />
              {(searchPresence.present || warming("search")) && (
                <PanelPaintWarmup active={!searchPresence.present}>
                  <ReaderSearchPanel
                    ui={readerSearchUi}
                    closing={searchPresence.closing}
                    docked={!mobileChrome}
                    onClose={() => closePanel("search")}
                  />
                </PanelPaintWarmup>
              )}
            </>
          )}
          {(ready || (readerTabsVisible && keptTabs.length > 0)) && (
            <ReaderTabContainer
              keepAliveEnabled={readerTabsVisible}
              tabs={keptTabs}
              activeTabId={ready ? currentShelfId : null}
              activeBookKey={bookKey}
              activeGeneration={activeGeneration}
              activeReaderRef={readerRef}
              onBindTabHandle={onBindTabHandle}
              onBackgroundPageState={onBackgroundPageState}
              onBackgroundDisplayReady={onBackgroundDisplayReady}
              sharedViewProps={{
                dockedSide: sidebarDock.isDockedSidebarVisible ? sidebarDock.sidebarSide : null,
                resizing: sidebarDock.dockResizing,
                settings: sharedTabChapterSettings,
                textProjectionPreferences: displayPrefs.readerTextProjectionPreferences,
                textProjection: displayPrefs.compiledTextProjection,
                visualPreferences: displayPrefs.visualPreferences,
                compareOriginal: displayPrefs.visualCompareOriginal,
                userFonts: fontLibrary.renderUserFonts,
                idleGate: readerIdleGate,
                tapRegions,
              }}
              activeViewProps={ready && book && server ? {
                dockedSide: sidebarDock.isDockedSidebarVisible ? sidebarDock.sidebarSide : null,
                resizing: sidebarDock.dockResizing,
                onDockSettled: sidebarDock.finishDockRestore,
                book,
                server,
                spineIndex,
                navigation,
                settings: readerChapterSettings,
                textProjectionPreferences: displayPrefs.readerTextProjectionPreferences,
                textProjection: displayPrefs.compiledTextProjection,
                visualPreferences: displayPrefs.visualPreferences,
                compareOriginal: displayPrefs.visualCompareOriginal,
                userFonts: fontLibrary.renderUserFonts,
                notes: annotations.visibleChapterNotes,
                notesForChapter: annotations.visibleNotesForChapter,
                onSelectionContextMenu: handleSelectionContextMenu,
                onPageState,
                onVisibleTargetsChange,
                onVisibleChapterChange,
                onDisplayReady: onReaderDisplayReady,
                onRequestChapter,
                onIssues,
                onInternalLink: onInternalNavigate,
                onBeforeInternalNavigate: onCaptureReaderHistory,
                onInternalNavigationSettled: onReaderDisplayReady,
                onNavigationUnresolved: onReaderNavigationUnresolved,
                onUserReadingPositionChange,
                onRestoreResult: onReaderRestoreResult,
                onExternalLink,
                onFootnote: handleOpenFootnote,
                onFootnoteClose,
                onImageActivation,
                inputPaused: imageRequest !== null,
                livePreview: displayPrefs.typographyPreview && menuOpen,
                visualSharpenAdjusting: displayPrefs.visualSliderRow === "sharpen",
                snapshotBlocked,
                hasPhotoBackground,
                backgroundMediaKey,
                idleGate: readerIdleGate,
                onPlainTap: mobileChrome ? stageControls.handleReaderPlainTap : undefined,
                tapRegions,
                bookmarks: annotations.currentBookmarks,
                bookmarkCue: annotations.bookmarkCue,
                onBookmarkCornerTap: mobileChrome ? annotations.handleBookmarkCornerTap : undefined,
                restoreTicket: initialRestoreTicket,
                onPreciseNavigationStatus,
                onContentFractionSettled,
                onContentFractionCancelled,
                onContentFractionFailed,
                onUserProgressSample,
              } : null}
              stageOverlay={!ready ? renderPlaceholder() : null}
            />
          )}
          {ready && (
            <>
              {readerLoadFeedback?.kind === "loading" && displayedOnce && (
                <div className="reader-load-line" role="status" aria-live="polite">
                  <span className="reader-load-line-text">{readerLoadFeedback.text}</span>
                </div>
              )}
              {readerLoadFeedback && readerLoadFeedback.kind !== "loading" && (
                <div
                  className={`reader-load-feedback ${readerLoadFeedback.kind}`}
                  role={readerLoadFeedback.kind === "error" ? "alert" : "status"}
                  aria-live={readerLoadFeedback.kind === "error" ? "assertive" : "polite"}
                >
                  <span className="reader-load-feedback-text">{readerLoadFeedback.text}</span>
                </div>
              )}
              <ImageViewer
                image={imageRequest}
                onClose={onCloseImageOverlay}
                onSaveImage={onSaveViewerImage}
                visualPreferences={displayPrefs.visualPreferences}
                compareOriginal={displayPrefs.visualCompareOriginal}
                onCompareOriginalChange={displayPrefs.setVisualCompareOriginal}
                onFollowLink={handleFollowImageLink}
              />
              {selectionPresence.value && (
                <ReaderSelectionMenu
                  activeSelection={selectionPresence.value}
                  closing={selectionPresence.closing}
                  touchUi={mobileChrome}
                  book={book}
                  spineIndex={spineIndex}
                  annotations={annotations}
                  setForeground={setForeground}
                  closeForeground={closeForeground}
                  openComposer={openComposer}
                  openShare={openShare}
                  handleExternalLink={onExternalLink}
                  showReaderNotice={showReaderNotice}
                  setRuntimeIssues={setRuntimeIssues}
                  readerRef={readerRef}
                />
              )}
              {shareDraftPresence.value && book && (
                <ShareSheet
                  key={`${shareDraftPresence.value.spineIndex}:${shareDraftPresence.value.quote}`}
                  draft={shareDraftPresence.value}
                  closing={shareDraftPresence.closing}
                  book={{
                    title: book.metadata.title,
                    author: book.metadata.creator,
                    chapter: chapterLabelForIndex(book, shareDraftPresence.value.spineIndex) || undefined,
                    coverUrl: shareCoverUrl(shelfEntries.find((entry) => entry.id === currentShelfId)),
                  }}
                  surface={runtime.platform === "android" ? "android" : isTauriEnv() ? "desktop" : "browser"}
                  onClose={requestCloseForeground}
                  onNotice={showReaderNotice}
                />
              )}
              {bookWarningReport && (
                <BookStructureWarningDialog
                  report={bookWarningReport}
                  title={book?.metadata.title ?? ""}
                  dontAsk={bookWarning.dontAsk}
                  onDontAskChange={bookWarning.setDontAsk}
                  onClose={bookWarning.close}
                  onOpenLog={() => setForeground(openReaderPanel(closeReaderForeground(), "log"))}
                />
              )}
              {noteComposerPresence.value && (
                <>
                  <div className={`note-composer-backdrop${noteComposerPresence.closing ? " is-closing" : ""}`} aria-hidden="true" />
                  <NoteComposer
                    mode={noteComposerPresence.value.mode}
                    closing={noteComposerPresence.closing}
                    selectedText={noteComposerPresence.value.mode === "create"
                      ? (noteComposerPresence.value.selection.originalSelectedText ?? noteComposerPresence.value.selection.selectedText)
                      : noteComposerPresence.value.note.selectedText}
                    initialContent={noteComposerPresence.value.mode === "edit" ? noteComposerPresence.value.note.content : undefined}
                    onSave={(content) => void annotations.handleSaveNote(content)}
                    onCancel={requestCloseForeground}
                    onDirtyChange={(dirty) => { noteComposerDirtyRef.current = dirty; }}
                  />
                </>
              )}
            </>
          )}
          {!ready && !(readerTabsVisible && keptTabs.length > 0) && renderPlaceholder()}
        </>
      )}
      {!suppressReaderTransient && footnotePresence.value && (
        <FootnotePop
          text={footnotePresence.value.text}
          html={footnotePresence.value.html}
          fontFaceCss={footnotePresence.value.fontFaceCss}
          fontSizePx={settings.fontSizePx}
          fontSource={settings.footnoteFontSource}
          fontName={settings.footnoteFontName}
          importedFontUrl={fontLibrary.footnoteFontUrl}
          pinned={footnotePresence.value.pinned}
          rect={footnotePresence.value.rect}
          closing={footnotePresence.closing}
          onClose={onFootnoteClose}
          onPin={mobileChrome ? () => readerRef.current?.pinFootnote() : undefined}
          onExternalLink={onExternalLink}
          onAnchor={onFootnoteAnchor}
          onHoverChange={(over) => {
            overlayHoverRef.current = over;
            readerRef.current?.setFootnoteOverlayHover(over);
          }}
        />
      )}
    </>
  );
});
