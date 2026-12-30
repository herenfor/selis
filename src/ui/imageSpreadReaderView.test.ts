import { createElement, createRef, forwardRef, useEffect, useImperativeHandle } from "react";
import { expect, it, vi } from "vitest";
import type { Book } from "../core/types";
import { DEFAULT_SETTINGS } from "../render/settings";
import type { ChapterState } from "../render/paginator";
import { createReactDomHarness } from "../test/reactDomHarness";
import { ImageSpreadReaderView } from "./ImageSpreadReaderView";
import type { BoundarySwipePreview, ReaderHandle, ReaderViewProps } from "./ReaderView";
import { createReaderTapGeometry, ReaderTapRoutingContext } from "./readerTapRouting";
import { DEFAULT_READER_TAP_PREFERENCES } from "./readerTapRegions";
import { EdgeTurnFeedback } from "./edgeTurnFeedback";
import { PAGED_WHEEL_TURN_MIN_INTERVAL_MS, WheelTurnRateLimiter } from "./turnIntent";
import { createInitialNavigationCommand } from "../features/reader-navigation/navigationCommand";

// The original chapter view owns leaf wheel input; the production spread
// must add only the missing outer/blank paths, preserving that ownership.
const Page = forwardRef<ReaderHandle, ReaderViewProps>(function Page(props, _ref) {
  useEffect(() => {
    props.onPageState({ status: "ready", pageCount: 1, currentPage: 0, empty: false } as ChapterState);
    props.onDisplayReady(null);
  }, []);
  return createElement("div", { className: "reader", onWheel: () => props.onRequestChapter(props.spineIndex + 1) },
    createElement("span", { className: "leaf-content" }, "original leaf"));
});

it("projects boundary drag feedback onto both leaves and one outer hint in either preload mode", async () => {
  const dom = createReactDomHarness();
  const previews = new Map<number, NonNullable<ReaderViewProps["onBoundarySwipePreview"]>>();
  const PreviewPage = forwardRef<ReaderHandle, ReaderViewProps>(function PreviewPage(props, _ref) {
    previews.set(props.spineIndex, props.onBoundarySwipePreview!);
    useEffect(() => {
      props.onPageState({ status: "ready", pageCount: 1, currentPage: 0, empty: false, effectiveColumns: 2 } as ChapterState);
      props.onDisplayReady(null);
    }, []);
    return createElement("div", { className: "reader" }, createElement("iframe"));
  });
  const props = {
    book: { spine: [0, 1, 2].map(id => ({ idref: String(id), linear: true })) } as Book,
    spineIndex: 1, spread: { left: 0, right: 1 },
    settings: { ...DEFAULT_SETTINGS, columnsPerView: 2 as const },
    userFonts: [], notes: [], navigation: createInitialNavigationCommand(1),
    onRequestChapter: vi.fn(), onPageState: vi.fn(), onDisplayReady: vi.fn(),
    onUnsupported: vi.fn(), Page: PreviewPage,
    server: {} as ReaderViewProps["server"],
    onIssues: vi.fn(), onInternalLink: vi.fn(), onBeforeInternalNavigate: vi.fn(),
    onInternalNavigationSettled: vi.fn(), onExternalLink: vi.fn(),
    onFootnote: vi.fn(), onFootnoteClose: vi.fn(),
  };
  const preview: BoundarySwipePreview = { offset: 48, opacity: 1, direction: "prev", ready: true, text: "previous chapter" };
  try {
    for (const preloadNextChapter of [false, true]) {
      await dom.render(createElement(ImageSpreadReaderView, { ...props, settings: { ...props.settings, preloadNextChapter } }));
      const surface = dom.container.querySelector<HTMLElement>(".reader-image-spread-pages")!;
      const hint = dom.container.querySelector<HTMLElement>(".reader-image-spread-hint")!;
      await dom.run(() => previews.get(1)!(preview));
      expect(surface.querySelectorAll(".reader-image-leaf")).toHaveLength(2);
      expect(surface.style.translate).toBe("48px 0");
      expect(dom.container.querySelectorAll(".reader-swipe-hint")).toHaveLength(1);
      expect(hint.closest(".reader-image-leaf")).toBeNull();
      expect(hint.dataset.direction).toBe("prev");
      expect(hint.style.opacity).toBe("1");
      // Reversing and cancelling do not create a second owner or turn a page.
      await dom.run(() => previews.get(0)!({ ...preview, offset: -48, direction: "next" }));
      expect(surface.style.translate).toBe("-48px 0");
      await dom.run(() => previews.get(0)!(null));
      expect(surface.style.translate).toBe("");
      expect(surface.classList.contains("is-dragging")).toBe(false);
      expect(hint.style.opacity).toBe("0");
      expect(props.onRequestChapter).not.toHaveBeenCalled();
    }
  } finally { await dom.dispose(); }
});

