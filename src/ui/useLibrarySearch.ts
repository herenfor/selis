import { sourceFormat, textEncodingFromPath } from "../core/documentFormats";
import { safeLocalStorage } from "../platform/safeLocalStorage";
import { useCallback, useEffect, useMemo, useRef, useState, useSyncExternalStore,
  type Dispatch, type MutableRefObject, type SetStateAction } from "react";
import { invoke } from "@tauri-apps/api/core";
import { createDefaultLibrarySearchRuntime, type LibrarySearchRuntime, type LibrarySearchSnapshot } from "../features/library-search/librarySearchRuntime";
import { detectedLogicalCores, loadCorpusConcurrencyPreference, normalizeCorpusConcurrencyPreference,
  resolveCorpusConcurrency, saveCorpusConcurrencyPreference, type CorpusConcurrencyPreference } from "../features/library-search/corpusConcurrencyPreference";
import { serveArchivePort } from "../platform/archiveWorkerBridge";
import type { RuntimeCapabilities } from "../platform/runtimeCapabilities";
import { getShelfStore, isTauriEnv, type ShelfEntry } from "./shelf";
import { activeShelfSpace } from "./shelfSpaces";
import { presentCrossBookHit, type CrossBookPanelResult } from "./crossBookSearch";
import { uiText } from "./localization/UiLanguageProvider";

/**
 * 模块级阅读器闭包工厂：严禁在 App 组件体内内联创建带词法作用域的闭包，
 * 避免 long-lived 的 LibrarySearchRuntime.books 隐式持有 App 内部的 Book / ResourceServer。
 */
function createShelfBookReader(id: string): () => Promise<Uint8Array> {
  return () => getShelfStore().readBook(id);
}

/**
 * Native Android full-library indexing input: the window owns the fixed-book
 * bridge and only transfers a bounded MessagePort to the Worker.
 */
function createShelfBookArchiveInput(id: string, textEncoding?: string): { port: MessagePort; dispose(): void } {
  const channel = new MessageChannel();
  const owner = serveArchivePort(channel.port1, id, invoke, textEncoding);
  return {
    port: channel.port2,
    dispose() {
      try {
        channel.port2.close();
      } catch {
        // Port may already be detached after transfer; owner still owns session cleanup.
      }
      owner.dispose();
    },
  };
}

export function useShelfSearchMode() {
  const [shelfSearchMode, setShelfSearchMode] = useState<"metadata" | "body">("metadata");
  return { shelfSearchMode, setShelfSearchMode };
}

export function useLibrarySearchRuntime(isTauriEnv: () => boolean, readerPriorityBusyRef: MutableRefObject<boolean>) {
  const librarySearchRuntimeRef = useRef<ReturnType<typeof createDefaultLibrarySearchRuntime> | null>(null);
  if (!librarySearchRuntimeRef.current) {
    librarySearchRuntimeRef.current = createDefaultLibrarySearchRuntime(isTauriEnv(), {
      // Index work also waits while a shelf without library services is open.
      waitUntilRunnable: async (signal) => {
        while ((readerPriorityBusyRef.current || !activeShelfSpace().policy.libraryServices) && !signal.aborted) {
          await new Promise<void>((resolve) => window.setTimeout(resolve, 50));
        }
      },
    });
  }
  const librarySearchRuntime = librarySearchRuntimeRef.current;
  const librarySearchSnapshot = useSyncExternalStore(
    librarySearchRuntime.subscribe,
    librarySearchRuntime.getSnapshot,
    librarySearchRuntime.getSnapshot,
  );
  const logicalCores = useMemo(() => detectedLogicalCores(), []);
  const [corpusConcurrencyPreference, setCorpusConcurrencyPreference] = useState(
    () => normalizeCorpusConcurrencyPreference(undefined, logicalCores),
  );
  useEffect(() => { setCorpusConcurrencyPreference(loadCorpusConcurrencyPreference(undefined, logicalCores)); }, [logicalCores]);
  const recommendedCorpusConcurrency = useMemo(
    () => resolveCorpusConcurrency({ mode: "automatic", maxConcurrency: 1 }, logicalCores),
    [logicalCores],
  );
  const effectiveCorpusConcurrency = useMemo(
    () => resolveCorpusConcurrency(corpusConcurrencyPreference, logicalCores),
    [corpusConcurrencyPreference, logicalCores],
  );
  useEffect(() => {
    librarySearchRuntime.setConcurrency(effectiveCorpusConcurrency);
  }, [effectiveCorpusConcurrency, librarySearchRuntime]);
  return useMemo(() => ({
    librarySearchRuntime,
    librarySearchSnapshot,
    logicalCores,
    corpusConcurrencyPreference,
    setCorpusConcurrencyPreference,
    recommendedCorpusConcurrency,
  }), [
    corpusConcurrencyPreference,
    librarySearchRuntime,
    librarySearchSnapshot,
    logicalCores,
    recommendedCorpusConcurrency,
  ]);
}

