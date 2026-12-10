import { parseHTML } from "linkedom";
import { describe, expect, it } from "vitest";
import { projectRubyQuote } from "./rubyQuote";
import {
  MAX_ANCHOR_SNIPPET_CODE_POINTS,
  buildVisibleTextIndex,
  captureTextSelection,
  resolveTextRangeOffsets,
  resolveTextAnchorOffset,
  sanitizePersistedTextAnchor,
} from "./textAnchor";

function chapter(markup: string): { document: Document; viewer: HTMLElement } {
  const { document } = parseHTML(`<html><body><epub-viewer id="epub-viewer">${markup}</epub-viewer></body></html>`);
  return { document: document as unknown as Document, viewer: document.getElementById("epub-viewer") as HTMLElement };
}

describe("visible text anchor index", () => {
  it("counts deep p>a>span text exactly once and uses Unicode code points", () => {
    const { document, viewer } = chapter("<p>甲<a><span>😀乙</span></a></p><p> 丙\n丁 </p>");
    const index = buildVisibleTextIndex(document, viewer);
    expect(index.text).toBe("甲😀乙丙丁");
    expect(index.totalChars).toBe(5);
    // UTF-16 raw offset 2 is immediately after 😀, but persisted offset is
    // code-point based: 甲 + 😀 = 2 rather than 3 UTF-16 units.
    expect(index.offsetForNode(document.querySelector("span")!.firstChild!, 2)).toBe(2);
    expect(index.offsetForNode(document.querySelector("span")!.firstChild!, 1)).toBe(1);
  });

  it("excludes hidden/script/style and footnote text without changing chapter DOM or styles", () => {
    const { document, viewer } = chapter(
      '<p style="color:red">正文</p><script>bad()</script><style>.x{display:none}</style><p hidden>隐藏</p><aside epub:type="footnote">脚注</aside>'
    );
    const before = viewer.innerHTML;
    const index = buildVisibleTextIndex(document, viewer);
    expect(index.text).toBe("正文");
    expect(viewer.innerHTML).toBe(before);
    expect(document.querySelector("p")?.getAttribute("style")).toBe("color:red");
  });

  it("counts visible media units once for media-only chapters", () => {
    const { document, viewer } = chapter('<svg><image href="x"/></svg><img src="y"><img hidden src="z">');
    const index = buildVisibleTextIndex(document, viewer);
    expect(index.totalChars).toBe(0);
    expect(index.mediaUnits).toBe(2);
  });

  it("projects Ruby for sharing while retaining the original annotation coordinates", () => {
    const { document, viewer } = chapter('<p>甲<ruby>東京<rp>（</rp><rt>とうきょう</rt><rp>）</rp></ruby>😀<ruby>漢<rt>かん</rt>字<rt>じ</rt></ruby>。</p>');
    const index = buildVisibleTextIndex(document, viewer);
    expect(index.originalTextForOffsets(0, index.totalChars)).toBe("甲東京（とうきょう）😀漢かん字じ。");
    const projection = projectRubyQuote(index.sourceSlicesForOffsets(0, index.totalChars)!);
    expect(projection).toEqual({
      text: "甲東京😀漢字。", offsets: [0, 1, 2, 10, 11, 14, 16],
      readings: [{ start: 1, end: 3, text: "とうきょう" }, { start: 4, end: 5, text: "かん" }, { start: 5, end: 6, text: "じ" }],
    });
    expect(projectRubyQuote(index.sourceSlicesForOffsets(1, 3)!)).toMatchObject({ readings: [{ text: "とうきょう" }] });
    expect(projectRubyQuote(index.sourceSlicesForOffsets(2, 3)!)).toMatchObject({ text: "京", readings: [] });
  });

  it("validates original offsets, searches snippets linearly after drift, and chooses the nearest duplicate", () => {
    const { document, viewer } = chapter("<p>甲共享乙共享丙</p>");
    const index = buildVisibleTextIndex(document, viewer);
    expect(resolveTextAnchorOffset(index, { textOffset: 4, textSnippet: "共享" })).toBe(4);
    expect(resolveTextAnchorOffset(index, { textOffset: 5, textSnippet: "共享" })).toBe(4);
    expect(resolveTextAnchorOffset(index, { textOffset: 5, textSnippet: "不存在" })).toBeNull();
  });

  it("maps corpus snippets across ruby without changing native anchor coordinates", () => {
    const { document, viewer } = chapter("<p>甲<ruby>律<rt>りつ</rt></ruby>乙<ruby>法<rt>ほう</rt></ruby>丙</p>");
    const index = buildVisibleTextIndex(document, viewer);
    expect(resolveTextAnchorOffset(index, { textOffset: 2, textSnippet: "乙法丙", textCoordinates: "corpus" })).toBe(4);
    expect(resolveTextAnchorOffset(index, { textOffset: 3, textSnippet: "乙法丙", textCoordinates: "corpus" })).toBe(4);
    expect(resolveTextAnchorOffset(index, { textOffset: 2, textSnippet: index.snippetAt(2) })).toBe(2);
  });

  it("relocates native bookmarks in DOM coordinates even if the corpus offset matches exactly", () => {
    const { document, viewer } = chapter("<p>甲<ruby>乙<rt>同前</rt></ruby>丙同</p>");
    const index = buildVisibleTextIndex(document, viewer);
    const bookmark = { textOffset: 3, textSnippet: "同" };
    expect(resolveTextAnchorOffset(index, bookmark)).toBe(2);
    expect(resolveTextRangeOffsets(index, {
      startTextOffset: 3, startTextSnippet: "同", endTextOffset: 4, endTextSnippet: "同",
    })).toEqual({ start: 2, end: 3 });
    expect(resolveTextAnchorOffset(index, { ...bookmark, textCoordinates: "corpus" })).toBe(5);
  });

  it("does not accept a ruby reading as a corpus snippet or offset-only target", () => {
    const { document, viewer } = chapter("<p>甲<ruby>乙<rt>同</rt></ruby>同<ruby>丙<rt>末</rt></ruby></p>");
    const index = buildVisibleTextIndex(document, viewer);
    const corpus = { textOffset: 2, textSnippet: "同", textCoordinates: "corpus" } as const;
    expect(resolveTextAnchorOffset(index, corpus)).toBe(3);
    expect(resolveTextAnchorOffset(index, { ...corpus, textSnippet: "末" })).toBeNull();
    expect(resolveTextAnchorOffset(index, { ...corpus, textSnippet: null })).toBe(3);
    expect(resolveTextAnchorOffset(index, { ...corpus, textOffset: 4, textSnippet: null })).toBe(4);
  });

  it("relocates a bookmark whose old offset lies past the visible chapter end", () => {
    const { document, viewer } = chapter("<p>前文</p><note><aside>隐藏注释</aside></note><p>尾声</p>");
    const index = buildVisibleTextIndex(document, viewer);
    expect(index.text).toBe("前文尾声");
    expect(resolveTextAnchorOffset(index, { textOffset: 6, textSnippet: "尾声" })).toBe(2);
    expect(resolveTextAnchorOffset(index, { textOffset: 6, textSnippet: "缺失" })).toBeNull();
  });

  it("stores an exclusive range with a backward end snippet and recovers after bounded drift", () => {
    const { document, viewer } = chapter("<p><span>甲😀乙</span><span>丙丁</span></p>");
    const index = buildVisibleTextIndex(document, viewer);
    expect(index.snippetBefore(index.totalChars)).toBe("甲😀乙丙丁");
    const anchor = {
      startTextOffset: 1,
      endTextOffset: 5,
      startTextSnippet: "😀乙丙丁",
      endTextSnippet: "😀乙丙丁",
    };
    expect(resolveTextRangeOffsets(index, anchor, "😀乙丙丁")).toEqual({ start: 1, end: 5 });
    expect(
      resolveTextRangeOffsets(index, { ...anchor, startTextOffset: 0, endTextOffset: 4 }, "😀乙丙丁")
    ).toEqual({ start: 1, end: 5 });
  });

  it("keeps whitespace and surrogate pairs out of persisted offsets", () => {
    const { document, viewer } = chapter("<p>甲 \n <span>😀</span> 乙</p>");
    const index = buildVisibleTextIndex(document, viewer);
    expect(index.text).toBe("甲😀乙");
    expect(index.totalChars).toBe(3);
    expect(index.snippetBefore(3)).toBe("甲😀乙");
  });

  it("recovers chapter-end ranges from snippets or a quote despite stale offsets", () => {
    const { document, viewer } = chapter(`<p>前文</p><note><aside>${"注".repeat(5000)}</aside></note><p>😀尾声</p>`);
    const index = buildVisibleTextIndex(document, viewer);
    const anchor = { startTextOffset: 5002, endTextOffset: 5005, startTextSnippet: "😀尾声", endTextSnippet: "😀尾声" };
    expect(resolveTextRangeOffsets(index, anchor)).toEqual({ start: 2, end: 5 });
    expect(resolveTextRangeOffsets(index, { ...anchor, startTextSnippet: "旧内容" }, "😀 尾声")).toEqual({ start: 2, end: 5 });
    expect(resolveTextRangeOffsets(index, { ...anchor, endTextSnippet: null })).toBeNull();
  });

  it("rejects both raw and normalized selections beyond the storage limit", () => {
    const raw = `${" ".repeat(4097)}甲`;
    const { document, viewer } = chapter(`<p>${raw}</p>`);
    const text = document.querySelector("p")!.firstChild!;
    const index = buildVisibleTextIndex(document, viewer);
    const range = {
      collapsed: false,
      startContainer: text,
      endContainer: text,
      startOffset: 0,
      endOffset: raw.length,
      toString: () => raw,
      getClientRects: () => [{ left: 0, top: 0, right: 10, bottom: 10 }],
    } as unknown as Range;
    const selection = { rangeCount: 1, isCollapsed: false, getRangeAt: () => range } as unknown as Selection;
    expect(captureTextSelection(document, viewer, index, selection)).toBeNull();
  });

  it("anchors a multi-line selection menu to its terminal visible fragment", () => {
    const { document, viewer } = chapter("<p>第一行<br>第二行</p>");
    const paragraph = document.querySelector("p")!;
    const start = paragraph.firstChild!;
    const end = paragraph.lastChild!;
    const index = buildVisibleTextIndex(document, viewer);
    const range = {
      collapsed: false,
      startContainer: start,
      endContainer: end,
      startOffset: 0,
      endOffset: (end as Text).data.length,
      toString: () => "第一行第二行",
      intersectsNode: () => false,
      getClientRects: () => [
        { left: 400, top: 20, right: 700, bottom: 40 },
        { left: 120, top: 44, right: 210, bottom: 64 },
      ],
    } as unknown as Range;
    const selection = { rangeCount: 1, isCollapsed: false, getRangeAt: () => range } as unknown as Selection;
    expect(captureTextSelection(document, viewer, index, selection)?.rect).toEqual({
      left: 120,
      top: 44,
      right: 210,
      bottom: 64,
    });
  });

  it("rejects malformed persisted anchors and code-point snippets over the bounded limit", () => {
    expect(sanitizePersistedTextAnchor({ textOffset: -1, textSnippet: "甲" })).toEqual({ textOffset: null, textSnippet: null });
    expect(sanitizePersistedTextAnchor({ textOffset: 2 ** 53, textSnippet: "甲" })).toEqual({ textOffset: null, textSnippet: null });
    expect(sanitizePersistedTextAnchor({ textOffset: 2, textSnippet: "a b" })).toEqual({ textOffset: null, textSnippet: null });
    expect(
      sanitizePersistedTextAnchor({
        textOffset: 2,
        textSnippet: "😀".repeat(MAX_ANCHOR_SNIPPET_CODE_POINTS + 1),
      })
    ).toEqual({ textOffset: null, textSnippet: null });
  });

  it("indexes elements pre-order and retrieves them in O(1) via elementIndex", () => {
    const { document, viewer } = chapter("<p><span>一</span><span>二</span></p><div>三</div>");
    const index = buildVisibleTextIndex(document, viewer);
    const p = document.querySelector("p")!;
    const spans = document.querySelectorAll("span");
    const div = document.querySelector("div")!;
    expect(index.elementIndex(p)).toBe(0);
    expect(index.elementIndex(spans[0])).toBe(1);
    expect(index.elementIndex(spans[1])).toBe(2);
    expect(index.elementIndex(div)).toBe(3);
    expect(index.elementIndex(document.createElement("div"))).toBe(-1);
  });
});

