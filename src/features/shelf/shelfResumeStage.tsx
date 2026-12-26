/**
 * 书架续读控制台组件（P1-05 / 120Hz 纯 GPU 三段式共享元素形变）。
 *
 * 1. 全程禁止动画化 `height` 与 `clip-path`（规避整页重排及 Android WebView 合成器
 *    `ClipPathPaintWorklet` 白块/掉帧缺陷）：布局一次性提交后，完全用纯 GPU
 *    `translate3d` + `scale` + `rotate` + `opacity` 驱动三段式无畸变背景壳（固定圆角顶帽 +
 *    等宽 `scaleY` 中段 + 平移圆角底帽）、共享封面、书名（位移+等比字号缩放）、进度栏、
 *    主按钮、折叠箭头旋转，以及下方全部同级书架节点同相位滑入新位置，并同步绑定
 *    `animation.startTime = timeline.currentTime`，实现 120Hz 零闪现丝滑形变。
 * 2. 移动端紧凑布局将收起态与展开态按钮统一为协调的胶囊比例：收起态为轻盈右侧胶囊
 *    + 无边框圆形箭头，展开态为右上角无边框收起箭头 + 底部全宽居中主胶囊按钮。
 */

import { memo, useCallback, useEffect, useLayoutEffect, useMemo, useRef, useState } from "react";
import { useUiText } from "../../ui/localization/UiLanguageProvider";
import { isComposingKey } from "../../ui/keyboard";
import { hasDismissOverlay, useDismissLayer } from "../../ui/useDismissLayer";
import type { ShelfEntry } from "../../ui/shelf";
import type { ThumbnailProvider } from "../../ui/thumbnail";
import { uiMotionReduced } from "../../ui/motionPreference";
import type { InteractionIdleGate } from "../reader-runtime/interactionIdleGate";
import { isShelfProgressPending, shelfProgressLabel, shelfReadingStatus } from "../../ui/shelfProgressDisplay";
import { readCachedLinearMask } from "../../ui/chapterCountCache";
import { readShelfPlaceLabel } from "../../ui/shelfPlaceCache";
import { linearChapterNumber } from "../../core/book";
import { ArrowRightIcon, BookOpenIcon, ChevronDownIcon, ChevronUpIcon } from "../../ui/shelfView/icons";
import { DropdownBackdrop, useDropdownMorph, useDropdownPresence } from "../../ui/controls/dropdownMotion";
import { Cover, formatRelativeTime } from "./shelfCards";

const RESUME_MORPH_DURATION_MS = 360;
const RESUME_MORPH_EASING = "cubic-bezier(0.2, 0.85, 0.25, 1)";
const RESUME_DETAIL_ENTER_MS = 280;
const RESUME_DETAIL_ENTER_DELAY_MS = 55;
const RESUME_DETAIL_EXIT_MS = 140;
const RESUME_WARM_IDLE_DELAY_MS = 0;
const RESUME_WARM_HOLD_MS = 80;
const RESUME_WARM_TASK_KEY = "resume-stage-warmup";

/** Retained for test compatibility; warmup is now scoped per mounted stage instance. */
export function resetResumeStageWarmupForTest(): void {}

interface RectBox {
  readonly left: number;
  readonly top: number;
  readonly right: number;
  readonly width: number;
  readonly height: number;
}

interface MorphSnapshot {
  readonly stage: RectBox;
  readonly radiusPx: number;
  readonly cover: RectBox | null;
  readonly title: RectBox | null;
  readonly titleFontSize: number;
  readonly meta: RectBox | null;
  readonly cta: RectBox | null;
  readonly toggle: RectBox | null;
}

function readBox(el: Element | null): RectBox | null {
  if (!el || typeof el.getBoundingClientRect !== "function") return null;
  const r = el.getBoundingClientRect();
  if (r.width <= 0 && r.height <= 0) return null;
  return { left: r.left, top: r.top, right: r.right, width: r.width, height: r.height };
}

function readFontSize(el: Element | null): number {
  if (!el || typeof window === "undefined" || typeof window.getComputedStyle !== "function") return 16;
  const parsed = Number.parseFloat(window.getComputedStyle(el).fontSize);
  return Number.isFinite(parsed) && parsed > 0 ? parsed : 16;
}

function captureMorphSnapshot(stage: HTMLElement, isCollapsed: boolean): MorphSnapshot | null {
  const stageBox = readBox(stage);
  if (!stageBox) return null;
  const rawRadius = typeof window !== "undefined" && typeof window.getComputedStyle === "function"
    ? Number.parseFloat(window.getComputedStyle(stage).borderTopLeftRadius)
    : Number.NaN;
  const radiusPx = Number.isFinite(rawRadius) && rawRadius > 0 ? rawRadius : 12;
  const coverEl = stage.querySelector(isCollapsed ? ".shelf-resume-mini-cover" : ".shelf-resume-cover-box");
  const titleEl = stage.querySelector(isCollapsed ? ".shelf-resume-compact-title" : ".shelf-resume-title");
  const metaEl = stage.querySelector(isCollapsed ? ".shelf-resume-compact-meta" : ".shelf-resume-anchor-row");
  const ctaEl = stage.querySelector(isCollapsed ? ".shelf-resume-continue" : ".shelf-btn-resume");
  const toggleEl = stage.querySelector(
    isCollapsed ? ".shelf-resume-pane-compact .shelf-resume-toggle-btn" : ".shelf-resume-pane-full .shelf-resume-toggle-btn",
  );
  return {
    stage: stageBox,
    radiusPx,
    cover: readBox(coverEl),
    title: readBox(titleEl),
    titleFontSize: readFontSize(titleEl),
    meta: readBox(metaEl),
    cta: readBox(ctaEl),
    toggle: readBox(toggleEl),
  };
}

