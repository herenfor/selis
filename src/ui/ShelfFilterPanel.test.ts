import { createElement } from "react";
import { describe, expect, it } from "vitest";
import { createReactDomHarness } from "../test/reactDomHarness";
import { translate } from "./localization/core";
import type { Translate } from "./localization/UiLanguageProvider";
import { buildShelfFilterFacets, type ShelfEntry } from "./shelf";
import { EMPTY_SHELF_FILTERS, orderFacetValues, shelfFilterChips, shelfFilterCount, ShelfFilterPanel } from "./ShelfFilterPanel";

function entry(id: string, creator: string, language = "ja"): ShelfEntry {
  return {
    id, title: `书 ${id}`, creator, language, fileName: `${id}.epub`, fileSize: 1, coverMime: "image/jpeg",
    addedAtMs: Date.now(), lastReadAtMs: 0, spineIndex: 0, page: 0, progressPct: 0,
    anchorIndex: null, anchorRatio: null, contentHash: id, isNew: false,
  };
}

describe("shelf filter helpers", () => {
  it("shows only populated facets in order and renders localized creator role pills", async () => {
    const dom = createReactDomHarness();
    const book = entry("a", "A");
    const render = () => dom.render(createElement(ShelfFilterPanel, {
      open: true, presentation: "sheet", matchingCount: 1, facets: buildShelfFilterFacets([book]), filters: EMPTY_SHELF_FILTERS,
      sort: "series", groupBy: "tag", onGroupByChange() {}, onSortChange() {}, onFiltersChange() {}, onClose() {},
    }));
    const tabs = () => [...dom.container.querySelectorAll(".shelf-filter-tabs button")].map(el => el.textContent);
    try {
      await render();
      expect(tabs()).toEqual(["作者", "语言", "保存时间"]);
      book.tags = ["推荐"];
      book.richMeta = { creators: [{ name: "A", role: "aut" }, { name: "B", role: "ill" }, { name: "B", role: "trl" }],
        series: { name: "系列一", source: "epub3" }, subjects: ["小说"] };
      await render();
      expect(tabs()).toEqual(["作者", "系列", "标签", "主题", "语言", "保存时间"]);
      const pills = dom.container.querySelectorAll(".shelf-filter-role-pill");
      expect([...pills].map(pill => pill.textContent)).toEqual(["绘", "译"]);
      expect(pills[0].parentElement?.textContent).toBe("B绘译");
      const filters = { ...EMPTY_SHELF_FILTERS, series: new Set(["系列一"]), tags: new Set(["推荐"]), subjects: new Set(["小说"]) };
      const t: Translate = (key, ...args) => translate("zh-CN", key, ...args);
      expect(shelfFilterCount(filters)).toBe(3);
      expect(shelfFilterChips(filters, buildShelfFilterFacets([book]), t, false).map(chip => chip.label))
        .toEqual(["系列：系列一", "标签：推荐", "主题：小说"]);

      book.review = { rating: 9, comment: "神作", updatedAtMs: 1 };
      await render();
      expect(tabs()).toEqual(["作者", "系列", "标签", "主题", "语言", "保存时间", "个人评价"]);
      const ratedFilters = { ...EMPTY_SHELF_FILTERS, ratings: new Set(["high"]) };
      expect(shelfFilterChips(ratedFilters, buildShelfFilterFacets([book]), t, false).map(chip => chip.label))
        .toEqual(["个人评价：高分 8+"]);
    } finally { await dom.dispose(); }
  });

  it("keeps picked values on top and sorts the rest by book count", () => {
    const options = [
      { value: "a", label: "Alpha", count: 1 },
      { value: "b", label: "Beta", count: 5 },
      { value: "c", label: "Gamma", count: 3 },
      { value: "d", label: "Delta", count: 0 },
    ];
    const ordered = orderFacetValues(options, new Set(["a", "d"]));
    expect(ordered.picked.map((option) => option.value)).toEqual(["a", "d"]);
    expect(ordered.others.map((option) => option.value)).toEqual(["b", "c"]);
    expect(orderFacetValues(options, new Set(["a"]), "ta").others.map((option) => option.value)).toEqual(["b", "d"]);
  });

  it("makes one chip per dimension however many values are selected", () => {
    const t = ((key, ...args) => translate("zh-CN", key, ...args)) as Translate;
    const authors = Array.from({ length: 120 }, (_, index) => `作者${String(index).padStart(3, "0")}`);
    const entries = authors.map((name, index) => entry(String(index), name, index % 2 ? "ja" : "zh"));
    const facets = buildShelfFilterFacets(entries);
    const filters = { ...EMPTY_SHELF_FILTERS, authors: new Set(authors), languages: new Set(["日语"]) };
    expect(shelfFilterCount(filters)).toBe(121);

    const wide = shelfFilterChips(filters, facets, t, false);
    expect(wide.map((chip) => chip.dimension)).toEqual(["authors", "languages"]);
    expect(wide[0].label).toBe("作者：作者000、作者001 等 120 项");
    expect(wide[1].label).toBe("语言：日语");
    expect(wide[0].clearLabel).toBe("清除作者筛选");

    const compact = shelfFilterChips(filters, facets, t, true);
    expect(compact.map((chip) => chip.label)).toEqual(["作者 120", "日语"]);
    expect(shelfFilterChips(EMPTY_SHELF_FILTERS, facets, t, false)).toEqual([]);
  });

  it("retains real facets inert while prepared and activates dialog role on open", async () => {
    const dom = createReactDomHarness();
    const book = entry("a", "Author A");
    const facets = buildShelfFilterFacets([book]);
    try {
      await dom.render(createElement(ShelfFilterPanel, {
        open: false, prepared: true, presentation: "sheet", matchingCount: 1, facets,
        filters: EMPTY_SHELF_FILTERS, onFiltersChange() {}, onClose() {},
      }));
      const layer = dom.container.querySelector(".shelf-filter-layer");
      expect(layer?.className).toContain("is-prepared");
      expect(layer?.getAttribute("aria-hidden")).toBe("true");
      expect(dom.container.querySelector('[role="dialog"]')).toBeNull();
      expect(dom.container.querySelectorAll(".shelf-filter-value").length).toBeGreaterThan(0);

      await dom.render(createElement(ShelfFilterPanel, {
        open: true, prepared: true, presentation: "sheet", matchingCount: 1, facets,
        filters: EMPTY_SHELF_FILTERS, onFiltersChange() {}, onClose() {},
      }));
      expect(dom.container.querySelector(".shelf-filter-layer")?.className).not.toContain("is-prepared");
      expect(dom.container.querySelector('[role="dialog"]')).not.toBeNull();
    } finally { await dom.dispose(); }
  });
});
