import { Channel, invoke } from "@tauri-apps/api/core";
import type { Book } from "../../core/types";
import {
  isTauriEnv,
  previewByokApiKey,
  getByokAiConfigSnapshot,
  type ByokAiConfig,
} from "./config";
import {
  list_chapters,
  read_chapter_slice,
  search_book,
  type BookToolScope,
} from "./bookContext";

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

function extractDeltaContent(value: unknown): string[] {
  if (!value || typeof value !== "object") return [];
  const choices = (value as { choices?: unknown }).choices;
  if (!Array.isArray(choices)) return [];
  const deltas: string[] = [];
  for (const choice of choices) {
    if (!choice || typeof choice !== "object") continue;
    const record = choice as {
      delta?: { content?: unknown };
      message?: { content?: unknown };
      text?: unknown;
    };
    if (typeof record.delta?.content === "string" && record.delta.content.length > 0) {
      deltas.push(record.delta.content);
    } else if (typeof record.message?.content === "string" && record.message.content.length > 0) {
      deltas.push(record.message.content);
    } else if (typeof record.text === "string" && record.text.length > 0) {
      deltas.push(record.text);
    }
  }
  return deltas;
}

/**
 * Parse OpenAI-compatible SSE lines. `carry` holds a partial line from the
 * previous chunk; pass the returned carry back with the next chunk.
 */
export function parseSseDeltaLines(chunk: string, carry = ""): SseDeltaResult {
  const combined = carry + chunk.replace(/^\uFEFF/, "");
  const parts = combined.split("\n");
  const trailing = combined.endsWith("\n") ? "" : (parts.pop() ?? "");
  const deltas: string[] = [];
  let done = false;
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
      deltas.push(...extractDeltaContent(JSON.parse(trimmed)));
    } catch {
      // A malformed line is ignored; the next event may still be valid.
    }
  }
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
  return {
    get done() {
      return done;
    },
    push(chunk: string) {
      if (done) return { deltas: [], done };
      const result = parseSseDeltaLines(chunk, carry);
      carry = result.carry;
      done = result.done;
      return { deltas: result.deltas, done };
    },
    flush() {
      if (done || !carry) return { deltas: [], done };
      const result = parseSseDeltaLines(`${carry}\n`, "");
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

function previewEndpoint(baseUrl: string): string {
  const base = baseUrl.trim().replace(/\/+$/, "");
  return base.endsWith("/chat/completions") ? base : `${base}/chat/completions`;
}

async function runPreviewChatStream(options: ByokChatStreamOptions): Promise<ByokChatStreamResult> {
  const config = options.config ?? getByokAiConfigSnapshot();
  if (!config.baseUrl.trim() || !config.model.trim()) throw new Error("not-configured");
  const key = previewByokApiKey();
  if (!key) throw new Error("no-api-key");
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
    const response = await fetch(previewEndpoint(config.baseUrl), {
      method: "POST",
      headers: {
        "Content-Type": "application/json",
        Accept: "text/event-stream",
        Authorization: `Bearer ${key}`,
      },
      body: JSON.stringify({
        model: config.model,
        messages: options.messages,
        stream: true,
        ...(options.temperature === undefined ? {} : { temperature: options.temperature }),
        ...(options.maxTokens === undefined ? {} : { max_tokens: options.maxTokens }),
      }),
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

function questionTerms(question: string): string[] {
  return [...new Set(
    question
      .split(/[\s,，。.!?！？、;；:："'“”‘’()（）[\]【】]+/u)
      .map((term) => term.trim())
      .filter((term) => term.length >= 2),
  )].slice(0, 4);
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
    for (const term of questionTerms(question)) {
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

  const scopeRule = options.allowSpoiler
    ? "The reader allows spoilers for the whole book."
    : `The reader has only reached the end of chapter ${options.currentSpineIndex + 1}; never reveal or speculate about later chapters.`;
  const evidence = citations.length > 0
    ? citations.map((citation) =>
      `[${citation.id}] Chapter ${citation.spineIndex + 1}${citation.chapterTitle ? ` (${citation.chapterTitle})` : ""}\n${citation.text}`,
    ).join("\n\n")
    : "(No matching passage was found in the allowed chapters.)";
  const messages: ByokChatMessage[] = [
    {
      role: "system",
      content: [
        "You are the reader's grounded book Q&A assistant. Answer in the user's language.",
        "Use only the provided book evidence. If the evidence is insufficient, say so plainly.",
        "Cite evidence inline like [E1], [E2]. Do not invent passages.",
        scopeRule,
      ].join(" "),
    },
    ...(options.history ?? []).slice(-4).map((message) => ({
      role: message.role,
      content: clip(message.content, 2000),
    })),
    {
      role: "user",
      content: `Question: ${question}\n\nEvidence from the book:\n${evidence}`,
    },
  ];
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