it("turns the blank leaf, gutter and edge once while preserving leaf, pause and book-boundary ownership", async () => {
  const dom = createReactDomHarness();
  let now = 0;
  const onRequestChapter = vi.fn();
  const props = {
    book: { spine: [0, 1, 2].map((id) => ({ idref: String(id), linear: true })) } as Book,
    spineIndex: 0, spread: { left: 0, right: null },
    settings: { ...DEFAULT_SETTINGS, columnsPerView: 2 as const },
    userFonts: [], notes: [], navigation: createInitialNavigationCommand(0),
    onRequestChapter, onPageState: vi.fn(), onDisplayReady: vi.fn(),
    wheelTurnLimiter: new WheelTurnRateLimiter(() => now),
    onUnsupported: vi.fn(), Page,
    server: {} as ReaderViewProps["server"],
    onIssues: vi.fn(), onInternalLink: vi.fn(), onBeforeInternalNavigate: vi.fn(),
    onInternalNavigationSettled: vi.fn(), onExternalLink: vi.fn(),
    onFootnote: vi.fn(), onFootnoteClose: vi.fn(),
  };
  const render = (inputPaused = false) => dom.render(createElement(ImageSpreadReaderView, { ...props, inputPaused }));
  const wheel = async (target: Element, deltaY: number) => {
    const event = new window.Event("wheel", { bubbles: true, cancelable: true });
    Object.defineProperties(event, { deltaY: { value: deltaY }, deltaMode: { value: 0 }, ctrlKey: { value: false } });
    await dom.dispatch(target, event);
  };
  try {
    await render();
    const blank = dom.container.querySelector(".is-empty")!;
    const spread = dom.container.querySelector(".reader-image-spread")!;
    await wheel(blank, 40);
    expect(onRequestChapter).not.toHaveBeenCalled();
    await wheel(blank, 40);
    expect(onRequestChapter).toHaveBeenCalledTimes(1);
    expect(onRequestChapter).toHaveBeenLastCalledWith(1, undefined);
    now += PAGED_WHEEL_TURN_MIN_INTERVAL_MS;
    await wheel(spread, 120);
    expect(onRequestChapter).toHaveBeenCalledTimes(2);
    now += PAGED_WHEEL_TURN_MIN_INTERVAL_MS;
    await wheel(dom.container.querySelector(".edge-turn-next")!, 120);
    expect(onRequestChapter).toHaveBeenCalledTimes(3);
    await wheel(dom.container.querySelector(".leaf-content")!, 120);
    expect(onRequestChapter).toHaveBeenCalledTimes(4); // leaf + parent must not both turn
    await wheel(blank, -120);
    expect(onRequestChapter).toHaveBeenCalledTimes(4); // first spread has no previous neighbor
    await render(true);
    await wheel(blank, 120);
    expect(onRequestChapter).toHaveBeenCalledTimes(4);
    props.book.pageProgression = "rtl";
    await render();
    // A13 crop display: the first chapter shows only its own (right) slot.
    expect((dom.container.querySelector("[data-image-chapter='0']") as HTMLElement).style.clipPath).toBe("inset(0 0 0 50%)");
    expect(dom.container.querySelector("[data-image-chapter='0']")?.getAttribute("data-image-side")).toBe("right");
    expect(dom.container.querySelector(".is-empty")?.getAttribute("data-image-side")).toBe("left");
    now += PAGED_WHEEL_TURN_MIN_INTERVAL_MS;
    await wheel(dom.container.querySelector(".is-empty")!, 120);
    expect(onRequestChapter).toHaveBeenCalledTimes(5);
    expect(onRequestChapter).toHaveBeenLastCalledWith(1, undefined);
  } finally {
    await dom.dispose();
  }
});

