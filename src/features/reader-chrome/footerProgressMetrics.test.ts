import { createElement } from "react";
import { afterEach, describe, expect, it, vi } from "vitest";
import { createReactDomHarness } from "../../test/reactDomHarness";
import type { ChapterCountCollection } from "../../ui/chapterCounts";
import { ReadingProgressStore } from "../reader-runtime/readingProgressStore";
import { WhisperFooter } from "../../ui/WhisperFooter";
import { ReaderReadingSettings } from "../../ui/ReadingSettings";
import {
  resetFooterProgressDisplayCache,
  setFooterProgressDisplay,
} from "./footerProgressDisplay";
import {
  buildDensityLayoutKey,
  computeFooterRemainingMetrics,
  computeLaterChaptersRemaining,
  createDensityTracker,
  estimateBaselineCharsPerPage,
  formatCharCount,
  isCjkBook,
  recordChapterDensitySample,
  resolveCharsPerPage,
} from "./footerProgressMetrics";

function makeCounts(values: Array<number | null>, linear?: boolean[]): ChapterCountCollection {
  const mask = linear ?? values.map(() => true);
  return {
    generation: 1,
    linear: mask,
    counts: values.map((value) => (value === null ? { value: null, source: "unknown" } : { value, source: "estimated" })),
  };
}

afterEach(() => {
  resetFooterProgressDisplayCache();
  try { localStorage.clear(); } catch { /* ignore */ }
});

