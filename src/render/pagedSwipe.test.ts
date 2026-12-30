import { describe, expect, it, vi } from "vitest";
import { parseHTML } from "linkedom";
import { installPagedSwipe } from "./pagedSwipe";

function setup(host = false) {
  const { document } = parseHTML(`<html><body><main id="surface">
    <p id="text">普通正文</p>
    <a id="link" href="#x">链接</a>
    <button id="button">按钮</button>
    <img id="image" src="cover.jpg" />
    <svg id="svg-image"><image href="cover.jpg" /></svg>
  </main></body></html>`);
  const text = document.getElementById("text")!;
  const link = document.getElementById("link")!;
  const button = document.getElementById("button")!;
  const onNext = vi.fn();
  const onPrev = vi.fn();
  const onPreview = vi.fn();
  const surface = host ? document.getElementById("surface")! : document.documentElement;
  // linkedom omits this standard CSSOM method; real WebViews provide it.
  Object.defineProperty(Object.getPrototypeOf(surface.style), "getPropertyPriority", {
    value: () => "", configurable: true,
  });
  const cleanup = installPagedSwipe(host ? surface : document, {
    onNext,
    onPrev,
    onPreview,
    shouldIgnore: () => false,
  });
  const touchEvent = (type: "touchstart" | "touchmove" | "touchend" | "touchcancel", x: number, y: number, target: Element = text, screen = { x, y }) => {
    const event = new (document.defaultView as any).Event(type, { bubbles: true, cancelable: true });
    const touch = { clientX: x, clientY: y, screenX: screen.x, screenY: screen.y };
    Object.defineProperty(event, "touches", { value: type === "touchend" || type === "touchcancel" ? [] : [touch] });
    Object.defineProperty(event, "changedTouches", { value: [touch] });
    target.dispatchEvent(event);
    return event;
  };
  return { document, surface, text, link, button, onNext, onPrev, onPreview, cleanup, touchEvent };
}

