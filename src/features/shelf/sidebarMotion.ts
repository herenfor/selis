/**
 * 2D 书架侧边栏 120Hz 丝滑纯 GPU 弹簧动效控制器。
 *
 * 1. 展开（k=340, c=36, ζ≈0.976, 320ms）与收起（k=420, c=40, ζ≈0.976, 260ms）严格单调零回弹，
 *    侧栏与主区共享纯 `translate3d` 接缝 `sidebarRight === mainLeft`，全部 WAAPI 轨道对齐同一 `startTime`；
 * 2. 停靠展开施加右缘防裁切补偿（`main` 负 `margin-right` + 滚动容器/顶栏/选页条等宽 `padding-right`）；
 *    轻度重排做 1:1 弹簧 FLIP，中段深滚大规模跨行重排对跨行卡片改用短距非重叠柔滑收敛（±32px/±20px + opacity 0.35→1）；
 * 3. 停靠期间标记 `main.dataset.sidebarAnimating = "true"` 门控虚拟列表几何重测，落定/跳过即清理样式并回调 `onSettled`。
 */

import { uiMotionReduced } from "../../ui/motionPreference";
import { attachSidebarEdgeSwipe, type EdgeSwipeOptions, type SwipeHandoff } from "./sidebarEdgeSwipe";
import {
  awaitAllAnimations,
  cancelAnimationSafe,
  readCurrentOpacity,
  readCurrentTransform,
  restoreAllStyles,
  safeComputedStyle,
  sampleSpringCurve,
  setTempStyle,
  setTempStyles,
  springDampingRatio,
  syncAnimationStartTimes,
  type SpringParams,
  type StyleRestore,
} from "./springPhysics";

export { sampleSpringCurve, springDampingRatio, type SpringParams };

export interface SidebarMotionTargets {
  sidebar: HTMLElement | null;
  main: HTMLElement | null;
  toggleBtn?: HTMLElement | null;
  scrim?: HTMLElement | null;
  scrollContainer?: HTMLElement | null;
  isDrawer: boolean;
  onSettled?: () => void;
}

export const SIDEBAR_OPEN_SPRING: SpringParams = { stiffness: 340, damping: 36, mass: 1, durationMs: 320 };
export const SIDEBAR_CLOSE_SPRING: SpringParams = { stiffness: 420, damping: 40, mass: 1, durationMs: 260 };
export const DEFAULT_SIDEBAR_WIDTH_PX = 184;
export const MAX_VISIBLE_BOOK_RECTS = 56;
export const SIDEBAR_ITEM_STAGGER_MS = 12;
export const SIDEBAR_WARMUP_HOLD_MS = 150;

export const DEFAULT_OPEN_CURVE: readonly number[] = Object.freeze(sampleSpringCurve(SIDEBAR_OPEN_SPRING));
export const DEFAULT_CLOSE_CURVE: readonly number[] = Object.freeze(sampleSpringCurve(SIDEBAR_CLOSE_SPRING));

const MAX_STAGGER_ITEMS = 16;
const SIDEBAR_WARMUP_MAX_ITEMS = 12;
const SIDEBAR_WARMUP_MAX_CARDS = 32;
const CAPTURE_OVERSCAN_TOP_PX = 200;
const CAPTURE_OVERSCAN_BOTTOM_PX = 420;
const CARD_SCALE_EPSILON_PX = 1.5;
const SIDEBAR_ITEM_ENTER_MS = 240;
const SCRIM_OPEN_MS = 240;
const SCRIM_CLOSE_MS = 200;
const TOGGLE_NUDGE_MS = 240;
const FLIP_EASING = "cubic-bezier(0.22, 1, 0.36, 1)";

const CROSS_ROW_DY_RATIO = 0.45;
const CROSS_ROW_RATIO_THRESHOLD = 0.25;
const CROSS_ROW_MIN_COUNT = 3;
const MULTI_ROW_JUMP_ROWS = 1.5;
const OPPOSITE_LANE_DX_RATIO = 1.25;
const SOFT_SETTLE_MAX_DX_PX = 32;
const SOFT_SETTLE_MAX_DY_PX = 20;
const SOFT_SETTLE_START_OPACITY = 0.35;

const SUBPIXEL_WARM_FRAMES: Keyframe[] = [
  { transform: "translate3d(0px, 0px, 0px)" },
  { transform: "translate3d(0.01px, 0px, 0px)" },
  { transform: "translate3d(0px, 0px, 0px)" },
];

