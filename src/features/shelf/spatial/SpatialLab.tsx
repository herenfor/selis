import { useEffect, useLayoutEffect, useRef, useState } from "react";
import { Segmented } from "../../../ui/controls/Segmented";
import { Switch } from "../../../ui/controls/Switch";
import { useUiText } from "../../../ui/localization/UiLanguageProvider";
import { popoverCloseMs, useExitPresence } from "../../../ui/menuMotion";
import { useDismissLayer } from "../../../ui/useDismissLayer";
import {
  CONFIRM_SPLATS, DEFAULT_SPLATS, MIN_SPLATS, SPATIAL_SEASONS, SPLAT_PRESETS,
  compactCount, computeSplatAllocation, type SpatialPrefs,
} from "./spatialTypes";

interface LabProps {
  prefs: SpatialPrefs;
  update(patch: Partial<SpatialPrefs>): void;
  reset(): void;
  build(count: number, highPerf: boolean): void;
}

export function SpatialLab({ prefs, update, reset, build }: LabProps) {
  const { t } = useUiText();
  const host = useRef<HTMLDivElement>(null);
  const [open, setOpen] = useState(false);
  const { present, closing } = useExitPresence(open, popoverCloseMs);
  const [draft, setDraft] = useState<number | null>(null);
  useDismissLayer(open, () => setOpen(false));
  useEffect(() => {
    if (!open) return;
    const outside = (e: PointerEvent) => {
      if (!host.current?.contains(e.target as Node)) setOpen(false);
    };
    document.addEventListener("pointerdown", outside);
    return () => document.removeEventListener("pointerdown", outside);
  }, [open]);

  function confirmBudget(count: number) {
    setOpen(false);
    setDraft(count);
  }

  const modern = prefs.style === "foreedge";
  const changed = prefs.splats !== DEFAULT_SPLATS;
  const title = t("spatialShelf.settings");
  return <div ref={host} className="spatial-lab">
    <button type="button" aria-label={title} title={title} aria-haspopup="dialog" aria-expanded={open} onClick={() => setOpen(!open)}>
      <svg width="18" height="18" viewBox="0 0 20 20" fill="none" stroke="currentColor" strokeWidth="1.5" strokeLinecap="round" aria-hidden="true">
        <path d="M3 6h2m4 0h8M3 14h8m4 0h2" />
        <circle cx="7" cy="6" r="2" /><circle cx="13" cy="14" r="2" />
      </svg>
    </button>
    {present && <div className={`spatial-popover spatial-surface${closing ? " is-closing" : ""}`} role="dialog" aria-label={title}>
      <header>
        <h2>{title}</h2>
        <button type="button" className="spatial-link" onClick={reset}>{t("spatialShelf.reset")}</button>
      </header>
      <div className="spatial-field">
        {t("spatialShelf.style")}
        <Segmented variant="fill" label={t("spatialShelf.style")} value={prefs.style} onChange={style => update({ style })}
          options={(["zheshan", "foreedge"] as const).map(value => ({ value, label: t(`spatialShelf.${value}`) }))} />
      </div>
      <div className="spatial-field">
        {t("spatialShelf.camera")}
        {modern ? <Segmented variant="fill" label={t("spatialShelf.camera")} value={prefs.fcam} onChange={fcam => update({ fcam })}
          options={(["oblique", "panorama", "front"] as const).map(value => ({ value, label: t(`spatialShelf.${value}`) }))} />
          : <Segmented variant="fill" label={t("spatialShelf.camera")} value={prefs.cam} onChange={cam => update({ cam })}
            options={(["spine", "covers", "aerial"] as const).map(value => ({ value, label: t(`spatialShelf.${value}`) }))} />}
      </div>
      <div className="spatial-field">
        {t("spatialShelf.season")}
        <Segmented variant="fill" className="spatial-seasons" label={t("spatialShelf.season")} value={prefs.season}
          onChange={season => update({ season })}
          options={(["auto", ...SPATIAL_SEASONS] as const).map(value => ({ value, label: t(`spatialShelf.${value}`) }))} />
      </div>
      {modern && <section>
        <h3>{t("spatialShelf.cloudSection")}</h3>
        <div className="spatial-field">
          {t("spatialShelf.palette")}
          <Segmented variant="fill" label={t("spatialShelf.palette")} value={prefs.palette} onChange={palette => update({ palette })}
            options={(["goldSilver", "monoGold"] as const).map(value => ({ value, label: t(`spatialShelf.${value}`) }))} />
        </div>
        <label>{t("spatialShelf.trace")}<Switch inRow checked={prefs.trace} onChange={trace => update({ trace })} /></label>
        <label>{t("spatialShelf.dotScale")}
          <input type="range" min="0.6" max="1.8" step="0.1" value={prefs.dotScale} onChange={e => update({ dotScale: e.target.valueAsNumber })} />
          <span>{prefs.dotScale.toFixed(1)}×</span>
        </label>
        <div className="spatial-field">
          <div className="spatial-density">
            {t("spatialShelf.density")}
            <span>{compactCount(prefs.splats)}</span>
            {prefs.highPerf && <small>{t("spatialShelf.highPerfTag")}</small>}
            {changed && <button type="button" className="spatial-link" onClick={() => build(DEFAULT_SPLATS, false)}>{t("spatialShelf.restore")}</button>}
          </div>
          <div className="spatial-presets">
            {SPLAT_PRESETS.map(n => <button type="button" key={n} aria-pressed={prefs.splats === n}
              onClick={() => n > CONFIRM_SPLATS ? confirmBudget(n) : build(n, false)}>
              {n === DEFAULT_SPLATS ? t("spatialShelf.default") : compactCount(n)}
            </button>)}
          </div>
          <button type="button" className="spatial-custom" onClick={() => confirmBudget(prefs.splats)}>{t("spatialShelf.custom")}</button>
        </div>
      </section>}
      <p className="spatial-hint"><span>{t("spatialShelf.hint")}</span><span>{t("spatialShelf.touchHint")}</span></p>
    </div>}
    {draft !== null && <BuildDialog initial={draft} highPerf={prefs.highPerf} onCancel={() => setDraft(null)}
      build={(count, highPerf) => { setDraft(null); build(count, highPerf); }} />}
  </div>;
}

