import { parseHTML } from "linkedom";
import { afterEach, describe, expect, it, vi } from "vitest";
import type { Book } from "../core/types";
import type { ChapterPaginator } from "../render/paginator";
import { DEFAULT_SETTINGS } from "../render/settings";
import { ChapterFillCoordinator, type PaginatorSlot } from "./chapterFillCoordinator";
import { ChapterTrack } from "./chapterTrack";
import { JoinedSpreads } from "./joinedSpreads";

function fixture() {
  const { document } = parseHTML("<html><body></body></html>");
  const book = {
    fixedLayout: false, opfPath: "book.opf",
    spine: [0, 1, 2, 3].map(i => ({ idref: String(i), linear: true })),
    manifest: new Map([0, 1, 2, 3].map(i => [String(i), { href: `${i}.xhtml` }])),
  } as Book;
  const settings = { ...DEFAULT_SETTINGS, readingMode: "paginated", columnsPerView: 2, turnAnimation: "slide",
    preloadNextChapter: true, seamlessChapterTurn: true } as const;
  const slot = (index: number, count: number, leading: 0 | 1, currentPage: number): PaginatorSlot => {
    const iframe = document.createElement("iframe") as unknown as HTMLIFrameElement;
    Object.defineProperties(iframe, { clientWidth: { value: 1000 }, clientHeight: { value: 700 } });
    const pageCount = Math.ceil((count + leading) / 2);
    const path = `${index}.xhtml`;
    const paginator = {
      currentPage, pageCount, getCurrentPath: () => path, isDisplayReady: true,
      pageMotionIdle: true, pageMotionAvailable: true, pageProgression: "ltr",
      contentLeafLayout: { contentLeafCount: count, leadingBlankColumns: leading, joinable: true },
      chapterFillRequested: true, readerLeadingColumns: leading, spreadLaneSplitX: () => 500,
      setMotionCompanions: vi.fn(), setMotionWindowForeground: vi.fn(), setRouteLinksToHost: vi.fn(),
      setNotes: vi.fn(), closeForNavigation: vi.fn(), clearTextSelection: vi.fn(),
      motionTurn: vi.fn(() => "moving"), motionBeginDrag: vi.fn(() => 4), motionDrag: vi.fn(), motionRelease: vi.fn(() => true),
      setPage(page: number) { this.currentPage = page; },
    };
    return {
      path, iframe, spineIndex: index, paginator: paginator as unknown as ChapterPaginator, frame: "primary",
      ready: true, generation: 1, renderSettings: settings, restoreTicket: null, fillAsked: leading,
      state: { status: "ready", pageCount, currentPage, empty: false, mode: "paginated", effectiveColumns: 2 },
    };
  };
  const active = slot(1, 3, 0, 1);
  const next = slot(2, 2, 1, 0);
  const last = slot(3, 7, 1, 0);
  let isolated: boolean | undefined = true;
  const fill = new ChapterFillCoordinator({
    book, settings, projection: null, active, spares: [next, last], motion: settings.turnAnimation,
    kind: index => index === 0 ? (isolated ? "isolated" : undefined) : "ordinary",
    resolveKind: async () => { isolated = true; return "isolated"; },
    neighbor: (index, direction) => index + direction, onLeaves: vi.fn(),
  });
  const host = {
    active, fill, container: document.body as unknown as HTMLElement, seamActive: false,
    notes: () => [], releaseInput: vi.fn(), claim: vi.fn(), changed: vi.fn(), moving: vi.fn(), nextInput: () => 1,
    request: vi.fn(), restore: vi.fn(), load: vi.fn(async () => {}), replay: vi.fn(),
  };
  return { active, next, last, host, joins: new JoinedSpreads(host), fill, unclassify: () => { isolated = undefined; } };
}

afterEach(() => vi.useRealTimers());

