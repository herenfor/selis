import { createElement } from "react";
import { afterEach, describe, expect, it } from "vitest";
import { createReactDomHarness } from "../../test/reactDomHarness";
import { MarkdownText } from "./MarkdownText";

const harnesses: Array<ReturnType<typeof createReactDomHarness>> = [];

afterEach(async () => {
  while (harnesses.length > 0) await harnesses.pop()?.dispose();
});

describe("MarkdownText", () => {
  it("renders headings, standalone bold subheads, bullet lists, inline styles and [E1] citations cleanly", async () => {
    const dom = createReactDomHarness();
    harnesses.push(dom);
    const sample = [
      "**近期主线推进**",
      "- 忌火山上，**抚子**收到一封寄给`狱门大人`的信。",
      "- 线索指向八裂岛家 [E1]。",
      "",
      "### 人物动向",
      "1. 抚子准备潜入宅邸。",
      "2. 无花果天娜自称普通人类。",
      "",
      "> 细雨落了下来。",
    ].join("\n");

    await dom.render(createElement(MarkdownText, { content: sample }));

    const headings = Array.from(dom.container.querySelectorAll(".ui-md-heading")).map((h) => h.textContent);
    expect(headings).toEqual(["近期主线推进", "人物动向"]);
    expect(dom.container.textContent).not.toContain("**");
    expect(dom.container.textContent).not.toContain("###");
    expect(dom.container.querySelectorAll("ul.ui-md-list > li")).toHaveLength(2);
    expect(dom.container.querySelectorAll("ol.ui-md-list > li")).toHaveLength(2);
    expect(dom.container.querySelector("strong")?.textContent).toBe("抚子");
    expect(dom.container.querySelector("code.ui-md-code")?.textContent).toBe("狱门大人");
    expect(dom.container.querySelector(".ui-md-cite")?.textContent).toBe("[E1]");
    expect(dom.container.querySelector("blockquote.ui-md-quote")?.textContent).toBe("细雨落了下来。");
  });

  it("stays safe during incomplete streaming tokens and strips raw HTML/links into plain text", async () => {
    const dom = createReactDomHarness();
    harnesses.push(dom);
    await dom.render(createElement(MarkdownText, {
      content: "正在流式输出 **尚未闭合 与 <script>alert(1)</script> 和 [参考](javascript:alert(1))",
    }));

    expect(dom.container.querySelector("script")).toBeNull();
    expect(dom.container.querySelector("a")).toBeNull();
    expect(dom.container.textContent).toContain("正在流式输出 **尚未闭合");
    expect(dom.container.textContent).toContain("参考");
    expect(dom.container.textContent).not.toContain("javascript:");
  });
});
