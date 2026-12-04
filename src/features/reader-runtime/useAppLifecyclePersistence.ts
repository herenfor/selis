import { useCallback, useEffect, useRef, type Dispatch, type MutableRefObject, type SetStateAction } from "react";
import { getCurrentWindow } from "@tauri-apps/api/window";
import type { Stamp } from "../../core/portableState/portable-register-core";
import type { ImageViewRequest } from "../../render/imageActivation";
import type { RuntimeCapabilities } from "../../platform/runtimeCapabilities";
import { useAndroidBack } from "../../platform/useAndroidBack";
import type { ProgressFlushReason } from "./readingProgressStore";
import type { PortableProgressChoiceCandidate } from "./portableProgressHelpers";
import { registerAppUpdateSaveGate, startAppUpdates } from "../../ui/appUpdate/appUpdateStore";
import { useShelfExitBack } from "../../ui/useShelfExitBack";
import { releaseUnsavedLane, type SaveFailurePrompt } from "../../ui/saveFailureExit";
import { getShelfStore } from "../../ui/shelf";
import { uiText } from "../../ui/localization/UiLanguageProvider";
import type { ResponsiveEnvironment } from "../../ui/responsiveEnvironment";
import type { ReaderForeground } from "../../ui/readerForeground";
import type { useProgressRuntime } from "../../ui/useProgressRuntime";
import type { ProgressLease } from "../../ui/portableState/ownedProgressSessions";
import type { ShelfNotice } from "../../ui/useShelfLibrary";
import type { useReadingLetterHost } from "../../ui/readingLetter/useReadingLetterHost";
import type { useBookOpen } from "../../ui/useBookOpen";

type ProgressRuntime = ReturnType<typeof useProgressRuntime>;
type ReadingLetterHost = ReturnType<typeof useReadingLetterHost>;

export interface UseAppLifecyclePersistenceOptions {
  readonly runtime: RuntimeCapabilities;
  readonly responsive: ResponsiveEnvironment;
  readonly view: "shelf" | "reader";
  readonly viewRef: MutableRefObject<"shelf" | "reader">;
  readonly foreground: ReaderForeground;
  readonly foregroundRef: MutableRefObject<ReaderForeground>;
  readonly isSidebarOpen: boolean;
  readonly imageRequest: ImageViewRequest | null;
  readonly imageRequestRef: MutableRefObject<ImageViewRequest | null>;
  readonly mobileMoreOpen: boolean;
  readonly setMobileMoreOpen: Dispatch<SetStateAction<boolean>>;
  readonly shelfBackActive: boolean;
  readonly shelfBackHandlerRef: MutableRefObject<(() => boolean) | null>;
  readonly folderImport: unknown;
  readonly setFolderImportCloseSignal: Dispatch<SetStateAction<number>>;
  readonly lanSaveOpen: boolean;
  readonly setLanSaveOpen: Dispatch<SetStateAction<boolean>>;
  readonly lanSaveSessionActive: boolean;
  readonly closeLanSavePanel: () => void;
  readonly saveFileActive: boolean;
  readonly saveFileExportSetup: unknown;
  readonly saveFileJobActive: boolean;
  readonly closeSaveFileUi: () => Promise<void>;
  readonly closeImageOverlay: () => void;
  readonly requestCloseCurrentSurface: () => void;
  readonly handleBackToShelf: () => void;
  readonly leaveReader: ReturnType<typeof useBookOpen>["leaveReader"];
  readonly closeReaderTabById: (id: string, leaveUnsaved?: boolean) => void;
  readonly readingLetter: ReadingLetterHost;
  readonly saveFailurePrompt: SaveFailurePrompt | null;
  readonly setSaveFailurePrompt: Dispatch<SetStateAction<SaveFailurePrompt | null>>;
  readonly saveFailurePromptRef: MutableRefObject<SaveFailurePrompt | null>;
  readonly setProgressChoice: Dispatch<SetStateAction<{
    title: string;
    candidates: readonly PortableProgressChoiceCandidate[];
  } | null>>;
  readonly progressChoiceResolverRef: MutableRefObject<((stamp: Stamp | null) => void) | null>;
  readonly setLocalCheckpointConflict: Dispatch<SetStateAction<{
    title: string;
    hasSynced: boolean;
  } | null>>;
  readonly localCheckpointResolverRef: MutableRefObject<((choice: "local" | "synced" | null) => void) | null>;
  readonly flushReaderSettingsRef: MutableRefObject<() => void>;
  readonly flushVisualPreferencesRef: MutableRefObject<() => void>;
  readonly onFlushProgressRef: MutableRefObject<
    ((reason: ProgressFlushReason, options?: { readonly force?: boolean }) => void) | null
  >;
  readonly persistShelfProgressRef: MutableRefObject<(explicit?: boolean) => void>;
  readonly persistChapterCountCache: () => void;
  readonly keptProgressLeases: () => readonly ProgressLease[];
  readonly progressRuntime: ProgressRuntime;
  readonly setShelfNotice: Dispatch<SetStateAction<ShelfNotice | null>>;
  readonly setReaderNotice: Dispatch<SetStateAction<{ kind: "ok" | "warn" | "error"; text: string } | null>>;
}

