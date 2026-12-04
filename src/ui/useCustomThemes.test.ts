import { createElement, useState } from "react";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { MAX_CUSTOM_THEMES, customThemeKey } from "../config/customThemes";
import type { Theme } from "../render/settings";
import { createReactDomHarness } from "../test/reactDomHarness";
import { readCustomThemes, useCustomThemes, type CustomThemeControls } from "./useCustomThemes";
import { CustomThemeEditor } from "./controls/CustomThemeEditor";

describe("custom theme store", () => {
  const memory = new Map<string, string>();
  beforeEach(() => {
    memory.clear();
    Object.defineProperty(globalThis, "localStorage", {
      configurable: true,
      value: {
        getItem: (key: string) => memory.get(key) ?? null,
        setItem: (key: string, value: string) => { memory.set(key, value); },
        removeItem: (key: string) => { memory.delete(key); },
      },
    });
  });
  afterEach(() => vi.restoreAllMocks());

  async function mount(initial: Theme) {
    const dom = createReactDomHarness();
    const changes: Array<[Theme, { animate?: boolean } | undefined]> = [];
    const box: { controls: CustomThemeControls | null; theme: Theme } = { controls: null, theme: initial };
    function Host() {
      const [theme, setTheme] = useState<Theme>(initial);
      box.theme = theme;
      box.controls = useCustomThemes(theme, (next, options) => { changes.push([next, options]); setTheme(next); }, (n) => `我的主题 ${n}`);
      return null;
    }
    await dom.render(createElement(Host));
    return { dom, changes, box };
  }

  it("creates from the colors on screen, stops at the limit and survives a reload", async () => {
    const { dom, changes, box } = await mount("sepia");
    try {
      let id: string | null = null;
      await dom.run(() => { id = box.controls!.create(); });
      expect(id).not.toBeNull();
      const created = box.controls!.themes[0];
      expect(created).toMatchObject({ name: "我的主题 1", background: "#f4ecd8", foreground: "#3b2f1e", accent: "#8a5a2b" });
      expect(changes.at(-1)).toEqual([customThemeKey(created), { animate: false }]);
      expect(box.controls!.activeId).toBe(created.id);
      for (let i = 1; i < MAX_CUSTOM_THEMES; i++) await dom.run(() => { box.controls!.create(); });
      expect(box.controls!.themes).toHaveLength(MAX_CUSTOM_THEMES);
      expect(box.controls!.canCreate).toBe(false);
      await dom.run(() => { id = box.controls!.create(); });
      expect(id).toBeNull();
      expect(readCustomThemes().themes).toHaveLength(MAX_CUSTOM_THEMES);
    } finally {
      await dom.dispose();
    }
  });

  it("applies edits of the theme on screen without the transition, and falls back when it is deleted", async () => {
    const { dom, changes, box } = await mount("dark");
    try {
      await dom.run(() => { box.controls!.create(); });
      const id = box.controls!.activeId!;
      await dom.run(() => { box.controls!.setColors(id, { background: "#141b26", foreground: "#a9b8c9", accent: "#6ea8dc" }); });
      expect(box.theme).toBe("c:141b26a9b8c96ea8dc");
      expect(changes.at(-1)?.[1]).toEqual({ animate: false });
      await dom.run(() => { box.controls!.rename(id, "夜读 "); });
      expect(box.controls!.themes[0].name).toBe("夜读 ");
      await dom.run(() => { box.controls!.remove(id); });
      expect(box.controls!.themes).toHaveLength(0);
      expect(box.theme).toBe("dark");
    } finally {
      await dom.dispose();
    }
  });

  it("defers localStorage writes during live previewColors and commits once on commitColors or pagehide", async () => {
    const dom = createReactDomHarness();
    const previewEvents: boolean[] = [];
    const setItemSpy = vi.spyOn(globalThis.localStorage, "setItem");
    const box: { controls: CustomThemeControls | null; theme: Theme } = { controls: null, theme: "dark" };
    function Host() {
      const [theme, setTheme] = useState<Theme>("dark");
      box.theme = theme;
      box.controls = useCustomThemes(
        theme,
        (next) => { setTheme(next); },
        (n) => `我的主题 ${n}`,
        { onPreviewChange: (active) => previewEvents.push(active) },
      );
      return null;
    }
    await dom.render(createElement(Host));
    try {
      await dom.run(() => { box.controls!.create(); });
      const id = box.controls!.activeId!;
      setItemSpy.mockClear();

      // Rapid live previews produce 0 localStorage writes while updating screen theme immediately.
      await dom.run(() => {
        box.controls!.previewColors!(id, { background: "#111111", foreground: "#eeeeee", accent: "#3366ff" });
        box.controls!.previewColors!(id, { background: "#121212", foreground: "#eeeeee", accent: "#3366ff" });
        box.controls!.previewColors!(id, { background: "#131313", foreground: "#eeeeee", accent: "#3366ff" });
      });
      expect(setItemSpy).not.toHaveBeenCalled();
      expect(box.theme).toBe("c:131313eeeeee3366ff");
      expect(previewEvents).toEqual([true]);

      // Committing persists exactly once and notifies preview end.
      await dom.run(() => { box.controls!.commitColors!(); });
      expect(setItemSpy).toHaveBeenCalledTimes(1);
      expect(readCustomThemes().themes[0].background).toBe("#131313");
      expect(previewEvents).toEqual([true, false]);

      // Uncommitted preview is also flushed automatically on pagehide.
      setItemSpy.mockClear();
      await dom.run(() => {
        box.controls!.previewColors!(id, { background: "#191919", foreground: "#eeeeee", accent: "#3366ff" });
      });
      expect(setItemSpy).not.toHaveBeenCalled();
      await dom.run(() => {
        dom.window.dispatchEvent(new dom.window.Event("pagehide"));
      });
      expect(setItemSpy).toHaveBeenCalledTimes(1);
      expect(readCustomThemes().themes[0].background).toBe("#191919");
    } finally {
      await dom.dispose();
    }
  });

  it("CustomThemeEditor coalesces color-picker drags via rAF and commits once on native change", async () => {
    const dom = createReactDomHarness({ animationFrames: 0 });
    const pendingFrames: FrameRequestCallback[] = [];
    const rafSpy = vi.spyOn(globalThis, "requestAnimationFrame").mockImplementation((cb) => {
      pendingFrames.push(cb);
      return pendingFrames.length;
    });
    const cafSpy = vi.spyOn(globalThis, "cancelAnimationFrame").mockImplementation(() => {});

    const previewColors = vi.fn();
    const commitColors = vi.fn();
    const setColors = vi.fn();
    const theme = { id: "t1", name: "Night", background: "#101010", foreground: "#e0e0e0", accent: "#6ea8dc" };
    const controls: CustomThemeControls = {
      themes: [theme],
      activeId: "t1",
      canCreate: true,
      select: vi.fn(),
      create: vi.fn(() => null),
      setColors,
      previewColors,
      commitColors,
      rename: vi.fn(),
      remove: vi.fn(),
    };

    try {
      await dom.render(
        createElement(CustomThemeEditor, { theme, index: 0, controls, onDone: vi.fn() }),
      );
      const picker = dom.container.querySelector('input[type="color"]') as HTMLInputElement;
      expect(picker).not.toBeNull();

      // Simulate 3 rapid drag input ticks within a single frame -> coalesced into 1 rAF preview!
      const dispatchInput = async (hex: string) => {
        picker.value = hex;
        await dom.dispatch(picker, new dom.window.Event("input", { bubbles: true }));
      };
      await dispatchInput("#111111");
      await dispatchInput("#121212");
      await dispatchInput("#131313");
      expect(previewColors).not.toHaveBeenCalled();
      expect(pendingFrames).toHaveLength(1);

      await dom.run(() => {
        pendingFrames.shift()?.(16);
      });
      expect(previewColors).toHaveBeenCalledTimes(1);
      expect(previewColors).toHaveBeenLastCalledWith("t1", {
        background: "#131313",
        foreground: "#e0e0e0",
        accent: "#6ea8dc",
      });
      expect(commitColors).not.toHaveBeenCalled();

      // Native change commits the picker session once.
      await dom.dispatch(picker, new dom.window.Event("change", { bubbles: true }));
      expect(commitColors).toHaveBeenCalledTimes(1);
      expect(setColors).not.toHaveBeenCalled();
    } finally {
      rafSpy.mockRestore();
      cafSpy.mockRestore();
      await dom.dispose();
    }
  });
});
