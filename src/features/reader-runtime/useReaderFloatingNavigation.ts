import { useCallback, useEffect, useRef, useState } from "react";
import type { ReaderNavigationHistory } from "../../ui/readerNavigationHistory";
import type { ReaderSearchController } from "../../ui/useReaderSearchController";

export type SearchActivity = Pick<ReaderSearchController["barProps"], "count" | "scanning">;

/** The post-jump prompt and the tools-reveal shortcut share history, not a lifetime. */
export function useReaderFloatingNavigation({ history, shown, setShown, autoHide, toolsRevealed, blocked, search, sidebarOpen = false, sidebarDocked = false }: {
  history: ReaderNavigationHistory;
  shown: boolean;
  setShown(shown: boolean): void;
  autoHide: boolean;
  toolsRevealed: boolean;
  /** Blocking surfaces such as dialogs, the image viewer or the docked search. */
  blocked: boolean;
  search: SearchActivity;
  /** The contents drawer (or another sidebar surface) is visible. */
  sidebarOpen?: boolean;
  /** The visible sidebar sits beside the reading area instead of covering it. */
  sidebarDocked?: boolean;
}) {
  const [dismissedHistory, setDismissedHistory] = useState<ReaderNavigationHistory | null>(null);
  const [interacting, setInteracting] = useState(false);
  const hasHistory = history.back.length > 0 || history.forward.length > 0;
  useEffect(() => { setShown(hasHistory && !history.suppressPrompt); }, [history, hasHistory, setShown]);
  useEffect(() => { if (!toolsRevealed) setDismissedHistory(null); }, [toolsRevealed]);

  const dismiss = useCallback(() => {
    setShown(false);
    if (toolsRevealed) setDismissedHistory(history);
  }, [setShown, toolsRevealed, history]);

  // Give a fresh five seconds after a jump or direct interaction. Revealing tools
  // holds the control on screen, but does not renew the underlying prompt.
  const usingPrompt = interacting && !toolsRevealed;
  const deadline = useRef(0);
  useEffect(() => { deadline.current = Date.now() + 5000; }, [history, shown, autoHide, usingPrompt]);
  useEffect(() => {
    if (!autoHide || !shown || toolsRevealed || usingPrompt) return;
    const remaining = deadline.current - Date.now();
    if (remaining <= 0) { setShown(false); return; }
    const timer = window.setTimeout(() => setShown(false), remaining);
    return () => window.clearTimeout(timer);
  }, [autoHide, shown, history, toolsRevealed, usingPrompt, setShown]);

  // A pinned/docked sidebar is part of the reading layout: it must not hide the
  // return prompt (which positions itself beside it). Only an overlay sidebar
  // covers the page and blocks the prompt.
  const surfaceBlocked = blocked || (sidebarOpen && !sidebarDocked);
  const searchNavVisible = !surfaceBlocked && (search.count > 0 || search.scanning);
  const returnControlVisible = !surfaceBlocked && hasHistory && (toolsRevealed
    ? dismissedHistory !== history
    : shown && !searchNavVisible);
  return { searchNavVisible, returnControlVisible, dismiss, setInteracting };
}
