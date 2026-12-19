import { useEffect, useSyncExternalStore } from "react";
import { invoke } from "@tauri-apps/api/core";
import { safeLocalStorage } from "../../platform/safeLocalStorage";
import type { Translate } from "../../ui/localization/UiLanguageProvider";

/** The renderer-visible BYOK configuration. It never carries the raw API key. */
export interface ByokAiConfig {
  readonly enabled: boolean;
  readonly baseUrl: string;
  readonly model: string;
  readonly hasApiKey: boolean;
  readonly keyHint?: string | null;
}

export interface SaveByokAiConfigInput {
  readonly enabled: boolean;
  readonly baseUrl: string;
  readonly model: string;
  /** Undefined or empty keeps the stored key. */
  readonly apiKey?: string;
}

export const EMPTY_BYOK_AI_CONFIG: ByokAiConfig = Object.freeze({
  enabled: false,
  baseUrl: "",
  model: "",
  hasApiKey: false,
  keyHint: null,
});

/** Zero-distraction gate: every in-reader AI trigger depends on this. */
export function isByokAiReady(config: ByokAiConfig | null | undefined): boolean {
  return Boolean(
    config
    && config.enabled
    && config.baseUrl.trim().length > 0
    && config.model.trim().length > 0
    && config.hasApiKey,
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

function readPreviewConfig(): ByokAiConfig {
  const raw = safeLocalStorage.getItem(PREVIEW_STORAGE_KEY);
  let enabled = false;
  let baseUrl = "";
  let model = "";
  if (raw) {
    try {
      const parsed = JSON.parse(raw) as { enabled?: unknown; baseUrl?: unknown; model?: unknown };
      enabled = parsed.enabled === true;
      baseUrl = typeof parsed.baseUrl === "string" ? parsed.baseUrl : "";
      model = typeof parsed.model === "string" ? parsed.model : "";
    } catch {
      // A corrupt preview preference falls back to the safe default.
    }
  }
  return {
    enabled,
    baseUrl,
    model,
    hasApiKey: previewApiKey !== null,
    keyHint: previewApiKey !== null ? previewKeyHint : null,
  };
}

function writePreviewConfig(config: ByokAiConfig): void {
  safeLocalStorage.setItem(PREVIEW_STORAGE_KEY, JSON.stringify({
    enabled: config.enabled,
    baseUrl: config.baseUrl,
    model: config.model,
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
      const config = await invoke<ByokAiConfig>("byok_ai_get_config");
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
  if (!isTauriEnv()) {
    if (apiKey) {
      previewApiKey = apiKey;
      previewKeyHint = maskByokKeyHint(apiKey);
    }
    const config: ByokAiConfig = {
      enabled: input.enabled,
      baseUrl: input.baseUrl.trim(),
      model: input.model.trim(),
      hasApiKey: previewApiKey !== null,
      keyHint: previewApiKey !== null ? previewKeyHint : null,
    };
    writePreviewConfig(config);
    loaded = true;
    publish(config);
    return config;
  }
  const config = await invoke<ByokAiConfig>("byok_ai_save_config", {
    input: {
      enabled: input.enabled,
      baseUrl: input.baseUrl.trim(),
      model: input.model.trim(),
      ...(apiKey ? { apiKey } : {}),
    },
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
  const config = await invoke<ByokAiConfig>("byok_ai_clear_api_key");
  loaded = true;
  publish(config);
  return config;
}

export async function testByokAiConnection(): Promise<string> {
  if (!isTauriEnv()) {
    const config = readPreviewConfig();
    if (!config.baseUrl || !config.model) throw new Error("not-configured");
    if (previewApiKey === null) throw new Error("no-api-key");
    const base = config.baseUrl.replace(/\/+$/, "");
    const url = base.endsWith("/chat/completions") ? base : `${base}/chat/completions`;
    const response = await fetch(url, {
      method: "POST",
      headers: {
        "Content-Type": "application/json",
        Accept: "application/json",
        Authorization: `Bearer ${previewApiKey}`,
      },
      body: JSON.stringify({
        model: config.model,
        stream: false,
        max_tokens: 1,
        messages: [{ role: "user", content: "ping" }],
      }),
    });
    if (!response.ok) throw new Error(`http-${response.status}`);
    await response.body?.cancel().catch(() => undefined);
    return "ok";
  }
  return invoke<string>("byok_ai_test_connection");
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
    default:
      return t("byokAi.error.unknown", { error: code });
  }
}
