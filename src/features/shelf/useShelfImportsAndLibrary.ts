import { useCallback, useEffect, useMemo, useRef, useState, type Dispatch, type MutableRefObject, type RefObject, type SetStateAction } from "react";
import { getCurrentWebview } from "@tauri-apps/api/webview";
import { stat as statFile } from "@tauri-apps/plugin-fs";
import { supportedBookName } from "../../core/documentFormats";
import type { BookReviewValue } from "../../core/bookReview/types";
import type { PortablePreferences } from "../../core/portableState/portable-state-types";
import type { ReaderSettings } from "../../render/settings";
import type { RuntimeCapabilities } from "../../platform/runtimeCapabilities";
import { isTauriEnv } from "../reader-runtime/portableProgressHelpers";
import { formatListKey } from "../../ui/bookFormatText";
import { isPhysicalPointInsideRect, isSupportedFontFileName } from "../../ui/fontDrop";
import { folderIdAtPhysicalPoint, partitionDroppedPaths } from "../../ui/shelfDrop";
import { liveFolderName } from "../../ui/importIntoFolder";
import { useFolderWatchTriggers } from "../../ui/folderWatch";
import {
  useShelfLibrary,
  useShelfOrganizationActions,
  useShelfDeletion,
  useShelfNoticeLifetime,
  type useShelfEntriesState,
  type useShelfNoticeState,
  type useShelfOrganizationState,
} from "../../ui/useShelfLibrary";
import { useBookImportState, useBookImport, useFolderImport, type ImportFolderTarget } from "../../ui/useBookImport";
import { useLibraryActivation } from "../../ui/useLibraryActivation";
import { useReadestImport } from "../../ui/readestImport/useReadestImport";
import { pickKoreaderSidecar } from "../../ui/koreaderImport/koreaderSidecarPicker";
import { useKoreaderImport } from "../../ui/koreaderImport/useKoreaderImport";
import { useSaveFileJob } from "../../ui/useSaveFileJob";
import { useSaveFileFlows } from "../../ui/useSaveFileFlows";
import { setCopyOnImport, useLibrarySettings } from "../../ui/librarySettings";
import { activeShelfSpace } from "../../ui/shelfSpaces";
import { getShelfStore, portableShelfStateActive, revealShelfSource, type ShelfEntry, type ShelfStore } from "../../ui/shelf";
import { bookCatalogStore, type ManualReadingStatus, type TagEditMode } from "../../ui/shelf/bookCatalogStore";
import { projectShelfProgressReadiness } from "../../ui/shelfProgressDisplay";
import { readKnownChapterProgressKeys } from "../../ui/chapterCountCache";
import type { SaveFailurePrompt } from "../../ui/saveFailureExit";
import { nativeErrorText } from "../../ui/localization/nativeErrorText";
import { uiPlural, uiText } from "../../ui/localization/UiLanguageProvider";
import type { useProgressRuntime } from "../../ui/useProgressRuntime";
import { useShelfMetadata } from "./useShelfMetadata";

/** A saved position worth resetting; a never-opened book already starts at page 1. */
function hasSavedReadingPosition(entry: ShelfEntry): boolean {
  return entry.progressPct > 0 || entry.spineIndex > 0 || entry.page > 0
    || entry.anchorIndex !== null || entry.anchorRatio !== null
    || entry.anchorTextOffset != null || entry.anchorTextSnippet != null
    || entry.mediaAnchor != null || entry.chapterPath != null;
}

function resetReadingFields(entry: ShelfEntry) {
  return {
    lastReadAtMs: entry.lastReadAtMs,
    spineIndex: entry.spineIndex,
    page: entry.page,
    progressPct: entry.progressPct,
    anchorIndex: entry.anchorIndex,
    anchorRatio: entry.anchorRatio,
    anchorTextOffset: entry.anchorTextOffset,
    anchorTextSnippet: entry.anchorTextSnippet,
    mediaAnchor: entry.mediaAnchor,
    chapterPath: entry.chapterPath,
  };
}

