import { useCallback, useEffect, useMemo, useRef, useState } from "react";
import {
  CUSTOM_THEME_PRESETS,
  MAX_CUSTOM_THEMES,
  MAX_CUSTOM_THEME_NAME,
  clampThemeName,
  customThemeKey,
  isCustomThemeKey,
  newCustomThemeId,
  parseCustomThemeKey,
  sanitizeCustomThemes,
  type CustomTheme,
  type CustomThemeColors,
} from "../config/customThemes";
import type { CustomThemeBackground } from "../config/customThemeBackground";
import { isDarkReaderTheme } from "../config/readerPalette";
import type { Theme } from "../render/settings";
import { pruneUnusedThemeBackgroundImages } from "./themeBackground/themeBackgroundStore";

const STORAGE_KEY = "epub-reader-custom-themes-v1";

export interface StoredCustomThemes {
  themes: CustomTheme[];
  /** The theme last chosen, so two themes with the same colors keep the right one highlighted. */
  selectedId: string | null;
}

export function sanitizeStoredCustomThemes(raw: unknown): StoredCustomThemes {
  const parsed = raw as Partial<StoredCustomThemes> | null;
  const themes = sanitizeCustomThemes(parsed?.themes);
  const selectedId = typeof parsed?.selectedId === "string" && themes.some((theme) => theme.id === parsed.selectedId)
    ? parsed.selectedId
    : null;
  return { themes, selectedId };
}

/** Local to this device. Storage is validated and capped on every read. */
export function readCustomThemes(): StoredCustomThemes {
  try {
    return sanitizeStoredCustomThemes(JSON.parse(localStorage.getItem(STORAGE_KEY) ?? "null"));
  } catch {
    return { themes: [], selectedId: null };
  }
}

function writeCustomThemes(state: StoredCustomThemes): void {
  try {
    localStorage.setItem(STORAGE_KEY, JSON.stringify(state));
  } catch {
    // Quota or blocked storage: the themes still work for this session.
  }
}

/** Colors of the theme on screen, as a starting point for a new one. */
export function themeColorsOf(theme: Theme): CustomThemeColors {
  if (isCustomThemeKey(theme)) {
    const colors = parseCustomThemeKey(theme);
    if (colors) return colors;
  }
  const preset = CUSTOM_THEME_PRESETS.find((item) => item.id === theme) ?? CUSTOM_THEME_PRESETS[0];
  return { background: preset.background, foreground: preset.foreground, accent: preset.accent };
}

/** What the theme cards and the editor work with. */
export interface CustomThemeControls {
  themes: readonly CustomTheme[];
  /** The custom theme on screen, or null while a built-in theme is. */
  activeId: string | null;
  /** The active custom theme record itself, including optional background media (#65). */
  activeTheme?: CustomTheme | null;
  canCreate: boolean;
  select(id: string): void;
  /** Copies the theme on screen and selects it; null when the limit is reached. */
  create(): string | null;
  setColors(id: string, colors: CustomThemeColors): void;
  /** Live in-memory color preview during color-picker drag (zero localStorage writes). */
  previewColors?(id: string, colors: CustomThemeColors): void;
  /** Flushes any in-memory color preview to localStorage once on drag release/close. */
  commitColors?(): void;
  /** Set or clear background texture/image on a custom theme (#65). */
  setBackground?(id: string, background: CustomThemeBackground | undefined): void;
  /** Live in-memory background slider preview without writing to localStorage each frame. */
  previewBackground?(id: string, background: CustomThemeBackground | undefined): void;
  /** Flushes any in-memory background preview to localStorage. */
  commitBackground?(): void;
  rename(id: string, name: string): void;
  remove(id: string): void;
}

export interface UseCustomThemesOptions {
  /** Notified when live color-picker preview starts/ends so host settings persistence can pause. */
  onPreviewChange?: (active: boolean) => void;
}

/**
 * Custom themes and the theme setting kept in step: selecting or editing the
 * theme on screen goes through changeTheme (edits without the transition).
 */
