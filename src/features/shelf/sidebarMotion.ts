/**
 * 2D 书架侧边栏 120Hz「Q 弹丝滑」纯 GPU 弹簧动效控制器。
 *
 * 设计约束：
 * 1. 绝不逐帧修改 `width` 触发万本书架整页重排：布局一次性提交后，完全由 WAAPI 采样欠阻尼/高阻尼
 *    物理弹簧驱动 `translate3d`、`scaleX` 与 `opacity`，所有轨道同步绑定 `timeline.currentTime`；
 * 2. 展开使用欠阻尼弹簧（k=320, c=24, ζ≈0.67, 380ms），以 `transform-origin: left center`
 *    弹性 `scaleX(0.94→1.018→1)` 吸收微过冲，既杜绝左缘露缝又与右侧主区严丝合缝咬合；
 *    收起使用高阻尼利落弹簧（k=420, c=34, ζ≈0.83–0.86, 260ms）；
 * 3. 半途反复狂点时通过 `DOMMatrixReadOnly` 实时读取合成器位置，反向无缝接管不闪跳；
 *    落定/取消/销毁时立即清除临时内联样式与 `will-change`，零显存与层叠上下文残留；
 * 4. 窄平板抽屉态支持屏幕左缘 24px 右滑跟手拉出、已开态左滑收起，按位移与离手速度回弹或弹开，
 *    并在支持平台联动轻震；严格遵守 `uiMotionReduced()` 无障碍减弱动效偏好。
 */

import { lightImpact } from "../../platform/haptics";
import { VelocityTracker } from "../../render/gesturePhysics";
import { uiMotionReduced } from "../../ui/motionPreference";

export interface SidebarMotionTargets {
  sidebar: HTMLElement | null;
  main: HTMLElement | null;
  toggleBtn?: HTMLElement | null;
  scrim?: HTMLElement | null;
  scrollContainer?: HTMLElement | null;
  isDrawer: boolean;
}

export interface EdgeSwipeOptions {
  enabled: () => boolean;
  isOpen: () => boolean;
  getSidebar: () => HTMLElement | null;
  getScrim: () => HTMLElement | null;
  onSetOpen: (open: boolean) => void;
}

export interface SpringParams {
  readonly stiffness: number;
  readonly damping: number;
  readonly mass: number;
  readonly durationMs: number;
}

export interface TransformSnapshot {
  readonly tx: number;
  readonly ty: number;
  readonly sx: number;
}

/** 展开：欠阻尼 Q 弹弹簧（ζ ≈ 0.67，~380ms）。 */
export const SIDEBAR_OPEN_SPRING: SpringParams = {
  stiffness: 320,
  damping: 24,
  mass: 1,
  durationMs: 380,
};

/** 收起：高阻尼利落回弹（ζ ≈ 0.83–0.86，~260ms）。 */
export const SIDEBAR_CLOSE_SPRING: SpringParams = {
  stiffness: 420,
  damping: 34,
  mass: 1,
  durationMs: 260,
};

export const DEFAULT_SIDEBAR_WIDTH_PX = 184;
export const MAX_VISIBLE_BOOK_RECTS = 40;
export const SIDEBAR_ITEM_STAGGER_MS = 12;

const MAX_STAGGER_ITEMS = 16;
const SIDEBAR_ITEM_ENTER_MS = 240;
const SCRIM_OPEN_MS = 240;
const SCRIM_CLOSE_MS = 200;
const TOGGLE_NUDGE_MS = 240;
const FLIP_EASING = "cubic-bezier(0.22, 1, 0.36, 1)";
const EDGE_SWIPE_ZONE_PX = 24;
const SWIPE_LOCK_SLOP_PX = 8;
const SWIPE_OPEN_RATIO = 0.36;
const SWIPE_FLICK_VELOCITY_PX_PER_MS = 0.35;
const TAIL_FADE_START = 0.82;
const WARMUP_FALLBACK_DELAY_MS = 80;

/** 计算弹簧阻尼比 ζ = c / (2 * sqrt(k * m))。 */
export function springDampingRatio(params: Pick<SpringParams, "stiffness" | "damping" | "mass">): number {
  const denom = 2 * Math.sqrt(Math.max(1e-6, params.stiffness * params.mass));
  return params.damping / denom;
}

/**
 * 解析求值二阶质量-弹簧-阻尼系统在 `tSec` 处的归一化阶跃响应 `p(t)`（起点 0，稳态 1）。
 * `initialVelocityNorm` 为归一化初速度（单位 `1/s`）。
 */
export function evaluateSpringValue(
  params: SpringParams,
  tSec: number,
  initialVelocityNorm = 0,
): number {
  if (!(tSec > 0)) return 0;
  const { stiffness: k, damping: c, mass: m } = params;
  const w0 = Math.sqrt(Math.max(1e-6, k / m));
  const zeta = c / (2 * Math.sqrt(Math.max(1e-6, k * m)));
  const v0 = Math.max(-12, Math.min(12, Number.isFinite(initialVelocityNorm) ? initialVelocityNorm : 0));

  let residual: number;
  if (zeta < 1 - 1e-6) {
    const wd = w0 * Math.sqrt(1 - zeta * zeta);
    const a = -1;
    const b = (v0 + zeta * w0 * a) / wd;
    residual = Math.exp(-zeta * w0 * tSec) * (a * Math.cos(wd * tSec) + b * Math.sin(wd * tSec));
  } else if (zeta > 1 + 1e-6) {
    const root = Math.sqrt(zeta * zeta - 1);
    const r1 = -w0 * (zeta - root);
    const r2 = -w0 * (zeta + root);
    const c1 = (v0 + r2) / (r1 - r2);
    const c2 = -1 - c1;
    residual = c1 * Math.exp(r1 * tSec) + c2 * Math.exp(r2 * tSec);
  } else {
    const a = -1;
    const b = v0 + w0 * a;
    residual = (a + b * tSec) * Math.exp(-w0 * tSec);
  }

  return 1 + residual;
}

/**
 * 按 120Hz 高刷密度采样物理弹簧曲线（约每 4ms 一段），末尾 18% 对极小残余做平滑 Hermite 收敛，
 * 确保起点严格为 0、终点严格为 1 且零收尾跳变。
 */
