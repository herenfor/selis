import { useCallback, useEffect, useRef, useState, type CSSProperties, type ReactNode } from "react";
import {
  CUSTOM_THEME_PRESETS,
  CUSTOM_THEME_SWATCHES,
  contrastRatio,
  normalizeHexColor,
  type CustomTheme,
  type CustomThemeColors,
} from "../../config/customThemes";
import type { PlainMessageKey } from "../localization/core";
import { useUiText } from "../localization/UiLanguageProvider";
import type { CustomThemeControls } from "../useCustomThemes";
import { ThemeBackgroundEditorSection } from "../themeBackground/ThemeBackgroundEditorSection";
import "./customThemeEditor.css";

const ROLES: ReadonlyArray<{ key: keyof CustomThemeColors; labelKey: PlainMessageKey }> = [
  { key: "background", labelKey: "aa.customTheme.background" },
  { key: "foreground", labelKey: "aa.customTheme.foreground" },
  { key: "accent", labelKey: "aa.customTheme.accent" },
];

/** One color role: current value with its hex field, the swatches, and the system picker. */
function ColorRow(props: {
  label: string;
  value: string;
  swatches: readonly string[];
  onCommit(value: string): void;
  onPickerInput(value: string): void;
  onPickerCommit(): void;
}) {
  const { t } = useUiText();
  const [draft, setDraft] = useState(props.value);
  const pickerRef = useRef<HTMLInputElement | null>(null);
  const onPickerCommitRef = useRef(props.onPickerCommit);
  onPickerCommitRef.current = props.onPickerCommit;

  useEffect(() => setDraft(props.value), [props.value]);

  // Native "change" fires once when the OS color picker commits/closes (whereas
  // React's onChange maps to continuous "input" events during drag).
  useEffect(() => {
    const el = pickerRef.current;
    if (!el || typeof el.addEventListener !== "function") return;
    const handleNativeChange = (): void => {
      onPickerCommitRef.current();
    };
    el.addEventListener("change", handleNativeChange);
    return () => {
      el.removeEventListener("change", handleNativeChange);
    };
  }, []);

  return <div className="cte-color-row">
    <div className="cte-color-head">
      <span className="cte-color-label">{props.label}</span>
      <span className="cte-color-chip" style={{ background: props.value }} aria-hidden="true" />
      <input className="cte-hex" value={draft.toUpperCase()} spellCheck={false} maxLength={7}
        aria-label={t("aa.customTheme.hex", { label: props.label })}
        onChange={(event) => {
          setDraft(event.target.value);
          const hex = normalizeHexColor(event.target.value);
          if (hex && event.target.value.replace("#", "").length === 6) props.onCommit(hex);
        }}
        onBlur={() => setDraft(props.value)} />
    </div>
    <div className="cte-swatches">
      {props.swatches.map((hex) => (
        <button key={hex} type="button" className={`cte-swatch${hex === props.value ? " active" : ""}`}
          style={{ "--cte-swatch": hex } as CSSProperties} aria-label={hex} aria-pressed={hex === props.value}
          onClick={() => props.onCommit(hex)} />
      ))}
      <label className="cte-swatch is-picker" title={t("aa.customTheme.picker")}>
        <input ref={pickerRef} type="color" value={props.value} aria-label={`${props.label} · ${t("aa.customTheme.picker")}`}
          onInput={(event) => {
            const hex = normalizeHexColor((event.currentTarget as HTMLInputElement).value);
            if (hex) props.onPickerInput(hex);
          }}
          onChange={(event) => {
            const hex = normalizeHexColor(event.target.value);
            if (hex) props.onPickerInput(hex);
          }}
          onBlur={() => props.onPickerCommit()}
          onPointerUp={() => props.onPickerCommit()}
          onPointerCancel={() => props.onPickerCommit()} />
      </label>
    </div>
  </div>;
}

/**
 * Editor of one custom theme. Every change applies at once (the theme being
 * edited is the one on screen), so the book behind is the preview.
 * Color-picker drags coalesce via rAF and persist to localStorage only on commit.
 */
