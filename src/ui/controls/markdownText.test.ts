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

  it("renders GFM Markdown tables with alignment, inline styles, escaped pipes, and streaming rows", async () => {
    const dom = createReactDomHarness();
    harnesses.push(dom);
    const sample = [
      "人物一览：",
      "| 角色 | 身份 | 出处 |",
      "| :--- | :---: | ---: |",
      "| **抚子** | 妖怪 \\| 主角 | [E1] |",
      "| 无花果天娜 | 自称人类 | `第 16 章` |",
    ].join("\n");

    await dom.render(createElement(MarkdownText, { content: sample }));

    const table = dom.container.querySelector("table.ui-md-table");
    expect(table).not.toBeNull();
    const headers = Array.from(table!.querySelectorAll("thead th")).map((th) => th.textContent);
    expect(headers).toEqual(["角色", "身份", "出处"]);
    expect((table!.querySelectorAll("thead th")[1] as HTMLElement).style.textAlign).toBe("center");
    expect((table!.querySelectorAll("thead th")[2] as HTMLElement).style.textAlign).toBe("right");

    const rows = Array.from(table!.querySelectorAll("tbody tr"));
    expect(rows).toHaveLength(2);
    expect(rows[0].querySelector("strong")?.textContent).toBe("抚子");
    expect(rows[0].querySelectorAll("td")[1].textContent).toBe("妖怪 | 主角");
    expect(rows[0].querySelector(".ui-md-cite")?.textContent).toBe("[E1]");
    expect(rows[1].querySelector("code.ui-md-code")?.textContent).toBe("第 16 章");
    expect(dom.container.textContent).not.toContain(":---");
  });

  it("renders <br>, <br/>, <br /> line breaks in paragraphs, tables, and lists while keeping code literal (#73)", async () => {
    const dom = createReactDomHarness();
    harnesses.push(dom);
    const sample = [
      "第一行<br>第二行<br/>第三行<br />第四行<BR />第五行",
      "",
      "| 角色<br>称号 | 说明 |",
      "| --- | --- |",
      "| **甲<br/>乙** | 第一条<br />第二条 |",
      "",
      "- 列表A<br>换行B",
      "",
      "行内 `<br>` 与 `<br />` 原样保留，流式未闭合<br",
      "",
      "```html",
      "<p>a<br>b</p>",
      "```",
    ].join("\n");

    await dom.render(createElement(MarkdownText, { content: sample }));

    const p0 = dom.container.querySelectorAll("p.ui-md-p")[0];
    expect(p0.querySelectorAll("br")).toHaveLength(4);
    expect(p0.textContent).toBe("第一行第二行第三行第四行第五行");

    const table = dom.container.querySelector("table.ui-md-table")!;
    expect(table.querySelector("thead th")?.querySelectorAll("br")).toHaveLength(1);
    expect(table.querySelector("tbody td strong")?.querySelectorAll("br")).toHaveLength(1);
    expect(table.querySelectorAll("tbody td")[1]?.querySelectorAll("br")).toHaveLength(1);
    expect(dom.container.querySelector("ul.ui-md-list li")?.querySelectorAll("br")).toHaveLength(1);

    const codes = Array.from(dom.container.querySelectorAll("code.ui-md-code")).map((c) => c.textContent);
    expect(codes).toEqual(["<br>", "<br />"]);
    expect(dom.container.querySelector("pre.ui-md-codeblock code")?.textContent).toBe("<p>a<br>b</p>");
    expect(dom.container.textContent).toContain("流式未闭合<br");
  });
});
