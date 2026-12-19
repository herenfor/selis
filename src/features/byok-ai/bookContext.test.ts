import { describe, expect, it } from "vitest";
import { loadBook } from "../../core/book";
import { buildEpub } from "../../test/fixtures";
import {
  BookContextError,
  chapterTitleAt,
  clampMaxSpineIndex,
  list_chapters,
  read_chapter_slice,
  read_chapter_text,
  search_book,
} from "./bookContext";

const chapter = (title: string, body: string) =>
  `<html xmlns="http://www.w3.org/1999/xhtml"><head><title>${title}</title></head><body><h1>${title}</h1><p>${body}</p></body></html>`;

async function loadTestBook() {
  const bytes = await buildEpub({
    version: 3,
    title: "测试书",
    chapters: [
      { id: "c1", href: "ch1.xhtml", content: chapter("第一章 起点", "林间小道上，少年遇见了神秘老人。") },
      { id: "c2", href: "ch2.xhtml", content: chapter("第二章 古城", "少年在古城中找到了关键线索，也遇到了神秘老人。") },
      { id: "c3", href: "ch3.xhtml", content: chapter("第三章 真相", "结局揭晓，所有人都明白了真相。") },
    ],
    toc: [
      { label: "第一章 起点", href: "ch1.xhtml" },
      { label: "第二章 古城", href: "ch2.xhtml" },
      { label: "第三章 真相", href: "ch3.xhtml" },
    ],
  });
  return loadBook(bytes);
}

describe("book context tools", () => {
  it("lists only chapters inside the hard spoiler boundary", async () => {
    const book = await loadTestBook();
    const scope = { currentSpineIndex: 1, allowSpoiler: false };
    expect(clampMaxSpineIndex(book, 99, scope)).toBe(1);
    expect(list_chapters(book, 99, scope).map((item) => item.spineIndex)).toEqual([0, 1]);
    expect(list_chapters(book, 99, { currentSpineIndex: 1, allowSpoiler: true }).map((item) => item.spineIndex))
      .toEqual([0, 1, 2]);
    expect(chapterTitleAt(book, 0)).toBe("第一章 起点");
  });

  it("rejects reading a future chapter while spoilers are off", async () => {
    const book = await loadTestBook();
    const scope = { currentSpineIndex: 1, allowSpoiler: false };
    await expect(read_chapter_text(book, 2, scope)).rejects.toBeInstanceOf(BookContextError);
    await expect(read_chapter_slice(book, 2, 0, 100, scope)).rejects.toMatchObject({ code: "spoiler-cutoff" });
    await expect(read_chapter_text(book, 2, { currentSpineIndex: 1, allowSpoiler: true })).resolves.toContain("真相");
    await expect(read_chapter_text(book, 9, scope)).rejects.toMatchObject({ code: "chapter-out-of-range" });
  });

  it("searches only allowed chapters and returns a matching offset", async () => {
    const book = await loadTestBook();
    const scope = { currentSpineIndex: 1, allowSpoiler: false };
    const allowed = await search_book(book, "神秘老人", 99, 10, scope);
    expect(allowed.map((hit) => hit.spineIndex)).toEqual([0, 1]);
    expect(allowed[0]?.charOffset).toBeGreaterThanOrEqual(0);
    expect(allowed[0]?.snippet).toContain("神秘老人");
    const whole = await search_book(book, "真相", 99, 10, { currentSpineIndex: 1, allowSpoiler: true });
    expect(whole.map((hit) => hit.spineIndex)).toEqual([2]);
    expect(await search_book(book, "真相", 99, 10, scope)).toEqual([]);
  });

  it("reads a bounded slice in the same offset space as search", async () => {
    const book = await loadTestBook();
    const scope = { currentSpineIndex: 1, allowSpoiler: false };
    const slice = await read_chapter_slice(book, 0, 0, 8, scope);
    expect(slice.text.length).toBeLessThanOrEqual(8);
    expect(slice.charCount).toBeGreaterThan(slice.text.length);
    expect(slice.truncated).toBe(true);
    const offsetSlice = await read_chapter_slice(book, 0, 2, 4, scope);
    expect(slice.text.slice(2, 6)).toBe(offsetSlice.text);
  });
});
