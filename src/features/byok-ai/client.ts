import { Channel, invoke } from "@tauri-apps/api/core";
import type { SearchResult } from "../../core/search";
import type { Book } from "../../core/types";
import {
  buildPreviewProtocolRequest,
  getByokAiConfigSnapshot,
  isLocalNetworkBaseUrl,
  isTauriEnv,
  previewByokApiKey,
  type ByokAiConfig,
} from "./config";
import {
  linearChapterOrder,
  list_chapters,
  read_chapter_slice,
  search_book,
  type BookToolScope,
} from "./bookContext";
import { bookPromptContextFrom, buildBookQaMessages } from "./prompts";
import { getChapterRecap } from "./recapCache";

export interface ByokChatMessage {
  readonly role: "system" | "user" | "assistant" | "developer";
  readonly content: string;
}

export interface SseDeltaResult {
  readonly deltas: string[];
  readonly reasoningDeltas: string[];
  readonly done: boolean;
  /** Incomplete trailing line to prepend to the next network chunk. */
  readonly carry: string;
}

interface ExtractedEvent {
  readonly deltas: string[];
  readonly reasoningDeltas: string[];
  readonly fallbackText?: string;
  readonly done?: boolean;
  readonly error?: string;
}

function extractPartsFromContent(content: unknown): { text: string[]; reasoning: string[] } {
  if (typeof content === "string") return { text: content.length > 0 ? [content] : [], reasoning: [] };
  if (!Array.isArray(content)) return { text: [], reasoning: [] };
  const text: string[] = [];
  const reasoning: string[] = [];
  for (const block of content) {
    if (typeof block === "string" && block.length > 0) {
      text.push(block);
    } else if (block && typeof block === "object") {
      const rec = block as { type?: unknown; text?: unknown; thinking?: unknown; reasoning?: unknown; thought?: unknown };
      if (rec.thought === true || rec.type === "thinking" || rec.type === "reasoning" || rec.type === "thought") {
        const thoughtText = typeof rec.thinking === "string"
          ? rec.thinking
          : typeof rec.reasoning === "string"
            ? rec.reasoning
            : typeof rec.text === "string"
              ? rec.text
              : "";
        if (thoughtText.length > 0) reasoning.push(thoughtText);
        continue;
      }
      if (typeof rec.text === "string" && rec.text.length > 0) text.push(rec.text);
    }
  }
  return { text, reasoning };
}

function extractStringField(obj: Record<string, unknown> | undefined, ...keys: string[]): string[] {
  if (!obj) return [];
  const out: string[] = [];
  for (const key of keys) {
    const val = obj[key];
    if (typeof val === "string" && val.length > 0) out.push(val);
  }
  return out;
}

function extractResponsesFallback(value: Record<string, unknown>): string | undefined {
  if (typeof value.output_text === "string" && value.output_text.length > 0) {
    return value.output_text;
  }
  const response = (value.response && typeof value.response === "object"
    ? value.response
    : value) as Record<string, unknown>;
  if (typeof response.output_text === "string" && response.output_text.length > 0) {
    return response.output_text;
  }
  const output = response.output;
  if (!Array.isArray(output)) return undefined;
  const parts: string[] = [];
  for (const item of output) {
    if (!item || typeof item !== "object") continue;
    const content = (item as { content?: unknown }).content;
    if (!Array.isArray(content)) continue;
    for (const block of content) {
      if (!block || typeof block !== "object") continue;
      const rec = block as { type?: unknown; text?: unknown };
      if ((rec.type === "output_text" || rec.type === "text") && typeof rec.text === "string" && rec.text.length > 0) {
        parts.push(rec.text);
      }
    }
  }
  return parts.length > 0 ? parts.join("") : undefined;
}