interface Bounds {
  readonly top: number;
  readonly bottom: number;
  readonly left: number;
  readonly right: number;
}

interface CardCandidate {
  readonly node: HTMLElement;
  readonly prevRect: DOMRect;
  readonly afterRect: DOMRect;
  readonly dx: number;
  readonly dy: number;
  readonly visualDx: number;
  readonly sizeChanged: boolean;
  readonly isCrossRow: boolean;
  readonly inViewport: boolean;
}

interface CardFlipPlan {
  readonly node: HTMLElement;
  readonly frames: Keyframe[];
  readonly sizeChanged: boolean;
  readonly softSettle: boolean;
}

interface InterruptedState {
  readonly openPx: number;
  readonly velocityPxPerMs: number;
  readonly scrimOpacity: number | null;
}

const clamp = (v: number, min: number, max: number) => Math.max(min, Math.min(max, v));

function intersects(rect: DOMRect, b: Bounds, top = b.top, bottom = b.bottom): boolean {
  return rect.width > 0 && rect.height > 0 && rect.bottom > top && rect.top < bottom && rect.right > b.left && rect.left < b.right;
}

function measureWidth(sidebar: HTMLElement | null, fallback: number): number {
  const width = sidebar?.getBoundingClientRect().width ?? 0;
  return Number.isFinite(width) && width >= 20 ? width : (fallback > 0 ? fallback : DEFAULT_SIDEBAR_WIDTH_PX);
}

function cardFlipKey(el: HTMLElement): string | null {
  const bookId = el.getAttribute("data-book-id");
  if (bookId) return `b:${bookId}`;
  const folderId = el.getAttribute("data-folder-id");
  return folderId ? `f:${folderId}` : null;
}

function isNonGridTarget(el: HTMLElement): boolean {
  return el.hasAttribute("data-sidebar-item") || Boolean(el.closest?.(".shelf-sidebar, .shelf-folder-path-bar"));
}

function viewportBounds(container: HTMLElement): Bounds {
  const winW = typeof window !== "undefined" && window.innerWidth > 0 ? window.innerWidth : 1920;
  const winH = typeof window !== "undefined" && window.innerHeight > 0 ? window.innerHeight : 1080;
  const r = container.getBoundingClientRect();
  return r.width > 0 && r.height > 0
    ? { top: Math.max(0, r.top), bottom: Math.min(winH, r.bottom), left: Math.max(0, r.left), right: Math.min(winW, r.right) }
    : { top: 0, bottom: winH, left: 0, right: winW };
}

/** 采集当前视口（含 `[-200px, +420px]` 预扫余量）内可见书卡与文件夹矩形，上限 56 项。 */
export function captureVisibleBookRects(container: HTMLElement | null): Map<string, DOMRect> {
  const rects = new Map<string, DOMRect>();
  if (!container) return rects;
  const b = viewportBounds(container);
  if (b.bottom <= b.top || b.right <= b.left) return rects;
  const scanTop = b.top - CAPTURE_OVERSCAN_TOP_PX;
  const scanBottom = b.bottom + CAPTURE_OVERSCAN_BOTTOM_PX;
  const nodes = container.querySelectorAll<HTMLElement>("[data-book-id], [data-folder-id]");
  for (let i = 0; i < nodes.length && rects.size < MAX_VISIBLE_BOOK_RECTS; i++) {
    const node = nodes[i];
    if (isNonGridTarget(node)) continue;
    const key = cardFlipKey(node);
    if (!key || rects.has(key)) continue;
    const rect = node.getBoundingClientRect();
    if (intersects(rect, b, scanTop, scanBottom)) rects.set(key, rect);
  }
  return rects;
}

function readPaddingRight(el: HTMLElement): number {
  const parsed = Number.parseFloat(safeComputedStyle(el)?.paddingRight ?? el.style.paddingRight);
  return Number.isFinite(parsed) && parsed >= 0 ? parsed : 0;
}

function estimateRowStep(candidates: readonly CardCandidate[]): number {
  let heightSum = 0;
  const tops = new Array<number>(candidates.length);
  for (let i = 0; i < candidates.length; i++) {
    heightSum += Math.max(candidates[i].afterRect.height, candidates[i].prevRect.height);
    tops[i] = candidates[i].afterRect.top;
  }
  const avgHeight = Math.max(1, heightSum / Math.max(1, candidates.length));
  tops.sort((a, b) => a - b);
  let minStep = Infinity;
  for (let i = 1; i < tops.length; i++) {
    const diff = tops[i] - tops[i - 1];
    if (diff > avgHeight * 0.5 && diff < minStep) minStep = diff;
  }
  return Number.isFinite(minStep) ? minStep : avgHeight * 1.1;
}

