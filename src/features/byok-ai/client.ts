import { Channel, invoke } from "@tauri-apps/api/core";
import type { Book } from "../../core/types";
import {
  buildPreviewProtocolRequest,
  getByokAiConfigSnapshot,
  isLoopbackBaseUrl,
  isTauriEnv,
  previewByokApiKey,
  type ByokAiConfig,
} from "./config";
import {
  list_chapters,
  read_chapter_slice,
  search_book,
  type BookToolScope,
} from "./bookContext";
import { bookPromptContextFrom, buildBookQaMessages } from "./prompts";

export interface ByokChatMessage {
  readonly role: "system" | "user" | "assistant" | "developer";
  readonly content: string;
}

export interface SseDeltaResult {
  readonly deltas: string[];
  readonly done: boolean;
  /** Incomplete trailing line to prepend to the next network chunk. */
  readonly carry: string;
}

interface ExtractedEvent {
  readonly deltas: string[];
  readonly fallbackText?: string;
  readonly done?: boolean;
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
  if (!value || typeof value !== "object") return { deltas: [] };
  const record = value as Record<string, unknown>;
  const eventType = typeof record.type === "string" ? record.type : "";

  // 1. OpenAI Responses API SSE events
  if (eventType === "response.output_text.delta") {
    return { deltas: typeof record.delta === "string" && record.delta.length > 0 ? [record.delta] : [] };
  }
  if (eventType === "response.output_text.done") {
    return {
      deltas: [],
      fallbackText: typeof record.text === "string" && record.text.length > 0 ? record.text : undefined,
    };
  }
  if (eventType === "response.completed" || eventType === "response.done") {
    return { deltas: [], fallbackText: extractResponsesFallback(record), done: true };
  }

  // 2. Anthropic Messages API SSE events
  if (eventType === "content_block_delta") {
    const delta = record.delta as { type?: unknown; text?: unknown } | undefined;
    if (delta && (delta.type === "text_delta" || delta.type === undefined) && typeof delta.text === "string" && delta.text.length > 0) {
      return { deltas: [delta.text] };
    }
    return { deltas: [] };
  }
  if (eventType === "message_stop") {
    return { deltas: [], done: true };
  }

  // 3. Google Gemini SSE / generateContent payload
  const candidates = record.candidates;
  if (Array.isArray(candidates)) {
    const deltas: string[] = [];
    for (const cand of candidates) {
      if (!cand || typeof cand !== "object") continue;
      const parts = (cand as { content?: { parts?: unknown } }).content?.parts;
      if (!Array.isArray(parts)) continue;
      for (const part of parts) {
        if (!part || typeof part !== "object") continue;
        const p = part as { text?: unknown; thought?: unknown };
        if (p.thought === true) continue;
        if (typeof p.text === "string" && p.text.length > 0) deltas.push(p.text);
      }
    }
    return { deltas };
  }

  // 4. OpenAI Chat Completions SSE / JSON payload
  const choices = record.choices;
  if (Array.isArray(choices)) {
    const deltas: string[] = [];
    for (const choice of choices) {
      if (!choice || typeof choice !== "object") continue;
      const c = choice as {
        delta?: { content?: unknown };
        message?: { content?: unknown };
        text?: unknown;
      };
      if (typeof c.delta?.content === "string" && c.delta.content.length > 0) {
        deltas.push(c.delta.content);
      } else if (typeof c.message?.content === "string" && c.message.content.length > 0) {
        deltas.push(c.message.content);
      } else if (typeof c.text === "string" && c.text.length > 0) {
        deltas.push(c.text);
      }
    }
    return { deltas };
  }

  // 5. Non-streaming Responses API JSON fallback
  const fallbackText = extractResponsesFallback(record);
  if (fallbackText) return { deltas: [fallbackText] };
  return { deltas: [] };
}

/**
 * Parse SSE lines across OpenAI Chat Completions, OpenAI Responses API,
 * Anthropic Messages API, and Google Gemini SSE streams.
 */
