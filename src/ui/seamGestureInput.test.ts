import { createElement, createRef, forwardRef, useEffect, useImperativeHandle } from "react";
import { describe, expect, it, vi } from "vitest";
import { parseHTML } from "linkedom";
import type { Book } from "../core/types";
import type { ChapterPaginatorOptions, ChapterState, LoadOptions } from "../render/paginator";
import { DEFAULT_SETTINGS, type ReaderSettings } from "../render/settings";
import { installPagedSwipe } from "../render/pagedSwipe";
import { createReactDomHarness } from "../test/reactDomHarness";
import { createInitialNavigationCommand } from "../features/reader-navigation/navigationCommand";
import { ChapterSeam } from "./chapterSeam";
import { SeamGestureInput } from "./seamGestureInput";
import { ImageSpreadReaderView } from "./ImageSpreadReaderView";
import type { BoundarySwipePreview, ReaderHandle, ReaderViewProps } from "./ReaderView";

const mockPaginators = vi.hoisted(() => [] as MinimalMockPaginator[]);
class MinimalMockPaginator {
  disposed = false;
  currentPage = 0;
  pageCount = 1;
  pageMotionAvailable = false;
  pageMotionIdle = true;
  state: ChapterState = { status: "ready", pageCount: 1, currentPage: 0, empty: false } as ChapterState;
  settings: ReaderSettings;
  callbacks: ChapterPaginatorOptions;
  constructor(options: ChapterPaginatorOptions) {
    this.settings = options.settings;
    this.callbacks = options;
    mockPaginators.push(this);
  }
  load = vi.fn(async (_path: string, options: LoadOptions = {}) => {
    if (options.settings) this.settings = options.settings;
    this.callbacks.onState(this.state);
    this.callbacks.onDisplayReady?.();
  });
  setRestoreResultHandler() {}
  setUserCommitHandler() {}
  setNotes() {}
  setEndText() {}
  setBackgroundIdleGate() {}
  setBackgroundHandoff() {}
  closeForNavigation() {}
  clearSearchHighlight() {}
  resetWheelAccumulator() {}
  getStateSnapshot() { return this.state; }
  getCurrentPath() { return "0.xhtml"; }
  setPage(page: number) { this.currentPage = page; }
  pagedSlideFrame() { return null; }
  previewPagedScroll() {}
  planPagedTurn(direction: 1 | -1, hasAdjacentChapter: boolean) {
    return hasAdjacentChapter
      ? { kind: "chapter" as const, direction, fromPage: this.currentPage }
      : { kind: "book-edge" as const, page: this.currentPage };
  }
  dispose() { this.disposed = true; }
}
vi.mock("../render/paginator", () => ({
  ChapterPaginator: class { constructor(options: ChapterPaginatorOptions) { return new MinimalMockPaginator(options); } },
}));
import { PagedReaderView } from "./readerView/PagedReaderView";

function setup(progression: "ltr" | "rtl" = "ltr") {
  const runs: Array<() => void> = [];
  const styles = new Map<string, string>();
  const speed = vi.fn();
  const element = () => ({
    style: { setProperty: (key: string, value: string) => styles.set(key, value), removeProperty: () => {} },
    ownerDocument: { defaultView: { getComputedStyle: () => ({ transform: "none" }) } },
    animate: () => {
      let finish!: () => void;
      const finished = new Promise<void>((resolve) => { finish = resolve; });
      runs.push(finish);
      return {
        finished,
        cancel() {},
        currentTime: 20,
        playbackRate: 1,
        effect: { getComputedTiming: () => ({ endTime: 260 }) },
        updatePlaybackRate: speed,
      };
    },
  }) as unknown as HTMLElement;
  const settled = vi.fn();
  const seam = new ChapterSeam({ direction: 1, current: element(), neighbor: element(), width: 800,
    progression, touch: true, onSettled: settled, onFault: (error) => { throw error; } });
  let live: { seam: ChapterSeam; landed: boolean; pending: 1 | -1 | null } | null = { seam, landed: false, pending: null };
  const pending = vi.fn((direction: 1 | -1 | null) => { if (live) live.pending = direction; });
  const previewCurrent = vi.fn();
  const turnCurrent = vi.fn();
  const input = new SeamGestureInput({ live: () => live, progression: () => progression, pending, previewCurrent, turnCurrent });
  const finish = async () => { runs.forEach(run => run()); await Promise.resolve(); await Promise.resolve(); };
  return { input, seam, settled, pending, previewCurrent, turnCurrent, speed, finish, styles,
    land: () => { live!.landed = true; },
    promote: () => { seam.dispose(); live = null; input.promoted(); },
  };
}