it("applies one cadence check across spread and delegated leaf wheels, with instant reversal", async () => {
  const dom = createReactDomHarness();
  let now = 0;
  const clock = vi.spyOn(performance, "now").mockImplementation(() => now);
  const onRequestChapter = vi.fn();
  const Leaf = forwardRef<ReaderHandle, ReaderViewProps>(function Leaf(props, _ref) {
    useEffect(() => {
      props.onPageState({ status: "ready", pageCount: 1, currentPage: 0, empty: false, effectiveColumns: 2 } as ChapterState);
      props.onDisplayReady(null);
    }, []);
    return createElement("div", { className: "reader", onWheel: () => props.imageSpreadWheel?.(1, "reader") });
  });
  const wheel = (target: Element, deltaY: number) => {
    const event = new window.Event("wheel", { bubbles: true, cancelable: true });
    Object.assign(event, { deltaY, deltaMode: 0 });
    return dom.dispatch(target, event);
  };
  try {
    await dom.render(createElement(ImageSpreadReaderView, {
      book: { spine: [0, 1, 2].map(i => ({ idref: String(i), linear: true })) } as Book,
      spineIndex: 1, spread: { left: 1, right: null },
      settings: { ...DEFAULT_SETTINGS, columnsPerView: 2 },
      userFonts: [], notes: [], navigation: createInitialNavigationCommand(1),
      onRequestChapter, onDisplayReady: vi.fn(), onPageState: vi.fn(), onUnsupported: vi.fn(), Page: Leaf,
      server: {} as ReaderViewProps["server"],
      onIssues: vi.fn(), onInternalLink: vi.fn(), onBeforeInternalNavigate: vi.fn(),
      onInternalNavigationSettled: vi.fn(), onExternalLink: vi.fn(), onFootnote: vi.fn(), onFootnoteClose: vi.fn(),
    }));
    const spread = dom.container.querySelector(".reader-image-spread")!;
    const leaf = spread.querySelector(".reader")!;
    await wheel(leaf, 120);
    await wheel(spread, 120);
    expect(onRequestChapter.mock.calls).toEqual([[2, undefined]]);
    await wheel(spread, -120);
    await wheel(spread, -120);
    expect(onRequestChapter.mock.calls).toEqual([[2, undefined], [0, { atEnd: true }]]);
    now = PAGED_WHEEL_TURN_MIN_INTERVAL_MS - 1;
    await wheel(spread, -120);
    expect(onRequestChapter).toHaveBeenCalledTimes(2);
    now++;
    await wheel(spread, -120);
    expect(onRequestChapter).toHaveBeenCalledTimes(3);
  } finally {
    clock.mockRestore();
    await dom.dispose();
  }
});

