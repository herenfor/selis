import { createElement, createRef } from "react";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import type { Book } from "../core/types";
import type { ChapterPaginatorOptions, FootnotePayload, LoadOptions, ReaderNoteForPaginator } from "../render/paginator";
import { ResourceServer } from "../render/resources";
import { DEFAULT_SETTINGS } from "../render/settings";
import { attachReaderPaint } from "../render/visual/readerVisualPaint";
import { DEFAULT_VISUAL_PREFERENCES } from "../render/visual/readerVisualPreferences";
import { createReactDomHarness } from "../test/reactDomHarness";
import { ContinuousChapterLayout } from "./continuousChapterLayout";
import {
  ProjectionReloadCoordinator,
  type ProjectionReloadSnapshot,
  type ProjectionReloadTarget,
} from "./continuousProjectionReload";
import { ContinuousReaderView, nextHostViewportHeight, nextHostViewportWidth, type ContinuousReaderViewProps } from "./ContinuousReaderView";
import type { ReaderHandle } from "./ReaderView";
import { createUiLanguageStore } from "./localization/core";
import { UiLanguageProvider } from "./localization/UiLanguageProvider";

describe("ContinuousReaderView layout and projection integration", () => {
  it("projects single host scroll position across multiple linear chapters without chapter reload", () => {
    // 模拟 3 个线性章节，高度分别为 800, 1200, 600
    const extents = [
      { key: "0:c1.xhtml", height: 800, measured: true },
      { key: "1:c2.xhtml", height: 1200, measured: true },
      { key: "2:c3.xhtml", height: 600, measured: true },
    ];
    const layout = new ContinuousChapterLayout(extents);
    const V = 600;

    // 视口在章缝处：S = 700（跨越 c1 末尾 100px 与 c2 开头 500px）
    const proj = layout.project(700, V, 0);
    expect(proj).toHaveLength(2);

    const [p0, p1] = proj;
    // c1: top=0, height=800, S=700, V=600
    // I = clamp(700 - 0, 0, max(0, 800 - 600 = 200)) = 200
    expect(p0.box.key).toBe("0:c1.xhtml");
    expect(p0.frameOffset).toBe(200);
    expect(p0.innerScrollTop).toBe(200);
    // 屏幕上 c1 占用 [0, 100px)
    expect(p0.frameScreenTop).toBe(-500); // B + I - S = 0 + 200 - 700 = -500
    expect(p0.clipTop).toBe(500);
    expect(p0.clipBottom).toBe(600);
    expect(p0.frameScreenTop + p0.clipTop).toBe(0);
    expect(p0.frameScreenTop + p0.clipBottom).toBe(100);

    // c2: top=800, height=1200, S=700, V=600
    // I = clamp(700 - 800 = -100, 0, 600) = 0
    expect(p1.box.key).toBe("1:c2.xhtml");
    expect(p1.frameOffset).toBe(0);
    expect(p1.innerScrollTop).toBe(0);
    // 屏幕上 c2 占用 [100px, 600px)
    expect(p1.frameScreenTop).toBe(100); // 800 + 0 - 700 = 100
    expect(p1.clipTop).toBe(0);
    expect(p1.clipBottom).toBe(500);
    expect(p1.frameScreenTop + p1.clipTop).toBe(100);
    expect(p1.frameScreenTop + p1.clipBottom).toBe(600);
  });

  it("handles short chapters (80-150px) without stretching them to clientHeight", () => {
    // 视口 600px 内同时容纳 3 个短章
    const shortExtents = [
      { key: "0:short1.xhtml", height: 100, measured: true },
      { key: "1:short2.xhtml", height: 120, measured: true },
      { key: "2:short3.xhtml", height: 80, measured: true },
      { key: "3:c4.xhtml", height: 1000, measured: true },
    ];
    const layout = new ContinuousChapterLayout(shortExtents);
    const V = 600;

    // S = 0：短章 1、2、3 总高 300px，全部在第一屏内
    const proj = layout.project(0, V, 0);
    expect(proj.length).toBeGreaterThanOrEqual(3);
    expect(proj[0].box.key).toBe("0:short1.xhtml");
    expect(proj[0].box.height).toBe(100);
    expect(proj[1].box.key).toBe("1:short2.xhtml");
    expect(proj[1].box.height).toBe(120);
    expect(proj[2].box.key).toBe("2:short3.xhtml");
    expect(proj[2].box.height).toBe(80);

    // 第 4 章也在此屏露出一部分 (从 300px 到 600px)
    expect(proj[3].box.key).toBe("3:c4.xhtml");
    expect(proj[3].frameScreenTop).toBe(300);
  });

  it("high performance mode only expands cache window (0.5V -> 1.5V) without altering navigation coordinates", () => {
    const extents = Array.from({ length: 10 }, (_, i) => ({
      key: `${i}:c${i}.xhtml`,
      height: 600,
      measured: true,
    }));
    const layout = new ContinuousChapterLayout(extents);
    const V = 600;
    const S = 1800; // 停在第 4 章 (c3: [1800, 2400))

    // 普通模式：overscan = 0.5V (300px)
    // 可见 [1800, 2400], 缓冲窗口 [1500, 2700]
    // 覆盖 c2 [1200, 1800), c3 [1800, 2400), c4 [2400, 3000)
    const normalProj = layout.project(S, V, 0.5 * V);
    const normalKeys = normalProj.map((p) => p.box.key);
    expect(normalKeys).toEqual(["2:c2.xhtml", "3:c3.xhtml", "4:c4.xhtml"]);

    // 高性能模式：overscan = 1.5V (900px)
    // 缓冲窗口 [900, 3300]
    // 覆盖 c1, c2, c3, c4, c5
    const highPerfProj = layout.project(S, V, 1.5 * V);
    const highPerfKeys = highPerfProj.map((p) => p.box.key);
    expect(highPerfKeys).toEqual([
      "1:c1.xhtml",
      "2:c2.xhtml",
      "3:c3.xhtml",
      "4:c4.xhtml",
      "5:c5.xhtml",
    ]);

    // 当前章的核心投影完全一致，不随模式切换改变
    const normalC3 = normalProj.find((p) => p.box.key === "3:c3.xhtml")!;
    const highPerfC3 = highPerfProj.find((p) => p.box.key === "3:c3.xhtml")!;
    expect(normalC3.frameOffset).toBe(highPerfC3.frameOffset);
    expect(normalC3.innerScrollTop).toBe(highPerfC3.innerScrollTop);
    expect(normalC3.frameScreenTop).toBe(highPerfC3.frameScreenTop);
  });

  it("exposes a committed box per key and nothing for unknown keys (geometry DOM mapping)", () => {
    const layout = new ContinuousChapterLayout([
      { key: "0:a.xhtml", height: 640, measured: true },
      { key: "1:b.xhtml", height: 1200, measured: true },
    ]);
    expect(layout.boxFor("1:b.xhtml")).toMatchObject({ index: 1, top: 640, height: 1200 });
    expect(layout.boxFor("2:gone.xhtml")).toBeNull();
  });

  it("restores a re-resolved content anchor at the same screen line after a width reflow", () => {
    // 宽度变化触发正文换行：同一 textOffset 从章内 900 变成 1180
    const before = new ContinuousChapterLayout([{ key: "0:a.xhtml", height: 2400, measured: true }]);
    const V = 800;
    const screenY = 160;
    const anchorBefore = { key: "0:a.xhtml", offset: 900, screenY };
    // 旧几何下的宿主位置
    expect(before.scrollTopFor(anchorBefore, V)).toBe(740);
    expect(before.boxes[0].top + 900 - 740).toBe(screenY);

    const after = new ContinuousChapterLayout([{ key: "0:a.xhtml", height: 3000, measured: true }]);
    const restored = after.scrollTopFor({ ...anchorBefore, offset: 1180 }, V);
    // 同一屏幕行：章首偏移 + 新章内坐标 - 新宿主位置 = 旧 screenY
    expect(restored).toBe(1020);
    expect(after.boxes[0].top + 1180 - restored!).toBe(screenY);
  });

  it("keeps the anchor's screen line when content above it grows near the book tail", () => {
    const before = new ContinuousChapterLayout([
      { key: "0:c1.xhtml", height: 1000, measured: true },
      { key: "1:c2.xhtml", height: 1000, measured: true },
    ]);
    const V = 600;
    // 旧范围上限 1400；当前 1300 已接近书尾
    expect(before.maxScrollTop(V)).toBe(1400);
    const anchor = { key: "1:c2.xhtml", offset: 600, screenY: 300 };

    const { layout: after, scrollTop: S } = before.withMeasurements(
      [{ key: "0:c1.xhtml", height: 1800, measured: true }],
      anchor,
      V,
      1300
    );
    // 目标位置超出旧上限、但落在新上限内：只能先提交新几何再写 scrollTop
    expect(S).toBe(2100);
    expect(after.maxScrollTop(V)).toBe(2200);
    expect(after.boxes[1].top + anchor.offset - S).toBe(300);
  });

  it("I1 latest projection pass cancels the old async sequence and keeps the newest snapshot", async () => {
    const coordinator = new ProjectionReloadCoordinator<string>();
    const calls: string[] = [];
    let resolveA0: (() => void) | null = null;
    const a0Pending = new Promise<void>((resolve) => { resolveA0 = resolve; });
    const makeTarget = (key: string): ProjectionReloadTarget & { resolveA0: () => void } => ({
      isAlive: () => true,
      setProjectionPreferences: (snapshot) => calls.push(`set:${key}:${snapshot.version}`),
      reloadProjection: (snapshot) => {
        calls.push(`reload:${key}:${snapshot.version}`);
        if (key === "0" && snapshot.version === "A") return a0Pending;
        return Promise.resolve();
      },
      waitProjectionReady: () => Promise.resolve(true),
      markProjectionError: () => calls.push(`error:${key}`),
      resolveA0: () => resolveA0?.(),
    });
    const target0 = makeTarget("0");
    const target1 = makeTarget("1");
    const snapshot = (version: string): ProjectionReloadSnapshot => ({
      version,
      preferences: { mode: "original", rules: [] },
      compiled: null,
    });

    coordinator.updateLatest(snapshot("A"));
    const firstPass = coordinator.run([["0", target0], ["1", target1]], snapshot("A"), {
      onOwnerStart: () => {},
      onOwnerRelease: () => {},
      onFinished: () => calls.push("finished:A"),
    });
    await Promise.resolve();
    expect(calls).toContain("reload:0:A");

    coordinator.updateLatest(snapshot("B"));
    const secondPass = coordinator.run([["0", target0], ["1", target1]], snapshot("B"), {
      onOwnerStart: () => {},
      onOwnerRelease: () => {},
      onFinished: () => calls.push("finished:B"),
    });
    target0.resolveA0();
    await Promise.all([firstPass, secondPass]);

    expect(calls).not.toContain("reload:1:A");
    expect(calls).not.toContain("finished:A");
    expect(calls).toContain("reload:0:B");
    expect(calls).toContain("reload:1:B");
    expect(calls).toContain("finished:B");
    expect(coordinator.current()?.version).toBe("B");
  });

  it("ER-0125: forwards a 1px host width change so the paginator re-measures", () => {
    // 停靠目录让正文从 865 收到 864：分页器按 865 测过，必须收到 864 才会 reflow。
    expect(nextHostViewportWidth(865, 864)).toBe(864);
    expect(nextHostViewportWidth(1601, 1600)).toBe(1600);
    expect(nextHostViewportWidth(864, 864)).toBe(864);
    expect(nextHostViewportWidth(864, 0)).toBe(864);
    // 高度仍保留 1px 容差（iframe 高由 V 推出）。
    expect(nextHostViewportHeight(600, 601)).toBe(600);
    expect(nextHostViewportHeight(600, 640)).toBe(640);
  });
});

