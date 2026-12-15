import { describe, expect, it, vi } from "vitest";
import { buildDocument, createSearchSession, extractSearchText, extractVisibleText, normalizeQueryPart, searchBook } from "./search";
import type { Book } from "./types";

function fakeBook(chapters: string[], tocLabels = chapters.map((_, i) => `第${i + 1}章`)): Book {
  const spine = chapters.map((_, i) => ({ idref: `c${i}`, linear: true }));
  const manifest = new Map(chapters.map((_, i) => [
    `c${i}`,
    { id: `c${i}`, href: `Text/c${i}.xhtml`, mediaType: "application/xhtml+xml", properties: [] },
  ]));
  return {
    version: 3,
    opfPath: "OEBPS/content.opf",
    metadata: { title: "测试", identifier: "test", language: "zh" },
    manifest,
    spine,
    guide: [],
    toc: chapters.map((_, i) => ({ label: tocLabels[i], href: `OEBPS/Text/c${i}.xhtml`, children: [] })),
    resources: new Map(chapters.map((content, i) => [
      `OEBPS/Text/c${i}.xhtml`,
      { path: `OEBPS/Text/c${i}.xhtml`, data: new TextEncoder().encode(content), mediaType: "application/xhtml+xml" },
    ])),
    fixedLayout: false,
    issues: [],
    drmProtected: false,
  };
}