it.each([null, 2])("replays at most one wheel on real geometry readiness and rejects stale callbacks (right=%s)", async (right) => {
  const dom = createReactDomHarness();
  let now = 0;
  const callbacks = new Map<number, ReaderViewProps>();
  const Leaf = forwardRef<ReaderHandle, ReaderViewProps>(function Leaf(props, _ref) {
    callbacks.set(props.spineIndex, props);
    return createElement("div", { className: "reader" });
  });
  const onRequestChapter = vi.fn();
  const onDisplayReady = vi.fn();
  const props = {
    book: { spine: [0, 1, 2, 3, 4].map(i => ({ idref: String(i), linear: true })) } as Book,
    spineIndex: 1, spread: { left: 1, right },
    settings: { ...DEFAULT_SETTINGS, columnsPerView: 2 as const },
    userFonts: [], notes: [], navigation: createInitialNavigationCommand(1),
    onRequestChapter, onDisplayReady, onPageState: vi.fn(), onUnsupported: vi.fn(), Page: Leaf,
    wheelTurnLimiter: new WheelTurnRateLimiter(() => now),
    server: {} as ReaderViewProps["server"],
    onIssues: vi.fn(), onInternalLink: vi.fn(), onBeforeInternalNavigate: vi.fn(),
    onInternalNavigationSettled: vi.fn(), onExternalLink: vi.fn(), onFootnote: vi.fn(), onFootnoteClose: vi.fn(),
  };
  const render = (explicitEpoch: number) => dom.render(createElement(ImageSpreadReaderView, {
    ...props,
    navigation: { id: explicitEpoch, explicitEpoch, spineIndex: 1, target: { kind: "chapter-start" }, settled: false },
  }));
  const ready = (leaf: ReaderViewProps) => {
    leaf.onPageState({ status: "ready", pageCount: 1, currentPage: 0, empty: false, effectiveColumns: 2 } as ChapterState);
    leaf.onDisplayReady(null);
  };
  const finish = () => dom.run(() => { for (const leaf of [...callbacks.values()]) ready(leaf); });
  const load = () => dom.run(() => callbacks.get(1)!.onPageState({ status: "measuring" } as ChapterState));
  const wheel = (deltaY: number) => {
    const spread = dom.container.querySelector(".reader-image-spread")!;
    const event = new window.Event("wheel", { bubbles: true, cancelable: true });
    Object.assign(event, { deltaY, deltaMode: 0 });
    return dom.dispatch(spread, event);
  };
  try {
    await render(0);
    await finish();
    await load();
    for (let i = 0; i < 6; i++) await wheel(100);
    expect(onRequestChapter).not.toHaveBeenCalled();
    await finish();
    expect(onRequestChapter).toHaveBeenCalledExactlyOnceWith((right ?? 1) + 1, undefined);
    onRequestChapter.mockClear();
    now += PAGED_WHEEL_TURN_MIN_INTERVAL_MS;
    await load();
    await wheel(100);
    await wheel(-100);
    await finish();
    expect(onRequestChapter).not.toHaveBeenCalled();
    await load();
    await wheel(100);
    const stale = callbacks.get(1)!;
    await render(1);
    onDisplayReady.mockClear();
    await dom.run(() => ready(stale));
    expect(onDisplayReady).not.toHaveBeenCalled();
    await finish();
    expect(onRequestChapter).not.toHaveBeenCalled();
  } finally { await dom.dispose(); }
});

