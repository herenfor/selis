import { useSyncExternalStore } from "react";
import { asCloudSyncFailure, type CloudSyncFailure } from "../../platform/cloudSyncNative";
import {
  cloudBookDownloadNative,
  type CloudBookDownloadPreview,
  type CloudBookDownloadProgress,
  type CloudBookDownloadResult,
} from "../../platform/cloudBookDownloadNative";
import { cloudSyncView, refreshCloudSyncStatus } from "./cloudSyncStore";
import {
  claimCloudBookTransferSlot,
  otherCloudBookTransferBusy,
  registerCloudBookTransferPeer,
} from "./cloudBookTransferBus";

/**
 * Manual WebDAV original-book download store. Mirrors cloudBookUploadStore:
 * one active batch at a time, jobId-owned progress/results, connection-change
 * confirmation guard, and reload recovery through cloud_book_download_current.
 */

export type CloudBookDownloadPanel =
  | { kind: "closed" }
  | {
    kind: "confirm";
    hashes: string[];
    preview: CloudBookDownloadPreview | null;
    selected: ReadonlySet<string>;
    failure: CloudSyncFailure | null;
    connectionId: string | null;
    targetChanged: boolean;
  }
  | {
    kind: "running";
    jobId: string;
    connectionId: string;
    titles: ReadonlyMap<string, string>;
    count: number;
    progress: CloudBookDownloadProgress | null;
    canceling: boolean;
  }
  | { kind: "detached"; jobId: string; progress: CloudBookDownloadProgress | null; canceling: boolean; ended: boolean }
  | { kind: "result"; result: CloudBookDownloadResult }
  | { kind: "failed"; failure: CloudSyncFailure };

export type CloudBookDownloadCurrentState = "unread" | "reading" | "known" | "unknown";

export interface CloudBookDownloadView {
  panel: CloudBookDownloadPanel;
  collapsed: boolean;
  last: CloudBookDownloadResult | null;
  current: CloudBookDownloadCurrentState;
}

const INITIAL: CloudBookDownloadView = { panel: { kind: "closed" }, collapsed: false, last: null, current: "unread" };
let view: CloudBookDownloadView = INITIAL;
const listeners = new Set<() => void>();
let previewToken = 0;
let currentToken = 0;

function publish(next: Partial<CloudBookDownloadView>): void {
  view = { ...view, ...next };
  for (const listener of [...listeners]) listener();
}

function subscribe(listener: () => void): () => void {
  listeners.add(listener);
  return () => { listeners.delete(listener); };
}

function getSnapshot(): CloudBookDownloadView {
  return view;
}

export function useCloudBookDownload(): CloudBookDownloadView {
  return useSyncExternalStore(subscribe, getSnapshot, getSnapshot);
}

export function cloudBookDownloadView(): CloudBookDownloadView {
  return view;
}

export function cloudBookDownloadBusy(state: CloudBookDownloadView = view): boolean {
  return state.panel.kind === "running" || (state.panel.kind === "detached" && !state.panel.ended);
}

export function cloudBookDownloadCanStart(state: CloudBookDownloadView = view): boolean {
  return state.current === "known" && !cloudBookDownloadBusy(state) && !otherCloudBookTransferBusy("download");
}

function currentConnectionId(): string | null {
  return cloudSyncView().status?.connection?.connectionId ?? null;
}

function newJobId(): string {
  return crypto.randomUUID();
}

function readCurrent(): Promise<void> {
  const token = ++currentToken;
  publish({ current: "reading" });
  return cloudBookDownloadNative.current().then(
    (job) => {
      if (token !== currentToken) return;
      const panel = view.panel;
      if (panel.kind === "running") {
        publish({ current: "known" });
      } else if (job && panel.kind === "detached" && panel.jobId === job.jobId) {
        publish({ current: "known", panel: { ...panel, progress: job.progress } });
      } else if (job) {
        previewToken++;
        publish({
          current: "known",
          panel: { kind: "detached", jobId: job.jobId, progress: job.progress, canceling: false, ended: false },
          collapsed: panel.kind === "closed" ? true : panel.kind === "confirm" ? false : view.collapsed,
        });
      } else if (panel.kind === "detached") {
        publish({ current: "known", panel: { ...panel, ended: true, canceling: false } });
      } else {
        publish({ current: "known" });
      }
    },
    () => {
      if (token === currentToken) publish({ current: "unknown" });
    },
  );
}

