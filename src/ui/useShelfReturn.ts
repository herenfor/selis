import { useCallback, useEffect, useMemo, useRef, useState } from "react";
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
/** Bounded wait for Android to restore env(safe-area-inset-top) after leaving immersive reading. */
const SAFE_TOP_SETTLE_MS = 250;
/** Bounded wait so reader teardown never cuts across an active Continue Reading morph. */
const SHELF_MORPH_YIELD_MAX_MS = 420;
const RETURN_SAFE_TOP_VAR = "--shelf-return-safe-top";

/**
 * If the user toggled the Continue Reading card during the tail of the return
 * transition, let its 360ms GPU morph settle before running the ~40ms reader
 * and iframe teardown so the teardown never freezes the morph mid-flight.
 */
function waitForActiveShelfMorph(): Promise<void> | null {
  if (typeof document === "undefined" || typeof document.querySelector !== "function") return null;
  const stage = document.querySelector<HTMLElement>(".shelf-resume-stage[data-morphing]");
  if (!stage) return null;
  return new Promise<void>((resolve) => {
    let settled = false;
    let observer: MutationObserver | null = null;
    const done = (): void => {
      if (settled) return;
      settled = true;
      observer?.disconnect();
      clearTimeout(timer);
      resolve();
    };
    const timer = window.setTimeout(done, SHELF_MORPH_YIELD_MAX_MS);
    if (typeof MutationObserver === "function") {
      observer = new MutationObserver(() => {
        if (!stage.isConnected || !stage.dataset.morphing) done();
      });
      observer.observe(stage, { attributes: true, attributeFilter: ["data-morphing"] });
    }
  });
}

type OrientationKey = "landscape" | "portrait";

function mobileAppRoot(): HTMLElement | null {
  if (typeof document === "undefined" || typeof document.querySelector !== "function") return null;
  return document.querySelector<HTMLElement>('.app[data-mobile-chrome="true"]');
}

function readLiveSafeAreaTop(app: HTMLElement | null): number {
  if (!app || typeof window === "undefined" || typeof window.getComputedStyle !== "function") return 0;
  const px = Number.parseFloat(window.getComputedStyle(app).scrollPaddingTop);
  return Number.isFinite(px) && px > 0 ? px : 0;
}

function currentOrientation(): OrientationKey {
  if (typeof window === "undefined") return "portrait";
  return window.innerWidth >= window.innerHeight ? "landscape" : "portrait";
}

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
  // Ensure custom shelf wallpaper bitmap is decoded before the view-transition snapshot (#78).
  const bgImages = document.querySelectorAll<HTMLImageElement>(".shelf-stack.is-preparing img.theme-bg-preload-img");
  for (const image of Array.from(bgImages)) {
    if (typeof image.decode !== "function") continue;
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
  // Remember the shelf's top safe-area inset while Android's immersive reader
  // hides the status bar, so the return snapshot matches the final shelf layout
  // (preventing a post-transition header drop and 3D shelf scale jump).
  const shelfSafeTopRef = useRef<Record<OrientationKey, number>>({ landscape: 0, portrait: 0 });
  const settleCleanupRef = useRef<(() => void) | null>(null);

  useEffect(() => {
    if (view !== "shelf") {
      settleCleanupRef.current?.();
      return;
    }
    const sample = (): void => {
      const app = mobileAppRoot();
      if (!app) return;
      const live = readLiveSafeAreaTop(app);
      // Do not overwrite the cached inset with 0 while waiting for Android to
      // restore the status bar right after switchToShelf().
      if (settleCleanupRef.current && live === 0) return;
      shelfSafeTopRef.current[currentOrientation()] = live;
    };
    sample();
    const rafId = typeof requestAnimationFrame === "function" ? requestAnimationFrame(sample) : 0;
    window.addEventListener("resize", sample);
    return () => {
      if (rafId && typeof cancelAnimationFrame === "function") cancelAnimationFrame(rafId);
      window.removeEventListener("resize", sample);
      sample();
    };
  }, [view]);

  useEffect(() => () => {
    settleCleanupRef.current?.();
  }, []);

  const holdSafeTopForReturn = useCallback((): (() => void) | null => {
    settleCleanupRef.current?.();
    const app = mobileAppRoot();
    if (!app) return null;
    const liveAtStart = readLiveSafeAreaTop(app);
    const orient = currentOrientation();
    const cached = shelfSafeTopRef.current[orient]
      || shelfSafeTopRef.current[orient === "landscape" ? "portrait" : "landscape"];
    if (cached <= liveAtStart) return null;
    app.style.setProperty(RETURN_SAFE_TOP_VAR, `${cached}px`);
    let stopped = false;
    let rafId = 0;
    let timerId: number | null = null;
    const clear = (recordSettled: boolean): void => {
      if (stopped) return;
      stopped = true;
      if (rafId && typeof cancelAnimationFrame === "function") cancelAnimationFrame(rafId);
      if (timerId !== null) clearTimeout(timerId);
      app.style.removeProperty(RETURN_SAFE_TOP_VAR);
      if (settleCleanupRef.current === abort) settleCleanupRef.current = null;
      if (recordSettled) {
        shelfSafeTopRef.current[currentOrientation()] = readLiveSafeAreaTop(app);
      }
    };
    const abort = (): void => clear(false);
    settleCleanupRef.current = abort;

    return () => {
      if (stopped) return;
      if (typeof requestAnimationFrame !== "function") {
        clear(true);
        return;
      }
      timerId = window.setTimeout(() => clear(true), SAFE_TOP_SETTLE_MS);
      let prevTs = -1;
      const poll = (ts: number): void => {
        if (stopped) return;
        const live = readLiveSafeAreaTop(app);
        if (live > liveAtStart) {
          // Wait one paint frame so the restored CSS env() has committed before dropping the floor.
          rafId = requestAnimationFrame(() => clear(true));
          return;
        }
        if (prevTs >= 0 && ts <= prevTs) return;
        prevTs = ts;
        rafId = requestAnimationFrame(poll);
      };
      rafId = requestAnimationFrame(poll);
    };
  }, []);

  const run = useCallback((switchToShelf: () => void): Promise<void> => {
    if (inFlightRef.current) return inFlightRef.current;
    const releaseSafeTop = holdSafeTopForReturn();
    if (!canPageTransition()) {
      switchToShelf();
      releaseSafeTop?.();
      return Promise.resolve();
    }
    const task = (async (): Promise<void> => {
      setPhase("preparing");
      try {
        await waitForPreparedShelf();
        await runPageTransition("back", () => setPhase("covering"), { awaitAnimation: true });
        const morphWait = waitForActiveShelfMorph();
        if (morphWait) await morphWait;
      } catch {
        /* The switch below still lands on the shelf. */
      } finally {
        switchToShelf();
        setPhase("idle");
        releaseSafeTop?.();
        inFlightRef.current = null;
      }
    })();
    inFlightRef.current = task;
    return task;
  }, [holdSafeTopForReturn]);
  return useMemo(() => ({
    preparing: phase === "preparing",
    covering: phase === "covering",
    visible: view === "shelf" || phase !== "idle",
    chromeView: phase === "covering" ? "shelf" : view,
    run,
  }), [phase, run, view]);
}
