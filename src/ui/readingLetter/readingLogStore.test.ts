import { readFileSync } from "node:fs";
import { resolve } from "node:path";
import { describe, expect, it } from "vitest";
import type { ShelfEntry } from "../shelf/types";
import { paperToneForAppTheme } from "./ReadingLetterTitlePreview";
import { documentThemeAttributes } from "../themeTransitionHost";
import { customThemeKey } from "../../config/customThemes";
import {
  bookKeyForEntry,
  buildAnnualLetterData,
  buildMonthlyLetterData,
  emptyReadingLog,
  markBookFinishedInLog,
  MAX_DELTA_SECONDS,
  recordReadingDelta,
  totalReadingSecondsForBook,
  withoutReadingBooks,
} from "./readingLogStore";
import { emptyLetterState, withoutAnnualChoices } from "./letterSchedule";

function makeEntry(overrides: Partial<ShelfEntry> = {}): ShelfEntry {
  return {
    id: "book-1",
    title: "白鲸",
    creator: "梅尔维尔",
    fileName: "whale.epub",
    fileSize: 1024,
    coverMime: "image/jpeg",
    addedAtMs: 1,
    lastReadAtMs: 1,
    spineIndex: 0,
    page: 0,
    progressPct: 45,
    anchorIndex: null,
    anchorRatio: null,
    isNew: false,
    ...overrides,
  };
}

