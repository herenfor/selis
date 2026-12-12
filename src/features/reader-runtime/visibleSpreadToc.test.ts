import { describe, expect, it, vi } from "vitest";
import { ArchiveReferences } from "../../core/archiveReferences";
import type { Book } from "../../core/types";
import { indexToc } from "../../ui/sidebarToc";
import { isHrefOnVisibleScreen, resolveVisibleTocState, type VisibleScreenTarget } from "./visibleSpreadToc";

function fixture(paths: string[], hrefs = paths) {
  const toc = hrefs.map(href => ({ href, label: href, children: [] }));
  const book: Book = {
    version: 3, opfPath: "content.opf", toc, metadata: { title: "Book", identifier: "test", language: "en" },
    guide: [], resources: new Map(), fixedLayout: false, issues: [], drmProtected: false,
    spine: paths.map(idref => ({ idref, linear: true })),
    manifest: new Map(paths.map(href => [href, { id: href, href, mediaType: "application/xhtml+xml", properties: [] }])),
  };
  return {
    book, tocIndex: indexToc(toc), tocSpineLabels: paths, targetSpineIndex: 0,
    state: { status: "ready", mode: "paginated", currentPage: 0, pageCount: 4, empty: false } as const,
  };
}

describe("visible spread TOC", () => {
  it("keeps both one-leaf chapters in reading order even when the second owns progress", () => {
    const paths = ["cover.xhtml", "titlepage.xhtml"];
    const input = fixture(paths);
    const visibleTargets = paths.map((path, spineIndex) => ({ path, spineIndex, page: 0 }));
    for (const href of paths) expect(isHrefOnVisibleScreen(input.book, href, visibleTargets)).toBe(true);
    expect(isHrefOnVisibleScreen(input.book, "cover.xhtml#missing", visibleTargets)).toBe(false);
    expect(isHrefOnVisibleScreen(input.book, paths[0], null)).toBe(false);
    expect(resolveVisibleTocState({ ...input, targetSpineIndex: 1, visibleTargets })).toEqual({
      activeHref: paths[1], activeHrefs: paths, chapterLabel: paths[1],
    });
  });

  const path = "part.xhtml";
  const sections = ["sec1", "sec2", "detail", "later"].map(id => `${path}#${id}`);
  const input = fixture([path], [path, ...sections]);
  const columns: VisibleScreenTarget = {
    spineIndex: 0, path, page: 0, effectiveColumns: 2, readingTextOffset: 15,
    containsFragment: f => ["", "sec1", "sec2", "detail"].includes(f),
    fragmentLane: f => f === "sec2" || f === "detail" ? 1 : f === "sec1" || !f ? 0 : null,
    fragmentTextOffsets: () => [10, 80, 90, 200],
  };

  it("selects one entry per column and keeps a jump to the second column primary", () => {
    const visibleTargets = [columns];
    for (const href of [path, ...sections.slice(0, 3)]) {
      expect(isHrefOnVisibleScreen(input.book, href, visibleTargets)).toBe(true);
    }
    expect(isHrefOnVisibleScreen(input.book, sections[3], visibleTargets)).toBe(false);
    expect(isHrefOnVisibleScreen(input.book, path, [{ ...columns, page: 1, containsFragment: () => false }])).toBe(false);
    for (const navigationAnchor of [undefined, "sec2", "later"]) {
      const primary = navigationAnchor === "sec2" ? sections[1] : sections[0];
      expect(resolveVisibleTocState({ ...input, visibleTargets, navigationAnchor })).toEqual({
        activeHref: primary, activeHrefs: sections.slice(0, 2), chapterLabel: primary,
      });
    }
  });

  it("drops a later jump when paging back before the first heading on a two-column spread", () => {
    const target: VisibleScreenTarget = {
      ...columns, readingTextOffset: 0,
      containsFragment: f => !f || f === "sec1",
      fragmentLane: f => !f ? 0 : f === "sec1" ? 1 : null,
    };
    for (const readingAnchor of [undefined, { path, textOffset: 0 }]) {
      expect(resolveVisibleTocState({ ...input, visibleTargets: [target], navigationAnchor: "later", readingAnchor })).toEqual({
        activeHref: path, activeHrefs: [path, sections[0]], chapterLabel: path,
      });
    }
  });

  it("pairs a second-column heading with the chapter start or the section continuing from a previous page", () => {
    const target = { ...columns, fragmentLane: (f: string) => f === "sec2" ? 1 as const : null };
    for (const readingTextOffset of [0, 15]) {
      const visibleTargets = [{ ...target, readingTextOffset }];
      const result = resolveVisibleTocState({ ...input, visibleTargets, navigationAnchor: "sec2" });
      expect(result.activeHrefs).toEqual([readingTextOffset ? sections[0] : path, sections[1]]);
    }
  });

  it("skips other headings in the selected lane and leaves a leading blank unhighlighted", () => {
    const target = { ...columns, readingTextOffset: 95, fragmentLane: (f: string) =>
      f === "sec2" || f === "detail" ? 1 as const : null };
    const jump = { ...input, navigationAnchor: "detail" };
    expect(resolveVisibleTocState({ ...jump, visibleTargets: [target] }).activeHrefs).toEqual([sections[0], sections[2]]);
    const blank = { ...target, fragmentLane: (f: string) => f === "" ? 1 as const : target.fragmentLane(f) };
    expect(resolveVisibleTocState({ ...jump, visibleTargets: [blank] }).activeHrefs).toEqual([sections[2]]);
  });

  it("uses cached offsets to avoid measuring headings across the rest of a long file", () => {
    const fragmentLane = vi.fn((f: string) => f === "sec2" ? 0 as const : null);
    const visibleTargets = [{ ...columns, readingTextOffset: 85, fragmentLane }];
    expect(resolveVisibleTocState({ ...input, visibleTargets }).activeHrefs).toEqual([sections[1]]);
    expect(fragmentLane.mock.calls).toEqual([["sec2"], ["detail"]]);
  });

  it("retains one highlight in single-page and scroll modes", () => {
    for (const page of [0, null]) {
      const visibleTargets = [{ ...columns, page, effectiveColumns: 1 as const }];
      expect(resolveVisibleTocState({ ...input, visibleTargets }).activeHrefs).toEqual([sections[0]]);
    }
  });

  it("uses each joined chapter's own page for interception in both directions", () => {
    const a = "a.xhtml", b = "b.xhtml";
    const joined = fixture([a, b], [a, `${a}#last`, b, `${b}#intro`]);
    const visibleTargets: VisibleScreenTarget[] = [
      { spineIndex: 0, path: a, page: 3, containsFragment: f => f === "last",
        readingTextOffset: 320, fragmentTextOffsets: () => [300] },
      { spineIndex: 1, path: b, page: 0, containsFragment: f => !f || f === "intro",
        readingTextOffset: 0, fragmentTextOffsets: () => [20] },
    ];
    const visible = (href: string) => isHrefOnVisibleScreen(joined.book, href, visibleTargets);
    expect(visible(b)).toBe(true);
    expect(visible(`${b}#intro`)).toBe(true);
    expect(visible(a)).toBe(false);
    expect(visible(`${a}#last`)).toBe(true);
    for (const targetSpineIndex of [0, 1]) {
      const activeHrefs = [`${a}#last`, b];
      expect(resolveVisibleTocState({ ...joined, visibleTargets, targetSpineIndex })).toEqual({
        activeHref: activeHrefs[targetSpineIndex], activeHrefs, chapterLabel: activeHrefs[targetSpineIndex],
      });
    }
    visibleTargets[0].readingTextOffset = null;
    expect(resolveVisibleTocState({ ...joined, visibleTargets, targetSpineIndex: 1 }).activeHrefs).toEqual([a, b]);
  });

  it.each(["comic", "pdf"])("projects both %s leaves while keeping the first leaf primary", format => {
    const path = `__reader__/${format}.xhtml`;
    const hrefs = Array.from({ length: 6 }, (_, i) => `${path}#page-${i}`);
    const comic = fixture([path], hrefs);
    Object.assign(comic.book, { comicPages: hrefs, pdfPage: format === "pdf" });
    const visibleTargets = [{ spineIndex: 0, path, page: 1, comicPages: [2, 3] }];
    const visible = (href: string) => isHrefOnVisibleScreen(comic.book, href, visibleTargets);
    expect([hrefs[2], hrefs[3], hrefs[4], path, `${path}#page-2x`].map(visible)).toEqual([true, true, false, false, false]);
    expect(isHrefOnVisibleScreen(comic.book, path, [{ ...visibleTargets[0], comicPages: [0, 1] }])).toBe(true);
    const state = { ...comic.state, leafRange: { first: 3, last: 4, total: 6 } };
    for (const targets of [visibleTargets, null]) {
      expect(resolveVisibleTocState({ ...comic, state, visibleTargets: targets })).toEqual({
        activeHref: hrefs[2], activeHrefs: hrefs.slice(2, 4), chapterLabel: format === "pdf" ? "3 / 6" : hrefs[2],
      });
    }
  });

  it("resolves archive identities and encoded anchors", () => {
    const encoded = fixture(["a%23b.xhtml"]);
    encoded.book.archiveReferences = new ArchiveReferences(new Map([["a#b.xhtml", true]]));
    const target = { path: "a#b.xhtml", spineIndex: 0, page: 2, containsFragment: (f: string) => f === "sec 2" };
    expect(isHrefOnVisibleScreen(encoded.book, "/a%23b.xhtml#sec%202", [target])).toBe(true);
  });
});
