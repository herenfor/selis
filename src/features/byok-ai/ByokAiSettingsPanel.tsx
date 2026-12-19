import { useEffect, useRef, useState } from "react";
import { SettingsSwitchRow } from "../../ui/settingsRows";
import { useUiText } from "../../ui/localization/UiLanguageProvider";
import {
  byokAiErrorText,
  clearByokAiApiKey,
  isTauriEnv,
  saveByokAiConfig,
  testByokAiConnection,
  useByokAiConfig,
} from "./config";
import { clearAllByokAiCache } from "./recapCache";
import "./byokAi.css";

/**
 * Calm "AI assistant (bring your own API)" settings card. It is the only AI
 * surface visible before a complete configuration exists.
 */
export function ByokAiSettingsPanel() {
  const { t } = useUiText();
  const config = useByokAiConfig();
  const [enabled, setEnabled] = useState(config.enabled);
  const [baseUrl, setBaseUrl] = useState(config.baseUrl);
  const [model, setModel] = useState(config.model);
  const [apiKey, setApiKey] = useState("");
  const [busy, setBusy] = useState<"save" | "test" | "clear" | null>(null);
  const [status, setStatus] = useState<{ kind: "ok" | "error"; text: string } | null>(null);
  const dirtyRef = useRef(false);

  useEffect(() => {
    if (dirtyRef.current) return;
    setEnabled(config.enabled);
    setBaseUrl(config.baseUrl);
    setModel(config.model);
  }, [config.enabled, config.baseUrl, config.model]);

  const showError = (error: unknown): void => {
    setStatus({ kind: "error", text: byokAiErrorText(t, error) });
  };

  const commit = async (overrides?: { enabled?: boolean }): Promise<boolean> => {
    dirtyRef.current = true;
    setBusy("save");
    setStatus(null);
    try {
      await saveByokAiConfig({
        enabled: overrides?.enabled ?? enabled,
        baseUrl,
        model,
        ...(apiKey.trim() ? { apiKey: apiKey.trim() } : {}),
      });
      setApiKey("");
      dirtyRef.current = false;
      setStatus({ kind: "ok", text: t("byokAi.settings.saved") });
      return true;
    } catch (error) {
      showError(error);
      return false;
    } finally {
      setBusy(null);
    }
  };

  const testConnection = async (): Promise<void> => {
    if (dirtyRef.current || apiKey.trim()) {
      const saved = await commit();
      if (!saved) return;
    }
    setBusy("test");
    setStatus(null);
    try {
      await testByokAiConnection();
      setStatus({ kind: "ok", text: t("byokAi.settings.test.ok") });
    } catch (error) {
      showError(error);
    } finally {
      setBusy(null);
    }
  };

  const clearKey = async (): Promise<void> => {
    setBusy("clear");
    setStatus(null);
    try {
      await clearByokAiApiKey();
      setApiKey("");
      setStatus({ kind: "ok", text: t("byokAi.settings.saved") });
    } catch (error) {
      showError(error);
    } finally {
      setBusy(null);
    }
  };

  const clearCache = (): void => {
    clearAllByokAiCache();
    setStatus({ kind: "ok", text: t("byokAi.settings.cache.cleared") });
  };

  const disabled = busy !== null;
  return (
    <div className="byok-ai-settings">
      <div className="shelf-settings-card is-list">
        <SettingsSwitchRow
          title={t("byokAi.settings.enable")}
          detail={t("byokAi.settings.enable.detail")}
          checked={enabled}
          disabled={disabled}
          onChange={(checked) => {
            setEnabled(checked);
            void commit({ enabled: checked });
          }}
        />
      </div>
      <div className="shelf-settings-card byok-ai-form">
        <label className="byok-ai-field">
          <span>{t("byokAi.settings.baseUrl")}</span>
          <input
            type="url"
            value={baseUrl}
            placeholder={t("byokAi.settings.baseUrl.placeholder")}
            disabled={disabled}
            spellCheck={false}
            autoCapitalize="off"
            autoCorrect="off"
            onChange={(event) => {
              dirtyRef.current = true;
              setBaseUrl(event.target.value);
            }}
            onBlur={() => { if (dirtyRef.current) void commit(); }}
          />
        </label>
        <p className="byok-ai-hint">{t("byokAi.settings.baseUrl.hint")}</p>
        <label className="byok-ai-field">
          <span>{t("byokAi.settings.model")}</span>
          <input
            type="text"
            value={model}
            placeholder={t("byokAi.settings.model.placeholder")}
            disabled={disabled}
            spellCheck={false}
            autoCapitalize="off"
            autoCorrect="off"
            onChange={(event) => {
              dirtyRef.current = true;
              setModel(event.target.value);
            }}
            onBlur={() => { if (dirtyRef.current) void commit(); }}
          />
        </label>
        <label className="byok-ai-field">
          <span>{t("byokAi.settings.apiKey")}</span>
          <input
            type="password"
            value={apiKey}
            placeholder={t("byokAi.settings.apiKey.placeholder")}
            disabled={disabled}
            autoComplete="off"
            spellCheck={false}
            onChange={(event) => {
              dirtyRef.current = true;
              setApiKey(event.target.value);
            }}
            onBlur={() => { if (apiKey.trim()) void commit(); }}
            onKeyDown={(event) => {
              if (event.key === "Enter") {
                event.preventDefault();
                void commit();
              }
            }}
          />
        </label>
        {config.hasApiKey && (
          <p className="byok-ai-key-hint" data-testid="byok-ai-key-hint">
            {t("byokAi.settings.apiKey.saved", { hint: config.keyHint ?? "••••" })}
          </p>
        )}
        <div className="byok-ai-actions">
          <button
            type="button"
            className="ui-btn"
            disabled={disabled || !config.hasApiKey || !baseUrl.trim() || !model.trim()}
            onClick={() => void testConnection()}
          >
            {busy === "test" ? t("byokAi.settings.testing") : t("byokAi.settings.test")}
          </button>
          <button
            type="button"
            className="ui-btn is-danger"
            disabled={disabled || !config.hasApiKey}
            onClick={() => void clearKey()}
          >
            {t("byokAi.settings.apiKey.clear")}
          </button>
          <button type="button" className="ui-btn" disabled={disabled} onClick={clearCache}>
            {t("byokAi.settings.cache.clear")}
          </button>
        </div>
        {status && (
          <p className={`byok-ai-status is-${status.kind}`} role={status.kind === "error" ? "alert" : "status"}>
            {status.text}
          </p>
        )}
        {!isTauriEnv() && <p className="byok-ai-hint">{t("byokAi.settings.webPreview")}</p>}
        <p className="byok-ai-hint">{t("byokAi.settings.enable.detail")}</p>
        <p className="byok-ai-hint">{t("byokAi.settings.note")}</p>
      </div>
    </div>
  );
}
