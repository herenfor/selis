import { Channel, invoke } from "@tauri-apps/api/core";

/**
 * Manual original-book download from the connected WebDAV space
 * (src-tauri/src/cloud_sync/book_download). The backend checks shards,
 * streams bytes directly to staging, verifies SHA-256 and book structure,
 * publishes to the managed library and commits cloud progress/notes into
 * SQLite. A rejected command carries the cloud sync Failure shape.
 */

export type CloudBookDownloadPhase = "preparing" | "checking" | "downloading" | "retrying" | "verifying" | "importing";
export type CloudBookDownloadStatus = "completed" | "partial" | "cancelled" | "stopped";
export type CloudBookDownloadOutcome = "downloaded" | "already-local" | "failed" | "cancelled" | "not-attempted";

export interface CloudBookDownloadPreviewBook {
  contentHash: string;
  title: string;
  creator: string;
  fileName: string;
  extension: string;
  bytes: number;
  ready: boolean;
  code: string | null;
}

export interface CloudBookDownloadPreview {
  connectionId: string;
  books: CloudBookDownloadPreviewBook[];
  totalBytes: number;
}

export interface CloudBookDownloadProgress {
  jobId: string;
  connectionId: string;
  phase: CloudBookDownloadPhase;
  /** 0-based position of the current book in the batch. */
  index: number;
  count: number;
  contentHash: string;
  bookReceived: number;
  bookTotal: number;
  batchReceived: number;
  batchTotal: number;
}

export interface CloudBookDownloadItem {
  contentHash: string;
  title: string;
  outcome: CloudBookDownloadOutcome;
  code: string | null;
  bytes: number;
}

export interface CloudBookDownloadResult {
  jobId: string;
  connectionId: string;
  status: CloudBookDownloadStatus;
  books: CloudBookDownloadItem[];
  downloaded: number;
  alreadyLocal: number;
  failed: number;
  cancelled: number;
  notAttempted: number;
}

export interface CloudBookDownloadCurrent {
  jobId: string;
  connectionId: string;
  progress: CloudBookDownloadProgress | null;
}

export const cloudBookDownloadNative = {
  preview: (bookHashes: string[]) => invoke<CloudBookDownloadPreview>("cloud_book_download_preview", { bookHashes }),
  cancelPreview: () => invoke<void>("cloud_book_download_cancel_preview"),
  download: (jobId: string, bookHashes: string[], onProgress: (progress: CloudBookDownloadProgress) => void) => {
    const channel = new Channel<CloudBookDownloadProgress>(onProgress);
    return invoke<CloudBookDownloadResult>("cloud_book_download", { jobId, bookHashes, onProgress: channel });
  },
  cancel: (jobId: string) => invoke<boolean>("cloud_book_download_cancel", { jobId }),
  current: () => invoke<CloudBookDownloadCurrent | null>("cloud_book_download_current"),
};
