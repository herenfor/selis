import { createElement } from "react";
import { expect, it, vi } from "vitest";
import { createReactDomHarness } from "../test/reactDomHarness";
import { ErrorBoundary } from "./ErrorBoundary";

it("isolates a render crash, retries and remounts with reset settings", async () => {
  const dom = createReactDomHarness();
  const consoleError = vi.spyOn(console, "error").mockImplementation(() => {});
  let corrupt = true;
  function View() {
    if (corrupt) throw new Error("private book text");
    return createElement("article", {}, "recovered");
  }
  const back = vi.fn();
  const button = (text: string) => [...dom.container.querySelectorAll("button")].find(el => el.textContent === text)!;
  try {
    await dom.render(createElement("main", {}, createElement("aside"), createElement(ErrorBoundary, {
      children: createElement(View), onBackToShelf: back, onReset: () => { corrupt = false; },
    })));
    const sibling = dom.container.querySelector("aside");
    await dom.click(button("重试"));
    expect(dom.container.querySelector('[role="alert"]')).not.toBeNull();
    await dom.click(button("返回书架"));
    expect(back).toHaveBeenCalledOnce();
    const writeText = vi.fn().mockResolvedValue(undefined);
    vi.stubGlobal("navigator", { clipboard: { writeText } });
    await dom.click(button("复制诊断信息"));
    expect(writeText).toHaveBeenCalledWith(expect.stringContaining('"renderFailure":"reader"'));
    expect(writeText.mock.calls[0][0]).not.toContain("private book text");
    await dom.click(button("重置阅读设置"));
    expect(dom.container.querySelector("article")?.textContent).toBe("recovered");
    expect(dom.container.querySelector("aside")).toBe(sibling);
  } finally {
    consoleError.mockRestore();
    await dom.dispose();
  }
});