function extractSsePayload(value: unknown): ExtractedEvent {
  if (!value || typeof value !== "object") return { deltas: [], reasoningDeltas: [] };
  const record = value as Record<string, unknown>;
  const eventType = typeof record.type === "string" ? record.type : "";

  // 0. Stream-embedded or HTTP-200 JSON error payloads (common on proxies / new-api)
  if (record.error && typeof record.error === "object") {
    return { deltas: [], reasoningDeltas: [], done: true, error: "upstream-error" };
  }
  if (eventType === "error" || eventType === "response.failed") {
    return { deltas: [], reasoningDeltas: [], done: true, error: "upstream-error" };
  }

  // 1. OpenAI Responses API SSE events
  if (eventType === "response.output_text.delta") {
    return {
      deltas: typeof record.delta === "string" && record.delta.length > 0 ? [record.delta] : [],
      reasoningDeltas: [],
    };
  }
  if (eventType === "response.reasoning_summary_text.delta" || eventType === "response.reasoning_text.delta") {
    return {
      deltas: [],
      reasoningDeltas: typeof record.delta === "string" && record.delta.length > 0 ? [record.delta] : [],
    };
  }
  if (eventType === "response.output_text.done") {
    return {
      deltas: [],
      reasoningDeltas: [],
      fallbackText: typeof record.text === "string" && record.text.length > 0 ? record.text : undefined,
    };
  }
  if (eventType === "response.completed" || eventType === "response.done") {
    return { deltas: [], reasoningDeltas: [], fallbackText: extractResponsesFallback(record), done: true };
  }

  // 2. Anthropic Messages API SSE & non-streaming JSON events
  if (eventType === "content_block_delta") {
    const delta = record.delta as { type?: unknown; text?: unknown; thinking?: unknown } | undefined;
    if (delta && delta.type === "thinking_delta" && typeof delta.thinking === "string" && delta.thinking.length > 0) {
      return { deltas: [], reasoningDeltas: [delta.thinking] };
    }
    if (delta && (delta.type === "text_delta" || delta.type === undefined) && typeof delta.text === "string" && delta.text.length > 0) {
      return { deltas: [delta.text], reasoningDeltas: [] };
    }
    return { deltas: [], reasoningDeltas: [] };
  }
  if (eventType === "message_stop") {
    return { deltas: [], reasoningDeltas: [], done: true };
  }
  if (record.type === "message" && Array.isArray(record.content)) {
    const parts = extractPartsFromContent(record.content);
    return { deltas: parts.text, reasoningDeltas: parts.reasoning, done: true };
  }

  // 3. Google Gemini SSE / generateContent payload
  const candidates = record.candidates;
  if (Array.isArray(candidates)) {
    const deltas: string[] = [];
    const reasoningDeltas: string[] = [];
    for (const cand of candidates) {
      if (!cand || typeof cand !== "object") continue;
      const parts = (cand as { content?: { parts?: unknown } }).content?.parts;
      if (!Array.isArray(parts)) continue;
      for (const part of parts) {
        if (!part || typeof part !== "object") continue;
        const p = part as { text?: unknown; thought?: unknown };
        if (typeof p.text !== "string" || p.text.length === 0) continue;
        if (p.thought === true) reasoningDeltas.push(p.text);
        else deltas.push(p.text);
      }
    }
    return { deltas, reasoningDeltas };
  }

  // 4. OpenAI Chat Completions SSE / JSON payload (including Qwen/DeepSeek/Ollama reasoning fields)
  const choices = record.choices;
  if (Array.isArray(choices)) {
    const deltas: string[] = [];
    const reasoningDeltas: string[] = [];
    for (const choice of choices) {
      if (!choice || typeof choice !== "object") continue;
      const c = choice as {
        delta?: Record<string, unknown>;
        message?: Record<string, unknown>;
        text?: unknown;
      };
      const deltaReasoning = extractStringField(c.delta, "reasoning_content", "reasoning", "thinking");
      if (deltaReasoning.length > 0) {
        reasoningDeltas.push(...deltaReasoning);
      } else {
        reasoningDeltas.push(...extractStringField(c.message, "reasoning_content", "reasoning", "thinking"));
      }
      const fromDelta = extractPartsFromContent(c.delta?.content);
      if (fromDelta.reasoning.length > 0) reasoningDeltas.push(...fromDelta.reasoning);
      if (fromDelta.text.length > 0) {
        deltas.push(...fromDelta.text);
      } else {
        const fromMsg = extractPartsFromContent(c.message?.content);
        if (fromMsg.reasoning.length > 0) reasoningDeltas.push(...fromMsg.reasoning);
        if (fromMsg.text.length > 0) {
          deltas.push(...fromMsg.text);
        } else if (typeof c.text === "string" && c.text.length > 0) {
          deltas.push(c.text);
        }
      }
    }
    return { deltas, reasoningDeltas };
  }

  // 5. Non-streaming Responses API JSON fallback
  const fallbackText = extractResponsesFallback(record);
  if (fallbackText) return { deltas: [fallbackText], reasoningDeltas: [] };
  return { deltas: [], reasoningDeltas: [] };
}

