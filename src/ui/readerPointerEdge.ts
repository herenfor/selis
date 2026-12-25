import { useEffect, useRef } from "react";

const READER_HOSTS = ".reader-presentation-host";
const READER_FRAMES = `${READER_HOSTS} iframe`;

/** Pointer distance from the window bottom that summons the desktop footer. */
export const FOOTER_REVEAL_EDGE_PX = 40;

/** Predictive approach corridor for video-player-like desktop scrubber expansion (#63). */
export const FOOTER_PREDICTIVE_APPROACH_PX = 128;
export const FOOTER_PREDICTIVE_LEAVE_PX = 148;
export const FOOTER_PREDICTIVE_CORRIDOR_HALF_PX = 340;

export interface BottomApproachSample {
  readonly x: number;
  readonly y: number;
  readonly t: number;
}

export interface BottomApproachDecision {
  readonly engaged: boolean;
  readonly retreated: boolean;
}

/**
 * Pure predictive intent classifier for the desktop bottom scrubber island.
 * - Immediately engages inside the direct bottom strip (`directEdgePx`).
 * - Predictively engages inside the approach corridor (`approachEdgePx`, centered)
 *   when the pointer moves downward toward the scrubber (`dy >= 3`, downward angle).
 * - Signals retreat once the pointer moves cleanly back into the reading area.
 */
export function classifyBottomApproach(input: {
  readonly x: number;
  readonly y: number;
  readonly nowMs: number;
  readonly previous: BottomApproachSample | null;
  readonly viewportWidth: number;
  readonly viewportHeight: number;
  readonly directEdgePx: number;
  readonly approachEdgePx?: number;
  readonly leaveEdgePx?: number;
}): BottomApproachDecision {
  const approachEdgePx = input.approachEdgePx ?? FOOTER_PREDICTIVE_APPROACH_PX;
  const leaveEdgePx = input.leaveEdgePx ?? FOOTER_PREDICTIVE_LEAVE_PX;
  const bottomDist = input.viewportHeight - input.y;

  if (bottomDist <= input.directEdgePx) {
    return { engaged: true, retreated: false };
  }

  const corridorHalf = Math.min(input.viewportWidth * 0.44, FOOTER_PREDICTIVE_CORRIDOR_HALF_PX);
  const inCenterCorridor = Math.abs(input.x - input.viewportWidth / 2) <= corridorHalf;
  const freshPrev = input.previous !== null && input.nowMs - input.previous.t <= 240;
  const dx = freshPrev ? input.x - input.previous!.x : 0;
  const dy = freshPrev ? input.y - input.previous!.y : 0;

  if (bottomDist <= approachEdgePx && inCenterCorridor && dy >= 3 && dy >= Math.abs(dx) * 0.45) {
    return { engaged: true, retreated: false };
  }

  if (
    bottomDist > leaveEdgePx ||
    (bottomDist > input.directEdgePx + 16 && dy <= -4) ||
    (bottomDist > input.directEdgePx && !inCenterCorridor)
  ) {
    return { engaged: false, retreated: true };
  }

  return { engaged: false, retreated: false };
}

function frameDocuments(): Array<{ doc: Document; frame: HTMLIFrameElement }> {
  return Array.from(document.querySelectorAll<HTMLIFrameElement>(READER_FRAMES)).flatMap((frame) => {
    try {
      return frame.contentDocument ? [{ doc: frame.contentDocument, frame }] : [];
    } catch {
      return [];
    }
  });
}

/**
 * Keeps `listen` attached to the app document and to every reader chapter
 * frame's current document. Chapter iframes do not bubble input events to the
 * app window, so each frame document is hooked; a chapter change or a removed
 * frame releases the old document. `listen` returns that document's release.
 */
