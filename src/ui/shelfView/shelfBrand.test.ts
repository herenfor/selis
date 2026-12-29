import { createElement } from "react";
import { describe, expect, it, vi } from "vitest";
import { createReactDomHarness } from "../../test/reactDomHarness";
import { readShelfCss } from "../../test/readShelfCss";
import { emptyOrganization } from "../libraryOrganization";
import { ShelfView, type ShelfViewProps } from "../ShelfView";
import { ShelfBrand, shouldHideShelfBrandTitle } from "./chrome";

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

  it("hides both text and chevron cleanly via CSS when data-title-hidden=true", () => {
    const css = readShelfCss();
    expect(css).toContain('.shelf-brand-zone-zen[data-title-hidden="true"] .shelf-brand-title');
    expect(css).toContain('.shelf-brand-zone-zen[data-title-hidden="true"] .shelf-space-switch > .shelf-svg-icon');
  });

  it("retains the top-left brand icon badge on mobile phone shelves with balanced 360px-430px proportions", async () => {
    const css = readShelfCss();
    // Must never hide .shelf-logo-badge inside .shelf-normal-bar-mobile.
    expect(css).not.toMatch(/\.shelf-normal-bar-mobile[^{]*\.shelf-logo-badge\s*\{[^}]*display\s*:\s*none/);
    expect(css).toMatch(/\.shelf-normal-bar-mobile\s+\.shelf-logo-badge\s*\{[^}]*width:\s*26px;[^}]*height:\s*26px;[^}]*border-radius:\s*var\(--r-xs\);/);
    expect(css).toMatch(/\.shelf-normal-bar-mobile\s+\.shelf-logo-badge\s+\.shelf-svg-icon\s*\{[^}]*width:\s*15px;[^}]*height:\s*15px;/);
    expect(css).toMatch(/\.shelf-normal-bar-mobile\s+\.shelf-space-switch\s*\{[^}]*max-width:\s*min\(228px,\s*58vw\);[^}]*gap:\s*7px;/);

    // 360px phone budget (204px brand zone, 64px fixed chrome: 26px badge + 10px pad + 14px chevron + 14px gaps) fits the title cleanly.
    expect(shouldHideShelfBrandTitle({
      availableZoneWidth: 204,
      switchMaxWidth: 208.8,
      fixedChromeWidth: 64,
      fullWidthCharPx: 18,
    })).toBe(false);
    // Ultra-narrow split screen still gracefully collapses to icon-only.
    expect(shouldHideShelfBrandTitle({
      availableZoneWidth: 80,
      fixedChromeWidth: 64,
      fullWidthCharPx: 18,
    })).toBe(true);

    const dom = createReactDomHarness();
    const baseShelfProps: ShelfViewProps = {
      entries: [],
      organization: emptyOrganization(),
      busy: false,
      compact: true,
      theme: "light",
      onThemeChange: () => {},
      onOpen: () => {},
      onImport: () => {},
      onImportArchive: () => {},
      onExportArchive: () => {},
      onDelete: () => {},
      onDeleteMany: () => {},
    };
    try {
      // Library shelf in mobile compact top bar renders the brand icon badge.
      await dom.render(createElement(ShelfView, baseShelfProps));
      const mobileBadge = dom.container.querySelector(".shelf-normal-bar-mobile .shelf-logo-badge");
      expect(mobileBadge).not.toBeNull();
      expect(mobileBadge?.querySelector("svg.shelf-svg-icon.shelf-logo-svg")).not.toBeNull();

      // Custom shelf & private shelf both keep .shelf-logo-badge with their respective icons.
      await dom.render(createElement(
        "div",
        { className: "shelf-normal-bar-mobile" },
        createElement(ShelfBrand, {
          disabled: false,
          customShelves: {
            shelves: [{ id: "c1", name: "推理专架", kind: "manual", count: 4 }],
            activeId: "c1",
            onSelectLibrary: vi.fn(),
            onSelectShelf: vi.fn(),
          },
        }),
      ));
      const customBadge = dom.container.querySelector(".shelf-normal-bar-mobile .shelf-logo-badge");
      expect(customBadge?.querySelector("svg.shelf-svg-icon")).not.toBeNull();
      expect(dom.container.querySelector(".shelf-brand-title")?.textContent).toBe("推理专架");

      await dom.render(createElement(
        "div",
        { className: "shelf-normal-bar-mobile" },
        createElement(ShelfBrand, {
          disabled: false,
          switcher: {
            active: "private",
            spaces: ["private"],
            privateConfigured: true,
            onSelect: vi.fn(),
            onLock: vi.fn(),
          },
        }),
      ));
      const privateBadge = dom.container.querySelector(".shelf-normal-bar-mobile .shelf-logo-badge");
      expect(privateBadge?.querySelector("svg.shelf-svg-icon.shelf-logo-svg")).not.toBeNull();
      expect(dom.container.querySelector(".shelf-normal-bar-mobile .shelf-space-lock")).not.toBeNull();
    } finally {
      await dom.dispose();
    }
  });
});