export function useAppLifecyclePersistence({
  runtime,
  responsive,
  view,
  viewRef,
  foreground,
  foregroundRef,
  isSidebarOpen,
  imageRequest,
  imageRequestRef,
  mobileMoreOpen,
  setMobileMoreOpen,
  shelfBackActive,
  shelfBackHandlerRef,
  folderImport,
  setFolderImportCloseSignal,
  lanSaveOpen,
  setLanSaveOpen,
  lanSaveSessionActive,
  closeLanSavePanel,
  saveFileActive,
  saveFileExportSetup,
  saveFileJobActive,
  closeSaveFileUi,
  closeImageOverlay,
  requestCloseCurrentSurface,
  handleBackToShelf,
  leaveReader,
  closeReaderTabById,
  readingLetter,
  saveFailurePrompt,
  setSaveFailurePrompt,
  saveFailurePromptRef,
  setProgressChoice,
  progressChoiceResolverRef,
  setLocalCheckpointConflict,
  localCheckpointResolverRef,
  flushReaderSettingsRef,
  flushVisualPreferencesRef,
  onFlushProgressRef,
  persistShelfProgressRef,
  persistChapterCountCache,
  keptProgressLeases,
  progressRuntime,
  setShelfNotice,
  setReaderNotice,
}: UseAppLifecyclePersistenceOptions) {
  const windowCloseRef = useRef<((leaveUnsaved: boolean) => Promise<void>) | null>(null);

  const lifecycleLatestRef = useRef({
    runtime,
    viewRef,
    flushReaderSettingsRef,
    flushVisualPreferencesRef,
    onFlushProgressRef,
    persistShelfProgressRef,
    persistChapterCountCache,
    keptProgressLeases,
    progressRuntime,
    saveFailurePromptRef,
    setSaveFailurePrompt,
    setShelfNotice,
    setReaderNotice,
  });
  lifecycleLatestRef.current = {
    runtime,
    viewRef,
    flushReaderSettingsRef,
    flushVisualPreferencesRef,
    onFlushProgressRef,
    persistShelfProgressRef,
    persistChapterCountCache,
    keptProgressLeases,
    progressRuntime,
    saveFailurePromptRef,
    setSaveFailurePrompt,
    setShelfNotice,
    setReaderNotice,
  };

  // 切到后台或 pagehide 时立即同步冲刷未提交进度；Tauri 关闭窗口时等待最后位置落盘后再销毁窗口。
  useEffect(() => {
    const flushForHide = (reason: "visibility-hidden" | "pagehide", stage: string): void => {
      const latest = lifecycleLatestRef.current;
      latest.flushReaderSettingsRef.current();
      latest.flushVisualPreferencesRef.current();
      latest.onFlushProgressRef.current?.(reason, { force: true });
      latest.persistChapterCountCache();
      latest.progressRuntime.recordLifecycleDiagnostic("hidden", { stage, result: "best-effort" });
      const activeLease = latest.progressRuntime.activeProgressLeaseRef.current;
      const leasesToFlush = new Set(latest.keptProgressLeases());
      if (activeLease) leasesToFlush.add(activeLease);
      for (const lease of leasesToFlush) {
        // Best effort once; freezing may leave the task to finish later.
        void latest.progressRuntime.progressWriterRef.current?.flush(lease).catch(() => {
          /* 返回前台后再由真实写入/检查报告，而非无限重试。 */
        });
      }
    };
    const onPageHide = (): void => {
      flushForHide("pagehide", "pagehide");
    };
    const onVisibilityChange = (): void => {
      if (document.visibilityState === "hidden") {
        flushForHide("visibility-hidden", "visibility-hidden");
        return;
      }
      // visible: invalidate cached readiness, recover explicitly outside the
      // gate race, then perform one real read-only check.
      void (async () => {
        const latest = lifecycleLatestRef.current;
        const gate = latest.progressRuntime.progressRuntimeGateRef.current;
        if (!gate) return;
        gate.invalidate();
        latest.progressRuntime.recordLifecycleDiagnostic("visible", { stage: "check-before", result: "begin" });
        try {
          const status = await latest.progressRuntime.ensureProgressRuntimeReady();
          latest.progressRuntime.recordLifecycleDiagnostic("visible", {
            stage: "check-after",
            result: "ready",
            repositoryGeneration: status.repositoryGeneration,
          });
          const leasesToRebind = new Set(latest.keptProgressLeases());
          if (latest.progressRuntime.activeProgressLeaseRef.current) {
            leasesToRebind.add(latest.progressRuntime.activeProgressLeaseRef.current);
          }
          if (leasesToRebind.size === 0) return;
          const store = getShelfStore();
          for (const lease of leasesToRebind) {
            const currentGeneration = store.progressSessionRepositoryGeneration?.(lease);
            if (currentGeneration !== undefined && currentGeneration !== status.repositoryGeneration) {
              await store.rebindProgressSession?.(lease);
            }
          }
        } catch (error) {
          lifecycleLatestRef.current.progressRuntime.recordLifecycleDiagnostic("visible", {
            stage: "check-after",
            result: "failed",
            errorCode: (error as { readonly code?: unknown } | null)?.code as string | undefined,
          });
          lifecycleLatestRef.current.setReaderNotice({
            kind: "warn",
            text: uiText("notice.service.unavailable", { error: String(error) }),
          });
        }
      })();
    };
    document.addEventListener("visibilitychange", onVisibilityChange);
    window.addEventListener("pagehide", onPageHide);
    if (!lifecycleLatestRef.current.runtime.hasDesktopWindowChrome) {
      return () => {
        document.removeEventListener("visibilitychange", onVisibilityChange);
        window.removeEventListener("pagehide", onPageHide);
      };
    }

    let unlisten: (() => void) | undefined;
    let closing = false;
    const appWindow = getCurrentWindow();
    const closeWindow = async (leaveUnsaved: boolean): Promise<void> => {
      if (closing) return;
      closing = true;
      const latest = lifecycleLatestRef.current;
      latest.flushReaderSettingsRef.current();
      latest.flushVisualPreferencesRef.current();
      latest.persistShelfProgressRef.current(true);
      latest.persistChapterCountCache();
      try {
        // Deliberate full flush at real window exit; report failed lanes.
        const writer = latest.progressRuntime.progressWriterRef.current;
        const results = await writer?.flushBooks() ?? [];
        const failures = results.filter((result) => result.status === "failed");
        if (failures.length > 0) {
          const first = failures[0];
          if (!leaveUnsaved && first.status === "failed") throw first.error;
          // Explicit "close anyway": hand failed lanes to local checkpoints
          // where possible; closing never waits on that succeeding.
          for (const failure of failures) {
            releaseUnsavedLane(writer!, failure.lease, latest.progressRuntime.retainUnsavedSample(failure.lease));
          }
          latest.progressRuntime.recordLifecycleDiagnostic("window_close", {
            stage: "save",
            result: "left-unsaved",
            count: failures.length,
          });
        }
        await appWindow.destroy();
      } catch (error) {
        closing = false;
        lifecycleLatestRef.current.setSaveFailurePrompt({ kind: "window", error: String(error) });
      }
    };
    windowCloseRef.current = closeWindow;
    void appWindow
      .onCloseRequested(async (event) => {
        // Every request stays intercepted until our save/choice path destroys
        // the window, including repeated requests during an in-flight save.
        event.preventDefault();
        if (closing) return;
        // A repeated close request while the choice is on screen keeps the
        // same choice instead of silently retrying or closing.
        if (lifecycleLatestRef.current.saveFailurePromptRef.current?.kind === "window") return;
        await closeWindow(false);
      })
      .then((stop) => {
        unlisten = stop;
      })
      .catch(() => {
        /* 非桌面窗口或关闭监听不可用时，仍保留逐页写入与 visibility flush。 */
      });
    return () => {
      document.removeEventListener("visibilitychange", onVisibilityChange);
      window.removeEventListener("pagehide", onPageHide);
      windowCloseRef.current = null;
      unlisten?.();
    };
  }, []);

  // App update: background check (never while reading) and the full save an install waits for.
  useEffect(() => {
    const updatedTo = startAppUpdates({ isReading: () => lifecycleLatestRef.current.viewRef.current === "reader" });
    if (updatedTo) {
      lifecycleLatestRef.current.setShelfNotice({ kind: "ok", text: uiText("about.updated", { version: updatedTo }) });
    }
    registerAppUpdateSaveGate(async () => {
      const latest = lifecycleLatestRef.current;
      latest.flushReaderSettingsRef.current();
      latest.flushVisualPreferencesRef.current();
      latest.persistShelfProgressRef.current(true);
      latest.persistChapterCountCache();
      const results = await latest.progressRuntime.progressWriterRef.current?.flushBooks() ?? [];
      for (const result of results) if (result.status === "failed") throw result.error;
    });
    return () => registerAppUpdateSaveGate(null);
  }, []);

  const resolveSaveFailurePrompt = useCallback((leaveUnsaved: boolean): void => {
    const prompt = saveFailurePrompt;
    if (!prompt) return;
    setSaveFailurePrompt(null);
    if (prompt.kind === "window") void windowCloseRef.current?.(leaveUnsaved);
    else if (prompt.kind === "close-tab") closeReaderTabById(prompt.closingId, leaveUnsaved);
    else void leaveReader(leaveUnsaved, true);
  }, [closeReaderTabById, leaveReader, saveFailurePrompt, setSaveFailurePrompt]);

  const dismissSaveFailurePrompt = useCallback((): void => setSaveFailurePrompt(null), [setSaveFailurePrompt]);

  const resolveProgressChoice = useCallback((stamp: Stamp | null): void => {
    const resolve = progressChoiceResolverRef.current;
    progressChoiceResolverRef.current = null;
    setProgressChoice(null);
    resolve?.(stamp);
  }, [progressChoiceResolverRef, setProgressChoice]);

  const resolveLocalCheckpointConflict = useCallback((choice: "local" | "synced" | null): void => {
    const resolve = localCheckpointResolverRef.current;
    localCheckpointResolverRef.current = null;
    setLocalCheckpointConflict(null);
    resolve?.(choice);
  }, [localCheckpointResolverRef, setLocalCheckpointConflict]);

  const {
    exitBackHint,
    handleShelfRootBack,
    clearExitBackHint,
  } = useShelfExitBack(view);

  const handleAndroidBack = useCallback((): void => {
    if (saveFailurePromptRef.current) {
      setSaveFailurePrompt(null);
      return;
    }
    const activeElement = typeof document !== "undefined"
      ? document.activeElement as HTMLElement | null
      : null;
    const editingField = activeElement && (
      activeElement.tagName === "INPUT" ||
      activeElement.tagName === "TEXTAREA" ||
      activeElement.isContentEditable
    );
    if (responsive.imeBottom > 80 && editingField) {
      activeElement.blur();
      return;
    }
    if (folderImport) {
      // The panel closes itself unless an import is running.
      setFolderImportCloseSignal((value) => value + 1);
      return;
    }
    if (lanSaveOpen) {
      closeLanSavePanel();
      return;
    }
    if (lanSaveSessionActive) {
      // A committing session may be hidden on purpose; Back must not exit the
      // app or fall through to the reader while its real result is pending.
      setLanSaveOpen(true);
      return;
    }
    if (saveFileExportSetup || saveFileJobActive) {
      void closeSaveFileUi();
      return;
    }
    if (imageRequestRef.current) {
      closeImageOverlay();
      return;
    }
    if (mobileMoreOpen) {
      setMobileMoreOpen(false);
      return;
    }
    const current = foregroundRef.current;
    if (current.kind !== "none" || isSidebarOpen) {
      requestCloseCurrentSurface();
      return;
    }
    if (view === "reader") {
      void handleBackToShelf();
      return;
    }
    if (readingLetter.activeLetter) {
      readingLetter.closeLetter();
      return;
    }
    if (view === "shelf") {
      if (shelfBackHandlerRef.current?.()) {
        clearExitBackHint();
        return;
      }
      handleShelfRootBack();
    }
  }, [
    clearExitBackHint,
    closeImageOverlay,
    closeLanSavePanel,
    closeSaveFileUi,
    folderImport,
    foregroundRef,
    handleBackToShelf,
    handleShelfRootBack,
    imageRequestRef,
    isSidebarOpen,
    lanSaveOpen,
    lanSaveSessionActive,
    mobileMoreOpen,
    readingLetter,
    requestCloseCurrentSurface,
    responsive.imeBottom,
    saveFailurePromptRef,
    saveFileExportSetup,
    saveFileJobActive,
    setFolderImportCloseSignal,
    setLanSaveOpen,
    setMobileMoreOpen,
    setSaveFailurePrompt,
    shelfBackHandlerRef,
    view,
  ]);

  useAndroidBack(
    runtime.usesAndroidBack && (
      readingLetter.activeLetter !== null ||
      view === "reader" ||
      view === "shelf" ||
      foreground.kind !== "none" ||
      imageRequest !== null ||
      shelfBackActive ||
      folderImport !== null ||
      saveFileActive ||
      lanSaveOpen ||
      lanSaveSessionActive ||
      mobileMoreOpen
    ),
    handleAndroidBack,
  );

  return {
    exitBackHint,
    resolveSaveFailurePrompt,
    dismissSaveFailurePrompt,
    resolveProgressChoice,
    resolveLocalCheckpointConflict,
  };
}
