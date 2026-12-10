import { describe, expect, it } from "vitest";
import { parseXmlText } from "./parseXml";
import {
  BLOCK_BOUNDARY,
  CORPUS_NORMALIZER_VERSION,
  CORPUS_PARSER_VERSION,
  buildDocument,
  createCorpusChapter,
  extractCorpusChapter,
  extractSearchText,
  extractSearchTextSegments,
  extractVisibleCorpus,
  normalizeCorpusText,
} from "./corpus";

describe("shared visible corpus", () => {
  it("retains structural content types while preserving search text", async () => {
    const source = "<html><head>ignored</head><body><h1>标题</h1><p>甲<span>乙</span></p><aside epub:type='footnote'>注</aside><p>丙</p></body></html>";
    const document = await parseXmlText(source, "application/xml");
    const blocks = extractVisibleCorpus(document);
    expect(blocks.map((block) => [block.contentType, block.originalText])).toEqual([
      ["heading", "标题"], ["paragraph", "甲乙"], ["paragraph", "丙"],
    ]);
    expect(await extractSearchText(source)).toBe(`标题${BLOCK_BOUNDARY}甲乙${BLOCK_BOUNDARY}丙`);
  });

  it("uses the same uninterrupted ruby base text for indexed blocks and current-book search", async () => {
    const body = "<body><p>前<ruby>汉<rt>hàn</rt><rb>字</rb><rp>（</rp><rtc><rt>zì</rt></rtc><rp>）</rp></ruby>后</p><p>下一句</p></body>";
    const document = await parseXmlText(body, "application/xml");
    const blocks = extractVisibleCorpus(document);
    expect(blocks.map(block => block.originalText)).toEqual(["前汉字后", "下一句"]);
    expect(await extractSearchText(body)).toBe(blocks.map(block => block.originalText).join(BLOCK_BOUNDARY));
  });

  it("can retain explicit footnotes without changing the search default", async () => {
    const document = await parseXmlText("<body><p>正文</p><aside epub:type='footnote'>注释</aside></body>", "application/xml");
    expect(extractVisibleCorpus(document).map((block) => block.contentType)).toEqual(["paragraph"]);
    expect(extractVisibleCorpus(document, { includeFootnotes: true }).map((block) => block.contentType)).toEqual(["paragraph", "footnote"]);
  });

  it("excludes note asides at any depth but keeps the note label and standalone asides", async () => {
    const source = "<body><p>甲<note>标<span><aside>隐藏</aside></span></note>乙</p><aside>旁白</aside><p>😀末</p></body>";
    const expected = `甲标乙${BLOCK_BOUNDARY}旁白${BLOCK_BOUNDARY}😀末`;
    expect(await extractSearchText(source)).toBe(expected);
    const projected = await extractSearchTextSegments(source);
    expect(projected.text).toBe(expected);
    expect(projected.segments.map(({ start, end }) => expected.slice(start, end))).toEqual(["甲", "标", "乙", "旁白", "😀末"]);
    const doc = await parseXmlText(source);
    expect(extractVisibleCorpus(doc).map(({ originalText }) => originalText)).toEqual(["甲标乙", "旁白", "😀末"]);
    expect(extractVisibleCorpus(doc, { includeFootnotes: true }).find(({ contentType }) => contentType === "footnote")?.originalText).toBe("隐藏");
  });

  it("normalizes an empty hidden aside before recovering malformed chapter HTML", async () => {
    const source = "<html><body><note><aside/>可见</note><p>尾声<br></p></body></html>";
    const text = `可见${BLOCK_BOUNDARY}尾声`;
    expect(await extractSearchText(source)).toBe(text + BLOCK_BOUNDARY);
    expect((await extractSearchTextSegments(source)).text).toBe(text + BLOCK_BOUNDARY);
    const chapter = await extractCorpusChapter({ bookFingerprint: "book", chapterPath: "loose.xhtml", chapterTitle: "章", spineIndex: 0 }, source);
    expect(chapter.text).toBe(text);
  });

  it("preserves semantic parent types through nested blocks and line breaks", async () => {
    const document = await parseXmlText(
      "<body><section epub:type='toc'><p>目录一<br/>目录二</p><ul><li>目录三</li></ul></section><section epub:type='copyright-page'><p>版权</p></section></body>",
      "application/xml",
    );
    const blocks = extractVisibleCorpus(document);
    expect(blocks.map((block) => [block.contentType, block.originalText])).toEqual([
      ["toc", "目录一"], ["toc", "目录二"], ["toc", "目录三"], ["copyright", "版权"],
    ]);
  });

  it("normalizes Unicode whitespace to one space and trims it", () => {
    expect(normalizeCorpusText("  Ａ\u00a0 B\n\t C\u00ad ")).toBe("a b c");
  });

  it("omits image-only layout whitespace from the persisted corpus", async () => {
    const document = await parseXmlText(
      "<html><body>\n <div><svg><image href='cover.jpg'/></svg></div>\n </body></html>",
      "application/xml",
    );
    expect(extractVisibleCorpus(document)).toEqual([]);
    const chapter = createCorpusChapter(
      { bookFingerprint: "book", chapterPath: "cover.xhtml", chapterTitle: "封面", spineIndex: 0 },
      [{
        contentType: "body",
        originalText: "\n  \n",
        normalizedText: "",
        originalRange: { start: 0, end: 4 },
        textAnchor: { start: 0, end: 0, snippet: "" },
      }],
    );
    expect(chapter).toMatchObject({ text: "", blocks: [] });
  });

  it("creates global text anchors compatible with the paginator coordinate", () => {
    const chapter = createCorpusChapter(
      { bookFingerprint: "book", chapterPath: "text/ch1.xhtml", chapterTitle: "一", spineIndex: 0 },
      [
        { contentType: "paragraph", originalText: "Ａ b", normalizedText: "", originalRange: { start: 0, end: 0 }, textAnchor: { start: 0, end: 0, snippet: "" } },
        { contentType: "paragraph", originalText: "😀c", normalizedText: "", originalRange: { start: 0, end: 0 }, textAnchor: { start: 0, end: 0, snippet: "" } },
      ],
    );
    expect(chapter.blocks.map((block) => block.textAnchor)).toEqual([
      { start: 0, end: 2, snippet: "Ａb" },
      { start: 2, end: 4, snippet: "😀c" },
    ]);
    expect(buildDocument(chapter.text).anchorStarts[2]).toBe(2);
    expect(chapter.parserVersion).toBe(CORPUS_PARSER_VERSION);
    expect(chapter.normalizerVersion).toBe(CORPUS_NORMALIZER_VERSION);
  });

  it("keeps surrogate-pair UTF-16 ranges correct for long chunks", async () => {
    const text = "😀".repeat(80) + "。" + "尾";
    const document = await parseXmlText(`<body><p>${text}</p></body>`, "application/xml");
    const chapter = createCorpusChapter(
      { bookFingerprint: "book", chapterPath: "text/long.xhtml", chapterTitle: "长", spineIndex: 0 },
      extractVisibleCorpus(document),
    );
    expect(chapter.blocks[0].originalRange).toEqual({ start: 0, end: text.length });
    expect(chapter.blocks[0].textAnchor.end).toBe(Array.from(text).length);
  });

  it("advances UTF-16 and anchor offsets independently through repeated blocks", async () => {
    const doc = await parseXmlText(`<body>${"<p> 😀甲 </p><p>　</p>".repeat(512)}<p>尾</p></body>`);
    const chapter = createCorpusChapter(
      { bookFingerprint: "book", chapterPath: "many.xhtml", chapterTitle: "章", spineIndex: 0 },
      extractVisibleCorpus(doc),
    );
    expect(chapter.blocks).toHaveLength(513);
    expect(chapter.blocks[511]).toMatchObject({ originalRange: { start: 3066, end: 3071 }, textAnchor: { start: 1022, end: 1024, snippet: "😀甲" } });
    expect(chapter.blocks[512]).toMatchObject({ originalRange: { start: 3072, end: 3073 }, textAnchor: { start: 1024, end: 1025, snippet: "尾" } });
  });
});