export function sampleSpringCurve(
  params: SpringParams,
  segments?: number,
  initialVelocityNorm = 0,
): number[] {
  const count = segments ?? Math.max(48, Math.min(120, Math.ceil(params.durationMs / 4)));
  const durationSec = Math.max(0.001, params.durationMs / 1000);
  const values = new Array<number>(count + 1);
  values[0] = 0;

  for (let i = 1; i < count; i++) {
    const u = i / count;
    const raw = evaluateSpringValue(params, u * durationSec, initialVelocityNorm);
    if (u > TAIL_FADE_START) {
      const s = (u - TAIL_FADE_START) / (1 - TAIL_FADE_START);
      const fade = 1 - s * s * (3 - 2 * s);
      values[i] = 1 + (raw - 1) * fade;
    } else {
      values[i] = raw;
    }
  }

  values[count] = 1;
  return values;
}

/** 模块加载时预计算并缓存零初速弹簧曲线，点击帧零三角函数采样开销直接复用。 */
export const DEFAULT_OPEN_CURVE: readonly number[] = Object.freeze(sampleSpringCurve(SIDEBAR_OPEN_SPRING));
export const DEFAULT_CLOSE_CURVE: readonly number[] = Object.freeze(sampleSpringCurve(SIDEBAR_CLOSE_SPRING));

/**
 * 通过 `DOMMatrixReadOnly` 读取节点当前合成层实时平移与 X 缩放，供半途打断无缝反向接管。
 * 在未提供 `DOMMatrixReadOnly` 的测试环境下优雅回退到 `matrix(...)` / `matrix3d(...)` 解析。
 */
export function readCurrentTransform(el: HTMLElement | null): TransformSnapshot {
  if (!el || typeof window === "undefined" || typeof window.getComputedStyle !== "function") {
    return { tx: 0, ty: 0, sx: 1 };
  }
  const raw = window.getComputedStyle(el).transform;
  if (!raw || raw === "none") {
    return { tx: 0, ty: 0, sx: 1 };
  }
  if (typeof DOMMatrixReadOnly === "function") {
    try {
      const matrix = new DOMMatrixReadOnly(raw);
      return {
        tx: Number.isFinite(matrix.m41) ? matrix.m41 : 0,
        ty: Number.isFinite(matrix.m42) ? matrix.m42 : 0,
        sx: Number.isFinite(matrix.m11) && matrix.m11 > 0 ? matrix.m11 : 1,
      };
    } catch {
      // Fallback to regex parsing below.
    }
  }
  const match3d = raw.match(/matrix3d\(([^)]+)\)/);
  if (match3d) {
    const nums = match3d[1].split(",").map((part) => Number.parseFloat(part.trim()));
    if (nums.length >= 16) {
      return {
        tx: Number.isFinite(nums[12]) ? nums[12] : 0,
        ty: Number.isFinite(nums[13]) ? nums[13] : 0,
        sx: Number.isFinite(nums[0]) && nums[0] > 0 ? nums[0] : 1,
      };
    }
  }
  const match2d = raw.match(/matrix\(([^)]+)\)/);
  if (match2d) {
    const nums = match2d[1].split(",").map((part) => Number.parseFloat(part.trim()));
    if (nums.length >= 6) {
      return {
        tx: Number.isFinite(nums[4]) ? nums[4] : 0,
        ty: Number.isFinite(nums[5]) ? nums[5] : 0,
        sx: Number.isFinite(nums[0]) && nums[0] > 0 ? nums[0] : 1,
      };
    }
  }
  return { tx: 0, ty: 0, sx: 1 };
}

function readCurrentOpacity(el: HTMLElement | null, fallback: number): number {
  if (!el || typeof window === "undefined" || typeof window.getComputedStyle !== "function") {
    return fallback;
  }
  const parsed = Number.parseFloat(window.getComputedStyle(el).opacity);
  return Number.isFinite(parsed) ? Math.max(0, Math.min(1, parsed)) : fallback;
}

function triggerSidebarLightHaptic(): void {
  try {
    lightImpact();
  } catch {
    /* Haptics unavailable on this platform or test runtime. */
  }
}

function syncAnimationStartTimes(animations: readonly Animation[]): void {
  if (animations.length === 0) return;
  let anchorTime: CSSNumberish | number | null = null;
  for (let i = 0; i < animations.length; i++) {
    const current = animations[i].timeline?.currentTime;
    if (current !== null && current !== undefined) {
      anchorTime = current;
      break;
    }
  }
  if (anchorTime === null) return;
  for (let i = 0; i < animations.length; i++) {
    try {
      animations[i].startTime = anchorTime;
    } catch {
      /* Mock or read-only timeline startTime. */
    }
  }
}

function measureSidebarWidth(sidebar: HTMLElement | null, fallback: number): number {
  if (sidebar && typeof sidebar.getBoundingClientRect === "function") {
    const rect = sidebar.getBoundingClientRect();
    if (Number.isFinite(rect.width) && rect.width >= 20) {
      return rect.width;
    }
  }
  return fallback > 0 ? fallback : DEFAULT_SIDEBAR_WIDTH_PX;
}

function cardFlipKey(el: HTMLElement): string | null {
  const bookId = el.getAttribute("data-book-id");
  if (bookId) return `b:${bookId}`;
  const folderId = el.getAttribute("data-folder-id");
  if (folderId) return `f:${folderId}`;
  return null;
}

function isNonGridTarget(el: HTMLElement): boolean {
  if (el.hasAttribute("data-sidebar-item")) return true;
  if (typeof el.closest === "function") {
    if (el.closest(".shelf-sidebar, aside[data-shelf-sidebar], .shelf-folder-path-bar")) {
      return true;
    }
  }
  return false;
}

function computeViewportBounds(container: HTMLElement): {
  top: number;
  bottom: number;
  left: number;
  right: number;
} {
  const winW = typeof window !== "undefined" && Number.isFinite(window.innerWidth) && window.innerWidth > 0
    ? window.innerWidth
    : 1920;
  const winH = typeof window !== "undefined" && Number.isFinite(window.innerHeight) && window.innerHeight > 0
    ? window.innerHeight
    : 1080;

  if (typeof container.getBoundingClientRect !== "function") {
    return { top: 0, bottom: winH, left: 0, right: winW };
  }

  const cRect = container.getBoundingClientRect();
  if (cRect.width > 0 && cRect.height > 0) {
    return {
      top: Math.max(0, cRect.top),
      bottom: Math.min(winH, cRect.bottom),
      left: Math.max(0, cRect.left),
      right: Math.min(winW, cRect.right),
    };
  }
  return { top: 0, bottom: winH, left: 0, right: winW };
}

/**
 * 采集当前视口内可见书籍与文件夹卡片的屏幕矩形，严格截断在 40 项以内，
 * 确保万本书架场景下单次采集耗时 <1.5ms。
 */
