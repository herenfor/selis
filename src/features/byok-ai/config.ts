import { useEffect, useSyncExternalStore } from "react";
import {
  invokeByokAiClearApiKey,
  invokeByokAiGetConfig,
  invokeByokAiListModels,
  invokeByokAiSaveConfig,
  invokeByokAiTestConnection,
} from "../../platform/byokAiBridge";
import { safeLocalStorage } from "../../platform/safeLocalStorage";
import type { Translate } from "../../ui/localization/UiLanguageProvider";

export type ByokAiProtocol = "auto" | "openai-chat" | "openai-responses" | "anthropic" | "gemini";
export type ByokReasoningEffort = "" | "none" | "low" | "medium" | "high";

/** The renderer-visible BYOK configuration. It never carries the raw API key. */
export interface ByokAiConfig {
  readonly enabled: boolean;
  readonly protocol?: ByokAiProtocol;
  readonly baseUrl: string;
  readonly model: string;
  readonly reasoningEffort?: ByokReasoningEffort | null;
  readonly hasApiKey: boolean;
  readonly keyHint?: string | null;
}

export interface SaveByokAiConfigInput {
  readonly enabled: boolean;
  readonly protocol?: ByokAiProtocol;
  readonly baseUrl: string;
  readonly model: string;
  readonly reasoningEffort?: ByokReasoningEffort | null;
  /** Undefined or empty keeps the stored key. */
  readonly apiKey?: string;
}

export const EMPTY_BYOK_AI_CONFIG: ByokAiConfig = Object.freeze({
  enabled: false,
  protocol: "auto",
  baseUrl: "",
  model: "",
  reasoningEffort: null,
  hasApiKey: false,
  keyHint: null,
});

function isPrivateLanHost(host: string): boolean {
  const clean = host.toLowerCase().replace(/^\[|\]$/g, "").replace(/\.$/, "");
  if (clean.endsWith(".local") || clean.endsWith(".lan")) return true;
  const ipv4 = /^(\d{1,3})\.(\d{1,3})\.(\d{1,3})\.(\d{1,3})$/.exec(clean);
  if (ipv4) {
    const octets = ipv4.slice(1).map(Number);
    if (octets.some((n) => n < 0 || n > 255)) return false;
    const [a, b] = octets;
    return a === 10 || (a === 172 && b >= 16 && b <= 31) || (a === 192 && b === 168);
  }
  return /^f[cd][0-9a-f]{2}:/i.test(clean);
}

export function isLoopbackBaseUrl(baseUrl: string): boolean {
  try {
    const parsed = new URL(baseUrl.trim());
    const host = parsed.hostname.toLowerCase().replace(/^\[|\]$/g, "");
    return host === "localhost" || host === "127.0.0.1" || host.startsWith("127.") || host === "::1";
  } catch {
    return false;
  }
}

/** Loopback or private LAN endpoints that may use HTTP or skip an API key. */
export function isLocalNetworkBaseUrl(baseUrl: string): boolean {
  if (isLoopbackBaseUrl(baseUrl)) return true;
  try {
    const parsed = new URL(baseUrl.trim());
    if (parsed.protocol !== "http:" && parsed.protocol !== "https:") return false;
    return isPrivateLanHost(parsed.hostname);
  } catch {
    return false;
  }
}

export function resolveByokProtocol(
  configured: ByokAiProtocol | undefined,
  baseUrl: string,
): Exclude<ByokAiProtocol, "auto"> {
  if (configured && configured !== "auto") return configured;
  try {
    const parsed = new URL(baseUrl.trim());
    const path = parsed.pathname.replace(/\/+$/, "");
    const host = parsed.hostname.toLowerCase();
    if (path.endsWith("/responses")) return "openai-responses";
    if (path.endsWith("/messages") || host.includes("anthropic.com")) return "anthropic";
    if (
      path.includes(":generateContent")
      || path.includes(":streamGenerateContent")
      || host.includes("generativelanguage.googleapis.com")
    ) {
      return "gemini";
    }
  } catch {
    // Fall back to OpenAI Chat when URL is incomplete.
  }
  return "openai-chat";
}

