import { useCallback, useMemo, useRef, useState } from "react";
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

/** Longest the snapshot waits for the mounted covers to decode. */
const PREPARED_SHELF_DECODE_MS = 64;

/** One animation frame: pending style/layout work is committed and painted. */
function nextFrame(): Promise<void> {
  return new Promise(resolve => {
    requestAnimationFrame(() => resolve());
  });
}

/**
 * Covers already laid out in the preparing stack that still have to decode.
 * Without them the new snapshot captured `<img>` elements that had not decoded
 * a bitmap yet, so the shelf briefly showed blank cover boxes.
 */
function pendingCoverDecodes(): Promise<unknown>[] {
  if (typeof document === "undefined" || typeof document.querySelectorAll !== "function") return [];
  const images = document.querySelectorAll<HTMLImageElement>(".shelf-stack.is-preparing img.shelf-cover");
  const pending: Promise<unknown>[] = [];
  for (const image of Array.from(images)) {
    if (image.complete || typeof image.decode !== "function") continue;
    // A broken cover rejects; it must not hold the return back.
    pending.push(Promise.resolve(image.decode()).catch(() => undefined));
  }
  return pending;
}

/**
 * Two frames with the cover decodes in between: React commits `preparing`, the
 * stack gets its layout, the bitmaps decode, and only then is the snapshot
 * taken. The wait is bounded, so one slow or broken cover never delays the
 * return.
 */
async function waitForPreparedShelf(maxDecodeMs = PREPARED_SHELF_DECODE_MS): Promise<void> {
  await nextFrame();
  const pending = pendingCoverDecodes();
  if (pending.length > 0) {
    await Promise.race([
      Promise.allSettled(pending),
      new Promise<void>(resolve => { setTimeout(resolve, maxDecodeMs); }),
    ]);
  }
  await nextFrame();
}

export function useShelfReturn(view: "shelf" | "reader"): ShelfReturn {
  const [phase, setPhase] = useState<ShelfReturnPhase>("idle");
  // One return at a time: a second press joins the running transition instead
  // of starting a second view transition or switching the view twice.
  const inFlightRef = useRef<Promise<void> | null>(null);
  const run = useCallback((switchToShelf: () => void): Promise<void> => {
    if (inFlightRef.current) return inFlightRef.current;
    if (!canPageTransition()) {
      switchToShelf();
      return Promise.resolve();
    }
    const task = (async (): Promise<void> => {
      setPhase("preparing");
      try {
        await waitForPreparedShelf();
        await runPageTransition("back", () => setPhase("covering"), { awaitAnimation: true });
      } catch {
        /* The switch below still lands on the shelf. */
      } finally {
        switchToShelf();
        setPhase("idle");
        inFlightRef.current = null;
      }
    })();
    inFlightRef.current = task;
    return task;
  }, []);
  return useMemo(() => ({
    preparing: phase === "preparing",
    covering: phase === "covering",
    visible: view === "shelf" || phase !== "idle",
    chromeView: phase === "covering" ? "shelf" : view,
    run,
  }), [phase, run, view]);
}
