import { useContext, useEffect, useLayoutEffect, useRef, type MutableRefObject, type RefObject, type WheelEvent as ReactWheelEvent } from "react";
import type { ChapterPaginator } from "../../render/paginator";
import type { ChapterSeamCurlSheet } from "../../render/curlPageMotion";
import { isOverlayMotion, type ReaderSettings, type TurnAnimation } from "../../render/settings";
import { pageAxisSign } from "../../render/pagedDirection";
import { installPlainTap, type PlainTapInfo, type PlainTapPoint } from "../../render/plainTap";
import { installPagedSwipe, PAGED_SWIPE_THRESHOLD_PX } from "../../render/pagedSwipe";
import type { InteractionIdleGate } from "../../features/reader-runtime/interactionIdleGate";
import type { ReaderFrameStage } from "../readerFrameStage";
import type { ChapterFillCoordinator, PaginatorSlot } from "../chapterFillCoordinator";
import type { JoinedSpreads } from "../joinedSpreads";
import { resetSwipeStyles, type ChapterTurn } from "../chapterTurn";
import type { ChapterPreloadSchedule } from "../chapterPreloadSchedule";
import {
  animateValue,
  dragScrollLeft,
  releaseSlidePlan,
  releaseVelocity,
  slideDurationMs,
  type SlideFrame,
  type ValueAnimation,
} from "../pagedSlide";
import {
  edgeFeedbackKeyOf,
  ReaderTurnOwnerContext,
  routeHostBlankTurn,
  routeReaderTap,
  useReaderTapRouting,
} from "../readerTapRouting";
import { allowPagedWheelTurn } from "../wheelTurnRouting";
import { normalizeWheelDeltaY, type TurnIntentBuffer, type WheelTurnAccumulator, type WheelTurnRateLimiter } from "../turnIntent";
import { traceHandoff, type WheelHitSurface } from "../handoffTrace";
import { uiText } from "../localization/UiLanguageProvider";
import type {
  ColdSwipeState,
  MotionDragState,
  PagedGateKeys,
  PendingColdCommit,
  ReaderViewProps,
  SeamSessionEntry,
  SlideDragState,
} from "./types";

export interface UsePagedTurnAndGesturesOptions {
  readonly props: ReaderViewProps;
  readonly idleGate: InteractionIdleGate;
  readonly gateKeys: PagedGateKeys;
  readonly wheelTurnLimiter: WheelTurnRateLimiter;
  readonly readerContainerRef: RefObject<HTMLDivElement>;
  readonly swipeHintRef: RefObject<HTMLDivElement>;
  readonly frameStageRef: MutableRefObject<ReaderFrameStage | null>;
  readonly activeSlotRef: MutableRefObject<PaginatorSlot | null>;
  readonly activeIframeRef: MutableRefObject<HTMLIFrameElement | null>;
  readonly paginatorRef: MutableRefObject<ChapterPaginator | null>;
  readonly spineIndexRef: MutableRefObject<number>;
  readonly lastStateRef: MutableRefObject<string>;
  readonly chapterNavigationRef: MutableRefObject<number>;
  readonly turnIntentRef: MutableRefObject<TurnIntentBuffer>;
  readonly outerWheelRef: MutableRefObject<WheelTurnAccumulator>;
  readonly outerScrollWheelRef: MutableRefObject<WheelTurnAccumulator>;
  readonly scrollReverseDirRef: MutableRefObject<1 | -1 | 0>;
  readonly scrollReverseLockUntilRef: MutableRefObject<number>;
  readonly sameDirThrottleUntilRef: MutableRefObject<number>;
  readonly latestRenderSettingsRef: MutableRefObject<ReaderSettings>;
  readonly preloadAllowedRef: MutableRefObject<boolean>;
  readonly inputPausedRef: MutableRefObject<boolean>;
  readonly imageSpreadWheelRef: MutableRefObject<((direction: 1 | -1, surface: WheelHitSurface) => void) | undefined>;
  readonly ribbonMotionRef: MutableRefObject<boolean>;
  readonly slideAnimRef: MutableRefObject<ValueAnimation | null>;
  readonly slideDragRef: MutableRefObject<SlideDragState | null>;
  readonly motionDragRef: MutableRefObject<MotionDragState | null>;
  readonly motionInputIdRef: MutableRefObject<number>;
  readonly turnAnimTimerRef: MutableRefObject<ReturnType<typeof setTimeout> | null>;
  readonly swipePreviewRef: MutableRefObject<{ active: boolean; dx: number | null }>;
  readonly swipeReleaseVelocityRef: MutableRefObject<number | null>;
  readonly coldSwipeRef: MutableRefObject<ColdSwipeState | null>;
  readonly pendingColdCommitRef: MutableRefObject<PendingColdCommit | null>;
  readonly updateSwipePreviewRef: MutableRefObject<(dx: number | null, velocityPxPerMs?: number) => void>;
  readonly commitSwipePreviewRef: MutableRefObject<(dx: number, velocityPxPerMs?: number) => void>;
  readonly turnPageRef: MutableRefObject<(dir: 1 | -1, source?: "wheel" | "key" | "ui", surface?: WheelHitSurface) => void>;
  readonly plainTapRef: MutableRefObject<(tap: PlainTapInfo) => void>;
  readonly claimsRepeatTapRef: MutableRefObject<(point: PlainTapPoint) => boolean>;
  readonly seamRef: MutableRefObject<SeamSessionEntry | null>;
  readonly fills: ChapterFillCoordinator;
  readonly joins: JoinedSpreads;
  readonly chapterTurn: ChapterTurn;
  readonly preloadSchedule: ChapterPreloadSchedule;
  readonly neighbor: (index: number, dir: 1 | -1) => number;
  readonly progressionNow: () => "ltr" | "rtl";
  readonly resolvedTurnAnimation: () => TurnAnimation;
  readonly isMotionTurn: () => boolean;
  readonly markRibbonMotion: (settleMs?: number) => void;
  readonly resetAllWheelAccumulators: () => void;
  readonly isWheelGestureSuppressed: () => boolean;
  readonly triggerChapterTransitionWheelLock: () => void;
  readonly approachingChapterEdge: () => boolean;
  readonly queueAdjacentPreloads: (delayMs?: number) => void;
  readonly pauseBackgroundWarmupForInput: () => void;
  readonly liveSeam: () => SeamSessionEntry | null;
  readonly abortSeam: () => void;
  readonly startSeam: (direction: 1 | -1) => unknown;
  readonly startSeamTurn: (direction: 1 | -1) => boolean;
}

