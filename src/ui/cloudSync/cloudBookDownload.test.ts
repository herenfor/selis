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
  cloudBookDownloadBusy,
  cloudBookDownloadView,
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
import { resetCloudBookUploadStoreForTest } from "./cloudBookUploadStore";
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
      case "cloud_book_download_current": return null;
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
});
