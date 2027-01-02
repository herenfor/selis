import { useCallback, useEffect, useLayoutEffect, useMemo, useRef, useState, type CSSProperties } from "react";
import type { Book } from "../../core/types";
import { useUiText } from "../../ui/localization/UiLanguageProvider";
import { InfoTip, MarkdownText } from "../../ui/controls";
import { CheckIcon, CloseIcon } from "../../ui/readerIcons";
import { useDismissLayer } from "../../ui/useDismissLayer";
import { read_chapter_context_around_selection } from "./bookContext";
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

export interface ExplainPopoverAnchorRect {
  readonly left: number;
  readonly top: number;
  readonly right: number;
  readonly bottom: number;
}

export interface SelectionExplainPopoverProps {
  readonly selectedText: string;
  readonly spineIndex: number;
  readonly book: Book;
  readonly bookHash: string;
  readonly config: ByokAiConfig;
  readonly position?: { readonly x: number; readonly y: number };
  readonly anchorRect?: ExplainPopoverAnchorRect;
  readonly onClose: () => void;
}

const POPOVER_MARGIN_PX = 12;
const POPOVER_GAP_PX = 8;
const POPOVER_ESTIMATED_WIDTH_PX = 360;
const POPOVER_ESTIMATED_HEIGHT_PX = 340;
const POPOVER_MAX_HEIGHT_PX = 520;
const POPOVER_MIN_HEIGHT_PX = 180;

export function computeExplainPopoverLayout(params: {
  readonly anchorRect?: ExplainPopoverAnchorRect;
  readonly position?: { readonly x: number; readonly y: number };
  readonly popoverWidth?: number;
  readonly popoverHeight?: number;
  readonly viewportWidth: number;
  readonly viewportHeight: number;
}): { readonly left: number; readonly top: number; readonly maxHeight: number } {
  const vw = Math.max(240, params.viewportWidth);
  const vh = Math.max(240, params.viewportHeight);
  const maxHeight = Math.min(POPOVER_MAX_HEIGHT_PX, Math.max(POPOVER_MIN_HEIGHT_PX, vh - POPOVER_MARGIN_PX * 2));
  const width = Math.min(
    params.popoverWidth && params.popoverWidth > 0 ? params.popoverWidth : POPOVER_ESTIMATED_WIDTH_PX,
    Math.max(200, vw - POPOVER_MARGIN_PX * 2),
  );
  const height = Math.min(
    params.popoverHeight && params.popoverHeight > 0 ? params.popoverHeight : POPOVER_ESTIMATED_HEIGHT_PX,
    maxHeight,
  );
  const rawX = params.anchorRect ? params.anchorRect.left : (params.position?.x ?? POPOVER_MARGIN_PX);
  const maxLeft = Math.max(POPOVER_MARGIN_PX, vw - width - POPOVER_MARGIN_PX);
  const left = Math.round(Math.min(maxLeft, Math.max(POPOVER_MARGIN_PX, rawX)));

  let rawTop: number;
  if (params.anchorRect) {
    const belowTop = params.anchorRect.bottom + POPOVER_GAP_PX;
    const spaceBelow = vh - POPOVER_MARGIN_PX - belowTop;
    const spaceAbove = params.anchorRect.top - POPOVER_GAP_PX - POPOVER_MARGIN_PX;
    if (height <= spaceBelow) {
      rawTop = belowTop;
    } else if (height <= spaceAbove || spaceAbove > spaceBelow) {
      rawTop = params.anchorRect.top - POPOVER_GAP_PX - height;
    } else {
      rawTop = belowTop;
    }
  } else {
    rawTop = params.position?.y ?? POPOVER_MARGIN_PX;
  }

  const maxTop = Math.max(POPOVER_MARGIN_PX, vh - height - POPOVER_MARGIN_PX);
  const top = Math.round(Math.min(maxTop, Math.max(POPOVER_MARGIN_PX, rawTop)));
  return { left, top, maxHeight: Math.round(maxHeight) };
}

