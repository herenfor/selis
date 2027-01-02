import { readFileSync } from "node:fs";
import { resolve } from "node:path";
import { createElement } from "react";
import { Simulate } from "react-dom/test-utils";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { createReactDomHarness } from "../test/reactDomHarness";
import { MENU_CLOSE_MS } from "./menuMotion";

const mocks = vi.hoisted(() => ({
  getBangumiConfig: vi.fn(async () => ({
    connected: false,
    tokenHint: null,
    username: null,
    nickname: null,
    avatarUrl: null,
  })),
  isBangumiSupported: vi.fn(() => true),
  hydrateExtensions: vi.fn(async () => {}),
}));

vi.mock("../platform/bangumi", async (importOriginal) => {
  const actual = await importOriginal<typeof import("../platform/bangumi")>();
  return {
    ...actual,
    getBangumiConfig: mocks.getBangumiConfig,
    isBangumiSupported: mocks.isBangumiSupported,
  };
});

vi.mock("../features/extensions/store", async (importOriginal) => {
  const actual = await importOriginal<typeof import("../features/extensions/store")>();
  return {
    ...actual,
    hydrateExtensions: mocks.hydrateExtensions,
  };
});

import { ShelfSettingsPage, type ShelfSettingsPageProps } from "./ShelfSettingsPage";

function makeProps(overrides: Partial<ShelfSettingsPageProps> = {}): ShelfSettingsPageProps {
  return {
    open: true,
    presentation: "dialog",
    busy: false,
    bookCount: 3,
    theme: "light",
    onThemeChange: vi.fn(),
    onImportArchive: vi.fn(),
    onExportArchive: vi.fn(),
    onClose: vi.fn(),
    ...overrides,
  };
}

function navButton(container: Element, label: string): HTMLButtonElement {
  const btn = Array.from(container.querySelectorAll<HTMLButtonElement>(".shelf-settings-nav-list button"))
    .find((item) => item.querySelector(".shelf-settings-nav-label")?.textContent === label);
  if (!btn) throw new Error(`nav button not found: ${label}`);
  return btn;
}

