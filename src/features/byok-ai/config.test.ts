import { describe, expect, it } from "vitest";
import {
  EMPTY_BYOK_AI_CONFIG,
  byokAiErrorText,
  isByokAiReady,
  maskByokKeyHint,
  resolveByokProtocol,
  type ByokAiConfig,
} from "./config";

function config(overrides: Partial<ByokAiConfig> = {}): ByokAiConfig {
  return {
    enabled: true,
    baseUrl: "https://api.example.com/v1",
    model: "test-model",
    hasApiKey: true,
    keyHint: "sk-...1234",
    ...overrides,
  };
}

describe("BYOK AI configuration gate", () => {
  it("is ready only when enabled, base URL, model and API key are all present", () => {
    expect(isByokAiReady(null)).toBe(false);
    expect(isByokAiReady(undefined)).toBe(false);
    expect(isByokAiReady(EMPTY_BYOK_AI_CONFIG)).toBe(false);
    expect(isByokAiReady(config())).toBe(true);
    expect(isByokAiReady(config({ enabled: false }))).toBe(false);
    expect(isByokAiReady(config({ baseUrl: "   " }))).toBe(false);
    expect(isByokAiReady(config({ model: "  " }))).toBe(false);
    expect(isByokAiReady(config({ hasApiKey: false }))).toBe(false);
    // Local loopback gateways may run without an API key.
    expect(isByokAiReady(config({ baseUrl: "http://127.0.0.1:3425/v1", hasApiKey: false }))).toBe(true);
    expect(resolveByokProtocol("auto", "http://127.0.0.1:3425/v1/responses")).toBe("openai-responses");
    expect(resolveByokProtocol("auto", "https://api.anthropic.com/v1")).toBe("anthropic");
    expect(resolveByokProtocol("auto", "https://generativelanguage.googleapis.com/v1beta")).toBe("gemini");
    expect(resolveByokProtocol("openai-responses", "http://127.0.0.1:3425/v1")).toBe("openai-responses");
  });

  it("masks saved keys without echoing the full secret", () => {
    expect(maskByokKeyHint("sk-1234567890abcdef")).toBe("sk-...cdef");
    expect(maskByokKeyHint("short")).toBe("••••");
    expect(maskByokKeyHint("sk-1234567890abcdef")).not.toContain("1234567890");
  });

  it("maps backend machine codes to fixed localized messages", () => {
    const t = ((key: string, args?: Record<string, unknown>) => `${key}:${JSON.stringify(args ?? {})}`) as never;
    expect(byokAiErrorText(t, "https-required")).toContain("byokAi.error.httpsRequired");
    expect(byokAiErrorText(t, "http-401")).toContain("byokAi.error.http");
    expect(byokAiErrorText(t, new Error("http-503"))).toContain("\"status\":503");
    expect(byokAiErrorText(t, "secret-unavailable")).toContain("byokAi.error.secretUnavailable");
  });
});
