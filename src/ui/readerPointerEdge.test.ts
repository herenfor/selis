import { createElement } from "react";
import { parseHTML } from "linkedom";
import { describe, expect, it, vi } from "vitest";
import { createReactDomHarness } from "../test/reactDomHarness";
import {
  classifyBottomApproach,
  FOOTER_EXPANDED_CORRIDOR_HALF_PX,
  FOOTER_REVEAL_EDGE_PX,
  isInteractiveChapterTarget,
  useBottomEdgePointer,
} from "./readerPointerEdge";

function Probe(props: { onNear(): void }) {
  useBottomEdgePointer(true, FOOTER_REVEAL_EDGE_PX, props.onNear);
  return null;
}

/** A chapter document whose pointermove listeners can be counted. */
function chapterDocument() {
  const { document } = parseHTML("<html><body><p>chapter</p></body></html>");
  const listeners = new Set<EventListenerOrEventListenerObject>();
  const add = document.addEventListener.bind(document);
  const remove = document.removeEventListener.bind(document);
  document.addEventListener = ((type: string, listener: EventListenerOrEventListenerObject, options?: unknown) => {
    if (type === "pointermove") listeners.add(listener);
    add(type, listener, options as AddEventListenerOptions);
  }) as typeof document.addEventListener;
  document.removeEventListener = ((type: string, listener: EventListenerOrEventListenerObject, options?: unknown) => {
    if (type === "pointermove") listeners.delete(listener);
    remove(type, listener, options as EventListenerOptions);
  }) as typeof document.removeEventListener;
  return { document, listeners };
}

