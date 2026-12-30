import { describe, expect, it } from "vitest";
import type { Book } from "../core/types";
import type { ChapterPaginator } from "../render/paginator";
import { DEFAULT_SETTINGS } from "../render/settings";
import { ChapterFillCoordinator, type PaginatorSlot } from "./chapterFillCoordinator";

function makeBook(): Book {
  return {
    id: "vert-book",
    title: "縦書きテスト",
    creator: "著者",
    opfPath: "content.opf",
    opfDir: "",
    pageProgression: "rtl",
    fixedLayout: false,
    manifest: new Map([
      ["c0", { id: "c0", href: "ch0.xhtml", mediaType: "application/xhtml+xml" }],
      ["c1", { id: "c1", href: "ch1.xhtml", mediaType: "application/xhtml+xml" }],
    ]),
    spine: [
      { idref: "c0", linear: true },
      { idref: "c1", linear: true },
    ],
  } as unknown as Book;
}

function makeSlot(
  spineIndex: number,
  opts: { flowsVertically: boolean; pageProgression: "rtl" | "ltr" },
): PaginatorSlot {
  const settings = { ...DEFAULT_SETTINGS, columnsPerView: 2 as const, preloadNextChapter: true, seamlessChapterTurn: true };
  return {
    frame: spineIndex === 0 ? "primary" : "secondary",
    iframe: { clientWidth: 1205, clientHeight: 753 } as HTMLIFrameElement,
    paginator: {
      isDisplayReady: true,
      flowsVertically: opts.flowsVertically,
      pageProgression: opts.pageProgression,
      chapterFillRequested: true,
      readerLeadingColumns: 0,
      pageCount: 4,
      currentPage: 0,
      contentLeafLayout: null,
      displayLeafLayout: null,
      getCurrentPath: () => `ch${spineIndex}.xhtml`,
    } as unknown as ChapterPaginator,
    path: `ch${spineIndex}.xhtml`,
    spineIndex,
    state: { status: "ready", pageCount: 4, currentPage: 0, empty: false, mode: "paginated", effectiveColumns: 2, leafRange: null },
    ready: true,
    generation: 1,
    renderSettings: settings,
    restoreTicket: null,
  };
}

describe("ChapterFillCoordinator vertical seam support", () => {
  it("allows whole-screen ChapterSeam beside() for matching vertical progression while keeping mid-spread attachment() disabled", () => {
    const active = makeSlot(0, { flowsVertically: true, pageProgression: "rtl" });
    const spare = makeSlot(1, { flowsVertically: true, pageProgression: "rtl" });
    const settings = active.renderSettings;
    const coord = new ChapterFillCoordinator({
      book: makeBook(),
      settings,
      projection: null,
      active,
      spares: [spare],
      motion: "slide",
      neighbor: (idx, dir) => idx + dir,
      onLeaves: () => {},
    });

    expect(coord.beside(active, 1)).toBe(spare);
    expect(coord.matches(spare)).toBe(true);
    expect(coord.attachment(active, 1)).toBeNull();
  });

  it("rejects beside() when adjacent chapters have mismatched pageProgression", () => {
    const active = makeSlot(0, { flowsVertically: true, pageProgression: "rtl" });
    const mismatched = makeSlot(1, { flowsVertically: false, pageProgression: "ltr" });
    const coord = new ChapterFillCoordinator({
      book: makeBook(),
      settings: active.renderSettings,
      projection: null,
      active,
      spares: [mismatched],
      motion: "slide",
      neighbor: (idx, dir) => idx + dir,
      onLeaves: () => {},
    });

    expect(coord.beside(active, 1)).toBeNull();
  });

  it("enables joined spreads for slide and curl only, keeping flip/cover/none disabled", () => {
    const active = makeSlot(0, { flowsVertically: false, pageProgression: "ltr" });
    const makeCoord = (motion: "slide" | "curl" | "flip" | "cover" | "none") =>
      new ChapterFillCoordinator({
        book: makeBook(),
        settings: active.renderSettings,
        projection: null,
        active,
        spares: [],
        motion,
        neighbor: (idx, dir) => idx + dir,
        onLeaves: () => {},
      });

    expect(makeCoord("slide").enabled).toBe(true);
    expect(makeCoord("curl").enabled).toBe(true);
    expect(makeCoord("flip").enabled).toBe(false);
    expect(makeCoord("cover").enabled).toBe(false);
    expect(makeCoord("none").enabled).toBe(false);
  });
});
