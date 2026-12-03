import type { TextProjectionPreferences } from "../../render/textProjection/types";
import type {
  ChapterAnalysisData,
  SanitizeChapterDataInput,
  SanitizeChapterDataOutput,
} from "./chapterAstEngine";
import { ChapterPipelineRuntime } from "./chapterPipeline.worker";
import type { PrecomputedChapterProjection } from "./projectionPayload";
import {
  CHAPTER_PIPELINE_PROTOCOL,
  type ChapterPipelineRequest,
  type ChapterPipelineResponse,
  type ChapterPipelineWorkerFactory,
  type ChapterPipelineWorkerLike,
  type CountChapterItem,
  type CountChapterResultItem,
} from "./protocol";

export type ChapterPipelinePriority = 0 | 1 | 2;

export interface ChapterPipelineClientOptions {
  readonly workerFactory?: ChapterPipelineWorkerFactory;
  /** Disable automatic browser Worker creation (for deterministic fallback tests). */
  readonly disableWorker?: boolean;
}

interface QueuedCall {
  readonly requestId: number;
  readonly priority: ChapterPipelinePriority;
  readonly request: Exclude<
    ChapterPipelineRequest,
    { type: "cancel" } | { type: "evict-book" }
  >;
  readonly signal?: AbortSignal;
  readonly resolve: (response: ChapterPipelineResponse) => void;
  readonly reject: (error: unknown) => void;
  abortListener?: () => void;
}

function abortError(): Error {
  return typeof DOMException !== "undefined"
    ? new DOMException("操作已取消", "AbortError")
    : Object.assign(new Error("操作已取消"), { name: "AbortError" });
}

function defaultBrowserWorkerFactory(): ChapterPipelineWorkerLike {
  return new Worker(
    new URL("./chapterPipeline.worker.ts", import.meta.url),
    { type: "module" },
  ) as unknown as ChapterPipelineWorkerLike;
}

/**
 * Priority-aware singleton RPC client for the chapter-pipeline Web Worker.
 * - Foreground chapter `analyze` / `sanitize` / `project-texts` (priority 0)
 *   always preempt background `count-batch` (priority 2).
 * - At most 1 background `count-batch` is dispatched at a time so counting
 *   never queues ahead of chapter opening or page turns.
 * - Automatically falls back to the exact same pure `ChapterPipelineRuntime`
 *   in Node/Vitest or environments where Web Workers cannot be instantiated.
 */
export class ChapterPipelineClient {
  private readonly workerFactory: ChapterPipelineWorkerFactory | null;
  private worker: ChapterPipelineWorkerLike | null = null;
  private workerBroken = false;
  private workerConfirmed = false;
  private readonly fallbackRuntime = new ChapterPipelineRuntime();

  private nextRequestId = 1;
  private readonly queue: QueuedCall[] = [];
  private readonly inflight = new Map<number, QueuedCall>();
  private inflightBackgroundCount = 0;

  constructor(options: ChapterPipelineClientOptions = {}) {
    if (options.disableWorker) {
      this.workerFactory = null;
    } else if (options.workerFactory) {
      this.workerFactory = options.workerFactory;
    } else if (typeof Worker !== "undefined") {
      this.workerFactory = defaultBrowserWorkerFactory;
    } else {
      this.workerFactory = null;
    }
  }

  /** True when requests execute off the main thread in a Web Worker. */
  get hasWorker(): boolean {
    return this.workerFactory !== null && !this.workerBroken;
  }

  private ensureWorker(): ChapterPipelineWorkerLike | null {
    if (!this.workerFactory || this.workerBroken) return null;
    if (this.worker) return this.worker;
    try {
      const worker = this.workerFactory();
      this.worker = worker;
      this.workerConfirmed = false;
      worker.addEventListener("message", (event) => {
        if (this.worker !== worker) return;
        this.handleWorkerMessage(event.data);
      });
      worker.addEventListener("error", (event) => {
        if (this.worker !== worker) return;
        const message = event?.message || "章节处理 Worker 异常终止";
        this.handleWorkerCrash(worker, new Error(message));
      });
      return worker;
    } catch {
      this.worker = null;
      this.workerConfirmed = false;
      this.workerBroken = true;
      return null;
    }
  }

  private handleWorkerMessage(response: ChapterPipelineResponse): void {
    if (!response || response.protocol !== CHAPTER_PIPELINE_PROTOCOL) return;
    this.workerConfirmed = true;
    const call = this.inflight.get(response.requestId);
    if (!call) return;
    this.settleInflight(call);
    if (response.type === "error") {
      call.reject(new Error(response.error));
    } else {
      call.resolve(response);
    }
    this.pumpQueue();
  }