function buildSpringFrames(
  opening: boolean,
  width: number,
  startOpenPx: number,
  curve: readonly number[],
  fadeTail: boolean,
): { sidebarFrames: Keyframe[]; mainFrames: Keyframe[]; mainStartTx: number } {
  const lastIdx = curve.length - 1;
  const clampedStart = clamp(startOpenPx, 0, width);
  const sidebarFrames = new Array<Keyframe>(curve.length);
  const mainFrames = new Array<Keyframe>(curve.length);

  for (let i = 0; i < curve.length; i++) {
    const offset = i / lastIdx;
    const openPx = opening
      ? clamp(clampedStart + (width - clampedStart) * curve[i], 0, width)
      : clamp(clampedStart * (1 - curve[i]), 0, width);
    const sbTx = openPx - width;
    const mainTx = opening ? sbTx : openPx;
    const sbFrame: Keyframe = { offset, transform: `translate3d(${sbTx.toFixed(2)}px, 0px, 0px)` };
    if (!opening && fadeTail) sbFrame.opacity = offset <= 0.72 ? 1 : Math.max(0, 1 - (offset - 0.72) / 0.28);
    sidebarFrames[i] = sbFrame;
    mainFrames[i] = { offset, transform: `translate3d(${mainTx.toFixed(2)}px, 0px, 0px)` };
  }

  sidebarFrames[lastIdx] = opening
    ? { offset: 1, transform: "translate3d(0px, 0px, 0px)" }
    : fadeTail
      ? { offset: 1, transform: `translate3d(${(-width).toFixed(2)}px, 0px, 0px)`, opacity: 0 }
      : { offset: 1, transform: `translate3d(${(-width).toFixed(2)}px, 0px, 0px)` };
  mainFrames[lastIdx] = { offset: 1, transform: "translate3d(0px, 0px, 0px)" };
  return { sidebarFrames, mainFrames, mainStartTx: opening ? clampedStart - width : clampedStart };
}

export class SidebarMotionController {
  private generation = 0;
  private runningAnims: Animation[] = [];
  private styleRestores: StyleRestore[] = [];
  private activeTransition: { opening: boolean; isDrawer: boolean; width: number } | null = null;
  private preparedInterrupt: InterruptedState | null = null;
  private activeOnSettled: (() => void) | null = null;
  private lastSidebarWidth = DEFAULT_SIDEBAR_WIDTH_PX;

  private warmed = false;
  private warmupGeneration = 0;
  private warmupAnims: Animation[] = [];
  private warmupRestores: StyleRestore[] = [];

  private swipeHandoff: SwipeHandoff | null = null;
  private clearPendingSwipeStyles: (() => void) | null = null;
  private edgeSwipeCleanups = new Set<() => void>();
  private disposed = false;

  get isWarmed(): boolean {
    return this.warmed;
  }

  /**
   * 快速折返中断动效前，先采样当前合成层实时位置，再取消旧动画并恢复临时样式
   * （清除 `data-sidebar-animating`、侧栏退场定位及右缘防裁切补偿），
   * 使虚拟列表在起播替代 FLIP 前能够同步重测列几何并锚定 `scrollTop`。
   */
  prepareInterruptForLayout(
    opening: boolean,
    targets: Pick<SidebarMotionTargets, "sidebar" | "main" | "scrim" | "isDrawer">,
  ): boolean {
    if (this.disposed) return false;
    this.cancelWarmup();
    if (!this.activeTransition && !this.swipeHandoff) return false;

    const { sidebar, main, scrim, isDrawer } = targets;
    const width = measureWidth(sidebar, this.lastSidebarWidth);
    if (width >= 20) this.lastSidebarWidth = width;

    const interrupted = this.captureInterruptState(opening, isDrawer, width, sidebar, main, scrim ?? null);
    this.cancelActiveAnimations();
    this.flushPendingSwipeStyles();
    this.preparedInterrupt = interrupted;
    return true;
  }