// T7: after a window resize each leaf reflows on its own; the pair is rebuilt
// only from both leaves' committed geometry, each leaf placed by its own step.
it("routes blank-leaf, gutter and outer taps through their own surfaces without consuming compatibility clicks", async () => {
  const dom = createReactDomHarness();
  const feedback = new EdgeTurnFeedback();
  const previewSwipe = vi.fn();
  const released = vi.fn();
  const InputPage = forwardRef<ReaderHandle, ReaderViewProps>(function InputPage(props, ref) {
    useImperativeHandle(ref, () => ({
      previewSwipe,
      nextPage: () => { released(1); props.onRequestChapter(props.spineIndex + 1); },
      prevPage: () => { released(-1); props.onRequestChapter(props.spineIndex - 1, { atEnd: true }); },
    }) as unknown as ReaderHandle, []);
    useEffect(() => {
      props.onPageState({ status: "ready", pageCount: 1, currentPage: 0, empty: false, effectiveColumns: 2 } as ChapterState);
      props.onDisplayReady(null);
    }, []);
    return createElement("div", { className: "reader" });
  });
  const props = {
    book: { spine: [0, 1, 2].map(id => ({ idref: String(id), linear: true })) } as Book,
    spineIndex: 1, spread: { left: 1, right: null },
    settings: { ...DEFAULT_SETTINGS, columnsPerView: 2 as const },
    userFonts: [], notes: [], navigation: createInitialNavigationCommand(1),
    onPlainTap: vi.fn(), onRequestChapter: vi.fn(), onPageState: vi.fn(), onDisplayReady: vi.fn(),
    onUnsupported: vi.fn(), Page: InputPage,
    server: {} as ReaderViewProps["server"],
    onIssues: vi.fn(), onInternalLink: vi.fn(), onBeforeInternalNavigate: vi.fn(),
    onInternalNavigationSettled: vi.fn(), onExternalLink: vi.fn(), onFootnote: vi.fn(), onFootnoteClose: vi.fn(),
  };
  const routing = {
    device: "touch" as const, preferences: DEFAULT_READER_TAP_PREFERENCES,
    geometry: createReaderTapGeometry(1000, undefined), hostLeft: () => 0, hostTop: () => 0, feedback,
  };
  const render = (inputPaused = false) => dom.render(createElement(ReaderTapRoutingContext.Provider,
    { value: routing }, createElement(ImageSpreadReaderView, { ...props, inputPaused })));
  const blank = () => dom.container.querySelector(".is-empty")!;
  const touch = async (type: string, x: number, target = blank()) => {
    const event = new window.Event(type, { bubbles: true, cancelable: true });
    const point = { clientX: x, clientY: 200, screenX: x, screenY: 200 };
    Object.assign(event, { touches: type === "touchend" || type === "touchcancel" ? [] : [point], changedTouches: [point] });
    await dom.dispatch(target, event);
  };
  const mouse = (target: Element, type: string, x: number, fields: Record<string, unknown> = {}) => {
    const event = new window.Event(type, { bubbles: true, cancelable: true });
    Object.assign(event, { clientX: x, clientY: 200, button: 0, ...fields });
    return dom.dispatch(target, event);
  };
  const compatClick = (x: number) => mouse(blank(), "click", x, { pointerType: "touch" });
  try {
    await render();
    const outer = dom.container.querySelector(".reader-image-spread")!;
    const gutter = outer.querySelector(".reader-image-spread-pages")!;
    await mouse(outer, "pointerdown", 980, { pointerType: "mouse", pointerId: 1 });
    await mouse(outer, "mousedown", 980);
    await mouse(outer, "click", 980, { pointerType: "mouse", pointerId: 1 });
    expect(props.onRequestChapter).toHaveBeenCalledExactlyOnceWith(2, undefined);

    props.onRequestChapter.mockClear();
    await touch("touchstart", 750);
    await touch("touchend", 750);
    await compatClick(750);
    expect(props.onPlainTap).toHaveBeenCalledTimes(1);

    await touch("touchstart", 980);
    await touch("touchend", 980);
    await compatClick(980);
    await mouse(outer, "click", 980, { pointerType: "touch" });
    await mouse(gutter, "click", 980, { sourceCapabilities: { firesTouchEvents: true } });
    await mouse(outer, "click", 980); // unmarked orphan
    expect(props.onRequestChapter).toHaveBeenCalledExactlyOnceWith(2, undefined);

    props.onRequestChapter.mockClear();
    await touch("touchstart", 980, gutter);
    await touch("touchend", 980, gutter);
    await mouse(gutter, "click", 980, { pointerType: "touch" });
    expect(props.onRequestChapter).toHaveBeenCalledExactlyOnceWith(2, undefined);

    props.onRequestChapter.mockClear();
    await touch("touchstart", 850);
    await touch("touchmove", 750);
    // 横向死区在 24px 内渐消归零，rawDx=-100 直接 1:1 映射为 previewDx=-100。
    expect(previewSwipe).toHaveBeenCalledWith(-100);
    await touch("touchend", 750);
    await compatClick(750);
    expect(props.onRequestChapter).toHaveBeenCalledExactlyOnceWith(2, undefined);
    expect(released).toHaveBeenCalledExactlyOnceWith(1);
    expect(props.onPlainTap).toHaveBeenCalledTimes(1);

    props.onRequestChapter.mockClear();
    released.mockClear();
    await touch("touchstart", 850);
    await touch("touchmove", 700);
    await touch("touchmove", 840); // catch and reverse: return to the same page
    await touch("touchend", 840);
    expect(previewSwipe).toHaveBeenLastCalledWith(null, expect.any(Number));
    expect(props.onRequestChapter).not.toHaveBeenCalled();
    expect(released).not.toHaveBeenCalled();

    await render(true);
    await touch("touchstart", 980);
    await touch("touchend", 980);
    await touch("touchstart", 850);
    await touch("touchmove", 750);
    await touch("touchend", 750);
    expect(props.onRequestChapter).not.toHaveBeenCalled();
    expect(props.onPlainTap).toHaveBeenCalledTimes(1);

    props.book = { ...props.book, pageProgression: "rtl" };
    await render();
    expect(blank().getAttribute("data-image-side")).toBe("left");
    await touch("touchstart", 150);
    await touch("touchmove", 250);
    await touch("touchend", 250);
    expect(props.onRequestChapter).toHaveBeenCalledExactlyOnceWith(2, undefined);
    expect(released).toHaveBeenCalledExactlyOnceWith(1);
  } finally {
    await dom.dispose();
    feedback.dispose();
  }
});

