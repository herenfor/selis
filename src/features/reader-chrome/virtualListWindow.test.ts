import { describe, expect, it } from "vitest";
import { buildVirtualOffsets, computeVirtualListWindow, findIndexAtOffset } from "./virtualListWindow";

describe("virtualListWindow (P1-04)", () => {
  it("小列表低于阈值时不切片，直接全量渲染以兼容 SSR", () => {
    const offsets = buildVirtualOffsets(12, () => 60, 8);
    const win = computeVirtualListWindow({ count: 12, scrollTop: 0, viewportHeight: 500, offsets });
    expect(win.virtualized).toBe(false);
    expect(win.start).toBe(0);
    expect(win.end).toBe(12);
    expect(win.topSpacerPx).toBe(0);
    expect(win.bottomSpacerPx).toBe(0);
  });

  it("大列表按滚动位置与变高前缀和精准切片并保持总高度守恒", () => {
    const heights = Array.from({ length: 500 }, (_, i) => 64 + (i % 4) * 24);
    const offsets = buildVirtualOffsets(500, (i) => heights[i], 8);
    const win = computeVirtualListWindow({
      count: 500,
      scrollTop: offsets[200],
      viewportHeight: 600,
      offsets,
      overscan: 4,
    });

    expect(win.virtualized).toBe(true);
    expect(win.start).toBe(196);
    expect(win.end - win.start).toBeLessThan(25);
    expect(win.topSpacerPx).toBe(offsets[win.start]);
    const mountedHeight = offsets[win.end] - offsets[win.start];
    expect(win.topSpacerPx + mountedHeight + win.bottomSpacerPx).toBe(win.totalHeightPx);
    expect(findIndexAtOffset(offsets, offsets[200] + 1)).toBe(200);
  });
});
