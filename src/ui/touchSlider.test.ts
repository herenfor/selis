import { describe, expect, it, vi } from "vitest";
import { classifySliderGesture, sliderDragValue } from "./TouchSlider";
import { readerTextBox, textBoxFromApplied } from "./readerPageBox";
import { ChapterPaginator } from "../render/paginator";

describe("touch slider", () => {
  it("waits inside the slop, then a sideways move drags and a vertical one scrolls", () => {
    expect(classifySliderGesture(5, 3)).toBe("pending");
    expect(classifySliderGesture(12, 4)).toBe("drag");
    expect(classifySliderGesture(-12, 2)).toBe("drag");
    expect(classifySliderGesture(4, 12)).toBe("scroll");
    // A diagonal swipe is a scroll, not a value change.
    expect(classifySliderGesture(10, 10)).toBe("scroll");
  });

  it("moves by the finger's travel from the starting value, on the step grid", () => {
    expect(sliderDragValue(5, 0, 200, 0, 12, 1)).toBe(5);
    expect(sliderDragValue(5, 50, 200, 0, 12, 1)).toBe(8);
    expect(sliderDragValue(5, -500, 200, 0, 12, 1)).toBe(0);
    expect(sliderDragValue(50, 10, 200, 0, 100, 5)).toBe(55);
  });
});

describe("margin guide box", () => {
  it("中断补修：翻页窗口负边距不污染已发布的版心，重新排版则采用新值", () => {
    const restingInsets = { left: 20, right: 20, top: 42, bottom: 34 };
    const motionStyle = vi.fn(() => ({ marginLeft: "-780px", paddingLeft: "20px" }));
    const viewer = { getBoundingClientRect: () => ({ top: 0, height: 844 }) };
    const frame = {
      getBoundingClientRect: () => ({ left: 0, right: 390, top: 0, width: 390, height: 844 }),
      ownerDocument: { defaultView: { getComputedStyle: () => ({ visibility: "visible" }) } },
      contentDocument: { getElementById: () => viewer, defaultView: { getComputedStyle: motionStyle } },
    };
    const root = { querySelector: () => ({ querySelectorAll: () => [frame] }) } as unknown as ParentNode;
    const paginator = Object.create(ChapterPaginator.prototype);
    Object.assign(paginator, {
      settings: { readingMode: "paginated" }, metrics: { pageCount: 10, currentPage: 3 },
      textInsets: restingInsets,
    });
    const snapshot = () => (paginator as unknown as { readyState(empty: boolean): { textInsets: typeof restingInsets } }).readyState(false);
    expect(readerTextBox(snapshot().textInsets, root)).toEqual({ left: 20, top: 42, right: 370, bottom: 810 });
    expect(motionStyle).not.toHaveBeenCalled();
    Object.assign(paginator, { textInsets: { ...restingInsets, left: 32 } });
    expect(readerTextBox(snapshot().textInsets, root)?.left).toBe(32);
    expect(readerTextBox(undefined, root)).toBeNull();
  });

  it("comes from the applied insets, automatic sides included, never from guessed zeros", () => {
    // Only left was set (20); the paginator applied automatic top 42, bottom 34, right 20.
    const box = textBoxFromApplied({ left: 0, right: 390, top: 0 }, 0, 844, { left: 20, right: 20, top: 42, bottom: 34 })!;
    expect([box.left, box.top, box.right, box.bottom]).toEqual([20, 42, 370, 810]);
    expect(textBoxFromApplied({ left: 0, right: 30, top: 0 }, 0, 100, { left: 20, right: 20, top: 0, bottom: 0 })).toBeNull();
  });
});

describe("touch slider look", () => {
  it("marks the unset follow-the-book stop, so it never reads as the minimum", async () => {
    const { createElement } = await import("react");
    const { renderToStaticMarkup } = await import("react-dom/server");
    const { TouchSlider } = await import("./TouchSlider");
    const props = { min: 0, max: 5, step: 1, value: 0, onChange: vi.fn(), label: "字重", valueText: "跟随书籍" };
    expect(renderToStaticMarkup(createElement(TouchSlider, { ...props, auto: true }))).toContain("data-auto");
    expect(renderToStaticMarkup(createElement(TouchSlider, props))).not.toContain("data-auto");
  });

  it("coalesces rapid pointermove bursts to at most one trailing rAF emission per frame and flushes synchronously on pointerup", async () => {
    vi.useFakeTimers();
    const { createElement } = await import("react");
    const { createReactDomHarness } = await import("../test/reactDomHarness");
    const { TouchSlider } = await import("./TouchSlider");
    const dom = createReactDomHarness({ animationFrames: 16 });
    const onChange = vi.fn();
    const pointer = (type: string, x: number, y = 10) =>
      Object.assign(new dom.window.Event(type, { bubbles: true, cancelable: true }), {
        pointerId: 5,
        pointerType: "touch",
        button: 0,
        clientX: x,
        clientY: y,
      });
    try {
      await dom.render(
        createElement(TouchSlider, {
          min: 0,
          max: 100,
          step: 1,
          value: 50,
          onChange,
          label: "字号",
          valueText: "50",
        }),
      );
      const slider = dom.container.querySelector('[role="slider"]') as HTMLElement;
      dom.rect(slider, { width: 228, height: 40 }); // trackWidth = 228 - 2*14 = 200 (2px per step)

      await dom.dispatch(slider, pointer("pointerdown", 100));
      // Cross drag slop: startX resets to 120 with value still 50 (no change yet).
      await dom.dispatch(slider, pointer("pointermove", 120));
      expect(onChange).not.toHaveBeenCalled();

      // Leading edge emits immediately on first changed value, then coalesces same-frame bursts.
      await dom.dispatch(slider, pointer("pointermove", 122));
      expect(onChange).toHaveBeenCalledTimes(1);
      expect(onChange).toHaveBeenLastCalledWith(51);

      await dom.dispatch(slider, pointer("pointermove", 124));
      await dom.dispatch(slider, pointer("pointermove", 130));
      await dom.dispatch(slider, pointer("pointermove", 140));
      expect(onChange).toHaveBeenCalledTimes(1);

      // Next animation frame flushes only the latest coalesced value (60).
      await dom.run(() => { vi.advanceTimersByTime(16); });
      expect(onChange).toHaveBeenCalledTimes(2);
      expect(onChange).toHaveBeenLastCalledWith(60);

      // Second burst in the next frame followed by pointerup flushes synchronously on release.
      await dom.dispatch(slider, pointer("pointermove", 144));
      await dom.dispatch(slider, pointer("pointermove", 150));
      await dom.dispatch(slider, pointer("pointermove", 160));
      expect(onChange).toHaveBeenCalledTimes(2);

      await dom.dispatch(slider, pointer("pointerup", 160));
      expect(onChange).toHaveBeenCalledTimes(3);
      expect(onChange).toHaveBeenLastCalledWith(70);

      // Pending rAF was cancelled on pointerup; advancing time emits nothing more.
      await dom.run(() => { vi.advanceTimersByTime(64); });
      expect(onChange).toHaveBeenCalledTimes(3);
    } finally {
      await dom.dispose();
      vi.useRealTimers();
    }
  });
});