it("re-pairs both leaves after a relayout and places the second leaf by its own column step", async () => {
  const dom = createReactDomHarness();
  const layouts = new Map<number, { columnStep: number } | "pending" | null>([[0, { columnStep: 812 }], [1, { columnStep: 800 }]]);
  const settled = new Map<number, () => void>();
  let loading!: () => void;
  const LayoutPage = forwardRef<ReaderHandle, ReaderViewProps>(function LayoutPage(props, ref) {
    useImperativeHandle(ref, () => ({ spreadLeafLayout: () => layouts.get(props.spineIndex) ?? null }) as unknown as ReaderHandle, [props.spineIndex]);
    settled.set(props.spineIndex, () => props.onLayoutSettled?.());
    loading = () => props.onPageState({ status: "loading" });
    useEffect(() => {
      props.onPageState({ status: "ready", pageCount: 1, currentPage: 0, empty: false, effectiveColumns: 2 } as ChapterState);
      props.onDisplayReady(null);
    }, []);
    return createElement("div", { className: "reader" });
  });
  const onDisplayReady = vi.fn();
  const onUnsupported = vi.fn();
  const ref = createRef<ReaderHandle>();
  const props = {
    ref,
    book: {
      opfPath: "content.opf", spine: [0, 1, 2].map(id => ({ idref: String(id), linear: true })),
      manifest: new Map([["0", { href: "cover.xhtml" }], ["1", { href: "titlepage.xhtml" }]]),
    } as Book,
    spineIndex: 0, spread: { left: 0, right: 1 },
    settings: { ...DEFAULT_SETTINGS, columnsPerView: 2 as const },
    userFonts: [], notes: [], navigation: createInitialNavigationCommand(0),
    onRequestChapter: vi.fn(), onPageState: vi.fn(), onDisplayReady, onUnsupported, Page: LayoutPage,
    server: {} as ReaderViewProps["server"],
    onIssues: vi.fn(), onInternalLink: vi.fn(), onBeforeInternalNavigate: vi.fn(),
    onInternalNavigationSettled: vi.fn(), onExternalLink: vi.fn(),
    onFootnote: vi.fn(), onFootnoteClose: vi.fn(),
  };
  const spread = () => dom.container.querySelector(".reader-image-spread")!;
  const secondShift = () => (dom.container.querySelector("[data-image-chapter='1'] .reader-image-leaf-shift") as HTMLElement).style.transform;
  try {
    await dom.render(createElement(ImageSpreadReaderView, props));
    expect(spread().getAttribute("data-image-spread-ready")).toBe("true");
    expect(secondShift()).toBe("translateX(800px)"); // its own step, not the first leaf's 812
    const targets = ref.current!.getVisibleTargets!()!;
    expect(targets.map(t => [t.spineIndex, t.path, t.page, t.containsFragment!("")])).toEqual([
      [0, "cover.xhtml", 0, true], [1, "titlepage.xhtml", 0, true],
    ]);
    expect(onDisplayReady).toHaveBeenCalledTimes(1);

    // Window restored: the first leaf has relaid out, the second has not yet.
    layouts.set(0, { columnStep: 512 });
    layouts.set(1, "pending");
    await dom.run(() => settled.get(0)!());
    expect(spread().getAttribute("data-image-spread-ready")).toBe("false");
    expect(ref.current!.getVisibleTargets!()).toBeNull();

    layouts.set(1, { columnStep: 500 });
    await dom.run(() => settled.get(1)!());
    expect(spread().getAttribute("data-image-spread-ready")).toBe("true");
    expect(secondShift()).toBe("translateX(500px)");
    expect(ref.current!.getVisibleTargets!()).toHaveLength(2);
    expect(onDisplayReady).toHaveBeenCalledTimes(1); // a relayout is not a second display-ready
    expect(onUnsupported).not.toHaveBeenCalled();

    // Laid out but no longer a two-column spread (e.g. narrowed to one page).
    layouts.set(1, null);
    await dom.run(() => settled.get(1)!());
    expect(onUnsupported).toHaveBeenCalledTimes(1);
    await dom.run(loading);
    expect(ref.current!.getVisibleTargets!()).toBeNull();
  } finally {
    await dom.dispose();
  }
});

