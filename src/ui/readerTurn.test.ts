import type { ChapterPaginatorOptions } from "../render/paginator";
import { act, createElement, createRef, type ComponentProps } from "react";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { parseHTML } from "linkedom";
import { installPlainTap } from "../render/plainTap";
import { DEFAULT_SETTINGS, type ReaderSettings } from "../render/settings";
import type { Book } from "../core/types";
import { createReactDomHarness } from "../test/reactDomHarness";
import { DEFAULT_READER_TAP_PREFERENCES } from "./readerTapRegions";

const instances = vi.hoisted(() => [] as MockPaginator[]);
class MockPaginator {
  disposed = false;
  isDisplayReady = false;
  state: { status: string; empty?: boolean; pageCount?: number; currentPage?: number } = { status: "loading" };
  currentPage = 0;
  pageCount = 5;
  pageMotionAvailable = false;
  motionBeginDrag = vi.fn(() => null);
  prepareMotion = vi.fn();
  setMotionWindowForeground = vi.fn();
  endMotionContact() {}
  path = "";
  callbacks: ChapterPaginatorOptions;
  settings: ReaderSettings;
  constructor(options: ChapterPaginatorOptions) {
    this.settings = options.settings;
    this.callbacks = options;
    instances.push(this);
  }
  load = vi.fn(async (path: string, options: { settings?: ReaderSettings } = {}) => {
    this.path = path;
    if (options.settings) this.settings = options.settings;
    this.isDisplayReady = false;
    this.state = { status: "loading" };
    (this.callbacks.onState as Function)(this.state);
  });
  loadAndWaitForDisplay = vi.fn(async (path: string) => {
    await this.load(path);
    return true;
  });
  finish() {
    this.isDisplayReady = true;
    this.state = { status: "ready", empty: false, pageCount: this.pageCount, currentPage: this.currentPage };
    (this.callbacks.onState as Function)(this.state);
    (this.callbacks.onDisplayReady as Function)();
  }
  getStateSnapshot() { return this.state; }
  getCurrentPath() { return this.path; }
  setNotes() {}
  setEndText() {}
  pagedSlideFrame = vi.fn((direction: 1 | -1) => {
    const target = this.currentPage + direction;
    if (target < 0 || target >= this.pageCount) return null;
    return { from: this.currentPage * 100, to: target * 100, page: target };
  });
  planPagedTurn = vi.fn((direction: 1 | -1, hasAdjacentChapter: boolean) => {
    const target = this.currentPage + direction;
    if (target >= 0 && target < this.pageCount) {
      return { kind: "page", page: target, from: this.currentPage * 100, to: target * 100 };
    }
    return hasAdjacentChapter
      ? { kind: "chapter", direction, fromPage: this.currentPage }
      : { kind: "book-edge", page: this.currentPage };
  });
  previewPagedScroll = vi.fn();
  setPage = vi.fn((page: number) => {
    this.currentPage = page;
    this.state = { ...this.state, currentPage: page };
    (this.callbacks.onState as Function)(this.state);
  });
  navigateToSearchTarget() { return "unresolved" as const; }
  closeForNavigation() {}
  clearSearchHighlight() {}
  resetWheelAccumulator() {}
  dispose() { this.disposed = true; }
}

vi.mock("../render/paginator", () => ({
  ChapterPaginator: class { constructor(options: ChapterPaginatorOptions) { return new MockPaginator(options); } },
}));

import { ReaderView, type ReaderHandle } from "./ReaderView";

