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

export type ShelfLevelNavigationIntent = "auto" | "drill" | "lateral";
export type ShelfLevelTransitionKind = "none" | "forward" | "back" | "lateral";

export interface ShelfLevelDescriptor {
  readonly levelKey: string;
  readonly spaceKey: string;
  readonly customShelfId: string;
  readonly scopeType: "root" | "all" | "folder" | "favorites";
  readonly folderPathIds: readonly string[];
  readonly groupBy: string;
  readonly activeGroupKey: string;
}

function isStrictPathPrefix(prefix: readonly string[], full: readonly string[]): boolean {
  if (prefix.length >= full.length) return false;
  for (let i = 0; i < prefix.length; i += 1) {
    if (prefix[i] !== full[i]) return false;
  }
  return true;
}

function samePath(a: readonly string[], b: readonly string[]): boolean {
  if (a.length !== b.length) return false;
  for (let i = 0; i < a.length; i += 1) {
    if (a[i] !== b[i]) return false;
  }
  return true;
}

/**
 * 严格区分纵向钻入/钻出（网格内点击文件夹/分组卡、面包屑返回上级）与横向切换
 * （侧栏直跳、兄弟/跨支目录切换、自定义书架切换、分组方式切换、空间切换）。
 * 仅 `"forward"` / `"back"` 播放层级入场过渡；`"lateral"` 必须原地无闪烁刷新。
 */
export function classifyShelfLevelTransition(
  prev: ShelfLevelDescriptor,
  next: ShelfLevelDescriptor,
  intent: ShelfLevelNavigationIntent = "auto",
): ShelfLevelTransitionKind {
  if (prev.levelKey === next.levelKey) return "none";
  if (intent === "lateral") return "lateral";
  if (prev.spaceKey !== next.spaceKey) return "lateral";
  if (prev.customShelfId !== next.customShelfId) return "lateral";
  if (prev.groupBy !== next.groupBy) return "lateral";
  if (
    prev.scopeType === "all" ||
    next.scopeType === "all" ||
    prev.scopeType === "favorites" ||
    next.scopeType === "favorites"
  ) {
    return "lateral";
  }
  if (samePath(prev.folderPathIds, next.folderPathIds)) {
    if (!prev.activeGroupKey && next.activeGroupKey) return "forward";
    if (prev.activeGroupKey && !next.activeGroupKey) return "back";
    return "lateral";
  }
  if (!prev.activeGroupKey && !next.activeGroupKey) {
    if (isStrictPathPrefix(prev.folderPathIds, next.folderPathIds)) return "forward";
    if (isStrictPathPrefix(next.folderPathIds, prev.folderPathIds)) return "back";
    return "lateral";
  }
  if (prev.activeGroupKey && !next.activeGroupKey && isStrictPathPrefix(next.folderPathIds, prev.folderPathIds)) {
    return "back";
  }
  return "lateral";
}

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

interface RunningCardFlip {
  readonly card: HTMLElement;
  readonly anim: Animation;
}

/** 对比前后快照并仅对发生位移的卡片播放一次纯合成 `translate3d` FLIP。 */
export function playShelfCardFlip(
  container: HTMLElement,
  previous: ReadonlyMap<string, CardRectSnapshot>,
  durationMs = SHELF_FLIP_DURATION_MS,
  onSettled?: () => void,
): Animation[] {
  if (previous.size === 0 || uiMotionReduced()) return [];
  const entries: RunningCardFlip[] = [];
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
    card.dataset.shelfFlipActive = "true";
    const anim = card.animate(
      [
        { transform: `translate3d(${dx.toFixed(2)}px, ${dy.toFixed(2)}px, 0)` },
        { transform: "translate3d(0px, 0px, 0)" },
      ],
      { duration: durationMs, easing: SHELF_FLIP_EASING },
    );
    entries.push({ card, anim });
  }
  if (entries.length === 0) return [];
  let remaining = entries.length;
  let settled = false;
  const finishOne = (card: HTMLElement) => {
    delete card.dataset.shelfFlipActive;
    remaining -= 1;
    if (remaining <= 0 && !settled) {
      settled = true;
      onSettled?.();
    }
  };
  for (const { card, anim } of entries) {
    let done = false;
    const settleCard = () => {
      if (done) return;
      done = true;
      finishOne(card);
    };
    anim.onfinish = settleCard;
    anim.oncancel = settleCard;
    if (anim.finished && typeof anim.finished.then === "function") {
      void anim.finished.then(settleCard, settleCard);
    }
  }
  return entries.map((entry) => entry.anim);
}

/**
 * 文件夹逐级进出纯合成过渡（取代 `void el.offsetWidth` 强制回流重启 CSS 动画）。
 * 结束时不保留 `fill: "forwards"`，杜绝层叠上下文残留；WAAPI 路径不叠加重复 CSS keyframes，
 * 并在落定/取消后通知调用方重测虚拟列表几何。
 */
