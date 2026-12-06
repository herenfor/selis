import { createElement } from "react";
import { renderToStaticMarkup } from "react-dom/server";
import { chromium } from "playwright";
import { describe, expect, it, vi } from "vitest";
import { createReactDomHarness } from "../test/reactDomHarness";
import { createUiLanguageStore } from "./localization/core";
import { UiLanguageProvider } from "./localization/UiLanguageProvider";
import { SearchNavigationBar } from "./SearchNavigationBar";

const bar = {
  count: 20, current: 4, scanning: false, paused: false, busy: false, waiting: false,
  onPrevious: () => undefined, onNext: () => undefined, onBackToResults: () => undefined,
  onClose: () => undefined, placement: "desktop" as const,
};

describe("ER-0228 search navigation bar", () => {
  it("distinguishes a paused scan from a running one and stays hidden while the panel is open", () => {
    const paused = renderToStaticMarkup(createElement(SearchNavigationBar, { ...bar, paused: true, current: 19 }));
    expect(paused).toContain("搜索已暂停");
    expect(paused).not.toContain("仍在搜索");
    const waiting = renderToStaticMarkup(createElement(SearchNavigationBar, {
      ...bar, scanning: true, waiting: true, current: 19,
    }));
    expect(waiting).toContain("20/20");
    expect(waiting).toContain("仍在搜索");
    expect(renderToStaticMarkup(createElement(SearchNavigationBar, { ...bar, hidden: true }))).toBe("");
    expect(renderToStaticMarkup(createElement(SearchNavigationBar, { ...bar, count: 0 }))).toBe("");
    expect(renderToStaticMarkup(createElement(SearchNavigationBar, { ...bar, count: 0, scanning: true }))).toContain("is-desktop");
  });

  it("places the counter and four actions in the raised phone row; Exit is distinct from Results", async () => {
    const dom = createReactDomHarness();
    const onClose = vi.fn(), onBackToResults = vi.fn();
    try {
      await dom.render(createElement(SearchNavigationBar, { ...bar, placement: "phone", raised: true, onClose, onBackToResults }));
      const group = dom.container.querySelector(".search-nav-bar.is-phone.is-raised")!;
      expect([...group.children].map(el => el.tagName)).toEqual(["SPAN", "BUTTON", "BUTTON", "BUTTON", "BUTTON"]);
      const close = group.querySelector<HTMLButtonElement>(".is-close")!;
      expect(close.title).toBe("退出搜索并清除结果");
      expect(close.getAttribute("aria-label")).toBe(close.title);
      await dom.click(close);
      expect(onClose).toHaveBeenCalledOnce();
      expect(onBackToResults).not.toHaveBeenCalled();
    } finally { await dom.dispose(); }
  });

  it("fits the full English counter and all four actions on one row at 150% UI scale", async () => {
    const browser = await chromium.launch();
    try {
      const page = await browser.newPage({ viewport: { width: 360, height: 780 } });
      const store = createUiLanguageStore({ read: () => "en", write() {}, systemLanguages: () => [] });
      const html = renderToStaticMarkup(createElement(UiLanguageProvider, { store, children:
        createElement(SearchNavigationBar, { ...bar, placement: "phone", raised: true, current: 1233, count: 5678 }),
      }));
      await page.setContent(`<!doctype html><html lang="en" style="--ui-scale:1.5; --ui-icon-scale:1.5"><body><div class="app" data-mobile-reader="true">${html}</div></body></html>`);
      for (const path of ["src/styles.css", "src/ui/uiTokens.css", "src/ui/searchNavigation.css"]) await page.addStyleTag({ path });

      const counter = page.locator(".search-nav-position");
      expect(await counter.textContent()).toBe("1234/5678");
      for (const width of [360, 390]) {
        await page.setViewportSize({ width, height: 780 });
        const { fontSize, available, needed } = await counter.evaluate(el => ({
          fontSize: getComputedStyle(el).fontSize, available: el.clientWidth, needed: el.scrollWidth,
        }));
        expect(fontSize).toBe("18px"); // 12px caption × 1.5; don't fix clipping by shrinking text
        expect(available, `counter width at ${width}px`).toBeGreaterThanOrEqual(needed);
        const box = (await counter.boundingBox())!;
        expect(box.x).toBeGreaterThanOrEqual(12);
        let right = box.x + box.width;
        for (const name of ["Previous", "Next", "Back to results", "Exit search and clear results"]) {
          const button = (await page.getByRole("button", { name, exact: true }).boundingBox())!;
          expect(button.x).toBeGreaterThanOrEqual(right);
          expect(button.y + button.height / 2).toBeCloseTo(box.y + box.height / 2, 0);
          expect(Math.min(button.width, button.height)).toBeGreaterThanOrEqual(36);
          right = button.x + button.width;
        }
        expect(right).toBeLessThanOrEqual(width - 12);
      }
    } finally { await browser.close(); }
  });
});
