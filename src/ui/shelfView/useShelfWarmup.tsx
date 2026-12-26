import { useEffect, useState, type RefObject } from "react";
import { InteractionIdleGate } from "../../features/reader-runtime/interactionIdleGate";
import { PanelPaintWarmup, usePanelPaintWarmup, type PanelWarmBatch } from "../panelPaintWarmup";
import { ShelfActionMenu, type ShelfActionMenuProps } from "../ShelfActionMenu";
import { ShelfFilterPanel, type ShelfFilterPanelProps } from "../ShelfFilterPanel";
import { ShelfSettingsPage, type ShelfSettingsPageProps } from "../ShelfSettingsPage";

const desktop: readonly PanelWarmBatch[] = [["shelf-settings"], ["shelf-settings-pages"], ["shelf-filter"]];
const touch: readonly PanelWarmBatch[] = [...desktop, ["shelf-action-sheet"]];
const noop = () => {};
const groups: ShelfActionMenuProps["groups"] = [
  { group: "read", items: [
    { id: "open", label: " ", icon: null, disabled: false, pending: false },
    { id: "favorite", label: " ", icon: null, disabled: false, pending: false },
  ] },
  { group: "organize", items: [
    { id: "move", label: " ", icon: null, disabled: false, pending: false },
    { id: "manageTags", label: " ", icon: null, disabled: false, pending: false },
  ] },
  { group: "danger", items: [{ id: "delete", label: " ", icon: null, disabled: false, pending: false }] },
];

export function useShelfWarmup(shelfViewRef: RefObject<HTMLDivElement>, interactionBusy: boolean,
  blocked: boolean, settingsOpen: boolean, touchUi: boolean) {
  const [shelfIdleGate] = useState(() => new InteractionIdleGate());
  const [shelfPainted, setShelfPainted] = useState(false);
  useEffect(() => {
    // Wait two frames before the first warm-up.
    const frames = typeof window.requestAnimationFrame === "function";
    const schedule = frames ? window.requestAnimationFrame
      : (callback: FrameRequestCallback) => window.setTimeout(() => callback(Date.now()), 0);
    const cancel = frames ? window.cancelAnimationFrame : window.clearTimeout;
    let second = 0;
    const first = schedule(() => { second = schedule(() => setShelfPainted(true)); });
    return () => { cancel(first); cancel(second); };
  }, []);
  useEffect(() => {
    const el = shelfViewRef.current;
    if (!el) return;
    const onInput = () => shelfIdleGate.noteInput();
    const onTouchStart = () => {
      shelfIdleGate.beginHold("shelf-touch");
      onInput();
    };
    const endTouch = () => shelfIdleGate.endHold("shelf-touch");
    const onTouchEnd = (event: TouchEvent) => { if (!event.touches?.length) endTouch(); };
    const inputEvents = ["pointerdown", "wheel", "keydown", "scroll"] as const;
    for (const type of inputEvents) el.addEventListener(type, onInput, { capture: true, passive: true });
    el.addEventListener("touchstart", onTouchStart, { capture: true, passive: true });
    window.addEventListener("touchend", onTouchEnd, { passive: true });
    window.addEventListener("touchcancel", onTouchEnd, { passive: true });
    window.addEventListener("blur", endTouch);
    return () => {
      for (const type of inputEvents) el.removeEventListener(type, onInput, true);
      el.removeEventListener("touchstart", onTouchStart, true);
      window.removeEventListener("touchend", onTouchEnd);
      window.removeEventListener("touchcancel", onTouchEnd);
      window.removeEventListener("blur", endTouch);
      shelfIdleGate.endHold("shelf-touch", { cooldown: false });
      shelfIdleGate.endHold("shelf-busy", { cooldown: false });
      shelfIdleGate.cancel();
    };
  }, [shelfIdleGate, shelfViewRef]);
  useEffect(() => {
    shelfIdleGate.setHold("shelf-busy", interactionBusy);
  }, [shelfIdleGate, interactionBusy]);
  const ready = shelfPainted && !blocked;
  const { warming } = usePanelPaintWarmup(ready && !settingsOpen, touchUi ? touch : desktop, shelfIdleGate);
  return { ready, shelfIdleGate, warming };
}

export function ShelfWarmupPortals({ warming, settings, filter, menuOpen }: {
  warming: ReturnType<typeof usePanelPaintWarmup>["warming"];
  settings: ShelfSettingsPageProps;
  filter: ShelfFilterPanelProps;
  menuOpen: boolean;
}) {
  const section = warming("shelf-settings-pages") ? "pages" : warming("shelf-settings") ? "home" : undefined;
  return <>
    {section && !settings.open && <PanelPaintWarmup active>
      <ShelfSettingsPage {...settings} initialSection={undefined} open warm={section} onClose={noop} />
    </PanelPaintWarmup>}
    {warming("shelf-filter") && !filter.open && <PanelPaintWarmup active>
      <ShelfFilterPanel {...filter} open warm onClose={noop} onGroupByChange={noop} onFiltersChange={noop}
        onSortChange={noop} onViewModeChange={noop} onDensityChange={noop} />
    </PanelPaintWarmup>}
    {warming("shelf-action-sheet") && !menuOpen && <PanelPaintWarmup active>
      <ShelfActionMenu warm presentation="sheet" closing={false} label="" groups={groups}
        header={<span className="shelf-action-sheet-title">&nbsp;</span>}
        anchor={{ left: 0, right: 0, top: 0, bottom: 0 }} focusFirstItem={false} onAction={noop} onDismiss={noop} />
    </PanelPaintWarmup>}
  </>;
}
