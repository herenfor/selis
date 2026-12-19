import { createElement } from "react";
import { afterEach, describe, expect, it } from "vitest";
import { createReactDomHarness } from "../../test/reactDomHarness";
import { ByokAiSettingsPanel } from "./ByokAiSettingsPanel";

const harnesses: Array<ReturnType<typeof createReactDomHarness>> = [];

afterEach(async () => {
  while (harnesses.length > 0) await harnesses.pop()?.dispose();
});

describe("ByokAiSettingsPanel", () => {
  it("keeps InfoTip buttons outside <label> and renders an independently clickable Switch", async () => {
    const dom = createReactDomHarness();
    harnesses.push(dom);
    await dom.render(createElement(ByokAiSettingsPanel));

    const tips = Array.from(dom.container.querySelectorAll<HTMLButtonElement>(".ui-info-tip-btn"));
    expect(tips).toHaveLength(2);
    for (const tip of tips) {
      // Nesting a <button> inside <label> redirects label clicks onto the tip button.
      expect(tip.closest("label")).toBeNull();
    }

    // Clicking the Base URL label must not toggle its adjacent InfoTip.
    const baseUrlLabel = dom.container.querySelector<HTMLLabelElement>('label[for="byok-ai-base-url-input"]');
    expect(baseUrlLabel).not.toBeNull();
    await dom.click(baseUrlLabel!);
    expect(dom.container.querySelector(".ui-info-tip-pop")).toBeNull();

    // Clicking the icon button itself opens the tooltip.
    await dom.click(tips[1]);
    expect(dom.container.querySelector(".ui-info-tip-pop")?.textContent).toContain("HTTPS");

    // The enable switch lives in a <div> row, so Switch must render its own <label class="ui-switch">.
    const switchEl = dom.container.querySelector("label.ui-switch");
    expect(switchEl).not.toBeNull();
    expect(switchEl?.querySelector('input[type="checkbox"][role="switch"]')).not.toBeNull();

    // Protocol & effort use SeLis's shared Select control rather than native <select>.
    expect(dom.container.querySelector("select")).toBeNull();
    const effortTrigger = dom.container.querySelector<HTMLButtonElement>("#byok-ai-effort-select.ui-select-trigger");
    expect(effortTrigger).not.toBeNull();
    await dom.click(effortTrigger!);
    expect(dom.window.document.querySelectorAll(".ui-select-pop .ui-select-option")).toHaveLength(5);
    await dom.key(dom.window, "Escape");
    expect(dom.window.document.querySelector(".ui-select-pop")).toBeNull();
  });
});