  /** 在 React 提交新布局后的 `useLayoutEffect` 内同步驱动侧边栏展开/收起弹簧动效。 */
  animateToggle(opening: boolean, targets: SidebarMotionTargets, prevBookRects?: Map<string, DOMRect>): void {
    if (this.disposed) return;
    this.cancelWarmup();

    const { sidebar, main, toggleBtn, scrim, scrollContainer, isDrawer, onSettled } = targets;
    const width = measureWidth(sidebar, this.lastSidebarWidth);
    if (width >= 20) this.lastSidebarWidth = width;

    const interrupted = this.captureInterruptState(opening, isDrawer, width, sidebar, main, scrim ?? null);
    this.cancelActiveAnimations();
    this.flushPendingSwipeStyles();

    if (uiMotionReduced()) {
      onSettled?.();
      return;
    }

    const gen = ++this.generation;
    const anims: Animation[] = [];
    const restores: StyleRestore[] = [];
    const pushAnim = (el: HTMLElement | null | undefined, frames: Keyframe[], opts: KeyframeAnimationOptions) => {
      if (el && typeof el.animate === "function") anims.push(el.animate(frames, opts));
    };

    const spring = opening ? SIDEBAR_OPEN_SPRING : SIDEBAR_CLOSE_SPRING;
    const remainingPx = Math.max(1, opening ? width - interrupted.openPx : interrupted.openPx);
    const signedVelocity = opening ? interrupted.velocityPxPerMs : -interrupted.velocityPxPerMs;
    const v0 = signedVelocity > 0 ? (signedVelocity * 1000) / remainingPx : 0;
    const curve = v0 === 0 ? (opening ? DEFAULT_OPEN_CURVE : DEFAULT_CLOSE_CURVE) : sampleSpringCurve(spring, undefined, v0);
    const timing: KeyframeAnimationOptions = { duration: spring.durationMs, easing: "linear" };
    const framePlan = buildSpringFrames(opening, width, interrupted.openPx, curve, !isDrawer);

    if (isDrawer) {
      if (sidebar) {
        setTempStyle(restores, sidebar, "will-change", "transform");
        if (!opening) this.ensureVisibleWhileExiting(restores, sidebar, width, true);
        pushAnim(sidebar, framePlan.sidebarFrames, timing);
      }
      if (scrim) {
        setTempStyle(restores, scrim, "will-change", "opacity");
        if (!opening) {
          const cs = safeComputedStyle(scrim);
          setTempStyles(restores, scrim, {
            "pointer-events": "none",
            ...(cs?.visibility === "hidden" ? { visibility: "visible" } : {}),
            ...(cs?.display === "none" ? { display: "block" } : {}),
          });
        }
        pushAnim(
          scrim,
          [{ opacity: interrupted.scrimOpacity ?? (opening ? 0 : 1) }, { opacity: opening ? 1 : 0 }],
          { duration: opening ? SCRIM_OPEN_MS : SCRIM_CLOSE_MS, easing: opening ? FLIP_EASING : "ease-out" },
        );
      }
      if (opening && sidebar) this.animateSidebarItems(restores, sidebar, pushAnim);
    } else {
      if (main) {
        const prevAnimating = main.dataset.sidebarAnimating;
        restores.push(() => {
          if (prevAnimating === undefined) delete main.dataset.sidebarAnimating;
          else main.dataset.sidebarAnimating = prevAnimating;
        });
        main.dataset.sidebarAnimating = "true";

        if (opening) {
          const padTarget = scrollContainer ?? main;
          const bars = [...main.children].filter(
            (c): c is HTMLElement => c.classList.contains("shelf-head-zen") || c.classList.contains("shelf-tab-pick"),
          );
          const padBase = readPaddingRight(padTarget);
          const barBases = bars.map(readPaddingRight);
          setTempStyle(restores, main, "margin-right", `-${width.toFixed(2)}px`);
          setTempStyles(restores, padTarget, { "box-sizing": "border-box", "padding-right": `${(padBase + width).toFixed(2)}px` });
          for (let i = 0; i < bars.length; i++) {
            setTempStyles(restores, bars[i], { "box-sizing": "border-box", "padding-right": `${(barBases[i] + width).toFixed(2)}px` });
          }
        }
      }

      // 必须在 pushAnim(main, ...) 之前采集书卡目标矩形，避免计入 main 初始平移导致双重位移。
      const flipRoot = scrollContainer ?? main;
      const cardPlans = prevBookRects?.size && flipRoot
        ? this.planBookCardFlip(flipRoot, main, prevBookRects, framePlan.mainStartTx, curve)
        : [];

      if (sidebar) {
        setTempStyle(restores, sidebar, "will-change", "transform");
        if (!opening) this.ensureVisibleWhileExiting(restores, sidebar, width, false);
        pushAnim(sidebar, framePlan.sidebarFrames, timing);
      }
      if (main) {
        setTempStyle(restores, main, "will-change", "transform");
        pushAnim(main, framePlan.mainFrames, timing);
      }
      if (opening && sidebar) this.animateSidebarItems(restores, sidebar, pushAnim);
      for (const plan of cardPlans) {
        setTempStyle(restores, plan.node, "will-change", plan.softSettle ? "transform, opacity" : "transform");
        if (plan.sizeChanged) setTempStyle(restores, plan.node, "transform-origin", "top left");
        pushAnim(plan.node, plan.frames, timing);
      }
    }

    if (toggleBtn) {
      setTempStyle(restores, toggleBtn, "will-change", "transform");
      pushAnim(
        toggleBtn,
        [
          { offset: 0, transform: "scale(0.92)" },
          { offset: 0.55, transform: `scale(${opening ? "1.05" : "1.03"})` },
          { offset: 1, transform: "scale(1)" },
        ],
        { duration: TOGGLE_NUDGE_MS, easing: FLIP_EASING },
      );
    }

    if (anims.length === 0) {
      restoreAllStyles(restores);
      onSettled?.();
      return;
    }

    syncAnimationStartTimes(anims);
    this.runningAnims = anims;
    this.styleRestores = restores;
    this.activeTransition = { opening, isDrawer, width };
    this.activeOnSettled = onSettled ?? null;
    awaitAllAnimations(anims, () => {
      if (this.generation !== gen) return;
      this.warmed = true;
      this.cleanupCurrentRun(true);
    });
  }

