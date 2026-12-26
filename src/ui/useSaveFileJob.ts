import { useCallback, useEffect, useMemo, useRef, useState } from "react";
import {
  cancelSaveFile,
  commitSaveFileImport,
  exportSaveFile,
  locateSaveFileMissingBooks,
  prepareSaveFileImport,
  type LocateMissingProgress,
  type LocateMissingSource,
  type SaveFileCancelResult,
  type SaveFileCommitResult,
  type SaveFileExportResult,
  type SaveFileLocation,
  type SaveFileLocateResult,
  type SaveFilePrepareResult,
  type SaveFileProgress,
  type SaveExportScope,
} from "../platform/saveFileNativeBridge";
import { exportBookSources, type BookSourceExportResult } from "../platform/bookExportNativeBridge";
import { uiPlural, uiText } from "./localization/UiLanguageProvider";
import { nativeErrorText } from "./localization/nativeErrorText";

export type SaveFileJobState =
  | { kind: "idle" }
  | {
      kind: "exporting";
      /** SBE-U: original book files share the export slot, progress card and cancel. */
      subject?: "books";
      jobId: string;
      progress: SaveFileProgress;
      canceling: boolean;
      cancelTooLate: boolean;
    }
  | {
      kind: "preparing";
      jobId: string;
      progress: SaveFileProgress;
      canceling: boolean;
      cancelTooLate: boolean;
      sourceLabel: string;
    }
  | {
      kind: "prepared";
      jobId: string;
      preview: SaveFilePrepareResult;
      sourceLabel: string;
      canceling: boolean;
      locatePending?: boolean;
      locating?: LocateMissingProgress | null;
      lastLocateMessage?: string | null;
    }
  | {
      kind: "committing";
      jobId: string;
      progress: SaveFileProgress;
      sourceLabel: string;
    };

interface ActiveJob {
  jobId: string;
  generation: number;
  operation: "export" | "import";
  cancelRequested: boolean;
}

export interface UseSaveFileJobResult {
  state: SaveFileJobState;
  active: boolean;
  beginExport(input: {
    destination: SaveFileLocation;
    scope: SaveExportScope;
    includeBooks: boolean;
  }): Promise<SaveFileExportResult>;
  beginBookExport(input: {
    destination: SaveFileLocation;
    scope: SaveExportScope;
    destinationIsNew: boolean;
  }): Promise<BookSourceExportResult>;
  beginPrepare(input: {
    source: SaveFileLocation;
    sourceLabel: string;
  }): Promise<SaveFilePrepareResult>;
  locateMissing(input: {
    source: LocateMissingSource;
    targetHash?: string;
  }): Promise<SaveFileLocateResult>;
  setLocatePending(pending: boolean): void;
  commit(applyPreferences: boolean): Promise<SaveFileCommitResult>;
  cancelCurrent(): Promise<SaveFileCancelResult | "noop">;
}

function initialProgress(phase: string): SaveFileProgress {
  return { phase, processedBytes: 0, totalBytes: null };
}

