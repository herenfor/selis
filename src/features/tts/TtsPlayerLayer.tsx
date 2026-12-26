import { useEffect, useState, type CSSProperties, type MutableRefObject } from "react";
import type { Book } from "../../core/types";
import { useUiText } from "../../ui/localization/UiLanguageProvider";
import { popoverCloseMs, useExitPresence } from "../../ui/menuMotion";
import {
  CloseIcon,
  PauseIcon,
  PlayIcon,
  SkipNextIcon,
  SkipPrevIcon,
  SlidersIcon,
} from "../../ui/readerIcons";
import type { ReaderHandle } from "../../ui/ReaderView";
import type { SidebarSide } from "../../ui/SidebarDrawer";
import { TtsSettingsPanel } from "./TtsSettingsPanel";
import { useTtsController } from "./useTtsController";
import "./tts.css";

export interface TtsPlayerLayerProps {
  readonly open: boolean;
  readonly onClose: () => void;
  readonly book: Book;
  readonly bookKey: string;
  readonly spineIndex: number;
  readonly readerDisplayReady: boolean;
  readonly readerRef: MutableRefObject<ReaderHandle | null>;
  readonly onAdvanceChapter: (nextSpineIndex: number) => void;
  readonly mobileChrome: boolean;
  readonly raised: boolean;
  readonly aboveSearchNav: boolean;
  readonly dockedSide: SidebarSide | null;
  readonly dockedWidth: number;
}

