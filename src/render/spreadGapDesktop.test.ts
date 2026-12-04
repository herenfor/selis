import { createElement } from "react";
import { renderToStaticMarkup } from "react-dom/server";
import { describe, expect, it, vi } from "vitest";
import { AaPopover, type AaPopoverProps } from "../ui/AaPopover";
import { SPREAD_GAP_STOPS } from "../ui/typographyScales";
import { DEFAULT_PAGE_GAP_PX, PAGE_GAP_MAX_PX, normalizePageOptions } from "./pageLayout";
import { ChapterPaginator } from "./paginator";
import { LeadingColumnGap } from "./chapterFill";
import { foldSpreadIntoPages, resolveSpreadReadingArea } from "./spreadReadingArea";

const autoFoldedGap = (viewportWidth: number, fontSizePx = 16): number => {
  const area = resolveSpreadReadingArea({
    availableWidth: viewportWidth,
    fontSizePx,
    viewerInsetLeft: 0,
    viewerInsetRight: 0,
  });
  expect(area).not.toBeNull();
  const folded = foldSpreadIntoPages(area!, { fullWidth: viewportWidth, fontSizePx });
  expect(folded).not.toBeNull();
  return folded!.geometry.gap;
};

const baseAaProps: AaPopoverProps = {
  fontSize: 16,
  onFontSizeChange: vi.fn(),
  onFontDec: vi.fn(),
  onFontInc: vi.fn(),
  theme: "light",
  onThemeChange: vi.fn(),
  onOpenFontSettings: vi.fn(),
  lineHeight: undefined,
  onLineHeightChange: vi.fn(),
  onGapPxChange: vi.fn(),
  onSpreadGapModeChange: vi.fn(),
  pageMargins: {},
  onPageMarginsChange: vi.fn(),
  columnsPerView: 2,
  onColumnsChange: vi.fn(),
  readingMode: "paginated",
  onReadingModeChange: vi.fn(),
  turnAnimation: "none",
  onTurnAnimationChange: vi.fn(),
  onClose: vi.fn(),
};

function readGapSliderAttrs(markup: string): { now: number; max: number; auto: boolean } {
  const match = markup.match(/<[^>]*role="slider"[^>]*aria-label="双栏中缝"[^>]*>/);
  expect(match).not.toBeNull();
  const tag = match![0];
  const nowMatch = tag.match(/aria-valuenow="(-?\d+(?:\.\d+)?)"/);
  const maxMatch = tag.match(/aria-valuemax="(-?\d+(?:\.\d+)?)"/);
  expect(nowMatch).not.toBeNull();
  expect(maxMatch).not.toBeNull();
  return {
    now: Number(nowMatch![1]),
    max: Number(maxMatch![1]),
    auto: /\bdata-auto(?:="")?/.test(tag),
  };
}

