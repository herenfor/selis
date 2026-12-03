/**
 * 阅读器 Chrome 统一触控按压微缩放反馈原语（P1-04）。
 *
 * 相比旧版全天候常驻 `document` 的 capture `pointermove` 监听：
 * 1. 静止无按压时只挂一个 `pointerdown`，按压起手后才动态挂载 `pointermove`/`pointerup`/`pointercancel`/`scroll`/`blur`/`visibilitychange`，
 *    松手或取消时立即卸载，桌面端移动鼠标零回调开销；
 * 2. 兼容合成测试事件（仅在 `e.isPrimary === false` 时拒绝副指，不要求合成对象手写 `isPrimary`）；
 * 3. 在原生滚动、窗口失焦或页面隐藏时主动清除 `data-pressed`，彻底消除卡死按压态；
 * 4. 保持 `QUIET_BUTTON_SELECTOR` 与 `PRESS_MIN_MS = 120` 完整契约，并扩展阅读器 Chrome 触屏控件选择器。
 */

/** 原有静默按钮选择器（保持对外导出契约，单测依赖普通 `<button>` 不被误命中）。 */
export const QUIET_BUTTON_SELECTOR = ".ui-quiet-btn, .sidebar-note-act, .sidebar-bookmark-del-btn";

/** 扩展后的阅读器 Chrome 按压反馈选择器（涵盖工具栏、侧栏页签、列表项、浮层菜单、分享动作等触控按钮）。 */
export const CHROME_PRESS_SELECTOR = [
  QUIET_BUTTON_SELECTOR,
  ".sidebar-tab",
  ".sidebar-icon-btn",
  ".sidebar-toc-item",
  ".sidebar-bookmark-card",
  ".sidebar-note-main",
  ".titlebar-action-btn",
  ".titlebar-back-btn",
  ".tb-btn",
  ".sm-btn",
  ".share-action",
  ".mobile-more-list .shelf-settings-row",
  "[data-press-feedback]",
].join(", ");

/** 快速轻点至少保持可见按压态的最短时长（ms）。 */
export const PRESS_MIN_MS = 120;
/** 手指移动超过该距离即判定为滚动，立刻取消按压态。 */
export const PRESS_CANCEL_PX = 10;

const PRESSED = "data-pressed";

interface ActivePress {
  button: Element;
  pointerId: number;
  x: number;
  y: number;
  startedAt: number;
}

export interface PressTarget {
  addEventListener(type: string, listener: (event: Event) => void, options?: AddEventListenerOptions): void;
  removeEventListener(type: string, listener: (event: Event) => void, options?: EventListenerOptions): void;
  defaultView?: Window | null;
  visibilityState?: DocumentVisibilityState;
}

export interface PressFeedbackOptions {
  selector?: string;
  now?: () => number;
  schedule?: (run: () => void, ms: number) => unknown;
  cancel?: (id: unknown) => void;
}

export function installPressFeedback(
  root: PressTarget,
  options: PressFeedbackOptions = {},
): () => void {
  const selector = options.selector ?? QUIET_BUTTON_SELECTOR;
  const now = options.now ?? (() => performance.now());
  const schedule = options.schedule ?? ((run, ms) => setTimeout(run, ms));
  const cancel = options.cancel ?? ((id) => clearTimeout(id as ReturnType<typeof setTimeout>));
  let active: ActivePress | null = null;
  let trackingAttached = false;
  const pendingRelease = new Map<Element, unknown>();
  const win = root.defaultView ?? null;

  const passive = { capture: true, passive: true } as const;
  const captureOnly = { capture: true } as const;

  const clearMark = (button: Element) => {
    const timer = pendingRelease.get(button);
    if (timer !== undefined) cancel(timer);
    pendingRelease.delete(button);
    button.removeAttribute(PRESSED);
  };

  const detachTracking = () => {
    if (!trackingAttached) return;
    trackingAttached = false;
    root.removeEventListener("pointermove", onMove, captureOnly);
    root.removeEventListener("pointerup", onUp, captureOnly);
    root.removeEventListener("pointercancel", onUp, captureOnly);
    root.removeEventListener("scroll", onAbort, captureOnly);
    root.removeEventListener("visibilitychange", onVisibility, captureOnly);
    win?.removeEventListener("blur", onAbort);
  };

  const abortActive = () => {
    if (!active) return;
    clearMark(active.button);
    active = null;
    detachTracking();
  };

  const onAbort = () => {
    abortActive();
  };

  const onVisibility = () => {
    if (root.visibilityState === "hidden") abortActive();
  };

  const attachTracking = () => {
    if (trackingAttached) return;
    trackingAttached = true;
    root.addEventListener("pointermove", onMove, passive);
    root.addEventListener("pointerup", onUp, passive);
    root.addEventListener("pointercancel", onUp, passive);
    root.addEventListener("scroll", onAbort, passive);
    root.addEventListener("visibilitychange", onVisibility, passive);
    win?.addEventListener("blur", onAbort, { passive: true });
  };

  const onDown = (event: Event) => {
    const e = event as PointerEvent;
    if (e.isPrimary === false) {
      abortActive();
      return;
    }
    if (e.button !== undefined && e.button > 0) return;
    const target = e.target as Element | null;
    const button = target?.closest?.(selector);
    if (!button || button.hasAttribute("disabled") || button.getAttribute("aria-disabled") === "true") return;
    if (active) clearMark(active.button);
    clearMark(button);
    button.setAttribute(PRESSED, "");
    active = { button, pointerId: e.pointerId ?? 0, x: e.clientX ?? 0, y: e.clientY ?? 0, startedAt: now() };
    attachTracking();
  };

  const onMove = (event: Event) => {
    const e = event as PointerEvent;
    if (!active || (e.pointerId ?? 0) !== active.pointerId) return;
    if (Math.hypot((e.clientX ?? 0) - active.x, (e.clientY ?? 0) - active.y) > PRESS_CANCEL_PX) {
      abortActive();
    }
  };

  const onUp = (event: Event) => {
    const e = event as PointerEvent;
    if (!active || (e.pointerId ?? 0) !== active.pointerId) return;
    const { button, startedAt } = active;
    active = null;
    detachTracking();
    const left = PRESS_MIN_MS - (now() - startedAt);
    if (left <= 0 || event.type === "pointercancel") {
      clearMark(button);
      return;
    }
    pendingRelease.set(button, schedule(() => {
      pendingRelease.delete(button);
      button.removeAttribute(PRESSED);
    }, left));
  };

  root.addEventListener("pointerdown", onDown, passive);
  return () => {
    root.removeEventListener("pointerdown", onDown, captureOnly);
    detachTracking();
    if (active) clearMark(active.button);
    for (const button of [...pendingRelease.keys()]) clearMark(button);
    active = null;
  };
}
