import { describe, expect, it } from "vitest";
import { findSentenceIndexAtOffset, segmentChapterText } from "./segmenter";
import { clampTtsRate, nextTtsRatePreset, parseTtsPreferences } from "./preferences";

describe("TTS sentence segmenter", () => {
  it("segments Chinese, Japanese, and English paragraphs with exact UTF-16 offsets", () => {
    const text = "第一句开始了。第二句紧接着！\nHello world. Second line?\n「こんにちは。」次の文です。";
    const segments = segmentChapterText(text, "zh-CN");
    expect(segments.length).toBeGreaterThanOrEqual(5);
    for (const seg of segments) {
      expect(text.slice(seg.startOffset, seg.endOffset)).toBe(seg.text);
    }
    expect(segments[0].text).toBe("第一句开始了。");
    expect(segments[1].text).toBe("第二句紧接着！");
  });

  it("skips whitespace and punctuation-only fragments", () => {
    const segments = segmentChapterText("   \n……\n***\n真正的一句话。", "zh-CN");
    expect(segments).toHaveLength(1);
    expect(segments[0].text).toBe("真正的一句话。");
  });

  it("splits very long unpunctuated passages at clause boundaries", () => {
    const clause = "这是一段很长的子句用来测试切分，";
    const longText = clause.repeat(25);
    const segments = segmentChapterText(longText, "zh-CN");
    expect(segments.length).toBeGreaterThan(1);
    for (const seg of segments) {
      expect(seg.text.length).toBeLessThanOrEqual(240);
      expect(longText.slice(seg.startOffset, seg.endOffset)).toBe(seg.text);
    }
  });

  it("finds the sentence covering or following the visible offset", () => {
    const text = "甲句。乙句。丙句。";
    const segments = segmentChapterText(text, "zh-CN");
    expect(findSentenceIndexAtOffset(segments, 0)).toBe(0);
    expect(findSentenceIndexAtOffset(segments, segments[1].startOffset)).toBe(1);
    expect(findSentenceIndexAtOffset(segments, segments[1].startOffset + 1)).toBe(1);
    expect(findSentenceIndexAtOffset(segments, 9999)).toBe(segments.length - 1);
  });
});

describe("TTS preferences", () => {
  it("sanitizes malformed stored JSON and clamps rates", () => {
    expect(parseTtsPreferences(null).backend).toBe("native");
    expect(parseTtsPreferences("{bad").rate).toBe(1.0);
    expect(parseTtsPreferences(JSON.stringify({ backend: "online", rate: 9 })).rate).toBe(2.5);
    expect(clampTtsRate(0.1)).toBe(0.5);
    expect(nextTtsRatePreset(1.0)).toBe(1.25);
    expect(nextTtsRatePreset(2.0)).toBe(0.75);
  });
});
