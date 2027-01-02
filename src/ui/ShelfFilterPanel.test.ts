import { readFileSync } from "node:fs";
import { resolve } from "node:path";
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

  it("P1-3: switches dimension tabs in-place without remounting FacetValues, resets query/expanded/scrollTop, and stabilizes desktop popover height", async () => {
    const dom = createReactDomHarness();
    const books = Array.from({ length: 12 }, (_, i) => ({
      ...entry(`b${i}`, `作者${String(i).padStart(2, "0")}`, i % 2 ? "ja" : "zh"),
      tags: [`标签${String(i).padStart(2, "0")}`],
    }));
    const facets = buildShelfFilterFacets(books);
    const filters = {
      ...EMPTY_SHELF_FILTERS,
      authors: new Set(["作者00", "作者01", "作者02", "作者03", "作者04"]),
    };
    try {
      await dom.render(createElement(ShelfFilterPanel, {
        open: true, presentation: "popover", matchingCount: books.length, facets,
        filters, onFiltersChange() {}, onClose() {},
      }));

      const valuesBefore = dom.container.querySelector<HTMLElement>(".shelf-filter-values")!;
      expect(valuesBefore).not.toBeNull();

      // Expand picked preview, type a facet search query, and scroll the values list.
      const moreBtn = dom.container.querySelector<HTMLButtonElement>(".shelf-filter-more")!;
      expect(moreBtn.getAttribute("aria-expanded")).toBe("false");
      await dom.click(moreBtn);
      expect(moreBtn.getAttribute("aria-expanded")).toBe("true");

      const searchInput = dom.container.querySelector<HTMLInputElement>(".shelf-filter-search input")!;
      Object.assign(searchInput, { attachEvent() {}, detachEvent() {} });
      await dom.dispatch(searchInput, new dom.window.Event("focusin", { bubbles: true }));
      Object.getOwnPropertyDescriptor(Object.getPrototypeOf(searchInput), "value")!.set!.call(searchInput, "作者09");
      await dom.dispatch(searchInput, new dom.window.Event("keyup", { bubbles: true }));
      expect(searchInput.value).toBe("作者09");

      valuesBefore.scrollTop = 180;
      const body = dom.container.querySelector<HTMLElement>(".shelf-filter-body")!;
      body.scrollTop = 90;

      // Switch to Tags tab: FacetValues DOM node must stay mounted in-place, query & scrollTop reset immediately.
      const tabs = [...dom.container.querySelectorAll<HTMLButtonElement>(".shelf-filter-tabs button")];
      const tagsTab = tabs.find(btn => btn.textContent?.includes("标签"))!;
      const authorsTab = tabs.find(btn => btn.textContent?.includes("作者"))!;
      await dom.click(tagsTab);

      expect(dom.container.querySelector(".shelf-filter-values")).toBe(valuesBefore);
      expect(valuesBefore.scrollTop).toBe(0);
      expect(body.scrollTop).toBe(0);
      expect(dom.container.querySelector<HTMLInputElement>(".shelf-filter-search input")?.value).toBe("");
      expect(dom.container.querySelectorAll(".shelf-filter-value").length).toBe(12);

      // Switch back to Authors tab: same DOM node, query cleared, picked preview collapsed back to default.
      await dom.click(authorsTab);
      expect(dom.container.querySelector(".shelf-filter-values")).toBe(valuesBefore);
      expect(dom.container.querySelector<HTMLInputElement>(".shelf-filter-search input")?.value).toBe("");
      expect(dom.container.querySelector<HTMLButtonElement>(".shelf-filter-more")?.getAttribute("aria-expanded")).toBe("false");
    } finally {
      await dom.dispose();
    }

    const headerCss = readFileSync(resolve(process.cwd(), "src/ui/shelfView/shelfHeader.css"), "utf8");
    expect(headerCss).toMatch(/\.shelf-filter-layer\.is-popover\s+\.shelf-filter-panel:has\(\.shelf-filter-facets\)\s*\{[^}]*height:\s*min\(480px,\s*var\(--filter-available-h/);
    expect(headerCss).toMatch(/\.shelf-filter-layer\.is-popover\s+\.shelf-filter-values\s*\{[^}]*animation:\s*none;/);
  });

  it("P0-4 + P1-3: scrubs private space facet DOM & search draft on space switch and clamps desktop popover --filter-available-h", async () => {
    const dom = createReactDomHarness();
    const privateBooks = Array.from({ length: 10 }, (_, i) => ({
      ...entry(`p${i}`, `绝密作者${String(i).padStart(2, "0")}`, "ja"),
      tags: [`绝密标签${i}`],
    }));
    const libraryBooks = Array.from({ length: 10 }, (_, i) => ({
      ...entry(`l${i}`, `公开作者${String(i).padStart(2, "0")}`, "zh"),
      tags: [`公开标签${i}`],
    }));
    const privateFacets = buildShelfFilterFacets(privateBooks);
    const libraryFacets = buildShelfFilterFacets(libraryBooks);
    const anchor = dom.window.document.createElement("button");
    dom.rect(anchor, () => ({ left: 800, top: 248, width: 80, height: 32 }));
    dom.define(dom.window, "innerHeight", { value: 680 });
    dom.define(dom.window, "innerWidth", { value: 1200 });

    try {
      // 1. Open desktop popover in Private Space -> check --filter-available-h viewport clamp (680 - 288 - 12 = 380px).
      await dom.render(createElement(ShelfFilterPanel, {
        open: true, prepared: true, presentation: "popover", anchor, spaceKey: "private-1",
        matchingCount: privateBooks.length, facets: privateFacets,
        filters: EMPTY_SHELF_FILTERS, onFiltersChange() {}, onClose() {},
      }));
      const panel = dom.container.querySelector<HTMLElement>(".shelf-filter-panel")!;
      expect(panel.style.top).toBe("288px");
      expect(panel.style.getPropertyValue("--filter-available-h")).toBe("380px");
      expect(dom.container.textContent).toContain("绝密作者00");

      // Type a secret search query and switch to Tags tab inside Private Space.
      const input = dom.container.querySelector<HTMLInputElement>(".shelf-filter-search input")!;
      Object.assign(input, { attachEvent() {}, detachEvent() {} });
      await dom.dispatch(input, new dom.window.Event("focusin", { bubbles: true }));
      Object.getOwnPropertyDescriptor(Object.getPrototypeOf(input), "value")!.set!.call(input, "绝密作者05");
      await dom.dispatch(input, new dom.window.Event("keyup", { bubbles: true }));
      expect(input.value).toBe("绝密作者05");

      // Close filter panel in Private Space (stays prepared-hidden).
      await dom.render(createElement(ShelfFilterPanel, {
        open: false, prepared: true, presentation: "popover", anchor, spaceKey: "private-1",
        matchingCount: privateBooks.length, facets: privateFacets,
        filters: EMPTY_SHELF_FILTERS, onFiltersChange() {}, onClose() {},
      }));

      // 2. Lock Private Space -> switch spaceKey to "library" with empty facets while panel stays closed & prepared.
      // Prepared-hidden DOM MUST immediately scrub every private author/tag node!
      const emptyFacets = buildShelfFilterFacets([]);
      await dom.render(createElement(ShelfFilterPanel, {
        open: false, prepared: true, presentation: "popover", anchor, spaceKey: "library",
        matchingCount: 0, facets: emptyFacets,
        filters: EMPTY_SHELF_FILTERS, onFiltersChange() {}, onClose() {},
      }));
      expect(dom.container.textContent).not.toContain("绝密作者");
      expect(dom.container.textContent).not.toContain("绝密标签");

      // 3. Re-open Filter in Library: active tab resets to Authors, search input is empty (zero secret draft leak).
      await dom.render(createElement(ShelfFilterPanel, {
        open: true, prepared: true, presentation: "popover", anchor, spaceKey: "library",
        matchingCount: libraryBooks.length, facets: libraryFacets,
        filters: EMPTY_SHELF_FILTERS, onFiltersChange() {}, onClose() {},
      }));
      expect(dom.container.textContent).not.toContain("绝密作者");
      expect(dom.container.textContent).toContain("公开作者00");
      expect(dom.container.querySelector<HTMLInputElement>(".shelf-filter-search input")?.value).toBe("");
      expect(dom.container.querySelector(".shelf-filter-tabs button.active")?.textContent).toBe("作者");
    } finally {
      await dom.dispose();
    }
  });
});