const paginators: MockPaginator[] = [];
class MockPaginator {
  isDisplayReady = false;
  setNotes = vi.fn<(notes: ReaderNoteForPaginator[]) => void>();
  load = vi.fn(async (_path: string, _options: LoadOptions) => this.setNotes.mock.lastCall?.[0]);
  getFootnoteMarkerRect = vi.fn<() => FootnotePayload["rect"] | null>(() => null);
  dismissFootnote = vi.fn();
  pinFootnote = vi.fn();
  setFootnoteOverlayHover = vi.fn();
  clearTextSelection = vi.fn();
  navigateWithinCurrentChapter = vi.fn(() => true);
  dispose = vi.fn();
  setLayoutSettledHandler() {}
  setEndText = vi.fn();
  projectContinuousScroll() {}
  closeForNavigation() {}
  isMeasuredForViewport() { return true; }
  getContinuousContentHeight() { return 600; }
  getReadingAnchorAt() { return null; }
  getMediaAnchorAt() { return null; }
  getStateSnapshot() { return { status: "ready", empty: false }; }

  constructor(readonly options: ChapterPaginatorOptions) {
    paginators.push(this);
  }

  ready() {
    this.isDisplayReady = true;
    this.options.onDisplayReady!();
  }
}

vi.mock("../render/paginator", () => ({
  ChapterPaginator: function (options: ChapterPaginatorOptions) { return new MockPaginator(options); },
}));
vi.mock("../render/visual/readerVisualPaint", () => ({
  attachReaderPaint: vi.fn(() => ({
    update: vi.fn(),
    setSurfaceBackground: vi.fn(),
    setInteractiveDegraded: vi.fn(),
    dispose: vi.fn(),
  })),
}));

