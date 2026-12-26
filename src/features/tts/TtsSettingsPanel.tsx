import { useEffect, useMemo, useRef, useState } from "react";
import {
  TTS_MAX_RATE,
  TTS_MIN_RATE,
  TTS_ONLINE_FORMATS,
} from "../../core/tts/preferences";
import type {
  SaveTtsOnlineConfigInput,
  TtsBackendKind,
  TtsNativeStatus,
  TtsOnlineAudioFormat,
  TtsOnlineConfig,
  TtsPreferences,
  TtsRubyMode,
  TtsSleepTimerChoice,
} from "../../core/tts/types";
import { Segmented, Select, Switch } from "../../ui/controls";
import { useUiText } from "../../ui/localization/UiLanguageProvider";
import { CloseIcon, RotateCcwIcon } from "../../ui/readerIcons";
import { useSheetDrag } from "../../ui/sheetDrag";
import { useDismissLayer } from "../../ui/useDismissLayer";

export interface TtsSettingsPanelProps {
  readonly open: boolean;
  readonly closing: boolean;
  readonly mobile: boolean;
  readonly preferences: TtsPreferences;
  readonly nativeStatus: TtsNativeStatus | null;
  readonly probingNative: boolean;
  readonly onlineConfig: TtsOnlineConfig;
  readonly sleepChoice: TtsSleepTimerChoice;
  readonly sleepRemainingLabel: string | null;
  readonly onClose: () => void;
  readonly onBackendChange: (backend: TtsBackendKind) => void;
  readonly onNativeVoiceChange: (voiceId: string) => void;
  readonly onRateChange: (rate: number) => void;
  readonly onAutoAdvanceChange: (value: boolean) => void;
  readonly onFollowHighlightChange: (value: boolean) => void;
  readonly onSkipFootnotesChange: (value: boolean) => void;
  readonly onRubyModeChange: (mode: TtsRubyMode) => void;
  readonly onSleepChoiceChange: (choice: TtsSleepTimerChoice) => void;
  readonly onRefreshNative: () => Promise<TtsNativeStatus>;
  readonly onSaveOnline: (input: SaveTtsOnlineConfigInput) => Promise<TtsOnlineConfig>;
  readonly onClearOnlineKey: () => Promise<TtsOnlineConfig>;
  readonly onTestOnline: (sampleText: string) => Promise<number>;
}

const SLEEP_CHOICES: readonly TtsSleepTimerChoice[] = [0, 15, 30, 60, -1];

function mapOnlineError(code: string, t: ReturnType<typeof useUiText>["t"]): string {
  if (code.startsWith("http-")) return t("tts.error.http", { code: code.slice(5) });
  switch (code) {
    case "not-configured":
      return t("tts.error.notConfigured");
    case "missing-api-key":
      return t("tts.error.missingApiKey");
    case "https-required":
      return t("tts.error.httpsRequired");
    case "invalid-config":
      return t("tts.error.invalidConfig");
    case "timeout":
      return t("tts.error.timeout");
    case "network":
      return t("tts.error.network");
    case "secret-unavailable":
      return t("tts.error.secretUnavailable");
    default:
      return t("tts.error.generic");
  }
}