export function parseSseDeltaLines(
  chunk: string,
  carry = "",
  state?: { sawDelta: boolean },
): SseDeltaResult {
  const combined = carry + chunk.replace(/^\uFEFF/, "");
  const parts = combined.split("\n");
  const trailing = combined.endsWith("\n") ? "" : (parts.pop() ?? "");
  const deltas: string[] = [];
  let done = false;
  let sawDelta = state?.sawDelta ?? false;
  for (const rawLine of parts) {
    const line = rawLine.endsWith("\r") ? rawLine.slice(0, -1) : rawLine;
    if (!line || line.startsWith(":")) continue;
    const field = line.trimStart();
    if (!field.startsWith("data:")) continue;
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
  if (state) state.sawDelta = sawDelta;
  return { deltas, done, carry: done ? "" : trailing };
}

export interface SseDeltaParser {
  push(chunk: string): { deltas: string[]; done: boolean };
  flush(): { deltas: string[]; done: boolean };
  readonly done: boolean;
}

export function createSseDeltaParser(): SseDeltaParser {
  let carry = "";
  let done = false;
  const state = { sawDelta: false };
  return {
    get done() {
      return done;
    },
    push(chunk: string) {
      if (done) return { deltas: [], done };
      const result = parseSseDeltaLines(chunk, carry, state);
      carry = result.carry;
      done = result.done;
      return { deltas: result.deltas, done };
    },
    flush() {
      if (done || !carry) return { deltas: [], done };
      const result = parseSseDeltaLines(`${carry}\n`, "", state);
      carry = "";
      done = result.done;
      return { deltas: result.deltas, done };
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
  readonly temperature?: number;
  readonly maxTokens?: number;
  /** Used only by the explicit browser-preview fetch fallback. */
  readonly config?: ByokAiConfig;
}

export interface ByokChatStreamResult {
  readonly text: string;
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
  if (!key && !isLoopbackBaseUrl(config.baseUrl)) throw new Error("no-api-key");
  const controller = new AbortController();
  const onAbort = () => controller.abort();
  options.signal?.addEventListener("abort", onAbort, { once: true });
  const parser = createSseDeltaParser();
  let full = "";
  const accept = (deltas: readonly string[]) => {
    for (const delta of deltas) {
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
      accept(parser.push(decoder.decode(value, { stream: true })).deltas);
      if (parser.done) {
        await reader.cancel().catch(() => undefined);
        break;
      }
    }
    if (!parser.done) {
      accept(parser.push(decoder.decode()).deltas);
      accept(parser.flush().deltas);
    }
    return { text: full, cancelled: Boolean(options.signal?.aborted) };
  } catch (error) {
    if (isCancelledError(error, options.signal)) return { text: full, cancelled: true };
    throw error;
  } finally {
    options.signal?.removeEventListener("abort", onAbort);
  }
}

/**
 * Stream one OpenAI-compatible chat completion. Native builds proxy through
 * the Rust command and cancel via `byok_ai_cancel_chat`; the browser preview
 * uses an explicit session-only key and never installs CORS workarounds.
 */
export async function runByokChatStream(
  options: ByokChatStreamOptions,
): Promise<ByokChatStreamResult> {
  if (options.signal?.aborted) return { text: "", cancelled: true };
  if (!isTauriEnv()) return runPreviewChatStream(options);
  const requestId = options.requestId ?? newRequestId();
  const channel = new Channel<string>();
  const parser = createSseDeltaParser();
  let full = "";
  const accept = (deltas: readonly string[]) => {
    for (const delta of deltas) {
      full += delta;
      options.onDelta(delta);
    }
  };
  channel.onmessage = (chunk) => {
    accept(parser.push(chunk).deltas);
  };
  const onAbort = () => {
    void invoke("byok_ai_cancel_chat", { requestId }).catch(() => undefined);
  };
  options.signal?.addEventListener("abort", onAbort, { once: true });
  try {
    await invoke<void>("byok_ai_stream_chat", {
      input: {
        requestId,
        messages: options.messages,
        ...(options.temperature === undefined ? {} : { temperature: options.temperature }),
        ...(options.maxTokens === undefined ? {} : { maxTokens: options.maxTokens }),
      },
      onChunk: channel,
    });
    accept(parser.flush().deltas);
    return { text: full, cancelled: Boolean(options.signal?.aborted) };
  } catch (error) {
    if (isCancelledError(error, options.signal)) return { text: full, cancelled: true };
    throw error;
  } finally {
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
}

export interface BookQaHistoryMessage {
  readonly role: "user" | "assistant";
  readonly content: string;
}

export interface BookQaAgentOptions {
  readonly book: Book;
  readonly currentSpineIndex: number;
  readonly allowSpoiler: boolean;
  readonly question: string;
  readonly locale?: string;
  readonly history?: readonly BookQaHistoryMessage[];
  readonly config?: ByokAiConfig;
  readonly signal?: AbortSignal;
  readonly onDelta?: (text: string) => void;
  readonly onTrace?: (entry: BookQaToolTrace) => void;
  readonly onCitations?: (citations: readonly BookQaCitation[]) => void;
}

export interface BookQaAgentResult {
  readonly answer: string;
  readonly citations: BookQaCitation[];
  readonly trace: BookQaToolTrace[];
  readonly cancelled: boolean;
}

const ZH_QUESTION_FILLERS = /(?:请问|到底|为什么|怎么会|怎么|是不是|有没有|能不能|可不可以|最后|后来|后面|前面|之前|之后|什么|是谁|哪位|哪里|怎样|如何|关系|结局|死了没|死没死|吗|呢|啊|呀|吧|了|的|和|与|跟|在|被|把|这|那|个|人)/gu;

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
      if (/^[\u4e00-\u9fff]{5,}$/u.test(term)) {
        candidates.push(term.slice(0, 2), term.slice(0, 3), term.slice(-2));
      }
    }
    if (stripped.length === 0) candidates.push(chunk);
  }
  return [...new Set(candidates)].slice(0, 6);
}

function clip(text: string, max: number): string {
  return text.length > max ? `${text.slice(0, max)}…` : text;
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

  let hits = await search_book(options.book, question, maxIndex, 6, scope);
  record({ tool: "search_book", detail: `${clip(question, 40)} → ${hits.length}` });
  if (hits.length === 0) {
    const chapters = list_chapters(options.book, maxIndex, scope);
    record({ tool: "list_chapters", detail: `${chapters.length}` });
    for (const term of extractBookQaTerms(question)) {
      if (options.signal?.aborted) break;
      const termHits = await search_book(options.book, term, maxIndex, 3, scope);
      record({ tool: "search_book", detail: `${clip(term, 40)} → ${termHits.length}` });
      if (termHits.length > 0) {
        hits = termHits;
        break;
      }
    }
  }

  const citations: BookQaCitation[] = [];
  const seen = new Set<string>();
  const pushCitation = (spineIndex: number, charOffset: number, chapterTitle: string, snippet: string, text: string) => {
    const key = `${spineIndex}:${charOffset}`;
    if (seen.has(key)) return;
    seen.add(key);
    citations.push({
      id: `E${citations.length + 1}`,
      spineIndex,
      chapterTitle,
      snippet,
      charOffset,
      text: clip(text, 1400),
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
      detail: `#${hit.spineIndex + 1} @${hit.charOffset}`,
    });
    pushCitation(
      hit.spineIndex,
      hit.charOffset,
      hit.chapterTitle,
      hit.snippet,
      slice.text || hit.snippet,
    );
  }
  if (citations.length === 0 && options.book.spine.length > 0) {
    const fallbackIndex = Math.min(options.currentSpineIndex, options.book.spine.length - 1);
    if (fallbackIndex >= 0) {
      const slice = await read_chapter_slice(options.book, fallbackIndex, 0, 1200, scope);
      record({ tool: "read_chapter_slice", detail: `#${fallbackIndex + 1} @0` });
      if (slice.text.trim()) {
        pushCitation(fallbackIndex, 0, slice.chapterTitle, clip(slice.text, 240), slice.text);
      }
    }
  }
  options.onCitations?.(citations);

  const evidence = citations.length > 0
    ? citations.map((citation) =>
      `[${citation.id}] Chapter ${citation.spineIndex + 1}${citation.chapterTitle ? ` (${citation.chapterTitle})` : ""}\n${citation.text}`,
    ).join("\n\n")
    : "(No matching passage was found in the allowed chapters.)";
  const messages = buildBookQaMessages({
    ctx: bookPromptContextFrom(options.book, options.currentSpineIndex, options.locale ?? "zh-CN"),
    allowSpoiler: options.allowSpoiler,
    question,
    evidence,
    history: options.history,
  });
  const streamed = await runByokChatStream({
    messages,
    config: options.config,
    signal: options.signal,
    onDelta: (delta) => options.onDelta?.(delta),
  });
  return {
    answer: streamed.text,
    citations,
    trace,
    cancelled: streamed.cancelled,
  };
}
