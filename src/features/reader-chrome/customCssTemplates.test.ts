import { afterEach, describe, expect, it, vi } from "vitest";
import { safeLocalStorage } from "../../platform/safeLocalStorage";
import { buildUserCss } from "../chapter-pipeline/chapterStyles";
import {
  CUSTOM_CSS_PRESETS,
  CUSTOM_CSS_TEMPLATES_STORAGE_KEY,
  MAX_CUSTOM_CSS_LENGTH,
  MAX_CUSTOM_CSS_TEMPLATE_NAME,
  MAX_CUSTOM_CSS_TEMPLATES,
  newCssTemplateId,
  nextCssTemplateName,
  readCustomCssTemplates,
  resolveActiveCssTemplateId,
  sanitizeCustomCssTemplates,
  writeCustomCssTemplates,
} from "./customCssTemplates";

const css = "p { margin: 0; }";
const empty = { templates: [], selectedId: null };
const first = { id: "a", name: "CSS 1", css };

afterEach(() => {
  vi.restoreAllMocks();
  vi.unstubAllGlobals();
});

describe("custom CSS templates", () => {
  it("keeps valid unique IDs in order and limits names by code point and CSS by length", () => {
    const name = "😀".repeat(MAX_CUSTOM_CSS_TEMPLATE_NAME);
    const limit = css.padEnd(MAX_CUSTOM_CSS_LENGTH);
    const templates = sanitizeCustomCssTemplates([
      null, { id: "A", css }, { id: "a-b", css }, { id: "x".repeat(17), css },
      { id: "a", css: "  \n" }, { id: "a", css: 1 }, { id: "a", css: limit + "!" },
      { id: "a", name: `  ${name}extra`, css: limit }, first,
      ...Array.from({ length: 16 }, (_, i) => ({ id: String(i), css })),
    ]);
    expect(templates).toHaveLength(MAX_CUSTOM_CSS_TEMPLATES);
    expect(templates[0]).toEqual({ id: "a", name, css: limit });
    expect(templates[1]).toEqual({ id: "0", name: "", css });
    expect(sanitizeCustomCssTemplates({})).toEqual([]);
  });

  it("skips taken IDs and fills the first gap in localized names", () => {
    const random = vi.fn().mockReturnValueOnce(0).mockReturnValueOnce(0.5);
    expect(newCssTemplateId(["00000000"], random)).toBe("i0000000");
    expect(nextCssTemplateName([first, { ...first, id: "b", name: "CSS 3" }], (n) => ` CSS ${n} `)).toBe("CSS 2");
  });

  it("seeds only a missing key once and never resurrects a deleted template", () => {
    const data = new Map<string, string>();
    const setItem = vi.fn((key: string, value: string) => data.set(key, value));
    vi.stubGlobal("localStorage", { getItem: (key: string) => data.get(key) ?? null, setItem });
    expect(readCustomCssTemplates("  ")).toEqual(empty);
    expect(readCustomCssTemplates("x".repeat(MAX_CUSTOM_CSS_LENGTH + 1))).toEqual(empty);
    expect(setItem).not.toHaveBeenCalled();
    const seeded = readCustomCssTemplates(css, " Saved CSS ");
    expect(seeded.selectedId).toMatch(/^[a-z0-9]{8}$/);
    expect(seeded.templates).toEqual([{ id: seeded.selectedId, name: "Saved CSS", css }]);
    expect(readCustomCssTemplates("p{}")).toEqual(seeded);
    expect(setItem).toHaveBeenCalledExactlyOnceWith(CUSTOM_CSS_TEMPLATES_STORAGE_KEY, JSON.stringify(seeded));
    expect(writeCustomCssTemplates(empty)).toBe(true);
    expect(readCustomCssTemplates(css)).toEqual(empty);
    expect(setItem).toHaveBeenCalledTimes(2);
  });

  it("never seeds unreadable storage or invalid JSON, and drops stale selections", () => {
    const write = vi.spyOn(safeLocalStorage, "setItem");
    vi.stubGlobal("localStorage", undefined);
    expect(readCustomCssTemplates(css)).toEqual(empty);
    vi.stubGlobal("localStorage", { getItem: () => { throw new Error("blocked"); } });
    expect(readCustomCssTemplates(css)).toEqual(empty);
    vi.stubGlobal("localStorage", { getItem: () => "{" });
    expect(readCustomCssTemplates(css)).toEqual(empty);
    vi.stubGlobal("localStorage", { getItem: () => JSON.stringify({ templates: [first], selectedId: "b" }) });
    expect(readCustomCssTemplates(css)).toEqual({ templates: [first], selectedId: null });
    expect(write).not.toHaveBeenCalled();
  });

  it("prefers the selected exact match, then the first match, and ignores blank CSS", () => {
    const templates = [first, { ...first, id: "b" }, { ...first, id: "c", css: " " }];
    expect(resolveActiveCssTemplateId({ templates, selectedId: "b" }, css)).toBe("b");
    expect(resolveActiveCssTemplateId({ templates, selectedId: "c" }, css)).toBe("a");
    expect(resolveActiveCssTemplateId({ templates, selectedId: "c" }, " ")).toBeNull();
    expect(resolveActiveCssTemplateId({ templates, selectedId: "a" }, css + " ")).toBeNull();
  });

  it("injects the four viewer-scoped presets and saved styles verbatim at L2", () => {
    expect(CUSTOM_CSS_PRESETS).toHaveLength(4);
    for (const preset of CUSTOM_CSS_PRESETS) expect(preset.css).toMatch(/^#epub-viewer /);
    for (const item of [...CUSTOM_CSS_PRESETS, first]) {
      expect(buildUserCss(item.css)).toBe(`/* [L2] 用户自定义 CSS（允许覆盖） */\n${item.css}`);
    }
    expect(buildUserCss("")).toBe("");
  });
});