  /** 空闲期真实在屏 GPU 光栅化预热（保持 150ms），覆盖侧栏、条目、共享竖线、主区、遮罩及可见书卡。 */
  warmup(
    sidebar: HTMLElement | null,
    main?: HTMLElement | null,
    scrim?: HTMLElement | null,
    scrollContainer?: HTMLElement | null,
  ): void {
    if (this.disposed || this.warmed || this.activeTransition || this.preparedInterrupt || uiMotionReduced()) return;
    this.cancelWarmup();

    const warmGen = ++this.warmupGeneration;
    const warmAnims: Animation[] = [];
    const warmRestores: StyleRestore[] = [];
    const pushWarm = (el: HTMLElement | null | undefined, frames: Keyframe[]) => {
      if (el && typeof el.animate === "function") warmAnims.push(el.animate(frames, { duration: SIDEBAR_WARMUP_HOLD_MS }));
    };

    if (sidebar) {
      const cs = safeComputedStyle(sidebar);
      if (cs?.display === "none") {
        setTempStyles(warmRestores, sidebar, {
          position: "fixed",
          top: "0px",
          bottom: "0px",
          left: "0px",
          width: `${measureWidth(sidebar, this.lastSidebarWidth)}px`,
          display: "flex",
          visibility: "visible",
          opacity: "0.001",
          "pointer-events": "none",
          "z-index": "var(--z-ui-warmup, 400)",
        });
        void sidebar.getBoundingClientRect();
      } else if (sidebar.classList?.contains("is-collapsed")) {
        setTempStyles(warmRestores, sidebar, {
          visibility: "visible",
          opacity: "0.001",
          "pointer-events": "none",
          "z-index": "var(--z-ui-warmup, 400)",
        });
      }
      pushWarm(sidebar, SUBPIXEL_WARM_FRAMES);

      const items = sidebar.querySelectorAll<HTMLElement>("[data-sidebar-item]");
      for (let i = 0; i < Math.min(items.length, SIDEBAR_WARMUP_MAX_ITEMS); i++) {
        pushWarm(items[i], [
          { opacity: 0.999, transform: "translate3d(0px, 0px, 0px)" },
          { opacity: 1, transform: "translate3d(0.01px, 0px, 0px)" },
          { opacity: 1, transform: "translate3d(0px, 0px, 0px)" },
        ]);
      }

      const activeBar = sidebar.querySelector<HTMLElement>(".shelf-sidebar-active-bar");
      if (activeBar) {
        const cur = activeBar.style.transform;
        const baseOpacity = activeBar.style.opacity === "0" ? 0 : 1;
        pushWarm(
          activeBar,
          cur && cur !== "none"
            ? [{ transform: cur, opacity: baseOpacity === 0 ? 0 : 0.999 }, { transform: cur, opacity: baseOpacity }]
            : SUBPIXEL_WARM_FRAMES,
        );
      }
    }

    if (main) pushWarm(main, SUBPIXEL_WARM_FRAMES);
    if (scrim) {
      const op = readCurrentOpacity(scrim, 0);
      pushWarm(scrim, [{ opacity: op }, { opacity: op < 0.01 ? 0.001 : Math.max(0, op - 0.001) }, { opacity: op }]);
    }

    if (scrollContainer) {
      const b = viewportBounds(scrollContainer);
      if (b.bottom > b.top && b.right > b.left) {
        const cards = scrollContainer.querySelectorAll<HTMLElement>(".shelf-card");
        let warmedCards = 0;
        for (let i = 0; i < cards.length && warmedCards < SIDEBAR_WARMUP_MAX_CARDS; i++) {
          const card = cards[i];
          if (card.dataset?.shelfFlipActive === "true" || !intersects(card.getBoundingClientRect(), b)) continue;
          pushWarm(card, SUBPIXEL_WARM_FRAMES);
          warmedCards += 1;
        }
      }
    }

    if (warmAnims.length === 0) return restoreAllStyles(warmRestores);
    this.warmupAnims = warmAnims;
    this.warmupRestores = warmRestores;
    awaitAllAnimations(warmAnims, () => {
      if (this.disposed || this.warmupGeneration !== warmGen) return;
      this.warmed = true;
      if (this.warmupAnims === warmAnims) this.warmupAnims = [];
      if (this.warmupRestores === warmRestores) {
        this.warmupRestores = [];
        restoreAllStyles(warmRestores);
      }
    });
  }

