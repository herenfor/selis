import { useCallback, useEffect, useMemo, useRef, useState } from "react";
import type { Book } from "../../core/types";
import { useUiText } from "../../ui/localization/UiLanguageProvider";
import { InfoTip, MarkdownText } from "../../ui/controls";
import { CheckIcon, CloseIcon } from "../../ui/readerIcons";
import { useDismissLayer } from "../../ui/useDismissLayer";
import { read_chapter_slice } from "./bookContext";
import { runByokChatStream } from "./client";
import { byokAiErrorText, type ByokAiConfig } from "./config";
import {
  bookPromptContextFrom,
  buildSelectionExplainMessages,
  buildSelectionFollowUpMessages,
  type SelectionExplainMode,
} from "./prompts";
import { cacheSelectionExplain, getCachedSelectionExplain, selectionExplainCacheKey } from "./recapCache";
import "./byokAi.css";

export type ExplainMode = SelectionExplainMode;

export const EXPLAIN_MODES: readonly ExplainMode[] = ["plain", "allusion", "person", "translate"];

const MODE_LABEL_KEYS = {
  plain: "byokAi.selection.mode.plain",
  allusion: "byokAi.selection.mode.allusion",
  person: "byokAi.selection.mode.person",
  translate: "byokAi.selection.mode.translate",
} as const;

export interface SelectionExplainPopoverProps {
  readonly selectedText: string;
  readonly spineIndex: number;
  readonly book: Book;
  readonly bookHash: string;
  readonly config: ByokAiConfig;
  readonly position?: { readonly x: number; readonly y: number };
  readonly onClose: () => void;
}

const POPOVER_MARGIN_PX = 12;
const POPOVER_ESTIMATED_WIDTH_PX = 360;
const POPOVER_ESTIMATED_HEIGHT_PX = 340;

export function clampExplainPopoverPosition(
  position: { readonly x: number; readonly y: number },
  viewportWidth: number,
  viewportHeight: number,
): { readonly left: number; readonly top: number } {
  const maxLeft = Math.max(POPOVER_MARGIN_PX, viewportWidth - POPOVER_ESTIMATED_WIDTH_PX - POPOVER_MARGIN_PX);
  const maxTop = Math.max(POPOVER_MARGIN_PX, viewportHeight - POPOVER_ESTIMATED_HEIGHT_PX - POPOVER_MARGIN_PX);
  return {
    left: Math.round(Math.min(maxLeft, Math.max(POPOVER_MARGIN_PX, position.x))),
    top: Math.round(Math.min(maxTop, Math.max(POPOVER_MARGIN_PX, position.y))),
  };
}

/**
 * Compact selection explain popover. It only runs when mounted by the reader
 * selection menu, which itself only renders the trigger when BYOK AI is ready.
 */
