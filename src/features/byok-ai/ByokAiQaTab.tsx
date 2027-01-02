import { useCallback, useEffect, useRef, useState } from "react";
import type { Book } from "../../core/types";
import { MarkdownText } from "../../ui/controls";
import { useUiText } from "../../ui/localization/UiLanguageProvider";
import { CheckIcon } from "../../ui/readerIcons";
import { linearChapterOrder } from "./bookContext";
import {
  runBookQaAgent,
  type BookQaCitation,
  type BookQaHistoryMessage,
  type BookQaToolTrace,
} from "./client";
import { byokAiErrorText, type ByokAiConfig } from "./config";
import {
  clearBookQaTurns,
  getBookQaTurns,
  saveBookQaTurns,
  type StoredQaTurn,
} from "./recapCache";

interface QaTurn {
  readonly id: string;
  readonly question: string;
  readonly answer: string;
  readonly reasoning?: string;
  readonly citations: readonly BookQaCitation[];
  readonly trace: readonly BookQaToolTrace[];
  readonly streaming: boolean;
  readonly error?: string;
}

function clipLabel(text: string, max = 18): string {
  return text.length > max ? `${text.slice(0, max)}…` : text;
}

function loadQaTurns(bookHash: string): QaTurn[] {
  return getBookQaTurns(bookHash).map((stored) => ({
    id: stored.id,
    question: stored.question,
    answer: stored.answer,
    citations: stored.citations.map((c) => ({ ...c, text: "" })),
    trace: stored.trace,
    streaming: false,
  }));
}

function toStoredQaTurns(turns: readonly QaTurn[]): StoredQaTurn[] {
  const now = Date.now();
  return turns
    .filter((turn) => !turn.streaming && !turn.error && turn.answer.trim().length > 0)
    .map((turn) => ({
      id: turn.id,
      question: turn.question,
      answer: turn.answer,
      citations: turn.citations.map((c) => ({
        id: c.id,
        spineIndex: c.spineIndex,
        chapterTitle: c.chapterTitle,
        snippet: c.snippet,
        charOffset: c.charOffset,
        ...(typeof (c.textOffset ?? c.searchResult?.textOffset) === "number"
          ? { textOffset: c.textOffset ?? c.searchResult?.textOffset }
          : {}),
        ...(c.searchQuery ? { searchQuery: c.searchQuery } : {}),
      })),
      trace: turn.trace,
      updatedAtMs: now,
    }));
}

export interface ByokAiQaTabProps {
  readonly open: boolean;
  readonly book: Book;
  readonly bookHash: string;
  readonly spineIndex: number;
  readonly config: ByokAiConfig;
  readonly onJumpToCitation: (citation: BookQaCitation) => void;
}

/**
 * Grounded, spoiler-scoped in-book Q&A tab with persisted conversation turns,
 * local tool trace disclosure, and clickable jump citations.
 */