/** Zero-distraction gate: every in-reader AI trigger depends on this. */
export function isByokAiReady(config: ByokAiConfig | null | undefined): boolean {
  return Boolean(
    config
    && config.enabled
    && config.baseUrl.trim().length > 0
    && config.model.trim().length > 0
    && (config.hasApiKey || isLocalNetworkBaseUrl(config.baseUrl)),
  );
}

export function isTauriEnv(): boolean {
  return typeof window !== "undefined" && "__TAURI_INTERNALS__" in window;
}

const PREVIEW_STORAGE_KEY = "epub-reader:byok-ai-preview";
/** Browser preview only: an explicit session-only key that never reaches disk. */
let previewApiKey: string | null = null;
let previewKeyHint: string | null = null;

export function maskByokKeyHint(key: string): string {
  const chars = Array.from(key);
  if (chars.length < 9) return "••••";
  return `${chars.slice(0, 3).join("")}...${chars.slice(-4).join("")}`;
}

function normalizeProtocol(value: unknown): ByokAiProtocol {
  return value === "openai-chat" || value === "openai-responses" || value === "anthropic" || value === "gemini"
    ? value
    : "auto";
}

function normalizeEffort(value: unknown): ByokReasoningEffort | null {
  return value === "none" || value === "low" || value === "medium" || value === "high"
    ? value
    : null;
}

function readPreviewConfig(): ByokAiConfig {
  const raw = safeLocalStorage.getItem(PREVIEW_STORAGE_KEY);
  let enabled = false;
  let protocol: ByokAiProtocol = "auto";
  let baseUrl = "";
  let model = "";
  let reasoningEffort: ByokReasoningEffort | null = null;
  if (raw) {
    try {
      const parsed = JSON.parse(raw) as {
        enabled?: unknown;
        protocol?: unknown;
        baseUrl?: unknown;
        model?: unknown;
        reasoningEffort?: unknown;
      };
      enabled = parsed.enabled === true;
      protocol = normalizeProtocol(parsed.protocol);
      baseUrl = typeof parsed.baseUrl === "string" ? parsed.baseUrl : "";
      model = typeof parsed.model === "string" ? parsed.model : "";
      reasoningEffort = normalizeEffort(parsed.reasoningEffort);
    } catch {
      // A corrupt preview preference falls back to the safe default.
    }
  }
  return {
    enabled,
    protocol,
    baseUrl,
    model,
    reasoningEffort,
    hasApiKey: previewApiKey !== null,
    keyHint: previewApiKey !== null ? previewKeyHint : null,
  };
}

function writePreviewConfig(config: ByokAiConfig): void {
  safeLocalStorage.setItem(PREVIEW_STORAGE_KEY, JSON.stringify({
    enabled: config.enabled,
    protocol: config.protocol ?? "auto",
    baseUrl: config.baseUrl,
    model: config.model,
    reasoningEffort: config.reasoningEffort ?? null,
  }));
}

let snapshot: ByokAiConfig = EMPTY_BYOK_AI_CONFIG;
const listeners = new Set<() => void>();
let loaded = false;
let loading: Promise<void> | null = null;

function publish(next: ByokAiConfig): void {
  snapshot = next;
  for (const listener of [...listeners]) listener();
}

export function getByokAiConfigSnapshot(): ByokAiConfig {
  return snapshot;
}

export function subscribeByokAiConfig(listener: () => void): () => void {
  listeners.add(listener);
  return () => { listeners.delete(listener); };
}

export async function loadByokAiConfig(): Promise<ByokAiConfig> {
  if (!isTauriEnv()) {
    const config = readPreviewConfig();
    loaded = true;
    publish(config);
    return config;
  }
  if (loading) return loading.then(() => snapshot);
  loading = (async () => {
    try {
      const config = await invokeByokAiGetConfig<ByokAiConfig>();
      publish(config);
    } catch {
      // Zero-distraction default: an unreadable config hides all AI triggers.
      publish(EMPTY_BYOK_AI_CONFIG);
    } finally {
      loaded = true;
      loading = null;
    }
  })();
  await loading;
  return snapshot;
}

