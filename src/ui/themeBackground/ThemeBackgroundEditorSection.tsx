import { useEffect, useRef, useState, type ChangeEvent, type CSSProperties } from "react";
import {
  DEFAULT_SHELF_SURFACE_OPACITY,
  defaultBackgroundForImage,
  defaultBackgroundForPreset,
  resolveThemeBackgroundPriority,
  THEME_BACKGROUND_FITS,
  THEME_BACKGROUND_PRIORITIES,
  THEME_BACKGROUND_SCOPES,
  THEME_TEXTURE_PRESETS,
  type CustomThemeBackground,
  type ThemeBackgroundFit,
  type ThemeBackgroundKind,
  type ThemeBackgroundPriority,
  type ThemeBackgroundScope,
  type ThemeTexturePresetId,
} from "../../config/customThemeBackground";
import type { CustomTheme } from "../../config/customThemes";
import { ActionButton } from "../controls/ActionButton";
import { InfoTip } from "../controls/InfoTip";
import { Segmented } from "../controls/Segmented";
import { TouchSlider } from "../TouchSlider";
import type { PlainMessageKey } from "../localization/core";
import { useUiText } from "../localization/UiLanguageProvider";
import type { CustomThemeControls } from "../useCustomThemes";
import { buildPresetTextureImage } from "./texturePresets";
import {
  importThemeBackgroundFile,
  ThemeBackgroundImportError,
  useThemeBackgroundImageUrl,
} from "./themeBackgroundStore";

interface ThemeBackgroundEditorSectionProps {
  readonly theme: CustomTheme;
  readonly controls: CustomThemeControls;
}

const FIT_LABEL_KEYS: Readonly<Record<ThemeBackgroundFit, PlainMessageKey>> = {
  cover: "aa.customTheme.bg.fit.cover",
  contain: "aa.customTheme.bg.fit.contain",
  fill: "aa.customTheme.bg.fit.fill",
  tile: "aa.customTheme.bg.fit.tile",
};

const SCOPE_LABEL_KEYS: Readonly<Record<ThemeBackgroundScope, PlainMessageKey>> = {
  both: "aa.customTheme.bg.scope.both",
  shelf: "aa.customTheme.bg.scope.shelf",
  reader: "aa.customTheme.bg.scope.reader",
};

const PRIORITY_LABEL_KEYS: Readonly<Record<ThemeBackgroundPriority, PlainMessageKey>> = {
  follow: "aa.customTheme.bg.priority.follow",
  force: "aa.customTheme.bg.priority.force",
};

/**
 * Compact background texture & custom image editor embedded inside
 * `CustomThemeEditor` (#65). Choosing "None" keeps the editor zero-clutter.
 */
