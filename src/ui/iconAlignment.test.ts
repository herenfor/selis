import { readFileSync } from "node:fs";
import { resolve } from "node:path";
import { createElement, type ComponentType } from "react";
import { describe, expect, it, vi } from "vitest";
import { createReactDomHarness } from "../test/reactDomHarness";
import { ShelfImportButton } from "./shelfView/chrome";
import * as shelfIcons from "./shelfView/icons";

function readCss(relPath: string): string {
  return readFileSync(resolve(process.cwd(), relPath), "utf8");
}

function cssBlock(css: string, selectorPrefix: string): string {
  const escaped = selectorPrefix.replace(/[.*+?^${}()|[\]\\]/g, "\\$&");
  const match = new RegExp(`(?:^|\\n)${escaped}`).exec(css);
  expect(match, `Missing top-level CSS block starting with ${selectorPrefix}`).not.toBeNull();
  const start = match!.index + (match![0].startsWith("\n") ? 1 : 0);
  const end = css.indexOf("}", start);
  expect(end).toBeGreaterThan(start);
  return css.slice(start, end + 1);
}

describe("UI icon slot & menu alignment invariants", () => {
  it("all shelf SVG icon components use uniform 24x24 viewBox, shelf-svg-icon class, and no hardcoded inline size", async () => {
    const dom = createReactDomHarness();
    const iconEntries = Object.entries(shelfIcons).filter(
      ([name, value]) => /^[A-Z].*Icon$/.test(name) && typeof value === "function",
    ) as Array<[string, ComponentType<Record<string, unknown>>]>;

    expect(iconEntries.length).toBeGreaterThanOrEqual(25);
    try {
      for (const [name, Icon] of iconEntries) {
        const props = name === "CheckSquareIcon" ? { checked: true } : {};
        await dom.render(createElement(Icon, props));
        const svg = dom.container.querySelector("svg");
        expect(svg, `${name} should render an <svg>`).not.toBeNull();
        expect(svg?.getAttribute("viewBox"), `${name} should use viewBox 0 0 24 24`).toBe("0 0 24 24");
        expect(svg?.classList.contains("shelf-svg-icon"), `${name} should carry .shelf-svg-icon`).toBe(true);
        expect(svg?.getAttribute("width"), `${name} should not hardcode width attribute`).toBeNull();
        expect(svg?.getAttribute("height"), `${name} should not hardcode height attribute`).toBeNull();
        expect(svg?.getAttribute("style"), `${name} should not hardcode inline style dimensions`).toBeNull();
      }
    } finally {
      await dom.dispose();
    }
  });

  it("ShelfImportButton renders uniform icon slots on both action and toggle rows with divider and switch tracks", async () => {
    const dom = createReactDomHarness();
    try {
      await dom.render(createElement(ShelfImportButton, {
        compact: false,
        disabled: false,
        showDropHint: false,
        onImport: vi.fn(),
        onImportFolder: vi.fn(),
        onOpenLanTransfer: vi.fn(),
        copyToLibrary: true,
        onCopyToLibraryChange: vi.fn(),
        autoSeriesFolder: true,
        onAutoSeriesFolderChange: vi.fn(),
      }));

      const trigger = dom.container.querySelector<HTMLButtonElement>(".shelf-import-caret");
      expect(trigger).not.toBeNull();
      await dom.click(trigger!);

      const menu = dom.container.querySelector<HTMLElement>(".shelf-import-menu");
      expect(menu).not.toBeNull();

      const actionRows = [...menu!.querySelectorAll<HTMLElement>(".shelf-import-menu-item")];
      const toggleRows = [...menu!.querySelectorAll<HTMLElement>(".shelf-import-menu-check")];
      expect(actionRows).toHaveLength(3);
      expect(toggleRows).toHaveLength(2);
      expect(menu!.querySelector('.shelf-import-menu-divider[role="separator"]')).not.toBeNull();

      for (const row of [...actionRows, ...toggleRows]) {
        const iconSlot = row.querySelector<HTMLElement>(":scope > .shelf-import-menu-icon");
        expect(iconSlot, `Row "${row.textContent}" should have a uniform .shelf-import-menu-icon slot`).not.toBeNull();
        expect(iconSlot?.getAttribute("aria-hidden")).toBe("true");
        expect(iconSlot?.querySelector("svg.shelf-svg-icon")).not.toBeNull();
      }

      for (const toggle of toggleRows) {
        const input = toggle.querySelector<HTMLInputElement>(":scope > input.shelf-import-menu-switch-input");
        expect(input).not.toBeNull();
        expect(input?.getAttribute("role")).toBe("switch");
        expect(toggle.querySelector(":scope > .ui-switch-track")).not.toBeNull();
      }
    } finally {
      await dom.dispose();
    }
  });

  it("shared menu, sidebar, action sheet, settings, and dialog icon slots enforce fixed centered square geometry", () => {
    const tokens = readCss("src/ui/uiTokens.css");
    expect(tokens).toContain("--icon-slot-menu: 34px;");

    const headerCss = readCss("src/ui/shelfView/shelfHeader.css");
    const importIconSlot = cssBlock(headerCss, ".shelf-import-menu-icon {");
    expect(importIconSlot).toContain("flex: none;");
    expect(importIconSlot).toContain("align-items: center;");
    expect(importIconSlot).toContain("justify-content: center;");
    expect(importIconSlot).toContain("width: var(--icon-slot-menu, 34px);");
    expect(importIconSlot).toContain("height: var(--icon-slot-menu, 34px);");

    const importRow = cssBlock(headerCss, ".shelf-import-menu-item,\n.shelf-import-menu-check {");
    expect(importRow).toContain("min-height: 54px;");
    expect(importRow).toContain("padding: 8px 10px;");
    expect(importRow).toContain("gap: 12px;");

    const spaceCheck = cssBlock(headerCss, ".shelf-space-check {");
    expect(spaceCheck).toContain("align-items: center;");
    expect(spaceCheck).toContain("justify-content: center;");
    expect(spaceCheck).toContain("width: 20px;");
    expect(spaceCheck).toContain("height: 20px;");

    const batchCss = readCss("src/ui/shelfView/shelfBatchAndMenu.css");
    const actionIcon = cssBlock(batchCss, ".shelf-action-icon {");
    expect(actionIcon).toContain("align-items: center;");
    expect(actionIcon).toContain("justify-content: center;");
    expect(actionIcon).toContain("flex-shrink: 0;");
    expect(actionIcon).toContain("width: 16px;");
    expect(actionIcon).toContain("height: 16px;");

    const navCss = readCss("src/ui/shelfView/shelfNavAndPath.css");
    const folderActiveItem = cssBlock(navCss, ".shelf-folder-active-menu .shelf-folder-menu-item {");
    expect(folderActiveItem).toContain("justify-content: flex-start;");
    expect(folderActiveItem).toContain("gap: 10px;");

    const sidebarCss = readCss("src/ui/shelfView/shelfSidebar.css");
    for (const sel of [".shelf-sidebar-item-icon {", ".shelf-sidebar-folder-icon {", ".shelf-sidebar-action-icon {"]) {
      const slot = cssBlock(sidebarCss, sel);
      expect(slot).toContain("flex: none;");
      expect(slot).toContain("align-items: center;");
      expect(slot).toContain("justify-content: center;");
      expect(slot).toContain("width: 16px;");
      expect(slot).toContain("height: 16px;");
    }
    const treeGap = cssBlock(sidebarCss, ".shelf-sidebar-tree-gap {");
    expect(treeGap).toContain("width: 16px;");
    expect(treeGap).toContain("margin-left: 2px;");
    const touchTreeGap = cssBlock(sidebarCss, '.app[data-touch-ui="true"] .shelf-sidebar-tree-gap {');
    expect(touchTreeGap).toContain("width: 18px;");
    expect(touchTreeGap).toContain("margin-left: 1px;");

    const settingsCss = readCss("src/ui/shelfSettings.css");
    const settingsNavIcon = cssBlock(settingsCss, ".shelf-settings-nav-icon {");
    expect(settingsNavIcon).toContain("align-items: center;");
    expect(settingsNavIcon).toContain("justify-content: center;");
    expect(settingsNavIcon).toContain("width: 20px;");
    expect(settingsNavIcon).toContain("height: 20px;");

    const folderImportCss = readCss("src/ui/folderImport/folderImportPanel.css");
    const folderTreeIcon = cssBlock(folderImportCss, ".folder-import-tree-icon {");
    expect(folderTreeIcon).toContain("flex: none;");
    expect(folderTreeIcon).toContain("align-items: center;");
    expect(folderTreeIcon).toContain("justify-content: center;");
    expect(folderTreeIcon).toContain("width: 18px;");
    expect(folderTreeIcon).toContain("height: 18px;");

    const lanCss = readCss("src/ui/lanSavePanel.css");
    expect(cssBlock(lanCss, ".lan-row-icon {")).toContain("height: 28px;");
    expect(cssBlock(lanCss, ".lan-row-chevron {")).toContain("width: 20px;");
    expect(cssBlock(lanCss, ".lan-row-chevron {")).toContain("height: 20px;");
    expect(cssBlock(lanCss, ".lan-banner-icon {")).toContain("width: 22px;");
    expect(cssBlock(lanCss, ".lan-batch-icon {")).toContain("width: 22px;");

    const aaCss = readCss("src/ui/aaPopover.css");
    expect(cssBlock(aaCss, ".aa-turn-option-check {")).toContain("height: 18px;");

    const titleBarCss = readCss("src/ui/titleBar.css");
    expect(cssBlock(titleBarCss, ".titlebar-action-btn {")).toContain("flex-shrink: 0;");
  });
});
