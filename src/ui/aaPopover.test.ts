import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { createElement } from "react";
import { Simulate } from "react-dom/test-utils";
import { renderToStaticMarkup } from "react-dom/server";
import {
  CUSTOM_CSS_PRESETS,
  MAX_CUSTOM_CSS_LENGTH,
  MAX_CUSTOM_CSS_TEMPLATES,
  readCustomCssTemplates,
  writeCustomCssTemplates,
} from "../features/reader-chrome/customCssTemplates";
import { AaPopover, THEME_PALETTES, lineHeightPresetId, type AaPopoverProps } from "./AaPopover";
import { createReactDomHarness } from "../test/reactDomHarness";

describe("Aa 单层紧凑面板", () => {
  const baseProps: AaPopoverProps = {
    fontSize: 18,
    onFontSizeChange: vi.fn(),
    onFontDec: vi.fn(),
    onFontInc: vi.fn(),
    theme: "sepia",
    onThemeChange: vi.fn(),
    customFontName: "思源宋体",
    onOpenFontSettings: vi.fn(),
    onOpenDisplaySettings: vi.fn(),
    lineHeight: 1.7,
    onLineHeightChange: vi.fn(),
    fontWeight: undefined,
    onFontWeightChange: vi.fn(),
    letterSpacingPx: undefined,
    onLetterSpacingChange: vi.fn(),
    wordSpacingPx: undefined,
    onWordSpacingChange: vi.fn(),
    onGapPxChange: vi.fn(),
    onSpreadGapModeChange: vi.fn(),
    pageMargins: { left: 40, right: 40, top: 28, bottom: 28 },
    onPageMarginsChange: vi.fn(),
    columnsPerView: 2,
    onColumnsChange: vi.fn(),
    readingMode: "paginated",
    onReadingModeChange: vi.fn(),
    turnAnimation: "none",
    onTurnAnimationChange: vi.fn(),
    forceHorizontal: false,
    onForceHorizontalChange: vi.fn(),
    onPageDirectionChange: vi.fn(),
    customCss: "",
    onCustomCssChange: vi.fn(),
    onResetDefaults: vi.fn(),
    onToggleLog: vi.fn(),
    onOpenFile: vi.fn(),
    issueCount: 2,
    onClose: vi.fn(),
  };
  const html = (props: Partial<AaPopoverProps> = {}) => renderToStaticMarkup(createElement(AaPopover, { ...baseProps, ...props }));
  /** The Advanced group: everything after its toggle up to the reset button. */
  const advanced = (markup: string) => markup.slice(markup.indexOf("aa-group-toggle"), markup.indexOf("aa-reset-btn"));

  it("一页放下全部排版：主题、字体与字符滤镜、文字五条各占一行、版式与翻页，没有“更多设置”", () => {
    const main = html();
    THEME_PALETTES.forEach((palette) => expect(main).toContain(palette.name));
    expect(main).toMatch(/aria-checked="true"[^>]*>(?:<span[^>]*>Aa<\/span>)?<span[^>]*>羊皮纸</);
    expect(main).toContain("思源宋体");
    expect(main).toContain("字符与滤镜");
    for (const label of ["字号", "行高", "边距", "字间距", "正文字重"]) {
      expect(main).toMatch(new RegExp(`role="slider"[^>]*aria-label="${label}"`));
    }
    // Letter spacing and weight no longer share a row.
    expect(main).not.toContain("aa-half-rows");
    expect(main).toMatch(/role="radio" aria-checked="true"[^>]*class="active"[^>]*>双页</);
    for (const text of ["文字", "版式与翻页", "翻页动画", "始终从左往右翻页", "高级排版", "恢复默认设置", "导入书籍", "诊断日志 (2)"]) {
      expect(main).toContain(text);
    }
    expect(main).toMatch(/class="aa-nav-row aa-turn-entry"[^>]*>.*<span class="aa-nav-label">翻页动画<\/span><span class="aa-nav-value">无<\/span>/);
    // Moved to Settings, or the same setting already there.
    for (const text of ["更多设置", "界面文字大小", "高性能预读", "章节间连续滑动", "简化界面动画", "界面语言"]) {
      expect(main).not.toContain(text);
    }
  });

  it("uses a single entry row on the main panel that opens a descriptive six-option sub-page, and hides it in scrolling mode", async () => {
    const main = html({ turnAnimation: "curl" });
    expect(main).toContain('class="aa-nav-row aa-turn-entry"');
    expect(main).not.toMatch(/class="aa-nav-row aa-turn-entry"[^>]*aria-label=/);
    expect(main).toContain(">仿真卷页<");
    expect(main).not.toContain("aa-turn-picker-list");
    expect(html({ readingMode: "scroll" })).not.toContain("aa-turn-entry");

    const onTurnAnimationChange = vi.fn();
    const dom = createReactDomHarness({ resizeObserver: true, animationFrames: 0 });
    try {
      await dom.render(createElement(AaPopover, { ...baseProps, turnAnimation: "curl", onTurnAnimationChange }));
      await dom.click(dom.container.querySelector(".aa-turn-entry")!);
      expect(dom.container.querySelector(".aa-main-body")).toBeNull();
      expect(dom.container.querySelector(".aa-subpage-title")?.textContent).toBe("翻页动画");
      const radios = Array.from(dom.container.querySelectorAll('.aa-turn-picker-list [role="radio"]'));
      expect(radios).toHaveLength(6);
      expect(radios.map((node) => node.querySelector(".aa-turn-option-title")?.textContent)).toEqual([
        "滑动", "覆盖", "精装翻页", "仿真卷页", "淡入", "无",
      ]);
      for (const radio of radios) {
        expect(radio.querySelector(".aa-turn-option-desc")?.textContent?.trim().length).toBeGreaterThan(4);
      }
      expect(radios[3].getAttribute("aria-checked")).toBe("true");
      await dom.click(radios[2]);
      expect(onTurnAnimationChange).toHaveBeenCalledWith("flip");
      await dom.click(dom.container.querySelector(".aa-back-btn")!);
      expect(dom.container.querySelector(".aa-main-body")).not.toBeNull();
    } finally {
      await dom.dispose();
    }
  });

  it("滑块显示档位名和数值，未设置显示跟随书籍或默认，并画成空心", () => {
    const main = html();
    expect(main).toContain("标准 1.7");
    expect(main).toContain("适中");
    expect(main).toMatch(/aria-label="字间距"[^>]*aria-valuetext="跟随书籍"[^>]*data-auto/);
    expect(main).not.toMatch(/aria-label="行高"[^>]*data-auto/);
    expect(html({ lineHeight: undefined })).toMatch(/aria-label="行高"[^>]*aria-valuetext="跟随书籍"/);
    expect(html({ lineHeight: 1.9 })).toContain(">1.9<");
    expect(html({ pageMargins: {} })).toMatch(/aria-label="边距"[^>]*aria-valuetext="自动"/);
    // Fine-tuned sides keep their values and read as fine-tuned.
    expect(html({ pageMargins: { left: 52, right: 30, top: 12 } })).toContain("微调");
  });

  it("未设置的滑块停在书本身的值上，不占最左端；改过的值点一下恢复", () => {
    // No book on screen here: the usual values stand in (line height 1.6, weight 400).
    const main = html({ lineHeight: undefined, fontWeight: undefined });
    expect(main).toMatch(/aria-label="行高"[^>]*aria-valuenow="4"[^>]*data-auto/);
    expect(main).toMatch(/aria-label="正文字重"[^>]*aria-valuenow="1"[^>]*data-auto/);
    expect(main).not.toContain("恢复跟随书籍");
    // Set values carry the button back, and the slider covers only numbers.
    const set = html({ lineHeight: 1.2, fontWeight: 300 });
    expect(set).toMatch(/aria-label="行高"[^>]*aria-valuenow="0"/);
    expect(set).toMatch(/aria-label="正文字重"[^>]*aria-valuenow="0"/);
    expect(set.match(/aria-label="恢复跟随书籍"/g)).toHaveLength(2);
    expect(set).toContain('aria-label="恢复自动"');
    // Font size is a plain row like the others.
    expect(set).not.toContain("减小字号");
    expect(set).not.toContain("增大字号");
  });

  it("点恢复把行高、字重和联动边距清回未设置", async () => {
    const onResetLineHeight = vi.fn();
    const onFontWeightChange = vi.fn();
    const onPageMarginsChange = vi.fn();
    const dom = createReactDomHarness({ resizeObserver: true });
    try {
      await dom.render(createElement(AaPopover, { ...baseProps, lineHeight: 1.9, onResetLineHeight, fontWeight: 600, onFontWeightChange, onPageMarginsChange }));
      const reset = (label: string, row: string) =>
        dom.click(dom.container.querySelector(`[data-slider-row="${row}"] .aa-row-reset[aria-label="${label}"]`)!);
      await reset("恢复跟随书籍", "line-height");
      expect(onResetLineHeight).toHaveBeenCalledTimes(1);
      await reset("恢复跟随书籍", "font-weight");
      expect(onFontWeightChange).toHaveBeenCalledWith(undefined);
      await reset("恢复自动", "margin-linked");
      expect(onPageMarginsChange).toHaveBeenCalledWith({});
    } finally {
      await dom.dispose();
    }
  });

  it("高级排版就地展开：四边距、词间距、中缝、竖排转横排、自定义 CSS，默认收起", () => {
    const markup = html();
    const group = advanced(markup);
    expect(group).toContain('aria-expanded="false"');
    expect(group).toMatch(/<div class="aa-card" hidden="">/);
    for (const label of ["上边距", "下边距", "左边距", "右边距", "词间距", "双栏中缝"]) {
      expect(group).toMatch(new RegExp(`role="slider"[^>]*aria-label="${label}"`));
    }
    for (const text of ["强制竖排转横排", "自定义 CSS 样式注入"]) expect(group).toContain(text);
    // The closed "detailed" warm-up draws it open.
    expect(advanced(html({ open: false, paintWarm: "detailed" }))).toContain('aria-expanded="true"');
  });

  it("双页回退单页时提示；中缝在非双页时注明只在双页生效", () => {
    expect(html({ effectiveColumns: 1 })).toContain("窗口较窄，暂以单页显示");
    expect(advanced(html({ columnsPerView: 1 }))).toContain("双栏中缝只在双页时生效");
  });

  it("档位按内部 id 识别，不依赖界面文字", () => {
    expect(lineHeightPresetId(undefined)).toBeNull();
    expect(lineHeightPresetId(1.42)).toBe("compact");
    expect(lineHeightPresetId(2.0)).toBe("loose");
    expect(lineHeightPresetId(1.9)).toBeNull();
  });

  const pointer = (dom: ReturnType<typeof createReactDomHarness>, type: string, x: number, y: number, pointerType = "touch") =>
    Object.assign(new dom.window.Event(type, { bubbles: true, cancelable: true }), { pointerId: 7, pointerType, button: 0, clientX: x, clientY: y });

  it("横向拖过阈值才算拖动：面板只留这一行并实时预览，松手恢复", async () => {
    const dom = createReactDomHarness({ resizeObserver: true, animationFrames: 0 });
    const onLivePreviewChange = vi.fn();
    try {
      await dom.render(createElement(AaPopover, { ...baseProps, onLivePreviewChange }));
      const dialog = dom.container.querySelector(".aa-popover") as HTMLElement;
      const slider = dom.container.querySelector('[role="slider"][aria-label="行高"]') as HTMLElement;
      await dom.dispatch(slider, pointer(dom, "pointerdown", 100, 10));
      await dom.dispatch(slider, pointer(dom, "pointermove", 105, 11));
      // Inside the slop nothing happens yet.
      expect(dialog.hasAttribute("data-slider-focus")).toBe(false);
      await dom.dispatch(slider, pointer(dom, "pointermove", 130, 12));
      expect(dialog.getAttribute("data-slider-focus")).toBe("line-height");
      expect(slider.closest("[data-slider-row]")?.hasAttribute("data-slider-focused")).toBe(true);
      expect(onLivePreviewChange).toHaveBeenLastCalledWith(true);
      await dom.dispatch(slider, pointer(dom, "pointerup", 130, 12));
      expect(dialog.hasAttribute("data-slider-focus")).toBe(false);
      expect(slider.closest("[data-slider-row]")?.hasAttribute("data-slider-focused")).toBe(false);
      expect(onLivePreviewChange).toHaveBeenLastCalledWith(false);
    } finally {
      await dom.dispose();
    }
  });

  it("轻点或竖向滑过滑块不改值、不进入预览", async () => {
    const dom = createReactDomHarness({ resizeObserver: true, animationFrames: 0 });
    const onLivePreviewChange = vi.fn();
    const onLineHeightChange = vi.fn();
    try {
      await dom.render(createElement(AaPopover, { ...baseProps, onLivePreviewChange, onLineHeightChange }));
      const slider = dom.container.querySelector('[role="slider"][aria-label="行高"]') as HTMLElement;
      await dom.dispatch(slider, pointer(dom, "pointerdown", 100, 10));
      await dom.dispatch(slider, pointer(dom, "pointerup", 100, 10));
      await dom.dispatch(slider, pointer(dom, "pointerdown", 100, 10));
      await dom.dispatch(slider, pointer(dom, "pointermove", 104, 40));
      await dom.dispatch(slider, pointer(dom, "pointermove", 140, 60));
      expect(onLivePreviewChange).not.toHaveBeenCalled();
      expect(onLineHeightChange).not.toHaveBeenCalled();
    } finally {
      await dom.dispose();
    }
  });

  it("拖动中途关闭面板：不等抬手就收尾，残留属性清掉，之后的移动也不再改值", async () => {
    const dom = createReactDomHarness({ resizeObserver: true, animationFrames: 0 });
    const onLivePreviewChange = vi.fn();
    const onFontSizeChange = vi.fn();
    try {
      await dom.render(createElement(AaPopover, { ...baseProps, onLivePreviewChange, onFontSizeChange }));
      const dialog = dom.container.querySelector(".aa-popover") as HTMLElement;
      const slider = dom.container.querySelector('[role="slider"][aria-label="字号"]') as HTMLElement;
      dom.define(slider, "getBoundingClientRect", { value: () => ({ left: 0, top: 0, width: 220, height: 40, right: 220, bottom: 40 }) });
      await dom.dispatch(slider, pointer(dom, "pointerdown", 100, 10));
      await dom.dispatch(slider, pointer(dom, "pointermove", 120, 10));
      expect(onLivePreviewChange).toHaveBeenLastCalledWith(true);
      await dom.render(createElement(AaPopover, { ...baseProps, onLivePreviewChange, onFontSizeChange, open: false }));
      expect(onLivePreviewChange).toHaveBeenLastCalledWith(false);
      expect(dialog.hasAttribute("data-slider-focus")).toBe(false);
      expect(dom.container.querySelector("[data-slider-focused]")).toBeNull();
      onFontSizeChange.mockClear();
      await dom.dispatch(slider, pointer(dom, "pointermove", 200, 10));
      expect(onFontSizeChange).not.toHaveBeenCalled();
      // Reopen before the interrupted pointer ever sends its up event.
      await dom.render(createElement(AaPopover, { ...baseProps, onLivePreviewChange, onFontSizeChange, open: true }));
      await dom.dispatch(slider, pointer(dom, "pointerdown", 100, 10));
      await dom.dispatch(slider, pointer(dom, "pointermove", 120, 10));
      await dom.dispatch(slider, pointer(dom, "pointermove", 180, 10));
      expect(onFontSizeChange).toHaveBeenCalled();
      expect(onLivePreviewChange).toHaveBeenLastCalledWith(true);
    } finally {
      await dom.dispose();
    }
  });

  it.each(["blur", "hidden"])("中断补修：%s 后退出拖动，残留移动不改值，新手势可立即开始", async (reason) => {
    const dom = createReactDomHarness({ resizeObserver: true, animationFrames: 0 });
    const onLivePreviewChange = vi.fn();
    const onFontSizeChange = vi.fn();
    try {
      await dom.render(createElement(AaPopover, { ...baseProps, onLivePreviewChange, onFontSizeChange }));
      const slider = dom.container.querySelector('[role="slider"][aria-label="字号"]') as HTMLElement;
      const dialog = dom.container.querySelector(".aa-popover")!;
      dom.rect(slider, { width: 220, height: 40 });
      await dom.dispatch(slider, pointer(dom, "pointerdown", 100, 10));
      await dom.dispatch(slider, pointer(dom, "pointermove", 120, 10));
      expect(onLivePreviewChange).toHaveBeenLastCalledWith(true);
      await dom.run(() => {
        if (reason === "blur") dom.window.dispatchEvent(new dom.window.Event("blur"));
        else {
          dom.define(dom.window.document, "visibilityState", { value: "hidden" });
          dom.window.document.dispatchEvent(new dom.window.Event("visibilitychange"));
        }
      });
      expect(dialog.hasAttribute("data-slider-focus")).toBe(false);
      expect(slider.hasAttribute("data-dragging")).toBe(false);
      expect(onLivePreviewChange).toHaveBeenLastCalledWith(false);
      onFontSizeChange.mockClear();
      await dom.dispatch(slider, pointer(dom, "pointermove", 200, 10));
      expect(onFontSizeChange).not.toHaveBeenCalled();
      await dom.dispatch(slider, pointer(dom, "pointerdown", 100, 10));
      await dom.dispatch(slider, pointer(dom, "pointermove", 120, 10));
      await dom.dispatch(slider, pointer(dom, "pointermove", 180, 10));
      expect(onFontSizeChange).toHaveBeenCalled();
    } finally {
      await dom.dispose();
    }
  });

  describe("自定义 CSS 模板", () => {
    let dom: ReturnType<typeof createReactDomHarness>;
    const onCustomCssChange = vi.fn();
    const render = (customCss: string, open = true) =>
      dom.render(createElement(AaPopover, { ...baseProps, customCss, onCustomCssChange, open }));
    const find = (selector: string) => dom.container.querySelector(selector);
    const click = (selector: string) => dom.click(find(selector)!);
    const chip = (name: string) => Array.from(dom.container.querySelectorAll(".aa-css-chip")).find((el) => el.textContent === name)!;
    const textarea = () => dom.container.querySelector<HTMLTextAreaElement>(".aa-css-textarea")!;
    const nameInput = () => dom.container.querySelector<HTMLInputElement>(".aa-css-name-input")!;
    const change = (input: HTMLInputElement | HTMLTextAreaElement, value: string) =>
      dom.run(() => { input.value = value; Simulate.change(input); });
    const activeName = () => find(".is-disclosure .aa-nav-value")?.textContent;
    const red = "p{color:red}";
    const blue = "p{color:blue}";

    beforeEach(() => {
      dom = createReactDomHarness({ resizeObserver: true, animationFrames: 0 });
      const data = new Map<string, string>();
      vi.stubGlobal("localStorage", {
        getItem: (key: string) => data.get(key) ?? null,
        setItem: (key: string, value: string) => data.set(key, value),
      });
      onCustomCssChange.mockClear();
    });
    afterEach(() => dom.dispose());

    async function openEditor(css = "") {
      await render(css);
      await click(".aa-group-toggle");
      expect(find(".aa-group-toggle")?.getAttribute("aria-expanded")).toBe("true");
      await click(".aa-nav-row.is-disclosure");
    }

    it("保存、重命名、更新、另存、切换，再关闭注入时保留模板", async () => {
      await openEditor();
      expect(textarea().getAttribute("maxLength")).toBe(String(MAX_CUSTOM_CSS_LENGTH));
      await change(textarea(), red);
      await click(".aa-btn-save-template");
      expect(onCustomCssChange).toHaveBeenLastCalledWith(red);
      await render(red);
      expect(nameInput().value).toBe("模板 1");
      await change(nameInput(), "😀".repeat(25));
      expect(nameInput().value).toBe("😀".repeat(24));
      await change(nameInput(), "  颜色  ");
      expect(nameInput().value).toBe("  颜色  ");
      await dom.run(() => Simulate.blur(nameInput()));
      expect(nameInput().value).toBe("颜色");
      expect(activeName()).toBe("颜色");
      await change(textarea(), blue);
      expect(find(".aa-btn-save-css")?.textContent).toBe("更新并应用");
      await click(".aa-btn-save-css");
      expect(onCustomCssChange).toHaveBeenLastCalledWith(blue);
      await render(blue);
      expect(find(".aa-btn-save-template")).toBeNull();
      await change(textarea(), red);
      expect(find(".aa-btn-save-template")?.textContent).toBe("另存为新模板");
      await click(".aa-btn-save-template");
      await render(red);
      const { templates, selectedId } = readCustomCssTemplates();
      expect(templates).toMatchObject([{ name: "颜色", css: blue }, { name: "模板 1", css: red }]);
      expect(selectedId).toBe(templates[1].id);
      await dom.click(chip("颜色"));
      expect(onCustomCssChange).toHaveBeenLastCalledWith(blue);
      await render(blue);
      expect(textarea().value).toBe(blue);
      expect(chip("颜色").getAttribute("aria-pressed")).toBe("true");
      expect(readCustomCssTemplates().selectedId).toBe(templates[0].id);
      await dom.click(chip("无"));
      expect(onCustomCssChange).toHaveBeenLastCalledWith("");
      await render("");
      expect(chip("无").getAttribute("aria-pressed")).toBe("true");
      expect(activeName()).toBe("");
      expect(textarea().value).toBe("");
      expect(readCustomCssTemplates()).toEqual({ templates, selectedId: null });
    });

    it("预设只填入草稿，应用和存为模板都不覆盖原模板", async () => {
      await openEditor(red);
      const original = readCustomCssTemplates();
      const { css } = CUSTOM_CSS_PRESETS[0];
      await dom.click(chip("段首缩进"));
      expect(textarea().value).toBe(css);
      expect(nameInput()).toBeNull();
      expect(activeName()).toBe("已保存 CSS");
      expect(onCustomCssChange).not.toHaveBeenCalled();
      expect(readCustomCssTemplates()).toEqual(original);
      await click(".aa-btn-save-css");
      expect(onCustomCssChange).toHaveBeenCalledExactlyOnceWith(css);
      await render(css);
      expect(activeName()).toBe("已启用");
      await click(".aa-btn-save-template");
      expect(onCustomCssChange).toHaveBeenCalledTimes(1);
      expect(nameInput().value).toBe("段首缩进");
      expect(readCustomCssTemplates().templates).toMatchObject([...original.templates, { name: "段首缩进", css }]);
    });

    it("外部切换后更新为相同 CSS，保留正在编辑的模板选择", async () => {
      const templates = [{ id: "a", name: "A", css: red }, { id: "b", name: "B", css: blue }];
      writeCustomCssTemplates({ templates, selectedId: "a" });
      await openEditor(red);
      await render(blue);
      expect(nameInput().value).toBe("B");
      await change(textarea(), red);
      await click(".aa-btn-save-css");
      await render(red);
      expect(activeName()).toBe("B");
      expect(readCustomCssTemplates().selectedId).toBe("b");
    });

    it("二次确认删除，只有当前生效的模板才清空注入", async () => {
      const templates = [{ id: "a", name: "红", css: red }, { id: "b", name: "蓝", css: blue }];
      writeCustomCssTemplates({ templates, selectedId: "a" });
      await openEditor(red);
      await dom.click(chip("蓝"));
      // The controlled prop still reflects red until the parent commits the switch.
      onCustomCssChange.mockClear();
      await click(".aa-css-delete-btn");
      expect(find(".aa-css-delete-btn")?.textContent).toBe("再点删除");
      expect(readCustomCssTemplates().templates).toHaveLength(2);
      await click(".aa-css-delete-btn");
      expect(onCustomCssChange).not.toHaveBeenCalled();
      expect(readCustomCssTemplates().templates).toEqual([templates[0]]);
      await dom.click(chip("红"));
      await click(".aa-css-delete-btn");
      await click(".aa-css-delete-btn");
      expect(onCustomCssChange).toHaveBeenLastCalledWith("");
      expect(textarea().value).toBe("");
      expect(readCustomCssTemplates()).toEqual({ templates: [], selectedId: null });
    });

    it("重新打开时还原草稿，恢复默认后清空草稿但保留模板", async () => {
      await openEditor(red);
      const saved = readCustomCssTemplates();
      await dom.click(chip("两端对齐"));
      await render(red, false);
      await render(red);
      expect(textarea().value).toBe(red);
      expect(nameInput().value).toBe("已保存 CSS");
      await change(textarea(), blue);
      await render("");
      expect(textarea().value).toBe("");
      expect(find(".aa-btn-save-css")).toBeNull();
      expect(nameInput()).toBeNull();
      expect(readCustomCssTemplates()).toEqual(saved);
    });

    it("跨标签页重新打开时同步最新模板，预设重名自动顺延，纯空白草稿归一化清空", async () => {
      await openEditor();
      await change(textarea(), "   ");
      expect(find(".aa-btn-save-css")).toBeNull();
      // Save a template externally (e.g. another open reader tab) while closed.
      await render("", false);
      writeCustomCssTemplates({ templates: [{ id: "ext1", name: "段首缩进", css: red }], selectedId: null });
      await render("");
      expect(chip("段首缩进")).toBeDefined();
      await dom.click(chip("段首缩进"));
      await render(red);
      expect(activeName()).toBe("段首缩进");
      // Saving the same preset name again avoids duplicate labels.
      const presetChip = Array.from(dom.container.querySelectorAll(".aa-css-chip")).filter((el) => el.textContent === "段首缩进")[1];
      await dom.click(presetChip);
      await click(".aa-btn-save-template");
      await render(CUSTOM_CSS_PRESETS[0].css);
      expect(nameInput().value).toBe("模板 1");
      // Clearing to whitespace normalizes active CSS back to empty.
      await change(textarea(), "  \n ");
      await click(".aa-btn-save-css");
      expect(onCustomCssChange).toHaveBeenLastCalledWith("");
      expect(readCustomCssTemplates().selectedId).toBeNull();
    });

    it("模板已满仍可应用草稿", async () => {
      const templates = Array.from({ length: MAX_CUSTOM_CSS_TEMPLATES }, (_, i) => ({ id: String(i), name: "", css: red }));
      writeCustomCssTemplates({ templates, selectedId: null });
      await openEditor(red);
      expect(activeName()).toBe("模板 1");
      await dom.click(chip("两端对齐"));
      expect(find(".aa-btn-save-template")?.hasAttribute("disabled")).toBe(true);
      expect(find(".aa-btn-save-template")?.getAttribute("title")).toBe(`最多保存 ${MAX_CUSTOM_CSS_TEMPLATES} 个模板`);
      await click(".aa-btn-save-css");
      expect(onCustomCssChange).toHaveBeenCalledExactlyOnceWith(CUSTOM_CSS_PRESETS[1].css);
    });
  });

  it("分页版式显示三态插图排版，滚动模式隐藏", () => {
    const paged = html({ illustrationLayout: "inline", onIllustrationLayoutChange: vi.fn() });
    expect(paged).toContain("插图排版");
    expect(paged).toMatch(/role="radio" aria-checked="true"[^>]*>随文</);
    expect(paged).toContain("自动");
    expect(paged).toContain("占页");
    const scroll = html({
      readingMode: "scroll",
      illustrationLayout: "inline",
      onIllustrationLayoutChange: vi.fn(),
    });
    expect(scroll).not.toContain("插图排版");
  });

  it("P1-1: suppresses exit closing animation on suspend, preserves scroll on resume, and keeps backdrop-filter during close", async () => {
    const { readFileSync } = await import("node:fs");
    const { resolve } = await import("node:path");
    const css = readFileSync(resolve(process.cwd(), "src/ui/aaPopover.css"), "utf8");
    const closingBlock = css.match(/\.aa-popover\.is-closing\s*\{[^}]*\}/)?.[0] ?? "";
    expect(closingBlock).toContain("animation: var(--popover-exit);");
    expect(closingBlock).not.toContain("backdrop-filter: none");
    expect(closingBlock).not.toContain("-webkit-backdrop-filter: none");
    // Vendor-prefixed -webkit-backdrop-filter must always precede standard backdrop-filter so
    // LightningCSS preserves the unprefixed property in production bundles.
    for (const [, block] of css.matchAll(/\{([^{}]+)\}/g)) {
      const webkitIdx = block.search(/(?:^|[;\s])-webkit-backdrop-filter\s*:/);
      const stdIdx = block.search(/(?:^|[;\s])backdrop-filter\s*:/);
      if (webkitIdx >= 0 && stdIdx >= 0) {
        expect(webkitIdx).toBeLessThan(stdIdx);
      }
    }
    expect(css).toMatch(/\.aa-popover\.is-warm,\s*\.aa-popover\.is-suspended\s*\{[^}]*animation:\s*none\s*!important;/s);
    expect(css).toContain(".aa-popover.is-warm:not(.is-paint-warm):not(.is-suspended)");

    const dom = createReactDomHarness({ resizeObserver: true, animationFrames: 0 });
    const onClose = vi.fn();
    const onPrepared = vi.fn();
    try {
      await dom.render(createElement(AaPopover, { ...baseProps, open: true, suspended: false, onClose, onPrepared }));
      const popover = dom.container.querySelector(".aa-popover") as HTMLElement;
      const body = dom.container.querySelector(".aa-main-body") as HTMLElement;
      body.scrollTop = 148;

      // Even if a backdrop close started, entering suspended cancels exit animation immediately.
      await dom.click(dom.container.querySelector(".aa-popover-backdrop")!);
      expect(popover.classList.contains("is-closing")).toBe(true);

      await dom.render(createElement(AaPopover, { ...baseProps, open: false, suspended: true, onClose, onPrepared }));
      expect(popover.classList.contains("is-closing")).toBe(false);
      expect(popover.classList.contains("is-warm")).toBe(true);
      expect(popover.classList.contains("is-suspended")).toBe(true);
      expect(dom.container.querySelector(".aa-popover-backdrop")).toBeNull();
      expect(body.scrollTop).toBe(148);
      expect(onClose).not.toHaveBeenCalled();
      expect(onPrepared).not.toHaveBeenCalled();

      // Returning from sub-page resumes cleanly in place without resetting scroll.
      await dom.render(createElement(AaPopover, { ...baseProps, open: true, suspended: false, onClose }));
      expect(popover.classList.contains("is-resumed")).toBe(true);
      expect(popover.classList.contains("is-suspended")).toBe(false);
      expect(popover.classList.contains("is-closing")).toBe(false);
      expect(body.scrollTop).toBe(148);

      // Dismissing Aa after a sub-page round-trip clears is-resumed so is-closing animates out.
      await dom.click(dom.container.querySelector(".aa-popover-backdrop")!);
      expect(popover.classList.contains("is-closing")).toBe(true);
      expect(popover.classList.contains("is-resumed")).toBe(false);
    } finally {
      await dom.dispose();
    }
  });
});