export function useLibrarySearchBooks({ runtime, librarySearchRuntime, shelfEntries, txtEncodingRevision = 0 }: {
  runtime: RuntimeCapabilities; librarySearchRuntime: LibrarySearchRuntime; shelfEntries: ShelfEntry[]; txtEncodingRevision?: number;
}) {
  const shelfEntriesRef = useRef(shelfEntries);
  shelfEntriesRef.current = shelfEntries;
  const lastSyncedRef = useRef<{
    runtime: LibrarySearchRuntime;
    platform: RuntimeCapabilities["platform"];
    signature: string;
    txtEncodingRevision: number;
  } | null>(null);
  const candidateSignature = useMemo(() => {
    const rows: Array<readonly [string, string, string, string, string, string, string, number, number]> = [];
    for (const entry of shelfEntries) {
      if (!entry.contentHash || /\.(?:cbz|zip|pdf)$/i.test(entry.fileName)) continue;
      rows.push([
        entry.id,
        entry.fileName,
        textEncodingFromPath(entry.chapterPath) ?? "",
        entry.contentHash,
        entry.title,
        entry.creator,
        entry.language ?? "",
        entry.available !== false ? 1 : 0,
        entry.fileSize,
      ]);
    }
    return JSON.stringify(rows);
  }, [shelfEntries]);

  // 全库搜索属于应用级运行时：两个 UI 入口只订阅，不以面板生命周期
  // 启停任务。书架变化只更新候选，下次状态检查/续建会精确补齐。
  useEffect(() => {
    // Another shelf's books are never index candidates; the library's set stays as it was.
    if (!activeShelfSpace().policy.libraryServices) return;
    if (
      lastSyncedRef.current?.runtime === librarySearchRuntime &&
      lastSyncedRef.current.platform === runtime.platform &&
      lastSyncedRef.current.signature === candidateSignature &&
      lastSyncedRef.current.txtEncodingRevision === txtEncodingRevision
    ) {
      return;
    }
    const nativeArchive = isTauriEnv() && Boolean(getShelfStore().openArchive);
    librarySearchRuntime.setBooks(shelfEntriesRef.current
      .filter((entry): entry is ShelfEntry & { contentHash: string } => Boolean(entry.contentHash) && !/\.(?:cbz|zip|pdf)$/i.test(entry.fileName))
      .map((entry) => ({
        id: entry.id,
        fileName: entry.fileName,
        textEncoding: textEncodingFromPath(entry.chapterPath) || safeLocalStorage.getItem(`epub-reader:txt-encoding:${entry.id}`) || undefined,
        contentHash: entry.contentHash,
        title: entry.title,
        creator: entry.creator,
        language: entry.language,
        available: entry.available !== false,
        fileSize: entry.fileSize,
        read: createShelfBookReader(entry.id),
        // Android reads every book through the archive channel; desktop needs it for
        // non-EPUB sources (TXT, FB2) whose raw bytes the worker cannot parse.
        ...(nativeArchive && (runtime.platform === "android" || sourceFormat(entry.fileName) !== "epub")
          ? { openArchiveInput: () => createShelfBookArchiveInput(entry.contentHash!, textEncodingFromPath(entry.chapterPath) || safeLocalStorage.getItem(`epub-reader:txt-encoding:${entry.id}`) || undefined) }
          : {}),
      })));
    lastSyncedRef.current = {
      runtime: librarySearchRuntime,
      platform: runtime.platform,
      signature: candidateSignature,
      txtEncodingRevision,
    };
  }, [librarySearchRuntime, runtime.platform, candidateSignature, txtEncodingRevision]);
}