export function animateShelfLevelTransition(
  el: HTMLElement,
  direction: "forward" | "back",
  onSettled?: () => void,
): Animation | null {
  if (uiMotionReduced()) {
    el.removeAttribute("data-level-nav");
    delete el.dataset.shelfAnimating;
    onSettled?.();
    return null;
  }
  if (typeof el.animate !== "function") {
    el.setAttribute("data-level-nav", direction);
    return null;
  }
  el.removeAttribute("data-level-nav");
  el.dataset.shelfAnimating = "true";
  const offsetY = direction === "forward" ? 14 : -10;
  const startScale = direction === "forward" ? 0.992 : 1.006;
  const anim = el.animate(
    [
      { opacity: 0.01, transform: `translate3d(0, ${offsetY}px, 0) scale(${startScale})` },
      { opacity: 1, transform: "translate3d(0, 0, 0) scale(1)" },
    ],
    { duration: SHELF_LEVEL_DURATION_MS, easing: SHELF_FLIP_EASING },
  );
  let done = false;
  const settle = () => {
    if (done) return;
    done = true;
    delete el.dataset.shelfAnimating;
    onSettled?.();
  };
  anim.onfinish = settle;
  anim.oncancel = settle;
  if (anim.finished && typeof anim.finished.then === "function") {
    void anim.finished.then(settle, settle);
  }
  return anim;
}

export interface UseShelfCardFlipOptions {
  /** 当前文件夹层级键；层级切换本身由页面级过渡负责，不跨层播放卡片 FLIP。 */
  readonly levelKey?: string;
  /** FLIP 动画全部落定或取消后的回调（用于通知虚拟列表重测真实几何）。 */
  readonly onSettled?: () => void;
}

/**
 * 当 `layoutMutationKey`（排序/筛选/归类后的完整顺序键，非虚拟滚动切片）变化时，
 * 自动对可见网格卡片执行纯合成 FLIP 位移动画。
 */
export function useShelfCardFlip(
  containerRef: RefObject<HTMLElement | null>,
  layoutMutationKey: string,
  enabled: boolean,
  options?: UseShelfCardFlipOptions,
): void {
  const levelKey = options?.levelKey ?? "";
  const onSettledRef = useRef(options?.onSettled);
  onSettledRef.current = options?.onSettled;
  const prevKeyRef = useRef<string>(layoutMutationKey);
  const prevLevelKeyRef = useRef<string>(levelKey);
  const prevRectsRef = useRef<Map<string, CardRectSnapshot>>(new Map());
  const runningAnimsRef = useRef<Animation[]>([]);

  useLayoutEffect(() => {
    const container = containerRef.current;
    const cancelRunning = () => {
      for (const anim of runningAnimsRef.current) {
        try { anim.cancel(); } catch { /* noop */ }
      }
      runningAnimsRef.current = [];
      if (container) {
        const activeCards = container.querySelectorAll<HTMLElement>('.shelf-card[data-shelf-flip-active="true"]');
        for (let i = 0; i < activeCards.length; i++) {
          delete activeCards[i].dataset.shelfFlipActive;
        }
      }
    };

    if (!enabled || !container) {
      cancelRunning();
      prevKeyRef.current = layoutMutationKey;
      prevLevelKeyRef.current = levelKey;
      prevRectsRef.current = new Map();
      return;
    }

    const levelChanged = prevLevelKeyRef.current !== levelKey;
    const keyChanged = prevKeyRef.current !== layoutMutationKey;
    // 先终止旧动画再采集新布局坐标，确保 prevRectsRef 始终记录未变换的真实落点而非 t=0 旧位置。
    cancelRunning();
    const settledRects = container.dataset.shelfAnimating === "true"
      ? new Map<string, CardRectSnapshot>()
      : snapshotShelfCardRects(container);

    if (!levelChanged && keyChanged && prevRectsRef.current.size > 0) {
      const batch = playShelfCardFlip(
        container,
        prevRectsRef.current,
        SHELF_FLIP_DURATION_MS,
        () => {
          onSettledRef.current?.();
        },
      );
      runningAnimsRef.current = batch;
    }

    prevKeyRef.current = layoutMutationKey;
    prevLevelKeyRef.current = levelKey;
    prevRectsRef.current = settledRects;
  }, [containerRef, layoutMutationKey, levelKey, enabled]);

  useLayoutEffect(() => {
    const container = containerRef.current;
    return () => {
      for (const anim of runningAnimsRef.current) {
        try { anim.cancel(); } catch { /* noop */ }
      }
      runningAnimsRef.current = [];
      if (container) {
        const activeCards = container.querySelectorAll<HTMLElement>('.shelf-card[data-shelf-flip-active="true"]');
        for (let i = 0; i < activeCards.length; i++) {
          delete activeCards[i].dataset.shelfFlipActive;
        }
      }
    };
  }, [containerRef]);
}
