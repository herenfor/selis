import { textEncodingFromPath } from "../core/documentFormats";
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

const NON_INDEXABLE_EXT_RE = /\.(?:cbz|zip|pdf)$/i;

export interface SearchCandidateKey {
  readonly id: string;
  readonly fileName: string;
  readonly textEncoding: string;
  readonly contentHash: string;
  readonly title: string;
  readonly creator: string;
  readonly language: string;
  readonly available: boolean;
  readonly fileSize: number;
}

function isSearchCandidateEntry(entry: ShelfEntry): entry is ShelfEntry & { contentHash: string } {
  return Boolean(entry.contentHash) && !NON_INDEXABLE_EXT_RE.test(entry.fileName);
}

export function snapshotSearchCandidates(entries: readonly ShelfEntry[]): SearchCandidateKey[] {
  const candidates: SearchCandidateKey[] = [];
  for (let i = 0; i < entries.length; i++) {
    const entry = entries[i];
    if (!isSearchCandidateEntry(entry)) continue;
    candidates.push({
      id: entry.id,
      fileName: entry.fileName,
      textEncoding: textEncodingFromPath(entry.chapterPath) ?? "",
      contentHash: entry.contentHash,
      title: entry.title,
      creator: entry.creator,
      language: entry.language ?? "",
      available: entry.available !== false,
      fileSize: entry.fileSize,
    });
  }
  return candidates;
}

/** Zero-allocation structural diff against the last synced candidate snapshot. */
export function searchCandidatesMatch(
  entries: readonly ShelfEntry[],
  previous: readonly SearchCandidateKey[],
): boolean {
  let matched = 0;
  for (let i = 0; i < entries.length; i++) {
    const entry = entries[i];
    if (!isSearchCandidateEntry(entry)) continue;
    if (matched >= previous.length) return false;
    const prev = previous[matched++];
    if (
      prev.id !== entry.id ||
      prev.fileName !== entry.fileName ||
      prev.contentHash !== entry.contentHash ||
      prev.title !== entry.title ||
      prev.creator !== entry.creator ||
      prev.language !== (entry.language ?? "") ||
      prev.available !== (entry.available !== false) ||
      prev.fileSize !== entry.fileSize ||
      prev.textEncoding !== (textEncodingFromPath(entry.chapterPath) ?? "")
    ) {
      return false;
    }
  }
  return matched === previous.length;
}

export function useLibrarySearchBooks({ runtime, librarySearchRuntime, shelfEntries, txtEncodingRevision = 0 }: {
  runtime: RuntimeCapabilities; librarySearchRuntime: LibrarySearchRuntime; shelfEntries: ShelfEntry[]; txtEncodingRevision?: number;
}) {
  const lastSyncedRef = useRef<{
    runtime: LibrarySearchRuntime;
    platform: RuntimeCapabilities["platform"];
    candidates: SearchCandidateKey[];
    txtEncodingRevision: number;
  } | null>(null);

  // 全库搜索属于应用级运行时：两个 UI 入口只订阅，不以面板生命周期
  // 启停任务。书架变化只更新候选，下次状态检查/续建会精确补齐。
  useEffect(() => {
    // Another shelf's books are never index candidates; the library's set stays as it was.
    if (!activeShelfSpace().policy.libraryServices) return;
    if (
      lastSyncedRef.current?.runtime === librarySearchRuntime &&
      lastSyncedRef.current.platform === runtime.platform &&
      lastSyncedRef.current.txtEncodingRevision === txtEncodingRevision &&
      searchCandidatesMatch(shelfEntries, lastSyncedRef.current.candidates)
    ) {
      return;
    }
    const candidates = snapshotSearchCandidates(shelfEntries);
    const nativeArchive = isTauriEnv() && Boolean(getShelfStore().openArchive);
    librarySearchRuntime.setBooks(shelfEntries
      .filter(isSearchCandidateEntry)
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
        // All native platforms (Windows/Linux/macOS/Android) stream chapters on demand
        // through NativeZipSession instead of copying entire 100MB+ EPUB files over IPC.
        ...(nativeArchive
          ? { openArchiveInput: () => createShelfBookArchiveInput(entry.contentHash!, textEncodingFromPath(entry.chapterPath) || safeLocalStorage.getItem(`epub-reader:txt-encoding:${entry.id}`) || undefined) }
          : {}),
      })));
    lastSyncedRef.current = {
      runtime: librarySearchRuntime,
      platform: runtime.platform,
      candidates,
      txtEncodingRevision,
    };
  }, [librarySearchRuntime, runtime.platform, shelfEntries, txtEncodingRevision]);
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