function readerProps(): ContinuousReaderViewProps {
  const book: Book = {
    version: 2,
    opfPath: "book.opf",
    metadata: { title: "Test book", identifier: "test", language: "en" },
    spine: [{ idref: "a", linear: true }, { idref: "aux", linear: false }, { idref: "b", linear: true }],
    manifest: new Map(["a", "aux", "b"].map((id) => [id, {
      id, href: `${id}.xhtml`, mediaType: "application/xhtml+xml", properties: [],
    }])),
    guide: [], toc: [], resources: new Map(), issues: [], fixedLayout: false, drmProtected: false,
  };
  return {
    book, server: new ResourceServer(book), spineIndex: 0,
    navigation: { id: 0, explicitEpoch: 0, spineIndex: 0, target: { kind: "chapter-start" }, settled: true },
    settings: { ...DEFAULT_SETTINGS, readingMode: "scroll" }, userFonts: [], notes: [],
    onPageState: vi.fn(), onDisplayReady: vi.fn(), onRequestChapter: vi.fn(), onIssues: vi.fn(),
    onInternalLink: vi.fn(), onBeforeInternalNavigate: vi.fn(), onInternalNavigationSettled: vi.fn(),
    onExternalLink: vi.fn(), onFootnote: vi.fn(), onFootnoteClose: vi.fn(), onVisibleChapterChange: vi.fn(),
    onSelectionContextMenu: vi.fn(), onImageActivation: vi.fn(), onPlainTap: vi.fn(), onPreciseNavigationStatus: vi.fn(),
  };
}

