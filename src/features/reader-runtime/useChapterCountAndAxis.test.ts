import { createElement, useRef, useState } from "react";
import { afterEach, describe, expect, it, vi } from "vitest";
import type { Book, ManifestItem, TocNode } from "../../core/types";
import type { ResourceServer } from "../../render/resources";
import { createReactDomHarness } from "../../test/reactDomHarness";
import { createChapterCountCollection, type ChapterCountCollection } from "../../ui/chapterCounts";
import { initialScrubUi, type ContentAxis, type ScrubUiEvent, type ScrubUiState } from "../../ui/readerProgressAxis";
import type { ActiveBookSession } from "../../ui/useBookSession";
import { BACKGROUND_COUNT_FLUSH_MS, useChapterCountAndAxis } from "./useChapterCountAndAxis";

function makeBook(chapterCount: number): Book {
  const manifest = new Map<string, ManifestItem>();
  const spine: Book["spine"] = [];
  const toc: TocNode[] = [];
  for (let i = 0; i < chapterCount; i += 1) {
    const id = `c-${i}`;
    const href = `Text/ch${i}.xhtml`;
    manifest.set(id, { id, href, mediaType: "application/xhtml+xml", properties: [] });
    spine.push({ idref: id, linear: true });
    toc.push({ label: `第${i + 1}章`, href: `OEBPS/${href}`, children: [] });
  }
  return {
    version: 3,
    opfPath: "OEBPS/content.opf",
    metadata: { title: "2242 Book", identifier: "b-2242", language: "zh" },
    manifest,
    spine,
    guide: [],
    toc,
    resources: new Map(),
    fixedLayout: false,
    issues: [],
    drmProtected: false,
  };
}

