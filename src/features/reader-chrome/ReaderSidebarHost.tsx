import { memo } from "react";
import type { Book } from "../../core/types";
import type { ReadingProgressStore } from "../reader-runtime/readingProgressStore";
import type { useReaderChromeRuntime } from "../reader-runtime/useReaderChromeRuntime";
import type { useReaderAnnotations } from "../reader-runtime/useReaderAnnotations";
import { SidebarDrawer } from "../../ui/SidebarDrawer";
import type { PanelWarmStage } from "../../ui/panelPaintWarmup";
import { useUiText } from "../../ui/localization/UiLanguageProvider";

type SidebarDockProps = ReturnType<typeof useReaderChromeRuntime>["sidebarDock"];
type SidebarAnnotationsProps = ReturnType<typeof useReaderAnnotations>["sidebarAnnotations"];

export interface ReaderSidebarHostProps {
  readonly view: "shelf" | "reader";
  readonly ready: boolean;
  readonly mobileChrome: boolean;
  readonly phoneChrome: boolean;
  readonly readerToolsVisible: boolean;
  readonly onRevealReaderTools: () => void;
  readonly sidebarDock: SidebarDockProps;
  readonly tocWarm: boolean;
  readonly onPrepareToc: () => void;
  readonly warming: (id: PanelWarmStage) => boolean;
  readonly book: Book | null;
  readonly fallbackActiveHref: string | undefined;
  readonly progressStore: ReadingProgressStore;
  readonly onNavigateToc: (href: string) => boolean;
  readonly annotations: SidebarAnnotationsProps;
}

export const ReaderSidebarHost = memo(function ReaderSidebarHost({
  view,
  ready,
  mobileChrome,
  phoneChrome,
  readerToolsVisible,
  onRevealReaderTools,
  sidebarDock,
  tocWarm,
  onPrepareToc,
  warming,
  book,
  fallbackActiveHref,
  progressStore,
  onNavigateToc,
  annotations,
}: ReaderSidebarHostProps) {
  const { t } = useUiText();

  return (
    <>
      {mobileChrome && view === "reader" && !readerToolsVisible && (
        <button
          type="button"
          className="reader-tools-reveal"
          onClick={onRevealReaderTools}
          aria-label={t("appUi.showTools")}
        >
          {t("appUi.showTools")}
        </button>
      )}
      {view === "reader" && ready && book && (
        <SidebarDrawer
          key={sidebarDock.sidebarBookKey}
          navigationMemory={sidebarDock.sidebarNavigationMemory}
          open={sidebarDock.isSidebarOpen}
          side={sidebarDock.sidebarSide}
          activeTab={sidebarDock.activeSidebarTab}
          onTabChange={sidebarDock.handleSidebarTabChange}
          mode={sidebarDock.effectiveSidebarMode}
          onModeChange={sidebarDock.handleSidebarModeChange}
          onClose={sidebarDock.handleSidebarClose}
          compact={phoneChrome}
          canDock={sidebarDock.canDockSidebar}
          autoCollapsed={(sidebarDock.autoCollapsed || sidebarDock.dockExiting) && sidebarDock.isDockedSidebar}
          resizable={sidebarDock.canResizeSidebar}
          dockWidth={sidebarDock.sidebarWidth}
          onResizeStart={sidebarDock.handleDockResizeStart}
          onResizePreview={sidebarDock.previewDockWidth}
          onResizeEnd={sidebarDock.handleDockResizeEnd}
          onResizeCancel={sidebarDock.handleDockResizeCancel}
          onResetWidth={sidebarDock.handleDockResetWidth}
          warm={tocWarm}
          onPrepared={onPrepareToc}
          paintWarm={warming("toc")}
          toc={book.toc}
          activeHref={fallbackActiveHref}
          progressStore={progressStore}
          onNavigateToc={onNavigateToc}
          bookmarks={annotations.sortedBookmarks}
          onSelectBookmark={annotations.handleSelectBookmark}
          onDeleteBookmark={annotations.handleDeleteBookmark}
          notes={annotations.sidebarNotes}
          onNavigateNote={annotations.handleNavigateNoteView}
          onEditNote={annotations.handleEditNoteView}
          onDeleteNote={annotations.handleDeleteNoteView}
          onShareNote={annotations.handleShareNoteView}
          pendingDeleteNotes={annotations.sidebarPendingDeletes}
          onUndoDeleteNote={annotations.undoNoteDelete}
          deletedNotes={annotations.deletedNoteViews}
          onRestoreDeletedNote={annotations.handleRestoreDeletedNote}
        />
      )}
    </>
  );
});
