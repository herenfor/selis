import { describe, expect, it } from "vitest";
import { loadBook } from "../../core/book";
import { ArchiveReferences } from "../../core/archiveReferences";
import type { Book, ManifestItem, Resource } from "../../core/types";
import { buildEpub } from "../../test/fixtures";
import {
  BookContextError,
  buildSliceSearchResult,
  chapterTitleAt,
  clampMaxSpineIndex,
  compactExtractedText,
  findMatchingChaptersForQuestion,
  isLinearChapter,
  linearChapterCount,
  linearChapterOrder,
  list_chapters,
  parseChapterOrdinal,
  read_chapter_context_around_selection,
  read_chapter_slice,
  read_chapter_text,
  resolveCitationSearchResult,
  search_book,
  search_book_multi,
  sliceCompleteLines,
  sliceCompleteLinesAround,
} from "./bookContext";

import { bookPromptContextFrom } from "./prompts";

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
    // Hits come straight from core/search and carry canonical textHits + occurrence for precise reader jump.
    expect(allowed[0]?.searchResult?.spineIndex).toBe(0);
    expect(allowed[0]?.searchResult?.matchedText).toBe("神秘老人");
    expect(allowed[0]?.searchResult?.textHits?.length).toBeGreaterThan(0);
    expect(allowed[0]?.searchResult?.occurrence).toBeDefined();

    // Persisted citation without runtime searchResult still resolves to the exact canonical SearchResult.
    const reconstructed = await resolveCitationSearchResult(book, {
      spineIndex: 1,
      chapterTitle: "第二章 古城",
      snippet: allowed[1]!.snippet,
      charOffset: allowed[1]!.charOffset,
      textOffset: allowed[1]!.searchResult?.textOffset,
      searchQuery: "神秘老人",
    });
    expect(reconstructed?.spineIndex).toBe(1);
    expect(reconstructed?.matchedText).toBe("神秘老人");
    expect(reconstructed?.textOffset).toBe(allowed[1]!.searchResult?.textOffset);
    expect(reconstructed?.textHits?.length).toBeGreaterThan(0);

    // Sampled/legacy citation without searchQuery resolves via its snippet or chapter opening.
    const fromSnippet = await resolveCitationSearchResult(book, {
      spineIndex: 1,
      chapterTitle: "第二章 古城",
      snippet: "关键线索",
      charOffset: 0,
    });
    expect(fromSnippet?.spineIndex).toBe(1);
    expect(fromSnippet?.matchedText).toBe("关键线索");
    expect(fromSnippet?.textHits?.length).toBeGreaterThan(0);

    const whole = await search_book(book, "真相", 99, 10, { currentSpineIndex: 1, allowSpoiler: true });
    expect(whole.map((hit) => hit.spineIndex)).toEqual([2]);
    expect(await search_book(book, "真相", 99, 10, scope)).toEqual([]);
  });

  it("reads complete-line slices without mid-line truncation (#68)", async () => {
    const book = await loadTestBook();
    const scope = { currentSpineIndex: 1, allowSpoiler: false };
    const slice = await read_chapter_slice(book, 0, 0, 8, scope);
    expect(slice.text).toBe("第一章 起点");
    expect(slice.charOffset).toBe(0);
    expect(slice.charCount).toBeGreaterThan(slice.text.length);
    expect(slice.truncated).toBe(true);
    // An interior offset snaps back to the start of its complete line instead of slicing mid-line.
    const offsetSlice = await read_chapter_slice(book, 0, 2, 4, scope);
    expect(offsetSlice.text).toBe("第一章 起点");
    expect(offsetSlice.charOffset).toBe(0);
    // Tail alignment returns complete trailing lines.
    const tailSlice = await read_chapter_slice(book, 0, 0, 10, scope, { align: "end" });
    expect(tailSlice.text).toBe("林间小道上，少年遇见了神秘老人。");
  });

  it("#68: preserves <ruby> base + annotations and <aside> notes for AI while keeping search/jumps accurate", async () => {
    const rubyAsideChapter = `<html xmlns="http://www.w3.org/1999/xhtml" xmlns:epub="http://www.idpf.org/2007/ops">
      <head><title>注音与注释章</title></head>
      <body>
        <h1>序章</h1>
        <p>但是对于<ruby><rb>我</rb><rp>（</rp><rt>boku</rt><rp>）</rp></ruby>来说，<ruby><rb>東</rb><rt>とう</rt><rb>京</rb><rt>きょう</rt></ruby>很遥远。</p>
        <note><p>涩谷10Q的商店窗户。</p><aside epub:type="footnote"><p>注：neta 涩谷 109。</p></aside></note>
        <aside class="editor-note" hidden="hidden"><p>附注：星美次郎是穿女装的男生。</p></aside>
      </body>
    </html>`;
    const bytes = await buildEpub({
      version: 3,
      title: "注音测试",
      chapters: [{ id: "c1", href: "ch1.xhtml", content: rubyAsideChapter }],
      toc: [{ label: "序章", href: "ch1.xhtml" }],
    });
    const book = await loadBook(bytes);
    const scope = { currentSpineIndex: 0, allowSpoiler: false };
    const text = await read_chapter_text(book, 0, scope);
    expect(text).toContain("但是对于我（boku）来说，東（とう）京（きょう）很遥远。");
    expect(text).not.toContain("（（boku））");
    expect(text).toContain("注：neta 涩谷 109。");
    expect(text).toContain("附注：星美次郎是穿女装的男生。");

    // In-book search still matches base text and resolves jump targets cleanly even from ruby-formatted snippets.
    const hits = await search_book(book, "但是对于我来说", 10, 5, scope);
    expect(hits).toHaveLength(1);
    expect(hits[0]?.searchResult?.textHits?.length).toBeGreaterThan(0);
    const resolved = await resolveCitationSearchResult(book, {
      spineIndex: 0,
      chapterTitle: "序章",
      snippet: "但是对于我（boku）来说，東（とう）京（きょう）很遥远。",
      charOffset: hits[0]!.charOffset,
    });
    expect(resolved?.spineIndex).toBe(0);
    expect(resolved?.textHits?.length).toBeGreaterThan(0);

    // Line-aligned windowing never cuts mid-line even when budget is tighter than a single line.
    const multiLine = "第一行完整内容\n第二行关键句子包含很多信息\n第三行收尾内容";
    expect(sliceCompleteLines(multiLine, 10, 5).text).toBe("第二行关键句子包含很多信息");
    expect(sliceCompleteLinesAround(multiLine, 12, 5).text).toBe("第二行关键句子包含很多信息");
    expect(sliceCompleteLinesAround(multiLine, 12, 22).text).toBe("第二行关键句子包含很多信息\n第三行收尾内容");
    expect(sliceCompleteLinesAround(multiLine, 12, 32).text).toBe(multiLine);
  });

  it("matches EPUB TOC titles with OEBPS/archiveReferences paths and excludes linear=no nav chapters", async () => {
    const resources = new Map<string, Resource>([
      [
        "OEBPS/Text/part0001.xhtml",
        {
          path: "OEBPS/Text/part0001.xhtml",
          data: new TextEncoder().encode(
            `<html><body><p>\n    第一段内容，\n    含多余缩进。\n</p>\n\n<p>   </p>\n<p>第二段关键字：灯塔。</p></body></html>`,
          ),
          mediaType: "application/xhtml+xml",
          loaded: true,
        },
      ],
      [
        "OEBPS/nav.xhtml",
        {
          path: "OEBPS/nav.xhtml",
          data: new TextEncoder().encode("<html><body><nav><p>目录 灯塔 关键字</p></nav></body></html>"),
          mediaType: "application/xhtml+xml",
          loaded: true,
        },
      ],
    ]);
    const manifest = new Map<string, ManifestItem>([
      ["p1", { id: "p1", href: "Text/part0001.xhtml", mediaType: "application/xhtml+xml", properties: [] }],
      ["nav", { id: "nav", href: "nav.xhtml", mediaType: "application/xhtml+xml", properties: ["nav"] }],
    ]);
    const references = new ArchiveReferences(resources);
    const book: Book = {
      version: 3,
      opfPath: "OEBPS/content.opf",
      metadata: { title: "灯塔记", identifier: "urn:test:nav", language: "zh" },
      manifest,
      spine: [
        { idref: "p1", linear: true },
        { idref: "nav", linear: false },
      ],
      guide: [],
      toc: [{ label: "序章 · 海边灯塔", href: references.href("OEBPS/Text/part0001.xhtml", "sec1"), children: [] }],
      resources,
      archiveReferences: references,
      fixedLayout: false,
      issues: [],
      drmProtected: false,
    };

    // Must read the TOC label instead of falling back to "part0001".
    expect(chapterTitleAt(book, 0)).toBe("序章 · 海边灯塔");
    expect(isLinearChapter(book, 0)).toBe(true);
    expect(isLinearChapter(book, 1)).toBe(false);
    expect(linearChapterOrder(book, 0)).toBe(1);
    expect(linearChapterOrder(book, 1)).toBe(0);

    // list_chapters and search_book must never expose linear="no" nav items.
    const listed = list_chapters(book, 99, { currentSpineIndex: 0, allowSpoiler: true });
    expect(listed.map((c) => c.spineIndex)).toEqual([0]);
    expect(listed[0]?.title).toBe("序章 · 海边灯塔");

    const hits = await search_book(book, "灯塔", 99, 10, { currentSpineIndex: 0, allowSpoiler: true });
    expect(hits.map((h) => h.spineIndex)).toEqual([0]);

    // Extracted text collapses raw XHTML newlines/indentation so no empty \n\n lines waste tokens.
    const plain = await read_chapter_text(book, 0, { currentSpineIndex: 0, allowSpoiler: false });
    expect(plain).not.toContain("\n\n");
    expect(plain).toBe("第一段内容， 含多余缩进。\n第二段关键字：灯塔。");
    expect(compactExtractedText("\n  A \n  B \u0000 \n \u0000  C  ")).toBe("A B\nC");
  });

  it("#49: resolves chapter numbers/titles despite frontmatter offset and picks co-occurring multi-term hits", async () => {
    const padding = "这是普通背景描写，用于拉远前文和关键段落的距离。".repeat(30);
    const bytes = await buildEpub({
      version: 3,
      title: "狱门测试",
      chapters: [
        { id: "cov", href: "cover.xhtml", content: chapter("封面", "") },
        { id: "ill", href: "ill1.xhtml", content: chapter("彩插", "") },
        { id: "c1", href: "ch1.xhtml", content: chapter("一 花天井之主", `抚子刚走上山坡。${padding}后来抚子在宇治桥遇见了撑伞的黑衣女子。`) },
        { id: "c2", href: "ch2.xhtml", content: chapter("二 夹缝宅邸", "八裂岛家在战前销声匿迹，宅邸藏在夹缝之中。") },
        { id: "c3", href: "ch3.xhtml", content: chapter("三 终局", "最后的真相终于揭开，两人平安离开。") },
      ],
      toc: [
        { label: "封面", href: "cover.xhtml" },
        { label: "彩插", href: "ill1.xhtml" },
        { label: "一 花天井之主", href: "ch1.xhtml" },
        { label: "二 夹缝宅邸", href: "ch2.xhtml" },
        { label: "三 终局", href: "ch3.xhtml" },
      ],
    });
    const book = await loadBook(bytes);
    expect(parseChapterOrdinal("一")).toBe(1);
    expect(parseChapterOrdinal("十二")).toBe(12);
    expect(parseChapterOrdinal("103")).toBe(103);

    const allAllowed = list_chapters(book, 99, { currentSpineIndex: 2, allowSpoiler: true });
    // Even though spine 0 and 1 are cover/illustration, "第一章" and "花天井之主" both resolve to spine 2.
    expect(findMatchingChaptersForQuestion(book, "第一章讲了什么？", allAllowed, 2, true).matched.map((c) => c.spineIndex)).toEqual([2]);
    expect(findMatchingChaptersForQuestion(book, "《花天井之主》发生了什么？", allAllowed, 2, true).matched.map((c) => c.spineIndex)).toEqual([2]);
    expect(findMatchingChaptersForQuestion(book, "最后一章结局是什么？", allAllowed, 2, true).matched.map((c) => c.spineIndex)).toEqual([4]);

    // When spoilers are off at spine 2, asking about Chapter 3 reports it as blockedBySpoiler instead of leaking it.
    const spoilerSafe = list_chapters(book, 2, { currentSpineIndex: 2, allowSpoiler: false });
    const blocked = findMatchingChaptersForQuestion(book, "第三章讲了什么？", spoilerSafe, 2, false);
    expect(blocked.matched).toEqual([]);
    expect(blocked.blockedBySpoiler.map((c) => c.spineIndex)).toEqual([4]);

    // Multi-term co-occurrence picks the later paragraph where "抚子" and "宇治桥" co-occur instead of page-1 "抚子".
    const coHits = await search_book_multi(book, ["抚子", "宇治桥"], 99, 4, { currentSpineIndex: 2, allowSpoiler: true });
    expect(coHits[0]?.spineIndex).toBe(2);
    expect(coHits[0]?.snippet).toContain("宇治桥");
    expect(coHits[0]?.charOffset).toBeGreaterThan(200);
    expect(coHits[0]?.searchResult?.textHits?.length).toBeGreaterThan(0);

    // Slice search result and multi-line snippet resolution both produce valid canonical SearchResults.
    const sliceRes = await buildSliceSearchResult(book, 3, 0);
    expect(sliceRes?.spineIndex).toBe(3);
    expect(sliceRes?.textHits?.length).toBeGreaterThan(0);
    const multilineResolved = await resolveCitationSearchResult(book, {
      spineIndex: 3,
      chapterTitle: "二 夹缝宅邸",
      snippet: "二 夹缝宅邸\n八裂岛家在战前销声匿迹，宅邸藏在夹缝之中。",
      charOffset: 6,
    });
    expect(multilineResolved?.spineIndex).toBe(3);
    expect(multilineResolved?.textHits?.length).toBeGreaterThan(0);
  });

  it("centers selection context deep inside long chapters, resolves natural current-chapter refs, and aligns linear chapter counts", async () => {
    const lead = "铺垫段落。".repeat(900); // ~4500 chars before the selected passage
    const targetSentence = "关键的青铜钥匙藏在钟楼阁楼的红砖缝隙里。";
    const tail = "后续余波。".repeat(250);
    const longChapter = `<html xmlns="http://www.w3.org/1999/xhtml"><head><title>长章</title></head><body><h1>第一章 长章</h1><p>${lead}</p><p>前置提示句。${targetSentence}后置补充句。</p><p>${tail}</p></body></html>`;
    const bytes = await buildEpub({
      version: 3,
      title: "长章测试",
      chapters: [
        { id: "navdoc", href: "nav.xhtml", content: chapter("目录", "目录"), linear: false },
        { id: "c1", href: "c1.xhtml", content: longChapter },
        { id: "c2", href: "c2.xhtml", content: chapter("第二章 结局", "终章正文。") },
      ],
      toc: [
        { label: "第一章 长章", href: "c1.xhtml" },
        { label: "第二章 结局", href: "c2.xhtml" },
      ],
    });
    const book = await loadBook(bytes);

    // Selection explain context must center around char ~4500 instead of reading only offset 0..2400.
    const centered = await read_chapter_context_around_selection(book, 1, targetSentence, 2400, {
      currentSpineIndex: 1,
      allowSpoiler: false,
    });
    expect(centered.charOffset).toBeGreaterThan(2000);
    expect(centered.text).toContain("前置提示句");
    expect(centered.text).toContain(targetSentence);
    expect(centered.text).toContain("后置补充句");

    // Prompt context must report linear chapter order (1/2) rather than raw spineIndex (2/3).
    expect(linearChapterCount(book)).toBe(2);
    const promptCtx = bookPromptContextFrom(book, 1, "zh-CN");
    expect(promptCtx.currentChapterIndex).toBe(0);
    expect(promptCtx.totalChapters).toBe(2);

    // Natural phrasing ("这一页" / "正在读的这章") resolves to current chapter, and non-linear
    // currentSpineIndex never falls back to the final chapter under spoiler-allowed mode.
    const allAllowed = list_chapters(book, 99, { currentSpineIndex: 1, allowSpoiler: true });
    expect(findMatchingChaptersForQuestion(book, "这一页讲了什么？", allAllowed, 1, true).matched.map((c) => c.spineIndex)).toEqual([1]);
    expect(findMatchingChaptersForQuestion(book, "正在读的这章重点是什么？", allAllowed, 1, true).matched.map((c) => c.spineIndex)).toEqual([1]);
    expect(findMatchingChaptersForQuestion(book, "当前章讲了什么？", allAllowed, 0, true).matched.map((c) => c.spineIndex)).toEqual([1]);
  });
});
