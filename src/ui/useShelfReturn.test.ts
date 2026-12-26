import { afterEach, beforeAll, describe, expect, it, vi } from "vitest";
import { createElement } from "react";
import { createReactDomHarness } from "../test/reactDomHarness";
import { useShelfReturn, type ShelfReturn } from "./useShelfReturn";
import { readShelfCss } from "../test/readShelfCss";

afterEach(() => {
  vi.restoreAllMocks();
  vi.unstubAllGlobals();
});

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

/** Frames resolve at once: only the ordering of the awaited steps matters here. */
function stubFrames(): void {
  vi.stubGlobal("requestAnimationFrame", (callback: FrameRequestCallback) => { callback(0); return 0; });
}

/** A cover of the preparing shelf, with the decode behaviour the test needs. */
function stubPreparingCover(decode: () => Promise<void>): HTMLElement {
  const stack = document.createElement("div");
  stack.className = "shelf-stack is-preparing";
  const image = document.createElement("img");
  image.className = "shelf-cover";
  Object.defineProperty(image, "complete", { value: false, configurable: true });
  Object.defineProperty(image, "decode", { value: decode, configurable: true });
  stack.appendChild(image);
  document.body.appendChild(stack);
  return stack;
}

/** The declarations of every rule whose selector list contains `selector`. */
function declarationsFor(css: string, selector: string): string {
  const blocks: string[] = [];
  const rule = /([^{}]+)\{([^{}]*)\}/g;
  const source = css.replace(/\/\*[\s\S]*?\*\//g, "");
  for (let match = rule.exec(source); match !== null; match = rule.exec(source)) {
    const selectors = match[1].split(",").map((part) => part.trim().replace(/\s+/g, " "));
    if (selectors.includes(selector)) blocks.push(match[2]);
  }
  return blocks.join("\n");
}

describe("useShelfReturn", () => {
  it("mounts the shelf hidden, covers the reader in the transition, then switches after the animation", async () => {
    const dom = createReactDomHarness();
    stubFrames();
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

  it("defers reader teardown until an active Continue Reading morph settles", async () => {
    const dom = createReactDomHarness();
    stubFrames();
    const api: { current: ShelfReturn | null } = { current: null };
    const switchToShelf = vi.fn();
    const { start, finish } = stubTransition();
    const stage = document.createElement("div");
    stage.className = "shelf-resume-stage";
    document.body.appendChild(stage);
    try {
      await dom.render(createElement(Host, { view: "reader", api }));
      const running = dom.run(() => api.current!.run(switchToShelf));
      await vi.waitFor(() => expect(start).toHaveBeenCalledTimes(1));

      // Simulate user toggling Continue Reading during the tail of the return transition.
      stage.dataset.morphing = "collapsing";
      finish();
      await Promise.resolve();
      await Promise.resolve();
      expect(switchToShelf).not.toHaveBeenCalled();

      // Once the morph ends, reader teardown runs immediately.
      delete stage.dataset.morphing;
      await running;
      expect(switchToShelf).toHaveBeenCalledTimes(1);
      expect(api.current!.covering).toBe(false);
    } finally {
      stage.remove();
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

  it("joins the in-flight return instead of starting a second transition", async () => {
    const dom = createReactDomHarness();
    stubFrames();
    const api: { current: ShelfReturn | null } = { current: null };
    const switchToShelf = vi.fn();
    const { start, finish } = stubTransition();
    try {
      await dom.render(createElement(Host, { view: "reader", api }));
      const running = dom.run(() => api.current!.run(switchToShelf));
      await vi.waitFor(() => expect(api.current!.covering).toBe(true));

      // A second press while the transition runs only joins the running return.
      const joined = api.current!.run(switchToShelf);
      expect(start).toHaveBeenCalledTimes(1);
      expect(switchToShelf).not.toHaveBeenCalled();

      finish();
      await running;
      await joined;
      expect(start).toHaveBeenCalledTimes(1);
      expect(switchToShelf).toHaveBeenCalledTimes(1);

      // The guard is released, so the next return starts a fresh transition.
      const next = stubTransition();
      const restart = dom.run(() => api.current!.run(switchToShelf));
      await vi.waitFor(() => expect(next.start).toHaveBeenCalledTimes(1));
      next.finish();
      await restart;
      expect(switchToShelf).toHaveBeenCalledTimes(2);
    } finally {
      await dom.dispose();
    }
  });

  it("waits for the preparing covers to decode before the snapshot", async () => {
    const dom = createReactDomHarness();
    stubFrames();
    const api: { current: ShelfReturn | null } = { current: null };
    const switchToShelf = vi.fn();
    const { start, finish } = stubTransition();
    let decoded!: () => void;
    const decoding = new Promise<void>((resolve) => { decoded = resolve; });
    // `decode` is only reached once the preparing stack is laid out and queried.
    const decode = vi.fn(() => decoding);
    const cover = stubPreparingCover(decode);
    try {
      await dom.render(createElement(Host, { view: "reader", api }));
      const running = dom.run(() => api.current!.run(switchToShelf));
      await vi.waitFor(() => expect(decode).toHaveBeenCalledTimes(1));
      expect(start).not.toHaveBeenCalled();

      decoded();
      await vi.waitFor(() => expect(start).toHaveBeenCalledTimes(1));
      finish();
      await running;
      expect(switchToShelf).toHaveBeenCalledTimes(1);
    } finally {
      cover.remove();
      await dom.dispose();
    }
  });

  it("takes the snapshot within the decode budget when a cover never settles", async () => {
    const dom = createReactDomHarness();
    stubFrames();
    const api: { current: ShelfReturn | null } = { current: null };
    const switchToShelf = vi.fn();
    const { start, finish } = stubTransition();
    const stuck = stubPreparingCover(() => new Promise<void>(() => undefined));
    const broken = stubPreparingCover(() => Promise.reject(new Error("undecodable cover")));
    try {
      await dom.render(createElement(Host, { view: "reader", api }));
      const running = dom.run(() => api.current!.run(switchToShelf));
      await vi.waitFor(() => expect(start).toHaveBeenCalledTimes(1), { timeout: 5000, interval: 10 });
      finish();
      await running;
      expect(switchToShelf).toHaveBeenCalledTimes(1);
      expect(api.current!.covering).toBe(false);
    } finally {
      stuck.remove();
      broken.remove();
      await dom.dispose();
    }
  });

  it("preserves the shelf top safe-area inset across immersive reader return until the status bar restores", async () => {
    const dom = createReactDomHarness();
    const queue: FrameRequestCallback[] = [];
    let now = 0;
    vi.stubGlobal("requestAnimationFrame", (callback: FrameRequestCallback) => {
      queue.push(callback);
      return queue.length;
    });
    vi.stubGlobal("cancelAnimationFrame", vi.fn());
    const flushNextFrame = () => {
      now += 16;
      const batch = queue.splice(0, queue.length);
      for (const cb of batch) cb(now);
    };

    const app = document.createElement("div");
    app.className = "app";
    app.dataset.mobileChrome = "true";
    document.body.appendChild(app);

    let liveSafeTop = "31px";
    const origGetComputedStyle = window.getComputedStyle.bind(window);
    vi.spyOn(window, "getComputedStyle").mockImplementation((el: Element) => {
      const style = origGetComputedStyle(el);
      if (el === app) {
        return new Proxy(style, {
          get(target, prop) {
            if (prop === "scrollPaddingTop") return liveSafeTop;
            return Reflect.get(target, prop);
          },
        });
      }
      return style;
    });

    const api: { current: ShelfReturn | null } = { current: null };
    const switchToShelf = vi.fn();
    const { start, finish } = stubTransition();
    try {
      // 1. Mount on shelf: records the live 31px status-bar inset.
      await dom.render(createElement(Host, { view: "shelf", api }));
      flushNextFrame();

      // 2. Enter immersive reader: Android hides the status bar, env() drops to 0px.
      await dom.render(createElement(Host, { view: "reader", api }));
      liveSafeTop = "0px";

      // 3. Return to shelf: floor holds 31px through preparing, covering, and switchToShelf().
      const running = dom.run(() => api.current!.run(switchToShelf));
      expect(app.style.getPropertyValue("--shelf-return-safe-top")).toBe("31px");

      // Advance waitForPreparedShelf (2 frames) so the transition starts.
      flushNextFrame();
      await Promise.resolve();
      flushNextFrame();
      await vi.waitFor(() => expect(start).toHaveBeenCalledTimes(1));
      expect(app.style.getPropertyValue("--shelf-return-safe-top")).toBe("31px");

      // Transition ends and switches back to shelf while status bar is still restoring (0px).
      finish();
      await running;
      expect(switchToShelf).toHaveBeenCalledTimes(1);
      await dom.render(createElement(Host, { view: "shelf", api }));
      expect(app.style.getPropertyValue("--shelf-return-safe-top")).toBe("31px");

      // One frame while Android hasn't restored the status bar yet: floor remains 31px.
      flushNextFrame();
      expect(app.style.getPropertyValue("--shelf-return-safe-top")).toBe("31px");

      // Next frame: Android restores status bar -> 31px; one paint frame later the floor clears.
      liveSafeTop = "31px";
      flushNextFrame();
      expect(app.style.getPropertyValue("--shelf-return-safe-top")).toBe("31px");
      flushNextFrame();
      expect(app.style.getPropertyValue("--shelf-return-safe-top")).toBe("");
    } finally {
      app.remove();
      await dom.dispose();
    }
  });
});

describe("return transition stylesheet", () => {
  let css = "";
  let motionKinds = "";
  let shelfZen = "";

  beforeAll(async () => {
    const { readFile } = await import("node:fs/promises");
    css = await readFile(new URL("./shelfReturn.css", import.meta.url), "utf8");
    motionKinds = await readFile(new URL("./motionKinds.css", import.meta.url), "utf8");
    shelfZen = readShelfCss();
  });

  it("anchors the return stack to the viewport, not to .main", () => {
    for (const selector of [".shelf-stack.is-preparing", ".shelf-stack.is-covering"]) {
      const declarations = declarationsFor(css, selector);
      expect(declarations).toContain("position: fixed");
      expect(declarations).toContain("inset: 0");
    }
    const desktop = declarationsFor(css, ".app:has(> .titlebar:not(.is-mobile-compact)) .shelf-stack.is-preparing");
    expect(desktop).toContain("top: 38px");
  });

  it("exposes live safe-area-inset-top on the mobile root and floors mobile shelf headers during return", () => {
    const mobileRoot = declarationsFor(css, '.app[data-mobile-chrome="true"]');
    expect(mobileRoot).toContain("scroll-padding-top: var(--safe-top)");
    expect(shelfZen).toContain("max(var(--safe-top), var(--shelf-return-safe-top, 0px))");
  });

  it("keeps the preparing stack decodable and the covering stack above every reader layer", () => {
    const preparing = declarationsFor(css, ".shelf-stack.is-preparing");
    expect(preparing).toContain("opacity: 0");
    expect(preparing).toContain("pointer-events: none");
    expect(preparing).not.toContain("visibility");
    expect(preparing).not.toContain("display: none");

    const covering = declarationsFor(css, ".shelf-stack.is-covering");
    expect(covering).toContain("z-index: calc(var(--z-ui-warmup) + 10)");
    expect(covering).toContain("background: var(--bg)");
  });

  it("animates the page steps on the compositor only", () => {
    expect(motionKinds).toContain("@keyframes page-step-back");
    expect(motionKinds).toContain("@keyframes page-step-forward");
    expect(motionKinds).not.toContain("filter: brightness(");
  });
});