export function useCustomThemes(
  theme: Theme,
  changeTheme: (theme: Theme, options?: { animate?: boolean }) => void,
  defaultName: (n: number) => string,
  options?: UseCustomThemesOptions,
): CustomThemeControls & { stored: StoredCustomThemes; replaceAll(next: StoredCustomThemes): void } {
  const [state, setState] = useState<StoredCustomThemes>(readCustomThemes);
  const stateRef = useRef(state);
  stateRef.current = state;
  const lastPersistedJsonRef = useRef<string>(JSON.stringify(state));
  const previewingRef = useRef(false);
  const onPreviewChangeRef = useRef(options?.onPreviewChange);
  onPreviewChangeRef.current = options?.onPreviewChange;

  const setPreviewActive = useCallback((active: boolean) => {
    if (previewingRef.current === active) return;
    previewingRef.current = active;
    onPreviewChangeRef.current?.(active);
  }, []);

  const persistIfDirty = useCallback((target: StoredCustomThemes) => {
    const serialized = JSON.stringify(target);
    if (serialized === lastPersistedJsonRef.current) return;
    writeCustomThemes(target);
    lastPersistedJsonRef.current = serialized;
  }, []);

  const commit = useCallback((next: StoredCustomThemes) => {
    stateRef.current = next;
    setState(next);
    const serialized = JSON.stringify(next);
    writeCustomThemes(next);
    lastPersistedJsonRef.current = serialized;
    setPreviewActive(false);
  }, [setPreviewActive]);

  const activeId = useMemo(() => {
    if (!isCustomThemeKey(theme)) return null;
    const selected = state.themes.find((item) => item.id === state.selectedId);
    if (selected && customThemeKey(selected) === theme) return selected.id;
    return state.themes.find((item) => customThemeKey(item) === theme)?.id ?? null;
  }, [state, theme]);
  const activeTheme = useMemo(
    () => (activeId ? state.themes.find((item) => item.id === activeId) ?? null : null),
    [state.themes, activeId],
  );
  const activeIdRef = useRef(activeId);
  activeIdRef.current = activeId;

  const pruneImages = useCallback((themes: readonly CustomTheme[]) => {
    const ids = new Set<string>();
    for (const item of themes) {
      if (item.backgroundMedia?.kind === "image" && item.backgroundMedia.imageId) {
        ids.add(item.backgroundMedia.imageId);
      }
    }
    void pruneUnusedThemeBackgroundImages(ids);
  }, []);

  const select = useCallback((id: string) => {
    const current = stateRef.current;
    const target = current.themes.find((item) => item.id === id);
    if (!target) return;
    if (current.selectedId !== id || previewingRef.current) {
      commit({ ...current, selectedId: id });
    }
    changeTheme(customThemeKey(target));
  }, [commit, changeTheme]);

  const create = useCallback((): string | null => {
    const current = stateRef.current;
    if (current.themes.length >= MAX_CUSTOM_THEMES) return null;
    const id = newCustomThemeId(current.themes.map((item) => item.id));
    let n = current.themes.length + 1;
    const names = new Set(current.themes.map((item) => item.name));
    while (names.has(defaultName(n))) n++;
    const created: CustomTheme = { id, name: clampThemeName(defaultName(n)), ...themeColorsOf(theme) };
    commit({ themes: [...current.themes, created], selectedId: id });
    // Same colors as the screen: selecting it changes nothing visible.
    changeTheme(customThemeKey(created), { animate: false });
    return id;
  }, [commit, changeTheme, theme, defaultName]);

  const setColors = useCallback((id: string, colors: CustomThemeColors) => {
    const current = stateRef.current;
    const index = current.themes.findIndex((item) => item.id === id);
    if (index < 0) return;
    const updated = { ...current.themes[index], ...colors };
    const themes = current.themes.slice();
    themes[index] = updated;
    commit({ ...current, themes });
    if (id === activeIdRef.current) changeTheme(customThemeKey(updated), { animate: false });
  }, [commit, changeTheme]);

  const previewColors = useCallback((id: string, colors: CustomThemeColors) => {
    const current = stateRef.current;
    const index = current.themes.findIndex((item) => item.id === id);
    if (index < 0) return;
    const existing = current.themes[index];
    if (
      existing.background === colors.background &&
      existing.foreground === colors.foreground &&
      existing.accent === colors.accent
    ) {
      setPreviewActive(true);
      return;
    }
    setPreviewActive(true);
    const updated = { ...existing, ...colors };
    const themes = current.themes.slice();
    themes[index] = updated;
    const next: StoredCustomThemes = { ...current, themes };
    stateRef.current = next;
    setState(next);
    if (id === activeIdRef.current) changeTheme(customThemeKey(updated), { animate: false });
  }, [setPreviewActive, changeTheme]);

  const commitColors = useCallback(() => {
    persistIfDirty(stateRef.current);
    setPreviewActive(false);
  }, [persistIfDirty, setPreviewActive]);

  const setBackground = useCallback((id: string, background: CustomThemeBackground | undefined) => {
    const current = stateRef.current;
    const index = current.themes.findIndex((item) => item.id === id);
    if (index < 0) return;
    const existing = current.themes[index];
    const updated: CustomTheme = background
      ? { ...existing, backgroundMedia: background }
      : { id: existing.id, name: existing.name, background: existing.background, foreground: existing.foreground, accent: existing.accent };
    const themes = current.themes.slice();
    themes[index] = updated;
    commit({ ...current, themes });
    pruneImages(themes);
  }, [commit, pruneImages]);

  const previewBackground = useCallback((id: string, background: CustomThemeBackground | undefined) => {
    const current = stateRef.current;
    const index = current.themes.findIndex((item) => item.id === id);
    if (index < 0) return;
    setPreviewActive(true);
    const existing = current.themes[index];
    const updated: CustomTheme = background
      ? { ...existing, backgroundMedia: background }
      : { id: existing.id, name: existing.name, background: existing.background, foreground: existing.foreground, accent: existing.accent };
    const themes = current.themes.slice();
    themes[index] = updated;
    const next: StoredCustomThemes = { ...current, themes };
    stateRef.current = next;
    setState(next);
  }, [setPreviewActive]);

  const commitBackground = useCallback(() => {
    persistIfDirty(stateRef.current);
    setPreviewActive(false);
    pruneImages(stateRef.current.themes);
  }, [persistIfDirty, setPreviewActive, pruneImages]);

  const replaceAll = useCallback((next: StoredCustomThemes) => {
    commit(next);
    pruneImages(next.themes);
  }, [commit, pruneImages]);

  const rename = useCallback((id: string, name: string) => {
    const current = stateRef.current;
    // Not trimmed while typing (a space may come before the next word); storage trims on read.
    const limited = Array.from(name).slice(0, MAX_CUSTOM_THEME_NAME).join("");
    commit({ ...current, themes: current.themes.map((item) => item.id === id ? { ...item, name: limited } : item) });
  }, [commit]);

  const remove = useCallback((id: string) => {
    const current = stateRef.current;
    const target = current.themes.find((item) => item.id === id);
    if (!target) return;
    const wasActive = id === activeIdRef.current;
    const remaining = current.themes.filter((item) => item.id !== id);
    commit({ themes: remaining, selectedId: current.selectedId === id ? null : current.selectedId });
    pruneImages(remaining);
    // Deleting the theme on screen falls back to the built-in of the same darkness.
    if (wasActive) changeTheme(isDarkReaderTheme(customThemeKey(target)) ? "dark" : "light");
  }, [commit, changeTheme, pruneImages]);

  // Lifecycle safeguard: flush any uncommitted color-picker preview on pagehide,
  // visibilitychange (hidden), or unmount so edits are never lost.
  useEffect(() => {
    const flush = (): void => {
      if (!previewingRef.current) return;
      persistIfDirty(stateRef.current);
      setPreviewActive(false);
    };
    const onVisibilityChange = (): void => {
      if (typeof document !== "undefined" && document.visibilityState === "hidden") flush();
    };
    const win = typeof window !== "undefined" ? window : null;
    const doc = typeof document !== "undefined" ? document : null;
    win?.addEventListener("pagehide", flush);
    doc?.addEventListener("visibilitychange", onVisibilityChange);
    return () => {
      win?.removeEventListener("pagehide", flush);
      doc?.removeEventListener("visibilitychange", onVisibilityChange);
      flush();
    };
  }, [persistIfDirty, setPreviewActive]);

  return useMemo(() => ({
    stored: state,
    replaceAll,
    themes: state.themes,
    activeId,
    activeTheme,
    canCreate: state.themes.length < MAX_CUSTOM_THEMES,
    select,
    create,
    setColors,
    previewColors,
    commitColors,
    setBackground,
    previewBackground,
    commitBackground,
    rename,
    remove,
  }), [state, replaceAll, activeId, activeTheme, select, create, setColors, previewColors, commitColors, setBackground, previewBackground, commitBackground, rename, remove]);
}
