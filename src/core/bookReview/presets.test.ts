import { describe, expect, it } from "vitest";
import {
  BANGUMI_COMMENT_MAX_CHARS,
  codePointLength,
  computeDimensionAverage,
  computeRadarGeometry,
  formatBangumiCollectionComment,
  formatReviewShareText,
  normalizeBookReview,
} from "./presets";

describe("bookReview core helpers", () => {
  it("normalizes reviews, deduplicates tags, and drops invalid sub-3 dimension arrays", () => {
    const normalized = normalizeBookReview({
      rating: 9.4,
      comment: "  极佳的收束与余韵  ",
      dimensions: [
        { id: "plot", label: "剧情", score: 10 },
        { id: "writing", label: "文笔", score: 9 },
      ],
      tags: ["轻小说", "轻小说", " 治愈 ", ""],
      updatedAtMs: 12345,
    });
    expect(normalized).toEqual({
      rating: 9,
      comment: "极佳的收束与余韵",
      tags: ["轻小说", "治愈"],
      updatedAtMs: 12345,
    });
    expect(normalizeBookReview({ comment: "   ", updatedAtMs: 1 })).toBeNull();
  });

  it("keeps 3..=6 dimensions and computes radar geometry cleanly", () => {
    const dims = [
      { id: "plot", label: "剧情", score: 10 },
      { id: "writing", label: "文笔", score: 8 },
      { id: "character", label: "人物", score: 9 },
      { id: "world", label: "世界观", score: 7 },
    ];
    expect(computeDimensionAverage(dims)).toBe(8.5);
    const points = computeRadarGeometry(4, 100, 100, 80, 20, [10, 5, 10, 5]);
    expect(points).toHaveLength(4);
    expect(points[0].x).toBeCloseTo(100, 4);
    expect(points[0].y).toBeCloseTo(20, 4);
    expect(points[1].x).toBeCloseTo(140, 4);
    expect(points[1].y).toBeCloseTo(100, 4);
  });

  it("respects Bangumi 380-codepoint limit while preserving dimension suffix", () => {
    const dims = [
      { id: "plot", label: "剧情", score: 9 },
      { id: "writing", label: "文笔", score: 8 },
      { id: "character", label: "人物", score: 9 },
    ];
    const longComment = "评".repeat(400);
    const formatted = formatBangumiCollectionComment(longComment, dims, true);
    expect(formatted.truncated).toBe(true);
    expect(codePointLength(formatted.text)).toBeLessThanOrEqual(BANGUMI_COMMENT_MAX_CHARS);
    expect(formatted.text.endsWith("[剧情9/文笔8/人物9]")).toBe(true);
  });

  it("formats share text with rating, dimensions, quote, tags and bgm link", () => {
    const text = formatReviewShareText({
      title: "星美君",
      author: "测试作者",
      verdictLabel: "神作",
      readingTimeLabel: "阅读 6 小时",
      review: {
        rating: 9,
        comment: "后劲很足。",
        dimensions: [
          { id: "plot", label: "剧情", score: 9 },
          { id: "writing", label: "文笔", score: 9 },
          { id: "character", label: "人物", score: 10 },
        ],
        tags: ["推理"],
        featuredQuote: "夜色落在旧书页上。",
        bangumi: { subjectId: 42, subjectName: "Hoshimi" },
        updatedAtMs: 100,
      },
    });
    expect(text).toContain("《星美君》 — 测试作者");
    expect(text).toContain("★ 9/10 · 神作");
    expect(text).toContain("剧情 9 · 文笔 9 · 人物 10");
    expect(text).toContain("「夜色落在旧书页上。」");
    expect(text).toContain("https://bgm.tv/subject/42");
  });
});
