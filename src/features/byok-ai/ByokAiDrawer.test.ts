import { createElement } from "react";
import { Simulate } from "react-dom/test-utils";
import { beforeEach, describe, expect, it, vi } from "vitest";
import type { Book, ManifestItem, Resource, SpineItem } from "../../core/types";
import { createReactDomHarness } from "../../test/reactDomHarness";
import { ByokAiDrawer } from "./ByokAiDrawer";
import { ByokAiReaderLayer } from "./ByokAiReaderLayer";
import { clearAllByokAiCache } from "./recapCache";
import { openByokAiExplain, resetByokAiUiForTest } from "./uiStore";
import { saveByokAiConfig } from "./config";

const mocks = vi.hoisted(() => ({
  runByokChatStream: vi.fn(async (_options?: {
    onDelta?: (text: string) => void;
    onReasoning?: (text: string) => void;
  }) => ({ text: "", reasoning: "", cancelled: false })),
  runBookQaAgent: vi.fn(),
}));

vi.mock("./client", () => ({
  runByokChatStream: mocks.runByokChatStream,
  runBookQaAgent: mocks.runBookQaAgent,
}));

const readyConfig = {
  enabled: true,
  baseUrl: "https://api.example.com/v1",
  model: "test-model",
  hasApiKey: true,
  keyHint: "sk-...1234",
} as const;

