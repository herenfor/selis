import { describe, expect, it, vi } from "vitest";
import { DEFAULT_SETTINGS, type ReaderSettings } from "../render/settings";
import { effectiveReaderSettings, sameRenderingSettings, PagedLayoutTransactionCoordinator } from "./ReaderView";
import type { PagedLayoutSlotTarget } from "./pagedLayoutTransaction";
import { buildLayoutIdentityKey, classifySettingsUpdate } from "../features/reader-chrome/settingsUpdatePolicy";

describe("reader effective settings", () => {
  it("固定版式不注入强制横排，可重排正文保留开关", () => {
    const forced = { ...DEFAULT_SETTINGS, forceHorizontal: true };
    expect(effectiveReaderSettings(forced, false)).toBe(forced);
    expect(effectiveReaderSettings(forced, true)).toMatchObject({
      gapPx: 0,
      forceHorizontal: false,
    });
    expect(effectiveReaderSettings(forced, true)).not.toBe(forced);
  });

  it("预加载开关不是活动章节的布局身份", () => {
    const normal = { ...DEFAULT_SETTINGS, fontSizePx: 18, preloadNextChapter: false };
    expect(sameRenderingSettings(normal, { ...normal, preloadNextChapter: true })).toBe(true);
    expect(sameRenderingSettings(normal, { ...normal, fontSizePx: 19 })).toBe(false);
    expect(sameRenderingSettings(normal, { ...normal, txtIndent: true })).toBe(false);
  });

  it("buildLayoutIdentityKey ignores chrome, theme, and footnote-only fields while tracking layout changes", () => {
    const baseKey = buildLayoutIdentityKey(1200, 800, DEFAULT_SETTINGS, [{ family: "Body", url: "blob:1" }]);
    const chromeOrThemeChanged: ReaderSettings = {
      ...DEFAULT_SETTINGS,
      theme: "dark",
      turnAnimation: "none",
      preloadNextChapter: true,
      seamlessChapterTurn: true,
      footnoteFontSource: "system",
      footnoteFontName: "Notes",
      footnoteFontId: "fn-1",
    };
    expect(buildLayoutIdentityKey(1200, 800, chromeOrThemeChanged, [{ family: "Body", url: "blob:1" }])).toBe(baseKey);
    expect(buildLayoutIdentityKey(1200, 800, { ...DEFAULT_SETTINGS, fontSizePx: 20 }, [{ family: "Body", url: "blob:1" }])).not.toBe(baseKey);
    expect(buildLayoutIdentityKey(1200, 800, { ...DEFAULT_SETTINGS, customCss: "p{margin:0}" }, [{ family: "Body", url: "blob:1" }])).not.toBe(baseKey);
    expect(buildLayoutIdentityKey(1200, 800, DEFAULT_SETTINGS, [{ family: "Body", url: "blob:2" }])).not.toBe(baseKey);
  });

  it("classifySettingsUpdate separates none, theme-only, style-reflow, and document-reload", () => {
    expect(classifySettingsUpdate(DEFAULT_SETTINGS, { ...DEFAULT_SETTINGS, turnAnimation: "fade", preloadNextChapter: true }).action).toBe("none");
    expect(classifySettingsUpdate(DEFAULT_SETTINGS, { ...DEFAULT_SETTINGS, theme: "sepia" }).action).toBe("theme-only");
    expect(classifySettingsUpdate(DEFAULT_SETTINGS, { ...DEFAULT_SETTINGS, fontSizePx: 21, theme: "dark" })).toMatchObject({
      action: "style-reflow",
      themeChanged: true,
      affectsLayout: true,
    });
    expect(classifySettingsUpdate(DEFAULT_SETTINGS, { ...DEFAULT_SETTINGS, readingMode: "scroll" }).action).toBe("document-reload");
    expect(classifySettingsUpdate(DEFAULT_SETTINGS, {
      ...DEFAULT_SETTINGS,
      bookContentPermissions: {
        networkEnabled: true,
        javascriptEnabled: false,
        signal: new AbortController().signal,
      },
    }).action).toBe("document-reload");
  });

  it("PagedLayoutTransactionCoordinator uses updateSettingsInPlace for style-reflow and full reload for document-reload", async () => {
    const coordinator = new PagedLayoutTransactionCoordinator();
    const initial: ReaderSettings = { ...DEFAULT_SETTINGS, fontSizePx: 18, theme: "light" };
    let desired: ReaderSettings = { ...initial, fontSizePx: 22, theme: "dark" };
    const reloadWithSettingsAndWaitForDisplay = vi.fn(async () => true);
    const updateSettingsInPlace = vi.fn(async () => true);
    const onSyncTheme = vi.fn();

    const slot: PagedLayoutSlotTarget = {
      path: "ch1.xhtml",
      spineIndex: 0,
      generation: 1,
      renderSettings: { ...initial },
      paginator: {
        reloadWithSettingsAndWaitForDisplay,
        updateSettingsInPlace,
        updateTheme: () => true,
      },
    };

    const epoch1 = coordinator.requestLayoutReload();
    const okInPlace = await coordinator.runTransaction({
      epoch: epoch1,
      slot,
      mode: "style-reflow",
      isCurrent: () => coordinator.epoch === epoch1,
      getDesiredSettings: () => desired,
      onSyncTheme,
    });

    expect(okInPlace).toBe(true);
    expect(updateSettingsInPlace).toHaveBeenCalledTimes(1);
    expect(updateSettingsInPlace).toHaveBeenCalledWith(desired);
    expect(reloadWithSettingsAndWaitForDisplay).not.toHaveBeenCalled();
    expect(onSyncTheme).toHaveBeenCalledWith("dark");
    expect(slot.renderSettings).toMatchObject({ fontSizePx: 22, theme: "dark" });

    desired = { ...desired, readingMode: "scroll" };
    const epoch2 = coordinator.requestLayoutReload();
    const okReload = await coordinator.runTransaction({
      epoch: epoch2,
      slot,
      mode: "document-reload",
      isCurrent: () => coordinator.epoch === epoch2,
      getDesiredSettings: () => desired,
    });

    expect(okReload).toBe(true);
    expect(reloadWithSettingsAndWaitForDisplay).toHaveBeenCalledTimes(1);
    expect(reloadWithSettingsAndWaitForDisplay).toHaveBeenCalledWith(desired);
    expect(updateSettingsInPlace).toHaveBeenCalledTimes(1);
  });
});
