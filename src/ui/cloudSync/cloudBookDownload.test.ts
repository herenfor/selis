import { createElement } from "react";
import { beforeEach, describe, expect, it, vi } from "vitest";

const { invoke, channels } = vi.hoisted(() => ({
  invoke: vi.fn(),
  channels: [] as Array<(value: unknown) => void>,
}));
vi.mock("@tauri-apps/api/core", () => ({
  invoke,
  Channel: class {
    constructor(handler: (value: unknown) => void) { channels.push(handler); }
  },
}));
vi.mock("../../platform/runtimeCapabilities", () => ({
  getRuntimeCapabilities: () => ({ platform: "windows", supportsCloudSync: true }),
}));

import { createReactDomHarness } from "../../test/reactDomHarness";
import type { CloudBookDownloadProgress, CloudBookDownloadResult } from "../../platform/cloudBookDownloadNative";
import type { CloudSyncStatus } from "../../platform/cloudSyncNative";
import { translate, translatePlural } from "../localization/core";
import { CloudBookDownloadLayer, DOWNLOAD_LIST_LIMIT } from "./CloudBookDownloadPanel";
import { CloudSyncPanel } from "./CloudSyncPanel";
import {
  cancelCloudBookDownload,
  closeCloudBookDownload,
  cloudBookDownloadBusy,
  cloudBookDownloadView,
  collapseCloudBookDownload,
  confirmCloudBookDownload,
  recoverCloudBookDownload,
  requestCloudBookDownload,
  rereadCloudBookDownload,
  resetCloudBookDownloadStoreForTest,
  retryFailedCloudBookDownload,
  setAllCloudBookDownloadSelection,
  toggleCloudBookDownloadSelection,
} from "./cloudBookDownloadStore";
import { downloadReasonText, downloadResultTitle, downloadStopCode } from "./cloudBookDownloadText";
import {
  cloudBookUploadView,
  confirmCloudBookUpload,
  requestCloudBookUpload,
  resetCloudBookUploadStoreForTest,
} from "./cloudBookUploadStore";
import { adoptCloudSyncStatus, resetCloudSyncStoreForTest } from "./cloudSyncStore";

const connected: CloudSyncStatus = {
  nativeReady: true,
  connection: { connectionId: "c1", baseUrl: "https://dav.example/dav/", remoteRoot: "EPUBReader", username: "u", spaceId: "s", deviceLabel: "pc" },
  phase: "idle", lastSuccessAtMs: 1000, retryAtMs: null, lastError: null, pending: false, localChanged: false,
  issues: [], deviceCount: 2, cloudOnlyBookCount: 2, localRecoverySaved: false,
};

function connectedTo(connectionId: string): CloudSyncStatus {
  return { ...connected, connection: { ...connected.connection!, connectionId, baseUrl: `https://${connectionId}.example/dav/`, spaceId: connectionId } };
}

const looseT = translate as unknown as (locale: string, ...args: unknown[]) => string;
const looseTn = translatePlural as unknown as (locale: string, ...args: unknown[]) => string;
const ui = {
  t: ((...args: unknown[]) => looseT("zh-CN", ...args)) as never,
  tn: ((...args: unknown[]) => looseTn("zh-CN", ...args)) as never,
};

function deferred<T>() {
  let resolve!: (value: T) => void;
  let reject!: (error: unknown) => void;
  const promise = new Promise<T>((ok, fail) => { resolve = ok; reject = fail; });
  return { promise, resolve, reject };
}

function result(jobId: string, patch: Partial<CloudBookDownloadResult> = {}): CloudBookDownloadResult {
  return {
    jobId, connectionId: "c1", status: "completed", books: [], downloaded: 0, alreadyLocal: 0,
    failed: 0, cancelled: 0, notAttempted: 0, ...patch,
  };
}

function progress(jobId: string, patch: Partial<CloudBookDownloadProgress> = {}): CloudBookDownloadProgress {
  return {
    jobId, connectionId: "c1", phase: "downloading", index: 0, count: 2, contentHash: "a",
    bookReceived: 25, bookTotal: 100, batchReceived: 25, batchTotal: 200, ...patch,
  };
}

const flush = () => new Promise((resolve) => setTimeout(resolve, 0));

let status: CloudSyncStatus;
let downloads: Array<{ jobId: string; hashes: string[]; done: ReturnType<typeof deferred<CloudBookDownloadResult>> }>;