export function captureVisibleBookRects(container: HTMLElement | null): Map<string, DOMRect> {
  const rects = new Map<string, DOMRect>();
  if (!container || typeof container.querySelectorAll !== "function") return rects;

  const bounds = computeViewportBounds(container);
  if (bounds.bottom <= bounds.top || bounds.right <= bounds.left) return rects;

  const nodes = container.querySelectorAll<HTMLElement>("[data-book-id], [data-folder-id]");
  for (let i = 0; i < nodes.length; i++) {
    if (rects.size >= MAX_VISIBLE_BOOK_RECTS) break;
    const node = nodes[i];
    if (isNonGridTarget(node) || typeof node.getBoundingClientRect !== "function") continue;
    const key = cardFlipKey(node);
    if (!key || rects.has(key)) continue;
    const rect = node.getBoundingClientRect();
    if (rect.width <= 0 || rect.height <= 0) continue;
    if (
      rect.bottom > bounds.top &&
      rect.top < bounds.bottom &&
      rect.right > bounds.left &&
      rect.left < bounds.right
    ) {
      rects.set(key, rect);
    }
  }
  return rects;
}

interface ActiveTransitionMeta {
  readonly opening: boolean;
  readonly isDrawer: boolean;
  readonly width: number;
}

interface SwipeHandoff {
  readonly openPx: number;
  readonly velocityPxPerMs: number;
  readonly scrimOpacity: number;
}

type StyleRestore = () => void;

function saveInlineProperty(el: HTMLElement, prop: string): StyleRestore {
  const prev = el.style.getPropertyValue(prop);
  const priority = typeof el.style.getPropertyPriority === "function"
    ? el.style.getPropertyPriority(prop)
    : "";
  return () => {
    if (prev) el.style.setProperty(prop, prev, priority);
    else el.style.removeProperty(prop);
  };
}

function buildOpenSpringFrames(
  width: number,
  startOpenPx: number,
  curve: readonly number[],
): { sidebarFrames: Keyframe[]; mainFrames: Keyframe[]; mainStartTx: number } {
  const sidebarFrames: Keyframe[] = new Array(curve.length);
  const mainFrames: Keyframe[] = new Array(curve.length);
  const lastIdx = curve.length - 1;
  let mainStartTx = startOpenPx - width;

  for (let i = 0; i < curve.length; i++) {
    const p = curve[i];
    const offset = i / lastIdx;
    const seamPx = startOpenPx + (width - startOpenPx) * p;
    const ratio = width > 0 ? seamPx / width : 1;

    let sx: number;
    let sidebarTx: number;
    if (ratio <= 1) {
      const clampedRatio = Math.max(0, ratio);
      // 左侧锚定弹性伸缩：0.94 -> 1.00，保持左缘始终 <= 0 不露缝，右缘严格落在 seamPx
      sx = 0.94 + 0.06 * clampedRatio;
      sidebarTx = (clampedRatio - sx) * width;
    } else {
      // Q 弹微过冲由左侧锚定的弹性 scaleX(1 -> ~1.018 -> 1) 承接，左缘牢牢贴边零缝隙
      const overshoot = ratio - 1;
      sx = 1 + Math.min(0.028, overshoot * 0.31);
      sidebarTx = 0;
    }

    // 严丝合缝咬合恒等式：mainLeft(W + mainTx) === sidebarRight(sidebarTx + W * sx)
    const mainTx = sidebarTx + width * (sx - 1);
    if (i === 0) mainStartTx = mainTx;

    sidebarFrames[i] = {
      offset,
      transform: `translate3d(${sidebarTx.toFixed(2)}px, 0px, 0px) scaleX(${sx.toFixed(5)})`,
    };
    mainFrames[i] = {
      offset,
      transform: `translate3d(${mainTx.toFixed(2)}px, 0px, 0px)`,
    };
  }

  // 保证末帧完全回归单位变换
  sidebarFrames[lastIdx] = { offset: 1, transform: "translate3d(0px, 0px, 0px) scaleX(1)" };
  mainFrames[lastIdx] = { offset: 1, transform: "translate3d(0px, 0px, 0px)" };
  return { sidebarFrames, mainFrames, mainStartTx };
}

function buildCloseSpringFrames(
  width: number,
  startOpenPx: number,
  curve: readonly number[],
  fadeTail: boolean,
): { sidebarFrames: Keyframe[]; mainFrames: Keyframe[]; mainStartTx: number } {
  const sidebarFrames: Keyframe[] = new Array(curve.length);
  const mainFrames: Keyframe[] = new Array(curve.length);
  const lastIdx = curve.length - 1;
  const clampedStart = Math.max(0, Math.min(width * 1.08, startOpenPx));

  for (let i = 0; i < curve.length; i++) {
    const p = curve[i];
    const offset = i / lastIdx;
    const openPx = Math.max(0, clampedStart * (1 - p));
    const sidebarTx = openPx - width;
    const mainTx = openPx;

    const frame: Keyframe = {
      offset,
      transform: `translate3d(${sidebarTx.toFixed(2)}px, 0px, 0px)`,
    };
    if (fadeTail) {
      frame.opacity = offset <= 0.72 ? 1 : Math.max(0, 1 - (offset - 0.72) / 0.28);
    }
    sidebarFrames[i] = frame;
    mainFrames[i] = {
      offset,
      transform: `translate3d(${mainTx.toFixed(2)}px, 0px, 0px)`,
    };
  }

  sidebarFrames[lastIdx] = fadeTail
    ? { offset: 1, transform: `translate3d(${(-width).toFixed(2)}px, 0px, 0px)`, opacity: 0 }
    : { offset: 1, transform: `translate3d(${(-width).toFixed(2)}px, 0px, 0px)` };
  mainFrames[lastIdx] = { offset: 1, transform: "translate3d(0px, 0px, 0px)" };
  return { sidebarFrames, mainFrames, mainStartTx: clampedStart };
}

export class SidebarMotionController {
  private generation = 0;
  private runningAnims: Animation[] = [];
  private styleRestores: StyleRestore[] = [];
  private activeTransition: ActiveTransitionMeta | null = null;
  private lastSidebarWidth = DEFAULT_SIDEBAR_WIDTH_PX;

  private warmed = false;
  private warmupAnims: Animation[] = [];
  private warmupRestores: StyleRestore[] = [];
  private cancelWarmupSchedule: (() => void) | null = null;

  private swipeHandoff: SwipeHandoff | null = null;
  private clearPendingSwipeStyles: (() => void) | null = null;
  private edgeSwipeCleanups = new Set<() => void>();
  private disposed = false;

