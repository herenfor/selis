import { describe, expect, it } from "vitest";
import {
  buildBookQaMessages,
  buildQuickRecapMessages,
  buildSelectionExplainMessages,
  buildSelectionFollowUpMessages,
  selectQaHistoryWindow,
  type ByokBookPromptContext,
} from "./prompts";

const CTX: ByokBookPromptContext = {
  bookTitle: "狱门抚子在此 01",
  author: "伏见七尾",
  currentChapterIndex: 1,
  currentChapterTitle: "一花天井之主",
  totalChapters: 8,
  locale: "zh-CN",
};

describe("BYOK AI prompt engineering", () => {
  it("injects SeLis persona, book metadata, tone discipline and anti-spoiler boundary into selection explain", () => {
    const messages = buildSelectionExplainMessages({
      ctx: CTX,
      mode: "plain",
      selectedText: "一花天井之主",
      chapterContext: "正文语境片段",
    });
    expect(messages).toHaveLength(2);
    expect(messages[0].role).toBe("system");
    expect(messages[0].content).toContain("SeLis");
    expect(messages[0].content).toContain("伴读伙伴");
    expect(messages[0].content).toContain("《狱门抚子在此 01》");
    expect(messages[0].content).toContain("第 2/8 章");
    expect(messages[0].content).toContain("温和");
    expect(messages[0].content).not.toContain("严禁");
    expect(messages[0].content).not.toContain("禁止");
    expect(messages[1].content).toContain("一花天井之主");
    expect(messages[1].content).toContain("正文语境片段");

    // #68: omit redundant chapter context when identical to the selected passage.
    const deduped = buildSelectionExplainMessages({
      ctx: CTX,
      mode: "plain",
      selectedText: "一花天井之主",
      chapterContext: "  一花天井之主  ",
    });
    expect(deduped[1].content).not.toContain("当前章节的上下文");
    expect(deduped[1].content).toContain("读者画下的句子：\n一花天井之主");
  });

  it("distinguishes anti-spoiler Q&A from spoiler-allowed direct-answer Q&A", () => {
    const safe = buildBookQaMessages({
      ctx: CTX,
      allowSpoiler: false,
      question: "这人后面死了吗？",
      evidence: "[E1] 片段",
      chapterOutline: "第 1 章：序章\n第 2 章：一花天井之主",
    });
    expect(safe[0].content).toContain("防剧透");
    expect(safe[0].content).toContain("允许剧透");
    expect(safe[1].content).toContain("第 2 章：一花天井之主");

    const spoiled = buildBookQaMessages({
      ctx: CTX,
      allowSpoiler: true,
      question: "这人后面死了吗？",
      evidence: "[E1] 片段",
    });
    expect(spoiled[0].content).toContain("允许剧透");
    expect(spoiled[0].content).toContain("明确的结果");
  });

  it("structures recap and follow-up prompts cleanly", () => {
    const recap = buildQuickRecapMessages({ ctx: CTX, excerpts: "第一章正文" });
    expect(recap[0].content).toContain("近期主线推进");
    expect(recap[0].content).toContain("悬念");

    const followUp = buildSelectionFollowUpMessages({
      ctx: CTX,
      mode: "allusion",
      selectedText: "典故",
      previousAnswer: "首次解释",
      followUp: "能再举个例子吗？",
    });
    expect(followUp.map((m) => m.role)).toEqual(["system", "user", "assistant", "user"]);
  });

  it("keeps complete Q&A turn pairs in the sliding window without slicing mid-answer", () => {
    const longAnswer = "甲".repeat(5000);
    const history = [
      { role: "user" as const, content: "问题1" },
      { role: "assistant" as const, content: "回答1" },
      { role: "user" as const, content: "问题2" },
      { role: "assistant" as const, content: longAnswer },
      { role: "user" as const, content: "问题3" },
      { role: "assistant" as const, content: longAnswer },
    ];
    // Soft budget sheds older whole turns rather than slicing mid-message or leaving an orphan assistant reply.
    const windowed = selectQaHistoryWindow(history, 4, 6000);
    expect(windowed).toHaveLength(2);
    expect(windowed[0]).toEqual({ role: "user", content: "问题3" });
    expect(windowed[1]).toEqual({ role: "assistant", content: longAnswer });
  });
});