  /** 窄平板抽屉左缘手势跟手（委托至 `sidebarEdgeSwipe`）。 */
  attachEdgeSwipe(host: HTMLElement, opts: EdgeSwipeOptions): () => void {
    if (this.disposed) return () => {};
    const rawDetach = attachSidebarEdgeSwipe(host, opts, {
      isDisposed: () => this.disposed,
      measureWidth: (sidebar) => {
        const w = measureWidth(sidebar, this.lastSidebarWidth);
        if (w >= 20) this.lastSidebarWidth = w;
        return w;
      },
      cancelActiveAnimations: () => this.cancelActiveAnimations(),
      flushPendingSwipeStyles: () => this.flushPendingSwipeStyles(),
      setPendingHandoff: (handoff, restoreStyles) => {
        this.swipeHandoff = handoff;
        this.clearPendingSwipeStyles = restoreStyles;
      },
      clearPendingHandoffIfOwned: (restoreStyles) => {
        if (this.clearPendingSwipeStyles === restoreStyles) {
          this.clearPendingSwipeStyles = null;
          this.swipeHandoff = null;
        }
      },
      buildSnapBack: (wasOpen, width, openPx) => ({
        sidebarFrames: buildSpringFrames(wasOpen, width, openPx, wasOpen ? DEFAULT_OPEN_CURVE : DEFAULT_CLOSE_CURVE, false).sidebarFrames,
        durationMs: wasOpen ? SIDEBAR_OPEN_SPRING.durationMs : SIDEBAR_CLOSE_SPRING.durationMs,
        scrimDurationMs: wasOpen ? SCRIM_OPEN_MS : SCRIM_CLOSE_MS,
      }),
    });
    const detach = () => {
      rawDetach();
      this.edgeSwipeCleanups.delete(detach);
    };
    this.edgeSwipeCleanups.add(detach);
    return detach;
  }

  cancelWarmup(): boolean {
    const hadActive = this.warmupAnims.length > 0 || this.warmupRestores.length > 0;
    if (hadActive) this.warmupGeneration += 1;
    const anims = this.warmupAnims;
    this.warmupAnims = [];
    for (let i = 0; i < anims.length; i++) cancelAnimationSafe(anims[i]);
    const restores = this.warmupRestores;
    this.warmupRestores = [];
    restoreAllStyles(restores);
    return hadActive;
  }

  revive(): void {
    this.disposed = false;
  }

  dispose(): void {
    this.disposed = true;
    this.generation += 1;
    this.cancelWarmup();
    this.cancelActiveAnimations();
    this.flushPendingSwipeStyles();
    this.swipeHandoff = null;
    for (const detach of [...this.edgeSwipeCleanups]) detach();
    this.edgeSwipeCleanups.clear();
  }

