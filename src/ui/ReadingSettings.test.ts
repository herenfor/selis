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

it("lets the reader disable the five-second return prompt timeout", async () => {
  const dom = createReactDomHarness();
  const onReturnPromptAutoHideChange = vi.fn();
  try {
    await dom.render(createElement(ReaderReadingSettings, {
      open: true, presentation: "page", onClose: vi.fn(), returnPromptAutoHide: true, onReturnPromptAutoHideChange,
    }));
    const input = switchInputFor(dom.container, "自动收起返回提示");
    expect(input.checked).toBe(true);
    expect(input.closest("label")?.textContent).toContain("跳转后 5 秒收起提示，保留跳转历史。");
    await toggleSwitch(dom, input);
    expect(onReturnPromptAutoHideChange).toHaveBeenCalledWith(false);
  } finally { await dom.dispose(); }
});

describe("ReaderReadingSettings illustration layout", () => {
  const base = {
    open: true,
    presentation: "dialog" as const,
    onClose: vi.fn(),
  };

  it("shows a 3-state segmented control in paginated mode and reports the chosen layout", async () => {
    const onChange = vi.fn();
    const html = renderToStaticMarkup(createElement(ReaderReadingSettings, {
      ...base,
      readingMode: "paginated",
      illustrationLayout: "auto",
      onIllustrationLayoutChange: onChange,
    }));
    expect(html).toContain("插图排版");
    expect(html).toContain("自动");
    expect(html).toContain("随文");
    expect(html).toContain("占页");
    expect(html).toMatch(/role="radio" aria-checked="true"[^>]*>自动</);

    const dom = createReactDomHarness();
    try {
      await dom.render(createElement(ReaderReadingSettings, {
        ...base,
        readingMode: "paginated",
        illustrationLayout: "auto",
        onIllustrationLayoutChange: onChange,
      }));
      const group = dom.container.querySelector('[role="radiogroup"][aria-label="插图排版"]');
      expect(group).not.toBeNull();
      const radios = [...group!.querySelectorAll('button[role="radio"]')];
      expect(radios.map((button) => button.textContent)).toEqual(["自动", "随文", "占页"]);
      await dom.click(radios[1]);
      expect(onChange).toHaveBeenCalledWith("inline");
    } finally {
      await dom.dispose();
    }
  });

  it("hides the control in scroll mode or when the setting is not provided", () => {
    const scroll = renderToStaticMarkup(createElement(ReaderReadingSettings, {
      ...base,
      readingMode: "scroll",
      illustrationLayout: "inline",
      onIllustrationLayoutChange: vi.fn(),
    }));
    expect(scroll).not.toContain("插图排版");
    expect(scroll).not.toContain("随文");

    const omitted = renderToStaticMarkup(createElement(ReaderReadingSettings, base));
    expect(omitted).not.toContain("插图排版");
  });

  it("lists the illustration heading in the reading section summary only in paginated mode", () => {
    let paginatedTitles: string[] = [];
    let scrollTitles: string[] = [];
    function Paged() {
      paginatedTitles = useReadingSettingsTitles({
        readingMode: "paginated",
        illustrationLayout: "auto",
        onIllustrationLayoutChange: vi.fn(),
      });
      return null;
    }
    function Scroll() {
      scrollTitles = useReadingSettingsTitles({
        readingMode: "scroll",
        illustrationLayout: "auto",
        onIllustrationLayoutChange: vi.fn(),
      });
      return null;
    }
    renderToStaticMarkup(createElement(Paged));
    renderToStaticMarkup(createElement(Scroll));
    expect(paginatedTitles).toContain("插图排版");
    expect(scrollTitles).not.toContain("插图排版");
  });
});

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

  it("starts the consent dialog on Cancel and keeps Tab inside it", async () => {
    const dom = createReactDomHarness();
    const setNetworkEnabled = vi.fn();
    const focus = vi.fn();
    dom.define(dom.window.Element.prototype, "focus", { configurable: true, writable: true, value: focus });
    try {
      await renderBookContent(dom, { setNetworkEnabled });
      await toggleSwitch(dom, switchInputFor(dom.container, "书籍联网"));
      const cancel = dom.window.document.querySelector(".shelf-selection-cancel") as HTMLElement | null;
      const confirm = dom.window.document.querySelector(".shelf-confirm-primary") as HTMLElement | null;
      expect(cancel).not.toBeNull();
      expect(confirm).not.toBeNull();

      // The safe action owns the initial focus; Enter cancels rather than grants.
      expect(focus.mock.contexts).toContain(cancel);
      expect(focus.mock.contexts).not.toContain(confirm);

      const tab = (shiftKey = false) => {
        const event = new dom.window.Event("keydown", { bubbles: true, cancelable: true });
        Object.defineProperty(event, "key", { value: "Tab" });
        Object.defineProperty(event, "shiftKey", { value: shiftKey });
        return event;
      };

      // Tab from Cancel reaches Confirm; Tab from Confirm wraps back to Cancel.
      const first = tab();
      await dom.dispatch(cancel!, first);
      expect(first.defaultPrevented).toBe(true);
      expect(focus.mock.contexts.at(-1)).toBe(confirm);

      const second = tab();
      await dom.dispatch(confirm!, second);
      expect(second.defaultPrevented).toBe(true);
      expect(focus.mock.contexts.at(-1)).toBe(cancel);

      // Shift+Tab reverses; a Tab starting outside is pulled back in.
      const back = tab(true);
      await dom.dispatch(confirm!, back);
      expect(back.defaultPrevented).toBe(true);
      expect(focus.mock.contexts.at(-1)).toBe(cancel);

      const outside = tab();
      await dom.dispatch(dom.window.document.body, outside);
      expect(outside.defaultPrevented).toBe(true);
      expect(focus.mock.contexts.at(-1)).toBe(cancel);

      // Nothing is granted until Confirm is activated.
      expect(setNetworkEnabled).not.toHaveBeenCalled();
      await dom.click(confirm!);
      expect(setNetworkEnabled).toHaveBeenCalledWith(true);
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
