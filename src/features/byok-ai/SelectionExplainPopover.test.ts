import { readFileSync } from "node:fs";
import { createElement } from "react";
import { Simulate } from "react-dom/test-utils";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import type { Book, ManifestItem, Resource, SpineItem } from "../../core/types";
import { createReactDomHarness } from "../../test/reactDomHarness";
import { clampExplainPopoverPosition, SelectionExplainPopover } from "./SelectionExplainPopover";
import { cacheSelectionExplain, clearAllByokAiCache } from "./recapCache";

const runStream = vi.hoisted(() => vi.fn());

vi.mock("./client", () => ({
  runByokChatStream: runStream,
}));

vi.mock("./bookContext", () => ({
  chapterTitleAt: vi.fn(() => "第一章"),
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
    return { text: "白话解释内容", cancelled: false };
  });
});

afterEach(async () => {
  while (harnesses.length > 0) await harnesses.pop()?.dispose();
});

describe("SelectionExplainPopover", () => {
  it("shows the four modes, cache indicator and single-line follow-up for a cached answer", async () => {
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
    const modes = Array.from(dom.container.querySelectorAll(".byok-explain-modes button"))
      .map((button) => button.textContent);
    expect(modes).toEqual(["白话解释", "典故与背景", "这人是谁", "翻译"]);
    expect(dom.container.textContent).toContain("缓存的白话解释");
    expect(dom.container.querySelector(".byok-ai-cache-note")?.textContent).toBe("来自本地缓存");
    // Anti-spoiler explanation sits inside the compact shared InfoTip rather than occupying body text.
    expect(dom.container.textContent).not.toContain("默认只参考当前章节及之前的内容。");
    const tipButton = dom.container.querySelector<HTMLButtonElement>(".ui-info-tip-btn");
    expect(tipButton?.title).toBe("默认只参考当前章节及之前的内容。");
    await dom.click(tipButton!);
    expect(dom.container.querySelector(".ui-info-tip-pop")?.textContent).toBe("默认只参考当前章节及之前的内容。");
    const followUp = dom.container.querySelector<HTMLInputElement>(".byok-explain-followup input");
    expect(followUp?.placeholder).toBe("继续追问…");
    expect(followUp?.type).toBe("text");
    expect(runStream).not.toHaveBeenCalled();
  });

  it("streams on mode switch, supports follow-up, and closes from the header", async () => {
    const dom = createReactDomHarness();
    harnesses.push(dom);
    const onClose = vi.fn();
    await dom.render(createElement(SelectionExplainPopover, {
      selectedText: "神秘老人",
      spineIndex: 0,
      book: makeBook("老人站在路口。"),
      bookHash: "explain-stream",
      config: readyConfig,
      onClose,
    }));
    await dom.run(async () => {
      await Promise.resolve();
      await Promise.resolve();
      await Promise.resolve();
    });
    expect(dom.container.textContent).toContain("白话解释内容");
    expect(runStream).toHaveBeenCalledTimes(1);

    const translate = Array.from(dom.container.querySelectorAll<HTMLButtonElement>(".byok-explain-modes button"))
      .find((button) => button.textContent === "翻译")!;
    await dom.click(translate);
    await dom.run(async () => {
      await Promise.resolve();
      await Promise.resolve();
      await Promise.resolve();
    });
    expect(runStream.mock.calls.length).toBeGreaterThanOrEqual(2);
    expect(dom.container.textContent).toContain("白话解释内容");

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
    expect(runStream.mock.calls.length).toBeGreaterThanOrEqual(3);

    await dom.click(dom.container.querySelector(".byok-ai-icon-btn")!);
    expect(onClose).toHaveBeenCalledTimes(1);
  });

  it("clamps desktop explain popover inside the viewport and preserves Android safe-area rules in CSS", () => {
    expect(clampExplainPopoverPosition({ x: 1100, y: 720 }, 1200, 800)).toEqual({
      left: 828,
      top: 448,
    });
    expect(clampExplainPopoverPosition({ x: -20, y: -10 }, 1200, 800)).toEqual({
      left: 12,
      top: 12,
    });

    const css = readFileSync(new URL("./byokAi.css", import.meta.url), "utf8");
    const mobileDrawerRule = css.slice(css.indexOf('.app[data-mobile-chrome="true"] .byok-ai-drawer'));
    expect(mobileDrawerRule).toContain("bottom: calc(env(safe-area-inset-bottom, 0px) + var(--ime-bottom, 0px))");
    expect(mobileDrawerRule).toContain("var(--visual-viewport-height, 100vh)");
    expect(mobileDrawerRule).toContain("env(safe-area-inset-top, 0px)");
    expect(mobileDrawerRule).toContain("--sheet-y: calc(100% + env(safe-area-inset-bottom, 0px))");

    const mobileExplainRule = css.slice(css.indexOf('.app[data-mobile-chrome="true"] .byok-explain-popover'));
    expect(mobileExplainRule).toContain("bottom: calc(env(safe-area-inset-bottom, 0px) + var(--ime-bottom, 0px))");
    expect(mobileExplainRule).toContain("var(--visual-viewport-height, 100vh)");
    expect(mobileExplainRule).toContain("env(safe-area-inset-top, 0px)");
  });
});
