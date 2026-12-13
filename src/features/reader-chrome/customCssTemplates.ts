import { safeLocalStorage } from "../../platform/safeLocalStorage";
import type { PlainMessageKey } from "../../ui/localization/core";

export const CUSTOM_CSS_TEMPLATES_STORAGE_KEY = "epub-reader:custom-css-templates-v1";
export const MAX_CUSTOM_CSS_TEMPLATES = 12;
export const MAX_CUSTOM_CSS_TEMPLATE_NAME = 24;
export const MAX_CUSTOM_CSS_LENGTH = 32_768;

export type CustomCssTemplate = { id: string; name: string; css: string };
export type StoredCustomCssTemplates = { templates: CustomCssTemplate[]; selectedId: string | null };
export type CustomCssPreset = { id: string; nameKey: PlainMessageKey; css: string };

export const CUSTOM_CSS_PRESETS: readonly CustomCssPreset[] = [
  {
    id: "cjk-indent",
    nameKey: "aa.css.preset.cjkIndent",
    css: `#epub-viewer p {
  text-indent: 2em !important;
  margin-top: 0.45em !important;
  margin-bottom: 0.45em !important;
}`,
  },
  {
    id: "justify",
    nameKey: "aa.css.preset.justify",
    css: `#epub-viewer p {
  text-align: justify !important;
  hyphens: auto;
  -webkit-hyphens: auto;
}`,
  },
  {
    id: "normalize-type",
    nameKey: "aa.css.preset.normalizeType",
    css: `#epub-viewer :is(p, li) {
  font-size: 1rem !important;
}
#epub-viewer :is(p, blockquote) {
  margin-left: 0 !important;
  margin-right: 0 !important;
}`,
  },
  {
    id: "reset-colors",
    nameKey: "aa.css.preset.resetColors",
    css: `#epub-viewer :is(div, section, article, p, span, blockquote, li, td, th) {
  background-color: transparent !important;
  color: inherit !important;
}`,
  },
];

export function isValidCustomCss(value: unknown): value is string {
  return typeof value === "string" && value.length <= MAX_CUSTOM_CSS_LENGTH;
}

export function clampCssTemplateName(name: string): string {
  return Array.from(name.trim()).slice(0, MAX_CUSTOM_CSS_TEMPLATE_NAME).join("");
}

export function sanitizeCustomCssTemplates(value: unknown): CustomCssTemplate[] {
  if (!Array.isArray(value)) return [];
  const seen = new Set<string>();
  const templates: CustomCssTemplate[] = [];
  for (const raw of value) {
    if (templates.length >= MAX_CUSTOM_CSS_TEMPLATES) break;
    if (!raw || typeof raw !== "object") continue;
    const { id, name, css } = raw as Record<string, unknown>;
    if (typeof id !== "string" || !/^[a-z0-9]{1,16}$/.test(id) || seen.has(id)) continue;
    if (!isValidCustomCss(css) || !css.trim()) continue;
    seen.add(id);
    templates.push({ id, name: typeof name === "string" ? clampCssTemplateName(name) : "", css });
  }
  return templates;
}

export function newCssTemplateId(taken: Iterable<string>, random = Math.random): string {
  const used = new Set(taken);
  for (;;) {
    const id = Math.floor(random() * 36 ** 8).toString(36).padStart(8, "0");
    if (!used.has(id)) return id;
  }
}

export function nextCssTemplateName(templates: readonly CustomCssTemplate[], format: (n: number) => string): string {
  const names = new Set(templates.map((template) => template.name));
  for (let n = 1; ; n++) {
    const name = clampCssTemplateName(format(n));
    if (!names.has(name)) return name;
  }
}

export function resolveActiveCssTemplateId(state: StoredCustomCssTemplates, activeCss: string): string | null {
  if (!activeCss.trim()) return null;
  const { templates, selectedId } = state;
  if (templates.some((item) => item.id === selectedId && item.css === activeCss)) return selectedId;
  return templates.find((item) => item.css === activeCss)?.id ?? null;
}

export function readCustomCssTemplates(legacyCss?: string, legacyName?: string): StoredCustomCssTemplates {
  const empty = { templates: [], selectedId: null };
  const raw = safeLocalStorage.readItem(CUSTOM_CSS_TEMPLATES_STORAGE_KEY);
  if (raw === undefined) return empty;
  if (raw === null) {
    if (!isValidCustomCss(legacyCss) || !legacyCss.trim()) return empty;
    const id = newCssTemplateId([]);
    const name = clampCssTemplateName(legacyName ?? "") || "CSS 1";
    const seeded = { templates: [{ id, name, css: legacyCss }], selectedId: id };
    writeCustomCssTemplates(seeded);
    return seeded;
  }
  try {
    const state = JSON.parse(raw);
    const templates = sanitizeCustomCssTemplates(state?.templates);
    const selectedId = templates.find((item) => item.id === state.selectedId)?.id ?? null;
    return { templates, selectedId };
  } catch {
    return empty;
  }
}

export function writeCustomCssTemplates(state: StoredCustomCssTemplates): boolean {
  return safeLocalStorage.setItem(CUSTOM_CSS_TEMPLATES_STORAGE_KEY, JSON.stringify(state));
}
