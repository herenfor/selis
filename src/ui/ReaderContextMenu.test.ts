import { describe, expect, it } from "vitest";
import { getContextMenuPlacement, isUsableSelection } from "./ReaderContextMenu";

describe("ReaderContextMenu helpers", () => {
  it("rejects empty selections", () => {
    expect(isUsableSelection(null)).toBe(false);
    expect(isUsableSelection({ text: " \n" })).toBe(false);
    expect(isUsableSelection({ text: "原文" })).toBe(true);
  });

  it("clamps to the viewport and flips at the lower-right edge", () => {
    const placement = getContextMenuPlacement(
      { x: 790, y: 590 },
      { width: 800, height: 600 },
      { width: 176, height: 48 },
    );
    expect(placement.x).toBe(614);
    expect(placement.y).toBe(542);
    expect(placement.horizontal).toBe("left");
    expect(placement.vertical).toBe("above");
  });

  it("keeps a popup usable when it is larger than the viewport", () => {
    const placement = getContextMenuPlacement(
      { x: 0, y: 0 },
      { width: 100, height: 60 },
      { width: 500, height: 500 },
    );
    expect(placement.x).toBe(8);
    expect(placement.y).toBe(8);
  });

  it("flips a 2-row cross-page menu cleanly above a bottom multi-line selection without overlap", () => {
    const anchorRect = { left: 24, top: 620, right: 376, bottom: 730 };
    const size = { width: 280, height: 104 };
    const placement = getContextMenuPlacement(
      { x: 180, y: 766 },
      { width: 400, height: 800 },
      size,
      8,
      {
        anchorRect,
        belowGap: 36,
        aboveGap: 14,
        preferAboveOnTightFit: true,
      },
    );
    expect(placement.vertical).toBe("above");
    expect(placement.y).toBe(502);
    expect(placement.y + size.height).toBe(606);
    expect(placement.y + size.height).toBeLessThan(anchorRect.top);
    // Point.x would clamp to the left edge at 400px width, so x centers on anchorRect.
    expect(placement.x).toBe(60);
  });

  it("places the menu cleanly below a top-of-page selection clearing touch handles", () => {
    const anchorRect = { left: 24, top: 48, right: 320, bottom: 112 };
    const placement = getContextMenuPlacement(
      { x: 326, y: 148 },
      { width: 400, height: 800 },
      { width: 280, height: 104 },
      8,
      {
        anchorRect,
        belowGap: 36,
        aboveGap: 14,
      },
    );
    expect(placement.vertical).toBe("below");
    expect(placement.y).toBe(anchorRect.bottom + 36);
  });

  it("pins a full-viewport selection cleanly to the top or bottom edge based on preferAboveOnTightFit", () => {
    const anchorRect = { left: 24, top: 40, right: 376, bottom: 750 };
    const viewport = { width: 400, height: 800 };
    const size = { width: 280, height: 104 };

    const pinnedTop = getContextMenuPlacement(
      { x: 200, y: 786 },
      viewport,
      size,
      8,
      {
        anchorRect,
        belowGap: 36,
        aboveGap: 14,
        topMargin: 24,
        bottomMargin: 20,
        preferAboveOnTightFit: true,
      },
    );
    expect(pinnedTop.vertical).toBe("above");
    expect(pinnedTop.y).toBe(24);

    const pinnedBottom = getContextMenuPlacement(
      { x: 200, y: 786 },
      viewport,
      size,
      8,
      {
        anchorRect,
        belowGap: 36,
        aboveGap: 14,
        topMargin: 24,
        bottomMargin: 20,
        preferAboveOnTightFit: false,
      },
    );
    expect(pinnedBottom.vertical).toBe("below");
    expect(pinnedBottom.y).toBe(800 - 20 - 104);
  });
});
