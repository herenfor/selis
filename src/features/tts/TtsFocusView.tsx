import { useEffect, useRef } from "react";
import type { TtsPlaybackStatus, TtsSentence, TtsSleepTimerChoice } from "../../core/tts/types";
import { useUiText } from "../../ui/localization/UiLanguageProvider";
import {
  ChevronDownIcon,
  CloseIcon,
  HeadphonesIcon,
  PauseIcon,
  PlayIcon,
  SkipNextIcon,
  SkipPrevIcon,
  SlidersIcon,
} from "../../ui/readerIcons";
import { useDismissLayer } from "../../ui/useDismissLayer";

export interface TtsFocusViewProps {
  readonly open: boolean;
  readonly closing: boolean;
  readonly bookTitle: string;
  readonly author?: string;
  readonly chapterTitle: string;
  readonly status: TtsPlaybackStatus;
  readonly statusMessage: string;
  readonly sentences: readonly TtsSentence[];
  readonly currentIndex: number;
  readonly rateText: string;
  readonly sleepChoice: TtsSleepTimerChoice;
  readonly sleepRemainingLabel: string | null;
  readonly onMinimize: () => void;
  readonly onClose: () => void;
  readonly onOpenSettings: () => void;
  readonly onTogglePlayPause: () => void;
  readonly onStepSentence: (delta: -1 | 1) => void;
  readonly onStepChapter: (delta: -1 | 1) => void;
  readonly onSelectSentence: (index: number) => void;
  readonly onCycleRate: () => void;
}

/**
 * Full-screen audiobook focus view (Ximalaya-style): centered scrolling
 * transcript, tap-any-sentence jump, chapter/sentence transport, and large
 * blind-operable controls.
 */
export function TtsFocusView({
  open,
  closing,
  bookTitle,
  author,
  chapterTitle,
  status,
  statusMessage,
  sentences,
  currentIndex,
  rateText,
  sleepChoice,
  sleepRemainingLabel,
  onMinimize,
  onClose,
  onOpenSettings,
  onTogglePlayPause,
  onStepSentence,
  onStepChapter,
  onSelectSentence,
  onCycleRate,
}: TtsFocusViewProps) {
  const { t } = useUiText();
  const activeItemRef = useRef<HTMLButtonElement | null>(null);

  useDismissLayer(open && !closing, onMinimize);

  useEffect(() => {
    if (!open || closing) return;
    activeItemRef.current?.scrollIntoView({ behavior: "smooth", block: "center" });
  }, [open, closing, currentIndex]);

  const isPlaying = status === "playing";
  const isLoading = status === "loading";

  return (
    <div
      className={`tts-focus-view${closing ? " is-closing" : ""}`}
      role="dialog"
      aria-modal="true"
      aria-label={t("tts.action.expand")}
    >
      <header className="tts-focus-head">
        <button
          type="button"
          className="ui-quiet-btn tts-focus-back"
          onClick={onMinimize}
          aria-label={t("tts.action.backToBook")}
        >
          <ChevronDownIcon size={18} />
          <span>{t("tts.action.backToBook")}</span>
        </button>
        <div className="tts-focus-head-right">
          <button
            type="button"
            className="ui-quiet-btn tts-icon-btn"
            aria-label={t("tts.action.settings")}
            title={t("tts.action.settings")}
            onClick={onOpenSettings}
          >
            <SlidersIcon size={16} />
          </button>
          <button
            type="button"
            className="ui-quiet-btn tts-icon-btn"
            aria-label={t("tts.action.close")}
            title={t("tts.action.close")}
            onClick={onClose}
          >
            <CloseIcon size={16} />
          </button>
        </div>
      </header>

      <div className="tts-focus-meta">
        <div className="tts-focus-emblem" aria-hidden="true">
          <HeadphonesIcon size={24} />
        </div>
        <h1 className="tts-focus-book">{bookTitle}</h1>
        <p className="tts-focus-sub">
          {[chapterTitle, author].filter(Boolean).join(" · ")}
        </p>
      </div>

      <div className="tts-focus-transcript" role="list">
        {sentences.length > 0 ? (
          sentences.map((item) => {
            const active = item.index === currentIndex;
            return (
              <button
                key={item.index}
                ref={active ? activeItemRef : undefined}
                type="button"
                role="listitem"
                aria-current={active ? "true" : undefined}
                className={`tts-focus-line${active ? " is-active" : ""}`}
                onClick={() => onSelectSentence(item.index)}
              >
                {item.text}
              </button>
            );
          })
        ) : (
          <p className="tts-focus-empty">{statusMessage}</p>
        )}
      </div>

      <footer className="tts-focus-controls">
        <div className="tts-focus-progress">
          <span>
            {sentences.length > 0
              ? t("tts.progress.sentence", { current: currentIndex + 1, total: sentences.length })
              : statusMessage}
          </span>
          {sleepRemainingLabel && (
            <span className="tts-sleep-remaining">
              {t("tts.settings.sleep.remaining", { time: sleepRemainingLabel })}
            </span>
          )}
          {!sleepRemainingLabel && sleepChoice === -1 && (
            <span className="tts-sleep-remaining">{t("tts.settings.sleep.chapter")}</span>
          )}
        </div>

        <div className="tts-focus-transport">
          <button
            type="button"
            className="tts-pill-btn"
            onClick={() => onStepChapter(-1)}
          >
            {t("tts.action.prevChapter")}
          </button>
          <button
            type="button"
            className="ui-quiet-btn tts-focus-step"
            aria-label={t("tts.action.prev")}
            onClick={() => onStepSentence(-1)}
          >
            <SkipPrevIcon size={20} />
          </button>
          <button
            type="button"
            className={`tts-focus-play${isLoading ? " is-loading" : ""}`}
            aria-label={isPlaying ? t("tts.action.pause") : t("tts.action.play")}
            onClick={onTogglePlayPause}
          >
            {isPlaying ? <PauseIcon size={24} /> : <PlayIcon size={24} />}
          </button>
          <button
            type="button"
            className="ui-quiet-btn tts-focus-step"
            aria-label={t("tts.action.next")}
            onClick={() => onStepSentence(1)}
          >
            <SkipNextIcon size={20} />
          </button>
          <button
            type="button"
            className="tts-pill-btn"
            onClick={() => onStepChapter(1)}
          >
            {t("tts.action.nextChapter")}
          </button>
        </div>

        <div className="tts-focus-secondary">
          <button type="button" className="tts-pill-btn" onClick={onCycleRate}>
            {t("tts.action.rate", { rate: rateText })}
          </button>
          <button type="button" className="tts-pill-btn" onClick={onOpenSettings}>
            {t("tts.action.settings")}
          </button>
        </div>
      </footer>
    </div>
  );
}
