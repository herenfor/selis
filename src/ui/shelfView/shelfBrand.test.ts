import { describe, expect, it } from "vitest";
import { readFile } from "node:fs/promises";
import { shouldHideShelfBrandTitle } from "./chrome";

describe("ShelfBrand title fit (#60)", () => {
  it("hides the shelf name when remaining width is below one full-width CJK character", () => {
    // 32px icon + 12px padding + 14px chevron + 20px gaps = 78px fixed chrome.
    // With 18px title font-size (1 full-width Hanzi = 18px):
    // - 95px zone -> 17px remaining (< 18px) -> hide text, icon only.
    // - 96px zone -> 18px remaining (>= 18px) -> show text.
    expect(shouldHideShelfBrandTitle({
      availableZoneWidth: 95,
      fixedChromeWidth: 78,
      fullWidthCharPx: 18,
    })).toBe(true);

    expect(shouldHideShelfBrandTitle({
      availableZoneWidth: 96,
      fixedChromeWidth: 78,
      fullWidthCharPx: 18,
    })).toBe(false);
  });

  it("accounts for enlarged UI/font scale, private lock button reserve, and CSS max-width", () => {
    // Enlarged font: 1 full-width CJK char = 24px -> 101px zone leaves 23px (< 24px) -> hide.
    expect(shouldHideShelfBrandTitle({
      availableZoneWidth: 101,
      fixedChromeWidth: 78,
      fullWidthCharPx: 24,
    })).toBe(true);
    expect(shouldHideShelfBrandTitle({
      availableZoneWidth: 102,
      fixedChromeWidth: 78,
      fullWidthCharPx: 24,
    })).toBe(false);

    // Private shelf with 78px lock button reserve: 170 - 78 - 78 = 14px (< 18px) -> hide.
    expect(shouldHideShelfBrandTitle({
      availableZoneWidth: 170,
      lockReserveWidth: 78,
      fixedChromeWidth: 78,
      fullWidthCharPx: 18,
    })).toBe(true);

    // CSS max-width caps switch width in split-screen/narrow viewports.
    expect(shouldHideShelfBrandTitle({
      availableZoneWidth: 300,
      switchMaxWidth: 90,
      fixedChromeWidth: 78,
      fullWidthCharPx: 18,
    })).toBe(true);
  });

  it("never hides on unmeasured zero-width layouts (SSR / initial hidden mount)", () => {
    expect(shouldHideShelfBrandTitle({
      availableZoneWidth: 0,
      fixedChromeWidth: 78,
      fullWidthCharPx: 18,
    })).toBe(false);
  });

  it("hides both text and chevron cleanly via CSS when data-title-hidden=true", async () => {
    const css = await readFile(new URL("../shelfZen.css", import.meta.url), "utf8");
    expect(css).toContain('.shelf-brand-zone-zen[data-title-hidden="true"] .shelf-brand-title');
    expect(css).toContain('.shelf-brand-zone-zen[data-title-hidden="true"] .shelf-space-switch > .shelf-svg-icon');
  });
});
