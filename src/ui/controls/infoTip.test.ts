import { createElement } from "react";
import { afterEach, describe, expect, it, vi } from "vitest";
import { createReactDomHarness } from "../../test/reactDomHarness";
import { SettingsRow, SettingsSwitchRow } from "../settingsRows";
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

  it("keeps SettingsRow and SettingsSwitchRow tip triggers independent from row actions", async () => {
    const dom = createReactDomHarness();
    harnesses.push(dom);
    const onRowClick = vi.fn();
    const onSwitchChange = vi.fn();
    await dom.render(
      createElement(
        "div",
        null,
        createElement(SettingsRow, {
          icon: createElement("span", null, "I"),
          title: "导出全部书籍",
          tip: "把书架上所有书的原文件打包成一个 ZIP。",
          onClick: onRowClick,
        }),
        createElement(SettingsSwitchRow, {
          title: "章节间连续翻页",
          tip: "翻到章末时直接接上下一章。",
          checked: false,
          onChange: onSwitchChange,
        }),
      ),
    );

    const tipButtons = Array.from(dom.container.querySelectorAll<HTMLButtonElement>(".ui-info-tip-btn"));
    expect(tipButtons).toHaveLength(2);

    // Clicking the SettingsRow tip must not invoke onRowClick.
    await dom.click(tipButtons[0]);
    expect(onRowClick).not.toHaveBeenCalled();
    expect(dom.container.querySelector(".ui-info-tip-pop")?.textContent).toBe("把书架上所有书的原文件打包成一个 ZIP。");

    // Clicking the row itself still invokes onRowClick.
    await dom.click(dom.container.querySelector<HTMLButtonElement>("button.shelf-settings-row")!);
    expect(onRowClick).toHaveBeenCalledTimes(1);

    // Clicking the SettingsSwitchRow tip must not toggle the switch.
    await dom.click(tipButtons[1]);
    expect(onSwitchChange).not.toHaveBeenCalled();
    expect(tipButtons[1].closest("label")).toBeNull();
    expect(dom.container.querySelector('label.shelf-settings-row.is-switch input[role="switch"]')).not.toBeNull();
  });
});
