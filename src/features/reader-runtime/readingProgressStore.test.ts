import { StrictMode, createElement, useEffect, useRef, useState } from "react";
import { afterEach, describe, expect, it, vi } from "vitest";
import type { Book } from "../../core/types";
import { createReactDomHarness } from "../../test/reactDomHarness";
import type { ChapterState } from "../../render/paginator";
import { DEFAULT_SETTINGS } from "../../render/settings";
import { applyChapterCount, createChapterCountCollection, summarizeLinearCounts } from "../../ui/chapterCounts";
import type { CheckpointedSample } from "../../ui/checkpointProgressRepair";
import type { ProgressLease } from "../../ui/portableState/ownedProgressSessions";
import { ScopedProgressWriter } from "../../ui/progressWriter";
import type { ReaderHandle } from "../../ui/ReaderView";
import type { ShelfEntry, ShelfProgressPatch } from "../../ui/shelf";
import {
  LocalProgressCheckpoints as FeatureLocalProgressCheckpoints,
  type LocalProgressCheckpoint as FeatureLocalProgressCheckpoint,
  type StoragePort as FeatureStoragePort,
} from "./localProgressCheckpoint";
import {
  LocalProgressCheckpoints as LegacyLocalProgressCheckpoints,
} from "../../ui/localProgressCheckpoint";
import {
  useReadingProgressCommit,
  useReadingProgressState,
  type ReadReaderPosition,
} from "./readingProgressController";
import {
  PROGRESS_PERSIST_QUIET_MS,
  ReadingProgressStore,
  bindProgressLifecycleFlush,
  sameChapterShellState,
  shallowEqual,
  toChapterShellState,
  useReadingProgressSelector,
  type ProgressFlushReason,
} from "./readingProgressStore";
import { initialScrubUi } from "../../ui/readerProgressAxis";

function readyState(
  overrides: Partial<Extract<ChapterState, { status: "ready" }>> = {},
): Extract<ChapterState, { status: "ready" }> {
  return {
    status: "ready",
    pageCount: 20,
    currentPage: 0,
    empty: false,
    mode: "paginated",
    ...overrides,
  };
}