describe("current-book search core", () => {
  it("normalizes NFKC, case, soft hyphen and layout whitespace", () => {
    expect(normalizeQueryPart(" ＡＢ\u00ad c\n ")).toBe("abc");
  });

  it("extracts visible text, excludes non-content elements and preserves block boundaries", async () => {
    const text = extractVisibleText(await (await import("./parseXml")).parseXmlText(
      "<html><head><title>头</title></head><body><p>甲<span>乙</span></p><script>坏</script><p>丙</p><aside epub:type='footnote'>注</aside><style>坏</style></body></html>",
      "text/html",
    ));
    expect(text.replaceAll("\u0000", "\n")).toBe("甲乙\n丙");
    const doc = buildDocument(text);
    expect(doc.normalized).toContain("甲乙");
    expect(doc.normalized).not.toContain("甲乙丙");
    expect(doc.rawStarts).toBeInstanceOf(Uint32Array);
    expect(doc.rawEnds).toBeInstanceOf(Uint32Array);
    expect(doc.anchorStarts).toBeInstanceOf(Uint32Array);
  });

  it("parses valid EPUB XHTML as XML so self-closing head tags cannot swallow body text", async () => {
    const source = `<?xml version="1.0" encoding="utf-8"?>
      <html xmlns="http://www.w3.org/1999/xhtml"><head><title/><meta charset="utf-8"/></head>
      <body><p>Windows WebView2 也必须可以搜索</p></body></html>`;
    expect((await extractSearchText(source)).replaceAll("\u0000", "\n").trim()).toBe("Windows WebView2 也必须可以搜索");
    const results = await searchBook(fakeBook([source]), "必须可以搜索", { yieldToHost: async () => {} });
    expect(results).toHaveLength(1);
  });

  it("falls back to the tolerant HTML parser for malformed legacy chapters", async () => {
    const source = "<html><body><p>旧书正文<p>仍能搜索</body></html>";
    const results = await searchBook(fakeBook([source]), "仍能搜索", { yieldToHost: async () => {} });
    expect(results).toHaveLength(1);
  });

  it("returns anchor-coordinate offsets and original ranges", async () => {
    const book = fakeBook(["<body><p>Ａ b<span>c</span></p></body>"], ["目标"]);
    const results = await searchBook(book, "abc", { yieldToHost: async () => {} });
    expect(results).toHaveLength(1);
    expect(results[0]).toMatchObject({
      spineIndex: 0,
      chapterPath: "OEBPS/Text/c0.xhtml",
      chapterTitle: "目标",
      textOffset: 0,
      textSnippet: "Ａbc",
      matchedText: "Ａ bc",
      matchType: "phrase",
      snippetMatchRanges: [{ start: 0, end: 4 }],
    });
    expect(results[0].originalRange.end).toBeGreaterThan(results[0].originalRange.start);
    expect(results[0].textHits).toEqual([{ start: 0, end: 3, exactText: "Ａbc" }]);
    expect(results[0].occurrence).toEqual({
      hits: [{ start: 0, end: 3, exactText: "Ａbc" }],
      before: "",
      after: "",
    });
  });

  it("maps surrogate pairs and NFKC expansions without per-character objects", async () => {
    const book = fakeBook(["<body><p>😀ﬃ</p></body>"]);
    const emoji = await searchBook(book, "😀", { yieldToHost: async () => {} });
    const ligature = await searchBook(book, "ffi", { yieldToHost: async () => {} });
    expect(emoji[0]).toMatchObject({ textOffset: 0, matchedText: "😀" });
    expect(ligature[0]).toMatchObject({ textOffset: 1, matchedText: "ﬃ" });
    const document = buildDocument("😀ﬃ");
    expect(document.normalized).toBe("😀ffi");
    expect(document.normalizedUnitToEntry).toBeInstanceOf(Uint32Array);
    expect(document.normalizedUnitToEntry.length).toBe(document.normalized.length);
    expect(document.rawStarts.length).toBe(4);
  });

  it("centers the same hit in chapter text and the larger native UTF-16 excerpt", async () => {
    const text = `${"前".repeat(70)}命中${"后".repeat(120)}`;
    const book = fakeBook([`<p>${text}</p>`]);
    const expected = {
      snippet: `${"前".repeat(18)}命中${"后".repeat(56)}`,
      snippetMatchRanges: [{ start: 18, end: 20 }],
    };
    const [hit] = await searchBook(book, "命中");
    expect(hit).toMatchObject({ ...expected, originalRange: { start: 70, end: 72 } });

    const context = text.slice(70 - 48, 72 + 96).split("").map(unit => unit.charCodeAt(0));
    book.scanChapters = async (_paths, _phrase, _tokens, _signal, request) => request?.mode === "count"
      ? [{ kind: "count", count: 1 }]
      : [{ kind: "window", rows: [{ context, keywords: false, ranges: [[70, 72]] }] }];
    const session = createSearchSession(book);
    try {
      const query = session.startQuery("命中");
      await query.finished;
      expect(await query.window(0, 1)).toMatchObject([expected]);
    } finally { session.dispose(); }
  });

  it("expands both cut edges around surrogate pairs without shifting the highlight", async () => {
    const before = `😀${"前".repeat(17)}`;
    const after = `${"后".repeat(55)}𠮷`;
    const book = fakeBook([`<p>外${before}命😀中${after}外</p>`]);
    const [hit] = await searchBook(book, "命😀中");
    expect(hit.snippet).toBe(`${before}命😀中${after}`);
    expect(hit.snippetMatchRanges).toEqual([{ start: 19, end: 23 }]);
  });

  it("builds the anchor snippet from the hit onward and caps it at 32 code points", async () => {
    const book = fakeBook([`<body><p>命中${"后".repeat(64)}</p></body>`]);
    const results = await searchBook(book, "命中", { yieldToHost: async () => {} });
    expect(results[0].textSnippet).toBe("命中" + "后".repeat(30));
    expect(Array.from(results[0].textSnippet)).toHaveLength(32);
  });

  it("does keyword AND only within one block, without crossing paragraphs", async () => {
    const book = fakeBook(["<body><p>校园生活有少女</p><p>校园生活</p></body>"]);
    const results = await searchBook(book, "校园 少女", { yieldToHost: async () => {} });
    expect(results.some((result) => result.matchType === "keywords")).toBe(true);
    expect(results.filter((result) => result.matchType === "keywords")).toHaveLength(1);
    const keyword = results.find((result) => result.matchType === "keywords");
    expect(keyword?.snippetMatchRanges).toHaveLength(2);
    expect(keyword?.textHits).toHaveLength(2);
    const cross = await searchBook(fakeBook(["<body><p>校园</p><p>少女</p></body>"]), "校园少女", { yieldToHost: async () => {} });
    expect(cross).toHaveLength(0);
  });

  it("reuses completed chapter documents and prefers phrase over duplicate keywords", async () => {
    const book = fakeBook(["<p>校园少女</p>", "<p>校园生活</p>"]);
    const textFor = vi.fn((path: string) => path.endsWith("c0.xhtml") ? "<p>校园少女</p>" : "<p>校园生活</p>");
    const session = createSearchSession(book, { textFor, yieldToHost: async () => {} });
    const first = await session.search("校园 少女");
    expect(first).toHaveLength(1);
    expect(first[0].matchType).toBe("phrase");
    await session.search("校园");
    expect(textFor).toHaveBeenCalledTimes(2);
    session.dispose();
    await expect(session.search("校园")).rejects.toThrow("搜索会话已释放");
  });

  it("reports progress, yields, respects result limits and aborts", async () => {
    const book = fakeBook(["<p>abc abc</p>", "<p>abc</p>"]);
    const progress: number[] = [];
    const yields = vi.fn(async () => {});
    const results = await searchBook(book, "abc", {
      maxResults: 1,
      onProgress: (value) => progress.push(value.completed),
      yieldToHost: yields,
    });
    expect(results).toHaveLength(1);
    expect(progress).toEqual([1]);
    expect(yields).not.toHaveBeenCalled();
    const controller = new AbortController();
    controller.abort();
    await expect(searchBook(book, "abc", { signal: controller.signal, yieldToHost: async () => {} })).rejects.toMatchObject({ name: "AbortError" });
  });
});


