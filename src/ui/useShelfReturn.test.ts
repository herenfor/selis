import { afterEach, describe, expect, it, vi } from "vitest";
import { createElement } from "react";
import { createReactDomHarness } from "../test/reactDomHarness";
import { useShelfReturn, type ShelfReturn } from "./useShelfReturn";

afterEach(() => { vi.unstubAllGlobals(); });

function Host(props: { view: "shelf" | "reader"; api: { current: ShelfReturn | null } }) {
  props.api.current = useShelfReturn(props.view);
  return createElement("div");
}

/** A view transition whose animation the test finishes by hand. */
function stubTransition() {
  let finish!: () => void;
  const finished = new Promise<void>((resolve) => { finish = resolve; });
  const start = vi.fn((update: () => void) => {
    update();
    return { finished, updateCallbackDone: Promise.resolve() };
  });
  (document as unknown as { startViewTransition: unknown }).startViewTransition = start;
  return { start, finish };
}

describe("useShelfReturn", () => {
  it("mounts the shelf hidden, covers the reader in the transition, then switches after the animation", async () => {
    const dom = createReactDomHarness();
    vi.stubGlobal("requestAnimationFrame", (callback: FrameRequestCallback) => { callback(0); return 0; });
    const api: { current: ShelfReturn | null } = { current: null };
    const switchToShelf = vi.fn();
    const { start, finish } = stubTransition();
    try {
      await dom.render(createElement(Host, { view: "reader", api }));
      expect(api.current!.visible).toBe(false);
      expect(api.current!.chromeView).toBe("reader");

      const running = dom.run(() => api.current!.run(switchToShelf));
      await vi.waitFor(() => expect(api.current!.covering).toBe(true));
      expect(start).toHaveBeenCalledTimes(1);
      expect(api.current!.visible).toBe(true);
      expect(api.current!.chromeView).toBe("shelf");
      expect(switchToShelf).not.toHaveBeenCalled();

      finish();
      await running;
      expect(switchToShelf).toHaveBeenCalledTimes(1);
      expect(api.current!.preparing).toBe(false);
      expect(api.current!.covering).toBe(false);
    } finally {
      await dom.dispose();
    }
  });

  it("switches directly when the app or system asks for less motion", async () => {
    const dom = createReactDomHarness();
    const api: { current: ShelfReturn | null } = { current: null };
    const switchToShelf = vi.fn();
    const start = vi.fn();
    (document as unknown as { startViewTransition: unknown }).startViewTransition = start;
    document.documentElement.dataset.motion = "reduced";
    try {
      await dom.render(createElement(Host, { view: "reader", api }));
      await dom.run(() => api.current!.run(switchToShelf));
      expect(switchToShelf).toHaveBeenCalledTimes(1);
      expect(start).not.toHaveBeenCalled();
    } finally {
      delete document.documentElement.dataset.motion;
      await dom.dispose();
    }
  });
});