/**
 * Parse SSE lines across OpenAI Chat Completions, OpenAI Responses API,
 * Anthropic Messages API, and Google Gemini SSE streams.
 */
export function parseSseDeltaLines(
  chunk: string,
  carry = "",
  state?: { sawDelta: boolean; sawDataLine?: boolean; error?: string },
): SseDeltaResult {
  const combined = carry + chunk.replace(/^\uFEFF/, "");
  const parts = combined.split("\n");
  const trailing = combined.endsWith("\n") ? "" : (parts.pop() ?? "");
  const deltas: string[] = [];
  const reasoningDeltas: string[] = [];
  let done = false;
  let sawDelta = state?.sawDelta ?? false;
  let sawDataLine = state?.sawDataLine ?? false;
  let streamError = state?.error;
  for (const rawLine of parts) {
    const line = rawLine.endsWith("\r") ? rawLine.slice(0, -1) : rawLine;
    if (!line || line.startsWith(":")) continue;
    const field = line.trimStart();
    if (!field.startsWith("data:")) continue;
    sawDataLine = true;
    let payload = field.slice(5);
    if (payload.startsWith(" ")) payload = payload.slice(1);
    const trimmed = payload.trim();
    if (!trimmed) continue;
    if (trimmed === "[DONE]") {
      done = true;
      break;
    }
    try {
      const extracted = extractSsePayload(JSON.parse(trimmed));
      if (extracted.error) streamError = extracted.error;
      if (extracted.reasoningDeltas.length > 0) {
        reasoningDeltas.push(...extracted.reasoningDeltas);
      }
      if (extracted.deltas.length > 0) {
        deltas.push(...extracted.deltas);
        sawDelta = true;
      } else if (!sawDelta && extracted.fallbackText) {
        deltas.push(extracted.fallbackText);
        sawDelta = true;
      }
      if (extracted.done) {
        done = true;
        break;
      }
    } catch {
      // A malformed line is ignored; the next event may still be valid.
    }
  }
  if (state) {
    state.sawDelta = sawDelta;
    state.sawDataLine = sawDataLine;
    state.error = streamError;
  }
  return { deltas, reasoningDeltas, done, carry: done ? "" : trailing };
}

/**
 * Splits inline `<think>...</think>` tags emitted inside `delta.content` by
 * local thinking models (Qwen3 / DeepSeek-R1 via Ollama/llama.cpp) across
 * arbitrary chunk boundaries into separate content and reasoning streams.
 */
