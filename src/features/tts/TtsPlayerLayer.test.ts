import { createElement, type MutableRefObject } from "react";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import type { Book } from "../../core/types";
import { DEFAULT_TTS_PREFERENCES } from "../../core/tts/preferences";
import { EMPTY_ONLINE_TTS_CONFIG } from "../../platform/tts";
import { createReactDomHarness } from "../../test/reactDomHarness";
import type { ReaderHandle } from "../../ui/ReaderView";
import { TtsPlayerLayer } from "./TtsPlayerLayer";

const controllerState = vi.hoisted(() => ({
  errorCode: null as string | null,
  status: "idle" as "idle" | "loading" | "playing" | "paused",
  rate: 1,
  cycleRate: vi.fn(),
  togglePlayPause: vi.fn(),
  stepSentence: vi.fn(),
  stepChapter: vi.fn(),
  jumpToSentence: vi.fn(),
  stopAll: vi.fn(),
}));

vi.mock("./useTtsController", () => ({
  useTtsController: () => ({
    preferences: { ...DEFAULT_TTS_PREFERENCES, rate: controllerState.rate },
    nativeStatus: null,
    probingNative: false,
    onlineConfig: EMPTY_ONLINE_TTS_CONFIG,
    status: controllerState.status,
    errorCode: controllerState.errorCode,
    infoKey: null,
    sentences: [{ index: 0, text: "第一句正文。", startOffset: 0, endOffset: 6 }],
    currentIndex: 0,
    currentSentence: { index: 0, text: "第一句正文。", startOffset: 0, endOffset: 6 },
    sleepChoice: 0,
    sleepRemainingLabel: null,
    togglePlayPause: controllerState.togglePlayPause,
    jumpToSentence: controllerState.jumpToSentence,
    stepSentence: controllerState.stepSentence,
    stepChapter: controllerState.stepChapter,
    cycleRate: controllerState.cycleRate,
    setRate: vi.fn(),
    setBackend: vi.fn(),
    setNativeVoiceId: vi.fn(),
    setAutoAdvance: vi.fn(),
    setFollowHighlight: vi.fn(),
    setSkipFootnotes: vi.fn(),
    setRubyMode: vi.fn(),
    selectSleepChoice: vi.fn(),
    refreshNativeStatus: vi.fn(),
    saveOnlineSettings: vi.fn(async () => undefined),
    clearOnlineKey: vi.fn(async () => undefined),
    runOnlineTest: vi.fn(async () => 1),
    stopAll: controllerState.stopAll,
  }),
}));

const stubBook: Book = {
  version: 3,
  opfPath: "OEBPS/content.opf",
  metadata: { title: "测试书", identifier: "urn:test", language: "zh" },
  manifest: new Map(),
  spine: [],
  guide: [],
  toc: [],
  resources: new Map(),
  fixedLayout: false,
  issues: [],
  drmProtected: false,
};

const harnesses: Array<ReturnType<typeof createReactDomHarness>> = [];

beforeEach(() => {
  controllerState.errorCode = null;
  controllerState.status = "idle";
  controllerState.rate = 1;
  controllerState.cycleRate.mockReset();
  controllerState.togglePlayPause.mockReset();
  controllerState.stepSentence.mockReset();
  controllerState.stepChapter.mockReset();
  controllerState.jumpToSentence.mockReset();
  controllerState.stopAll.mockReset();
});

afterEach(async () => {
  while (harnesses.length > 0) await harnesses.pop()?.dispose();
});

describe("TtsPlayerLayer", () => {
  it("reuses a single pill button DOM instance across rate and error open-settings states", async () => {
    const dom = createReactDomHarness();
    harnesses.push(dom);
    const readerRef: MutableRefObject<ReaderHandle | null> = { current: null };
    const props = {
      open: true,
      onClose: vi.fn(),
      book: stubBook,
      bookKey: "book-tts-pill",
      chapterTitle: "第一章",
      spineIndex: 0,
      readerDisplayReady: true,
      readerRef,
      onAdvanceChapter: vi.fn(),
      mobileChrome: false,
      raised: false,
      aboveSearchNav: false,
      dockedSide: null,
      dockedWidth: 0,
    };

    await dom.render(createElement(TtsPlayerLayer, props));
    const pillBefore = dom.container.querySelector<HTMLButtonElement>(".tts-bar-right .tts-pill-btn")!;
    expect(pillBefore).not.toBeNull();
    expect(pillBefore.textContent).toBe("1×");
    expect(pillBefore.classList.contains("is-accent")).toBe(false);
    await dom.click(pillBefore);
    expect(controllerState.cycleRate).toHaveBeenCalledTimes(1);

    controllerState.errorCode = "not-configured";
    await dom.render(createElement(TtsPlayerLayer, { ...props, chapterTitle: "第一章（错误）" }));
    const pillError = dom.container.querySelector<HTMLButtonElement>(".tts-bar-right .tts-pill-btn")!;
    expect(pillError).toBe(pillBefore);
    expect(pillError.classList.contains("is-accent")).toBe(true);
    expect(pillError.textContent).toBe("前往设置");
    expect(pillError.getAttribute("aria-label")).toBe("前往设置");

    await dom.click(pillError);
    expect(dom.container.querySelector(".tts-settings-panel")).not.toBeNull();
    expect(controllerState.cycleRate).toHaveBeenCalledTimes(1);

    controllerState.errorCode = null;
    controllerState.rate = 1.25;
    await dom.render(createElement(TtsPlayerLayer, { ...props, chapterTitle: "第一章（恢复）" }));
    const pillRecovered = dom.container.querySelector<HTMLButtonElement>(".tts-bar-right .tts-pill-btn")!;
    expect(pillRecovered).toBe(pillBefore);
    expect(pillRecovered.classList.contains("is-accent")).toBe(false);
    expect(pillRecovered.textContent).toBe("1.25×");
  });
});