export function readyDownloadHashes(preview: CloudBookDownloadPreview): string[] {
  return preview.books.filter((book) => book.ready).map((book) => book.contentHash);
}

function openConfirm(hashes: string[], connectionId: string | null, targetChanged: boolean): void {
  if (!claimCloudBookTransferSlot("download")) return;
  if (view.current === "unread" || view.current === "unknown") void readCurrent();
  const token = ++previewToken;
  publish({
    panel: { kind: "confirm", hashes, preview: null, selected: new Set(), failure: null, connectionId, targetChanged },
    collapsed: false,
  });
  // Do not fire a doomed preview IPC when status already confirms no drive is connected.
  if (cloudSyncView().status && !currentConnectionId()) return;
  void cloudBookDownloadNative.preview(hashes).then(
    (preview) => {
      if (token !== previewToken || view.panel.kind !== "confirm") return;
      const selected = new Set(readyDownloadHashes(preview));
      publish({
        panel: {
          ...view.panel,
          preview,
          selected,
          failure: null,
          connectionId: preview.connectionId || view.panel.connectionId,
        },
      });
    },
    (error: unknown) => {
      if (token !== previewToken || view.panel.kind !== "confirm") return;
      publish({ panel: { ...view.panel, preview: null, selected: new Set(), failure: asCloudSyncFailure(error) } });
    },
  );
}

export function retryCloudBookDownloadPreview(): void {
  const panel = view.panel;
  if (panel.kind !== "confirm") return;
  openConfirm(panel.hashes, currentConnectionId(), panel.targetChanged);
}

export function requestCloudBookDownload(hashes: string[]): void {
  const unique = [...new Set(hashes.filter((hash) => hash !== ""))];
  if (unique.length === 0) return;
  if (cloudBookDownloadBusy()) {
    publish({ collapsed: false });
    return;
  }
  openConfirm(unique, currentConnectionId(), false);
}

export function toggleCloudBookDownloadSelection(hash: string): void {
  const panel = view.panel;
  if (panel.kind !== "confirm" || !panel.preview) return;
  const book = panel.preview.books.find((item) => item.contentHash === hash && item.ready);
  if (!book) return;
  const next = new Set(panel.selected);
  if (next.has(hash)) next.delete(hash);
  else next.add(hash);
  publish({ panel: { ...panel, selected: next } });
}

export function setAllCloudBookDownloadSelection(checked: boolean): void {
  const panel = view.panel;
  if (panel.kind !== "confirm" || !panel.preview) return;
  const next = checked ? new Set(readyDownloadHashes(panel.preview)) : new Set<string>();
  publish({ panel: { ...panel, selected: next } });
}

function startJob(hashes: string[], titles: ReadonlyMap<string, string>, connectionId: string): void {
  if (hashes.length === 0 || !cloudBookDownloadCanStart()) return;
  previewToken++;
  const jobId = newJobId();
  publish({
    panel: { kind: "running", jobId, connectionId, titles, count: hashes.length, progress: null, canceling: false },
    collapsed: false,
  });
  const owns = (): boolean => view.panel.kind === "running" && view.panel.jobId === jobId;
  void cloudBookDownloadNative.download(jobId, hashes, (progress) => {
    if (progress.jobId !== jobId || !owns() || view.panel.kind !== "running") return;
    publish({ panel: { ...view.panel, progress } });
  }).then(
    (result) => {
      if (result.jobId !== jobId || !owns()) return;
      publish({ panel: { kind: "result", result }, last: result });
      if (result.downloaded > 0) void refreshCloudSyncStatus();
    },
    (error: unknown) => {
      if (!owns()) return;
      publish({ panel: { kind: "failed", failure: asCloudSyncFailure(error) }, collapsed: false });
    },
  );
}

export function confirmCloudBookDownload(): void {
  const panel = view.panel;
  if (panel.kind !== "confirm" || !panel.preview || !cloudBookDownloadCanStart()) return;
  const target = currentConnectionId();
  if (!target) return;
  if (panel.connectionId !== null && panel.connectionId !== target) {
    openConfirm(panel.hashes, target, true);
    return;
  }
  const chosen = panel.preview.books
    .filter((book) => book.ready && panel.selected.has(book.contentHash))
    .map((book) => book.contentHash);
  if (chosen.length === 0) return;
  const titles = new Map(panel.preview.books.map((book) => [book.contentHash, book.title || book.fileName]));
  startJob(chosen, titles, target);
}