describe("paged swipe input", () => {
  it("tracks the mouse corner in two dimensions and releases the gesture if capture is lost", () => {
    const f = setup(true);
    f.cleanup();
    const { document, text, surface, onNext, onPrev, onPreview } = f;
    surface.getBoundingClientRect = () => ({ left: 10, top: 20, width: 800, height: 600 }) as DOMRect;
    const onPointerHint = vi.fn();
    const onGestureEnd = vi.fn();
    const cleanup = installPagedSwipe(surface, {
      mouseEdges: () => true, onPointerHint, onNext, onPrev, onPreview, onGestureEnd, shouldIgnore: () => false,
    });
    const pointer = (type: string, x: number, y: number) => {
      const event = new document.defaultView!.Event(type, { bubbles: true, cancelable: true });
      text.dispatchEvent(Object.assign(event, {
        clientX: x, clientY: y, pointerType: "mouse", pointerId: 1, button: 0, buttons: 1,
      }));
    };
    pointer("pointerdown", 410, 50);
    pointer("pointermove", 350, 50);
    expect(onPointerHint).not.toHaveBeenCalled();
    pointer("pointerdown", 800, 50);
    pointer("pointermove", 690, 110);
    expect(onPointerHint).toHaveBeenLastCalledWith(.05, .15);
    pointer("pointermove", 690, 320);
    expect(onPointerHint).toHaveBeenLastCalledWith(.05, .5);
    pointer("lostpointercapture", 690, 320);
    pointer("pointerup", 690, 320);
    expect(onGestureEnd).toHaveBeenCalledOnce();
    expect(onNext).not.toHaveBeenCalled();
    pointer("pointerdown", 800, 590);
    pointer("pointermove", 690, 560);
    pointer("pointerup", 600, 530);
    expect(onPointerHint).toHaveBeenLastCalledWith(.95, .85);
    expect(onNext).toHaveBeenCalledOnce();
    cleanup();
  });

  it("cleans up a mouse-edge press when pointer leaves documentElement before crossing drag slop or releases on window", () => {
    const f = setup(true);
    f.cleanup();
    const { document, text, surface, onNext, onPrev, onPreview } = f;
    surface.getBoundingClientRect = () => ({ left: 10, top: 20, width: 800, height: 600 }) as DOMRect;
    const onGestureEnd = vi.fn();
    const cleanup = installPagedSwipe(surface, {
      mouseEdges: () => true, onNext, onPrev, onPreview, onGestureEnd, shouldIgnore: () => false,
    });
    const dispatch = (target: EventTarget, type: string, x: number, y: number) => {
      const event = new document.defaultView!.Event(type, { bubbles: type !== "pointerleave", cancelable: true });
      target.dispatchEvent(Object.assign(event, {
        clientX: x, clientY: y, pointerType: "mouse", pointerId: 1, button: 0, buttons: 1,
      }));
      return event;
    };
    // 1) Press on right edge, move < 5px (no pointer capture yet), leave documentElement -> must cancel cleanly.
    dispatch(text, "pointerdown", 800, 100);
    dispatch(text, "pointermove", 798, 100);
    dispatch(document.documentElement, "pointerleave", 820, 100);
    expect(onGestureEnd).toHaveBeenCalledTimes(1);
    const mousedown = dispatch(text, "mousedown", 400, 100);
    expect(mousedown.defaultPrevented).toBe(false);

    // 2) Press on right edge, release on window (outside surface) -> must clean up without sticking.
    dispatch(text, "pointerdown", 800, 100);
    dispatch(document.defaultView!, "pointerup", 820, 100);
    expect(onGestureEnd).toHaveBeenCalledTimes(2);
    const mousedown2 = dispatch(text, "mousedown", 400, 100);
    expect(mousedown2.defaultPrevented).toBe(false);
    cleanup();
  });

  it("delivers pointer hint before onNext and calls onGestureEnd after onNext on a coalesced flick", () => {
    const f = setup(true);
    f.cleanup();
    const { document, text, surface } = f;
    surface.getBoundingClientRect = () => ({ left: 0, top: 0, width: 800, height: 600 }) as DOMRect;
    let clock = 0;
    const order: string[] = [];
    const cleanup = installPagedSwipe(surface, {
      onPointerHint: () => order.push("hint"),
      onNext: () => order.push("next"),
      onPrev: () => order.push("prev"),
      onGestureStart: () => order.push("start"),
      onGestureEnd: () => order.push("end"),
      shouldIgnore: () => false,
      now: () => clock,
    });
    const fire = (type: string, x: number, y: number, dt = 0) => {
      clock += dt;
      const event = new document.defaultView!.Event(type, { bubbles: true, cancelable: true });
      const pt = { clientX: x, clientY: y, screenX: x, screenY: y };
      Object.defineProperty(event, "touches", { value: type === "touchend" ? [] : [pt] });
      Object.defineProperty(event, "changedTouches", { value: [pt] });
      text.dispatchEvent(event);
    };
    fire("touchstart", 300, 150, 0);
    fire("touchend", 260, 150, 15);
    expect(order).toEqual(["start", "hint", "next", "end"]);
    cleanup();
  });

  it("commits one next step after a qualifying left swipe", () => {
    const { onNext, onPrev, touchEvent } = setup();
    touchEvent("touchstart", 300, 200);
    touchEvent("touchmove", 250, 202);
    touchEvent("touchmove", 180, 204);
    touchEvent("touchend", 180, 204);
    expect(onNext).toHaveBeenCalledTimes(1);
    expect(onPrev).not.toHaveBeenCalled();
  });

  it("commits one previous step after a qualifying right swipe", () => {
    const { onNext, onPrev, touchEvent } = setup();
    touchEvent("touchstart", 100, 200);
    touchEvent("touchmove", 160, 202);
    touchEvent("touchend", 200, 203);
    expect(onPrev).toHaveBeenCalledTimes(1);
    expect(onNext).not.toHaveBeenCalled();
  });

  it("cancels a candidate when a second finger joins", () => {
    const { document, text, onNext, onPrev, touchEvent } = setup();
    touchEvent("touchstart", 300, 200);
    const event = new (document.defaultView as any).Event("touchmove", { bubbles: true, cancelable: true });
    Object.defineProperty(event, "touches", { value: [{ clientX: 260, clientY: 200 }, { clientX: 340, clientY: 200 }] });
    Object.defineProperty(event, "changedTouches", { value: [{ clientX: 340, clientY: 200 }] });
    text.dispatchEvent(event);
    touchEvent("touchend", 200, 200);
    expect(onNext).not.toHaveBeenCalled();
    expect(onPrev).not.toHaveBeenCalled();
  });

  it("cancels a candidate when the gesture is primarily vertical", () => {
    const { onNext, onPrev, touchEvent } = setup();
    touchEvent("touchstart", 300, 100);
    touchEvent("touchmove", 280, 220);
    touchEvent("touchend", 280, 220);
    expect(onNext).not.toHaveBeenCalled();
    expect(onPrev).not.toHaveBeenCalled();
  });

  it("does not start from an interactive target", () => {
    const { onNext, touchEvent, button } = setup();
    touchEvent("touchstart", 300, 200, button);
    touchEvent("touchmove", 200, 200, button);
    touchEvent("touchend", 200, 200, button);
    expect(onNext).not.toHaveBeenCalled();
  });

  it.each(["image", "svg-image", "link"])("accepts a swipe on %s and suppresses its activation click", (id) => {
    const { document, onNext, onPrev, touchEvent } = setup();
    const image = document.getElementById(id)!;
    const activate = vi.fn();
    document.addEventListener("click", activate, true);
    touchEvent("touchstart", 300, 200, image);
    touchEvent("touchmove", 200, 200, image);
    touchEvent("touchend", 180, 202, image);
    expect(onNext).toHaveBeenCalledTimes(1);
    expect(onPrev).not.toHaveBeenCalled();
    const click = new (document.defaultView as any).Event("click", { bubbles: true, cancelable: true });
    image.dispatchEvent(click);
    expect(click.defaultPrevented).toBe(true);
    expect(activate).not.toHaveBeenCalled();
  });

  it("keeps image taps available to open the image viewer", () => {
    const { document, onNext, onPrev, touchEvent } = setup();
    const image = document.getElementById("image")!;
    const activate = vi.fn();
    document.addEventListener("click", activate, true);
    touchEvent("touchstart", 300, 200, image);
    touchEvent("touchend", 300, 200, image);
    const click = new (document.defaultView as any).Event("click", { bubbles: true, cancelable: true });
    image.dispatchEvent(click);
    expect(click.defaultPrevented).toBe(false);
    expect(activate).toHaveBeenCalledTimes(1);
    expect(onNext).not.toHaveBeenCalled();
    expect(onPrev).not.toHaveBeenCalled();
  });

  it("shows tapered feedback before committing and clears it on a short drag", () => {
    const { onNext, onPreview, touchEvent } = setup();
    touchEvent("touchstart", 300, 200);
    touchEvent("touchmove", 288, 202);
    expect(onPreview).toHaveBeenLastCalledWith(-9.6);
    expect(onNext).not.toHaveBeenCalled();
    touchEvent("touchend", 288, 202);
    expect(onPreview).toHaveBeenLastCalledWith(null, expect.any(Number));
    expect(onNext).not.toHaveBeenCalled();
  });

  it("emits non-zero preview on the exact 4px intent frame, tapers smoothly to 1:1 by 24px, and reverses continuously across 0", () => {
    const { onPreview, touchEvent } = setup();
    touchEvent("touchstart", 300, 200);
    // Exact 4px lock frame: guaranteed |previewDx| >= 1 (never 0) so frame-1 motion is never dropped.
    touchEvent("touchmove", 296, 200);
    expect(onPreview).toHaveBeenLastCalledWith(-1);
    // Smooth linear taper over [4, 24).
    touchEvent("touchmove", 295, 200);
    expect(onPreview).toHaveBeenLastCalledWith(expect.closeTo(-1.2, 6));
    touchEvent("touchmove", 291, 200);
    expect(onPreview).toHaveBeenLastCalledWith(-6);
    // Exact 1:1 physical finger position at and beyond 24px.
    touchEvent("touchmove", 276, 200);
    expect(onPreview).toHaveBeenLastCalledWith(-24);
    touchEvent("touchmove", 250, 200);
    expect(onPreview).toHaveBeenLastCalledWith(-50);
    // Continuous monotonic reversal back across 0 without jumping backwards.
    touchEvent("touchmove", 296, 200);
    expect(onPreview).toHaveBeenLastCalledWith(-1);
    touchEvent("touchmove", 298, 200);
    expect(onPreview).toHaveBeenLastCalledWith(-0.5);
    touchEvent("touchmove", 300, 200);
    expect(onPreview).toHaveBeenLastCalledWith(0);
    touchEvent("touchmove", 305, 200);
    expect(onPreview).toHaveBeenLastCalledWith(5);
    touchEvent("touchend", 305, 200);
  });

  it("does not commit when the finger drags out and then back toward the start", () => {
    const { onNext, onPreview, touchEvent } = setup();
    touchEvent("touchstart", 300, 200);
    touchEvent("touchmove", 200, 202);
    touchEvent("touchmove", 120, 203);
    touchEvent("touchmove", 260, 203);
    touchEvent("touchend", 260, 203);
    expect(onNext).not.toHaveBeenCalled();
    expect(onPreview).toHaveBeenLastCalledWith(null, expect.any(Number));
  });

  it("keeps an acquired horizontal drag across its origin until the finger lifts", () => {
    const { onNext, onPrev, onPreview, touchEvent } = setup();
    touchEvent("touchstart", 300, 200);
    touchEvent("touchmove", 220, 202); // 横向手势已成立（|rawDx|=80 >= 24 → 1:1 previewDx=-80）
    touchEvent("touchmove", 299, 215); // rawDx=-1 → previewDx=-0.25，少量纵移不能取消已成立的横拖
    expect(onPreview).toHaveBeenLastCalledWith(-0.25);
    touchEvent("touchmove", 340, 216); // 同一根手指仍能反向拖（rawDx=+40 → previewDx=+40）
    expect(onPreview).toHaveBeenLastCalledWith(40);
    expect(onPreview.mock.calls.some(([dx]) => dx === null)).toBe(false);
    touchEvent("touchend", 340, 216);
    expect(onPreview).toHaveBeenLastCalledWith(null, expect.any(Number));
    expect(onNext).not.toHaveBeenCalled();
    expect(onPrev).toHaveBeenCalledTimes(1); // 抬手后仍按最终方向决定，不能在中途取消
  });

  it("accepts a qualifying final displacement even when moves were coalesced", () => {
    const { onNext, touchEvent } = setup();
    touchEvent("touchstart", 300, 200);
    touchEvent("touchmove", 288, 202);
    touchEvent("touchend", 270, 203);
    expect(onNext).toHaveBeenCalledTimes(1);
  });

  it("uses screen displacement when the preview moves the iframe viewport", () => {
    const { text, onNext, onPreview, touchEvent } = setup();
    touchEvent("touchstart", 100, 100, text, { x: 300, y: 200 });
    touchEvent("touchmove", 100, 100, text, { x: 270, y: 202 });
    expect(onPreview).toHaveBeenLastCalledWith(-30);
    touchEvent("touchend", 100, 100, text, { x: 260, y: 202 });
    expect(onNext).toHaveBeenCalledTimes(1);
  });

  it("accepts swipes on the host reading surface and restores its touch action", () => {
    const { surface, onNext, cleanup, touchEvent } = setup(true);
    expect(surface.style.getPropertyValue("touch-action")).toBe("pan-y pinch-zoom");
    touchEvent("touchstart", 300, 200, surface);
    touchEvent("touchmove", 200, 200, surface);
    touchEvent("touchend", 200, 200, surface);
    expect(onNext).toHaveBeenCalledTimes(1);
    cleanup();
    expect(surface.style.getPropertyValue("touch-action")).toBe("");
  });

  it("removes document listeners when the controller is cleaned up", () => {
    const { cleanup, onNext, touchEvent } = setup();
    cleanup();
    touchEvent("touchstart", 300, 200);
    touchEvent("touchmove", 200, 200);
    touchEvent("touchend", 200, 200);
    expect(onNext).not.toHaveBeenCalled();
  });

  it("restores selection/cancel safety after touchcancel", () => {
    const { onNext, touchEvent } = setup();
    touchEvent("touchstart", 300, 200);
    touchEvent("touchmove", 200, 200);
    touchEvent("touchcancel", 200, 200);
    touchEvent("touchend", 200, 200);
    expect(onNext).not.toHaveBeenCalled();
  });

  it("keeps a single-finger swipe when Android WebView sends touch pointercancel before touch events end", () => {
    const { document, text, onNext, onPrev, touchEvent } = setup();
    touchEvent("touchstart", 300, 200);
    touchEvent("touchmove", 200, 200);
    const cancel = new (document.defaultView as any).Event("pointercancel", { bubbles: true, cancelable: true });
    Object.defineProperty(cancel, "pointerType", { value: "touch" });
    text.dispatchEvent(cancel);
    touchEvent("touchend", 180, 202);
    expect(onNext).toHaveBeenCalledTimes(1);
    expect(onPrev).not.toHaveBeenCalled();
  });

  it("suppresses only the click immediately following a committed swipe", () => {
    const { document, onNext, touchEvent, text } = setup();
    touchEvent("touchstart", 300, 200);
    touchEvent("touchmove", 200, 200);
    touchEvent("touchend", 200, 200);
    expect(onNext).toHaveBeenCalledTimes(1);

    const suppressible = new (document.defaultView as any).Event("click", { bubbles: true, cancelable: true });
    text.dispatchEvent(suppressible);
    expect(suppressible.defaultPrevented).toBe(true);

    // A new real touch starts a new gesture; its click must not be swallowed.
    touchEvent("touchstart", 300, 200);
    touchEvent("touchend", 300, 200);
    const nextClick = new (document.defaultView as any).Event("click", { bubbles: true, cancelable: true });
    text.dispatchEvent(nextClick);
    expect(nextClick.defaultPrevented).toBe(false);
  });

  it("invokes onCommitPreview instead of onPreview(null) on a qualifying release so cold cross-chapter handoff never snaps back", () => {
    const { document } = parseHTML(`<html><body><p id="text">正文</p></body></html>`);
    const text = document.getElementById("text")!;
    Object.defineProperty(Object.getPrototypeOf(document.documentElement.style), "getPropertyPriority", {
      value: () => "", configurable: true,
    });
    const order: string[] = [];
    const onPreview = vi.fn((dx: number | null) => order.push(`preview:${dx}`));
    const onCommitPreview = vi.fn((dx: number) => order.push(`commit:${dx}`));
    const onNext = vi.fn(() => order.push("next"));
    installPagedSwipe(document, {
      onNext,
      onPrev: vi.fn(),
      onPreview,
      onCommitPreview,
      shouldIgnore: () => false,
    });
    const dispatch = (type: string, x: number, y: number) => {
      const event = new (document.defaultView as any).Event(type, { bubbles: true, cancelable: true });
      const pt = { clientX: x, clientY: y, screenX: x, screenY: y };
      Object.defineProperty(event, "touches", { value: type === "touchend" ? [] : [pt] });
      Object.defineProperty(event, "changedTouches", { value: [pt] });
      text.dispatchEvent(event);
    };

    dispatch("touchstart", 300, 200);
    dispatch("touchmove", 240, 200);
    dispatch("touchend", 220, 200);
    expect(onCommitPreview).toHaveBeenCalledExactlyOnceWith(-80, expect.any(Number));
    expect(onPreview).not.toHaveBeenCalledWith(null);
    expect(order).toEqual(["preview:-60", "commit:-80", "next"]);

    // Short drag still clears preview cleanly via onPreview(null, velocity).
    order.length = 0;
    onCommitPreview.mockClear();
    dispatch("touchstart", 300, 200);
    dispatch("touchmove", 288, 200);
    dispatch("touchend", 288, 200);
    expect(onCommitPreview).not.toHaveBeenCalled();
    expect(onPreview).toHaveBeenLastCalledWith(null, expect.any(Number));
  });

  it("P1-01: does not re-check HORIZONTAL_RATIO on touchend after locking horizontal (fixes one-hand thumb arc)", () => {
    const { onNext, onPrev, touchEvent } = setup();
    touchEvent("touchstart", 300, 400);
    // Initial move crosses 8px deadzone horizontally and locks horizontal drag.
    touchEvent("touchmove", 280, 402);
    // Thumb sweeps in an arc: dx=-80, dy=+110 (|dx| < |dy| * 1.2) — must still commit!
    touchEvent("touchmove", 250, 455);
    touchEvent("touchmove", 220, 510);
    touchEvent("touchend", 220, 510);
    expect(onNext).toHaveBeenCalledTimes(1);
    expect(onPrev).not.toHaveBeenCalled();
  });

  it("P1-01: subtracts 8px deadzone so first preview frame starts smoothly from ~0px, and supports fast flick + reverse-flick cancel", () => {
    const { document } = parseHTML(`<html><body><p id="text">正文</p></body></html>`);
    const text = document.getElementById("text")!;
    Object.defineProperty(Object.getPrototypeOf(document.documentElement.style), "getPropertyPriority", {
      value: () => "", configurable: true,
    });
    let clock = 0;
    const onNext = vi.fn();
    const onPrev = vi.fn();
    const onPreview = vi.fn();
    installPagedSwipe(document, {
      onNext,
      onPrev,
      onPreview,
      shouldIgnore: () => false,
      now: () => clock,
    });
    const fire = (type: string, x: number, y: number, dt = 0) => {
      clock += dt;
      const event = new (document.defaultView as any).Event(type, { bubbles: true, cancelable: true });
      const pt = { clientX: x, clientY: y, screenX: x, screenY: y };
      Object.defineProperty(event, "touches", { value: type === "touchend" ? [] : [pt] });
      Object.defineProperty(event, "changedTouches", { value: [pt] });
      text.dispatchEvent(event);
    };

    // 1) Deadzone taper over [4, 24): rawDx = -9px → t = 0.25 → previewDx = -6px (no abrupt jump!)
    //    Fast flick below 24px distance threshold (rawDx = -18px in 18ms → -1.0 px/ms) commits!
    fire("touchstart", 300, 200, 0);
    fire("touchmove", 291, 200, 9);
    expect(onPreview).toHaveBeenLastCalledWith(-6);
    fire("touchend", 282, 200, 9);
    expect(onNext).toHaveBeenCalledTimes(1);
    expect(onPreview).toHaveBeenLastCalledWith(null, -1);

    // 2) Reverse flick cancels even when rawDx=-60 (>=24) and reversal=30 (<48)
    onNext.mockClear();
    onPreview.mockClear();
    fire("touchstart", 300, 200, 100);
    fire("touchmove", 210, 200, 20); // rawDx=-90
    fire("touchmove", 225, 200, 10); // moving back right at +1.5 px/ms
    fire("touchend", 240, 200, 10);  // rawDx=-60, velocity=+1.5 px/ms opposite to left
    expect(onNext).not.toHaveBeenCalled();
    expect(onPrev).not.toHaveBeenCalled();
    expect(onPreview).toHaveBeenLastCalledWith(null, expect.closeTo(1.5, 2));

    // 3) Stationary Android ACTION_UP lift (same x within 10ms) preserves true move velocity (-2.0 px/ms)
    onNext.mockClear();
    onPreview.mockClear();
    fire("touchstart", 300, 200, 100);
    fire("touchmove", 284, 200, 8);
    fire("touchmove", 268, 200, 8);
    fire("touchmove", 252, 200, 8);
    fire("touchend", 252, 200, 10); // duplicate lift coordinate 10ms after last touchmove
    expect(onNext).toHaveBeenCalledTimes(1);
    expect(onPreview).toHaveBeenLastCalledWith(null, expect.closeTo(-2.0, 2));
  });

  it("同目标同时安装 pagedSwipe 与 plainTap 时，快速轻拂只翻页不触发轻点，且远端鼠标点击不被 700ms 误吞", async () => {
    const { installPlainTap } = await import("./plainTap");
    const { document } = parseHTML(`<html><body><p id="text">正文</p></body></html>`);
    const text = document.getElementById("text")!;
    Object.defineProperty(Object.getPrototypeOf(document.documentElement.style), "getPropertyPriority", {
      value: () => "", configurable: true,
    });
    let clock = 0;
    const onNext = vi.fn();
    const onPrev = vi.fn();
    const onTap = vi.fn();
    installPagedSwipe(document, { onNext, onPrev, shouldIgnore: () => false, now: () => clock });
    installPlainTap(document, { onTap });

    const fireTouch = (type: string, x: number, y: number, dt = 0) => {
      clock += dt;
      const event = new (document.defaultView as any).Event(type, { bubbles: true, cancelable: true });
      const pt = { clientX: x, clientY: y, screenX: x, screenY: y };
      Object.defineProperty(event, "touches", { value: type === "touchend" ? [] : [pt] });
      Object.defineProperty(event, "changedTouches", { value: [pt] });
      text.dispatchEvent(event);
    };

    // 1) 10px 轻拂（<= MOVE_TOLERANCE_PX）：不构成翻页，也不双触发
    fireTouch("touchstart", 100, 100, 0);
    fireTouch("touchend", 90, 100, 15);
    expect(onNext).toHaveBeenCalledTimes(0);

    // 2) 14px 快速轻拂：翻页 1 次、轻点严格 0 次（即使无中间 touchmove）
    onTap.mockClear();
    fireTouch("touchstart", 200, 100, 100);
    fireTouch("touchend", 186, 100, 15);
    expect(onNext).toHaveBeenCalledTimes(1);
    expect(onTap).toHaveBeenCalledTimes(0);

    // 3) 翻页后二合一设备在远处（400, 300）真实鼠标点击不被抑制窗吞掉
    const farClick = new (document.defaultView as any).Event("click", { bubbles: true, cancelable: true });
    Object.assign(farClick, { clientX: 400, clientY: 300, pointerType: "mouse" });
    text.dispatchEvent(farClick);
    expect(farClick.defaultPrevented).toBe(false);

    // 4) 同坐标（186, 100）兼容点击仍被拦截，防止翻页误激活链接
    const nearClick = new (document.defaultView as any).Event("click", { bubbles: true, cancelable: true });
    Object.assign(nearClick, { clientX: 186, clientY: 100 });
    text.dispatchEvent(nearClick);
    expect(nearClick.defaultPrevented).toBe(true);
  });
});

