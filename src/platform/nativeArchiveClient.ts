import type { ScanChapters, ScannedChapter, NativeResultRequest } from "../core/readerSearchSource";
/** Native archive session client used by desktop/Android reader and corpus Worker. */
import {
  ArchiveClosedError,
  type ArchiveClient,
  type ArchiveEntry,
} from "../core/selectiveArchive";
import {
  isSelisProtocolEligibleEntry,
  selisArchiveEntryUrl,
  selisArchiveScopePrefix,
} from "./selisProtocol";

export type ArchiveInvoke = <T>(command: string, args: Record<string, unknown>) => Promise<T>;

interface OpenInfo {
  protocolVersion: 1;
  sessionId: string;
  entryCount: number;
  chunkBytes: number;
  verifyMs?: number;
  directoryMs?: number;
  compactDirectory?: boolean;
}

interface NativeEntry extends ArchiveEntry {
  entryIndex: number;
  stored?: boolean;
}

interface DirectoryPage {
  entries: NativeEntry[];
  next: number | null;
}

class EntryReadAborted extends Error {
  override name = "AbortError";
}

function checkEntryRead(signal?: AbortSignal): void {
  if (signal?.aborted) throw new EntryReadAborted("归档条目读取已取消");
}

const CHUNK_BYTES = 512 * 1024;

export async function createNativeArchiveClient(
  contentHash: string,
  invoke: ArchiveInvoke,
  signal?: AbortSignal,
  textEncoding?: string,
  readerSearch = false,
  protocolOrigin?: string,
): Promise<ArchiveClient> {
  if (signal?.aborted) throw new ArchiveClosedError();
  const info = await invoke<OpenInfo>("linked_library_archive_open", { contentHash, ...(textEncoding ? { textEncoding } : {}) });
  const client = new NativeArchiveClient(info, invoke, signal, protocolOrigin);
  if (readerSearch) client.scanChapters = client.scan.bind(client);
  try {
    if (info.protocolVersion !== 1 || info.chunkBytes !== CHUNK_BYTES) {
      throw new Error("原生归档协议不匹配");
    }
    await client.initialize();
    return client;
  } catch (error) {
    client.close();
    throw error;
  }
}

class NativeArchiveClient implements ArchiveClient {
  readonly directory = new Map<string, NativeEntry>();
  openTimings?: ArchiveClient["openTimings"];
  readonly protocolScopePrefix?: string;

  private closed = false;
  private tail: Promise<void> = Promise.resolve();
  private readonly shutdown: Promise<never>;
  private rejectShutdown!: (error: ArchiveClosedError) => void;
  private readonly onAbort = () => this.close();

  constructor(
    private readonly info: OpenInfo,
    private readonly invoke: ArchiveInvoke,
    private readonly signal?: AbortSignal,
    private readonly protocolOrigin?: string,
  ) {
    this.protocolScopePrefix = protocolOrigin
      ? selisArchiveScopePrefix(info.sessionId, protocolOrigin)
      : undefined;
    this.shutdown = new Promise((_, reject) => {
      this.rejectShutdown = reject;
    });
    // Closing an idle client must not create an unhandled rejection.
    void this.shutdown.catch(() => undefined);
    signal?.addEventListener("abort", this.onAbort, { once: true });
    if (signal?.aborted) this.close();
  }

  protocolUrlFor(path: string): string | undefined {
    if (this.closed || !this.protocolOrigin) return undefined;
    const entry = this.directory.get(path);
    if (!entry || !isSelisProtocolEligibleEntry(entry)) return undefined;
    return selisArchiveEntryUrl(this.info.sessionId, entry.entryIndex, entry.name, this.protocolOrigin);
  }

  private requireOpen(): void {
    if (this.closed) throw new ArchiveClosedError();
  }

  private async loadCompactDirectory(): Promise<boolean> {
    const bytes = await Promise.race([
      this.invoke<ArrayBuffer>("linked_library_archive_compact_directory", { sessionId: this.info.sessionId }),
      this.shutdown,
    ]);
    this.requireOpen();
    if (bytes.byteLength === 0) return false;
    if (bytes.byteLength > CHUNK_BYTES) throw new Error("原生归档压缩目录过大");
    const reader = new Blob([bytes]).stream().pipeThrough(new DecompressionStream("deflate")).getReader();
    const decoder = new TextDecoder("utf-8", { fatal: true });
    let text = "", length = 0;
    try {
      for (;;) {
        const { value, done } = await Promise.race([reader.read(), this.shutdown]);
        if (done) break;
        length += value.byteLength;
        if (length > 4 * 1024 * 1024) throw new Error("原生归档目录过大");
        text += decoder.decode(value, { stream: true });
      }
    } finally {
      void reader.cancel().catch(() => undefined);
    }
    this.requireOpen();
    const rows: unknown = JSON.parse(text + decoder.decode());
    if (!Array.isArray(rows) || rows.length !== this.info.entryCount) throw new Error("归档目录不完整");
    for (const row of rows) {
      if (!Array.isArray(row) || (row.length !== 4 && row.length !== 5) || typeof row[1] !== "string" ||
          [row[0], row[2], row[3]].some(value => !Number.isSafeInteger(value) || value < 0) ||
          (row.length === 5 && typeof row[4] !== "boolean")) {
        throw new Error("原生归档压缩目录格式错误");
      }
      const [entryIndex, name, compressedBytes, expandedBytes] = row;
      const stored = row.length === 5 ? (row[4] as boolean) : undefined;
      this.directory.set(name, stored === undefined
        ? { entryIndex, name, compressedBytes, expandedBytes }
        : { entryIndex, name, compressedBytes, expandedBytes, stored });
    }
    return true;
  }