describe("Aa 自定义主题", () => {
  const base: AaPopoverProps = {
    fontSize: 18, onFontSizeChange: vi.fn(), onFontDec: vi.fn(), onFontInc: vi.fn(),
    theme: "c:c7edcc2b3a2e3f7d4e", onThemeChange: vi.fn(),
    onOpenFontSettings: vi.fn(), onLineHeightChange: vi.fn(), onClose: vi.fn(),
  };
  const controls = (count: number) => ({
    themes: Array.from({ length: count }, (_, i) => ({ id: `t${i}`, name: i === 0 ? "护眼绿" : "", background: "#c7edcc", foreground: "#2b3a2e", accent: "#3f7d4e" })),
    activeId: "t0",
    canCreate: count < 6,
    select: vi.fn(), create: vi.fn(() => "new"), setColors: vi.fn(), rename: vi.fn(), remove: vi.fn(),
  });

  it("自定义主题排在内置主题后面；选中的带编辑笔；满 6 个时“新建”不可点", () => {
    const full = renderToStaticMarkup(createElement(AaPopover, { ...base, customThemes: controls(6) }));
    expect(full).toContain("ui-theme-cards is-row");
    expect(full.match(/class="ui-theme-card-edit"/g)).toHaveLength(1);
    expect(full).toContain("护眼绿");
    expect(full).toContain("我的主题 2");
    expect(full).toMatch(/<button type="button" class="ui-theme-card is-new" disabled=""[^>]*title="最多 6 个自定义主题"/);
    const roomy = renderToStaticMarkup(createElement(AaPopover, { ...base, customThemes: controls(2) }));
    expect(roomy).not.toMatch(/ui-theme-card is-new" disabled/);
  });

  it("鼠标：滚轮先横滚主题行、到头交还面板；按住拖动平移且松手不选中", async () => {
    const dom = createReactDomHarness({ resizeObserver: true, animationFrames: 0 });
    const custom = controls(6);
    const onThemeChange = vi.fn();
    try {
      await dom.render(createElement(AaPopover, { ...base, theme: "light", onThemeChange, customThemes: { ...custom, activeId: null } }));
      const row = dom.container.querySelector(".ui-theme-cards.is-row") as HTMLElement;
      Object.defineProperty(row, "scrollWidth", { configurable: true, value: 800 });
      Object.defineProperty(row, "clientWidth", { configurable: true, value: 300 });
      Object.defineProperty(row, "scrollBy", { configurable: true, value: ({ left }: { left: number }) => { row.scrollLeft += left; } });
      row.scrollLeft = 0;
      const pointer = (type: string, x: number) =>
        Object.assign(new dom.window.Event(type, { bubbles: true, cancelable: true }), { pointerId: 3, pointerType: "mouse", button: 0, clientX: x, clientY: 20 });
      const wheel = (deltaY: number, deltaX = 0) =>
        Object.assign(new dom.window.Event("wheel", { bubbles: true, cancelable: true }), { deltaX, deltaY, deltaMode: 0, ctrlKey: false });

      const down = wheel(100);
      await dom.dispatch(row, down);
      expect(row.scrollLeft).toBe(100);
      expect(down.defaultPrevented).toBe(true);
      // A sideways touchpad swipe is the browser's own.
      const sideways = wheel(5, 40);
      await dom.dispatch(row, sideways);
      expect(sideways.defaultPrevented).toBe(false);
      row.scrollLeft = 500;
      const atEnd = wheel(100);
      await dom.dispatch(row, atEnd);
      expect(atEnd.defaultPrevented).toBe(false);

      row.scrollLeft = 200;
      const card = row.querySelectorAll(".ui-theme-card")[1] as HTMLElement;
      await dom.dispatch(card, pointer("pointerdown", 150));
      await dom.dispatch(row, pointer("pointermove", 152));
      expect(row.scrollLeft).toBe(200);
      await dom.dispatch(row, pointer("pointermove", 90));
      expect(row.scrollLeft).toBe(260);
      expect(row.classList.contains("is-dragging")).toBe(true);
      // The release and its click arrive together, as a browser sends them.
      await dom.run(() => {
        row.dispatchEvent(pointer("pointerup", 90));
        card.dispatchEvent(new dom.window.Event("click", { bubbles: true }));
      });
      expect(onThemeChange).not.toHaveBeenCalled();
      expect(row.classList.contains("is-dragging")).toBe(false);
      await new Promise((resolve) => setTimeout(resolve, 5));
      // A plain click right after still chooses.
      await dom.dispatch(card, pointer("pointerdown", 150));
      await dom.dispatch(card, pointer("pointerup", 150));
      await dom.click(card);
      expect(onThemeChange).toHaveBeenCalledTimes(1);
      expect(onThemeChange).toHaveBeenCalledWith("sepia");
    } finally {
      await dom.dispose();
    }
  });

  it("点编辑笔在面板里换成编辑页，改色立即提交，返回回到主页", async () => {
    const dom = createReactDomHarness({ resizeObserver: true, animationFrames: 0 });
    const custom = controls(2);
    try {
      await dom.render(createElement(AaPopover, { ...base, customThemes: custom }));
      await dom.click(dom.container.querySelector(".ui-theme-card-edit")!);
      expect(dom.container.querySelector(".aa-main-body")).toBeNull();
      expect(dom.container.querySelector(".aa-subpage-title")?.textContent).toBe("编辑主题");
      expect((dom.container.querySelector(".cte-name") as HTMLInputElement).value).toBe("护眼绿");
      await dom.click(dom.container.querySelector('.cte-swatch[aria-label="#141b26"]')!);
      expect(custom.setColors).toHaveBeenCalledWith("t0", { background: "#141b26", foreground: "#2b3a2e", accent: "#3f7d4e" });
      await dom.click(dom.container.querySelector(".aa-back-btn")!);
      expect(dom.container.querySelector(".aa-main-body")).not.toBeNull();
    } finally {
      await dom.dispose();
    }
  });

  it("删除要点两次", async () => {
    const dom = createReactDomHarness({ resizeObserver: true, animationFrames: 0 });
    const custom = controls(1);
    try {
      await dom.render(createElement(AaPopover, { ...base, customThemes: custom }));
      await dom.click(dom.container.querySelector(".ui-theme-card-edit")!);
      const remove = dom.container.querySelector(".cte-delete")!;
      await dom.click(remove);
      expect(custom.remove).not.toHaveBeenCalled();
      expect(remove.textContent).toBe("再点一次删除");
      await dom.click(remove);
      expect(custom.remove).toHaveBeenCalledWith("t0");
    } finally {
      await dom.dispose();
    }
  });
});
