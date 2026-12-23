import { createElement } from "react";
import { describe, expect, it } from "vitest";
import { createReactDomHarness } from "../../test/reactDomHarness";
import {
  BOUNDARY_END_TARGET,
  BOUNDARY_START_TARGET,
  CHAPTER_START_TARGET,
  isBackwardBoundaryNavigation,
  isBoundaryNavigation,
  navigationFragment,
  navigationReadingAnchor,
} from "./navigationCommand";
import {
  useChapterNavigationState,
  type ChapterNavigationActions,
} from "./useChapterNavigationState";

describe("useChapterNavigationState", () => {
  it("enforces mutual exclusion across boundary turns, explicit jumps, silent scroll sync, settlement, and cold reset", async () => {
    const dom = createReactDomHarness();
    let api!: ChapterNavigationActions;
    function Harness() {
      api = useChapterNavigationState();
      return createElement("div");
    }

    try {
      await dom.render(createElement(Harness));
      expect(api.spineIndex).toBe(0);
      expect(api.navigation.settled).toBe(true);
      expect(isBackwardBoundaryNavigation(api.navigation)).toBe(false);

      // 1) Backward boundary turn keeps explicitEpoch stable so seamless stack can adopt standby layers.
      const epochBeforeTurn = api.navigation.explicitEpoch;
      await dom.run(() => api.dispatchBoundaryTurn(2, "end"));
      expect(api.spineIndex).toBe(2);
      expect(api.spineIndexRef.current).toBe(2);
      expect(api.navigation.explicitEpoch).toBe(epochBeforeTurn);
      expect(api.navigation.target).toEqual(BOUNDARY_END_TARGET);
      expect(isBackwardBoundaryNavigation(api.navigation)).toBe(true);

      // 2) Bookmark explicit jump atomically replaces boundary/end and bumps explicitEpoch.
      const bookmarkAnchor = { index: 8, ratio: 0.4, anchorTextOffset: 300, anchorTextSnippet: "bookmark" };
      await dom.run(() =>
        api.dispatchExplicitJump(5, {
          kind: "anchor",
          readingAnchor: bookmarkAnchor,
          fallbackPage: 4,
          alignment: "reading-line",
        }),
      );
      expect(api.spineIndex).toBe(5);
      expect(api.navigation.explicitEpoch).toBeGreaterThan(epochBeforeTurn);
      expect(isBackwardBoundaryNavigation(api.navigation)).toBe(false);
      expect(isBoundaryNavigation(api.navigation)).toBe(false);
      expect(navigationReadingAnchor(api.navigation)).toEqual(bookmarkAnchor);

      // 3) Settlement preserves id & explicitEpoch (zero reload), while clearing one-shot payloads.
      const settledId = api.navigation.id;
      const settledEpoch = api.navigation.explicitEpoch;
      await dom.run(() => api.settleNavigation());
      expect(api.navigation.id).toBe(settledId);
      expect(api.navigation.explicitEpoch).toBe(settledEpoch);
      expect(api.navigation.settled).toBe(true);
      expect(api.navigation.target).toEqual(CHAPTER_START_TARGET);
      expect(navigationReadingAnchor(api.navigation)).toBeNull();

      // 4) Continuous scroll silent chapter observation updates spineIndex without bumping navigation command.
      await dom.run(() => api.syncVisibleSpineIndex(6));
      expect(api.spineIndex).toBe(6);
      expect(api.spineIndexRef.current).toBe(6);
      expect(api.navigation.id).toBe(settledId);
      expect(api.navigation.explicitEpoch).toBe(settledEpoch);

      // 5) Fragment jump followed by cold reset clears everything and bumps explicitEpoch.
      await dom.run(() => api.dispatchExplicitJump(3, { kind: "fragment", fragment: "sec-1" }));
      expect(navigationFragment(api.navigation)).toBe("sec-1");
      const epochBeforeReset = api.navigation.explicitEpoch;
      await dom.run(() => api.resetNavigation());
      expect(api.spineIndex).toBe(0);
      expect(api.navigation.settled).toBe(true);
      expect(api.navigation.explicitEpoch).toBeGreaterThan(epochBeforeReset);
      expect(navigationFragment(api.navigation)).toBeUndefined();

      // 6) Restoring a kept-alive tab with high command ids advances internal counters so next jump never collides.
      await dom.run(() =>
        api.restoreTabNavigation(4, {
          id: 50,
          explicitEpoch: 20,
          spineIndex: 4,
          target: CHAPTER_START_TARGET,
          settled: true,
        }),
      );
      expect(api.spineIndex).toBe(4);
      expect(api.navigation.id).toBe(50);
      await dom.run(() => api.dispatchBoundaryTurn(5, "start"));
      expect(api.navigation.id).toBe(51);
      expect(api.navigation.explicitEpoch).toBe(20);
      expect(api.navigation.target).toEqual(BOUNDARY_START_TARGET);
    } finally {
      await dom.dispose();
    }
  });
});