  /**
   * 播放侧边栏展开/收起 120Hz 纯 GPU 弹簧动效。
   * 应在 React 提交新布局后的 `useLayoutEffect` 内同步调用。
   */
  animateToggle(
    opening: boolean,
    targets: SidebarMotionTargets,
    prevBookRects?: Map<string, DOMRect>,
  ): void {
    if (this.disposed) return;

    this.cancelWarmup();

    const { sidebar, main, toggleBtn, scrim, scrollContainer, isDrawer } = targets;
    const width = measureSidebarWidth(sidebar, this.lastSidebarWidth);
    if (width >= 20) this.lastSidebarWidth = width;

    // 若存在半途中断或左缘手势接管，在取消旧动画之前通过 DOMMatrixReadOnly 读取实时位置。
    const interrupted = this.captureInterruptState(opening, isDrawer, width, sidebar, main, scrim ?? null);
    this.cancelActiveAnimations();
    this.flushPendingSwipeStyles();

    if (uiMotionReduced()) {
      return;
    }

    const gen = ++this.generation;
    const anims: Animation[] = [];
    const restores: StyleRestore[] = [];

    const setTempStyle = (el: HTMLElement, prop: string, value: string) => {
      restores.push(saveInlineProperty(el, prop));
      el.style.setProperty(prop, value);
    };

    const pushAnim = (
      el: HTMLElement | null | undefined,
      frames: Keyframe[],
      options: KeyframeAnimationOptions,
    ): Animation | null => {
      if (!el || typeof el.animate !== "function") return null;
      const anim = el.animate(frames, options);
      anims.push(anim);
      return anim;
    };

    const spring = opening ? SIDEBAR_OPEN_SPRING : SIDEBAR_CLOSE_SPRING;
    const remainingPx = opening
      ? Math.max(1, width - interrupted.openPx)
      : Math.max(1, interrupted.openPx);
    const signedVelocity = opening ? interrupted.velocityPxPerMs : -interrupted.velocityPxPerMs;
    const initialVelocityNorm = signedVelocity > 0 ? (signedVelocity * 1000) / remainingPx : 0;
    const curve = initialVelocityNorm === 0
      ? (opening ? DEFAULT_OPEN_CURVE : DEFAULT_CLOSE_CURVE)
      : sampleSpringCurve(spring, undefined, initialVelocityNorm);
    const springTiming: KeyframeAnimationOptions = {
      duration: spring.durationMs,
      easing: "linear",
    };

    if (isDrawer) {
      // 窄平板抽屉态：sidebar 从 -100% Q 弹滑入 + scrim 柔和淡入，零主区重排。
      if (sidebar) {
        setTempStyle(sidebar, "will-change", "transform");
        setTempStyle(sidebar, "transform-origin", "left center");
        if (!opening) {
          this.ensureVisibleWhileExiting(sidebar, width, true, setTempStyle);
        }
        const frames = opening
          ? buildOpenSpringFrames(width, interrupted.openPx, curve).sidebarFrames
          : buildCloseSpringFrames(width, interrupted.openPx, curve, false).sidebarFrames;
        pushAnim(sidebar, frames, springTiming);
      }

      if (scrim) {
        setTempStyle(scrim, "will-change", "opacity");
        if (!opening) {
          const computed = typeof window !== "undefined" && typeof window.getComputedStyle === "function"
            ? window.getComputedStyle(scrim)
            : null;
          if (computed?.visibility === "hidden") setTempStyle(scrim, "visibility", "visible");
          if (computed?.display === "none") setTempStyle(scrim, "display", "block");
          setTempStyle(scrim, "pointer-events", "none");
        }
        const fromOpacity = interrupted.scrimOpacity ?? (opening ? 0 : 1);
        const toOpacity = opening ? 1 : 0;
        pushAnim(
          scrim,
          [{ opacity: fromOpacity }, { opacity: toOpacity }],
          {
            duration: opening ? SCRIM_OPEN_MS : SCRIM_CLOSE_MS,
            easing: opening ? "cubic-bezier(0.22, 1, 0.36, 1)" : "ease-out",
          },
        );
      }

      if (opening && sidebar) {
        this.animateSidebarItems(sidebar, pushAnim, setTempStyle);
      }
    } else {
      // 宽屏停靠态：单次布局提交 + WAAPI 采样弹簧 + 右侧主区严丝合缝反向位移 + 可见书卡 FLIP。
      const framePlan = opening
        ? buildOpenSpringFrames(width, interrupted.openPx, curve)
        : buildCloseSpringFrames(width, interrupted.openPx, curve, true);

      if (sidebar) {
        setTempStyle(sidebar, "will-change", "transform");
        setTempStyle(sidebar, "transform-origin", "left center");
        if (!opening) {
          this.ensureVisibleWhileExiting(sidebar, width, false, setTempStyle);
        }
        pushAnim(sidebar, framePlan.sidebarFrames, springTiming);
      }

      if (main) {
        setTempStyle(main, "will-change", "transform");
        pushAnim(main, framePlan.mainFrames, springTiming);
      }

      if (opening && sidebar) {
        this.animateSidebarItems(sidebar, pushAnim, setTempStyle);
      }

      // 若传入旧视口书卡快照，对新视口内匹配卡片执行纯 GPU translate3d FLIP 滑位。
      const flipRoot = scrollContainer ?? main;
      if (prevBookRects && prevBookRects.size > 0 && flipRoot) {
        this.animateBookCardFlip(
          flipRoot,
          main,
          prevBookRects,
          framePlan.mainStartTx,
          spring.durationMs,
          pushAnim,
          setTempStyle,
        );
      }
    }

    if (toggleBtn) {
      setTempStyle(toggleBtn, "will-change", "transform");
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
      for (let i = restores.length - 1; i >= 0; i--) restores[i]();
      return;
    }

    // 所有 WAAPI 轨道同步对齐同一 timeline.currentTime，消除主区与侧栏相位撕裂。
    syncAnimationStartTimes(anims);

    this.runningAnims = anims;
    this.styleRestores = restores;
    this.activeTransition = { opening, isDrawer, width };

    const settle = () => {
      if (this.generation !== gen) return;
      this.cleanupCurrentRun();
    };

    void Promise.all(
      anims.map((anim) => (anim.finished ? anim.finished.catch(() => {}) : Promise.resolve())),
    ).then(settle);
  }

