import { describe, expect, it } from "vitest";
import { computeShelfVirtualRowRange } from "./shelfVirtualizer";
import {
  buildShelfFilterFacets,
  buildShelfFilterIndex,
  buildShelfVirtualGroups,
  compareSeriesEntries,
  filterShelfEntriesByFacets,
  sortShelfEntries,
  type ShelfEntry,
} from "../../ui/shelf";
import { getInitialLetter } from "../../ui/shelfView/chrome";
import { searchCandidatesMatch, snapshotSearchCandidates } from "../../ui/useLibrarySearch";

const SERIES_POOL = [
  "无职转生", "刀剑神域", "魔禁新约", "银河英雄传说", "三体",
  "Re:从零开始", "冰菓", "物语系列", "狼与香辛料", "星界纹章",
  "Dune", "Foundation", "Mistborn", "Discworld", "Expanse",
];

const AUTHOR_POOL = [
  "理不尽な孫の手", "川原砾", "镰池和马", "田中芳树", "刘慈欣",
  "长月达平", "米泽穗信", "西尾维新", "支仓冻砂", "森冈浩之",
  "Frank Herbert", "Isaac Asimov", "Brandon Sanderson", "Terry Pratchett", "James S. A. Corey",
];

const LANG_POOL = ["zh-CN", "ja", "en", "fr"];
const TAG_POOL = ["轻小说", "科幻", "推理", "奇幻", "历史", "收藏"];

function makeLargeShelf(count: number): ShelfEntry[] {
  const baseMs = Date.UTC(2026, 0, 1);
  const list: ShelfEntry[] = new Array(count);
  for (let i = 0; i < count; i++) {
    const sIdx = i % SERIES_POOL.length;
    const aIdx = (i * 7) % AUTHOR_POOL.length;
    const vol = (i % 24) + 1;
    const hasSeries = i % 3 !== 0;
    const seriesName = SERIES_POOL[sIdx];
    const hash = i.toString(16).padStart(64, "0");
    list[i] = {
      id: `book-${i}`,
      contentHash: hash,
      title: hasSeries ? `${seriesName} 第${vol}卷` : `单行本 ${seriesName} #${i}`,
      creator: AUTHOR_POOL[aIdx],
      language: LANG_POOL[i % LANG_POOL.length],
      coverMime: "image/jpeg",
      fileName: `book-${i}.epub`,
      fileSize: 512_000 + (i % 100) * 1024,
      addedAtMs: baseMs - i * 3_600_000,
      lastReadAtMs: i % 5 === 0 ? baseMs - i * 1_000 : 0,
      spineIndex: 0,
      page: 0,
      progressPct: i % 101,
      anchorIndex: null,
      anchorRatio: null,
      isNew: i % 5 !== 0,
      available: true,
      tags: [TAG_POOL[i % TAG_POOL.length]],
      richMeta: hasSeries
        ? {
            creators: [{ name: AUTHOR_POOL[aIdx], role: "aut" }],
            series: { name: seriesName, positionNum: i % 4 === 0 ? undefined : vol, source: "epub3" },
            subjects: [TAG_POOL[(i + 1) % TAG_POOL.length]],
          }
        : undefined,
    };
  }
  return list;
}