export function createThinkTagSplitter(): {
  push(text: string): { deltas: string[]; reasoningDeltas: string[] };
  flush(): { deltas: string[]; reasoningDeltas: string[] };
} {
  let inThink = false;
  let pending = "";
  let trimLeadingContent = false;
  const OPEN_TAG = "<think>";
  const CLOSE_TAG = "</think>";

  const emit = (target: string[], chunk: string, isContent: boolean): void => {
    let text = chunk;
    if (isContent && trimLeadingContent) {
      text = text.replace(/^[\r\n\t ]+/, "");
      if (text.length > 0) trimLeadingContent = false;
    }
    if (text.length > 0) target.push(text);
  };

  const trailingPrefixLength = (buf: string, tag: string): number => {
    const lower = buf.toLowerCase();
    const maxLen = Math.min(tag.length - 1, lower.length);
    for (let len = maxLen; len >= 1; len -= 1) {
      if (lower.endsWith(tag.slice(0, len))) return len;
    }
    return 0;
  };

  return {
    push(text: string) {
      const deltas: string[] = [];
      const reasoningDeltas: string[] = [];
      if (!text) return { deltas, reasoningDeltas };
      pending += text;
      for (;;) {
        const tag = inThink ? CLOSE_TAG : OPEN_TAG;
        const idx = pending.toLowerCase().indexOf(tag);
        if (idx >= 0) {
          const before = pending.slice(0, idx);
          if (before) emit(inThink ? reasoningDeltas : deltas, before, !inThink);
          pending = pending.slice(idx + tag.length);
          if (inThink) {
            inThink = false;
            trimLeadingContent = true;
          } else {
            inThink = true;
          }
          continue;
        }
        const hold = trailingPrefixLength(pending, tag);
        const safe = pending.slice(0, pending.length - hold);
        pending = pending.slice(pending.length - hold);
        if (safe) emit(inThink ? reasoningDeltas : deltas, safe, !inThink);
        break;
      }
      return { deltas, reasoningDeltas };
    },
    flush() {
      const deltas: string[] = [];
      const reasoningDeltas: string[] = [];
      if (pending) {
        emit(inThink ? reasoningDeltas : deltas, pending, !inThink);
        pending = "";
      }
      return { deltas, reasoningDeltas };
    },
  };
}

export interface SseDeltaParser {
  push(chunk: string): { deltas: string[]; reasoningDeltas: string[]; done: boolean };
  flush(): { deltas: string[]; reasoningDeltas: string[]; done: boolean };
  readonly done: boolean;
  readonly error: string | undefined;
}