  private handleWorkerCrash(crashed: ChapterPipelineWorkerLike, error: Error): void {
    if (this.worker !== crashed) return;
    const confirmed = this.workerConfirmed;
    this.worker = null;
    this.workerConfirmed = false;
    try {
      crashed.terminate();
    } catch {
      // ignore
    }
    // If this Worker instance never successfully processed a single message
    // (including a replacement instance failing on startup), permanently switch
    // to the in-process fallback so active and subsequent chapters never stall.
    if (!confirmed) {
      this.workerBroken = true;
    }
    const active = [...this.inflight.values()];
    this.inflight.clear();
    this.inflightBackgroundCount = 0;
    for (const call of active) {
      this.detachAbort(call);
      if (this.workerBroken) {
        void this.runFallback(call);
      } else {
        call.reject(error);
      }
    }
    this.pumpQueue();
  }

  private detachAbort(call: QueuedCall): void {
    if (call.signal && call.abortListener) {
      call.signal.removeEventListener("abort", call.abortListener);
      call.abortListener = undefined;
    }
  }

  private settleInflight(call: QueuedCall): void {
    this.inflight.delete(call.requestId);
    if (call.priority === 2) {
      this.inflightBackgroundCount = Math.max(0, this.inflightBackgroundCount - 1);
    }
    this.detachAbort(call);
  }

  private async runFallback(call: QueuedCall): Promise<void> {
    if (call.signal?.aborted) {
      call.reject(abortError());
      return;
    }
    try {
      const response = await this.fallbackRuntime.handle(call.request);
      if (call.signal?.aborted) {
        call.reject(abortError());
        return;
      }
      if (!response) {
        call.reject(new Error("章节处理未返回结果"));
        return;
      }
      if (response.type === "error") {
        call.reject(new Error(response.error));
        return;
      }
      call.resolve(response);
    } catch (error) {
      call.reject(error);
    }
  }

  private enqueue(call: QueuedCall): void {
    let insertAt = this.queue.length;
    for (let i = 0; i < this.queue.length; i++) {
      if (this.queue[i].priority > call.priority) {
        insertAt = i;
        break;
      }
    }
    this.queue.splice(insertAt, 0, call);
  }

  private pumpQueue(): void {
    while (this.queue.length > 0) {
      const next = this.queue[0];
      if (next.priority === 2 && (this.inflightBackgroundCount > 0 || this.hasForegroundInflight())) {
        return;
      }
      this.queue.shift();
      if (next.signal?.aborted) {
        this.detachAbort(next);
        next.reject(abortError());
        continue;
      }
      const worker = this.ensureWorker();
      if (!worker) {
        this.detachAbort(next);
        void this.runFallback(next);
        continue;
      }
      this.inflight.set(next.requestId, next);
      if (next.priority === 2) this.inflightBackgroundCount++;
      try {
        worker.postMessage(next.request);
      } catch (error) {
        this.settleInflight(next);
        this.workerBroken = true;
        void this.runFallback(next);
        if (error instanceof Error) continue;
      }
    }
  }

  private hasForegroundInflight(): boolean {
    for (const call of this.inflight.values()) {
      if (call.priority < 2) return true;
    }
    return false;
  }

  private send<T extends ChapterPipelineResponse["type"]>(
    buildRequest: (requestId: number) => Exclude<
      ChapterPipelineRequest,
      { type: "cancel" } | { type: "evict-book" }
    >,
    expectedType: T,
    priority: ChapterPipelinePriority,
    signal?: AbortSignal,
  ): Promise<Extract<ChapterPipelineResponse, { type: T }>> {
    if (signal?.aborted) return Promise.reject(abortError());
    const requestId = this.nextRequestId++;
    const request = buildRequest(requestId);

    return new Promise((resolve, reject) => {
      const call: QueuedCall = {
        requestId,
        priority,
        request,
        signal,
        resolve: (response) => {
          if (response.type !== expectedType) {
            reject(new Error(`意外的章节处理响应类型：${response.type}`));
            return;
          }
          resolve(response as Extract<ChapterPipelineResponse, { type: T }>);
        },
        reject,
      };
      if (signal) {
        call.abortListener = () => {
          const queuedIndex = this.queue.indexOf(call);
          if (queuedIndex >= 0) {
            this.queue.splice(queuedIndex, 1);
            this.detachAbort(call);
            call.reject(abortError());
            return;
          }
          if (this.inflight.has(requestId)) {
            this.settleInflight(call);
            try {
              this.worker?.postMessage({
                protocol: CHAPTER_PIPELINE_PROTOCOL,
                type: "cancel",
                requestId,
              });
            } catch {
              // ignore
            }
            call.reject(abortError());
            this.pumpQueue();
          } else {
            this.fallbackRuntime.cancel(requestId);
          }
        };
        signal.addEventListener("abort", call.abortListener, { once: true });
      }
      this.enqueue(call);
      this.pumpQueue();
    });
  }