/** Load once when a reader surface first asks for the config. */
export function ensureByokAiConfigLoaded(): Promise<void> {
  if (loaded) return Promise.resolve();
  return loadByokAiConfig().then(() => undefined);
}

export function useByokAiConfig(): ByokAiConfig {
  const config = useSyncExternalStore(subscribeByokAiConfig, getByokAiConfigSnapshot, getByokAiConfigSnapshot);
  useEffect(() => {
    void ensureByokAiConfigLoaded();
  }, []);
  return config;
}

export async function saveByokAiConfig(input: SaveByokAiConfigInput): Promise<ByokAiConfig> {
  const apiKey = input.apiKey?.trim() ? input.apiKey.trim() : undefined;
  const protocol = normalizeProtocol(input.protocol);
  const reasoningEffort = normalizeEffort(input.reasoningEffort);
  if (!isTauriEnv()) {
    if (apiKey) {
      previewApiKey = apiKey;
      previewKeyHint = maskByokKeyHint(apiKey);
    }
    const config: ByokAiConfig = {
      enabled: input.enabled,
      protocol,
      baseUrl: input.baseUrl.trim(),
      model: input.model.trim(),
      reasoningEffort,
      hasApiKey: previewApiKey !== null,
      keyHint: previewApiKey !== null ? previewKeyHint : null,
    };
    writePreviewConfig(config);
    loaded = true;
    publish(config);
    return config;
  }
  const config = await invokeByokAiSaveConfig<ByokAiConfig>({
    enabled: input.enabled,
    protocol,
    baseUrl: input.baseUrl.trim(),
    model: input.model.trim(),
    reasoningEffort: reasoningEffort ?? "",
    ...(apiKey ? { apiKey } : {}),
  });
  loaded = true;
  publish(config);
  return config;
}

export async function clearByokAiApiKey(): Promise<ByokAiConfig> {
  if (!isTauriEnv()) {
    previewApiKey = null;
    previewKeyHint = null;
    const config = readPreviewConfig();
    publish(config);
    return config;
  }
  const config = await invokeByokAiClearApiKey<ByokAiConfig>();
  loaded = true;
  publish(config);
  return config;
}