  private captureInterruptState(
    opening: boolean,
    isDrawer: boolean,
    width: number,
    sidebar: HTMLElement | null,
    main: HTMLElement | null,
    scrim: HTMLElement | null,
  ): InterruptedState {
    if (this.preparedInterrupt) {
      const p = this.preparedInterrupt;
      this.preparedInterrupt = null;
      return { openPx: clamp(p.openPx, 0, width), velocityPxPerMs: p.velocityPxPerMs, scrimOpacity: p.scrimOpacity };
    }
    if (this.swipeHandoff) {
      const h = this.swipeHandoff;
      this.swipeHandoff = null;
      return { openPx: clamp(h.openPx, 0, width), velocityPxPerMs: h.velocityPxPerMs, scrimOpacity: h.scrimOpacity };
    }
    if (this.activeTransition) {
      const prev = this.activeTransition;
      const refW = prev.width > 0 ? prev.width : width;
      const visualOpenPx = !isDrawer && main
        ? (prev.opening ? refW + (readCurrentTransform(main)?.tx ?? 0) : (readCurrentTransform(main)?.tx ?? 0))
        : (readCurrentTransform(sidebar)?.tx ?? 0) + refW;
      return {
        openPx: clamp(visualOpenPx, 0, width),
        velocityPxPerMs: 0,
        scrimOpacity: scrim ? readCurrentOpacity(scrim, opening ? 0 : 1) : null,
      };
    }
    return { openPx: opening ? 0 : width, velocityPxPerMs: 0, scrimOpacity: null };
  }

  private ensureVisibleWhileExiting(restores: StyleRestore[], sidebar: HTMLElement, width: number, isDrawer: boolean): void {
    const cs = safeComputedStyle(sidebar);
    const collapsed = cs?.display === "none" || (!isDrawer && sidebar.getBoundingClientRect().width < 1);
    setTempStyles(restores, sidebar, {
      ...(collapsed
        ? {
            position: isDrawer ? "fixed" : "absolute",
            top: "0px",
            bottom: "0px",
            left: "0px",
            width: `${width.toFixed(2)}px`,
            display: "flex",
            "z-index": isDrawer ? "42" : "30",
          }
        : {}),
      ...(cs?.visibility === "hidden" || collapsed ? { visibility: "visible" } : {}),
      "pointer-events": "none",
    });
  }

  private animateSidebarItems(
    restores: StyleRestore[],
    sidebar: HTMLElement,
    pushAnim: (el: HTMLElement, frames: Keyframe[], opts: KeyframeAnimationOptions) => void,
  ): void {
    const items = sidebar.querySelectorAll<HTMLElement>("[data-sidebar-item]");
    for (let i = 0; i < Math.min(items.length, MAX_STAGGER_ITEMS); i++) {
      setTempStyle(restores, items[i], "will-change", "transform, opacity");
      pushAnim(
        items[i],
        [{ opacity: 0, transform: "translate3d(-10px, 0px, 0px)" }, { opacity: 1, transform: "translate3d(0px, 0px, 0px)" }],
        { duration: SIDEBAR_ITEM_ENTER_MS, delay: i * SIDEBAR_ITEM_STAGGER_MS, easing: FLIP_EASING, fill: "backwards" },
      );
    }
  }