function BuildDialog(props: Pick<LabProps, "build"> & { initial: number; highPerf: boolean; onCancel(): void }) {
  const { t } = useUiText();
  const ref = useRef<HTMLDialogElement>(null);
  const [value, setValue] = useState(String(props.initial));
  const [highPerf, setHighPerf] = useState(props.highPerf);
  useDismissLayer(true, props.onCancel);
  useLayoutEffect(() => {
    const dialog = ref.current!;
    dialog.showModal();
    return () => dialog.close();
  }, []);
  const count = Number(value);
  const valid = Number.isInteger(count) && count >= MIN_SPLATS;
  const { mountain, perBook, layers, vboMB } = computeSplatAllocation(count);
  const tier = count <= CONFIRM_SPLATS ? "normal" : count <= 300_000 ? "medium" : count <= 1_000_000 ? "gpu" : "heavy";

  return <dialog ref={ref} className="spatial-confirm spatial-surface" aria-label={t("spatialShelf.density")} onCancel={props.onCancel}>
    <form onSubmit={e => { e.preventDefault(); props.build(count, highPerf && count > CONFIRM_SPLATS); }}>
      <label>{t("spatialShelf.count")}
        <input autoFocus required type="number" min={MIN_SPLATS} value={value} onChange={e => setValue(e.target.value)} />
      </label>
      {valid && <div aria-live="polite">
        <strong>{t(`spatialShelf.${tier}`)}</strong>
        <p>{t("spatialShelf.estimate", { mb: vboMB.toFixed(2), dots: Math.round(perBook), layers, mountain })}</p>
      </div>}
      <div>
        <label>{t("spatialShelf.highPerf")}
          <Switch inRow disabled={count <= CONFIRM_SPLATS} checked={highPerf && count > CONFIRM_SPLATS} onChange={setHighPerf} />
        </label>
        <p>{t("spatialShelf.highPerfHint")}</p>
      </div>
      <div className="spatial-actions">
        <button type="button" onClick={props.onCancel}>{t("common.cancel")}</button>
        <button type="submit" disabled={!valid} className="spatial-primary">{t("spatialShelf.confirm")}</button>
      </div>
    </form>
  </dialog>;
}
