import { describe, expect, it } from "vitest";
import { DEFAULT_REVIEW_CARD_OPTIONS } from "./reviewCardModel";
import { drawReviewCard, type ReviewCardContext } from "./reviewCardRenderer";
import { SHARE_CARD_WIDTH, SHARE_LONG_MIN_HEIGHT } from "./shareCardModel";

function fakeContext() {
  const calls: string[] = [];
  const ctx: ReviewCardContext = {
    fillStyle: "",
    strokeStyle: "",
    lineWidth: 1,
    globalAlpha: 1,
    font: "24px sans-serif",
    textAlign: "left",
    textBaseline: "top",
    shadowColor: "",
    shadowBlur: 0,
    shadowOffsetY: 0,
    save: () => { calls.push("save"); },
    restore: () => { calls.push("restore"); },
    fillRect: () => { calls.push("fillRect"); },
    fillText: (text: string) => { calls.push(`text:${text}`); },
    measureText: (text: string) => {
      const m = /(\d+(?:\.\d+)?)px/.exec(ctx.font);
      const px = m ? Number(m[1]) : 24;
      return { width: Array.from(text).length * px * 0.65 } as TextMetrics;
    },
    beginPath: () => { calls.push("beginPath"); },
    moveTo: () => {},
    lineTo: () => {},
    arcTo: () => {},
    arc: () => { calls.push("arc"); },
    closePath: () => {},
    fill: () => { calls.push("fill"); },
    stroke: () => { calls.push("stroke"); },
    clip: () => {},
    drawImage: () => {},
    translate: () => {},
    scale: () => {},
  };
  return { ctx, calls };
}

describe("reviewCardRenderer", () => {
  const sampleContent = {
    bookTitle: "星美君",
    author: "测试作者",
    verdictLabel: "神作",
    readingTimeLabel: "阅读 6 小时",
    dateLabel: "2026.12.26",
    review: {
      rating: 9,
      comment: "伏笔回收非常干脆，读完之后余韵悠长。",
      dimensions: [
        { id: "plot", label: "剧情", score: 9 },
        { id: "writing", label: "文笔", score: 8 },
        { id: "character", label: "人物", score: 10 },
        { id: "world", label: "世界观", score: 8 },
      ],
      tags: ["轻小说", "治愈"],
      featuredQuote: "夜色落在旧书页上。",
      bangumi: { subjectId: 42, subjectName: "Hoshimi" },
      updatedAtMs: 1000,
    },
  };

  it("renders a 1080x1440 review card with score, radar chart, comment, quote and tags", () => {
    const { ctx, calls } = fakeContext();
    const result = drawReviewCard(ctx, sampleContent, DEFAULT_REVIEW_CARD_OPTIONS, {}, () => ({} as Path2D));
    expect(result.width).toBe(SHARE_CARD_WIDTH);
    expect(result.height).toBe(1440);
    expect(result.truncated).toBe(false);
    expect(calls.some((c) => c === "text:9")).toBe(true);
    expect(calls.some((c) => c === "text:神作")).toBe(true);
    expect(calls.some((c) => c === "text:剧情 · 9")).toBe(true);
    expect(calls.some((c) => c === "text:#轻小说")).toBe(true);
    expect(calls.some((c) => c === "stroke")).toBe(true);
  });

  it("grows height dynamically in long mode for lengthy reviews without truncating", () => {
    const { ctx } = fakeContext();
    const longContent = {
      ...sampleContent,
      review: {
        ...sampleContent.review,
        comment: "这是一段非常详细的书评内容，用于测试长图自适应高度计算。".repeat(30),
      },
    };
    const result = drawReviewCard(
      ctx,
      longContent,
      { ...DEFAULT_REVIEW_CARD_OPTIONS, ratio: "long" },
      {},
      () => ({} as Path2D),
    );
    expect(result.width).toBe(SHARE_CARD_WIDTH);
    expect(result.height).toBeGreaterThan(SHARE_LONG_MIN_HEIGHT);
    expect(result.truncated).toBe(false);
  });

  it("renders portrait 9:16 and compact 1:1 with long comment, radar, quote and tags without throwing or crashing", () => {
    const longContent = {
      ...sampleContent,
      review: {
        ...sampleContent.review,
        comment: "这是一段用来验证竖屏与方图在长书评、多维雷达、摘录与标签同时开启时布局预算不会越界的测试评价。".repeat(16),
      },
    };
    for (const ratio of ["3:4", "9:16", "1:1"] as const) {
      const { ctx } = fakeContext();
      const result = drawReviewCard(
        ctx,
        longContent,
        { ...DEFAULT_REVIEW_CARD_OPTIONS, ratio },
        {},
        () => ({} as Path2D),
      );
      expect(result.width).toBe(SHARE_CARD_WIDTH);
      expect(result.height).toBeGreaterThan(0);
    }
  });

  it("does not double-wrap featured quotes that already start with quotation marks", () => {
    const { ctx, calls } = fakeContext();
    drawReviewCard(
      ctx,
      {
        ...sampleContent,
        review: {
          ...sampleContent.review,
          featuredQuote: "「夜色落在旧书页上。」",
        },
      },
      DEFAULT_REVIEW_CARD_OPTIONS,
      {},
      () => ({} as Path2D),
    );
    expect(calls.some((c) => c.includes("「「"))).toBe(false);
    expect(calls.some((c) => c.includes("「夜色落在旧书页上。」"))).toBe(true);
  });
});
