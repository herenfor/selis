import { useEffect, useLayoutEffect, useRef, useState, type CSSProperties } from "react";
import { createPortal } from "react-dom";
import { Segmented } from "../../../ui/controls/Segmented";
import { Switch } from "../../../ui/controls/Switch";
import { useUiText } from "../../../ui/localization/UiLanguageProvider";
import { popoverCloseMs, useExitPresence } from "../../../ui/menuMotion";
import { MinusIcon, PlusIcon, RotateCcwIcon } from "../../../ui/readerIcons";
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
  blocked?: boolean;
  compact?: boolean;
  onZoomIn?(): void;
  onZoomOut?(): void;
}

export function SpatialLab({ prefs, update, reset, build, blocked = false, compact = false, onZoomIn, onZoomOut }: LabProps) {
  const { t } = useUiText();
  const host = useRef<HTMLDivElement>(null);
  const popoverRef = useRef<HTMLDivElement>(null);
  const [open, setOpen] = useState(false);
  const [anchorStyle, setAnchorStyle] = useState<CSSProperties>();
  const { present, closing } = useExitPresence(open && !blocked, popoverCloseMs);
  const [draft, setDraft] = useState<number | null>(null);

  // Immediately drop open state whenever a higher-priority shelf modal (e.g. App Settings)
  // blocks the spatial stage so two settings UIs never overlap or fight over back-dismiss.
  useEffect(() => {
    if (blocked) setOpen(false);
  }, [blocked]);

  const effectiveOpen = open && !blocked;
  const showPopover = present && !blocked;

  useDismissLayer(effectiveOpen, () => setOpen(false));
  useEffect(() => {
    if (!effectiveOpen) return;
    const outside = (e: PointerEvent) => {
      const target = e.target as Node;
      if (!host.current?.contains(target) && !popoverRef.current?.contains(target)) setOpen(false);
    };
    document.addEventListener("pointerdown", outside);
    return () => document.removeEventListener("pointerdown", outside);
  }, [effectiveOpen]);

  useLayoutEffect(() => {
    if (!showPopover || typeof window === "undefined") return;
    let rafId = 0;
    const syncPosition = () => {
      const trigger = host.current?.getBoundingClientRect();
      if (!trigger) return;
      const vw = window.visualViewport?.width ?? window.innerWidth;
      const vh = window.visualViewport?.height ?? window.innerHeight;
      const margin = 12;
      const width = Math.min(344, Math.max(240, vw - margin * 2));
      const right = Math.max(margin, Math.min(vw - width - margin, vw - trigger.right));
      // Always stay strictly below the trigger button so tapping it to toggle closed is never blocked.
      const belowTop = Math.round(trigger.bottom + 6);
      const top = Math.min(belowTop, Math.max(12, vh - 180));
      const maxHeight = Math.max(160, vh - top - 10);
      setAnchorStyle({
        position: "fixed",
        top: `${top}px`,
        right: `max(${Math.round(right)}px, calc(env(safe-area-inset-right, 0px) + ${margin}px))`,
        left: "auto",
        width: `min(${Math.round(width)}px, calc(100vw - env(safe-area-inset-left, 0px) - env(safe-area-inset-right, 0px) - ${margin * 2}px))`,
        maxHeight: `calc(${Math.round(maxHeight)}px - var(--safe-bottom, 0px))`,
      });
    };
    const scheduleSync = () => {
      syncPosition();
      if (rafId && typeof window.cancelAnimationFrame === "function") window.cancelAnimationFrame(rafId);
      if (typeof window.requestAnimationFrame === "function") {
        rafId = window.requestAnimationFrame(syncPosition);
      }
    };
    scheduleSync();
    window.addEventListener("resize", scheduleSync);
    window.addEventListener("orientationchange", scheduleSync);
    window.visualViewport?.addEventListener("resize", scheduleSync);
    return () => {
      if (rafId && typeof window.cancelAnimationFrame === "function") window.cancelAnimationFrame(rafId);
      window.removeEventListener("resize", scheduleSync);
      window.removeEventListener("orientationchange", scheduleSync);
      window.visualViewport?.removeEventListener("resize", scheduleSync);
    };
  }, [showPopover]);

  function confirmBudget(count: number) {
    setOpen(false);
    setDraft(count);
  }

  const modern = prefs.style === "foreedge";
  const changed = prefs.splats !== DEFAULT_SPLATS;
  const title = t("spatialShelf.settings");
  const portalTarget = typeof document !== "undefined"
    ? (host.current?.closest(".shelf-shell") ?? document.querySelector(".app") ?? document.body)
    : null;

  const popoverNode = showPopover ? (
    <div
      ref={popoverRef}
      style={anchorStyle}
      className={`spatial-popover spatial-surface${closing ? " is-closing" : ""}`}
      role="dialog"
      aria-label={title}
    >
      <header>
        <h2>{title}</h2>
        <div className="spatial-popover-head-actions">
          {compact && onZoomOut && (
            <button type="button" className="spatial-popover-icon-btn" aria-label={t("imageViewer.zoomOut")} title={t("imageViewer.zoomOut")} onClick={onZoomOut}>
              <MinusIcon size={16} />
            </button>
          )}
          {compact && onZoomIn && (
            <button type="button" className="spatial-popover-icon-btn" aria-label={t("imageViewer.zoomIn")} title={t("imageViewer.zoomIn")} onClick={onZoomIn}>
              <PlusIcon size={16} />
            </button>
          )}
          {compact ? (
            <button type="button" className="spatial-popover-icon-btn" aria-label={t("spatialShelf.reset")} title={t("spatialShelf.reset")} onClick={reset}>
              <RotateCcwIcon size={15} />
            </button>
          ) : (
            <button type="button" className="spatial-link" onClick={reset}>{t("spatialShelf.reset")}</button>
          )}
        </div>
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
    </div>
  ) : null;

  return <div ref={host} className="spatial-lab">
    <button type="button" aria-label={title} title={title} aria-haspopup="dialog" aria-expanded={effectiveOpen} onClick={() => setOpen(!open)}>
      <svg width="18" height="18" viewBox="0 0 20 20" fill="none" stroke="currentColor" strokeWidth="1.5" strokeLinecap="round" aria-hidden="true">
        <path d="M3 6h2m4 0h8M3 14h8m4 0h2" />
        <circle cx="7" cy="6" r="2" /><circle cx="13" cy="14" r="2" />
      </svg>
    </button>
    {popoverNode && (portalTarget ? createPortal(popoverNode, portalTarget) : popoverNode)}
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
      <h3>{t("spatialShelf.density")}</h3>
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
