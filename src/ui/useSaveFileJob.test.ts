import { createElement } from "react";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { createReactDomHarness } from "../test/reactDomHarness";
import type {
  SaveFileCommitResult,
  SaveFileLocateResult,
  SaveFilePrepareResult,
  SaveFileProgress,
} from "../platform/saveFileNativeBridge";
import { useSaveFileJob, type UseSaveFileJobResult } from "./useSaveFileJob";
import { SaveFileImportPreview } from "./SaveFileDialogs";

const bridge = vi.hoisted(() => ({
  exportSaveFile: vi.fn(),
  prepareSaveFileImport: vi.fn(),
  locateSaveFileMissingBooks: vi.fn(),
  commitSaveFileImport: vi.fn(),
  cancelSaveFile: vi.fn(),
  exportBookSources: vi.fn(),
}));

vi.mock("../platform/bookExportNativeBridge", () => ({ exportBookSources: bridge.exportBookSources }));

vi.mock("../platform/saveFileNativeBridge", () => ({
  saveFileErrorMessage: (error: unknown) => String(error),
  exportSaveFile: bridge.exportSaveFile,
  prepareSaveFileImport: bridge.prepareSaveFileImport,
  locateSaveFileMissingBooks: bridge.locateSaveFileMissingBooks,
  commitSaveFileImport: bridge.commitSaveFileImport,
  cancelSaveFile: bridge.cancelSaveFile,
}));

function deferred<T>() {
  let resolve!: (value: T) => void;
  let reject!: (reason?: unknown) => void;
  const promise = new Promise<T>((done, fail) => {
    resolve = done;
    reject = fail;
  });
  return { promise, resolve, reject };
}

function preview(hash: string): SaveFilePrepareResult {
  return {
    status: "prepared",
    jobId: hash,
    packageId: `pkg-${hash}`,
    scopeKind: "all",
    bookCount: 1,
    attachedBooks: [],
    skippedBookCount: 0,
    skippedBooks: [],
    progressConflictCount: 0,
    newBookCount: 1,
    hasPreferences: false,
    sourceBytes: 10,
    totalUncompressedBytes: 10,
  };
}

function commitResult(jobId: string): SaveFileCommitResult {
  return {
    status: "committed",
    jobId,
    mergedBooks: 1,
    importedBooks: ["a".repeat(64)],
    newVisibleBooks: ["a".repeat(64)],
    skippedBookCount: 0,
    skippedBooks: [],
    progressConflictBooks: [],
    appliedPreferences: false,
  };
}

let latest: UseSaveFileJobResult | null = null;
function Probe() {
  const job = useSaveFileJob();
  latest = job;
  return createElement("span", { "data-kind": job.state.kind });
}