  /**
   * 冷启动空闲 GPU 合成层预热：
   * - 若侧边栏当前处于 `display: none` 收起态，短暂离屏以 `visibility: hidden; position: fixed;
   *   left: -9999px; display: flex; pointer-events: none;` 触发布局/光栅化并运行 16ms 亚像素 WAAPI，
   *   结束后立刻完整还原内联样式，确保真正编热侧栏字体、SVG 与合成层；
   * - 同步预热主区 `main`（16ms 极微 `translate3d`）、`scrim` 与共享指示条 `.shelf-sidebar-active-bar`，
   *   消除首次点击折叠/展开时主区整屏升层掉帧。
   * 保持 1 参调用向后兼容。
   */
  warmup(
    sidebar: HTMLElement | null,
    main?: HTMLElement | null,
    scrim?: HTMLElement | null,
  ): void {
    if (this.disposed || this.warmed || uiMotionReduced()) return;
    const hasAnimTarget =
      (sidebar && typeof sidebar.animate === "function") ||
      (main && typeof main.animate === "function") ||
      (scrim && typeof scrim.animate === "function");
    if (!hasAnimTarget) return;

    this.cancelWarmup();

    const runWarm = () => {
      this.cancelWarmupSchedule = null;
      if (this.disposed || this.warmed || this.activeTransition) return;
      if (uiMotionReduced()) return;

      this.warmed = true;
      const warmAnims: Animation[] = [];
      const warmRestores: StyleRestore[] = [];
      const setWarmStyle = (el: HTMLElement, prop: string, value: string) => {
        warmRestores.push(saveInlineProperty(el, prop));
        el.style.setProperty(prop, value);
      };
      const pushWarm = (el: HTMLElement | null | undefined, frames: Keyframe[]) => {
        if (!el || typeof el.animate !== "function") return;
        warmAnims.push(el.animate(frames, { duration: 16 }));
      };

      if (sidebar) {
        const computed = typeof window !== "undefined" && typeof window.getComputedStyle === "function"
          ? window.getComputedStyle(sidebar)
          : null;
        if (computed?.display === "none") {
          setWarmStyle(sidebar, "visibility", "hidden");
          setWarmStyle(sidebar, "position", "fixed");
          setWarmStyle(sidebar, "left", "-9999px");
          setWarmStyle(sidebar, "display", "flex");
          setWarmStyle(sidebar, "pointer-events", "none");
          if (typeof sidebar.getBoundingClientRect === "function") {
            void sidebar.getBoundingClientRect();
          }
        }

        pushWarm(sidebar, [
          { transform: "translate3d(0px, 0px, 0px) scaleX(0.9995)" },
          { transform: "translate3d(0px, 0px, 0px) scaleX(1)" },
        ]);

        if (typeof sidebar.querySelectorAll === "function") {
          const items = sidebar.querySelectorAll<HTMLElement>("[data-sidebar-item]");
          const limit = Math.min(items.length, 6);
          for (let i = 0; i < limit; i++) {
            pushWarm(items[i], [
              { opacity: 0.999, transform: "translate3d(0px, 0px, 0px)" },
              { opacity: 1, transform: "translate3d(0px, 0px, 0px)" },
            ]);
          }
        }

        if (typeof sidebar.querySelector === "function") {
          const activeBar = sidebar.querySelector<HTMLElement>(".shelf-sidebar-active-bar");
          if (activeBar) {
            pushWarm(activeBar, buildActiveBarWarmFrames(activeBar));
          }
        }
      }

      if (main) {
        pushWarm(main, [
          { transform: "translate3d(0px, 0px, 0px)" },
          { transform: "translate3d(0.01px, 0px, 0px)" },
          { transform: "translate3d(0px, 0px, 0px)" },
        ]);
      }

      if (scrim) {
        const currentOpacity = readCurrentOpacity(scrim, 0);
        const nudge = currentOpacity < 0.01 ? 0.001 : Math.max(0, currentOpacity - 0.001);
        pushWarm(scrim, [
          { opacity: currentOpacity },
          { opacity: nudge },
          { opacity: currentOpacity },
        ]);
      }

      this.warmupAnims = warmAnims;
      this.warmupRestores = warmRestores;

      const finishWarmup = () => {
        if (this.warmupAnims === warmAnims) {
          this.warmupAnims = [];
        }
        if (this.warmupRestores === warmRestores) {
          this.warmupRestores = [];
          for (let i = warmRestores.length - 1; i >= 0; i--) {
            try { warmRestores[i](); } catch { /* noop */ }
          }
        }
      };

      if (warmAnims.length === 0) {
        finishWarmup();
        return;
      }

      void Promise.all(
        warmAnims.map((anim) => (anim.finished ? anim.finished.catch(() => {}) : Promise.resolve())),
      ).then(finishWarmup);
    };

    const ric = typeof window !== "undefined"
      ? (window as Window & {
        requestIdleCallback?: (cb: () => void, opts?: { timeout?: number }) => number;
        cancelIdleCallback?: (id: number) => void;
      }).requestIdleCallback
      : undefined;

    if (typeof ric === "function") {
      const id = ric(runWarm, { timeout: 600 });
      this.cancelWarmupSchedule = () => {
        const cic = (window as Window & { cancelIdleCallback?: (handle: number) => void }).cancelIdleCallback;
        cic?.(id);
      };
    } else {
      const timer = setTimeout(runWarm, WARMUP_FALLBACK_DELAY_MS);
      this.cancelWarmupSchedule = () => clearTimeout(timer);
    }
  }