describe("continuous seam input", () => {
  it("shares commands across leaves, queues one extra turn and lets a reverse catch replace it", async () => {
    const h = setup();
    expect(h.input.turn(1)).toBe("moving");
    expect(h.input.turn(1)).toBe("moving");
    expect(h.pending).toHaveBeenLastCalledWith(1);
    h.input.preview(100); // New finger catches the moving reader, instead of a disabled incoming leaf.
    expect(h.pending).toHaveBeenLastCalledWith(null);
    h.input.preview(null);
    h.input.turn(-1);
    await h.finish();
    expect(h.settled).toHaveBeenLastCalledWith(false);
    expect(h.turnCurrent).not.toHaveBeenCalled();
  });

  it("keeps a surface gesture alive when the reader is promoted between touchstart and touchmove", async () => {
    const h = setup();
    const { document } = parseHTML('<html><body><div id="input"></div></body></html>');
    const surface = document.getElementById("input")!;
    Object.defineProperty(Object.getPrototypeOf(surface.style), "getPropertyPriority", { value: () => "", configurable: true });
    const cleanup = installPagedSwipe(surface, {
      shouldIgnore: () => false, onNext: () => h.input.turn(1), onPrev: () => h.input.turn(-1),
      onPreview: dx => h.input.preview(dx),
    });
    const touch = (type: string, x: number) => {
      const event = new document.defaultView!.Event(type, { bubbles: true, cancelable: true });
      const point = { screenX: x, screenY: 100 };
      Object.defineProperties(event, { touches: { value: type === "touchend" ? [] : [point] }, changedTouches: { value: [point] } });
      surface.dispatchEvent(event);
    };
    h.input.turn(1);
    touch("touchstart", 400);
    await h.finish();
    h.land();
    h.promote();
    touch("touchmove", 320);
    touch("touchend", 300);
    // installPagedSwipe tapers deadzone to 0 by 24px so rawDx = -80 maps 1:1 to previewDx = -80.
    expect(h.previewCurrent).toHaveBeenCalledWith(-80);
    expect(h.turnCurrent).toHaveBeenCalledExactlyOnceWith(1);
    cleanup();
  });

  it("carries a handoff preview and cancels an unclaimed release without reviving the old seam", async () => {
    const h = setup();
    h.input.preview(-70);
    h.input.preview(null); // microtask spring-back is pending
    h.input.cancel();
    h.land();
    h.input.preview(90);
    h.promote();
    await Promise.resolve();
    expect(h.previewCurrent).toHaveBeenLastCalledWith(90);
    expect(h.settled).not.toHaveBeenCalled();
    expect(h.turnCurrent).not.toHaveBeenCalled();
  });

  it("withdraws a reserved turn on the opposite command instead of reversing the motion (A→B→C, back = B)", async () => {
    const h = setup();
    expect(h.input.turn(1)).toBe("moving");
    expect(h.input.turn(1)).toBe("moving");
    expect(h.pending).toHaveBeenLastCalledWith(1);
    expect(h.input.turn(-1)).toBe("moving");
    expect(h.pending).toHaveBeenLastCalledWith(null);
    await h.finish();
    expect(h.settled).toHaveBeenLastCalledWith(true);
    // A further opposite command now really reverses toward the current screen.
    h.land();
    h.input.turn(1);
    expect(h.pending).toHaveBeenLastCalledWith(1);
    h.input.turn(-1);
    expect(h.pending).toHaveBeenLastCalledWith(null);
  });

  it.each([
    { progression: "ltr" as const, sameDx: -60, oppositeDx: 80 },
    { progression: "rtl" as const, sameDx: 60, oppositeDx: -80 },
  ])("expedites settling and carries preview on same-direction flick without beginDrag, hands off on promoted(), and interrupts on opposite ($progression)", async ({ progression, sameDx, oppositeDx }) => {
    const h = setup(progression);
    const beginDrag = vi.spyOn(h.seam, "beginDrag");
    expect(h.input.turn(1)).toBe("moving");
    h.input.preview(sameDx);
    expect(beginDrag).not.toHaveBeenCalled();
    expect(h.speed).toHaveBeenCalled();
    await h.finish();
    expect(h.settled).toHaveBeenCalledWith(true);
    h.land();
    h.promote();
    expect(h.previewCurrent).toHaveBeenCalledExactlyOnceWith(sameDx);

    // Cancelled same-direction flick must not leak carriedPreview into promotion.
    const cancelled = setup(progression);
    const cancelledBegin = vi.spyOn(cancelled.seam, "beginDrag");
    cancelled.input.turn(1);
    cancelled.input.preview(sameDx);
    cancelled.input.preview(null);
    expect(cancelledBegin).not.toHaveBeenCalled();
    await cancelled.finish();
    cancelled.land();
    cancelled.promote();
    expect(cancelled.previewCurrent).not.toHaveBeenCalled();

    // Explicit opposite-direction drag still interrupts via beginDrag(-1).
    const reverse = setup(progression);
    const reverseBegin = vi.spyOn(reverse.seam, "beginDrag");
    reverse.input.turn(1);
    reverse.input.preview(oppositeDx);
    expect(reverseBegin).toHaveBeenCalledExactlyOnceWith(-1);
    expect(reverse.speed).not.toHaveBeenCalled();
  });
});

