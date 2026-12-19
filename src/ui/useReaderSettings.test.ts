import { createElement, useRef } from "react";
import { describe, expect, it, vi } from "vitest";
import { DEFAULT_SETTINGS } from "../render/settings";
import { createReactDomHarness } from "../test/reactDomHarness";
import { readSavedSettings, toSavedReaderSettings, writeSavedSettings, type SavedSettings } from "./storage";
import { useThemeTransition } from "./themeTransitionHost";
import { useReaderSettings, useReaderSettingsPersistence } from "./useReaderSettings";

type SettingsApi = ReturnType<typeof useReaderSettings>;
type Api = SettingsApi & { transition: ReturnType<typeof useThemeTransition>; flushNow: () => void };

function Host(props: { api: { current: Api | null }; saved?: SavedSettings; unrelated?: number; paused?: boolean }) {
  const state = useReaderSettings(props.saved ?? {});
  const theme = useRef(state.settings.theme);
  theme.current = state.settings.theme;
  const transition = useThemeTransition({
    setSettings: state.setSettings,
    committedTheme: () => theme.current,
    reader: () => null,
    busy: () => false,
    onError: (error) => { throw error; },
    host: { document, isMotionReduced: () => false, isBackgrounded: () => false },
  });
  const flushNow = useReaderSettingsPersistence(state.settings, state.uiScale, { paused: props.paused });
  props.api.current = { ...state, transition, flushNow };
  return createElement("div", { "data-theme": state.settings.theme }, props.unrelated);
}

function setup() {
  const dom = createReactDomHarness();
  const values = new Map<string, string>();
  const setItem = vi.fn((key: string, value: string) => {
    values.set(key, value);
  });
  vi.stubGlobal("localStorage", {
    getItem: (key: string) => values.get(key) ?? null,
    setItem,
  });
  const api: { current: Api | null } = { current: null };
  return { dom, values, setItem, api, current: () => api.current! };
}