describe("C2 dynamic-density page & char remaining metrics", () => {
  it("calibrates unbiased full-page capacity using (pages - 0.5) and ignores short/cover chapters", () => {
    const key = buildDensityLayoutKey({
      bookKey: "book-1",
      fontSize: 18,
      lineHeight: 1.75,
      margin: 24,
      fontFamily: "serif",
      effectiveColumns: 1,
      viewportWidth: 1280,
      viewportHeight: 800,
    });
    let tracker = createDensityTracker();

    // 1-page cover (120 chars) and 1-page preface (500 chars) must NOT pollute density.
    tracker = recordChapterDensitySample(tracker, key, 0, 120, 1);
    tracker = recordChapterDensitySample(tracker, key, 1, 500, 1);
    expect(tracker.samples.size).toBe(0);

    // 2-page prose chapter with 900 chars -> effective pages = 1.5 -> K = 600 chars/page.
    tracker = recordChapterDensitySample(tracker, key, 2, 900, 2);
    expect(tracker.samples.size).toBe(1);
    expect(resolveCharsPerPage(tracker, 500)).toBeCloseTo(600, 6);

    // Revisiting chapter 2 with same stats is a no-op (reference preserved).
    const same = recordChapterDensitySample(tracker, key, 2, 900, 2);
    expect(same).toBe(tracker);

    // C2 per-chapter ceil on future chapters: 5700 -> 10 pages, 900 -> 2 pages.
    const counts = makeCounts([120, 500, 900, 5700, 900]);
    const later = computeLaterChaptersRemaining(counts, 2, resolveCharsPerPage(tracker, 500), tracker.samples);
    expect(later).toEqual({ complete: true, chars: 6600, pages: 12, exactPages: false });

    // Changing fontSize yields a different layoutKey and resets prior samples cleanly.
    const biggerFontKey = buildDensityLayoutKey({
      bookKey: "book-1",
      fontSize: 22,
      lineHeight: 1.75,
      margin: 24,
      fontFamily: "serif",
      effectiveColumns: 1,
      viewportWidth: 1280,
      viewportHeight: 800,
    });
    const reset = recordChapterDensitySample(tracker, biggerFontKey, 2, 900, 3);
    expect(reset.layoutKey).toBe(biggerFontKey);
    expect(reset.samples.size).toBe(1);
    expect(resolveCharsPerPage(reset, 500)).toBeCloseTo(360, 6);
  });

  it("uses exact measured pages for visited future chapters and marks exactPages when all are measured", () => {
    const key = "k";
    let tracker = createDensityTracker(key);
    tracker = recordChapterDensitySample(tracker, key, 0, 5700, 10);
    tracker = recordChapterDensitySample(tracker, key, 1, 3300, 6);
    const counts = makeCounts([5700, 3300]);
    const later = computeLaterChaptersRemaining(counts, 0, resolveCharsPerPage(tracker, 500), tracker.samples);
    expect(later).toEqual({ complete: true, chars: 3300, pages: 6, exactPages: true });
  });

  it("computes remaining pages and chars across paginated single, spread, scroll, PDF, comic, and incomplete states", () => {
    const counts = makeCounts([0, 6000, 12000, 6000], [false, true, true, true]);
    const later = computeLaterChaptersRemaining(counts, 1, 600);
    expect(later).toEqual({ complete: true, chars: 18000, pages: 30, exactPages: false });

    // Spread mode (leafRange 3–4 of 10): 6 leaves left in ch, 36 leaves left in book.
    const spread = computeFooterRemainingMetrics({
      readingMode: "paginated",
      currentPage: 1,
      pageCount: 5,
      leafRange: { first: 3, last: 4, total: 10 },
      scrollProgress: 0,
      atEnd: false,
      currentChapterChars: 6000,
      charsPerPage: 600,
      later,
    });
    expect(spread).toEqual({
      chapterRemainingPages: 6,
      bookRemainingPages: 36,
      bookPagesExact: false,
      physicalPage: null,
      chapterRemainingChars: 3600,
      bookRemainingChars: 21600,
    });

    // Scroll mode (40% through 6000-char chapter -> 3600 chars left -> ceil(3600/600)=6 pages + 30 = 36).
    const scroll = computeFooterRemainingMetrics({
      readingMode: "scroll",
      currentPage: 0,
      pageCount: 1,
      leafRange: null,
      scrollProgress: 0.4,
      atEnd: false,
      currentChapterChars: 6000,
      charsPerPage: 600,
      later,
    });
    expect(scroll.chapterRemainingPages).toBeNull();
    expect(scroll.chapterRemainingChars).toBe(3600);
    expect(scroll.bookRemainingChars).toBe(21600);
    expect(scroll.bookRemainingPages).toBe(36);

    // Incomplete background scan: chapter metrics still show, book metrics stay null.
    const incompleteLater = computeLaterChaptersRemaining(makeCounts([6000, null]), 0, 600);
    const partial = computeFooterRemainingMetrics({
      readingMode: "paginated",
      currentPage: 2,
      pageCount: 10,
      leafRange: null,
      scrollProgress: 0,
      atEnd: false,
      currentChapterChars: 6000,
      charsPerPage: 600,
      later: incompleteLater,
    });
    expect(partial.chapterRemainingPages).toBe(7);
    expect(partial.chapterRemainingChars).toBe(4200);
    expect(partial.bookRemainingPages).toBeNull();
    expect(partial.bookRemainingChars).toBeNull();

    // PDF physical pages.
    const pdf = computeFooterRemainingMetrics({
      readingMode: "paginated",
      currentPage: 0,
      pageCount: 1,
      leafRange: null,
      scrollProgress: 0,
      atEnd: false,
      currentChapterChars: null,
      charsPerPage: 500,
      later,
      isPdf: true,
      linearChapter: 42,
      linearTotal: 310,
    });
    expect(pdf.physicalPage).toEqual({ current: 42, total: 310 });
    expect(pdf.bookRemainingPages).toBe(268);
    expect(pdf.bookPagesExact).toBe(true);
    expect(pdf.bookRemainingChars).toBeNull();

    // Comic physical pages.
    const comic = computeFooterRemainingMetrics({
      readingMode: "paginated",
      currentPage: 9,
      pageCount: 100,
      leafRange: null,
      scrollProgress: 0,
      atEnd: false,
      currentChapterChars: null,
      charsPerPage: 500,
      later,
      isComic: true,
    });
    expect(comic.physicalPage).toEqual({ current: 10, total: 100 });
    expect(comic.bookRemainingPages).toBe(90);
    expect(comic.bookPagesExact).toBe(true);
  });

  it("scales baseline density cleanly with font size and script, and formats char counts per locale", () => {
    const smallFont = estimateBaselineCharsPerPage({
      fontSize: 16, lineHeight: 1.7, margin: 24, effectiveColumns: 1, viewportWidth: 1000, viewportHeight: 800, cjk: true,
    });
    const largeFont = estimateBaselineCharsPerPage({
      fontSize: 24, lineHeight: 1.7, margin: 24, effectiveColumns: 1, viewportWidth: 1000, viewportHeight: 800, cjk: true,
    });
    expect(smallFont).toBeGreaterThan(largeFont);
    expect(isCjkBook("zh-CN", "Book")).toBe(true);
    expect(isCjkBook("en-US", "红楼梦")).toBe(false);
    expect(isCjkBook("", "红楼梦")).toBe(true);

    expect(formatCharCount(0, "zh-CN")).toBe("0 字");
    expect(formatCharCount(620, "zh-CN")).toBe("620 字");
    expect(formatCharCount(1800, "zh-CN")).toBe("1.8 千字");
    expect(formatCharCount(2000, "zh-CN")).toBe("2 千字");
    expect(formatCharCount(84200, "zh-CN")).toBe("8.4 万字");
    expect(formatCharCount(84200, "zh-TW")).toBe("8.4 萬字");
    expect(formatCharCount(84200, "en")).toBe("84.2k");
  });

  it("cycles footer progress modes on click and stays in sync with ReadingSettings", async () => {
    const dom = createReactDomHarness();
    const store = new ReadingProgressStore();
    store.resetSession(1, { progressPct: 20, chapterLabel: "第一章" });
    store.setChapterState({
      status: "ready",
      currentPage: 2,
      pageCount: 10,
      empty: false,
      leafRange: { first: 3, last: 3, total: 10 },
      mode: "paginated",
      effectiveColumns: 1,
    });
    store.dispatchScrub({ type: "sample", session: 1, actual: { ratio: 0.2, atEnd: false } });
    const chapterCounts = makeCounts([5700, 12000, 6000]);
    const densityLayoutInput = {
      bookKey: "book-sync",
      fontSize: 18,
      lineHeight: 1.75,
      margin: 24,
      fontFamily: "serif",
      cjk: true,
    };
    try {
      setFooterProgressDisplay("default");
      await dom.render(createElement("div", null,
        createElement(WhisperFooter, {
          progressStore: store,
          readingMode: "paginated",
          chapterIndex: 0,
          totalChapters: 3,
          linearSpine: [true, true, true],
          chapterCounts,
          densityLayoutInput,
          onSeekPage: vi.fn(),
          onSeekChapter: vi.fn(),
        }),
        createElement(ReaderReadingSettings, {
          open: true,
          presentation: "dialog",
          onClose: vi.fn(),
        }),
      ));

      const btn = () => dom.container.querySelector(".whisper-calm-text") as HTMLButtonElement;
      expect(btn().textContent).toContain("本章 3 / 10 页");
      expect(btn().textContent).toContain("全书 20%");

      // Click 1 -> remainingPages (calibrated from ch0: 5700 / 9.5 = 600 cpp -> ch1=20p, ch2=10p, ch0 rem=7p -> total 37p)
      await dom.click(btn());
      expect(btn().textContent).toBe("本章剩 7 页 · 全书约剩 37 页");

      // Click 2 -> remainingChars (ch0 rem=3990 -> 4 千字, book rem=21990 -> 2.2 万字)
      await dom.click(btn());
      expect(btn().textContent).toBe("本章剩 4 千字 · 全书剩 2.2 万字");

      // Choosing "默认" in ReadingSettings updates WhisperFooter immediately back to default.
      const group = dom.container.querySelector('[role="radiogroup"][aria-label="底栏进度显示"]');
      expect(group).not.toBeNull();
      const radios = [...group!.querySelectorAll("button[role='radio']")];
      expect(radios.map((r) => r.textContent)).toEqual(["默认", "剩余页数", "剩余字数"]);
      await dom.click(radios[0]);
      expect(btn().textContent).toContain("本章 3 / 10 页");
    } finally {
      await dom.dispose();
    }
  });
});
