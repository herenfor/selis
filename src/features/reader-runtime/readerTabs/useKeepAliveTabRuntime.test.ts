import { createElement, useRef } from "react";
import { describe, expect, it, vi } from "vitest";
import type { Book } from "../../../core/types";
import type { ResourceServer } from "../../../render/resources";
import { createReactDomHarness } from "../../../test/reactDomHarness";
import { createChapterCountCollection } from "../../../ui/chapterCounts";
import { emptyReaderNavigationHistory } from "../../../ui/readerNavigationHistory";
import type { ProgressLease } from "../../../ui/portableState/ownedProgressSessions";
import type { SaveFailurePrompt } from "../../../ui/saveFailureExit";
import { useKeepAliveTabRuntime, type ActiveTabSnapshot } from "./useKeepAliveTabRuntime";

function makeSnapshot(id: string, lease: ProgressLease, displayedOnce = true): ActiveTabSnapshot {
  const book = {
    metadata: { title: `Book ${id}` },
    spine: [],
    resources: new Map(),
    manifest: new Map(),
    guide: [],
    toc: [],
    issues: [],
  } as unknown as Book;
  const server = { revokeAll: vi.fn() } as unknown as ResourceServer;
  return {
    id,
    bookKey: `same-key`,
    book,
    server,
    countCacheKey: `hash:${id}`,
    generation: 1,
    progressLease: lease,
    spineIndex: 0,
    anchor: undefined,
    anchorNonce: 0,
    startAtEnd: { nonce: 0, atEnd: false },
    initialPage: 0,
    initialAnchor: null,
    initialAlignment: "reading-line",
    chapterCounts: createChapterCountCollection(1, []),
    baselineProgressPct: 0,
    contentAxis: null,
    readerHistory: emptyReaderNavigationHistory(),
    lastStablePosition: { spineIndex: 0, page: 0, anchor: null },
    chapterState: { status: "ready", currentPage: 0, pageCount: 1, empty: false },
    displayReady: displayedOnce,
    displayedOnce,
    readerHandle: null,
  };
}

describe("useKeepAliveTabRuntime blind-review regressions (P1-02 #01, #05, #06, #07)", () => {
  it("preserves leases on two-phase leave failure, emits close-tab prompt on single-tab close failure, and records background displayReady", async () => {
    const leaseA: ProgressLease = { bookId: "a", generation: 1 };
    const leaseB: ProgressLease = { bookId: "b", generation: 1 };
    const leaseC: ProgressLease = { bookId: "c", generation: 1 };
    const snapA = makeSnapshot("a", leaseA, true);
    const snapB = makeSnapshot("b", leaseB, false);
    const snapC = makeSnapshot("c", leaseC, true);

    let activeSnap: ActiveTabSnapshot = snapB;
    const prompts: Array<SaveFailurePrompt | null> = [];
    const retired: ProgressLease[] = [];
    let failBookId: string | null = "c";

    const fakeWriter = {
      flush: vi.fn(async (lease: ProgressLease) => {
        if (lease.bookId === failBookId) {
          return { status: "failed" as const, lease, error: new Error(`disk-${lease.bookId}`) };
        }
        return { status: "saved" as const, lease };
      }),
      retire: vi.fn((lease: ProgressLease) => {
        retired.push(lease);
      }),
      handoffToCheckpoint: vi.fn(),
    };

    let api: ReturnType<typeof useKeepAliveTabRuntime> | null = null;
    const activeLeaseRef = { current: leaseA as ProgressLease | null };
    const currentShelfIdRef = { current: "a" as string | null };
    const shelfBusyRef = { current: false };
    const restoredTabs: string[] = [];
    const restoredDisplayedOnce: boolean[] = [];

    function Harness() {
      const activeSessionRef = useRef(null);
      const writerRef = useRef(fakeWriter as never);
      const readerRef = useRef(null);
      api = useKeepAliveTabRuntime({
        readerTabsVisible: true,
        activeSessionRef,
        activeProgressLeaseRef: activeLeaseRef,
        progressWriterRef: writerRef,
        readerRef,
        currentShelfIdRef,
        shelfBusyRef,
        readActiveSnapshot: () => activeSnap,
        applyRestoredTab: (tab) => {
          restoredTabs.push(tab.id);
          restoredDisplayedOnce.push(tab.displayedOnce);
          activeLeaseRef.current = tab.progressLease;
          currentShelfIdRef.current = tab.id;
        },
        persistShelfProgress: () => {},
        persistChapterCountCache: () => {},
        retainUnsavedSample: () => () => {},
        setSaveFailurePrompt: (p) => prompts.push(p),
        setShelfError: () => {},
        closeForeground: () => {},
        closeImageOverlay: () => {},
        clearActiveBookBeforeColdSwitch: () => {},
      });
      return createElement("div");
    }

    const dom = createReactDomHarness();
    try {
      await dom.render(createElement(Harness));
      // Register B (not yet displayedOnce), C, and active A
      await dom.run(() => {
        activeSnap = snapB;
        api!.registerOpenedTab();
        activeSnap = snapC;
        api!.registerOpenedTab();
        activeSnap = snapA;
        api!.registerOpenedTab();
      });

      // #07: Background comic/tab B completes first decode while hidden -> stored on B
      await dom.run(() => {
        api!.recordBackgroundDisplayReady("b");
      });

      // #01: Leave fails on C after B flushed OK -> NEITHER B nor C is retired!
      const drained = await api!.drainKeptTabsForLeave(false, "a");
      expect(drained).toBe(false);
      expect(retired).toHaveLength(0);
      expect(api!.keptProgressLeases()).toEqual(expect.arrayContaining([leaseA, leaseB, leaseC]));
      expect(prompts.at(-1)).toMatchObject({ kind: "shelf" });

      // #06: Closing active A when A fails flush -> emits kind="close-tab", closingId="a", keeps A's lease alive!
      failBookId = "a";
      const outcome = await api!.closeActiveTabAndSwitch("a", () => "b", vi.fn(), false);
      expect(outcome).toEqual({ status: "cancelled" });
      expect(prompts.at(-1)).toEqual({ kind: "close-tab", closingId: "a", error: "Error: disk-a" });
      expect(activeLeaseRef.current).toBe(leaseA);

      // Retry closing A after error clears -> switches to B and sees B's background displayedOnce=true!
      failBookId = null;
      const onClosed = vi.fn();
      const retryOutcome = await api!.closeActiveTabAndSwitch("a", () => "b", onClosed, false);
      expect(retryOutcome).toEqual({ status: "switched" });
      expect(onClosed).toHaveBeenCalledTimes(1);
      expect(restoredTabs).toEqual(["b"]);
      expect(restoredDisplayedOnce).toEqual([true]);
      expect(activeLeaseRef.current).toBe(leaseB);
    } finally {
      await dom.dispose();
    }
  });
});
