import { createElement } from "react";
import { afterEach, describe, expect, it } from "vitest";
import { createReactDomHarness } from "../../test/reactDomHarness";
import { InfoTip } from "./InfoTip";

const harnesses: Array<ReturnType<typeof createReactDomHarness>> = [];

afterEach(async () => {
  while (harnesses.length > 0) await harnesses.pop()?.dispose();
});

describe("InfoTip", () => {
  it("renders the shared HelpCircleIcon and toggles its tooltip only from the icon button", async () => {
    const dom = createReactDomHarness();
    harnesses.push(dom);
    await dom.render(createElement(InfoTip, { text: "仅保存在本机。" }));

    const button = dom.container.querySelector<HTMLButtonElement>(".ui-info-tip-btn");
    expect(button).not.toBeNull();
    expect(button?.querySelector("svg.icon-help")).not.toBeNull();
    expect(button?.getAttribute("aria-expanded")).toBe("false");
    expect(button?.title).toBe("仅保存在本机。");
    expect(dom.container.querySelector(".ui-info-tip-pop")).toBeNull();

    await dom.click(button!);
    expect(button?.getAttribute("aria-expanded")).toBe("true");
    expect(button?.title).toBe("");
    expect(dom.container.querySelector(".ui-info-tip-pop")?.textContent).toBe("仅保存在本机。");

    // Outside pointerdown dismisses the popover.
    await dom.dispatch(dom.window, new dom.window.Event("pointerdown", { bubbles: true }));
    expect(dom.container.querySelector(".ui-info-tip-pop")).toBeNull();

    // Re-open and dismiss with Escape.
    await dom.click(button!);
    expect(dom.container.querySelector(".ui-info-tip-pop")).not.toBeNull();
    await dom.key(dom.window, "Escape");
    expect(dom.container.querySelector(".ui-info-tip-pop")).toBeNull();
  });
});