it("does not update presentation direction before starting an external seam", async () => {
  const dom = createReactDomHarness();
  const order: string[] = [];
  const ref = createRef<ReaderHandle>();
  const externalSeam = vi.fn(() => {
    order.push("externalSeam");
    return {
      seam: { done: false } as never,
      input: {
        preview: vi.fn(),
        turn: vi.fn(() => {
          order.push("seamTurn");
          return "moving" as const;
        }),
      },
      targetIndex: 2,
      fresh: true,
      cancel: vi.fn(),
    };
  });
  const direction = vi.fn(() => { order.push("direction"); });
  const onRequestChapter = vi.fn();
  try {
    await dom.render(createElement(ImageSpreadReaderView, {
      ref,
      book: { spine: [0, 1, 2].map((id) => ({ idref: String(id), linear: true })) } as Book,
      spineIndex: 0, spread: { left: 0, right: 1 },
      settings: { ...DEFAULT_SETTINGS, columnsPerView: 2 as const },
      userFonts: [], notes: [], navigation: createInitialNavigationCommand(0),
      onRequestChapter, onPageState: vi.fn(), onDisplayReady: vi.fn(),
      onUnsupported: vi.fn(), Page,
      externalSeam,
      presentationInput: { direction, defer: vi.fn() },
      server: {} as ReaderViewProps["server"],
      onIssues: vi.fn(), onInternalLink: vi.fn(), onBeforeInternalNavigate: vi.fn(),
      onInternalNavigationSettled: vi.fn(), onExternalLink: vi.fn(),
      onFootnote: vi.fn(), onFootnoteClose: vi.fn(),
    }));
    await dom.run(() => ref.current!.nextPage());
    // When externalSeam starts a live seam, externalSeam itself owns direction tracking
    // after activating layerSeam so warmDirection never replans the track mid-turn.
    expect(order).toEqual(["externalSeam", "seamTurn"]);
    expect(direction).not.toHaveBeenCalled();
    expect(onRequestChapter).not.toHaveBeenCalled();
  } finally {
    await dom.dispose();
  }
});
