import { describe, expect, it, vi } from "vitest";
import { createElement } from "react";
import { renderToStaticMarkup } from "react-dom/server";
import { createReactDomHarness } from "../test/reactDomHarness";
import { ReaderReadingSettings, useReadingSettingsTitles } from "./ReadingSettings";

function switchInputFor(container: HTMLElement, title: string): HTMLInputElement {
  const row = [...container.querySelectorAll("label.shelf-settings-row.is-switch")]
    .find((candidate) => candidate.querySelector("strong")?.textContent === title);
  expect(row, title).toBeDefined();
  const input = row!.querySelector('input[type="checkbox"][role="switch"]') as HTMLInputElement | null;
  expect(input, `${title} switch input`).not.toBeNull();
  return input!;
}

async function toggleSwitch(dom: ReturnType<typeof createReactDomHarness>, input: HTMLInputElement) {
  const next = !input.checked;
  const protoDescriptor = Object.getOwnPropertyDescriptor(dom.window.HTMLInputElement.prototype, "checked");
  if (protoDescriptor?.set) protoDescriptor.set.call(input, next);
  else input.checked = next;
  await dom.click(input);
}

interface BookContentOverrides {
  networkEnabled?: boolean;
  javascriptEnabled?: boolean;
  setNetworkEnabled?(enabled: boolean): void;
  setJavascriptEnabled?(enabled: boolean): void;
}

function renderBookContent(dom: ReturnType<typeof createReactDomHarness>, overrides: BookContentOverrides = {}) {
  return dom.render(createElement(ReaderReadingSettings, {
    open: true,
    presentation: "dialog",
    onClose: vi.fn(),
    bookContentPermissions: {
      available: true,
      networkEnabled: overrides.networkEnabled ?? false,
      javascriptEnabled: overrides.javascriptEnabled ?? false,
      setNetworkEnabled: overrides.setNetworkEnabled ?? vi.fn(),
      setJavascriptEnabled: overrides.setJavascriptEnabled ?? vi.fn(),
    },
  }));
}