describe("reader settings extracted from App", () => {
  it("restores the footnote selection separately and returns only that role to the book", async () => {
    const t = setup();
    try {
      writeSavedSettings({ customFontName: "Body", fontSource: "system", footnoteFontName: "Notes", footnoteFontSource: "system" });
      await t.dom.render(createElement(Host, { api: t.api, saved: readSavedSettings() }));
      expect(t.current().settings.footnoteFontName).toBe("Notes");
      await t.dom.run(() => t.current().settingsActions.selectImportedFootnoteFont({ id: "font-id", family: "Imported" }));
      expect(readSavedSettings()).toMatchObject({ customFontName: "Body", footnoteFontId: "font-id", footnoteFontName: "Imported" });
      await t.dom.run(() => t.current().settingsActions.selectFootnoteBookFont());
      expect(readSavedSettings().footnoteFontSource).toBeUndefined();
      expect(t.current().settings.customFontName).toBe("Body");
    } finally {
      await t.dom.dispose();
    }
  });

  it("keeps callback identities and applies retained callbacks to the latest queued state", async () => {
    const t = setup();
    try {
      await t.dom.render(createElement(Host, { api: t.api }));
      const actions = t.current().settingsActions;
      await t.dom.run(() => {
        t.current().setSettings((s) => ({ ...s, fontSizePx: 26, theme: "dark", customCss: "p{color:red}" }));
        actions.increaseFont();
        actions.increaseFont();
        actions.setGap(44);
      });
      expect(t.current().settings).toMatchObject({
        fontSizePx: 30, theme: "dark", customCss: "p{color:red}", gapPx: 44, spreadGapMode: "manual",
      });
      await t.dom.render(createElement(Host, { api: t.api, unrelated: 1 }));
      expect(t.current().settingsActions).toBe(actions);
      await t.dom.run(() => actions.setFontSize(100));
      expect(t.current().settings.fontSizePx).toBe(32);
      const before = t.current().settings;
      await t.dom.run(() => actions.increaseFont());
      expect(t.current().settings).toBe(before);
      await t.dom.run(() => { actions.setLineHeight(5); actions.setUiScale(1.2); });
      expect(t.current().settings.lineHeight).toBe(2.4);
      expect(t.current().uiScale).toBe(1.2);
      await t.dom.run(() => actions.resetLineHeight());
      expect(t.current().settings.lineHeight).toBeUndefined();
    } finally {
      await t.dom.dispose();
    }
  });

  it("restores saved settings on remount without persisting runtime font resources", async () => {
    const t = setup();
    try {
      writeSavedSettings({ theme: "sepia", fontSizePx: 22, uiScale: 1.15, readingMode: "scroll", gapPx: 36, spreadGapMode: "manual" });
      await t.dom.render(createElement(Host, { api: t.api, saved: readSavedSettings() }));
      expect(t.current().settings).toMatchObject({ theme: "sepia", fontSizePx: 22, readingMode: "scroll", gapPx: 36 });
      expect(t.current().uiScale).toBe(1.15);
      await t.dom.run(() => {
        t.current().settingsActions.selectImportedFont({ id: "font-id", family: "User font" });
        t.current().settingsActions.setForceFontOverride(true);
        t.current().setSettings((s) => ({ ...s, fontFamily: "Resolved font", customFonts: [{ family: "User font", url: "blob:session" }] }));
      });
      const saved = readSavedSettings();
      expect(saved).toEqual(toSavedReaderSettings(t.current().settings, t.current().uiScale));
      expect(saved).toMatchObject({ customFontId: "font-id", customFontName: "User font", fontSource: "imported", forceFontOverride: true });
      expect(t.values.get("epub-reader:settings")).not.toContain("blob:");
      expect(saved).not.toHaveProperty("fontFamily");
      await t.dom.render(null);
      await t.dom.render(createElement(Host, { api: t.api, saved: readSavedSettings() }));
      expect(toSavedReaderSettings(t.current().settings, t.current().uiScale)).toEqual(saved);
    } finally {
      await t.dom.dispose();
    }
  });

  it("reset and imported preferences supersede pending themes through the existing transaction", async () => {
    const t = setup();
    const updates: Array<() => void> = [];
    Object.assign(t.dom.container.ownerDocument, {
      startViewTransition: (update: () => void) => {
        updates.push(update);
        return { ready: new Promise(() => {}), finished: new Promise(() => {}), skipTransition: vi.fn() };
      },
    });
    try {
      await t.dom.render(createElement(Host, { api: t.api }));
      await t.dom.run(() => { t.current().settingsActions.setFontSize(28); t.current().settingsActions.setUiScale(1.3); });
      await t.dom.run(() => t.current().transition.changeTheme("dark"));
      expect(updates).toHaveLength(1);
      await t.dom.run(() => t.current().transition.commitSettings(t.current().settingsActions.resetDefaults));
      await t.dom.run(() => updates[0]());
      expect(t.current().settings).toEqual(DEFAULT_SETTINGS);
      expect(t.current().uiScale).toBe(1);
      expect(readSavedSettings()).toEqual(toSavedReaderSettings(DEFAULT_SETTINGS, 1));

      await t.dom.run(() => t.current().transition.changeTheme("gray"));
      await t.dom.run(() => t.current().transition.commitSettings(() => {
        t.current().settingsActions.applyPortablePreferences({ theme: "sepia", fontSizePx: 24, lineHeight: 2.8, wordSpacingPx: 7 });
      }));
      await t.dom.run(() => updates[1]());
      expect(t.current().settings).toMatchObject({ theme: "sepia", fontSizePx: 24, lineHeight: 2.8, wordSpacingPx: 7 });
      await t.dom.run(() => t.current().settingsActions.applyPortablePreferences({ fontSizePx: 100, lineHeight: 4 }));
      expect(t.current().settings).toMatchObject({ fontSizePx: 24, lineHeight: 2.8 });
    } finally {
      await t.dom.dispose();
    }
  });

  it("updates and persists illustrationLayout through the settings action", async () => {
    const t = setup();
    try {
      await t.dom.render(createElement(Host, { api: t.api }));
      await t.dom.run(() => t.current().settingsActions.setIllustrationLayout("inline"));
      expect(t.current().settings.illustrationLayout).toBe("inline");
      expect(readSavedSettings().illustrationLayout).toBe("inline");
      await t.dom.render(null);
      await t.dom.render(createElement(Host, { api: t.api, saved: readSavedSettings() }));
      expect(t.current().settings.illustrationLayout).toBe("inline");
    } finally {
      await t.dom.dispose();
    }
  });

  it("pauses localStorage writes during live preview drag and commits once on release", async () => {
    const t = setup();
    try {
      await t.dom.render(createElement(Host, { api: t.api, paused: false }));
      t.setItem.mockClear();

      await t.dom.render(createElement(Host, { api: t.api, paused: true }));
      for (let i = 0; i < 10; i++) {
        await t.dom.run(() => {
          t.current().settingsActions.setFontSize(14 + i);
          t.current().settingsActions.setLineHeight(1.3 + i * 0.05);
          t.current().settingsActions.setPageMargins({ top: 10 + i, bottom: 10 + i, left: 20 + i, right: 20 + i });
        });
      }
      expect(t.setItem).not.toHaveBeenCalled();

      await t.dom.render(createElement(Host, { api: t.api, paused: false }));
      expect(t.setItem).toHaveBeenCalledTimes(1);
      expect(readSavedSettings()).toMatchObject({
        fontSizePx: 23,
        lineHeight: 1.75,
        pageMarginsPx: { top: 19, bottom: 19, left: 29, right: 29 },
      });
    } finally {
      await t.dom.dispose();
    }
  });

  it("skips redundant localStorage write when paused flips true -> false without net change", async () => {
    const t = setup();
    try {
      await t.dom.render(createElement(Host, { api: t.api, paused: false }));
      t.setItem.mockClear();

      await t.dom.render(createElement(Host, { api: t.api, paused: true }));
      const originalFontSize = t.current().settings.fontSizePx;
      await t.dom.run(() => t.current().settingsActions.setFontSize(25));
      await t.dom.run(() => t.current().settingsActions.setFontSize(originalFontSize));
      expect(t.setItem).not.toHaveBeenCalled();

      await t.dom.render(createElement(Host, { api: t.api, paused: false }));
      expect(t.setItem).not.toHaveBeenCalled();
    } finally {
      await t.dom.dispose();
    }
  });

  it("flushes paused settings immediately on flushNow(), pagehide, and visibilitychange hidden", async () => {
    const t = setup();
    try {
      await t.dom.render(createElement(Host, { api: t.api, paused: true }));
      t.setItem.mockClear();

      await t.dom.run(() => t.current().settingsActions.setFontSize(22));
      expect(t.setItem).not.toHaveBeenCalled();
      t.current().flushNow();
      expect(t.setItem).toHaveBeenCalledTimes(1);
      expect(readSavedSettings().fontSizePx).toBe(22);

      await t.dom.run(() => t.current().settingsActions.setFontSize(24));
      expect(t.setItem).toHaveBeenCalledTimes(1);
      await t.dom.run(() => {
        t.dom.window.dispatchEvent(new t.dom.window.Event("pagehide"));
      });
      expect(t.setItem).toHaveBeenCalledTimes(2);
      expect(readSavedSettings().fontSizePx).toBe(24);

      await t.dom.run(() => t.current().settingsActions.setFontSize(26));
      expect(t.setItem).toHaveBeenCalledTimes(2);
      await t.dom.run(() => {
        t.dom.define(t.dom.window.document, "visibilityState", { value: "hidden" });
        t.dom.window.document.dispatchEvent(new t.dom.window.Event("visibilitychange"));
      });
      expect(t.setItem).toHaveBeenCalledTimes(3);
      expect(readSavedSettings().fontSizePx).toBe(26);
    } finally {
      await t.dom.dispose();
    }
  });
});