describe("useChapterCountAndAxis coalesced background flushes & 2,242-chapter perf", () => {
  afterEach(() => {
    vi.useRealTimers();
  });

  it("coalesces 2,242 background count updates into throttled React renders and freezes contentAxis immediately on completion", async () => {
    vi.useFakeTimers();
    const COUNT = 2242;
    const book = makeBook(COUNT);
    const linearMask = book.spine.map((item) => item.linear);
    const dom = createReactDomHarness();
    let renderCount = 0;
    let stateFlushCount = 0;
    let latestApi!: ReturnType<typeof useChapterCountAndAxis>;
    let latestAxis: ContentAxis | null = null;
    let countsRefHandle!: { current: ChapterCountCollection };
    const dispatchScrub = vi.fn((_event: ScrubUiEvent) => {});

    const fakeServer = {
      textFor: () => undefined,
    } as unknown as ResourceServer;

    function Host() {
      renderCount += 1;
      const [chapterCountsState, rawSetChapterCountsState] = useState<ChapterCountCollection>(() =>
        createChapterCountCollection(1, linearMask),
      );
      const setChapterCountsState: typeof rawSetChapterCountsState = (value) => {
        stateFlushCount += 1;
        rawSetChapterCountsState(value);
      };
      const chapterCountsRef = useRef(chapterCountsState);
      countsRefHandle = chapterCountsRef;
      const activeSessionRef = useRef<ActiveBookSession | null>({
        generation: 1,
        book,
        server: fakeServer,
        bookKey: "book-2242",
        countCacheKey: null,
        structuralCounts: createChapterCountCollection(1, linearMask),
      });
      const chapterCountJobRef = useRef<{ cancel(): void } | null>(null);
      const baselineProgressPctRef = useRef(0);
      const [contentAxis, setContentAxis] = useState<ContentAxis | null>(null);
      latestAxis = contentAxis;
      const contentAxisRef = useRef<ContentAxis | null>(null);
      const scrubSessionRef = useRef(1);
      const scrubUiStateRef = useRef<ScrubUiState>(initialScrubUi(1));
      const [, setRuntimeIssues] = useState<string[]>([]);

      latestApi = useChapterCountAndAxis({
        view: "reader",
        book,
        server: fakeServer,
        bookKey: "book-2242",
        spineIndex: 3,
        anchor: undefined,
        ready: true,
        restoreSettled: false, // Drive applyCountBatch directly in this test.
        activeSessionRef,
        chapterCountsRef,
        chapterCountsState,
        setChapterCountsState,
        chapterCountJobRef,
        baselineProgressPctRef,
        contentAxis,
        setContentAxis,
        contentAxisRef,
        scrubSessionRef,
        scrubUiStateRef,
        dispatchScrub,
        readerBusy: () => false,
        setRuntimeIssues,
      });
      return null;
    }

    try {
      await dom.render(createElement(Host));
      expect(latestApi.chapterTicks).toHaveLength(COUNT);
      expect(latestApi.chapterTicks[0]).toMatchObject({ spineIndex: 0, title: "第1章", startRatio: 0 });
      expect(latestApi.chapterTicks[COUNT - 1].title).toBe(`第${COUNT}章`);

      const rendersBeforeScan = renderCount;
      stateFlushCount = 0;

      // Foreground measured count on current chapter (index 3) flushes immediately.
      await dom.run(() => {
        latestApi.applyCount(1, 3, 2500, "measured");
      });
      expect(stateFlushCount).toBe(1);

      // Push 500 background batches (2,000 chapters, skipping index 3) within 200ms:
      // ZERO React state flushes until BACKGROUND_COUNT_FLUSH_MS elapses!
      await dom.run(() => {
        for (let i = 0; i < 2000; i += 4) {
          const batch: Array<[number, number]> = [];
          for (let j = 0; j < 4; j += 1) {
            const idx = i + j;
            if (idx === 3) continue;
            batch.push([idx, 1000]);
          }
          latestApi.applyCountBatch(1, batch);
        }
      });
      expect(stateFlushCount).toBe(1);
      expect(renderCount).toBe(rendersBeforeScan + 1);
      // Authoritative ref already holds all 2,000 counts in memory.
      expect(countsRefHandle.current.counts[1999].value).toBe(1000);
      expect(latestAxis).toBeNull();

      // Advance past throttle window -> exactly 1 coalesced flush.
      await dom.run(() => {
        vi.advanceTimersByTime(BACKGROUND_COUNT_FLUSH_MS);
      });
      expect(stateFlushCount).toBe(2);
      expect(latestAxis).toBeNull();

      // Complete remaining chapters (2000..2241) -> flushes IMMEDIATELY and freezes contentAxis!
      await dom.run(() => {
        const tail: Array<[number, number]> = [];
        for (let idx = 2000; idx < COUNT; idx += 1) {
          tail.push([idx, 1000]);
        }
        latestApi.applyCountBatch(1, tail);
      });
      expect(stateFlushCount).toBe(3);
      expect(latestAxis).not.toBeNull();
      expect(latestAxis!.segments).toHaveLength(COUNT);
      expect(dispatchScrub).toHaveBeenCalledWith(
        expect.objectContaining({ type: "sample", session: 1 }),
      );
      expect(vi.getTimerCount()).toBe(0);
    } finally {
      await dom.dispose();
    }
  });

  it("flushes immediately when the currently visible spineIndex receives its background count and cleans up timers on unmount", async () => {
    vi.useFakeTimers();
    const book = makeBook(20);
    const linearMask = book.spine.map((item) => item.linear);
    const dom = createReactDomHarness();
    let stateFlushCount = 0;
    let latestApi!: ReturnType<typeof useChapterCountAndAxis>;
    const fakeServer = { textFor: () => undefined } as unknown as ResourceServer;

    function Host() {
      const [chapterCountsState, rawSet] = useState(() => createChapterCountCollection(1, linearMask));
      const setChapterCountsState: typeof rawSet = (value) => {
        stateFlushCount += 1;
        rawSet(value);
      };
      const chapterCountsRef = useRef(chapterCountsState);
      const activeSessionRef = useRef<ActiveBookSession | null>({
        generation: 1,
        book,
        server: fakeServer,
        bookKey: "book-20",
        countCacheKey: null,
        structuralCounts: createChapterCountCollection(1, linearMask),
      });
      const chapterCountJobRef = useRef<{ cancel(): void } | null>(null);
      const baselineProgressPctRef = useRef(0);
      const [contentAxis, setContentAxis] = useState<ContentAxis | null>(null);
      const contentAxisRef = useRef<ContentAxis | null>(null);
      const scrubSessionRef = useRef(1);
      const scrubUiStateRef = useRef<ScrubUiState>(initialScrubUi(1));
      const [, setRuntimeIssues] = useState<string[]>([]);

      latestApi = useChapterCountAndAxis({
        view: "reader",
        book,
        server: fakeServer,
        bookKey: "book-20",
        spineIndex: 5,
        anchor: undefined,
        ready: true,
        restoreSettled: false,
        activeSessionRef,
        chapterCountsRef,
        chapterCountsState,
        setChapterCountsState,
        chapterCountJobRef,
        baselineProgressPctRef,
        contentAxis,
        setContentAxis,
        contentAxisRef,
        scrubSessionRef,
        scrubUiStateRef,
        dispatchScrub: () => {},
        readerBusy: () => false,
        setRuntimeIssues,
      });
      return null;
    }

    try {
      await dom.render(createElement(Host));
      await dom.run(() => {
        latestApi.applyCountBatch(1, [[0, 500], [1, 500]]);
      });
      expect(stateFlushCount).toBe(0);
      expect(vi.getTimerCount()).toBe(1);

      // Visible chapter (index 5) arrives -> immediate flush clears pending timer.
      await dom.run(() => {
        latestApi.applyCountBatch(1, [[5, 800]]);
      });
      expect(stateFlushCount).toBe(1);
      expect(vi.getTimerCount()).toBe(0);

      // Schedule another background batch then unmount -> timer cleaned up.
      await dom.run(() => {
        latestApi.applyCountBatch(1, [[6, 800]]);
      });
      expect(vi.getTimerCount()).toBe(1);
    } finally {
      await dom.dispose();
    }
    expect(vi.getTimerCount()).toBe(0);
  });

  it("flushes immediately when all resolvable linear chapters finish (ignoring missing-manifest slots) or when the final unknown chapter errors", async () => {
    vi.useFakeTimers();
    const book = makeBook(4);
    // Remove manifest entry for linear spine index 1 (malformed EPUB with missing manifest item).
    book.manifest.delete("c-1");
    const linearMask = book.spine.map((item) => item.linear);
    const dom = createReactDomHarness();
    let stateFlushCount = 0;
    let latestApi!: ReturnType<typeof useChapterCountAndAxis>;
    let latestAxis: ContentAxis | null = null;
    const fakeServer = { textFor: () => undefined } as unknown as ResourceServer;

    function Host() {
      const [chapterCountsState, rawSet] = useState(() => createChapterCountCollection(1, linearMask));
      const setChapterCountsState: typeof rawSet = (value) => {
        stateFlushCount += 1;
        rawSet(value);
      };
      const chapterCountsRef = useRef(chapterCountsState);
      const activeSessionRef = useRef<ActiveBookSession | null>({
        generation: 1,
        book,
        server: fakeServer,
        bookKey: "book-missing-manifest",
        countCacheKey: null,
        structuralCounts: createChapterCountCollection(1, linearMask),
      });
      const chapterCountJobRef = useRef<{ cancel(): void } | null>(null);
      const baselineProgressPctRef = useRef(0);
      const [contentAxis, setContentAxis] = useState<ContentAxis | null>(null);
      latestAxis = contentAxis;
      const contentAxisRef = useRef<ContentAxis | null>(null);
      const scrubSessionRef = useRef(1);
      const scrubUiStateRef = useRef<ScrubUiState>(initialScrubUi(1));
      const [, setRuntimeIssues] = useState<string[]>([]);

      latestApi = useChapterCountAndAxis({
        view: "reader",
        book,
        server: fakeServer,
        bookKey: "book-missing-manifest",
        spineIndex: 0,
        anchor: undefined,
        ready: true,
        restoreSettled: false,
        activeSessionRef,
        chapterCountsRef,
        chapterCountsState,
        setChapterCountsState,
        chapterCountJobRef,
        baselineProgressPctRef,
        contentAxis,
        setContentAxis,
        contentAxisRef,
        scrubSessionRef,
        scrubUiStateRef,
        dispatchScrub: () => {},
        readerBusy: () => false,
        setRuntimeIssues,
      });
      return null;
    }

    try {
      await dom.render(createElement(Host));
      // Measure spine 0 first, then batch remaining resolvable chapters (2 and 3) without touching missing index 1.
      await dom.run(() => {
        latestApi.applyCount(1, 0, 1000, "measured");
      });
      expect(stateFlushCount).toBe(1);
      expect(latestAxis).toBeNull();

      await dom.run(() => {
        latestApi.applyCountBatch(1, [[2, 1000], [3, 1000]]);
      });
      // Immediately flushed and froze contentAxis without waiting 1200ms despite index 1 lacking a manifest entry.
      expect(stateFlushCount).toBe(2);
      expect(latestAxis).not.toBeNull();
      expect(latestAxis!.segments.map((seg) => seg.spineIndex)).toEqual([0, 2, 3]);
      expect(vi.getTimerCount()).toBe(0);

      // Reporting error on the final unknown slot (index 1) flushes immediately so no chapter remains "unknown".
      await dom.run(() => {
        latestApi.applyCountError(1, 1);
      });
      expect(stateFlushCount).toBe(3);
      expect(vi.getTimerCount()).toBe(0);
    } finally {
      await dom.dispose();
    }
  });
});