export function TtsSettingsPanel({
  open,
  closing,
  mobile,
  preferences,
  nativeStatus,
  probingNative,
  onlineConfig,
  sleepChoice,
  sleepRemainingLabel,
  onClose,
  onBackendChange,
  onNativeVoiceChange,
  onRateChange,
  onAutoAdvanceChange,
  onFollowHighlightChange,
  onSkipFootnotesChange,
  onRubyModeChange,
  onSleepChoiceChange,
  onRefreshNative,
  onSaveOnline,
  onClearOnlineKey,
  onTestOnline,
}: TtsSettingsPanelProps) {
  const { t } = useUiText();
  const sheetRef = useRef<HTMLDivElement>(null);
  const contentRef = useRef<HTMLDivElement>(null);
  const backdropRef = useRef<HTMLDivElement>(null);

  const [baseUrl, setBaseUrl] = useState(onlineConfig.baseUrl);
  const [apiKey, setApiKey] = useState("");
  const [model, setModel] = useState(onlineConfig.model);
  const [voice, setVoice] = useState(onlineConfig.voice);
  const [format, setFormat] = useState<TtsOnlineAudioFormat>(onlineConfig.responseFormat);
  const [saving, setSaving] = useState(false);
  const [testing, setTesting] = useState(false);
  const [feedback, setFeedback] = useState<{ kind: "ok" | "error"; text: string } | null>(null);

  useEffect(() => {
    setBaseUrl(onlineConfig.baseUrl);
    setModel(onlineConfig.model);
    setVoice(onlineConfig.voice);
    setFormat(onlineConfig.responseFormat);
  }, [onlineConfig]);

  useDismissLayer(open && !closing, onClose);
  const sheet = useSheetDrag({
    sheetRef,
    contentRef,
    backdropRef,
    disabled: !mobile || closing,
    onDismiss: onClose,
  });

  const voiceOptions = useMemo(() => {
    const base = [{ value: "", label: t("tts.settings.voice.default") }];
    const items = (nativeStatus?.voices ?? []).map((item) => ({
      value: item.id,
      label: item.lang ? `${item.name} (${item.lang})` : item.name,
    }));
    return [...base, ...items];
  }, [nativeStatus, t]);

  const formatOptions = useMemo(
    () => TTS_ONLINE_FORMATS.map((f) => ({ value: f, label: f.toUpperCase() })),
    [],
  );

  const handleSave = async () => {
    if (saving) return;
    setSaving(true);
    setFeedback(null);
    try {
      await onSaveOnline({
        baseUrl,
        model,
        voice,
        responseFormat: format,
        apiKey: apiKey.trim() ? apiKey : undefined,
      });
      setApiKey("");
      setFeedback({ kind: "ok", text: t("tts.online.saved") });
    } catch (err) {
      const code = err instanceof Error ? err.message : String(err);
      setFeedback({ kind: "error", text: mapOnlineError(code, t) });
    } finally {
      setSaving(false);
    }
  };

  const handleClearKey = async () => {
    if (saving) return;
    setSaving(true);
    setFeedback(null);
    try {
      await onClearOnlineKey();
      setApiKey("");
      setFeedback({ kind: "ok", text: t("tts.online.keyCleared") });
    } catch (err) {
      const code = err instanceof Error ? err.message : String(err);
      setFeedback({ kind: "error", text: mapOnlineError(code, t) });
    } finally {
      setSaving(false);
    }
  };

  const handleTest = async () => {
    if (testing || saving) return;
    setTesting(true);
    setFeedback(null);
    try {
      await onSaveOnline({
        baseUrl,
        model,
        voice,
        responseFormat: format,
        apiKey: apiKey.trim() ? apiKey : undefined,
      });
      setApiKey("");
      await onTestOnline(t("tts.online.sample"));
      setFeedback({ kind: "ok", text: t("tts.online.testOk") });
    } catch (err) {
      const code = err instanceof Error ? err.message : String(err);
      setFeedback({ kind: "error", text: mapOnlineError(code, t) });
    } finally {
      setTesting(false);
    }
  };

  return (
    <>
      <div
        ref={backdropRef}
        className={`tts-settings-backdrop${closing ? " is-closing" : ""}`}
        aria-hidden="true"
        onClick={onClose}
      />
      <div
        ref={sheetRef}
        className={`tts-settings-panel${mobile ? " is-sheet" : " is-popover"}${closing ? " is-closing" : ""}${sheet.dragging ? " is-dragging" : ""}`}
        role="dialog"
        aria-modal="true"
        aria-label={t("tts.settings.title")}
      >
        {mobile && <div className="tts-settings-grip" aria-hidden="true" {...sheet.grip}><span className="tts-settings-handle" /></div>}
        <header className="tts-settings-head" {...(mobile ? sheet.grip : {})}>
          <h2>{t("tts.settings.title")}</h2>
          <button
            type="button"
            className="ui-quiet-btn tts-icon-btn"
            aria-label={t("common.close")}
            onClick={onClose}
          >
            <CloseIcon size={16} />
          </button>
        </header>

        <div ref={contentRef} className="tts-settings-body">
          <div className="tts-settings-card">
            <div className="tts-row-between">
              <span className="tts-field-label">{t("tts.settings.backend")}</span>
              <Segmented
                label={t("tts.settings.backend")}
                value={preferences.backend}
                variant="compact"
                options={[
                  { value: "native", label: t("tts.settings.backend.native") },
                  { value: "online", label: t("tts.settings.backend.online") },
                ]}
                onChange={onBackendChange}
              />
            </div>

            {preferences.backend === "native" ? (
              <div className="tts-subblock">
                <div className={`tts-probe-banner${nativeStatus?.available === false ? " is-warn" : ""}`}>
                  <span>
                    {probingNative
                      ? t("tts.native.probing")
                      : nativeStatus?.available
                        ? t("tts.native.available", {
                            engine: nativeStatus.engineName || "OS",
                            count: nativeStatus.voices.length,
                          })
                        : t("tts.native.unavailable")}
                  </span>
                  <div className="tts-probe-actions">
                    <button
                      type="button"
                      className="ui-btn tts-mini-btn"
                      disabled={probingNative}
                      onClick={() => void onRefreshNative()}
                    >
                      <RotateCcwIcon size={13} />
                      <span>{t("tts.action.refreshVoices")}</span>
                    </button>
                    {nativeStatus?.available === false && (
                      <button
                        type="button"
                        className="ui-btn tts-mini-btn is-accent"
                        onClick={() => onBackendChange("online")}
                      >
                        {t("tts.action.switchOnline")}
                      </button>
                    )}
                  </div>
                </div>

                {nativeStatus?.available && (
                  <div className="tts-field-col">
                    <label className="tts-field-label" htmlFor="tts-native-voice">{t("tts.settings.voice")}</label>
                    <Select
                      id="tts-native-voice"
                      value={preferences.nativeVoiceId}
                      options={voiceOptions}
                      onChange={onNativeVoiceChange}
                      ariaLabel={t("tts.settings.voice")}
                    />
                  </div>
                )}
              </div>
            ) : (
              <div className="tts-subblock">
                <p className="tts-hint">{t("tts.online.hint")}</p>
                <div className="tts-field-col">
                  <label className="tts-field-label" htmlFor="tts-online-url">{t("tts.online.baseUrl")}</label>
                  <input
                    id="tts-online-url"
                    type="url"
                    className="tts-input"
                    value={baseUrl}
                    placeholder={t("tts.online.baseUrl.placeholder")}
                    onChange={(e) => setBaseUrl(e.target.value)}
                  />
                </div>
                <div className="tts-field-col">
                  <div className="tts-row-between">
                    <label className="tts-field-label" htmlFor="tts-online-key">{t("tts.online.apiKey")}</label>
                    {onlineConfig.hasApiKey && onlineConfig.keyHint && (
                      <span className="tts-key-saved">
                        {t("tts.online.apiKey.saved", { hint: onlineConfig.keyHint })}
                        <button type="button" className="ui-text-btn tts-clear-key" onClick={() => void handleClearKey()}>
                          {t("tts.action.clearKey")}
                        </button>
                      </span>
                    )}
                  </div>
                  <input
                    id="tts-online-key"
                    type="password"
                    className="tts-input"
                    value={apiKey}
                    autoComplete="off"
                    placeholder={t("tts.online.apiKey.placeholder")}
                    onChange={(e) => setApiKey(e.target.value)}
                  />
                </div>
                <div className="tts-grid-3">
                  <div className="tts-field-col">
                    <label className="tts-field-label" htmlFor="tts-online-model">{t("tts.online.model")}</label>
                    <input
                      id="tts-online-model"
                      type="text"
                      className="tts-input"
                      value={model}
                      onChange={(e) => setModel(e.target.value)}
                    />
                  </div>
                  <div className="tts-field-col">
                    <label className="tts-field-label" htmlFor="tts-online-voice">{t("tts.online.voice")}</label>
                    <input
                      id="tts-online-voice"
                      type="text"
                      className="tts-input"
                      value={voice}
                      onChange={(e) => setVoice(e.target.value)}
                    />
                  </div>
                  <div className="tts-field-col">
                    <label className="tts-field-label" htmlFor="tts-online-format">{t("tts.online.format")}</label>
                    <Select
                      id="tts-online-format"
                      value={format}
                      options={formatOptions}
                      onChange={(next) => setFormat(next)}
                      ariaLabel={t("tts.online.format")}
                    />
                  </div>
                </div>
                <div className="tts-online-actions">
                  <button
                    type="button"
                    className="ui-btn tts-mini-btn is-accent"
                    disabled={saving || testing}
                    onClick={() => void handleSave()}
                  >
                    {t("tts.action.save")}
                  </button>
                  <button
                    type="button"
                    className="ui-btn tts-mini-btn"
                    disabled={saving || testing || !baseUrl.trim()}
                    onClick={() => void handleTest()}
                  >
                    {testing ? t("tts.action.testing") : t("tts.action.test")}
                  </button>
                </div>
                {feedback && (
                  <p className={`tts-feedback${feedback.kind === "error" ? " is-error" : " is-ok"}`} role="status">
                    {feedback.text}
                  </p>
                )}
              </div>
            )}
          </div>

          <div className="tts-settings-card">
            <div className="tts-field-col">
              <div className="tts-row-between">
                <label className="tts-field-label" htmlFor="tts-rate-range">{t("tts.settings.rate")}</label>
                <span className="tts-rate-value">{preferences.rate.toFixed(2).replace(/\.?0+$/, "")}×</span>
              </div>
              <input
                id="tts-rate-range"
                type="range"
                className="tts-range"
                min={TTS_MIN_RATE}
                max={TTS_MAX_RATE}
                step={0.05}
                value={preferences.rate}
                onChange={(e) => onRateChange(Number(e.target.value))}
              />
            </div>

            <div className="tts-field-col">
              <div className="tts-row-between">
                <span className="tts-field-label">{t("tts.settings.sleep")}</span>
                {sleepRemainingLabel && (
                  <span className="tts-sleep-remaining">
                    {t("tts.settings.sleep.remaining", { time: sleepRemainingLabel })}
                  </span>
                )}
              </div>
              <div className="tts-chip-row" role="group" aria-label={t("tts.settings.sleep")}>
                {SLEEP_CHOICES.map((choice) => {
                  const active = sleepChoice === choice;
                  const label = choice === 0
                    ? t("tts.settings.sleep.off")
                    : choice === -1
                      ? t("tts.settings.sleep.chapter")
                      : t("tts.settings.sleep.minutes", { minutes: choice });
                  return (
                    <button
                      key={choice}
                      type="button"
                      className={`tts-chip${active ? " is-active" : ""}`}
                      aria-pressed={active}
                      onClick={() => onSleepChoiceChange(choice)}
                    >
                      {label}
                    </button>
                  );
                })}
              </div>
            </div>

            <label className="tts-switch-row">
              <span>{t("tts.settings.autoAdvance")}</span>
              <Switch inRow checked={preferences.autoAdvanceChapter} onChange={onAutoAdvanceChange} />
            </label>
            <label className="tts-switch-row">
              <span>{t("tts.settings.followHighlight")}</span>
              <Switch inRow checked={preferences.followHighlight} onChange={onFollowHighlightChange} />
            </label>
            <label className="tts-switch-row">
              <span>{t("tts.settings.skipFootnotes")}</span>
              <Switch inRow checked={preferences.skipFootnotes} onChange={onSkipFootnotesChange} />
            </label>

            <div className="tts-field-col">
              <div className="tts-row-between">
                <span className="tts-field-label">{t("tts.settings.rubyMode")}</span>
                <Segmented
                  label={t("tts.settings.rubyMode")}
                  value={preferences.rubyMode}
                  variant="compact"
                  options={[
                    { value: "auto", label: t("tts.settings.rubyMode.auto") },
                    { value: "base", label: t("tts.settings.rubyMode.base") },
                    { value: "ruby", label: t("tts.settings.rubyMode.ruby") },
                  ]}
                  onChange={onRubyModeChange}
                />
              </div>
              <p className="tts-hint">{t("tts.settings.rubyMode.hint")}</p>
            </div>
          </div>
        </div>
      </div>
    </>
  );
}
