import { describe, expect, it } from "vitest";
import {
  adoptNavigationCommand,
  beginNavigationCommand,
  BOUNDARY_END_TARGET,
  BOUNDARY_START_TARGET,
  CHAPTER_START_TARGET,
  createInitialNavigationCommand,
  createNavigationCommandTracker,
  createStandbyNavigationCommand,
  isBackwardBoundaryNavigation,
  isBoundaryNavigation,
  isExplicitNavigationCommand,
  markNavigationCommandSettled,
  navigationAlignment,
  navigationFallbackPage,
  navigationFragment,
  navigationPreciseTarget,
  navigationReadingAnchor,
  type ChapterNavigationCommand,
} from "./navigationCommand";

describe("navigationCommand (Single Source of Truth)", () => {
  it("preserves backward boundary startAtEnd across an uncommitted StrictMode unmount/remount cycle", () => {
    const cmd: ChapterNavigationCommand = {
      id: 3,
      explicitEpoch: 1,
      spineIndex: 4,
      target: BOUNDARY_END_TARGET,
      settled: false,
    };
    const tracker = createNavigationCommandTracker(cmd);
    const firstMount = beginNavigationCommand(tracker, cmd);
    expect(firstMount.startAtEnd).toBe(true);
    expect(firstMount.explicitNavigation).toBe(false);
    expect(tracker.committedId).toBe(3);

    // StrictMode cleans up before the async chapter load commits.
    firstMount.rollbackIfUncommitted();
    expect(tracker.committedId).toBeNull();

    const secondMount = beginNavigationCommand(tracker, cmd);
    expect(secondMount.startAtEnd).toBe(true);
    secondMount.commit();
    secondMount.rollbackIfUncommitted();
    expect(tracker.committedId).toBe(3);

    // Later effect re-run with the same command id never re-jumps to chapter end.
    const nextRun = beginNavigationCommand(tracker, cmd);
    expect(nextRun.startAtEnd).toBe(false);
  });

  it("fresh mount after leaving ImageSpreadReaderView for a bookmark never resolves as startAtEnd", () => {
    // Reproduces the exact two-video failure: user turned backward onto paired
    // color pages, then clicked a bookmark in another text chapter causing a
    // fresh PagedReaderView mount.
    const bookmarkCmd: ChapterNavigationCommand = {
      id: 8,
      explicitEpoch: 2,
      spineIndex: 7,
      target: {
        kind: "anchor",
        readingAnchor: {
          index: 12,
          ratio: 0.42,
          anchorTextOffset: 1200,
          anchorTextSnippet: "CH2-MID-BOOKMARK-TARGET",
        },
        fallbackPage: 6,
        alignment: "reading-line",
      },
      settled: false,
    };

    const freshTracker = createNavigationCommandTracker(bookmarkCmd);
    const tx = beginNavigationCommand(freshTracker, bookmarkCmd);
    expect(tx.explicitNavigation).toBe(true);
    expect(tx.startAtEnd).toBe(false);
    expect(isBackwardBoundaryNavigation(bookmarkCmd)).toBe(false);
    expect(isBoundaryNavigation(bookmarkCmd)).toBe(false);
    expect(isExplicitNavigationCommand(bookmarkCmd)).toBe(true);
    expect(navigationReadingAnchor(bookmarkCmd)?.anchorTextSnippet).toBe("CH2-MID-BOOKMARK-TARGET");
    expect(navigationFallbackPage(bookmarkCmd)).toBe(6);
    expect(navigationAlignment(bookmarkCmd)).toBe("reading-line");
  });

  it("settling a command clears one-shot payloads while keeping id and explicitEpoch stable", () => {
    const cmd: ChapterNavigationCommand = {
      id: 11,
      explicitEpoch: 4,
      spineIndex: 5,
      target: {
        kind: "precise",
        target: {
          requestId: 99,
          kind: "search",
          chapterPath: "OEBPS/ch2.xhtml",
        },
        referenceAnchor: {
          index: 5,
          ratio: 0.2,
          anchorTextOffset: 400,
          anchorTextSnippet: "hit",
        },
        alignment: "context",
      },
      settled: false,
    };

    const settled = markNavigationCommandSettled(cmd);
    expect(settled.id).toBe(11);
    expect(settled.explicitEpoch).toBe(4);
    expect(settled.spineIndex).toBe(5);
    expect(settled.settled).toBe(true);
    expect(settled.target).toBe(CHAPTER_START_TARGET);
    expect(navigationPreciseTarget(settled)).toBeNull();
    expect(navigationReadingAnchor(settled)).toBeNull();
    expect(navigationFallbackPage(settled)).toBeNull();
    expect(navigationFragment(settled)).toBeUndefined();

    // Settled command never replays even on a brand-new mount (e.g. tab restore).
    const tracker = createNavigationCommandTracker(settled);
    expect(tracker.committedId).toBe(11);
    const tx = beginNavigationCommand(tracker, settled);
    expect(tx.startAtEnd).toBe(false);
  });

  it("handles standby layer adoption and fragment/boundary accessors cleanly", () => {
    const standby = createStandbyNavigationCommand(2, "end");
    expect(standby.id).toBe(-2);
    expect(isBackwardBoundaryNavigation(standby)).toBe(true);
    expect(isBoundaryNavigation(standby)).toBe(true);
    expect(isExplicitNavigationCommand(standby)).toBe(false);

    const tracker = createNavigationCommandTracker(standby);
    adoptNavigationCommand(tracker, 15);
    expect(tracker.committedId).toBe(15);

    const fragCmd: ChapterNavigationCommand = {
      id: 16,
      explicitEpoch: 5,
      spineIndex: 3,
      target: { kind: "fragment", fragment: "sec-mid" },
      settled: false,
    };
    expect(navigationFragment(fragCmd)).toBe("sec-mid");
    expect(isBoundaryNavigation(fragCmd)).toBe(false);

    const forwardCmd: ChapterNavigationCommand = {
      id: 17,
      explicitEpoch: 5,
      spineIndex: 4,
      target: BOUNDARY_START_TARGET,
      settled: false,
    };
    expect(isBoundaryNavigation(forwardCmd)).toBe(true);
    expect(isBackwardBoundaryNavigation(forwardCmd)).toBe(false);

    const initial = createInitialNavigationCommand(0);
    expect(initial.settled).toBe(true);
    expect(isBackwardBoundaryNavigation(initial)).toBe(false);
  });
});