describe("10,000+ book shelf scale & memory guarantees", () => {
  const entries10k = makeLargeShelf(10_000);

  it("virtualizer keeps mounted window constant at 10,000 and 50,000 books across top/mid/bottom scroll", () => {
    for (const total of [10_000, 50_000]) {
      const gridGeo = { columns: 3, rowStep: 224, contentTop: 180 };
      const listGeo = { columns: 1, rowStep: 62.5, contentTop: 120 };
      const viewport = 840;

      for (const geo of [gridGeo, listGeo]) {
        const totalRows = Math.ceil(total / geo.columns);
        const maxScroll = totalRows * geo.rowStep;
        for (const ratio of [0, 0.5, 1]) {
          const range = computeShelfVirtualRowRange(total, 40, geo, maxScroll * ratio, viewport);
          expect(range.isVirtual).toBe(true);
          expect(range.totalRows).toBe(totalRows);
          const mountedItems = (range.endRow - range.firstRow) * geo.columns;
          // Overscan + visible viewport stays strictly bounded regardless of 10k or 50k total.
          expect(mountedItems).toBeLessThanOrEqual(48);
          expect(mountedItems).toBeGreaterThan(0);
        }
      }
    }
  });

  it("Schwartzian series sort matches compareSeriesEntries exactly and runs cleanly at 10,000 books", () => {
    const sample = entries10k.slice(0, 300);
    const expected = [...sample].sort(compareSeriesEntries);
    expect(sortShelfEntries(sample, "series").map((e) => e.id)).toEqual(expected.map((e) => e.id));

    const sorted = sortShelfEntries(entries10k, "series");
    expect(sorted).toHaveLength(10_000);
    // Verify spot ordering pairs agree with reference comparator.
    for (let i = 0; i < sorted.length - 1; i += 250) {
      expect(compareSeriesEntries(sorted[i], sorted[i + 1])).toBeLessThanOrEqual(0);
    }

    // Virtual grouping by series & author handles 10,000 books cleanly.
    const seriesGroups = buildShelfVirtualGroups(entries10k, "series", "series");
    expect(seriesGroups.length).toBeGreaterThan(0);
    const authorGroups = buildShelfVirtualGroups(entries10k, "author", "recent");
    expect(authorGroups.length).toBe(AUTHOR_POOL.length);
  });

  it("filter index, unfiltered short-circuit, and includeTitles:false stay accurate at 10,000 books", () => {
    const nowMs = Date.UTC(2026, 0, 2);
    const index = buildShelfFilterIndex(entries10k, nowMs);
    expect(filterShelfEntriesByFacets(index, {})).toHaveLength(10_000);

    const facetsNoTitles = buildShelfFilterFacets(index, {}, nowMs, { includeTitles: false });
    expect(facetsNoTitles.titles.options).toHaveLength(0);
    expect(facetsNoTitles.authors.options).toHaveLength(AUTHOR_POOL.length);
    expect(facetsNoTitles.languages.options).toHaveLength(LANG_POOL.length);
    const authorSum = facetsNoTitles.authors.options.reduce((sum, opt) => sum + opt.count, 0);
    expect(authorSum).toBe(10_000);

    const filtered = filterShelfEntriesByFacets(index, { languages: ["ja"], tags: ["科幻"] });
    expect(filtered.length).toBeGreaterThan(0);
    expect(filtered.every((e) => e.language === "ja" && e.tags?.includes("科幻"))).toBe(true);
  });

  it("getInitialLetter binary search + cache handles 10,000 CJK and Latin titles accurately", () => {
    expect(getInitialLetter("三体")).toBe("S");
    expect(getInitialLetter("阿Q正传")).toBe("A");
    expect(getInitialLetter("刀剑神域")).toBe("D");
    expect(getInitialLetter("无职转生")).toBe("W");
    expect(getInitialLetter("Dune")).toBe("D");
    expect(getInitialLetter("1984")).toBe("#");

    const letters = new Set<string>();
    for (let i = 0; i < entries10k.length; i++) {
      letters.add(getInitialLetter(entries10k[i].title));
    }
    expect(letters.has("S")).toBe(true);
    expect(letters.has("D")).toBe(true);
    expect(letters.has("W")).toBe(true);
  });

  it("searchCandidatesMatch ignores progress-only mutations across 10,000 books and detects metadata changes", () => {
    const snapshot = snapshotSearchCandidates(entries10k);
    expect(snapshot).toHaveLength(10_000);

    // Progress-only patch on one book out of 10,000 must match without triggering re-sync.
    const progressUpdated = entries10k.slice();
    progressUpdated[4_200] = {
      ...progressUpdated[4_200],
      progressPct: 88,
      lastReadAtMs: Date.now(),
      page: 12,
    };
    expect(searchCandidatesMatch(progressUpdated, snapshot)).toBe(true);

    // Title rename must trigger candidate refresh.
    const titleUpdated = entries10k.slice();
    titleUpdated[4_200] = { ...titleUpdated[4_200], title: "重命名书籍" };
    expect(searchCandidatesMatch(titleUpdated, snapshot)).toBe(false);

    // Book deletion must trigger candidate refresh.
    expect(searchCandidatesMatch(entries10k.slice(0, 9_999), snapshot)).toBe(false);
  });
});