  /**
   * 窄平板抽屉左缘手势跟手：
   * - 未打开时，在宿主左缘 24px 内右滑实时跟手拉出；
   * - 已打开时，向左滑动实时跟手收起；
   * - 松手时综合位移比例与瞬时速度决定弹开或回弹，并联动轻震反馈。
   */
  attachEdgeSwipe(host: HTMLElement, opts: EdgeSwipeOptions): () => void {
    if (this.disposed) return () => {};

    const velocityTracker = new VelocityTracker();
    let activePointerId: number | null = null;
    let startX = 0;
    let startY = 0;
    let wasOpen = false;
    let locked = false;
    let rejected = false;
    let swipeWidth = this.lastSidebarWidth;
    let currentOpenPx = 0;
    let thresholdHapticFired = false;
    let dragRestores: StyleRestore[] = [];
    let snapBackAnims: Animation[] = [];

    const restoreDragStyles = () => {
      for (let i = dragRestores.length - 1; i >= 0; i--) {
        try { dragRestores[i](); } catch { /* noop */ }
      }
      dragRestores = [];
    };

    const cancelSnapBack = () => {
      if (!snapBackAnims.length) return;
      for (const anim of snapBackAnims) {
        try { anim.cancel(); } catch { /* noop */ }
      }
      snapBackAnims = [];
      restoreDragStyles();
    };

    const resetGesture = () => {
      activePointerId = null;
      locked = false;
      rejected = false;
      thresholdHapticFired = false;
      velocityTracker.reset();
    };

    const onPointerDown = (e: PointerEvent) => {
      if (this.disposed || !opts.enabled()) return;
      if (activePointerId !== null) return;
      if (e.isPrimary === false) return;
      if (e.pointerType === "mouse") return;

      const openNow = opts.isOpen();
      const hostLeft = typeof host.getBoundingClientRect === "function"
        ? host.getBoundingClientRect().left
        : 0;
      const localX = e.clientX - hostLeft;

      if (!openNow && (localX < 0 || localX > EDGE_SWIPE_ZONE_PX)) {
        return;
      }

      cancelSnapBack();
      activePointerId = e.pointerId ?? 0;
      startX = e.clientX;
      startY = e.clientY;
      wasOpen = openNow;
      locked = false;
      rejected = false;
      thresholdHapticFired = false;
      velocityTracker.reset();
      velocityTracker.addSample(e.clientX, e.timeStamp || performance.now());
    };

    const onPointerMove = (e: PointerEvent) => {
      if (activePointerId === null || (e.pointerId ?? 0) !== activePointerId || rejected) return;
      const dx = e.clientX - startX;
      const dy = e.clientY - startY;

      if (!locked) {
        if (Math.abs(dy) > SWIPE_LOCK_SLOP_PX && Math.abs(dy) > Math.abs(dx) * 1.15) {
          rejected = true;
          return;
        }
        if (Math.abs(dx) < SWIPE_LOCK_SLOP_PX) return;
        if (!wasOpen && dx <= 0) {
          rejected = true;
          return;
        }
        if (wasOpen && dx >= 0) {
          rejected = true;
          return;
        }

        const sidebar = opts.getSidebar();
        if (!sidebar) {
          rejected = true;
          return;
        }
        const scrim = opts.getScrim();

        locked = true;
        this.cancelActiveAnimations();
        this.flushPendingSwipeStyles();
        restoreDragStyles();

        swipeWidth = measureSidebarWidth(sidebar, this.lastSidebarWidth);
        if (swipeWidth >= 20) this.lastSidebarWidth = swipeWidth;

        const saveAndSet = (el: HTMLElement, prop: string, val: string) => {
          dragRestores.push(saveInlineProperty(el, prop));
          el.style.setProperty(prop, val);
        };

        saveAndSet(sidebar, "will-change", "transform");
        saveAndSet(sidebar, "transform-origin", "left center");
        saveAndSet(sidebar, "transform", sidebar.style.transform || "");
        const sidebarComputed = typeof window !== "undefined" && typeof window.getComputedStyle === "function"
          ? window.getComputedStyle(sidebar)
          : null;
        if (sidebarComputed?.visibility === "hidden") {
          saveAndSet(sidebar, "visibility", "visible");
        }
        if (sidebarComputed?.display === "none") {
          saveAndSet(sidebar, "display", "flex");
        }

        if (scrim) {
          saveAndSet(scrim, "will-change", "opacity");
          saveAndSet(scrim, "opacity", scrim.style.opacity || "");
          const scrimComputed = typeof window !== "undefined" && typeof window.getComputedStyle === "function"
            ? window.getComputedStyle(scrim)
            : null;
          if (scrimComputed?.visibility === "hidden") {
            saveAndSet(scrim, "visibility", "visible");
          }
          if (scrimComputed?.display === "none") {
            saveAndSet(scrim, "display", "block");
          }
          saveAndSet(scrim, "pointer-events", "none");
        }

        try {
          host.setPointerCapture?.(e.pointerId);
        } catch {
          /* Synthetic event or unsupported capture */
        }
      }

      if (typeof e.preventDefault === "function") e.preventDefault();
      velocityTracker.addSample(e.clientX, e.timeStamp || performance.now());

      const sidebar = opts.getSidebar();
      const scrim = opts.getScrim();
      if (!sidebar) return;

      const rawOpenPx = wasOpen ? swipeWidth + dx : dx;
      currentOpenPx = Math.max(0, Math.min(swipeWidth, rawOpenPx));

      let sidebarTransform: string;
      if (!wasOpen && rawOpenPx > swipeWidth) {
        // 超出满宽时给予柔和弹性阻尼微拉伸，不露左缝
        const over = rawOpenPx - swipeWidth;
        const stretch = 1 + Math.min(0.038, (over / Math.max(1, swipeWidth)) * 0.14);
        sidebarTransform = `translate3d(0px, 0px, 0px) scaleX(${stretch.toFixed(4)})`;
      } else {
        const tx = currentOpenPx - swipeWidth;
        sidebarTransform = `translate3d(${tx.toFixed(2)}px, 0px, 0px)`;
      }

      sidebar.style.transform = sidebarTransform;
      const ratio = swipeWidth > 0 ? currentOpenPx / swipeWidth : 0;
      if (scrim) {
        scrim.style.opacity = Math.max(0, Math.min(1, ratio)).toFixed(3);
      }

      const crossedThreshold = wasOpen
        ? ratio <= 1 - SWIPE_OPEN_RATIO
        : ratio >= SWIPE_OPEN_RATIO;
      if (crossedThreshold && !thresholdHapticFired) {
        thresholdHapticFired = true;
        triggerSidebarLightHaptic();
      }
    };

    const finishGesture = (e: PointerEvent, cancelled: boolean) => {
      if (activePointerId === null || (e.pointerId ?? 0) !== activePointerId) return;

      const wasLocked = locked;
      const releaseVelocity = velocityTracker.velocity(e.timeStamp || performance.now());
      const openPx = currentOpenPx;
      const ratio = swipeWidth > 0 ? openPx / swipeWidth : 0;

      try {
        host.releasePointerCapture?.(e.pointerId);
      } catch {
        /* noop */
      }
      resetGesture();

      if (!wasLocked) return;

      let targetOpen: boolean;
      if (cancelled) {
        targetOpen = wasOpen;
      } else if (!wasOpen) {
        targetOpen =
          releaseVelocity >= SWIPE_FLICK_VELOCITY_PX_PER_MS ||
          (releaseVelocity > -SWIPE_FLICK_VELOCITY_PX_PER_MS && ratio >= SWIPE_OPEN_RATIO);
      } else {
        targetOpen = !(
          releaseVelocity <= -SWIPE_FLICK_VELOCITY_PX_PER_MS ||
          (releaseVelocity < SWIPE_FLICK_VELOCITY_PX_PER_MS && ratio <= 1 - SWIPE_OPEN_RATIO)
        );
      }

      if (targetOpen !== wasOpen) {
        if (!thresholdHapticFired) {
          triggerSidebarLightHaptic();
        }
        // 记录离手坐标与速度，供随后的 animateToggle 无缝承接惯性弹簧。
        this.swipeHandoff = {
          openPx,
          velocityPxPerMs: releaseVelocity,
          scrimOpacity: Math.max(0, Math.min(1, ratio)),
        };
        const pendingRestore = restoreDragStyles;
        let fallbackTimer: ReturnType<typeof setTimeout> | null = setTimeout(() => {
          fallbackTimer = null;
          if (this.clearPendingSwipeStyles === cleanupPending) {
            this.clearPendingSwipeStyles = null;
            this.swipeHandoff = null;
            pendingRestore();
          }
        }, 64);
        const cleanupPending = () => {
          if (fallbackTimer !== null) {
            clearTimeout(fallbackTimer);
            fallbackTimer = null;
          }
          pendingRestore();
        };
        this.clearPendingSwipeStyles = cleanupPending;
        opts.onSetOpen(targetOpen);
        return;
      }

      // 未过阈值：弹性回弹回原位，无需触发状态变更。
      const sidebar = opts.getSidebar();
      const scrim = opts.getScrim();
      if (uiMotionReduced() || !sidebar || typeof sidebar.animate !== "function") {
        restoreDragStyles();
        return;
      }

      const spring = wasOpen ? SIDEBAR_OPEN_SPRING : SIDEBAR_CLOSE_SPRING;
      const curve = wasOpen ? DEFAULT_OPEN_CURVE : DEFAULT_CLOSE_CURVE;
      const frames = wasOpen
        ? buildOpenSpringFrames(swipeWidth, openPx, curve).sidebarFrames
        : buildCloseSpringFrames(swipeWidth, openPx, curve, false).sidebarFrames;

      const anims: Animation[] = [
        sidebar.animate(frames, { duration: spring.durationMs, easing: "linear" }),
      ];
      if (scrim && typeof scrim.animate === "function") {
        anims.push(
          scrim.animate(
            [{ opacity: Math.max(0, Math.min(1, ratio)) }, { opacity: wasOpen ? 1 : 0 }],
            { duration: wasOpen ? SCRIM_OPEN_MS : SCRIM_CLOSE_MS, easing: "ease-out" },
          ),
        );
      }
      syncAnimationStartTimes(anims);
      snapBackAnims = anims;

      void Promise.all(
        anims.map((anim) => (anim.finished ? anim.finished.catch(() => {}) : Promise.resolve())),
      ).then(() => {
        if (snapBackAnims === anims) {
          snapBackAnims = [];
          restoreDragStyles();
        }
      });
    };

    const onPointerUp = (e: PointerEvent) => finishGesture(e, false);
    const onPointerCancel = (e: PointerEvent) => finishGesture(e, true);

    host.addEventListener("pointerdown", onPointerDown);
    host.addEventListener("pointermove", onPointerMove);
    host.addEventListener("pointerup", onPointerUp);
    host.addEventListener("pointercancel", onPointerCancel);

    const detach = () => {
      host.removeEventListener("pointerdown", onPointerDown);
      host.removeEventListener("pointermove", onPointerMove);
      host.removeEventListener("pointerup", onPointerUp);
      host.removeEventListener("pointercancel", onPointerCancel);
      cancelSnapBack();
      restoreDragStyles();
      resetGesture();
      this.edgeSwipeCleanups.delete(detach);
    };

    this.edgeSwipeCleanups.add(detach);
    return detach;
  }