function makeBook(texts: readonly string[]): Book {
  const manifest = new Map<string, ManifestItem>();
  const spine: SpineItem[] = [];
  const resources = new Map<string, Resource>();
  texts.forEach((text, index) => {
    const id = `c${index}`;
    const href = `ch${index + 1}.xhtml`;
    manifest.set(id, { id, href, mediaType: "application/xhtml+xml", properties: [] });
    spine.push({ idref: id, linear: true });
    const path = `OEBPS/${href}`;
    resources.set(path, {
      path,
      data: new TextEncoder().encode(`<html><body><p>${text}</p></body></html>`),
      mediaType: "application/xhtml+xml",
      loaded: true,
    });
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

function buttonWithText(container: Element, text: string): HTMLButtonElement {
  const button = Array.from(container.querySelectorAll<HTMLButtonElement>("button"))
    .find((item) => item.textContent?.includes(text));
  if (!button) throw new Error(`button not found: ${text}`);
  return button;
}

beforeEach(() => {
  clearAllByokAiCache();
  mocks.runByokChatStream.mockClear();
  mocks.runBookQaAgent.mockReset();
});

describe("ByokAiDrawer", () => {
  it("requires an inline secondary confirmation before incremental full recap", async () => {
    const dom = createReactDomHarness();
    try {
      const book = makeBook(["第一章正文", "第二章正文", "第三章正文"]);
      const onJumpToCitation = vi.fn();
      await dom.render(createElement(ByokAiDrawer, {
        open: true,
        onClose: vi.fn(),
        book,
        bookHash: "drawer-confirm",
        spineIndex: 2,
        config: readyConfig,
        onJumpToCitation,
      }));
      const fullBtn = buttonWithText(dom.container, "从头完整回顾（1–3 章）");
      await dom.click(fullBtn);
      const confirm = dom.container.querySelector(".byok-ai-confirm");
      expect(confirm).not.toBeNull();
      expect(confirm?.textContent).toContain("将按章节调用外部 API 补齐缺失内容。");
      expect(confirm?.textContent).toContain("需要补 3 章");
      expect(mocks.runByokChatStream).not.toHaveBeenCalled();

      await dom.click(buttonWithText(confirm!, "取消"));
      expect(dom.container.querySelector(".byok-ai-confirm")).toBeNull();
      expect(mocks.runByokChatStream).not.toHaveBeenCalled();
      expect(dom.container.textContent).toContain("待补 3 章");
      // Floating island drawer has no dimming backdrop and dismisses on Escape.
      expect(dom.container.querySelector(".byok-ai-drawer-backdrop")).toBeNull();
      const onCloseEsc = vi.fn();
      await dom.render(createElement(ByokAiDrawer, {
        open: true,
        onClose: onCloseEsc,
        book,
        bookHash: "drawer-confirm",
        spineIndex: 2,
        config: readyConfig,
        onJumpToCitation,
      }));
      await dom.key(dom.window, "Escape");
      expect(onCloseEsc).toHaveBeenCalledTimes(1);
    } finally {
      await dom.dispose();
    }
  });

  it("offers a neutral empty Q&A state with no demo prompt chips", async () => {
    const dom = createReactDomHarness();
    try {
      await dom.render(createElement(ByokAiDrawer, {
        open: true,
        onClose: vi.fn(),
        book: makeBook(["第一章正文"]),
        bookHash: "drawer-empty",
        spineIndex: 0,
        config: readyConfig,
        onJumpToCitation: vi.fn(),
      }));
      await dom.click(buttonWithText(dom.container, "书内问答"));
      const input = dom.container.querySelector<HTMLInputElement>(".byok-ai-qa-form input");
      expect(input?.placeholder).toBe("输入关于本书的问题…");
      expect(dom.container.querySelector(".byok-ai-pane.is-qa .byok-ai-empty")?.textContent)
        .toBe("在下方输入问题，AI 会只依据本书允许范围内检索并回答。");
      // Only the two scope toggles exist; there are no hardcoded suggestion chips.
      expect(dom.container.querySelectorAll(".byok-ai-chip")).toHaveLength(2);
      expect(dom.container.textContent).not.toContain("这哥们");
    } finally {
      await dom.dispose();
    }
  });

  it("defaults to spoiler-safe Q&A and shows a warning banner in spoiler mode", async () => {
    const dom = createReactDomHarness();
    try {
      await dom.render(createElement(ByokAiDrawer, {
        open: true,
        onClose: vi.fn(),
        book: makeBook(["第一章正文", "第二章正文"]),
        bookHash: "drawer-spoiler",
        spineIndex: 0,
        config: readyConfig,
        onJumpToCitation: vi.fn(),
      }));
      await dom.click(buttonWithText(dom.container, "书内问答"));
      const chips = () => Array.from(dom.container.querySelectorAll<HTMLButtonElement>(".byok-ai-chip"));
      expect(chips()[0].getAttribute("aria-checked")).toBe("true");
      expect(chips()[0].textContent).toBe("防剧透（截至当前进度）");
      expect(dom.container.querySelector(".byok-ai-warning")).toBeNull();

      await dom.click(chips()[1]);
      expect(chips()[1].getAttribute("aria-checked")).toBe("true");
      expect(dom.container.querySelector(".byok-ai-warning")?.textContent)
        .toBe("已允许查阅全书，回答可能涉及当前进度之后的内容。");
    } finally {
      await dom.dispose();
    }
  });

  it("streams a grounded answer and jumps to a clicked citation", async () => {
    mocks.runBookQaAgent.mockImplementationOnce(async (options: {
      onDelta?: (text: string) => void;
      onReasoning?: (text: string) => void;
      onCitations?: (citations: unknown) => void;
    }) => {
      options.onReasoning?.("先排查第二章线索");
      options.onDelta?.("依据原文 [E1]");
      const citations = [{
        id: "E1",
        spineIndex: 1,
        chapterTitle: "第二章",
        snippet: "关键线索",
        charOffset: 7,
        text: "关键线索",
        textOffset: 12,
        searchQuery: "关键线索",
      }];
      options.onCitations?.(citations);
      return { answer: "依据原文 [E1]", reasoning: "先排查第二章线索", citations, trace: [{ tool: "search_book", detail: "线索 → 1" }], cancelled: false };
    });
    const dom = createReactDomHarness();
    try {
      const onJumpToCitation = vi.fn();
      await dom.render(createElement(ByokAiDrawer, {
        open: true,
        onClose: vi.fn(),
        book: makeBook(["第一章正文", "第二章正文"]),
        bookHash: "drawer-qa",
        spineIndex: 1,
        config: readyConfig,
        onJumpToCitation,
      }));
      await dom.click(buttonWithText(dom.container, "书内问答"));
      const input = dom.container.querySelector<HTMLInputElement>(".byok-ai-qa-form input")!;
      await dom.run(() => {
        input.value = "关键线索是什么";
        Simulate.change(input);
      });
      await dom.run(() => { Simulate.submit(dom.container.querySelector("form")!); });
      await dom.run(async () => {
        await Promise.resolve();
        await Promise.resolve();
      });
      expect(dom.container.textContent).toContain("依据原文 [E1]");
      expect(dom.container.querySelector(".byok-ai-thinking")?.textContent).toContain("先排查第二章线索");
      const citation = dom.container.querySelector<HTMLButtonElement>(".byok-ai-citation");
      expect(citation?.textContent).toBe("[E1 第二章]");
      await dom.click(citation!);
      expect(onJumpToCitation).toHaveBeenCalledWith(expect.objectContaining({
        id: "E1",
        spineIndex: 1,
        charOffset: 7,
        textOffset: 12,
        searchQuery: "关键线索",
      }));

      // Persists per-book across remount (including textOffset/searchQuery) and clears cleanly via "清空对话".
      await dom.dispose();
      const dom2 = createReactDomHarness();
      try {
        const onJumpPersisted = vi.fn();
        await dom2.render(createElement(ByokAiDrawer, {
          open: true,
          onClose: vi.fn(),
          book: makeBook(["第一章正文", "第二章正文"]),
          bookHash: "drawer-qa",
          spineIndex: 1,
          config: readyConfig,
          onJumpToCitation: onJumpPersisted,
        }));
        await dom2.click(buttonWithText(dom2.container, "书内问答"));
        expect(dom2.container.textContent).toContain("关键线索是什么");
        expect(dom2.container.textContent).toContain("依据原文 [E1]");
        await dom2.click(dom2.container.querySelector<HTMLButtonElement>(".byok-ai-citation")!);
        expect(onJumpPersisted).toHaveBeenCalledWith(expect.objectContaining({
          spineIndex: 1,
          textOffset: 12,
          searchQuery: "关键线索",
        }));
        await dom2.click(buttonWithText(dom2.container, "清空对话"));
        expect(dom2.container.textContent).not.toContain("关键线索是什么");
        expect(dom2.container.querySelector(".byok-ai-empty")).not.toBeNull();
      } finally {
        await dom2.dispose();
      }
    } finally {
      await dom.dispose();
    }
  });

  it("saves recap history per book, lets the user switch past recaps, and clears history", async () => {
    let call = 0;
    mocks.runByokChatStream.mockImplementation(async (options) => {
      call += 1;
      const text = call === 1 ? "第一次前情提要" : "第二次前情提要";
      options?.onReasoning?.(`思考步骤 ${call}`);
      options?.onDelta?.(text);
      return { text, reasoning: `思考步骤 ${call}`, cancelled: false };
    });
    const dom = createReactDomHarness();
    try {
      await dom.render(createElement(ByokAiDrawer, {
        open: true,
        onClose: vi.fn(),
        book: makeBook(["第一章正文内容", "第二章正文内容"]),
        bookHash: "drawer-recap-history",
        spineIndex: 1,
        config: readyConfig,
        onJumpToCitation: vi.fn(),
      }));
      await dom.click(buttonWithText(dom.container, "近 5 章快速回顾"));
      await dom.run(async () => { await new Promise((resolve) => setTimeout(resolve, 20)); });
      expect(dom.container.textContent).toContain("第一次前情提要");
      expect(dom.container.querySelector(".byok-ai-thinking")?.textContent).toContain("思考步骤 1");

      await dom.click(buttonWithText(dom.container, "近 5 章快速回顾"));
      await dom.run(async () => { await new Promise((resolve) => setTimeout(resolve, 20)); });
      expect(dom.container.textContent).toContain("第二次前情提要");

      const chips = Array.from(dom.container.querySelectorAll<HTMLButtonElement>(".byok-ai-history-chip"));
      expect(chips).toHaveLength(2);
      // Oldest recap is second in reverse-chronological history bar; clicking restores it.
      await dom.click(chips[1]!);
      expect(dom.container.textContent).toContain("第一次前情提要");

      await dom.click(buttonWithText(dom.container, "清空记录"));
      expect(dom.container.querySelectorAll(".byok-ai-history-chip")).toHaveLength(0);
    } finally {
      await dom.dispose();
    }
  });

  it("dismisses selection explain popover when another reader surface or the AI drawer opens", async () => {
    const dom = createReactDomHarness();
    try {
      resetByokAiUiForTest();
      await saveByokAiConfig({
        enabled: true,
        baseUrl: readyConfig.baseUrl,
        model: readyConfig.model,
        apiKey: "sk-test-12345678",
      });
      const book = makeBook(["第一章正文内容"]);
      const onCloseDrawer = vi.fn();

      await dom.render(createElement(ByokAiReaderLayer, {
        book,
        bookHash: "layer-mutual",
        spineIndex: 0,
        drawerOpen: false,
        onCloseDrawer,
        hasActiveSurface: false,
        onJumpToCitation: vi.fn(),
      }));
      await dom.run(() => {
        openByokAiExplain({ text: "正文", spineIndex: 0 });
      });
      expect(dom.container.querySelector(".byok-explain-popover")).not.toBeNull();

      // Opening another reader surface (e.g. Aa / Search / Reading Settings) closes selection explain.
      await dom.render(createElement(ByokAiReaderLayer, {
        book,
        bookHash: "layer-mutual",
        spineIndex: 0,
        drawerOpen: false,
        onCloseDrawer,
        hasActiveSurface: true,
        onJumpToCitation: vi.fn(),
      }));
      expect(dom.container.querySelector(".byok-explain-popover")).toBeNull();

      // Opening the controlled AI drawer renders the drawer and keeps explain closed.
      await dom.render(createElement(ByokAiReaderLayer, {
        book,
        bookHash: "layer-mutual",
        spineIndex: 0,
        drawerOpen: true,
        onCloseDrawer,
        hasActiveSurface: true,
        onJumpToCitation: vi.fn(),
      }));
      expect(dom.container.querySelector(".byok-ai-drawer")).not.toBeNull();
      expect(dom.container.querySelector(".byok-explain-popover")).toBeNull();
    } finally {
      await dom.run(async () => {
        resetByokAiUiForTest();
        await saveByokAiConfig({ enabled: false, baseUrl: "", model: "" });
      });
      await dom.dispose();
    }
  });

  it("#66: keeps AI message bubbles content-sized so long text never overflows downward", async () => {
    const { readFile } = await import("node:fs/promises");
    const css = await readFile(new URL("./byokAi.css", import.meta.url), "utf8");
    const answerBlock = css.match(/\.byok-ai-answer\s*\{[^}]+\}/)?.[0] ?? "";
    expect(answerBlock).toContain("flex: 1 0 auto;");
    expect(answerBlock).not.toMatch(/flex:\s*1\s*;/);
    const turnBlock = css.match(/\.byok-ai-turn-user,\s*\.byok-ai-turn-assistant\s*\{[^}]+\}/)?.[0] ?? "";
    expect(turnBlock).toContain("flex: none;");
    expect(turnBlock).toContain("min-width: 0;");
  });

  it("P1-4: keeps visited tabs lazily mounted via hidden without losing Q&A draft, live stream, or scroll position", async () => {
    let emitDelta: ((chunk: string) => void) | undefined;
    let capturedSignal: AbortSignal | undefined;
    let finishStream: (() => void) | undefined;
    mocks.runBookQaAgent.mockImplementationOnce((options: {
      signal?: AbortSignal;
      onDelta?: (text: string) => void;
    }) => {
      emitDelta = options.onDelta;
      capturedSignal = options.signal;
      options.onDelta?.("流式前半段");
      return new Promise((resolve) => {
        finishStream = () => resolve({
          answer: "流式前半段＋后台续写",
          citations: [],
          trace: [],
          cancelled: false,
        });
      });
    });

    const dom = createReactDomHarness();
    try {
      const book = makeBook(["第一章正文", "第二章正文"]);
      await dom.render(createElement(ByokAiDrawer, {
        open: true,
        onClose: vi.fn(),
        book,
        bookHash: "drawer-keep-alive",
        spineIndex: 1,
        config: readyConfig,
        onJumpToCitation: vi.fn(),
      }));

      // Lazy mount: only recap tab host exists initially.
      expect(dom.container.querySelector('[data-tab="recap"]')).not.toBeNull();
      expect(dom.container.querySelector('[data-tab="qa"]')).toBeNull();
      const recapPane = dom.container.querySelector<HTMLElement>('[data-tab="recap"] .byok-ai-pane')!;
      recapPane.scrollTop = 90;

      // Switch to Q&A tab: recap stays mounted & hidden; Q&A mounts.
      await dom.click(buttonWithText(dom.container, "书内问答"));
      const recapHost = dom.container.querySelector<HTMLElement>('[data-tab="recap"]')!;
      const qaHost = dom.container.querySelector<HTMLElement>('[data-tab="qa"]')!;
      expect(recapHost.hidden).toBe(true);
      expect(qaHost.hidden).toBe(false);

      const qaInput = qaHost.querySelector<HTMLInputElement>(".byok-ai-qa-form input")!;
      const transcript = qaHost.querySelector<HTMLElement>(".byok-ai-transcript")!;

      // Enter draft text, switch to recap, and return: input node & draft stay intact.
      await dom.run(() => {
        qaInput.value = "尚未发送的草稿问题";
        Simulate.change(qaInput);
      });
      transcript.scrollTop = 140;

      await dom.click(buttonWithText(dom.container, "前情提要"));
      expect(recapHost.hidden).toBe(false);
      expect(qaHost.hidden).toBe(true);
      expect(recapPane.scrollTop).toBe(90);

      await dom.click(buttonWithText(dom.container, "书内问答"));
      expect(qaHost.querySelector<HTMLInputElement>(".byok-ai-qa-form input")).toBe(qaInput);
      expect(qaInput.value).toBe("尚未发送的草稿问题");
      expect(transcript.scrollTop).toBe(140);

      // Start a live Q&A stream, switch away to recap while streaming, emit more deltas, then switch back.
      await dom.run(() => { Simulate.submit(qaHost.querySelector("form")!); });
      expect(qaHost.textContent).toContain("流式前半段");

      await dom.click(buttonWithText(dom.container, "前情提要"));
      expect(capturedSignal?.aborted).toBe(false);
      await dom.run(() => { emitDelta?.("＋后台续写"); });
      await dom.run(async () => {
        finishStream?.();
        await Promise.resolve();
      });

      await dom.click(buttonWithText(dom.container, "书内问答"));
      expect(qaHost.textContent).toContain("流式前半段＋后台续写");

      // Switching to another book resets back to recap and drops the previous book's mounted Q&A tab.
      await dom.render(createElement(ByokAiDrawer, {
        open: true,
        onClose: vi.fn(),
        book,
        bookHash: "drawer-keep-alive-next-book",
        spineIndex: 0,
        config: readyConfig,
        onJumpToCitation: vi.fn(),
      }));
      expect(dom.container.querySelector('[data-tab="recap"]')).not.toBeNull();
      expect(dom.container.querySelector('[data-tab="qa"]')).toBeNull();
    } finally {
      await dom.dispose();
    }
  });
});
