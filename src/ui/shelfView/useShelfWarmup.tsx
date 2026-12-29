import { useEffect, useRef, useState, type RefObject } from "react";
import { InteractionIdleGate } from "../../features/reader-runtime/interactionIdleGate";
import { uiMotionReduced } from "../motionPreference";
import { PanelPaintWarmup, usePanelPaintWarmup, type PanelWarmBatch } from "../panelPaintWarmup";
import { warmShelfFilterIndex } from "../shelf/entries";
import type { ShelfEntry } from "../shelf/types";
import { ShelfActionMenu, type ShelfActionMenuProps } from "../ShelfActionMenu";
import { ShelfFilterPanel, type ShelfFilterPanelProps } from "../ShelfFilterPanel";
import { ShelfSettingsPage, type ShelfSettingsPageProps } from "../ShelfSettingsPage";

const desktop: readonly PanelWarmBatch[] = [["shelf-settings"], ["shelf-settings-pages"], ["shelf-filter"]];
const touch: readonly PanelWarmBatch[] = [...desktop, ["shelf-action-sheet"]];
const LEVEL_PAGE_WARM_TASK_KEY = "shelf-level-page-warmup";
const FILTER_INDEX_WARM_TASK_KEY = "shelf-filter-index-warmup";
const FILTER_INDEX_WARM_BATCH_SIZE = 80;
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

export function useShelfWarmup(
  shelfViewRef: RefObject<HTMLDivElement>,
  interactionBusy: boolean,
  blocked: boolean,
  settingsOpen: boolean,
  touchUi: boolean,
  entries?: readonly ShelfEntry[],
) {
  const [shelfIdleGate] = useState(() => new InteractionIdleGate());
  const [shelfPainted, setShelfPainted] = useState(false);
  const warmedLevelPagesRef = useRef<WeakSet<HTMLElement>>(new WeakSet());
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
    // 在 document 捕获层监听交互输入，确保点击侧栏、顶栏或融合标题栏时也能立即让出空闲预热。
    const docInputEvents = ["pointerdown", "keydown", "wheel"] as const;
    for (const type of docInputEvents) document.addEventListener(type, onInput, { capture: true, passive: true });
    document.addEventListener("touchstart", onTouchStart, { capture: true, passive: true });
    el.addEventListener("scroll", onInput, { capture: true, passive: true });
    window.addEventListener("touchend", onTouchEnd, { passive: true });
    window.addEventListener("touchcancel", onTouchEnd, { passive: true });
    window.addEventListener("blur", endTouch);
    return () => {
      for (const type of docInputEvents) document.removeEventListener(type, onInput, true);
      document.removeEventListener("touchstart", onTouchStart, true);
      el.removeEventListener("scroll", onInput, true);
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

  // 空闲预热 `.shelf-level-page` GPU 合成层，消除首次切换文件夹时 `animateShelfLevelTransition` 首次升层卡顿。
  const entryCount = entries?.length ?? 0;
  useEffect(() => {
    if (!ready || settingsOpen) return;
    let disposed = false;
    let runningAnim: Animation | null = null;
    const cancelAnim = () => {
      if (!runningAnim) return;
      const anim = runningAnim;
      runningAnim = null;
      try { anim.cancel(); } catch { /* noop */ }
    };
    const unsubscribeYield = shelfIdleGate.subscribeYield(cancelAnim);
    const run = () => {
      if (disposed || uiMotionReduced()) return;
      const pageEl = shelfViewRef.current?.querySelector<HTMLElement>(".shelf-level-page");
      if (!pageEl || warmedLevelPagesRef.current.has(pageEl)) return;
      if (pageEl.dataset.shelfAnimating === "true" || typeof pageEl.animate !== "function") return;
      warmedLevelPagesRef.current.add(pageEl);
      const anim = pageEl.animate(
        [
          { transform: "translate3d(0px, 0px, 0px)", opacity: 0.999 },
          { transform: "translate3d(0px, 0.01px, 0px)", opacity: 1 },
          { transform: "translate3d(0px, 0px, 0px)", opacity: 1 },
        ],
        { duration: 16 },
      );
      runningAnim = anim;
      const clear = () => {
        if (runningAnim === anim) runningAnim = null;
      };
      if (anim.finished && typeof anim.finished.then === "function") {
        void anim.finished.then(clear, clear);
      } else {
        anim.onfinish = clear;
        anim.oncancel = clear;
      }
    };
    shelfIdleGate.scheduleWhenIdle(LEVEL_PAGE_WARM_TASK_KEY, run, {
      delayMs: 120,
      busyRetryMs: 160,
      preferIdleCallback: true,
    });
    return () => {
      disposed = true;
      unsubscribeYield();
      cancelAnim();
      shelfIdleGate.cancel(LEVEL_PAGE_WARM_TASK_KEY);
    };
  }, [ready, settingsOpen, entryCount, shelfIdleGate, shelfViewRef]);

  // 空闲分批预热 `entryNormCache`（NFKC/作者/标签归一化缓存），避免首次切目录/自定义书架点击帧同步归一化整库。
  useEffect(() => {
    if (!ready || settingsOpen || !entries || entries.length === 0) return;
    let disposed = false;
    const runSlice = () => {
      if (disposed || shelfIdleGate.isBusy()) return;
      const warmed = warmShelfFilterIndex(entries, FILTER_INDEX_WARM_BATCH_SIZE);
      if (disposed || warmed < FILTER_INDEX_WARM_BATCH_SIZE) return;
      shelfIdleGate.scheduleWhenIdle(FILTER_INDEX_WARM_TASK_KEY, runSlice, {
        delayMs: 24,
        busyRetryMs: 160,
        preferIdleCallback: true,
      });
    };
    shelfIdleGate.scheduleWhenIdle(FILTER_INDEX_WARM_TASK_KEY, runSlice, {
      delayMs: 160,
      busyRetryMs: 160,
      preferIdleCallback: true,
    });
    return () => {
      disposed = true;
      shelfIdleGate.cancel(FILTER_INDEX_WARM_TASK_KEY);
    };
  }, [ready, settingsOpen, entries, shelfIdleGate]);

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
