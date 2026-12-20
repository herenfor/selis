import { describe, expect, it } from "vitest";
import {
  EMPTY_BYOK_AI_CONFIG,
  buildPreviewModelsRequest,
  byokAiErrorText,
  isByokAiReady,
  isLocalNetworkBaseUrl,
  maskByokKeyHint,
  parseByokModelIds,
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
    // Local loopback and private LAN gateways may run without an API key.
    expect(isByokAiReady(config({ baseUrl: "http://127.0.0.1:3425/v1", hasApiKey: false }))).toBe(true);
    expect(isByokAiReady(config({ baseUrl: "http://192.168.1.50:11434/v1", hasApiKey: false }))).toBe(true);
    expect(isByokAiReady(config({ baseUrl: "http://10.0.0.8:1234/v1", hasApiKey: false }))).toBe(true);
    expect(isByokAiReady(config({ baseUrl: "http://172.16.5.2:8080/v1", hasApiKey: false }))).toBe(true);
    expect(isByokAiReady(config({ baseUrl: "http://nas.local:11434/v1", hasApiKey: false }))).toBe(true);
    expect(isLocalNetworkBaseUrl("http://169.254.169.254/v1")).toBe(false);
    expect(isLocalNetworkBaseUrl("http://172.32.0.1:8080/v1")).toBe(false);
    expect(isLocalNetworkBaseUrl("http://api.openai.com/v1")).toBe(false);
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

  it("parses and builds model discovery requests across OpenAI, Anthropic and Gemini", () => {
    expect(parseByokModelIds({
      data: [{ id: "auto/deepseek-flash" }, { id: "gpt-4o-mini" }, { id: "auto/deepseek-flash" }],
    })).toEqual(["auto/deepseek-flash", "gpt-4o-mini"]);
    expect(parseByokModelIds({
      models: [{ name: "models/gemini-2.5-flash" }, { name: "models/gemini-2.5-pro" }],
    })).toEqual(["gemini-2.5-flash", "gemini-2.5-pro"]);
    expect(parseByokModelIds(["claude-sonnet-4-5", "  "])).toEqual(["claude-sonnet-4-5"]);

    const oai = buildPreviewModelsRequest({ baseUrl: "http://127.0.0.1:3425/v1/responses", protocol: "auto" }, null);
    expect(oai.url).toBe("http://127.0.0.1:3425/v1/models");
    expect(oai.headers.Authorization).toBeUndefined();

    const anth = buildPreviewModelsRequest({ baseUrl: "https://api.anthropic.com/v1/messages", protocol: "anthropic" }, "sk-ant");
    expect(anth.url).toBe("https://api.anthropic.com/v1/models");
    expect(anth.headers["x-api-key"]).toBe("sk-ant");
    expect(anth.headers["anthropic-version"]).toBe("2023-06-01");

    const gem = buildPreviewModelsRequest({ baseUrl: "https://generativelanguage.googleapis.com/v1beta/models/gemini-2.5-flash:streamGenerateContent", protocol: "gemini" }, "gem-key");
    expect(gem.url).toBe("https://generativelanguage.googleapis.com/v1beta/models");
    expect(gem.headers["x-goog-api-key"]).toBe("gem-key");
  });
});