describe("wide desktop manual spread gutter (repro for 2560x1600@1.5x and 1920x1080)", () => {
  it("supports manual gutter values spanning past wide desktop auto gutters instead of hard-capping at 96px", () => {
    const auto1707 = autoFoldedGap(1707, 16); // ~341.5px on 2560x1600 @ 1.5x DPI
    const auto1920 = autoFoldedGap(1920, 16); // 448px on 1920x1080

    expect(PAGE_GAP_MAX_PX).toBeGreaterThanOrEqual(480);
    expect(PAGE_GAP_MAX_PX).toBeGreaterThan(auto1920);
    expect(PAGE_GAP_MAX_PX).toBeGreaterThan(auto1707);

    const numericStops = SPREAD_GAP_STOPS.filter((s): s is number => s !== undefined);
    expect(SPREAD_GAP_STOPS[0]).toBeUndefined();
    expect(numericStops[0]).toBe(0);
    expect(numericStops.at(-1)!).toBeGreaterThanOrEqual(480);
    expect(numericStops.at(-1)!).toBeLessThanOrEqual(PAGE_GAP_MAX_PX);
    for (let i = 1; i < numericStops.length; i++) {
      expect(numericStops[i]).toBeGreaterThan(numericStops[i - 1]);
    }

    expect(normalizePageOptions({ gapPx: 344, spreadGapMode: "manual" })).toEqual({
      gapPx: 344,
      spreadGapMode: "manual",
    });
    expect(normalizePageOptions({ gapPx: 480, spreadGapMode: "manual" })).toEqual({
      gapPx: 480,
      spreadGapMode: "manual",
    });
    expect(normalizePageOptions({ gapPx: PAGE_GAP_MAX_PX + 1 })).toEqual({
      gapPx: DEFAULT_PAGE_GAP_PX,
      spreadGapMode: "auto",
    });
  });

  it("places the auto thumb truthfully inside the AaPopover spread-gap track on wide desktops", () => {
    const numericStops = SPREAD_GAP_STOPS.filter((s): s is number => s !== undefined);

    for (const [viewportWidth, expectedAutoGap] of [[1707, autoFoldedGap(1707, 16)], [1920, autoFoldedGap(1920, 16)]] as const) {
      const outer = Math.min(96, Math.max(32, viewportWidth * 0.05));
      const markup = renderToStaticMarkup(createElement(AaPopover, {
        ...baseAaProps,
        spreadGapMode: "auto",
        gapPx: DEFAULT_PAGE_GAP_PX,
        spreadArea: {
          baseLeftPx: outer,
          baseRightPx: outer,
          marginLeftPx: 0,
          marginRightPx: 0,
          gapPx: expectedAutoGap,
        },
      }));
      const slider = readGapSliderAttrs(markup);
      expect(slider.auto).toBe(true);
      expect(slider.max).toBe(numericStops.length - 1);
      // Auto on 1707px (342px) and 1920px (448px) must sit strictly inside the track, not falsely pinned at 100% max.
      expect(slider.now).toBeLessThan(slider.max);
      const stopPx = numericStops[slider.now];
      expect(Math.abs(stopPx - expectedAutoGap)).toBeLessThanOrEqual(16);
    }
  });

  it("produces substantial manual gutter variation across wide desktop spreads without shrinking columns", () => {
    const atZero = resolveSpreadReadingArea({
      availableWidth: 1707,
      fontSizePx: 16,
      viewerInsetLeft: 0,
      viewerInsetRight: 0,
      gapPx: 0,
    });
    const atAutoLike = resolveSpreadReadingArea({
      availableWidth: 1707,
      fontSizePx: 16,
      viewerInsetLeft: 0,
      viewerInsetRight: 0,
      gapPx: 344,
    });
    const atWide = resolveSpreadReadingArea({
      availableWidth: 1707,
      fontSizePx: 16,
      viewerInsetLeft: 0,
      viewerInsetRight: 0,
      gapPx: 480,
    });

    expect(atZero).not.toBeNull();
    expect(atAutoLike).not.toBeNull();
    expect(atWide).not.toBeNull();

    expect(atZero!.geometry.gap).toBe(0);
    expect(atAutoLike!.geometry.gap).toBe(344);
    expect(atWide!.geometry.gap).toBe(480);
    expect(atWide!.geometry.gap - atZero!.geometry.gap).toBe(480);

    for (const area of [atZero!, atAutoLike!, atWide!]) {
      expect(area.geometry.columns).toBe(2);
      expect(area.geometry.columnWidth).toBe(512);
      expect(area.marginLeftPx).toBeGreaterThanOrEqual(85);
      expect(area.marginLeftPx + area.viewerBorderBoxWidth + area.marginRightPx).toBeCloseTo(1707, 6);
    }

    const fullHdWide = resolveSpreadReadingArea({
      availableWidth: 1920,
      fontSizePx: 16,
      viewerInsetLeft: 0,
      viewerInsetRight: 0,
      gapPx: 480,
    });
    expect(fullHdWide).not.toBeNull();
    expect(fullHdWide!.geometry.gap).toBe(480);
    expect(fullHdWide!.geometry.columnWidth).toBe(512);
    expect(fullHdWide!.marginLeftPx + fullHdWide!.viewerBorderBoxWidth + fullHdWide!.marginRightPx).toBeCloseTo(1920, 6);
  });

  it("safely clamps a wide desktop manual gap on narrower 2-column windows instead of collapsing to 1 column", () => {
    for (const width of [1024, 1280]) {
      const area = resolveSpreadReadingArea({
        availableWidth: width,
        fontSizePx: 16,
        viewerInsetLeft: 0,
        viewerInsetRight: 0,
        gapPx: 480,
      });
      expect(area).not.toBeNull();
      expect(area!.geometry.columns).toBe(2);
      expect(area!.geometry.columnWidth).toBeGreaterThanOrEqual(280);
      expect(area!.geometry.gap).toBeGreaterThan(0);
      expect(area!.marginLeftPx).toBeGreaterThanOrEqual(0);
      expect(area!.marginRightPx).toBeGreaterThanOrEqual(0);
      expect(area!.marginLeftPx + area!.viewerBorderBoxWidth + area!.marginRightPx).toBeCloseTo(width, 6);
    }

    // Truly narrow / huge-font budgets must still fall back to single-column (null).
    expect(resolveSpreadReadingArea({
      availableWidth: 640,
      fontSizePx: 16,
      viewerInsetLeft: 0,
      viewerInsetRight: 0,
      gapPx: 480,
    })).toBeNull();
    expect(resolveSpreadReadingArea({
      availableWidth: 1024,
      fontSizePx: 30,
      viewerInsetLeft: 0,
      viewerInsetRight: 0,
      gapPx: 480,
    })).toBeNull();
  });

  it("reverts pure image spreads back to the default auto gap instead of sticking on a stale manual gapPx", async () => {
    const parent = {
      clientWidth: 1707,
      clientHeight: 1067,
      style: {
        getPropertyValue: () => "",
        getPropertyPriority: () => "",
        setProperty: () => {},
        removeProperty: () => {},
      },
    };
    const styleBag: Record<string, string> = {};
    const viewerStyle = new Proxy(
      {
        getPropertyValue: (p: string) => styleBag[p] ?? "",
        getPropertyPriority: () => "",
        setProperty: (p: string, v: string) => { styleBag[p] = v; },
        removeProperty: (p: string) => { delete styleBag[p]; },
      } as Record<string, unknown>,
      {
        get(target, prop) {
          if (typeof prop === "string" && prop in target) return target[prop];
          return typeof prop === "string" ? (styleBag[prop] ?? "") : undefined;
        },
        set(_target, prop, value) {
          if (typeof prop === "string") styleBag[prop] = String(value);
          return true;
        },
      },
    );
    const viewer = {
      parentElement: parent,
      clientWidth: 1707,
      clientHeight: 1067,
      scrollWidth: 1707,
      scrollHeight: 1067,
      textContent: "",
      children: [],
      classList: { contains: () => false },
      hasAttribute: () => false,
      querySelector: (selector: string) => (selector === "img" ? {} : null),
      style: viewerStyle,
      ownerDocument: null as unknown,
    };
    const doc = {
      defaultView: {
        getComputedStyle: () => ({
          paddingTop: "0px",
          paddingBottom: "0px",
          paddingLeft: "0px",
          paddingRight: "0px",
          borderLeftWidth: "0px",
          borderRightWidth: "0px",
          writingMode: "horizontal-tb",
          direction: "ltr",
        }),
      },
      documentElement: { clientWidth: 1707 },
      body: { clientWidth: 1707 },
      fonts: { ready: Promise.resolve() },
    };
    viewer.ownerDocument = doc;
    const measureControllers = new Set<AbortController>();
    const context = Object.assign(Object.create(ChapterPaginator.prototype), {
      leadingColumnGap: new LeadingColumnGap(),
      contentDoc: doc,
      viewer,
      disposed: false,
      loadSeq: 1,
      iframe: { clientWidth: 1707, clientHeight: 1067 },
      settings: {
        fontSizePx: 16,
        gapPx: 352,
        readingMode: "paginated",
        columnsPerView: 2,
        spreadGapMode: "manual",
      },
      backdropCompatibilitySession: { apply: vi.fn(), restore: vi.fn() },
      restoreInlineBoxFixes: vi.fn(),
      restoreFloatLayoutFixes: vi.fn(),
      restoreBookMargins: vi.fn(),
      restoreContainedBlockFixes: vi.fn(),
      restoreContainedMediaFixes: vi.fn(),
      restoreContainedTableFixes: vi.fn(),
      restoreFitContentFix: vi.fn(),
      floatWidthSession: { apply: vi.fn(), restore: vi.fn() },
      trailingFloatSession: { apply: vi.fn(), restore: vi.fn() },
      percentageSpacingSession: { applyRoot: vi.fn(), applyBody: vi.fn(), restore: vi.fn() },
      measureControllers,
      fixedLayout: false,
    }) as any;

    const runMeasure = async () => {
      const p = (ChapterPaginator.prototype as any).measure.call(context, 1);
      for (const c of measureControllers) c.abort();
      await p;
    };

    await runMeasure();
    expect(context.spreadGeometry.columns).toBe(2);
    expect(context.spreadGeometry.gap).toBe(352);
    expect(viewer.style.columnGap).toBe("352px");

    // Pressing Auto keeps gapPx=352 in settings but sets spreadGapMode="auto".
    context.settings = { ...context.settings, spreadGapMode: "auto" };
    await runMeasure();
    expect(context.spreadGeometry.columns).toBe(2);
    expect(context.spreadGeometry.gap).toBe(DEFAULT_PAGE_GAP_PX);
    expect(viewer.style.columnGap).toBe(`${DEFAULT_PAGE_GAP_PX}px`);
  });

  it("resets the AaPopover auto thumb on pure image pages (no spreadArea) to DEFAULT_PAGE_GAP_PX", () => {
    const numericStops = SPREAD_GAP_STOPS.filter((s): s is number => s !== undefined);
    const markup = renderToStaticMarkup(createElement(AaPopover, {
      ...baseAaProps,
      spreadGapMode: "auto",
      gapPx: 352,
      spreadArea: undefined,
    }));
    const slider = readGapSliderAttrs(markup);
    expect(slider.auto).toBe(true);
    expect(numericStops[slider.now]).toBe(DEFAULT_PAGE_GAP_PX);
  });
});