describe("reader query result windows", () => {
  it("publishes a stable prefix before the next chapter and resumes through the last occurrence", async () => {
    const book = fakeBook([`<p>${"猫".repeat(102)}</p>`, "<p>😀<ruby>猫<rt>ねこ</rt></ruby></p>"]);
    const session = createSearchSession(book);
    const query = session.startQuery("猫", { onUpdate(snapshot) {
      if (snapshot.status === "scanning" && snapshot.completed === 1) query.pause();
    } });
    try {
      expect(await query.finished).toMatchObject({ status: "paused", count: 102, completed: 1 });
      expect(await query.window(101, 2)).toHaveLength(1);
      expect(await query.resume()).toMatchObject({ status: "complete", count: 103, completed: 2 });
      const rows = await query.window(101, 2);
      expect(rows.map(row => row.spineIndex)).toEqual([0, 1]);
      expect(rows[1]).not.toHaveProperty("occurrence");
      expect(await query.resolve(102)).toMatchObject({ spineIndex: 1, originalRange: { start: 2, end: 3 }, matchedText: "猫" });
      session.startQuery("新词");
      await expect(query.resolve(102)).rejects.toMatchObject({ name: "AbortError" });
    } finally { session.dispose(); }
  });

  it("keeps published hits on chapter failure and retries from that chapter", async () => {
    let unavailable = true;
    const session = createSearchSession(fakeBook(["", ""]), { textFor: path => {
      if (path.endsWith("c1.xhtml") && unavailable) return undefined;
      return "<p>ﬃ</p>";
    } });
    const query = session.startQuery("f");
    try {
      expect(await query.finished).toMatchObject({ status: "error", completed: 1, count: 1 });
      expect(await query.window(0, 5)).toHaveLength(1);
      unavailable = false;
      expect(await query.resume()).toMatchObject({ status: "complete", completed: 2, count: 2 });
      expect(await query.resolve(1)).toMatchObject({ matchedText: "ﬃ", spineIndex: 1 });
    } finally { session.dispose(); }
  });
});