export function useLibrarySearchResults(librarySearchSnapshot: LibrarySearchSnapshot,
  entryByContentHashRef: MutableRefObject<Map<string, ShelfEntry>>, libraryIndexSignature: string) {
  const crossBookPanelResults = useMemo<CrossBookPanelResult[]>(() =>
    librarySearchSnapshot.results.map((hit) => presentCrossBookHit(
      hit,
      librarySearchSnapshot.query,
      entryByContentHashRef.current.has(hit.contentHash) ? undefined : uiText("notice.search.unbound"),
    )), [librarySearchSnapshot.results, librarySearchSnapshot.query, libraryIndexSignature]);
  return crossBookPanelResults;
}

export function useLibrarySearchActions({ librarySearchRuntime, setSearchNavigationBusy, setShelfSearchMode,
  corpusConcurrencyPreference, setCorpusConcurrencyPreference, logicalCores,
}: {
  librarySearchRuntime: LibrarySearchRuntime;
  setSearchNavigationBusy: Dispatch<SetStateAction<boolean>>;
  setShelfSearchMode: Dispatch<SetStateAction<"metadata" | "body">>;
  corpusConcurrencyPreference: CorpusConcurrencyPreference;
  setCorpusConcurrencyPreference: Dispatch<SetStateAction<CorpusConcurrencyPreference>>;
  logicalCores: number;
}) {
  const handleStartLibraryIndex = useCallback((): void => librarySearchRuntime.startIndex(), [librarySearchRuntime]);
  const handleCancelLibraryIndex = useCallback((): void => librarySearchRuntime.cancelIndex(), [librarySearchRuntime]);
  const handleDeferLibraryIndex = useCallback((): void => librarySearchRuntime.deferIndex(), [librarySearchRuntime]);
  const handleRebuildTextIndex = useCallback((): void => librarySearchRuntime.requestRebuild(), [librarySearchRuntime]);
  const handleClearTextIndex = useCallback((): void => {
    setSearchNavigationBusy(true);
    void librarySearchRuntime.clearIndex().finally(() => setSearchNavigationBusy(false));
  }, [librarySearchRuntime]);
  const handleShelfSearchModeChange = useCallback((mode: "metadata" | "body") => {
    setShelfSearchMode(mode);
    if (mode === "body") void librarySearchRuntime.checkIndex();
  }, [setShelfSearchMode, librarySearchRuntime]);
  const handleCorpusConcurrencyChange = useCallback((mode: "automatic" | "manual", value?: number) => {
    const next = normalizeCorpusConcurrencyPreference({
      mode,
      maxConcurrency: value ?? corpusConcurrencyPreference.maxConcurrency,
    }, logicalCores);
    setCorpusConcurrencyPreference(next);
    saveCorpusConcurrencyPreference(next);
  }, [setCorpusConcurrencyPreference, corpusConcurrencyPreference, logicalCores]);
  const handleLibrarySearchQueryChange = useMemo(() => librarySearchRuntime.setQuery.bind(librarySearchRuntime), [librarySearchRuntime]);
  return { handleStartLibraryIndex, handleCancelLibraryIndex, handleDeferLibraryIndex, handleRebuildTextIndex,
    handleClearTextIndex, handleShelfSearchModeChange, handleCorpusConcurrencyChange, handleLibrarySearchQueryChange };
}
