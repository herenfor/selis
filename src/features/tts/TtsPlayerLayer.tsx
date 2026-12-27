import { useCallback, useEffect, useState, type CSSProperties, type MutableRefObject } from "react";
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
import {
  useReadingProgressSelector,
  type ReadingProgressSnapshot,
  type ReadingProgressStore,
} from "../reader-runtime/readingProgressStore";
import { TtsFocusView } from "./TtsFocusView";
import { TtsSettingsPanel } from "./TtsSettingsPanel";
import { useTtsController } from "./useTtsController";
import "./tts.css";

export function useTtsPanelState(view: "shelf" | "reader") {
  const [open, setOpen] = useState(false);
  const toggle = useCallback(() => setOpen((prev) => !prev), []);
  const openPanel = useCallback(() => setOpen(true), []);
  const closePanel = useCallback(() => setOpen(false), []);
  useEffect(() => {
    if (view !== "reader") setOpen(false);
  }, [view]);
  return { open, toggle, openPanel, closePanel };
}

export interface TtsPlayerLayerProps {
  readonly open: boolean;
  readonly onClose: () => void;
  readonly book: Book;
  readonly bookKey: string;
  readonly chapterTitle?: string;
  readonly spineIndex: number;
  readonly readerDisplayReady: boolean;
  readonly readerRef: MutableRefObject<ReaderHandle | null>;
  readonly onAdvanceChapter: (nextSpineIndex: number) => void;
  readonly mobileChrome: boolean;
  readonly raised: boolean;
  readonly aboveSearchNav: boolean;
  readonly dockedSide: SidebarSide | null;
  readonly dockedWidth: number;
  readonly progressStore?: ReadingProgressStore;
}

const selectBookProgressPct = (s: ReadingProgressSnapshot): number | undefined => s.progressPct;

function TtsBookProgressText({ progressStore }: { readonly progressStore?: ReadingProgressStore }) {
  const { t } = useUiText();
  const pct = useReadingProgressSelector(progressStore, selectBookProgressPct, undefined);
  if (typeof pct !== "number" || !Number.isFinite(pct)) return null;
  return <> · {t("footer.book", { progress: `${Math.round(pct)}%` })}</>;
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
  chapterTitle = "",
  spineIndex,
  readerDisplayReady,
  readerRef,
  onAdvanceChapter,
  mobileChrome,
  raised,
  aboveSearchNav,
  dockedSide,
  dockedWidth,
  progressStore,
}: TtsPlayerLayerProps) {
  const { t } = useUiText();
  const [settingsOpen, setSettingsOpen] = useState(false);
  const [focusOpen, setFocusOpen] = useState(false);
  const barPresence = useExitPresence(open, popoverCloseMs);
  const settingsPresence = useExitPresence(open && settingsOpen, popoverCloseMs);
  const focusPresence = useExitPresence(open && focusOpen, popoverCloseMs);

  const tts = useTtsController({
    open,
    book,
    bookKey,
    chapterTitle,
    spineIndex,
    readerDisplayReady,
    readerRef,
    onAdvanceChapter,
  });

  useEffect(() => {
    if (!open) {
      setSettingsOpen(false);
      setFocusOpen(false);
    }
  }, [open]);

  if (!barPresence.present) return null;

  const isPlaying = tts.status === "playing";
  const isLoading = tts.status === "loading";
  const rateText = tts.preferences.rate.toFixed(2).replace(/\.?0+$/, "");

  const statusLine = tts.errorCode
    ? mapControllerError(tts.errorCode, t)
    : isLoading
      ? t("tts.status.loading")
      : tts.infoKey === "skippingEmpty"
        ? t("tts.status.skippingEmpty")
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
    setFocusOpen(false);
    tts.stopAll({ keepPosition: false, clearHighlight: true });
    onClose();
  };

  return (
    <>
      <div
        className={`tts-player-bar${mobileChrome ? " is-phone" : " is-desktop"}${raised ? " is-raised" : ""}${aboveSearchNav ? " is-above-search" : ""}${isPlaying ? " is-playing" : ""}${barPresence.closing ? " is-closing" : ""}${tts.errorCode ? " is-error" : ""}`}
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

        <button
          type="button"
          className="tts-bar-copy tts-bar-copy-btn"
          aria-label={t("tts.action.expand")}
          title={t("tts.action.expand")}
          onClick={() => setFocusOpen(true)}
        >
          <span className="tts-bar-headline">
            {!tts.errorCode && (
              <span className={`tts-eq-wave${isPlaying ? " is-playing" : ""}`} aria-hidden="true">
                <span />
                <span />
                <span />
              </span>
            )}
            <span className={`tts-bar-text${tts.errorCode ? " is-error" : ""}`}>
              {statusLine}
            </span>
          </span>
          {!tts.errorCode && (
            <span className="tts-bar-meta">
              {tts.sentences.length > 0
                ? t("tts.progress.sentence", {
                    current: tts.currentIndex + 1,
                    total: tts.sentences.length,
                  })
                : t("tts.title")}
              <TtsBookProgressText progressStore={progressStore} />
              {tts.sleepRemainingLabel
                ? ` · ${tts.sleepRemainingLabel}`
                : tts.sleepChoice === -1
                  ? ` · ${t("tts.settings.sleep.chapter")}`
                  : ""}
            </span>
          )}
        </button>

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

      {focusPresence.present && (
        <TtsFocusView
          open={focusOpen}
          closing={focusPresence.closing}
          bookTitle={book.metadata.title || ""}
          author={book.metadata.creator || undefined}
          chapterTitle={chapterTitle}
          status={tts.status}
          statusMessage={statusLine}
          sentences={tts.sentences}
          currentIndex={tts.currentIndex}
          rateText={rateText}
          sleepChoice={tts.sleepChoice}
          sleepRemainingLabel={tts.sleepRemainingLabel}
          onMinimize={() => setFocusOpen(false)}
          onClose={handleClose}
          onOpenSettings={() => setSettingsOpen(true)}
          onTogglePlayPause={tts.togglePlayPause}
          onStepSentence={tts.stepSentence}
          onStepChapter={tts.stepChapter}
          onSelectSentence={tts.jumpToSentence}
          onCycleRate={tts.cycleRate}
        />
      )}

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
          onSkipFootnotesChange={tts.setSkipFootnotes}
          onRubyModeChange={tts.setRubyMode}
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