export function failedDownloadHashes(result: CloudBookDownloadResult): string[] {
  return result.books
    .filter((book) => book.outcome === "failed" && book.code !== "private-shelf")
    .map((book) => book.contentHash);
}

export function remainingDownloadHashes(result: CloudBookDownloadResult): string[] {
  return result.books
    .filter(
      (book) =>
        (book.outcome === "failed" || book.outcome === "cancelled" || book.outcome === "not-attempted") &&
        book.code !== "private-shelf",
    )
    .map((book) => book.contentHash);
}

export function cloudBookDownloadOtherTarget(result: CloudBookDownloadResult): boolean {
  const target = currentConnectionId();
  return target !== null && target !== result.connectionId;
}

export function retryFailedCloudBookDownload(): void {
  const panel = view.panel;
  if (panel.kind !== "result") return;
  const hashes = failedDownloadHashes(panel.result);
  if (hashes.length === 0) return;
  const target = currentConnectionId();
  if (target !== panel.result.connectionId || !cloudBookDownloadCanStart()) {
    openConfirm(hashes, target, target !== panel.result.connectionId);
    return;
  }
  const titles = new Map(panel.result.books.map((book) => [book.contentHash, book.title]));
  startJob(hashes, titles, target);
}

export function resumeRemainingCloudBookDownload(): void {
  const panel = view.panel;
  if (panel.kind !== "result") return;
  const hashes = remainingDownloadHashes(panel.result);
  if (hashes.length === 0) return;
  const target = currentConnectionId();
  if (target !== panel.result.connectionId || !cloudBookDownloadCanStart()) {
    openConfirm(hashes, target, target !== panel.result.connectionId);
    return;
  }
  const titles = new Map(panel.result.books.map((book) => [book.contentHash, book.title]));
  startJob(hashes, titles, target);
}

export function cancelCloudBookDownload(): void {
  const panel = view.panel;
  if ((panel.kind !== "running" && panel.kind !== "detached") || panel.canceling) return;
  const jobId = panel.jobId;
  publish({ panel: { ...panel, canceling: true } });
  void cloudBookDownloadNative.cancel(jobId).then(
    (accepted) => {
      if (!accepted && view.panel.kind === "detached" && view.panel.jobId === jobId) void readCurrent();
    },
    () => {
      const current = view.panel;
      if ((current.kind === "running" || current.kind === "detached") && current.jobId === jobId) {
        publish({ panel: { ...current, canceling: false } });
      }
    },
  );
}

export async function refreshDetachedDownload(): Promise<void> {
  if (view.panel.kind === "detached") await readCurrent();
}

export async function rereadCloudBookDownload(): Promise<void> {
  if (view.current !== "reading") await readCurrent();
}

export async function recoverCloudBookDownload(): Promise<void> {
  if (view.current === "unread") await readCurrent();
}

export function collapseCloudBookDownload(): void {
  const kind = view.panel.kind;
  if (kind === "running" || kind === "detached") publish({ collapsed: true });
}

export function expandCloudBookDownload(): void {
  if (view.panel.kind !== "closed") publish({ collapsed: false });
}

export function closeCloudBookDownload(): void {
  if (cloudBookDownloadBusy()) {
    publish({ collapsed: true });
    return;
  }
  if (view.panel.kind === "confirm" && !view.panel.preview && !view.panel.failure) {
    void cloudBookDownloadNative.cancelPreview().catch(() => undefined);
  }
  previewToken++;
  publish({ panel: { kind: "closed" }, collapsed: false });
}

registerCloudBookTransferPeer("download", {
  isBusy: () => cloudBookDownloadBusy(),
  expand: () => expandCloudBookDownload(),
  dismissIfIdle: () => {
    if (!cloudBookDownloadBusy() && view.panel.kind !== "closed") closeCloudBookDownload();
  },
});

export function resetCloudBookDownloadStoreForTest(): void {
  view = INITIAL;
  listeners.clear();
  previewToken = 0;
  currentToken = 0;
}