export function usePagedTurnAndGestures(opts: UsePagedTurnAndGesturesOptions) {
  const { props, idleGate, gateKeys, wheelTurnLimiter } = opts;
  const { book, server, spineIndex, settings } = props;

  const tapRouting = useReaderTapRouting();
  const tapRoutingRef = useRef(tapRouting);
  tapRoutingRef.current = tapRouting;
  const turnOwner = useContext(ReaderTurnOwnerContext);

  const routeWheelTurn = (direction: 1 | -1, surface: WheelHitSurface = "host"): void => {
    const spreadWheel = opts.imageSpreadWheelRef.current;
    if (spreadWheel) spreadWheel(direction, surface);
    else opts.turnPageRef.current(direction, "wheel", surface);
  };

  /** 淡入模式的落位动画；滑动模式由 startSlideTurn / 跨章滑入自行绘制。 */
  const triggerTurnAnimation = (dir: 1 | -1): void => {
    const mode = opts.resolvedTurnAnimation();
    if (mode !== "fade" && !isOverlayMotion(mode)) {
      if (opts.turnAnimTimerRef.current) {
        clearTimeout(opts.turnAnimTimerRef.current);
        opts.turnAnimTimerRef.current = null;
      }
      idleGate.endHold(gateKeys.turnAnimHoldKey, { cooldown: false });
      opts.frameStageRef.current?.setTurnAnim(null);
      return;
    }
    if (opts.turnAnimTimerRef.current) clearTimeout(opts.turnAnimTimerRef.current);
    idleGate.beginHold(gateKeys.turnAnimHoldKey);
    opts.frameStageRef.current?.setTurnAnim((dir * pageAxisSign(opts.progressionNow())) as 1 | -1);
    opts.turnAnimTimerRef.current = setTimeout(() => {
      opts.turnAnimTimerRef.current = null;
      opts.frameStageRef.current?.setTurnAnim(null);
      idleGate.endHold(gateKeys.turnAnimHoldKey);
    }, 180);
  };

  const bindSlideAnim = (anim: ValueAnimation): void => {
    opts.slideAnimRef.current = anim.active ? anim : null;
  };

  const startSlideTurn = (
    p: ChapterPaginator,
    plan: { page: number; from: number; to: number },
    drag: { frame: SlideFrame; scrollLeft: number; samples: Array<{ t: number; x: number }> } | null = null,
  ): boolean => {
    if (opts.resolvedTurnAnimation() !== "slide") return false;
    opts.markRibbonMotion(1200);
    idleGate.beginHold(gateKeys.slideHoldKey);
    const continuing = drag !== null;
    const frame = continuing ? drag.frame : { from: plan.from, to: plan.to };
    const start = continuing ? drag.scrollLeft : plan.from;
    const target = plan.page;
    const done = (): void => {
      opts.slideAnimRef.current = null;
      idleGate.endHold(gateKeys.slideHoldKey);
      if (opts.paginatorRef.current === p) p.setPage(target, { userInitiated: true });
    };
    if (continuing) {
      const release = releaseSlidePlan(
        frame.to - start,
        Math.abs(frame.to - frame.from),
        releaseVelocity(drag.samples, performance.now()),
      );
      bindSlideAnim(
        animateValue(start, frame.to, release.durationMs, (value) => p.previewPagedScroll(value), done, undefined, release.ease),
      );
      return true;
    }
    const span = Math.max(Math.abs(frame.to - frame.from), opts.activeSlotRef.current?.iframe.clientWidth ?? 0);
    bindSlideAnim(
      animateValue(start, frame.to, slideDurationMs(frame.to - start, span), (value) => p.previewPagedScroll(value), done),
    );
    return true;
  };

  const settleSlideDrag = (drag: {
    frame: SlideFrame;
    scrollLeft: number;
    samples: Array<{ t: number; x: number }>;
  }): void => {
    const p = opts.paginatorRef.current;
    if (!p) return;
    idleGate.beginHold(gateKeys.slideHoldKey);
    const plan = releaseSlidePlan(
      drag.frame.from - drag.scrollLeft,
      Math.abs(drag.frame.to - drag.frame.from),
      releaseVelocity(drag.samples, performance.now()),
    );
    bindSlideAnim(
      animateValue(
        drag.scrollLeft,
        drag.frame.from,
        plan.durationMs,
        (value) => p.previewPagedScroll(value),
        () => {
          opts.slideAnimRef.current = null;
          idleGate.endHold(gateKeys.slideHoldKey);
        },
        undefined,
        plan.ease,
      ),
    );
  };

  const applySwipePreview = (dx: number | null, velocityPxPerMs?: number): void => {
    const main = opts.readerContainerRef.current;
    if (!main) return;
    if (dx === null) {
      const logicalVelocity =
        velocityPxPerMs !== undefined && Number.isFinite(velocityPxPerMs)
          ? -velocityPxPerMs * pageAxisSign(opts.progressionNow())
          : null;
      opts.swipeReleaseVelocityRef.current = logicalVelocity;
      opts.coldSwipeRef.current = null;
      props.onBoundarySwipePreview?.(null);
      resetSwipeStyles(main);
      const seamEntry = opts.seamRef.current;
      if (seamEntry && !seamEntry.seam.done) seamEntry.external?.input.preview(null, velocityPxPerMs);
      const seamDrag = seamEntry?.drag ?? null;
      if (seamEntry && seamDrag) {
        queueMicrotask(() => {
          if (opts.seamRef.current !== seamEntry || seamEntry.drag !== seamDrag) return;
          seamEntry.drag = null;
          const speed = opts.swipeReleaseVelocityRef.current ?? releaseVelocity(seamDrag.samples, performance.now());
          opts.swipeReleaseVelocityRef.current = null;
          seamEntry.seam.release(seamDrag.ticket, 0, speed);
        });
      }
      opts.joins.cancelDrag();
      const motionDrag = opts.motionDragRef.current;
      if (motionDrag) {
        queueMicrotask(() => {
          if (opts.motionDragRef.current !== motionDrag) return;
          opts.motionDragRef.current = null;
          const speed = opts.swipeReleaseVelocityRef.current ?? releaseVelocity(motionDrag.samples, performance.now());
          opts.swipeReleaseVelocityRef.current = null;
          opts.paginatorRef.current?.motionRelease(motionDrag.ticket, 0, speed);
        });
      }
      const drag = opts.slideDragRef.current;
      if (drag) {
        queueMicrotask(() => {
          if (opts.slideDragRef.current !== drag) return;
          opts.slideDragRef.current = null;
          settleSlideDrag(drag);
        });
      }
      return;
    }
    opts.swipeReleaseVelocityRef.current = null;
    const logicalDx = dx * pageAxisSign(opts.progressionNow());
    if (opts.fills.enabled || opts.chapterTurn.overlayActive) opts.chapterTurn.interruptEntry();
    const direction = logicalDx < 0 ? 1 : -1;
    const p = opts.paginatorRef.current;
    const markSwipeFollowing = (): void => {
      if (main.dataset.swipeFollow === "true") return;
      main.classList.add("reader-swipe-dragging");
      main.dataset.swipeFollow = "true";
      main.style.removeProperty("--reader-swipe-offset");
    };
    const followSeam = (): boolean => {
      const entry = opts.liveSeam();
      if (!entry) return false;
      if (entry.external) {
        entry.external.input.preview(dx);
        return true;
      }
      if (entry.landed) return true;
      if (!entry.drag) {
        const ticket = entry.seam.beginDrag(direction);
        entry.drag = ticket === null ? null : { ticket, samples: [] };
        if (entry.drag) markSwipeFollowing();
      }
      if (!entry.drag) return false;
      entry.seam.drag(entry.drag.ticket, logicalDx);
      entry.drag.samples.push({ t: performance.now(), x: -logicalDx });
      if (entry.drag.samples.length > 8) entry.drag.samples.shift();
      return true;
    };
    const followJoin = (): boolean => {
      if (!opts.joins.drag(direction, logicalDx)) return false;
      markSwipeFollowing();
      return true;
    };
    if (followJoin()) {
      opts.coldSwipeRef.current = null;
      props.onBoundarySwipePreview?.(null);
      return;
    }
    if (followSeam()) {
      opts.coldSwipeRef.current = null;
      props.onBoundarySwipePreview?.(null);
      return;
    }
    if (!opts.motionDragRef.current && !opts.slideDragRef.current && opts.joins.beforeStep(direction, true)) return;
    if (p && opts.isMotionTurn() && p.pageMotionAvailable) {
      let motionDrag = opts.motionDragRef.current;
      if (!motionDrag) {
        const ticket = p.motionBeginDrag(direction);
        motionDrag = ticket === null ? null : { ticket, samples: [] };
        opts.motionDragRef.current = motionDrag;
        if (motionDrag) markSwipeFollowing();
      }
      if (motionDrag) {
        opts.coldSwipeRef.current = null;
        p.motionDrag(motionDrag.ticket, logicalDx);
        motionDrag.samples.push({ t: performance.now(), x: -logicalDx });
        if (motionDrag.samples.length > 8) motionDrag.samples.shift();
        return;
      }
      delete main.dataset.swipeFollow;
    }
    if (p && opts.resolvedTurnAnimation() === "slide") {
      let drag = opts.slideDragRef.current;
      if (!drag || drag.dir !== direction) {
        opts.slideAnimRef.current?.finish();
        if (drag) p.previewPagedScroll(drag.frame.from);
        const frame = p.pagedSlideFrame(direction);
        drag = frame ? { dir: direction, frame, scrollLeft: frame.from, samples: [] } : null;
        opts.slideDragRef.current = drag;
        if (drag) markSwipeFollowing();
      }
      if (drag) {
        opts.coldSwipeRef.current = null;
        drag.scrollLeft = dragScrollLeft(drag.frame, logicalDx);
        p.previewPagedScroll(drag.scrollLeft);
        drag.samples.push({ t: performance.now(), x: drag.scrollLeft });
        if (drag.samples.length > 8) drag.samples.shift();
        return;
      }
      delete main.dataset.swipeFollow;
    }
    if (opts.isMotionTurn() && opts.joins.start(direction) && followJoin()) {
      opts.coldSwipeRef.current = null;
      props.onBoundarySwipePreview?.(null);
      return;
    }
    if (opts.joins.moving && !opts.joins.dragging) opts.joins.end();
    if (opts.isMotionTurn() && opts.startSeam(direction) && followSeam()) {
      opts.coldSwipeRef.current = null;
      props.onBoundarySwipePreview?.(null);
      return;
    }
    if (opts.liveSeam() && !opts.seamRef.current?.drag) opts.abortSeam();
    const mode = opts.resolvedTurnAnimation();
    if (mode === "flip" || mode === "curl") {
      opts.coldSwipeRef.current = null;
      props.onBoundarySwipePreview?.(null);
      resetSwipeStyles(main);
      if (opts.swipeHintRef.current) opts.swipeHintRef.current.textContent = "";
      return;
    }
    const canTurn = Boolean(
      p &&
        (direction === 1
          ? p.currentPage < p.pageCount - 1 || opts.neighbor(opts.spineIndexRef.current, 1) >= 0
          : p.currentPage > 0 || opts.neighbor(opts.spineIndexRef.current, -1) >= 0),
    );
    const ready = canTurn && Math.abs(dx) >= PAGED_SWIPE_THRESHOLD_PX;
    const chapterEdge = Boolean(p && (direction === 1 ? p.currentPage >= p.pageCount - 1 : p.currentPage <= 0));
    const offset =
      opts.resolvedTurnAnimation() === "none" ? 0 : Math.max(-72, Math.min(72, dx * (canTurn ? 0.4 : 0.12)));
    const text = !canTurn
      ? uiText(direction === 1 ? "readerMisc.swipe.end" : "readerMisc.swipe.start")
      : uiText(
          chapterEdge
            ? direction === 1
              ? "readerMisc.swipe.nextChapter"
              : "readerMisc.swipe.prevChapter"
            : direction === 1
              ? "readerMisc.swipe.nextPage"
              : "readerMisc.swipe.prevPage",
        ) + (ready ? uiText("readerMisc.swipe.release") : "");
    const prevCold = opts.coldSwipeRef.current;
    const coldSamples = prevCold && prevCold.direction === direction ? prevCold.samples : [];
    coldSamples.push({ t: performance.now(), x: offset });
    if (coldSamples.length > 8) coldSamples.shift();
    opts.coldSwipeRef.current = { direction, offset, samples: coldSamples };
    if (props.onBoundarySwipePreview) {
      props.onBoundarySwipePreview({
        offset,
        opacity: Math.min(1, Math.abs(dx) / PAGED_SWIPE_THRESHOLD_PX),
        direction: dx < 0 ? "next" : "prev",
        ready,
        text,
      });
      return;
    }
    main.classList.add("reader-swipe-dragging");
    main.dataset.swipeDirection = direction === 1 ? "next" : "prev";
    main.dataset.swipeReady = String(ready);
    main.style.setProperty("--reader-swipe-offset", `${offset}px`);
    main.style.setProperty("--reader-swipe-opacity", String(Math.min(1, Math.abs(dx) / PAGED_SWIPE_THRESHOLD_PX)));
    if (opts.swipeHintRef.current) {
      opts.swipeHintRef.current.textContent = text;
    }
  };

  opts.updateSwipePreviewRef.current = (dx, velocityPxPerMs) => {
    const preview = opts.swipePreviewRef.current;
    if (dx !== null) {
      if (!preview.active) {
        preview.active = true;
        idleGate.beginHold(gateKeys.swipePreviewHoldKey);
      }
      if (!opts.ribbonMotionRef.current && Math.abs(dx) > 2) opts.markRibbonMotion();
      preview.dx = dx;
      applySwipePreview(dx);
      return;
    }
    preview.dx = null;
    if (preview.active) {
      preview.active = false;
      idleGate.endHold(gateKeys.swipePreviewHoldKey);
      if (opts.ribbonMotionRef.current) opts.markRibbonMotion(450);
    }
    applySwipePreview(null, velocityPxPerMs);
  };

  opts.commitSwipePreviewRef.current = (dx, velocityPxPerMs) => {
    const preview = opts.swipePreviewRef.current;
    if (preview.dx !== dx) {
      applySwipePreview(dx);
    }
    preview.dx = null;
    if (preview.active) {
      preview.active = false;
      idleGate.endHold(gateKeys.swipePreviewHoldKey);
      if (opts.ribbonMotionRef.current) opts.markRibbonMotion(450);
    }
    const cold = opts.coldSwipeRef.current;
    opts.coldSwipeRef.current = null;
    if (cold && Math.abs(cold.offset) > 0.5) {
      if (props.onBoundarySwipePreview) {
        props.onBoundarySwipePreview({
          offset: cold.offset,
          opacity: 0,
          direction: cold.direction === 1 ? "next" : "prev",
          ready: false,
          text: "",
        });
      } else {
        const main = opts.readerContainerRef.current;
        if (main) {
          main.style.removeProperty("--reader-swipe-opacity");
          delete main.dataset.swipeDirection;
          delete main.dataset.swipeReady;
        }
      }
      const pending: PendingColdCommit = {
        offsetPx: cold.offset,
        velocityPxPerMs: releaseVelocity(cold.samples, performance.now()),
        consumed: false,
      };
      opts.pendingColdCommitRef.current = pending;
      queueMicrotask(() => {
        if (opts.pendingColdCommitRef.current === pending) {
          opts.pendingColdCommitRef.current = null;
          if (!pending.consumed) applySwipePreview(null);
        }
      });
      return;
    }
    applySwipePreview(null, velocityPxPerMs);
  };

  /** 跨章翻页：滑动/覆盖及冷跨章手势衔接让旧章平滑滑出并登记滑入方向；其他模式保持原落位动画。 */
  const beginChapterTurn = (dir: 1 | -1, targetIndex: number): void => {
    const pendingCold = opts.pendingColdCommitRef.current;
    opts.pendingColdCommitRef.current = null;
    if (pendingCold) pendingCold.consumed = true;
    if (props.onBoundarySwipePreview) return;
    const anim = opts.resolvedTurnAnimation();
    const useExitTransition = anim === "slide" || isOverlayMotion(anim) || (pendingCold !== null && anim !== "none");
    if (!useExitTransition) {
      if (pendingCold) applySwipePreview(null);
      triggerTurnAnimation(dir);
      return;
    }
    const active = opts.activeSlotRef.current;
    // Overlay modes use JoinedSpreads for a confirmed common screen. A mere
    // candidate (e.g. an unmeasured short chapter) must not suppress the turn.
    const sharedEdge = anim === "slide" && !!active && opts.fills.candidate(active, dir) === targetIndex;
    let curlSheet: ChapterSeamCurlSheet | null = null;
    if (anim === "curl" && !sharedEdge && dir === 1) {
      if (pendingCold && opts.readerContainerRef.current) {
        resetSwipeStyles(opts.readerContainerRef.current);
      }
      curlSheet = active?.paginator?.takeChapterSeamSheet?.() ?? null;
    }
    opts.chapterTurn.begin(
      {
        direction: dir,
        spineIndex: targetIndex,
        book,
        explicitEpoch: props.navigation.explicitEpoch,
        overlay: isOverlayMotion(anim) ? anim : undefined,
        outgoingIframe: active?.iframe ?? null,
        outgoingSpineIndex: active?.spineIndex ?? null,
        curlSheet,
      },
      pendingCold,
      sharedEdge,
    );
  };

  useLayoutEffect(() => {
    const navigation = ++opts.chapterNavigationRef.current;
    opts.turnIntentRef.current.bind(navigation);
    opts.resetAllWheelAccumulators();
    opts.slideAnimRef.current?.cancel();
    opts.slideAnimRef.current = null;
    idleGate.endHold(gateKeys.slideHoldKey, { cooldown: false });
    opts.slideDragRef.current = null;
    opts.motionDragRef.current = null;
    opts.coldSwipeRef.current = null;
    opts.pendingColdCommitRef.current = null;
    opts.updateSwipePreviewRef.current(null);
    opts.joins.cancelWait();
    opts.chapterTurn.bind(book, spineIndex, props.navigation.explicitEpoch, navigation);
    return () => {
      ++opts.chapterNavigationRef.current;
    };
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [book, server, spineIndex, props.navigation.id]);

  const routeTap = (clientX: number, clientY?: number) => {
    const hostLeft = tapRouting?.hostLeft();
    const hostTop = tapRouting?.hostTop?.();
    return tapRouting && hostLeft !== null && hostLeft !== undefined
      ? routeReaderTap(
          tapRouting,
          hostLeft,
          clientX,
          clientY !== undefined && hostTop !== null && hostTop !== undefined ? { hostTop, clientY } : undefined,
        )
      : ({ kind: "center" } as const);
  };

  opts.plainTapRef.current = (tap) => {
    const route = routeTap(tap.clientX, tap.clientY);
    if (route.kind === "bookmark") {
      if (!props.onBookmarkCornerTap?.(route.side)) props.onPlainTap?.();
    } else if (route.kind === "turn" && tapRouting) {
      tapRouting.feedback.hold(edgeFeedbackKeyOf(route.side));
      if (turnOwner) turnOwner(route.direction);
      else opts.turnPageRef.current(route.direction);
    } else if (route.kind === "center") {
      props.onPlainTap?.();
    }
  };

  opts.claimsRepeatTapRef.current = (point) => routeTap(point.clientX, point.clientY).kind === "turn";

  opts.turnPageRef.current = (dir, source, surface = "host") => {
    const p = opts.paginatorRef.current;
    if (!p || opts.inputPausedRef.current) {
      if (source === "wheel") {
        traceHandoff?.({ event: "intent", chapter: opts.spineIndexRef.current, direction: dir, reason: "paused-or-no-owner" });
      }
      return;
    }
    const buffer = opts.turnIntentRef.current;
    const navigation = opts.chapterNavigationRef.current;
    const paginated = opts.latestRenderSettingsRef.current.readingMode !== "scroll";
    const boundary = paginated && (dir === 1 ? p.currentPage >= p.pageCount - 1 : p.currentPage === 0);
    if (
      source === "wheel" &&
      !props.presentationInput &&
      buffer.isReady &&
      !opts.liveSeam() &&
      ((!boundary && opts.isWheelGestureSuppressed()) ||
        (!paginated && dir === opts.scrollReverseDirRef.current && Date.now() < opts.scrollReverseLockUntilRef.current))
    ) {
      traceHandoff?.({ event: "intent", chapter: opts.spineIndexRef.current, direction: dir, reason: "wheel-lock" });
      return;
    }
    if (source === "wheel" && paginated && !allowPagedWheelTurn(wheelTurnLimiter, dir, opts.spineIndexRef.current, surface)) {
      return;
    }
    props.presentationInput?.direction(dir);
    if (!buffer.isReady && props.presentationInput) {
      props.presentationInput.defer(dir);
      return;
    }
    const immediate = buffer.request(dir, navigation);
    if (immediate === null) {
      if (source === "wheel") {
        traceHandoff?.({
          event: "intent",
          chapter: opts.spineIndexRef.current,
          direction: dir,
          reason: buffer.pendingDirection === dir ? "coalesced-until-ready" : "not-retained",
        });
      }
      return;
    }
    opts.pauseBackgroundWarmupForInput();
    opts.preloadSchedule.direction = immediate;
    if (opts.approachingChapterEdge() && opts.preloadAllowedRef.current) opts.queueAdjacentPreloads();
    if (opts.latestRenderSettingsRef.current.readingMode === "scroll") {
      if (p.scrollByViewport(immediate)) return;
      if (opts.lastStateRef.current === "loading" || opts.lastStateRef.current === "measuring") return;
      if (immediate === opts.scrollReverseDirRef.current && Date.now() < opts.scrollReverseLockUntilRef.current) return;
      if (Date.now() < opts.sameDirThrottleUntilRef.current) return;
      if (immediate === 1) {
        const next = opts.neighbor(opts.spineIndexRef.current, 1);
        if (next >= 0) {
          opts.triggerChapterTransitionWheelLock();
          opts.scrollReverseDirRef.current = -1;
          opts.scrollReverseLockUntilRef.current = Date.now() + 250;
          opts.sameDirThrottleUntilRef.current = Date.now() + 150;
          opts.turnIntentRef.current.markLoading();
          props.onRequestChapter(next);
        }
      } else {
        const prev = opts.neighbor(opts.spineIndexRef.current, -1);
        if (prev >= 0) {
          opts.triggerChapterTransitionWheelLock();
          opts.scrollReverseDirRef.current = 1;
          opts.scrollReverseLockUntilRef.current = Date.now() + 250;
          opts.sameDirThrottleUntilRef.current = Date.now() + 150;
          opts.turnIntentRef.current.markLoading();
          props.onRequestChapter(prev, { atEnd: true });
        }
      }
      return;
    }
    if (opts.fills.enabled || opts.chapterTurn.overlayActive) opts.chapterTurn.interruptEntry();
    if (opts.joins.turn(immediate)) return;
    const seamEntry = opts.liveSeam();
    if (seamEntry) {
      if (seamEntry.external) {
        seamEntry.external.input.turn(immediate);
        return;
      }
      const seamDrag = seamEntry.drag;
      seamEntry.drag = null;
      const seamReleaseSpeed = opts.swipeReleaseVelocityRef.current;
      opts.swipeReleaseVelocityRef.current = null;
      if (
        seamDrag &&
        seamEntry.seam.release(seamDrag.ticket, immediate, seamReleaseSpeed ?? releaseVelocity(seamDrag.samples, performance.now()))
      ) {
        return;
      }
      if (seamEntry.pending === -immediate) {
        seamEntry.pending = null;
        return;
      }
      if (!seamEntry.landed && seamEntry.seam.turn(++opts.motionInputIdRef.current, immediate) !== "beyond") return;
      if (seamEntry.landed || immediate === seamEntry.seam.direction) seamEntry.pending = immediate;
      return;
    }
    const requestChapterTurn = (adjacent: number): void => {
      beginChapterTurn(immediate, adjacent);
      opts.triggerChapterTransitionWheelLock();
      opts.turnIntentRef.current.reset();
      if (immediate === 1) props.onRequestChapter(adjacent);
      else props.onRequestChapter(adjacent, { atEnd: true });
    };
    const crossBoundary = (adjacent: number): void => {
      traceHandoff?.({
        event: "intent",
        chapter: opts.spineIndexRef.current,
        target: adjacent,
        direction: immediate,
        reason: "chapter-boundary",
      });
      if (opts.joins.start(immediate)) opts.joins.turn(immediate);
      else if (!opts.startSeamTurn(immediate)) requestChapterTurn(adjacent);
    };
    if (!p.pageMotionAvailable) opts.slideAnimRef.current?.finish();
    if (!opts.motionDragRef.current && !opts.slideDragRef.current && opts.joins.beforeStep(immediate)) return;
    if (p.pageMotionAvailable && opts.isMotionTurn()) {
      const motionDrag = opts.motionDragRef.current;
      opts.motionDragRef.current = null;
      const motionReleaseSpeed = opts.swipeReleaseVelocityRef.current;
      opts.swipeReleaseVelocityRef.current = null;
      if (
        motionDrag &&
        p.motionRelease(motionDrag.ticket, immediate, motionReleaseSpeed ?? releaseVelocity(motionDrag.samples, performance.now()))
      ) {
        idleGate.syncExternalBusy();
        return;
      }
      const adjacent = opts.neighbor(opts.spineIndexRef.current, immediate);
      const outcome = p.motionTurn(immediate, ++opts.motionInputIdRef.current, adjacent >= 0);
      if (outcome === "chapter") crossBoundary(adjacent);
      idleGate.syncExternalBusy();
      if (outcome !== "unavailable") return;
    }
    opts.slideAnimRef.current?.finish();
    const drag = opts.slideDragRef.current;
    opts.slideDragRef.current = null;
    if (drag && drag.dir === immediate && opts.resolvedTurnAnimation() === "slide") {
      startSlideTurn(p, { page: drag.frame.page, from: drag.scrollLeft, to: drag.frame.to }, drag);
      return;
    }
    if (drag) p.previewPagedScroll(drag.frame.from);
    const adjacent = opts.neighbor(opts.spineIndexRef.current, immediate);
    const plan = p.planPagedTurn(immediate, adjacent >= 0);
    if (!plan) return;
    if (plan.kind === "page") {
      if (plan.page === p.currentPage && Math.abs(plan.to - plan.from) <= 0.5) {
        p.setPage(plan.page, { userInitiated: true });
        return;
      }
      if (!startSlideTurn(p, plan)) {
        triggerTurnAnimation(immediate);
        p.setPage(plan.page, { userInitiated: true });
      }
      return;
    }
    p.setPage(plan.kind === "chapter" ? plan.fromPage : plan.page, { userInitiated: true });
    if (plan.kind === "chapter") crossBoundary(adjacent);
  };

  // Host margin swipe & plain tap bindings (ER-0276)
  useEffect(() => {
    const main = opts.readerContainerRef.current;
    if (!main) return;
    const paged = settings.readingMode !== "scroll";
    if (paged) main.dataset.swipeInput = "true";
    const removeSwipe = paged
      ? installPagedSwipe(main, {
          mouseEdges: () => {
            const mode = opts.resolvedTurnAnimation();
            return mode === "flip" || mode === "curl";
          },
          onPointerHint: (anchor, current) => {
            opts.joins.setPointerHint(anchor, current);
            opts.seamRef.current?.seam.setPointerHint?.(anchor, current);
          },
          onNext: () => opts.turnPageRef.current(pageAxisSign(opts.progressionNow()), "ui"),
          onPrev: () => opts.turnPageRef.current((-pageAxisSign(opts.progressionNow())) as 1 | -1, "ui"),
          onPreview: (dx, velocityPxPerMs) => opts.updateSwipePreviewRef.current(dx, velocityPxPerMs),
          onCommitPreview: (dx, velocityPxPerMs) => opts.commitSwipePreviewRef.current(dx, velocityPxPerMs),
          onGestureStart: () => {
            idleGate.beginHold(gateKeys.hostGestureHoldKey);
            opts.paginatorRef.current?.prepareMotion(true);
          },
          onGestureEnd: () => {
            opts.paginatorRef.current?.endMotionContact();
            idleGate.endHold(gateKeys.hostGestureHoldKey);
          },
          shouldIgnore: () =>
            opts.inputPausedRef.current ||
            opts.activeSlotRef.current?.state.status !== "ready" ||
            Boolean(opts.activeIframeRef.current?.contentWindow?.getSelection()?.toString()),
        })
      : undefined;
    const removeTap = installPlainTap(main, {
      selfOnly: true,
      shouldIgnore: () => opts.inputPausedRef.current,
      onPress: (point) => {
        if (!routeHostBlankTurn(tapRoutingRef.current, point.clientX, point.clientY)) return;
        idleGate.noteInput();
        opts.paginatorRef.current?.prepareMotion?.();
      },
      onTap: (tap) => {
        const routing = tapRoutingRef.current;
        const route = routeHostBlankTurn(routing, tap.clientX, tap.clientY);
        if (!route || !routing) return;
        routing.feedback.hold(edgeFeedbackKeyOf(route.side));
        if (turnOwner) turnOwner(route.direction);
        else opts.turnPageRef.current(route.direction);
      },
    });
    return () => {
      removeTap();
      if (!removeSwipe) return;
      removeSwipe();
      idleGate.endHold(gateKeys.hostGestureHoldKey, { cooldown: false });
      opts.updateSwipePreviewRef.current(null);
      delete main.dataset.swipeInput;
    };
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [book, settings.readingMode, idleGate, gateKeys.hostGestureHoldKey, turnOwner]);

  const handleHostWheel = (event: ReactWheelEvent<HTMLDivElement>): void => {
    const overlayInputActive = props.inputPaused === true;
    if (event.defaultPrevented || event.ctrlKey || event.metaKey || event.deltaY === 0) return;
    traceHandoff?.({
      event: "wheel",
      chapter: opts.spineIndexRef.current,
      surface: "reader",
      reason: overlayInputActive && !props.imageSpreadWheel ? "paused" : undefined,
    });
    if (overlayInputActive && !props.imageSpreadWheel) return;
    const deltaY = normalizeWheelDeltaY(
      event.deltaY,
      event.deltaMode,
      opts.readerContainerRef.current?.clientHeight ?? 600,
    );
    if (opts.latestRenderSettingsRef.current.readingMode === "scroll") {
      const p = opts.paginatorRef.current;
      if (!p || opts.lastStateRef.current === "loading" || opts.lastStateRef.current === "measuring") return;
      const dir = deltaY > 0 ? 1 : -1;
      if (!p.atScrollBoundary(dir)) {
        opts.outerScrollWheelRef.current.reset();
        opts.pauseBackgroundWarmupForInput();
        p.scrollByDelta(deltaY);
        return;
      }
      if (dir === opts.scrollReverseDirRef.current && Date.now() < opts.scrollReverseLockUntilRef.current) {
        opts.outerScrollWheelRef.current.reset();
        return;
      }
      if (Date.now() < opts.sameDirThrottleUntilRef.current) {
        opts.outerScrollWheelRef.current.reset();
        return;
      }
      const direction = opts.outerScrollWheelRef.current.push(deltaY);
      if (direction === null) return;
      opts.scrollReverseDirRef.current = (-direction) as 1 | -1;
      opts.scrollReverseLockUntilRef.current = Date.now() + 250;
      opts.sameDirThrottleUntilRef.current = Date.now() + 150;
      event.preventDefault();
      routeWheelTurn(direction, "reader");
      return;
    }
    const direction = opts.outerWheelRef.current.push(deltaY);
    if (direction === null) return;
    event.preventDefault();
    routeWheelTurn(direction, "reader");
  };

  return {
    tapRouting,
    routeWheelTurn,
    triggerTurnAnimation,
    handleHostWheel,
  };
}
