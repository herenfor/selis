import { useEffect, useLayoutEffect, useRef, useState } from "react";
import { Segmented } from "../../../ui/controls/Segmented";
import { useUiText } from "../../../ui/localization/UiLanguageProvider";
import { useDismissLayer } from "../../../ui/useDismissLayer";
import {
  CONFIRM_SPLATS, DEFAULT_SPLATS, MIN_SPLATS, SPLAT_PRESETS,
  compactCount, computeSplatAllocation, type SpatialPrefs,
} from "./spatialTypes";

interface LabProps {
  prefs: SpatialPrefs;
  update(patch: Partial<SpatialPrefs>): void;
  build(count: number, highPerf: boolean): void;
}

export function SpatialLab({ prefs, update, build }: LabProps) {
  const { t } = useUiText();
  const host = useRef<HTMLDivElement>(null);
  const [open, setOpen] = useState(false);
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

  function choose(count: number, custom = false) {
    setOpen(false);
    if (custom || count > CONFIRM_SPLATS) setDraft(count);
    else build(count, false);
  }

  return <div ref={host} className="spatial-lab">
    <button type="button" aria-expanded={open} onClick={() => setOpen(!open)}>{t("spatialShelf.lab")}</button>
    {open && <div className="spatial-popover spatial-surface" role="dialog" aria-label={t("spatialShelf.lab")}>
      <Segmented label={t("spatialShelf.palette")} value={prefs.palette} onChange={palette => update({ palette })}
        options={(["goldSilver", "monoGold"] as const).map(value => ({ value, label: t(`spatialShelf.${value}`) }))} />
      <label>{t("spatialShelf.trace")}<input type="checkbox" checked={prefs.trace} onChange={e => update({ trace: e.target.checked })} /></label>
      <label>{t("spatialShelf.dotScale")}
        <input type="range" min="0.6" max="1.8" step="0.1" value={prefs.dotScale} onChange={e => update({ dotScale: e.target.valueAsNumber })} />
        {prefs.dotScale.toFixed(1)}×
      </label>
      <div className="spatial-presets">
        {SPLAT_PRESETS.map(n => <button type="button" key={n} aria-pressed={prefs.splats === n} onClick={() => choose(n)}>
          {n === DEFAULT_SPLATS ? t("spatialShelf.default") : compactCount(n)}
        </button>)}
      </div>
      <button type="button" onClick={() => choose(prefs.splats, true)}>{t("spatialShelf.custom")}</button>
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

  return <dialog ref={ref} className="spatial-confirm spatial-surface" aria-label={t("spatialShelf.lab")} onCancel={props.onCancel}>
    <form onSubmit={e => { e.preventDefault(); props.build(count, highPerf && count > CONFIRM_SPLATS); }}>
      <label>{t("spatialShelf.count")}
        <input autoFocus required type="number" min={MIN_SPLATS} value={value} onChange={e => setValue(e.target.value)} />
      </label>
      {valid && <div aria-live="polite">
        <strong>{t(`spatialShelf.${tier}`)}</strong>
        <p>{t("spatialShelf.estimate", { mb: vboMB.toFixed(2), dots: Math.round(perBook), layers, mountain })}</p>
      </div>}
      <label><input type="checkbox" disabled={count <= CONFIRM_SPLATS} checked={highPerf && count > CONFIRM_SPLATS}
        onChange={e => setHighPerf(e.target.checked)} />{t("spatialShelf.highPerf")}</label>
      <div className="spatial-actions">
        <button type="button" onClick={() => props.build(DEFAULT_SPLATS, false)}>{t("spatialShelf.restore")}</button>
        <button type="button" onClick={props.onCancel}>{t("common.cancel")}</button>
        <button type="submit" disabled={!valid} className="spatial-primary">{t("spatialShelf.confirm")}</button>
      </div>
    </form>
  </dialog>;
}