export function CustomThemeEditor(props: {
  theme: CustomTheme;
  /** Position in the list, for the default name. */
  index: number;
  controls: CustomThemeControls;
  onDone(): void;
  /** The sub-page head (Aa); Settings edits in place without one. */
  head?: ReactNode;
}) {
  const { t } = useUiText();
  const { theme, controls } = props;
  const [confirmDelete, setConfirmDelete] = useState(false);
  useEffect(() => {
    if (!confirmDelete) return;
    const timer = window.setTimeout(() => setConfirmDelete(false), 3000);
    return () => window.clearTimeout(timer);
  }, [confirmDelete]);

  const colors: CustomThemeColors = { background: theme.background, foreground: theme.foreground, accent: theme.accent };
  const latestRef = useRef({ id: theme.id, colors, controls });
  latestRef.current = { id: theme.id, colors, controls };

  const rafIdRef = useRef<number>(0);
  const pendingPatchRef = useRef<Partial<CustomThemeColors> | null>(null);
  const pickerDirtyRef = useRef(false);

  const cancelPreviewFrame = useCallback((): void => {
    if (rafIdRef.current !== 0 && typeof cancelAnimationFrame === "function") {
      cancelAnimationFrame(rafIdRef.current);
    }
    rafIdRef.current = 0;
  }, []);

  const flushPreviewPatch = useCallback((): CustomThemeColors | null => {
    const patch = pendingPatchRef.current;
    pendingPatchRef.current = null;
    if (!patch) return null;
    const { id, colors: currentColors, controls: currentControls } = latestRef.current;
    const next: CustomThemeColors = { ...currentColors, ...patch };
    latestRef.current.colors = next;
    const applyPreview = currentControls.previewColors ?? currentControls.setColors;
    applyPreview(id, next);
    return next;
  }, []);

  const commitPickerSession = useCallback((): void => {
    cancelPreviewFrame();
    const flushed = flushPreviewPatch();
    if (!flushed && !pickerDirtyRef.current) return;
    pickerDirtyRef.current = false;
    latestRef.current.controls.commitColors?.();
  }, [cancelPreviewFrame, flushPreviewPatch]);

  const schedulePickerPreview = useCallback((key: keyof CustomThemeColors, value: string): void => {
    const current = latestRef.current.colors;
    const pendingVal = pendingPatchRef.current?.[key] ?? current[key];
    if (pendingVal === value) return;
    pickerDirtyRef.current = true;
    pendingPatchRef.current = { ...(pendingPatchRef.current ?? {}), [key]: value };
    if (rafIdRef.current !== 0) return;
    if (typeof requestAnimationFrame === "function") {
      rafIdRef.current = requestAnimationFrame(() => {
        rafIdRef.current = 0;
        flushPreviewPatch();
      });
    } else {
      flushPreviewPatch();
    }
  }, [flushPreviewPatch]);

  // Flush uncommitted drag preview if the tab hides or the editor unmounts.
  useEffect(() => {
    const onPageHide = (): void => commitPickerSession();
    const onVisibilityChange = (): void => {
      if (typeof document !== "undefined" && document.visibilityState === "hidden") {
        commitPickerSession();
      }
    };
    const win = typeof window !== "undefined" ? window : null;
    const doc = typeof document !== "undefined" ? document : null;
    win?.addEventListener("pagehide", onPageHide);
    doc?.addEventListener("visibilitychange", onVisibilityChange);
    return () => {
      win?.removeEventListener("pagehide", onPageHide);
      doc?.removeEventListener("visibilitychange", onVisibilityChange);
      commitPickerSession();
    };
  }, [commitPickerSession]);

  const commitRoleColor = (key: keyof CustomThemeColors, value: string) => {
    cancelPreviewFrame();
    const patch = pendingPatchRef.current;
    pendingPatchRef.current = null;
    pickerDirtyRef.current = false;
    const next: CustomThemeColors = { ...latestRef.current.colors, ...(patch ?? {}), [key]: value };
    if (
      colors.background !== next.background ||
      colors.foreground !== next.foreground ||
      colors.accent !== next.accent
    ) {
      controls.setColors(theme.id, next);
    } else {
      controls.commitColors?.();
    }
  };

  const ratio = contrastRatio(theme.foreground, theme.background);
  const ratioNote = ratio >= 7 ? t("aa.customTheme.contrast.high") : ratio >= 4.5 ? t("aa.customTheme.contrast.ok") : t("aa.customTheme.contrast.low");

  return <div className="cte">
    {props.head}
    <label className="cte-field">
      <span className="cte-field-label">{t("aa.customTheme.name")}</span>
      <input className="cte-name" value={theme.name} placeholder={t("aa.customTheme.defaultName", { n: props.index + 1 })}
        onChange={(event) => controls.rename(theme.id, event.target.value)}
        onBlur={(event) => { if (event.target.value !== event.target.value.trim()) controls.rename(theme.id, event.target.value.trim()); }} />
    </label>

    <div className="cte-field">
      <span className="cte-field-label">{t("aa.customTheme.presets")}</span>
      <div className="cte-presets">
        {CUSTOM_THEME_PRESETS.map((preset) => {
          const active = preset.background === theme.background && preset.foreground === theme.foreground && preset.accent === theme.accent;
          return <button key={preset.id} type="button" className={`cte-preset${active ? " active" : ""}`} aria-pressed={active}
            style={{ "--cte-paper": preset.background, "--cte-ink": preset.foreground } as CSSProperties}
            onClick={() => {
              cancelPreviewFrame();
              pendingPatchRef.current = null;
              pickerDirtyRef.current = false;
              controls.setColors(theme.id, { background: preset.background, foreground: preset.foreground, accent: preset.accent });
            }}>
            <span className="cte-preset-dot" aria-hidden="true" />
            {t(preset.nameKey as PlainMessageKey)}
          </button>;
        })}
      </div>
    </div>

    <div className="cte-card">
      {ROLES.map((role) => (
        <ColorRow
          key={role.key}
          label={t(role.labelKey)}
          value={colors[role.key]}
          swatches={CUSTOM_THEME_SWATCHES[role.key]}
          onCommit={(value) => commitRoleColor(role.key, value)}
          onPickerInput={(value) => schedulePickerPreview(role.key, value)}
          onPickerCommit={commitPickerSession}
        />
      ))}
    </div>

    <ThemeBackgroundEditorSection theme={theme} controls={controls} />

    <div className={`cte-contrast${ratio < 4.5 ? " is-low" : ""}`} role="status">
      <strong>{t("aa.customTheme.contrast", { ratio: ratio.toFixed(1) })}</strong>
      <span>{ratioNote}</span>
    </div>

    <div className="cte-actions">
      <button type="button" className="ui-text-btn cte-delete" onClick={() => {
        if (confirmDelete) {
          cancelPreviewFrame();
          pendingPatchRef.current = null;
          pickerDirtyRef.current = false;
          controls.remove(theme.id);
        } else {
          setConfirmDelete(true);
        }
      }}>{confirmDelete ? t("aa.customTheme.delete.confirm") : t("aa.customTheme.delete")}</button>
      <button type="button" className="ui-btn is-primary" onClick={() => {
        commitPickerSession();
        props.onDone();
      }}>{t("aa.customTheme.done")}</button>
    </div>
  </div>;
}