export function clampExplainPopoverPosition(
  position: { readonly x: number; readonly y: number },
  viewportWidth: number,
  viewportHeight: number,
): { readonly left: number; readonly top: number } {
  const { left, top } = computeExplainPopoverLayout({ position, viewportWidth, viewportHeight });
  return { left, top };
}

/**
 * Compact selection explain popover. Opens in selection-ready idle state so the
 * user chooses a preset question or types a custom one before any AI request
 * is sent; switching modes mid-stream aborts the previous task immediately.
 */
export function SelectionExplainPopover({
  selectedText,
  spineIndex,
  book,
  bookHash,
  config,
  position,
  anchorRect,
  onClose,
}: SelectionExplainPopoverProps) {
  const { t, locale } = useUiText();
  const [mode, setMode] = useState<ExplainMode | null>(null);
  const [answer, setAnswer] = useState("");
  const [reasoning, setReasoning] = useState("");
  const [fromCache, setFromCache] = useState(false);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const [followUp, setFollowUp] = useState("");
  const [followUpBusy, setFollowUpBusy] = useState(false);
  const [measuredSize, setMeasuredSize] = useState<{ readonly width: number; readonly height: number } | null>(null);
  const [viewport, setViewport] = useState(() => ({
    width: typeof window !== "undefined" ? window.innerWidth : 1024,
    height: typeof window !== "undefined" ? window.innerHeight : 768,
  }));

  const popoverRef = useRef<HTMLElement | null>(null);
  const abortRef = useRef<AbortController | null>(null);
  const requestSeqRef = useRef(0);
  const mountedRef = useRef(true);
  const rafRef = useRef<number | null>(null);
  const pendingFlushRef = useRef<(() => void) | null>(null);

  const clearScheduledFlush = useCallback(() => {
    if (rafRef.current !== null && typeof cancelAnimationFrame === "function") {
      cancelAnimationFrame(rafRef.current);
    }
    rafRef.current = null;
    pendingFlushRef.current = null;
  }, []);

  const scheduleFlush = useCallback((flush: () => void) => {
    pendingFlushRef.current = flush;
    if (typeof requestAnimationFrame !== "function") {
      flush();
      pendingFlushRef.current = null;
      return;
    }
    if (rafRef.current !== null) return;
    rafRef.current = requestAnimationFrame(() => {
      rafRef.current = null;
      const fn = pendingFlushRef.current;
      pendingFlushRef.current = null;
      fn?.();
    });
  }, []);

  const abortActiveRequest = useCallback(() => {
    requestSeqRef.current += 1;
    clearScheduledFlush();
    const current = abortRef.current;
    abortRef.current = null;
    current?.abort();
  }, [clearScheduledFlush]);

  useEffect(() => {
    mountedRef.current = true;
    return () => {
      mountedRef.current = false;
      abortActiveRequest();
    };
  }, [abortActiveRequest]);

  // Reset state cleanly if the highlighted text or chapter changes while mounted.
  useEffect(() => {
    abortActiveRequest();
    setMode(null);
    setAnswer("");
    setReasoning("");
    setFromCache(false);
    setBusy(false);
    setFollowUpBusy(false);
    setError(null);
    setFollowUp("");
  }, [abortActiveRequest, bookHash, selectedText, spineIndex]);

  useLayoutEffect(() => {
    const el = popoverRef.current;
    if (!el) return;
    const syncSize = () => {
      const width = Math.round(el.offsetWidth);
      const height = Math.round(el.offsetHeight);
      if (width <= 0 || height <= 0) return;
      setMeasuredSize((prev) => (prev && prev.width === width && prev.height === height ? prev : { width, height }));
    };
    syncSize();
    const ro = typeof ResizeObserver === "function" ? new ResizeObserver(syncSize) : null;
    ro?.observe(el);
    const onResize = () => {
      setViewport({ width: window.innerWidth, height: window.innerHeight });
      syncSize();
    };
    window.addEventListener("resize", onResize);
    return () => {
      ro?.disconnect();
      window.removeEventListener("resize", onResize);
    };
  }, []);

  const cacheKey = useMemo(
    () => (mode ? selectionExplainCacheKey(selectedText, mode) : ""),
    [selectedText, mode],
  );

  const loadChapterContext = useCallback(async (): Promise<string> => {
    try {
      const slice = await read_chapter_context_around_selection(book, spineIndex, selectedText, 2400, {
        currentSpineIndex: spineIndex,
        allowSpoiler: false,
      });
      return slice.text;
    } catch {
      return "";
    }
  }, [book, selectedText, spineIndex]);

  const startModeExplain = useCallback((nextMode: ExplainMode) => {
    abortActiveRequest();
    const seq = requestSeqRef.current;
    setMode(nextMode);
    setError(null);
    setAnswer("");
    setReasoning("");
    setFromCache(false);
    setFollowUpBusy(false);

    const cached = getCachedSelectionExplain(bookHash, selectedText, nextMode);
    if (cached) {
      setAnswer(cached);
      setFromCache(true);
      setBusy(false);
      return;
    }

    const controller = new AbortController();
    abortRef.current = controller;
    setBusy(true);

    void (async () => {
      try {
        const context = await loadChapterContext();
        if (!mountedRef.current || requestSeqRef.current !== seq || controller.signal.aborted) return;
        const messages = buildSelectionExplainMessages({
          ctx: bookPromptContextFrom(book, spineIndex, locale),
          mode: nextMode,
          selectedText,
          chapterContext: context,
        });
        let full = "";
        let thought = "";
        const flushStream = () => {
          if (!mountedRef.current || requestSeqRef.current !== seq || controller.signal.aborted) return;
          if (full) setAnswer(full);
          if (thought) setReasoning(thought);
        };
        const result = await runByokChatStream({
          messages,
          config,
          signal: controller.signal,
          onDelta: (delta) => {
            if (requestSeqRef.current !== seq || controller.signal.aborted) return;
            full += delta;
            scheduleFlush(flushStream);
          },
          onReasoning: (delta) => {
            if (requestSeqRef.current !== seq || controller.signal.aborted) return;
            thought += delta;
            scheduleFlush(flushStream);
          },
        });
        clearScheduledFlush();
        if (!mountedRef.current || requestSeqRef.current !== seq) return;
        if (result.reasoning || thought) setReasoning(result.reasoning || thought);
        if (!result.cancelled && (result.text.trim() || full.trim())) {
          const finalText = result.text || full;
          setAnswer(finalText);
          cacheSelectionExplain(bookHash, selectedText, nextMode, finalText);
        } else if (full) {
          setAnswer(full);
        }
      } catch (caught) {
        clearScheduledFlush();
        if (mountedRef.current && requestSeqRef.current === seq && !controller.signal.aborted) {
          setError(byokAiErrorText(t, caught));
        }
      } finally {
        if (mountedRef.current && requestSeqRef.current === seq) {
          if (abortRef.current === controller) abortRef.current = null;
          setBusy(false);
        }
      }
    })();
  }, [
    abortActiveRequest,
    book,
    bookHash,
    clearScheduledFlush,
    config,
    loadChapterContext,
    locale,
    scheduleFlush,
    selectedText,
    spineIndex,
    t,
  ]);

  const cancel = useCallback(() => {
    abortActiveRequest();
    setBusy(false);
    setFollowUpBusy(false);
  }, [abortActiveRequest]);

  useDismissLayer(true, () => {
    cancel();
    onClose();
  });

  const submitFollowUp = useCallback(async () => {
    const question = followUp.trim();
    if (!question) return;
    abortActiveRequest();
    const seq = requestSeqRef.current;
    const controller = new AbortController();
    abortRef.current = controller;
    setFollowUp("");
    setError(null);
    setBusy(false);
    setFollowUpBusy(true);
    setFromCache(false);
    const baseAnswer = answer;
    let extra = "";
    let thought = "";
    const flushStream = () => {
      if (!mountedRef.current || requestSeqRef.current !== seq || controller.signal.aborted) return;
      if (extra) setAnswer(baseAnswer ? `${baseAnswer}\n\n${extra}` : extra);
      if (thought) setReasoning(thought);
    };
    try {
      const chapterContext = baseAnswer ? undefined : await loadChapterContext();
      if (!mountedRef.current || requestSeqRef.current !== seq || controller.signal.aborted) return;
      const messages = buildSelectionFollowUpMessages({
        ctx: bookPromptContextFrom(book, spineIndex, locale),
        mode,
        selectedText,
        previousAnswer: baseAnswer,
        followUp: question,
        chapterContext,
      });
      const result = await runByokChatStream({
        messages,
        config,
        signal: controller.signal,
        onDelta: (delta) => {
          if (requestSeqRef.current !== seq || controller.signal.aborted) return;
          extra += delta;
          scheduleFlush(flushStream);
        },
        onReasoning: (delta) => {
          if (requestSeqRef.current !== seq || controller.signal.aborted) return;
          thought += delta;
          scheduleFlush(flushStream);
        },
      });
      clearScheduledFlush();
      if (!mountedRef.current || requestSeqRef.current !== seq) return;
      if (result.reasoning || thought) setReasoning(result.reasoning || thought);
      const finalExtra = result.text || extra;
      if (finalExtra) {
        setAnswer(baseAnswer ? `${baseAnswer}\n\n${finalExtra}` : finalExtra);
      }
    } catch (caught) {
      clearScheduledFlush();
      if (mountedRef.current && requestSeqRef.current === seq && !controller.signal.aborted) {
        setAnswer(baseAnswer);
        setError(byokAiErrorText(t, caught));
      }
    } finally {
      if (mountedRef.current && requestSeqRef.current === seq) {
        if (abortRef.current === controller) abortRef.current = null;
        setFollowUpBusy(false);
      }
    }
  }, [
    abortActiveRequest,
    answer,
    book,
    clearScheduledFlush,
    config,
    followUp,
    loadChapterContext,
    locale,
    mode,
    scheduleFlush,
    selectedText,
    spineIndex,
    t,
  ]);

  const style = useMemo<CSSProperties | undefined>(() => {
    if (!anchorRect && !position) return undefined;
    const layout = computeExplainPopoverLayout({
      anchorRect,
      position,
      popoverWidth: measuredSize?.width,
      popoverHeight: measuredSize?.height,
      viewportWidth: viewport.width,
      viewportHeight: viewport.height,
    });
    return {
      "--explain-left": `${layout.left}px`,
      "--explain-top": `${layout.top}px`,
      "--explain-max-height": `${layout.maxHeight}px`,
    } as CSSProperties;
  }, [anchorRect, measuredSize, position, viewport.height, viewport.width]);

  const isStreaming = busy || followUpBusy;
  const idleNoAnswer = !isStreaming && !answer && !reasoning && !error;

  return (
    <section
      ref={popoverRef}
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
            onClick={() => startModeExplain(item)}
          >
            {item === mode && <CheckIcon size={12} />}
            <span>{t(MODE_LABEL_KEYS[item])}</span>
          </button>
        ))}
      </div>
      <div className="byok-explain-answer" aria-live="polite">
        {reasoning && (
          <details className="byok-ai-thinking">
            <summary>{isStreaming && !answer ? t("byokAi.thinking.streaming") : t("byokAi.thinking.label")}</summary>
            <p className="byok-ai-thinking-body">{reasoning}</p>
          </details>
        )}
        {isStreaming && !answer && !reasoning ? <p className="byok-ai-hint">{t("byokAi.selection.loading")}</p> : null}
        {idleNoAnswer ? <p className="byok-ai-hint">{t("byokAi.selection.choosePrompt")}</p> : null}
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
          disabled={isStreaming}
          onChange={(event) => setFollowUp(event.target.value)}
        />
        <button
          type={isStreaming ? "button" : "submit"}
          className="byok-ai-btn"
          disabled={!isStreaming && !followUp.trim()}
          onClick={isStreaming ? (event) => {
            event.preventDefault();
            cancel();
          } : undefined}
        >
          {isStreaming ? t("byokAi.selection.cancel") : t("byokAi.selection.send")}
        </button>
      </form>
    </section>
  );
}