export function ThemeBackgroundEditorSection({ theme, controls }: ThemeBackgroundEditorSectionProps) {
  const { t } = useUiText();
  const fileInputRef = useRef<HTMLInputElement | null>(null);
  const commitTimerRef = useRef<ReturnType<typeof setTimeout> | null>(null);
  const [importing, setImporting] = useState(false);
  const [errorKey, setErrorKey] = useState<PlainMessageKey | null>(null);

  useEffect(() => () => {
    if (commitTimerRef.current !== null) {
      clearTimeout(commitTimerRef.current);
      commitTimerRef.current = null;
      controls.commitBackground?.();
    }
  }, [controls]);

  const bg = theme.backgroundMedia;
  const kind: ThemeBackgroundKind = bg?.kind ?? "none";
  const imageId = bg?.kind === "image" ? bg.imageId : undefined;
  const { url: imageUrl, missing: imageMissing } = useThemeBackgroundImageUrl(imageId);

  const commitBg = (next: CustomThemeBackground | undefined) => {
    if (commitTimerRef.current !== null) {
      clearTimeout(commitTimerRef.current);
      commitTimerRef.current = null;
    }
    controls.setBackground?.(theme.id, next);
  };
  const previewBg = (next: CustomThemeBackground) => {
    if (controls.previewBackground) {
      controls.previewBackground(theme.id, next);
      if (commitTimerRef.current !== null) clearTimeout(commitTimerRef.current);
      commitTimerRef.current = setTimeout(() => {
        commitTimerRef.current = null;
        controls.commitBackground?.();
      }, 180);
    } else {
      controls.setBackground?.(theme.id, next);
    }
  };

  const handleKindChange = (nextKind: ThemeBackgroundKind) => {
    setErrorKey(null);
    if (nextKind === "none") {
      commitBg(undefined);
      return;
    }
    if (nextKind === "preset") {
      const presetId: ThemeTexturePresetId = bg?.presetId ?? "paper";
      commitBg({
        ...defaultBackgroundForPreset(presetId, bg?.scope ?? "both"),
        ...(bg?.priority ? { priority: bg.priority } : {}),
      });
      return;
    }
    if (bg?.kind === "image") return;
    commitBg({
      kind: "image",
      fit: "cover",
      opacity: 0.65,
      scrimOpacity: 0.45,
      blurPx: 0,
      scope: bg?.scope ?? "both",
      ...(bg?.priority ? { priority: bg.priority } : {}),
    });
  };

  const handlePickImage = async (event: ChangeEvent<HTMLInputElement>) => {
    const file = event.target.files?.[0];
    event.target.value = "";
    if (!file) return;
    setImporting(true);
    setErrorKey(null);
    try {
      const stored = await importThemeBackgroundFile(file);
      const base = bg?.kind === "image"
        ? { ...bg, imageId: stored.id }
        : defaultBackgroundForImage(stored.id, bg?.scope ?? "both");
      commitBg(base);
    } catch (error) {
      if (error instanceof ThemeBackgroundImportError) {
        setErrorKey(
          error.code === "too-large"
            ? "aa.customTheme.bg.error.tooLarge"
            : error.code === "invalid-type"
              ? "aa.customTheme.bg.error.invalidType"
              : "aa.customTheme.bg.error.decodeFailed",
        );
      } else {
        setErrorKey("aa.customTheme.bg.error.decodeFailed");
      }
    } finally {
      setImporting(false);
    }
  };

  const patchBg = (patch: Partial<CustomThemeBackground>, liveOnly = false) => {
    if (!bg) return;
    const next: CustomThemeBackground = { ...bg, ...patch };
    if (liveOnly) previewBg(next);
    else commitBg(next);
  };

  const colors = { background: theme.background, foreground: theme.foreground, accent: theme.accent };
  const gridOpacityPct = Math.round((bg?.shelfGridOpacity ?? DEFAULT_SHELF_SURFACE_OPACITY) * 100);
  const listOpacityPct = Math.round((bg?.shelfListOpacity ?? DEFAULT_SHELF_SURFACE_OPACITY) * 100);

  const renderReaderPriorityControl = () => {
    if (!bg || bg.scope === "shelf") return null;
    const priority = resolveThemeBackgroundPriority(bg);
    return (
      <div className="cte-bg-control-row">
        <span className="cte-bg-title">
          <span>{t("aa.customTheme.bg.priority")}</span>
          <InfoTip text={t("aa.customTheme.bg.priority.tip")} />
        </span>
        <Segmented
          label={t("aa.customTheme.bg.priority")}
          value={priority}
          onChange={(nextPriority) => patchBg({ priority: nextPriority })}
          options={THEME_BACKGROUND_PRIORITIES.map((p) => ({ value: p, label: t(PRIORITY_LABEL_KEYS[p]) }))}
        />
      </div>
    );
  };

  const renderShelfSurfaceSliders = () => {
    if (!bg || bg.scope === "reader") return null;
    return (
      <>
        <div className="cte-bg-slider-row">
          <div className="cte-bg-slider-head">
            <span>{t("aa.customTheme.bg.gridOpacity")}</span>
            <span className="cte-bg-val">{gridOpacityPct}%</span>
          </div>
          <TouchSlider
            min={0}
            max={100}
            step={1}
            value={gridOpacityPct}
            label={t("aa.customTheme.bg.gridOpacity")}
            valueText={`${gridOpacityPct}%`}
            onChange={(v) => patchBg({ shelfGridOpacity: v / 100 }, true)}
          />
        </div>
        <div className="cte-bg-slider-row">
          <div className="cte-bg-slider-head">
            <span>{t("aa.customTheme.bg.listOpacity")}</span>
            <span className="cte-bg-val">{listOpacityPct}%</span>
          </div>
          <TouchSlider
            min={0}
            max={100}
            step={1}
            value={listOpacityPct}
            label={t("aa.customTheme.bg.listOpacity")}
            valueText={`${listOpacityPct}%`}
            onChange={(v) => patchBg({ shelfListOpacity: v / 100 }, true)}
          />
        </div>
      </>
    );
  };

  return (
    <div className="cte-bg-section">
      <div className="cte-bg-head">
        <span className="cte-field-label cte-bg-title">
          <span>{t("aa.customTheme.bg.title")}</span>
          <InfoTip text={t("aa.customTheme.bg.tip")} />
        </span>
        <Segmented
          label={t("aa.customTheme.bg.title")}
          value={kind}
          onChange={handleKindChange}
          options={[
            { value: "none", label: t("aa.customTheme.bg.kind.none") },
            { value: "preset", label: t("aa.customTheme.bg.kind.preset") },
            { value: "image", label: t("aa.customTheme.bg.kind.image") },
          ]}
        />
      </div>

      {kind === "preset" && bg && (
        <div className="cte-card cte-bg-card">
          <div className="cte-bg-presets" role="radiogroup" aria-label={t("aa.customTheme.bg.kind.preset")}>
            {THEME_TEXTURE_PRESETS.map((preset) => {
              const selected = (bg.presetId ?? "paper") === preset.id;
              const tex = buildPresetTextureImage(preset.id, colors);
              const previewStyle: CSSProperties = {
                backgroundColor: theme.background,
                backgroundImage: tex.cssImage,
                backgroundSize: tex.tileSize ?? "cover",
                backgroundRepeat: tex.tileSize ? "repeat" : "no-repeat",
              };
              return (
                <button
                  key={preset.id}
                  type="button"
                  role="radio"
                  aria-checked={selected}
                  className={`cte-bg-preset-btn${selected ? " active" : ""}`}
                  onClick={() => commitBg({
                    ...defaultBackgroundForPreset(preset.id, bg.scope),
                    opacity: preset.defaultOpacity,
                    scrimOpacity: preset.defaultScrimOpacity,
                    ...(bg.priority ? { priority: bg.priority } : {}),
                  })}
                >
                  <span className="cte-bg-preset-swatch" style={previewStyle} aria-hidden="true" />
                  <span>{t(preset.nameKey as PlainMessageKey)}</span>
                </button>
              );
            })}
          </div>
          <div className="cte-bg-slider-row">
            <div className="cte-bg-slider-head">
              <span>{t("aa.customTheme.bg.opacity")}</span>
              <span className="cte-bg-val">{Math.round(bg.opacity * 100)}%</span>
            </div>
            <TouchSlider
              min={5}
              max={100}
              step={5}
              value={Math.round(bg.opacity * 100)}
              label={t("aa.customTheme.bg.opacity")}
              valueText={`${Math.round(bg.opacity * 100)}%`}
              onChange={(v) => patchBg({ opacity: v / 100 }, true)}
            />
          </div>
          <div className="cte-bg-control-row">
            <span>{t("aa.customTheme.bg.scope")}</span>
            <Segmented
              label={t("aa.customTheme.bg.scope")}
              value={bg.scope}
              onChange={(scope) => patchBg({ scope })}
              options={THEME_BACKGROUND_SCOPES.map((s) => ({ value: s, label: t(SCOPE_LABEL_KEYS[s]) }))}
            />
          </div>
          {renderReaderPriorityControl()}
          {renderShelfSurfaceSliders()}
        </div>
      )}

      {kind === "image" && bg && (
        <div className="cte-card cte-bg-card">
          <div className="cte-bg-image-bar">
            <input
              ref={fileInputRef}
              type="file"
              className="cte-bg-file-input"
              accept="image/png,image/jpeg,image/webp,image/gif,image/avif,image/bmp"
              aria-label={t("aa.customTheme.bg.chooseImage")}
              onChange={(e) => void handlePickImage(e)}
            />
            {imageUrl ? (
              <span
                className="cte-bg-thumb"
                style={{ backgroundImage: `url("${imageUrl}")` }}
                aria-hidden="true"
              />
            ) : (
              <span className="cte-bg-thumb is-empty" aria-hidden="true" />
            )}
            <div className="cte-bg-image-actions">
              <ActionButton
                size="sm"
                disabled={importing}
                onClick={() => fileInputRef.current?.click()}
              >
                {importing
                  ? t("aa.customTheme.bg.importing")
                  : imageId
                    ? t("aa.customTheme.bg.replaceImage")
                    : t("aa.customTheme.bg.chooseImage")}
              </ActionButton>
              {imageId && (
                <ActionButton
                  variant="danger"
                  intent="delete"
                  size="sm"
                  disabled={importing}
                  onClick={() => commitBg({ ...bg, imageId: undefined })}
                >
                  {t("aa.customTheme.bg.clearImage")}
                </ActionButton>
              )}
            </div>
          </div>

          {imageMissing && (
            <p className="cte-bg-error" role="status">{t("aa.customTheme.bg.missingImage")}</p>
          )}
          {errorKey && (
            <p className="cte-bg-error" role="alert">{t(errorKey)}</p>
          )}

          <div className="cte-bg-control-row">
            <span>{t("aa.customTheme.bg.fit")}</span>
            <Segmented
              label={t("aa.customTheme.bg.fit")}
              value={bg.fit}
              onChange={(fit) => patchBg({ fit })}
              options={THEME_BACKGROUND_FITS.map((f) => ({ value: f, label: t(FIT_LABEL_KEYS[f]) }))}
            />
          </div>

          <div className="cte-bg-slider-row">
            <div className="cte-bg-slider-head">
              <span>{t("aa.customTheme.bg.opacity")}</span>
              <span className="cte-bg-val">{Math.round(bg.opacity * 100)}%</span>
            </div>
            <TouchSlider
              min={5}
              max={100}
              step={5}
              value={Math.round(bg.opacity * 100)}
              label={t("aa.customTheme.bg.opacity")}
              valueText={`${Math.round(bg.opacity * 100)}%`}
              onChange={(v) => patchBg({ opacity: v / 100 }, true)}
            />
          </div>

          <div className="cte-bg-slider-row">
            <div className="cte-bg-slider-head">
              <span>{t("aa.customTheme.bg.scrim")}</span>
              <span className="cte-bg-val">{Math.round(bg.scrimOpacity * 100)}%</span>
            </div>
            <TouchSlider
              min={0}
              max={85}
              step={5}
              value={Math.round(bg.scrimOpacity * 100)}
              label={t("aa.customTheme.bg.scrim")}
              valueText={`${Math.round(bg.scrimOpacity * 100)}%`}
              onChange={(v) => patchBg({ scrimOpacity: v / 100 }, true)}
            />
          </div>

          <div className="cte-bg-slider-row">
            <div className="cte-bg-slider-head">
              <span>{t("aa.customTheme.bg.blur")}</span>
              <span className="cte-bg-val">{bg.blurPx} px</span>
            </div>
            <TouchSlider
              min={0}
              max={24}
              step={1}
              value={bg.blurPx}
              label={t("aa.customTheme.bg.blur")}
              valueText={`${bg.blurPx} px`}
              onChange={(v) => patchBg({ blurPx: v }, true)}
            />
          </div>

          <div className="cte-bg-control-row">
            <span>{t("aa.customTheme.bg.scope")}</span>
            <Segmented
              label={t("aa.customTheme.bg.scope")}
              value={bg.scope}
              onChange={(scope) => patchBg({ scope })}
              options={THEME_BACKGROUND_SCOPES.map((s) => ({ value: s, label: t(SCOPE_LABEL_KEYS[s]) }))}
            />
          </div>
          {renderReaderPriorityControl()}
          {renderShelfSurfaceSliders()}
        </div>
      )}
    </div>
  );
}
