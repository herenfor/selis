import { createElement } from "react";
import { afterEach, describe, expect, it, vi } from "vitest";
import { createReactDomHarness } from "../../test/reactDomHarness";
import { ActionButton, ConfirmDeleteButton } from "./ActionButton";

afterEach(() => {
  vi.useRealTimers();
});

describe("ActionButton & ConfirmDeleteButton shared controls", () => {
  it("renders capsule buttons with universal semantic icons for confirm, delete, and cancel", async () => {
    const dom = createReactDomHarness();
    const onConfirm = vi.fn();
    try {
      await dom.render(createElement("div", null,
        createElement(ActionButton, { variant: "primary", intent: "confirm", onClick: onConfirm }, "完成"),
        createElement(ActionButton, { variant: "danger", intent: "delete" }, "删除"),
        createElement(ActionButton, { intent: "cancel", iconOnly: true, "aria-label": "取消" }),
      ));
      const buttons = [...dom.container.querySelectorAll("button")];
      expect(buttons).toHaveLength(3);
      expect(buttons[0].className).toContain("is-pill");
      expect(buttons[0].className).toContain("is-primary");
      expect(buttons[0].querySelector("svg")).not.toBeNull();
      expect(buttons[0].textContent).toBe("完成");
      expect(buttons[1].className).toContain("is-danger");
      expect(buttons[1].querySelector("svg.icon-trash")).not.toBeNull();
      expect(buttons[2].className).toContain("is-icon-only");
      expect(buttons[2].getAttribute("aria-label")).toBe("取消");
      expect(buttons[2].textContent).toBe("");

      await dom.click(buttons[0]);
      expect(onConfirm).toHaveBeenCalledTimes(1);
    } finally {
      await dom.dispose();
    }
  });

  it("ConfirmDeleteButton requires two taps and auto-disarms after timeout", async () => {
    vi.useFakeTimers();
    const dom = createReactDomHarness();
    const onConfirm = vi.fn();
    try {
      await dom.render(createElement(ConfirmDeleteButton, {
        label: "删除主题",
        confirmLabel: "再点一次删除",
        timeoutMs: 2000,
        onConfirm,
      }));
      const btn = dom.container.querySelector("button")!;
      expect(btn.className).toContain("is-pill");
      expect(btn.className).toContain("is-danger");
      expect(btn.className).not.toContain("is-armed");
      expect(btn.textContent).toBe("删除主题");

      await dom.click(btn);
      expect(onConfirm).not.toHaveBeenCalled();
      expect(btn.className).toContain("is-armed");
      expect(btn.textContent).toBe("再点一次删除");

      // Auto-disarms after timeout without deleting
      await dom.run(() => { vi.advanceTimersByTime(2100); });
      expect(btn.className).not.toContain("is-armed");
      expect(btn.textContent).toBe("删除主题");

      // Double tap deletes cleanly
      await dom.click(btn);
      await dom.click(btn);
      expect(onConfirm).toHaveBeenCalledTimes(1);
      expect(btn.className).not.toContain("is-armed");
    } finally {
      await dom.dispose();
    }
  });
});
