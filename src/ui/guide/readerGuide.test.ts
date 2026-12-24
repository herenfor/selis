import { afterEach, describe, expect, it, vi } from "vitest";
import { createElement } from "react";
import { renderToStaticMarkup } from "react-dom/server";
import { createReactDomHarness } from "../../test/reactDomHarness";
import { ShelfSettingsPage } from "../ShelfSettingsPage";
import { dismissTopLayer } from "../useDismissLayer";
import { ReaderGuidePanel } from "./ReaderGuidePanel";
import { buildReaderGuide } from "./readerGuideModel";

type Harness = ReturnType<typeof createReactDomHarness>;
const activeHarnesses: Harness[] = [];

afterEach(async () => {
  while (activeHarnesses.length > 0) {
    await activeHarnesses.pop()?.dispose();
  }
});

describe("buildReaderGuide", () => {
  it("桌面模式提供阅读与看图器快捷键，并按能力过滤全屏项", () => {
    const full = buildReaderGuide({ mode: "desktop", supportsFullscreen: true });
    expect(full.readerShortcuts.some((item) => item.id === "fullscreen")).toBe(true);
    expect(full.imageShortcuts.some((item) => item.id === "imageSave")).toBe(true);
    expect(full.interactionTips.some((item) => item.id === "dockSidebar")).toBe(true);
    expect(full.featureHighlights.find((item) => item.id === "typography")?.detailKey).toBe(
      "readerGuide.feature.typography.detailDesktop",
    );

    const noFullscreen = buildReaderGuide({ mode: "desktop", supportsFullscreen: false });
    expect(noFullscreen.readerShortcuts.some((item) => item.id === "fullscreen")).toBe(false);
  });

  it("触控模式隐藏桌面快捷键，并按设备能力过滤音量键与云同步文案", () => {
    const android = buildReaderGuide({
      mode: "touch",
      supportsVolumeKeyTurn: true,
      supportsCloudSync: true,
      supportsLanTransfer: true,
    });
    expect(android.readerShortcuts).toHaveLength(0);
    expect(android.imageShortcuts).toHaveLength(0);
    expect(android.interactionTips.some((item) => item.id === "volumeKeys")).toBe(true);
    expect(android.featureHighlights.find((item) => item.id === "sync")?.detailKey).toBe(
      "readerGuide.feature.sync.detail",
    );

    const webTouch = buildReaderGuide({
      mode: "touch",
      supportsVolumeKeyTurn: false,
      supportsCloudSync: false,
      supportsLanTransfer: false,
    });
    expect(webTouch.interactionTips.some((item) => item.id === "volumeKeys")).toBe(false);
    expect(webTouch.featureHighlights.find((item) => item.id === "sync")?.detailKey).toBe(
      "readerGuide.feature.sync.detailBasic",
    );
  });
});

describe("ReaderGuidePanel 与 ShelfSettingsPage 集成", () => {
  it("渲染桌面快捷键键帽、高对比度说明与示意配图", async () => {
    const desktopHtml = renderToStaticMarkup(createElement(ReaderGuidePanel, { mode: "desktop" }));
    expect(desktopHtml).toContain("常用快捷键");
    expect(desktopHtml).toContain("<kbd class=\"reader-guide-kbd\">Ctrl</kbd>");
    expect(desktopHtml).toContain("保存原图");
    expect(desktopHtml).toContain("核心功能速览");
    expect(desktopHtml).toContain("data-illustration=\"selection\"");
    expect(desktopHtml).toContain("data-illustration=\"dockSidebar\"");
    expect(desktopHtml).toContain("data-illustration=\"sync\"");

    const touchHtml = renderToStaticMarkup(createElement(ReaderGuidePanel, { mode: "touch", supportsVolumeKeyTurn: true }));
    expect(touchHtml).not.toContain("常用快捷键");
    expect(touchHtml).toContain("手势与触控操作");
    expect(touchHtml).toContain("音量键翻页");
    expect(touchHtml).toContain("data-illustration=\"tapZones\"");
    expect(touchHtml).toContain("data-illustration=\"cornerBookmark\"");
    expect(touchHtml).toContain("data-illustration=\"selectionTouch\"");

    const { readFileSync } = await import("node:fs");
    const guideCss = readFileSync(new URL("./readerGuide.css", import.meta.url), "utf8");
    expect(guideCss).toMatch(/\.reader-guide-tip-detail\s*\{[^}]*color:\s*var\(--fg\)/);
  });

  it("在书架设置桌面对话框中可切换到独立“使用说明”分区", async () => {
    const desktopHarness = createReactDomHarness();
    activeHarnesses.push(desktopHarness);
    await desktopHarness.render(
      createElement(ShelfSettingsPage, {
        open: true,
        presentation: "dialog",
        busy: false,
        bookCount: 2,
        theme: "light",
        onThemeChange: vi.fn(),
        onImportArchive: vi.fn(),
        onExportArchive: vi.fn(),
        onClose: vi.fn(),
      }),
    );

    const navButtons = Array.from(desktopHarness.container.querySelectorAll<HTMLButtonElement>(".shelf-settings-nav button"));
    const guideNav = navButtons.find((btn) => btn.textContent?.includes("使用说明"));
    expect(guideNav).toBeDefined();
    await desktopHarness.click(guideNav!);
    expect(desktopHarness.container.querySelector(".reader-guide")).not.toBeNull();
    expect(desktopHarness.container.textContent).toContain("常用快捷键");
  });

  it("在书架设置手机二级页中可打开“使用说明”并支持返回栈回退", async () => {
    const touchHarness = createReactDomHarness();
    activeHarnesses.push(touchHarness);
    await touchHarness.render(
      createElement(ShelfSettingsPage, {
        open: true,
        presentation: "page",
        busy: false,
        bookCount: 2,
        theme: "light",
        onThemeChange: vi.fn(),
        onImportArchive: vi.fn(),
        onExportArchive: vi.fn(),
        onClose: vi.fn(),
      }),
    );

    const rows = Array.from(touchHarness.container.querySelectorAll<HTMLButtonElement>(".shelf-settings-sheet.is-home button"));
    const guideRow = rows.find((btn) => btn.textContent?.includes("使用说明"));
    expect(guideRow).toBeDefined();
    await touchHarness.click(guideRow!);
    expect(touchHarness.container.querySelector(".shelf-settings-sheet.is-sub .reader-guide")).not.toBeNull();
    expect(touchHarness.container.textContent).toContain("手势与触控操作");
    await touchHarness.run(() => { expect(dismissTopLayer()).toBe(true); });
    expect(touchHarness.container.querySelector(".shelf-settings-sheet.is-sub")?.classList.contains("is-leaving")).toBe(true);
  });
});