const textRange = { startTextOffset: 4, endTextOffset: 8, startTextSnippet: null, endTextSnippet: null };
const marker = { left: 10, right: 20, top: 20, bottom: 30 };
const footnote: FootnotePayload = { text: "Footnote", rect: marker, pinned: false };

describe("ContinuousReaderView chapter interactions", () => {
  let dom: ReturnType<typeof createReactDomHarness>;

  beforeEach(() => {
    vi.useFakeTimers();
    paginators.length = 0;
    vi.mocked(attachReaderPaint).mockClear();
    dom = createReactDomHarness({ animationFrames: true, resizeObserver: true });
  });

  afterEach(async () => {
    await dom.dispose();
    vi.useRealTimers();
  });

  it("updates mounted chapter frames when the UI language changes without reloading the book", async () => {
    const store = createUiLanguageStore({ read: () => "en", write: () => {}, systemLanguages: () => [] });
    await dom.render(createElement(UiLanguageProvider, { store, children: createElement(ContinuousReaderView, readerProps()) }));
    const frames = [...dom.container.querySelectorAll("iframe")];
    expect(frames).toHaveLength(2);
    for (const paginator of paginators) {
      expect(paginator.setEndText).toHaveBeenLastCalledWith({ title: "The End", hint: "Finished reading all chapters" });
    }
    await dom.run(() => { store.setPreference("zh-TW"); });
    expect([...dom.container.querySelectorAll("iframe")]).toEqual(frames);
    for (const paginator of paginators) {
      expect(paginator.setEndText).toHaveBeenLastCalledWith({ title: "全書完", hint: "已讀完全部章節" });
      expect(paginator.load).toHaveBeenCalledOnce();
    }
    await dom.render(null);
    expect(dom.container.querySelector("iframe")).toBeNull();
    expect(paginators.every((paginator) => paginator.dispose.mock.calls.length === 1)).toBe(true);
  });

  it("loads and updates notes by spine index without wiping the neighboring chapter", async () => {
    const aNotes = [{ ...textRange, id: "a" }];
    const bNotes = [{ ...textRange, id: "b" }];
    const props = { ...readerProps(), notes: aNotes };
    await dom.render(createElement(ContinuousReaderView, {
      ...props, notesForChapter: (index) => index === 0 ? aNotes : bNotes,
    }));
    expect(paginators).toHaveLength(2);
    const [a, b] = paginators;
    expect(a.options.strictXml).toBe(true);
    expect(b.options.strictXml).toBe(true);
    expect(a.load.mock.calls[0][0]).toBe("a.xhtml");
    expect(b.load.mock.calls[0][0]).toBe("b.xhtml");
    await expect(a.load.mock.results[0].value).resolves.toEqual(aNotes);
    await expect(b.load.mock.results[0].value).resolves.toEqual(bNotes);

    const edited = [{ ...bNotes[0], style: "underline" }];
    // Only the resolver changed: the reading-line chapter's notes are unchanged.
    await dom.render(createElement(ContinuousReaderView, {
      ...props, notesForChapter: (index) => index === 0 ? aNotes : edited,
    }));
    expect(a.setNotes).toHaveBeenLastCalledWith(aNotes);
    expect(b.setNotes).toHaveBeenLastCalledWith(edited);

    await dom.render(createElement(ContinuousReaderView, { ...props, spineIndex: 2, notes: edited }));
    expect(a.setNotes).toHaveBeenLastCalledWith([]);
    expect(b.setNotes).toHaveBeenLastCalledWith(edited);
    expect(paginators).toHaveLength(2);
  });

  it("reads a lower-viewport footnote from its own iframe rather than the reading-line chapter", async () => {
    const props = readerProps();
    const ref = createRef<ReaderHandle>();
    await dom.render(createElement(ContinuousReaderView, { ...props, ref }));
    const [a, b] = paginators;
    const host = dom.container.querySelector<HTMLDivElement>(".reader-continuous")!;
    host.scrollTop = 0;
    for (const { options: { iframe } } of paginators) {
      expect(iframe.getAttribute("sandbox")).toBe("allow-same-origin");
      dom.define(iframe.parentElement!, "offsetParent", { value: host });
    }
    await dom.run(() => { a.ready(); b.ready(); });
    // At scrollTop=350 the 20% reading line is in a, but b begins 274px down the viewport.
    host.scrollTop = 350;
    await dom.dispatch(host, new dom.window.Event("scroll"));
    expect(props.onVisibleChapterChange).toHaveBeenLastCalledWith(0, null);
    dom.rect(host, { left: 40, top: 60, height: 600 });
    dom.rect(b.options.iframe, { left: 45, top: 334 });
    b.getFootnoteMarkerRect.mockReturnValue(marker);
    b.options.onFootnote!(footnote);
    const rect = { left: 15, right: 25, top: 294, bottom: 304 };
    expect(props.onFootnote).toHaveBeenCalledWith({ ...footnote, rect });
    a.options.onFootnoteClose!();
    expect(props.onFootnoteClose).not.toHaveBeenCalled();
    expect(ref.current!.getFootnoteMarkerRect()).toEqual(rect);
    expect(a.getFootnoteMarkerRect).not.toHaveBeenCalled();
    b.options.onFootnoteClose!();
    expect(props.onFootnoteClose).toHaveBeenCalledOnce();
    expect(ref.current!.getFootnoteMarkerRect()).toBeNull();
  });

  it("replaces a loading auxiliary TOC jump with the latest jump to the same chapter", async () => {
    const props = {
      ...readerProps(),
      spineIndex: 1,
      navigation: { id: 1, explicitEpoch: 1, spineIndex: 1, target: { kind: "fragment" as const, fragment: "first" }, settled: false },
    };
    await dom.render(createElement(ContinuousReaderView, props));
    const [first] = paginators;
    expect(first.options.iframe.getAttribute("sandbox")).toBe("allow-same-origin");
    expect(first.load).toHaveBeenCalledWith("aux.xhtml", expect.objectContaining({ anchor: "first" }));
    expect(first.isDisplayReady).toBe(false);

    await dom.render(createElement(ContinuousReaderView, {
      ...props,
      navigation: { id: 2, explicitEpoch: 2, spineIndex: 1, target: { kind: "fragment" as const, fragment: "latest" }, settled: false },
    }));
    const [, latest] = paginators;
    expect(first.dispose).toHaveBeenCalledOnce();
    expect(latest.load).toHaveBeenCalledWith("aux.xhtml", expect.objectContaining({ anchor: "latest" }));
    expect(vi.mocked(attachReaderPaint).mock.results[0].value.dispose).toHaveBeenCalledOnce();
    expect(attachReaderPaint).toHaveBeenLastCalledWith(latest.options.iframe, expect.anything(), DEFAULT_VISUAL_PREFERENCES, null, expect.anything());
    expect(props.onDisplayReady).not.toHaveBeenCalled();
    await dom.run(() => latest.ready());
    expect(props.onDisplayReady).toHaveBeenCalledOnce();
  });

  it("gives auxiliary chapters selection, footnote, and paint parity without reloading on notes updates", async () => {
    const notes = [{ ...textRange, id: "aux" }];
    const preciseTarget = { kind: "note" as const, requestId: 3, chapterPath: "aux.xhtml" };
    const props = {
      ...readerProps(),
      spineIndex: 1,
      navigation: {
        id: 3,
        explicitEpoch: 3,
        spineIndex: 1,
        target: { kind: "precise" as const, target: preciseTarget, referenceAnchor: null, alignment: "context" as const },
        settled: false,
      },
      notesForChapter: () => notes,
    };
    const ref = createRef<ReaderHandle>();
    await dom.render(createElement(ContinuousReaderView, { ...props, ref }));
    const [aux] = paginators;
    const { options } = aux;
    expect(options.strictXml).toBe(true);
    expect(aux.load).toHaveBeenCalledWith("aux.xhtml", expect.objectContaining({ preciseNavigation: preciseTarget }));
    await expect(aux.load.mock.results[0].value).resolves.toEqual(notes);
    dom.rect(options.iframe.parentElement!, { left: 40, top: 60 });
    dom.rect(options.iframe, { left: 42, top: 63 });

    const selection = { ...textRange, selectedText: "text", chapterPath: "aux.xhtml", rect: marker };
    options.onSelectionContextMenu!(selection);
    expect(props.onSelectionContextMenu).toHaveBeenCalledWith({ ...selection, rect: { left: 52, right: 62, top: 83, bottom: 93 } });
    options.onSelectionContextMenu!(null);
    expect(props.onSelectionContextMenu).toHaveBeenLastCalledWith(null);
    const image = { src: "cover.png", alt: "", naturalWidth: 200, naturalHeight: 100, chapterPath: "aux.xhtml" };
    options.onImageActivation!(image);
    expect(props.onImageActivation).toHaveBeenCalledWith(image);
    const status = { requestId: 3, status: "located" as const, exact: false };
    options.onPreciseNavigationStatus!(status);
    expect(props.onPreciseNavigationStatus).toHaveBeenCalledWith(status);
    const tap = { clientX: 20, clientY: 30, pointerType: "touch" as const };
    options.onPlainTap!(tap);
    expect(props.onPlainTap).toHaveBeenCalledOnce();

    aux.getFootnoteMarkerRect.mockReturnValue(marker);
    options.onFootnote!(footnote);
    const rect = { left: 12, right: 22, top: 23, bottom: 33 };
    expect(props.onFootnote).toHaveBeenCalledWith({ ...footnote, rect });
    expect(ref.current!.getFootnoteMarkerRect()).toEqual(rect);
    ref.current!.pinFootnote();
    ref.current!.setFootnoteOverlayHover(true);
    ref.current!.dismissFootnote();
    ref.current!.clearTextSelection();
    ref.current!.jumpToAnchor("backlink");
    expect(aux.pinFootnote).toHaveBeenCalledOnce();
    expect(aux.setFootnoteOverlayHover).toHaveBeenCalledWith(true);
    expect(aux.dismissFootnote).toHaveBeenCalledOnce();
    expect(ref.current!.getFootnoteMarkerRect()).toBeNull();
    expect(aux.clearTextSelection).toHaveBeenCalledOnce();
    expect(aux.navigateWithinCurrentChapter).toHaveBeenCalledWith({ fragment: "backlink" });

    const paint = vi.mocked(attachReaderPaint).mock.results[0].value;
    expect(attachReaderPaint).toHaveBeenCalledWith(options.iframe, expect.anything(), DEFAULT_VISUAL_PREFERENCES, null, expect.anything());
    const edited = [{ ...notes[0], style: "underline" }];
    await dom.render(createElement(ContinuousReaderView, {
      ...props, ref, notesForChapter: () => edited, compareOriginal: true, inputPaused: true,
    }));
    expect(aux.setNotes).toHaveBeenLastCalledWith(edited);
    expect(aux.load).toHaveBeenCalledOnce();
    expect(paint.update).toHaveBeenLastCalledWith(DEFAULT_VISUAL_PREFERENCES, true);
    expect(options.shouldIgnorePlainTap!()).toBe(true);
    options.onPlainTap!(tap);
    expect(props.onPlainTap).toHaveBeenCalledOnce();

    options.onFootnote!(footnote);
    await dom.render(createElement(ContinuousReaderView, { ...props, ref, spineIndex: 0 }));
    expect(aux.dispose).toHaveBeenCalledOnce();
    expect(paint.dispose).toHaveBeenCalled();
    expect(props.onFootnoteClose).toHaveBeenCalledOnce();
    expect(ref.current!.getFootnoteMarkerRect()).toBeNull();
  });
});