describe("mode-isolated cold swipe preview and image-leaf iframe slimming", () => {
  it.each(["flip", "curl"] as const)("suppresses cold swipe translate and capsule text in ImageSpreadReaderView for %s and clears stale slide state on mode switch", async (mode) => {
    const dom = createReactDomHarness();
    const previews = new Map<number, NonNullable<ReaderViewProps["onBoundarySwipePreview"]>>();
    const LeafPage = forwardRef<ReaderHandle, ReaderViewProps>(function LeafPage(props, ref) {
      previews.set(props.spineIndex, props.onBoundarySwipePreview!);
      useImperativeHandle(ref, () => ({ spreadLeafLayout: () => ({ columnStep: 800 }) }) as unknown as ReaderHandle, []);
      useEffect(() => {
        props.onPageState({ status: "ready", pageCount: 1, currentPage: 0, empty: false, effectiveColumns: 2 } as ChapterState);
        props.onDisplayReady(null);
      }, []);
      return createElement("div", { className: "reader" }, createElement("iframe"));
    });
    const baseProps = {
      book: { spine: [0, 1, 2].map((id) => ({ idref: String(id), linear: true })) } as Book,
      spineIndex: 0,
      spread: { left: 0, right: 1 },
      settings: { ...DEFAULT_SETTINGS, columnsPerView: 2 as const, turnAnimation: mode },
      userFonts: [],
      notes: [],
      navigation: createInitialNavigationCommand(0),
      onRequestChapter: vi.fn(),
      onPageState: vi.fn(),
      onDisplayReady: vi.fn(),
      onUnsupported: vi.fn(),
      Page: LeafPage,
      server: {} as ReaderViewProps["server"],
      onIssues: vi.fn(),
      onInternalLink: vi.fn(),
      onBeforeInternalNavigate: vi.fn(),
      onInternalNavigationSettled: vi.fn(),
      onExternalLink: vi.fn(),
      onFootnote: vi.fn(),
      onFootnoteClose: vi.fn(),
    };
    const preview: BoundarySwipePreview = { offset: -48, opacity: 1, direction: "next", ready: true, text: "Next chapter" };
    try {
      await dom.render(createElement(ImageSpreadReaderView, baseProps));
      const surface = dom.container.querySelector<HTMLElement>(".reader-image-spread-pages")!;
      const hint = dom.container.querySelector<HTMLElement>(".reader-image-spread-hint")!;
      const secondShift = dom.container.querySelector<HTMLElement>("[data-image-chapter='1'] .reader-image-leaf-shift")!;
      expect(secondShift.style.transform).toBe("translateX(800px)");

      await dom.run(() => previews.get(0)!(preview));
      expect(surface.style.translate).toBe("");
      expect(surface.classList.contains("is-dragging")).toBe(false);
      expect(hint.style.opacity).toBe("0");
      expect(hint.textContent).toBe("");
      expect(secondShift.style.transform).toBe("translateX(800px)");

      // Active slide preview is immediately cleared when switching turnAnimation to flip/curl.
      await dom.render(createElement(ImageSpreadReaderView, {
        ...baseProps,
        settings: { ...baseProps.settings, turnAnimation: "slide" },
      }));
      await dom.run(() => previews.get(0)!(preview));
      expect(surface.style.translate).toBe("-48px 0");
      expect(surface.classList.contains("is-dragging")).toBe(true);
      expect(hint.textContent).toBe("Next chapter");

      await dom.render(createElement(ImageSpreadReaderView, {
        ...baseProps,
        settings: { ...baseProps.settings, turnAnimation: mode },
      }));
      expect(surface.style.translate).toBe("");
      expect(surface.classList.contains("is-dragging")).toBe(false);
      expect(hint.style.opacity).toBe("0");
      expect(hint.textContent).toBe("");
      expect(secondShift.style.transform).toBe("translateX(800px)");
    } finally {
      await dom.dispose();
    }
  });

  it.each(["flip", "curl"] as const)("never emits cold swipe capsule or offset in PagedReaderView for %s and omits secondary standby iframe on leafSlot", async (mode) => {
    mockPaginators.length = 0;
    const dom = createReactDomHarness();
    const ref = createRef<ReaderHandle>();
    const onRequestChapter = vi.fn();
    const onBoundarySwipePreview = vi.fn();
    const book = {
      version: 3,
      opfPath: "book.opf",
      fixedLayout: false,
      spine: [0, 1].map((id) => ({ idref: String(id), linear: true })),
      manifest: new Map([[ "0", { href: "0.xhtml" } ], [ "1", { href: "1.xhtml" } ]]),
    } as Book;
    const baseProps: ReaderViewProps = {
      book,
      server: { revokeAll: vi.fn(), textFor: vi.fn(() => "<html></html>") } as unknown as ReaderViewProps["server"],
      settings: { ...DEFAULT_SETTINGS, preloadNextChapter: false, turnAnimation: mode },
      userFonts: [],
      notes: [],
      spineIndex: 0,
      navigation: createInitialNavigationCommand(0),
      onPageState: vi.fn(),
      onDisplayReady: vi.fn(),
      onRequestChapter,
      onIssues: vi.fn(),
      onInternalLink: vi.fn(),
      onBeforeInternalNavigate: vi.fn(),
      onInternalNavigationSettled: vi.fn(),
      onExternalLink: vi.fn(),
      onFootnote: vi.fn(),
      onFootnoteClose: vi.fn(),
    };
    try {
      await dom.render(createElement(PagedReaderView, { ...baseProps, ref }));
      const main = dom.container.querySelector<HTMLElement>(".reader")!;
      const hint = dom.container.querySelector<HTMLElement>(".reader-swipe-hint")!;
      // Normal PagedReaderView keeps primary + secondary overlay standby iframes.
      expect(dom.container.querySelectorAll("iframe")).toHaveLength(2);

      await dom.run(() => ref.current!.previewSwipe!(-60));
      expect(main.style.getPropertyValue("--reader-swipe-offset")).toBe("");
      expect(main.classList.contains("reader-swipe-dragging")).toBe(false);
      expect(main.dataset.swipeDirection).toBeUndefined();
      expect(hint.textContent).toBe("");

      // Commit + turn still proceeds normally without cold swipe preview.
      await dom.run(() => {
        ref.current!.commitSwipePreview!(-60, -0.5);
        ref.current!.nextPage();
      });
      expect(onRequestChapter).toHaveBeenCalledExactlyOnceWith(1);

      // Image-spread leaf omits the unused secondary overlay standby iframe and never emits non-null preview.
      await dom.render(createElement(PagedReaderView, {
        ...baseProps,
        ref,
        leafSlot: { side: "left", shift: 0 },
        onBoundarySwipePreview,
      }));
      expect(dom.container.querySelectorAll("iframe")).toHaveLength(1);
      onBoundarySwipePreview.mockClear();
      await dom.run(() => ref.current!.previewSwipe!(-60));
      expect(onBoundarySwipePreview).toHaveBeenCalledWith(null);
      expect(onBoundarySwipePreview.mock.calls.every(([arg]) => arg === null)).toBe(true);
    } finally {
      await dom.dispose();
    }
  });
});
