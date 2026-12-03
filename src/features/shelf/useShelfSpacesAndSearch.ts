import { useCallback, useRef, useState, type Dispatch, type MutableRefObject, type SetStateAction } from "react";
import type { useBookImport } from "../../ui/useBookImport";
import type { useBookOpen } from "../../ui/useBookOpen";
import type { RuntimeCapabilities } from "../../platform/runtimeCapabilities";
import { isTauriEnv } from "../reader-runtime/portableProgressHelpers";
import { createShelfSessionMemory } from "../../ui/ShelfView";
import { useReadingLetterHost } from "../../ui/readingLetter/useReadingLetterHost";
import { useShelfSpaces } from "../../ui/privateShelf/useShelfSpaces";
import { useExternalOpenFlow } from "../../ui/useExternalOpenFlow";
import { useLibrarySearchResults, useLibrarySearchActions, type useLibrarySearchRuntime } from "../../ui/useLibrarySearch";
import { closeReaderTab, parseReaderTabs, type ReaderTabsState } from "../../ui/readerTabs";
import { emptyOrganization, type LibraryOrganization, type ShelfScope } from "../../ui/libraryOrganization";
import { shelfSpaceStorage } from "../../ui/shelfSpaces";
import { forgetChapterCounts } from "../../ui/chapterCountCache";
import { forgetShelfPlaceLabel } from "../../ui/shelfPlaceCache";
import { uiText, type useUiText } from "../../ui/localization/UiLanguageProvider";
import type { ShelfEntry } from "../../ui/shelf";
import type { SaveFailurePrompt } from "../../ui/saveFailureExit";
import type { ActiveBookSession } from "../../ui/useBookSession";
import type { useBookImportState } from "../../ui/useBookImport";
import type { useShelfEntriesState, ShelfNotice } from "../../ui/useShelfLibrary";
import type { useProgressRuntime } from "../../ui/useProgressRuntime";

type LibrarySearchRuntimeResult = ReturnType<typeof useLibrarySearchRuntime>;
type BookImportState = ReturnType<typeof useBookImportState>;
type LibraryLoadState = ReturnType<typeof useShelfEntriesState>["libraryLoad"];
type ProgressRuntime = ReturnType<typeof useProgressRuntime>;
type UiTextFn = ReturnType<typeof useUiText>["t"];

export interface UseShelfSpacesAndSearchOptions {
  readonly runtime: RuntimeCapabilities;
  readonly view: "shelf" | "reader";
  readonly viewRef: MutableRefObject<"shelf" | "reader">;
  readonly currentShelfId: string | null;
  readonly setCurrentShelfId: Dispatch<SetStateAction<string | null>>;
  readonly shelfEntries: ShelfEntry[];
  readonly shelfEntriesRef: MutableRefObject<ShelfEntry[]>;
  readonly setShelfEntries: Dispatch<SetStateAction<ShelfEntry[]>>;
  readonly entryByContentHashRef: MutableRefObject<Map<string, ShelfEntry>>;
  readonly libraryIndexSignature: string;
  readonly setOrganization: Dispatch<SetStateAction<LibraryOrganization>>;
  readonly setShelfScope: Dispatch<SetStateAction<ShelfScope>>;
  readonly setShelfNotice: Dispatch<SetStateAction<ShelfNotice | null>>;
  readonly shelfBusy: boolean;
  readonly shelfBusyRef: MutableRefObject<boolean>;
  readonly libraryLoad: LibraryLoadState;
  readonly nativeImport: BookImportState["nativeImport"];
  readonly nativeImportRef: BookImportState["nativeImportRef"];
  readonly saveFailurePrompt: SaveFailurePrompt | null;
  readonly saveFailurePromptRef: MutableRefObject<SaveFailurePrompt | null>;
  readonly activeSessionRef: MutableRefObject<ActiveBookSession | null>;
  readonly progressRuntime: ProgressRuntime;
  readonly closeForeground: () => void;
  readonly readerTabsRef: MutableRefObject<ReaderTabsState>;
  readonly setReaderTabs: Dispatch<SetStateAction<ReaderTabsState>>;
  readonly setTabPick: (pick: null) => void;
  readonly leaveReader: ReturnType<typeof useBookOpen>["leaveReader"];
  readonly handleShelfOpen: ReturnType<typeof useBookOpen>["handleShelfOpen"];
  readonly importExternalSource: ReturnType<typeof useBookImport>["importExternalSource"];
  readonly refreshShelfProjection: () => Promise<void>;
  readonly librarySearch: LibrarySearchRuntimeResult;
  readonly setShelfSearchMode: Dispatch<SetStateAction<"metadata" | "body">>;
  readonly setSearchNavigationBusy: Dispatch<SetStateAction<boolean>>;
  readonly t: UiTextFn;
}

