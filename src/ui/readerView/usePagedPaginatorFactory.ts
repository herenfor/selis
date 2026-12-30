import type { Dispatch, MutableRefObject, RefObject, SetStateAction } from "react";
import type { Book } from "../../core/types";
import { nextLinearIndex } from "../../core/book";
import {
  ChapterPaginator,
  type ChapterState,
  type FootnotePayload,
  type ImageActivationPayload,
  type PreciseNavigationStatus,
  type ReaderEndText,
  type RestoreReportTicket,
  type SelectionContextPayload,
  type TurnMotionMode,
} from "../../render/paginator";
import { warmFlipPageSource } from "../../render/bookFlipFullBleed";
import { warmCurlRendererPool } from "../../render/curl/curlRenderPool";
import { warmCurlPageSource } from "../../render/readerViewportSnapshot";
import type { ResourceServer } from "../../render/resources";
import { arrowKeyDirection, type ReaderSettings } from "../../render/settings";
import { pageAxisSign } from "../../render/pagedDirection";
import type { SpreadLeafSlot } from "../../render/pagedSpread";
import type { CompiledTextProjection } from "../../render/textProjection/compile";
import {
  DEFAULT_TEXT_PROJECTION_PREFERENCES,
  type TextProjectionPreferences,
} from "../../render/textProjection/types";
import type { ReaderPaintHandle } from "../../render/visual/readerVisualPaint";
import type { PlainTapInfo, PlainTapPoint } from "../../render/plainTap";
import type { InteractionIdleGate } from "../../features/reader-runtime/interactionIdleGate";
import { chapterPaginatorDefaults, iframeRectToHost, mapSelectionPayloadToHost } from "../chapterPaginatorConfig";
import type { ReaderFrameStage } from "../readerFrameStage";
import type { ChapterFillCoordinator, PaginatorSlot } from "../chapterFillCoordinator";
import type { JoinedSpreads } from "../joinedSpreads";
import type { ChapterTurn } from "../chapterTurn";
import type { ValueAnimation } from "../pagedSlide";
import type { TurnIntentBuffer, WheelTurnRateLimiter } from "../turnIntent";
import { traceHandoff, type WheelHitSurface } from "../handoffTrace";
import type { LiveReaderFrame, PagedGateKeys, ReaderFrame } from "./types";

