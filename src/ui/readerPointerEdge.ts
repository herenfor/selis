import { useEffect, useRef } from "react";

const READER_HOSTS = ".reader-presentation-host";
const READER_FRAMES = `${READER_HOSTS} iframe`;

/** Pointer distance from the window bottom that summons the desktop footer. */
export const FOOTER_REVEAL_EDGE_PX = 24;

/** Predictive approach corridor for video-player-like desktop scrubber expansion (#63). */
export const FOOTER_PREDICTIVE_APPROACH_PX = 84;
export const FOOTER_PREDICTIVE_LEAVE_PX = 104;
export const FOOTER_PREDICTIVE_CORRIDOR_HALF_PX = 180;
export const FOOTER_EXPANDED_CORRIDOR_HALF_PX = 300;
// Keep above the ~6-8px frameless Windows resize border so extreme bottom-center edge still summons the island.
const INTERACTIVE_BOTTOM_BORDER_PX = 12;

const INTERACTIVE_CHAPTER_SELECTOR =
  'button, input, select, textarea, summary, label, [role="button"], [role="link"], ' +
  '[epub\\:type~="noteref"], .duokan-footnote, [data-footnote]';

/**
 * Returns true when a node inside a chapter iframe is an interactive reading
 * control (link, footnote, button, form control) that the desktop Dynamic
 * Island must never cover or hijack on hover/approach.
 * Full-page image media inside an outer linked color-page `<a>` is excluded so
 * moving to the bottom edge of a picture still works, while its caption link
 * (e.g. "定位至文章") IS treated as interactive.
 */
export function isInteractiveChapterTarget(target: EventTarget | null): boolean {
  if (!target || typeof target !== "object") return false;
  let el: Element | null = null;
  const node = target as { nodeType?: unknown; parentElement?: Element | null };
  if (node.nodeType === 1) el = target as Element;
  else if (node.nodeType === 3) el = node.parentElement ?? null;
  if (!el || typeof el.closest !== "function") return false;
  if (el.closest(INTERACTIVE_CHAPTER_SELECTOR)) return true;
  const anchor = el.closest("a[href]");
  if (!anchor) return false;
  return el.closest("[data-reader-image-page-media]") === null;
}

function inBottomCenterCorridor(x: number, viewportWidth: number, maxHalfPx: number): boolean {
  const half = Math.min(viewportWidth * 0.28, maxHalfPx);
  return Math.abs(x - viewportWidth / 2) <= half;
}

function hasInteractiveElementAhead(
  doc: Document,
  frame: HTMLIFrameElement,
  clientX: number,
  clientY: number,
  viewportHeight: number,
): boolean {
  if (typeof doc.elementsFromPoint !== "function") return false;
  const rect = frame.getBoundingClientRect();
  const maxY = Math.max(0, rect.height - 4);
  const probes = [
    Math.min(maxY, clientY + 24),
    Math.min(maxY, Math.max(clientY + 8, viewportHeight - 18 - rect.top)),
  ];
  for (const py of probes) {
    if (py < 0 || py > maxY) continue;
    for (const el of doc.elementsFromPoint(clientX, py)) {
      if (isInteractiveChapterTarget(el)) return true;
    }
  }
  return false;
}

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
 * - Immediately engages inside the centered bottom strip (`directEdgePx`).
 * - Predictively engages inside the centered approach corridor (`approachEdgePx`)
 *   when moving downward toward the scrubber (`dy >= 3`, downward angle).
 * - Yields to interactive chapter links/controls unless the pointer reaches the
 *   extreme bottom window border (`INTERACTIVE_BOTTOM_BORDER_PX`).
 * - Signals retreat once the pointer moves cleanly outside the corridor or back
 *   into the reading area.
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
  readonly corridorHalfPx?: number;
  readonly interactiveTarget?: boolean;
}): BottomApproachDecision {
  const approachEdgePx = input.approachEdgePx ?? FOOTER_PREDICTIVE_APPROACH_PX;
  const leaveEdgePx = input.leaveEdgePx ?? FOOTER_PREDICTIVE_LEAVE_PX;
  const maxCorridorHalf = input.corridorHalfPx ?? FOOTER_PREDICTIVE_CORRIDOR_HALF_PX;
  const bottomDist = input.viewportHeight - input.y;
  const inCenterCorridor = inBottomCenterCorridor(input.x, input.viewportWidth, maxCorridorHalf);

  if (input.interactiveTarget && bottomDist > INTERACTIVE_BOTTOM_BORDER_PX) {
    return { engaged: false, retreated: true };
  }

  if (bottomDist <= input.directEdgePx && inCenterCorridor) {
    return { engaged: true, retreated: false };
  }

  const freshPrev = input.previous !== null && input.nowMs - input.previous.t <= 240;
  const dx = freshPrev ? input.x - input.previous!.x : 0;
  const dy = freshPrev ? input.y - input.previous!.y : 0;

  if (bottomDist <= approachEdgePx && inCenterCorridor && dy >= 3 && dy >= Math.abs(dx) * 0.45) {
    return { engaged: true, retreated: false };
  }

  if (
    bottomDist > leaveEdgePx ||
    !inCenterCorridor ||
    (bottomDist > input.directEdgePx + 12 && dy <= -4)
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
    readonly corridorHalfPx?: number;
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
        const approachEdgePx = opts.approachEdgePx ?? FOOTER_PREDICTIVE_APPROACH_PX;
        const bottomDist = window.innerHeight - y;
        let interactiveTarget = false;
        if (frame !== null && bottomDist > INTERACTIVE_BOTTOM_BORDER_PX && bottomDist <= approachEdgePx) {
          const hasSelection = doc.getSelection?.()?.isCollapsed === false;
          interactiveTarget =
            hasSelection ||
            isInteractiveChapterTarget(event.target) ||
            hasInteractiveElementAhead(doc, frame, event.clientX, event.clientY, window.innerHeight);
        }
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
          corridorHalfPx: opts.corridorHalfPx,
          interactiveTarget,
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
 * `distance` px of the centered window bottom, from the app window or any
 * chapter frame (skipping interactive links/controls inside chapters).
 */
export function useBottomEdgePointer(active: boolean, distance: number, onNear: () => void): void {
  const onNearRef = useRef(onNear);
  onNearRef.current = onNear;
  useEffect(() => {
    if (!active) return;
    return watchReaderDocuments((doc, frame) => {
      const onMove = (event: PointerEvent): void => {
        if (event.pointerType === "touch" || event.buttons !== 0) return;
        const rect = frame ? frame.getBoundingClientRect() : null;
        const top = rect ? rect.top : 0;
        const bottomDist = window.innerHeight - (top + event.clientY);
        if (bottomDist > distance) return;
        const hasClientX = typeof event.clientX === "number" && Number.isFinite(event.clientX);
        if (hasClientX) {
          const x = (rect ? rect.left : 0) + event.clientX;
          if (!inBottomCenterCorridor(x, window.innerWidth, FOOTER_PREDICTIVE_CORRIDOR_HALF_PX)) return;
        }
        if (frame !== null && bottomDist > INTERACTIVE_BOTTOM_BORDER_PX && isInteractiveChapterTarget(event.target)) {
          return;
        }
        onNearRef.current();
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
