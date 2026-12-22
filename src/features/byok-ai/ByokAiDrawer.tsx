import { useCallback, useEffect, useRef, useState } from "react";
import type { Book } from "../../core/types";
import { MarkdownText } from "../../ui/controls";
import { useUiText } from "../../ui/localization/UiLanguageProvider";
import { menuCloseMs, useExitPresence } from "../../ui/menuMotion";
import { CheckIcon, CloseIcon, SparklesIcon } from "../../ui/readerIcons";
import { useDismissLayer } from "../../ui/useDismissLayer";
import { chapterTitleAt, isLinearChapter, linearChapterOrder, read_chapter_text } from "./bookContext";
import {
  runBookQaAgent,
  runByokChatStream,
  type BookQaCitation,
  type BookQaHistoryMessage,
  type BookQaToolTrace,
} from "./client";
import { byokAiErrorText, type ByokAiConfig } from "./config";
import {
  bookPromptContextFrom,
  buildChapterSummaryMessages,
  buildFullRecapMessages,
  buildQuickRecapMessages,
} from "./prompts";
import {
  MAX_RECAP_CHAPTER_INPUT_CHARS,
  appendBookRecapHistory,
  clearBookQaTurns,
  clearBookRecapHistory,
  estimateFullRecapWork,
  getBookQaTurns,
  getBookRecapHistory,
  getChapterRecap,
  saveBookQaTurns,
  saveChapterRecap,
  type StoredQaTurn,
  type StoredRecapEntry,
} from "./recapCache";
import "./byokAi.css";

export interface ByokAiDrawerProps {
  readonly open: boolean;
  readonly onClose: () => void;
  readonly book: Book;
  readonly bookHash: string;
  readonly spineIndex: number;
  readonly config: ByokAiConfig;
  readonly onJumpToCitation: (citation: BookQaCitation) => void;
}

type DrawerTab = "recap" | "qa";
type RecapBusy = null | "quick" | "full";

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

const QUICK_RECAP_CHAPTERS = 5;
const MAX_CHAPTER_PROMPT_CHARS = 2_500;
const MAX_FULL_PROMPT_CHARS = 60_000;

function formatWan(chars: number): string {
  const wan = chars / 10_000;
  return Math.max(0.1, wan).toFixed(1);
}

function quickRecapIndices(book: Book, currentSpineIndex: number): number[] {
  const last = book.spine.length - 1;
  if (last < 0) return [];
  const boundary = Math.max(0, Math.min(last, Math.floor(currentSpineIndex)));
  const indices: number[] = [];
  for (let index = boundary; index >= 0 && indices.length < QUICK_RECAP_CHAPTERS; index -= 1) {
    if (isLinearChapter(book, index)) indices.push(index);
  }
  indices.reverse();
  return indices;
}

function fullRecapIndices(book: Book, currentSpineIndex: number): number[] {
  const last = book.spine.length - 1;
  if (last < 0) return [];
  const boundary = Math.max(0, Math.min(last, Math.floor(currentSpineIndex)));
  const indices: number[] = [];
  for (let index = 0; index <= boundary; index += 1) {
    if (isLinearChapter(book, index)) indices.push(index);
  }
  return indices;
}

