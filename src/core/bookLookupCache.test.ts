import { describe, expect, it, vi } from "vitest";
import { ArchiveReferences } from "./archiveReferences";
import {
  disposeBook,
  spineIndexForEntryKey,
  spineIndexForPath,
  spineItemPath,
  tocLabelsBySpine,
  tocOwnLabelForSpineIndex,
} from "./book";
import type { Book, ManifestItem, TocNode } from "./types";
import { chapterLabelForIndex } from "../ui/useBookmarksAndNotes";

function makeLargeBook(chapterCount: number, options?: { withArchiveReferences?: boolean }): Book {
  const manifest = new Map<string, ManifestItem>();
  const spine: Book["spine"] = [];
  const toc: TocNode[] = [];
  const entries = new Map<string, number>();

  for (let i = 0; i < chapterCount; i += 1) {
    const id = `ch-${i}`;
    const href = `Text/chapter_${i}.xhtml`;
    const fullPath = `OEBPS/${href}`;
    manifest.set(id, { id, href, mediaType: "application/xhtml+xml", properties: [] });
    spine.push({ idref: id, linear: true });
    entries.set(fullPath, 0);
    // Leave 3 chapters without TOC entries (like cover/colophon/contents in large novels).
    if (i >= 3) {
      toc.push({
        label: `第${i - 2}章 标题`,
        href: options?.withArchiveReferences ? `/${fullPath}` : fullPath,
        children: [],
      });
    }
  }

  return {
    version: 3,
    opfPath: "OEBPS/content.opf",
    metadata: { title: "Large Novel", identifier: "large-novel", language: "zh" },
    manifest,
    spine,
    guide: [],
    toc,
    resources: new Map(),
    archiveReferences: options?.withArchiveReferences ? new ArchiveReferences(entries) : undefined,
    fixedLayout: false,
    issues: [],
    drmProtected: false,
  };
}

describe("Book O(1) lookup cache (2,242-chapter stress)", () => {
  it("resolves spineItemPath, spineIndexForEntryKey, spineIndexForPath, and chapterLabelForIndex in O(1) without O(N^2) rescans", () => {
    const COUNT = 2242;
    const book = makeLargeBook(COUNT, { withArchiveReferences: true });
    const resolveSpy = vi.spyOn(book.archiveReferences!, "resolve");

    try {
      // Query chapterLabelForIndex across all 2,242 chapters twice (mirrors chapterTicks on open + axis freeze).
      for (let round = 0; round < 2; round += 1) {
        for (let i = 0; i < COUNT; i += 1) {
          const expected = i >= 3 ? `第${i - 2}章 标题` : "";
          expect(chapterLabelForIndex(book, i)).toBe(expected);
          expect(tocOwnLabelForSpineIndex(book, i)).toBe(expected);
        }
      }
      // Without caching this would be ~2,242 * 2,239 * 4 ≈ 20,000,000 resolve() calls.
      // With caching, each spine item (2,242) + each TOC item (2,239) is resolved ONCE.
      expect(resolveSpy.mock.calls.length).toBeLessThanOrEqual(COUNT + book.toc.length);

      // Reverse lookups across all 2,242 chapters require ZERO additional resolve() calls for entry keys.
      const callsBeforeReverse = resolveSpy.mock.calls.length;
      for (let i = 0; i < COUNT; i += 1) {
        const path = `OEBPS/Text/chapter_${i}.xhtml`;
        expect(spineItemPath(book, i)).toBe(path);
        expect(spineIndexForEntryKey(book, path)).toBe(i);
      }
      expect(resolveSpy.mock.calls.length).toBe(callsBeforeReverse);

      // tocLabelsBySpine reuses the same caches with zero extra resolve() calls.
      const labels = tocLabelsBySpine(book);
      expect(labels).toHaveLength(COUNT);
      expect(labels[0]).toBe("");
      expect(labels[3]).toBe("第1章 标题");
      expect(labels[COUNT - 1]).toBe(`第${COUNT - 3}章 标题`);
      expect(resolveSpy.mock.calls.length).toBe(callsBeforeReverse);
    } finally {
      resolveSpy.mockRestore();
      disposeBook(book);
    }
  });

  it("supports standard books without archiveReferences and invalidates cache on mutations or disposeBook", () => {
    const book = makeLargeBook(2242, { withArchiveReferences: false });
    expect(spineItemPath(book, 1000)).toBe("OEBPS/Text/chapter_1000.xhtml");
    expect(spineIndexForEntryKey(book, "OEBPS/Text/chapter_1000.xhtml")).toBe(1000);
    expect(spineIndexForPath(book, "OEBPS/Text/chapter_1000.xhtml#sec1")).toBe(1000);
    expect(spineIndexForPath(book, "Text/chapter_1000.xhtml")).toBe(1000);
    expect(chapterLabelForIndex(book, 1000)).toBe("第998章 标题");
    expect(chapterLabelForIndex(book, 0)).toBe("");

    // Mutating manifest href in place invalidates cached path and reverse index even if
    // spineIndexForEntryKey is called before spineItemPath.
    book.manifest.get("ch-1000")!.href = "Text/renamed_1000.xhtml";
    expect(spineIndexForEntryKey(book, "OEBPS/Text/chapter_1000.xhtml")).toBe(-1);
    expect(spineIndexForEntryKey(book, "OEBPS/Text/renamed_1000.xhtml")).toBe(1000);
    expect(spineItemPath(book, 1000)).toBe("OEBPS/Text/renamed_1000.xhtml");

    // Deleting and replacing a manifest key (preserving manifest.size) invalidates stale reverse hits cleanly.
    book.manifest.delete("ch-1000");
    book.manifest.set("ch-unrelated", {
      id: "ch-unrelated",
      href: "Text/unrelated.xhtml",
      mediaType: "application/xhtml+xml",
      properties: [],
    });
    expect(spineIndexForEntryKey(book, "OEBPS/Text/renamed_1000.xhtml")).toBe(-1);
    expect(spineItemPath(book, 1000)).toBeUndefined();

    // Mutating TOC array invalidates TOC lookup cache.
    book.toc.push({ label: "新封面标题", href: "OEBPS/Text/chapter_0.xhtml", children: [] });
    expect(chapterLabelForIndex(book, 0)).toBe("新封面标题");

    // Mutating opfPath invalidates spine cache.
    book.opfPath = "OPS/content.opf";
    expect(spineItemPath(book, 0)).toBe("OPS/Text/chapter_0.xhtml");
    expect(spineIndexForEntryKey(book, "OPS/Text/chapter_0.xhtml")).toBe(0);

    // disposeBook clears cached lookups cleanly.
    disposeBook(book);
    expect(spineItemPath(book, 0)).toBeUndefined();
    expect(spineIndexForEntryKey(book, "OPS/Text/chapter_0.xhtml")).toBe(-1);
    expect(chapterLabelForIndex(book, 0)).toBe("");
  });
});
