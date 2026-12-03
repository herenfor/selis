/**
 * 桌面侧栏纯合成开合 FLIP 控制器（P1-04）。
 *
 * 彻底取代 `.app .main { transition: margin 280ms }` 的逐帧布局重排与关闭时的 320px 白坑：
 * 1. `.main` 瞬间一次落定目标 `margin-left / margin-right / margin-top`（零逐帧 layout）；
 * 2. 在 commit 前通过 `captureDockPageSnapshot` 采样 `.sidebar-dock-page` 的真实视觉位置与尺寸（含在途 WAAPI 位置，支持中途无缝折返）；
 * 3. commit 后冻结 `.sidebar-dock-page` 的内联 `width`/`height`（屏蔽开合期间全部 `ResizeObserver` 挤压），
 *    计算 `dx = before.left - after.left`、`dy = before.top - after.top`，
 *    仅在 GPU 合成层播放 `translate3d(dx, dy, 0) -> translate3d(0, 0, 0)`，与 `.sidebar-drawer` 的 `translate3d` 滑入/滑出严格同频；
 * 4. 动画落定后一次性释放尺寸冻结并触发单次 `notifyDockSizeSettled` 重排。
 */

import { uiMotionReduced } from "../../ui/motionPreference";

export const DEFAULT_DOCK_DURATION_MS = 280;
export const DOCK_SLIDE_EASING = "cubic-bezier(0.22, 1, 0.36, 1)";

export interface DockPageSnapshot {
  readonly width: string;
  readonly height: string;
  readonly left: number;
  readonly top: number;
  readonly rectWidth: number;
  readonly rectHeight: number;
}

export function readDockDurationMs(doc?: Document | null): number {
  if (uiMotionReduced()) return 0;
  const targetDoc = doc ?? (typeof document !== "undefined" ? document : null);
  const win = targetDoc?.defaultView;
  if (!targetDoc || !win || typeof win.getComputedStyle !== "function") {
    return DEFAULT_DOCK_DURATION_MS;
  }
  const raw = win.getComputedStyle(targetDoc.documentElement).getPropertyValue("--ui-dock").trim();
  if (!/^\d+(?:\.\d+)?m?s$/.test(raw)) return DEFAULT_DOCK_DURATION_MS;
  return parseFloat(raw) * (raw.endsWith("ms") ? 1 : 1000);
}

/** 采样 commit 前的视觉包围盒与布局尺寸（含在途 WAAPI transform）。 */
export function captureDockPageSnapshot(page: HTMLElement): DockPageSnapshot {
  const win = page.ownerDocument?.defaultView;
  const computed = win && typeof win.getComputedStyle === "function" ? win.getComputedStyle(page) : null;
  const rect = typeof page.getBoundingClientRect === "function"
    ? page.getBoundingClientRect()
    : { left: 0, top: 0, width: 0, height: 0 };
  return {
    width: computed?.width || (rect.width > 0 ? `${rect.width}px` : ""),
    height: computed?.height || (rect.height > 0 ? `${rect.height}px` : ""),
    left: rect.left,
    top: rect.top,
    rectWidth: rect.width,
    rectHeight: rect.height,
  };
}

/** 仅计算 FLIP 平移增量（纯函数，便于单测验证左右停靠与中途折返）。 */
export function computeDockFlipDelta(
  before: Pick<DockPageSnapshot, "left" | "top">,
  after: Pick<DockPageSnapshot, "left" | "top">,
): { dx: number; dy: number } {
  const dx = Number.isFinite(before.left - after.left) ? before.left - after.left : 0;
  const dy = Number.isFinite(before.top - after.top) ? before.top - after.top : 0;
  return { dx, dy };
}

export interface DockFlipHandle {
  cancel(): void;
}

/**
 * 在 `.sidebar-dock-page` 上启动一次纯合成 FLIP 滑动，并在结束时执行一次 `onSettled`。
 * 若处于非活跃保活标签页、减弱动效、零位移或测试无 WAAPI 环境，则立即同步释放。
 */
export function startDockPageFlip(
  page: HTMLElement,
  before: DockPageSnapshot,
  onSettled: () => void,
): DockFlipHandle {
  const viewport = page.parentElement;
  let active = true;
  let running: Animation | null = null;

  const cleanupStyles = () => {
    if (viewport) delete viewport.dataset.dockAnimating;
    page.style.removeProperty("width");
    page.style.removeProperty("height");
    page.style.removeProperty("will-change");
    if (running) {
      const anim = running;
      running = null;
      anim.onfinish = null;
      anim.oncancel = null;
      try { anim.cancel(); } catch { /* noop */ }
    }
  };

  const finish = () => {
    if (!active) return;
    active = false;
    cleanupStyles();
    onSettled();
  };

  // 非活跃多标签保活页（P1-02）或尚未具备有效几何时直接释放，避免空转动画。
  const inactiveTab = Boolean(page.closest?.('.reader-tab-pane[data-tab-active="false"]'));
  const duration = readDockDurationMs(page.ownerDocument);
  if (inactiveTab || duration <= 0 || before.rectWidth <= 0 || typeof page.animate !== "function") {
    finish();
    return { cancel: () => { active = false; cleanupStyles(); } };
  }

  // 冻结正文容器宽高，屏蔽动画期间所有 ResizeObserver 抖动；先取消旧 WAAPI 以读取真实目标布局槽位。
  if (before.width) page.style.width = before.width;
  if (before.height) page.style.height = before.height;

  const afterRect = typeof page.getBoundingClientRect === "function"
    ? page.getBoundingClientRect()
    : { left: before.left, top: before.top, width: before.rectWidth, height: before.rectHeight };

  const { dx, dy } = computeDockFlipDelta(before, afterRect);
  if (Math.hypot(dx, dy) < 0.5) {
    finish();
    return { cancel: () => { active = false; cleanupStyles(); } };
  }

  // 动画期间放开视口水平裁切（由最外层 .app 兜底），避免侧栏刚从屏幕边缘滑入时正文左侧被提前裁出空隙。
  if (viewport) viewport.dataset.dockAnimating = "true";
  page.style.willChange = "transform";

  const anim = page.animate(
    [
      { transform: `translate3d(${dx.toFixed(2)}px, ${dy.toFixed(2)}px, 0)` },
      { transform: "translate3d(0px, 0px, 0)" },
    ],
    {
      duration,
      easing: DOCK_SLIDE_EASING,
    },
  );
  running = anim;
  anim.onfinish = () => {
    if (running === anim) running = null;
    finish();
  };
  anim.oncancel = () => {
    if (running === anim) running = null;
    finish();
  };

  return {
    cancel: () => {
      if (!active) return;
      active = false;
      cleanupStyles();
    },
  };
}