beforeEach(() => {
  resetCloudBookDownloadStoreForTest();
  resetCloudBookUploadStoreForTest();
  resetCloudSyncStoreForTest();
  invoke.mockReset();
  channels.length = 0;
  downloads = [];
  status = connected;
  adoptCloudSyncStatus(connected);
  invoke.mockImplementation(async (command: string, args: Record<string, unknown>) => {
    switch (command) {
      case "cloud_book_download_preview":
        return {
          connectionId: status.connection?.connectionId ?? "c1",
          books: [
            { contentHash: "a", title: "百年孤独", creator: "马尔克斯", fileName: "a.epub", extension: "epub", bytes: 100, ready: true, code: null },
            { contentHash: "b", title: "三体", creator: "刘慈欣", fileName: "b.epub", extension: "", bytes: 0, ready: false, code: "not-uploaded" },
            { contentHash: "c", title: "沙丘", creator: "赫伯特", fileName: "c.pdf", extension: "pdf", bytes: 200, ready: true, code: null },
          ],
          totalBytes: 300,
        };
      case "cloud_book_download": {
        const done = deferred<CloudBookDownloadResult>();
        downloads.push({ jobId: args.jobId as string, hashes: args.bookHashes as string[], done });
        return done.promise;
      }
      case "cloud_book_download_cancel": return true;
      case "cloud_book_download_cancel_preview": return null;
      case "cloud_book_download_current": return null;
      case "cloud_book_upload_preview":
        return {
          books: [{ contentHash: "u1", title: "Local", fileName: "u1.epub", bytes: 50, ready: true, code: null }],
          totalBytes: 50,
        };
      case "cloud_book_upload_current": return null;
      case "cloud_book_upload": return deferred<unknown>().promise;
      case "cloud_sync_cancel": return { ...status, phase: "idle" };
      case "cloud_sync_get_status": return status;
      case "cloud_sync_cloud_books":
        return [
          { contentHash: "a", title: "百年孤独", creator: "马尔克斯" },
          { contentHash: "c", title: "沙丘", creator: "赫伯特" },
        ];
      default: throw new Error(`unexpected ${command}`);
    }
  });
});

describe("download job selection & ownership", () => {
  it("downloads only selected ready books, ignores late events, and refreshes status after download", async () => {
    requestCloudBookDownload(["a", "b", "c", "a"]);
    await flush();
    expect(cloudBookDownloadView().panel).toMatchObject({ kind: "confirm" });
    toggleCloudBookDownloadSelection("a");
    confirmCloudBookDownload();
    expect(downloads).toHaveLength(1);
    expect(downloads[0].hashes).toEqual(["c"]);

    const first = downloads[0];
    const firstChannel = channels[0];
    firstChannel(progress(first.jobId, { contentHash: "c", bookReceived: 40 }));
    expect(cloudBookDownloadView().panel).toMatchObject({ kind: "running", progress: { bookReceived: 40 } });

    first.done.resolve(result(first.jobId, {
      status: "partial", downloaded: 1, failed: 1,
      books: [
        { contentHash: "a", title: "百年孤独", outcome: "downloaded", code: null, bytes: 100 },
        { contentHash: "c", title: "沙丘", outcome: "failed", code: "network", bytes: 200 },
      ],
    }));
    await flush();
    expect(cloudBookDownloadView().panel.kind).toBe("result");
    expect(invoke.mock.calls.some(([command]) => command === "cloud_sync_get_status")).toBe(true);

    retryFailedCloudBookDownload();
    expect(downloads).toHaveLength(2);
    expect(downloads[1].hashes).toEqual(["c"]);

    firstChannel(progress(first.jobId, { bookReceived: 99 }));
    await flush();
    expect(cloudBookDownloadView().panel).toMatchObject({ kind: "running", jobId: downloads[1].jobId, progress: null });
  });

  it("clear selection prevents starting until at least one ready book is selected", async () => {
    requestCloudBookDownload(["a", "c"]);
    await flush();
    setAllCloudBookDownloadSelection(false);
    confirmCloudBookDownload();
    expect(downloads).toHaveLength(0);
    setAllCloudBookDownloadSelection(true);
    confirmCloudBookDownload();
    expect(downloads).toHaveLength(1);
    expect(downloads[0].hashes).toEqual(["a", "c"]);
  });

  it("cancel waits for the backend result and detached jobs block new batches", async () => {
    requestCloudBookDownload(["a"]);
    await flush();
    confirmCloudBookDownload();
    cancelCloudBookDownload();
    await flush();
    expect(cloudBookDownloadView().panel).toMatchObject({ kind: "running", canceling: true });
    expect(cloudBookDownloadBusy()).toBe(true);
    downloads[0].done.resolve(result(downloads[0].jobId, { status: "cancelled", cancelled: 1 }));
    await flush();
    expect(cloudBookDownloadBusy()).toBe(false);

    resetCloudBookDownloadStoreForTest();
    invoke.mockClear();
    invoke.mockImplementationOnce(async () => ({ jobId: "j-old", connectionId: "c1", progress: null }));
    await recoverCloudBookDownload();
    expect(cloudBookDownloadView().panel).toMatchObject({ kind: "detached", jobId: "j-old" });
    requestCloudBookDownload(["a"]);
    await flush();
    expect(invoke.mock.calls.some(([command]) => command === "cloud_book_download_preview")).toBe(false);
  });

  it("switching drives re-previews the new drive before starting download", async () => {
    requestCloudBookDownload(["a"]);
    await flush();
    status = connectedTo("c2");
    adoptCloudSyncStatus(status);
    confirmCloudBookDownload();
    await flush();
    expect(downloads).toHaveLength(0);
    expect(cloudBookDownloadView().panel).toMatchObject({ kind: "confirm", connectionId: "c2", targetChanged: true });
    confirmCloudBookDownload();
    expect(downloads).toHaveLength(1);
    expect(cloudBookDownloadView().panel).toMatchObject({ kind: "running", connectionId: "c2" });
  });

  it("unreadable current state blocks start until user explicitly re-reads", async () => {
    invoke.mockImplementationOnce(async () => { throw new Error("ipc"); });
    await recoverCloudBookDownload();
    invoke.mockImplementationOnce(async () => { throw new Error("ipc"); });
    requestCloudBookDownload(["a"]);
    await flush();
    confirmCloudBookDownload();
    expect(downloads).toHaveLength(0);
    await rereadCloudBookDownload();
    confirmCloudBookDownload();
    expect(downloads).toHaveLength(1);
  });
});