function watchReaderDocuments(
  listen: (doc: Document, frame: HTMLIFrameElement | null) => () => void,
): () => void {
  const hooked = new Map<Document, () => void>();
  const hook = (doc: Document, frame: HTMLIFrameElement | null): void => {
    if (!hooked.has(doc)) hooked.set(doc, listen(doc, frame));
  };
  // Hosts are watched only for frames coming and going (preload, image
  // pages), not for every DOM change inside the app.
  const hosts = new Set<Element>();
  const hostObserver = typeof MutationObserver !== "undefined"
    ? new MutationObserver((records) => {
        const framesChanged = records.some((record) =>
          [...record.addedNodes, ...record.removedNodes].some((node) =>
            node instanceof Element && (node.tagName === "IFRAME" || node.querySelector("iframe") !== null)));
        if (framesChanged) hookFrames();
      })
    : null;
  const hookFrames = (): void => {
    const frames = frameDocuments();
    const live = new Set<Document>([document, ...frames.map(({ doc }) => doc)]);
    for (const [doc, release] of hooked) {
      if (live.has(doc)) continue;
      release();
      hooked.delete(doc);
    }
    frames.forEach(({ doc, frame }) => hook(doc, frame));
    if (!hostObserver) return;
    for (const host of hosts) if (!host.isConnected) hosts.delete(host);
    for (const host of document.querySelectorAll(READER_HOSTS)) {
      if (hosts.has(host)) continue;
      hosts.add(host);
      hostObserver.observe(host, { childList: true, subtree: true });
    }
  };
  // iframe load does not bubble, but a capturing listener still sees it.
  const onLoad = (event: Event): void => {
    if (event.target instanceof HTMLIFrameElement && event.target.matches(READER_FRAMES)) hookFrames();
  };
  hook(document, null);
  hookFrames();
  document.addEventListener("load", onLoad, true);
  return () => {
    document.removeEventListener("load", onLoad, true);
    hostObserver?.disconnect();
    hosts.clear();
    for (const release of hooked.values()) release();
    hooked.clear();
  };
}

/**
 * Desktop reading: predicts downward pointer intent toward the bottom progress
 * island (video-player feel) across both the host window and chapter iframes.
 */
export function useDesktopBottomApproach(
  active: boolean,
  options: {
    readonly directEdgePx?: number;
    readonly approachEdgePx?: number;
    readonly leaveEdgePx?: number;
    readonly onEngage: () => void;
    readonly onRetreat?: () => void;
  },
): void {
  const callbacksRef = useRef(options);
  callbacksRef.current = options;
  useEffect(() => {
    if (!active) return;
    let previous: BottomApproachSample | null = null;
    return watchReaderDocuments((doc, frame) => {
      const onMove = (event: PointerEvent): void => {
        if (event.pointerType === "touch" || event.buttons !== 0) return;
        const rect = frame ? frame.getBoundingClientRect() : null;
        const x = (rect ? rect.left : 0) + event.clientX;
        const y = (rect ? rect.top : 0) + event.clientY;
        const nowMs = Date.now();
        const opts = callbacksRef.current;
        const decision = classifyBottomApproach({
          x,
          y,
          nowMs,
          previous,
          viewportWidth: window.innerWidth,
          viewportHeight: window.innerHeight,
          directEdgePx: opts.directEdgePx ?? FOOTER_REVEAL_EDGE_PX,
          approachEdgePx: opts.approachEdgePx,
          leaveEdgePx: opts.leaveEdgePx,
        });
        previous = { x, y, t: nowMs };
        if (decision.engaged) opts.onEngage();
        else if (decision.retreated) opts.onRetreat?.();
      };
      doc.addEventListener("pointermove", onMove, { passive: true });
      return () => doc.removeEventListener("pointermove", onMove);
    });
  }, [active]);
}

/**
 * Desktop reading: calls `onNear` while a mouse pointer moves within
 * `distance` px of the window bottom, from the app window or any chapter
 * frame (coordinates are lifted to the window, as in readerCursorIdle).
 */
export function useBottomEdgePointer(active: boolean, distance: number, onNear: () => void): void {
  const onNearRef = useRef(onNear);
  onNearRef.current = onNear;
  useEffect(() => {
    if (!active) return;
    return watchReaderDocuments((doc, frame) => {
      const onMove = (event: PointerEvent): void => {
        if (event.pointerType === "touch" || event.buttons !== 0) return;
        const top = frame ? frame.getBoundingClientRect().top : 0;
        if (window.innerHeight - (top + event.clientY) <= distance) onNearRef.current();
      };
      doc.addEventListener("pointermove", onMove, { passive: true });
      return () => doc.removeEventListener("pointermove", onMove);
    });
  }, [active, distance]);
}

const READING_INPUT_EVENTS = ["pointerdown", "touchstart", "wheel", "keydown"] as const;

/**
 * Reading input starts (press, touch, wheel, key) in the app window or inside
 * any chapter frame — the paths page turns, scrolling and navigation start
 * from. Captured and passive: the input itself is never delayed or consumed.
 */
export function useReadingInputStart(active: boolean, onStart: (event: Event) => void): void {
  const onStartRef = useRef(onStart);
  onStartRef.current = onStart;
  useEffect(() => {
    if (!active) return;
    return watchReaderDocuments((doc) => {
      const onInput = (event: Event): void => onStartRef.current(event);
      for (const type of READING_INPUT_EVENTS) doc.addEventListener(type, onInput, { capture: true, passive: true });
      return () => {
        for (const type of READING_INPUT_EVENTS) doc.removeEventListener(type, onInput, { capture: true });
      };
    });
  }, [active]);
}