describe("joined spread ownership", () => {
  it("excludes a shared edge from whole-screen tracks and hands a parked frame back without a stale offset", () => {
    const { active, next, fill, host } = fixture();
    const track = new ChapterTrack({ fill, container: host.container, eligible: () => true });
    expect(track.beside(active, 1)).toBeNull();
    track.park(active, 1);
    expect(next.iframe.dataset.seamPrewarm).toBeUndefined();
    Object.assign(active.paginator!, { contentLeafLayout: { contentLeafCount: 4, leadingBlankColumns: 0, joinable: true } });
    Object.assign(next.paginator!, { readerLeadingColumns: 0 });
    fill.index()!.record(fill.index()!.layoutKey, 1, { contentLeafCount: 4, joinable: true });
    track.park(active, 1);
    expect(next.iframe.style.transform).toBe("translate3d(1000px, 0, 0)");
    track.claim(next);
    expect(next.iframe.dataset.seamPrewarm).toBeUndefined();
    expect(next.iframe.style.getPropertyValue("transform")).toBe("");
    expect(next.iframe.style.getPropertyValue("pointer-events")).toBe("");
  });

  it("uses the scroll-based slide for the same clipped pair if the compositor window is unavailable", () => {
    vi.useFakeTimers();
    const { joins, next, active, host } = fixture();
    const preview = vi.fn();
    Object.assign(next.paginator!, {
      pageMotionAvailable: false, pagedSlideFrame: () => ({ from: 0, to: 1000, page: 1 }), previewPagedScroll: preview,
    });
    joins.sync();
    expect(joins.start(1)).toBe(true);
    joins.drag(1, -250);
    expect(preview).toHaveBeenLastCalledWith(250);
    expect(active.iframe.dataset.joinCompanion).toBe("true");
    joins.turn(1);
    vi.advanceTimersByTime(700);
    expect(preview).toHaveBeenLastCalledWith(1000);
    expect(host.request).toHaveBeenCalledExactlyOnceWith(2, 1);
    expect(next.paginator!.motionTurn).not.toHaveBeenCalled();
    joins.end();
  });

  it("hands a short chapter both of its companions before the first motion, and rolls back a reversal", () => {
    const { active, next, last, host, joins } = fixture();
    joins.sync();
    expect(joins.live(next)).toBe(true);
    expect(joins.start(1)).toBe(true);
    joins.turn(1);
    expect(next.paginator!.setMotionCompanions).toHaveBeenLastCalledWith([
      { element: active.iframe, page: 0 }, { element: last.iframe, page: 1 },
    ]);
    expect(joins.live(next)).toBe(false);
    expect(active.iframe.dataset.joinCompanion).toBe("true");
    expect(next.iframe.dataset.joinOwner).toBe("true");
    joins.turn(-1);
    joins.settled(next, 0);
    expect(joins.live(next)).toBe(true);
    expect(next.paginator!.setRouteLinksToHost).toHaveBeenLastCalledWith(true);
    expect(last.iframe.dataset.joinCompanion).toBeUndefined();
    expect(host.request).not.toHaveBeenCalled();
  });

  it("keeps the drag ticket with the owner even when release and cancellation arrive together", async () => {
    vi.useFakeTimers();
    const { active, next, joins, host } = fixture();
    joins.sync();
    joins.start(1);
    expect(joins.drag(1, -315)).toBe(true);
    expect(next.paginator!.motionDrag).toHaveBeenCalledWith(4, -315);
    joins.cancelDrag();
    joins.turn(1);
    await Promise.resolve();
    expect(next.paginator!.motionRelease).toHaveBeenCalledExactlyOnceWith(4, 1, expect.any(Number));
    joins.settled(next, 1);
    expect(host.request).toHaveBeenCalledWith(2, 1);
    expect(joins.landed).toBe(next);
    joins.turn(-1);
    expect(joins.end()).toBe(-1);
    expect(active.iframe.dataset.joinCompanion).toBeUndefined();
    expect(joins.live(next)).toBe(true);
  });

  it("repairs the first forward fill after backtracking beside a not-yet-classified image group", async () => {
    const { active, next, fill, unclassify } = fixture();
    unclassify();
    Object.assign(next.paginator!, { readerLeadingColumns: 0,
      contentLeafLayout: { leadingBlankColumns: 0, contentLeafCount: 2, joinable: true } });
    next.fillAsked = 0;
    expect(fill.optionFor(2)?.leadingBlankColumns).toBe(0);
    const load = vi.fn(async () => {
      expect(fill.optionFor(2)?.leadingBlankColumns).toBe(1);
      Object.assign(next.paginator!, { readerLeadingColumns: 1,
        contentLeafLayout: { leadingBlankColumns: 1, contentLeafCount: 2, joinable: true } });
    });
    await fill.prepare(active, 2, new AbortController().signal, load);
    expect(load).toHaveBeenCalledExactlyOnceWith(next);
    expect(fill.attachment(active, 1)?.slot).toBe(next);
  });

  it("does not detach or reset a moving companion on background completions", () => {
    const { active, next, joins } = fixture();
    Object.assign(active.paginator!, { pageMotionIdle: false, currentPage: 0 });
    joins.beforeStep(1);
    expect(joins.owns(next)).toBe(true);
    expect(joins.live(next)).toBe(false);
    joins.sync();
    joins.beforeStep(1);
    expect(active.paginator!.setMotionCompanions).toHaveBeenCalledOnce();
  });
});