describe("download wording & CloudSyncPanel integration", () => {
  it("names stop causes and protects unknown/prototype reason codes", () => {
    const stopped = result("j", {
      status: "stopped", downloaded: 1, failed: 1, notAttempted: 2,
      books: [
        { contentHash: "a", title: "A", outcome: "downloaded", code: null, bytes: 1 },
        { contentHash: "b", title: "B", outcome: "failed", code: "insufficient-space", bytes: 1 },
      ],
    });
    expect(downloadStopCode(stopped)).toBe("insufficient-space");
    expect(downloadResultTitle(ui, stopped)).toBe("本机磁盘空间不足，下载已停止");
    expect(downloadReasonText(ui.t, "not-uploaded")).toBe("网盘未上传原书");
    expect(downloadReasonText(ui.t, "hash-mismatch")).toBe("文件内容校验不一致");
    expect(downloadReasonText(ui.t, "brand-new-code")).toBe("未下载（brand-new-code）");
    expect(downloadReasonText(ui.t, "toString")).toBe("未下载（toString）");
  });

  it("renders long failed batches shortened at DOWNLOAD_LIST_LIMIT and wires CloudSyncPanel download buttons", async () => {
    const dom = createReactDomHarness();
    try {
      await dom.render(createElement(CloudSyncPanel, { active: true, localBookHashes: ["local1", "local2"] }));
      expect(dom.container.textContent).toContain("上传本机原书");
      const cloudBooksRow = Array.from(dom.container.querySelectorAll("button"))
        .find((button) => button.textContent?.includes("只在云端的书"))!;
      await dom.click(cloudBooksRow);
      await flush();
      expect(dom.container.textContent).toContain("下载全部原书");
      const oneButtons = Array.from(dom.container.querySelectorAll("button"))
        .filter((button) => button.textContent === "下载");
      expect(oneButtons).toHaveLength(2);
      await dom.click(oneButtons[0]);
      await dom.run(async () => { await flush(); });
      expect(cloudBookDownloadView().panel).toMatchObject({ kind: "confirm", hashes: ["a"] });

      // Render download result truncation.
      const books = Array.from({ length: DOWNLOAD_LIST_LIMIT + 3 }, (_, index) => ({
        contentHash: `h${index}`, title: `书${index}`, outcome: "failed" as const, code: "not-uploaded", bytes: 1,
      }));
      await dom.run(async () => {
        confirmCloudBookDownload();
        downloads[0].done.resolve(result(downloads[0].jobId, { status: "partial", failed: books.length, books }));
        await flush();
      });
      await dom.render(createElement(CloudBookDownloadLayer, { onOpenSync: () => undefined }));
      expect(dom.container.querySelectorAll(".cloud-upload-list > li:not(.cloud-upload-more)")).toHaveLength(DOWNLOAD_LIST_LIMIT);
      expect(dom.container.textContent).toContain("还有 3 本");
    } finally {
      await dom.dispose();
    }
  });

  it("formats mixed downloaded + already-local titles accurately and shows contextual empty preview reasons", async () => {
    expect(downloadResultTitle(ui, result("j1", { downloaded: 0, alreadyLocal: 2 }))).toBe("2 本原书都已在本机");
    expect(downloadResultTitle(ui, result("j2", { downloaded: 1, alreadyLocal: 2 }))).toBe("已下载 1 本原书，另有 2 本已在本机");
    expect(downloadResultTitle(ui, result("j3", { downloaded: 2, alreadyLocal: 0 }))).toBe("2 本原书已下载到本机");

    const dom = createReactDomHarness();
    try {
      const basePreview = invoke.getMockImplementation()!;
      for (const [codes, expected] of [
        [["already-local"], "这些书的原文件都已在本机，无需重复下载。"],
        [["private-shelf"], "这些书已在私密书架中，不会下载到普通书架。"],
        [["not-uploaded"], "网盘里还没有这些书的原文件"],
        [["already-local", "remote-incomplete"], "当前没有可下载的原书，请查看下方每本书的原因。"],
      ] as const) {
        resetCloudBookDownloadStoreForTest();
        invoke.mockImplementation(async (command: string, args: Record<string, unknown>) => {
          if (command === "cloud_book_download_preview") {
            return {
              connectionId: "c1",
              totalBytes: 0,
              books: codes.map((code, i) => ({
                contentHash: `h${i}`, title: `Book ${i}`, creator: "", fileName: `b${i}.epub`,
                extension: "", bytes: 0, ready: false, code,
              })),
            };
          }
          return basePreview(command, args);
        });
        await dom.run(async () => {
          requestCloudBookDownload(codes.map((_, i) => `h${i}`));
          await flush();
        });
        await dom.render(createElement(CloudBookDownloadLayer, { onOpenSync: () => undefined }));
        expect(dom.container.textContent).toContain(expected);
      }
    } finally {
      await dom.dispose();
    }
  });

  it("cancels in-flight preview on close, retries failed preview, hides bare cancel on FloatCard, and resumes remaining books", async () => {
    const pendingPreview = deferred<unknown>();
    const baseImpl = invoke.getMockImplementation()!;
    invoke.mockImplementation(async (command: string, args: Record<string, unknown>) => {
      if (command === "cloud_book_download_preview") return pendingPreview.promise;
      return baseImpl(command, args);
    });

    requestCloudBookDownload(["a"]);
    closeCloudBookDownload();
    expect(invoke).toHaveBeenCalledWith("cloud_book_download_cancel_preview");

    // Failed preview offers "重新检查".
    invoke.mockImplementation(async (command: string, args: Record<string, unknown>) => {
      if (command === "cloud_book_download_preview") {
        throw { code: "remote", remote: { code: "network", httpStatus: null, retryAfterSeconds: null, cleanupFailed: false }, repositoryCode: null };
      }
      return baseImpl(command, args);
    });
    const dom = createReactDomHarness();
    try {
      await dom.run(async () => {
        requestCloudBookDownload(["a"]);
        await flush();
      });
      await dom.render(createElement(CloudBookDownloadLayer, { onOpenSync: () => undefined }));
      const retryBtn = Array.from(dom.container.querySelectorAll("button")).find((b) => b.textContent === "重新检查")!;
      expect(retryBtn).toBeDefined();

      invoke.mockImplementation(baseImpl);
      await dom.click(retryBtn);
      await dom.run(async () => { await flush(); });
      expect(cloudBookDownloadView().panel).toMatchObject({ kind: "confirm", failure: null });

      // Collapsed running FloatCard only exposes "查看" (no bare stop button) and blocks upload opening.
      await dom.run(() => {
        confirmCloudBookDownload();
        collapseCloudBookDownload();
      });
      await dom.render(createElement(CloudBookDownloadLayer, { onOpenSync: () => undefined }));
      expect(Array.from(dom.container.querySelectorAll(".cloud-upload-float button")).map((b) => b.textContent)).toEqual(["查看"]);

      await dom.run(() => { requestCloudBookUpload(["u1"]); });
      expect(cloudBookUploadView().panel.kind).toBe("closed");
      expect(cloudBookDownloadView().collapsed).toBe(false);

      // Cancelled result offers "继续剩余 N 本" and starts a new job with remaining hashes.
      await dom.run(async () => {
        downloads[0].done.resolve(result(downloads[0].jobId, {
          status: "cancelled",
          downloaded: 1,
          cancelled: 1,
          notAttempted: 1,
          books: [
            { contentHash: "a", title: "百年孤独", outcome: "downloaded", code: null, bytes: 100 },
            { contentHash: "c", title: "沙丘", outcome: "cancelled", code: "cancelled", bytes: 200 },
            { contentHash: "d", title: "基地", outcome: "not-attempted", code: null, bytes: 150 },
          ],
        }));
        await flush();
      });
      await dom.render(createElement(CloudBookDownloadLayer, { onOpenSync: () => undefined }));
      const resumeBtn = Array.from(dom.container.querySelectorAll("button")).find((b) => b.textContent === "继续剩余 2 本")!;
      expect(resumeBtn).toBeDefined();
      await dom.click(resumeBtn);
      expect(downloads).toHaveLength(2);
      expect(downloads[1].hashes).toEqual(["c", "d"]);
    } finally {
      await dom.dispose();
    }
  });

  it("merges duplicate upload rows in CloudSyncPanel and confirms metadata stop / disconnect while transfer is busy", async () => {
    status = { ...connected, phase: "syncing" };
    adoptCloudSyncStatus(status);
    const dom = createReactDomHarness();
    try {
      await dom.render(createElement(CloudSyncPanel, { active: true, localBookHashes: ["u1"] }));
      expect(dom.container.textContent).toContain("上传本机原书");
      expect(dom.container.textContent).not.toContain("原书备份");

      // Start an upload -> single row switches to "原书备份" instead of showing two upload rows.
      await dom.run(async () => {
        requestCloudBookUpload(["u1"]);
        await flush();
        confirmCloudBookUpload();
      });
      await dom.render(createElement(CloudSyncPanel, { active: true, localBookHashes: ["u1"] }));
      expect(dom.container.textContent).toContain("原书备份");
      expect(dom.container.textContent).not.toContain("上传本机原书");

      // Clicking "停止" during active transfer asks for confirmation before calling cloud_sync_cancel.
      const stopBtn = Array.from(dom.container.querySelectorAll("button")).find((b) => b.textContent === "停止")!;
      await dom.click(stopBtn);
      expect(invoke.mock.calls.filter(([cmd]) => cmd === "cloud_sync_cancel")).toHaveLength(0);
      expect(dom.container.textContent).toContain("当前有原书正在传输，停止同步会同时中断本次传输");

      // Clicking "断开连接" during active transfer shows the busy warning.
      const disconnectBtn = Array.from(dom.container.querySelectorAll("button")).find((b) => b.textContent === "断开连接")!;
      await dom.click(disconnectBtn);
      expect(dom.container.textContent).toContain("当前有原书正在传输，断开连接会立即中断本次传输");
    } finally {
      await dom.dispose();
    }
  });

  it("requires two clicks to stop a running download and renders retrying network wording", async () => {
    const dom = createReactDomHarness();
    try {
      await dom.run(async () => {
        requestCloudBookDownload(["a"]);
        await flush();
        confirmCloudBookDownload();
      });
      await dom.render(createElement(CloudBookDownloadLayer, { onOpenSync: () => undefined }));

      await dom.run(() => {
        channels[0](progress(downloads[0].jobId, { phase: "retrying", bookReceived: 40, batchReceived: 40 }));
      });
      await dom.render(createElement(CloudBookDownloadLayer, { onOpenSync: () => undefined }));
      expect(dom.container.textContent).toContain("网络波动，正在重试");

      // First click arms confirmation instead of cancelling immediately.
      const stopBtn = Array.from(dom.container.querySelectorAll("button")).find((b) => b.textContent === "取消下载")!;
      await dom.click(stopBtn);
      expect(invoke.mock.calls.filter(([cmd]) => cmd === "cloud_book_download_cancel")).toHaveLength(0);
      const confirmBtn = Array.from(dom.container.querySelectorAll("button")).find((b) => b.textContent === "再次点击确认取消")!;
      expect(confirmBtn).toBeDefined();

      // Second click cancels cleanly.
      await dom.click(confirmBtn);
      expect(invoke.mock.calls.filter(([cmd]) => cmd === "cloud_book_download_cancel")).toHaveLength(1);
    } finally {
      await dom.dispose();
    }
  });
});
