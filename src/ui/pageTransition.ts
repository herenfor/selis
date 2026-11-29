import { flushSync } from "react-dom";
import { uiMotionReduced } from "./motionPreference";

export type PageDirection = "forward" | "back";

type ViewTransitionDocument = Document & {
  startViewTransition?: (update: () => void) => { finished: Promise<void>; updateCallbackDone: Promise<void> };
};

/** Whether a view transition can run at all in this environment and motion profile. */
export function canPageTransition(): boolean {
  const doc = typeof document === "undefined" ? null : document as ViewTransitionDocument;
  return Boolean(doc?.startViewTransition) && !uiMotionReduced();
}

/**
 * Switches full-screen pages through a view transition: the browser draws the
 * new page completely, then animates snapshots of the two, so the first paint
 * of the new page never lands inside the animation. `update` runs once, with
 * its React updates committed synchronously; without view transitions, or when
 * the app or system asks for less motion, it runs at once. The reduced profile
 * is a short fade with no scale, so a whole-window snapshot would only add
 * cost without visible motion. By default it resolves when the new page is in
 * the DOM; `awaitAnimation` waits for the snapshot animation to finish.
 */
export function runPageTransition(
  direction: PageDirection,
  update: () => void,
  options?: { awaitAnimation?: boolean },
): Promise<void> {
  const doc = typeof document === "undefined" ? null : document as ViewTransitionDocument;
  if (!doc || !canPageTransition()) {
    update();
    return Promise.resolve();
  }
  const root = doc.documentElement;
  root.dataset.pageTransition = direction;
  const transition = doc.startViewTransition(() => flushSync(update));
  void transition.finished.catch(() => undefined).then(() => {
    if (root.dataset.pageTransition === direction) delete root.dataset.pageTransition;
  });
  return options?.awaitAnimation
    ? transition.finished.catch(() => undefined)
    : transition.updateCallbackDone;
}