describe("ShelfSettingsPage P0-2 two-pane section keep-alive", () => {
  beforeEach(() => {
    mocks.getBangumiConfig.mockClear();
    mocks.isBangumiSupported.mockReturnValue(true);
    mocks.hydrateExtensions.mockClear();
  });

  afterEach(() => {
    vi.useRealTimers();
  });

  it.each(["dialog", "split"] as const)(
    "%s keeps visited panes alive without remounting, preserving drafts, scroll positions, and avoiding repeat mount IPCs",
    async (presentation) => {
      const dom = createReactDomHarness();
      try {
        await dom.render(createElement(ShelfSettingsPage, makeProps({ presentation })));

        // Lazy mount: only the initial appearance pane is mounted at open.
        const initialPanes = dom.container.querySelectorAll<HTMLDivElement>(".shelf-settings-scroll.is-pane");
        expect(initialPanes).toHaveLength(1);
        const appearancePane = initialPanes[0];
        expect(appearancePane.getAttribute("data-section")).toBe("appearance");
        expect(appearancePane.hidden).toBe(false);
        expect(mocks.getBangumiConfig).not.toHaveBeenCalled();
        expect(mocks.hydrateExtensions).not.toHaveBeenCalled();

        // Scroll appearance pane before switching away.
        appearancePane.scrollTop = 96;

        // Visit AI section and enter an unsaved URL draft + scroll position.
        await dom.click(navButton(dom.container, "AI 助手"));
        expect(appearancePane.hidden).toBe(true);
        expect(appearancePane.getAttribute("aria-hidden")).toBe("true");
        const aiPane = dom.container.querySelector<HTMLDivElement>('.shelf-settings-scroll.is-pane[data-section="ai"]')!;
        expect(aiPane).not.toBeNull();
        expect(aiPane.hidden).toBe(false);
        const aiUrlInput = aiPane.querySelector<HTMLInputElement>('input[type="url"]')!;
        expect(aiUrlInput).not.toBeNull();
        await dom.run(() => {
          aiUrlInput.value = "https://draft.example.com/v1";
          Simulate.change(aiUrlInput);
        });
        aiPane.scrollTop = 180;

        // Visit Bangumi section (runs mount IPC once) and enter an unsaved token draft.
        await dom.click(navButton(dom.container, "Bangumi"));
        await dom.run(async () => { await Promise.resolve(); });
        expect(mocks.getBangumiConfig).toHaveBeenCalledTimes(1);
        const bangumiPane = dom.container.querySelector<HTMLDivElement>('.shelf-settings-scroll.is-pane[data-section="bangumi"]')!;
        expect(bangumiPane.hidden).toBe(false);
        const tokenInput = bangumiPane.querySelector<HTMLInputElement>('input[type="password"]')!;
        await dom.run(() => {
          tokenInput.value = "bgm-unsaved-token";
          Simulate.change(tokenInput);
        });
        bangumiPane.scrollTop = 72;

        // Visit Extensions section (runs hydrateExtensions once).
        await dom.click(navButton(dom.container, "扩展"));
        expect(mocks.hydrateExtensions).toHaveBeenCalledTimes(1);

        // Round-trip back through Appearance -> AI -> Bangumi -> Extensions.
        await dom.click(navButton(dom.container, "外观"));
        expect(dom.container.querySelector('.shelf-settings-scroll.is-pane[data-section="appearance"]')).toBe(appearancePane);
        expect(appearancePane.hidden).toBe(false);
        expect(appearancePane.scrollTop).toBe(96);

        await dom.click(navButton(dom.container, "AI 助手"));
        expect(dom.container.querySelector('.shelf-settings-scroll.is-pane[data-section="ai"]')).toBe(aiPane);
        expect(aiPane.querySelector<HTMLInputElement>('input[type="url"]')).toBe(aiUrlInput);
        expect(aiUrlInput.value).toBe("https://draft.example.com/v1");
        expect(aiPane.scrollTop).toBe(180);

        await dom.click(navButton(dom.container, "Bangumi"));
        expect(dom.container.querySelector('.shelf-settings-scroll.is-pane[data-section="bangumi"]')).toBe(bangumiPane);
        expect(bangumiPane.querySelector<HTMLInputElement>('input[type="password"]')).toBe(tokenInput);
        expect(tokenInput.value).toBe("bgm-unsaved-token");
        expect(bangumiPane.scrollTop).toBe(72);
        expect(mocks.getBangumiConfig).toHaveBeenCalledTimes(1);

        await dom.click(navButton(dom.container, "扩展"));
        expect(mocks.hydrateExtensions).toHaveBeenCalledTimes(1);
      } finally {
        await dom.dispose();
      }
    },
  );

  it("releases extra visited two-pane sections after closing when prepared-hidden rests", async () => {
    vi.useFakeTimers();
    const dom = createReactDomHarness({ animationFrames: 16 });
    try {
      await dom.render(createElement(ShelfSettingsPage, makeProps({ open: true, prepared: true, presentation: "dialog" })));
      await dom.click(navButton(dom.container, "AI 助手"));
      await dom.click(navButton(dom.container, "Bangumi"));
      expect(dom.container.querySelectorAll(".shelf-settings-scroll.is-pane")).toHaveLength(3);

      // Begin close: keep current pane mounted during exit animation so closing never flashes blank.
      await dom.render(createElement(ShelfSettingsPage, makeProps({ open: false, prepared: true, presentation: "dialog" })));
      expect(dom.container.querySelector('.shelf-settings-scroll.is-pane[data-section="bangumi"]')).not.toBeNull();

      // After exit duration settles, prepared-hidden trims back to the single lightweight appearance pane.
      await dom.run(() => { vi.advanceTimersByTime(MENU_CLOSE_MS + 40); });
      const restingPanes = dom.container.querySelectorAll<HTMLDivElement>(".shelf-settings-scroll.is-pane");
      expect(restingPanes).toHaveLength(1);
      expect(restingPanes[0].getAttribute("data-section")).toBe("appearance");
    } finally {
      await dom.dispose();
    }
  });

  it("re-renders prepared-hidden ShelfSettingsPage when libraryServices changes across space switches", async () => {
    const dom = createReactDomHarness({ animationFrames: 16 });
    try {
      await dom.render(createElement(ShelfSettingsPage, makeProps({
        open: false,
        prepared: true,
        presentation: "dialog",
        libraryServices: true,
      })));
      await dom.run(() => new Promise((r) => setTimeout(r, 50)));
      expect(dom.container.querySelector(".shelf-settings-layer.is-prepared")).not.toBeNull();
      expect(dom.container.textContent).toContain("数据与备份");

      // Switching Library -> Private Space flips libraryServices to false while prepared-hidden.
      await dom.render(createElement(ShelfSettingsPage, makeProps({
        open: false,
        prepared: true,
        presentation: "dialog",
        libraryServices: false,
      })));
      expect(dom.container.textContent).not.toContain("数据与备份");
      expect(dom.container.textContent).not.toContain("Bangumi");
    } finally {
      await dom.dispose();
    }
  });

  it("removes the opacity-0 pane entry animation and hides inactive panes cleanly via CSS", () => {
    const css = readFileSync(resolve(process.cwd(), "src/ui/shelfSettings.css"), "utf8");
    expect(css).not.toMatch(/\bshelf-settings-pane-in\b/);
    expect(css).not.toMatch(/\.shelf-settings-scroll\.is-pane\s*\{[^}]*animation:/);
    expect(css).toMatch(/\.shelf-settings-scroll\.is-pane\[hidden\]\s*\{[^}]*display:\s*none;/);
  });
});
