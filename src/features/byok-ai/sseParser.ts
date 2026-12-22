/**
 * Pure SSE & `<think>` stream parser shared across Chat Completions,
 * Responses API, Anthropic, Gemini, and non-streaming JSON fallbacks.
 */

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


export function splitPrefilledThink(text: string, reasoning: string): { text: string; reasoning: string } {
  if (reasoning.trim() || !/<\/think>/i.test(text)) return { text, reasoning };
  const match = /<\/think>/i.exec(text);
  if (!match) return { text, reasoning };
  const thought = text.slice(0, match.index).replace(/^<think>/i, "").trim();
  const answer = text.slice(match.index + match[0].length).replace(/^[\r\n\t ]+/, "");
  return { text: answer, reasoning: thought };
}

