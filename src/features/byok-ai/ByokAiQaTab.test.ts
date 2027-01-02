import { createElement } from "react";
import { Simulate } from "react-dom/test-utils";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import type { Book, ManifestItem, Resource, SpineItem } from "../../core/types";
import { createReactDomHarness } from "../../test/reactDomHarness";
import { ByokAiQaTab } from "./ByokAiQaTab";
import { clearAllByokAiCache } from "./recapCache";

const mocks = vi.hoisted(() => ({
  runBookQaAgent: vi.fn(),
}));

vi.mock("./client", () => ({
  runBookQaAgent: mocks.runBookQaAgent,
}));

const readyConfig = {
  enabled: true,
  baseUrl: "https://api.example.com/v1",
  model: "test-model",
  hasApiKey: true,
  keyHint: "sk-...1234",
} as const;

function makeBook(): Book {
  const manifest = new Map<string, ManifestItem>();
  const spine: SpineItem[] = [];
  const resources = new Map<string, Resource>();
  manifest.set("c0", { id: "c0", href: "ch1.xhtml", mediaType: "application/xhtml+xml", properties: [] });
  spine.push({ idref: "c0", linear: true });
  resources.set("OEBPS/ch1.xhtml", {
    path: "OEBPS/ch1.xhtml",
    data: new TextEncoder().encode("<html><body><p>第一章正文</p></body></html>"),
    mediaType: "application/xhtml+xml",
    loaded: true,
  });
  return {
    version: 3,
    opfPath: "OEBPS/content.opf",
    metadata: { title: "测试书", identifier: "urn:test", language: "zh" },
    manifest,
    spine,
    guide: [],
    toc: [],
    resources,
    fixedLayout: false,
    issues: [],
    drmProtected: false,
  };
}

const harnesses: Array<ReturnType<typeof createReactDomHarness>> = [];

beforeEach(() => {
  clearAllByokAiCache();
  mocks.runBookQaAgent.mockReset();
});

afterEach(async () => {
  while (harnesses.length > 0) await harnesses.pop()?.dispose();
});

describe("ByokAiQaTab", () => {
  it("reuses a single button DOM instance across send -> streaming cancel -> send transitions", async () => {
    let activeSignal: AbortSignal | undefined;
    mocks.runBookQaAgent.mockImplementationOnce(async (options: { signal?: AbortSignal }) => {
      activeSignal = options.signal;
      return await new Promise((resolve) => {
        options.signal?.addEventListener("abort", () => {
          resolve({ answer: "", reasoning: "", citations: [], trace: [], cancelled: true });
        }, { once: true });
      });
    });

    const dom = createReactDomHarness();
    harnesses.push(dom);
    await dom.render(createElement(ByokAiQaTab, {
      open: true,
      book: makeBook(),
      bookHash: "qa-single-button",
      spineIndex: 0,
      config: readyConfig,
      onJumpToCitation: vi.fn(),
    }));

    const form = dom.container.querySelector<HTMLFormElement>(".byok-ai-qa-form")!;
    const input = form.querySelector<HTMLInputElement>("input")!;
    const initialButton = form.querySelector<HTMLButtonElement>("button")!;
    expect(initialButton.type).toBe("submit");
    expect(initialButton.disabled).toBe(true);
    expect(initialButton.textContent).toBe("提问");

    await dom.run(() => {
      input.value = "主角是谁？";
      Simulate.change(input);
    });
    expect(initialButton.disabled).toBe(false);

    await dom.run(() => { Simulate.submit(form); });
    const streamingButton = form.querySelector<HTMLButtonElement>("button")!;
    expect(streamingButton).toBe(initialButton);
    expect(streamingButton.type).toBe("button");
    expect(streamingButton.className).toBe("byok-ai-btn");
    expect(streamingButton.disabled).toBe(false);
    expect(streamingButton.textContent).toBe("停止");
    expect(activeSignal?.aborted).toBe(false);

    await dom.click(streamingButton);
    await dom.run(async () => {
      await Promise.resolve();
      await Promise.resolve();
    });
    const afterCancelButton = form.querySelector<HTMLButtonElement>("button")!;
    expect(afterCancelButton).toBe(initialButton);
    expect(activeSignal?.aborted).toBe(true);
    expect(afterCancelButton.type).toBe("submit");
    expect(afterCancelButton.className).toBe("byok-ai-btn is-primary");
    expect(afterCancelButton.textContent).toBe("提问");
    expect(mocks.runBookQaAgent).toHaveBeenCalledTimes(1);
  });
});