function mapControllerError(code: string, t: ReturnType<typeof useUiText>["t"]): string {
  if (code.startsWith("http-")) return t("tts.error.http", { code: code.slice(5) });
  switch (code) {
    case "no-engine":
    case "unsupported":
      return t("tts.error.noEngine");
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

/**
 * Standalone reader TTS layer: floating compact playback bar + on-demand
 * settings popover/sheet. Renders nothing while closed.
 */
export function TtsPlayerLayer({
  open,
  onClose,
  book,
  bookKey,
  spineIndex,
  readerDisplayReady,
  readerRef,
  onAdvanceChapter,
  mobileChrome,
  raised,
  aboveSearchNav,
  dockedSide,
  dockedWidth,
}: TtsPlayerLayerProps) {
  const { t } = useUiText();
  const [settingsOpen, setSettingsOpen] = useState(false);
  const settingsPresence = useExitPresence(open && settingsOpen, popoverCloseMs);

  const tts = useTtsController({
    open,
    book,
    bookKey,
    spineIndex,
    readerDisplayReady,
    readerRef,
    onAdvanceChapter,
  });

  useEffect(() => {
    if (!open) setSettingsOpen(false);
  }, [open]);

  if (!open) return null;

  const isPlaying = tts.status === "playing";
  const isLoading = tts.status === "loading";
  const rateText = tts.preferences.rate.toFixed(2).replace(/\.?0+$/, "");

  const statusLine = tts.errorCode
    ? mapControllerError(tts.errorCode, t)
    : isLoading
      ? t("tts.status.loading")
      : tts.infoKey === "emptyChapter"
        ? t("tts.status.emptyChapter")
        : tts.infoKey === "bookEnd"
          ? t("tts.status.bookEnd")
          : tts.infoKey === "sleepEnded"
            ? t("tts.status.sleepEnded")
            : tts.currentSentence
              ? tts.currentSentence.text
              : tts.status === "paused"
                ? t("tts.status.paused")
                : t("tts.status.ready");

  const barStyle: CSSProperties | undefined =
    !mobileChrome && dockedSide && dockedWidth > 0
      ? ({ ["--tts-dock-offset" as string]: `${dockedSide === "left" ? dockedWidth : -dockedWidth}px` } as CSSProperties)
      : undefined;

  const handleClose = () => {
    setSettingsOpen(false);
    tts.stopAll({ keepPosition: false, clearHighlight: true });
    onClose();
  };

  return (
    <>
      <div
        className={`tts-player-bar${mobileChrome ? " is-phone" : " is-desktop"}${raised ? " is-raised" : ""}${aboveSearchNav ? " is-above-search" : ""}${tts.errorCode ? " is-error" : ""}`}
        style={barStyle}
        role="region"
        aria-label={t("tts.title")}
      >
        <div className="tts-bar-controls">
          <button
            type="button"
            className="ui-quiet-btn tts-icon-btn"
            aria-label={t("tts.action.prev")}
            title={t("tts.action.prev")}
            onClick={() => tts.stepSentence(-1)}
          >
            <SkipPrevIcon size={15} />
          </button>
          <button
            type="button"
            className={`tts-play-btn${isLoading ? " is-loading" : ""}`}
            aria-label={
              isPlaying
                ? t("tts.action.pause")
                : tts.status === "paused"
                  ? t("tts.action.resume")
                  : t("tts.action.play")
            }
            title={
              isPlaying
                ? t("tts.action.pause")
                : tts.status === "paused"
                  ? t("tts.action.resume")
                  : t("tts.action.play")
            }
            onClick={tts.togglePlayPause}
          >
            {isPlaying ? <PauseIcon size={16} /> : <PlayIcon size={16} />}
          </button>
          <button
            type="button"
            className="ui-quiet-btn tts-icon-btn"
            aria-label={t("tts.action.next")}
            title={t("tts.action.next")}
            onClick={() => tts.stepSentence(1)}
          >
            <SkipNextIcon size={15} />
          </button>
        </div>

        <div className="tts-bar-copy">
          <span className={`tts-bar-text${tts.errorCode ? " is-error" : ""}`} title={statusLine}>
            {statusLine}
          </span>
          {tts.sentences.length > 0 && !tts.errorCode && (
            <span className="tts-bar-meta">
              {t("tts.progress.sentence", {
                current: tts.currentIndex + 1,
                total: tts.sentences.length,
              })}
              {tts.sleepRemainingLabel
                ? ` · ${tts.sleepRemainingLabel}`
                : tts.sleepChoice === -1
                  ? ` · ${t("tts.settings.sleep.chapter")}`
                  : ""}
            </span>
          )}
        </div>

        <div className="tts-bar-right">
          {tts.errorCode ? (
            <button
              type="button"
              className="tts-pill-btn is-accent"
              onClick={() => setSettingsOpen(true)}
            >
              {t("tts.action.openSettings")}
            </button>
          ) : (
            <button
              type="button"
              className="tts-pill-btn"
              title={t("tts.action.rate", { rate: rateText })}
              aria-label={t("tts.action.rate", { rate: rateText })}
              onClick={tts.cycleRate}
            >
              {rateText}×
            </button>
          )}
          <button
            type="button"
            className={`ui-quiet-btn tts-icon-btn${settingsOpen ? " is-active" : ""}`}
            aria-label={t("tts.action.settings")}
            title={t("tts.action.settings")}
            aria-expanded={settingsOpen}
            onClick={() => setSettingsOpen((prev) => !prev)}
          >
            <SlidersIcon size={15} />
          </button>
          <button
            type="button"
            className="ui-quiet-btn tts-icon-btn"
            aria-label={t("tts.action.close")}
            title={t("tts.action.close")}
            onClick={handleClose}
          >
            <CloseIcon size={15} />
          </button>
        </div>
      </div>

      {settingsPresence.present && (
        <TtsSettingsPanel
          open={settingsOpen}
          closing={settingsPresence.closing}
          mobile={mobileChrome}
          preferences={tts.preferences}
          nativeStatus={tts.nativeStatus}
          probingNative={tts.probingNative}
          onlineConfig={tts.onlineConfig}
          sleepChoice={tts.sleepChoice}
          sleepRemainingLabel={tts.sleepRemainingLabel}
          onClose={() => setSettingsOpen(false)}
          onBackendChange={tts.setBackend}
          onNativeVoiceChange={tts.setNativeVoiceId}
          onRateChange={tts.setRate}
          onAutoAdvanceChange={tts.setAutoAdvance}
          onFollowHighlightChange={tts.setFollowHighlight}
          onSleepChoiceChange={tts.selectSleepChoice}
          onRefreshNative={tts.refreshNativeStatus}
          onSaveOnline={tts.saveOnlineSettings}
          onClearOnlineKey={tts.clearOnlineKey}
          onTestOnline={tts.runOnlineTest}
        />
      )}
    </>
  );
}
