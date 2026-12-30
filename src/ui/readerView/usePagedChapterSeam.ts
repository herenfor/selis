import type { MutableRefObject } from "react";
import type { ChapterPaginator, ChapterState } from "../../render/paginator";
import { createChapterSeamFullBleedFlip, type ChapterSeamFlipSurface } from "../../render/bookFlipFullBleed";
import { createChapterSeamFullBleedCover, type ChapterSeamCoverSurface } from "../../render/coverFullBleed";
import type { ChapterSeamCurlSheet } from "../../render/curlPageMotion";
import { isOverlayMotion, type ReaderSettings, type TurnAnimation } from "../../render/settings";
import type { SpreadLeafSlot } from "../../render/pagedSpread";
import type { InteractionIdleGate } from "../../features/reader-runtime/interactionIdleGate";
import { ChapterSeam, type ExternalSeam, type SeamMotion } from "../chapterSeam";
import type { PaginatorSlot } from "../chapterFillCoordinator";
import type { ChapterTrack } from "../chapterTrack";
import type { JoinedSpreads } from "../joinedSpreads";
import { NEAR_EDGE_IDLE_DELAY_MS, type ChapterPreloadSchedule } from "../chapterPreloadSchedule";
import { traceHandoff } from "../handoffTrace";
import {
  LIVE_READER_FRAMES,
  prefersCoarsePointer,
  type ActivePaginatorChecker,
  type SeamSessionEntry,
} from "./types";

export interface PagedChapterSeamContext {
  readonly idleGate: InteractionIdleGate;
  readonly prewarmTaskKey: string;
  readonly seamHoldKey: string;
  readonly preloadSchedule: ChapterPreloadSchedule;
  readonly chapterTrack: ChapterTrack;
  readonly joinsRef: MutableRefObject<JoinedSpreads | null>;
  readonly seamRef: MutableRefObject<SeamSessionEntry | null>;
  readonly trackRevealRef: MutableRefObject<PaginatorSlot[]>;
  readonly seamReplayRef: MutableRefObject<{
    timer: ReturnType<typeof setTimeout>;
    slot: PaginatorSlot;
    navigation: number;
  } | null>;
  readonly activeSlotRef: MutableRefObject<PaginatorSlot | null>;
  readonly spareSlotsRef: MutableRefObject<PaginatorSlot[]>;
  readonly paginatorRef: MutableRefObject<ChapterPaginator | null>;
  readonly spineIndexRef: MutableRefObject<number>;
  readonly inputPausedRef: MutableRefObject<boolean>;
  readonly preloadAllowedRef: MutableRefObject<boolean>;
  readonly presentationStandbyRef: MutableRefObject<boolean>;
  readonly latestRenderSettingsRef: MutableRefObject<ReaderSettings>;
  readonly hasPhotoBackgroundRef?: MutableRefObject<boolean>;
  readonly cachedSurfaceBgRef: MutableRefObject<string | null>;
  readonly motionInputIdRef: MutableRefObject<number>;
  readonly onPageStateRef: MutableRefObject<(s: ChapterState) => void>;
  readonly onRequestChapterRef: MutableRefObject<(index: number, opts?: { atEnd?: boolean }) => void>;
  readonly refreshRibbonsRef: MutableRefObject<() => void>;
  readonly markRibbonMotion: (settleMs?: number) => void;
  readonly syncVisualPaintDegraded: (busy?: boolean) => void;
  readonly syncSnapshotBlocked?: () => void;
  readonly isActiveSlot: ActivePaginatorChecker;
  readonly resolvedTurnAnimation: () => TurnAnimation;
  readonly backgroundHeld: () => boolean;
  readonly approachingChapterEdge: () => boolean;
  readonly getLeafSlot: () => SpreadLeafSlot | undefined;
  readonly getExternalSeam: () =>
    ((direction: 1 | -1, options?: { readonly deferIfPreparing?: boolean }) => ExternalSeam | "deferred" | null) | undefined;
}

const externalSeamCleanupListeners = new WeakMap<ChapterSeam, Set<() => void>>();

/** Notify any paged view holding this external seam that the presentation layer cleaned it up. */
export function notifyExternalSeamEnded(seam: ChapterSeam): void {
  const listeners = externalSeamCleanupListeners.get(seam);
  if (!listeners) return;
  externalSeamCleanupListeners.delete(seam);
  for (const listener of listeners) listener();
}