/** Issue 46: restart a book through the shelf store's own reset/progress path. */
async function resetShelfReadingPosition(store: ShelfStore, entry: ShelfEntry, hasCheckpoint: boolean): Promise<ShelfEntry | null> {
  if (!hasSavedReadingPosition(entry) && !hasCheckpoint) return null;
  if (store.resetProgress) return store.resetProgress(entry.id);
  return store.updateProgress(entry.id, {
    lastReadAtMs: 0,
    spineIndex: 0, page: 0, progressPct: 0,
    anchorIndex: null, anchorRatio: null, anchorTextOffset: null, anchorTextSnippet: null,
    mediaAnchor: null, chapterPath: null,
  });
}

type ShelfEntriesState = ReturnType<typeof useShelfEntriesState>;
type ShelfNoticeState = ReturnType<typeof useShelfNoticeState>;
type ShelfOrganizationState = ReturnType<typeof useShelfOrganizationState>;
type ProgressRuntime = ReturnType<typeof useProgressRuntime>;

export interface UseShelfImportsAndLibraryOptions {
  readonly runtime: RuntimeCapabilities;
  readonly view: "shelf" | "reader";
  readonly viewRef: MutableRefObject<"shelf" | "reader">;
  readonly fileInputRef: RefObject<HTMLInputElement>;
  readonly shelfState: ShelfEntriesState;
  readonly shelfNotices: ShelfNoticeState;
  readonly shelfOrganization: ShelfOrganizationState;
  readonly shelfEntriesRef: MutableRefObject<ShelfEntry[]>;
  readonly contentHashByIdRef: MutableRefObject<Map<string, string>>;
  readonly entryByContentHashRef: MutableRefObject<Map<string, ShelfEntry>>;
  readonly shelfBusyRef: MutableRefObject<boolean>;
  readonly setCurrentShelfId: Dispatch<SetStateAction<string | null>>;
  readonly settings: ReaderSettings;
  readonly uiScale: number;
  readonly applyPortablePreferences: (preferences?: PortablePreferences) => boolean;
  readonly fontSettingsOpen: boolean;
  readonly handleImportFontPaths: (paths: string[], role?: "body" | "heading" | "footnote") => Promise<void>;
  readonly setFontNativeDragActive: Dispatch<SetStateAction<boolean>>;
  readonly saveFailurePrompt: SaveFailurePrompt | null;
  readonly progressRuntime: ProgressRuntime;
  readonly persistShelfProgressRef: MutableRefObject<(explicit?: boolean) => void>;
}