export interface PagedPaginatorFactoryContext {
  readonly book: Book;
  readonly server: ResourceServer;
  readonly idleGate: InteractionIdleGate;
  readonly gateKeys: PagedGateKeys;
  readonly wheelTurnLimiter: WheelTurnRateLimiter;
  readonly readerContainerRef: RefObject<HTMLDivElement>;
  readonly frameStageRef: MutableRefObject<ReaderFrameStage | null>;
  readonly activeFrameRef: MutableRefObject<ReaderFrame>;
  readonly setActiveFrame: Dispatch<SetStateAction<ReaderFrame>>;
  readonly activeSlotRef: MutableRefObject<PaginatorSlot | null>;
  readonly spareSlotsRef: MutableRefObject<PaginatorSlot[]>;
  readonly paginatorRef: MutableRefObject<ChapterPaginator | null>;
  readonly uiOwnerRef: MutableRefObject<PaginatorSlot | null>;
  readonly swipeSlotRef: MutableRefObject<PaginatorSlot | null>;
  readonly slideAnimRef: MutableRefObject<ValueAnimation | null>;
  readonly spineIndexRef: MutableRefObject<number>;
  readonly autoAdvanceRef: MutableRefObject<boolean>;
  readonly lastStateRef: MutableRefObject<string>;
  readonly lastReadyEmptyRef: MutableRefObject<boolean>;
  readonly chapterNavigationRef: MutableRefObject<number>;
  readonly turnIntentRef: MutableRefObject<TurnIntentBuffer>;
  readonly chapterTransitionLockedRef: MutableRefObject<boolean>;
  readonly scrollReverseDirRef: MutableRefObject<1 | -1 | 0>;
  readonly scrollReverseLockUntilRef: MutableRefObject<number>;
  readonly latestRenderSettingsRef: MutableRefObject<ReaderSettings>;
  readonly preloadAllowedRef: MutableRefObject<boolean>;
  readonly inputPausedRef: MutableRefObject<boolean>;
  readonly tabSuspendedRef: MutableRefObject<boolean>;
  readonly presentationStandbyRef: MutableRefObject<boolean>;
  readonly presentationHandoffRef: MutableRefObject<boolean>;
  readonly presentationInputRef: MutableRefObject<{ direction(direction: 1 | -1): void; defer(direction: 1 | -1): void } | undefined>;
  readonly turnMotionRef: MutableRefObject<TurnMotionMode>;
  readonly hasPhotoBackgroundRef: MutableRefObject<boolean>;
  readonly initialCurlWarmDoneRef: MutableRefObject<boolean>;
  readonly scheduleCurlTextureWarmup: (delayMs?: number) => void;
  readonly isSnapshotBlocked: () => boolean;
  readonly endTextRef: MutableRefObject<ReaderEndText>;
  readonly leafSlotRef: MutableRefObject<SpreadLeafSlot | undefined>;
  readonly fills: ChapterFillCoordinator;
  readonly joinsRef: MutableRefObject<JoinedSpreads | null>;
  readonly chapterTurn: ChapterTurn;
  readonly paintHandlesRef: MutableRefObject<Map<HTMLIFrameElement, ReaderPaintHandle>>;
  readonly cachedSurfaceBgRef: MutableRefObject<string | null>;
  readonly visualPaintActive: () => boolean;
  readonly refreshSurfaceBackgroundCache: (surface: HTMLIFrameElement | null) => string | null;
  readonly refreshRibbonsRef: MutableRefObject<() => void>;
  readonly markRibbonMotion: (settleMs?: number) => void;
  readonly updateSwipePreviewRef: MutableRefObject<(dx: number | null, velocityPxPerMs?: number) => void>;
  readonly commitSwipePreviewRef: MutableRefObject<(dx: number, velocityPxPerMs?: number) => void>;
  readonly turnPageRef: MutableRefObject<(dir: 1 | -1, source?: "wheel" | "key" | "ui", surface?: WheelHitSurface) => void>;
  readonly plainTapRef: MutableRefObject<(tap: PlainTapInfo) => void>;
  readonly claimsRepeatTapRef: MutableRefObject<(point: PlainTapPoint) => boolean>;
  readonly onInternalLinkRef: MutableRefObject<(href: string) => void>;
  readonly onBeforeInternalNavigateRef: MutableRefObject<(href: string) => void>;
  readonly onDisplayReadyRef: MutableRefObject<(ticket: RestoreReportTicket | null) => void>;
  readonly onLayoutSettledRef: MutableRefObject<(() => void) | undefined>;
  readonly onSelectionContextMenuRef: MutableRefObject<((payload: SelectionContextPayload | null) => void) | undefined>;
  readonly onPageStateRef: MutableRefObject<(s: ChapterState) => void>;
  readonly onIssuesRef: MutableRefObject<(issues: string[], unresolvedResources?: readonly string[]) => void>;
  readonly onRequestChapterRef: MutableRefObject<(index: number, opts?: { atEnd?: boolean }) => void>;
  readonly onFootnoteRef: MutableRefObject<(payload: FootnotePayload) => void>;
  readonly onFootnoteCloseRef: MutableRefObject<() => void>;
  readonly onExternalLinkRef: MutableRefObject<(url: string) => void>;
  readonly onPreciseNavigationStatusRef: MutableRefObject<
    ((status: { requestId: number; status: PreciseNavigationStatus; exact: boolean }) => void) | undefined
  >;
  readonly onImageActivationRef: MutableRefObject<((image: ImageActivationPayload) => void) | undefined>;
  readonly onRestoreResultRef: MutableRefObject<
    ((result: { chapterPath: string; located: boolean; ticket: RestoreReportTicket | null }) => void) | undefined
  >;
  readonly onUserReadingPositionChangeRef: MutableRefObject<((ticket: RestoreReportTicket | null) => void) | undefined>;
  readonly getOnFlowProgression: () => ((progression: "ltr" | "rtl") => void) | undefined;
  readonly getTextProjectionInput: () => {
    preferences: TextProjectionPreferences | undefined;
    compiled: CompiledTextProjection | null | undefined;
  };
  readonly isActiveSlot: (slot: PaginatorSlot) => boolean;
  readonly isJoinHalf: (slot: PaginatorSlot) => boolean;
  readonly isInputSlot: (slot: PaginatorSlot) => boolean;
  readonly progressionNow: () => "ltr" | "rtl";
  readonly routeWheelTurn: (direction: 1 | -1, surface?: WheelHitSurface) => void;
  readonly reportInternalNavigationSettled: () => void;
  readonly resetAllWheelAccumulators: () => void;
  readonly armChapterTransitionDisplaySettled: () => void;
  readonly approachingChapterEdge: () => boolean;
  readonly fillStale: (slot: PaginatorSlot) => boolean;
  readonly queueAdjacentPreloads: (delayMs?: number) => void;
  readonly clearSeamPrewarm: (opts?: { keepSlotVisible?: PaginatorSlot | null }) => void;
  readonly scheduleSeamPrewarm: () => void;
}