  /** React StrictMode 重新挂载时恢复控制器可用状态。 */
  revive(): void {
    this.disposed = false;
  }

  /** 清理全部在途动画、样式覆盖、空闲预热与手势监听。 */
  dispose(): void {
    this.disposed = true;
    this.generation += 1;
    this.cancelWarmup();
    this.cancelActiveAnimations();
    this.flushPendingSwipeStyles();
    this.swipeHandoff = null;
    for (const detach of [...this.edgeSwipeCleanups]) {
      detach();
    }
    this.edgeSwipeCleanups.clear();
  }

  private captureInterruptState(
    opening: boolean,
    isDrawer: boolean,
    width: number,
    sidebar: HTMLElement | null,
    main: HTMLElement | null,
    scrim: HTMLElement | null,
  ): { openPx: number; velocityPxPerMs: number; scrimOpacity: number | null } {
    if (this.swipeHandoff) {
      const handoff = this.swipeHandoff;
      this.swipeHandoff = null;
      return {
        openPx: Math.max(0, Math.min(width * 1.08, handoff.openPx)),
        velocityPxPerMs: handoff.velocityPxPerMs,
        scrimOpacity: handoff.scrimOpacity,
      };
    }

    if (this.activeTransition) {
      const prev = this.activeTransition;
      const refWidth = prev.width > 0 ? prev.width : width;
      let visualOpenPx: number;
      if (!isDrawer && main) {
        const mainMatrix = readCurrentTransform(main);
        // 旧动画仍挂在旧布局坐标系上：若旧态为展开，视觉接缝 = refWidth + tx；若旧态为收起，视觉接缝 = tx。
        visualOpenPx = prev.opening ? refWidth + mainMatrix.tx : mainMatrix.tx;
      } else {
        const sidebarMatrix = readCurrentTransform(sidebar);
        visualOpenPx = sidebarMatrix.tx + refWidth * sidebarMatrix.sx;
      }
      return {
        openPx: Math.max(0, Math.min(width * 1.08, visualOpenPx)),
        velocityPxPerMs: 0,
        scrimOpacity: scrim ? readCurrentOpacity(scrim, opening ? 0 : 1) : null,
      };
    }

    return {
      openPx: opening ? 0 : width,
      velocityPxPerMs: 0,
      scrimOpacity: null,
    };
  }

  private ensureVisibleWhileExiting(
    sidebar: HTMLElement,
    width: number,
    isDrawer: boolean,
    setTempStyle: (el: HTMLElement, prop: string, value: string) => void,
  ): void {
    const computed = typeof window !== "undefined" && typeof window.getComputedStyle === "function"
      ? window.getComputedStyle(sidebar)
      : null;
    const rect = typeof sidebar.getBoundingClientRect === "function"
      ? sidebar.getBoundingClientRect()
      : null;

    const collapsedByLayout =
      computed?.display === "none" ||
      (!isDrawer && rect !== null && rect.width < 1);

    if (collapsedByLayout) {
      setTempStyle(sidebar, "position", isDrawer ? "fixed" : "absolute");
      setTempStyle(sidebar, "top", "0px");
      setTempStyle(sidebar, "bottom", "0px");
      setTempStyle(sidebar, "left", "0px");
      setTempStyle(sidebar, "width", `${width.toFixed(2)}px`);
      setTempStyle(sidebar, "display", "flex");
      setTempStyle(sidebar, "z-index", isDrawer ? "42" : "30");
    }
    if (computed?.visibility === "hidden" || collapsedByLayout) {
      setTempStyle(sidebar, "visibility", "visible");
    }
    setTempStyle(sidebar, "pointer-events", "none");
  }