export function useShelfSpacesAndSearch({
  runtime,
  view,
  viewRef,
  currentShelfId,
  setCurrentShelfId,
  shelfEntries,
  shelfEntriesRef,
  setShelfEntries,
  entryByContentHashRef,
  libraryIndexSignature,
  setOrganization,
  setShelfScope,
  setShelfNotice,
  shelfBusy,
  shelfBusyRef,
  libraryLoad,
  nativeImport,
  nativeImportRef,
  saveFailurePrompt,
  saveFailurePromptRef,
  activeSessionRef,
  progressRuntime,
  closeForeground,
  readerTabsRef,
  setReaderTabs,
  setTabPick,
  leaveReader,
  handleShelfOpen,
  importExternalSource,
  refreshShelfProjection,
  librarySearch,
  setShelfSearchMode,
  setSearchNavigationBusy,
  t,
}: UseShelfSpacesAndSearchOptions) {
  const { progressWriterRef, localCheckpointsRef } = progressRuntime;

  const [shelfBackActive, setShelfBackActive] = useState(false);
  const shelfBackHandlerRef = useRef<(() => boolean) | null>(null);
  const registerShelfBackHandler = useCallback((handler: (() => boolean) | null): void => {
    shelfBackHandlerRef.current = handler;
  }, []);
  const reportShelfBackActive = useCallback((active: boolean): void => {
    setShelfBackActive(active);
  }, []);

  // ---- ER-0044 书架切换：普通书架与隐私书架（以后的多书架走同一入口） ----
  /** The library's tabs while another shelf is open; restored when it closes. */
  const libraryReaderTabsRef = useRef<ReaderTabsState | null>(null);
  /** Search/sort/status the shelf had before opening a book; one per shelf space. */
  const [shelfSessionMemory, setShelfSessionMemory] = useState(createShelfSessionMemory);
  const shelfSpaces = useShelfSpaces({
    supported: runtime.supportsPrivateShelf,
    viewRef,
    leaveReader: (leaveUnsaved) => leaveReader(leaveUnsaved),
    resetShelfView: (entering) => {
      closeForeground();
      setTabPick(null);
      if (entering === "library") {
        setReaderTabs(libraryReaderTabsRef.current ?? parseReaderTabs(null));
        libraryReaderTabsRef.current = null;
      } else {
        libraryReaderTabsRef.current ??= readerTabsRef.current;
        setReaderTabs(parseReaderTabs(null));
      }
      setShelfEntries([]);
      setOrganization(emptyOrganization);
      setShelfScope({ type: "root" });
      setShelfSessionMemory(createShelfSessionMemory());
      setShelfSearchMode("metadata");
    },
    refreshShelf: refreshShelfProjection,
    setShelfNotice,
    shelfBusyRef,
    beforeBookMove: async ({ entry, hash }) => {
      const results = await progressWriterRef.current?.flushBooks([entry.id]) ?? [];
      const failed = results.find((result) => result.status === "failed");
      if (failed?.status === "failed") throw failed.error;
      if (localCheckpointsRef.current?.peek(hash)) throw new Error(uiText("shelfMain.move.pendingProgress"));
    },
    onBookMoved: ({ entry, hash, direction }) => {
      setReaderTabs((state) => closeReaderTab(state, entry.id).state);
      setCurrentShelfId((current) => (current === entry.id ? null : current));
      setShelfEntries((previous) => previous.filter((item) => item.id !== entry.id));
      // What this shelf kept in the browser for the book must not stay behind.
      localCheckpointsRef.current?.remove(hash);
      forgetShelfPlaceLabel(hash);
      forgetChapterCounts(hash);
      const encodingKey = `epub-reader:txt-encoding:${entry.id}`;
      try {
        const encoding = shelfSpaceStorage.getItem(encodingKey);
        shelfSpaceStorage.removeItem(encodingKey);
        // A manual TXT encoding is needed to read the book, so it follows it back to the library.
        if (encoding && direction === "toLibrary") localStorage.setItem(encodingKey, encoding);
      } catch {
        /* Browser storage is best effort. */
      }
    },
  });
  const libraryServices = shelfSpaces.space.policy.libraryServices;
  const readingLetter = useReadingLetterHost({ view, libraryServices, currentShelfId, shelfEntries });
  const shelfSpacesLeaveRef = useRef(shelfSpaces.leave);
  shelfSpacesLeaveRef.current = shelfSpaces.leave;

  const externalOpen = useExternalOpenFlow({
    leaveReader,
    handleShelfOpen,
    importExternalSource,
    libraryLoad,
    shelfBusy,
    nativeImport,
    saveFailurePrompt,
    view,
    shelfEntries,
    shelfBusyRef,
    nativeImportRef,
    saveFailurePromptRef,
    viewRef,
    shelfEntriesRef,
    activeSessionRef,
    shelfSpacesLeaveRef,
    runtime,
    isTauriEnv,
    setShelfNotice,
  });

  const crossBookPanelResults = useLibrarySearchResults(
    librarySearch.librarySearchSnapshot,
    entryByContentHashRef,
    libraryIndexSignature,
  );
  const {
    handleStartLibraryIndex,
    handleCancelLibraryIndex,
    handleDeferLibraryIndex,
    handleRebuildTextIndex,
    handleClearTextIndex,
    handleShelfSearchModeChange,
    handleCorpusConcurrencyChange,
    handleLibrarySearchQueryChange,
  } = useLibrarySearchActions({
    ...librarySearch,
    setShelfSearchMode,
    setSearchNavigationBusy,
  });

  const activeLetter = view === "shelf" ? readingLetter.activeLetter : null;
  const letterTitle = activeLetter
    ? (activeLetter.kind === "annual"
        ? t("readingLetter.common.yearHeading", { year: activeLetter.year })
        : t("readingLetter.common.yearMonthHeading", { year: activeLetter.year, month: activeLetter.month ?? 1 }))
    : "";

  return {
    shelfBackActive,
    shelfBackHandlerRef,
    registerShelfBackHandler,
    reportShelfBackActive,
    shelfSessionMemory,
    shelfSpaces,
    libraryServices,
    readingLetter,
    activeLetter,
    letterTitle,
    externalOpen,
    crossBookPanelResults,
    handleStartLibraryIndex,
    handleCancelLibraryIndex,
    handleDeferLibraryIndex,
    handleRebuildTextIndex,
    handleClearTextIndex,
    handleShelfSearchModeChange,
    handleCorpusConcurrencyChange,
    handleLibrarySearchQueryChange,
  };
}
