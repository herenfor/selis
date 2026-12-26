import { describe, expect, it } from "vitest";
import { parseHTML } from "linkedom";
import { buildVisibleTextIndex } from "./textAnchor";
import { buildTtsChapterTextMap, buildTtsRange, resolveVisibleTtsOffset } from "./ttsChapterMap";
import { segmentChapterText } from "../core/tts/segmenter";

describe("ttsChapterMap", () => {
  it("extracts displayed text across blocks, skips ruby <rt>/<rp>, and maps ranges back cleanly", () => {
    const { document } = parseHTML(
      "<!doctype html><html><body><div id='viewer'>" +
        "<p>第一句<ruby>漢字<rp>(</rp><rt>かんじ</rt><rp>)</rp></ruby>结束了。</p>" +
        "<p>第二段开始了！</p>" +
      "</div></body></html>",
    );
    const viewer = document.getElementById("viewer") as unknown as HTMLElement;
    const doc = document as unknown as Document;
    const index = buildVisibleTextIndex(doc, viewer);
    const map = buildTtsChapterTextMap(index);

    expect(map.text).toBe("第一句漢字结束了。\n第二段开始了！");
    const segments = segmentChapterText(map.text, "zh-CN");
    expect(segments).toHaveLength(2);
    expect(segments[0].text).toBe("第一句漢字结束了。");
    expect(segments[1].text).toBe("第二段开始了！");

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

    const range = buildTtsRange(rangeDoc, map, segments[1].startOffset, segments[1].endOffset);
    expect(range).not.toBeNull();
    expect(createdRanges[0].startNode.textContent?.slice(createdRanges[0].startOffset, createdRanges[0].endOffset)).toBe("第二段开始了！");

    const secondParagraphAnchor = index.text.indexOf("第二段");
    expect(resolveVisibleTtsOffset(index, map, secondParagraphAnchor)).toBe(segments[1].startOffset);
  });
});