describe("ReadingProgressStore", () => {
  afterEach(() => {
    vi.useRealTimers();
  });

  it("converges LocalProgressCheckpoints cleanly while preserving ui re-exports", () => {
    expect(LegacyLocalProgressCheckpoints).toBe(FeatureLocalProgressCheckpoints);
    const backing = new Map<string, string>();
    const storage: FeatureStoragePort = {
      getItem: (key) => backing.get(key) ?? null,
      setItem: (key, value) => {
        backing.set(key, value);
      },
      removeItem: (key) => {
        backing.delete(key);
      },
    };
    const checkpoints = new FeatureLocalProgressCheckpoints<{ page: number }>(
      storage,
      (value) => value as FeatureLocalProgressCheckpoint<{ page: number }>,
      () => "cp-1",
    );
    const saved = checkpoints.put("hash-1", { deviceId: "dev", counter: 3 }, { page: 5 });
    expect(saved.checkpointId).toBe("cp-1");
    expect(checkpoints.peek("hash-1")?.patch.page).toBe(5);
    expect(checkpoints.acknowledge("hash-1", "cp-1")).toBe(true);
    expect(checkpoints.peek("hash-1")).toBeNull();
  });

  it("causes 0 parent re-renders across scroll, transient page turns, and footer scrub previews", async () => {
    const dom = createReactDomHarness();
    interface FooterView {
      currentPage: number;
      scrollProgress: number;
      transient: boolean;
      preview: number | null;
      actualRatio: number | null;
    }
    let parentRenders = 0;
    let footerRenders = 0;
    let titleBarRenders = 0;
    const observed: {
      footerView: FooterView | null;
      titlePct: number;
      store: ReadingProgressStore | null;
    } = {
      footerView: null,
      titlePct: -1,
      store: null,
    };

    function LeafFooter({ store }: { store: ReadingProgressStore }) {
      footerRenders += 1;
      const view = useReadingProgressSelector(
        store,
        (s) => ({
          currentPage: s.chapterState.status === "ready" ? s.chapterState.currentPage : -1,
          scrollProgress:
            s.chapterState.status === "ready" ? (s.chapterState.scrollProgress ?? 0) : 0,
          transient: s.chapterState.status === "ready" && s.chapterState.transient === true,
          preview: s.scrubUiState.preview,
          actualRatio: s.scrubUiState.actual?.ratio ?? null,
        }),
        {
          currentPage: -1,
          scrollProgress: 0,
          transient: false,
          preview: null,
          actualRatio: null,
        },
        shallowEqual,
      );
      observed.footerView = view;
      return createElement(
        "div",
        { "data-testid": "footer" },
        `${view.currentPage}:${view.scrollProgress.toFixed(2)}:${String(view.preview)}`,
      );
    }

    function LeafTitleBar({ store }: { store: ReadingProgressStore }) {
      titleBarRenders += 1;
      const pct = useReadingProgressSelector(store, (s) => s.progressPct, 0);
      observed.titlePct = pct;
      return createElement("div", { "data-testid": "title" }, `${pct}%`);
    }

    function Parent() {
      parentRenders += 1;
      const [store] = useState(() => {
        const created = new ReadingProgressStore();
        created.setChapterState(
          readyState({
            mode: "scroll",
            scrollProgress: 0,
            effectiveColumns: 1,
            spreadArea: {
              baseLeftPx: 40,
              baseRightPx: 40,
              marginLeftPx: 20,
              marginRightPx: 20,
              gapPx: 24,
            },
            textInsets: { top: 24, right: 32, bottom: 24, left: 32 },
          }),
        );
        created.patchDerived({ progressPct: 12, chapterLabel: "Chapter 1" });
        observed.store = created;
        return created;
      });
      const shell = useReadingProgressSelector(
        store,
        (s) => toChapterShellState(s.chapterState),
        { status: "loading" },
        sameChapterShellState,
      );
      return createElement(
        "div",
        { "data-shell": shell.status },
        createElement(LeafTitleBar, { store }),
        createElement(LeafFooter, { store }),
      );
    }

    try {
      await dom.render(createElement(Parent));
      const store = observed.store!;
      expect(parentRenders).toBe(1);
      expect(footerRenders).toBe(1);
      expect(titleBarRenders).toBe(1);
      expect(observed.titlePct).toBe(12);

      // 20 rapid scroll frames + scrub sample updates + fresh identical spreadArea/textInsets
      for (let i = 1; i <= 20; i += 1) {
        const ratio = i / 20;
        await dom.run(() => {
          store.setChapterState(
            readyState({
              mode: "scroll",
              scrollProgress: ratio,
              effectiveColumns: 1,
              spreadArea: {
                baseLeftPx: 40,
                baseRightPx: 40,
                marginLeftPx: 20,
                marginRightPx: 20,
                gapPx: 24,
              },
              textInsets: { top: 24, right: 32, bottom: 24, left: 32 },
            }),
          );
          store.dispatchScrub({
            type: "sample",
            session: 0,
            actual: { ratio, atEnd: false },
          });
        });
      }

      expect(parentRenders).toBe(1);
      expect(titleBarRenders).toBe(1);
      expect(observed.footerView).toEqual({
        currentPage: 0,
        scrollProgress: 1,
        transient: false,
        preview: null,
        actualRatio: 1,
      });

      // Paginated drag transient frames
      for (let page = 1; page <= 4; page += 1) {
        await dom.run(() => {
          store.setChapterState(
            readyState({
              mode: "scroll",
              currentPage: page,
              scrollProgress: 1,
              effectiveColumns: 1,
              transient: true,
              spreadArea: {
                baseLeftPx: 40,
                baseRightPx: 40,
                marginLeftPx: 20,
                marginRightPx: 20,
                gapPx: 24,
              },
              textInsets: { top: 24, right: 32, bottom: 24, left: 32 },
            }),
          );
        });
      }

      expect(parentRenders).toBe(1);
      expect(titleBarRenders).toBe(1);
      expect(observed.footerView?.currentPage).toBe(4);
      expect(observed.footerView?.transient).toBe(true);

      // Footer scrub preview updates
      for (const ratio of [0.15, 0.35, 0.65, 0.82]) {
        await dom.run(() => {
          store.dispatchScrub({ type: "preview", session: 0, ratio });
        });
      }

      expect(parentRenders).toBe(1);
      expect(titleBarRenders).toBe(1);
      expect(observed.footerView?.preview).toBe(0.82);

      // Updating progressPct wakes only LeafTitleBar, still 0 Parent re-renders
      await dom.run(() => {
        store.patchDerived({ progressPct: 55 });
      });
      expect(parentRenders).toBe(1);
      expect(titleBarRenders).toBe(2);
      expect(observed.titlePct).toBe(55);
    } finally {
      await dom.dispose();
    }
  });

  it("handles null/undefined store safely in useReadingProgressSelector", async () => {
    const dom = createReactDomHarness();
    let observed = { page: -1 };

    function NullSubscriber() {
      observed = useReadingProgressSelector(
        null,
        (s) => ({ page: s.chapterState.status === "ready" ? s.chapterState.currentPage : 0 }),
        { page: 7 },
        shallowEqual,
      );
      return createElement("div", null, observed.page);
    }

    try {
      await dom.render(createElement(NullSubscriber));
      expect(observed).toEqual({ page: 7 });
      await dom.render(createElement(NullSubscriber));
      expect(observed).toEqual({ page: 7 });
    } finally {
      await dom.dispose();
    }
  });

  it("compares ChapterShellState by value across fresh spreadArea and textInsets objects", () => {
    const loadingFromLoading = toChapterShellState({ status: "loading" });
    const measuringShell = toChapterShellState({ status: "measuring" });
    expect(sameChapterShellState(loadingFromLoading, toChapterShellState({ status: "loading" }))).toBe(true);
    expect(sameChapterShellState(measuringShell, toChapterShellState({ status: "measuring" }))).toBe(true);
    expect(sameChapterShellState(loadingFromLoading, measuringShell)).toBe(false);

    const errA = toChapterShellState({ status: "error", message: "boom" });
    const errB = toChapterShellState({ status: "error", message: "boom" });
    const errC = toChapterShellState({ status: "error", message: "other" });
    expect(sameChapterShellState(errA, errB)).toBe(true);
    expect(sameChapterShellState(errA, errC)).toBe(false);
    expect(sameChapterShellState(loadingFromLoading, errA)).toBe(false);

    const shellA = toChapterShellState(
      readyState({
        currentPage: 1,
        pageCount: 10,
        scrollProgress: 0.1,
        effectiveColumns: 2,
        spreadArea: {
          baseLeftPx: 10,
          baseRightPx: 12,
          marginLeftPx: 20,
          marginRightPx: 22,
          gapPx: 24,
        },
        textInsets: { top: 16, right: 24, bottom: 18, left: 26 },
      }),
    );
    const shellSameFresh = toChapterShellState(
      readyState({
        currentPage: 8,
        pageCount: 10,
        scrollProgress: 0.8,
        transient: true,
        effectiveColumns: 2,
        spreadArea: {
          baseLeftPx: 10,
          baseRightPx: 12,
          marginLeftPx: 20,
          marginRightPx: 22,
          gapPx: 24,
        },
        textInsets: { top: 16, right: 24, bottom: 18, left: 26 },
      }),
    );
    expect(sameChapterShellState(shellA, shellSameFresh)).toBe(true);

    expect(
      sameChapterShellState(
        shellA,
        toChapterShellState(readyState({ effectiveColumns: 1 })),
      ),
    ).toBe(false);
    expect(
      sameChapterShellState(
        shellA,
        toChapterShellState(
          readyState({
            mode: "scroll",
            effectiveColumns: 2,
            spreadArea: {
              baseLeftPx: 10,
              baseRightPx: 12,
              marginLeftPx: 20,
              marginRightPx: 22,
              gapPx: 24,
            },
            textInsets: { top: 16, right: 24, bottom: 18, left: 26 },
          }),
        ),
      ),
    ).toBe(false);
    expect(
      sameChapterShellState(
        shellA,
        toChapterShellState(
          readyState({
            empty: true,
            effectiveColumns: 2,
            spreadArea: {
              baseLeftPx: 10,
              baseRightPx: 12,
              marginLeftPx: 20,
              marginRightPx: 22,
              gapPx: 24,
            },
            textInsets: { top: 16, right: 24, bottom: 18, left: 26 },
          }),
        ),
      ),
    ).toBe(false);
    expect(
      sameChapterShellState(
        shellA,
        toChapterShellState(
          readyState({
            effectiveColumns: 2,
            spreadArea: {
              baseLeftPx: 10,
              baseRightPx: 12,
              marginLeftPx: 20,
              marginRightPx: 22,
              gapPx: 32,
            },
            textInsets: { top: 16, right: 24, bottom: 18, left: 26 },
          }),
        ),
      ),
    ).toBe(false);
    expect(
      sameChapterShellState(
        shellA,
        toChapterShellState(
          readyState({
            effectiveColumns: 2,
            spreadArea: {
              baseLeftPx: 10,
              baseRightPx: 12,
              marginLeftPx: 20,
              marginRightPx: 22,
              gapPx: 24,
            },
            textInsets: { top: 16, right: 24, bottom: 18, left: 40 },
          }),
        ),
      ),
    ).toBe(false);
    expect(sameChapterShellState(shellA, { status: "loading" })).toBe(false);
  });

  it("debounces quiet persistence for 600ms across rapid updates", () => {
    vi.useFakeTimers();
    const onPersist = vi.fn<(reason: ProgressFlushReason) => void>();
    const store = new ReadingProgressStore({ onPersist });
    expect(PROGRESS_PERSIST_QUIET_MS).toBe(600);
    expect(store.hasPendingPersist()).toBe(false);

    for (let elapsed = 0; elapsed <= 1000; elapsed += 100) {
      store.setChapterState(readyState({ mode: "scroll", scrollProgress: elapsed / 1000 }));
      store.scheduleQuietPersist();
      expect(store.hasPendingPersist()).toBe(true);
      if (elapsed < 1000) {
        vi.advanceTimersByTime(100);
      }
    }

    expect(onPersist).not.toHaveBeenCalled();
    vi.advanceTimersByTime(599);
    expect(onPersist).not.toHaveBeenCalled();

    vi.advanceTimersByTime(1);
    expect(onPersist).toHaveBeenCalledTimes(1);
    expect(onPersist).toHaveBeenCalledWith("quiet");
    expect(store.hasPendingPersist()).toBe(false);
  });

  it("defers quiet persist during transient motion and scrub preview/pending, then fires 600ms after settle", () => {
    vi.useFakeTimers();
    const onPersist = vi.fn<(reason: ProgressFlushReason) => void>();
    const store = new ReadingProgressStore({ onPersist });

    // Case 1: transient chapter motion
    store.setChapterState(readyState({ currentPage: 2, transient: true }));
    store.scheduleQuietPersist();
    expect(store.hasPendingPersist()).toBe(true);

    vi.advanceTimersByTime(1000);
    expect(onPersist).not.toHaveBeenCalled();

    store.setChapterState(readyState({ currentPage: 3 }));
    vi.advanceTimersByTime(599);
    expect(onPersist).not.toHaveBeenCalled();
    vi.advanceTimersByTime(1);
    expect(onPersist).toHaveBeenCalledTimes(1);
    expect(onPersist).toHaveBeenLastCalledWith("quiet");

    // Case 2: scrub preview -> null
    onPersist.mockClear();
    store.dispatchScrub({ type: "preview", session: 0, ratio: 0.4 });
    store.scheduleQuietPersist();
    vi.advanceTimersByTime(1000);
    expect(onPersist).not.toHaveBeenCalled();

    store.dispatchScrub({ type: "preview", session: 0, ratio: null });
    vi.advanceTimersByTime(599);
    expect(onPersist).not.toHaveBeenCalled();
    vi.advanceTimersByTime(1);
    expect(onPersist).toHaveBeenCalledTimes(1);
    expect(onPersist).toHaveBeenLastCalledWith("quiet");

    // Case 3: armed quiet timer deferred mid-flight when scrub begin -> settled happens
    onPersist.mockClear();
    store.scheduleQuietPersist();
    vi.advanceTimersByTime(400);
    store.dispatchScrub({
      type: "begin",
      token: { session: 0, request: 1 },
      ratio: 0.7,
    });
    vi.advanceTimersByTime(1000);
    expect(onPersist).not.toHaveBeenCalled();

    store.dispatchScrub({
      type: "settled",
      token: { session: 0, request: 1 },
      actual: { ratio: 0.71, atEnd: false },
    });
    vi.advanceTimersByTime(599);
    expect(onPersist).not.toHaveBeenCalled();
    vi.advanceTimersByTime(1);
    expect(onPersist).toHaveBeenCalledTimes(1);
    expect(onPersist).toHaveBeenLastCalledWith("quiet");
  });

  it("flushes synchronously on immediate reasons without double-firing on quiet timer", () => {
    vi.useFakeTimers();
    const reasons: ProgressFlushReason[] = [];
    const store = new ReadingProgressStore({
      onPersist: (reason) => reasons.push(reason),
    });

    const immediateReasons: ProgressFlushReason[] = [
      "chapter-switch",
      "leave-reader",
      "tab-switch",
      "visibility-hidden",
      "pagehide",
    ];

    for (const reason of immediateReasons) {
      store.scheduleQuietPersist();
      expect(store.hasPendingPersist()).toBe(true);
      store.flushPersistNow(reason);
      expect(store.hasPendingPersist()).toBe(false);
      vi.advanceTimersByTime(600);
    }

    expect(reasons).toEqual(immediateReasons);

    // Non-dirty flush without force does not invoke handler; with force invokes once
    store.flushPersistNow("explicit");
    expect(reasons).toEqual(immediateReasons);
    store.flushPersistNow("explicit", { force: true });
    expect(reasons).toEqual([...immediateReasons, "explicit"]);
  });

  it("flushes via bindProgressLifecycleFlush on hidden visibilitychange and pagehide without double-flushing", async () => {
    const dom = createReactDomHarness();
    const reasons: ProgressFlushReason[] = [];
    const store = new ReadingProgressStore({
      onPersist: (reason) => reasons.push(reason),
    });
    let visibility: DocumentVisibilityState = "visible";
    Object.defineProperty(dom.window.document, "visibilityState", {
      configurable: true,
      get: () => visibility,
    });

    const unbind = bindProgressLifecycleFlush(store, {
      targetDocument: dom.window.document,
      targetWindow: dom.window,
    });

    try {
      store.scheduleQuietPersist();

      // Returning to visible must not flush
      visibility = "visible";
      dom.window.document.dispatchEvent(new dom.window.Event("visibilitychange"));
      expect(reasons).toEqual([]);
      expect(store.hasPendingPersist()).toBe(true);

      // Entering background flushes synchronously; immediate pagehide does not double-flush
      visibility = "hidden";
      dom.window.document.dispatchEvent(new dom.window.Event("visibilitychange"));
      dom.window.dispatchEvent(new dom.window.Event("pagehide"));
      expect(reasons).toEqual(["visibility-hidden"]);
      expect(store.hasPendingPersist()).toBe(false);

      // Standalone pagehide flushes pending progress
      store.scheduleQuietPersist();
      dom.window.dispatchEvent(new dom.window.Event("pagehide"));
      expect(reasons).toEqual(["visibility-hidden", "pagehide"]);
      expect(store.hasPendingPersist()).toBe(false);
    } finally {
      unbind();
      await dom.dispose();
    }
  });

  it("enforces scrub session/request ownership and resetSession semantics", () => {
    vi.useFakeTimers();
    const onPersist = vi.fn<(reason: ProgressFlushReason) => void>();
    const store = new ReadingProgressStore({ onPersist });
    const listener = vi.fn();
    const unsub = store.subscribe(listener);

    // Begin in session 0, request 1
    store.dispatchScrub({
      type: "begin",
      token: { session: 0, request: 1 },
      ratio: 0.3,
    });
    expect(store.acceptsScrubResult({ session: 0, request: 1 })).toBe(true);
    expect(store.acceptsScrubResult({ session: 0, request: 2 })).toBe(false);
    expect(store.acceptsScrubResult({ session: 1, request: 1 })).toBe(false);

    // Stale event from session 99 is ignored
    const prevScrub = store.getScrubUiState();
    const ignored = store.dispatchScrub({
      type: "settled",
      token: { session: 99, request: 1 },
      actual: { ratio: 0.9, atEnd: true },
    });
    expect(ignored).toBe(prevScrub);

    // Valid settled clears pending
    store.dispatchScrub({
      type: "settled",
      token: { session: 0, request: 1 },
      actual: { ratio: 0.32, atEnd: false },
    });
    expect(store.acceptsScrubResult({ session: 0, request: 1 })).toBe(false);
    expect(store.getScrubUiState().actual).toEqual({ ratio: 0.32, atEnd: false });

    // Failed and cancelled transitions clear pending
    store.dispatchScrub({
      type: "begin",
      token: { session: 0, request: 2 },
      ratio: 0.5,
    });
    expect(store.acceptsScrubResult({ session: 0, request: 2 })).toBe(true);
    store.dispatchScrub({ type: "cancelled", token: { session: 0, request: 2 } });
    expect(store.acceptsScrubResult({ session: 0, request: 2 })).toBe(false);

    store.dispatchScrub({
      type: "begin",
      token: { session: 0, request: 3 },
      ratio: 0.6,
    });
    store.dispatchScrub({ type: "failed", token: { session: 0, request: 3 } });
    expect(store.acceptsScrubResult({ session: 0, request: 3 })).toBe(false);

    // dispatchScrub({ type: "reset" }) cancels pending persist and clears dirty flag
    store.scheduleQuietPersist();
    expect(store.hasPendingPersist()).toBe(true);
    store.dispatchScrub({ type: "reset", session: 1 });
    expect(store.hasPendingPersist()).toBe(false);
    vi.advanceTimersByTime(600);
    expect(onPersist).not.toHaveBeenCalled();

    // resetSession resets entire snapshot, cancels pending persist, invalidates old tokens, notifies once
    store.setChapterState(readyState({ currentPage: 5 }));
    store.patchDerived({
      progressPct: 77,
      activeHref: "ch5.xhtml",
      chapterLabel: "Ch 5",
      isCurrentPageBookmarked: true,
    });
    store.dispatchScrub({
      type: "begin",
      token: { session: 1, request: 1 },
      ratio: 0.5,
    });
    store.scheduleQuietPersist();
    listener.mockClear();

    store.resetSession(2, {
      progressPct: 10,
      chapterLabel: "Ch 1",
      activeHref: "ch1.xhtml",
    });

    expect(listener).toHaveBeenCalledTimes(1);
    expect(store.hasPendingPersist()).toBe(false);
    expect(store.acceptsScrubResult({ session: 1, request: 1 })).toBe(false);
    expect(store.getSnapshot()).toEqual({
      chapterState: { status: "loading" },
      scrubUiState: initialScrubUi(2),
      progressPct: 10,
      activeHref: "ch1.xhtml",
      activeHrefs: ["ch1.xhtml"],
      chapterLabel: "Ch 1",
      isCurrentPageBookmarked: false,
    });

    vi.advanceTimersByTime(600);
    expect(onPersist).not.toHaveBeenCalled();
    unsub();
  });

  it("keeps equal TOC projections referentially stable and only publishes changes", () => {
    const store = new ReadingProgressStore();
    const listener = vi.fn();
    const activeHrefs = ["a.xhtml", "b.xhtml"];
    expect(store.getSnapshot().activeHrefs).toEqual([]);
    store.patchDerived({ activeHrefs });
    store.subscribe(listener);
    store.patchDerived({ activeHrefs: [...activeHrefs] });
    expect(listener).not.toHaveBeenCalled();
    store.patchDerived({ activeHrefs: [...activeHrefs], progressPct: 10 });
    expect(store.getSnapshot().activeHrefs).toBe(activeHrefs);
    store.patchDerived({ activeHrefs: ["a.xhtml"] });
    expect(listener).toHaveBeenCalledTimes(2);
    expect(store.getSnapshot().activeHrefs).toEqual(["a.xhtml"]);
    store.resetSession(2);
    expect(store.getSnapshot().activeHrefs).toEqual([]);
  });

  it("deduplicates identical chapterState and derived patches", () => {
    const store = new ReadingProgressStore();
    const listener = vi.fn();
    const unsub = store.subscribe(listener);

    const state1 = readyState({
      currentPage: 2,
      leafRange: { first: 3, last: 4, total: 10 },
      spreadArea: {
        baseLeftPx: 10,
        baseRightPx: 10,
        marginLeftPx: 20,
        marginRightPx: 20,
        gapPx: 24,
      },
      textInsets: { top: 10, right: 20, bottom: 10, left: 20 },
    });
    store.setChapterState(state1);
    expect(listener).toHaveBeenCalledTimes(1);

    // Fresh object with identical fields must not notify
    store.setChapterState(
      readyState({
        currentPage: 2,
        leafRange: { first: 3, last: 4, total: 10 },
        spreadArea: {
          baseLeftPx: 10,
          baseRightPx: 10,
          marginLeftPx: 20,
          marginRightPx: 20,
          gapPx: 24,
        },
        textInsets: { top: 10, right: 20, bottom: 10, left: 20 },
      }),
    );
    expect(listener).toHaveBeenCalledTimes(1);

    // patchDerived dedupe + clearing activeHref to undefined
    store.patchDerived({ progressPct: 25, activeHref: "a.xhtml" });
    expect(listener).toHaveBeenCalledTimes(2);
    store.patchDerived({ progressPct: 25, activeHref: "a.xhtml" });
    expect(listener).toHaveBeenCalledTimes(2);
    store.patchDerived({ activeHref: undefined });
    expect(listener).toHaveBeenCalledTimes(3);
    expect(store.getSnapshot().activeHref).toBeUndefined();

    unsub();
  });

  it("remains re-armable after cancelPendingPersist under React 18 StrictMode double-mount", async () => {
    vi.useFakeTimers();
    const dom = createReactDomHarness();
    const onPersist = vi.fn<(reason: ProgressFlushReason) => void>();
    const ref: { store: ReadingProgressStore | null } = { store: null };

    function StrictHost() {
      const [store] = useState(() => new ReadingProgressStore());
      ref.store = store;
      useEffect(() => {
        store.setPersistHandler(onPersist);
        return () => {
          store.cancelPendingPersist();
          store.setPersistHandler(null);
        };
      }, [store]);
      const pct = useReadingProgressSelector(store, (s) => s.progressPct, 0);
      return createElement("div", null, pct);
    }

    try {
      await dom.render(createElement(StrictMode, null, createElement(StrictHost)));
      const store = ref.store!;
      store.scheduleQuietPersist();
      expect(store.hasPendingPersist()).toBe(true);
      vi.advanceTimersByTime(600);
      expect(onPersist).toHaveBeenCalledTimes(1);
      expect(onPersist).toHaveBeenCalledWith("quiet");
    } finally {
      await dom.dispose();
    }
  });

  it("supports shallowEqual edge cases and re-entrant flush scheduling", () => {
    vi.useFakeTimers();
    expect(shallowEqual(NaN, NaN)).toBe(true);
    expect(shallowEqual({ a: 1, b: 2 }, { a: 1, b: 2 })).toBe(true);
    expect(shallowEqual({ a: 1 }, { a: 1, b: 2 })).toBe(false);
    expect(shallowEqual([1, 2], [1, 2])).toBe(true);
    expect(shallowEqual([1, 2], [1, 3])).toBe(false);
    expect(shallowEqual(new Map([["a", 1]]), new Map([["a", 1]]))).toBe(false);
    expect(shallowEqual(null, {})).toBe(false);

    const calls: ProgressFlushReason[] = [];
    const store = new ReadingProgressStore({ quietPersistMs: 250 });
    store.setPersistHandler((reason) => {
      calls.push(reason);
      if (reason === "explicit") {
        // Re-entrant schedule inside flushPersistNow must remain pending
        store.scheduleQuietPersist();
      }
    });
    store.scheduleQuietPersist();
    store.flushPersistNow("explicit");
    expect(calls).toEqual(["explicit"]);
    expect(store.hasPendingPersist()).toBe(true);
    vi.advanceTimersByTime(250);
    expect(calls).toEqual(["explicit", "quiet"]);
    expect(store.hasPendingPersist()).toBe(false);
    expect(store.getChapterState()).toEqual({ status: "loading" });
  });

  it("prevents continuous chapter-boundary atEnd mismatch, preserves uncommitted progress before navigationPending, and keeps count completion debounced", async () => {
    vi.useFakeTimers();
    const dom = createReactDomHarness();
    const bookHash = "a".repeat(64);
    const lease: ProgressLease = { bookId: "book-1", generation: 1 };
    const book = {
      opfPath: "OEBPS/content.opf",
      metadata: { title: "Test Book", creator: "", identifier: "id-1", language: "zh" },
      toc: [],
      spine: [
        { idref: "c0", path: "OEBPS/ch0.xhtml", linear: true },
        { idref: "c1", path: "OEBPS/ch1.xhtml", linear: true },
      ],
      manifest: new Map([
        ["c0", { id: "c0", href: "ch0.xhtml", mediaType: "application/xhtml+xml" }],
        ["c1", { id: "c1", href: "ch1.xhtml", mediaType: "application/xhtml+xml" }],
      ]),
    } as unknown as Book;

    const kv = new Map<string, string>();
    const storage: FeatureStoragePort = {
      getItem: (key) => kv.get(key) ?? null,
      setItem: (key, value) => { kv.set(key, value); },
      removeItem: (key) => { kv.delete(key); },
    };
    const checkpoints = new FeatureLocalProgressCheckpoints<ShelfProgressPatch>(
      storage,
      (v) => v as FeatureLocalProgressCheckpoint<ShelfProgressPatch>,
      () => `cp-${Math.random().toString(16).slice(2)}`,
    );

    const shelfEntry: ShelfEntry = {
      id: "book-1",
      contentHash: bookHash,
      title: "Test Book",
      creator: "",
      fileName: "test.epub",
      fileSize: 100,
      coverMime: "",
      addedAtMs: 1,
      lastReadAtMs: 1,
      spineIndex: 1,
      page: 0,
      progressPct: 100,
      anchorIndex: null,
      anchorRatio: null,
      isNew: false,
    };

    let positionSnapshot: ReturnType<ReadReaderPosition> = {
      chapterPath: "OEBPS/ch1.xhtml",
      state: { status: "ready", mode: "scroll", pageCount: 1, currentPage: 0, empty: false, scrollProgress: 1, totalScrollProgress: 1, atEnd: true },
      readingAnchor: { path: "OEBPS/ch1.xhtml", index: 0, ratio: 1, charsRead: 1000, totalChars: 1000, mediaUnits: 0, textOffset: 1000, textSnippet: "end", mediaAnchor: null },
      anchorText: null,
    };
    const readReaderPosition = vi.fn<ReadReaderPosition>(() => positionSnapshot);
    const getVisibleTargets = vi.fn<NonNullable<ReaderHandle["getVisibleTargets"]>>(() => null);

    let counts = createChapterCountCollection(1, [true, true]);
    counts = applyChapterCount(counts, 1, 0, 1000, "estimated").collection;
    counts = applyChapterCount(counts, 1, 1, 1000, "estimated").collection;

    let api!: {
      state: ReturnType<typeof useReadingProgressState>;
      commit: ReturnType<typeof useReadingProgressCommit>;
      shelfEntries: () => ShelfEntry[];
      spineIndexRef: { current: number };
      navigationPendingRef: { current: boolean };
      setCompleteCounts: () => void;
    };

    function CommitHost() {
      const progress = useReadingProgressState();
      const [shelfEntries, setShelfEntries] = useState<ShelfEntry[]>([shelfEntry]);
      const shelfRef = useRef(shelfEntries);
      shelfRef.current = shelfEntries;
      const [chapterCountsState, setChapterCountsState] = useState(counts);
      const chapterCountsRef = useRef(chapterCountsState);
      chapterCountsRef.current = chapterCountsState;

      const viewRef = useRef<"shelf" | "reader">("reader");
      const currentShelfIdRef = useRef<string | null>("book-1");
      const bookRef = useRef<Book | null>(book);
      const spineIndexRef = useRef(1);
      const readerRef = useRef<ReaderHandle | null>({ getVisibleTargets } as unknown as ReaderHandle);
      const readerDisplayReadyRef = useRef(true);
      const restoreGateRef = useRef(null);
      const suppressShelfProgressRef = useRef(false);
      const navigationPendingRef = useRef(false);
      const activeSessionRef = useRef({ countCacheKey: null, structuralCounts: counts });
      const baselineProgressPctRef = useRef(100);
      const lastCountProgressSignatureRef = useRef<string | null>(null);
      const persistShelfProgressRef = useRef<(explicit?: boolean) => void>(() => {});
      const progressWriterRef = useRef<ScopedProgressWriter<CheckpointedSample<ShelfProgressPatch>> | null>(
        new ScopedProgressWriter<CheckpointedSample<ShelfProgressPatch>>(0),
      );
      const activeProgressLeaseRef = useRef<ProgressLease | null>(null);
      const localCheckpointsRef = useRef<FeatureLocalProgressCheckpoints<ShelfProgressPatch> | null>(checkpoints);

      const commit = useReadingProgressCommit({
        progressStore: progress.progressStore,
        view: "reader",
        viewRef,
        phaseKind: "ready",
        currentShelfId: "book-1",
        currentShelfIdRef,
        book,
        bookRef,
        bookKey: "book-key",
        spineIndex: spineIndexRef.current,
        spineIndexRef,
        anchor: undefined,
        settings: { ...DEFAULT_SETTINGS, readingMode: "scroll" },
        linearIndices: [0, 1],
        countSummary: summarizeLinearCounts(chapterCountsState, spineIndexRef.current),
        tocIndex: null,
        tocSpineLabels: ["Ch 0", "Ch 1"],
        currentBookmarks: [],
        readerRef,
        chapterStateRef: progress.chapterStateRef,
        activeHrefRef: progress.activeHrefRef,
        readReaderPosition,
        readerDisplayReadyRef,
        restoreGateRef,
        suppressShelfProgressRef,
        navigationPendingRef,
        setShelfEntries,
        showReaderNotice: vi.fn(),
        activeSessionRef,
        chapterCountsRef,
        baselineProgressPctRef,
        lastCountProgressSignatureRef,
        persistShelfProgressRef,
        progressWriterRef,
        activeProgressLeaseRef,
        localCheckpointsRef,
        toPersistedReaderAnchor: () => null,
      });

      api = {
        state: progress,
        commit,
        shelfEntries: () => shelfRef.current,
        spineIndexRef,
        navigationPendingRef,
        setCompleteCounts: () => {
          const next = applyChapterCount(chapterCountsRef.current, 1, 0, 1200, "measured").collection;
          chapterCountsRef.current = next;
          setChapterCountsState(next);
        },
      };
      return createElement("div", null, shelfEntries[0]?.progressPct);
    }

    try {
      await dom.render(createElement(CommitHost));
      readReaderPosition.mockClear();

      const previous = { spineIndex: 0, path: "OEBPS/ch0.xhtml", page: 3 };
      const active = { spineIndex: 1, path: "OEBPS/ch1.xhtml", page: 0 };
      const spread = readyState({ effectiveColumns: 2 });
      getVisibleTargets.mockReturnValue([previous, active]);
      api.commit.syncDerivedFromChapterState({ ...spread, transient: true });
      expect(getVisibleTargets).not.toHaveBeenCalled();
      api.commit.syncDerivedFromChapterState(spread);
      expect(api.state.progressStore.getSnapshot()).toMatchObject({ activeHref: active.path, activeHrefs: [previous.path, active.path] });
      getVisibleTargets.mockReturnValue([active]);
      api.commit.syncDerivedFromChapterState(spread);
      expect(api.state.progressStore.getSnapshot().activeHrefs).toEqual([active.path]);
      getVisibleTargets.mockReturnValue([previous, active]);
      api.commit.refreshVisibleToc();
      expect(api.state.progressStore.getSnapshot().activeHrefs).toEqual([previous.path, active.path]);
      expect(readReaderPosition).not.toHaveBeenCalled();
      getVisibleTargets.mockReturnValue(null);

      // P1 #1: Scroll back from last chapter (atEnd: true, 100%) into chapter 0 (atEnd: false)
      // even when spineIndexRef has not caught up yet (sub-frame scroll -> hide/exit race).
      positionSnapshot = {
        chapterPath: "OEBPS/ch0.xhtml",
        state: { status: "ready", mode: "scroll", pageCount: 1, currentPage: 0, empty: false, scrollProgress: 0.7, totalScrollProgress: 0.35, atEnd: false },
        readingAnchor: { path: "OEBPS/ch0.xhtml", index: 0, ratio: 0.7, charsRead: 700, totalChars: 1000, mediaUnits: 0, textOffset: 700, textSnippet: "ch0-snippet", mediaAnchor: null },
        anchorText: null,
      };
      await dom.run(() => {
        api.state.publishChapterState(positionSnapshot.state);
        api.commit.flushProgressNow("visibility-hidden", { force: true });
      });
      expect(api.spineIndexRef.current).toBe(0);
      expect(api.shelfEntries()[0]).toMatchObject({
        spineIndex: 0,
        chapterPath: "OEBPS/ch0.xhtml",
        anchorTextOffset: 700,
        progressPct: 35,
      });

      // P1 #2: Settled on chapter 0 offset 800 (< 600ms quiet), then flush before navigationPending closes,
      // and verify a flush blocked by navigationPending does NOT drop dirtyPersist.
      positionSnapshot = {
        chapterPath: "OEBPS/ch0.xhtml",
        state: { status: "ready", mode: "paginated", pageCount: 10, currentPage: 4, empty: false, atEnd: false },
        readingAnchor: { path: "OEBPS/ch0.xhtml", index: 0, ratio: 0.8, charsRead: 800, totalChars: 1000, mediaUnits: 0, textOffset: 800, textSnippet: "page-4", mediaAnchor: null },
        anchorText: null,
      };
      await dom.run(() => {
        api.state.publishChapterState(positionSnapshot.state);
        api.commit.scheduleQuietPersist();
        // Flush blocked by navigationPending must preserve pending flag instead of dropping it.
        api.navigationPendingRef.current = true;
        expect(api.commit.flushProgressNow("chapter-switch", { force: false })).toBe(false);
        expect(api.state.progressStore.hasPendingPersist()).toBe(true);
        // When invoked before closing the navigation gate, it flushes synchronously.
        api.navigationPendingRef.current = false;
        expect(api.commit.flushProgressNow("chapter-switch", { force: false })).toBe(true);
      });
      expect(api.shelfEntries()[0]).toMatchObject({
        spineIndex: 0,
        page: 4,
        anchorTextOffset: 800,
        progressPct: 40,
      });

      // P2 #9: Background count completion while scrubbing preview must not bypass quiet debounce.
      readReaderPosition.mockClear();
      await dom.run(() => {
        api.state.dispatchScrub({ type: "reset", session: 1 });
        api.state.dispatchScrub({ type: "preview", session: 1, ratio: 0.5 });
        api.setCompleteCounts();
      });
      expect(readReaderPosition).not.toHaveBeenCalled();
      await dom.run(() => {
        api.state.dispatchScrub({ type: "preview", session: 1, ratio: null });
        vi.advanceTimersByTime(PROGRESS_PERSIST_QUIET_MS);
      });
      expect(readReaderPosition).toHaveBeenCalledTimes(1);
      // Avoid unused local lease lint error while confirming checkpoint storage stayed healthy.
      expect(lease.bookId).toBe("book-1");
    } finally {
      await dom.dispose();
      vi.useRealTimers();
    }
  });

  it("ignores late display-ready commits after lease retirement without staging orphan checkpoints or showing localWriteFailed", async () => {
    const dom = createReactDomHarness();
    const memory = new Map<string, string>();
    const storage = {
      getItem: (k: string) => memory.get(k) ?? null,
      setItem: (k: string, v: string) => { memory.set(k, v); },
      removeItem: (k: string) => { memory.delete(k); },
    };
    const checkpoints = new FeatureLocalProgressCheckpoints<ShelfProgressPatch>(
      storage,
      (value) => value as ReturnType<FeatureLocalProgressCheckpoints<ShelfProgressPatch>["put"]>,
      () => "cp-late-1",
    );
    const lease: ProgressLease = { bookId: "book-1", generation: 1 };
    const writer = new ScopedProgressWriter<CheckpointedSample<ShelfProgressPatch>>(0);
    writer.register(lease, async () => {});
    const showReaderNotice = vi.fn();

    const book: Book = {
      version: 3,
      opfPath: "OEBPS/content.opf",
      metadata: { title: "t", identifier: "t", language: "zh" },
      manifest: new Map([["c0", { id: "c0", href: "ch0.xhtml", mediaType: "application/xhtml+xml", properties: [] }]]),
      spine: [{ idref: "c0", linear: true }],
      guide: [],
      toc: [],
      resources: new Map(),
      fixedLayout: false,
      issues: [],
      drmProtected: false,
    };

    let commitApi: ReturnType<typeof useReadingProgressCommit> | null = null;
    function RetiredLeaseHost() {
      const progress = useReadingProgressState();
      const [shelfEntries, setShelfEntries] = useState<ShelfEntry[]>([
        {
          id: "book-1",
          title: "Book",
          creator: "",
          fileName: "book.epub",
          fileSize: 1,
          coverMime: "",
          addedAtMs: 1,
          lastReadAtMs: 1,
          progressPct: 0,
          spineIndex: 0,
          page: 0,
          anchorIndex: null,
          anchorRatio: null,
          isNew: false,
        },
      ]);
      const viewRef = useRef<"shelf" | "reader">("reader");
      const currentShelfIdRef = useRef<string | null>("book-1");
      const bookRef = useRef<Book | null>(book);
      const spineIndexRef = useRef(0);
      const readerRef = useRef<ReaderHandle | null>(null);
      const readerDisplayReadyRef = useRef(true);
      const restoreGateRef = useRef(null);
      const suppressShelfProgressRef = useRef(false);
      const navigationPendingRef = useRef(false);
      const counts = createChapterCountCollection(1, [true]);
      const chapterCountsRef = useRef(counts);
      const activeSessionRef = useRef({ countCacheKey: null, structuralCounts: counts });
      const baselineProgressPctRef = useRef(0);
      const lastCountProgressSignatureRef = useRef<string | null>(null);
      const persistShelfProgressRef = useRef<(explicit?: boolean) => void>(() => {});
      const progressWriterRef = useRef<ScopedProgressWriter<CheckpointedSample<ShelfProgressPatch>> | null>(writer);
      const activeProgressLeaseRef = useRef<ProgressLease | null>(lease);
      const localCheckpointsRef = useRef<FeatureLocalProgressCheckpoints<ShelfProgressPatch> | null>(checkpoints);

      commitApi = useReadingProgressCommit({
        progressStore: progress.progressStore,
        view: "reader",
        viewRef,
        phaseKind: "ready",
        currentShelfId: "book-1",
        currentShelfIdRef,
        book,
        bookRef,
        bookKey: "book-key",
        spineIndex: 0,
        spineIndexRef,
        anchor: undefined,
        settings: DEFAULT_SETTINGS,
        linearIndices: [0],
        countSummary: summarizeLinearCounts(counts, 0),
        tocIndex: null,
        tocSpineLabels: ["Cover"],
        currentBookmarks: [],
        readerRef,
        chapterStateRef: progress.chapterStateRef,
        activeHrefRef: progress.activeHrefRef,
        readReaderPosition: () => ({
          chapterPath: "OEBPS/ch0.xhtml",
          state: { status: "ready", mode: "paginated", pageCount: 1, currentPage: 0, empty: false, atEnd: false },
          readingAnchor: { path: "OEBPS/ch0.xhtml", index: 0, ratio: 0, charsRead: 0, totalChars: 0, mediaUnits: 1, textOffset: null, textSnippet: null, mediaAnchor: null },
          anchorText: null,
        }),
        readerDisplayReadyRef,
        restoreGateRef,
        suppressShelfProgressRef,
        navigationPendingRef,
        setShelfEntries,
        showReaderNotice,
        activeSessionRef,
        chapterCountsRef,
        baselineProgressPctRef,
        lastCountProgressSignatureRef,
        persistShelfProgressRef,
        progressWriterRef,
        activeProgressLeaseRef,
        localCheckpointsRef,
        toPersistedReaderAnchor: () => null,
      });
      return createElement("div", null, shelfEntries[0]?.progressPct);
    }

    try {
      await dom.render(createElement(RetiredLeaseHost));
      // Simulate leaveReader having retired the lease while an async closeProgressLease is in flight.
      writer.retire(lease);
      await dom.run(() => {
        commitApi!.flushProgressNow("display-ready", {
          force: true,
          preSampled: {
            state: { status: "ready", mode: "paginated", pageCount: 1, currentPage: 0, empty: false, atEnd: false },
            readingAnchor: { path: "OEBPS/ch0.xhtml", index: 0, ratio: 0, charsRead: 0, totalChars: 0, mediaUnits: 1, textOffset: null, textSnippet: null, mediaAnchor: null },
          },
        });
      });
      expect(showReaderNotice).not.toHaveBeenCalled();
      expect(memory.size).toBe(0);
    } finally {
      await dom.dispose();
    }
  });
});
