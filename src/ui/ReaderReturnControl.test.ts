import { createElement } from "react";
import { describe, expect, it, vi } from "vitest";
import { createReactDomHarness } from "../test/reactDomHarness";
import { ReaderReturnControl } from "./ReaderReturnControl";

describe("reader return control", () => {
  it("names where back/forward go, hides an empty direction, and nothing at all without history", async () => {
    const dom = createReactDomHarness();
    const onBack = vi.fn();
    const onForward = vi.fn();
    const onDismiss = vi.fn();
    const render = (back: string | null, forward: string | null) =>
      dom.render(createElement(ReaderReturnControl, { back, forward, onBack, onForward, onDismiss, placement: "phone", raised: true, aboveSearchNav: true }));
    const buttons = () => [...dom.container.querySelectorAll<HTMLButtonElement>("button:not(.is-dismiss)")];
    try {
      await render("第三章 注释", null);
      expect(buttons().map((b) => b.textContent)).toEqual(["返回 第三章 注释"]);
      expect(dom.container.querySelector(".reader-return.is-phone.is-raised.is-above-search-nav")).not.toBeNull();
      const close = dom.container.querySelector<HTMLButtonElement>(".is-dismiss")!;
      expect(close.getAttribute("aria-label")).toBe("收起返回提示");
      expect(close.title).toBe("收起返回提示");
      await dom.click(close);
      expect(onDismiss).toHaveBeenCalledOnce();
      expect(onBack).not.toHaveBeenCalled();
      await dom.click(buttons()[0]);
      expect(onBack).toHaveBeenCalledTimes(1);

      // After returning: forward appears; a target in the same chapter has no place name.
      await render(null, "");
      expect(buttons().map((b) => b.textContent)).toEqual(["前进"]);
      await dom.click(buttons()[0]);
      expect(onForward).toHaveBeenCalledTimes(1);

      await render("", "第五章");
      expect(buttons().map((b) => b.textContent)).toEqual(["返回", "前进到 第五章"]);

      await render(null, null);
      expect(dom.container.querySelector(".reader-return")).toBeNull();
    } finally {
      await dom.dispose();
    }
  });

  it("tracks one pointer, snaps back on short or cancelled drags, and only suppresses drag clicks", async () => {
    const dom = createReactDomHarness();
    const onDismiss = vi.fn(), onBack = vi.fn(), onInteractionChange = vi.fn();
    try {
      await dom.render(createElement(ReaderReturnControl, {
        back: "", forward: null, onBack, onForward: vi.fn(), onDismiss, onInteractionChange, placement: "desktop",
      }));
      const button = dom.container.querySelector<HTMLButtonElement>(".is-back")!;
      const pill = dom.container.querySelector<HTMLElement>(".reader-return-pill")!;
      const capture = vi.fn();
      dom.define(button, "setPointerCapture", { value: capture });
      const pointer = (type: string, x: number, y: number, pointerId = 1) => dom.dispatch(button,
        Object.assign(new dom.window.Event(type, { bubbles: true }), {
          pointerId, clientX: x, clientY: y, button: 0, pointerType: "touch",
        }));
      await pointer("pointerdown", 0, 0);
      expect(capture).toHaveBeenCalledWith(1);
      expect(onInteractionChange).toHaveBeenLastCalledWith(true);
      await pointer("pointerup", 2, 1);
      await dom.click(button);
      expect(onBack).toHaveBeenCalledTimes(1);
      for (const [x, y, end, dismiss] of [
        [30, 12, "pointerup", false], [64, 0, "pointercancel", false], [0, -40, "pointerup", false],
        [-48, 0, "pointerup", true], [55, 0, "pointerup", true], [0, 36, "pointerup", true],
      ] as const) {
        onDismiss.mockClear();
        await pointer("pointerdown", 0, 0);
        await pointer("pointermove", x, y);
        expect(pill.style.transform).toBe(`translate(${x}px, ${Math.max(y, 0)}px)`);
        await pointer("pointerup", 100, 100, 2); // not the captured contact
        expect(onDismiss).not.toHaveBeenCalled();
        await pointer(end, x, y);
        expect(onDismiss).toHaveBeenCalledTimes(Number(dismiss));
        expect(pill.style.transform).toBeFalsy();
        expect(onInteractionChange).toHaveBeenLastCalledWith(false);
        await dom.dispatch(button, Object.assign(new dom.window.Event("click", { bubbles: true }), { detail: 1 }));
        expect(onBack).toHaveBeenCalledTimes(1);
      }
      await pointer("pointerdown", 0, 0);
      await pointer("pointerup", 0, 0);
      await dom.click(button);
      expect(onBack).toHaveBeenCalledTimes(2);
    } finally { await dom.dispose(); }
  });
});
