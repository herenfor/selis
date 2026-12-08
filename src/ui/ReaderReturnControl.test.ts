import { createElement } from "react";
import { describe, expect, it, vi } from "vitest";
import { createReactDomHarness } from "../test/reactDomHarness";
import { ReaderReturnControl } from "./ReaderReturnControl";
import { DOCK_DEFAULT_WIDTH, DOCK_MAX_WIDTH, DOCK_MIN_WIDTH } from "./sidebarDock";

const fs: { readFileSync(path: URL, encoding: "utf8"): string } = await import("node:" + "fs");
const readerReturnCss = fs.readFileSync(new URL("./readerReturn.css", import.meta.url), "utf8");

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

  it("keeps the desktop prompt clear of a docked sidebar through resize, side changes and close", async () => {
    const dom = createReactDomHarness();
    try {
      const render = (dockedSide: "left" | "right" | null, dockedWidth?: number) =>
        dom.render(createElement(ReaderReturnControl, {
          back: "", forward: null, onBack: vi.fn(), onForward: vi.fn(), onDismiss: vi.fn(),
          placement: "desktop", dockedSide, dockedWidth,
        }));
      const dockSlots = () => {
        const root = dom.container.querySelector<HTMLElement>(".reader-return.is-desktop")!;
        return {
          left: root.style.getPropertyValue("--reader-return-dock-left"),
          right: root.style.getPropertyValue("--reader-return-dock-right"),
        };
      };

      await render("left", DOCK_DEFAULT_WIDTH);
      expect(dockSlots()).toEqual({ left: "var(--sidebar-dock-width, 320px)", right: "0px" });

      // Live resize: the app-root variable is authoritative, the committed prop is only the fallback.
      await render("left", 420);
      expect(dockSlots()).toEqual({ left: "var(--sidebar-dock-width, 420px)", right: "0px" });

      // A right dock keeps the normal left inset but reserves its width on the right for max-width.
      await render("right", DOCK_MAX_WIDTH);
      expect(dockSlots()).toEqual({ left: "0px", right: "var(--sidebar-dock-width, 480px)" });

      // Closing or unpinning releases both slots back to the normal 20px inset.
      await render(null, 420);
      expect(dockSlots()).toEqual({ left: "0px", right: "0px" });

      // The fallback follows the same width bounds as the dock itself.
      await render("left", 1);
      expect(dockSlots().left).toBe(`var(--sidebar-dock-width, ${DOCK_MIN_WIDTH}px)`);
      await render("left", 9999);
      expect(dockSlots().left).toBe(`var(--sidebar-dock-width, ${DOCK_MAX_WIDTH}px)`);
    } finally {
      await dom.dispose();
    }
  });

  it("leaves the phone layout untouched by desktop dock geometry", async () => {
    const dom = createReactDomHarness();
    try {
      await dom.render(createElement(ReaderReturnControl, {
        back: "", forward: null, onBack: vi.fn(), onForward: vi.fn(), onDismiss: vi.fn(),
        placement: "phone", raised: true, aboveSearchNav: true, dockedSide: "left", dockedWidth: 420,
      }));
      const root = dom.container.querySelector<HTMLElement>(".reader-return.is-phone.is-raised.is-above-search-nav")!;
      expect(root.style.getPropertyValue("--reader-return-dock-left")).toBe("");
      expect(root.style.getPropertyValue("--reader-return-dock-right")).toBe("");
    } finally {
      await dom.dispose();
    }
  });

  it("bounds the desktop prompt by the dock slots and never transitions layout properties", () => {
    const css = readerReturnCss.replace(/\s+/g, " ");
    const desktopRule = css.match(/\.reader-return\.is-desktop \{([^}]*)\}/)?.[1] ?? "";
    expect(desktopRule).toContain("left: 20px;");
    expect(desktopRule).toContain("max-width: calc(100vw - 24px - var(--reader-return-dock-left) - var(--reader-return-dock-right));");
    expect(desktopRule).toContain("transform: translate3d(var(--reader-return-dock-left), 0, 0);");
    expect(desktopRule).toContain("transition: transform var(--ui-dock) var(--ease-emphasized);");
    expect(desktopRule).not.toMatch(/transition(?:-property)?: (?:left|right|width|margin)\b/);
    // The toast entrance animates the individual `translate` property; this transform is free.
    expect(desktopRule).not.toMatch(/(?:^|[;{ ])translate: /);
    expect(css).toContain(".app.is-dock-resizing .reader-return.is-desktop { transition: none; }");
    // Phone centering and the swipe pill stay exactly as they were.
    expect(css).toContain(".reader-return.is-phone { left: 50%;");
    expect(css).toContain("transform: translateX(-50%);");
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
