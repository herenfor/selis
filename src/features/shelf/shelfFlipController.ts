/**
 * 书架卡片换位与文件夹层级切换的纯合成 FLIP 动画控制器（P1-05）。
 *
 * 设计约束：
 * 1. 全程仅在 GPU 合成层驱动 `transform: translate3d(...)`（与层级切换 `opacity`），零布局重排、零 `void el.offsetWidth` 强制同步回流；
 * 2. 动画落定后立即移除临时 WAAPI 合成效果，绝不在卡片或 `.shelf-level-page` 上残留 `transform`/`will-change` 层叠上下文，
 *    保证拖拽悬停时 `.shelf-card.is-drop-target`（`z-index: 50`）能正常浮于遮罩之上；
 * 3. 严格响应 `uiMotionReduced()`；虚拟滚动窗口切片变化不触发卡片 FLIP（仅排序、筛选或文件夹归类变动时触发）。
 */

import { useLayoutEffect, useRef, type RefObject } from "react";
import { uiMotionReduced } from "../../ui/motionPreference";

export const SHELF_FLIP_DURATION_MS = 220;
export const SHELF_FLIP_EASING = "cubic-bezier(0.22, 1, 0.36, 1)";
export const SHELF_LEVEL_DURATION_MS = 200;

export interface CardRectSnapshot {
  readonly left: number;
  readonly top: number;
}

/** 采集当前网格中各书籍/文件夹卡片的屏幕坐标快照。 */
export function snapshotShelfCardRects(container: HTMLElement): Map<string, CardRectSnapshot> {
  const map = new Map<string, CardRectSnapshot>();
  const cards = container.querySelectorAll<HTMLElement>(".shelf-book-grid .shelf-card");
  for (let i = 0; i < cards.length; i++) {
    const card = cards[i];
    const key = card.dataset.bookId
      ? `b:${card.dataset.bookId}`
      : card.dataset.folderId
        ? `f:${card.dataset.folderId}`
        : null;
    if (!key) continue;
    const rect = card.getBoundingClientRect();
    if (rect.width <= 0 && rect.height <= 0) continue;
    map.set(key, { left: rect.left, top: rect.top });
  }
  return map;
}

/** 对比前后快照并仅对发生位移的卡片播放一次纯合成 `translate3d` FLIP。 */
export function playShelfCardFlip(
  container: HTMLElement,
  previous: ReadonlyMap<string, CardRectSnapshot>,
  durationMs = SHELF_FLIP_DURATION_MS,
): Animation[] {
  if (previous.size === 0 || uiMotionReduced()) return [];
  const animations: Animation[] = [];
  const cards = container.querySelectorAll<HTMLElement>(".shelf-book-grid .shelf-card");
  for (let i = 0; i < cards.length; i++) {
    const card = cards[i];
    if (typeof card.animate !== "function") continue;
    const key = card.dataset.bookId
      ? `b:${card.dataset.bookId}`
      : card.dataset.folderId
        ? `f:${card.dataset.folderId}`
        : null;
    if (!key) continue;
    const before = previous.get(key);
    if (!before) continue;
    const after = card.getBoundingClientRect();
    if (after.width <= 0 && after.height <= 0) continue;
    const dx = before.left - after.left;
    const dy = before.top - after.top;
    if (Math.hypot(dx, dy) < 1) continue;
    const anim = card.animate(
      [
        { transform: `translate3d(${dx.toFixed(2)}px, ${dy.toFixed(2)}px, 0)` },
        { transform: "translate3d(0px, 0px, 0)" },
      ],
      { duration: durationMs, easing: SHELF_FLIP_EASING },
    );
    animations.push(anim);
  }
  return animations;
}

/**
 * 文件夹逐级进出纯合成过渡（取代 `void el.offsetWidth` 强制回流重启 CSS 动画）。
 * 结束时不保留 `fill: "forwards"`，杜绝层叠上下文残留。
 */
export function animateShelfLevelTransition(
  el: HTMLElement,
  direction: "forward" | "back",
): Animation | null {
  el.setAttribute("data-level-nav", direction);
  if (uiMotionReduced() || typeof el.animate !== "function") return null;
  const offsetY = direction === "forward" ? 14 : -10;
  const startScale = direction === "forward" ? 0.992 : 1.006;
  return el.animate(
    [
      { opacity: 0.01, transform: `translate3d(0, ${offsetY}px, 0) scale(${startScale})` },
      { opacity: 1, transform: "translate3d(0, 0, 0) scale(1)" },
    ],
    { duration: SHELF_LEVEL_DURATION_MS, easing: SHELF_FLIP_EASING },
  );
}

/**
 * 当 `layoutMutationKey`（排序/筛选/归类后的完整顺序键，非虚拟滚动切片）变化时，
 * 自动对可见网格卡片执行纯合成 FLIP 位移动画。
 */
export function useShelfCardFlip(
  containerRef: RefObject<HTMLElement | null>,
  layoutMutationKey: string,
  enabled: boolean,
): void {
  const prevKeyRef = useRef<string>(layoutMutationKey);
  const prevRectsRef = useRef<Map<string, CardRectSnapshot>>(new Map());
  const runningAnimsRef = useRef<Animation[]>([]);

  useLayoutEffect(() => {
    const container = containerRef.current;
    if (!enabled || !container) {
      prevKeyRef.current = layoutMutationKey;
      prevRectsRef.current = new Map();
      return;
    }

    if (prevKeyRef.current !== layoutMutationKey && prevRectsRef.current.size > 0) {
      for (const anim of runningAnimsRef.current) {
        try { anim.cancel(); } catch { /* noop */ }
      }
      runningAnimsRef.current = playShelfCardFlip(container, prevRectsRef.current);
    }

    prevKeyRef.current = layoutMutationKey;
    prevRectsRef.current = snapshotShelfCardRects(container);
  }, [containerRef, layoutMutationKey, enabled]);

  useLayoutEffect(() => {
    return () => {
      for (const anim of runningAnimsRef.current) {
        try { anim.cancel(); } catch { /* noop */ }
      }
      runningAnimsRef.current = [];
    };
  }, []);
}