export function useShelfImportsAndLibrary({
  runtime,
  view,
  viewRef,
  fileInputRef,
  shelfState,
  shelfNotices,
  shelfOrganization,
  shelfEntriesRef,
  contentHashByIdRef,
  entryByContentHashRef,
  shelfBusyRef,
  setCurrentShelfId,
  settings,
  uiScale,
  applyPortablePreferences,
  fontSettingsOpen,
  handleImportFontPaths,
  setFontNativeDragActive,
  saveFailurePrompt,
  progressRuntime,
  persistShelfProgressRef,
}: UseShelfImportsAndLibraryOptions) {
  const { shelfEntries, setShelfEntries, libraryLoad, setShelfError } = shelfState;
  const { setShelfNotice } = shelfNotices;
  const { setOrganization, organizationRef, organizationBusyRef } = shelfOrganization;
  const {
    progressWriterRef,
    progressRuntimeGateRef,
    localCheckpointsRef,
    recordLifecycleDiagnostic,
    lastRepositoryGenerationRef,
    lastNativeRecordsReadRef,
  } = progressRuntime;

  const [dragActive, setDragActive] = useState(false);
  /** Overlay text of a native file drag; names the folder the drop would file into. */
  const [dropLabel, setDropLabel] = useState("");
  /** Shelf folder card under a native EPUB drag (highlighted; the drop files into it). */
  const [dropFolderId, setDropFolderId] = useState<string | null>(null);
  /** Folder open on the shelf (sheet or folder view): a window drop files into it. */
  const importContextRef = useRef<ImportFolderTarget | null>(null);
  const handleImportContextChange = useCallback((target: ImportFolderTarget | null): void => {
    importContextRef.current = target;
  }, []);

  const bookImportState = useBookImportState();
  const handleRefreshBookMetadata = useShelfMetadata(shelfState, shelfEntriesRef, entryByContentHashRef);
  const {
    shelfBusy,
    setShelfBusy,
    shelfBusyMessage,
    setShelfBusyMessage,
    nativeImport,
    nativeImportRef,
    folderImport,
    folderImportCloseSignal,
    setFolderImportCloseSignal,
  } = bookImportState;

  // One UI-owned file job; every picker/prepare/commit generation is tracked
  // in the hook, never generated during render.
  const saveFileJob = useSaveFileJob();
  const saveFileJobStateRef = useRef(saveFileJob.state);
  saveFileJobStateRef.current = saveFileJob.state;
  const [saveFileExportSetup, setSaveFileExportSetup] = useState<{
    selectedEntries: ShelfEntry[];
  } | null>(null);
  const saveFileActive = saveFileJob.active || saveFileExportSetup !== null;
  const saveFileLaunchRef = useRef(false);
  const [lanSaveOpen, setLanSaveOpen] = useState(false);
  const [lanSaveSelection, setLanSaveSelection] = useState<ShelfEntry[]>([]);
  const lanSaveSelectionRef = useRef<ShelfEntry[]>([]);
  const lanSaveActiveRef = useRef(false);

  const {
    autoSeriesFolder,
    onAutoSeriesFolderChange,
    handleImportSources,
    handleFileInputSources,
    handleCancelNativeImport,
    handleToggleNativeImportCollapsed,
    reimportAndroidMissing,
    handleChooseBooks,
    importExternalSource,
    retryOriginalAsCopy,
    dismissOriginalRetry,
  } = useBookImport({
    importState: bookImportState,
    runtime,
    isTauriEnv,
    fileInputRef,
    shelfBusyRef,
    shelfEntriesRef,
    contentHashByIdRef,
    entryByContentHashRef,
    setShelfEntries,
    setShelfNotice,
    organizationRef,
    setOrganization,
  });

  const { resolveContentHashForEntry, handleApplyOrganization } = useShelfOrganizationActions({
    runtime,
    shelfEntriesRef,
    shelfBusyRef,
    organizationState: shelfOrganization,
    setShelfEntries,
    setShelfNotice,
  });

  const { libraryReader, organizationReader, retryLibraryLoad, refreshShelfProjection } = useShelfLibrary({
    entriesState: shelfState,
    organizationState: shelfOrganization,
    setShelfNotice,
    onListPublished(entries) {
      void (async () => {
        let repositoryGeneration: string | undefined;
        try {
          const status = await getShelfStore().runtimeStatus?.();
          repositoryGeneration = status?.repositoryGeneration;
          lastNativeRecordsReadRef.current = status?.lastRecordsRead ?? null;
          if (repositoryGeneration) lastRepositoryGenerationRef.current = repositoryGeneration;
        } catch {
          /* The list result stays authoritative; diagnostics may lack generation. */
        }
        recordLifecycleDiagnostic("startup_list", {
          stage: "list",
          result: "success",
          backend: portableShelfStateActive() ? "v3" : "legacy",
          count: entries.length,
          repositoryGeneration,
        });
      })();
    },
    onListFailed(error) {
      recordLifecycleDiagnostic("startup_list", {
        stage: "list",
        result: "failed",
        backend: portableShelfStateActive() ? "v3" : "legacy",
        errorCode: (error as { readonly code?: unknown } | null)?.code as string | undefined,
      });
    },
  });

  const { handleOpenFolderImport, closeFolderImport, handleFolderImportSettled } = useFolderImport({
    importState: bookImportState,
    shelfBusyRef,
    organizationBusyRef,
    saveFileJobStateRef,
    saveFileLaunchRef,
    lanSaveActiveRef,
    importContextRef,
    isTauriEnv,
    setShelfNotice,
    refreshShelfProjection,
  });

  const readestImport = useReadestImport({
    shelfEntriesRef,
    refreshShelfProjection,
    setShelfNotice,
    platform: runtime.platform,
    importSlotRef: nativeImportRef,
    shelfBusyRef,
  });
  const pickKoreader = useCallback(() => pickKoreaderSidecar(runtime.platform), [runtime.platform]);
  // The same save barrier as moving a book: flush its progress lane, refuse a pending local checkpoint.
  const beforeKoreaderCommit = useCallback(async ({ id, bookHash }: { id: string; bookHash: string }) => {
    const results = await progressWriterRef.current?.flushBooks([id]) ?? [];
    const failed = results.find((result) => result.status === "failed");
    if (failed?.status === "failed") throw failed.error;
    if (localCheckpointsRef.current?.peek(bookHash)) throw new Error(uiText("koreaderImport.error.pendingProgress"));
  }, [localCheckpointsRef, progressWriterRef]);
  const koreaderImport = useKoreaderImport({
    shelfEntriesRef,
    refreshShelfProjection,
    setShelfNotice,
    pickSidecar: pickKoreader,
    beforeCommit: beforeKoreaderCommit,
  });

  const {
    startBookSourceExport,
    handleOpenLanSave,
    closeLanSavePanel,
    closeSaveFileUi,
    handleSaveFileImportConfirm,
    handleLocateMissingFolder,
    handleLocateMissingFiles,
    handleSaveFileExportConfirm,
    handleLegacyImportArchive,
    handleExportArchive,
    handleImportArchive,
    lanSaveSession,
  } = useSaveFileFlows({
    tryReadestImport: readestImport.tryStart,
    runtime,
    isTauriEnv,
    settings,
    uiScale,
    saveFileJob,
    saveFileJobStateRef,
    saveFileExportSetup,
    setSaveFileExportSetup,
    saveFileLaunchRef,
    setLanSaveOpen,
    setLanSaveSelection,
    lanSaveSelectionRef,
    lanSaveActiveRef,
    nativeImportRef,
    shelfBusyRef,
    organizationBusyRef,
    shelfEntriesRef,
    organizationRef,
    setShelfBusyMessage,
    setShelfBusy,
    setShelfNotice,
    setShelfError,
    setShelfEntries,
    setOrganization,
    refreshShelfProjection,
    applyPortablePreferences,
    resolveContentHashForEntry,
    persistShelfProgressRef,
    progressWriterRef,
  });

  const librarySettings = useLibrarySettings();
  const handleCopyToLibraryChange = useCallback((copy: boolean): void => {
    void setCopyOnImport(copy);
  }, []);
  // Book paths may have switched: the next open resolves them natively again.
  const handleLibraryLocationChanged = useCallback((): void => {
    void refreshShelfProjection().catch((error: unknown) => {
      setShelfError(uiText("libraryLocation.refreshFailed", { error: nativeErrorText(error) }));
    });
  }, [refreshShelfProjection, setShelfError]);

  // ER-0042: the automatic import folder scans only from an idle shelf in the foreground.
  // A scan that adds nothing refreshes nothing; it is not a sync event either.
  const lastFolderWatchErrorRef = useRef<string | null>(null);
  useFolderWatchTriggers(
    view === "shelf" && libraryLoad.status === "ready" && !shelfBusy && nativeImport === null && !folderImport && !saveFailurePrompt
      && activeShelfSpace().policy.libraryServices,
    (outcome, manual) => {
      if (!activeShelfSpace().policy.libraryServices) return;
      if (outcome.kind === "error") {
        // The settings show the reason; the shelf says it once per reason.
        if (manual || lastFolderWatchErrorRef.current === outcome.message) return;
        lastFolderWatchErrorRef.current = outcome.message;
        setShelfNotice({ kind: "error", text: uiText("shelfSettings.watch.notice.error", { error: nativeErrorText(outcome.message) }) });
        return;
      }
      if (outcome.kind !== "result") return;
      const { imported, failed } = outcome.result.counts;
      const { unreadableDirectories } = outcome.result;
      const issueKey = failed || unreadableDirectories ? `result:${failed}:${unreadableDirectories}` : null;
      const repeated = issueKey === lastFolderWatchErrorRef.current;
      lastFolderWatchErrorRef.current = issueKey;
      if (imported > 0) {
        void refreshShelfProjection().catch((error: unknown) => {
          setShelfError(uiText("shelfSettings.watch.refreshFailed", { error: nativeErrorText(error) }));
        });
      } else if (manual || !issueKey || repeated) {
        return;
      }
      const details = [
        imported > 0 && uiPlural("shelfSettings.watch.notice", imported, { count: imported }),
        failed > 0 && uiPlural("shelfSettings.watch.failed", failed, { count: failed }),
        unreadableDirectories > 0 && uiPlural("shelfSettings.watch.unreadable", unreadableDirectories, { count: unreadableDirectories }),
      ].filter(Boolean);
      setShelfNotice({ kind: issueKey ? "warn" : "ok", text: details.join(uiText("notice.sep")) });
    },
  );

  const handleUpdateBookTags = useCallback(async (hashes: string[], mode: TagEditMode, tags: string[]) => {
    const store = getShelfStore();
    const updated = await bookCatalogStore.setTags(hashes, mode, tags, store);
    if (getShelfStore() !== store) return;
    setShelfEntries(entries => entries.map(entry => {
      const next = updated[entry.contentHash ?? entry.id];
      return next ? { ...entry, tags: next } : entry;
    }));
  }, [setShelfEntries]);

  const handleWriteBookReview = useCallback(async (id: string, review: BookReviewValue | null) => {
    const store = getShelfStore();
    if (!store.writeBookReview) {
      throw new Error(uiText("bookReview.saveFailed", { error: "book review storage unavailable" }));
    }
    const updated = await store.writeBookReview(id, review);
    if (getShelfStore() !== store) return;
    setShelfEntries(entries => entries.map(entry => {
      if (entry.id !== id) return entry;
      const next = updated ?? { ...entry, review: review ?? undefined };
      entryByContentHashRef.current.set(next.contentHash ?? next.id, next);
      return next;
    }));
    setShelfNotice({ kind: "ok", text: uiText(review ? "bookReview.saved" : "bookReview.cleared") });
  }, [entryByContentHashRef, setShelfEntries, setShelfNotice]);

  const handleUpdateBookReadingStatus = useCallback(async (hashes: string[], status: ManualReadingStatus | null) => {
    const store = getShelfStore();
    const restarted: ShelfEntry[] = [];
    if (status === "unread") {
      const targetHashes = new Set(hashes);
      for (const entry of shelfEntriesRef.current) {
        const hash = entry.contentHash ?? entry.id;
        if (!targetHashes.has(hash)) continue;
        // Restarting from the beginning keeps bookmarks, highlights and notes.
        await progressWriterRef.current?.flushBooks([entry.id]).catch(() => undefined);
        const hadCheckpoint = Boolean(localCheckpointsRef.current?.peek(hash));
        const reset = await resetShelfReadingPosition(store, entry, hadCheckpoint);
        if (hadCheckpoint) localCheckpointsRef.current?.remove(hash);
        if (reset) restarted.push(reset);
      }
    }
    const updated = await bookCatalogStore.setReadingStatus(hashes, status, store);
    if (getShelfStore() !== store) return;
    setShelfEntries(entries => entries.map(entry => {
      const reset = restarted.find(candidate => candidate.id === entry.id);
      const next = reset ? { ...entry, ...resetReadingFields(reset) } : entry;
      const hash = entry.contentHash ?? entry.id;
      return hash in updated ? { ...next, readingStatus: updated[hash] } : next;
    }));
  }, [localCheckpointsRef, progressWriterRef, setShelfEntries, shelfEntriesRef]);

  const handleRevealSource = useCallback((entry: ShelfEntry): void => {
    void revealShelfSource(entry.contentHash ?? entry.id).then((status) => {
      if (status === "missing") setShelfNotice({ kind: "warn", text: uiText("shelf.card.reveal.missing") });
    }, (error: unknown) => {
      setShelfNotice({ kind: "error", text: uiText("shelf.card.reveal.failed", { error: error instanceof Error ? error.message : String(error) }) });
    });
  }, [setShelfNotice]);

  useLibraryActivation({
    libraryReader,
    organizationReader,
    progressRuntimeGateRef,
    refreshShelfProjection,
    setShelfNotice,
  });

  useShelfNoticeLifetime(shelfNotices);

  const { handleShelfDelete, handleShelfDeleteMany } = useShelfDeletion({
    shelfBusyRef,
    nativeImportRef,
    shelfEntriesRef,
    localCheckpointsRef,
    setShelfBusyMessage,
    setShelfBusy,
    setShelfEntries,
    setCurrentShelfId,
    setShelfError,
    setShelfNotice,
    refreshOrganization: organizationReader.refresh,
  });

  // ---- 拖拽打开 ----
  // Tauri 环境：打包后 WebView2 会拦截原生拖放，HTML5 drop 事件不会触发，
  // 必须走 Tauri 原生 onDragDropEvent：只把文件路径交给 Rust 链接书库流式导入，WebView 不预读正文。
  // 纯浏览器环境：用 HTML5 事件兜底。
  useEffect(() => {
    if (!isTauriEnv()) {
      const prevent = (e: DragEvent): void => e.preventDefault();
      const drop = (e: DragEvent): void => {
        e.preventDefault();
        // 字体面板内部拖放由面板自己处理（onDrop 已 stopPropagation），
        // 这里只覆盖面板外的窗口拖放，行为与原生入口一致。
        const files = Array.from(e.dataTransfer?.files ?? []);
        const bookFiles = files.filter((f) => supportedBookName(f.name));
        const fontFiles = files.filter((f) => isSupportedFontFileName(f.name));
        if (fontFiles.length > 0 && !fontSettingsOpen) {
          setShelfNotice({ kind: "error", text: uiText("notice.font.dropHere") });
        }
        if (files.length > 0 && bookFiles.length === 0 && fontFiles.length === 0) {
          setShelfNotice({ kind: "error", text: uiText(formatListKey("notice.drop.booksOnly")) });
        }
        if (bookFiles.length > 0) {
          void handleImportSources(
            bookFiles.map((file) => ({ kind: "file" as const, file })),
            viewRef.current === "shelf" ? importContextRef.current : null,
          );
        }
      };
      window.addEventListener("dragover", prevent);
      window.addEventListener("drop", drop);
      return () => {
        window.removeEventListener("dragover", prevent);
        window.removeEventListener("drop", drop);
      };
    }
    let unlisten: (() => void) | undefined;
    let cancelled = false;
    let nativeDragHasBook = false;
    let nativeDragHasFont = false;
    let nativeDragHasOther = false;
    const isOverFontPanel = (position: { x: number; y: number }): boolean => {
      if (!fontSettingsOpen) return false;
      const panel = document.querySelector<HTMLElement>(".font-settings-panel");
      if (!panel) return false;
      return isPhysicalPointInsideRect(position, window.devicePixelRatio, panel.getBoundingClientRect());
    };
    /** Folder card under the point wins; otherwise the open folder; otherwise the shelf root. */
    const dropTargetAt = (position: { x: number; y: number }): { target: ImportFolderTarget | null; onCard: boolean } => {
      if (viewRef.current !== "shelf") return { target: null, onCard: false };
      const folderId = folderIdAtPhysicalPoint(position, window.devicePixelRatio);
      const name = folderId ? liveFolderName(organizationRef.current, folderId) : null;
      if (folderId && name !== null) return { target: { folderId, name }, onCard: true };
      return { target: importContextRef.current, onCard: false };
    };
    const clearNativeDragVisual = (): void => {
      setDragActive(false);
      setFontNativeDragActive(false);
      setDropFolderId(null);
    };
    const updateNativeDragVisual = (position: { x: number; y: number }): void => {
      const overFontPanel = isOverFontPanel(position);
      const active = !overFontPanel && (nativeDragHasBook || nativeDragHasFont || nativeDragHasOther);
      setFontNativeDragActive(overFontPanel);
      setDragActive(active);
      const { target, onCard } = active && nativeDragHasBook ? dropTargetAt(position) : { target: null, onCard: false };
      setDropFolderId(onCard && target ? target.folderId : null);
      setDropLabel(
        target ? uiText("appUi.drop.toFolder", { name: target.name })
          : nativeDragHasBook ? uiText("appUi.drop.books")
            : nativeDragHasOther ? uiText("appUi.drop.generic")
              : uiText("notice.font.dropHere"),
      );
    };
    /** A dropped non-book, non-font item: one folder opens directory import on it. */
    const openDroppedDirectory = async (paths: readonly string[], anchorTarget?: ImportFolderTarget | null): Promise<void> => {
      const directories: string[] = [];
      for (const path of paths) {
        try {
          if ((await statFile(path)).isDirectory) directories.push(path);
        } catch {
          // Unreadable here: the native directory scan checks it and explains.
          directories.push(path);
        }
      }
      if (directories.length === 0 || !activeShelfSpace().policy.libraryServices) {
        // Directory import fills the library; another shelf takes books one by one.
        setShelfNotice({
          kind: "error",
          text: uiText(formatListKey(activeShelfSpace().policy.libraryServices ? "notice.drop.unsupported" : "notice.drop.booksOnly")),
        });
      } else if (directories.length > 1) {
        setShelfNotice({ kind: "warn", text: uiText("notice.drop.oneFolder") });
      } else {
        await handleOpenFolderImport({ kind: "path", path: directories[0] }, anchorTarget);
      }
    };
    getCurrentWebview()
      .onDragDropEvent((event) => {
        const p = event.payload;
        if (p.type === "enter") {
          const dropped = partitionDroppedPaths(p.paths);
          nativeDragHasBook = dropped.books.length > 0;
          nativeDragHasFont = dropped.fonts.length > 0;
          nativeDragHasOther = dropped.others.length > 0;
          updateNativeDragVisual(p.position);
        } else if (p.type === "over") {
          updateNativeDragVisual(p.position);
        } else if (p.type === "leave") {
          nativeDragHasBook = false;
          nativeDragHasFont = false;
          nativeDragHasOther = false;
          clearNativeDragVisual();
        } else if (p.type === "drop") {
          nativeDragHasBook = false;
          nativeDragHasFont = false;
          nativeDragHasOther = false;
          clearNativeDragVisual();
          // 字体面板优先：面板内的落点只走字体链路，拖入的图书不抢读书会话。
          const overFontPanel = isOverFontPanel(p.position);
          const dropped = partitionDroppedPaths(p.paths);
          if (overFontPanel) {
            const role = document.querySelector<HTMLElement>(".font-settings-panel")?.dataset.fontRole;
            void handleImportFontPaths(p.paths, role === "footnote" || role === "heading" ? role : "body");
            if (dropped.books.length > 0) {
              setShelfNotice({ kind: "error", text: uiText("notice.font.dropUnsupported") });
            }
            return;
          }
          if (dropped.books.length > 0) {
            // Mixed with folders: only the book files are imported; a folder is dropped on its own.
            if (dropped.fonts.length > 0) {
              setShelfNotice({ kind: "error", text: uiText("notice.font.dropHere") });
            }
            void handleImportSources(
              dropped.books.map((path) => ({
                kind: "path" as const,
                path,
                name: path.split(/[\\/]/).pop() || "book.epub",
              })),
              dropTargetAt(p.position).target,
            );
          } else if (dropped.others.length > 0) {
            void openDroppedDirectory(dropped.others, dropTargetAt(p.position).target);
          } else if (dropped.fonts.length > 0) {
            setShelfNotice({ kind: "error", text: uiText("notice.font.dropHere") });
          }
        }
      })
      .then((u) => {
        // 注册期间 effect 已清理时立即退订，避免字体面板开关留下重复监听。
        if (cancelled) u();
        else unlisten = u;
      })
      .catch((error) => {
        console.error("原生拖放监听注册失败，字体面板仍可用导入按钮", error);
        setShelfNotice({ kind: "error", text: uiText("notice.font.dropUnavailable") });
      });
    return () => {
      cancelled = true;
      unlisten?.();
    };
  }, [
    fontSettingsOpen,
    handleImportFontPaths,
    handleImportSources,
    handleOpenFolderImport,
    organizationRef,
    setFontNativeDragActive,
    setShelfNotice,
    viewRef,
  ]);

  const shelfDisplayEntries = useMemo(
    () => (view === "shelf"
      ? projectShelfProgressReadiness(shelfEntries, readKnownChapterProgressKeys())
      : shelfEntries),
    [view, shelfEntries],
  );

  const importActive = nativeImport !== null || folderImport !== null;
  const workspaceLibrary = useMemo(() => ({
    shelfDisplayEntries,
    handleRefreshBookMetadata,
    autoSeriesFolder,
    onAutoSeriesFolderChange,
    handleUpdateBookTags,
    handleWriteBookReview,
    handleUpdateBookReadingStatus,
    handleApplyOrganization,
    shelfBusy,
    importActive,
    handleOpenFolderImport,
    saveFileActive,
    lanTransferActive: lanSaveSession.active,
    librarySettings,
    handleCopyToLibraryChange,
    handleLibraryLocationChanged,
    handleOpenLanSave,
    retryLibraryLoad,
    handleChooseBooks,
    handleImportContextChange,
    dropFolderId,
    handleShelfDelete,
    handleShelfDeleteMany,
    handleExportArchive,
    startBookSourceExport,
    handleRevealSource,
    handleImportArchive,
    startKoreaderImport: koreaderImport.start,
    openReadestImport: readestImport.open,
    handleLegacyImportArchive,
  }), [
    shelfDisplayEntries,
    handleRefreshBookMetadata,
    autoSeriesFolder,
    onAutoSeriesFolderChange,
    handleUpdateBookTags,
    handleWriteBookReview,
    handleUpdateBookReadingStatus,
    handleApplyOrganization,
    shelfBusy,
    importActive,
    handleOpenFolderImport,
    saveFileActive,
    lanSaveSession.active,
    librarySettings,
    handleCopyToLibraryChange,
    handleLibraryLocationChanged,
    handleOpenLanSave,
    retryLibraryLoad,
    handleChooseBooks,
    handleImportContextChange,
    dropFolderId,
    handleShelfDelete,
    handleShelfDeleteMany,
    handleExportArchive,
    startBookSourceExport,
    handleRevealSource,
    handleImportArchive,
    koreaderImport.start,
    readestImport.open,
    handleLegacyImportArchive,
  ]);

  const transferFlows = useMemo(() => ({
    saveFileExportSetup,
    setSaveFileExportSetup,
    handleSaveFileExportConfirm,
    saveFileJobState: saveFileJob.state,
    closeSaveFileUi,
    handleSaveFileImportConfirm,
    handleLocateMissingFolder,
    handleLocateMissingFiles,
    readestImport,
    koreaderImport,
    lanSaveOpen,
    lanSaveSession,
    lanSaveSelection,
    closeLanSavePanel,
    folderImport,
    folderImportCloseSignal,
    handleFolderImportSettled,
    closeFolderImport,
    handleChooseBooks,
    librarySettings,
    handleCopyToLibraryChange,
    nativeImport,
    handleToggleNativeImportCollapsed,
    handleCancelNativeImport,
    shelfBusy,
    shelfBusyMessage,
    handleFileInputSources,
    originalRetry: bookImportState.originalRetry,
    retryOriginalAsCopy,
    dismissOriginalRetry,
  }), [
    saveFileExportSetup,
    handleSaveFileExportConfirm,
    saveFileJob.state,
    closeSaveFileUi,
    handleSaveFileImportConfirm,
    handleLocateMissingFolder,
    handleLocateMissingFiles,
    readestImport,
    koreaderImport,
    lanSaveOpen,
    lanSaveSession,
    lanSaveSelection,
    closeLanSavePanel,
    folderImport,
    folderImportCloseSignal,
    handleFolderImportSettled,
    closeFolderImport,
    handleChooseBooks,
    librarySettings,
    handleCopyToLibraryChange,
    nativeImport,
    handleToggleNativeImportCollapsed,
    handleCancelNativeImport,
    shelfBusy,
    shelfBusyMessage,
    handleFileInputSources,
    bookImportState.originalRetry,
    retryOriginalAsCopy,
    dismissOriginalRetry,
  ]);

  return {
    workspaceLibrary,
    transferFlows,
    dragActive,
    dropLabel,
    dropFolderId,
    handleImportContextChange,
    bookImportState,
    shelfBusy,
    setShelfBusy,
    shelfBusyMessage,
    setShelfBusyMessage,
    nativeImport,
    nativeImportRef,
    folderImport,
    folderImportCloseSignal,
    setFolderImportCloseSignal,
    saveFileJob,
    saveFileExportSetup,
    setSaveFileExportSetup,
    saveFileActive,
    lanSaveOpen,
    setLanSaveOpen,
    lanSaveSelection,
    lanSaveSession,
    handleFileInputSources,
    handleCancelNativeImport,
    handleToggleNativeImportCollapsed,
    reimportAndroidMissing,
    handleChooseBooks,
    importExternalSource,
    retryOriginalAsCopy,
    dismissOriginalRetry,
    handleApplyOrganization,
    retryLibraryLoad,
    refreshShelfProjection,
    handleOpenFolderImport,
    closeFolderImport,
    handleFolderImportSettled,
    readestImport,
    koreaderImport,
    startBookSourceExport,
    handleOpenLanSave,
    closeLanSavePanel,
    closeSaveFileUi,
    handleSaveFileImportConfirm,
    handleSaveFileExportConfirm,
    handleLegacyImportArchive,
    handleExportArchive,
    handleImportArchive,
    librarySettings,
    handleCopyToLibraryChange,
    handleLibraryLocationChanged,
    handleRevealSource,
    handleWriteBookReview,
    handleShelfDelete,
    handleShelfDeleteMany,
    shelfDisplayEntries,
  };
}