  private noteDirectoryTime(started: number): void {
    const { verifyMs, directoryMs } = this.info;
    if (verifyMs !== undefined && directoryMs !== undefined) {
      this.openTimings = { verifyMs, directoryMs, directoryTransferMs: performance.now() - started };
    }
  }

  async initialize(): Promise<void> {
    const started = performance.now();
    if (this.info.compactDirectory && typeof DecompressionStream === "function" && await this.loadCompactDirectory()) {
      this.noteDirectoryTime(started);
      return;
    }
    let start = 0;
    do {
      this.requireOpen();
      const page = await Promise.race([
        this.invoke<DirectoryPage>("linked_library_archive_directory", {
          sessionId: this.info.sessionId,
          start,
        }),
        this.shutdown,
      ]);
      this.requireOpen();
      for (const entry of page.entries) {
        if (!Number.isSafeInteger(entry.expandedBytes) || entry.expandedBytes < 0) {
          throw new Error("归档资源大小无法表示");
        }
        // Preserve the current archive's last-entry-wins duplicate-name mapping.
        this.directory.set(entry.name, entry);
      }
      const end = start + page.entries.length;
      if (page.next === null) {
        if (end !== this.info.entryCount) throw new Error("归档目录不完整");
        this.noteDirectoryTime(started);
        return;
      }
      if (page.next !== end || end <= start || end >= this.info.entryCount) {
        throw new Error("归档目录游标错误");
      }
      start = end;
    } while (true);
  }

  scanChapters?: ScanChapters;

  async scan(paths: readonly string[], phrase: string, tokens: string[], signal?: AbortSignal, request?: NativeResultRequest): Promise<ScannedChapter[]> {
    const results: ScannedChapter[] = paths.map(() => ({ kind: "compatibility" }));
    const jobs = paths.flatMap((path, position) => {
      const entry = this.directory.get(path);
      return entry && entry.expandedBytes < CHUNK_BYTES ? [{ entry, position }] : [];
    });
    // Join the same entry queue as reading/preloading. Never interrupt a partially read ZIP entry.
    for (let start = 0; start < jobs.length;) {
      let end = start, bytes = 0;
      do { bytes += jobs[end++].entry.expandedBytes; }
      while (end < jobs.length && end - start < 32 && bytes + jobs[end].entry.expandedBytes <= CHUNK_BYTES);
      const batch = jobs.slice(start, end);
      const task = this.tail.then(async () => {
        this.requireOpen();
        checkEntryRead(signal);
        const rows = await this.invoke<ScannedChapter[]>("reader_search_batch", {
          sessionId: this.info.sessionId, indices: batch.map(job => job.entry.entryIndex), phrase, tokens, ...(request && { request }),
        });
        this.requireOpen();
        checkEntryRead(signal);
        if (rows.length !== batch.length) throw new Error("书内搜索批次不完整");
        batch.forEach((job, i) => { results[job.position] = rows[i]; });
      });
      this.tail = task.then(() => undefined, () => undefined);
      await Promise.race([task, this.shutdown]);
      start = end;
    }
    return results;
  }

  private readEntry(path: string, signal?: AbortSignal): Promise<Uint8Array> {
    // Queue one entry, not an entire preload batch. Another request can run at
    // the resource boundary without interleaving two deflate cursors.
    const task = this.tail.then(async () => {
      this.requireOpen();
      checkEntryRead(signal);
      const entry = this.directory.get(path);
      if (!entry) throw new Error("EPUB 资源不存在");
      // One destination per entry. No chunk array, concat or repeated copies.
      const bytes = new Uint8Array(entry.expandedBytes);
      let offset = 0;
      do {
        this.requireOpen();
        const buffer = await this.invoke<ArrayBuffer>("linked_library_archive_read", {
          sessionId: this.info.sessionId,
          entryIndex: entry.entryIndex,
          offset,
        });
        this.requireOpen();
        const chunk = new Uint8Array(buffer);
        const expected = Math.min(CHUNK_BYTES, entry.expandedBytes - offset);
        if (chunk.byteLength !== expected) throw new Error("归档资源分块长度错误");
        checkEntryRead(signal);
        bytes.set(chunk, offset);
        offset += chunk.byteLength;
        // Even an empty entry requires one native read for EOF/CRC validation.
      } while (offset < entry.expandedBytes);
      return bytes;
    });
    const checked = task.catch((error: unknown) => {
      if (!(error instanceof EntryReadAborted)) this.close();
      throw error;
    });
    this.tail = checked.then(() => undefined, () => undefined);
    // Reject callers immediately on close; a late IPC reply cannot refill caches.
    return Promise.race([checked, this.shutdown]);
  }

  async extract(paths: readonly string[], signal?: AbortSignal): Promise<Map<string, Uint8Array>> {
    this.requireOpen();
    const result = new Map<string, Uint8Array>();
    for (const path of new Set(paths)) result.set(path, await this.readEntry(path, signal));
    this.requireOpen();
    return result;
  }

  close(): void {
    if (this.closed) return;
    this.closed = true;
    this.signal?.removeEventListener("abort", this.onAbort);
    this.directory.clear();
    this.rejectShutdown(new ArchiveClosedError());
    // The native close command removes the registry entry before replying;
    // window-destroy cleanup also owns pending opens and any remaining sessions.
    void this.invoke<void>("linked_library_archive_close", {
      sessionId: this.info.sessionId,
    }).catch(() => {
      console.warn("原生归档关闭请求失败；等待窗口会话清理");
    });
  }
}