export function createPagedChapterSeamController(ctx: PagedChapterSeamContext) {
  const liveSeam = (): SeamSessionEntry | null => {
    const entry = ctx.seamRef.current;
    if (entry?.seam.done) {
      ctx.seamRef.current = null;
      ctx.idleGate.endHold(ctx.seamHoldKey);
      ctx.syncSnapshotBlocked?.();
    }
    return ctx.seamRef.current;
  };

  /** 当前章静止在 direction 一侧的章边、可以开始联动（来源另行判断）。 */
  const seamEdgeSlot = (direction: 1 | -1): PaginatorSlot | null => {
    const mode = ctx.resolvedTurnAnimation();
    if ((mode !== "slide" && !isOverlayMotion(mode)) || ctx.inputPausedRef.current) return null;
    const current = ctx.activeSlotRef.current;
    const p = current?.paginator;
    if (!current || !p || !ctx.isActiveSlot(current) || current.spineIndex === null || !current.ready ||
      current.state.status !== "ready" || !p.pageMotionIdle) return null;
    if (direction === 1 ? p.currentPage < p.pageCount - 1 : p.currentPage > 0) return null;
    // 覆盖/翻页/卷页与章内共用合成层驱动；驱动不可用时章内已退化为淡入，章边不单独做覆盖。
    if (isOverlayMotion(mode) && !p.pageMotionAvailable) return null;
    return current;
  };

  const seamNeighborSlot = (direction: 1 | -1): PaginatorSlot | null => {
    if (!ctx.preloadAllowedRef.current || ctx.latestRenderSettingsRef.current.seamlessChapterTurn !== true || ctx.getLeafSlot()) {
      return null;
    }
    const current = seamEdgeSlot(direction);
    return current ? ctx.chapterTrack.beside(current, direction) : null;
  };

  /** 收回临边预热槽的视口外合成层；交给 startSeam 或升格接管时保留可见，避免 GPU 纹理反复销毁重建。 */
  const clearSeamPrewarm = (opts?: { keepSlotVisible?: PaginatorSlot | null }): void => {
    ctx.idleGate.cancel(ctx.prewarmTaskKey);
    ctx.chapterTrack.unpark(opts?.keepSlotVisible);
  };

  /**
   * 临边空闲时提前把阅读方向的 1 个已就绪紧邻章停在视口外 1 屏并保持 GPU 栅格化，
   * 彻底消除跨章首帧 `visibility: hidden -> visible` 的 40–150ms 首次绘制与上传卡顿。
   */
  const applySeamPrewarmNow = (): void => {
    const mode = ctx.resolvedTurnAnimation();
    if (
      !ctx.preloadAllowedRef.current ||
      ctx.latestRenderSettingsRef.current.seamlessChapterTurn !== true ||
      ctx.getLeafSlot() ||
      ctx.backgroundHeld() ||
      ctx.presentationStandbyRef.current ||
      (mode !== "slide" && !isOverlayMotion(mode)) ||
      liveSeam() ||
      ctx.joinsRef.current?.moving ||
      ctx.idleGate.isBusy() ||
      !ctx.approachingChapterEdge()
    ) {
      clearSeamPrewarm();
      return;
    }
    const current = ctx.activeSlotRef.current;
    const p = current?.paginator;
    if (!current || !p || !ctx.isActiveSlot(current) || !current.ready || current.state.status !== "ready" ||
      !p.pageMotionIdle) {
      clearSeamPrewarm();
      return;
    }
    ctx.chapterTrack.park(current, ctx.preloadSchedule.direction);
  };

  const scheduleSeamPrewarm = (): void => {
    ctx.idleGate.cancel(ctx.prewarmTaskKey);
    const mode = ctx.resolvedTurnAnimation();
    if (
      !ctx.preloadAllowedRef.current ||
      ctx.latestRenderSettingsRef.current.seamlessChapterTurn !== true ||
      ctx.getLeafSlot() ||
      ctx.backgroundHeld() ||
      ctx.presentationStandbyRef.current ||
      (mode !== "slide" && !isOverlayMotion(mode)) ||
      !ctx.approachingChapterEdge()
    ) {
      clearSeamPrewarm();
      return;
    }
    ctx.idleGate.scheduleWhenIdle(ctx.prewarmTaskKey, applySeamPrewarmNow, { delayMs: NEAR_EDGE_IDLE_DELAY_MS });
  };

  /** 撤掉两侧平移与联动标记；借用的槽若没有升格，退回隐藏。迟到的落定回调随会话一起作废。 */
  const abortSeam = (): void => {
    const entry = ctx.seamRef.current;
    if (!entry) return;
    ctx.seamRef.current = null;
    if (entry.landedWatchdog) clearTimeout(entry.landedWatchdog);
    if (entry.external || !entry.slot) {
      entry.external?.cancel();
      ctx.idleGate.endHold(ctx.seamHoldKey);
      ctx.syncVisualPaintDegraded();
      ctx.syncSnapshotBlocked?.();
      return;
    }
    entry.seam.dispose();
    ctx.chapterTrack.release(entry.track, ctx.activeSlotRef.current);
    ctx.idleGate.endHold(ctx.seamHoldKey);
    ctx.syncVisualPaintDegraded();
    ctx.syncSnapshotBlocked?.();
  };

  /** 外部意图（显式定位、暂停输入、退出）取消联动与待补的那一次翻页。 */
  const cancelSeam = (): void => {
    const replay = ctx.seamReplayRef.current;
    ctx.seamReplayRef.current = null;
    if (replay) clearTimeout(replay.timer);
    clearSeamPrewarm();
    abortSeam();
    ctx.joinsRef.current?.cancelWait();
    ctx.joinsRef.current?.end();
  };

  /**
   * 联动落定。回到当前章：撤掉即可，什么都不提交。停在相邻章：与普通跨章同样的
   * 记账与提交，但没有滑出/滑入（相邻章已在屏上）；spineIndex effect 升格接管。
   */
  const settleSeam = (seam: ChapterSeam, landed: boolean): void => {
    const entry = ctx.seamRef.current;
    if (!entry || entry.seam !== seam) return;
    const joins = ctx.joinsRef.current;
    if (!landed) {
      abortSeam();
      joins?.sync();
      const state = ctx.paginatorRef.current?.getStateSnapshot();
      if (state?.status === "ready") ctx.onPageStateRef.current(state);
      ctx.refreshRibbonsRef.current();
      scheduleSeamPrewarm();
      return;
    }
    const landedAt = seam.settledScreen;
    const landedSlot = entry.track.length && landedAt !== null ? entry.track[landedAt] : entry.slot;
    const forward = entry.track.length && landedAt !== null ? landedAt > entry.origin : seam.direction === 1;
    if (landedSlot) {
      entry.slot = landedSlot;
      if (landedSlot.spineIndex !== null) entry.targetIndex = landedSlot.spineIndex;
    }
    // 目标与当前章一致时不会触发 spineIndex 切换：立刻恢复，杜绝 landed=true 永久死锁。
    if (entry.targetIndex === ctx.spineIndexRef.current) {
      abortSeam();
      joins?.sync();
      const state = ctx.paginatorRef.current?.getStateSnapshot();
      if (state?.status === "ready") ctx.onPageStateRef.current(state);
      ctx.refreshRibbonsRef.current();
      return;
    }
    entry.landed = true;
    if (entry.landedWatchdog) clearTimeout(entry.landedWatchdog);
    entry.landedWatchdog = setTimeout(() => {
      if (ctx.seamRef.current !== entry || !entry.landed) return;
      abortSeam();
      ctx.joinsRef.current?.sync();
      const state = ctx.paginatorRef.current?.getStateSnapshot();
      if (state?.status === "ready") ctx.onPageStateRef.current(state);
      ctx.refreshRibbonsRef.current();
    }, 1200);
    if (forward) ctx.onRequestChapterRef.current(entry.targetIndex);
    else ctx.onRequestChapterRef.current(entry.targetIndex, { atEnd: true });
  };

  /** 在章边开始一次联动：相邻章先摆到旁边一屏，再在同一任务内显示出来。 */
  const acquireSeam = (direction: 1 | -1, deferIfPreparing: boolean): ChapterSeam | "deferred" | null => {
    if (liveSeam()) return null;
    const slot = seamNeighborSlot(direction);
    if (!slot) {
      const externalFactory = ctx.getExternalSeam();
      if (!externalFactory || !seamEdgeSlot(direction)) return null;
      clearSeamPrewarm();
      const external = externalFactory(direction, deferIfPreparing ? { deferIfPreparing: true } : undefined);
      if (external === "deferred") return "deferred";
      if (!external || external.seam.done) return null;
      ctx.seamRef.current = {
        seam: external.seam, slot: null, track: [], origin: 0, external, targetIndex: external.targetIndex,
        landed: false, landedWatchdog: null, drag: null, pending: null,
      };
      let listeners = externalSeamCleanupListeners.get(external.seam);
      if (!listeners) {
        listeners = new Set();
        externalSeamCleanupListeners.set(external.seam, listeners);
      }
      listeners.add(() => {
        if (ctx.seamRef.current?.seam !== external.seam) return;
        ctx.seamRef.current = null;
        ctx.idleGate.endHold(ctx.seamHoldKey);
        ctx.syncVisualPaintDegraded();
        ctx.syncSnapshotBlocked?.();
      });
      ctx.syncSnapshotBlocked?.();
      ctx.markRibbonMotion(1200);
      return external.seam;
    }
    const current = ctx.activeSlotRef.current;
    const p = current?.paginator;
    const neighborPaginator = slot.paginator;
    if (!current || !p || !neighborPaginator || slot.spineIndex === null) return null;
    const mode = ctx.resolvedTurnAnimation();
    const motion: SeamMotion = isOverlayMotion(mode) ? mode : "slide";
    ctx.joinsRef.current?.detach();
    clearSeamPrewarm({ keepSlotVisible: slot });
    const track = ctx.chapterTrack.prepare(current, slot, direction, motion);
    // Begin hold BEFORE creating ChapterSeam so prepareCover() reads the synchronously
    // degraded CSS filter rather than an SVG url("#...") that is about to be emptied.
    ctx.idleGate.beginHold(ctx.seamHoldKey);
    let curlSheet: ChapterSeamCurlSheet | null = null;
    let flipSurface: ChapterSeamFlipSurface | null = null;
    let coverSurface: ChapterSeamCoverSurface | null = null;
    if (motion === "curl") {
      if (direction === 1) {
        curlSheet = p.takeChapterSeamSheet?.() ?? null;
      } else {
        const source = neighborPaginator.getCurlSource?.() ?? null;
        curlSheet = source ? (p.takeChapterSeamSheet?.(source) ?? null) : null;
      }
    } else if (motion === "flip") {
      const earlierSource = (direction === 1 ? p : neighborPaginator).getCurlSource?.() ?? null;
      const laterSource = (direction === 1 ? neighborPaginator : p).getCurlSource?.() ?? null;
      const isSpread =
        (current.state.status === "ready" && current.state.effectiveColumns === 2) ||
        (slot.state.status === "ready" && slot.state.effectiveColumns === 2);
      if (earlierSource && (!isSpread || laterSource)) {
        flipSurface = createChapterSeamFullBleedFlip({
          iframe: current.iframe,
          mountAnchor: current.iframe,
          earlier: earlierSource,
          later: isSpread ? laterSource : undefined,
          progression: p.pageProgression,
          spread: isSpread,
          direction,
          hasPhotoBackground: ctx.hasPhotoBackgroundRef?.current ?? false,
        });
      }
    } else if (motion === "cover") {
      const outgoingSource = p.getCurlSource?.() ?? null;
      if (outgoingSource) {
        coverSurface = createChapterSeamFullBleedCover({
          iframe: current.iframe,
          outgoing: outgoingSource,
          progression: p.pageProgression,
          direction,
          hasPhotoBackground: ctx.hasPhotoBackgroundRef?.current ?? false,
        });
      }
    }
    ctx.chapterTrack.reveal(track.slots, current, direction);
    let seam: ChapterSeam | null = null;
    try {
      seam = new ChapterSeam({
        direction,
        current: current.iframe,
        neighbor: slot.iframe,
        track: track.slots.map((member) => member.iframe),
        width: current.iframe.clientWidth,
        progression: p.pageProgression,
        touch: prefersCoarsePointer(),
        motion,
        surfaceBackground: ctx.cachedSurfaceBgRef.current,
        curlSheet,
        flipSurface,
        coverSurface,
        laterSource: curlSheet?.setLaterSource ? (direction === 1 ? neighborPaginator : p).getCurlSource?.() : null,
        onSettled: (landed) => { if (seam) settleSeam(seam, landed); },
        onFault: (error, targetScreen) => {
          if (ctx.seamRef.current?.seam !== seam) return;
          const target = targetScreen === null ? null : track.slots[targetScreen]?.spineIndex;
          traceHandoff?.({
            event: "seam-fallback", chapter: ctx.spineIndexRef.current, target: target ?? undefined, direction,
            reason: error instanceof Error ? error.message : "animation-fault",
          });
          cancelSeam();
          if (target != null) ctx.onRequestChapterRef.current(target, target < ctx.spineIndexRef.current ? { atEnd: true } : undefined);
        },
      });
    } catch {
      curlSheet?.release();
      flipSurface?.remove();
      coverSurface?.remove();
      ctx.chapterTrack.release(track.slots, current);
      ctx.idleGate.endHold(ctx.seamHoldKey, { cooldown: false });
      return null;
    }
    ctx.seamRef.current = {
      seam, slot, track: track.slots, origin: track.origin, external: null, targetIndex: slot.spineIndex,
      landed: false, landedWatchdog: null, drag: null, pending: null,
    };
    ctx.syncSnapshotBlocked?.();
    ctx.markRibbonMotion(1200);
    return seam;
  };

  const startSeam = (direction: 1 | -1): ChapterSeam | null => {
    const acquired = acquireSeam(direction, false);
    return acquired === "deferred" ? null : acquired;
  };

  /** 按键/点按/滚轮在章边：联动到相邻章；正在预热时由外层挂起等待，不退化为冷切换。 */
  const startSeamTurn = (direction: 1 | -1): boolean => {
    const seam = acquireSeam(direction, true);
    if (seam === "deferred") return true;
    if (!seam) return false;
    const external = ctx.seamRef.current?.external;
    if ((external ? external.input.turn(direction) : seam.turn(++ctx.motionInputIdRef.current, direction)) === "moving") return true;
    if (ctx.seamRef.current?.external && !ctx.seamRef.current.external.fresh) {
      ctx.seamRef.current = null;
      ctx.idleGate.endHold(ctx.seamHoldKey, { cooldown: false });
      ctx.syncSnapshotBlocked?.();
    } else {
      abortSeam();
    }
    return false;
  };

  const seamReady = (edge: "start" | "end"): boolean => {
    const slot = ctx.activeSlotRef.current;
    const p = slot?.paginator;
    if (!slot || !p || !slot.ready || slot.state.status !== "ready" || slot.state.empty || !p.pageMotionIdle) {
      return false;
    }
    return edge === "start" ? p.currentPage === 0 : p.currentPage === p.pageCount - 1;
  };

  const trackChain = (direction: 1 | -1): Array<{ spineIndex: number; single: boolean; element: HTMLElement }> | null => {
    const active = ctx.activeSlotRef.current;
    const p = active?.paginator;
    if (!ctx.preloadAllowedRef.current || ctx.latestRenderSettingsRef.current.seamlessChapterTurn !== true || ctx.getLeafSlot() ||
      !active || !p || active.spineIndex === null || !active.ready || active.state.status !== "ready" ||
      active.state.empty || !p.pageMotionIdle || liveSeam() || ctx.joinsRef.current?.moving ||
      p.currentPage !== (direction === 1 ? 0 : p.pageCount - 1)) return null;
    const chain = [active, ...ctx.chapterTrack.chain(active, direction, LIVE_READER_FRAMES.length - 1)];
    for (const slot of chain) {
      if (slot === active || !slot.paginator) continue;
      const edge = direction === 1 ? 0 : Math.max(0, slot.paginator.pageCount - 1);
      if (slot.paginator.currentPage !== edge) slot.paginator.setPage(edge);
    }
    return chain.map((slot) => ({ spineIndex: slot.spineIndex!, single: slot.paginator?.pageCount === 1, element: slot.iframe }));
  };

  const revealTrack = (spineIndices: number[] | null): void => {
    for (const slot of ctx.trackRevealRef.current) {
      slot.iframe.style.removeProperty("pointer-events");
      if (slot === ctx.activeSlotRef.current) {
        slot.iframe.style.removeProperty("visibility");
        continue;
      }
      slot.iframe.style.setProperty("visibility", "hidden", "important");
      slot.iframe.style.zIndex = "0";
    }
    ctx.trackRevealRef.current = [];
    if (!spineIndices) return;
    for (const slot of [ctx.activeSlotRef.current, ...ctx.spareSlotsRef.current]) {
      if (!slot || slot.spineIndex === null || !spineIndices.includes(slot.spineIndex)) continue;
      slot.iframe.style.setProperty("visibility", "visible", "important");
      slot.iframe.style.zIndex = "1";
      slot.iframe.style.pointerEvents = "none";
      ctx.trackRevealRef.current.push(slot);
    }
  };

  return {
    liveSeam,
    seamEdgeSlot,
    seamNeighborSlot,
    clearSeamPrewarm,
    scheduleSeamPrewarm,
    abortSeam,
    cancelSeam,
    startSeam,
    startSeamTurn,
    seamReady,
    trackChain,
    revealTrack,
  };
}
