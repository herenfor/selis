/**
 * Reading interactions that background work (cloud sync, preload, panel warmup)
 * should not compete with: finger drags, page-turn animations and slider drags
 * each hold a token while they run. Only the busy/idle edges reach listeners,
 * never individual frames or scroll events. Leaf module: no imports, safe for
 * render code.
 */

let holders = 0;
const listeners = new Set<(busy: boolean) => void>();

/** Marks one interaction as running; call the returned function once when it ends, is cancelled or unmounts. */
export function holdInteractionBusy(): () => void {
  holders += 1;
  if (holders === 1) {
    for (const listener of Array.from(listeners)) listener(true);
  }
  let released = false;
  return () => {
    if (released) return;
    released = true;
    holders -= 1;
    if (holders === 0) {
      for (const listener of Array.from(listeners)) listener(false);
    }
  };
}

export function interactionBusy(): boolean {
  return holders > 0;
}

/** Subscribes to busy/idle edges; returns the matching removal. */
export function onInteractionBusyChange(next: (busy: boolean) => void): () => void {
  listeners.add(next);
  return () => {
    listeners.delete(next);
  };
}