describe("useSaveFileJob", () => {
  let dom: ReturnType<typeof createReactDomHarness>;

  beforeEach(() => {
    bridge.exportSaveFile.mockReset();
    bridge.prepareSaveFileImport.mockReset();
    bridge.locateSaveFileMissingBooks.mockReset();
    bridge.commitSaveFileImport.mockReset();
    bridge.cancelSaveFile.mockReset();
    bridge.exportBookSources.mockReset();
    bridge.cancelSaveFile.mockResolvedValue("cancelled");
    latest = null;
    dom = createReactDomHarness();
  });

  it("book export holds the shared job until its real response and preserves failed cleanup", async () => {
    const pending = deferred<never>();
    bridge.exportBookSources.mockReturnValue(pending.promise);
    bridge.cancelSaveFile.mockResolvedValue("cancelled");
    await dom.render(createElement(Probe));
    let command!: Promise<unknown>;
    const failure = Object.assign(new Error("cancelled"), { code: "cancelled", partialOutputRetained: true });
    await dom.run(() => { command = latest!.beginBookExport({
      scope: { kind: "all" }, destination: { kind: "uri", uri: "content://new-output" }, destinationIsNew: true,
    }); });
    const input = bridge.exportBookSources.mock.calls[0][0];
    expect(input.destinationIsNew).toBe(true);
    expect(latest?.state.kind === "exporting" && latest.state.subject).toBe("books");
    await dom.run(async () => {
      await expect(latest!.beginExport({ scope: { kind: "all" }, destination: { kind: "path", path: "x" }, includeBooks: false })).rejects.toThrow();
      input.onProgress({ phase: "copying", processedBytes: 10, totalBytes: 20 });
      await latest!.cancelCurrent();
    });
    expect(bridge.cancelSaveFile).toHaveBeenCalledWith(input.jobId);
    expect(latest?.state.kind).toBe("exporting");
    await dom.run(async () => { pending.reject(failure); await expect(command).rejects.toBe(failure); });
    expect(latest?.state.kind).toBe("idle");
  });

  afterEach(async () => {
    await dom.dispose();
  });

  it("prepare 过程中关闭后，迟到的成功回包不会重新打开确认", async () => {
    const pendingPrepare = deferred<SaveFilePrepareResult>();
    bridge.prepareSaveFileImport.mockReturnValue(pendingPrepare.promise);
    bridge.cancelSaveFile.mockResolvedValue("cancelled");
    await dom.render(createElement(Probe));
    const job = latest!;

    let preparePromise!: Promise<SaveFilePrepareResult>;
    await dom.run(() => {
      preparePromise = job.beginPrepare({
        source: { kind: "path", path: "/tmp/late.epubsave" },
        sourceLabel: "late.epubsave",
      });
    });
    expect(latest?.state.kind).toBe("preparing");

    await dom.run(async () => {
      await job.cancelCurrent();
    });
    expect(latest?.state.kind).toBe("preparing");
    expect(latest?.state.kind === "preparing" && latest.state.canceling).toBe(true);

    let prepareError: unknown;
    await dom.run(async () => {
      pendingPrepare.resolve(preview("late-preview"));
      try {
        await preparePromise;
      } catch (error) {
        prepareError = error;
      }
    });

    expect((prepareError as Error | undefined)?.message).toContain("已取消存档导入");
    expect(latest?.state.kind).toBe("idle");
  });

  it("双击确认只 commit 一次", async () => {
    const pendingCommit = deferred<SaveFileCommitResult>();
    bridge.prepareSaveFileImport.mockResolvedValue(preview("preview"));
    bridge.commitSaveFileImport.mockReturnValue(pendingCommit.promise);
    await dom.render(createElement(Probe));
    const job = latest!;

    await dom.run(async () => {
      await job.beginPrepare({
        source: { kind: "path", path: "/tmp/good.epubsave" },
        sourceLabel: "good.epubsave",
      });
    });
    expect(latest?.state.kind).toBe("prepared");

    let firstCommit!: Promise<SaveFileCommitResult>;
    let secondError: unknown;
    await dom.run(async () => {
      firstCommit = job.commit(false);
      const secondCommit = job.commit(false);
      await secondCommit.catch((error) => {
        secondError = error;
      });
    });
    expect(bridge.commitSaveFileImport).toHaveBeenCalledTimes(1);
    expect((secondError as Error | undefined)?.message).toContain("当前没有待确认的存档导入");

    await dom.run(async () => {
      pendingCommit.resolve(commitResult("preview"));
      await firstCommit;
    });
    expect(latest?.state.kind).toBe("idle");
  });

  it("locate streams progress, refreshes the preview, and keeps the prepared job", async () => {
    const pendingLocate = deferred<SaveFileLocateResult>();
    const updated = {
      ...preview("preview"),
      attachedBooks: ["a".repeat(64)],
      skippedBookCount: 0,
      skippedBooks: [],
      newBookCount: 1,
    };
    bridge.prepareSaveFileImport.mockResolvedValue({
      ...preview("preview"),
      skippedBookCount: 1,
      skippedBooks: [{ contentHash: "a".repeat(64), title: "Found", fileName: "original.epub", reason: "not-local" }],
    });
    bridge.locateSaveFileMissingBooks.mockReturnValue(pendingLocate.promise);
    await dom.render(createElement(Probe));
    const job = latest!;
    await dom.run(async () => {
      await job.beginPrepare({ source: { kind: "path", path: "/tmp/good.epubsave" }, sourceLabel: "good.epubsave" });
    });

    let locatePromise!: Promise<SaveFileLocateResult>;
    await dom.run(() => {
      locatePromise = job.locateMissing({
        source: { kind: "files", locations: [{ kind: "path", path: "/books/renamed.epub" }] },
        targetHash: "a".repeat(64),
      });
    });
    const locateInput = bridge.locateSaveFileMissingBooks.mock.calls[0][0];
    await dom.run(async () => {
      locateInput.onProgress({ scannedFiles: 3, totalFiles: 8, matchedBooks: 0 });
      await expect(job.commit(false)).rejects.toThrow("当前没有待确认的存档导入");
    });
    expect(latest?.state).toMatchObject({
      kind: "prepared",
      locating: { scannedFiles: 3, totalFiles: 8, matchedBooks: 0 },
    });
    expect(bridge.commitSaveFileImport).not.toHaveBeenCalled();

    await dom.run(async () => {
      pendingLocate.resolve({ preview: updated, matchedCount: 1, scannedCount: 4, remainingMissingCount: 0 });
      await locatePromise;
    });
    expect(latest?.state).toMatchObject({
      kind: "prepared",
      preview: updated,
      locating: null,
      lastLocateMessage: "已找回 1 本缺失书籍",
    });
  });

  it("locate errors preserve the prepared preview and allow retry or commit", async () => {
    const original = {
      ...preview("preserved"),
      skippedBookCount: 1,
      skippedBooks: [{ contentHash: "b".repeat(64), title: "Missing", reason: "not-local" }],
    };
    bridge.prepareSaveFileImport.mockResolvedValue(original);
    bridge.locateSaveFileMissingBooks.mockRejectedValue(new Error("scan failed"));
    bridge.commitSaveFileImport.mockResolvedValue(commitResult("preserved"));
    await dom.render(createElement(Probe));
    const job = latest!;
    await dom.run(async () => {
      await job.beginPrepare({ source: { kind: "path", path: "/tmp/retry.epubsave" }, sourceLabel: "retry.epubsave" });
      await expect(job.locateMissing({ source: { kind: "files", locations: [] } })).rejects.toThrow("scan failed");
    });
    expect(latest?.state).toMatchObject({
      kind: "prepared",
      preview: original,
      locating: null,
      lastLocateMessage: expect.stringContaining("scan failed"),
    });
    await dom.run(async () => { await job.commit(false); });
    expect(bridge.commitSaveFileImport).toHaveBeenCalledTimes(1);
  });

  it("cancel during locate prevents a late preview from reopening", async () => {
    const pendingLocate = deferred<SaveFileLocateResult>();
    bridge.prepareSaveFileImport.mockResolvedValue(preview("cancel-locate"));
    bridge.locateSaveFileMissingBooks.mockReturnValue(pendingLocate.promise);
    await dom.render(createElement(Probe));
    const job = latest!;
    await dom.run(async () => {
      await job.beginPrepare({ source: { kind: "path", path: "/tmp/cancel.epubsave" }, sourceLabel: "cancel.epubsave" });
    });
    const jobId = bridge.prepareSaveFileImport.mock.calls[0][0].jobId as string;

    let locatePromise!: Promise<SaveFileLocateResult>;
    await dom.run(() => {
      locatePromise = job.locateMissing({ source: { kind: "files", locations: [] } });
    });
    await dom.run(async () => {
      expect(await job.cancelCurrent()).toBe("cancelled");
      pendingLocate.resolve({ preview: preview("late-locate"), matchedCount: 0, scannedCount: 0, remainingMissingCount: 0 });
      await locatePromise;
    });
    expect(bridge.cancelSaveFile).toHaveBeenCalledWith(jobId);
    expect(latest?.state.kind).toBe("idle");
  });

  it("missing book preview exposes folder, general file, and per-book pick controls", async () => {
    const onLocateFolder = vi.fn();
    const onLocateFiles = vi.fn();
    const missingPreview = {
      ...preview("controls"),
      skippedBookCount: 2,
      skippedBooks: [
        { contentHash: "c".repeat(64), title: "First book", fileName: "first.epub", reason: "not-local" },
        { contentHash: "d".repeat(64), title: "Second book", reason: "not-local" },
        { contentHash: "e".repeat(64), title: "Broken book", reason: "attachment-import-failed" },
      ],
    };
    await dom.render(createElement(SaveFileImportPreview, {
      preview: missingPreview,
      sourceLabel: "archive.epubsave",
      canceling: false,
      locatePending: false,
      locating: null,
      lastLocateMessage: null,
      onCancel: vi.fn(),
      onConfirm: vi.fn(),
      onLocateFolder,
      onLocateFiles,
    }));
    const buttons = [...dom.container.querySelectorAll("button")];
    const buttonNamed = (name: string) => buttons.find((button) => button.getAttribute("aria-label") === name);
    const buttonText = (text: string) => buttons.find((button) => button.textContent === text);
    await dom.click(buttonText("从文件夹查找")!);
    await dom.click(buttonText("手动选择文件")!);
    await dom.click(buttonNamed("为《First book》选择文件")!);
    expect(onLocateFolder).toHaveBeenCalledTimes(1);
    expect(onLocateFiles).toHaveBeenNthCalledWith(1);
    expect(onLocateFiles).toHaveBeenNthCalledWith(2, "c".repeat(64));
    expect(dom.container.textContent).toContain("first.epub");
    expect(dom.container.querySelector(".save-file-missing-list")?.textContent).not.toContain("Broken book");
    expect(dom.container.textContent).toContain("Broken book");

    await dom.render(createElement(SaveFileImportPreview, {
      preview: preview("controls"), sourceLabel: "archive.epubsave", canceling: false,
      lastLocateMessage: "已找回 2 本缺失书籍", onLocateFolder, onLocateFiles, onCancel: vi.fn(), onConfirm: vi.fn(),
    }));
    expect(dom.container.querySelector(".save-file-missing-list")).toBeNull();
    expect(dom.container.querySelector('[role="status"]')?.textContent).toBe("已找回 2 本缺失书籍");
  });

  it("review_prepared_cancel_failure keeps the preview retryable and blocks commit while cancelling", async () => {
    const pendingCancel = deferred<"cancelled">();
    bridge.prepareSaveFileImport.mockResolvedValue(preview("preview"));
    bridge.cancelSaveFile.mockReturnValueOnce(pendingCancel.promise);
    await dom.render(createElement(Probe));
    const job = latest!;
    await dom.run(async () => {
      await job.beginPrepare({
        source: { kind: "path", path: "/tmp/preview.epubsave" },
        sourceLabel: "preview.epubsave",
      });
    });

    let cancelError: unknown;
    let cancelPromise!: Promise<unknown>;
    await dom.run(() => {
      cancelPromise = job.cancelCurrent().catch((error) => { cancelError = error; });
    });
    await dom.run(async () => {
      await expect(job.commit(false)).rejects.toThrow("当前没有待确认的存档导入");
    });
    expect(bridge.commitSaveFileImport).not.toHaveBeenCalled();

    await dom.run(async () => {
      pendingCancel.reject(new Error("native cancel failed"));
      await cancelPromise;
    });
    expect((cancelError as Error).message).toBe("native cancel failed");
    expect(latest?.state).toMatchObject({ kind: "prepared", canceling: false });

    bridge.cancelSaveFile.mockResolvedValueOnce("cancelled");
    await dom.run(async () => { await job.cancelCurrent(); });
    expect(latest?.state.kind).toBe("idle");
    expect(bridge.cancelSaveFile).toHaveBeenCalledTimes(2);
  });

  it("review_preparing_cancel_failure keeps a late native preview available for release", async () => {
    const pendingPrepare = deferred<SaveFilePrepareResult>();
    bridge.prepareSaveFileImport.mockReturnValue(pendingPrepare.promise);
    bridge.cancelSaveFile.mockRejectedValue(new Error("native cancel failed"));
    await dom.render(createElement(Probe));
    const job = latest!;
    let prepareError: unknown;
    let preparePromise!: Promise<unknown>;
    await dom.run(() => {
      preparePromise = job.beginPrepare({
        source: { kind: "path", path: "/tmp/late.epubsave" },
        sourceLabel: "late.epubsave",
      }).catch((error) => { prepareError = error; });
    });
    await dom.run(async () => {
      await expect(job.cancelCurrent()).rejects.toThrow("native cancel failed");
      pendingPrepare.resolve(preview("late-preview"));
      await preparePromise;
    });
    expect((prepareError as Error).message).toBe("native cancel failed");
    expect(latest?.state).toMatchObject({ kind: "prepared", canceling: false });

    bridge.cancelSaveFile.mockResolvedValueOnce("cancelled");
    await dom.run(async () => { await job.cancelCurrent(); });
    expect(latest?.state.kind).toBe("idle");
  });

  it("新 job 的进度不被旧 Channel 回包污染", async () => {
    const firstProgress = { callback: null as ((progress: SaveFileProgress) => void) | null };
    const secondPending = deferred<SaveFilePrepareResult>();
    const secondProgress = { callback: null as ((progress: SaveFileProgress) => void) | null };
    bridge.prepareSaveFileImport
      .mockImplementationOnce((input: { onProgress(progress: SaveFileProgress): void }) => {
        firstProgress.callback = input.onProgress;
        return Promise.resolve(preview("first"));
      })
      .mockImplementationOnce((input: { onProgress(progress: SaveFileProgress): void }) => {
        secondProgress.callback = input.onProgress;
        return secondPending.promise;
      });
    bridge.cancelSaveFile.mockResolvedValue("cancelled");
    await dom.render(createElement(Probe));
    const job = latest!;

    await dom.run(async () => {
      await job.beginPrepare({
        source: { kind: "path", path: "/tmp/first.epubsave" },
        sourceLabel: "first.epubsave",
      });
    });
    await dom.run(async () => {
      await job.cancelCurrent();
    });

    let secondPrepare!: Promise<SaveFilePrepareResult>;
    await dom.run(() => {
      secondPrepare = job.beginPrepare({
        source: { kind: "path", path: "/tmp/second.epubsave" },
        sourceLabel: "second.epubsave",
      });
    });
    expect(latest?.state.kind).toBe("preparing");

    await dom.run(() => {
      firstProgress.callback?.({
        phase: "extracting",
        processedBytes: 77,
        totalBytes: 100,
      });
    });
    expect(latest?.state.kind).toBe("preparing");
    expect(latest?.state.kind === "preparing" && latest.state.progress.processedBytes).toBe(0);

    let secondError: unknown;
    await dom.run(async () => {
      await job.cancelCurrent();
      secondPending.resolve(preview("second"));
      try {
        await secondPrepare;
      } catch (error) {
        secondError = error;
      }
    });
    expect((secondError as Error | undefined)?.message).toContain("已取消存档导入");
    expect(latest?.state.kind).toBe("idle");
  });
});
