import { useCallback, useEffect, useMemo, useRef, useState } from "react";
import type { Book } from "../../core/types";
import { useUiText } from "../../ui/localization/UiLanguageProvider";
import { read_chapter_slice } from "./bookContext";
import { runByokChatStream, type ByokChatMessage } from "./client";
import { byokAiErrorText, type ByokAiConfig } from "./config";
import { cacheSelectionExplain, getCachedSelectionExplain, selectionExplainCacheKey } from "./recapCache";
import "./byokAi.css";

export type ExplainMode = "plain" | "allusion" | "person" | "translate";

export const EXPLAIN_MODES: readonly ExplainMode[] = ["plain", "allusion", "person", "translate"];

const MODE_LABEL_KEYS = {
  plain: "byokAi.selection.mode.plain",
  allusion: "byokAi.selection.mode.allusion",
  person: "byokAi.selection.mode.person",
  translate: "byokAi.selection.mode.translate",
} as const;

const MODE_INSTRUCTIONS: Record<ExplainMode, string> = {
  plain: "Explain the passage in plain, modern language without spoiling later plot.",
  allusion: "Explain the allusions, historical or cultural background, and imagery in the passage.",
  person: "Identify who is being referred to, using only the passage and the allowed chapter context.",
  translate: "Translate the passage faithfully into the requested target language.",
};

export interface SelectionExplainPopoverProps {
  readonly selectedText: string;
  readonly spineIndex: number;
  readonly book: Book;
  readonly bookHash: string;
  readonly config: ByokAiConfig;
  readonly position?: { readonly x: number; readonly y: number };
  readonly onClose: () => void;
}

function targetLanguage(locale: string): string {
  if (locale === "en") return "English";
  if (locale === "zh-TW") return "Traditional Chinese";
  return "Simplified Chinese";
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
        const messages: ByokChatMessage[] = [
          {
            role: "system",
            content: [
              "You are the reader's concise explanation assistant.",
              MODE_INSTRUCTIONS[mode],
              `Target language: ${targetLanguage(locale)}.`,
              "Use only the selected passage and the allowed chapter context; never reveal later chapters.",
            ].join(" "),
          },
          {
            role: "user",
            content: [
              context ? `Allowed chapter context (up to the current chapter):\n${context}` : "",
              `Selected passage:\n${selectedText}`,
            ].filter(Boolean).join("\n\n"),
          },
        ];
        let full = "";
        const result = await runByokChatStream({
          messages,
          config,
          signal: controller.signal,
          onDelta: (delta) => {
            full += delta;
            if (active) setAnswer((previous) => previous + delta);
          },
        });
        if (!active) return;
        if (!result.cancelled && result.text.trim()) {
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
      const messages: ByokChatMessage[] = [
        {
          role: "system",
          content: [
            "You are the reader's concise explanation assistant.",
            MODE_INSTRUCTIONS[mode],
            `Target language: ${targetLanguage(locale)}.`,
            "Use only the selected passage, the allowed chapter context and the previous answer; never reveal later chapters.",
          ].join(" "),
        },
        { role: "user", content: selectedText },
        ...(baseAnswer ? [{ role: "assistant" as const, content: baseAnswer }] : []),
        { role: "user", content: question },
      ];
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
  }, [answer, busy, config, followUp, followUpBusy, locale, mode, selectedText, t]);

  const style = position ? { left: position.x, top: position.y } : undefined;
  return (
    <section
      className="byok-explain-popover"
      role="dialog"
      aria-label={t("byokAi.selection.title")}
      style={style}
      data-cache-key={cacheKey}
    >
      <header className="byok-ai-head">
        <strong>{t("byokAi.selection.title")}</strong>
        <button
          type="button"
          className="byok-ai-icon-btn"
          onClick={() => { cancel(); onClose(); }}
          aria-label={t("byokAi.selection.close")}
        >
          ×
        </button>
      </header>
      <p className="byok-explain-quote">{selectedText.trim()}</p>
      <div className="byok-explain-modes" role="group" aria-label={t("byokAi.selection.modes")}>
        {EXPLAIN_MODES.map((item) => (
          <button
            key={item}
            type="button"
            className={`byok-ai-chip${item === mode ? " is-active" : ""}`}
            aria-pressed={item === mode}
            onClick={() => setMode(item)}
          >
            {t(MODE_LABEL_KEYS[item])}
          </button>
        ))}
      </div>
      <p className="byok-ai-hint">{t("byokAi.selection.antiSpoiler")}</p>
      <div className="byok-explain-answer" aria-live="polite">
        {busy && !answer ? <p className="byok-ai-hint">{t("byokAi.selection.loading")}</p> : null}
        {answer ? <p>{answer}</p> : null}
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
