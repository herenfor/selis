import {
  createByokAiStreamChannel,
  invokeByokAiCancelChat,
  invokeByokAiStreamChat,
} from "../../platform/byokAiBridge";
import {
  buildPreviewProtocolRequest,
  getByokAiConfigSnapshot,
  isLocalNetworkBaseUrl,
  isTauriEnv,
  previewByokApiKey,
  type ByokAiConfig,
} from "./config";
import { createSseDeltaParser, splitPrefilledThink } from "./sseParser";

export interface ByokChatMessage {
  readonly role: "system" | "user" | "assistant" | "developer";
  readonly content: string;
}


function newRequestId(): string {
  if (typeof crypto !== "undefined" && typeof crypto.randomUUID === "function") {
    return crypto.randomUUID();
  }
  return `byok-${Date.now().toString(36)}-${Math.random().toString(36).slice(2, 10)}`;
}

export interface ByokChatStreamOptions {
  readonly messages: readonly ByokChatMessage[];
  readonly requestId?: string;
  readonly signal?: AbortSignal;
  readonly onDelta: (text: string) => void;
  readonly onReasoning?: (text: string) => void;
  readonly temperature?: number;
  readonly maxTokens?: number;
  /** Used only by the explicit browser-preview fetch fallback. */
  readonly config?: ByokAiConfig;
}

export interface ByokChatStreamResult {
  readonly text: string;
  readonly reasoning: string;
  readonly cancelled: boolean;
}


function isCancelledError(error: unknown, signal?: AbortSignal): boolean {
  if (signal?.aborted) return true;
  if (error === "cancelled") return true;
  return error instanceof Error && (error.name === "AbortError" || error.message === "cancelled");
}

async function runPreviewChatStream(options: ByokChatStreamOptions): Promise<ByokChatStreamResult> {
  const config = options.config ?? getByokAiConfigSnapshot();
  if (!config.baseUrl.trim() || !config.model.trim()) throw new Error("not-configured");
  const key = previewByokApiKey();
  if (!key && !isLocalNetworkBaseUrl(config.baseUrl)) throw new Error("no-api-key");
  const controller = new AbortController();
  const onAbort = () => controller.abort();
  options.signal?.addEventListener("abort", onAbort, { once: true });
  const parser = createSseDeltaParser();
  let full = "";
  let reasoning = "";
  const accept = (batch: { readonly deltas: readonly string[]; readonly reasoningDeltas: readonly string[] }) => {
    for (const r of batch.reasoningDeltas) {
      reasoning += r;
      options.onReasoning?.(r);
    }
    for (const delta of batch.deltas) {
      full += delta;
      options.onDelta(delta);
    }
  };
  try {
    const req = buildPreviewProtocolRequest(config, options.messages, {
      stream: true,
      temperature: options.temperature,
      maxTokens: options.maxTokens,
      apiKey: key,
    });
    const response = await fetch(req.url, {
      method: "POST",
      headers: req.headers,
      body: req.body,
      signal: controller.signal,
    });
    if (!response.ok) throw new Error(`http-${response.status}`);
    const reader = response.body?.getReader();
    if (!reader) throw new Error("network");
    const decoder = new TextDecoder();
    for (;;) {
      const { value, done } = await reader.read();
      if (done) break;
      accept(parser.push(decoder.decode(value, { stream: true })));
      if (parser.done) {
        await reader.cancel().catch(() => undefined);
        break;
      }
    }
    if (!parser.done) {
      accept(parser.push(decoder.decode()));
      accept(parser.flush());
    }
    const cancelled = Boolean(options.signal?.aborted);
    const normalized = splitPrefilledThink(full, reasoning);
    if (!cancelled && !normalized.text.trim()) {
      if (parser.error) throw new Error(parser.error);
      if (!normalized.reasoning.trim()) throw new Error("empty-response");
    }
    return { text: normalized.text, reasoning: normalized.reasoning, cancelled };
  } catch (error) {
    if (isCancelledError(error, options.signal)) return { text: full, reasoning, cancelled: true };
    throw error;
  } finally {
    options.signal?.removeEventListener("abort", onAbort);
  }
}

/**
 * Stream one chat completion. Native builds proxy through the Rust command and
 * cancel via `byok_ai_cancel_chat`; browser preview uses an explicit session key.
 */
export async function runByokChatStream(
  options: ByokChatStreamOptions,
): Promise<ByokChatStreamResult> {
  if (options.signal?.aborted) return { text: "", reasoning: "", cancelled: true };
  if (!isTauriEnv()) return runPreviewChatStream(options);
  const requestId = options.requestId ?? newRequestId();
  const channel = createByokAiStreamChannel();
  const parser = createSseDeltaParser();
  let full = "";
  let reasoning = "";
  let aborted = false;
  const accept = (batch: { readonly deltas: readonly string[]; readonly reasoningDeltas: readonly string[] }) => {
    if (aborted) return;
    for (const r of batch.reasoningDeltas) {
      reasoning += r;
      options.onReasoning?.(r);
    }
    for (const delta of batch.deltas) {
      full += delta;
      options.onDelta(delta);
    }
  };
  channel.onmessage = (chunk) => {
    if (aborted) return;
    accept(parser.push(chunk));
  };
  let resolveAbort: (() => void) | null = null;
  const abortPromise = new Promise<"aborted">((resolve) => {
    resolveAbort = () => resolve("aborted");
  });
  const onAbort = () => {
    if (aborted) return;
    aborted = true;
    channel.onmessage = () => undefined;
    void invokeByokAiCancelChat(requestId).catch(() => undefined);
    resolveAbort?.();
  };
  options.signal?.addEventListener("abort", onAbort, { once: true });
  try {
    const invokePromise = invokeByokAiStreamChat(
      {
        requestId,
        messages: options.messages,
        ...(options.temperature === undefined ? {} : { temperature: options.temperature }),
        ...(options.maxTokens === undefined ? {} : { maxTokens: options.maxTokens }),
      },
      channel,
    );
    // Prevent late unhandled rejections when abort resolves the race before the backend command settles.
    void invokePromise.catch(() => undefined);
    const race = await Promise.race([
      invokePromise.then(() => "done" as const),
      abortPromise,
    ]);
    if (race === "aborted" || aborted || options.signal?.aborted) {
      return { text: full, reasoning, cancelled: true };
    }
    accept(parser.flush());
    const cancelled = Boolean(options.signal?.aborted);
    const normalized = splitPrefilledThink(full, reasoning);
    if (!cancelled && !normalized.text.trim()) {
      if (parser.error) throw new Error(parser.error);
      if (!normalized.reasoning.trim()) throw new Error("empty-response");
    }
    return { text: normalized.text, reasoning: normalized.reasoning, cancelled };
  } catch (error) {
    if (aborted || isCancelledError(error, options.signal)) return { text: full, reasoning, cancelled: true };
    throw error;
  } finally {
    aborted = true;
    channel.onmessage = () => undefined;
    options.signal?.removeEventListener("abort", onAbort);
  }
}

