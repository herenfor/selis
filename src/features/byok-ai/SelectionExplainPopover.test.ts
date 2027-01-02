import { readFileSync } from "node:fs";
import { createElement } from "react";
import { Simulate } from "react-dom/test-utils";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import type { Book, ManifestItem, Resource, SpineItem } from "../../core/types";
import { createReactDomHarness } from "../../test/reactDomHarness";
import {
  clampExplainPopoverPosition,
  computeExplainPopoverLayout,
  SelectionExplainPopover,
} from "./SelectionExplainPopover";
import { cacheSelectionExplain, clearAllByokAiCache } from "./recapCache";

const runStream = vi.hoisted(() => vi.fn());

vi.mock("./client", () => ({
  runByokChatStream: runStream,
}));

vi.mock("./bookContext", () => ({
  chapterTitleAt: vi.fn(() => "第一章"),
  linearChapterOrder: vi.fn((_book: Book, idx: number) => idx + 1),
  linearChapterCount: vi.fn((book: Book) => book.spine.length),
  read_chapter_context_around_selection: vi.fn(async () => ({
    spineIndex: 0,
    chapterTitle: "第一章",
    text: "老人站在路口。",
    charOffset: 0,
    charCount: 7,
    truncated: false,
  })),
  read_chapter_slice: vi.fn(async () => ({
    spineIndex: 0,
    chapterTitle: "第一章",
    text: "老人站在路口。",
    charOffset: 0,
    charCount: 7,
    truncated: false,
  })),
}));

const readyConfig = {
  enabled: true,
  baseUrl: "https://api.example.com/v1",
  model: "test-model",
  hasApiKey: true,
  keyHint: "sk-...1234",
} as const;

