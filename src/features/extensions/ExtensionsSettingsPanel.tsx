import { useEffect, useRef, useState } from "react";
import { ConfirmDeleteButton } from "../../ui/controls/ActionButton";
import { useUiText } from "../../ui/localization/UiLanguageProvider";
import { SettingsSwitchRow } from "../../ui/settingsRows";
import { decodeUtf8 } from "./manifest";
import {
  hydrateExtensions,
  installExtensionZip,
  makeContributionKey,
  removeExtension,
  setActiveExtensionTheme,
  setExtensionEnabled,
  setExtensionSafeMode,
  useExtensionsState,
} from "./store";
import "./extensions.css";

function formatBytes(bytes: number): string {
  if (bytes < 1024) return `${bytes} B`;
  if (bytes < 1024 * 1024) return `${(bytes / 1024).toFixed(1)} KB`;
  return `${(bytes / (1024 * 1024)).toFixed(2)} MB`;
}

export function ExtensionsSettingsPanel({ warm = false }: { warm?: boolean } = {}) {
  const { t } = useUiText();
  const snap = useExtensionsState();
  const fileInputRef = useRef<HTMLInputElement>(null);
  const [busy, setBusy] = useState(false);
  const [dragging, setDragging] = useState(false);
  const [status, setStatus] = useState<{ kind: "ok" | "error"; text: string } | null>(null);

  useEffect(() => {
    void hydrateExtensions();
  }, []);

  const handleImportFile = async (file: File | null | undefined) => {
    if (!file || busy) return;
    setBusy(true);
    setStatus(null);
    try {
      const bytes = new Uint8Array(await file.arrayBuffer());
      const pack = await installExtensionZip(bytes);
      setStatus({
        kind: "ok",
        text: t("extensions.status.installed", { name: pack.manifest.name, version: pack.manifest.version }),
      });
    } catch (error) {
      setStatus({
        kind: "error",
        text: t("extensions.status.installFailed", {
          reason: error instanceof Error ? error.message : String(error),
        }),
      });
    } finally {
      setBusy(false);
      if (fileInputRef.current) fileInputRef.current.value = "";
    }
  };

  const handleCopyReaderCss = async (cssText: string, name: string) => {
    try {
      await navigator.clipboard.writeText(cssText);
      setStatus({ kind: "ok", text: t("extensions.status.copiedCss", { name }) });
    } catch {
      setStatus({ kind: "error", text: t("extensions.status.copyFailed") });
    }
  };

  return (
    <div className="ext-settings">
      <div className="shelf-settings-card ext-intro-card">
        <p className="ext-intro-text">{t("extensions.intro")}</p>
        <div
          className={`ext-dropzone${dragging ? " is-dragging" : ""}`}
          onDragOver={(e) => {
            e.preventDefault();
            setDragging(true);
          }}
          onDragLeave={() => setDragging(false)}
          onDrop={(e) => {
            e.preventDefault();
            setDragging(false);
            void handleImportFile(e.dataTransfer.files?.[0]);
          }}
        >
          {!warm && (
            <input
              ref={fileInputRef}
              type="file"
              accept=".zip,.selispack,application/zip"
              className="ext-file-input"
              onChange={(e) => void handleImportFile(e.target.files?.[0])}
            />
          )}
          <button
            type="button"
            className="ui-btn is-primary"
            disabled={busy}
            onClick={() => fileInputRef.current?.click()}
          >
            {busy ? t("extensions.importing") : t("extensions.importBtn")}
          </button>
          <span className="ext-dropzone-hint">{t("extensions.importHint")}</span>
        </div>

        <SettingsSwitchRow
          title={t("extensions.safeMode.title")}
          detail={t("extensions.safeMode.detail")}
          checked={snap.safeMode}
          onChange={(checked) => setExtensionSafeMode(checked)}
        />

        {snap.activeThemeKey && !snap.safeMode && (
          <div className="ext-active-theme-row">
            <span className="ext-active-theme-note">{t("extensions.theme.activeBanner")}</span>
            <button type="button" className="ui-btn" onClick={() => setActiveExtensionTheme(null)}>
              {t("extensions.theme.clear")}
            </button>
          </div>
        )}

        {status && (
          <p className={`ext-status is-${status.kind}`} role="status">
            {status.text}
          </p>
        )}
      </div>

      <div className="shelf-settings-card ext-list-card">
        <div className="ext-list-head">
          <strong>{t("extensions.installed.title")}</strong>
          <span className="ext-list-count">{snap.packs.length}</span>
        </div>

        {snap.packs.length === 0 ? (
          <p className="ext-empty">{t("extensions.installed.empty")}</p>
        ) : (
          <div className="ext-pack-list">
            {snap.packs.map((pack) => {
              const m = pack.manifest;
              const c = m.contributes;
              return (
                <article key={m.id} className={`ext-pack-item${pack.enabled ? "" : " is-disabled"}`}>
                  <div className="ext-pack-top">
                    <div className="ext-pack-meta">
                      <div className="ext-pack-title-row">
                        <strong className="ext-pack-name">{m.name}</strong>
                        <span className="ext-pack-version">v{m.version}</span>
                        {m.author && <span className="ext-pack-author">· {m.author}</span>}
                      </div>
                      {m.description && <p className="ext-pack-desc">{m.description}</p>}
                      <div className="ext-pack-pills">
                        {c.themes.length > 0 && (
                          <span className="ext-pill">{t("extensions.kind.theme")} ×{c.themes.length}</span>
                        )}
                        {c.cardTemplates.length > 0 && (
                          <span className="ext-pill">{t("extensions.kind.cardTemplate")} ×{c.cardTemplates.length}</span>
                        )}
                        {c.readerStyles.length > 0 && (
                          <span className="ext-pill">{t("extensions.kind.readerStyle")} ×{c.readerStyles.length}</span>
                        )}
                        {c.reviewPresets.length > 0 && (
                          <span className="ext-pill">{t("extensions.kind.reviewPreset")} ×{c.reviewPresets.length}</span>
                        )}
                        <span className="ext-pill is-size">{formatBytes(pack.totalBytes)}</span>
                      </div>
                    </div>

                    <div className="ext-pack-controls">
                      <label className="ext-switch">
                        <input
                          type="checkbox"
                          checked={pack.enabled}
                          aria-label={t("extensions.toggle", { name: m.name })}
                          onChange={(e) => void setExtensionEnabled(m.id, e.target.checked)}
                        />
                        <span className="ext-switch-track" aria-hidden="true" />
                      </label>
                      <ConfirmDeleteButton
                        size="sm"
                        iconOnly
                        label={t("extensions.remove")}
                        confirmLabel={t("extensions.removeConfirm")}
                        onConfirm={() => void removeExtension(m.id)}
                      />
                    </div>
                  </div>

                  {pack.enabled && (c.themes.length > 0 || c.readerStyles.length > 0) && (
                    <div className="ext-pack-actions">
                      {c.themes.map((theme) => {
                        const key = makeContributionKey(m.id, theme.id);
                        const isActive = snap.activeThemeKey === key && !snap.safeMode;
                        return (
                          <button
                            key={theme.id}
                            type="button"
                            className={`ext-theme-chip${isActive ? " is-active" : ""}`}
                            onClick={() => setActiveExtensionTheme(isActive ? null : key)}
                          >
                            <span
                              className="ext-theme-swatch"
                              style={{ background: theme.preview.bg, borderColor: theme.preview.accent }}
                              aria-hidden="true"
                            />
                            <span>
                              {theme.name}
                              {isActive ? ` · ${t("extensions.theme.inUse")}` : ""}
                            </span>
                          </button>
                        );
                      })}
                      {c.readerStyles.map((style) => {
                        const bytes = pack.files[style.entry];
                        if (!bytes) return null;
                        return (
                          <button
                            key={style.id}
                            type="button"
                            className="ext-theme-chip"
                            onClick={() => void handleCopyReaderCss(decodeUtf8(bytes), style.name)}
                          >
                            <span>{t("extensions.copyReaderStyle", { name: style.name })}</span>
                          </button>
                        );
                      })}
                    </div>
                  )}
                </article>
              );
            })}
          </div>
        )}
      </div>

      <div className="shelf-settings-card ext-spec-card">
        <strong>{t("extensions.spec.title")}</strong>
        <p className="ext-spec-note">{t("extensions.spec.detail")}</p>
      </div>
    </div>
  );
}