export function useSaveFileJob(): UseSaveFileJobResult {
  const [state, setState] = useState<SaveFileJobState>({ kind: "idle" });
  const stateRef = useRef<SaveFileJobState>({ kind: "idle" });
  const activeRef = useRef<ActiveJob | null>(null);
  const generationRef = useRef(0);
  const mountedRef = useRef(true);

  const replaceState = useCallback((next: SaveFileJobState): void => {
    stateRef.current = next;
    if (mountedRef.current) setState(next);
  }, []);

  const isCurrent = useCallback((generation: number): boolean => (
    activeRef.current?.generation === generation
  ), []);

  const finish = useCallback((generation: number): void => {
    if (activeRef.current?.generation !== generation) return;
    activeRef.current = null;
    replaceState({ kind: "idle" });
  }, [replaceState]);

  useEffect(() => {
    mountedRef.current = true;
    return () => {
      mountedRef.current = false;
      const active = activeRef.current;
      activeRef.current = null;
      if (active) void cancelSaveFile(active.jobId).catch(() => undefined);
    };
  }, []);

  const beginExport = useCallback(async (input: {
    destination: SaveFileLocation;
    scope: SaveExportScope;
    includeBooks: boolean;
  }): Promise<SaveFileExportResult> => {
    if (activeRef.current) throw new Error("已有存档文件任务正在进行");
    const jobId = crypto.randomUUID();
    const generation = generationRef.current + 1;
    generationRef.current = generation;
    activeRef.current = { jobId, generation, operation: "export", cancelRequested: false };
    replaceState({
      kind: "exporting",
      jobId,
      progress: initialProgress("preparing"),
      canceling: false,
      cancelTooLate: false,
    });
    try {
      return await exportSaveFile({
        jobId,
        destination: input.destination,
        scope: input.scope,
        includeBooks: input.includeBooks,
        onProgress: (progress) => {
          if (!isCurrent(generation)) return;
          const current = stateRef.current;
          if (current.kind !== "exporting") return;
          replaceState({ ...current, progress });
        },
      });
    } finally {
      finish(generation);
    }
  }, [finish, isCurrent, replaceState]);

  const beginBookExport = useCallback(async (input: {
    destination: SaveFileLocation;
    scope: SaveExportScope;
    destinationIsNew: boolean;
  }): Promise<BookSourceExportResult> => {
    if (activeRef.current) throw new Error("已有存档文件任务正在进行");
    const jobId = crypto.randomUUID();
    const generation = generationRef.current + 1;
    generationRef.current = generation;
    activeRef.current = { jobId, generation, operation: "export", cancelRequested: false };
    replaceState({
      kind: "exporting",
      subject: "books",
      jobId,
      progress: initialProgress("preparing"),
      canceling: false,
      cancelTooLate: false,
    });
    try {
      return await exportBookSources({
        jobId,
        scope: input.scope,
        destination: input.destination,
        destinationIsNew: input.destinationIsNew,
        onProgress: (progress) => {
          if (!isCurrent(generation)) return;
          const current = stateRef.current;
          if (current.kind !== "exporting") return;
          replaceState({ ...current, progress });
        },
      });
    } finally {
      finish(generation);
    }
  }, [finish, isCurrent, replaceState]);

  const beginPrepare = useCallback(async (input: {
    source: SaveFileLocation;
    sourceLabel: string;
  }): Promise<SaveFilePrepareResult> => {
    if (activeRef.current) throw new Error("已有存档文件任务正在进行");
    const jobId = crypto.randomUUID();
    const generation = generationRef.current + 1;
    generationRef.current = generation;
    activeRef.current = { jobId, generation, operation: "import", cancelRequested: false };
    replaceState({
      kind: "preparing",
      jobId,
      progress: initialProgress("preparing"),
      canceling: false,
      cancelTooLate: false,
      sourceLabel: input.sourceLabel,
    });
    try {
      const preview = await prepareSaveFileImport({
        jobId,
        source: input.source,
        onProgress: (progress) => {
          if (!isCurrent(generation)) return;
          const current = stateRef.current;
          if (current.kind !== "preparing") return;
          replaceState({ ...current, progress });
        },
      });
      if (isCurrent(generation)) {
        const prepared: SaveFileJobState = {
          kind: "prepared",
          jobId,
          preview,
          sourceLabel: input.sourceLabel,
          canceling: false,
        };
        if (activeRef.current?.cancelRequested) {
          replaceState({ ...prepared, canceling: true });
          try {
            await cancelSaveFile(jobId);
          } catch (error) {
            replaceState(prepared);
            throw error;
          }
          finish(generation);
          const cancelled = new Error("已取消存档导入") as Error & { code: string };
          cancelled.code = "cancelled";
          throw cancelled;
        }
        replaceState(prepared);
      }
      return preview;
    } catch (error) {
      // A failed cancel still owns native prepared resources and can be retried.
      if (stateRef.current.kind !== "prepared") finish(generation);
      throw error;
    }
  }, [finish, isCurrent, replaceState]);

  const locateMissing = useCallback(async (input: {
    source: LocateMissingSource;
    targetHash?: string;
  }): Promise<SaveFileLocateResult> => {
    const active = activeRef.current;
    const current = stateRef.current;
    if (
      !active ||
      active.operation !== "import" ||
      current.kind !== "prepared" ||
      current.canceling ||
      current.locating ||
      current.jobId !== active.jobId
    ) {
      throw new Error(uiText("saveFile.locate.unavailable"));
    }
    const generation = active.generation;
    let pending = true;
    replaceState({
      ...current,
      locatePending: false,
      locating: { scannedFiles: 0, totalFiles: null, matchedBooks: 0 },
      lastLocateMessage: null,
    });
    try {
      const result = await locateSaveFileMissingBooks({
        jobId: active.jobId,
        ...input,
        onProgress: (locating) => {
          if (!pending || !isCurrent(generation)) return;
          const next = stateRef.current;
          if (next.kind === "prepared" && next.locating) replaceState({ ...next, locating });
        },
      });
      const next = stateRef.current;
      if (isCurrent(generation) && next.kind === "prepared") {
        replaceState({
          ...next,
          preview: result.preview,
          locating: null,
          lastLocateMessage: result.matchedCount > 0
            ? uiPlural("saveFile.locate.found", result.matchedCount, { count: result.matchedCount })
            : uiText("saveFile.locate.noMatches"),
        });
      }
      return result;
    } catch (error) {
      const next = stateRef.current;
      if (isCurrent(generation) && next.kind === "prepared") {
        replaceState({
          ...next,
          locating: null,
          lastLocateMessage: uiText("saveFile.locate.failed", { error: nativeErrorText(error) }),
        });
      }
      throw error;
    } finally {
      pending = false;
    }
  }, [isCurrent, replaceState]);

  const setLocatePending = useCallback((pending: boolean): void => {
    const current = stateRef.current;
    if (current.kind !== "prepared" || current.locating || (pending && current.canceling)) return;
    replaceState({ ...current, locatePending: pending });
  }, [replaceState]);

  const commit = useCallback(async (applyPreferences: boolean): Promise<SaveFileCommitResult> => {
    const active = activeRef.current;
    const current = stateRef.current;
    if (
      !active ||
      active.operation !== "import" ||
      current.kind !== "prepared" ||
      current.canceling ||
      current.locatePending ||
      current.locating ||
      current.jobId !== active.jobId
    ) {
      throw new Error("当前没有待确认的存档导入");
    }
    const generation = active.generation;
    replaceState({
      kind: "committing",
      jobId: active.jobId,
      progress: initialProgress("committing"),
      sourceLabel: current.sourceLabel,
    });
    try {
      return await commitSaveFileImport({
        jobId: active.jobId,
        applyPreferences,
        onProgress: (progress) => {
          if (!isCurrent(generation)) return;
          const next = stateRef.current;
          if (next.kind !== "committing") return;
          replaceState({ ...next, progress });
        },
      });
    } finally {
      finish(generation);
    }
  }, [finish, isCurrent, replaceState]);

  const cancelCurrent = useCallback(async (): Promise<SaveFileCancelResult | "noop"> => {
    const active = activeRef.current;
    if (!active) return "noop";
    const current = stateRef.current;
    if (current.kind === "prepared") {
      if (current.canceling) return "noop";
      replaceState({ ...current, canceling: true });
      try {
        const status = await cancelSaveFile(active.jobId);
        finish(active.generation);
        return status;
      } catch (error) {
        const next = stateRef.current;
        if (isCurrent(active.generation) && next.kind === "prepared") {
          replaceState({ ...next, canceling: false });
        }
        throw error;
      }
    }
    if (current.kind === "exporting" || current.kind === "preparing") {
      activeRef.current = { ...active, cancelRequested: true };
      replaceState({ ...current, canceling: true });
      try {
        const status = await cancelSaveFile(active.jobId);
        if (status === "too-late") {
          const next = stateRef.current;
          if (
            (next.kind === "exporting" || next.kind === "preparing") &&
            next.jobId === active.jobId
          ) {
            replaceState({ ...next, cancelTooLate: true });
          }
        }
        return status;
      } catch (error) {
        // The original command still owns the active slot; report the cancel
        // failure but keep waiting for its real result.
        throw error;
      }
    }
    if (current.kind === "committing") {
      return cancelSaveFile(active.jobId);
    }
    return "noop";
  }, [finish, isCurrent, replaceState]);

  return useMemo(() => ({
    state,
    active: state.kind !== "idle",
    beginExport,
    beginBookExport,
    beginPrepare,
    locateMissing,
    setLocatePending,
    commit,
    cancelCurrent,
  }), [state, beginExport, beginBookExport, beginPrepare, locateMissing, setLocatePending, commit, cancelCurrent]);
}