function makeBook(text: string): Book {
  const manifest = new Map<string, ManifestItem>();
  const spine: SpineItem[] = [];
  const resources = new Map<string, Resource>();
  ["c0", "c1"].forEach((id) => {
    const href = `${id}.xhtml`;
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

const harnesses: Array<ReturnType<typeof createReactDomHarness>> = [];

beforeEach(() => {
  clearAllByokAiCache();
  runStream.mockReset();
  runStream.mockImplementation(async (options: { onDelta?: (text: string) => void }) => {
    options.onDelta?.("白话解释内容");
    return { text: "白话解释内容", reasoning: "", cancelled: false };
  });
});

afterEach(async () => {
  while (harnesses.length > 0) await harnesses.pop()?.dispose();
});

describe("SelectionExplainPopover", () => {
  it("#57: waits for user mode selection before sending any request, then serves cached answer cleanly", async () => {
    const dom = createReactDomHarness();
    harnesses.push(dom);
    const book = makeBook("老人站在路口。");
    cacheSelectionExplain("explain-cache", "神秘老人", "plain", "缓存的白话解释");
    await dom.render(createElement(SelectionExplainPopover, {
      selectedText: "神秘老人",
      spineIndex: 0,
      book,
      bookHash: "explain-cache",
      config: readyConfig,
      onClose: vi.fn(),
    }));

    // Opening must NOT auto-fire any request; user sees all 4 modes and prompt first.
    expect(runStream).not.toHaveBeenCalled();
    const modeButtons = Array.from(dom.container.querySelectorAll<HTMLButtonElement>(".byok-explain-modes button"));
    expect(modeButtons.map((button) => button.textContent)).toEqual(["白话解释", "典故与背景", "这人是谁", "翻译"]);
    expect(modeButtons.every((button) => button.getAttribute("aria-pressed") === "false")).toBe(true);
    expect(dom.container.textContent).toContain("先选一种解惑方式");

    // Clicking a mode with cached answer loads it instantly with zero network calls.
    await dom.click(modeButtons[0]!);
    expect(dom.container.textContent).toContain("缓存的白话解释");
    expect(dom.container.querySelector(".byok-ai-cache-note")?.textContent).toBe("来自本地缓存");
    expect(runStream).not.toHaveBeenCalled();

    // Anti-spoiler explanation sits inside the compact shared InfoTip rather than occupying body text.
    expect(dom.container.textContent).not.toContain("默认只参考当前章节及之前的内容。");
    const tipButton = dom.container.querySelector<HTMLButtonElement>(".ui-info-tip-btn");
    expect(tipButton?.title).toBe("默认只参考当前章节及之前的内容。");
    await dom.click(tipButton!);
    expect(dom.container.querySelector(".ui-info-tip-pop")?.textContent).toBe("默认只参考当前章节及之前的内容。");
    const followUp = dom.container.querySelector<HTMLInputElement>(".byok-explain-followup input");
    expect(followUp?.placeholder).toBe("继续追问…");
    expect(followUp?.type).toBe("text");
  });

  it("#57: streams on explicit mode click, aborts cleanly when switching tasks mid-stream, and supports direct custom questions", async () => {
    const dom = createReactDomHarness();
    harnesses.push(dom);
    const onClose = vi.fn();

    let firstSignal: AbortSignal | undefined;
    let firstDelta: ((text: string) => void) | undefined;
    let resolveFirst: ((value: { text: string; reasoning: string; cancelled: boolean }) => void) | undefined;

    runStream
      .mockImplementationOnce(async (options: { signal?: AbortSignal; onDelta?: (text: string) => void }) => {
        firstSignal = options.signal;
        firstDelta = options.onDelta;
        options.onDelta?.("第一段流式输出");
        return await new Promise((resolve) => {
          resolveFirst = resolve;
          options.signal?.addEventListener("abort", () => {
            resolve({ text: "第一段流式输出", reasoning: "", cancelled: true });
          }, { once: true });
        });
      })
      .mockImplementationOnce(async (options: { onDelta?: (text: string) => void }) => {
        options.onDelta?.("翻译结果内容");
        return { text: "翻译结果内容", reasoning: "", cancelled: false };
      })
      .mockImplementationOnce(async (options: { onDelta?: (text: string) => void }) => {
        options.onDelta?.("追问回答内容");
        return { text: "追问回答内容", reasoning: "", cancelled: false };
      });

    await dom.render(createElement(SelectionExplainPopover, {
      selectedText: "神秘老人",
      spineIndex: 0,
      book: makeBook("老人站在路口。"),
      bookHash: "explain-stream",
      config: readyConfig,
      onClose,
    }));
    expect(runStream).not.toHaveBeenCalled();

    const modeButtons = () => Array.from(dom.container.querySelectorAll<HTMLButtonElement>(".byok-explain-modes button"));
    await dom.click(modeButtons()[0]!);
    await dom.run(async () => {
      await Promise.resolve();
      await Promise.resolve();
    });
    expect(runStream).toHaveBeenCalledTimes(1);
    expect(firstSignal?.aborted).toBe(false);

    // Switch mode mid-stream: must abort first task immediately and never leak late stale deltas.
    await dom.click(modeButtons()[3]!);
    expect(firstSignal?.aborted).toBe(true);
    firstDelta?.("不应该出现的残留文本");
    resolveFirst?.({ text: "第一段流式输出", reasoning: "", cancelled: true });
    await dom.run(async () => {
      await Promise.resolve();
      await Promise.resolve();
      await Promise.resolve();
    });
    expect(runStream).toHaveBeenCalledTimes(2);
    expect(dom.container.textContent).toContain("翻译结果内容");
    expect(dom.container.textContent).not.toContain("不应该出现的残留文本");

    const followUp = dom.container.querySelector<HTMLInputElement>(".byok-explain-followup input")!;
    await dom.run(() => {
      followUp.value = "还有别的含义吗";
      Simulate.change(followUp);
    });
    await dom.run(() => { Simulate.submit(dom.container.querySelector(".byok-explain-followup")!); });
    await dom.run(async () => {
      await Promise.resolve();
      await Promise.resolve();
      await Promise.resolve();
    });
    expect(runStream).toHaveBeenCalledTimes(3);
    expect(dom.container.textContent).toContain("追问回答内容");

    await dom.click(dom.container.querySelector(".byok-ai-icon-btn")!);
    expect(onClose).toHaveBeenCalledTimes(1);
  });

  it("#57: flips above selection near bottom, dynamically re-clamps tall streaming content, and preserves Android safe-area rules", () => {
    expect(clampExplainPopoverPosition({ x: 1100, y: 720 }, 1200, 800)).toEqual({
      left: 828,
      top: 448,
    });
    expect(clampExplainPopoverPosition({ x: -20, y: -10 }, 1200, 800)).toEqual({
      left: 12,
      top: 12,
    });

    // Near bottom of an 800px viewport: flips above the selected line and stays fully visible.
    const flipped = computeExplainPopoverLayout({
      anchorRect: { left: 200, top: 680, right: 340, bottom: 704 },
      popoverWidth: 360,
      popoverHeight: 360,
      viewportWidth: 1200,
      viewportHeight: 800,
    });
    expect(flipped.top).toBe(680 - 8 - 360);
    expect(flipped.top + 360).toBeLessThanOrEqual(800 - 12);

    // Tall streaming answer (520px) on a shorter 600px viewport stays strictly inside [12, vh - 12].
    const tall = computeExplainPopoverLayout({
      anchorRect: { left: 950, top: 480, right: 1050, bottom: 504 },
      popoverWidth: 360,
      popoverHeight: 520,
      viewportWidth: 1200,
      viewportHeight: 600,
    });
    expect(tall.top).toBeGreaterThanOrEqual(12);
    expect(tall.top + Math.min(520, tall.maxHeight)).toBeLessThanOrEqual(600 - 12);
    expect(tall.left + 360).toBeLessThanOrEqual(1200 - 12);

    const css = readFileSync(new URL("./byokAi.css", import.meta.url), "utf8");
    const mobileDrawerRule = css.slice(css.indexOf('.app[data-mobile-chrome="true"] .byok-ai-drawer'));
    expect(mobileDrawerRule).toContain("bottom: calc(var(--safe-bottom) + var(--ime-bottom, 0px))");
    expect(mobileDrawerRule).toContain("var(--visual-viewport-height, 100vh)");
    expect(mobileDrawerRule).toContain("var(--safe-top)");
    expect(mobileDrawerRule).toContain("--sheet-y: calc(100% + var(--safe-bottom))");

    const mobileExplainRule = css.slice(css.indexOf('.app[data-mobile-chrome="true"] .byok-explain-popover'));
    expect(mobileExplainRule).toContain("bottom: calc(var(--safe-bottom) + var(--ime-bottom, 0px))");
    expect(mobileExplainRule).toContain("var(--visual-viewport-height, 100vh)");
    expect(mobileExplainRule).toContain("var(--safe-top)");
    expect(mobileExplainRule).not.toContain("!important");
    expect(css).toContain("top: var(--explain-top, 12px);");
    expect(css).toContain("max-height: var(--explain-max-height,");
    expect(css).toContain("transition: transform var(--ui-control) var(--ui-ease);");
  });

  it("reuses a single follow-up button DOM instance across idle -> streaming cancel -> idle", async () => {
    let activeSignal: AbortSignal | undefined;
    runStream.mockImplementationOnce(async (options: { signal?: AbortSignal }) => {
      activeSignal = options.signal;
      return await new Promise((resolve) => {
        options.signal?.addEventListener("abort", () => {
          resolve({ text: "", reasoning: "", cancelled: true });
        }, { once: true });
      });
    });

    const dom = createReactDomHarness();
    harnesses.push(dom);
    await dom.render(createElement(SelectionExplainPopover, {
      selectedText: "神秘老人",
      spineIndex: 0,
      book: makeBook("老人站在路口。"),
      bookHash: "explain-single-button",
      config: readyConfig,
      onClose: vi.fn(),
    }));

    const form = dom.container.querySelector<HTMLFormElement>(".byok-explain-followup")!;
    const input = form.querySelector<HTMLInputElement>("input")!;
    const initialButton = form.querySelector<HTMLButtonElement>("button")!;
    expect(initialButton.type).toBe("submit");
    expect(initialButton.disabled).toBe(true);
    expect(initialButton.textContent).toBe("发送");

    await dom.run(() => {
      input.value = "这段典故出自哪里？";
      Simulate.change(input);
    });
    expect(initialButton.disabled).toBe(false);

    await dom.run(() => { Simulate.submit(form); });
    await dom.run(async () => {
      await Promise.resolve();
      await Promise.resolve();
    });
    const streamingButton = form.querySelector<HTMLButtonElement>("button")!;
    expect(streamingButton).toBe(initialButton);
    expect(streamingButton.type).toBe("button");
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
    expect(afterCancelButton.textContent).toBe("发送");
    expect(runStream).toHaveBeenCalledTimes(1);
  });
});
