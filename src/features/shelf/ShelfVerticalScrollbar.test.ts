import { describe, expect, it } from "vitest";
import { computeScrollbarMetrics, scrollTopForThumbTop } from "./ShelfVerticalScrollbar";

describe("ShelfVerticalScrollbar geometry (#77)", () => {
  it("reports no overflow when content fits inside the viewport", () => {
    const m = computeScrollbarMetrics({ scrollTop: 0, scrollHeight: 800, clientHeight: 800, trackHeight: 700 });
    expect(m.overflow).toBe(false);
    expect(m.thumbHeight).toBe(0);
    expect(m.maxScroll).toBe(0);
  });

  it("computes proportional thumb height, minimum floor, and end-to-end travel accurately", () => {
    const top = computeScrollbarMetrics({ scrollTop: 0, scrollHeight: 4000, clientHeight: 800, trackHeight: 700 });
    expect(top.overflow).toBe(true);
    expect(top.thumbHeight).toBe(140);
    expect(top.thumbTop).toBe(0);
    expect(top.maxTravel).toBe(560);
    expect(top.percent).toBe(0);

    const mid = computeScrollbarMetrics({ scrollTop: 1600, scrollHeight: 4000, clientHeight: 800, trackHeight: 700 });
    expect(mid.thumbTop).toBe(280);
    expect(mid.percent).toBe(50);

    const bottom = computeScrollbarMetrics({ scrollTop: 3200, scrollHeight: 4000, clientHeight: 800, trackHeight: 700 });
    expect(bottom.thumbTop).toBe(560);
    expect(bottom.percent).toBe(100);

    // Extremely long shelf still respects minimum grabbable thumb height.
    const huge = computeScrollbarMetrics({ scrollTop: 50000, scrollHeight: 200000, clientHeight: 800, trackHeight: 700 });
    expect(huge.thumbHeight).toBe(32);
    expect(huge.maxTravel).toBe(668);
  });

  it("maps dragged/clicked thumb offsets back to clamped scrollTop values", () => {
    expect(scrollTopForThumbTop(-20, 560, 3200)).toBe(0);
    expect(scrollTopForThumbTop(280, 560, 3200)).toBe(1600);
    expect(scrollTopForThumbTop(560, 560, 3200)).toBe(3200);
    expect(scrollTopForThumbTop(999, 560, 3200)).toBe(3200);
  });
});