describe("element start offsets (ER-0145)", () => {
  it("places empty, wrapping and trailing anchors at the text that follows, in DOM order only", () => {
    const { document, viewer } = chapter(
      '<p>Intro.</p><a id="c1"></a><h2>One</h2><p>Body</p><h2 id="c2"><span>Two</span></h2><p>End</p><a id="tail"></a>',
    );
    const index = buildVisibleTextIndex(document, viewer);
    expect(index.text).toBe("Intro.OneBodyTwoEnd");
    const ids = ["c2", "c1", "tail", "c1"];
    expect(index.offsetsBeforeNodes(ids.map((id) => document.getElementById(id)!)))
      .toEqual([index.text.indexOf("Two"), index.text.indexOf("One"), index.totalChars, index.text.indexOf("One")]);
    expect(index.offsetsBeforeNodes([viewer])).toEqual([0]);
    expect(index.offsetsBeforeNodes([])).toEqual([]);
  });
});

describe("element caret boundaries (ER-0146)", () => {
  it("maps a boundary at a <br> to the next line, or the end of the last line, inside its own block only", () => {
    const { document, viewer } = chapter('<p id="a">Lead</p><p id="poem">one<br>two<br><br><i>three</i><br></p><p id="empty"></p><p>Tail</p>');
    const index = buildVisibleTextIndex(document, viewer);
    expect(index.text).toBe("LeadonetwothreeTail");
    const poem = document.getElementById("poem")!;
    const br = (n: number) => Array.from(poem.childNodes).filter((c) => c.nodeName === "BR")[n];
    const at = (child: Node) => Array.from(poem.childNodes).indexOf(child as ChildNode);
    // Right of "one": the caret sits before the first <br>.
    expect(index.offsetForElementBoundary(poem, at(br(0)))).toBe(index.text.indexOf("two"));
    // The blank line between "two" and "three".
    expect(index.offsetForElementBoundary(poem, at(br(2)))).toBe(index.text.indexOf("three"));
    // After the last line: the end of "three" (normalized text is contiguous, so it equals where "Tail" starts).
    expect(index.offsetForElementBoundary(poem, at(br(3)))).toBe(index.text.indexOf("Tail"));
    expect(index.offsetForElementBoundary(poem, poem.childNodes.length)).toBe(index.text.indexOf("Tail"));
    expect(index.offsetForElementBoundary(poem, 0)).toBe(index.text.indexOf("one"));
    // An empty block borrows nothing from its neighbours; bad input is rejected.
    expect(index.offsetForElementBoundary(document.getElementById("empty")!, 0)).toBeNull();
    expect(index.offsetForElementBoundary(poem, poem.childNodes.length + 1)).toBeNull();
    expect(index.offsetForElementBoundary(poem.firstChild!, 0)).toBeNull();
  });
});