describe("Zen UI Packet C: 硬件加速平滑翻页与边缘翻页交互契约", () => {
  let dom: ReturnType<typeof createReactDomHarness>;
  let props: ComponentProps<typeof ReaderView>;
  let ref: React.RefObject<ReaderHandle>;

  beforeEach(() => {
    vi.useFakeTimers();
    instances.length = 0;
    // The paged dispatcher tracks its host size.
    dom = createReactDomHarness({ resizeObserver: true });
    // Tap geometry needs a host size and position.
    const divProto = Object.getPrototypeOf(dom.container) as object;
    dom.metrics(divProto, { clientWidth: 1000 });
    dom.rect(divProto, { width: 1000, height: 800 });
    ref = createRef<ReaderHandle>();
    const book = {
      version: 3,
      opfPath: "book.opf",
      fixedLayout: false,
      spine: [0, 1, 2].map((i) => ({ idref: String(i), linear: true })),
      manifest: new Map([0, 1, 2].map((i) => [String(i), { href: `${i}.xhtml` }])),
    } as Book;

    props = {
      book,
      server: {
        revokeAll: vi.fn(),
        textFor: vi.fn(() => "<html></html>"),
      } as unknown as ComponentProps<typeof ReaderView>["server"],
      settings: { ...DEFAULT_SETTINGS, turnAnimation: "fade" },
      userFonts: [],
      notes: [],
      spineIndex: 0,
      navigation: { id: 0, explicitEpoch: 0, spineIndex: 0, target: { kind: "chapter-start" }, settled: true },
      onPageState: vi.fn(),
      onDisplayReady: vi.fn(),
      onRequestChapter: vi.fn(),
      onIssues: vi.fn(),
      onInternalLink: vi.fn(),
      onBeforeInternalNavigate: vi.fn(),
      onInternalNavigationSettled: vi.fn(),
      onExternalLink: vi.fn(),
      onFootnote: vi.fn(),
      onFootnoteClose: vi.fn(),
      tapRegions: { device: "pc", preferences: DEFAULT_READER_TAP_PREFERENCES },
    };
  });

  afterEach(async () => {
    await dom.dispose();
    vi.useRealTimers();
  });

  const render = () => dom.render(createElement(ReaderView, { ...props, ref }));
  const reader = () => dom.container.querySelector(".reader")!;
  const mouse = (target: Element, type: "pointerdown" | "mousedown" | "pointerup" | "mouseup" | "click", x: number,
    fields: Partial<Pick<PointerEvent, "pointerType" | "pointerId">> & { sourceCapabilities?: { firesTouchEvents: boolean } } = {}) => {
    const event = new dom.window.Event(type, { bubbles: true, cancelable: true });
    Object.assign(event, { clientX: x, clientY: 400, button: 0, ...fields });
    return dom.dispatch(target, event);
  };
  const touch = (target: Element, type: "touchstart" | "touchmove" | "touchend", x: number) => {
    const event = new dom.window.Event(type, { bubbles: true, cancelable: true });
    const point = { clientX: x, clientY: 400, screenX: x, screenY: 400 };
    Object.assign(event, { touches: type === "touchend" ? [] : [point], changedTouches: [point] });
    return dom.dispatch(target, event);
  };
  // The edge bands only draw feedback; a tap on the reading surface outside the
  // chapter frame turns by the shared tap geometry (1000px wide host at x=0).
  const tapEdge = async (side: "left" | "right") => {
    const x = side === "left" ? 10 : 990;
    await mouse(reader(), "pointerdown", x, { pointerType: "mouse", pointerId: 1 });
    await mouse(reader(), "mousedown", x);
    await mouse(reader(), "click", x, { pointerType: "mouse", pointerId: 1 });
  };
  const finishActive = async () => {
    const active = instances[0];
    await act(async () => {
      active.finish();
      vi.advanceTimersByTime(300);
    });
    return active;
  };

  it("motion window 前台由阅读器持有，后台释放，返回前台恢复", async () => {
    Object.defineProperty(document, "visibilityState", { configurable: true, value: "visible" });
    await render();
    const active = await finishActive();
    expect(active.setMotionWindowForeground).toHaveBeenLastCalledWith(true);
    Object.defineProperty(document, "visibilityState", { configurable: true, value: "hidden" });
    await act(async () => document.dispatchEvent(new window.Event("visibilitychange")));
    expect(active.setMotionWindowForeground).toHaveBeenLastCalledWith(false);
    Object.defineProperty(document, "visibilityState", { configurable: true, value: "visible" });
    await act(async () => document.dispatchEvent(new window.Event("visibilitychange")));
    expect(active.setMotionWindowForeground).toHaveBeenLastCalledWith(true);
  });

  it("渲染左右 5% 边缘翻页指示箭头（只做反馈，不挡住正文点击）", async () => {
    await render();
    const prevZone = dom.container.querySelector(".edge-turn-zone.edge-turn-prev");
    const nextZone = dom.container.querySelector(".edge-turn-zone.edge-turn-next");

    expect(prevZone).not.toBeNull();
    expect(nextZone).not.toBeNull();
    expect(prevZone?.getAttribute("aria-hidden")).toBe("true");
    expect(nextZone?.getAttribute("aria-hidden")).toBe("true");

    expect(prevZone?.querySelector(".edge-turn-arrow")).not.toBeNull();
    expect(nextZone?.querySelector(".edge-turn-arrow")).not.toBeNull();
  });

  it("点击下一页感应区触发翻页与 180ms 动画，并在结束后恢复", async () => {
    await render();
    const active = await finishActive();

    await tapEdge("right");

    expect(active.setPage).toHaveBeenCalledWith(1, { userInitiated: true });
    const readerEl = dom.container.querySelector(".reader");
    expect(readerEl?.getAttribute("data-turn-anim")).toBe("next");

    // 180ms 动画结束后应清理 class
    await act(async () => {
      vi.advanceTimersByTime(180);
    });
    expect(readerEl?.getAttribute("data-turn-anim")).toBeNull();
  });

  it("点击上一页感应区触发翻页与 180ms 动画", async () => {
    await render();
    const active = await finishActive();
    active.currentPage = 2;

    await tapEdge("left");

    expect(active.setPage).toHaveBeenCalledWith(1, { userInitiated: true });
    const readerEl = dom.container.querySelector(".reader");
    expect(readerEl?.getAttribute("data-turn-anim")).toBe("prev");

    await act(async () => {
      vi.advanceTimersByTime(180);
    });
    expect(readerEl?.getAttribute("data-turn-anim")).toBeNull();
  });

  it("翻页动画为“无”时，翻页不添加动画类", async () => {
    props = {
      ...props,
      settings: { ...props.settings, turnAnimation: "none" },
    };
    await render();
    const active = await finishActive();

    await tapEdge("right");

    expect(active.setPage).toHaveBeenCalledWith(1, { userInitiated: true });
    const readerEl = dom.container.querySelector(".reader");
    expect(readerEl?.getAttribute("data-turn-anim")).toBeNull();
  });

  it.each(["mouse", "touch"])("输入暂停时宿主空白点击不翻页、不亮箭头；解除后照常翻页 (%s)", async (input) => {
    props = { ...props, inputPaused: true };
    await render();
    const active = await finishActive();
    const tap = async () => {
      if (input === "mouse") return tapEdge("right");
      await touch(reader(), "touchstart", 990);
      await touch(reader(), "touchend", 990);
    };

    expect(reader().getAttribute("data-overlay-input")).toBe("true");
    await tap();
    expect(active.setPage).not.toHaveBeenCalled();
    expect(dom.container.querySelector(".edge-turn-zone.is-holding")).toBeNull();

    props = { ...props, inputPaused: false };
    await render();
    await tap();
    expect(active.setPage).toHaveBeenCalledWith(1, { userInitiated: true });
  });

  it.each([
    { source: "touch pointerType", fields: { pointerType: "touch", pointerId: 7 }, pageCount: 1 },
    { source: "firesTouchEvents", fields: { sourceCapabilities: { firesTouchEvents: true } }, pageCount: 5 },
    { source: "unmarked orphan", fields: {}, pageCount: 5 },
  ])("ER-0276: ignores a $source click retargeted to the host after an iframe touch turns a chapter", async ({ fields, pageCount }) => {
    props = { ...props, settings: { ...props.settings, turnAnimation: "none", preloadNextChapter: false } };
    await render();
    const active = instances[0];
    active.pageCount = pageCount;
    active.currentPage = pageCount - 1;
    await finishActive();

    // linkedom doesn't create iframe documents or hit-test. Drive the real
    // detector in an isolated chapter document, then deliver WebView's click
    // to the host while the requested chapter is still loading.
    const { document: chapter } = parseHTML("<html><body><p>Chapter text</p></body></html>");
    dom.rect(active.callbacks.iframe, { width: 1000, height: 800 });
    const removeTap = installPlainTap(chapter, {
      shouldIgnore: active.callbacks.shouldIgnorePlainTap,
      onTap: active.callbacks.onPlainTap!,
    });
    try {
      await touch(chapter.body, "touchstart", 990);
      expect(props.onRequestChapter).not.toHaveBeenCalled();
      await touch(chapter.body, "touchend", 990);
      expect(props.onRequestChapter).toHaveBeenCalledExactlyOnceWith(1);

      props = { ...props, spineIndex: 1 };
      await render();
      const next = instances.find((p) => p.path === "1.xhtml")!;
      expect(next.isDisplayReady).toBe(false);
      next.currentPage = 0;
      next.pageCount = pageCount;
      next.setPage.mockClear();
      await dom.run(() => { vi.advanceTimersByTime(7); });
      await mouse(reader(), "click", 990, fields);
      await dom.run(() => next.finish());

      expect(next.currentPage).toBe(0);
      expect(next.setPage).not.toHaveBeenCalled();
      expect(props.onRequestChapter).toHaveBeenCalledExactlyOnceWith(1);
    } finally {
      removeTap();
    }
  });

  it("ER-0276: turns once on touchend on a fixed-layout margin, with edge feedback", async () => {
    props = { ...props, book: { ...props.book, fixedLayout: true, viewport: "width=600,height=800" } };
    await render();
    const active = await finishActive();
    await touch(reader(), "touchstart", 990);
    expect(active.setPage).not.toHaveBeenCalled();
    await touch(reader(), "touchend", 990);
    expect(active.setPage).toHaveBeenCalledExactlyOnceWith(1, { userInitiated: true });
    expect(reader().querySelector(".edge-turn-next.is-holding")).not.toBeNull();
    await mouse(reader(), "click", 990, { pointerType: "touch" });
    expect(active.setPage).toHaveBeenCalledTimes(1);
  });

  it("ER-0276: prepares on a mouse press on the margin and turns once on its matching click", async () => {
    await render();
    const active = await finishActive();
    active.prepareMotion.mockClear();
    await mouse(reader(), "pointerdown", 990, { pointerType: "mouse", pointerId: 1 });
    await mouse(reader(), "mousedown", 990);
    expect(active.prepareMotion).toHaveBeenCalledTimes(1);
    expect(active.setPage).not.toHaveBeenCalled();
    await mouse(reader(), "click", 990, { pointerType: "mouse", pointerId: 1 });
    await mouse(reader(), "click", 990, { pointerType: "mouse", pointerId: 1 });
    expect(active.setPage).toHaveBeenCalledExactlyOnceWith(1, { userInitiated: true });
    expect(reader().querySelector(".edge-turn-next.is-holding")).not.toBeNull();
  });

  it("ER-0276: ignores an unmarked click after the margin press was released outside .reader", async () => {
    await render();
    const active = await finishActive();
    const pointer = { pointerType: "mouse", pointerId: 1 };
    await mouse(reader(), "pointerdown", 990, pointer);
    await mouse(reader(), "mousedown", 990);
    await mouse(dom.container, "pointerup", 991, pointer);
    await mouse(dom.container, "mouseup", 991);
    await mouse(reader(), "click", 990);
    expect(active.setPage).not.toHaveBeenCalled();
    expect(reader().querySelector(".edge-turn-next.is-holding")).toBeNull();

    await tapEdge("right");
    expect(active.setPage).toHaveBeenCalledExactlyOnceWith(1, { userInitiated: true });
  });

  it.each([900, 981])("ER-0276: a host swipe from x=%i does not also tap at release or on click", async (startX) => {
    dom.animationFrames();
    await render();
    const active = await finishActive();
    active.currentPage = 2;

    await touch(reader(), "touchstart", startX);
    // Even 9px of horizontal movement (inside the tap tolerance) belongs to swipe.
    await touch(reader(), "touchmove", 990);
    await touch(reader(), "touchend", 990);
    await mouse(reader(), "click", 990, { sourceCapabilities: { firesTouchEvents: true } });

    if (startX === 900) expect(active.setPage).toHaveBeenCalledExactlyOnceWith(1, { userInitiated: true });
    else expect(active.setPage).not.toHaveBeenCalled();
  });

  it("通过 ReaderHandle 接口 setPage(i) 调用正确派发动向动画", async () => {
    await render();
    const active = await finishActive();
    active.currentPage = 1;

    // 前进到第 3 页
    await act(async () => {
      ref.current?.setPage(3);
    });
    expect(active.setPage).toHaveBeenCalledWith(3);
    const readerEl = dom.container.querySelector(".reader");
    expect(readerEl?.getAttribute("data-turn-anim")).toBe("next");

    await act(async () => {
      vi.advanceTimersByTime(180);
    });
    expect(readerEl?.getAttribute("data-turn-anim")).toBeNull();

    // 后退到第 0 页
    await act(async () => {
      ref.current?.setPage(0);
    });
    expect(active.setPage).toHaveBeenCalledWith(0);
    expect(readerEl?.getAttribute("data-turn-anim")).toBe("prev");
  });

  it("滑动模式下同章翻页逐帧移动视口，动画结束后才提交页码", async () => {
    props = {
      ...props,
      settings: { ...props.settings, turnAnimation: "slide" },
    };
    await render();
    const active = await finishActive();

    await tapEdge("right");

    expect(active.planPagedTurn).toHaveBeenCalledWith(1, true);
    expect(active.setPage).not.toHaveBeenCalled();
    const readerEl = dom.container.querySelector(".reader");
    expect(readerEl?.getAttribute("data-turn-anim")).toBeNull();

    await act(async () => {
      vi.advanceTimersByTime(400);
    });
    expect(active.previewPagedScroll).toHaveBeenLastCalledWith(100);
    expect(active.setPage).toHaveBeenCalledTimes(1);
    expect(active.setPage).toHaveBeenCalledWith(1, { userInitiated: true });
  });

  it("运动会话在创建时不可用：同一次拖动进入同章备用跟手，不显示章边提示", async () => {
    dom.animationFrames();
    props = { ...props, settings: { ...props.settings, turnAnimation: "slide" } };
    await render();
    const active = await finishActive();
    active.pageMotionAvailable = true;
    const reader = dom.container.querySelector(".reader") as HTMLElement;
    const touch = async (type: string, x: number) => {
      const event = new (window as unknown as { Event: typeof Event }).Event(type, { bubbles: true, cancelable: true });
      Object.assign(event, { touches: [{ screenX: x, screenY: 100, clientX: x, clientY: 100 }] });
      await dom.dispatch(reader, event);
    };
    await touch("touchstart", 250);
    await touch("touchmove", 210);
    await act(async () => { vi.advanceTimersByTime(16); });
    expect(active.motionBeginDrag).toHaveBeenCalledWith(1);
    expect(active.pagedSlideFrame).toHaveBeenCalledWith(1);
    expect(active.previewPagedScroll).toHaveBeenLastCalledWith(40);
    expect(reader.dataset.swipeFollow).toBe("true");
    expect(reader.dataset.swipeDirection).toBeUndefined();
    expect(props.onRequestChapter).not.toHaveBeenCalled();
    expect(active.setPage).not.toHaveBeenCalled();
  });

  it("滑动模式下连续翻页先落位上一次动画再开始下一次", async () => {
    props = {
      ...props,
      settings: { ...props.settings, turnAnimation: "slide" },
    };
    await render();
    const active = await finishActive();

    await tapEdge("right");
    await tapEdge("right");
    expect(active.setPage).toHaveBeenCalledWith(1, { userInitiated: true });

    await act(async () => {
      vi.advanceTimersByTime(400);
    });
    expect(active.setPage).toHaveBeenLastCalledWith(2, { userInitiated: true });
    expect(active.setPage).toHaveBeenCalledTimes(2);
  });

  it("在最后一章最后一页继续向下翻页时不触发翻页动画", async () => {
    props = {
      ...props,
      spineIndex: 2,
    };
    await render();
    const active = await finishActive();
    active.currentPage = 4;
    active.pageCount = 5;

    await tapEdge("right");

    const readerEl = dom.container.querySelector(".reader");
    expect(readerEl?.getAttribute("data-turn-anim")).toBeNull();
    expect(props.onRequestChapter).not.toHaveBeenCalled();
  });

  it("冷跨章手势松手：滑动模式从跟手位移衔接滑出，覆盖/翻页/卷页模式保留原覆盖动效不退化（含 preloadNextChapter: false 与中途重渲染）", async () => {
    dom.animationFrames();
    const touch = async (target: HTMLElement, type: string, x: number, changed = false) => {
      const event = new (window as unknown as { Event: typeof Event }).Event(type, { bubbles: true, cancelable: true });
      const pt = [{ screenX: x, screenY: 100, clientX: x, clientY: 100 }];
      Object.assign(event, changed ? { touches: [], changedTouches: pt } : { touches: pt, changedTouches: pt });
      await dom.dispatch(target, event);
    };

    // 1. Slide mode keeps direct swipe-to-exit continuation.
    props = {
      ...props,
      spineIndex: 0,
      onRequestChapter: vi.fn(),
      settings: { ...props.settings, turnAnimation: "slide", preloadNextChapter: false },
    };
    await render();
    const slideActive = await finishActive();
    slideActive.currentPage = 4;
    slideActive.pageCount = 5;
    slideActive.pagedSlideFrame.mockReturnValue(null);
    slideActive.motionBeginDrag.mockReturnValue(null);
    const slideReader = dom.container.querySelector(".reader") as HTMLElement;

    await touch(slideReader, "touchstart", 260);
    await touch(slideReader, "touchmove", 180);
    await act(async () => { vi.advanceTimersByTime(16); });
    expect(slideReader.classList.contains("reader-swipe-dragging")).toBe(true);
    expect(slideReader.style.getPropertyValue("--reader-swipe-offset")).toBe("-32px");

    await touch(slideReader, "touchend", 180, true);
    expect(props.onRequestChapter).toHaveBeenCalledWith(1);
    expect(slideReader.dataset.turnExit).toBe("next");
    expect(slideReader.dataset.turnExitFromSwipe).toBe("true");
    expect(slideReader.style.getPropertyValue("--reader-turn-exit-from")).toBe("-32px");
    const exitTo = parseFloat(slideReader.style.getPropertyValue("--reader-turn-exit-to"));
    expect(exitTo).toBeLessThan(-32);
    expect(slideReader.classList.contains("reader-swipe-dragging")).toBe(false);
    expect(slideReader.style.getPropertyValue("--reader-swipe-offset")).toBe("");

    // 2. Cover/flip/curl cold swipes preserve overlay animation without degrading to slide/fade.
    for (const turnAnimation of ["cover", "flip", "curl"] as const) {
      await dom.dispose();
      instances.length = 0;
      dom = createReactDomHarness({ resizeObserver: true });
      const divProto = Object.getPrototypeOf(dom.container) as object;
      dom.metrics(divProto, { clientWidth: 1000 });
      dom.rect(divProto, { width: 1000, height: 800 });
      dom.animationFrames();
      const runs: Array<{ frames: Keyframe[]; finish: () => void }> = [];
      Object.defineProperties(dom.window.HTMLIFrameElement.prototype, {
        clientWidth: { configurable: true, value: 800 },
        animate: {
          configurable: true,
          value: (frames: Keyframe[]) => {
            let finish!: () => void;
            const finished = new Promise<void>((resolve) => { finish = resolve; });
            runs.push({ frames, finish });
            return { finished, cancel: vi.fn() };
          },
        },
      });
      props = {
        ...props,
        spineIndex: 0,
        navigation: { id: 0, explicitEpoch: 0, spineIndex: 0, target: { kind: "chapter-start" }, settled: true },
        onRequestChapter: vi.fn(),
        settings: { ...props.settings, turnAnimation, preloadNextChapter: false },
      };
      await render();
      const active = await finishActive();
      active.currentPage = 4;
      active.pageCount = 5;
      active.pagedSlideFrame.mockReturnValue(null);
      active.motionBeginDrag.mockReturnValue(null);
      const readerEl = dom.container.querySelector(".reader") as HTMLElement;

      await touch(readerEl, "touchstart", 260);
      await touch(readerEl, "touchmove", 180);
      await act(async () => { vi.advanceTimersByTime(16); });
      expect(readerEl.classList.contains("reader-swipe-dragging")).toBe(turnAnimation === "cover");

      await touch(readerEl, "touchend", 180, true);
      expect(props.onRequestChapter).toHaveBeenCalledWith(1);
      expect(readerEl.dataset.turnExit).toBeUndefined();
      expect(readerEl.dataset.turnExitFromSwipe).toBeUndefined();
      expect(readerEl.classList.contains("reader-swipe-dragging")).toBe(false);
      expect(readerEl.style.getPropertyValue("--reader-swipe-offset")).toBe("");

      // Incoming chapter mounts in a distinct standby iframe while outgoing stays visibly rendered.
      props = {
        ...props,
        spineIndex: 1,
        navigation: { id: 1, explicitEpoch: 0, spineIndex: 1, target: { kind: "boundary", edge: "start" }, settled: false },
      };
      await render();
      const incoming = instances.find((p) => p !== active && p.path === "1.xhtml")!;
      expect(incoming).toBeDefined();
      expect(incoming.callbacks.iframe).not.toBe(active.callbacks.iframe);
      expect(active.callbacks.iframe.getAttribute("data-frame-active")).toBe("true");
      expect(active.callbacks.iframe.style.visibility).not.toBe("hidden");

      // Incoming display-ready triggers faithful overlay ChapterSeam reveal.
      await act(async () => { incoming.finish(); });
      expect(readerEl.dataset.chapterSeam).toBe("next");
      expect(active.callbacks.iframe.style.visibility).toBe("visible");
      expect(active.callbacks.iframe.style.zIndex).toBe("2");
      expect(incoming.callbacks.iframe.style.zIndex).toBe("1");
      expect(runs).toHaveLength(1);
      const endTransform = String(runs[0].frames.at(-1)?.transform ?? "");
      if (turnAnimation === "cover") expect(endTransform).toContain("translate3d(");
      else expect(endTransform).toContain("rotateY(");

      // An unrelated React re-render mid-seam must NOT hide or zero-zIndex the retained outgoing frame.
      props = { ...props, notes: [] };
      await render();
      expect(active.callbacks.iframe.style.visibility).toBe("visible");
      expect(active.callbacks.iframe.style.zIndex).toBe("2");
      expect(incoming.callbacks.iframe.style.zIndex).toBe("1");

      // Completing the seam hides outgoing and cleans up the temporary outgoing paginator.
      await act(async () => {
        runs[0].finish();
        await Promise.resolve();
        await Promise.resolve();
      });
      expect(readerEl.dataset.chapterSeam).toBeUndefined();
      expect(active.callbacks.iframe.style.visibility).toBe("hidden");
      expect(active.callbacks.iframe.style.zIndex).toBe("0");
      expect(incoming.callbacks.iframe.style.zIndex).toBe("1");
      expect(active.disposed).toBe(true);
    }
  });

  it("P1-01: 章节加载期间收到的翻页意图会在 display-ready 后由 turnIntent.markReady 自动消费一次", async () => {
    props = {
      ...props,
      spineIndex: 0,
      settings: { ...props.settings, turnAnimation: "none", preloadNextChapter: false },
    };
    await render();
    const first = await finishActive();
    expect(first.currentPage).toBe(0);

    // 切到下一章：处于 loading 期间（尚未 display-ready），用户提前点一次下一页。
    props = { ...props, spineIndex: 1 };
    await render();
    await act(async () => {
      ref.current?.nextPage();
    });
    const nextPaginator = instances[instances.length - 1];
    expect(nextPaginator.setPage).not.toHaveBeenCalled();

    // display-ready 落地后，微任务自动消费队列里的 1 次翻页意图。
    await finishActive();
    await act(async () => { await Promise.resolve(); });
    expect(nextPaginator.setPage).toHaveBeenCalledTimes(1);
    expect(nextPaginator.setPage).toHaveBeenCalledWith(1, { userInitiated: true });
  });

  it("书边（末章末页）冷手势松手未触发跨章时，微任务兜底清掉拖拽态并回弹归零", async () => {
    dom.animationFrames();
    props = {
      ...props,
      spineIndex: 2,
      onRequestChapter: vi.fn(),
      settings: { ...props.settings, turnAnimation: "slide", preloadNextChapter: false },
    };
    await render();
    const active = await finishActive();
    active.currentPage = 4;
    active.pageCount = 5;
    active.pagedSlideFrame.mockReturnValue(null);
    active.motionBeginDrag.mockReturnValue(null);
    const reader = dom.container.querySelector(".reader") as HTMLElement;

    const touch = async (type: string, x: number, changed = false) => {
      const event = new (window as unknown as { Event: typeof Event }).Event(type, { bubbles: true, cancelable: true });
      const pt = [{ screenX: x, screenY: 100, clientX: x, clientY: 100 }];
      Object.assign(event, changed ? { touches: [], changedTouches: pt } : { touches: pt, changedTouches: pt });
      await dom.dispatch(reader, event);
    };

    await touch("touchstart", 260);
    await touch("touchmove", 180);
    await act(async () => { vi.advanceTimersByTime(16); });
    expect(reader.classList.contains("reader-swipe-dragging")).toBe(true);

    await touch("touchend", 180, true);
    await act(async () => { await Promise.resolve(); });
    expect(props.onRequestChapter).not.toHaveBeenCalled();
    expect(reader.dataset.turnExit).toBeUndefined();
    expect(reader.classList.contains("reader-swipe-dragging")).toBe(false);
    expect(reader.style.getPropertyValue("--reader-swipe-offset")).toBe("");
  });
});