function collectFollowingFlowSiblings(stage: HTMLElement): HTMLElement[] {
  const list: HTMLElement[] = [];
  let cursor = stage.nextElementSibling as HTMLElement | null;
  while (cursor) {
    if (typeof cursor.animate === "function") {
      const pos = typeof window !== "undefined" && typeof window.getComputedStyle === "function"
        ? window.getComputedStyle(cursor).position
        : "static";
      if (pos !== "fixed" && pos !== "absolute") {
        const rect = cursor.getBoundingClientRect();
        if (rect.width > 0 || rect.height > 0) list.push(cursor);
      }
    }
    cursor = cursor.nextElementSibling as HTMLElement | null;
  }
  return list;
}

export interface ShelfResumeStageProps {
  entries: ShelfEntry[];
  provider: ThumbnailProvider;
  busy?: boolean;
  compact?: boolean;
  /** True once the shelf has painted and idle GPU prewarm may run. Defaults to true. */
  warmReady?: boolean;
  /** Shared shelf idle gate so prewarm yields immediately on touch, scroll or modals. */
  idleGate?: InteractionIdleGate;
  onOpen(id: string): void;
}

export const ShelfResumeStage = memo(function ShelfResumeStage({
  entries,
  provider,
  busy,
  compact,
  warmReady = true,
  idleGate,
  onOpen,
}: ShelfResumeStageProps) {
  const { t } = useUiText();
  const readingBooks = useMemo(() => {
    return entries
      .filter((e) => shelfReadingStatus(e) === "reading" && e.lastReadAtMs > 0)
      .sort((a, b) => b.lastReadAtMs - a.lastReadAtMs)
      .slice(0, 10);
  }, [entries]);

  const [selectedId, setSelectedId] = useState<string | null>(null);
  const [moreOpen, setMoreOpen] = useState(false);
  const morePresence = useDropdownPresence(moreOpen);
  const moreDropdownRef = useRef<HTMLDivElement>(null);
  const morePopoverRef = useRef<HTMLDivElement>(null);

  useDropdownMorph(morePopoverRef, {
    open: morePresence.present,
    closing: morePresence.closing,
    openUp: false,
  });

  useDismissLayer(moreOpen, () => setMoreOpen(false));

  useEffect(() => {
    if (!moreOpen) return;
    const onDown = (e: PointerEvent) => {
      if (!moreDropdownRef.current?.contains(e.target as Node)) {
        setMoreOpen(false);
      }
    };
    window.addEventListener("pointerdown", onDown);
    return () => {
      window.removeEventListener("pointerdown", onDown);
    };
  }, [moreOpen]);

  const [collapsed, setCollapsed] = useState(() => {
    try {
      const stored = localStorage.getItem("epub_shelf_resume_collapsed");
      if (stored !== null) {
        return stored === "true";
      }
      return !!compact;
    } catch {
      return !!compact;
    }
  });

  const stageRef = useRef<HTMLDivElement>(null);
  const backdropRef = useRef<HTMLDivElement>(null);
  const capMidRef = useRef<HTMLSpanElement>(null);
  const capBotRef = useRef<HTMLSpanElement>(null);
  const morphSnapshotRef = useRef<MorphSnapshot | null>(null);
  const morphGenRef = useRef(0);
  const runningAnimsRef = useRef<Animation[]>([]);
  const restoreStylesRef = useRef<Array<() => void>>([]);
  const cancelWarmupRef = useRef<() => void>(() => {});
  const warmedKeyRef = useRef<string | null>(null);

  const clearActiveMorph = useCallback(() => {
    for (const anim of runningAnimsRef.current) {
      try { anim.cancel(); } catch { /* noop */ }
    }
    runningAnimsRef.current = [];
    for (const restore of restoreStylesRef.current) {
      try { restore(); } catch { /* noop */ }
    }
    restoreStylesRef.current = [];
    const stage = stageRef.current;
    if (stage) delete stage.dataset.morphing;
    const backdrop = backdropRef.current;
    if (backdrop) backdrop.style.removeProperty("--resume-cap-r");
    const capMid = capMidRef.current;
    if (capMid) capMid.style.removeProperty("height");
  }, []);

  const toggleCollapse = useCallback(() => {
    cancelWarmupRef.current();
    setMoreOpen(false);
    setCollapsed((prev) => {
      const stage = stageRef.current;
      if (stage) {
        morphSnapshotRef.current = captureMorphSnapshot(stage, prev);
      }
      const next = !prev;
      try {
        localStorage.setItem("epub_shelf_resume_collapsed", String(next));
      } catch { /* noop */ }
      return next;
    });
  }, []);

  // 120Hz 纯合成器共享元素形变：零逐帧 height 回流，同步驱动卡片剪裁、底边线、
  // 封面缩放位移、书名等比位移、进度条、按钮展收、箭头旋转及下方全部书架兄弟节点。
  useLayoutEffect(() => {
    const stage = stageRef.current;
    const snap = morphSnapshotRef.current;
    morphSnapshotRef.current = null;
    clearActiveMorph();
    if (!stage || !snap || uiMotionReduced() || typeof stage.animate !== "function") return;

    const toStage = readBox(stage);
    if (!toStage) return;
    const dy = snap.stage.height - toStage.height;
    const deltaH = Math.abs(dy);
    if (deltaH < 1) return;

    const gen = ++morphGenRef.current;
    const expanding = !collapsed;
    const anims: Animation[] = [];
    const restores: Array<() => void> = [];
    const timing: KeyframeAnimationOptions = {
      duration: RESUME_MORPH_DURATION_MS,
      easing: RESUME_MORPH_EASING,
    };

    const pushAnim = (el: HTMLElement | SVGElement | null, frames: Keyframe[], opts: KeyframeAnimationOptions = timing) => {
      if (!el || typeof el.animate !== "function") return;
      anims.push(el.animate(frames, opts));
    };

    const setTempOrigin = (el: HTMLElement, origin: string) => {
      const prev = el.style.transformOrigin;
      el.style.transformOrigin = origin;
      restores.push(() => {
        if (prev) el.style.transformOrigin = prev;
        else el.style.removeProperty("transform-origin");
      });
    };

    stage.dataset.morphing = expanding ? "expanding" : "collapsing";
    const backdrop = backdropRef.current;
    const capMid = capMidRef.current;
    const capBot = capBotRef.current;

    // 1) 三段式纯 GPU 背景壳形变（固定圆角顶帽 + 等宽 scaleY 中段 + 平移圆角底帽）：
    //    全程 0 clip-path、0 圆角/边框畸变，任意进度 p 下中段底缘与底帽顶缘严丝合缝。
    const capR = Math.max(4, Math.min(20, snap.radiusPx, Math.floor(Math.min(snap.stage.height, toStage.height) / 2) - 2));
    const midFrom = Math.max(2, snap.stage.height - capR * 2);
    const midTo = Math.max(2, toStage.height - capR * 2);
    if (backdrop) {
      backdrop.style.setProperty("--resume-cap-r", `${capR}px`);
    }
    if (capMid) {
      capMid.style.height = `${midTo.toFixed(2)}px`;
      pushAnim(capMid, [
        { transform: `scaleY(${(midFrom / midTo).toFixed(5)})` },
        { transform: "scaleY(1)" },
      ]);
    }
    if (capBot) {
      pushAnim(capBot, [
        { transform: `translate3d(0, ${dy.toFixed(2)}px, 0)` },
        { transform: "translate3d(0, 0, 0)" },
      ]);
    }

    // 2) 下方全部同级流节点（筛选轨、书架网格）同相位整体平移，与底帽间距恒定
    for (const sibling of collectFollowingFlowSiblings(stage)) {
      pushAnim(sibling, [
        { transform: `translate3d(0, ${dy.toFixed(2)}px, 0)` },
        { transform: "translate3d(0, 0, 0)" },
      ]);
    }

    // 3) 共享封面：位移 + 缩放形变
    const toCoverEl = stage.querySelector<HTMLElement>(expanding ? ".shelf-resume-cover-box" : ".shelf-resume-mini-cover");
    const toCover = readBox(toCoverEl);
    if (toCoverEl && snap.cover && toCover && toCover.width > 0 && toCover.height > 0) {
      const cdx = snap.cover.left - toCover.left;
      const cdy = snap.cover.top - toCover.top;
      const sx = Math.max(0.4, Math.min(2.5, snap.cover.width / toCover.width));
      const sy = Math.max(0.4, Math.min(2.5, snap.cover.height / toCover.height));
      setTempOrigin(toCoverEl, "top left");
      pushAnim(toCoverEl, [
        { transform: `translate3d(${cdx.toFixed(2)}px, ${cdy.toFixed(2)}px, 0) scale(${sx.toFixed(4)}, ${sy.toFixed(4)})` },
        { transform: "translate3d(0, 0, 0) scale(1, 1)" },
      ]);
    }

    // 4) 共享书名：平滑位移 + 按真实字号等比缩放（绝不做非等比拉伸压扁字形）
    const toTitleEl = stage.querySelector<HTMLElement>(expanding ? ".shelf-resume-title" : ".shelf-resume-compact-title");
    const toTitle = readBox(toTitleEl);
    if (toTitleEl && snap.title && toTitle) {
      const tdx = snap.title.left - toTitle.left;
      const tdy = snap.title.top - toTitle.top;
      const toFontSize = readFontSize(toTitleEl);
      const scale = Math.max(0.84, Math.min(1.18, snap.titleFontSize / toFontSize));
      setTempOrigin(toTitleEl, "top left");
      pushAnim(toTitleEl, [
        { opacity: 0.72, transform: `translate3d(${tdx.toFixed(2)}px, ${tdy.toFixed(2)}px, 0) scale(${scale.toFixed(4)})` },
        { opacity: 1, transform: "translate3d(0, 0, 0) scale(1)" },
      ]);
    }

    // 5) 共享章节进度行：平滑位移过渡
    const toMetaEl = stage.querySelector<HTMLElement>(expanding ? ".shelf-resume-anchor-row" : ".shelf-resume-compact-meta");
    const toMeta = readBox(toMetaEl);
    if (toMetaEl && snap.meta && toMeta) {
      const mdx = snap.meta.left - toMeta.left;
      const mdy = snap.meta.top - toMeta.top;
      pushAnim(toMetaEl, [
        { opacity: 0.72, transform: `translate3d(${mdx.toFixed(2)}px, ${mdy.toFixed(2)}px, 0)` },
        { opacity: 1, transform: "translate3d(0, 0, 0)" },
      ]);
    }

    // 6) 共享主操作按钮：纯 GPU 右缘对齐滑入 + 轻微等比缩放，规避 Android WebView clip-path 白块缺陷
    const toCtaEl = stage.querySelector<HTMLElement>(expanding ? ".shelf-btn-resume" : ".shelf-resume-continue");
    const toCta = readBox(toCtaEl);
    if (toCtaEl && snap.cta && toCta) {
      const bdx = snap.cta.right - toCta.right;
      const bdy = snap.cta.top - toCta.top;
      setTempOrigin(toCtaEl, "right center");
      if (expanding && toCta.width > snap.cta.width + 20) {
        pushAnim(toCtaEl, [
          { opacity: 0.72, transform: `translate3d(${bdx.toFixed(2)}px, ${bdy.toFixed(2)}px, 0) scale(0.9)` },
          { opacity: 1, transform: "translate3d(0, 0, 0) scale(1)" },
        ]);
      } else {
        pushAnim(toCtaEl, [
          { transform: `translate3d(${bdx.toFixed(2)}px, ${bdy.toFixed(2)}px, 0)` },
          { transform: "translate3d(0, 0, 0)" },
        ]);
      }
    }

    // 7) 折叠/展开箭头按钮位移 + 图标 180° 顺滑旋转
    const toToggleEl = stage.querySelector<HTMLElement>(
      expanding ? ".shelf-resume-pane-full .shelf-resume-toggle-btn" : ".shelf-resume-pane-compact .shelf-resume-toggle-btn",
    );
    const toToggle = readBox(toToggleEl);
    if (toToggleEl && snap.toggle && toToggle) {
      const gdx = snap.toggle.left - toToggle.left;
      const gdy = snap.toggle.top - toToggle.top;
      if (Math.hypot(gdx, gdy) >= 0.5) {
        pushAnim(toToggleEl, [
          { transform: `translate3d(${gdx.toFixed(2)}px, ${gdy.toFixed(2)}px, 0)` },
          { transform: "translate3d(0, 0, 0)" },
        ]);
      }
      const icon = toToggleEl.querySelector<SVGElement>("svg");
      if (icon) {
        pushAnim(icon, [
          { transform: `rotate(${expanding ? -180 : 180}deg)` },
          { transform: "rotate(0deg)" },
        ]);
      }
    }

    // 8) 展开态独有辅助信息（正在阅读标签、作者、更多在读、最近在读卡槽）柔和错峰显现 / 淡出
    const detailSelectors = [
      ".shelf-resume-meta-row",
      ".shelf-resume-author",
      ".shelf-more-reading-dropdown",
      ".shelf-resume-recent-rail",
    ].join(", ");
    const details = stage.querySelectorAll<HTMLElement>(detailSelectors);
    if (expanding) {
      for (let i = 0; i < details.length; i++) {
        pushAnim(
          details[i],
          [
            { opacity: 0, transform: "translate3d(0, -6px, 0)" },
            { opacity: 1, transform: "translate3d(0, 0, 0)" },
          ],
          {
            duration: RESUME_DETAIL_ENTER_MS,
            delay: RESUME_DETAIL_ENTER_DELAY_MS,
            easing: RESUME_MORPH_EASING,
            fill: "backwards",
          },
        );
      }
    } else {
      for (let i = 0; i < details.length; i++) {
        pushAnim(
          details[i],
          [
            { opacity: 1, transform: "translate3d(0, 0, 0)" },
            { opacity: 0, transform: "translate3d(0, -6px, 0)" },
          ],
          {
            duration: RESUME_DETAIL_EXIT_MS,
            easing: "ease-out",
            fill: "forwards",
          },
        );
      }
      const compactRecent = stage.querySelector<HTMLElement>(".shelf-resume-recent-strip");
      if (compactRecent) {
        pushAnim(
          compactRecent,
          [
            { opacity: 0, transform: "translate3d(0, 4px, 0)" },
            { opacity: 1, transform: "translate3d(0, 0, 0)" },
          ],
          {
            duration: RESUME_DETAIL_ENTER_MS,
            delay: RESUME_DETAIL_ENTER_DELAY_MS,
            easing: RESUME_MORPH_EASING,
            fill: "backwards",
          },
        );
      }
    }

    // 让同一批 useLayoutEffect 内创建的 WAAPI 轨道自然在合成器首帧就绪时同相位起步，
    // 不手动回填可能滞后 30–50ms 的空闲 VSync `timeline.currentTime`（避免低频唤醒与首次光栅导致首帧瞬移）。

    runningAnimsRef.current = anims;
    restoreStylesRef.current = restores;

    void Promise.all(
      anims.map((anim) => (anim.finished ? anim.finished.catch(() => {}) : Promise.resolve())),
    ).then(() => {
      if (morphGenRef.current !== gen) return;
      clearActiveMorph();
    });
  }, [collapsed, clearActiveMorph]);

  useEffect(() => clearActiveMorph, [clearActiveMorph]);

  const activeBook = useMemo(() => {
    if (readingBooks.length === 0) return null;
    if (selectedId) {
      const found = readingBooks.find((b) => b.id === selectedId);
      if (found) return found;
    }
    return readingBooks[0];
  }, [readingBooks, selectedId]);
  const activeKey = activeBook ? activeBook.contentHash ?? activeBook.id : null;
  const linearMask = useMemo(() => readCachedLinearMask(activeKey), [activeKey]);

  // 首帧绘制后即时双向 GPU 管线预热：每次挂载（冷启动与从书本返回书架）都会提前解码双态封面，
  // 并以人眼不可见的 0.001 透明度 / 亚像素形变走通三段背景壳、展开/收起双态全部共享元素
  // 及下方流层的真实合成与着色管线，把 PC WebView2 Dawn/Skia 与移动端首绘尖峰前置消化。
  useEffect(() => {
    if (!warmReady || busy || !activeKey || uiMotionReduced() || warmedKeyRef.current === activeKey) {
      return;
    }
    let disposed = false;
    let rafId = 0;
    let holdTimer = 0;
    let idleTimer = 0;
    let warmAnims: Animation[] = [];

    const clearWarmVisuals = () => {
      if (rafId && typeof window !== "undefined" && typeof window.cancelAnimationFrame === "function") {
        window.cancelAnimationFrame(rafId);
      }
      clearTimeout(holdTimer);
      clearTimeout(idleTimer);
      rafId = 0;
      holdTimer = 0;
      idleTimer = 0;
      for (const anim of warmAnims) {
        try { anim.cancel(); } catch { /* noop */ }
      }
      warmAnims = [];
      const stage = stageRef.current;
      if (stage) delete stage.dataset.warming;
      const backdrop = backdropRef.current;
      if (backdrop && !stage?.dataset.morphing) backdrop.style.removeProperty("--resume-cap-r");
      const capMid = capMidRef.current;
      if (capMid && !stage?.dataset.morphing) capMid.style.removeProperty("height");
    };

    const scheduleFrame = (cb: () => void) => {
      if (typeof window !== "undefined" && typeof window.requestAnimationFrame === "function") {
        rafId = window.requestAnimationFrame(cb);
      } else {
        holdTimer = window.setTimeout(cb, 16);
      }
    };

    cancelWarmupRef.current = () => {
      clearWarmVisuals();
      idleGate?.cancel(RESUME_WARM_TASK_KEY);
    };

    const runWarm = () => {
      if (disposed || warmedKeyRef.current === activeKey) return;
      const stage = stageRef.current;
      if (!stage || stage.dataset.morphing) return;

      // 1) 提前在主线程之外解码全部封面位图，避免首次切换瞬间解码卡顿
      const images = stage.querySelectorAll<HTMLImageElement>("img");
      for (let i = 0; i < images.length; i++) {
        const img = images[i];
        if (typeof img.decode === "function") {
          void img.decode().catch(() => {});
        }
      }

      // 2) 以人眼不可见的 0.001 透明度刷出隐藏态与真实高度的三段背景壳
      const stageBox = readBox(stage);
      const rawRadius = typeof window !== "undefined" && typeof window.getComputedStyle === "function"
        ? Number.parseFloat(window.getComputedStyle(stage).borderTopLeftRadius)
        : Number.NaN;
      const radiusPx = Number.isFinite(rawRadius) && rawRadius > 0 ? rawRadius : 12;
      const stageH = stageBox && stageBox.height > 8 ? stageBox.height : 80;
      const capR = Math.max(4, Math.min(20, radiusPx, Math.floor(stageH / 2) - 2));
      const midH = Math.max(2, stageH - capR * 2);
      const backdrop = backdropRef.current;
      const capMid = capMidRef.current;
      const capBot = capBotRef.current;
      if (backdrop) backdrop.style.setProperty("--resume-cap-r", `${capR}px`);
      if (capMid) capMid.style.height = `${midH.toFixed(2)}px`;
      stage.dataset.warming = "true";

      const pushWarm = (el: HTMLElement | SVGElement | null, frames: Keyframe[]) => {
        if (!el || typeof el.animate !== "function") return;
        warmAnims.push(el.animate(frames, { duration: 16 }));
      };

      // 3) 用肉眼不可察觉的亚像素/0.999 真实 WAAPI 轨道提前编译双方向 Skia/Dawn/Vulkan 管线
      pushWarm(capMid, [{ transform: "scaleY(0.995)" }, { transform: "scaleY(1)" }]);
      pushWarm(capBot, [{ transform: "translate3d(0, 0.5px, 0)" }, { transform: "translate3d(0, 0, 0)" }]);

      const sharedSelector = [
        ".shelf-resume-cover-box",
        ".shelf-resume-mini-cover",
        ".shelf-resume-title",
        ".shelf-resume-compact-title",
        ".shelf-resume-anchor-row",
        ".shelf-resume-compact-meta",
        ".shelf-btn-resume",
        ".shelf-resume-continue",
        ".shelf-resume-toggle-btn",
        ".shelf-resume-meta-row",
        ".shelf-resume-author",
        ".shelf-more-reading-dropdown",
        ".shelf-resume-recent-strip",
        ".shelf-resume-recent-rail",
      ].join(", ");
      const sharedNodes = stage.querySelectorAll<HTMLElement>(sharedSelector);
      for (let i = 0; i < sharedNodes.length; i++) {
        pushWarm(sharedNodes[i], [
          { opacity: 0.999, transform: "translate3d(0, 0, 0) scale(0.999)" },
          { opacity: 1, transform: "translate3d(0, 0, 0) scale(1)" },
        ]);
      }
      const toggleIcons = stage.querySelectorAll<SVGElement>(".shelf-resume-toggle-btn svg");
      for (let i = 0; i < toggleIcons.length; i++) {
        pushWarm(toggleIcons[i], [{ transform: "rotate(0.1deg)" }, { transform: "rotate(0deg)" }]);
      }

      // 4) 轻触紧邻可见下方流兄弟（导航栏与书架网格），确保其 GPU 瓦片提前光栅就绪
      const siblings = collectFollowingFlowSiblings(stage).slice(0, 2);
      for (const sibling of siblings) {
        pushWarm(sibling, [{ transform: "translate3d(0, 0, 0)" }, { transform: "translate3d(0, 0, 0)" }]);
      }

      scheduleFrame(() => {
        if (disposed) return;
        scheduleFrame(() => {
          if (disposed) return;
          holdTimer = window.setTimeout(() => {
            holdTimer = 0;
            if (disposed) return;
            warmedKeyRef.current = activeKey;
            clearWarmVisuals();
          }, RESUME_WARM_HOLD_MS);
        });
      });
    };

    let unsubscribeYield = () => {};
    if (idleGate) {
      unsubscribeYield = idleGate.subscribeYield(() => {
        if (disposed || warmedKeyRef.current === activeKey) return;
        clearWarmVisuals();
        idleGate.scheduleWhenIdle(RESUME_WARM_TASK_KEY, runWarm, {
          delayMs: RESUME_WARM_IDLE_DELAY_MS,
          busyRetryMs: 80,
        });
      });
      idleGate.scheduleWhenIdle(RESUME_WARM_TASK_KEY, runWarm, {
        delayMs: RESUME_WARM_IDLE_DELAY_MS,
        busyRetryMs: 80,
      });
    } else {
      idleTimer = window.setTimeout(runWarm, RESUME_WARM_IDLE_DELAY_MS);
    }

    return () => {
      disposed = true;
      unsubscribeYield();
      clearWarmVisuals();
      idleGate?.cancel(RESUME_WARM_TASK_KEY);
      cancelWarmupRef.current = () => {};
    };
  }, [warmReady, idleGate, activeKey, busy]);

  useEffect(() => {
    if (!activeBook) return;
    const onKeyDown = (e: KeyboardEvent) => {
      if (isComposingKey(e) || hasDismissOverlay()) return;
      const target = e.target as HTMLElement | null;
      const tag = target?.tagName?.toLowerCase();
      if (tag === "input" || tag === "textarea" || tag === "select" || target?.isContentEditable) {
        return;
      }
      if ((e.key === "Enter" || e.key === " ") && !e.ctrlKey && !e.metaKey && !e.altKey && !e.shiftKey) {
        if (!target || target === document.body || target.classList.contains("shelf-view")) {
          e.preventDefault();
          onOpen(activeBook.id);
        }
      }
    };
    window.addEventListener("keydown", onKeyDown);
    return () => window.removeEventListener("keydown", onKeyDown);
  }, [activeBook, onOpen]);

  const otherReadingBooks = useMemo(() => {
    if (!activeBook) return [];
    return readingBooks.filter((b) => b.id !== activeBook.id);
  }, [readingBooks, activeBook]);

  if (!activeBook) return null;

  const barScale = isShelfProgressPending(activeBook)
    ? 0
    : Math.max(0.02, Math.min(1, (activeBook.progressPct ?? 0) / 100));
  const spineIndex = activeBook.spineIndex ?? 0;
  const chapterNumber = (linearMask ? linearChapterNumber(linearMask, spineIndex) : null) ?? spineIndex + 1;
  const placeName = readShelfPlaceLabel(activeKey, spineIndex);
  const chapterLabel = placeName
    ? t("shelf.resume.place", { chapter: placeName, progress: shelfProgressLabel(activeBook) })
    : t("shelf.resume.chapter", { n: chapterNumber, progress: shelfProgressLabel(activeBook) });

  const wideLayoutClass = !compact
    ? (otherReadingBooks.length > 0 ? " is-wide-multi" : " is-single-book")
    : "";

  const moreReadingDropdown = readingBooks.length > 1 ? (
    <div className="shelf-more-reading-dropdown" ref={moreDropdownRef}>
      <button
        className="shelf-more-reading-btn"
        type="button"
        tabIndex={collapsed ? -1 : 0}
        onClick={() => setMoreOpen(!moreOpen)}
        aria-expanded={moreOpen}
        title={t("shelf.resume.more.tip")}
      >
        <span>{t("shelf.resume.more", { count: readingBooks.length })}</span>
        <ChevronDownIcon />
      </button>
      {morePresence.present && (
        <div
          ref={morePopoverRef}
          className={`shelf-more-reading-popover ui-dropdown-surface${morePresence.closing ? " is-closing" : ""}`}
        >
          <DropdownBackdrop />
          <div className="ui-dropdown-content">
            {readingBooks.map((b) => (
              <div
                key={b.id}
                className={`shelf-more-reading-item${b.id === activeBook.id ? " active" : ""}`}
                onClick={() => {
                  setSelectedId(b.id);
                  setMoreOpen(false);
                }}
              >
                <div style={{ flex: 1, minWidth: 0 }}>
                  <div className="shelf-more-reading-item-title">{b.title}</div>
                  <div className="shelf-more-reading-item-meta">
                    {shelfProgressLabel(b)} · {formatRelativeTime(b.lastReadAtMs)}
                  </div>
                </div>
                <button
                  className="shelf-more-reading-open"
                  type="button"
                  onClick={(e) => {
                    e.stopPropagation();
                    onOpen(b.id);
                    setMoreOpen(false);
                  }}
                >
                  {t("shelf.resume.openBook")}
                </button>
              </div>
            ))}
          </div>
        </div>
      )}
    </div>
  ) : null;

  const continueBtn = (
    <button
      className="shelf-resume-continue"
      type="button"
      tabIndex={collapsed ? 0 : -1}
      onClick={() => onOpen(activeBook.id)}
      disabled={busy}
    >
      <span>{t("shelf.resume.continue")}</span>
      <ArrowRightIcon />
    </button>
  );

  const expandBtn = (
    <button
      className="shelf-resume-toggle-btn"
      type="button"
      tabIndex={collapsed ? 0 : -1}
      onClick={toggleCollapse}
      title={t("shelf.resume.expand.tip")}
      aria-label={t("shelf.resume.expand")}
      aria-expanded={false}
    >
      <ChevronDownIcon />
    </button>
  );

  const resumeBtn = (
    <button
      className="shelf-btn-resume"
      type="button"
      tabIndex={collapsed ? -1 : 0}
      onClick={() => onOpen(activeBook.id)}
      disabled={busy}
      title={t("shelf.resume.continueReading.tip")}
    >
      <span>{t("shelf.resume.continueReading")}</span>
      <ArrowRightIcon />
      {!compact && <span className="shelf-resume-key-hint">Enter</span>}
    </button>
  );

  const collapseBtn = (
    <button
      className="shelf-resume-toggle-btn"
      type="button"
      tabIndex={collapsed ? -1 : 0}
      onClick={toggleCollapse}
      title={t("shelf.resume.collapse.tip")}
      aria-label={t("shelf.resume.collapse")}
      aria-expanded={true}
    >
      <ChevronUpIcon />
    </button>
  );

  const compactOpenBtn = (
    <button
      className="shelf-resume-compact-open"
      type="button"
      tabIndex={collapsed ? 0 : -1}
      onClick={() => onOpen(activeBook.id)}
      title={t("shelf.resume.open", { title: activeBook.title })}
    >
      <span className="shelf-resume-mini-cover" aria-hidden="true">
        <Cover entry={activeBook} provider={provider} />
      </span>
      <span className="shelf-resume-compact-text">
        <span className="shelf-resume-compact-title">{activeBook.title}</span>
        <span className="shelf-resume-compact-meta">
          <span>{chapterLabel}</span>
          <span className="shelf-resume-mini-track" aria-hidden="true">
            <span style={{ transform: `scaleX(${barScale})` }} />
          </span>
        </span>
      </span>
    </button>
  );

  const expandedMain = (
    <div className="shelf-resume-main">
      <button
        className="shelf-resume-cover-box"
        type="button"
        tabIndex={collapsed ? -1 : 0}
        onClick={() => onOpen(activeBook.id)}
        title={t("shelf.resume.open", { title: activeBook.title })}
      >
        <Cover entry={activeBook} provider={provider} />
      </button>
      <div className="shelf-resume-info">
        <div className="shelf-resume-meta-row">
          <span className="shelf-resume-tag">
            <BookOpenIcon />
            <span>{t("shelf.resume.reading")}</span>
          </span>
          <span className="shelf-resume-time">
            {formatRelativeTime(activeBook.lastReadAtMs)}
          </span>
        </div>
        <button
          className="shelf-resume-title"
          type="button"
          tabIndex={collapsed ? -1 : 0}
          onClick={() => onOpen(activeBook.id)}
          title={activeBook.title}
        >
          {activeBook.title}
        </button>
        <div className="shelf-resume-author">{activeBook.creator || t("shelf.unknownAuthor")}</div>
        <div className="shelf-resume-anchor-row">
          <div className="shelf-resume-anchor-text">{t("shelf.resume.lastAt", { place: chapterLabel })}</div>
          <div className="shelf-resume-progress-track">
            <div className="shelf-resume-progress-bar" style={{ transform: `scaleX(${barScale})` }} />
          </div>
        </div>
      </div>
    </div>
  );

  return (
    <div ref={stageRef} className={`shelf-resume-stage${collapsed ? " is-collapsed" : " is-expanded"}${wideLayoutClass}`}>
      <div ref={backdropRef} className="shelf-resume-backdrop" aria-hidden="true">
        <span className="shelf-resume-cap shelf-resume-cap-top" />
        <span ref={capMidRef} className="shelf-resume-cap shelf-resume-cap-mid" />
        <span ref={capBotRef} className="shelf-resume-cap shelf-resume-cap-bot" />
      </div>
      <div className="shelf-resume-pane shelf-resume-pane-compact" aria-hidden={!collapsed}>
        <div className="shelf-resume-collapsed">
          {compact ? (
            <>
              {compactOpenBtn}
              <div className="shelf-resume-collapsed-right">
                {continueBtn}
                {expandBtn}
              </div>
            </>
          ) : (
            <>
              {compactOpenBtn}
              {otherReadingBooks.length > 0 && (
                <div className="shelf-resume-recent-strip" aria-label={t("shelf.resume.recent")}>
                  <span className="shelf-resume-recent-label">{t("shelf.resume.recent")}</span>
                  <div className="shelf-resume-recent-covers">
                    {otherReadingBooks.slice(0, 5).map((b) => (
                      <button
                        key={b.id}
                        className="shelf-resume-recent-thumb"
                        type="button"
                        tabIndex={collapsed ? 0 : -1}
                        disabled={busy}
                        onClick={() => setSelectedId(b.id)}
                        title={`${t("shelf.resume.switchTo", { title: b.title })} · ${shelfProgressLabel(b)}`}
                        aria-label={t("shelf.resume.switchTo", { title: b.title })}
                      >
                        <Cover entry={b} provider={provider} />
                      </button>
                    ))}
                    {otherReadingBooks.length > 5 && (
                      <button
                        className="shelf-resume-recent-overflow"
                        type="button"
                        tabIndex={collapsed ? 0 : -1}
                        disabled={busy}
                        onClick={toggleCollapse}
                        title={t("shelf.resume.expand.tip")}
                        aria-label={t("shelf.resume.more", { count: readingBooks.length })}
                      >
                        +{otherReadingBooks.length - 5}
                      </button>
                    )}
                  </div>
                </div>
              )}
              <div className="shelf-resume-collapsed-right">
                {continueBtn}
                {expandBtn}
              </div>
            </>
          )}
        </div>
      </div>

      <div className="shelf-resume-pane shelf-resume-pane-full" aria-hidden={collapsed}>
        <div className="shelf-resume-expanded">
          {compact ? (
            <>
              {expandedMain}
              <div className="shelf-resume-actions">
                {moreReadingDropdown}
                {resumeBtn}
                {collapseBtn}
              </div>
            </>
          ) : (
            <>
              {expandedMain}
              {otherReadingBooks.length > 0 && (
                <div className="shelf-resume-recent-rail" aria-label={t("shelf.resume.recent")}>
                  <span className="shelf-resume-recent-label">{t("shelf.resume.recent")}</span>
                  <div className="shelf-resume-recent-cards">
                    {otherReadingBooks.slice(0, 3).map((b) => {
                      const recentScale = isShelfProgressPending(b)
                        ? 0
                        : Math.max(0.02, Math.min(1, (b.progressPct ?? 0) / 100));
                      return (
                        <button
                          key={b.id}
                          className="shelf-resume-recent-card"
                          type="button"
                          tabIndex={collapsed ? -1 : 0}
                          disabled={busy}
                          onClick={() => onOpen(b.id)}
                          title={t("shelf.resume.open", { title: b.title })}
                        >
                          <span className="shelf-resume-recent-card-cover" aria-hidden="true">
                            <Cover entry={b} provider={provider} />
                          </span>
                          <span className="shelf-resume-recent-card-copy">
                            <span className="shelf-resume-recent-card-title">{b.title}</span>
                            <span className="shelf-resume-recent-card-meta">
                              {shelfProgressLabel(b)} · {formatRelativeTime(b.lastReadAtMs)}
                            </span>
                            <span className="shelf-resume-recent-card-track" aria-hidden="true">
                              <span style={{ transform: `scaleX(${recentScale})` }} />
                            </span>
                          </span>
                        </button>
                      );
                    })}
                  </div>
                </div>
              )}
              <div className="shelf-resume-actions shelf-resume-actions-wide">
                <div className="shelf-resume-actions-stack">
                  {resumeBtn}
                  {moreReadingDropdown}
                </div>
                {collapseBtn}
              </div>
            </>
          )}
        </div>
      </div>
    </div>
  );
});