  async analyzeChapter(params: {
    bookSessionId?: string;
    path: string;
    html: string;
    strictXml: boolean;
    priority?: ChapterPipelinePriority;
    signal?: AbortSignal;
  }): Promise<ChapterAnalysisData> {
    const response = await this.send(
      (requestId) => ({
        protocol: CHAPTER_PIPELINE_PROTOCOL,
        type: "analyze",
        requestId,
        bookSessionId: params.bookSessionId,
        path: params.path,
        html: params.html,
        strictXml: params.strictXml,
      }),
      "analyze:ok",
      params.priority ?? 0,
      params.signal,
    );
    return response.result;
  }

  async sanitizeChapter(params: {
    bookSessionId?: string;
    path: string;
    html: string;
    input: SanitizeChapterDataInput;
    priority?: ChapterPipelinePriority;
    signal?: AbortSignal;
  }): Promise<SanitizeChapterDataOutput> {
    const response = await this.send(
      (requestId) => ({
        protocol: CHAPTER_PIPELINE_PROTOCOL,
        type: "sanitize",
        requestId,
        bookSessionId: params.bookSessionId,
        path: params.path,
        html: params.html,
        input: params.input,
      }),
      "sanitize:ok",
      params.priority ?? 0,
      params.signal,
    );
    return response.result;
  }

  async countBatch(params: {
    bookSessionId?: string;
    items: readonly CountChapterItem[];
    signal?: AbortSignal;
  }): Promise<CountChapterResultItem[]> {
    const response = await this.send(
      (requestId) => ({
        protocol: CHAPTER_PIPELINE_PROTOCOL,
        type: "count-batch",
        requestId,
        bookSessionId: params.bookSessionId,
        items: params.items,
      }),
      "count-batch:ok",
      2,
      params.signal,
    );
    return response.results;
  }

  async projectTexts(
    preferences: TextProjectionPreferences,
    texts: readonly string[],
    signal?: AbortSignal,
  ): Promise<PrecomputedChapterProjection> {
    const response = await this.send(
      (requestId) => ({
        protocol: CHAPTER_PIPELINE_PROTOCOL,
        type: "project-texts",
        requestId,
        preferences,
        texts,
      }),
      "project-texts:ok",
      0,
      signal,
    );
    return response.result;
  }

  async warmTextProjection(
    preferences: TextProjectionPreferences,
    signal?: AbortSignal,
  ): Promise<string> {
    const response = await this.send(
      (requestId) => ({
        protocol: CHAPTER_PIPELINE_PROTOCOL,
        type: "warm-projection",
        requestId,
        preferences,
      }),
      "warm-projection:ok",
      1,
      signal,
    );
    return response.version;
  }

  evictBook(bookSessionId: string): void {
    this.fallbackRuntime.evictBook(bookSessionId);
    if (this.worker) {
      try {
        this.worker.postMessage({
          protocol: CHAPTER_PIPELINE_PROTOCOL,
          type: "evict-book",
          bookSessionId,
        });
      } catch {
        // ignore
      }
    }
  }

  dispose(): void {
    const active = [...this.inflight.values(), ...this.queue.splice(0)];
    this.inflight.clear();
    this.inflightBackgroundCount = 0;
    for (const call of active) {
      this.detachAbort(call);
      call.reject(abortError());
    }
    if (this.worker) {
      try {
        this.worker.terminate();
      } catch {
        // ignore
      }
      this.worker = null;
    }
  }
}

let sharedClient: ChapterPipelineClient | null = null;

export function getChapterPipelineClient(): ChapterPipelineClient {
  if (!sharedClient) {
    sharedClient = new ChapterPipelineClient();
  }
  return sharedClient;
}

export function resetChapterPipelineClientForTests(): void {
  sharedClient?.dispose();
  sharedClient = null;
}