export function ByokAiQaTab({
  open,
  book,
  bookHash,
  spineIndex,
  config,
  onJumpToCitation,
}: ByokAiQaTabProps) {
  const { t, locale } = useUiText();
  const [spoilerMode, setSpoilerMode] = useState(false);
  const [turns, setTurns] = useState<QaTurn[]>(() => loadQaTurns(bookHash));
  const [question, setQuestion] = useState("");
  const [qaBusy, setQaBusy] = useState(false);
  const qaAbortRef = useRef<AbortController | null>(null);
  const turnSequenceRef = useRef(0);

  useEffect(() => {
    qaAbortRef.current?.abort();
    qaAbortRef.current = null;
    const restored = loadQaTurns(bookHash);
    turnSequenceRef.current = Math.max(turnSequenceRef.current, restored.length);
    setSpoilerMode(false);
    setTurns(restored);
    setQuestion("");
    setQaBusy(false);
  }, [bookHash]);

  useEffect(() => {
    if (open) return;
    qaAbortRef.current?.abort();
    qaAbortRef.current = null;
    setQaBusy(false);
  }, [open]);

  useEffect(() => () => {
    qaAbortRef.current?.abort();
  }, []);

  const stopQa = useCallback(() => {
    qaAbortRef.current?.abort();
    qaAbortRef.current = null;
    setQaBusy(false);
  }, []);

  const clearQaHistory = useCallback(() => {
    qaAbortRef.current?.abort();
    qaAbortRef.current = null;
    setQaBusy(false);
    setTurns([]);
    clearBookQaTurns(bookHash);
  }, [bookHash]);

  const askQuestion = async (): Promise<void> => {
    const trimmed = question.trim();
    if (!trimmed || qaBusy) return;
    const id = `turn-${Date.now()}-${++turnSequenceRef.current}`;
    const priorTurns = turns;
    const history: BookQaHistoryMessage[] = priorTurns.flatMap((turn) => turn.answer.trim()
      ? [
        { role: "user" as const, content: turn.question },
        { role: "assistant" as const, content: turn.answer },
      ]
      : []);
    const controller = new AbortController();
    qaAbortRef.current = controller;
    setQuestion("");
    setTurns((previous) => [...previous, {
      id,
      question: trimmed,
      answer: "",
      citations: [],
      trace: [],
      streaming: true,
    }]);
    setQaBusy(true);
    let streamedAnswer = "";
    const update = (patch: Partial<QaTurn> | ((turn: QaTurn) => QaTurn)): void => {
      setTurns((previous) => previous.map((turn) => {
        if (turn.id !== id) return turn;
        return typeof patch === "function" ? patch(turn) : { ...turn, ...patch };
      }));
    };
    try {
      const result = await runBookQaAgent({
        book,
        bookHash,
        currentSpineIndex: spineIndex,
        allowSpoiler: spoilerMode,
        question: trimmed,
        locale,
        history,
        config,
        signal: controller.signal,
        onDelta: (delta) => {
          streamedAnswer += delta;
          update((turn) => ({ ...turn, answer: turn.answer + delta }));
        },
        onReasoning: (delta) => {
          update((turn) => ({ ...turn, reasoning: (turn.reasoning ?? "") + delta }));
        },
        onTrace: (entry) => update((turn) => ({ ...turn, trace: [...turn.trace, entry] })),
        onCitations: (citations) => update({ citations: [...citations] }),
      });
      const finalAnswer = result.answer || streamedAnswer;
      const completedTurn: QaTurn = {
        id,
        question: trimmed,
        answer: finalAnswer,
        reasoning: result.reasoning || undefined,
        citations: result.citations,
        trace: result.trace,
        streaming: false,
      };
      update(completedTurn);
      if (!controller.signal.aborted && finalAnswer.trim()) {
        saveBookQaTurns(bookHash, toStoredQaTurns([...priorTurns, completedTurn]));
      }
    } catch (error) {
      if (!controller.signal.aborted) {
        update({ error: byokAiErrorText(t, error), streaming: false });
      } else {
        update({ streaming: false });
      }
    } finally {
      if (qaAbortRef.current === controller) {
        qaAbortRef.current = null;
        setQaBusy(false);
      }
    }
  };

  const toolLabel = (tool: BookQaToolTrace["tool"]): string => {
    if (tool === "search_book") return t("byokAi.qa.tool.search");
    if (tool === "list_chapters") return t("byokAi.qa.tool.list");
    return t("byokAi.qa.tool.read");
  };

  return (
    <section className="byok-ai-pane is-qa" role="tabpanel" aria-label={t("byokAi.drawer.tab.qa")}>
      <div className="byok-ai-qa-bar">
        <div className="byok-ai-mode" role="radiogroup" aria-label={t("byokAi.qa.mode")}>
          <button
            type="button"
            role="radio"
            aria-checked={!spoilerMode}
            className={`ui-chip byok-ai-chip${!spoilerMode ? " is-active" : ""}`}
            onClick={() => setSpoilerMode(false)}
          >
            {!spoilerMode && <CheckIcon size={12} />}
            <span>{t("byokAi.qa.mode.spoilerOff")}</span>
          </button>
          <button
            type="button"
            role="radio"
            aria-checked={spoilerMode}
            className={`ui-chip is-danger byok-ai-chip${spoilerMode ? " is-active" : ""}`}
            onClick={() => setSpoilerMode(true)}
          >
            {spoilerMode && <CheckIcon size={12} />}
            <span>{t("byokAi.qa.mode.spoilerOn")}</span>
          </button>
        </div>
        {turns.length > 0 && !qaBusy && (
          <button
            type="button"
            className="ui-text-btn is-muted byok-ai-clear-qa"
            onClick={clearQaHistory}
          >
            {t("byokAi.qa.clear")}
          </button>
        )}
      </div>
      {spoilerMode && (
        <p className="byok-ai-warning" role="status">{t("byokAi.qa.spoiler.warning")}</p>
      )}

      <div className="byok-ai-transcript">
        {turns.length === 0 && (
          <p className="byok-ai-empty">{t("byokAi.qa.empty")}</p>
        )}
        {turns.map((turn) => (
          <article key={turn.id} className="byok-ai-turn">
            <div className="byok-ai-turn-user">
              <span className="byok-ai-role">{t("byokAi.qa.you")}</span>
              <p>{turn.question}</p>
            </div>
            <div className="byok-ai-turn-assistant">
              <span className="byok-ai-role">{t("byokAi.qa.assistant")}</span>
              {turn.reasoning && (
                <details className="byok-ai-thinking">
                  <summary>{turn.streaming && !turn.answer ? t("byokAi.thinking.streaming") : t("byokAi.thinking.label")}</summary>
                  <p className="byok-ai-thinking-body">{turn.reasoning}</p>
                </details>
              )}
              {turn.answer
                ? <MarkdownText content={turn.answer} className="byok-ai-answer-text" />
                : turn.streaming
                  ? (!turn.reasoning && <p className="byok-ai-hint">{t("byokAi.recap.streaming")}</p>)
                  : (!turn.error && !turn.reasoning && <p className="byok-ai-hint">{t("byokAi.error.cancelled")}</p>)}
              {turn.citations.length > 0 && (
                <div className="byok-ai-citations" aria-label={t("byokAi.qa.citations")}>
                  {turn.citations.map((citation) => {
                    const order = linearChapterOrder(book, citation.spineIndex) || (citation.spineIndex + 1);
                    const label = citation.chapterTitle.trim()
                      ? t("byokAi.qa.citationTitle", { id: citation.id, title: clipLabel(citation.chapterTitle.trim(), 18) })
                      : t("byokAi.qa.citation", { id: citation.id, chapter: order });
                    return (
                      <button
                        key={citation.id}
                        type="button"
                        className="byok-ai-citation"
                        title={citation.snippet || citation.chapterTitle}
                        onClick={() => onJumpToCitation(citation)}
                      >
                        {label}
                      </button>
                    );
                  })}
                </div>
              )}
              {turn.trace.length > 0 && (
                <details className="byok-ai-trace">
                  <summary>{t("byokAi.qa.trace", { count: turn.trace.length })}</summary>
                  <ul>
                    {turn.trace.map((entry, index) => (
                      <li key={`${turn.id}-trace-${index}`}>
                        <span>{toolLabel(entry.tool)}</span>
                        <code>{entry.detail}</code>
                      </li>
                    ))}
                  </ul>
                </details>
              )}
              {turn.error && <p className="byok-ai-error" role="alert">{turn.error}</p>}
            </div>
          </article>
        ))}
      </div>

      <form
        className="byok-ai-qa-form"
        onSubmit={(event) => {
          event.preventDefault();
          void askQuestion();
        }}
      >
        <input
          type="text"
          value={question}
          placeholder={t("byokAi.qa.placeholder")}
          aria-label={t("byokAi.qa.placeholder")}
          disabled={qaBusy}
          onChange={(event) => setQuestion(event.target.value)}
        />
        <button
          type={qaBusy ? "button" : "submit"}
          className={qaBusy ? "byok-ai-btn" : "byok-ai-btn is-primary"}
          disabled={!qaBusy && !question.trim()}
          onClick={qaBusy ? (event) => {
            event.preventDefault();
            stopQa();
          } : undefined}
        >
          {qaBusy ? t("byokAi.qa.cancel") : t("byokAi.qa.send")}
        </button>
      </form>
    </section>
  );
}