describe("bottom-edge pointer: chapter documents", () => {
  it("releases a frame's old document on chapter load and on frame removal, and still reveals from the new one", async () => {
    const dom = createReactDomHarness({ frames: true });
    const win = dom.window;
    const flushObservers = () => dom.run(() => new Promise((resolve) => setTimeout(resolve, 0)));
    const doc = dom.container.ownerDocument;
    const host = doc.createElement("div");
    host.className = "reader-presentation-host";
    doc.body.appendChild(host);
    const frame = doc.createElement("iframe");
    let current = chapterDocument();
    Object.defineProperty(frame, "contentDocument", { configurable: true, get: () => current.document });
    host.appendChild(frame);
    const onNear = vi.fn();
    try {
      await dom.render(createElement(Probe, { onNear }));
      const first = current;
      expect(first.listeners.size).toBe(1);

      // Same iframe, next chapter: the load re-scan drops the old document.
      current = chapterDocument();
      // Browsers deliver the non-bubbling load to the capturing listener;
      // linkedom only propagates bubbling events, so the test lets it bubble.
      await dom.run(() => { frame.dispatchEvent(new win.Event("load", { bubbles: true })); });
      expect(first.listeners.size).toBe(0);
      expect(current.listeners.size).toBe(1);

      // The new document still summons the footer near the window bottom.
      const move = new win.Event("pointermove");
      Object.assign(move, { pointerType: "mouse", buttons: 0, clientY: window.innerHeight - 10 });
      await dom.dispatch(current.document as unknown as Element, move);
      expect(onNear).toHaveBeenCalledTimes(1);

      // The frame goes away (image page / preload host): its document is released too.
      const second = current;
      host.removeChild(frame);
      await flushObservers();
      expect(second.listeners.size).toBe(0);
    } finally {
      await dom.dispose();
    }
  });

  it("predictively engages desktop progress island on downward center approach and retreats on upward move (#63)", () => {
    const vw = 1280;
    const vh = 800;

    // Moving downward toward the bottom center corridor predictively engages before touching the bottom strip.
    const approach = classifyBottomApproach({
      x: 640,
      y: 740, // 60px from bottom (inside 84px approach band)
      nowMs: 1050,
      previous: { x: 638, y: 725, t: 1000 },
      viewportWidth: vw,
      viewportHeight: vh,
      directEdgePx: FOOTER_REVEAL_EDGE_PX,
    });
    expect(approach).toEqual({ engaged: true, retreated: false });

    // Bottom-left area (e.g. left page caption link in 2-column spread) must NEVER trigger even inside directEdgePx.
    const bottomLeft = classifyBottomApproach({
      x: 270,
      y: 788, // 12px from bottom, left half of 1280px screen
      nowMs: 1050,
      previous: { x: 270, y: 760, t: 1000 },
      viewportWidth: vw,
      viewportHeight: vh,
      directEdgePx: FOOTER_REVEAL_EDGE_PX,
    });
    expect(bottomLeft).toEqual({ engaged: false, retreated: true });

    // Interactive link inside center corridor yields to reading content unless at extreme bottom 12px border.
    const overCenterLink = classifyBottomApproach({
      x: 640,
      y: 780, // 20px from bottom (> 12px)
      nowMs: 1060,
      previous: { x: 640, y: 765, t: 1010 },
      viewportWidth: vw,
      viewportHeight: vh,
      directEdgePx: FOOTER_REVEAL_EDGE_PX,
      interactiveTarget: true,
    });
    expect(overCenterLink).toEqual({ engaged: false, retreated: true });

    // Reaching extreme bottom border (<= 12px, above Windows ~6-8px frameless resize border) still summons the island.
    const extremeBorder = classifyBottomApproach({
      x: 640,
      y: 790, // 10px from bottom
      nowMs: 1070,
      previous: { x: 640, y: 780, t: 1020 },
      viewportWidth: vw,
      viewportHeight: vh,
      directEdgePx: FOOTER_REVEAL_EDGE_PX,
      interactiveTarget: true,
    });
    expect(extremeBorder).toEqual({ engaged: true, retreated: false });

    // Moving upward out of the bottom area signals retreat cleanly.
    const retreat = classifyBottomApproach({
      x: 640,
      y: 660,
      nowMs: 1120,
      previous: { x: 640, y: 740, t: 1080 },
      viewportWidth: vw,
      viewportHeight: vh,
      directEdgePx: FOOTER_REVEAL_EDGE_PX,
    });
    expect(retreat).toEqual({ engaged: false, retreated: true });

    // #67: moving laterally outside the expanded corridor retreats immediately instead of lingering.
    const lateralRetreat = classifyBottomApproach({
      x: 80,
      y: 740,
      nowMs: 1150,
      previous: { x: 640, y: 740, t: 1100 },
      viewportWidth: vw,
      viewportHeight: vh,
      directEdgePx: 76,
      corridorHalfPx: FOOTER_EXPANDED_CORRIDOR_HALF_PX,
    });
    expect(lateralRetreat).toEqual({ engaged: false, retreated: true });
  });

  it("identifies chapter links, footnotes, and linked color-page caption text as interactive while excluding full-page media", () => {
    const { document } = parseHTML(`<html><body>
      <a href="Section0003.xhtml#illus_02" data-reader-image-page="linked">
        <div class="kuchie" data-reader-image-page-media=""><img src="co2.jpg" /></div>
        <p class="center">定位至文章</p>
      </a>
      <p>正文<a href="#note1" epub:type="noteref">注1</a></p>
      <p id="plain">普通正文</p>
    </body></html>`);
    const img = document.querySelector("img")!;
    const caption = document.querySelector("p.center")!;
    const footnote = document.querySelector('a[href="#note1"]')!;
    const plain = document.getElementById("plain")!;

    expect(isInteractiveChapterTarget(caption)).toBe(true);
    expect(isInteractiveChapterTarget(caption.firstChild)).toBe(true);
    expect(isInteractiveChapterTarget(footnote)).toBe(true);
    expect(isInteractiveChapterTarget(img)).toBe(false);
    expect(isInteractiveChapterTarget(plain)).toBe(false);
  });
});
