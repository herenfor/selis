import type { ScanChapters } from "./readerSearchSource";
import { BudgetedZip as SelectiveEpubArchive, type ArchiveEntry } from "./zipBudget";

export { SelectiveEpubArchive };
export type { ArchiveEntry } from "./zipBudget";

export class ArchiveClosedError extends Error {
  constructor(message = "归档已关闭") {
    super(message);
    this.name = "ArchiveClosedError";
  }
}

/**
 * Worker 发回结果时转移输出 buffer，避免再复制几百 MB。
 * 仅传 extract 的新结果；不可传给持有这些 buffer 的另一份缓存。
 */
export function outputTransferList(files: ReadonlyMap<string, Uint8Array>): ArrayBuffer[] {
  return [...new Set([...files.values()].map((data) => data.buffer as ArrayBuffer))];
}

/**
 * 一个 Worker 的后台请求分批，批间让消息循环处理显式目标。
 * 预算仅为调度单位，不是合法文件大小限制：超大单项单独处理。
 * 第一版 8MiB 解压字节/批；实机可调，不按书名或后缀硬编码。
 */
export function takeArchiveBatch(
  paths: readonly string[],
  directory: ReadonlyMap<string, ArchiveEntry>,
  budget = 8 * 1024 * 1024,
): string[] {
  const result: string[] = [];
  let bytes = 0;
  for (const path of paths) {
    const entry = directory.get(path);
    if (!entry) throw new Error(`EPUB 资源不存在：${path}`);
    if (result.length && bytes + entry.expandedBytes > budget) break;
    result.push(path);
    bytes += entry.expandedBytes;
  }
  return result;
}

export interface ArchiveClient {
  scanChapters?: ScanChapters;
  readonly openTimings?: { verifyMs: number; directoryMs: number; directoryTransferMs: number };
  readonly directory: ReadonlyMap<string, ArchiveEntry>;
  readonly protocolScopePrefix?: string;
  protocolUrlFor?(path: string): string | undefined;
  extract(paths: readonly string[], signal?: AbortSignal): Promise<Map<string, Uint8Array>>;
  close(): void;
}

export interface CreateArchiveClientOptions {
  /**
   * When true, transfer `[bytes.buffer]` to the archive Worker with zero copy
   * if `bytes` owns the entire standalone `ArrayBuffer` (`byteOffset === 0 &&
   * byteLength === bytes.buffer.byteLength`). Callers must not read `bytes`
   * after enabling this option.
   */
  transfer?: boolean;
}

export class SyncArchiveClient implements ArchiveClient {
  private archive: SelectiveEpubArchive | null;

  constructor(bytes: Uint8Array) {
    this.archive = new SelectiveEpubArchive(bytes);
  }

  get directory(): ReadonlyMap<string, ArchiveEntry> {
    if (!this.archive) throw new Error("归档已关闭");
    return this.archive.directory;
  }

  async extract(paths: readonly string[]): Promise<Map<string, Uint8Array>> {
    if (!this.archive) throw new ArchiveClosedError();
    return this.archive.extract(paths);
  }

  close(): void {
    if (this.archive) {
      this.archive.close();
      this.archive = null;
    }
  }
}

export class WorkerArchiveClient implements ArchiveClient {
  private worker: Worker | null;
  readonly directory: Map<string, ArchiveEntry>;
  private nextId = 1;
  private pending = new Map<number, { resolve: (val: any) => void; reject: (err: any) => void }>();

  constructor(worker: Worker, directory: ArchiveEntry[]) {
    this.worker = worker;
    this.directory = new Map(directory.map((entry) => [entry.name, entry]));
    this.worker.onmessage = (e: MessageEvent) => {
      const { id, payload, error } = e.data;
      const p = this.pending.get(id);
      if (!p) return;
      this.pending.delete(id);
      if (error) {
        p.reject(new Error(error));
      } else {
        p.resolve(payload);
      }
    };
    this.worker.onerror = (e) => {
      for (const p of this.pending.values()) {
        p.reject(new Error(`Worker error: ${e.message}`));
      }
      this.pending.clear();
    };
  }

  async extract(paths: readonly string[]): Promise<Map<string, Uint8Array>> {
    if (!this.worker) throw new ArchiveClosedError();
    const id = this.nextId++;
    return new Promise<Map<string, Uint8Array>>((resolve, reject) => {
      this.pending.set(id, {
        resolve: (entries: Array<[string, Uint8Array]>) => resolve(new Map(entries)),
        reject,
      });
      this.worker!.postMessage({ id, type: "extract", paths });
    });
  }

  close(): void {
    const closed = new ArchiveClosedError();
    for (const p of this.pending.values()) p.reject(closed);
    this.pending.clear();
    if (this.worker) {
      this.worker.postMessage({ type: "close" });
      this.worker.terminate();
      this.worker = null;
    }
    this.directory.clear();
  }
}

class ArchiveWorkerParseError extends Error {}

export function canTransferArchiveBytes(bytes: Uint8Array): boolean {
  return (
    bytes.buffer instanceof ArrayBuffer &&
    bytes.byteOffset === 0 &&
    bytes.byteLength === bytes.buffer.byteLength
  );
}

export async function createArchiveClient(
  bytes: Uint8Array,
  options: CreateArchiveClientOptions = {},
): Promise<ArchiveClient> {
  return createZipArchiveClient(bytes, options);
}

export async function createZipArchiveClient(
  bytes: Uint8Array,
  options: CreateArchiveClientOptions = {},
): Promise<ArchiveClient> {
  if (typeof Worker !== "undefined") {
    try {
      const worker = new Worker(new URL("./archiveWorker.ts", import.meta.url), { type: "module" });
      const transfer = options.transfer === true && canTransferArchiveBytes(bytes);
      const initPromise = new Promise<ArchiveClient>((resolve, reject) => {
        let initPosted = false;
        const postInit = () => {
          if (initPosted) return;
          initPosted = true;
          if (transfer) {
            worker.postMessage({ id: 0, type: "init", bytes }, [bytes.buffer]);
          } else {
            worker.postMessage({ id: 0, type: "init", bytes });
          }
        };
        const timeout = setTimeout(() => {
          worker.terminate();
          reject(new Error("Worker 初始化超时"));
        }, 5000);
        worker.onmessage = (e: MessageEvent) => {
          if (e.data?.type === "ready") {
            postInit();
            return;
          }
          clearTimeout(timeout);
          if (e.data?.type === "init:ok") {
            resolve(new WorkerArchiveClient(worker, e.data.directory));
          } else if (e.data?.type === "init:error") {
            worker.terminate();
            reject(new ArchiveWorkerParseError(e.data?.error || "归档解析失败"));
          } else {
            worker.terminate();
            reject(new Error(e.data?.error || "Worker 初始化失败"));
          }
        };
        worker.onerror = (e) => {
          clearTimeout(timeout);
          worker.terminate();
          reject(new Error(e.message || "Worker 创建错误"));
        };
        // For non-transfer callers `bytes` is cloned so posting immediately stays
        // compatible with mocks; for `transfer: true`, wait for the Worker's
        // `"ready"` signal so module load failure/timeout never detaches `bytes.buffer` (P2-02 #07).
        if (!transfer) {
          postInit();
        }
      });
      return await initPromise;
    } catch (error) {
      // A genuine ZIP parse error reported by the Worker must propagate instead
      // of retrying on a detached 0-byte buffer.
      if (error instanceof ArchiveWorkerParseError || bytes.byteLength === 0) {
        throw error;
      }
      // Worker creation/startup unavailable: fall back to synchronous parsing.
    }
  }
  return new SyncArchiveClient(bytes);
}