export function createSseDeltaParser(): SseDeltaParser {
  let carry = "";
  let done = false;
  let rawFallback = "";
  const thinkSplitter = createThinkTagSplitter();
  const state: { sawDelta: boolean; sawDataLine: boolean; error?: string } = {
    sawDelta: false,
    sawDataLine: false,
  };

  const splitBatch = (rawDeltas: readonly string[], rawReasoning: readonly string[]) => {
    const deltas: string[] = [];
    const reasoningDeltas: string[] = [...rawReasoning];
    for (const chunk of rawDeltas) {
      const split = thinkSplitter.push(chunk);
      if (split.reasoningDeltas.length > 0) reasoningDeltas.push(...split.reasoningDeltas);
      if (split.deltas.length > 0) deltas.push(...split.deltas);
    }
    return { deltas, reasoningDeltas };
  };

  return {
    get done() {
      return done;
    },
    get error() {
      return state.error;
    },
    push(chunk: string) {
      if (done) return { deltas: [], reasoningDeltas: [], done };
      if (!state.sawDataLine && rawFallback.length < 131_072) rawFallback += chunk;
      const result = parseSseDeltaLines(chunk, carry, state);
      carry = result.carry;
      done = result.done;
      if (state.sawDataLine) rawFallback = "";
      const out = splitBatch(result.deltas, result.reasoningDeltas);
      if (done) {
        const tail = thinkSplitter.flush();
        out.deltas.push(...tail.deltas);
        out.reasoningDeltas.push(...tail.reasoningDeltas);
      }
      return { deltas: out.deltas, reasoningDeltas: out.reasoningDeltas, done };
    },
    flush() {
      if (done) return { deltas: [], reasoningDeltas: [], done };
      if (carry) {
        const result = parseSseDeltaLines(`${carry}\n`, "", state);
        carry = "";
        done = result.done;
        if (result.deltas.length > 0 || result.reasoningDeltas.length > 0 || state.sawDataLine) {
          rawFallback = "";
          const out = splitBatch(result.deltas, result.reasoningDeltas);
          const tail = thinkSplitter.flush();
          out.deltas.push(...tail.deltas);
          out.reasoningDeltas.push(...tail.reasoningDeltas);
          return { deltas: out.deltas, reasoningDeltas: out.reasoningDeltas, done };
        }
      }
      // Fallback for gateways that ignore `stream: true` and return plain JSON on HTTP 200.
      const trimmed = rawFallback.replace(/^\uFEFF/, "").trim();
      rawFallback = "";
      if (trimmed.startsWith("{")) {
        try {
          const extracted = extractSsePayload(JSON.parse(trimmed));
          if (extracted.error) state.error = extracted.error;
          done = true;
          const out = splitBatch(extracted.deltas, extracted.reasoningDeltas);
          const tail = thinkSplitter.flush();
          out.deltas.push(...tail.deltas);
          out.reasoningDeltas.push(...tail.reasoningDeltas);
          return { deltas: out.deltas, reasoningDeltas: out.reasoningDeltas, done };
        } catch {
          // Not valid JSON.
        }
      }
      const tail = thinkSplitter.flush();
      return { deltas: tail.deltas, reasoningDeltas: tail.reasoningDeltas, done };
    },
  };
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

function splitPrefilledThink(text: string, reasoning: string): { text: string; reasoning: string } {
  if (reasoning.trim() || !/<\/think>/i.test(text)) return { text, reasoning };
  const match = /<\/think>/i.exec(text);
  if (!match) return { text, reasoning };
  const thought = text.slice(0, match.index).replace(/^<think>/i, "").trim();
  const answer = text.slice(match.index + match[0].length).replace(/^[\r\n\t ]+/, "");
  return { text: answer, reasoning: thought };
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
  const channel = new Channel<string>();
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
    void invoke("byok_ai_cancel_chat", { requestId }).catch(() => undefined);
    resolveAbort?.();
  };
  options.signal?.addEventListener("abort", onAbort, { once: true });
  try {
    const invokePromise = invoke<void>("byok_ai_stream_chat", {
      input: {
        requestId,
        messages: options.messages,
        ...(options.temperature === undefined ? {} : { temperature: options.temperature }),
        ...(options.maxTokens === undefined ? {} : { maxTokens: options.maxTokens }),
      },
      onChunk: channel,
    });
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

export interface BookQaToolTrace {
  readonly tool: "search_book" | "list_chapters" | "read_chapter_slice";
  readonly detail: string;
}

export interface BookQaCitation {
  readonly id: string;
  readonly spineIndex: number;
  readonly chapterTitle: string;
  readonly snippet: string;
  readonly charOffset: number;
  readonly text: string;
  readonly textOffset?: number;
  readonly searchQuery?: string;
  readonly searchResult?: SearchResult;
}

export interface BookQaHistoryMessage {
  readonly role: "user" | "assistant";
  readonly content: string;
}

export interface BookQaAgentOptions {
  readonly book: Book;
  readonly bookHash?: string;
  readonly currentSpineIndex: number;
  readonly allowSpoiler: boolean;
  readonly question: string;
  readonly locale?: string;
  readonly history?: readonly BookQaHistoryMessage[];
  readonly config?: ByokAiConfig;
  readonly signal?: AbortSignal;
  readonly onDelta?: (text: string) => void;
  readonly onReasoning?: (text: string) => void;
  readonly onTrace?: (entry: BookQaToolTrace) => void;
  readonly onCitations?: (citations: readonly BookQaCitation[]) => void;
}

export interface BookQaAgentResult {
  readonly answer: string;
  readonly reasoning: string;
  readonly citations: BookQaCitation[];
  readonly trace: BookQaToolTrace[];
  readonly cancelled: boolean;
}

const ZH_QUESTION_FILLERS = /(?:到目前为止|目前为止|到现在为止|截至目前|请问|到底|为什么|怎么会|怎么|是不是|有没有|能不能|可不可以|最后|后来|后面|前面|之前|之后|什么|是谁|哪位|哪里|怎样|如何|关系|结局|死了没|死没死|讲了|说了|写了|发生|主要|大概|内容|剧情|故事|章节|这本书|本书|现在|已经|为止|目前|都|吗|呢|啊|呀|吧|了|的|和|与|跟|在|被|把|这|那|个|人)/gu;

const OVERVIEW_QUESTION_RE = /(?:到目前|目前为止|到现在|截至目前|截至现在|讲了什么|说了什么|写了什么|发生.*什么|主要内容|主要讲|剧情|前情|回顾|总结|概括|梳理|脉络|主线|故事梗概|出现.*(?:角色|人物)|(?:几个|哪些|所有|全部).*(?:角色|人物)|主要人物|人物.*(?:关系|列表|整理)|what\s+happened\s+so\s+far|story\s+so\s+far|characters\s+so\s+far|summary|recap|overview)/iu;

export function isBroadOverviewQuestion(question: string): boolean {
  return OVERVIEW_QUESTION_RE.test(question.trim());
}

export function extractBookQaTerms(question: string): string[] {
  const candidates: string[] = [];
  const rawChunks = question
    .split(/[\s,，。.!?！？、;；:："'“”‘’()（）[\]【】《》]+/u)
    .map((term) => term.trim())
    .filter((term) => term.length >= 2);
  for (const chunk of rawChunks) {
    const stripped = chunk
      .replace(ZH_QUESTION_FILLERS, " ")
      .split(/\s+/u)
      .map((item) => item.trim())
      .filter((item) => item.length >= 2);
    for (const term of stripped) {
      candidates.push(term);
    }
  }
  return [...new Set(candidates)].slice(0, 4);
}

function clip(text: string, max: number): string {
  return text.length > max ? `${text.slice(0, max)}…` : text;
}

function chapterNumberLabel(book: Book, spineIndex: number): number {
  return linearChapterOrder(book, spineIndex) || (spineIndex + 1);
}

/**
 * Pick readable candidate chapters without pinning full-book lookups to the
 * end of the book: anti-spoiler mode focuses on chapters leading up to the
 * reader's current position, while spoiler-allowed mode samples evenly across
 * the whole book.
 */
export function selectSampledChapterPositions(
  total: number,
  targetCount: number,
  allowSpoiler: boolean,
): number[] {
  if (total <= 0 || targetCount <= 0) return [];
  if (total <= targetCount) {
    return Array.from({ length: total }, (_, idx) => idx);
  }
  if (!allowSpoiler) {
    const start = Math.max(0, total - targetCount);
    return Array.from({ length: total - start }, (_, idx) => start + idx);
  }
  if (targetCount === 1) return [0];
  const positions: number[] = [];
  const seen = new Set<number>();
  for (let i = 0; i < targetCount; i += 1) {
    const pos = Math.round((i * (total - 1)) / (targetCount - 1));
    if (!seen.has(pos)) {
      seen.add(pos);
      positions.push(pos);
    }
  }
  return positions;
}

/**
 * Keep only the citations the model actually referenced (`[E1]` / `【E1】`) in
 * its answer; when the model omitted explicit brackets, prefer verified search
 * hits or fallback chapters explicitly named in the answer rather than exposing
 * unreferenced sample pills.
 */
export function selectReferencedCitations(
  answer: string,
  citations: readonly BookQaCitation[],
  searchHitIds: ReadonlySet<string>,
): BookQaCitation[] {
  if (citations.length === 0) return [];
  const byId = new Map(citations.map((item) => [item.id, item]));
  const referenced: BookQaCitation[] = [];
  const seen = new Set<string>();
  for (const group of answer.matchAll(/(?:\[|【)\s*(E\d+(?:\s*[,，、]\s*E\d+)*)\s*(?:\]|】)/g)) {
    for (const part of group[1].matchAll(/E(\d+)/g)) {
      const id = `E${part[1]}`;
      const found = byId.get(id);
      if (found && !seen.has(id)) {
        seen.add(id);
        referenced.push(found);
      }
    }
  }
  if (referenced.length > 0) return referenced;
  if (searchHitIds.size > 0) {
    const searchOnly = citations.filter((item) => searchHitIds.has(item.id));
    if (searchOnly.length > 0) return searchOnly;
  }
  const mentionedByTitle = citations.filter((item) => {
    const title = item.chapterTitle.trim();
    return title.length >= 2 && answer.includes(title);
  });
  return mentionedByTitle;
}

/**
 * Minimal local tool-calling loop: search the book, inspect chapter slices on
 * demand, then stream a grounded answer with `[E1]` style citations. All local
 * tools receive the same hard spoiler cutoff as the Q&A mode switch.
 */
export async function runBookQaAgent(options: BookQaAgentOptions): Promise<BookQaAgentResult> {
  const question = options.question.trim();
  if (!question) throw new Error("invalid-request");
  const scope: BookToolScope = {
    currentSpineIndex: options.currentSpineIndex,
    allowSpoiler: options.allowSpoiler,
  };
  const maxIndex = options.allowSpoiler
    ? Math.max(0, options.book.spine.length - 1)
    : Math.max(0, options.currentSpineIndex);
  const trace: BookQaToolTrace[] = [];
  const record = (entry: BookQaToolTrace): void => {
    trace.push(entry);
    options.onTrace?.(entry);
  };

  const chapters = list_chapters(options.book, maxIndex, scope);
  const overview = isBroadOverviewQuestion(question);
  let hits: Awaited<ReturnType<typeof search_book>> = [];

  if (overview) {
    record({ tool: "list_chapters", detail: `${chapters.length}` });
  } else {
    const terms = extractBookQaTerms(question);
    // Avoid searching a long conversational sentence verbatim before trying clean entity terms.
    const queries = question.length <= 12 && !/[？?！!。]/.test(question)
      ? [question, ...terms.filter((term) => term !== question)]
      : (terms.length > 0 ? terms : [question]);
    for (const query of queries.slice(0, 4)) {
      if (options.signal?.aborted) break;
      const termHits = await search_book(options.book, query, maxIndex, 4, scope);
      record({ tool: "search_book", detail: `${clip(query, 40)} → ${termHits.length}` });
      if (termHits.length > 0) {
        hits = [...hits, ...termHits];
        if (hits.length >= 4) break;
      }
    }
    if (hits.length === 0) {
      record({ tool: "list_chapters", detail: `${chapters.length}` });
    }
  }

  const citations: BookQaCitation[] = [];
  const seen = new Set<string>();
  const searchHitIds = new Set<string>();
  const pushCitation = (
    spineIndex: number,
    charOffset: number,
    chapterTitle: string,
    snippet: string,
    text: string,
    fromSearch = false,
    meta?: { readonly searchResult?: SearchResult; readonly searchQuery?: string },
  ) => {
    const key = `${spineIndex}:${charOffset}`;
    if (seen.has(key)) return;
    seen.add(key);
    const id = `E${citations.length + 1}`;
    if (fromSearch) searchHitIds.add(id);
    citations.push({
      id,
      spineIndex,
      chapterTitle,
      snippet,
      charOffset,
      text: clip(text, 1400),
      textOffset: meta?.searchResult?.textOffset,
      searchQuery: meta?.searchQuery,
      searchResult: meta?.searchResult,
    });
  };

  for (const hit of hits.slice(0, 4)) {
    if (options.signal?.aborted) break;
    const slice = await read_chapter_slice(
      options.book,
      hit.spineIndex,
      Math.max(0, hit.charOffset - 300),
      1200,
      scope,
    );
    record({
      tool: "read_chapter_slice",
      detail: `#${chapterNumberLabel(options.book, hit.spineIndex)} @${hit.charOffset}`,
    });
    pushCitation(
      hit.spineIndex,
      hit.charOffset,
      hit.chapterTitle,
      hit.snippet,
      slice.text || hit.snippet,
      true,
      { searchResult: hit.searchResult, searchQuery: hit.searchQuery },
    );
  }

  // Pull cached chapter recaps (if any) for overview queries.
  const cachedNotes: string[] = [];
  if (overview && options.bookHash) {
    for (const ch of chapters) {
      const entry = getChapterRecap(options.bookHash, ch.spineIndex);
      if (entry?.summary.trim()) {
        cachedNotes.push(`第 ${chapterNumberLabel(options.book, ch.spineIndex)} 章${entry.title ? `（${entry.title}）` : ""}：${entry.summary.trim()}`);
      }
    }
  }
  if ((overview || citations.length === 0) && chapters.length > 0) {
    const targetChapters = overview ? 4 : 3;
    const sampledPositions = selectSampledChapterPositions(chapters.length, targetChapters, options.allowSpoiler);
    const sampledSlices: Array<{ spineIndex: number; title: string; text: string }> = [];
    const tried = new Set<number>();
    const tryChapterAt = async (pos: number): Promise<boolean> => {
      if (pos < 0 || pos >= chapters.length || tried.has(pos)) return false;
      tried.add(pos);
      const ch = chapters[pos];
      if (!ch) return false;
      const slice = await read_chapter_slice(options.book, ch.spineIndex, 0, 1400, scope).catch(() => null);
      if (slice && slice.text.trim().length >= 40) {
        sampledSlices.push({ spineIndex: ch.spineIndex, title: slice.chapterTitle, text: slice.text });
        return true;
      }
      return false;
    };
    for (const pos of sampledPositions) {
      if (options.signal?.aborted || sampledSlices.length >= targetChapters) break;
      const ok = await tryChapterAt(pos);
      if (!ok) {
        for (let delta = 1; delta < chapters.length && sampledSlices.length < targetChapters; delta += 1) {
          if (await tryChapterAt(pos + delta)) break;
          if (await tryChapterAt(pos - delta)) break;
        }
      }
    }
    sampledSlices.sort((a, b) => a.spineIndex - b.spineIndex);
    for (const item of sampledSlices) {
      record({ tool: "read_chapter_slice", detail: `#${chapterNumberLabel(options.book, item.spineIndex)} @0` });
      pushCitation(item.spineIndex, 0, item.title, clip(item.text, 240), item.text, false);
    }
  }
  if (searchHitIds.size > 0) {
    options.onCitations?.(citations.filter((item) => searchHitIds.has(item.id)));
  }

  const chapterOutline = chapters.length > 0
    ? chapters.slice(-24).map((ch) => `第 ${chapterNumberLabel(options.book, ch.spineIndex)} 章${ch.title ? `：${ch.title}` : ""}`).join("\n")
    : undefined;
  const evidenceBlocks: string[] = [];
  if (cachedNotes.length > 0) {
    evidenceBlocks.push(`【本地已缓存的较早章节摘要】\n${cachedNotes.join("\n")}`);
  }
  if (citations.length > 0) {
    evidenceBlocks.push(
      citations.map((citation) =>
        `[${citation.id}] 第 ${chapterNumberLabel(options.book, citation.spineIndex)} 章${citation.chapterTitle ? `（${citation.chapterTitle}）` : ""}\n${citation.text}`,
      ).join("\n\n"),
    );
  }
  const evidence = evidenceBlocks.length > 0
    ? evidenceBlocks.join("\n\n")
    : "(当前允许范围内未检索到匹配片段。)";
  const messages = buildBookQaMessages({
    ctx: bookPromptContextFrom(options.book, options.currentSpineIndex, options.locale ?? "zh-CN"),
    allowSpoiler: options.allowSpoiler,
    question,
    evidence,
    chapterOutline,
    history: options.history,
  });
  const streamed = await runByokChatStream({
    messages,
    config: options.config,
    signal: options.signal,
    onDelta: (delta) => options.onDelta?.(delta),
    onReasoning: (delta) => options.onReasoning?.(delta),
  });
  const finalCitations = selectReferencedCitations(streamed.text, citations, searchHitIds);
  options.onCitations?.(finalCitations);
  return {
    answer: streamed.text,
    reasoning: streamed.reasoning,
    citations: finalCitations,
    trace,
    cancelled: streamed.cancelled,
  };
}