export function createPagedPaginatorFactory(ctx: PagedPaginatorFactoryContext) {
  const setActiveFrameVisual = (frame: LiveReaderFrame): void => {
    ctx.activeFrameRef.current = frame;
    ctx.clearSeamPrewarm({ keepSlotVisible: ctx.activeSlotRef.current });
    for (const slot of ctx.spareSlotsRef.current) slot.paginator?.setMotionWindowForeground?.(false);
    ctx.activeSlotRef.current?.paginator?.setMotionWindowForeground?.(
      !ctx.presentationStandbyRef.current && !ctx.tabSuspendedRef.current && document.visibilityState !== "hidden",
    );
    ctx.frameStageRef.current?.reveal(frame);
    ctx.setActiveFrame(frame);
  };

  const INITIAL_CURL_WARM_CEILING_MS = 900;

  const finishPublishActiveDisplayReady = (options?: { seamless?: boolean }): void => {
    const slot = ctx.activeSlotRef.current;
    const paginator = ctx.paginatorRef.current;
    if (!slot || !paginator || !ctx.isActiveSlot(slot) || slot.spineIndex !== ctx.spineIndexRef.current) return;
    const state = paginator.getStateSnapshot();
    ctx.lastStateRef.current = state.status;
    if (state.status !== "ready") return;
    if (ctx.activeFrameRef.current !== slot.frame) setActiveFrameVisual(slot.frame as LiveReaderFrame);
    if (ctx.visualPaintActive()) {
      const bg = ctx.refreshSurfaceBackgroundCache(slot.iframe);
      ctx.paintHandlesRef.current.get(slot.iframe)?.setSurfaceBackground(bg);
    } else if (!ctx.cachedSurfaceBgRef.current) {
      ctx.refreshSurfaceBackgroundCache(slot.iframe);
    }
    const fill = ctx.fills.index();
    if (fill && ctx.fills.harvest(fill) && ctx.preloadAllowedRef.current && ctx.spareSlotsRef.current.some(ctx.fillStale)) {
      ctx.queueAdjacentPreloads(0);
    }
    ctx.joinsRef.current?.sync();
    const hasNext = slot.spineIndex !== null && nextLinearIndex(ctx.book, slot.spineIndex, 1) >= 0;
    if (state.empty && (hasNext || ctx.autoAdvanceRef.current)) return;
    ctx.lastReadyEmptyRef.current = state.empty;
    if (options?.seamless || ctx.presentationInputRef.current) {
      ctx.chapterTransitionLockedRef.current = false;
      ctx.scrollReverseDirRef.current = 0;
      ctx.scrollReverseLockUntilRef.current = 0;
    } else {
      ctx.armChapterTransitionDisplaySettled();
    }
    ctx.chapterTurn.reveal(ctx.chapterNavigationRef.current, slot.spineIndex);
    ctx.onDisplayReadyRef.current(slot.restoreTicket ?? null);
    const navigation = ctx.chapterNavigationRef.current;
    const queuedTurn = ctx.turnIntentRef.current.markReady(navigation);
    if (!options?.seamless) {
      ctx.resetAllWheelAccumulators();
    }
    ctx.queueAdjacentPreloads(500);
    ctx.scheduleSeamPrewarm();
    ctx.scheduleCurlTextureWarmup();
    if (queuedTurn !== null && !ctx.inputPausedRef.current) {
      queueMicrotask(() => {
        if (
          ctx.chapterNavigationRef.current === navigation &&
          ctx.activeSlotRef.current === slot &&
          !ctx.inputPausedRef.current &&
          ctx.turnIntentRef.current.isReady
        ) {
          ctx.turnPageRef.current(queuedTurn, "ui");
        }
      });
    }
  };

  const publishActiveDisplayReady = (options?: { seamless?: boolean }): void => {
    const slot = ctx.activeSlotRef.current;
    const paginator = ctx.paginatorRef.current;
    if (!slot || !paginator || !ctx.isActiveSlot(slot) || slot.spineIndex !== ctx.spineIndexRef.current) return;
    const state = paginator.getStateSnapshot();
    if (state.status !== "ready") {
      ctx.lastStateRef.current = state.status;
      return;
    }
    // Initial book-open only: pre-compile WebGL2 (curl) + warm the restored page (and immediate
    // neighbor for spread/backward) while the opening veil is still up so the very first gesture
    // never cold-stalls on Frame 1 in Curl, mobile Full-Bleed Hardcover Flip, or Full-Bleed Cover mode.
    const motionMode = ctx.turnMotionRef.current;
    if (
      !ctx.initialCurlWarmDoneRef.current &&
      !ctx.leafSlotRef.current &&
      !options?.seamless &&
      !state.empty &&
      (motionMode === "curl" || motionMode === "flip" || motionMode === "cover") &&
      !ctx.hasPhotoBackgroundRef.current &&
      !ctx.presentationStandbyRef.current &&
      !ctx.tabSuspendedRef.current &&
      typeof createImageBitmap === "function"
    ) {
      ctx.initialCurlWarmDoneRef.current = true;
      const navigation = ctx.chapterNavigationRef.current;
      const controller = new AbortController();
      const timer = setTimeout(() => controller.abort(), INITIAL_CURL_WARM_CEILING_MS);
      const outerDoc = slot.iframe.ownerDocument;
      if (motionMode === "curl") {
        warmCurlRendererPool(outerDoc, {
          width: slot.iframe.clientWidth,
          height: slot.iframe.clientHeight,
          spread: state.effectiveColumns === 2,
        });
      }
      const pagesToWarm: number[] = [paginator.currentPage];
      if (state.effectiveColumns === 2 && paginator.currentPage + 1 < paginator.pageCount) {
        pagesToWarm.push(paginator.currentPage + 1);
      }
      if (paginator.currentPage > 0) pagesToWarm.push(paginator.currentPage - 1);
      void (async () => {
        try {
          for (const pageIndex of pagesToWarm) {
            if (controller.signal.aborted || ctx.chapterNavigationRef.current !== navigation) break;
            const source = paginator.getCurlSource(pageIndex);
            if (!source) continue;
            const warmOptions = {
              signal: controller.signal,
              hasPhotoBackground: ctx.hasPhotoBackgroundRef.current,
              getLatestRevision: () => paginator.getCurlSource(pageIndex)?.paintRevision ?? -1,
            };
            if (motionMode === "curl") {
              await warmCurlPageSource(slot.iframe, source, warmOptions);
            } else {
              await warmFlipPageSource(slot.iframe, source, {
                ...warmOptions,
                spreadSeam: state.effectiveColumns === 2,
                alwaysFullBleed: motionMode === "cover",
              });
            }
          }
        } catch {
          // Bounded best-effort warm; never block opening.
        } finally {
          clearTimeout(timer);
          if (ctx.chapterNavigationRef.current === navigation && ctx.activeSlotRef.current === slot && slot.ready) {
            finishPublishActiveDisplayReady(options);
          }
        }
      })();
      return;
    }
    finishPublishActiveDisplayReady(options);
  };

  const buildPaginator = (slot: PaginatorSlot, background = false): ChapterPaginator => {
    slot.renderSettings = ctx.latestRenderSettingsRef.current;
    const paginator = new ChapterPaginator({
      ...chapterPaginatorDefaults(ctx.book, slot.iframe, ctx.server, slot.renderSettings),
      backgroundIdleGate: background ? ctx.idleGate : null,
      onState: (state) => {
        slot.state = state;
        if (state.status !== "ready") slot.ready = false;
        if (state.status === "ready" && !state.transient) ctx.joinsRef.current?.settled(slot, state.currentPage);
        if (!ctx.isActiveSlot(slot) || slot.spineIndex !== ctx.spineIndexRef.current) return;
        ctx.lastStateRef.current = state.status;
        if (state.status === "loading" || state.status === "measuring") {
          ctx.turnIntentRef.current.markLoading();
          ctx.lastReadyEmptyRef.current = false;
        } else if (state.status === "error") {
          ctx.turnIntentRef.current.reset();
          ctx.lastReadyEmptyRef.current = false;
          if (ctx.activeFrameRef.current !== slot.frame) setActiveFrameVisual(slot.frame as LiveReaderFrame);
        } else {
          ctx.lastReadyEmptyRef.current = state.empty;
        }
        if (state.status === "ready" && !state.transient) {
          ctx.idleGate.endHold(ctx.gateKeys.transientHoldKey);
          ctx.idleGate.syncExternalBusy();
          if (slot.ready && ctx.preloadAllowedRef.current && ctx.approachingChapterEdge()) {
            ctx.queueAdjacentPreloads();
            ctx.scheduleSeamPrewarm();
          } else {
            ctx.clearSeamPrewarm();
          }
          ctx.joinsRef.current?.sync();
          ctx.refreshRibbonsRef.current();
          if (slot.ready) ctx.scheduleCurlTextureWarmup();
        } else {
          if (state.status === "ready" && state.transient) ctx.idleGate.beginHold(ctx.gateKeys.transientHoldKey);
          else ctx.idleGate.endHold(ctx.gateKeys.transientHoldKey, { cooldown: false });
          ctx.markRibbonMotion();
          ctx.joinsRef.current?.suspendInput();
        }
        ctx.onPageStateRef.current(state);
        if (state.status === "ready") ctx.getOnFlowProgression()?.(paginator.pageProgression);
        if (state.status !== "ready" || !state.empty || ctx.autoAdvanceRef.current) return;
        const next = nextLinearIndex(ctx.book, ctx.spineIndexRef.current, 1);
        if (next >= 0) {
          ctx.autoAdvanceRef.current = true;
          ctx.turnIntentRef.current.markLoading();
          ctx.chapterTurn.redirect(ctx.chapterNavigationRef.current, next);
          ctx.onRequestChapterRef.current(next);
        }
      },
      onIssues: (issues, unresolvedResources) => {
        if (ctx.isActiveSlot(slot)) ctx.onIssuesRef.current(issues, unresolvedResources);
      },
      onNavigate: (href) => {
        if (ctx.isInputSlot(slot)) ctx.onInternalLinkRef.current(href);
      },
      onBeforeInternalNavigate: (href) => {
        if (ctx.isInputSlot(slot)) ctx.onBeforeInternalNavigateRef.current(href);
      },
      onInternalNavigationSettled: () => {
        if (ctx.isActiveSlot(slot)) ctx.reportInternalNavigationSettled();
        else if (ctx.isJoinHalf(slot)) ctx.wheelTurnLimiter.reset();
      },
      onWheelNavigate: (dir) => {
        if (!ctx.isInputSlot(slot)) return;
        traceHandoff?.({ event: "wheel", chapter: ctx.spineIndexRef.current, surface: "iframe", direction: dir });
        ctx.routeWheelTurn(dir, "iframe");
      },
      onKeyNavigate: (dir, key) => {
        if (!ctx.isInputSlot(slot) || ctx.inputPausedRef.current) return;
        ctx.turnPageRef.current(arrowKeyDirection(dir, key, ctx.progressionNow()), "key");
      },
      onFootnote: (payload) => {
        if (!ctx.isInputSlot(slot)) return;
        ctx.uiOwnerRef.current = slot;
        const main = ctx.readerContainerRef.current;
        ctx.onFootnoteRef.current(main
          ? { ...payload, rect: iframeRectToHost(payload.rect, slot.iframe, main) }
          : payload);
      },
      onFootnoteClose: () => {
        if (ctx.isInputSlot(slot)) ctx.onFootnoteCloseRef.current();
      },
      onExternalLink: (url) => {
        if (ctx.isInputSlot(slot)) ctx.onExternalLinkRef.current(url);
      },
      onDisplayReady: () => {
        if (slot.paginator !== paginator) return;
        slot.ready = true;
        slot.state = paginator.getStateSnapshot();
        if (ctx.isActiveSlot(slot)) publishActiveDisplayReady();
      },
      onSelectionContextMenu: (payload) => {
        if (!ctx.isInputSlot(slot)) return;
        if (payload) ctx.uiOwnerRef.current = slot;
        if (!payload) {
          ctx.onSelectionContextMenuRef.current?.(null);
          return;
        }
        ctx.onSelectionContextMenuRef.current?.(mapSelectionPayloadToHost(payload, slot.iframe));
      },
      onPreciseNavigationStatus: (status) => {
        if (ctx.isActiveSlot(slot)) ctx.onPreciseNavigationStatusRef.current?.(status);
      },
      onImageActivation: (image) => {
        if (ctx.isInputSlot(slot)) ctx.onImageActivationRef.current?.(image);
      },
      externalScroll: undefined,
      pagedSwipe: {
        onPointerHint: (anchor, current) => ctx.joinsRef.current?.setPointerHint(anchor, current),
        onNext: () => ctx.turnPageRef.current(pageAxisSign(ctx.progressionNow()), "ui"),
        onPrev: () => ctx.turnPageRef.current((-pageAxisSign(ctx.progressionNow())) as 1 | -1, "ui"),
        shouldIgnore: () =>
          !(ctx.isInputSlot(slot) || ctx.swipeSlotRef.current === slot) ||
          ctx.inputPausedRef.current ||
          ctx.latestRenderSettingsRef.current.readingMode === "scroll" ||
          slot.state.status !== "ready",
        onPreview: (dx, velocityPxPerMs) => {
          if (ctx.isInputSlot(slot) || ctx.swipeSlotRef.current === slot) ctx.updateSwipePreviewRef.current(dx, velocityPxPerMs);
        },
        onCommitPreview: (dx, velocityPxPerMs) => {
          if (ctx.isInputSlot(slot) || ctx.swipeSlotRef.current === slot) ctx.commitSwipePreviewRef.current(dx, velocityPxPerMs);
        },
        onGestureStart: () => {
          ctx.swipeSlotRef.current = ctx.isInputSlot(slot) ? slot : null;
          if (!ctx.swipeSlotRef.current) return;
          ctx.idleGate.noteInput();
          if (!slot.paginator?.pageMotionAvailable) ctx.slideAnimRef.current?.finish();
        },
      },
      onPlainTap: (tap) => {
        if (ctx.isInputSlot(slot) && !ctx.inputPausedRef.current && slot.state.status === "ready") {
          const rect = slot.iframe.getBoundingClientRect();
          ctx.plainTapRef.current({ ...tap, clientX: tap.clientX + rect.left, clientY: tap.clientY + rect.top });
        }
      },
      shouldIgnorePlainTap: () => !ctx.isInputSlot(slot) || ctx.inputPausedRef.current || slot.state.status !== "ready",
    });
    paginator.setEndText(ctx.endTextRef.current);
    slot.paginator = paginator;
    if (background && ctx.presentationHandoffRef.current) paginator.setBackgroundHandoff?.(true);
    paginator.setLeafSlot?.(ctx.leafSlotRef.current);
    paginator.setPlainTapRepeatClaim?.((point) => {
      const rect = slot.iframe.getBoundingClientRect();
      return ctx.claimsRepeatTapRef.current({ clientX: point.clientX + rect.left, clientY: point.clientY + rect.top });
    });
    paginator.setMotionWindowForeground?.(false);
    const projection = ctx.getTextProjectionInput();
    paginator.setTextProjectionPreferences?.(
      projection.preferences ?? DEFAULT_TEXT_PROJECTION_PREFERENCES,
      projection.compiled ?? null,
    );
    paginator.setSnapshotBlocked?.(ctx.isSnapshotBlocked());
    paginator.setHasPhotoBackground?.(ctx.hasPhotoBackgroundRef.current);
    paginator.setTurnMotion?.(ctx.turnMotionRef.current);
    paginator.setLayoutSettledHandler?.(() => {
      if (slot.ready && ctx.isActiveSlot(slot) && slot.spineIndex === ctx.spineIndexRef.current) {
        ctx.onLayoutSettledRef.current?.();
      }
    });
    paginator.setPageMotionChapterHandler?.((direction) => {
      if (ctx.isActiveSlot(slot)) ctx.turnPageRef.current(direction, "ui");
    });
    paginator.setRestoreResultHandler?.((result) => {
      if (ctx.isActiveSlot(slot) && slot.path) {
        ctx.onRestoreResultRef.current?.({
          chapterPath: slot.path,
          located: result.located,
          ticket: result.ticket,
        });
      }
    });
    paginator.setUserCommitHandler?.(() => {
      if (ctx.isActiveSlot(slot)) ctx.onUserReadingPositionChangeRef.current?.(slot.restoreTicket ?? null);
    });
    return paginator;
  };

  return {
    setActiveFrameVisual,
    publishActiveDisplayReady,
    buildPaginator,
  };
}