describe("readingLogStore", () => {
  it("scrubs a private book from monthly and annual history, including saved epigraphs", () => {
    const now = new Date(2026, 9, 12, 21, 30);
    let log = recordReadingDelta(emptyReadingLog(), { bookKey: "public", title: "Public", creator: "", seconds: 60, now });
    log = recordReadingDelta(log, { bookKey: "private", title: "Private Title", creator: "Private Author", seconds: 120, now });
    log = markBookFinishedInLog(log, "private", "Private Title", "Private Author", now);
    const hashes = new Set(["private"]);
    const scrubbed = withoutReadingBooks(log, hashes);
    const monthly = buildMonthlyLetterData(scrubbed, [], 2026, 10);
    expect(monthly.books.map(book => book.bookKey)).toEqual(["public"]);
    expect(monthly.totalSeconds).toBe(60);
    expect(monthly.finishedCount).toBe(0);
    expect(scrubbed.days["2026-10-12"].hours).toEqual({});
    expect(scrubbed.longestByMonth).toEqual({});
    expect(buildAnnualLetterData(scrubbed, [], 2026).months[9]?.topBookKey).toBe("public");
    expect(withoutAnnualChoices({ ...emptyLetterState(), annualChoices: {
      "2026": { bookKey: "private", epigraph: "Private quote" },
      "2025": { bookKey: "public", epigraph: "Public quote" },
    } }, hashes).annualChoices).toEqual({ "2025": { bookKey: "public", epigraph: "Public quote" } });
  });

  it("keeps the newest 800 activity days on rollover", () => {
    const log = emptyReadingLog();
    for (let i = 0; i < 800; i++) {
      const key = new Date(Date.UTC(2020, 0, i + 1)).toISOString().slice(0, 10);
      log.days[key] = { books: { book: 5 }, hours: { "12": 5 } };
    }
    const next = recordReadingDelta(log, { bookKey: "book", title: "", creator: "", seconds: 5, now: new Date(2026, 0, 1) });
    expect(Object.keys(next.days)).toHaveLength(800);
    expect(next.days["2020-01-01"]).toBeUndefined();
    expect(next.days["2026-01-01"].books.book).toBe(5);
  });
  it("clamps large deltas and ignores sub-threshold increments", () => {
    let log = emptyReadingLog();
    const t0 = new Date(2026, 9, 12, 21, 35);
    log = recordReadingDelta(log, { bookKey: "h1", title: "白鲸", creator: "梅尔维尔", seconds: 4, now: t0 });
    expect(Object.keys(log.days)).toHaveLength(0);

    log = recordReadingDelta(log, { bookKey: "h1", title: "白鲸", creator: "梅尔维尔", seconds: 900, sessionSeconds: 1800, now: t0 });
    expect(log.days["2026-10-12"]?.books.h1).toBe(MAX_DELTA_SECONDS);
    expect(log.days["2026-10-12"]?.hours["21"]).toBe(MAX_DELTA_SECONDS);
    expect(log.longestByMonth["2026-10"]).toEqual({ day: 12, bookKey: "h1", seconds: 1800 });
  });

  it("aggregates monthly reading days, proportions, notes and book exclusions", () => {
    const entries = [
      makeEntry({
        id: "1",
        contentHash: "h-whale",
        title: "白鲸",
        progressPct: 68,
        notes: [
          {
            id: "n1",
            spineIndex: 1,
            chapterPath: "ch1.xhtml",
            startTextOffset: 0,
            endTextOffset: 10,
            startTextSnippet: "大海",
            endTextSnippet: "出海",
            selectedText: "每当我心里泛起潮湿阴郁的十一月，便知道该再一次出海了。",
            content: "十月夜晚读到的段落",
            createdAtMs: new Date(2026, 9, 12, 22, 0).getTime(),
            updatedAtMs: new Date(2026, 9, 12, 22, 0).getTime(),
          },
          {
            id: "n2",
            spineIndex: 1,
            chapterPath: "ch2.xhtml",
            startTextOffset: 0,
            endTextOffset: 5,
            startTextSnippet: "九月",
            endTextSnippet: "九月",
            selectedText: "九月旧笔记不应混入十月。",
            content: "",
            createdAtMs: new Date(2026, 8, 9, 20, 0).getTime(),
            updatedAtMs: new Date(2026, 8, 9, 20, 0).getTime(),
          },
        ],
      }),
      makeEntry({ id: "2", contentHash: "h-alice", title: "爱丽丝", creator: "卡罗尔", progressPct: 100 }),
    ];

    expect(bookKeyForEntry(entries[0])).toBe("h-whale");
    let log = emptyReadingLog();
    log = recordReadingDelta(log, { bookKey: "h-whale", title: "白鲸", creator: "梅尔维尔", seconds: 180, now: new Date(2026, 9, 12, 21, 10) });
    log = recordReadingDelta(log, { bookKey: "h-alice", title: "爱丽丝", creator: "卡罗尔", seconds: 120, now: new Date(2026, 9, 15, 19, 0) });
    log = markBookFinishedInLog(log, "h-alice", "爱丽丝", "卡罗尔", new Date(2026, 9, 23, 20, 0));

    const model = buildMonthlyLetterData(log, entries, 2026, 10);
    expect(model.totalSeconds).toBe(300);
    expect(model.activeDays).toBe(2);
    expect(model.finishedCount).toBe(1);
    expect(model.books.map((b) => b.bookKey)).toEqual(["h-whale", "h-alice"]);
    expect(model.days[12]?.notes).toHaveLength(1);
    expect(model.excerpts).toHaveLength(1);

    const hidden = buildMonthlyLetterData(log, entries, 2026, 10, new Set(["h-whale"]));
    expect(hidden.totalSeconds).toBe(120);
    expect(hidden.activeDays).toBe(1);
    expect(hidden.books.map((b) => b.bookKey)).toEqual(["h-alice"]);
    expect(hidden.excerpts).toHaveLength(0);
  });

  it("aggregates full calendar year for annual letter", () => {
    const entries = [makeEntry({ id: "1", contentHash: "h1", title: "瓦尔登湖", progressPct: 100 })];
    let log = emptyReadingLog();
    log = recordReadingDelta(log, { bookKey: "h1", title: "瓦尔登湖", creator: "梭罗", seconds: 180, now: new Date(2026, 0, 5, 22, 0) });
    log = recordReadingDelta(log, { bookKey: "h1", title: "瓦尔登湖", creator: "梭罗", seconds: 150, now: new Date(2026, 11, 20, 21, 0) });
    const annual = buildAnnualLetterData(log, entries, 2026);
    expect(annual.totalSeconds).toBe(330);
    expect(annual.totalBooks).toBe(1);
    expect(annual.activeDays).toBe(2);
    expect(annual.months[0].days).toBe(1);
    expect(annual.months[11].topBookKey).toBe("h1");
    expect(annual.finishedCount).toBe(1);
    expect(totalReadingSecondsForBook(log, entries[0])).toBe(330);
    expect(totalReadingSecondsForBook(log, makeEntry({ id: "missing", contentHash: "none" }))).toBe(0);
  });

  it("collects rated book highlights and average rating for monthly and annual letters", () => {
    const entries = [
      makeEntry({
        id: "1",
        contentHash: "h-top",
        title: "百年孤独",
        creator: "马尔克斯",
        review: { rating: 10, comment: "神作", updatedAtMs: 1 },
      }),
      makeEntry({
        id: "2",
        contentHash: "h-mid",
        title: "局外人",
        creator: "加缪",
        review: { rating: 8, comment: "冷峻", updatedAtMs: 2 },
      }),
      makeEntry({ id: "3", contentHash: "h-unrated", title: "未评分" }),
    ];
    let log = emptyReadingLog();
    log = recordReadingDelta(log, { bookKey: "h-top", title: "百年孤独", creator: "马尔克斯", seconds: 120, now: new Date(2026, 9, 5, 21, 0) });
    log = recordReadingDelta(log, { bookKey: "h-mid", title: "局外人", creator: "加缪", seconds: 180, now: new Date(2026, 9, 6, 21, 0) });
    log = recordReadingDelta(log, { bookKey: "h-unrated", title: "未评分", creator: "", seconds: 90, now: new Date(2026, 9, 7, 21, 0) });

    const monthly = buildMonthlyLetterData(log, entries, 2026, 10);
    expect(monthly.ratedCount).toBe(2);
    expect(monthly.ratedAvg).toBe(9);
    expect(monthly.ratedBooks.map((b) => [b.bookKey, b.rating])).toEqual([
      ["h-top", 10],
      ["h-mid", 8],
    ]);

    const filtered = buildMonthlyLetterData(log, entries, 2026, 10, new Set(["h-top"]));
    expect(filtered.ratedCount).toBe(1);
    expect(filtered.ratedAvg).toBe(8);
    expect(filtered.ratedBooks.map((b) => b.bookKey)).toEqual(["h-mid"]);

    const annual = buildAnnualLetterData(log, entries, 2026);
    expect(annual.ratedCount).toBe(2);
    expect(annual.ratedAvg).toBe(9);
    expect(annual.ratedBooks.map((b) => b.bookKey)).toEqual(["h-top", "h-mid"]);
  });

  it("#55: maps dark and graphite (#333333) themes to night paper and sets explicit ink color on letter buttons", () => {
    const grayAttrs = documentThemeAttributes("gray");
    expect(paperToneForAppTheme(grayAttrs.theme, grayAttrs.tone)).toBe("night");

    const graphiteCustom = documentThemeAttributes(customThemeKey({
      background: "#333333",
      foreground: "#e5e5e5",
      accent: "#6ea8dc",
    }));
    expect(paperToneForAppTheme(graphiteCustom.theme, graphiteCustom.tone)).toBe("night");

    const css = readFileSync(resolve(process.cwd(), "src/ui/readingLetter/readingLetter.css"), "utf8");
    const nightRule = css.slice(css.indexOf('.reading-letter-page[data-paper="night"] {'));
    expect(nightRule.slice(0, 260)).toContain("color-scheme: dark");
    expect(css.slice(css.indexOf(".rl-year-cell {")).slice(0, 260)).toContain("color: var(--rl-ink)");
    expect(css.slice(css.indexOf(".rl-choice-card {")).slice(0, 320)).toContain("color: var(--rl-ink)");
    expect(css.slice(css.indexOf(".rl-choice-card small {")).slice(0, 120)).toContain("color: var(--rl-muted)");
    expect(css.slice(css.indexOf(".rl-day {")).slice(0, 260)).toContain("color: var(--rl-ink)");
    expect(css.slice(css.indexOf(".rl-modal-card {")).slice(0, 260)).toContain("color: var(--rl-ink)");
  });
});
