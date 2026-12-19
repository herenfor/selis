import { createElement } from "react";
import { afterEach, describe, expect, it, vi } from "vitest";
import { createReactDomHarness } from "../../test/reactDomHarness";
import { Select } from "./Select";

const harnesses: Array<ReturnType<typeof createReactDomHarness>> = [];

afterEach(async () => {
  while (harnesses.length > 0) await harnesses.pop()?.dispose();
});

describe("Select", () => {
  it("opens a custom listbox popover, marks the active item with CheckIcon, and supports selection & dismiss", async () => {
    const dom = createReactDomHarness({ trackFocus: true });
    harnesses.push(dom);
    const onChange = vi.fn();
    const options = [
      { value: "", label: "默认（不指定）" },
      { value: "low", label: "低 (low)" },
      { value: "high", label: "高 (high)" },
    ];
    await dom.render(createElement(Select, {
      id: "effort",
      ariaLabel: "推理强度",
      value: "low",
      options,
      onChange,
    }));

    expect(dom.container.querySelector("select")).toBeNull();
    const trigger = dom.container.querySelector<HTMLButtonElement>("#effort.ui-select-trigger");
    expect(trigger?.textContent).toContain("低 (low)");
    expect(trigger?.getAttribute("aria-expanded")).toBe("false");

    await dom.click(trigger!);
    const pop = dom.window.document.querySelector(".ui-select-pop");
    expect(pop).not.toBeNull();
    const items = Array.from(pop!.querySelectorAll<HTMLButtonElement>(".ui-select-option"));
    expect(items.map((item) => item.textContent)).toEqual(["默认（不指定）", "低 (low)", "高 (high)"]);
    expect(items[1].classList.contains("is-selected")).toBe(true);
    expect(items[1].querySelector("svg.icon-check")).not.toBeNull();

    // Escape closes the open listbox via useDismissLayer.
    await dom.key(dom.window, "Escape");
    expect(dom.window.document.querySelector(".ui-select-pop")).toBeNull();

    // Re-open and pick another item.
    await dom.click(trigger!);
    const nextItem = dom.window.document.querySelectorAll<HTMLButtonElement>(".ui-select-option")[2];
    await dom.click(nextItem);
    expect(onChange).toHaveBeenCalledWith("high");
    expect(dom.window.document.querySelector(".ui-select-pop")).toBeNull();
  });

  it("shows placeholder text when value is not in options", async () => {
    const dom = createReactDomHarness();
    harnesses.push(dom);
    await dom.render(createElement(Select, {
      value: "",
      placeholder: "选择已获取的模型（2 个）",
      options: [{ value: "m1", label: "m1" }, { value: "m2", label: "m2" }],
      onChange: vi.fn(),
    }));

    const trigger = dom.container.querySelector<HTMLButtonElement>(".ui-select-trigger");
    expect(trigger?.classList.contains("is-placeholder")).toBe(true);
    expect(trigger?.textContent).toContain("选择已获取的模型（2 个）");
  });
});
