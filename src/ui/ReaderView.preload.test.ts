import type { ChapterPaginatorOptions, LoadOptions, WithinChapterNavigationOptions } from "../render/paginator";
import { act, createElement, createRef, StrictMode, type ComponentProps } from "react";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { DEFAULT_SETTINGS, type ReaderSettings } from "../render/settings";
import type { Book } from "../core/types";
import { createReactDomHarness } from "../test/reactDomHarness";
import { createUiLanguageStore } from "./localization/core";
import { UiLanguageProvider } from "./localization/UiLanguageProvider";
import {
  BOUNDARY_END_TARGET,
  BOUNDARY_START_TARGET,
  CHAPTER_START_TARGET,
  createInitialNavigationCommand,
  createStandbyNavigationCommand,
  type ChapterNavigationCommand,
  type ExplicitChapterEntryTarget,
} from "../features/reader-navigation/navigationCommand";

const navBoundary = (id: number, spineIndex: number, atEnd = false, explicitEpoch = 0): ChapterNavigationCommand => ({
  id,
  explicitEpoch,
  spineIndex,
  target: atEnd ? BOUNDARY_END_TARGET : BOUNDARY_START_TARGET,
  settled: false,
});

const navExplicit = (
  id: number,
  spineIndex: number,
  target: ExplicitChapterEntryTarget = CHAPTER_START_TARGET,
  explicitEpoch = id,
): ChapterNavigationCommand => ({
  id,
  explicitEpoch,
  spineIndex,
  target,
  settled: false,
});

const instances = vi.hoisted(() => [] as MockPaginator[]);
class MockPaginator {
  disposed = false;
  isDisplayReady = false;
  state: { status: string; empty?: boolean; pageCount?: number; currentPage?: number } = { status: "loading" };
  currentPage = 0;
  pageCount = 2;
  path = "";
  complete: (() => void) | undefined;
  readyWaiters: Array<(ready: boolean) => void> = [];
  callbacks: ChapterPaginatorOptions;
  settings: ReaderSettings;
  loadOptions: LoadOptions = {};
  restoreHandler: ((result: { located: boolean; ticket: { session: number; request: number; chapterPath: string } | null; loadSeq: number }) => void) | null = null;
  userCommitHandler: (() => void) | null = null;
  constructor(options: ChapterPaginatorOptions) {
    this.settings = options.settings;
    this.callbacks = options;
    instances.push(this);
  }
  load = vi.fn(async (path: string, options: LoadOptions = {}) => {
    this.path = path;
    this.loadOptions = options;
    if (options.settings) this.settings = options.settings;
    this.isDisplayReady = false;
    this.state = { status: "loading" };
    (this.callbacks.onState as Function)(this.state);
  });
  setRestoreResultHandler(handler: typeof this.restoreHandler) {
    this.restoreHandler = handler;
  }
  setUserCommitHandler(handler: typeof this.userCommitHandler) {
    this.userCommitHandler = handler;
  }
  loadAndWaitForDisplay = vi.fn(async (path: string, options: LoadOptions = {}) => {
    await this.load(path, options);
    return new Promise<boolean>((resolve) => { this.complete = () => resolve(true); });
  });
  reloadWithSettings = vi.fn(async (settings: ReaderSettings) => {
    this.settings = settings;
    await this.load(this.path);
  });
  reloadWithSettingsAndWaitForDisplay = vi.fn(async (settings: ReaderSettings) => {
    await this.reloadWithSettings(settings);
    return this.waitForDisplayReady();
  });
  updateTheme(theme: ReaderSettings["theme"]) {
    this.settings = { ...this.settings, theme };
    return true;
  }
  setLivePreview = vi.fn();
  finish() {
    this.isDisplayReady = true;
    this.state = { status: "ready", empty: false, pageCount: this.pageCount, currentPage: this.currentPage };
    (this.callbacks.onState as Function)(this.state);
    (this.callbacks.onDisplayReady as Function)();
    this.complete?.();
    this.flushReadyWaiters(true);
  }
  finishEmpty() {
    this.isDisplayReady = true;
    this.state = { status: "ready", empty: true, pageCount: 1, currentPage: 0 };
    (this.callbacks.onState as Function)(this.state);
    (this.callbacks.onDisplayReady as Function)();
    this.complete?.();
    this.flushReadyWaiters(true);
  }
  waitForDisplayReady() {
    if (this.isDisplayReady) return Promise.resolve(true);
    return new Promise<boolean>((resolve) => { this.readyWaiters.push(resolve); });
  }
  flushReadyWaiters(ready: boolean) {
    const waiters = this.readyWaiters;
    this.readyWaiters = [];
    for (const resolve of waiters) resolve(ready);
  }
  pagedSlideFrame() { return null; }
  previewPagedScroll() {}
  planPagedTurn(direction: 1 | -1, hasAdjacentChapter: boolean) {
    const target = this.currentPage + direction;
    if (target >= 0 && target < this.pageCount) return { kind: "page", page: target, from: 0, to: 0 };
    return hasAdjacentChapter
      ? { kind: "chapter", direction, fromPage: this.currentPage }
      : { kind: "book-edge", page: this.currentPage };
  }
  getStateSnapshot() { return this.state; }
  getCurrentPath() { return this.path; }
  setNotes() {}
  setEndText = vi.fn();
  setPage(page: number) { this.currentPage = page; }
  navigateWithinCurrentChapter = vi.fn((options: WithinChapterNavigationOptions) => {
    const page = options.toStart ? 0 : options.fallbackPage;
    if (page == null) return false;
    this.currentPage = page;
    this.state = { ...this.state, currentPage: page };
    return true;
  });
  jumpToAnchor = vi.fn();
  navigateToSearchTarget() { return "unresolved" as const; }
  closeForNavigation() {}
  clearSearchHighlight() {}
  resetWheelAccumulator() {}
  setBackgroundHandoff = vi.fn();
  setBackgroundIdleGate = vi.fn();
  reflow = vi.fn();
  dispose() { this.disposed = true; this.complete?.(); this.flushReadyWaiters(false); }
}
vi.mock("../render/paginator", () => ({
  ChapterPaginator: class { constructor(options: ChapterPaginatorOptions) { return new MockPaginator(options); } },
}));
import { ReaderView, type ReaderHandle } from "./ReaderView";
import { LAYER_COMMIT_BUDGET_MS } from "./chapterSeam";
import { readerHandoffTrace } from "./handoffTrace";
import { PAGED_WHEEL_TURN_MIN_INTERVAL_MS } from "./turnIntent";
import { InteractionIdleGate } from "../features/reader-runtime/interactionIdleGate";
import { PANEL_WARM_IDLE_DELAY_MS, usePanelPaintWarmup, type PanelWarmBatch } from "./panelPaintWarmup";

function dispatchWheel(target: Element, deltaY: number, deltaMode = 0): Event {
  const event = new window.Event("wheel", { bubbles: true, cancelable: true });
  Object.assign(event, { deltaY, deltaMode });
  target.dispatchEvent(event);
  return event;
}

/** Let real async work (module loading, React scheduling) run despite fake timers. */
function yieldToEventLoop(): Promise<void> {
  return new Promise((resolve) => {
    const channel = new MessageChannel();
    channel.port1.onmessage = () => {
      channel.port1.close();
      channel.port2.close();
      resolve();
    };
    channel.port2.postMessage(null);
  });
}

function classifiedNext(container: HTMLElement, index: number): boolean {
  const reader = container.querySelector(".reader") as (HTMLElement & Record<string, unknown>) | null;
  if (!reader) return false;
  const key = Object.keys(reader).find((name) => name.startsWith("__reactFiber$"));
  let fiber = key ? (reader[key] as { memoizedState?: unknown; return?: unknown } | undefined) : undefined;
  while (fiber) {
    let hook = fiber.memoizedState as { memoizedState?: unknown; next?: unknown } | undefined;
    while (hook) {
      const state = hook.memoizedState;
      const candidate = Array.isArray(state) ? state[0] : state;
      if (candidate && typeof candidate === "object" && "peek" in candidate &&
        typeof (candidate as { peek: unknown }).peek === "function") {
        return (candidate as { peek(i: number): unknown }).peek(index) === null;
      }
      hook = hook.next as typeof hook;
    }
    fiber = fiber.return as typeof fiber;
  }
  return false;
}

