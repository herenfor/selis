import { createElement, memo, useState, useSyncExternalStore } from "react";
import { afterEach, describe, expect, it, vi } from "vitest";
import appSource from "../../App.tsx?raw";
import { createReactDomHarness } from "../../test/reactDomHarness";
import { useReadingProgressState } from "./readingProgressController";
import type { ReadingProgressStore } from "./readingProgressStore";
import { ShelfWorkspaceShell } from "../shelf/ShelfWorkspaceShell";
import { ShelfTransferAndDialogHost } from "../shelf/ShelfTransferAndDialogHost";
import { ReaderSidebarHost } from "../reader-chrome/ReaderSidebarHost";
import { ReaderStageShell } from "../reader-chrome/ReaderStageShell";
import { ReaderFooterAndPanelsHost } from "../reader-chrome/ReaderFooterAndPanelsHost";
import { AppToastHost } from "../reader-chrome/AppToastHost";
import { useExitPresence } from "../../ui/menuMotion";

const REACT_MEMO_TYPE = Symbol.for("react.memo");

function isMemoComponent(component: unknown): boolean {
  return (
    typeof component === "object" &&
    component !== null &&
    "$$typeof" in component &&
    (component as { $$typeof?: symbol }).$$typeof === REACT_MEMO_TYPE
  );
}

describe("P2-03 App assembly shell & rerender boundaries", () => {
  afterEach(() => {
    vi.useRealTimers();
  });

  it("keeps src/App.tsx strictly under 600 lines and wraps all 6 feature shells in React.memo", () => {
    const lineCount = appSource.split(/\r?\n/).length;
    expect(lineCount, `src/App.tsx has ${lineCount} lines; must remain < 600`).toBeLessThan(600);

    expect(isMemoComponent(ShelfWorkspaceShell)).toBe(true);
    expect(isMemoComponent(ShelfTransferAndDialogHost)).toBe(true);
    expect(isMemoComponent(ReaderSidebarHost)).toBe(true);
    expect(isMemoComponent(ReaderStageShell)).toBe(true);
    expect(isMemoComponent(ReaderFooterAndPanelsHost)).toBe(true);
    expect(isMemoComponent(AppToastHost)).toBe(true);
  });

  it("causes zero root-shell and sibling rerenders across high-frequency reading progress updates", async () => {
    const harness = createReactDomHarness();
    let rootRenders = 0;
    let siblingRenders = 0;
    let subscriberRenders = 0;
    let storeApi: ReturnType<typeof useReadingProgressState> | null = null;

    const SiblingMemoHost = memo(function SiblingMemoHost({ label }: { label: string }) {
      siblingRenders += 1;
      return createElement("div", { "data-testid": "sibling" }, label);
    });

    const ProgressSubscriber = memo(function ProgressSubscriber({ store }: { store: ReadingProgressStore }) {
      const snap = useSyncExternalStore(store.subscribe, store.getSnapshot, store.getSnapshot);
      subscriberRenders += 1;
      return createElement(
        "span",
        { "data-testid": "progress" },
        `${snap.chapterState.status === "ready" ? snap.chapterState.currentPage : -1}:${snap.progressPct}`,
      );
    });

    function AssemblyHarness() {
      rootRenders += 1;
      const progress = useReadingProgressState();
      storeApi = progress;
      return createElement(
        "div",
        { className: "app" },
        createElement(SiblingMemoHost, { label: "stable" }),
        createElement(ProgressSubscriber, { store: progress.progressStore }),
      );
    }

    try {
      await harness.render(createElement(AssemblyHarness));
      expect(rootRenders).toBe(1);
      expect(siblingRenders).toBe(1);
      expect(subscriberRenders).toBe(1);
      expect(storeApi).not.toBeNull();

      // First ready transition updates coarse chapterShellState (loading -> ready): 1 shell render allowed.
      await harness.run(() => {
        storeApi!.publishChapterState({
          status: "ready",
          currentPage: 0,
          pageCount: 60,
          empty: false,
          mode: "paginated",
          effectiveColumns: 2,
        });
      });
      const rootAfterReady = rootRenders;
      const siblingAfterReady = siblingRenders;
      expect(siblingAfterReady).toBe(1);

      // 50 rapid page turns, progress ticks, TOC href & bookmark flips.
      await harness.run(() => {
        for (let page = 1; page <= 50; page++) {
          storeApi!.publishChapterState({
            status: "ready",
            currentPage: page,
            pageCount: 60,
            empty: false,
            mode: "paginated",
            effectiveColumns: 2,
          });
          storeApi!.progressStore.patchDerived({
            progressPct: Math.round((page / 60) * 100),
            activeHref: `chapter1.xhtml#p${page}`,
            isCurrentPageBookmarked: page % 2 === 0,
          });
        }
      });

      expect(rootRenders).toBe(rootAfterReady);
      expect(siblingRenders).toBe(siblingAfterReady);
      expect(subscriberRenders).toBeGreaterThan(2);
      expect(harness.container.querySelector('[data-testid="progress"]')?.textContent).toBe("50:83");
    } finally {
      await harness.dispose();
    }
  });

  it("isolates overlay exit-presence unmount timers inside memoized shells with zero parent rerenders", async () => {
    vi.useFakeTimers();
    const harness = createReactDomHarness();
    let parentRenders = 0;
    let siblingRenders = 0;
    let overlayRenders = 0;
    let setOverlayOpen: ((open: boolean) => void) | null = null;

    const SiblingHost = memo(function SiblingHost({ version }: { version: number }) {
      siblingRenders += 1;
      return createElement("div", { "data-testid": "sibling-host" }, String(version));
    });

    const OverlayPresenceHost = memo(function OverlayPresenceHost({ open }: { open: boolean }) {
      overlayRenders += 1;
      const presence = useExitPresence(open, 140);
      if (!presence.present) return null;
      return createElement("div", {
        "data-testid": "overlay",
        "data-closing": presence.closing ? "true" : "false",
      });
    });

    function ParentShell() {
      parentRenders += 1;
      const [open, setOpen] = useState(true);
      setOverlayOpen = setOpen;
      return createElement(
        "div",
        null,
        createElement(SiblingHost, { version: 1 }),
        createElement(OverlayPresenceHost, { open }),
      );
    }

    try {
      await harness.render(createElement(ParentShell));
      expect(parentRenders).toBe(1);
      expect(siblingRenders).toBe(1);
      expect(overlayRenders).toBe(1);
      expect(harness.container.querySelector('[data-testid="overlay"]')?.getAttribute("data-closing")).toBe("false");

      // Closing the overlay updates parent once; sibling stays untouched.
      await harness.run(() => {
        setOverlayOpen!(false);
      });
      expect(parentRenders).toBe(2);
      expect(siblingRenders).toBe(1);
      expect(harness.container.querySelector('[data-testid="overlay"]')?.getAttribute("data-closing")).toBe("true");

      // Exit-presence timer completes locally inside OverlayPresenceHost: 0 parent/sibling rerenders.
      await harness.run(() => {
        vi.advanceTimersByTime(200);
      });
      expect(parentRenders).toBe(2);
      expect(siblingRenders).toBe(1);
      expect(overlayRenders).toBeGreaterThanOrEqual(3);
      expect(harness.container.querySelector('[data-testid="overlay"]')).toBeNull();
    } finally {
      await harness.dispose();
    }
  });
});