function chapterLabel(t: ReturnType<typeof useUiText>["t"], book: Book, spineIndex: number): string {
  const title = chapterTitleAt(book, spineIndex);
  if (title) return title;
  const order = linearChapterOrder(book, spineIndex) || (spineIndex + 1);
  return t("readerMisc.chapterN", { n: order });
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

/**
 * Desktop side drawer / mobile bottom sheet with two tabs:
 * Scheme A recap (quick last-5 and confirmable incremental full recap) and
 * grounded, spoiler-scoped book Q&A with local tool trace and citations.
 */
export function ByokAiDrawer({
  open,
  onClose,
  book,
  bookHash,
  spineIndex,
  config,
  onJumpToCitation,
}: ByokAiDrawerProps) {
  const { t, locale } = useUiText();
  const [tab, setTab] = useState<DrawerTab>("recap");
  const [recapHistory, setRecapHistory] = useState<StoredRecapEntry[]>(() => getBookRecapHistory(bookHash));
  const [activeRecapId, setActiveRecapId] = useState<string | null>(() => getBookRecapHistory(bookHash).at(-1)?.id ?? null);
  const [recapText, setRecapText] = useState(() => getBookRecapHistory(bookHash).at(-1)?.text ?? "");
  const [recapReasoning, setRecapReasoning] = useState("");
  const [recapError, setRecapError] = useState<string | null>(null);
  const [recapBusy, setRecapBusy] = useState<RecapBusy>(null);
  const [activeRecapKind, setActiveRecapKind] = useState<"quick" | "full">(
    () => getBookRecapHistory(bookHash).at(-1)?.kind ?? "quick",
  );
  const [recapProgress, setRecapProgress] = useState<{ current: number; total: number } | null>(null);
  const [confirmFull, setConfirmFull] = useState(false);
  const [, setCacheVersion] = useState(0);
  const recapAbortRef = useRef<AbortController | null>(null);
  const recapSeqRef = useRef(0);

  const [spoilerMode, setSpoilerMode] = useState(false);
  const [turns, setTurns] = useState<QaTurn[]>(() => loadQaTurns(bookHash));
  const [question, setQuestion] = useState("");
  const [qaBusy, setQaBusy] = useState(false);
  const qaAbortRef = useRef<AbortController | null>(null);
  const turnSequenceRef = useRef(0);

  useEffect(() => {
    recapAbortRef.current?.abort();
    recapAbortRef.current = null;
    qaAbortRef.current?.abort();
    qaAbortRef.current = null;
    const restored = loadQaTurns(bookHash);
    const restoredRecaps = getBookRecapHistory(bookHash);
    const latestRecap = restoredRecaps.at(-1) ?? null;
    turnSequenceRef.current = Math.max(turnSequenceRef.current, restored.length);
    setTab("recap");
    setRecapHistory(restoredRecaps);
    setActiveRecapId(latestRecap?.id ?? null);
    setRecapText(latestRecap?.text ?? "");
    setRecapReasoning("");
    setRecapError(null);
    setRecapBusy(null);
    setActiveRecapKind(latestRecap?.kind ?? "quick");
    setRecapProgress(null);
    setConfirmFull(false);
    setSpoilerMode(false);
    setTurns(restored);
    setQuestion("");
    setQaBusy(false);
    setCacheVersion((version) => version + 1);
  }, [bookHash]);

  useEffect(() => {
    if (open) return;
    recapAbortRef.current?.abort();
    recapAbortRef.current = null;
    qaAbortRef.current?.abort();
    qaAbortRef.current = null;
    setRecapBusy(null);
    setQaBusy(false);
    setConfirmFull(false);
  }, [open]);

  useEffect(() => () => {
    recapAbortRef.current?.abort();
    qaAbortRef.current?.abort();
  }, []);

  const stopRecap = useCallback(() => {
    recapAbortRef.current?.abort();
    recapAbortRef.current = null;
    setRecapBusy(null);
  }, []);

  const recordCompletedRecap = useCallback((kind: "quick" | "full", text: string): void => {
    const trimmed = text.trim();
    if (!trimmed) return;
    const entry: StoredRecapEntry = {
      id: `recap-${Date.now()}-${++recapSeqRef.current}`,
      kind,
      upToSpineIndex: spineIndex,
      chapterTitle: chapterLabel(t, book, spineIndex),
      text: trimmed,
      createdAtMs: Date.now(),
    };
    const next = appendBookRecapHistory(bookHash, entry);
    setRecapHistory(next);
    setActiveRecapId(entry.id);
    setCacheVersion((version) => version + 1);
  }, [book, bookHash, spineIndex, t]);

  const selectRecapHistoryEntry = useCallback((entry: StoredRecapEntry): void => {
    if (recapBusy) return;
    setActiveRecapId(entry.id);
    setActiveRecapKind(entry.kind);
    setRecapText(entry.text);
    setRecapReasoning("");
    setRecapError(null);
  }, [recapBusy]);

  const clearRecaps = useCallback((): void => {
    recapAbortRef.current?.abort();
    recapAbortRef.current = null;
    setRecapBusy(null);
    setRecapHistory([]);
    setActiveRecapId(null);
    setRecapText("");
    setRecapReasoning("");
    setRecapError(null);
    clearBookRecapHistory(bookHash);
  }, [bookHash]);

  const runQuickRecap = async (): Promise<void> => {
    if (recapBusy) return;
    const controller = new AbortController();
    recapAbortRef.current = controller;
    setActiveRecapKind("quick");
    setActiveRecapId(null);
    setRecapBusy("quick");
    setRecapText("");
    setRecapReasoning("");
    setRecapError(null);
    setConfirmFull(false);
    setRecapProgress(null);
    const scope = { currentSpineIndex: spineIndex, allowSpoiler: false };
    try {
      const indices = quickRecapIndices(book, spineIndex);
      const excerpts: string[] = [];
      for (const index of indices) {
        if (controller.signal.aborted) return;
        const text = await read_chapter_text(book, index, scope).catch(() => "");
        if (text.trim()) {
          const order = linearChapterOrder(book, index) || (index + 1);
          excerpts.push(`Chapter ${order} (${chapterLabel(t, book, index)})\n${text.slice(0, MAX_CHAPTER_PROMPT_CHARS)}`);
        }
      }
      if (controller.signal.aborted) return;
      if (excerpts.length === 0) {
        setRecapError(t("byokAi.recap.noChapters"));
        return;
      }
      const result = await runByokChatStream({
        messages: buildQuickRecapMessages({
          ctx: bookPromptContextFrom(book, spineIndex, locale),
          excerpts: excerpts.join("\n\n"),
        }),
        config,
        signal: controller.signal,
        onDelta: (delta) => setRecapText((previous) => previous + delta),
        onReasoning: (delta) => setRecapReasoning((previous) => previous + delta),
      });
      if (!result.cancelled) {
        if (result.reasoning) setRecapReasoning(result.reasoning);
        if (result.text) {
          setRecapText(result.text);
          recordCompletedRecap("quick", result.text);
        }
      }
    } catch (error) {
      if (!controller.signal.aborted) setRecapError(byokAiErrorText(t, error));
    } finally {
      if (recapAbortRef.current === controller) {
        recapAbortRef.current = null;
        setRecapBusy(null);
      }
    }
  };

  const runFullRecap = async (): Promise<void> => {
    setConfirmFull(false);
    if (recapBusy) return;
    const controller = new AbortController();
    recapAbortRef.current = controller;
    setActiveRecapKind("full");
    setActiveRecapId(null);
    setRecapBusy("full");
    setRecapText("");
    setRecapReasoning("");
    setRecapError(null);
    const scope = { currentSpineIndex: spineIndex, allowSpoiler: false };
    try {
      const indices = fullRecapIndices(book, spineIndex);
      const missing = indices.filter((index) => !getChapterRecap(bookHash, index)?.summary.trim());
      setRecapProgress({ current: 0, total: missing.length });
      let completed = 0;
      for (const index of missing) {
        if (controller.signal.aborted) return;
        const title = chapterTitleAt(book, index);
        const text = await read_chapter_text(book, index, scope).catch(() => "");
        if (controller.signal.aborted) return;
        let summary = "";
        if (text.trim()) {
          const result = await runByokChatStream({
            messages: buildChapterSummaryMessages({
              ctx: bookPromptContextFrom(book, spineIndex, locale),
              chapterIndex: index,
              chapterTitle: title,
              text: text.slice(0, MAX_RECAP_CHAPTER_INPUT_CHARS),
            }),
            config,
            signal: controller.signal,
            onDelta: (delta) => { summary += delta; },
          });
          if (result.cancelled) return;
          summary = result.text || summary;
        }
        if (summary.trim()) {
          saveChapterRecap(bookHash, index, {
            title,
            summary: summary.trim(),
            charCount: text.length,
            updatedAtMs: Date.now(),
          });
        }
        completed += 1;
        setRecapProgress({ current: completed, total: missing.length });
        setCacheVersion((version) => version + 1);
      }
      if (controller.signal.aborted) return;
      const cachedSummaries = indices
        .map((index) => {
          const entry = getChapterRecap(bookHash, index);
          const order = linearChapterOrder(book, index) || (index + 1);
          return entry
            ? `Chapter ${order}${entry.title ? ` (${entry.title})` : ""}\n${entry.summary}`
            : "";
        })
        .filter(Boolean)
        .join("\n\n")
        .slice(0, MAX_FULL_PROMPT_CHARS);
      if (cachedSummaries) {
        const result = await runByokChatStream({
          messages: buildFullRecapMessages({
            ctx: bookPromptContextFrom(book, spineIndex, locale),
            summaries: cachedSummaries,
          }),
          config,
          signal: controller.signal,
          onDelta: (delta) => setRecapText((previous) => previous + delta),
          onReasoning: (delta) => setRecapReasoning((previous) => previous + delta),
        });
        if (!result.cancelled) {
          if (result.reasoning) setRecapReasoning(result.reasoning);
          if (result.text) {
            setRecapText(result.text);
            recordCompletedRecap("full", result.text);
          }
        }
      }
    } catch (error) {
      if (!controller.signal.aborted) setRecapError(byokAiErrorText(t, error));
    } finally {
      if (recapAbortRef.current === controller) {
        recapAbortRef.current = null;
        setRecapBusy(null);
      }
    }
  };

  const startFullRecap = (): void => {
    if (recapBusy) return;
    const work = estimateFullRecapWork(book, bookHash, spineIndex);
    if (work.totalChapters === 0) {
      setRecapError(t("byokAi.recap.noChapters"));
      return;
    }
    if (work.missingChapters > 0 && !confirmFull) {
      setConfirmFull(true);
      return;
    }
    void runFullRecap();
  };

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

  const { present, closing } = useExitPresence(open, menuCloseMs);
  useDismissLayer(open, onClose, "panel");

  if (!present) return null;

  const estimate = estimateFullRecapWork(book, bookHash, spineIndex);

  const progressPercent = recapProgress && recapProgress.total > 0
    ? Math.round((recapProgress.current / recapProgress.total) * 100)
    : 0;
  const toolLabel = (tool: BookQaToolTrace["tool"]): string => {
    if (tool === "search_book") return t("byokAi.qa.tool.search");
    if (tool === "list_chapters") return t("byokAi.qa.tool.list");
    return t("byokAi.qa.tool.read");
  };

  return (
    <aside
      className={`byok-ai-drawer${closing ? " is-closing" : ""}`}
      role="dialog"
      aria-modal="false"
      aria-label={t("byokAi.drawer.title")}
    >
      <header className="byok-ai-head">
        <span className="byok-ai-head-brand" title={t("byokAi.drawer.title")}>
          <SparklesIcon size={15} />
        </span>
        <div className="byok-ai-tabs" role="tablist" aria-label={t("byokAi.drawer.tabs")}>
          <button
            type="button"
            role="tab"
            aria-selected={tab === "recap"}
            className={`byok-ai-tab${tab === "recap" ? " is-active" : ""}`}
            onClick={() => setTab("recap")}
          >
            {t("byokAi.drawer.tab.recap")}
          </button>
          <button
            type="button"
            role="tab"
            aria-selected={tab === "qa"}
            className={`byok-ai-tab${tab === "qa" ? " is-active" : ""}`}
            onClick={() => setTab("qa")}
          >
            {t("byokAi.drawer.tab.qa")}
          </button>
        </div>
        <button
          type="button"
          className="byok-ai-icon-btn"
          onClick={onClose}
          aria-label={t("byokAi.drawer.close")}
        >
          <CloseIcon size={14} />
        </button>
      </header>

        {tab === "recap" && (
          <section className="byok-ai-pane" role="tabpanel" aria-label={t("byokAi.drawer.tab.recap")}>
            <div className="byok-ai-recap-actions">
              <button
                type="button"
                className={`byok-ai-btn${activeRecapKind === "quick" ? " is-primary" : ""}`}
                disabled={recapBusy !== null}
                onClick={() => void runQuickRecap()}
              >
                {t("byokAi.recap.quick")}
              </button>
              <button
                type="button"
                className={`byok-ai-btn${activeRecapKind === "full" ? " is-primary" : ""}`}
                disabled={recapBusy !== null}
                onClick={startFullRecap}
              >
                {t("byokAi.recap.full", { count: Math.max(1, estimate.totalChapters) })}
              </button>
              <span className="byok-ai-recap-note">
                {estimate.missingChapters === 0
                  ? t("byokAi.recap.full.cached")
                  : t("byokAi.recap.full.missing", {
                    chapters: estimate.missingChapters,
                    chars: formatWan(estimate.estimatedChars),
                  })}
              </span>
            </div>

            {confirmFull && estimate.missingChapters > 0 && (
              <div className="byok-ai-confirm" role="alertdialog" aria-label={t("byokAi.recap.confirm")}>
                <p>{t("byokAi.recap.confirm")}</p>
                <p className="byok-ai-hint">
                  {t("byokAi.recap.confirm.detail", {
                    chapters: estimate.missingChapters,
                    chars: String(estimate.estimatedChars),
                  })}
                </p>
                <div className="byok-ai-actions">
                  <button type="button" className="byok-ai-btn is-primary" onClick={() => void runFullRecap()}>
                    {t("byokAi.recap.confirm.yes")}
                  </button>
                  <button type="button" className="byok-ai-btn" onClick={() => setConfirmFull(false)}>
                    {t("byokAi.recap.confirm.no")}
                  </button>
                </div>
              </div>
            )}

            {recapBusy && recapProgress && recapProgress.total > 0 && (
              <div className="byok-ai-progress-wrap">
                <div
                  className="byok-ai-progress"
                  role="progressbar"
                  aria-valuemin={0}
                  aria-valuemax={recapProgress.total}
                  aria-valuenow={recapProgress.current}
                >
                  <span style={{ transform: `scaleX(${Math.max(0, Math.min(1, progressPercent / 100))})` }} />
                </div>
                <p className="byok-ai-hint">
                  {t("byokAi.recap.progress", {
                    current: recapProgress.current,
                    total: recapProgress.total,
                  })}
                </p>
              </div>
            )}

            {recapBusy && (
              <div className="byok-ai-busy-row">
                <span className="byok-ai-hint">{t("byokAi.recap.streaming")}</span>
                <button type="button" className="byok-ai-btn" onClick={stopRecap}>
                  {t("byokAi.recap.cancel")}
                </button>
              </div>
            )}

            {recapError && <p className="byok-ai-error" role="alert">{recapError}</p>}

            {recapHistory.length > 0 && (
              <div className="byok-ai-recap-history">
                <div className="byok-ai-recap-history-head">
                  <span className="byok-ai-hint">{t("byokAi.recap.history", { count: recapHistory.length })}</span>
                  {!recapBusy && (
                    <button
                      type="button"
                      className="ui-text-btn is-muted byok-ai-clear-qa"
                      onClick={clearRecaps}
                    >
                      {t("byokAi.recap.history.clear")}
                    </button>
                  )}
                </div>
                <div className="byok-ai-recap-history-list" role="list">
                  {[...recapHistory].reverse().map((entry) => {
                    const kindLabel = entry.kind === "full"
                      ? t("byokAi.recap.kind.full")
                      : t("byokAi.recap.kind.quick");
                    const isSelected = entry.id === activeRecapId;
                    return (
                      <button
                        key={entry.id}
                        type="button"
                        role="listitem"
                        className={`ui-chip byok-ai-history-chip${isSelected ? " is-active" : ""}`}
                        aria-pressed={isSelected}
                        disabled={recapBusy !== null}
                        title={`${kindLabel} · ${entry.chapterTitle}`}
                        onClick={() => selectRecapHistoryEntry(entry)}
                      >
                        <span>{kindLabel}</span>
                        {entry.chapterTitle && <span className="byok-ai-history-sub">{clipLabel(entry.chapterTitle, 12)}</span>}
                      </button>
                    );
                  })}
                </div>
              </div>
            )}

            <div className="byok-ai-answer" aria-live="polite">
              {recapReasoning && (
                <details className="byok-ai-thinking">
                  <summary>{recapBusy && !recapText ? t("byokAi.thinking.streaming") : t("byokAi.thinking.label")}</summary>
                  <p className="byok-ai-thinking-body">{recapReasoning}</p>
                </details>
              )}
              {recapText
                ? <MarkdownText content={recapText} />
                : (!recapBusy && !recapError && !recapReasoning && <p className="byok-ai-empty">{t("byokAi.recap.empty")}</p>)}
            </div>
          </section>
        )}

        {tab === "qa" && (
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
              {qaBusy ? (
                <button type="button" className="byok-ai-btn" onClick={stopQa}>
                  {t("byokAi.qa.cancel")}
                </button>
              ) : (
                <button type="submit" className="byok-ai-btn is-primary" disabled={!question.trim()}>
                  {t("byokAi.qa.send")}
                </button>
              )}
            </form>
          </section>
        )}
    </aside>
  );
}