describe("ReaderView preload settings lifecycle", () => {
  let dom: ReturnType<typeof createReactDomHarness>;
  let props: ComponentProps<typeof ReaderView>;
  beforeEach(() => {
    vi.useFakeTimers();
    instances.length = 0;
    dom = createReactDomHarness({ resizeObserver: true });
    const book = {
      version: 3, opfPath: "book.opf", fixedLayout: false,
      spine: [0, 1, 2, 3].map((i) => ({ idref: String(i), linear: true })),
      manifest: new Map([0, 1, 2, 3].map((i) => [String(i), { href: `${i}.xhtml` }])),
    } as Book;
    props = {
      book, server: {
        revokeAll: vi.fn(),
        textFor: vi.fn(() => "<html></html>"),
        readTextFor: vi.fn(async () => `<html><body><p>${"字".repeat(700)}</p></body></html>`),
      } as unknown as ComponentProps<typeof ReaderView>["server"],
      settings: { ...DEFAULT_SETTINGS, preloadNextChapter: true }, userFonts: [], notes: [],
      spineIndex: 0, navigation: createInitialNavigationCommand(0),
      onPageState: vi.fn(), onDisplayReady: vi.fn(), onRequestChapter: vi.fn(), onIssues: vi.fn(),
      onInternalLink: vi.fn(), onBeforeInternalNavigate: vi.fn(), onInternalNavigationSettled: vi.fn(),
      onExternalLink: vi.fn(), onFootnote: vi.fn(), onFootnoteClose: vi.fn(),
    };
  });
  afterEach(async () => { readerHandoffTrace.stop(); await dom.dispose(); vi.useRealTimers(); });
  const render = () => dom.render(createElement(ReaderView, props));
  const finish = async (p: MockPaginator) => {
    // Display-ready resolves the reload transaction before a later idle timer runs.
    await act(async () => { p.finish(); });
    await act(async () => {
      vi.advanceTimersByTime(500);
    });
  };

  it("refreshes the mounted paginator's book-end text without reloading on language change", async () => {
    const store = createUiLanguageStore({ read: () => "en", write: () => {}, systemLanguages: () => [] });
    await dom.render(createElement(UiLanguageProvider, { store, children: createElement(ReaderView, props) }));
    const active = instances[0];
    expect(active.setEndText).toHaveBeenLastCalledWith({ title: "The End", hint: "Finished reading all chapters" });
    await dom.run(() => { store.setPreference("zh-CN"); });
    expect(active.setEndText).toHaveBeenLastCalledWith({ title: "全书完", hint: "已读完全部章节" });
    expect(active.load).toHaveBeenCalledOnce();
  });

  it("exposes only a static joined companion and refreshes the TOC when it finishes preloading", async () => {
    const ref = createRef<ReaderHandle>();
    const onVisibleTargetsChange = vi.fn();
    const settings = { ...props.settings, columnsPerView: 2, turnAnimation: "slide", seamlessChapterTurn: true } as const;
    await dom.render(createElement(ReaderView, { ...props, ref, settings, onVisibleTargetsChange }));
    const targets = () => ref.current!.getVisibleTargets!();
    expect(targets()).toBeNull();
    const prepare = (p: MockPaginator, leadingBlankColumns: number) => {
      dom.metrics(p.callbacks.iframe, { clientWidth: 800, clientHeight: 600 });
      Object.assign(p, {
        pageMotionIdle: true, chapterFillRequested: true, spreadLaneSplitX: () => 400,
        contentLeafLayout: { leadingBlankColumns, contentLeafCount: 3, joinable: true },
        fragmentOnCurrentPage: (path: string, f: string) => p.path === path && p.currentPage === (f ? 1 : 0),
        clearTextSelection: vi.fn(),
      });
    };
    const active = instances.find(p => !p.disposed && p.path === "0.xhtml")!;
    prepare(active, 0);
    active.currentPage = 1;
    await finish(active);
    expect(targets()).toHaveLength(1);
    const next = instances.find(p => !p.disposed && p.path === "1.xhtml")!;
    prepare(next, 1);
    vi.mocked(props.onPageState).mockClear();
    await act(async () => { next.finish(); });
    expect(onVisibleTargetsChange).toHaveBeenCalledOnce();
    expect(props.onPageState).not.toHaveBeenCalled();
    expect(targets()!.map(t => [t.path, t.page, t.containsFragment!("")])).toEqual([
      ["0.xhtml", 1, false], ["1.xhtml", 0, true],
    ]);
    Object.assign(active, { pageMotionIdle: false });
    expect(targets()).toHaveLength(1);
  });

  describe("near-edge double-page fill", () => {
    beforeEach(() => {
      dom.metrics(dom.window.HTMLIFrameElement.prototype, { clientWidth: 1066, clientHeight: 675 });
      props.settings = { ...props.settings, readingMode: "paginated", columnsPerView: 2, spreadGapMode: "auto",
        seamlessChapterTurn: true, turnAnimation: "slide" };
    });

    const live = (index: number) => instances.find(p => !p.disposed && p.path === `${index}.xhtml`)!;
    const layout = (p: MockPaginator, contentLeafCount: number, leadingBlankColumns = p.loadOptions.chapterFill!.leadingBlankColumns) => {
      p.pageCount = Math.ceil((contentLeafCount + leadingBlankColumns) / 2);
      p.currentPage = p.loadOptions.startAtEnd ? p.pageCount - 1 : 0;
      Object.assign(p, {
        chapterFillRequested: true, readerLeadingColumns: leadingBlankColumns,
        contentLeafLayout: { leadingBlankColumns, contentLeafCount, joinable: contentLeafCount > 1 },
        pageMotionIdle: true, pageMotionAvailable: true, pageProgression: "ltr", spreadLaneSplitX: () => 533,
        setMotionWindowForeground: vi.fn(), setMotionCompanions: vi.fn(), clearTextSelection: vi.fn(),
        motionTurn(direction: 1 | -1) {
          const page = p.currentPage + direction;
          if (page < 0 || page >= p.pageCount) return "chapter";
          p.currentPage = page;
          p.state = { ...p.state, currentPage: page };
          (p.callbacks.onState as Function)(p.state);
          return "moving";
        },
      });
      return p;
    };

    it.each(["preload", "idle"])("repairs a late image boundary during %s and crosses once each way", async (settled) => {
      // The four linear chapters correspond to spine 8 (TOC), 9 (image), 10 (prologue), 11 (text).
      const ref = createRef<ReaderHandle>();
      const show = () => dom.render(createElement(ReaderView, { ...props, ref }));
      const visible = () => ref.current!.getVisibleTargets!()!.map(t => [t.spineIndex, t.page]);
      props = { ...props, spineIndex: 2, navigation: createInitialNavigationCommand(2) };
      await show();
      const active = layout(live(2), 3);
      active.currentPage = 1;
      await finish(active);
      const unshifted = layout(live(3), 47);
      expect(unshifted.loadOptions.chapterFill).toEqual({ leadingBlankColumns: 0 });
      await finish(unshifted);
      expect(visible()).toEqual([[2, 1]]);
      const image = layout(live(1), 1);
      if (settled === "idle") Object.assign(image, { contentLeafLayout: null });
      await finish(image);
      if (settled === "idle") {
        // The image dimensions settle only after the last live slot is ready.
        await finish(layout(live(0), 2));
        expect(live(3)).toBe(unshifted);
        layout(image, 1);
        await dom.run(async () => { await vi.advanceTimersByTimeAsync(1000); });
      }

      expect(unshifted.disposed).toBe(true);
      const shifted = live(3);
      expect(shifted.loadOptions.chapterFill).toEqual({ leadingBlankColumns: 1 });
      await finish(layout(shifted, 47));
      if (settled === "preload") await finish(layout(live(0), 2));
      expect(visible()).toEqual([[2, 1], [3, 0]]);
      expect(shifted.callbacks.iframe.dataset.joinLive).toBe("true");
      expect(image.disposed).toBe(false);

      const prepared = instances.length;
      await dom.run(() => ref.current!.nextPage());
      expect(props.onRequestChapter).toHaveBeenCalledWith(3);
      props = { ...props, spineIndex: 3, navigation: navBoundary(1, 3) };
      await show();
      expect(visible()).toEqual([[3, 1]]);
      await dom.run(() => ref.current!.prevPage());
      expect(visible()).toEqual([[2, 1], [3, 0]]);
      await dom.run(() => ref.current!.prevPage());
      expect(props.onRequestChapter).toHaveBeenLastCalledWith(2, { atEnd: true });
      props = { ...props, spineIndex: 2, navigation: navBoundary(2, 2, true) };
      await show();
      expect(visible()).toEqual([[2, 0]]);
      expect(active.load).toHaveBeenCalledOnce();
      expect(shifted.load).toHaveBeenCalledOnce();
      expect(instances).toHaveLength(prepared);
    });

    it.each(["unstarted", "measuring", "stale", "correcting"])("holds the first page turn until the whole prologue/Chapter 1 spread can slide (%s)", async phase => {
      const ref = createRef<ReaderHandle>();
      await dom.render(createElement(ReaderView, { ...props, ref }));
      const prologue = layout(live(0), 3);
      await dom.run(() => prologue.finish());
      if (phase !== "unstarted") await dom.run(() => { vi.advanceTimersByTime(500); });
      if (phase === "stale" || phase === "correcting") await dom.run(() => layout(live(1), 15).finish());
      if (phase === "correcting") await dom.run(() => { vi.advanceTimersByTime(500); });
      const turn = vi.spyOn(prologue as MockPaginator & { motionTurn(dir: number): string }, "motionTurn");
      await dom.run(() => ref.current!.nextPage());
      expect(turn).not.toHaveBeenCalled();
      expect(prologue.currentPage).toBe(0);
      expect(ref.current!.pageMotionIdle!()).toBe(false);
      if (phase === "measuring" || phase === "unstarted") {
        const unshifted = layout(live(1), 15);
        await dom.run(() => unshifted.finish());
        expect(turn).not.toHaveBeenCalled();
        expect(unshifted.disposed).toBe(true);
      }
      const opening = layout(live(1), 15);
      expect(opening.loadOptions.chapterFill?.leadingBlankColumns).toBe(1);
      await dom.run(() => opening.finish());
      const companions = (prologue as MockPaginator & { setMotionCompanions: ReturnType<typeof vi.fn> }).setMotionCompanions;
      expect(companions).toHaveBeenCalledWith([{ element: opening.callbacks.iframe, page: 1 }]);
      expect(companions.mock.invocationCallOrder[0]).toBeLessThan(turn.mock.invocationCallOrder[0]);
      expect(turn).toHaveBeenCalledOnce();
      expect(opening.callbacks.iframe.dataset.joinLive).toBe("true");
      expect(props.onRequestChapter).not.toHaveBeenCalled();
      expect(dom.container.querySelector("[data-turn-enter], [data-turn-exit], [data-chapter-seam]")).toBeNull();
    });

    it("coalesces repeated inputs behind the first joined turn and retains the departing leaf through promotion", async () => {
      const ref = createRef<ReaderHandle>();
      const show = () => dom.render(createElement(ReaderView, { ...props, ref }));
      await show();
      const active = layout(live(0), 3);
      await finish(active);
      await dom.run(() => {
        active.callbacks.onKeyNavigate?.(1, "ArrowRight");
        active.callbacks.onWheelNavigate?.(1);
        ref.current!.nextPage();
      });
      await dom.run(() => layout(live(1), 15).finish());
      expect(active.currentPage).toBe(0);
      const next = layout(live(1), 15);
      await dom.run(() => next.finish());
      expect(active.currentPage).toBe(1);
      expect(next.currentPage).toBe(1);
      expect(active.callbacks.iframe.dataset.joinCompanion).toBe("true");
      expect(next.callbacks.iframe.dataset.joinOwner).toBe("true");
      expect(props.onRequestChapter).toHaveBeenCalledExactlyOnceWith(1);
      // A quick reversal between landing and the host's chapter commit belongs to Chapter 1.
      await dom.run(() => ref.current!.prevPage());
      props = { ...props, spineIndex: 1, navigation: navBoundary(1, 1) };
      await show();
      await dom.run(() => { vi.advanceTimersByTime(0); });
      expect(next.currentPage).toBe(0);
      expect(active.callbacks.iframe.dataset.joinLive).toBe("true");
      expect(dom.container.querySelector("[data-turn-enter], [data-turn-exit], [data-chapter-seam]")).toBeNull();
    });

    it("routes the settled companion's own links, selection, footnote, image and bookmark lane", async () => {
      const ref = createRef<ReaderHandle>();
      props = { ...props, onSelectionContextMenu: vi.fn(), onImageActivation: vi.fn() };
      await dom.render(createElement(ReaderView, { ...props, ref }));
      const active = layout(live(0), 3);
      await finish(active);
      await finish(layout(live(1), 3));
      const opening = layout(live(1), 3);
      const pinFootnote = vi.fn();
      Object.assign(active, { bookmarkPageFrames: () => ({ top: 0, columns: 2, frames: [{ lane: 0, side: "left", outerX: 0 }] }) });
      Object.assign(opening, {
        pinFootnote, bookmarkPageFrames: () => ({ frames: [{ lane: 1, side: "right", outerX: 1066 }] }),
        resolveBookmarkPlacement: () => ({ page: 0, lane: 1 }),
      });
      await finish(opening);
      await dom.run(() => ref.current!.nextPage());
      const rect = { left: 600, right: 620, top: 50, bottom: 80 };
      const callbacks = opening.callbacks;
      callbacks.onNavigate?.("1.xhtml#link");
      callbacks.onSelectionContextMenu?.(null);
      (callbacks.onFootnote as Function)({ rect });
      ref.current!.pinFootnote();
      (callbacks.onImageActivation as Function)({ src: "blob:image" });
      expect(props.onInternalLink).toHaveBeenCalledWith("1.xhtml#link");
      expect(props.onSelectionContextMenu).toHaveBeenCalledOnce();
      expect(pinFootnote).toHaveBeenCalledOnce();
      expect(props.onImageActivation).toHaveBeenCalledOnce();
      expect(ref.current!.screenBookmarks?.([{ id: "opening", page: 0, spineIndex: 1 }])?.pages[1])
        .toMatchObject({ lane: 1, spineIndex: 1, ids: ["opening"] });
      await dom.run(() => ref.current!.prevPage());
      callbacks.onNavigate?.("hidden.xhtml");
      expect(props.onInternalLink).toHaveBeenCalledOnce();
    });

    it("does not replay a delayed joined turn after a reversal or an explicit jump", async () => {
      const ref = createRef<ReaderHandle>();
      await dom.render(createElement(ReaderView, { ...props, ref }));
      const active = layout(live(0), 3);
      await finish(active);
      await dom.run(() => ref.current!.nextPage());
      await dom.run(() => ref.current!.prevPage());
      await dom.run(() => layout(live(1), 7).finish());
      expect(active.currentPage).toBe(0);
      await dom.run(() => ref.current!.nextPage());
      await dom.run(() => ref.current!.setPage(0));
      await dom.run(() => layout(live(1), 7).finish());
      expect(active.currentPage).toBe(0);
      expect(props.onRequestChapter).not.toHaveBeenCalled();
    });

    it("keeps the departing frame until cold entry can reveal both halves on one turn surface", async () => {
      const ref = createRef<ReaderHandle>();
      const show = () => dom.render(createElement(ReaderView, { ...props, ref }));
      await show();
      const prologue = layout(live(0), 3);
      prologue.currentPage = 1;
      await finish(prologue);
      await dom.run(() => layout(live(1), 9).finish());
      await dom.run(() => ref.current!.nextPage());
      expect(props.onRequestChapter).toHaveBeenCalledWith(1);
      props = { ...props, spineIndex: 1, navigation: navBoundary(1, 1) };
      await show();
      const chapter = layout(live(1), 9);
      const left = prologue.callbacks.iframe;
      const right = chapter.callbacks.iframe;
      expect(left.dataset.frameActive).toBe("true");
      expect(right.hasAttribute("data-frame-active")).toBe(false);
      expect(dom.container.querySelector("[data-turn-exit]")).toBeNull();
      // The display gate may open before all image dimensions have settled.
      Object.assign(chapter, { displayLeafLayout: { leadingBlankColumns: 1, contentLeafCount: 9, joinable: true }, contentLeafLayout: null });
      await dom.run(() => chapter.finish());
      const surface = dom.container.querySelector('[data-turn-enter="next"] > .reader-turn-surface');
      expect(surface).not.toBeNull();
      expect(left.parentElement).toBe(surface);
      expect(right.parentElement).toBe(surface);
      expect(left.dataset.joinLive).toBe("true");
      expect(right.getAttribute("data-frame-active")).toBe("true");
      await dom.run(() => ref.current!.prevPage());
      expect(props.onRequestChapter).toHaveBeenLastCalledWith(0, { atEnd: true });
      expect(dom.container.querySelector("[data-turn-enter], [data-chapter-seam]")).toBeNull();
    });

    it("reattaches an already prepared neighbor when a jump reloads the current chapter at its last spread", async () => {
      await render();
      const active = layout(live(0), 3);
      await finish(active);
      await finish(layout(live(1), 3));
      const shifted = layout(live(1), 3);
      await finish(shifted);
      expect(shifted.callbacks.iframe.dataset.joinCompanion).toBe("true");

      props = { ...props, navigation: navExplicit(1, 0, { kind: "fragment", fragment: "last" }) };
      await render();
      active.currentPage = 1;
      await dom.run(() => active.finish());
      expect(shifted.callbacks.iframe.dataset.joinLive).toBe("true");
      expect(shifted.load).toHaveBeenCalledOnce();
    });

    it("harvests classified isolated image-spread boundaries deep in a book so an odd prologue immediately joins the next chapter", async () => {
      const resize: Array<() => void> = [];
      vi.stubGlobal("DOMParser", dom.window.DOMParser);
      vi.stubGlobal("ResizeObserver", class {
        constructor(callback: () => void) { resize.push(callback); }
        observe() {}
        disconnect() {}
      });
      const deepBook = {
        ...props.book,
        spine: Array.from({ length: 16 }, (_, i) => ({ idref: String(i), linear: true })),
        manifest: new Map(Array.from({ length: 16 }, (_, i) => [String(i), { href: `${i}.xhtml` }])),
      } as Book;
      const htmlFor = (path: string) =>
        path === "13.xhtml"
          ? '<html><body><img src="art.jpg"/></body></html>'
          : `<html><body><p>${"字".repeat(700)}</p></body></html>`;
      const ref = createRef<ReaderHandle>();
      props = {
        ...props,
        book: deepBook,
        spineIndex: 14,
        navigation: createInitialNavigationCommand(14),
        server: {
          revokeAll: vi.fn(),
          textFor: vi.fn((p: string) => htmlFor(p)),
          readTextFor: vi.fn(async (p: string) => htmlFor(p)),
        } as unknown as ComponentProps<typeof ReaderView>["server"],
      };
      await dom.render(createElement(ReaderView, { ...props, ref }));
      const host = dom.container.querySelector<HTMLElement>(".reader-presentation-host")!;
      dom.metrics(host, { clientWidth: 1080, clientHeight: 671 });
      await act(async () => { resize.slice().forEach((cb) => cb()); });
      const active = layout(live(14), 5);
      active.currentPage = 2;
      await finish(active);
      // Wait for async imageSpread classification of chapter 13 + first preload of chapter 15.
      for (let i = 0; i < 20 && !live(15); i += 1) {
        await dom.run(async () => { await vi.advanceTimersByTimeAsync(50); });
      }
      const firstNext = live(15);
      expect(firstNext).toBeDefined();
      await finish(layout(firstNext, 62));
      for (let i = 0; i < 20 && !firstNext.disposed; i += 1) {
        await dom.run(async () => { await vi.advanceTimersByTimeAsync(50); });
      }
      expect(firstNext.disposed).toBe(true);
      const shifted = live(15);
      expect(shifted.loadOptions.chapterFill).toEqual({ leadingBlankColumns: 1 });
      await finish(layout(shifted, 62));
      expect(shifted.callbacks.iframe.dataset.joinLive).toBe("true");
    });

    it("attaches ready join companion before motionTurn when fast-scrolling back from page 5 toward joined page 0", async () => {
      const ref = createRef<ReaderHandle>();
      const show = () => dom.render(createElement(ReaderView, { ...props, ref }));
      props = { ...props, spineIndex: 0, navigation: createInitialNavigationCommand(0) };
      await show();
      // Chapter 0 has 3 leaves (odd) so chapter 1 gets leadingBlankColumns=1.
      const ch0 = layout(live(0), 3);
      await finish(ch0);
      await finish(layout(live(1), 15));
      const ch1Shifted = layout(live(1), 15);
      await finish(ch1Shifted);

      // Navigate into chapter 1 and settle at page 5 (> 3 pages away so chapter 0 detaches).
      props = { ...props, spineIndex: 1, navigation: navExplicit(1, 1, { kind: "chapter-start" }) };
      await show();
      const active = live(1);
      active.currentPage = 5;
      active.state = { ...active.state, currentPage: 5 };
      await finish(active);
      // Ensure chapter 0 is prepared as spare, and detached while resting at page 5.
      const ch0Spare = live(0);
      expect(ch0Spare).toBeDefined();
      expect(ch0Spare.callbacks.iframe.dataset.joinCompanion).toBeUndefined();

      // Simulate an in-flight rapid backward burst (pageMotionIdle=false, transient page=4 -> turning -1 toward 3..0).
      const activeRuntime = active as unknown as {
        pageMotionIdle: boolean;
        setMotionCompanions: ReturnType<typeof vi.fn>;
        callbacks: { onState: (state: Record<string, unknown>) => void };
      };
      activeRuntime.pageMotionIdle = false;
      activeRuntime.callbacks.onState({ ...active.state, currentPage: 4, transient: true });
      activeRuntime.setMotionCompanions.mockClear();
      await dom.run(() => ref.current!.prevPage());
      expect(ch0Spare.callbacks.iframe.dataset.joinCompanion).toBe("true");
      expect(activeRuntime.setMotionCompanions).toHaveBeenCalledWith(expect.arrayContaining([
        expect.objectContaining({ element: ch0Spare.callbacks.iframe, page: 0 }),
      ]));
    });

    it("preserves the departed chapter in a spare frame on boundary fallback so a shifted next chapter joins immediately without a blank left half", async () => {
      const ref = createRef<ReaderHandle>();
      const show = () => dom.render(createElement(ReaderView, { ...props, ref }));
      props = { ...props, spineIndex: 0, navigation: createInitialNavigationCommand(0) };
      await show();
      const ch0 = layout(live(0), 3);
      ch0.currentPage = 1;
      await finish(ch0);
      // Chapter 1 first loads unshifted (fillStale once measured), so a boundary turn cannot promote it.
      const unshifted = layout(live(1), 15);
      expect(unshifted.loadOptions.chapterFill).toEqual({ leadingBlankColumns: 0 });
      await finish(unshifted);

      // Boundary navigation falls back to loading chapter 1 with leadingBlankColumns=1;
      // chapter 0 must be preserved in a spare frame instead of overwritten in place.
      props = { ...props, spineIndex: 1, navigation: navBoundary(1, 1) };
      await show();
      expect(ch0.disposed).toBe(false);
      const loadedCh1 = live(1);
      expect(loadedCh1).not.toBe(ch0);
      expect(loadedCh1.loadOptions.chapterFill).toEqual({ leadingBlankColumns: 1 });
      await finish(layout(loadedCh1, 15));
      expect(ch0.callbacks.iframe.dataset.joinCompanion).toBe("true");
      expect(ch0.callbacks.iframe.dataset.joinLive).toBe("true");
    });

    it("keeps a promotable neighbor at the edge when only its measurement option is missing", async () => {
      await render();
      await finish(layout(live(0), 2));
      const next = live(1);
      Object.assign(next, { chapterFillRequested: false, readerLeadingColumns: 0 });
      await finish(next);
      props = { ...props, spineIndex: 1, navigation: navBoundary(1, 1) };
      await render();
      expect(next.callbacks.iframe.dataset.frameActive).toBe("true");
      expect(next.disposed).toBe(false);
      expect(next.load).toHaveBeenCalledOnce();
    });

    it("tries a changed gap only once near the end of a long chapter when the layout cannot retain it", async () => {
      await render();
      const active = layout(live(0), 21);
      active.currentPage = active.pageCount - 3;
      await finish(active);
      await finish(layout(live(1), 3));
      const retry = live(1);
      expect(retry.loadOptions.chapterFill).toEqual({ leadingBlankColumns: 1 });
      await finish(layout(retry, 3, 0));
      await finish(layout(live(2), 2));
      await finish(layout(live(3), 2));
      expect(retry.disposed).toBe(false);
      expect(instances.filter(p => p.path === "1.xhtml")).toHaveLength(2);
    });
  });

  it("promotes a ready non-adjacent TOC target and applies the fragment before publishing ready", async () => {
    await render();
    const active = instances[0];
    await finish(active);
    await finish(instances[1]);
    const target = instances.find((p) => p.path === "2.xhtml")!;
    await act(async () => { target.finish(); });
    vi.mocked(props.onPageState).mockClear();
    vi.mocked(props.onDisplayReady).mockClear();

    props = { ...props, spineIndex: 2, navigation: navExplicit(1, 2, { kind: "fragment", fragment: "toc-section" }) };
    await render();

    expect(target.jumpToAnchor).toHaveBeenCalledWith("toc-section");
    expect(target.callbacks.iframe.dataset.frameActive).toBe("true");
    expect(target.load).toHaveBeenCalledTimes(1);
    expect(active.load).toHaveBeenCalledTimes(1);
    expect(props.onPageState).toHaveBeenCalledTimes(1);
    expect(props.onPageState).toHaveBeenCalledWith(expect.objectContaining({ status: "ready" }));
    expect(props.onDisplayReady).toHaveBeenCalledExactlyOnceWith(null);
  });

  it("finishes an in-flight explicit target in its existing slot", async () => {
    await render();
    const active = instances[0];
    await finish(active);
    const target = instances[1];

    props = { ...props, spineIndex: 1, navigation: navExplicit(1, 1) };
    await render();
    expect(target.setBackgroundIdleGate).toHaveBeenLastCalledWith(null);
    await act(async () => { target.finish(); });

    expect(target.callbacks.iframe.dataset.frameActive).toBe("true");
    expect(target.load).toHaveBeenCalledTimes(1);
    expect(active.load).toHaveBeenCalledTimes(1);
  });

  it("retains the departed TOC across a cold jump and returns to its saved position without reloading", async () => {
    await render();
    const toc = instances[0];
    toc.pageCount = 83;
    await act(async () => { toc.finish(); });
    props = { ...props, spineIndex: 2, navigation: navExplicit(1, 2) };
    await render();
    const target = instances.find((p) => p.path === "2.xhtml")!;
    expect(target).not.toBe(toc);
    await finish(target);
    expect(toc.disposed).toBe(false);
    expect(toc.load).toHaveBeenCalledTimes(1);
    expect(instances.filter((p) => p.path === "0.xhtml")).toEqual([toc]);

    const initialAnchor = { index: 17, ratio: 0.4, anchorTextOffset: 55, anchorTextSnippet: "entry" };
    props = {
      ...props,
      spineIndex: 0,
      navigation: navExplicit(2, 0, { kind: "anchor", readingAnchor: initialAnchor, fallbackPage: 17, alignment: "context" }),
    };
    await render();
    expect(toc.navigateWithinCurrentChapter).toHaveBeenCalledWith({ readingAnchor: initialAnchor, fallbackPage: 17 });
    expect(toc.callbacks.iframe.dataset.frameActive).toBe("true");
    expect(toc.currentPage).toBe(17);
    expect(toc.load).toHaveBeenCalledTimes(1);
  });

  it("keeps a ticketed restore on the load path even when a cached copy is ready", async () => {
    await render();
    await finish(instances[0]);
    const spare = instances[1];
    await act(async () => { spare.finish(); });
    const ticket = { session: 8, request: 12, chapterPath: "1.xhtml" };

    props = { ...props, spineIndex: 1, navigation: navExplicit(1, 1), restoreTicket: ticket };
    await render();

    expect(spare.disposed).toBe(true);
    const target = instances.find((p) => p.path === "1.xhtml" && !p.disposed)!;
    expect(target.loadOptions).toMatchObject({ restoreTicket: ticket, reportRestore: true });
  });

  it("书签回翻：目录反向滑入结束后恢复丝带，并保持容器内右侧位置", async () => {
    const handle = createRef<ReaderHandle>();
    props = {
      ...props, spineIndex: 1,
      settings: { ...props.settings, preloadNextChapter: false, turnAnimation: "slide" },
      bookmarks: [{ id: "toc-mark", spineIndex: 0, page: 0 }],
    };
    const renderReader = () => dom.render(createElement(ReaderView, { ...props, ref: handle }));
    await renderReader();
    const active = instances[0];
    const reader = dom.container.querySelector(".reader") as HTMLElement;
    const frame = active.callbacks.iframe;
    dom.rect(reader, { left: 80, top: 40, width: 390, height: 844 });
    dom.metrics(frame, { offsetLeft: 0, offsetTop: 0 });
    dom.rect(frame, { left: 18, top: 40, width: 390, height: 844 });
    Object.assign(active, {
      pageMotionIdle: true,
      bookmarkPageFrames: () => ({ top: 0, columns: 1, frames: [{ lane: 0, side: "right", outerX: 390 }] }),
      resolveBookmarkPlacement: () => ({ page: 0, lane: 0 }),
    });
    await finish(active);
    await act(async () => { handle.current!.prevPage(); });
    expect(reader.dataset.turnExit).toBe("prev");
    props = { ...props, spineIndex: 0, navigation: navBoundary(1, 0, true) };
    await renderReader();
    active.currentPage = 0;
    // Ready is published before the chapter's entry animation completes.
    await act(async () => { active.finish(); });
    expect(reader.dataset.turnEnter).toBe("prev");
    expect(reader.querySelector(".bookmark-ribbon-layer")?.getAttribute("data-motion")).toBe("true");
    await act(async () => { vi.advanceTimersByTime(280); });
    const ribbon = reader.querySelector(".bookmark-ribbon") as HTMLElement;
    expect(reader.querySelector(".bookmark-ribbon-layer")?.hasAttribute("data-motion")).toBe(false);
    expect(ribbon.style.left).toBe("362px");
    expect(parseFloat(ribbon.style.top)).toBe(0);
    // Ordinary page turns away and back cannot retain the iframe's translated origin.
    active.currentPage = 1;
    await act(async () => { active.finish(); });
    expect(reader.querySelector(".bookmark-ribbon")).toBeNull();
    active.currentPage = 0;
    await act(async () => { active.finish(); });
    expect((reader.querySelector(".bookmark-ribbon") as HTMLElement).style.left).toBe("362px");
  });

  it("restores pointer input on the promoted chapter after a multi-screen seam", async () => {
    props = { ...props, settings: { ...props.settings, columnsPerView: 1, turnAnimation: "slide", seamlessChapterTurn: true } };
    const handle = createRef<ReaderHandle>();
    const renderReader = () => dom.render(createElement(ReaderView, { ...props, ref: handle }));
    await renderReader();
    const active = instances[0];
    await finish(active);
    // The classification and the preload re-trigger are both asynchronous; wait
    // for the neighbour slot to exist before completing it.
    for (let i = 0; i < 20 && !instances.some(p => p.path === "1.xhtml"); i++) {
      await act(async () => { await vi.advanceTimersByTimeAsync(50); });
    }
    const next = instances.find(p => p.path === "1.xhtml")!;
    await finish(next);
    const animations: Array<() => void> = [];
    for (const p of instances) {
      Object.assign(p, { pageMotionIdle: true, pageProgression: "ltr", flowsVertically: false });
      Object.defineProperties(p.callbacks.iframe, {
        clientWidth: { configurable: true, value: 800 },
        clientHeight: { configurable: true, value: 600 },
        animate: { configurable: true, value: () => {
          let resolve!: () => void;
          const finished = new Promise<void>(done => { resolve = done; });
          animations.push(resolve);
          return { finished, cancel: vi.fn() };
        } },
      });
    }
    active.currentPage = active.pageCount - 1;
    await act(async () => { handle.current!.nextPage(); });
    expect(animations.length).toBeGreaterThanOrEqual(2);
    expect(next.callbacks.iframe.style.pointerEvents).toBe("none");
    await act(async () => { animations.forEach(done => done()); });
    expect(props.onRequestChapter).toHaveBeenCalledWith(1);
    props = { ...props, spineIndex: 1 };
    await renderReader();
    expect(next.load).toHaveBeenCalledTimes(1); // Adopt the prepared document.
    expect(next.callbacks.iframe.style.pointerEvents).not.toBe("none");
    expect(next.callbacks.iframe.style.transform).toBeFalsy();
    expect(active.callbacks.iframe.style.visibility).toBe("hidden");
  });

  it("cover turns use the prepared neighbour as the page underneath at the chapter edge", async () => {
    props = { ...props, settings: { ...props.settings, columnsPerView: 1, turnAnimation: "cover", seamlessChapterTurn: true } };
    const handle = createRef<ReaderHandle>();
    const renderReader = () => dom.render(createElement(ReaderView, { ...props, ref: handle }));
    await renderReader();
    const active = instances[0];
    await finish(active);
    // The classification and the preload re-trigger are both asynchronous; wait
    // for the neighbour slot to exist before completing it.
    for (let i = 0; i < 20 && !instances.some(p => p.path === "1.xhtml"); i++) {
      await act(async () => { await vi.advanceTimersByTimeAsync(50); });
    }
    const next = instances.find(p => p.path === "1.xhtml")!;
    await finish(next);
    const animations: Array<() => void> = [];
    for (const p of instances) {
      Object.assign(p, {
        pageMotionIdle: true, pageProgression: "ltr", flowsVertically: false, pageMotionAvailable: true,
        motionTurn: () => "chapter",
      });
      Object.defineProperties(p.callbacks.iframe, {
        clientWidth: { configurable: true, value: 800 },
        clientHeight: { configurable: true, value: 600 },
        animate: { configurable: true, value: () => {
          let resolve!: () => void;
          const finished = new Promise<void>(done => { resolve = done; });
          animations.push(resolve);
          return { finished, cancel: vi.fn() };
        } },
      });
    }
    active.currentPage = active.pageCount - 1;
    await act(async () => { handle.current!.nextPage(); });
    expect(animations).toHaveLength(1);
    expect(active.callbacks.iframe.style.zIndex).toBe("2");
    expect(next.callbacks.iframe.style.zIndex).toBe("1");
    expect(active.callbacks.iframe.getAttribute("data-cover-shadow")).toBe("next");
    expect(next.callbacks.iframe.style.filter).not.toContain("brightness");
    expect(next.callbacks.iframe.style.pointerEvents).toBe("none");
    await act(async () => { animations.forEach(done => done()); });
    expect(props.onRequestChapter).toHaveBeenCalledWith(1);
    props = { ...props, spineIndex: 1, navigation: navBoundary(1, 1) };
    await renderReader();
    expect(next.load).toHaveBeenCalledTimes(1); // Adopt the prepared document.
    expect(next.callbacks.iframe.style.pointerEvents).not.toBe("none");
    expect(next.callbacks.iframe.style.transform).toBeFalsy();
    expect(next.callbacks.iframe.style.filter).not.toContain("brightness");
    expect(next.callbacks.iframe.style.zIndex).toBeFalsy();
    expect(active.callbacks.iframe.style.visibility).toBe("hidden");
  });

  it.each(["cover", "flip", "curl"] as const)(
    "Astra #5: cold %s chapter turns work with preloadNextChapter: false across forward, backward, and React re-renders",
    async (turnAnimation) => {
      const runs: Array<{ target: HTMLElement; frames: Keyframe[]; finish: () => void }> = [];
      Object.defineProperties(dom.window.HTMLIFrameElement.prototype, {
        clientWidth: { configurable: true, value: 800 },
        animate: {
          configurable: true,
          value(this: HTMLElement, frames: Keyframe[]) {
            let finish!: () => void;
            const finished = new Promise<void>((resolve) => { finish = resolve; });
            runs.push({ target: this, frames, finish });
            return { finished, cancel: vi.fn() };
          },
        },
      });
      const handle = createRef<ReaderHandle>();
      props = {
        ...props,
        spineIndex: 0,
        navigation: createInitialNavigationCommand(0),
        settings: { ...props.settings, turnAnimation, preloadNextChapter: false, seamlessChapterTurn: false },
      };
      const renderReader = () => dom.render(createElement(ReaderView, { ...props, ref: handle }));
      await renderReader();
      const ch0 = instances[0];
      await finish(ch0);

      // 1. Forward cold turn 0 -> 1 with preloadNextChapter: false.
      ch0.currentPage = ch0.pageCount - 1;
      await act(async () => { handle.current!.nextPage(); });
      expect(props.onRequestChapter).toHaveBeenLastCalledWith(1);
      props = { ...props, spineIndex: 1, navigation: navBoundary(1, 1) };
      await renderReader();

      const ch1 = instances.find((p) => p !== ch0 && p.path === "1.xhtml")!;
      expect(ch1).toBeDefined();
      expect(ch1.callbacks.iframe).not.toBe(ch0.callbacks.iframe);
      // Outgoing chapter stays visibly rendered while incoming loads.
      expect(ch0.callbacks.iframe.getAttribute("data-frame-active")).toBe("true");
      expect(ch0.callbacks.iframe.style.visibility).not.toBe("hidden");

      await act(async () => { ch1.finish(); });
      const reader = dom.container.querySelector<HTMLElement>(".reader")!;
      expect(reader.dataset.chapterSeam).toBe("next");
      expect(ch0.callbacks.iframe.style.visibility).toBe("visible");
      expect(ch0.callbacks.iframe.style.zIndex).toBe("2");
      expect(ch1.callbacks.iframe.style.zIndex).toBe("1");
      expect(runs).toHaveLength(1);

      // Unrelated React re-render during seam must keep outgoing visible and zIndex intact.
      props = { ...props, bookmarks: [{ id: "b1", spineIndex: 1, page: 0 }] };
      await renderReader();
      expect(ch0.callbacks.iframe.style.visibility).toBe("visible");
      expect(ch0.callbacks.iframe.style.zIndex).toBe("2");
      expect(ch1.callbacks.iframe.style.zIndex).toBe("1");

      // Finish forward seam -> outgoing hides & temporary paginator disposes.
      await act(async () => {
        runs[0].finish();
        await Promise.resolve();
        await Promise.resolve();
      });
      expect(reader.dataset.chapterSeam).toBeUndefined();
      expect(ch0.callbacks.iframe.style.visibility).toBe("hidden");
      expect(ch0.disposed).toBe(true);

      // 2. Backward cold turn 1 -> 0 reuses the standby iframe and keeps incoming/outgoing zIndex intact on re-render.
      ch1.currentPage = 0;
      await act(async () => { handle.current!.prevPage(); });
      expect(props.onRequestChapter).toHaveBeenLastCalledWith(0, { atEnd: true });
      props = { ...props, spineIndex: 0, navigation: navBoundary(2, 0, true) };
      await renderReader();

      const ch0Back = instances.find((p) => !p.disposed && p !== ch1 && p.path === "0.xhtml")!;
      expect(ch0Back).toBeDefined();
      expect(ch0Back.callbacks.iframe).not.toBe(ch1.callbacks.iframe);
      await act(async () => { ch0Back.finish(); });
      expect(reader.dataset.chapterSeam).toBe("prev");
      expect(ch1.callbacks.iframe.style.visibility).toBe("visible");
      expect(runs).toHaveLength(2);
      const expectedOutgoingZ = turnAnimation === "cover" ? "2" : "1";
      const expectedIncomingZ = turnAnimation === "cover" ? "1" : "2";
      expect(ch1.callbacks.iframe.style.zIndex).toBe(expectedOutgoingZ);
      expect(ch0Back.callbacks.iframe.style.zIndex).toBe(expectedIncomingZ);

      // Re-render during backward seam preserves both frames' z-index (crucial for flip/curl where incoming is z-index 2).
      props = { ...props, bookmarks: [] };
      await renderReader();
      expect(ch1.callbacks.iframe.style.visibility).toBe("visible");
      expect(ch1.callbacks.iframe.style.zIndex).toBe(expectedOutgoingZ);
      expect(ch0Back.callbacks.iframe.style.zIndex).toBe(expectedIncomingZ);

      await act(async () => {
        runs[1].finish();
        await Promise.resolve();
        await Promise.resolve();
      });
      expect(reader.dataset.chapterSeam).toBeUndefined();
      expect(ch1.callbacks.iframe.style.visibility).toBe("hidden");
      expect(ch1.disposed).toBe(true);
    },
  );

  it("double-page cover classifies the next chapter so the first boundary turn uses the cover seam", async () => {
    props = { ...props, settings: { ...props.settings, columnsPerView: 2, turnAnimation: "cover", seamlessChapterTurn: true } };
    const resizeCallbacks: Array<() => void> = [];
    vi.stubGlobal("ResizeObserver", class {
      constructor(callback: () => void) { resizeCallbacks.push(callback); }
      observe() {} unobserve() {} disconnect() {}
    });
    // The classifier parses XHTML; use linkedom's DOMParser instead of the
    // lazily imported Node parser so the result lands within fake timers.
    vi.stubGlobal("DOMParser", dom.window.DOMParser);
    const handle = createRef<ReaderHandle>();
    const renderReader = () => dom.render(createElement(ReaderView, { ...props, ref: handle }));
    await renderReader();
    const host = dom.container.querySelector(".reader-presentation-host") as HTMLElement;
    dom.metrics(host, { clientWidth: 1080, clientHeight: 671 });
    await act(async () => { for (const callback of resizeCallbacks) callback(); });
    // The adjacent-chapter classification reads XHTML asynchronously before the
    // chapter edge is reachable; without it the neighbour counts as an A13 spread.
    for (let i = 0; i < 50; i++) {
      if (classifiedNext(dom.container, 1)) break;
      await act(async () => {
        await vi.advanceTimersByTimeAsync(20);
        await yieldToEventLoop();
      });
    }
    expect(classifiedNext(dom.container, 1)).toBe(true);
    const active = instances.find(p => !p.disposed && p.path === "0.xhtml")!;
    await finish(active);
    // The classification and the preload re-trigger are both asynchronous; wait
    // for the neighbour slot to exist before completing it.
    for (let i = 0; i < 20 && !instances.some(p => p.path === "1.xhtml"); i++) {
      await act(async () => { await vi.advanceTimersByTimeAsync(50); });
    }
    const next = instances.find(p => p.path === "1.xhtml")!;
    await finish(next);
    const animations: Array<() => void> = [];
    for (const p of instances) {
      Object.assign(p, {
        pageMotionIdle: true, pageProgression: "ltr", flowsVertically: false, pageMotionAvailable: true,
        motionTurn: () => "chapter",
      });
      Object.defineProperties(p.callbacks.iframe, {
        clientWidth: { configurable: true, value: 800 },
        clientHeight: { configurable: true, value: 600 },
        animate: { configurable: true, value: () => {
          let resolve!: () => void;
          const finished = new Promise<void>(done => { resolve = done; });
          animations.push(resolve);
          return { finished, cancel: vi.fn() };
        } },
      });
    }
    active.currentPage = active.pageCount - 1;
    await act(async () => { handle.current!.nextPage(); });
    // Cover seam: the current chapter lifts above the prepared neighbour;
    // the stationary neighbour underneath needs no redundant WAAPI track.
    expect(animations).toHaveLength(1);
    expect(active.callbacks.iframe.style.zIndex).toBe("2");
    expect(next.callbacks.iframe.style.zIndex).toBe("1");
  });

  it("prepares both ordinary edges: a newly mounted previous layer loads at chapter end", async () => {
    props = { ...props, inputPaused: true, presentationStandby: true, navigation: createStandbyNavigationCommand(0, "end") };
    await render();
    expect(instances[0].loadOptions.startAtEnd).toBe(true);
    await finish(instances[0]);
    expect(instances.filter(p => !p.disposed && p.path)).toHaveLength(1);
    const previous = instances[0];
    previous.currentPage = previous.pageCount - 1;
    await act(async () => { previous.finish(); });
    previous.load.mockClear();
    props = { ...props, inputPaused: false, presentationStandby: false,
      navigation: navBoundary(3, 0, true),
      adoptedNavigation: { spineIndex: 0, commandId: 3 } };
    await render();
    expect(previous.load).not.toHaveBeenCalled();
    expect(previous.currentPage).toBe(previous.pageCount - 1);
    expect(props.onPageState).toHaveBeenLastCalledWith(expect.objectContaining({ currentPage: previous.pageCount - 1 }));
  });

  it("chapter navigation: cancelled B cannot promote after returning to A", async () => {
    await render();
    const active = instances[0];
    await finish(active);
    const next = instances[1];
    const promoted = vi.spyOn(next, "setPage");
    props = { ...props, spineIndex: 1 };
    await render();
    expect(next.readyWaiters).toHaveLength(1);
    props = { ...props, spineIndex: 0 };
    await render();
    await act(async () => { active.finish(); });
    vi.mocked(props.onDisplayReady).mockClear();
    await act(async () => { next.finish(); });
    expect(promoted).not.toHaveBeenCalled();
    expect(props.onDisplayReady).not.toHaveBeenCalled();
    expect(active.path).toBe("0.xhtml");
  });

  it("chapter navigation: A B A B consumes only the latest B request", async () => {
    await render();
    const active = instances[0];
    await finish(active);
    const next = instances[1];
    const promoted = vi.spyOn(next, "setPage");
    props = { ...props, spineIndex: 1, navigation: navBoundary(1, 1, false) };
    await render();
    props = { ...props, spineIndex: 0, navigation: navBoundary(2, 0, true) };
    await render();
    await act(async () => { active.finish(); });
    props = { ...props, spineIndex: 1, navigation: navBoundary(3, 1, false) };
    await render();
    expect(next.readyWaiters).toHaveLength(2);
    active.load.mockClear();
    vi.mocked(props.onDisplayReady).mockClear();
    await act(async () => { next.finish(); });
    expect(promoted).toHaveBeenCalledTimes(1);
    expect(active.load).not.toHaveBeenCalled();
    expect(props.onDisplayReady).toHaveBeenCalledTimes(1);
  });

  it("chapter navigation: the old active chapter cannot consume B's entry, and B enters only once", async () => {
    const ref = createRef<ReaderHandle>();
    const renderWithRef = () => dom.render(createElement(ReaderView, { ...props, ref }));
    await renderWithRef();
    const active = instances[0];
    await finish(active);
    const next = instances[1];
    active.currentPage = active.pageCount - 1;
    await act(async () => { ref.current!.nextPage(); });
    expect(props.onRequestChapter).toHaveBeenCalledWith(1);
    props = { ...props, spineIndex: 1, navigation: navBoundary(1, 1, false) };
    await renderWithRef();
    const reader = dom.container.querySelector<HTMLElement>(".reader")!;
    vi.mocked(props.onPageState).mockClear();
    await act(async () => { active.finish(); });
    expect(props.onPageState).not.toHaveBeenCalled();
    expect(reader.dataset.turnExit).toBe("next");
    expect(reader.dataset.turnEnter).toBeUndefined();
    await act(async () => { next.finish(); });
    expect(reader.dataset.turnEnter).toBe("next");
    await act(async () => { vi.advanceTimersByTime(100); next.finish(); });
    await act(async () => { vi.advanceTimersByTime(180); });
    expect(reader.dataset.turnEnter).toBeUndefined();
  });

  it("chapter navigation: an explicit target supersedes the pending entry animation", async () => {
    const ref = createRef<ReaderHandle>();
    const renderWithRef = () => dom.render(createElement(ReaderView, { ...props, ref }));
    await renderWithRef();
    const active = instances[0];
    await finish(active);
    const next = instances[1];
    active.currentPage = active.pageCount - 1;
    await act(async () => { ref.current!.nextPage(); });
    props = { ...props, spineIndex: 1, navigation: navBoundary(1, 1, false) };
    await renderWithRef();
    props = { ...props, spineIndex: 3, navigation: navExplicit(2, 3, CHAPTER_START_TARGET, 1) };
    await renderWithRef();
    await act(async () => { active.finish(); next.finish(); });
    const reader = dom.container.querySelector<HTMLElement>(".reader")!;
    expect(reader.dataset.turnEnter).toBeUndefined();
    expect(reader.dataset.turnExit).toBeUndefined();
    expect(active.path).toBe("3.xhtml");
  });

  it("chapter navigation: ordinary-mode iframe reuse cancels old fallback frames without blocking a new turn", async () => {
    props = { ...props, settings: { ...props.settings, preloadNextChapter: false } };
    const ref = createRef<ReaderHandle>();
    const renderWithRef = () => dom.render(createElement(ReaderView, { ...props, ref }));
    await renderWithRef();
    const active = instances[0];
    await act(async () => { active.finish(); });
    vi.spyOn(active, "planPagedTurn").mockReturnValue({ kind: "page", page: 1, from: 0, to: 100 });
    const preview = vi.spyOn(active, "previewPagedScroll");
    const commit = vi.spyOn(active, "setPage");
    await act(async () => { ref.current!.nextPage(); vi.advanceTimersByTime(16); });
    const frameCount = preview.mock.calls.length;
    expect(frameCount).toBeGreaterThan(0);
    props = { ...props, spineIndex: 1 };
    await renderWithRef();
    await act(async () => { vi.advanceTimersByTime(400); });
    expect(preview).toHaveBeenCalledTimes(frameCount);
    expect(commit).not.toHaveBeenCalled();
    await act(async () => { active.finish(); ref.current!.nextPage(); vi.advanceTimersByTime(16); });
    expect(preview.mock.calls.length).toBeGreaterThan(frameCount);
  });

  it("chapter navigation: skipping an empty chapter carries entry to the actual visible destination", async () => {
    props = { ...props, settings: { ...props.settings, preloadNextChapter: false } };
    const ref = createRef<ReaderHandle>();
    const renderWithRef = () => dom.render(createElement(ReaderView, { ...props, ref }));
    await renderWithRef();
    const active = instances[0];
    await act(async () => { active.finish(); });
    active.currentPage = active.pageCount - 1;
    await act(async () => { ref.current!.nextPage(); });
    props = { ...props, spineIndex: 1, navigation: navBoundary(1, 1, false) };
    await renderWithRef();
    await act(async () => { active.finishEmpty(); });
    expect(props.onRequestChapter).toHaveBeenLastCalledWith(2);
    props = { ...props, spineIndex: 2, navigation: navBoundary(2, 2, false) };
    await renderWithRef();
    await act(async () => { active.finish(); });
    expect(dom.container.querySelector<HTMLElement>(".reader")!.dataset.turnEnter).toBe("next");
  });

  it("chapter navigation: normal ready-cache turns still reuse the prepared chapter", async () => {
    await render();
    const active = instances[0];
    await finish(active);
    const next = instances[1];
    await act(async () => { next.finish(); });
    const promoted = vi.spyOn(next, "setPage");
    active.load.mockClear();
    vi.mocked(props.onDisplayReady).mockClear();
    props = { ...props, spineIndex: 1, navigation: navBoundary(1, 1, false) };
    await render();
    expect(promoted).toHaveBeenCalledTimes(1);
    expect(active.load).not.toHaveBeenCalled();
    expect(props.onDisplayReady).toHaveBeenCalledTimes(1);
  });

  it("promotes a prepared chapter with its enter phase and a11y state in one reveal", async () => {
    const handle = createRef<ReaderHandle>();
    const renderReader = () => dom.render(createElement(ReaderView, { ...props, ref: handle }));
    await renderReader();
    const active = instances[0];
    await finish(active);
    const next = instances[1];
    await act(async () => { next.finish(); });
    const reader = dom.container.querySelector(".reader") as HTMLElement;
    active.currentPage = active.pageCount - 1;
    await act(async () => { handle.current!.nextPage(); });
    expect(reader.dataset.turnExit).toBe("next");
    expect(props.onRequestChapter).toHaveBeenCalledWith(1);
    props = { ...props, spineIndex: 1 };
    await renderReader();
    // 升格时帧可见、aria-hidden 翻转和入场阶段在同一次 reveal 里落地：
    // 不再出现“新章已可见、aria-hidden 还是 true”的中间帧（Issue #28）。
    expect(reader.dataset.turnEnter).toBe("next");
    expect(reader.dataset.turnExit).toBeUndefined();
    expect(next.callbacks.iframe.getAttribute("aria-hidden")).toBe("false");
    expect(next.callbacks.iframe.getAttribute("data-frame-active")).toBe("true");
    expect(next.callbacks.iframe.style.visibility).toBe("");
    expect(active.callbacks.iframe.getAttribute("aria-hidden")).toBe("true");
    expect(active.callbacks.iframe.hasAttribute("data-frame-active")).toBe(false);
    expect(active.callbacks.iframe.style.visibility).toBe("hidden");
  });

  it("uses current theme/font in preloads scheduled by an older paginator callback", async () => {
    await render();
    const active = instances[0];
    await finish(active);
    const staleSpare = instances[1];
    props = { ...props, settings: { ...props.settings, theme: "dark", fontSizePx: 24 } };
    await render();
    expect(staleSpare.disposed).toBe(true);
    await act(async () => { vi.advanceTimersByTime(150); });
    await finish(active);
    const next = instances.at(-1)!;
    expect(next).not.toBe(staleSpare);
    expect(next.settings).toMatchObject({ theme: "dark", fontSizePx: 24 });
  });

  it("applies new settings when a chapter turn cancels the pending settings reload", async () => {
    await render();
    const active = instances[0];
    await finish(active);
    props = { ...props, settings: { ...props.settings, theme: "dark", fontSizePx: 22 } };
    await render();
    props = { ...props, spineIndex: 1 };
    await render();
    await act(async () => { vi.advanceTimersByTime(200); });
    expect(active.reloadWithSettings).not.toHaveBeenCalled();
    expect(active.path).toBe("1.xhtml");
    expect(active.settings).toMatchObject({ theme: "dark", fontSizePx: 22 });
  });

  it("rejects a ready cache when a chapter and its settings change in the same commit", async () => {
    await render();
    await finish(instances[0]);
    const spare = instances[1];
    await finish(spare);
    props = { ...props, spineIndex: 1, settings: { ...props.settings, fontSizePx: 26 } };
    await render();
    expect(spare.disposed).toBe(true);
    expect(instances[0].path).toBe("1.xhtml");
    expect(instances[0].settings.fontSizePx).toBe(26);
  });

  it("coalesces consecutive changes and applies new font resources to both active and spare slots", async () => {
    await render();
    const active = instances[0];
    await finish(active);
    props = { ...props, settings: { ...props.settings, theme: "dark" } };
    await render();
    await act(async () => { vi.advanceTimersByTime(100); });
    props = { ...props, settings: { ...props.settings, theme: "light", fontSizePx: 20 },
      userFonts: [{ family: "New Font", url: "blob:font" }] };
    await render();
    // An old display callback during the debounce may not warm stale settings.
    await finish(active);
    const count = instances.length;
    await act(async () => { vi.advanceTimersByTime(150); });
    expect(active.reloadWithSettings).toHaveBeenCalledTimes(1);
    expect(instances).toHaveLength(count);
    await finish(active);
    for (const paginator of [active, instances.at(-1)!]) {
      expect(paginator.settings).toMatchObject({ theme: "light", fontSizePx: 20, customFonts: props.userFonts });
    }
  });

  it("drag preview reloads at once, one at a time with the newest value, and resumes neighbors once after release", async () => {
    const settle = async () => { await act(async () => { for (let i = 0; i < 10; i += 1) await Promise.resolve(); }); };
    await render();
    const active = instances[0];
    await finish(active);
    props = { ...props, livePreview: true };
    await render();
    expect(active.setLivePreview).toHaveBeenLastCalledWith(true);
    props = { ...props, settings: { ...props.settings, fontSizePx: 18 } };
    await render();
    await settle();
    // No 150ms quiet wait while a slider is held.
    expect(active.reloadWithSettings).toHaveBeenCalledTimes(1);
    expect(active.settings.fontSizePx).toBe(18);
    for (const fontSizePx of [20, 22]) {
      props = { ...props, settings: { ...props.settings, fontSizePx } };
      await render();
    }
    await act(async () => { vi.advanceTimersByTime(1000); });
    // The first reload is still running: nothing starts beside it.
    expect(active.reloadWithSettings).toHaveBeenCalledTimes(1);
    const count = instances.length;
    await act(async () => { active.finish(); });
    await settle();
    // Then exactly one more, with the newest value; 20 is skipped.
    expect(active.reloadWithSettings).toHaveBeenCalledTimes(2);
    expect(active.settings.fontSizePx).toBe(22);
    await act(async () => { active.finish(); });
    await act(async () => { vi.advanceTimersByTime(2000); });
    expect(instances).toHaveLength(count);
    props = { ...props, livePreview: false };
    await render();
    expect(active.setLivePreview).toHaveBeenLastCalledWith(false);
    await act(async () => { vi.advanceTimersByTime(499); });
    expect(instances).toHaveLength(count);
    await act(async () => { vi.advanceTimersByTime(1); });
    expect(instances).toHaveLength(count + 1);
    expect(instances.at(-1)!.settings.fontSizePx).toBe(22);
    expect(active.reloadWithSettings).toHaveBeenCalledTimes(2);
  });

  it("an ordinary change after a drag waits for the drag's reload instead of running beside it", async () => {
    const settle = async () => { await act(async () => { for (let i = 0; i < 10; i += 1) await Promise.resolve(); }); };
    await render();
    const active = instances[0];
    await finish(active);
    props = { ...props, livePreview: true };
    await render();
    expect(active.setLivePreview).toHaveBeenLastCalledWith(true);
    props = { ...props, settings: { ...props.settings, fontSizePx: 18 } };
    await render();
    await settle();
    expect(active.reloadWithSettings).toHaveBeenCalledTimes(1);
    // Released while that reload is still running; then a button press.
    props = { ...props, livePreview: false };
    await render();
    props = { ...props, settings: { ...props.settings, fontSizePx: 24 } };
    await render();
    await act(async () => { vi.advanceTimersByTime(200); });
    await settle();
    expect(active.reloadWithSettings).toHaveBeenCalledTimes(1);
    await act(async () => { active.finish(); });
    await settle();
    expect(active.reloadWithSettings).toHaveBeenCalledTimes(2);
    expect(active.settings.fontSizePx).toBe(24);
  });

  it("切章后稳固停留在新章第 0 页，决不自动向后抢跑或跳页", async () => {
    await render();
    const active = instances[0];
    await finish(active);
    // 触发切章到第 1 章
    props = { ...props, spineIndex: 1 };
    await render();
    const nextActive = instances.find((p) => p.path === "1.xhtml") || instances[0];
    await finish(nextActive);
    // 确认当前页稳定停留在第 0 页（即人类视角的第 1 页），不自动回放翻页
    expect(nextActive.currentPage).toBe(0);
  });

  it("预加载不与切章就绪同步抢占主线程，而是在 500ms 空闲期后启动", async () => {
    await render();
    const active = instances[0];
    // 仅 finish，不推进时间
    await act(async () => { active.finish(); });
    // 切章完成瞬间，不应立刻同步创建下一个 spare 实例（抢占主线程）
    expect(instances).toHaveLength(1);
    // 推进 200ms，仍在空闲等待期中
    await act(async () => { vi.advanceTimersByTime(200); });
    expect(instances).toHaveLength(1);
    // 推进满 500ms，后台预加载正式启动
    await act(async () => { vi.advanceTimersByTime(300); });
    expect(instances).toHaveLength(2);
    expect(instances[1].path).toBe("1.xhtml");
  });

  it("seamless turns postpone near-edge preload across input/cooldown, then promote the in-flight neighbour without a second load", async () => {
    const handle = createRef<ReaderHandle>();
    props = { ...props, settings: { ...props.settings, seamlessChapterTurn: true, columnsPerView: 1 } };
    const show = () => dom.render(createElement(ReaderView, { ...props, ref: handle }));
    await show();
    const active = instances[0];
    await act(async () => { active.finish(); });
    expect(instances).toHaveLength(1);
    // P0-02: A page turn must postpone the near-edge preload deadline instead of preempting at 16ms.
    await act(async () => { vi.advanceTimersByTime(10); handle.current!.nextPage(); });
    await act(async () => { vi.advanceTimersByTime(6); });
    expect(instances).toHaveLength(1);
    // Still inside the >= 120ms post-input quiet cooldown.
    await act(async () => { vi.advanceTimersByTime(113); });
    expect(instances).toHaveLength(1);
    // Once the 120ms quiet cooldown elapses, the neighbour preload starts cleanly.
    await act(async () => { vi.advanceTimersByTime(1); });
    const next = instances[1];
    expect(next.path).toBe("1.xhtml");
    props = { ...props, spineIndex: 1, navigation: navBoundary(1, 1, false) };
    await show();
    await act(async () => { next.finish(); });
    expect(active.load).toHaveBeenCalledTimes(1);
    expect(next.load).toHaveBeenCalledTimes(1);
    // Next chapter's near-edge preload also waits for >= 120ms idle, never 16ms, and does not starve.
    await act(async () => { vi.advanceTimersByTime(16); });
    expect(instances.some(p => p.path === "2.xhtml")).toBe(false);
    await act(async () => { vi.advanceTimersByTime(104); });
    expect(instances.some(p => p.path === "2.xhtml")).toBe(true);
  });

  it("blocks neighbor preload and full-book warmup while pageMotionIdle is false, then resumes after settle + 120ms cooldown", async () => {
    const handle = createRef<ReaderHandle>();
    const longBook = {
      ...props.book,
      spine: Array.from({ length: 7 }, (_, i) => ({ idref: String(i), linear: true })),
      manifest: new Map(Array.from({ length: 7 }, (_, i) => [String(i), { href: `${i}.xhtml` }])),
    } as Book;
    const idleWindow = window as unknown as { requestIdleCallback?: unknown };
    delete idleWindow.requestIdleCallback;
    props = {
      ...props,
      book: longBook,
      spineIndex: 3,
      settings: { ...props.settings, seamlessChapterTurn: true, columnsPerView: 1 },
    };
    await dom.render(createElement(ReaderView, { ...props, ref: handle }));
    const active = instances[0];
    Object.assign(active, { pageMotionIdle: false });
    await act(async () => { active.finish(); });

    // While pageMotionIdle is false, neither neighbor preloads nor far-chapter warmup may start.
    await act(async () => { vi.advanceTimersByTime(1000); });
    expect(instances).toHaveLength(1);
    expect(props.server.textFor).not.toHaveBeenCalledWith("6.xhtml");

    // Motion settles: emits non-transient ready with pageMotionIdle = true.
    Object.assign(active, { pageMotionIdle: true });
    await act(async () => {
      (active.callbacks.onState as Function)({
        status: "ready",
        empty: false,
        pageCount: active.pageCount,
        currentPage: active.currentPage,
      });
    });

    // Respects >= 120ms quiet cooldown after settle.
    await act(async () => { vi.advanceTimersByTime(119); });
    expect(instances).toHaveLength(1);
    await act(async () => { vi.advanceTimersByTime(1); });
    expect(instances).toHaveLength(2);
    expect(instances[1].path).toBe("4.xhtml");

    // Finish the remaining live window slots; far-chapter warmup also resumes without starvation.
    for (let i = 0; i < 3; i += 1) {
      const current = instances.at(-1)!;
      await act(async () => { current.finish(); });
      await act(async () => { vi.advanceTimersByTime(150); });
    }
    expect(instances).toHaveLength(5);
    await act(async () => { instances.at(-1)!.finish(); });
    await act(async () => { vi.advanceTimersByTime(150); });
    await act(async () => { vi.advanceTimersByTime(500); });
    await act(async () => { vi.advanceTimersByTime(1); });
    expect(props.server.textFor).toHaveBeenCalledWith("6.xhtml");
  });

  it("holds adjacent preloads during an active swipe preview and resumes after release + cooldown", async () => {
    dom.animationFrames();
    const handle = createRef<ReaderHandle>();
    props = { ...props, settings: { ...props.settings, seamlessChapterTurn: true, columnsPerView: 1 } };
    await dom.render(createElement(ReaderView, { ...props, ref: handle }));
    const active = instances[0];
    await act(async () => { active.finish(); });

    // Finger starts dragging before the quiet window elapses.
    await act(async () => {
      vi.advanceTimersByTime(50);
      handle.current!.previewSwipe?.(-24);
    });
    await act(async () => { vi.advanceTimersByTime(1000); });
    expect(instances).toHaveLength(1);

    // Finger lifts: waits full >= 120ms cooldown, then preloads cleanly.
    await act(async () => { handle.current!.previewSwipe?.(null); });
    await act(async () => { vi.advanceTimersByTime(119); });
    expect(instances).toHaveLength(1);
    await act(async () => { vi.advanceTimersByTime(1); });
    expect(instances).toHaveLength(2);
    expect(instances[1].path).toBe("1.xhtml");
  });

  it("aborts in-flight fill measurement before loading a warmup iframe when user input arrives", async () => {
    const handle = createRef<ReaderHandle>();
    const longBook = {
      ...props.book,
      spine: Array.from({ length: 6 }, (_, i) => ({ idref: String(i), linear: true })),
      manifest: new Map(Array.from({ length: 6 }, (_, i) => [String(i), { href: `${i}.xhtml` }])),
    } as Book;
    const idleWindow = window as unknown as { requestIdleCallback?: unknown };
    delete idleWindow.requestIdleCallback;

    let abortedOnInput = false;
    let resolveChapterSource!: (html: string) => void;
    const readTextFor = vi.fn((path: string, signal?: AbortSignal) => {
      if (path === "4.xhtml") {
        signal?.addEventListener("abort", () => { abortedOnInput = true; }, { once: true });
        return new Promise<string>((resolve) => { resolveChapterSource = resolve; });
      }
      return Promise.resolve(`<html><body><p>${"字".repeat(700)}</p></body></html>`);
    });
    const textFor = vi.fn((path: string) => (path === "4.xhtml" ? undefined : "<html></html>"));

    props = {
      ...props,
      book: longBook,
      spineIndex: 0,
      server: {
        revokeAll: vi.fn(),
        textFor,
        readTextFor,
      } as unknown as ComponentProps<typeof ReaderView>["server"],
      settings: {
        ...props.settings,
        columnsPerView: 2,
        turnAnimation: "slide",
        seamlessChapterTurn: true,
      },
    };
    await dom.render(createElement(ReaderView, { ...props, ref: handle }));
    const active = instances.find((p) => !p.disposed && p.path === "0.xhtml")!;
    Object.defineProperties(active.callbacks.iframe, {
      clientWidth: { configurable: true, value: 800 },
      clientHeight: { configurable: true, value: 600 },
    });
    Object.assign(active, {
      chapterFillRequested: true,
      contentLeafLayout: { leadingBlankColumns: 0, contentLeafCount: 2, joinable: true },
    });
    await act(async () => { active.finish(); });
    // Complete all resident chapters in the live window [0, 1, 2, 3].
    await act(async () => { vi.advanceTimersByTime(120); });
    for (let i = 0; i < 6; i += 1) {
      const pending = instances.find((p) => !p.disposed && !p.isDisplayReady);
      if (!pending) break;
      Object.assign(pending, {
        chapterFillRequested: true,
        contentLeafLayout: { leadingBlankColumns: 0, contentLeafCount: 2, joinable: true },
      });
      await act(async () => { pending.finish(); });
      await act(async () => { vi.advanceTimersByTime(150); });
    }
    expect(instances.filter((p) => p.path === "4.xhtml")).toHaveLength(0);

    // Full-book warmup enters runFillMeasurement for chapter 4 and awaits readTextFor("4.xhtml", signal).
    await act(async () => { vi.advanceTimersByTime(500); });
    await act(async () => { vi.advanceTimersByTime(1); });
    expect(readTextFor).toHaveBeenCalledWith("4.xhtml", expect.any(AbortSignal));

    // User turns a page mid-measurement -> immediately aborts the slice and prevents warmup iframe load.
    await act(async () => { handle.current!.nextPage(); });
    expect(abortedOnInput).toBe(true);
    await act(async () => { resolveChapterSource("<html><body><p>ok</p></body></html>"); await Promise.resolve(); });
    expect(instances.filter((p) => p.path === "4.xhtml")).toHaveLength(0);
  });

  it("retries fill measurement after overlay inputPaused interrupts it, without disposing resident neighbor slots", async () => {
    const handle = createRef<ReaderHandle>();
    const longBook = {
      ...props.book,
      spine: Array.from({ length: 6 }, (_, i) => ({ idref: String(i), linear: true })),
      manifest: new Map(Array.from({ length: 6 }, (_, i) => [String(i), { href: `${i}.xhtml` }])),
    } as Book;
    const idleWindow = window as unknown as { requestIdleCallback?: unknown };
    delete idleWindow.requestIdleCallback;

    let firstSignal: AbortSignal | undefined;
    let callsFor4 = 0;
    const readTextFor = vi.fn((path: string, signal?: AbortSignal) => {
      if (path === "4.xhtml") {
        callsFor4 += 1;
        if (callsFor4 === 1) {
          firstSignal = signal;
          return new Promise<string>(() => {});
        }
        return Promise.resolve(`<html><body><p>${"字".repeat(700)}</p></body></html>`);
      }
      return Promise.resolve(`<html><body><p>${"字".repeat(700)}</p></body></html>`);
    });
    const textFor = vi.fn((path: string) => (path === "4.xhtml" ? undefined : "<html></html>"));

    props = {
      ...props,
      book: longBook,
      spineIndex: 0,
      server: {
        revokeAll: vi.fn(),
        textFor,
        readTextFor,
      } as unknown as ComponentProps<typeof ReaderView>["server"],
      settings: {
        ...props.settings,
        columnsPerView: 2,
        turnAnimation: "slide",
        seamlessChapterTurn: true,
      },
    };
    const show = () => dom.render(createElement(ReaderView, { ...props, ref: handle }));
    await show();
    const active = instances.find((p) => !p.disposed && p.path === "0.xhtml")!;
    Object.defineProperties(active.callbacks.iframe, {
      clientWidth: { configurable: true, value: 800 },
      clientHeight: { configurable: true, value: 600 },
    });
    Object.assign(active, {
      chapterFillRequested: true,
      contentLeafLayout: { leadingBlankColumns: 0, contentLeafCount: 2, joinable: true },
    });
    await act(async () => { active.finish(); });
    await act(async () => { vi.advanceTimersByTime(120); });
    for (let i = 0; i < 6; i += 1) {
      const pending = instances.find((p) => !p.disposed && !p.isDisplayReady);
      if (!pending) break;
      Object.assign(pending, {
        chapterFillRequested: true,
        contentLeafLayout: { leadingBlankColumns: 0, contentLeafCount: 2, joinable: true },
      });
      await act(async () => { pending.finish(); });
      await act(async () => { vi.advanceTimersByTime(150); });
    }
    const residentSpares = instances.filter((p) => !p.disposed && p !== active);
    expect(residentSpares.length).toBeGreaterThanOrEqual(3);

    // Fill measurement starts for chapter 4 and suspends on readTextFor("4.xhtml").
    await act(async () => { vi.advanceTimersByTime(500); });
    await act(async () => { vi.advanceTimersByTime(1); });
    expect(callsFor4).toBe(1);

    // Opening an overlay (e.g. ImageViewer) sets inputPaused=true -> aborts measurement without dropping spares.
    props = { ...props, inputPaused: true };
    await show();
    expect(firstSignal?.aborted).toBe(true);
    expect(residentSpares.every((p) => !p.disposed)).toBe(true);

    // Closing the overlay without any page turn automatically resumes and retries chapter 4.
    props = { ...props, inputPaused: false };
    await show();
    await act(async () => { vi.advanceTimersByTime(500); });
    await act(async () => { vi.advanceTimersByTime(1); });
    expect(callsFor4).toBe(2);
    expect(residentSpares.every((p) => !p.disposed)).toBe(true);
  });

  it.each([
    ["cover", null], ["cover", 3], ["slide", null], ["slide", 3],
  ] as const)("retains a preparing leaf's wheel and reuses the in-flight %s exit (right=%s)", async (turnAnimation, right) => {
    vi.stubGlobal("DOMParser", dom.window.DOMParser);
    const resize: Array<() => void> = [];
    vi.stubGlobal("ResizeObserver", class {
      constructor(callback: () => void) { resize.push(callback); }
      observe() {} disconnect() {}
    });
    const indices = [0, 1, 2, 3, 4, 5, 6];
    const exitIndex = (right ?? 2) + 1;
    const isImage = (path: string) => path === "2.xhtml" || path === `${right}.xhtml`;
    const gate = new InteractionIdleGate();
    props = {
      ...props,
      idleGate: gate,
      spineIndex: 1,
      book: { ...props.book, spine: indices.map(i => ({ idref: String(i), linear: true })),
        manifest: new Map(indices.map(i => [String(i), { href: `${i}.xhtml` }])) } as Book,
      server: { ...props.server, readTextFor: vi.fn(async (path: string) => isImage(path)
        ? '<html><body><img src="plate.jpg" /></body></html>'
        : `<html><body><p>${"字".repeat(700)}</p></body></html>`) } as unknown as typeof props.server,
      settings: { ...props.settings, columnsPerView: 2, seamlessChapterTurn: true, turnAnimation },
    };
    await render();
    const host = dom.container.querySelector<HTMLElement>(".reader-presentation-host")!;
    dom.metrics(host, { clientWidth: 1080, clientHeight: 671 });
    await act(async () => { resize.slice().forEach(callback => callback()); });
    const find = (index: number) => instances.find(p => !p.disposed && p.path === `${index}.xhtml`)!;
    const exit = find(exitIndex);
    expect(exit).toBeDefined();
    expect(exit.setBackgroundHandoff).toHaveBeenLastCalledWith(true);
    expect(exit.callbacks.backgroundIdleGate).toBe(gate);
    await finish(find(1));
    props = { ...props, spineIndex: 2, navigation: navBoundary(1, 2, false) };
    await render();
    expect(find(exitIndex)).toBe(exit);
    expect(exit.load).toHaveBeenCalledTimes(1);
    const leafReader = dom.container.querySelector('[data-role="main"] .reader-image-spread .reader')!;
    expect(leafReader.getAttribute("data-overlay-input")).toBe("true");
    const noteInput = vi.spyOn(gate, "noteInput");
    await act(async () => { expect(dispatchWheel(leafReader, 120).defaultPrevented).toBe(true); });
    expect(props.onRequestChapter).not.toHaveBeenCalled();
    expect(noteInput).not.toHaveBeenCalled();
    for (const index of right === null ? [2] : [2, right]) {
      const leaf = find(index);
      Object.assign(leaf, { pageCount: 1, spreadLayoutSnapshot: { geometry: { columns: 2, columnStep: 520 } } });
      await act(async () => {
        leaf.state = { status: "ready", empty: false, pageCount: 1, currentPage: 0, effectiveColumns: 2 } as typeof leaf.state;
        leaf.callbacks.onState?.(leaf.state as Parameters<NonNullable<ChapterPaginatorOptions["onState"]>>[0]);
        leaf.callbacks.onDisplayReady?.();
      });
    }
    // The leaf turn was retained by the spread, then consumed on readiness.
    expect(props.onRequestChapter).toHaveBeenCalledExactlyOnceWith(exitIndex, undefined);
    const ready = vi.mocked(props.onDisplayReady);
    ready.mockClear();
    const pulseCount = 12;
    await act(async () => {
      for (let pulse = 0; pulse < pulseCount; pulse++) {
        dispatchWheel(leafReader, 120);
        await vi.advanceTimersByTimeAsync(16);
      }
    });
    expect(props.onRequestChapter).toHaveBeenCalledExactlyOnceWith(exitIndex, undefined);
    expect(noteInput).toHaveBeenCalledTimes(1);
    // Host never committed the first request. The ignored pulses did not
    // extend the deadline, and expiry alone does not replay any of them.
    await act(async () => { await vi.advanceTimersByTimeAsync(LAYER_COMMIT_BUDGET_MS - pulseCount * 16); });
    expect(props.onRequestChapter).toHaveBeenCalledTimes(1);
    await act(async () => { dispatchWheel(leafReader, 120); });
    expect(props.onRequestChapter).toHaveBeenCalledTimes(2);
    expect(props.onRequestChapter).toHaveBeenLastCalledWith(exitIndex, undefined);
    props = { ...props, spineIndex: exitIndex, navigation: navBoundary(2, exitIndex, false) };
    await render();
    expect(find(exitIndex)).toBe(exit);
    expect(exit.load).toHaveBeenCalledTimes(1);
    expect(exit.setBackgroundIdleGate).toHaveBeenLastCalledWith(null);
    expect(ready).not.toHaveBeenCalled();
    noteInput.mockClear();
    readerHandoffTrace.start();
    await act(async () => {
      for (let pulse = 0; pulse < 10; pulse++) {
        dispatchWheel(host, 120);
        await vi.advanceTimersByTimeAsync(16);
      }
    });
    expect(noteInput).not.toHaveBeenCalled();
    expect(readerHandoffTrace.snapshot()).toContainEqual(expect.objectContaining({ chapter: exitIndex, surface: "host", reason: "rate-limited" }));
    exit.pageCount = 8;
    await finish(exit);
    expect(ready).toHaveBeenCalledTimes(1);
    expect(exit.currentPage).toBe(1);
    const reader = dom.container.querySelector('[data-role="main"] .reader')!;
    noteInput.mockClear();
    readerHandoffTrace.start();
    await act(async () => {
      dispatchWheel(host, 120);
      dispatchWheel(reader, 120);
      exit.callbacks.onWheelNavigate?.(1);
    });
    expect(exit.currentPage).toBe(2);
    expect(noteInput).toHaveBeenCalledTimes(1);
    expect(readerHandoffTrace.snapshot().filter(entry => entry.reason === "rate-limited").map(entry => entry.surface))
      .toEqual(["reader", "iframe"]);
    await act(async () => {
      exit.callbacks.onKeyNavigate?.(1, "ArrowRight");
      exit.callbacks.onKeyNavigate?.(1, "ArrowRight");
    });
    expect(exit.currentPage).toBe(4);
    await act(async () => { await vi.advanceTimersByTimeAsync(PAGED_WHEEL_TURN_MIN_INTERVAL_MS); });
    expect(exit.currentPage).toBe(4); // Dropped pulses never replay.
    await act(async () => { exit.callbacks.onWheelNavigate?.(1); });
    expect(exit.currentPage).toBe(5);

    props = { ...props, navigation: navExplicit(props.navigation.id + 1, props.spineIndex, CHAPTER_START_TARGET, props.navigation.explicitEpoch + 1) };
    await render();
    const afterAnchor = find(exitIndex);
    afterAnchor.currentPage = 0;
    afterAnchor.pageCount = 8;
    await act(async () => { afterAnchor.finish(); });
    await act(async () => { afterAnchor.callbacks.onWheelNavigate?.(1); });
    expect(afterAnchor.currentPage).toBe(1); // Explicit navigation resets cadence immediately.
  });

  it.each(["cover", "slide"] as const)("keeps immediate layers but skips the directional exit over media budget (%s)", async (turnAnimation) => {
    vi.stubGlobal("DOMParser", dom.window.DOMParser);
    const resize: Array<() => void> = [];
    vi.stubGlobal("ResizeObserver", class {
      constructor(callback: () => void) { resize.push(callback); }
      observe() {} disconnect() {}
    });
    const readTextFor = vi.fn(async (path: string) => path === "1.xhtml"
      ? '<html><body><img src="plate.jpg" /></body></html>'
      : `<html><body><p>${"字".repeat(700)}</p></body></html>`);
    props = { ...props,
      server: { ...props.server, readTextFor, mediaCacheBudgetExceeded: true } as unknown as typeof props.server,
      settings: { ...props.settings, columnsPerView: 2, seamlessChapterTurn: true, turnAnimation },
    };
    await render();
    dom.metrics(dom.container.querySelector<HTMLElement>(".reader-presentation-host")!, { clientWidth: 1080, clientHeight: 671 });
    await act(async () => { resize.slice().forEach(callback => callback()); });
    expect(dom.container.querySelector('[data-role="standby"] .reader-image-spread')).not.toBeNull();
    expect(instances.some(p => p.path === "2.xhtml")).toBe(false);
  });

  it("does not pace scroll-mode wheel input in the fixed-layout reader", async () => {
    props = { ...props, book: { ...props.book, fixedLayout: true }, settings: { ...props.settings, readingMode: "scroll" } };
    await render();
    const active = instances[0];
    const scrollByDelta = vi.fn();
    const scrollByViewport = vi.fn(() => true);
    Object.assign(active, { atScrollBoundary: () => false, scrollByDelta, scrollByViewport });
    await finish(active);
    const reader = dom.container.querySelector(".reader")!;
    await act(async () => {
      dispatchWheel(reader, 120);
      dispatchWheel(reader, 120);
      active.callbacks.onWheelNavigate?.(1);
      active.callbacks.onWheelNavigate?.(1);
    });
    expect(scrollByDelta.mock.calls).toEqual([[120], [120]]);
    expect(scrollByViewport.mock.calls).toEqual([[1], [1]]);
  });

  it("resets wheel cadence on same-chapter anchor jumps without restarting the chapter", async () => {
    const ref = createRef<ReaderHandle>();
    props = { ...props, settings: { ...props.settings, columnsPerView: 1, preloadNextChapter: false } };
    await dom.render(createElement(ReaderView, { ...props, ref }));
    const active = instances[0];
    active.pageCount = 8;
    await finish(active);

    const jumpToAnchor = vi.fn(() => { active.currentPage = 2; });
    const navigateWithinCurrentChapter = vi.fn(() => false);
    const navigateToSearchTarget = vi.fn<ReaderHandle["navigateToSearchTarget"]>(() => "unresolved");
    Object.assign(active, { jumpToAnchor, navigateWithinCurrentChapter, navigateToSearchTarget });
    const wheel = () => dom.run(() => active.callbacks.onWheelNavigate?.(1));

    await wheel();
    expect(active.currentPage).toBe(1);
    await dom.run(() => {
      expect(ref.current!.navigateWithinCurrentChapter({ fragment: "missing" })).toBe(false);
      expect(ref.current!.navigateToSearchTarget({ requestId: 1, kind: "search" })).toBe("unresolved");
    });
    await wheel();
    expect(active.currentPage).toBe(1); // Failed resolutions did not clear the cap.

    await dom.run(() => ref.current!.jumpToAnchor("section"));
    expect(jumpToAnchor).toHaveBeenCalledExactlyOnceWith("section");
    await wheel();
    expect(active.currentPage).toBe(3);

    navigateWithinCurrentChapter.mockImplementation(() => { active.currentPage = 0; return true; });
    await dom.run(() => { expect(ref.current!.navigateWithinCurrentChapter({ fragment: "intro" })).toBe(true); });
    await wheel();
    expect(active.currentPage).toBe(1);

    navigateToSearchTarget.mockImplementation(() => { active.currentPage = 4; return "located"; });
    await dom.run(() => { expect(ref.current!.navigateToSearchTarget({ requestId: 2, kind: "search" })).toBe("located"); });
    await wheel();
    expect(active.currentPage).toBe(5);

    await dom.run(() => { active.currentPage = 0; active.callbacks.onInternalNavigationSettled?.(); });
    await wheel();
    expect(active.currentPage).toBe(1);
    expect(active.load).toHaveBeenCalledTimes(1);
    expect(props.onRequestChapter).not.toHaveBeenCalled();
  });

  it.each([
    { preload: false, direction: 1 }, { preload: false, direction: -1 }, { preload: true, direction: 1 },
  ] as const)("accepts an immediate wheel reversal after a non-seamless paginated turn ($preload, $direction)", async ({ preload, direction }) => {
    const origin = direction === 1 ? 0 : 1;
    const destination = origin + direction;
    props = { ...props, spineIndex: origin, settings: { ...props.settings, columnsPerView: 1,
      preloadNextChapter: preload, seamlessChapterTurn: false } };
    await render();
    const active = instances[0];
    await finish(active);
    const next = preload ? instances.find(p => p.path === `${destination}.xhtml`)! : active;
    if (preload) await dom.run(() => next.finish());
    active.currentPage = direction === 1 ? active.pageCount - 1 : 0;
    const reader = dom.container.querySelector(".reader")!;
    await dom.run(() => { dispatchWheel(reader, direction * 120); });
    expect(props.onRequestChapter).toHaveBeenCalledTimes(1);

    props = { ...props, spineIndex: destination, navigation: navBoundary(1, destination, direction === -1) };
    await render();
    if (!preload) await dom.run(() => {
      next.currentPage = next.loadOptions.startAtEnd ? next.pageCount - 1 : 0;
      next.finish();
    });
    expect(next.callbacks.iframe.getAttribute("data-frame-active")).toBe("true");
    await dom.run(() => { dispatchWheel(reader, -direction * 120); });

    expect(props.onRequestChapter).toHaveBeenCalledTimes(2);
    if (direction === 1) expect(props.onRequestChapter).toHaveBeenLastCalledWith(origin, { atEnd: true });
    else expect(props.onRequestChapter).toHaveBeenLastCalledWith(origin);
  });

  it("keeps layer-seam swipe release turn, short-drag preview reset, and touchcancel intact on motionSurface", async () => {
    dom.computedStyle(() => ({ transform: "none" }));
    vi.stubGlobal("DOMParser", dom.window.DOMParser);
    const resizeCallbacks: Array<() => void> = [];
    vi.stubGlobal("ResizeObserver", class {
      constructor(callback: () => void) { resizeCallbacks.push(callback); }
      observe() {} unobserve() {} disconnect() {}
    });
    const textBook = {
      ...props.book,
      spine: [0, 1, 2, 3].map((i) => ({ idref: String(i), linear: true })),
      manifest: new Map([0, 1, 2, 3].map((i) => [String(i), { href: `${i}.xhtml` }])),
    } as Book;
    const readTextFor = vi.fn(async (path: string) =>
      path === "1.xhtml" || path === "2.xhtml"
        ? `<html><body><img src="${path}.jpg" /></body></html>`
        : `<html><body><p>${"字".repeat(700)}</p></body></html>`
    );
    const handle = createRef<ReaderHandle>();
    props = {
      ...props,
      book: textBook,
      server: {
        revokeAll: vi.fn(),
        textFor: vi.fn(() => "<html></html>"),
        readTextFor,
      } as unknown as ComponentProps<typeof ReaderView>["server"],
      settings: { ...props.settings, columnsPerView: 2, turnAnimation: "slide", seamlessChapterTurn: true },
    };
    const show = () => dom.render(createElement(ReaderView, { ...props, ref: handle }));
    await show();
    const host = dom.container.querySelector(".reader-presentation-host") as HTMLElement;
    dom.metrics(host, { clientWidth: 1080, clientHeight: 671 });
    await act(async () => { for (const callback of resizeCallbacks) callback(); });
    for (let i = 0; i < 40; i += 1) {
      await act(async () => { await vi.advanceTimersByTimeAsync(20); await Promise.resolve(); });
      if (dom.container.querySelectorAll(".reader-layer").length >= 2) break;
    }
    expect(dom.container.querySelectorAll(".reader-layer").length).toBeGreaterThanOrEqual(2);

    const animations: Array<() => void> = [];
    for (const p of instances) {
      if (p.disposed || p.path === "3.xhtml") continue; // Exercise a two-screen track; the prepared exit is still loading.
      if (p.path === "1.xhtml" || p.path === "2.xhtml") {
        p.pageCount = 1;
        Object.assign(p, { spreadLayoutSnapshot: { geometry: { columns: 2, columnStep: 520 } } });
      }
      Object.assign(p, { pageMotionIdle: true, pageProgression: "ltr", flowsVertically: false });
      await act(async () => {
        if (p.path === "1.xhtml" || p.path === "2.xhtml") {
          p.isDisplayReady = true;
          p.state = { status: "ready", empty: false, pageCount: 1, currentPage: 0, effectiveColumns: 2 } as typeof p.state;
          (p.callbacks.onState as Function)(p.state);
          (p.callbacks.onDisplayReady as Function)();
          p.complete?.();
          p.flushReadyWaiters(true);
        } else {
          p.finish();
        }
      });
    }
    for (const el of Array.from(dom.container.querySelectorAll<HTMLElement>(".reader-layer, iframe"))) {
      Object.defineProperties(el, {
        clientWidth: { configurable: true, value: 1080 },
        clientHeight: { configurable: true, value: 671 },
        animate: { configurable: true, value: () => {
          let resolve!: () => void;
          const finished = new Promise<void>((done) => { resolve = done; });
          animations.push(resolve);
          return { finished, cancel: vi.fn() };
        } },
      });
    }
    const active = instances.find((p) => !p.disposed && p.path === "0.xhtml")!;
    active.currentPage = active.pageCount - 1;
    // Enter outer layer seam from chapter 0 to pair [1, 2].
    await act(async () => { handle.current!.nextPage(); });
    expect(host.dataset.chapterSeam).toBe("next");
    expect(handle.current!.pageMotionIdle?.()).toBe(false);

    const surface = dom.container.querySelector(".reader-seam-input") as HTMLElement;
    const dispatchTouch = (type: "touchstart" | "touchmove" | "touchend" | "touchcancel", x: number, y: number) => {
      const event = new (dom.window as unknown as { Event: typeof Event }).Event(type, { bubbles: true, cancelable: true });
      const touch = { clientX: x, clientY: y, screenX: x, screenY: y };
      Object.defineProperty(event, "touches", { value: type === "touchend" || type === "touchcancel" ? [] : [touch] });
      Object.defineProperty(event, "changedTouches", { value: [touch] });
      surface.dispatchEvent(event);
    };

    // Opposite-direction catch + short drag bounce-back: onPreview(null) still runs after onGestureEnd and animates back without freezing.
    const animCountBeforeShort = animations.length;
    await act(async () => {
      dispatchTouch("touchstart", 300, 200);
      dispatchTouch("touchmove", 320, 200);
      dispatchTouch("touchmove", 285, 200);
      dispatchTouch("touchend", 285, 200);
    });
    expect(animations.length).toBeGreaterThan(animCountBeforeShort);

    // Full left swipe (300 -> 180) on the layer seam: touchend must NOT drop onNext turn after onGestureEnd.
    const animCountBeforeSwipe = animations.length;
    await act(async () => {
      dispatchTouch("touchstart", 300, 200);
      dispatchTouch("touchmove", 180, 200);
      dispatchTouch("touchend", 180, 200);
    });
    expect(animations.length).toBeGreaterThan(animCountBeforeSwipe);

    // Settle the seam animations -> lands on chapter 1 cleanly.
    await act(async () => { animations.splice(0).forEach((done) => done()); });
    expect(props.onRequestChapter).toHaveBeenCalledWith(1, undefined);

    // Touch cancel also releases any layer-gesture hold cleanly.
    await act(async () => {
      dispatchTouch("touchstart", 300, 200);
      dispatchTouch("touchcancel", 300, 200);
    });
  });

  it("shares InteractionIdleGate with usePanelPaintWarmup so reader inputPaused immediately yields mid-batch", async () => {
    dom.animationFrames(16);
    const gate = new InteractionIdleGate();
    const idleBatches: PanelWarmBatch[] = [["reading"]];
    let warmupApi!: ReturnType<typeof usePanelPaintWarmup>;
    const Host = (p: { readerProps: ComponentProps<typeof ReaderView> }) => {
      warmupApi = usePanelPaintWarmup(true, idleBatches, gate);
      return createElement(ReaderView, { ...p.readerProps, idleGate: gate });
    };
    try {
      await dom.render(createElement(Host, { readerProps: props }));
      await act(async () => { instances[0].finish(); });
      await act(async () => { vi.advanceTimersByTime(PANEL_WARM_IDLE_DELAY_MS); });
      expect(warmupApi.warming("reading")).toBe(true);

      // Opening ImageViewer sets inputPaused=true on ReaderView -> immediately yields the active panel warmup batch.
      await dom.render(createElement(Host, { readerProps: { ...props, inputPaused: true } }));
      expect(warmupApi.warming("reading")).toBe(false);
      await act(async () => { vi.advanceTimersByTime(PANEL_WARM_IDLE_DELAY_MS * 3); });
      expect(warmupApi.warming("reading")).toBe(false);

      // Closing ImageViewer resumes panel warmup after quiet delay.
      await dom.render(createElement(Host, { readerProps: { ...props, inputPaused: false } }));
      await act(async () => { vi.advanceTimersByTime(PANEL_WARM_IDLE_DELAY_MS); });
      expect(warmupApi.warming("reading")).toBe(true);
    } finally {
      gate.dispose();
    }
  });

  it("keeps pageMotionIdle true when fallback startSlideTurn finishes synchronously (from === to)", async () => {
    const handle = createRef<ReaderHandle>();
    props = { ...props, settings: { ...props.settings, preloadNextChapter: false, turnAnimation: "slide" } };
    await dom.render(createElement(ReaderView, { ...props, ref: handle }));
    const active = instances[0];
    await act(async () => { active.finish(); });

    // Equal endpoints make animateValue() finish synchronously inside startSlideTurn.
    vi.spyOn(active, "planPagedTurn").mockReturnValue({ kind: "page", page: 1, from: 100, to: 100 });
    const setPageSpy = vi.spyOn(active, "setPage");
    await act(async () => { handle.current!.nextPage(); });

    expect(setPageSpy).toHaveBeenCalledWith(1, { userInitiated: true });
    expect(handle.current!.pageMotionIdle?.()).toBe(true);
  });

  it("在预加载空闲等待期内再次切章，会自动取消旧预加载任务", async () => {
    await render();
    const active = instances[0];
    await act(async () => { active.finish(); });
    expect(instances).toHaveLength(1);
    // 在 500ms 倒计时内，用户再次切章到第 2 章
    props = { ...props, spineIndex: 2 };
    await render();
    // 推进 500ms，不应启动第 1 章的旧预加载
    await act(async () => { vi.advanceTimersByTime(500); });
    const paths = instances.map((p) => p.path);
    expect(paths).not.toContain("1.xhtml");
  });


  it("切书释放旧活缓存，旧后台 ready 不再发布", async () => {
    await render();
    const active = instances[0];
    await finish(active);
    const oldSpare = instances[1];
    const onDisplayReady = props.onDisplayReady as ReturnType<typeof vi.fn>;
    const readyCalls = onDisplayReady.mock.calls.length;

    const nextBook = {
      ...props.book,
      opfPath: "book2.opf",
      spine: [0, 1, 2].map((i) => ({ idref: String(i), linear: true })),
      manifest: new Map([0, 1, 2].map((i) => [String(i), { href: `b2/${i}.xhtml` }])),
    } as Book;
    props = { ...props, book: nextBook };
    await render();

    expect(active.disposed).toBe(true);
    expect(oldSpare.disposed).toBe(true);
    await act(async () => { oldSpare.finish(); });
    // 旧任务的 display-ready 回调即使晚到也不能发布新书活动章 ready。
    expect(onDisplayReady.mock.calls.length).toBe(readyCalls);
  });

  it("五章活缓存补齐后才串行使用临时测量槽，临时 ready 不发布为活动章", async () => {
    const longBook = {
      ...props.book,
      spine: Array.from({ length: 7 }, (_, i) => ({ idref: String(i), linear: true })),
      manifest: new Map(Array.from({ length: 7 }, (_, i) => [String(i), { href: `${i}.xhtml` }])),
    } as Book;
    const onDisplayReady = vi.fn();
    // 统一验证无 requestIdleCallback 时的帧后小任务退避；有原生 rIC 的开发环境不走此测试路径。
    const idleWindow = window as unknown as { requestIdleCallback?: unknown };
    delete idleWindow.requestIdleCallback;
    props = { ...props, book: longBook, spineIndex: 3, onDisplayReady };
    await render();
    const active = instances[0];

    await act(async () => { active.finish(); });
    // 活动章 ready 后先等空闲 500ms，再按 next、prev、next2、prev2 补齐四个近邻。
    expect(instances).toHaveLength(1);
    await act(async () => { vi.advanceTimersByTime(500); });
    const spareOrder = [instances[1].path];
    for (let i = 0; i < 3; i += 1) {
      const current = instances.at(-1)!;
      await act(async () => { current.finish(); });
      await act(async () => { vi.advanceTimersByTime(150); });
      spareOrder.push(instances.at(-1)!.path);
    }
    expect(spareOrder).toEqual(["4.xhtml", "2.xhtml", "5.xhtml", "1.xhtml"]);
    expect(instances).toHaveLength(5);
    const readyCalls = onDisplayReady.mock.calls.length;

    // 最后一个近邻 finish 后，空闲调度只进入远章轻量资源准备；
    // 不再创建第六个完整排版 iframe，也不写无人消费的页数摘要。
    await act(async () => { instances.at(-1)!.finish(); });
    await act(async () => { vi.advanceTimersByTime(150); });
    await act(async () => { vi.advanceTimersByTime(500); });
    await act(async () => { vi.advanceTimersByTime(1); });
    expect(instances).toHaveLength(5);
    expect(props.server.textFor).toHaveBeenCalledWith("6.xhtml");
    expect(onDisplayReady.mock.calls.length).toBe(readyCalls);
  });

  it("普通翻页不销毁在途的近邻预载，空闲后也不重复创建同一章", async () => {
    const ref = createRef<ReaderHandle>();
    await dom.render(createElement(ReaderView, { ...props, ref }));
    const active = instances[0];
    await finish(active);
    // 第一个近邻已进入后台完整排版，但尚未 finish/发布。
    expect(instances).toHaveLength(2);
    const inFlight = instances[1];
    expect(inFlight.path).toBe("1.xhtml");

    await act(async () => { ref.current?.nextPage(); });
    // 普通输入只打断远章准备；在途的近邻目标保留，避免翻到章末时重新排版。
    expect(inFlight.disposed).toBe(false);
    expect(instances[0].disposed).toBe(false);

    await act(async () => { vi.advanceTimersByTime(500); });
    expect(instances.filter((p) => p.path === "1.xhtml" && !p.disposed)).toEqual([inFlight]);
  });

  it("末章空内容也发布 display-ready，不把 loading 留到永远", async () => {
    props = { ...props, settings: { ...props.settings, preloadNextChapter: false } };
    await render();
    const active = instances[0];
    props = { ...props, spineIndex: 3 };
    await render();
    await act(async () => { active.finishEmpty(); });
    expect(props.onDisplayReady).toHaveBeenCalled();
    expect(props.onRequestChapter).not.toHaveBeenCalled();
  });

  it("把不可变恢复 ticket 传入 load 并原样上报", async () => {
    const ticket = { session: 7, request: 11, chapterPath: "0.xhtml" };
    const onRestoreResult = vi.fn();
    props = {
      ...props,
      navigation: navExplicit(1, 0, {
        kind: "anchor",
        readingAnchor: {
          index: -1,
          ratio: 0.4,
          anchorTextOffset: 12,
          anchorTextSnippet: "正文",
          mediaAnchor: null,
        },
        fallbackPage: null,
        alignment: "context",
      }),
      restoreTicket: ticket,
      onRestoreResult,
    };
    await render();
    const active = instances[0];
    expect(active.loadOptions.restoreTicket).toEqual(ticket);
    expect(active.loadOptions.reportRestore).toBe(true);

    active.restoreHandler?.({ located: false, ticket, loadSeq: 1 });
    await act(async () => {});
    expect(onRestoreResult).toHaveBeenCalledWith({
      chapterPath: "0.xhtml",
      located: false,
      ticket,
    });
  });

  it("只把分页器真实用户提交回调及其来源 ticket 转发给宿主", async () => {
    const ticket = { session: 8, request: 12, chapterPath: "0.xhtml" };
    const onUserReadingPositionChange = vi.fn();
    props = { ...props, restoreTicket: ticket, onUserReadingPositionChange };
    await render();
    const active = instances[0];
    expect(active.loadOptions.restoreTicket).toEqual(ticket);
    expect(active.userCommitHandler).toBeTypeOf("function");

    await act(async () => { active.userCommitHandler?.(); });
    expect(onUserReadingPositionChange).toHaveBeenCalledWith(ticket);

    // 普通 ready / display-ready 页号变化不会重新推断成用户提交。
    await finish(active);
    expect(onUserReadingPositionChange).toHaveBeenCalledTimes(1);
  });

  it("StrictMode 双重挂载下，携带 startAtEnd 进入新挂载分页视图仍定位到章末", async () => {
    props = {
      ...props,
      spineIndex: 3,
      navigation: navBoundary(1, 3, true),
      settings: { ...props.settings, preloadNextChapter: false },
    };
    await dom.render(createElement(StrictMode, null, createElement(ReaderView, props)));
    const live = instances.filter((p) => !p.disposed);
    expect(live).toHaveLength(1);
    expect(live[0].loadOptions.startAtEnd).toBe(true);
  });

  it("彩页双页回翻后再跳跨章书签（全新挂载 PagedReaderView）绝不误走 startAtEnd 落章尾", async () => {
    vi.stubGlobal("DOMParser", dom.window.DOMParser);
    const resizeCallbacks: Array<() => void> = [];
    vi.stubGlobal("ResizeObserver", class {
      constructor(callback: () => void) { resizeCallbacks.push(callback); }
      observe() {}
      disconnect() {}
    });
    const readTextFor = vi.fn(async (path: string) =>
      path === "0.xhtml" || path === "1.xhtml" || path === "2.xhtml" || path === "3.xhtml"
        ? '<html><body><img src="color.jpg" /></body></html>'
        : `<html><body><p>${"正文段落。".repeat(300)}</p></body></html>`,
    );
    const wideBook = {
      version: 3,
      opfPath: "book.opf",
      fixedLayout: false,
      spine: [0, 1, 2, 3, 4, 5].map((i) => ({ idref: String(i), linear: true })),
      manifest: new Map([0, 1, 2, 3, 4, 5].map((i) => [String(i), { href: `${i}.xhtml` }])),
    } as Book;
    props = {
      ...props,
      book: wideBook,
      server: { ...props.server, readTextFor } as unknown as typeof props.server,
      spineIndex: 2,
      navigation: navBoundary(1, 2, false),
      settings: { ...props.settings, columnsPerView: 2, preloadNextChapter: true, seamlessChapterTurn: true, turnAnimation: "slide" },
    };
    await render();
    dom.metrics(dom.container.querySelector<HTMLElement>(".reader-presentation-host")!, { clientWidth: 1280, clientHeight: 800 });
    await act(async () => { resizeCallbacks.slice().forEach((cb) => cb()); });
    await act(async () => { await Promise.resolve(); });

    // Step 1: Turn backward from color pair (2,3) into earlier color pair (0,1) with boundary/end.
    props = { ...props, spineIndex: 1, navigation: navBoundary(2, 1, true) };
    await render();

    // Step 2: Click a bookmark in distant text chapter 5 (mounts a fresh PagedReaderView).
    const bookmarkAnchor = { index: 10, ratio: 0.45, anchorTextOffset: 420, anchorTextSnippet: "书签锚点", mediaAnchor: null };
    props = {
      ...props,
      spineIndex: 5,
      navigation: navExplicit(3, 5, {
        kind: "anchor",
        readingAnchor: bookmarkAnchor,
        fallbackPage: 6,
        alignment: "reading-line",
      }, 1),
    };
    await render();

    const ch5 = instances.filter((p) => !p.disposed && p.path === "5.xhtml").at(-1)!;
    expect(ch5).toBeDefined();
    expect(ch5.loadOptions.startAtEnd).toBe(false);
    expect((ch5.loadOptions as { readingAnchor?: unknown }).readingAnchor).toEqual(bookmarkAnchor);
  });

  it("backward trackChain/landTrack keeps the landed chapter at its prepared last page", async () => {
    const handle = createRef<ReaderHandle>();
    props = {
      ...props,
      spineIndex: 1,
      settings: { ...props.settings, columnsPerView: 1, turnAnimation: "slide", seamlessChapterTurn: true, preloadNextChapter: true },
    };
    await dom.render(createElement(ReaderView, { ...props, ref: handle }));
    const active = instances[0];
    await finish(active);
    const next = instances.find((p) => p.path === "2.xhtml")!;
    await finish(next);
    const prev = instances.find((p) => p.path === "0.xhtml")!;
    await finish(prev);
    prev.pageCount = 3;
    prev.setPage(2);
    await act(async () => { prev.finish(); });

    let landed: boolean | undefined;
    await act(async () => {
      landed = handle.current?.landTrack?.(0);
    });
    expect(landed).toBe(true);
    expect(prev.currentPage).toBe(2);
  });

  it("keeps the 80ms cadence across a chapter commit without a separate line-mode or reversal lock", async () => {
    props = { ...props, settings: { ...props.settings, columnsPerView: 1, turnAnimation: "slide", seamlessChapterTurn: true } };
    const handle = createRef<ReaderHandle>();
    const renderReader = () => dom.render(createElement(ReaderView, { ...props, ref: handle }));
    await renderReader();
    const active = instances[0];
    await finish(active);
    for (let i = 0; i < 20 && !instances.some((p) => p.path === "1.xhtml"); i++) {
      await act(async () => { await vi.advanceTimersByTimeAsync(50); });
    }
    const next = instances.find((p) => p.path === "1.xhtml")!;
    next.pageCount = 4;
    await finish(next);
    const animations: Array<() => void> = [];
    for (const p of instances) {
      Object.assign(p, {
        pageMotionIdle: true,
        pageProgression: "ltr",
        flowsVertically: false,
        pageMotionAvailable: true,
        motionTurn: vi.fn((dir: 1 | -1) => {
          const target = p.currentPage + dir;
          if (target < 0 || target >= p.pageCount) return "chapter";
          p.currentPage = target;
          return "moving";
        }),
      });
      Object.defineProperties(p.callbacks.iframe, {
        clientWidth: { configurable: true, value: 800 },
        clientHeight: { configurable: true, value: 600 },
        animate: { configurable: true, value: () => {
          let resolve!: () => void;
          const finished = new Promise<void>((done) => { resolve = done; });
          animations.push(resolve);
          return { finished, cancel: vi.fn(), currentTime: 0, playbackRate: 1, effect: { getComputedTiming: () => ({ endTime: 280 }) }, updatePlaybackRate: vi.fn() };
        } },
      });
    }
    active.currentPage = active.pageCount - 1;
    // Wheel triggers seamless cross-chapter slide.
    const reader = dom.container.querySelector(".reader") as HTMLElement;
    await act(async () => { dispatchWheel(reader, 100); });
    expect(animations.length).toBeGreaterThanOrEqual(2);
    // Complete seam and promote chapter 1.
    await act(async () => { animations.splice(0).forEach((done) => done()); });
    expect(props.onRequestChapter).toHaveBeenCalledWith(1);
    props = { ...props, spineIndex: 1, navigation: navBoundary(1, 1, false) };
    await renderReader();
    expect(next.currentPage).toBe(0);
    await act(async () => { dispatchWheel(reader, 3, 1); });
    expect(next.currentPage).toBe(0);
    await act(async () => { await vi.advanceTimersByTimeAsync(PAGED_WHEEL_TURN_MIN_INTERVAL_MS); });
    // Line mode (3 lines = 84px) is accepted at the cadence boundary.
    await act(async () => { dispatchWheel(reader, 3, 1); });
    expect(next.currentPage).toBe(1);
    // Immediately reverse with wheel (0ms — no 250ms reverse lockout!).
    await act(async () => { dispatchWheel(reader, -100); });
    expect(next.currentPage).toBe(0);
  });

  it("shares the host cadence with .reader-seam-input and turns back immediately", async () => {
    // Simulate mid-slide transform (-300px) so reverse wheel interrupts at 300px and animates back to 0px.
    dom.computedStyle(() => ({ transform: "matrix(1, 0, 0, 1, -300, 0)" }));
    vi.stubGlobal("DOMMatrixReadOnly", class {
      m41: number;
      constructor(value: string) {
        this.m41 = Number(/matrix\([^,]+,[^,]+,[^,]+,[^,]+,\s*([-\d.e]+)/.exec(value)?.[1] ?? 0);
      }
    });
    vi.stubGlobal("DOMParser", dom.window.DOMParser);
    const resizeCallbacks: Array<() => void> = [];
    vi.stubGlobal("ResizeObserver", class {
      constructor(callback: () => void) { resizeCallbacks.push(callback); }
      observe() {} unobserve() {} disconnect() {}
    });
    const textBook = {
      ...props.book,
      spine: [0, 1, 2, 3].map((i) => ({ idref: String(i), linear: true })),
      manifest: new Map([0, 1, 2, 3].map((i) => [String(i), { href: `${i}.xhtml` }])),
    } as Book;
    const readTextFor = vi.fn(async (path: string) =>
      path === "1.xhtml" || path === "2.xhtml"
        ? `<html><body><img src="${path}.jpg" /></body></html>`
        : `<html><body><p>${"字".repeat(700)}</p></body></html>`
    );
    const handle = createRef<ReaderHandle>();
    props = {
      ...props,
      book: textBook,
      server: {
        revokeAll: vi.fn(),
        textFor: vi.fn(() => "<html></html>"),
        readTextFor,
      } as unknown as ComponentProps<typeof ReaderView>["server"],
      settings: { ...props.settings, columnsPerView: 2, turnAnimation: "slide", seamlessChapterTurn: true },
    };
    await dom.render(createElement(ReaderView, { ...props, ref: handle }));
    const host = dom.container.querySelector(".reader-presentation-host") as HTMLElement;
    dom.metrics(host, { clientWidth: 1080, clientHeight: 671 });
    await act(async () => { for (const callback of resizeCallbacks) callback(); });
    for (let i = 0; i < 40; i += 1) {
      await act(async () => { await vi.advanceTimersByTimeAsync(20); await Promise.resolve(); });
      if (dom.container.querySelectorAll(".reader-layer").length >= 2) break;
    }
    const animations: Array<() => void> = [];
    for (const p of instances) {
      if (p.disposed) continue;
      if (p.path === "1.xhtml" || p.path === "2.xhtml") {
        p.pageCount = 1;
        Object.assign(p, { spreadLayoutSnapshot: { geometry: { columns: 2, columnStep: 520 } } });
      }
      Object.assign(p, { pageMotionIdle: true, pageProgression: "ltr", flowsVertically: false });
      await act(async () => {
        if (p.path === "1.xhtml" || p.path === "2.xhtml") {
          p.isDisplayReady = true;
          p.state = { status: "ready", empty: false, pageCount: 1, currentPage: 0, effectiveColumns: 2 } as typeof p.state;
          (p.callbacks.onState as Function)(p.state);
          (p.callbacks.onDisplayReady as Function)();
          p.complete?.();
          p.flushReadyWaiters(true);
        } else {
          p.finish();
        }
      });
    }
    for (const el of Array.from(dom.container.querySelectorAll<HTMLElement>(".reader-layer, iframe"))) {
      Object.defineProperties(el, {
        clientWidth: { configurable: true, value: 1080 },
        clientHeight: { configurable: true, value: 671 },
        animate: { configurable: true, value: () => {
          let resolve!: () => void;
          const finished = new Promise<void>((done) => { resolve = done; });
          animations.push(resolve);
          return { finished, cancel: vi.fn(), currentTime: 10, playbackRate: 1, effect: { getComputedTiming: () => ({ endTime: 280 }) }, updatePlaybackRate: vi.fn() };
        } },
      });
    }
    const active = instances.find((p) => !p.disposed && p.path === "0.xhtml")!;
    active.currentPage = active.pageCount - 1;
    await act(async () => { dispatchWheel(host, 120); });
    expect(host.dataset.chapterSeam).toBe("next");

    const surface = dom.container.querySelector(".reader-seam-input") as HTMLElement;
    const animBefore = animations.length;
    readerHandoffTrace.start();
    await act(async () => { dispatchWheel(surface, 120); });
    expect(readerHandoffTrace.snapshot()).toContainEqual(expect.objectContaining({ surface: "motion", reason: "rate-limited" }));
    await act(async () => { expect(dispatchWheel(surface, -120).defaultPrevented).toBe(true); });
    // Reverse wheel on .reader-seam-input retargets back to chapter 0 instead of dropping the event.
    expect(animations.length).toBeGreaterThan(animBefore);
    await act(async () => { animations.splice(0).forEach((done) => done()); });
    expect(props.onRequestChapter).not.toHaveBeenCalled();
    expect(host.dataset.chapterSeam).toBeUndefined();
  });

  it("recovers from an uncommitted landed seam via watchdog instead of deadlocking wheel/turns", async () => {
    props = { ...props, settings: { ...props.settings, columnsPerView: 1, turnAnimation: "slide", seamlessChapterTurn: true } };
    const handle = createRef<ReaderHandle>();
    await dom.render(createElement(ReaderView, { ...props, ref: handle }));
    const active = instances[0];
    await finish(active);
    for (let i = 0; i < 20 && !instances.some((p) => p.path === "1.xhtml"); i++) {
      await act(async () => { await vi.advanceTimersByTimeAsync(50); });
    }
    const next = instances.find((p) => p.path === "1.xhtml")!;
    await finish(next);
    const animations: Array<() => void> = [];
    for (const p of instances) {
      Object.assign(p, { pageMotionIdle: true, pageProgression: "ltr", flowsVertically: false });
      Object.defineProperties(p.callbacks.iframe, {
        clientWidth: { configurable: true, value: 800 },
        clientHeight: { configurable: true, value: 600 },
        animate: { configurable: true, value: () => {
          let resolve!: () => void;
          const finished = new Promise<void>((done) => { resolve = done; });
          animations.push(resolve);
          return { finished, cancel: vi.fn() };
        } },
      });
    }
    active.currentPage = active.pageCount - 1;
    await act(async () => { handle.current!.nextPage(); });
    await act(async () => { animations.splice(0).forEach((done) => done()); });
    expect(props.onRequestChapter).toHaveBeenCalledTimes(1);
    const reader = dom.container.querySelector(".reader") as HTMLElement;
    expect(reader.dataset.chapterSeam).toBe("next");
    // Host never updates spineIndex -> 1200ms watchdog recovers cleanly so future turns work.
    await act(async () => { vi.advanceTimersByTime(1200); });
    expect(reader.dataset.chapterSeam).toBeUndefined();
    expect(next.callbacks.iframe.style.pointerEvents).not.toBe("none");
    await act(async () => { handle.current!.nextPage(); });
    expect(animations.length).toBeGreaterThanOrEqual(2);
  });

  it("prewarms the immediate neighbour offscreen when approaching edge and scopes data-seam-member to moving frames", async () => {
    props = { ...props, settings: { ...props.settings, columnsPerView: 1, turnAnimation: "slide", seamlessChapterTurn: true } };
    const handle = createRef<ReaderHandle>();
    const renderReader = () => dom.render(createElement(ReaderView, { ...props, ref: handle }));
    await renderReader();
    const active = instances[0];
    Object.defineProperties(active.callbacks.iframe, {
      clientWidth: { configurable: true, value: 800 },
      clientHeight: { configurable: true, value: 600 },
    });
    Object.assign(active, { pageMotionIdle: true, pageProgression: "ltr", flowsVertically: false });
    await finish(active);
    for (let i = 0; i < 20 && !instances.some((p) => p.path === "1.xhtml"); i++) {
      await act(async () => { await vi.advanceTimersByTimeAsync(50); });
    }
    const next = instances.find((p) => p.path === "1.xhtml")!;
    Object.defineProperties(next.callbacks.iframe, {
      clientWidth: { configurable: true, value: 800 },
      clientHeight: { configurable: true, value: 600 },
    });
    Object.assign(next, { pageMotionIdle: true, pageProgression: "ltr", flowsVertically: false });
    await finish(next);
    // Active chapter has 2 pages (at page 0 => remaining = 1 <= 2, approaching edge).
    const reader = dom.container.querySelector(".reader") as HTMLElement;
    expect(reader.dataset.seamPrewarm).toBe("true");
    expect(next.callbacks.iframe.dataset.seamPrewarm).toBe("true");
    expect(next.callbacks.iframe.style.visibility).toBe("visible");
    expect(next.callbacks.iframe.style.transform).toBe("translate3d(800px, 0, 0)");

    // Starting the seam hands off directly into data-seam-member on only the moving frames.
    const animations: Array<() => void> = [];
    for (const p of instances) {
      Object.defineProperties(p.callbacks.iframe, {
        animate: { configurable: true, value: () => {
          let resolve!: () => void;
          const finished = new Promise<void>((done) => { resolve = done; });
          animations.push(resolve);
          return { finished, cancel: vi.fn() };
        } },
      });
    }
    active.currentPage = active.pageCount - 1;
    await act(async () => { handle.current!.nextPage(); });
    expect(reader.dataset.seamPrewarm).toBeUndefined();
    expect(active.callbacks.iframe.dataset.seamMember).toBe("true");
    expect(next.callbacks.iframe.dataset.seamMember).toBe("true");
    const frames = Array.from(reader.querySelectorAll("iframe"));
    expect(frames.every(el => el.getAttribute("sandbox") === "allow-same-origin")).toBe(true);
    const idleFrames = frames.filter((el) => el !== active.callbacks.iframe && el !== next.callbacks.iframe);
    expect(idleFrames.every((el) => el.dataset.seamMember === undefined)).toBe(true);
    await act(async () => { animations.splice(0).forEach((done) => done()); });
    props = { ...props, spineIndex: 1, navigation: navBoundary(1, 1, false) };
    await renderReader();
    expect(active.callbacks.iframe.dataset.seamMember).toBeUndefined();
    expect(next.callbacks.iframe.dataset.seamMember).toBeUndefined();
    expect(next.callbacks.iframe.dataset.seamPrewarm).toBeUndefined();
  });

  it("does not mount a duplicate paged-run layer or double-load the next chapter on ordinary 2-column novels", async () => {
    vi.stubGlobal("DOMParser", dom.window.DOMParser);
    const resizeCallbacks: Array<() => void> = [];
    vi.stubGlobal("ResizeObserver", class {
      constructor(callback: () => void) { resizeCallbacks.push(callback); }
      observe() {} unobserve() {} disconnect() {}
    });
    props = {
      ...props,
      settings: { ...props.settings, columnsPerView: 2, turnAnimation: "slide", seamlessChapterTurn: true },
    };
    await render();
    const host = dom.container.querySelector(".reader-presentation-host") as HTMLElement;
    dom.metrics(host, { clientWidth: 1080, clientHeight: 671 });
    await act(async () => { for (const callback of resizeCallbacks) callback(); });
    const active = instances.find((p) => !p.disposed && p.path === "0.xhtml")!;
    Object.defineProperties(active.callbacks.iframe, {
      clientWidth: { configurable: true, value: 1080 },
      clientHeight: { configurable: true, value: 671 },
    });
    Object.assign(active, {
      chapterFillRequested: true,
      contentLeafLayout: { leadingBlankColumns: 0, contentLeafCount: 8, joinable: true },
    });
    await finish(active);
    for (let i = 0; i < 20; i += 1) {
      await act(async () => { await vi.advanceTimersByTimeAsync(50); await Promise.resolve(); });
    }
    expect(dom.container.querySelectorAll(".reader-layer")).toHaveLength(1);
    const chapter1Loads = instances.filter((p) => !p.disposed && p.path === "1.xhtml");
    expect(chapter1Loads.length).toBeLessThanOrEqual(1);
  });

  it("skips full-book warmup iframe crawling when opening deep in a book (>8 unmeasured predecessors)", async () => {
    const deepBook = {
      ...props.book,
      spine: Array.from({ length: 16 }, (_, i) => ({ idref: String(i), linear: true })),
      manifest: new Map(Array.from({ length: 16 }, (_, i) => [String(i), { href: `${i}.xhtml` }])),
    } as Book;
    const idleWindow = window as unknown as { requestIdleCallback?: unknown };
    delete idleWindow.requestIdleCallback;
    const readTextFor = vi.fn(async () => `<html><body><p>${"字".repeat(700)}</p></body></html>`);
    props = {
      ...props,
      book: deepBook,
      spineIndex: 12,
      server: {
        revokeAll: vi.fn(),
        textFor: vi.fn(() => "<html></html>"),
        readTextFor,
      } as unknown as ComponentProps<typeof ReaderView>["server"],
      settings: { ...props.settings, columnsPerView: 2, turnAnimation: "slide", seamlessChapterTurn: true },
    };
    await render();
    const active = instances.find((p) => !p.disposed && p.path === "12.xhtml")!;
    Object.defineProperties(active.callbacks.iframe, {
      clientWidth: { configurable: true, value: 800 },
      clientHeight: { configurable: true, value: 600 },
    });
    Object.assign(active, {
      chapterFillRequested: true,
      contentLeafLayout: { leadingBlankColumns: 0, contentLeafCount: 4, joinable: true },
    });
    await act(async () => { active.finish(); });
    await act(async () => { vi.advanceTimersByTime(120); });
    for (let i = 0; i < 6; i += 1) {
      const pending = instances.find((p) => !p.disposed && !p.isDisplayReady);
      if (!pending) break;
      Object.assign(pending, {
        chapterFillRequested: true,
        contentLeafLayout: { leadingBlankColumns: 0, contentLeafCount: 4, joinable: true },
      });
      await act(async () => { pending.finish(); });
      await act(async () => { vi.advanceTimersByTime(150); });
    }
    await act(async () => { vi.advanceTimersByTime(2000); });
    // Chapter 0 must NEVER be loaded into warmupIframe after jumping directly to chapter 12.
    expect(instances.some((p) => p.path === "0.xhtml")).toBe(false);
  });

});
