import { describe, expect, it } from "vitest";
import { parseHTML } from "linkedom";
import { buildVisibleTextIndex } from "./textAnchor";
import { buildTtsChapterTextMap, buildTtsRange, resolveVisibleTtsOffset } from "./ttsChapterMap";
import { segmentChapterText } from "../core/tts/segmenter";

describe("ttsChapterMap", () => {
  it("handles Japanese furigana vs Chinese light-novel ruby glosses cleanly", () => {
    const jaHtml =
      "<!doctype html><html lang='ja'><body><div id='viewer'>" +
      "<p><ruby>空橋星羅<rp>(</rp><rt>そらはしせいら</rt><rp>)</rp></ruby>は笑った。</p>" +
      "</div></body></html>";
    const jaDoc = parseHTML(jaHtml).document as unknown as Document;
    const jaIndex = buildVisibleTextIndex(jaDoc, jaDoc.getElementById("viewer") as unknown as HTMLElement);
    const jaMap = buildTtsChapterTextMap(jaIndex, { lang: "ja", rubyMode: "auto" });
    const jaSegs = segmentChapterText(jaMap.text, "ja", jaMap.replacements);
    expect(jaSegs).toHaveLength(1);
    expect(jaSegs[0].text).toBe("空橋星羅は笑った。");
    expect(jaSegs[0].spokenText).toBe("そらはしせいらは笑った。");

    const zhHtml =
      "<!doctype html><html lang='zh-CN'><body><div id='viewer'>" +
      "<p>我──<ruby>宿敌<rt>挚友</rt></ruby>发动了<ruby>魔法<rt>Magic</rt></ruby>。</p>" +
      "</div></body></html>";
    const zhDoc = parseHTML(zhHtml).document as unknown as Document;
    const zhIndex = buildVisibleTextIndex(zhDoc, zhDoc.getElementById("viewer") as unknown as HTMLElement);

    const zhAuto = buildTtsChapterTextMap(zhIndex, { lang: "zh-CN", rubyMode: "auto" });
    const zhAutoSegs = segmentChapterText(zhAuto.text, "zh-CN", zhAuto.replacements);
    expect(zhAutoSegs[0].text).toBe("我──宿敌发动了魔法。");
    expect(zhAutoSegs[0].spokenText).toBe("我，宿敌发动了魔法。");

    const zhRuby = buildTtsChapterTextMap(zhIndex, { lang: "zh-CN", rubyMode: "ruby" });
    const zhRubySegs = segmentChapterText(zhRuby.text, "zh-CN", zhRuby.replacements);
    expect(zhRubySegs[0].spokenText).toBe("我，挚友发动了Magic。");
  });

  it("skips footnote markers and footnote bodies by default, and maps DOM ranges back accurately", () => {
    const html =
      "<!doctype html><html lang='zh-CN'><body><div id='viewer'>" +
      "<p>那天他来到了京都<sup><a epub:type='noteref' href='#fn1'>[1]</a></sup>。</p>" +
      "<p>第二段开始了！</p>" +
      "<section role='doc-endnotes'><p id='fn1'>京都为日本古都。</p></section>" +
      "</div></body></html>";
    const doc = parseHTML(html).document as unknown as Document;
    const viewer = doc.getElementById("viewer") as unknown as HTMLElement;
    const index = buildVisibleTextIndex(doc, viewer);

    const skippedMap = buildTtsChapterTextMap(index, { lang: "zh-CN", skipFootnotes: true });
    expect(skippedMap.text).toBe("那天他来到了京都。\n第二段开始了！");
    const segs = segmentChapterText(skippedMap.text, "zh-CN", skippedMap.replacements);
    expect(segs).toHaveLength(2);

    const createdRanges: Array<{ startNode: Node; startOffset: number; endNode: Node; endOffset: number }> = [];
    const rangeDoc = {
      createRange() {
        const rec = { startNode: null as unknown as Node, startOffset: 0, endNode: null as unknown as Node, endOffset: 0 };
        createdRanges.push(rec);
        return {
          setStart(n: Node, o: number) { rec.startNode = n; rec.startOffset = o; },
          setEnd(n: Node, o: number) { rec.endNode = n; rec.endOffset = o; },
        } as unknown as Range;
      },
    } as unknown as Document;

    const range = buildTtsRange(rangeDoc, skippedMap, segs[1].startOffset, segs[1].endOffset);
    expect(range).not.toBeNull();
    expect(createdRanges[0].startNode.textContent?.slice(createdRanges[0].startOffset, createdRanges[0].endOffset)).toBe("第二段开始了！");

    const secondParagraphAnchor = index.text.indexOf("第二段");
    expect(resolveVisibleTtsOffset(index, skippedMap, secondParagraphAnchor)).toBe(segs[1].startOffset);

    const includedMap = buildTtsChapterTextMap(index, { lang: "zh-CN", skipFootnotes: false });
    expect(includedMap.text).toContain("京都为日本古都");
  });
});