export function SelectionExplainPopover({
  selectedText,
  spineIndex,
  book,
  bookHash,
  config,
  position,
  onClose,
}: SelectionExplainPopoverProps) {
  const { t, locale } = useUiText();
  const [mode, setMode] = useState<ExplainMode>("plain");
  const [answer, setAnswer] = useState("");
  const [reasoning, setReasoning] = useState("");
  const [fromCache, setFromCache] = useState(false);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const [followUp, setFollowUp] = useState("");
  const [followUpBusy, setFollowUpBusy] = useState(false);
  const abortRef = useRef<AbortController | null>(null);
  const mountedRef = useRef(true);

  useEffect(() => {
    mountedRef.current = true;
    return () => {
      mountedRef.current = false;
      abortRef.current?.abort();
      abortRef.current = null;
    };
  }, []);

  const cacheKey = useMemo(
    () => selectionExplainCacheKey(selectedText, mode),
    [selectedText, mode],
  );

  useEffect(() => {
    abortRef.current?.abort();
    abortRef.current = null;
    setError(null);
    setAnswer("");
    setReasoning("");
    setFromCache(false);
    const cached = getCachedSelectionExplain(bookHash, selectedText, mode);
    if (cached) {
      setAnswer(cached);
      setFromCache(true);
      setBusy(false);
      return;
    }
    const controller = new AbortController();
    abortRef.current = controller;
    setBusy(true);
    let active = true;
    void (async () => {
      try {
        let context = "";
        try {
          const slice = await read_chapter_slice(book, spineIndex, 0, 2400, {
            currentSpineIndex: spineIndex,
            allowSpoiler: false,
          });
          context = slice.text;
        } catch {
          context = "";
        }
        if (!active || controller.signal.aborted) return;
        const messages = buildSelectionExplainMessages({
          ctx: bookPromptContextFrom(book, spineIndex, locale),
          mode,
          selectedText,
          chapterContext: context,
        });
        let full = "";
        const result = await runByokChatStream({
          messages,
          config,
          signal: controller.signal,
          onDelta: (delta) => {
            full += delta;
            if (active) setAnswer((previous) => previous + delta);
          },
          onReasoning: (delta) => {
            if (active) setReasoning((previous) => previous + delta);
          },
        });
        if (!active) return;
        if (result.reasoning) setReasoning(result.reasoning);
        if (!result.cancelled && result.text.trim()) {
          setAnswer(result.text);
          cacheSelectionExplain(bookHash, selectedText, mode, result.text);
        }
      } catch (caught) {
        if (active && !controller.signal.aborted) {
          setError(byokAiErrorText(t, caught));
        }
      } finally {
        if (active) setBusy(false);
      }
    })();
    return () => {
      active = false;
      controller.abort();
    };
  }, [book, bookHash, config, locale, mode, selectedText, spineIndex, t]);

  const cancel = useCallback(() => {
    abortRef.current?.abort();
    abortRef.current = null;
    setBusy(false);
    setFollowUpBusy(false);
  }, []);

  useDismissLayer(true, () => {
    cancel();
    onClose();
  });

  const submitFollowUp = useCallback(async () => {
    const question = followUp.trim();
    if (!question || busy || followUpBusy) return;
    abortRef.current?.abort();
    const controller = new AbortController();
    abortRef.current = controller;
    setFollowUp("");
    setError(null);
    setFollowUpBusy(true);
    const baseAnswer = answer;
    let extra = "";
    try {
      const messages = buildSelectionFollowUpMessages({
        ctx: bookPromptContextFrom(book, spineIndex, locale),
        mode,
        selectedText,
        previousAnswer: baseAnswer,
        followUp: question,
      });
      await runByokChatStream({
        messages,
        config,
        signal: controller.signal,
        onDelta: (delta) => {
          extra += delta;
          if (mountedRef.current) setAnswer(baseAnswer ? `${baseAnswer}\n\n${extra}` : extra);
        },
      });
    } catch (caught) {
      if (!controller.signal.aborted && mountedRef.current) {
        setAnswer(baseAnswer);
        setError(byokAiErrorText(t, caught));
      }
    } finally {
      if (mountedRef.current) setFollowUpBusy(false);
    }
  }, [answer, book, busy, config, followUp, followUpBusy, locale, mode, selectedText, spineIndex, t]);

  const style = position
    ? clampExplainPopoverPosition(
        position,
        typeof window !== "undefined" ? window.innerWidth : 1024,
        typeof window !== "undefined" ? window.innerHeight : 768,
      )
    : undefined;
  return (
    <section
      className="byok-explain-popover"
      role="dialog"
      aria-label={t("byokAi.selection.title")}
      style={style}
      data-cache-key={cacheKey}
    >
      <header className="byok-ai-head">
        <strong className="byok-ai-head-title">
          <span>{t("byokAi.selection.title")}</span>
          <InfoTip text={t("byokAi.selection.antiSpoiler")} />
        </strong>
        <button
          type="button"
          className="byok-ai-icon-btn"
          onClick={() => { cancel(); onClose(); }}
          aria-label={t("byokAi.selection.close")}
        >
          <CloseIcon size={14} />
        </button>
      </header>
      <p className="byok-explain-quote">{selectedText.trim()}</p>
      <div className="byok-explain-modes" role="group" aria-label={t("byokAi.selection.modes")}>
        {EXPLAIN_MODES.map((item) => (
          <button
            key={item}
            type="button"
            className={`ui-chip byok-ai-chip${item === mode ? " is-active" : ""}`}
            aria-pressed={item === mode}
            onClick={() => setMode(item)}
          >
            {item === mode && <CheckIcon size={12} />}
            <span>{t(MODE_LABEL_KEYS[item])}</span>
          </button>
        ))}
      </div>
      <div className="byok-explain-answer" aria-live="polite">
        {reasoning && (
          <details className="byok-ai-thinking">
            <summary>{busy && !answer ? t("byokAi.thinking.streaming") : t("byokAi.thinking.label")}</summary>
            <p className="byok-ai-thinking-body">{reasoning}</p>
          </details>
        )}
        {busy && !answer && !reasoning ? <p className="byok-ai-hint">{t("byokAi.selection.loading")}</p> : null}
        {answer ? <MarkdownText content={answer} /> : null}
        {fromCache && <div className="byok-ai-cache-note">{t("byokAi.selection.cached")}</div>}
      </div>
      {error && <p className="byok-ai-error" role="alert">{error}</p>}
      <form
        className="byok-explain-followup"
        onSubmit={(event) => {
          event.preventDefault();
          void submitFollowUp();
        }}
      >
        <input
          type="text"
          value={followUp}
          placeholder={t("byokAi.selection.followUp")}
          aria-label={t("byokAi.selection.followUp")}
          disabled={busy || followUpBusy}
          onChange={(event) => setFollowUp(event.target.value)}
        />
        {busy || followUpBusy ? (
          <button type="button" className="byok-ai-btn" onClick={cancel}>
            {t("byokAi.selection.cancel")}
          </button>
        ) : (
          <button type="submit" className="byok-ai-btn" disabled={!followUp.trim()}>
            {t("byokAi.selection.send")}
          </button>
        )}
      </form>
    </section>
  );
}