  private animateSidebarItems(
    sidebar: HTMLElement,
    pushAnim: (el: HTMLElement | null | undefined, frames: Keyframe[], opts: KeyframeAnimationOptions) => Animation | null,
    setTempStyle: (el: HTMLElement, prop: string, value: string) => void,
  ): void {
    if (typeof sidebar.querySelectorAll !== "function") return;
    const items = sidebar.querySelectorAll<HTMLElement>("[data-sidebar-item]");
    const count = Math.min(items.length, MAX_STAGGER_ITEMS);
    for (let i = 0; i < count; i++) {
      const item = items[i];
      setTempStyle(item, "will-change", "transform, opacity");
      pushAnim(
        item,
        [
          { opacity: 0, transform: "translate3d(-10px, 0px, 0px)" },
          { opacity: 1, transform: "translate3d(0px, 0px, 0px)" },
        ],
        {
          duration: SIDEBAR_ITEM_ENTER_MS,
          delay: i * SIDEBAR_ITEM_STAGGER_MS,
          easing: FLIP_EASING,
          fill: "backwards",
        },
      );
    }
  }

  private animateBookCardFlip(
    container: HTMLElement,
    main: HTMLElement | null,
    prevBookRects: Map<string, DOMRect>,
    mainStartTx: number,
    durationMs: number,
    pushAnim: (el: HTMLElement | null | undefined, frames: Keyframe[], opts: KeyframeAnimationOptions) => Animation | null,
    setTempStyle: (el: HTMLElement, prop: string, value: string) => void,
  ): void {
    if (typeof container.querySelectorAll !== "function") return;
    const bounds = computeViewportBounds(container);
    const nodes = container.querySelectorAll<HTMLElement>("[data-book-id], [data-folder-id]");
    let animatedCount = 0;

    for (let i = 0; i < nodes.length && animatedCount < MAX_VISIBLE_BOOK_RECTS; i++) {
      const node = nodes[i];
      if (isNonGridTarget(node) || typeof node.getBoundingClientRect !== "function") continue;
      const key = cardFlipKey(node);
      if (!key) continue;
      const prevRect = prevBookRects.get(key);
      if (!prevRect) continue;

      const afterRect = node.getBoundingClientRect();
      if (afterRect.width <= 0 || afterRect.height <= 0) continue;
      if (
        afterRect.bottom <= bounds.top ||
        afterRect.top >= bounds.bottom ||
        afterRect.right <= bounds.left ||
        afterRect.left >= bounds.right
      ) {
        continue;
      }

      // 若卡片位于 main 内部，扣除 main 自身在 t=0 的平移补偿，杜绝双重位移闪跳。
      const inheritedTx = main && typeof main.contains === "function" && main.contains(node)
        ? mainStartTx
        : 0;
      const dx = prevRect.left - (afterRect.left + inheritedTx);
      const dy = prevRect.top - afterRect.top;
      if (Math.hypot(dx, dy) < 1) continue;

      setTempStyle(node, "will-change", "transform");
      pushAnim(
        node,
        [
          { transform: `translate3d(${dx.toFixed(2)}px, ${dy.toFixed(2)}px, 0px)` },
          { transform: "translate3d(0px, 0px, 0px)" },
        ],
        {
          duration: durationMs,
          easing: FLIP_EASING,
        },
      );
      animatedCount += 1;
    }
  }

  private cancelActiveAnimations(): void {
    this.generation += 1;
    this.cleanupCurrentRun();
  }

  private cleanupCurrentRun(): void {
    const anims = this.runningAnims;
    this.runningAnims = [];
    for (let i = 0; i < anims.length; i++) {
      try { anims[i].cancel(); } catch { /* noop */ }
    }
    const restores = this.styleRestores;
    this.styleRestores = [];
    for (let i = restores.length - 1; i >= 0; i--) {
      try { restores[i](); } catch { /* noop */ }
    }
    this.activeTransition = null;
  }

  private flushPendingSwipeStyles(): void {
    if (this.clearPendingSwipeStyles) {
      const fn = this.clearPendingSwipeStyles;
      this.clearPendingSwipeStyles = null;
      fn();
    }
  }

  private cancelWarmup(): void {
    if (this.cancelWarmupSchedule) {
      const cancel = this.cancelWarmupSchedule;
      this.cancelWarmupSchedule = null;
      cancel();
    }
    if (this.warmupAnims.length > 0) {
      const anims = this.warmupAnims;
      this.warmupAnims = [];
      for (let i = 0; i < anims.length; i++) {
        try { anims[i].cancel(); } catch { /* noop */ }
      }
    }
    if (this.warmupRestores.length > 0) {
      const restores = this.warmupRestores;
      this.warmupRestores = [];
      for (let i = restores.length - 1; i >= 0; i--) {
        try { restores[i](); } catch { /* noop */ }
      }
    }
  }
}

function buildActiveBarWarmFrames(bar: HTMLElement): Keyframe[] {
  const current = bar.style.transform;
  if (current && current !== "none") {
    const match = current.match(/translate3d\(([-\d.]+)px,\s*([-\d.]+)px,\s*([-\d.]+)px\)(.*)/);
    if (match) {
      const x = Number.parseFloat(match[1]);
      const y = Number.parseFloat(match[2]);
      const z = Number.parseFloat(match[3]);
      const rest = match[4] ?? "";
      if (Number.isFinite(x) && Number.isFinite(y) && Number.isFinite(z)) {
        return [
          { transform: `translate3d(${x}px, ${(y + 0.01).toFixed(2)}px, ${z}px)${rest}` },
          { transform: current },
        ];
      }
    }
    const baseOpacity = bar.style.opacity === "0" ? 0 : 1;
    return [
      { transform: current, opacity: baseOpacity === 0 ? 0 : 0.999 },
      { transform: current, opacity: baseOpacity },
    ];
  }
  return [
    { transform: "translate3d(0px, 0px, 0px) scaleY(0.999)" },
    { transform: "translate3d(0px, 0px, 0px) scaleY(1)" },
  ];
}
