import { useCallback, useEffect, useRef, type Dispatch, type MutableRefObject, type SetStateAction } from "react";
import type { Book } from "../../core/types";
import type { SearchResult } from "../../core/search";
import type { ResourceServer } from "../../render/resources";
import { isIdentityTextProjection, type CompiledTextProjection } from "../../render/textProjection/compile";
import type { TextProjectionPreferences } from "../../render/textProjection/types";
import type { ChapterState } from "../../render/paginator";
import type { RuntimeCapabilities } from "../../platform/runtimeCapabilities";
import { isTauriEnv } from "./portableProgressHelpers";
import type { PreciseNavigationTarget } from "./useReaderAnnotations";
import { useReaderSearchController } from "../../ui/useReaderSearchController";
import type { SearchNavigationOutcome } from "../../ui/useReaderNavigation";
import {
  useReaderSearchView,
  useReaderSearchState,
  useReaderSearchRefs,
  useReaderSearchSession,
  useReaderSearchQuery,
  useReaderSearchPanel,
} from "../../ui/useReaderSearch";
import { useShelfSearchMode, useLibrarySearchRuntime, useLibrarySearchBooks } from "../../ui/useLibrarySearch";
import type { ShelfEntry } from "../../ui/shelf";
import type { ReaderPanelId } from "../../ui/readerForeground";
import type { ReaderHandle } from "../../ui/ReaderView";

export interface UseReaderSearchStateCoreOptions {
  readonly view: "shelf" | "reader";
  readonly readerDisplayReady: boolean;
  readonly chapterShellStatus: ChapterState["status"];
}

export function useReaderSearchStateCore({
  view,
  readerDisplayReady,
  chapterShellStatus,
}: UseReaderSearchStateCoreOptions) {
  const readerSearchView = useReaderSearchView();
  const readerSearchState = useReaderSearchState();
  const readerSearchRefs = useReaderSearchRefs();
  // 阅读器搜索只搜当前书；全库正文搜索在书架搜索框（librarySearchRuntime）。
  const { shelfSearchMode, setShelfSearchMode } = useShelfSearchMode();
  const readerPriorityBusyRef = useRef(false);
  readerPriorityBusyRef.current = view === "reader"
    && (!readerDisplayReady || chapterShellStatus === "loading" || readerSearchState.searchNavigationBusy);
  const librarySearch = useLibrarySearchRuntime(isTauriEnv, readerPriorityBusyRef);
  /** Cross-chapter search navigation settles from the chapter callbacks. */
  const searchSettleRef = useRef<((requestId: number, located: boolean) => void) | null>(null);

  return {
    readerSearchView,
    readerSearchState,
    readerSearchRefs,
    shelfSearchMode,
    setShelfSearchMode,
    readerPriorityBusyRef,
    librarySearch,
    searchSettleRef,
  };
}

export type ReaderSearchStateCore = ReturnType<typeof useReaderSearchStateCore>;

export interface UseReaderSearchSessionEffectsOptions {
  readonly core: ReaderSearchStateCore;
  readonly runtime: RuntimeCapabilities;
  readonly view: "shelf" | "reader";
  readonly book: Book | null;
  readonly server: ResourceServer | null;
  readonly shelfEntries: ShelfEntry[];
  readonly txtEncodingRevision: number;
  readonly compiledTextProjection: CompiledTextProjection | null;
}

/**
 * Preserve session -> library candidates -> query effect ordering.
 */
export function useReaderSearchSessionEffects({
  core,
  runtime,
  view,
  book,
  server,
  shelfEntries,
  txtEncodingRevision,
  compiledTextProjection,
}: UseReaderSearchSessionEffectsOptions): void {
  const readerSearchContext = {
    ...core.readerSearchState,
    ...core.readerSearchRefs,
    view,
    book,
    server,
    searchView: core.readerSearchView.searchView,
    compiledTextProjection,
  };
  useReaderSearchSession(readerSearchContext);
  useLibrarySearchBooks({
    runtime,
    librarySearchRuntime: core.librarySearch.librarySearchRuntime,
    shelfEntries,
    txtEncodingRevision,
  });
  useReaderSearchQuery(readerSearchContext);
}

export interface UseReaderSearchControllerWiringOptions {
  readonly readerRef: MutableRefObject<ReaderHandle | null>;
  readonly core: ReaderSearchStateCore;
  readonly chapterShellStatus: ChapterState["status"];
  readonly readerTextProjectionPreferences: TextProjectionPreferences;
  readonly handleSearchNavigate: (result: SearchResult) => SearchNavigationOutcome;
  readonly openPanel: (panel: ReaderPanelId) => void;
  readonly showReaderNotice: (text: string, kind?: "ok" | "warn" | "error") => void;
  readonly setPreciseTarget: Dispatch<SetStateAction<PreciseNavigationTarget | null>>;
  readonly latestPreciseRequestRef: MutableRefObject<number | null>;
}

export function useReaderSearchControllerWiring({
  readerRef,
  core,
  chapterShellStatus,
  readerTextProjectionPreferences,
  handleSearchNavigate,
  openPanel,
  showReaderNotice,
  setPreciseTarget,
  latestPreciseRequestRef,
}: UseReaderSearchControllerWiringOptions) {
  const { setSearchNavigationBusy } = core.readerSearchState;

  useEffect(() => {
    if (chapterShellStatus !== "error") return;
    setSearchNavigationBusy(false);
    setPreciseTarget(null);
    latestPreciseRequestRef.current = null;
  }, [chapterShellStatus, latestPreciseRequestRef, setPreciseTarget, setSearchNavigationBusy]);

  const {
    searchPanelRowAt,
    ensureSearchRows,
    resolveSearchIndex,
    handleSearchViewChange,
    handleSearchCancel,
    handleSearchResume,
  } = useReaderSearchPanel({
    ...core.readerSearchState,
    ...core.readerSearchRefs,
    setSearchView: core.readerSearchView.setSearchView,
  });

  const openSearchResults = useCallback(() => openPanel("search"), [openPanel]);
  const clearSearchHighlight = useCallback(() => readerRef.current?.clearSearchHighlight?.(), [readerRef]);

  return useReaderSearchController({
    ...core.readerSearchState,
    ...core.readerSearchRefs,
    searchPanelRowAt,
    ensureSearchRows,
    resolveSearchIndex,
    handleSearchViewChange,
    handleSearchCancel,
    handleSearchResume,
    searchView: core.readerSearchView.searchView,
    searchOriginsAvailable: !isIdentityTextProjection(readerTextProjectionPreferences),
    onNavigate: handleSearchNavigate,
    openResults: openSearchResults,
    clearSearchHighlight,
    showNotice: showReaderNotice,
    settleRef: core.searchSettleRef,
  });
}