describe("ReaderReadingSettings book content permissions", () => {
  it("hides book network and JavaScript switches when omitted or unavailable", () => {
    const omitted = renderToStaticMarkup(createElement(ReaderReadingSettings, {
      open: true,
      presentation: "dialog",
      onClose: vi.fn(),
    }));
    expect(omitted).not.toContain("书籍联网");
    expect(omitted).not.toContain("JavaScript 执行");

    const unavailable = renderToStaticMarkup(createElement(ReaderReadingSettings, {
      open: true,
      presentation: "page",
      onClose: vi.fn(),
      bookContentPermissions: {
        available: false,
        networkEnabled: false,
        javascriptEnabled: false,
        setNetworkEnabled: vi.fn(),
        setJavascriptEnabled: vi.fn(),
      },
    }));
    expect(unavailable).not.toContain("书籍联网");
    expect(unavailable).not.toContain("JavaScript 执行");

    let titles: string[] = [];
    function Probe() {
      titles = useReadingSettingsTitles({
        bookContentPermissions: {
          available: true,
          networkEnabled: false,
          javascriptEnabled: false,
          setNetworkEnabled: vi.fn(),
          setJavascriptEnabled: vi.fn(),
        },
      });
      return null;
    }
    renderToStaticMarkup(createElement(Probe));
    expect(titles).not.toContain("书籍联网");
    expect(titles).not.toContain("JavaScript 执行");
  });

  it("renders both session switches with scoped descriptions in dialog and page presentations", () => {
    for (const presentation of ["dialog", "page"] as const) {
      const html = renderToStaticMarkup(createElement(ReaderReadingSettings, {
        open: true,
        presentation,
        onClose: vi.fn(),
        bookContentPermissions: {
          available: true,
          networkEnabled: false,
          javascriptEnabled: false,
          setNetworkEnabled: vi.fn(),
          setJavascriptEnabled: vi.fn(),
        },
      }));
      expect(html, presentation).toContain("当前书籍");
      expect(html, presentation).toContain("书籍联网");
      expect(html, presentation).toContain("允许加载当前章节的外部 HTTPS 图片");
      expect(html, presentation).toContain("JavaScript 执行");
      expect(html, presentation).toContain("允许执行书内受支持的初始化脚本");
      expect(html, presentation).not.toMatch(/role="switch"[^>]*checked=""/);
    }
  });

  it("asks for consent before turning on book network access", async () => {
    const dom = createReactDomHarness();
    const setNetworkEnabled = vi.fn();
    try {
      await renderBookContent(dom, { setNetworkEnabled });
      await toggleSwitch(dom, switchInputFor(dom.container, "书籍联网"));

      // The switch does not move and nothing is granted until the dialog is confirmed.
      expect(setNetworkEnabled).not.toHaveBeenCalled();
      expect(switchInputFor(dom.container, "书籍联网").checked).toBe(false);
      const dialog = dom.window.document.querySelector(".shelf-confirm");
      expect(dialog?.textContent).toContain("开启书籍联网？");
      expect(dialog?.textContent).toContain("IP 地址");

      await dom.click(dom.window.document.querySelector(".shelf-confirm-primary")!);
      expect(setNetworkEnabled).toHaveBeenCalledWith(true);
      expect(dom.window.document.querySelector(".shelf-confirm")).toBeNull();
    } finally {
      await dom.dispose();
    }
  });

  it("leaves the switch off when the consent is cancelled", async () => {
    const dom = createReactDomHarness();
    const setJavascriptEnabled = vi.fn();
    try {
      await renderBookContent(dom, { setJavascriptEnabled });
      await toggleSwitch(dom, switchInputFor(dom.container, "JavaScript 执行"));
      expect(setJavascriptEnabled).not.toHaveBeenCalled();
      expect(dom.window.document.querySelector(".shelf-confirm")?.textContent).toContain("开启 JavaScript 执行？");

      await dom.click(dom.window.document.querySelector(".shelf-selection-cancel")!);
      expect(setJavascriptEnabled).not.toHaveBeenCalled();
      expect(dom.window.document.querySelector(".shelf-confirm")).toBeNull();
      expect(switchInputFor(dom.container, "JavaScript 执行").checked).toBe(false);
    } finally {
      await dom.dispose();
    }
  });

  it("cancels the consent on Escape", async () => {
    const dom = createReactDomHarness();
    const setNetworkEnabled = vi.fn();
    try {
      await renderBookContent(dom, { setNetworkEnabled });
      await toggleSwitch(dom, switchInputFor(dom.container, "书籍联网"));
      expect(dom.window.document.querySelector(".shelf-confirm")).not.toBeNull();

      await dom.run(() => {
        // linkedom has no KeyboardEvent; the dialog only reads `key`.
        const event = new dom.window.Event("keydown");
        Object.defineProperty(event, "key", { value: "Escape" });
        dom.window.dispatchEvent(event);
      });
      expect(setNetworkEnabled).not.toHaveBeenCalled();
      expect(dom.window.document.querySelector(".shelf-confirm")).toBeNull();
    } finally {
      await dom.dispose();
    }
  });

  it("turns a switch off without asking", async () => {
    const dom = createReactDomHarness();
    const setNetworkEnabled = vi.fn();
    const setJavascriptEnabled = vi.fn();
    try {
      await renderBookContent(dom, { networkEnabled: true, javascriptEnabled: true, setNetworkEnabled, setJavascriptEnabled });
      await toggleSwitch(dom, switchInputFor(dom.container, "书籍联网"));
      expect(setNetworkEnabled).toHaveBeenCalledWith(false);
      await toggleSwitch(dom, switchInputFor(dom.container, "JavaScript 执行"));
      expect(setJavascriptEnabled).toHaveBeenCalledWith(false);
      expect(dom.window.document.querySelector(".shelf-confirm")).toBeNull();
    } finally {
      await dom.dispose();
    }
  });
});