export function buildPreviewProtocolRequest(
  config: ByokAiConfig,
  messages: readonly { readonly role: string; readonly content: string }[],
  options: {
    readonly stream: boolean;
    readonly temperature?: number;
    readonly maxTokens?: number;
    readonly apiKey: string | null;
  },
): { url: string; headers: Record<string, string>; body: string } {
  const protocol = resolveByokProtocol(config.protocol, config.baseUrl);
  const base = config.baseUrl.trim().replace(/\/+$/, "");
  const effort = config.reasoningEffort && config.reasoningEffort.trim() ? config.reasoningEffort : undefined;
  const headers: Record<string, string> = {
    "Content-Type": "application/json",
    Accept: options.stream ? "text/event-stream" : "application/json",
  };
  const systemParts: string[] = [];
  const dialogue: Array<{ role: string; content: string }> = [];
  for (const m of messages) {
    if (m.role === "system" || m.role === "developer") systemParts.push(m.content);
    else dialogue.push({ role: m.role, content: m.content });
  }
  const systemText = systemParts.join("\n\n");

  if (protocol === "openai-responses") {
    const url = base.endsWith("/responses") ? base : `${base}/responses`;
    if (options.apiKey) headers.Authorization = `Bearer ${options.apiKey}`;
    return {
      url,
      headers,
      body: JSON.stringify({
        model: config.model,
        ...(systemText ? { instructions: systemText } : {}),
        input: dialogue,
        stream: options.stream,
        ...(options.temperature === undefined ? {} : { temperature: options.temperature }),
        ...(options.maxTokens === undefined ? {} : { max_output_tokens: Math.max(16, options.maxTokens) }),
        ...(effort ? { reasoning: { effort } } : {}),
      }),
    };
  }
  if (protocol === "anthropic") {
    const url = base.endsWith("/messages") ? base : `${base}/messages`;
    headers["anthropic-version"] = "2023-06-01";
    if (options.apiKey) headers["x-api-key"] = options.apiKey;
    return {
      url,
      headers,
      body: JSON.stringify({
        model: config.model,
        ...(systemText ? { system: systemText } : {}),
        messages: dialogue,
        max_tokens: options.maxTokens ?? 2048,
        stream: options.stream,
        ...(options.temperature === undefined ? {} : { temperature: options.temperature }),
        ...(effort && effort !== "none" ? { output_config: { effort } } : {}),
      }),
    };
  }
  if (protocol === "gemini") {
    const action = options.stream ? "streamGenerateContent?alt=sse" : "generateContent";
    const modelId = config.model.trim().replace(/^models\//, "");
    const url = /:(?:streamGenerateContent|generateContent)/.test(base)
      ? (options.stream && !base.includes("alt=sse") ? `${base}${base.includes("?") ? "&" : "?"}alt=sse` : base)
      : `${base}/models/${modelId}:${action}`;
    if (options.apiKey) headers["x-goog-api-key"] = options.apiKey;
    const generationConfig: Record<string, unknown> = {};
    if (options.temperature !== undefined) generationConfig.temperature = options.temperature;
    if (options.maxTokens !== undefined) generationConfig.maxOutputTokens = options.maxTokens;
    if (effort === "none") generationConfig.thinkingConfig = { thinkingBudget: 0 };
    else if (effort) generationConfig.thinkingConfig = { thinkingLevel: effort.toUpperCase() };
    return {
      url,
      headers,
      body: JSON.stringify({
        ...(systemText ? { systemInstruction: { parts: [{ text: systemText }] } } : {}),
        contents: dialogue.map((m) => ({
          role: m.role === "assistant" ? "model" : "user",
          parts: [{ text: m.content }],
        })),
        ...(Object.keys(generationConfig).length ? { generationConfig } : {}),
      }),
    };
  }
  const url = base.endsWith("/chat/completions") ? base : `${base}/chat/completions`;
  if (options.apiKey) headers.Authorization = `Bearer ${options.apiKey}`;
  return {
    url,
    headers,
    body: JSON.stringify({
      model: config.model,
      messages,
      stream: options.stream,
      ...(options.temperature === undefined ? {} : { temperature: options.temperature }),
      ...(options.maxTokens === undefined ? {} : { max_tokens: options.maxTokens }),
      ...(effort ? { reasoning_effort: effort } : {}),
    }),
  };
}

export async function testByokAiConnection(): Promise<string> {
  if (!isTauriEnv()) {
    const config = readPreviewConfig();
    if (!config.baseUrl || !config.model) throw new Error("not-configured");
    if (previewApiKey === null && !isLocalNetworkBaseUrl(config.baseUrl)) throw new Error("no-api-key");
    const req = buildPreviewProtocolRequest(config, [{ role: "user", content: "Reply with OK." }], {
      stream: false,
      apiKey: previewApiKey,
    });
    const response = await fetch(req.url, {
      method: "POST",
      headers: req.headers,
      body: req.body,
    });
    if (!response.ok) throw new Error(`http-${response.status}`);
    await response.body?.cancel().catch(() => undefined);
    return "ok";
  }
  return invokeByokAiTestConnection();
}

export function parseByokModelIds(payload: unknown): string[] {
  const out: string[] = [];
  const seen = new Set<string>();
  const push = (raw: unknown) => {
    if (typeof raw !== "string" || out.length >= 500) return;
    const cleaned = raw.trim().replace(/^models\//, "").trim();
    if (!cleaned || cleaned.length > 256 || seen.has(cleaned)) return;
    seen.add(cleaned);
    out.push(cleaned);
  };
  const collect = (items: unknown[]) => {
    for (const item of items) {
      if (typeof item === "string") push(item);
      else if (item && typeof item === "object") {
        const rec = item as { id?: unknown; name?: unknown };
        push(rec.id ?? rec.name);
      }
    }
  };
  if (Array.isArray(payload)) {
    collect(payload);
  } else if (payload && typeof payload === "object") {
    const rec = payload as { data?: unknown; models?: unknown };
    if (Array.isArray(rec.data)) collect(rec.data);
    else if (Array.isArray(rec.models)) collect(rec.models);
  }
  return out;
}

export function buildPreviewModelsRequest(
  config: Pick<ByokAiConfig, "baseUrl" | "protocol">,
  apiKey: string | null,
): { url: string; headers: Record<string, string> } {
  const protocol = resolveByokProtocol(config.protocol, config.baseUrl);
  const raw = config.baseUrl.trim().replace(/\/+$/, "");
  const stripped = raw
    .replace(/\/chat\/completions$/, "")
    .replace(/\/responses$/, "")
    .replace(/\/messages$/, "")
    .replace(/\/models\/[^/]+$/, "")
    .replace(/\/+$/, "");
  const url = stripped.endsWith("/models") ? stripped : `${stripped}/models`;
  const headers: Record<string, string> = { Accept: "application/json" };
  if (protocol === "anthropic") {
    headers["anthropic-version"] = "2023-06-01";
    if (apiKey) headers["x-api-key"] = apiKey;
  } else if (protocol === "gemini") {
    if (apiKey) headers["x-goog-api-key"] = apiKey;
  } else if (apiKey) {
    headers.Authorization = `Bearer ${apiKey}`;
  }
  return { url, headers };
}

export async function listByokAiModels(): Promise<string[]> {
  if (!isTauriEnv()) {
    const config = readPreviewConfig();
    if (!config.baseUrl.trim()) throw new Error("not-configured");
    if (previewApiKey === null && !isLocalNetworkBaseUrl(config.baseUrl)) throw new Error("no-api-key");
    const req = buildPreviewModelsRequest(config, previewApiKey);
    const response = await fetch(req.url, { method: "GET", headers: req.headers });
    if (!response.ok) throw new Error(`http-${response.status}`);
    const payload = await response.json().catch(() => null);
    return parseByokModelIds(payload);
  }
  return invokeByokAiListModels();
}

/** Session-only key for the browser preview fetch fallback. Never persisted. */
export function previewByokApiKey(): string | null {
  return previewApiKey;
}

function errorCode(error: unknown): string {
  if (typeof error === "string") return error;
  if (error instanceof Error) return error.message;
  if (error && typeof error === "object" && "message" in error) {
    const message = (error as { message?: unknown }).message;
    if (typeof message === "string") return message;
  }
  return String(error);
}

/** Fixed wording per backend machine code; never echoes credentials or bodies. */
export function byokAiErrorText(t: Translate, error: unknown): string {
  const code = errorCode(error);
  const http = /^http-(\d{3})$/.exec(code);
  if (http) return t("byokAi.error.http", { status: Number(http[1]) });
  switch (code) {
    case "secret-unavailable":
      return t("byokAi.error.secretUnavailable");
    case "invalid-config":
    case "invalid-request":
      return t("byokAi.error.invalidConfig");
    case "https-required":
      return t("byokAi.error.httpsRequired");
    case "not-configured":
      return t("byokAi.error.notConfigured");
    case "no-api-key":
      return t("byokAi.error.noApiKey");
    case "disabled":
      return t("byokAi.error.disabled");
    case "cancelled":
      return t("byokAi.error.cancelled");
    case "timeout":
      return t("byokAi.error.timeout");
    case "network":
      return t("byokAi.error.network");
    case "request-too-large":
    case "response-too-large":
      return t("byokAi.error.tooLarge");
    case "redirect-blocked":
      return t("byokAi.error.redirect");
    case "busy":
      return t("byokAi.error.busy");
    case "storage-error":
      return t("byokAi.error.storage");
    case "empty-response":
      return t("byokAi.error.emptyResponse");
    case "upstream-error":
      return t("byokAi.error.upstream");
    default:
      return t("byokAi.error.unknown", { error: code });
  }
}