describe("paged swipe handing over to native scroll-snap", () => {
  function nativeSetup(canScroll: (direction: 1 | -1) => boolean) {
    const { document } = parseHTML(`<html><body><p id="text">正文</p></body></html>`);
    const text = document.getElementById("text")!;
    Object.defineProperty(Object.getPrototypeOf(document.documentElement.style), "getPropertyPriority", {
      value: () => "", configurable: true,
    });
    const calls: string[] = [];
    const onNext = vi.fn();
    const onPrev = vi.fn();
    const onPreview = vi.fn();
    installPagedSwipe(document, {
      onNext,
      onPrev,
      onPreview,
      shouldIgnore: () => false,
      onGestureStart: () => calls.push("start"),
      onGestureEnd: () => calls.push("end"),
      nativeScroll: (direction) => {
        calls.push(`ask:${direction}`);
        return canScroll(direction);
      },
    });
    const touch = (type: "touchstart" | "touchmove" | "touchend", x: number, y = 200) => {
      const event = new (document.defaultView as any).Event(type, { bubbles: true, cancelable: true });
      const point = { clientX: x, clientY: y, screenX: x, screenY: y };
      Object.defineProperty(event, "touches", { value: type === "touchend" ? [] : [point] });
      Object.defineProperty(event, "changedTouches", { value: [point] });
      text.dispatchEvent(event);
      return event;
    };
    return { calls, onNext, onPrev, onPreview, touch };
  }

  it("leaves an in-chapter swipe to the browser: no preventDefault, preview or page turn", () => {
    const { calls, onNext, onPreview, touch } = nativeSetup(() => true);
    touch("touchstart", 300);
    const move = touch("touchmove", 250);
    touch("touchmove", 150);
    touch("touchend", 150);
    expect(move.defaultPrevented).toBe(false);
    expect(onPreview).not.toHaveBeenCalledWith(expect.any(Number));
    expect(onNext).not.toHaveBeenCalled();
    expect(calls).toEqual(["start", "ask:1", "end"]);
  });

  it("keeps the JS chapter-edge swipe when the browser cannot scroll that way", () => {
    const { onNext, onPreview, touch } = nativeSetup(() => false);
    touch("touchstart", 300);
    const move = touch("touchmove", 250);
    touch("touchend", 180);
    expect(move.defaultPrevented).toBe(true);
    expect(onPreview).toHaveBeenCalledWith(-50);
    expect(onNext).toHaveBeenCalledTimes(1);
  });

  it("decides once per gesture from the first horizontal intent", () => {
    const { calls, touch } = nativeSetup((direction) => direction === -1);
    touch("touchstart", 100);
    touch("touchmove", 150);
    touch("touchmove", 60);
    touch("touchend", 60);
    expect(calls.filter((call) => call.startsWith("ask"))).toEqual(["ask:-1"]);
  });
});

describe("paged swipe while the host ignores input", () => {
  it("blocks the native pan when native scrolling is available but the host is not ready", () => {
    const { document } = parseHTML(`<html><body><p id="text">正文</p></body></html>`);
    const text = document.getElementById("text")!;
    Object.defineProperty(Object.getPrototypeOf(document.documentElement.style), "getPropertyPriority", {
      value: () => "", configurable: true,
    });
    const onNext = vi.fn();
    installPagedSwipe(document, {
      onNext,
      onPrev: vi.fn(),
      shouldIgnore: () => true,
      nativeScroll: () => true,
    });
    const touch = (type: "touchstart" | "touchmove" | "touchend", x: number) => {
      const event = new (document.defaultView as any).Event(type, { bubbles: true, cancelable: true });
      const point = { clientX: x, clientY: 200, screenX: x, screenY: 200 };
      Object.defineProperty(event, "touches", { value: type === "touchend" ? [] : [point] });
      Object.defineProperty(event, "changedTouches", { value: [point] });
      text.dispatchEvent(event);
      return event;
    };
    touch("touchstart", 300);
    expect(touch("touchmove", 200).defaultPrevented).toBe(true);
    touch("touchend", 200);
    expect(onNext).not.toHaveBeenCalled();
  });
});
