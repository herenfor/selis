import { useCallback, useEffect, useRef, useState } from "react";
import { InfoTip, Select, Switch, type SelectOption } from "../../ui/controls";
import { useUiText } from "../../ui/localization/UiLanguageProvider";
import {
  byokAiErrorText,
  clearByokAiApiKey,
  isLocalNetworkBaseUrl,
  isTauriEnv,
  listByokAiModels,
  saveByokAiConfig,
  testByokAiConnection,
  useByokAiConfig,
  type ByokAiProtocol,
  type ByokReasoningEffort,
} from "./config";
import { clearAllByokAiCache } from "./recapCache";
import "./byokAi.css";

/**
 * Calm "AI assistant (bring your own API)" settings card. Helper copy sits in
 * compact shared InfoTip annotations instead of taking vertical space.
 */
export function ByokAiSettingsPanel() {
  const { t } = useUiText();
  const config = useByokAiConfig();
  const [enabled, setEnabled] = useState(config.enabled);
  const [protocol, setProtocol] = useState<ByokAiProtocol>(config.protocol ?? "auto");
  const [baseUrl, setBaseUrl] = useState(config.baseUrl);
  const [model, setModel] = useState(config.model);
  const [reasoningEffort, setReasoningEffort] = useState<ByokReasoningEffort>(config.reasoningEffort ?? "");
  const [apiKey, setApiKey] = useState("");
  const [models, setModels] = useState<string[]>([]);
  const [busy, setBusy] = useState<"save" | "test" | "clear" | "models" | null>(null);
  const [status, setStatus] = useState<{ kind: "ok" | "error"; text: string } | null>(null);
  const dirtyRef = useRef(false);
  const autoFetchedKeyRef = useRef("");

  useEffect(() => {
    if (dirtyRef.current) return;
    setEnabled(config.enabled);
    setProtocol(config.protocol ?? "auto");
    setBaseUrl(config.baseUrl);
    setModel(config.model);
    setReasoningEffort(config.reasoningEffort ?? "");
  }, [config.enabled, config.protocol, config.baseUrl, config.model, config.reasoningEffort]);

  const showError = useCallback((error: unknown): void => {
    setStatus({ kind: "error", text: byokAiErrorText(t, error) });
  }, [t]);

  const commit = useCallback(async (overrides?: {
    enabled?: boolean;
    protocol?: ByokAiProtocol;
    model?: string;
    reasoningEffort?: ByokReasoningEffort;
    silent?: boolean;
  }): Promise<boolean> => {
    dirtyRef.current = true;
    if (!overrides?.silent) {
      setBusy("save");
      setStatus(null);
    }
    try {
      await saveByokAiConfig({
        enabled: overrides?.enabled ?? enabled,
        protocol: overrides?.protocol ?? protocol,
        baseUrl,
        model: overrides?.model ?? model,
        reasoningEffort: overrides?.reasoningEffort ?? reasoningEffort,
        ...(apiKey.trim() ? { apiKey: apiKey.trim() } : {}),
      });
      setApiKey("");
      dirtyRef.current = false;
      if (!overrides?.silent) {
        setStatus({ kind: "ok", text: t("byokAi.settings.saved") });
      }
      return true;
    } catch (error) {
      if (!overrides?.silent) showError(error);
      return false;
    } finally {
      if (!overrides?.silent) setBusy(null);
    }
  }, [apiKey, baseUrl, enabled, model, protocol, reasoningEffort, showError, t]);

  const fetchModels = useCallback(async (options?: {
    silent?: boolean;
    protocolOverride?: ByokAiProtocol;
  }): Promise<void> => {
    const trimmedUrl = baseUrl.trim();
    if (!trimmedUrl) return;
    const effectiveProtocol = options?.protocolOverride ?? protocol;
    const canAuth = config.hasApiKey || apiKey.trim().length > 0 || isLocalNetworkBaseUrl(trimmedUrl);
    if (!canAuth) return;
    const fetchKey = `${effectiveProtocol}|${trimmedUrl}|${config.hasApiKey || apiKey.trim().length > 0}`;
    if (options?.silent && autoFetchedKeyRef.current === fetchKey) return;

    if (dirtyRef.current || apiKey.trim() || options?.protocolOverride !== undefined) {
      const saved = await commit({
        protocol: effectiveProtocol,
        silent: options?.silent,
      });
      if (!saved) return;
    }
    autoFetchedKeyRef.current = fetchKey;
    if (!options?.silent) {
      setBusy("models");
      setStatus(null);
    }
    try {
      const list = await listByokAiModels();
      setModels(list);
      if (list.length > 0 && !model.trim()) {
        setModel(list[0]);
        await commit({ model: list[0], protocol: effectiveProtocol, silent: true });
      }
      if (!options?.silent) {
        setStatus({
          kind: "ok",
          text: list.length > 0
            ? t("byokAi.settings.models.loaded", { count: list.length })
            : t("byokAi.settings.models.empty"),
        });
      }
    } catch (error) {
      if (!options?.silent) showError(error);
    } finally {
      if (!options?.silent) setBusy(null);
    }
  }, [apiKey, baseUrl, commit, config.hasApiKey, model, protocol, showError, t]);

  useEffect(() => {
    const trimmedUrl = config.baseUrl.trim();
    if (!trimmedUrl) return;
    if (!config.hasApiKey && !isLocalNetworkBaseUrl(trimmedUrl)) return;
    const fetchKey = `${config.protocol ?? "auto"}|${trimmedUrl}|${config.hasApiKey}`;
    if (autoFetchedKeyRef.current === fetchKey) return;
    autoFetchedKeyRef.current = fetchKey;
    let active = true;
    void listByokAiModels()
      .then((list) => { if (active) setModels(list); })
      .catch(() => { if (active) setModels([]); });
    return () => { active = false; };
  }, [config.baseUrl, config.hasApiKey, config.protocol]);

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
  const canReachEndpoint = Boolean(
    baseUrl.trim() && (config.hasApiKey || apiKey.trim().length > 0 || isLocalNetworkBaseUrl(baseUrl)),
  );
  const enableAnnotation = [
    t("byokAi.settings.enable.detail"),
    t("byokAi.settings.note"),
    !isTauriEnv() ? t("byokAi.settings.webPreview") : "",
  ].filter(Boolean).join(" ");
  const protocolOptions: readonly SelectOption<ByokAiProtocol>[] = [
    { value: "auto", label: t("byokAi.settings.protocol.auto") },
    { value: "openai-chat", label: t("byokAi.settings.protocol.openaiChat") },
    { value: "openai-responses", label: t("byokAi.settings.protocol.openaiResponses") },
    { value: "anthropic", label: t("byokAi.settings.protocol.anthropic") },
    { value: "gemini", label: t("byokAi.settings.protocol.gemini") },
  ];
  const effortOptions: readonly SelectOption<ByokReasoningEffort>[] = [
    { value: "", label: t("byokAi.settings.effort.default") },
    { value: "none", label: t("byokAi.settings.effort.none") },
    { value: "low", label: t("byokAi.settings.effort.low") },
    { value: "medium", label: t("byokAi.settings.effort.medium") },
    { value: "high", label: t("byokAi.settings.effort.high") },
  ];
  const modelOptions: readonly SelectOption[] = models.map((item) => ({ value: item, label: item }));

  return (
    <div className="byok-ai-settings">
      <div className="shelf-settings-card is-list">
        <div className={`shelf-settings-row is-switch byok-ai-enable-row${disabled ? " is-disabled" : ""}`}>
          <span className="shelf-settings-row-text">
            <strong className="byok-ai-switch-title">
              <span>{t("byokAi.settings.enable")}</span>
              <InfoTip text={enableAnnotation} />
            </strong>
          </span>
          <Switch
            checked={enabled}
            disabled={disabled}
            label={t("byokAi.settings.enable")}
            onChange={(checked) => {
              setEnabled(checked);
              void commit({ enabled: checked });
            }}
          />
        </div>
      </div>
      <div className="shelf-settings-card byok-ai-form">
        <div className="byok-ai-field-row">
          <div className="byok-ai-field">
            <label htmlFor="byok-ai-protocol-select">{t("byokAi.settings.protocol")}</label>
            <Select
              id="byok-ai-protocol-select"
              ariaLabel={t("byokAi.settings.protocol")}
              value={protocol}
              options={protocolOptions}
              disabled={disabled}
              onChange={(next) => {
                setProtocol(next);
                void commit({ protocol: next }).then((ok) => {
                  if (ok && baseUrl.trim()) void fetchModels({ silent: true, protocolOverride: next });
                });
              }}
            />
          </div>
          <div className="byok-ai-field">
            <label htmlFor="byok-ai-effort-select">{t("byokAi.settings.effort")}</label>
            <Select
              id="byok-ai-effort-select"
              ariaLabel={t("byokAi.settings.effort")}
              value={reasoningEffort}
              options={effortOptions}
              disabled={disabled}
              align="end"
              onChange={(next) => {
                setReasoningEffort(next);
                void commit({ reasoningEffort: next });
              }}
            />
          </div>
        </div>
        <div className="byok-ai-field">
          <div className="byok-ai-label-title">
            <label htmlFor="byok-ai-base-url-input">{t("byokAi.settings.baseUrl")}</label>
            <InfoTip text={t("byokAi.settings.baseUrl.hint")} />
          </div>
          <input
            id="byok-ai-base-url-input"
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
            onBlur={() => {
              if (!dirtyRef.current) return;
              void commit().then((ok) => {
                if (ok) void fetchModels({ silent: true });
              });
            }}
          />
        </div>
        <div className="byok-ai-field">
          <label htmlFor="byok-ai-model-input">{t("byokAi.settings.model")}</label>
          <div className="byok-ai-model-row">
            <input
              id="byok-ai-model-input"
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
            <button
              type="button"
              className="byok-ai-btn byok-ai-fetch-btn"
              disabled={disabled || !canReachEndpoint}
              onClick={() => void fetchModels()}
            >
              {busy === "models" ? t("byokAi.settings.models.fetching") : t("byokAi.settings.models.fetch")}
            </button>
          </div>
          {models.length > 0 && (
            <Select
              className="byok-ai-model-select"
              ariaLabel={t("byokAi.settings.models.pick", { count: models.length })}
              placeholder={t("byokAi.settings.models.pick", { count: models.length })}
              value={models.includes(model) ? model : ""}
              options={modelOptions}
              disabled={disabled}
              onChange={(picked) => {
                if (!picked) return;
                setModel(picked);
                void commit({ model: picked });
              }}
            />
          )}
        </div>
        <label className="byok-ai-field">
          <span className="byok-ai-label-row">
            <span>{t("byokAi.settings.apiKey")}</span>
            {config.hasApiKey && (
              <span className="byok-ai-key-badge" data-testid="byok-ai-key-hint">
                {t("byokAi.settings.apiKey.saved", { hint: config.keyHint ?? "••••" })}
              </span>
            )}
          </span>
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
            onBlur={() => {
              if (!apiKey.trim()) return;
              void commit().then((ok) => {
                if (ok) void fetchModels({ silent: true });
              });
            }}
            onKeyDown={(event) => {
              if (event.key === "Enter") {
                event.preventDefault();
                void commit().then((ok) => {
                  if (ok) void fetchModels({ silent: true });
                });
              }
            }}
          />
        </label>
        <div className="byok-ai-actions">
          <button
            type="button"
            className="ui-btn"
            disabled={disabled || !canReachEndpoint || !model.trim()}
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
      </div>
    </div>
  );
}
