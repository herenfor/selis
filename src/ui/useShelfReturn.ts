import { useCallback, useMemo, useState } from "react";
import { canPageTransition, runPageTransition } from "./pageTransition";
import "./shelfReturn.css";

/**
 * The animated return to the shelf. The shelf is mounted hidden over the
 * reader first, then revealed inside the view transition, and the reader is
 * torn down only after the animation. This keeps the transition update to a
 * class flip: unmounting the reader and mounting the shelf inside the update
 * blocked the first frame for 50-120ms on slower PCs (measured at 2x/4x CPU
 * throttling), which read as a stutter before the animation.
 *
 * Only the back-to-shelf path uses this. Tab switches and external opens keep
 * the direct switch (they are covered by the next book's opening veil).
 */
export type ShelfReturnPhase = "idle" | "preparing" | "covering";

export interface ShelfReturn {
  /** The shelf is mounted hidden over the reader, being laid out for the transition. */
  readonly preparing: boolean;
  /** The shelf covers the reader inside the view transition; the reader is still mounted. */
  readonly covering: boolean;
  /** The shelf is the visible stage (normal shelf view or the return overlay). */
  readonly visible: boolean;
  /** Titlebar mode: switches to the shelf as soon as the shelf covers the reader. */
  readonly chromeView: "shelf" | "reader";
  /** Runs the animated return; `switchToShelf` performs the view switch and reader teardown. */
  run(switchToShelf: () => void): Promise<void>;
}

/** Two frames: the hidden shelf has been laid out and painted, so the transition update is cheap. */
function nextPaint(): Promise<void> {
  return new Promise(resolve => {
    requestAnimationFrame(() => requestAnimationFrame(() => resolve()));
  });
}

export function useShelfReturn(view: "shelf" | "reader"): ShelfReturn {
  const [phase, setPhase] = useState<ShelfReturnPhase>("idle");
  const run = useCallback(async (switchToShelf: () => void): Promise<void> => {
    if (!canPageTransition()) {
      switchToShelf();
      return;
    }
    setPhase("preparing");
    await nextPaint();
    try {
      await runPageTransition("back", () => setPhase("covering"), { awaitAnimation: true });
    } catch {
      /* The switch below still lands on the shelf. */
    } finally {
      switchToShelf();
      setPhase("idle");
    }
  }, []);
  return useMemo(() => ({
    preparing: phase === "preparing",
    covering: phase === "covering",
    visible: view === "shelf" || phase !== "idle",
    chromeView: phase === "covering" ? "shelf" : view,
    run,
  }), [phase, run, view]);
}
