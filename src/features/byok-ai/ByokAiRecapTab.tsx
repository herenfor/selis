import { useCallback, useEffect, useRef, useState } from "react";
import type { Book } from "../../core/types";
import { MarkdownText } from "../../ui/controls";
import { useUiText } from "../../ui/localization/UiLanguageProvider";
import { chapterTitleAt, isLinearChapter, linearChapterOrder, read_chapter_text, sliceCompleteLines, sliceCompleteLinesAround } from "./bookContext";
import { runByokChatStream } from "./client";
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
  clearBookRecapHistory,
  estimateFullRecapWork,
  getBookRecapHistory,
  getChapterRecap,
  saveChapterRecap,
  type StoredRecapEntry,
} from "./recapCache";

type RecapBusy = null | "quick" | "full";

const QUICK_RECAP_CHAPTERS = 5;
const MAX_CHAPTER_PROMPT_CHARS = 2_500;
const MAX_CURRENT_CHAPTER_RECAP_CHARS = 4_500;
const MAX_FULL_PROMPT_CHARS = 60_000;

function sampleRecapExcerpt(text: string, isCurrentChapter: boolean): string {
  if (!isCurrentChapter) return sliceCompleteLines(text, 0, MAX_CHAPTER_PROMPT_CHARS).text;
  if (text.length <= MAX_CURRENT_CHAPTER_RECAP_CHARS) return text;
  const part = Math.floor(MAX_CURRENT_CHAPTER_RECAP_CHARS / 3);
  const head = sliceCompleteLines(text, 0, part);
  const mid = sliceCompleteLinesAround(text, Math.floor(text.length / 2), part);
  const tail = sliceCompleteLines(text, 0, part, { align: "end" });
  const parts: string[] = [];
  let lastEnd = -1;
  for (const seg of [head, mid, tail]) {
    if (!seg.text.trim()) continue;
    if (seg.endOffset <= lastEnd) continue;
    if (parts.length > 0 && parts.at(-1) === seg.text) continue;
    parts.push(seg.text);
    lastEnd = seg.endOffset;
  }
  return parts.join("\n…\n");
}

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

export interface ByokAiRecapTabProps {
  readonly open: boolean;
  readonly book: Book;
  readonly bookHash: string;
  readonly spineIndex: number;
  readonly config: ByokAiConfig;
}

/**
 * Scheme A recap tab: quick last-5 recap, confirmable incremental full recap,
 * and per-book saved recap history.
 */
export function ByokAiRecapTab({
  open,
  book,
  bookHash,
  spineIndex,
  config,
}: ByokAiRecapTabProps) {
  const { t, locale } = useUiText();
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

  useEffect(() => {
    recapAbortRef.current?.abort();
    recapAbortRef.current = null;
    const restoredRecaps = getBookRecapHistory(bookHash);
    const latestRecap = restoredRecaps.at(-1) ?? null;
    setRecapHistory(restoredRecaps);
    setActiveRecapId(latestRecap?.id ?? null);
    setRecapText(latestRecap?.text ?? "");
    setRecapReasoning("");
    setRecapError(null);
    setRecapBusy(null);
    setActiveRecapKind(latestRecap?.kind ?? "quick");
    setRecapProgress(null);
    setConfirmFull(false);
    setCacheVersion((version) => version + 1);
  }, [bookHash]);

  useEffect(() => {
    if (open) return;
    recapAbortRef.current?.abort();
    recapAbortRef.current = null;
    setRecapBusy(null);
    setConfirmFull(false);
  }, [open]);

  useEffect(() => () => {
    recapAbortRef.current?.abort();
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
          const excerpt = sampleRecapExcerpt(text, index === spineIndex);
          excerpts.push(`Chapter ${order} (${chapterLabel(t, book, index)})\n${excerpt}`);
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
              text: sliceCompleteLines(text, 0, MAX_RECAP_CHAPTER_INPUT_CHARS).text,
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
      const cachedSummaries = sliceCompleteLines(
        indices
          .map((index) => {
            const entry = getChapterRecap(bookHash, index);
            const order = linearChapterOrder(book, index) || (index + 1);
            return entry
              ? `Chapter ${order}${entry.title ? ` (${entry.title})` : ""}\n${entry.summary}`
              : "";
          })
          .filter(Boolean)
          .join("\n\n"),
        0,
        MAX_FULL_PROMPT_CHARS,
      ).text;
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

  const estimate = estimateFullRecapWork(book, bookHash, spineIndex);
  const progressPercent = recapProgress && recapProgress.total > 0
    ? Math.round((recapProgress.current / recapProgress.total) * 100)
    : 0;

  return (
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
  );
}