  private planBookCardFlip(
    container: HTMLElement,
    main: HTMLElement | null,
    prevBookRects: Map<string, DOMRect>,
    mainStartTx: number,
    curve: readonly number[],
  ): CardFlipPlan[] {
    const b = viewportBounds(container);
    const scanTop = b.top - CAPTURE_OVERSCAN_TOP_PX;
    const scanBottom = b.bottom + CAPTURE_OVERSCAN_BOTTOM_PX;
    const nodes = container.querySelectorAll<HTMLElement>("[data-book-id], [data-folder-id]");
    const candidates: CardCandidate[] = [];

    for (let i = 0; i < nodes.length && candidates.length < MAX_VISIBLE_BOOK_RECTS; i++) {
      const node = nodes[i];
      if (isNonGridTarget(node)) continue;
      const key = cardFlipKey(node);
      const prevRect = key ? prevBookRects.get(key) : undefined;
      if (!prevRect) continue;
      const afterRect = node.getBoundingClientRect();
      if (!intersects(afterRect, b, scanTop, scanBottom)) continue;

      const inheritedTx = main?.contains?.(node) ? mainStartTx : 0;
      const dx = prevRect.left - (afterRect.left + inheritedTx);
      const dy = prevRect.top - afterRect.top;
      const cardH = Math.max(afterRect.height, prevRect.height, 1);
      candidates.push({
        node,
        prevRect,
        afterRect,
        dx,
        dy,
        visualDx: prevRect.left - afterRect.left,
        sizeChanged:
          Math.abs(prevRect.width - afterRect.width) > CARD_SCALE_EPSILON_PX ||
          Math.abs(prevRect.height - afterRect.height) > CARD_SCALE_EPSILON_PX,
        isCrossRow: Math.abs(dy) > cardH * CROSS_ROW_DY_RATIO,
        inViewport: intersects(afterRect, b),
      });
    }
    if (candidates.length === 0) return [];

    // 大规模跨行重排（>25% 可见书卡跨行且 >=3 张，或存在 >=1.5 行跨列反侧跳变）启用防叠压柔滑收敛。
    const rowStep = estimateRowStep(candidates);
    const visible = candidates.filter((c) => c.inViewport);
    const pool = visible.length > 0 ? visible : candidates;
    let crossRowCount = 0;
    let hasMultiRowOppositeWrap = false;
    for (const c of pool) {
      if (c.isCrossRow) crossRowCount += 1;
      const cardW = Math.max(c.afterRect.width, c.prevRect.width, 1);
      if (Math.abs(c.dy) >= rowStep * MULTI_ROW_JUMP_ROWS && Math.abs(c.visualDx) > cardW * OPPOSITE_LANE_DX_RATIO) {
        hasMultiRowOppositeWrap = true;
      }
    }
    const heavyReflow =
      (crossRowCount >= CROSS_ROW_MIN_COUNT && crossRowCount / pool.length > CROSS_ROW_RATIO_THRESHOLD) ||
      hasMultiRowOppositeWrap;

    const plans: CardFlipPlan[] = [];
    const lastIdx = curve.length - 1;
    for (const { node, prevRect, afterRect, dx, dy, visualDx, sizeChanged, isCrossRow } of candidates) {
      const cardW = Math.max(afterRect.width, prevRect.width, 1);
      const softSettle = heavyReflow && (isCrossRow || Math.abs(visualDx) > cardW * 1.1);
      if (!softSettle && Math.hypot(dx, dy) < 1 && !sizeChanged) continue;
      const startDx = softSettle ? clamp(dx, -SOFT_SETTLE_MAX_DX_PX, SOFT_SETTLE_MAX_DX_PX) : dx;
      const startDy = softSettle ? clamp(dy, -SOFT_SETTLE_MAX_DY_PX, SOFT_SETTLE_MAX_DY_PX) : dy;
      const sx0 = sizeChanged ? prevRect.width / afterRect.width : 1;
      const sy0 = sizeChanged ? prevRect.height / afterRect.height : 1;
      const frames = new Array<Keyframe>(curve.length);

      for (let j = 0; j < curve.length; j++) {
        const p = clamp(curve[j], 0, 1);
        const inv = 1 - p;
        const t3d = `translate3d(${(startDx * inv).toFixed(2)}px, ${(startDy * inv).toFixed(2)}px, 0px)`;
        const transform = sizeChanged
          ? `${t3d} scale(${(1 + (sx0 - 1) * inv).toFixed(5)}, ${(1 + (sy0 - 1) * inv).toFixed(5)})`
          : t3d;
        frames[j] = softSettle
          ? { offset: j / lastIdx, transform, opacity: Number((SOFT_SETTLE_START_OPACITY + (1 - SOFT_SETTLE_START_OPACITY) * p).toFixed(3)) }
          : { offset: j / lastIdx, transform };
      }
      const endTransform = sizeChanged ? "translate3d(0px, 0px, 0px) scale(1, 1)" : "translate3d(0px, 0px, 0px)";
      frames[lastIdx] = softSettle ? { offset: 1, transform: endTransform, opacity: 1 } : { offset: 1, transform: endTransform };
      plans.push({ node, frames, sizeChanged, softSettle });
    }
    return plans;
  }

  private cancelActiveAnimations(): void {
    this.generation += 1;
    this.cleanupCurrentRun(false);
  }

  private cleanupCurrentRun(invokeSettled: boolean): void {
    const anims = this.runningAnims;
    this.runningAnims = [];
    for (let i = 0; i < anims.length; i++) cancelAnimationSafe(anims[i]);
    const restores = this.styleRestores;
    this.styleRestores = [];
    restoreAllStyles(restores);
    this.activeTransition = null;
    this.preparedInterrupt = null;
    const onSettled = this.activeOnSettled;
    this.activeOnSettled = null;
    if (invokeSettled && onSettled) onSettled();
  }

  private flushPendingSwipeStyles(): void {
    const fn = this.clearPendingSwipeStyles;
    if (!fn) return;
    this.clearPendingSwipeStyles = null;
    fn();
  }
}
