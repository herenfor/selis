import { useEffect, useLayoutEffect, useRef, useState } from "react";
import { useUiText } from "../../ui/localization/UiLanguageProvider";
import { ChevronRightIcon } from "../../ui/readerIcons";
import {
  CUSTOM_CSS_PRESETS,
  MAX_CUSTOM_CSS_LENGTH,
  MAX_CUSTOM_CSS_TEMPLATE_NAME,
  MAX_CUSTOM_CSS_TEMPLATES,
  clampCssTemplateName,
  newCssTemplateId,
  nextCssTemplateName,
  readCustomCssTemplates,
  resolveActiveCssTemplateId,
  writeCustomCssTemplates,
  type CustomCssTemplate,
  type StoredCustomCssTemplates,
} from "./customCssTemplates";

type Props = {
  customCss: string;
  onCustomCssChange: (css: string) => void;
  open: boolean;
  popoverOpen: boolean;
  onToggleOpen: () => void;
};

export function CustomCssTemplateSection({ customCss, onCustomCssChange, open, popoverOpen, onToggleOpen }: Props) {
  const { t } = useUiText();
  const [stored, setStored] = useState(() => readCustomCssTemplates(customCss, t("aa.css.migratedName")));
  const { templates } = stored;
  const activeId = resolveActiveCssTemplateId(stored, customCss);
  const [editingId, setEditingId] = useState(activeId);
  const [cssDraft, setCssDraft] = useState(customCss);
  const [presetName, setPresetName] = useState("");
  const [confirmDelete, setConfirmDelete] = useState(false);
  const selectedIndex = templates.findIndex((item) => item.id === editingId);
  const selectedTemplate = templates[selectedIndex] ?? null;
  const activeIndex = templates.findIndex((item) => item.id === activeId);
  const defaultName = (n: number) => t("aa.css.defaultName", { n });
  const displayName = (index: number) => templates[index].name.trim() || defaultName(index + 1);
  const effectiveDraft = cssDraft.trim() ? cssDraft : "";
  const canSaveAs = !!effectiveDraft && cssDraft !== selectedTemplate?.css;
  const updating = selectedTemplate !== null && canSaveAs;
  const canApply = updating || effectiveDraft !== customCss;
  const full = templates.length >= MAX_CUSTOM_CSS_TEMPLATES;

  function loadDraft(css: string, id: string | null, suggestedName = "") {
    setCssDraft(css);
    setEditingId(id);
    setPresetName(suggestedName);
    setConfirmDelete(false);
  }

  // Editing and applying are separate. Only an external change or reopening discards a draft.
  const committedCssRef = useRef(customCss);
  const wasOpen = useRef(popoverOpen);
  const migratedNameRef = useRef(t("aa.css.migratedName"));
  migratedNameRef.current = t("aa.css.migratedName");
  useLayoutEffect(() => {
    const reopened = popoverOpen && !wasOpen.current;
    wasOpen.current = popoverOpen;
    if (!reopened && committedCssRef.current === customCss) return;
    committedCssRef.current = customCss;
    if (reopened) {
      const latest = readCustomCssTemplates(customCss, migratedNameRef.current);
      setStored(latest);
      loadDraft(customCss, resolveActiveCssTemplateId(latest, customCss));
      return;
    }
    loadDraft(customCss, activeId);
  }, [customCss, activeId, popoverOpen]);

  useEffect(() => {
    if (!confirmDelete) return;
    const timer = window.setTimeout(() => setConfirmDelete(false), 3000);
    return () => window.clearTimeout(timer);
  }, [confirmDelete]);

  function persist(next: StoredCustomCssTemplates) {
    setStored(next);
    writeCustomCssTemplates(next);
  }

  function select(template: CustomCssTemplate | null) {
    const selectedId = template?.id ?? null;
    const css = template?.css ?? "";
    persist({ templates, selectedId });
    loadDraft(css, selectedId);
    if (css !== customCss) onCustomCssChange(css);
  }

  function updateSelected(patch: { name: string } | { css: string }) {
    const next = templates.map((item) => item.id === editingId ? { ...item, ...patch } : item);
    persist({ templates: next, selectedId: editingId });
  }

  function remove(template: CustomCssTemplate) {
    if (!confirmDelete) return setConfirmDelete(true);
    const active = template.id === activeId;
    const selectedId = active ? null : activeId;
    persist({ templates: templates.filter((item) => item.id !== template.id), selectedId });
    loadDraft(active ? "" : customCss, selectedId);
    if (active) onCustomCssChange("");
  }

  function apply() {
    if (updating) updateSelected({ css: effectiveDraft });
    else if (!effectiveDraft) {
      persist({ templates, selectedId: null });
      loadDraft("", null);
    } else {
      // Keep an applied preset detached and retain its suggested name for Save as template.
      committedCssRef.current = effectiveDraft;
    }
    if (effectiveDraft !== customCss) onCustomCssChange(effectiveDraft);
  }

  function saveAs() {
    const id = newCssTemplateId(templates.map((item) => item.id));
    const suggested = clampCssTemplateName(presetName);
    const name = suggested && !templates.some((item) => item.name === suggested)
      ? suggested
      : nextCssTemplateName(templates, defaultName);
    persist({ templates: [...templates, { id, name, css: cssDraft }], selectedId: id });
    loadDraft(cssDraft, id);
    if (cssDraft !== customCss) onCustomCssChange(cssDraft);
  }

  return <>
    <button type="button" className="aa-nav-row is-disclosure" aria-expanded={open} onClick={onToggleOpen}>
      <span className="aa-nav-label">{t("aa.css.inject")}</span>
      <span className="aa-nav-value">{activeIndex >= 0 ? displayName(activeIndex) : customCss.trim() ? t("aa.css.on") : ""}</span>
      <ChevronRightIcon size={14} className="aa-chevron" />
    </button>
    {open && <div className="aa-css-editor-section">
      <span className="aa-css-hint">{t("aa.css.templates")}</span>
      <div className="aa-css-chips">
        <button type="button" className="aa-css-chip" aria-pressed={!customCss.trim() && selectedTemplate === null}
          onClick={() => select(null)}>{t("aa.css.none")}</button>
        {templates.map((item, index) => (
          <button type="button" className="aa-css-chip" key={item.id} aria-pressed={selectedTemplate?.id === item.id}
            title={displayName(index)} onClick={() => select(item)}>{displayName(index)}</button>
        ))}
      </div>
      {selectedTemplate && <div className="aa-css-toolbar">
        <input className="aa-css-name-input" aria-label={t("aa.css.templateName")} placeholder={defaultName(selectedIndex + 1)}
          value={selectedTemplate.name}
          onChange={(e) => updateSelected({ name: Array.from(e.target.value).slice(0, MAX_CUSTOM_CSS_TEMPLATE_NAME).join("") })}
          onBlur={() => {
            const name = selectedTemplate.name.trim();
            if (name !== selectedTemplate.name) updateSelected({ name });
          }} />
        <button type="button" className="ui-text-btn aa-css-delete-btn" onClick={() => remove(selectedTemplate)}>
          {confirmDelete ? t("aa.css.deleteConfirm") : t("aa.css.delete")}
        </button>
      </div>}
      <span className="aa-css-hint">{t("aa.css.presets")}</span>
      <div className="aa-css-chips">
        {CUSTOM_CSS_PRESETS.map((preset) => (
          <button type="button" className="aa-css-chip" key={preset.id}
            onClick={() => loadDraft(preset.css, null, t(preset.nameKey))}>{t(preset.nameKey)}</button>
        ))}
      </div>
      <span className="aa-css-hint">{t("aa.css.hint")}</span>
      <textarea className="aa-css-textarea" rows={4} aria-label={t("aa.css.inject")} placeholder={t("aa.css.placeholderLong")}
        maxLength={MAX_CUSTOM_CSS_LENGTH} value={cssDraft}
        onChange={(e) => {
          setCssDraft(e.target.value);
          if (!e.target.value.trim()) setPresetName("");
        }} />
      {(canSaveAs || canApply) && <div className="aa-css-actions">
        {canApply && (
          <button type="button" className="ui-btn is-primary aa-btn-save-css" onClick={apply}>
            {updating ? t("aa.css.updateTemplate") : t("aa.css.save")}
          </button>
        )}
        {canSaveAs && (
          <button type="button" className="ui-btn aa-btn-save-template" onClick={saveAs} disabled={full}
            title={full ? t("aa.css.templatesFull", { max: MAX_CUSTOM_CSS_TEMPLATES }) : undefined}>
            {selectedTemplate ? t("aa.css.saveAsNew") : t("aa.css.saveAsTemplate")}
          </button>
        )}
      </div>}
    </div>}
  </>;
}
