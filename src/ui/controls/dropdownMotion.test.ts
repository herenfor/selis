import { createElement, useRef } from "react";
import { afterEach, describe, expect, it, vi } from "vitest";
import { createReactDomHarness } from "../../test/reactDomHarness";
import {
  DropdownBackdrop,
  DROPDOWN_CLOSE_MS,
  DROPDOWN_OPEN_MS,
  useDropdownMorph,
} from "./dropdownMotion";

interface RecordedAnim {
  target: Element;
  frames: Keyframe[];
  options: KeyframeAnimationOptions | undefined;
  startTime: number | null;
  cancelled: boolean;
  finish(): void;
}

function installAnimateMock(root: HTMLElement) {
  const anims: RecordedAnim[] = [];
  const attach = (el: Element) => {
    (el as unknown as { animate: unknown }).animate = (
      frames: Keyframe[],
      options?: KeyframeAnimationOptions,
    ) => {
      let resolve!: () => void;
      const finished = new Promise<void>((ok) => { resolve = ok; });
      const rec: RecordedAnim = {
        target: el,
        frames,
        options,
        startTime: null,
        cancelled: false,
        finish: () => resolve(),
      };
      anims.push(rec);
      return {
        finished,
        timeline: { currentTime: 240.25 },
        get startTime() { return rec.startTime; },
        set startTime(v: number | null) { rec.startTime = v; },
        cancel() { rec.cancelled = true; resolve(); },
      };
    };
  };
  attach(root);
  for (const el of root.querySelectorAll("*")) attach(el);
  return { anims };
}

function DropdownHarness(props: { open: boolean; closing: boolean; openUp?: boolean }) {
  const ref = useRef<HTMLDivElement>(null);
  useDropdownMorph(ref, props);
  return createElement(
    "div",
    { ref, className: "ui-dropdown-surface" },
    createElement(DropdownBackdrop),
    createElement("div", { className: "ui-dropdown-content" }, "Options"),
  );
}

describe("useDropdownMorph (120Hz pure-GPU 3-slice dropdown)", () => {
  afterEach(() => {
    vi.restoreAllMocks();
  });

  it("unfurls downward on open and folds back on close without clip-path or stale startTime backdating", async () => {
    const dom = createReactDomHarness();
    try {
      await dom.render(createElement(DropdownHarness, { open: false, closing: false }));
      const surface = dom.container.querySelector(".ui-dropdown-surface") as HTMLElement;
      surface.getBoundingClientRect = () => ({
        left: 20, top: 60, right: 220, bottom: 260, width: 200, height: 200, x: 20, y: 60, toJSON() { return this; },
      }) as DOMRect;
      const { anims } = installAnimateMock(surface);

      await dom.render(createElement(DropdownHarness, { open: true, closing: false, openUp: false }));

      expect(surface.dataset.dropdownMorphing).toBe("opening");
      expect(anims.length).toBe(5);
      // Zero clip-path and no forced startTime backdating across every animated frame.
      for (const a of anims) {
        expect(a.startTime).toBeNull();
        for (const frame of a.frames) {
          expect(frame).not.toHaveProperty("clipPath");
        }
      }
      const capMid = surface.querySelector(".ui-dropdown-cap-mid")!;
      const capBot = surface.querySelector(".ui-dropdown-cap-bot")!;
      const capTop = surface.querySelector(".ui-dropdown-cap-top")!;
      const content = surface.querySelector(".ui-dropdown-content")!;

      const midAnim = anims.find((a) => a.target === capMid);
      const botAnim = anims.find((a) => a.target === capBot);
      const topAnim = anims.find((a) => a.target === capTop);
      const contentAnim = anims.find((a) => a.target === content);

      expect(midAnim?.options?.duration).toBe(DROPDOWN_OPEN_MS);
      expect(String(midAnim?.frames[0].transform)).toContain("scaleY(");
      expect(botAnim).toBeDefined();
      expect(topAnim).toBeUndefined();
      expect(String(contentAnim?.frames[0].transform)).toContain("translate3d(0, -8px, 0)");

      // Complete open morph → cleans up temporary morph state.
      for (const a of anims) a.finish();
      await new Promise((r) => setTimeout(r, 0));
      expect(surface.dataset.dropdownMorphing).toBeUndefined();

      // Trigger close fold-back.
      anims.length = 0;
      await dom.render(createElement(DropdownHarness, { open: true, closing: true, openUp: false }));
      expect(surface.dataset.dropdownMorphing).toBe("closing");
      expect(anims.length).toBe(5);
      const closeMid = anims.find((a) => a.target === capMid);
      expect(closeMid?.options?.duration).toBe(DROPDOWN_CLOSE_MS);
      expect(closeMid?.frames[0].transform).toBe("scaleY(1)");
      expect(String(closeMid?.frames[1].transform)).toContain("scaleY(");
    } finally {
      await dom.dispose();
    }
  });

  it("mirrors geometry upward when openUp is true (anchors bottom cap, animates top cap)", async () => {
    const dom = createReactDomHarness();
    try {
      await dom.render(createElement(DropdownHarness, { open: false, closing: false, openUp: true }));
      const surface = dom.container.querySelector(".ui-dropdown-surface") as HTMLElement;
      surface.getBoundingClientRect = () => ({
        left: 20, top: 100, right: 220, bottom: 280, width: 200, height: 180, x: 20, y: 100, toJSON() { return this; },
      }) as DOMRect;
      const { anims } = installAnimateMock(surface);

      await dom.render(createElement(DropdownHarness, { open: true, closing: false, openUp: true }));

      const capMid = surface.querySelector(".ui-dropdown-cap-mid") as HTMLElement;
      const capTop = surface.querySelector(".ui-dropdown-cap-top")!;
      const capBot = surface.querySelector(".ui-dropdown-cap-bot")!;
      const content = surface.querySelector(".ui-dropdown-content")!;

      expect(capMid.style.transformOrigin).toBe("bottom center");
      expect(anims.find((a) => a.target === capTop)).toBeDefined();
      expect(anims.find((a) => a.target === capBot)).toBeUndefined();
      const contentAnim = anims.find((a) => a.target === content);
      expect(String(contentAnim?.frames[0].transform)).toContain("translate3d(0, 8px, 0)");
    } finally {
      await dom.dispose();
    }
  });

  it("performs zero backdrop layout reads after mutating data-dropdown-morphing", async () => {
    const dom = createReactDomHarness();
    try {
      await dom.render(createElement(DropdownHarness, { open: false, closing: false }));
      const surface = dom.container.querySelector(".ui-dropdown-surface") as HTMLElement;
      const backdrop = surface.querySelector(".ui-dropdown-backdrop") as HTMLElement;
      const backdropRead = vi.fn(() => ({
        left: 0, top: 0, right: 200, bottom: 200, width: 200, height: 200, x: 0, y: 0, toJSON() { return this; },
      }) as DOMRect);
      backdrop.getBoundingClientRect = backdropRead;
      surface.getBoundingClientRect = () => ({
        left: 20, top: 60, right: 220, bottom: 260, width: 200, height: 200, x: 20, y: 60, toJSON() { return this; },
      }) as DOMRect;
      installAnimateMock(surface);

      await dom.render(createElement(DropdownHarness, { open: true, closing: false, openUp: false }));
      expect(surface.dataset.dropdownMorphing).toBe("opening");
      expect(backdropRead).not.toHaveBeenCalled();
    } finally {
      await dom.dispose();
    }
  });
});
