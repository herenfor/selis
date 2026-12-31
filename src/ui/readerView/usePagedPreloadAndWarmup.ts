import { useEffect, useRef, useState, type MutableRefObject, type RefObject } from "react";
import type { Book } from "../../core/types";
import { nextLinearIndex, spineItemPath } from "../../core/book";
import type { ChapterPaginator, ChapterState, ReaderNoteForPaginator, TurnMotionMode } from "../../render/paginator";
import { warmFlipPageSource } from "../../render/bookFlipFullBleed";
import { warmCurlPageSource } from "../../render/readerViewportSnapshot";
import type { SpreadLeafSlot } from "../../render/pagedSpread";
import type { ResourceServer } from "../../render/resources";
import type { ReaderSettings } from "../../render/settings";
import type { ReaderPaintHandle } from "../../render/visual/readerVisualPaint";
import {
  type InteractionIdleGate,
  type PreparationContext,
} from "../../features/reader-runtime/interactionIdleGate";
import { interactionBusy, onInteractionBusyChange } from "../../platform/cloudSyncActivity";
import {
  adoptNavigationCommand,
  navigationFallbackPage,
  navigationFragment,
  navigationReadingAnchor,
  type ChapterNavigationCommand,
} from "../../features/reader-navigation/navigationCommand";
import type { ChapterFillCoordinator, PaginatorSlot } from "../chapterFillCoordinator";
import type { ChapterTrack } from "../chapterTrack";
import type { JoinedSpreads } from "../joinedSpreads";
import type { ChapterTurn } from "../chapterTurn";
import { ChapterPreloadSchedule } from "../chapterPreloadSchedule";
import { ReadingWarmupPlan, backgroundPreparation } from "../readerWarmup";
import type { TurnIntentBuffer } from "../turnIntent";
import type { WheelHitSurface } from "../handoffTrace";
import {
  LIVE_READER_FRAMES,
  linearSpineIndices,
  readerSurfaceBackground,
  sameLayoutSettings,
  sameRenderingSettings,
  type LiveReaderFrame,
  type PagedGateKeys,
  type ReaderFrame,
  type SeamSessionEntry,
} from "./types";

export interface UsePagedPreloadAndWarmupOptions {
  readonly book: Book;
  readonly server: ResourceServer;
  readonly settings: ReaderSettings;
  readonly notes: ReaderNoteForPaginator[];
  readonly navigation: ChapterNavigationCommand;
  readonly seamTargetEligible: ((spineIndex: number) => boolean) | undefined;
  readonly onFlowProgression: ((progression: "ltr" | "rtl") => void) | undefined;
  readonly isStandbyLayer: boolean;
  readonly isTabSuspended: boolean;
  readonly isOverlayInputPaused: boolean;
  readonly localIdleGate: InteractionIdleGate | null;
  readonly idleGate: InteractionIdleGate;
  readonly gateKeys: PagedGateKeys;
  readonly warmupIframeRef: RefObject<HTMLIFrameElement>;
  readonly secondaryIframeRef: RefObject<HTMLIFrameElement>;
  readonly tertiaryIframeRef: RefObject<HTMLIFrameElement>;
  readonly quaternaryIframeRef: RefObject<HTMLIFrameElement>;
  readonly quinaryIframeRef: RefObject<HTMLIFrameElement>;
  readonly iframeForFrame: (frame: ReaderFrame) => HTMLIFrameElement | null;
  readonly activeSlotRef: MutableRefObject<PaginatorSlot | null>;
  readonly spareSlotsRef: MutableRefObject<PaginatorSlot[]>;
  readonly paginatorRef: MutableRefObject<ChapterPaginator | null>;
  readonly activeIframeRef: MutableRefObject<HTMLIFrameElement | null>;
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
  readonly turnMotionRef: MutableRefObject<TurnMotionMode>;
  readonly hasPhotoBackgroundRef: MutableRefObject<boolean>;
  readonly leafSlotRef?: MutableRefObject<SpreadLeafSlot | undefined>;
  readonly preloadAllowedRef: MutableRefObject<boolean>;
  readonly livePreviewRef: MutableRefObject<boolean>;
  readonly tabSuspendedRef: MutableRefObject<boolean>;
  readonly presentationStandbyRef: MutableRefObject<boolean>;
  readonly standbyThroughRef: MutableRefObject<number | null>;
  readonly sparesStaleFromPreviewRef: MutableRefObject<boolean>;
  readonly chapterFillKindRef: MutableRefObject<((spineIndex: number) => "ordinary" | "isolated" | undefined) | undefined>;
  readonly resolveChapterFillKindRef: MutableRefObject<
    ((spineIndex: number, signal: AbortSignal) => Promise<"ordinary" | "isolated">) | undefined
  >;
  readonly seamRef: MutableRefObject<SeamSessionEntry | null>;
  readonly trackRevealRef: MutableRefObject<PaginatorSlot[]>;
  readonly seamReplayRef: MutableRefObject<{
    timer: ReturnType<typeof setTimeout>;
    slot: PaginatorSlot;
    navigation: number;
  } | null>;
  readonly fills: ChapterFillCoordinator;
  readonly chapterTrack: ChapterTrack;
  readonly joinsRef: MutableRefObject<JoinedSpreads | null>;
  readonly chapterTurn: ChapterTurn;
  readonly paintHandlesRef: MutableRefObject<Map<HTMLIFrameElement, ReaderPaintHandle>>;
  readonly visualPaintActive: () => boolean;
  readonly refreshSurfaceBackgroundCache: (surface: HTMLIFrameElement | null) => string | null;
  readonly refreshRibbonsRef: MutableRefObject<() => void>;
  readonly updateSwipePreviewRef: MutableRefObject<(dx: number | null, velocityPxPerMs?: number) => void>;
  readonly turnPageRef: MutableRefObject<(dir: 1 | -1, source?: "wheel" | "key" | "ui", surface?: WheelHitSurface) => void>;
  readonly onPageStateRef: MutableRefObject<(s: ChapterState) => void>;
  readonly onVisibleTargetsChangeRef: MutableRefObject<(() => void) | undefined>;
  readonly onRequestChapterRef: MutableRefObject<(index: number, opts?: { atEnd?: boolean }) => void>;
  readonly buildPaginatorRef: MutableRefObject<(slot: PaginatorSlot, background?: boolean) => ChapterPaginator>;
  readonly setActiveFrameVisualRef: MutableRefObject<(frame: LiveReaderFrame) => void>;
  readonly publishActiveDisplayReadyRef: MutableRefObject<(options?: { seamless?: boolean }) => void>;
  readonly triggerChapterTransitionWheelLock: () => void;
  readonly seamOpsRef: MutableRefObject<{
    clearSeamPrewarm: (opts?: { keepSlotVisible?: PaginatorSlot | null }) => void;
    scheduleSeamPrewarm: () => void;
    abortSeam: () => void;
    cancelSeam: () => void;
  } | null>;
}

const INTRA_TEXTURE_WARM_DELAY_MS = 40;
/** Chapters larger than this cap curl/flip/cover lookahead warmup to adjacent ±1 pages. */
const HUGE_WARMUP_PAGE_THRESHOLD = 30;
/** Departing chapters exceeding these bounds are disposed immediately instead of retained as spare iframes. */
const HUGE_SPARE_PAGE_THRESHOLD = 40;
const HUGE_SPARE_DOM_NODE_THRESHOLD = 1200;

function isHugeDepartingChapter(slot: PaginatorSlot): boolean {
  try {
    const doc = slot.iframe?.contentDocument;
    const body = doc?.body;
    if (!body || typeof body.getElementsByTagName !== "function") return false;
    const elementCount = body.getElementsByTagName("*").length;
    if (elementCount > HUGE_SPARE_DOM_NODE_THRESHOLD) return true;
    const pageCount = slot.paginator?.pageCount ?? (slot.state.status === "ready" ? slot.state.pageCount : 0);
    return pageCount > HUGE_SPARE_PAGE_THRESHOLD && elementCount > 0;
  } catch {
    return false;
  }
}

export function usePagedPreloadAndWarmup(opts: UsePagedPreloadAndWarmupOptions) {
  const {
    book,
    server,
    isStandbyLayer,
    isTabSuspended,
    isOverlayInputPaused,
    localIdleGate,
    idleGate,
    gateKeys,
  } = opts;

  const preloadGenerationRef = useRef(0);
  const backgroundPausedRef = useRef(typeof document !== "undefined" && document.visibilityState === "hidden");
  const overlayInputPausedRef = useRef(isOverlayInputPaused);
  overlayInputPausedRef.current = isOverlayInputPaused;
  const [preloadSchedule] = useState(() => new ChapterPreloadSchedule(idleGate, gateKeys.preloadTaskKey));
  const preloadDispatchRef = useRef<AbortController | null>(null);
  const preloadInFlightSlotRef = useRef<PaginatorSlot | null>(null);
  const failedPreloadsRef = useRef(new Set<string>());
  const warmupPlanRef = useRef<ReadingWarmupPlan | null>(null);
  const warmupGenerationRef = useRef(0);
  const warmupAbortRef = useRef<AbortController | null>(null);
  const warmupRunningRef = useRef(false);
  const warmupSlotRef = useRef<PaginatorSlot | null>(null);
  const curlWarmAbortRef = useRef<AbortController | null>(null);
  const curlWarmRunningRef = useRef(false);
  const curlWarmDirtyRef = useRef(false);

  const abortCurlWarmup = (): void => {
    idleGate.cancel(gateKeys.curlWarmTaskKey);
    const controller = curlWarmAbortRef.current;
    curlWarmAbortRef.current = null;
    controller?.abort();
    curlWarmRunningRef.current = false;
    curlWarmDirtyRef.current = false;
  };

  const canWarmCurlTextures = (): boolean =>
    typeof createImageBitmap === "function" &&
    !opts.leafSlotRef?.current &&
    !backgroundHeld() &&
    !overlayInputPausedRef.current &&
    !idleGate.isHeld(gateKeys.inputPausedHoldKey) &&
    !opts.presentationStandbyRef.current &&
    !opts.tabSuspendedRef.current &&
    (opts.turnMotionRef.current === "curl" || opts.turnMotionRef.current === "flip" || opts.turnMotionRef.current === "cover") &&
    !opts.hasPhotoBackgroundRef.current &&
    !server.mediaCacheBudgetExceeded;

  const runCurlTextureWarmup = (): void => {
    if (!canWarmCurlTextures()) return;
    if (curlWarmRunningRef.current) {
      curlWarmDirtyRef.current = true;
      return;
    }
    if (idleGate.isBusy()) {
      scheduleCurlTextureWarmup();
      return;
    }
    const active = opts.activeSlotRef.current;
    if (!active?.paginator || active.spineIndex === null || !active.ready || active.state.status !== "ready") return;

    const candidates: Array<{ slot: PaginatorSlot; pageIndex: number }> = [];
    const curPage = active.paginator.currentPage;
    const totalPages = active.paginator.pageCount;
    const isSpread = active.state.effectiveColumns === 2;
    const motionMode = opts.turnMotionRef.current;
    const dir: 1 | -1 = preloadSchedule.direction === -1 ? -1 : 1;
    const activeSpine = active.spineIndex;
    const pushActivePage = (pageIndex: number): void => {
      if (pageIndex >= 0 && pageIndex < totalPages) {
        candidates.push({ slot: active, pageIndex });
      }
    };
    const pushReadySpare = (spineIdx: number): void => {
      if (spineIdx < 0 || spineIdx === activeSpine) return;
      const spare = opts.spareSlotsRef.current.find(
        (slot) =>
          slot.spineIndex === spineIdx &&
          slot.ready &&
          slot.paginator?.isDisplayReady &&
          slot.state.status === "ready" &&
          sameRenderingSettings(slot.renderSettings, opts.latestRenderSettingsRef.current),
      );
      if (!spare?.paginator) return;
      const edgePage = spineIdx > activeSpine ? 0 : Math.max(0, spare.paginator.pageCount - 1);
      candidates.push({ slot: spare, pageIndex: edgePage });
    };

    // Proactively warm in active reading direction; on huge chapters (> 30 pages)
    // cap lookahead to adjacent ±1 pages so rapid turns and overlay panels never
    // compete with 4 concurrent background rasterizations.
    if (totalPages > HUGE_WARMUP_PAGE_THRESHOLD) {
      pushActivePage(curPage + dir);
      pushActivePage(curPage - dir);
    } else {
      if (isSpread || motionMode === "curl" || motionMode === "cover") pushActivePage(curPage);
      pushActivePage(curPage + dir);
      pushActivePage(curPage + 2 * dir);
      pushActivePage(curPage - dir);
    }
    const nearForwardBoundary = totalPages > 0 && curPage >= totalPages - 2;
    const nearBackwardBoundary = totalPages > 0 && curPage <= 1;
    if (dir === 1) {
      if (nearForwardBoundary) pushReadySpare(nextLinearIndex(book, activeSpine, 1));
      if (nearBackwardBoundary) pushReadySpare(nextLinearIndex(book, activeSpine, -1));
    } else {
      if (nearBackwardBoundary) pushReadySpare(nextLinearIndex(book, activeSpine, -1));
      if (nearForwardBoundary) pushReadySpare(nextLinearIndex(book, activeSpine, 1));
    }
    if (candidates.length === 0) return;

    const controller = new AbortController();
    curlWarmAbortRef.current?.abort();
    curlWarmAbortRef.current = controller;
    curlWarmRunningRef.current = true;
    const unsubscribeYield = idleGate.subscribeYield(() => {
      controller.abort();
      if (curlWarmAbortRef.current === controller) curlWarmAbortRef.current = null;
      curlWarmRunningRef.current = false;
      if (canWarmCurlTextures()) scheduleCurlTextureWarmup();
    });

    void (async () => {
      try {
        for (const { slot, pageIndex } of candidates) {
          if (controller.signal.aborted || idleGate.isBusy() || !canWarmCurlTextures()) return;
          const paginator = slot.paginator;
          if (!paginator || !slot.ready || !paginator.isDisplayReady) continue;
          const source = paginator.getCurlSource(pageIndex);
          if (!source) continue;
          const warmOptions = {
            signal: controller.signal,
            hasPhotoBackground: opts.hasPhotoBackgroundRef.current,
            getLatestRevision: () => paginator.getCurlSource(pageIndex)?.paintRevision ?? -1,
          };
          if (opts.turnMotionRef.current === "flip" || opts.turnMotionRef.current === "cover") {
            await warmFlipPageSource(slot.iframe, source, {
              ...warmOptions,
              spreadSeam: isSpread,
              alwaysFullBleed: opts.turnMotionRef.current === "cover",
            });
          } else {
            await warmCurlPageSource(slot.iframe, source, warmOptions);
          }
        }
      } catch {
        // Best-effort off-frame GPU warmup; transient failures leave fallback intact.
      } finally {
        unsubscribeYield();
        if (curlWarmAbortRef.current === controller) curlWarmAbortRef.current = null;
        curlWarmRunningRef.current = false;
        if (curlWarmDirtyRef.current && !controller.signal.aborted && canWarmCurlTextures()) {
          curlWarmDirtyRef.current = false;
          scheduleCurlTextureWarmup(INTRA_TEXTURE_WARM_DELAY_MS);
        }
      }
    })();
  };

  function scheduleCurlTextureWarmup(delayMs = INTRA_TEXTURE_WARM_DELAY_MS): void {
    idleGate.cancel(gateKeys.curlWarmTaskKey);
    if (!canWarmCurlTextures()) return;
    idleGate.scheduleWhenIdle(gateKeys.curlWarmTaskKey, runCurlTextureWarmup, {
      delayMs,
      preferIdleCallback: true,
    });
  }

  const backgroundHeld = (): boolean =>
    backgroundPausedRef.current ||
    opts.tabSuspendedRef.current ||
    opts.livePreviewRef.current ||
    idleGate.isHeld(gateKeys.hiddenHoldKey) ||
    idleGate.isHeld(gateKeys.livePreviewHoldKey);

  const cancelPreloadDispatch = (): void => {
    const dispatch = preloadDispatchRef.current;
    preloadDispatchRef.current = null;
    dispatch?.abort();
  };

  const clearPreloadTimer = (): void => {
    preloadSchedule.cancel();
    cancelPreloadDispatch();
  };

  const approachingChapterEdge = (): boolean =>
    opts.latestRenderSettingsRef.current.seamlessChapterTurn === true &&
    preloadSchedule.nearBoundary(opts.activeSlotRef.current?.state);

  const disposeSpareSlot = (slot: PaginatorSlot): void => {
    if (slot.iframe === opts.chapterTurn.retainedOutgoingIframe) return;
    const index = opts.spareSlotsRef.current.indexOf(slot);
    if (index < 0) return;
    opts.chapterTrack.discard(slot);
    if (opts.seamRef.current?.slot === slot) opts.seamOpsRef.current?.abortSeam();
    if (preloadInFlightSlotRef.current === slot) preloadInFlightSlotRef.current = null;
    opts.spareSlotsRef.current.splice(index, 1);
    const joins = opts.joinsRef.current;
    const visible = Boolean(joins?.live(slot));
    joins?.drop(slot);
    if (visible) opts.onVisibleTargetsChangeRef.current?.();
    preloadGenerationRef.current++;
    slot.generation++;
    slot.paginator?.clearSearchHighlight();
    slot.paginator?.dispose();
    slot.paginator = null;
    slot.path = null;
    slot.spineIndex = null;
    slot.ready = false;
  };

  const disposeSpareSlots = (): void => {
    opts.joinsRef.current?.cancelWait();
    opts.seamOpsRef.current?.clearSeamPrewarm();
    opts.sparesStaleFromPreviewRef.current = false;
    abortCurlWarmup();
    clearPreloadTimer();
    for (const slot of [...opts.spareSlotsRef.current]) disposeSpareSlot(slot);
  };

  const liveWindowIndices = (activeIndex: number): number[] => {
    if (server.mediaCacheBudgetExceeded) return [activeIndex];
    return preloadSchedule.indices(book, activeIndex, approachingChapterEdge(), opts.seamTargetEligible);
  };

  const fillStale = (slot: PaginatorSlot): boolean => {
    if (opts.joinsRef.current?.owns(slot)) return false;
    const activeIndex = opts.activeSlotRef.current?.spineIndex;
    return opts.fills.stale(
      slot,
      activeIndex != null &&
        approachingChapterEdge() &&
        slot.spineIndex === nextLinearIndex(book, activeIndex, preloadSchedule.direction),
    );
  };

  const loadNeighbor = async (frame: LiveReaderFrame, index: number, path: string, background: boolean): Promise<void> => {
    const iframe = opts.iframeForFrame(frame);
    const active = opts.activeSlotRef.current?.spineIndex;
    if (!iframe || active == null) return;
    const chapterFill = opts.fills.optionFor(index);
    const slot: PaginatorSlot = {
      frame,
      iframe,
      paginator: null,
      path,
      spineIndex: index,
      state: { status: "loading" },
      ready: false,
      generation: ++preloadGenerationRef.current,
      renderSettings: opts.latestRenderSettingsRef.current,
      restoreTicket: null,
      fillAsked: chapterFill?.leadingBlankColumns,
    };
    opts.spareSlotsRef.current.push(slot);
    if (background) preloadInFlightSlotRef.current = slot;
    const paginator = opts.buildPaginatorRef.current(slot, background);
    const generation = slot.generation;
    const task = (async () => {
      const ready = await paginator.loadAndWaitForDisplay(path, {
        resetPage: true,
        startAtEnd: index < active,
        chapterFill,
      }).catch(() => false);
      if (preloadInFlightSlotRef.current === slot) preloadInFlightSlotRef.current = null;
      if (!opts.spareSlotsRef.current.includes(slot) || slot.generation !== generation || slot.paginator !== paginator) return;
      slot.state = paginator.getStateSnapshot();
      slot.ready = ready && paginator.isDisplayReady;
      if (!slot.ready) {
        failedPreloadsRef.current.add(`${index}:${path}`);
        disposeSpareSlot(slot);
      } else {
        if (!background) paginator.setBackgroundIdleGate?.(idleGate);
        const latest = opts.latestRenderSettingsRef.current;
        if (
          slot.renderSettings.theme !== latest.theme &&
          sameLayoutSettings(slot.renderSettings, latest) &&
          paginator.updateTheme(latest.theme)
        ) {
          slot.renderSettings = { ...slot.renderSettings, theme: latest.theme };
        }
        if (opts.visualPaintActive()) {
          opts.paintHandlesRef.current.get(slot.iframe)?.setSurfaceBackground(readerSurfaceBackground(slot.iframe));
        }
        const fill = opts.fills.index();
        if (fill) opts.fills.record(fill, slot);
        opts.joinsRef.current?.sync();
        if (opts.joinsRef.current?.live(slot)) opts.onVisibleTargetsChangeRef.current?.();
        opts.seamOpsRef.current?.scheduleSeamPrewarm();
        scheduleCurlTextureWarmup();
      }
      queueAdjacentPreloads(150);
    })().finally(() => {
      if (slot.loading === task) slot.loading = undefined;
    });
    slot.loading = task;
    await task;
  };

  /** An imminent shared screen needs the same display gate as a chapter request. */
  const loadJoinNeighbor = async (index: number, existing?: PaginatorSlot): Promise<void> => {
    const path = spineItemPath(book, index);
    if (!path || failedPreloadsRef.current.has(`${index}:${path}`)) return;
    const spares = opts.spareSlotsRef.current;
    const joins = opts.joinsRef.current;
    if (existing?.paginator && !existing.ready) {
      const pending = existing.paginator;
      pending.setBackgroundIdleGate?.(null);
      await (existing.loading ?? pending.waitForDisplayReady());
      if (opts.spareSlotsRef.current.includes(existing)) pending.setBackgroundIdleGate?.(idleGate);
      return;
    }
    if (existing && joins?.owns(existing)) return;
    let frame = LIVE_READER_FRAMES.find(
      (name) => name !== opts.activeSlotRef.current?.frame && !spares.some((s) => s.frame === name),
    );
    const recycle =
      existing ??
      (!frame &&
        spares
          .filter((s) => !joins?.owns(s) && !opts.trackRevealRef.current.includes(s))
          .sort((a, b) => Math.abs(b.spineIndex! - index) - Math.abs(a.spineIndex! - index))[0]);
    if (recycle) {
      frame = recycle.frame as LiveReaderFrame;
      disposeSpareSlot(recycle);
    }
    if (frame) await loadNeighbor(frame, index, path, false);
  };

  const disposeWarmupSlot = (): void => {
    const slot = warmupSlotRef.current;
    warmupSlotRef.current = null;
    if (!slot) return;
    slot.paginator?.dispose();
    slot.paginator = null;
    slot.path = null;
    slot.spineIndex = null;
    slot.ready = false;
  };

  const abortWarmupWork = (): void => {
    warmupGenerationRef.current += 1;
    idleGate.cancel(gateKeys.warmupTaskKey);
    const controller = warmupAbortRef.current;
    warmupAbortRef.current = null;
    controller?.abort();
    warmupPlanRef.current?.interrupt();
    warmupRunningRef.current = false;
    disposeWarmupSlot();
  };

  const resetFullBookWarmup = (): void => {
    failedPreloadsRef.current.clear();
    abortWarmupWork();
    if (opts.preloadAllowedRef.current && opts.latestRenderSettingsRef.current.readingMode !== "scroll") {
      const plan = new ReadingWarmupPlan();
      plan.reset(linearSpineIndices(book));
      warmupPlanRef.current = plan;
    } else {
      warmupPlanRef.current = null;
    }
  };

  const ensureWarmupPlan = (): ReadingWarmupPlan => {
    if (!warmupPlanRef.current) {
      const plan = new ReadingWarmupPlan();
      plan.reset(linearSpineIndices(book));
      warmupPlanRef.current = plan;
    }
    return warmupPlanRef.current;
  };

  const isForegroundPending = (): boolean => {
    const active = opts.activeSlotRef.current;
    return opts.lastStateRef.current !== "ready" || !active?.ready || active.state.status !== "ready";
  };

  const missingLiveWarmup = (): boolean => {
    const active = opts.activeSlotRef.current;
    if (!active?.paginator || active.spineIndex === null) return false;
    for (const index of liveWindowIndices(active.spineIndex)) {
      if (index === active.spineIndex) continue;
      const path = spineItemPath(book, index);
      if (!path) continue;
      const slot = opts.spareSlotsRef.current.find(
        (candidate) => candidate.spineIndex === index && candidate.path === path,
      );
      if (!slot?.ready || !slot.paginator?.isDisplayReady || slot.state.status !== "ready") {
        return !failedPreloadsRef.current.has(`${index}:${path}`);
      }
    }
    return false;
  };

  const residentChapters = (): Set<number> => {
    const resident = new Set<number>();
    const add = (slot: PaginatorSlot | null): void => {
      if (
        slot &&
        slot.spineIndex !== null &&
        slot.ready &&
        slot.paginator?.isDisplayReady &&
        slot.state.status === "ready" &&
        sameRenderingSettings(slot.renderSettings, opts.latestRenderSettingsRef.current)
      ) {
        resident.add(slot.spineIndex);
      }
    };
    add(opts.activeSlotRef.current);
    for (const slot of opts.spareSlotsRef.current) add(slot);
    return resident;
  };

  const resourceOnlyAdjacentChapters = (activeSpineIndex: number): Set<number> => {
    const set = new Set<number>();
    for (const index of liveWindowIndices(activeSpineIndex)) {
      if (index === activeSpineIndex) continue;
      const path = spineItemPath(book, index);
      if (!path) continue;
      if (backgroundPreparation(server.textFor(path)) === "resource-only") {
        set.add(index);
      }
    }
    return set;
  };

  const runFillMeasurement = (): boolean => {
    const index = opts.fills.index();
    const iframe = opts.warmupIframeRef.current;
    const activeSpine = opts.activeSlotRef.current?.spineIndex;
    if (
      !index ||
      !iframe ||
      activeSpine == null ||
      idleGate.isBusy() ||
      isForegroundPending() ||
      server.mediaCacheBudgetExceeded
    ) {
      return false;
    }
    if (opts.fills.harvest(index) && opts.spareSlotsRef.current.some(fillStale)) {
      queueAdjacentPreloads(150);
      return true;
    }
    const kindOf = opts.chapterFillKindRef.current;
    const residentSlot = (chapter: number): PaginatorSlot | null =>
      [opts.activeSlotRef.current, ...opts.spareSlotsRef.current].find((slot) => slot?.spineIndex === chapter) ?? null;
    const resident = residentChapters();
    const tried = opts.fills.tried;
    const skipUnneeded = (candidate: number): boolean =>
      tried.has(candidate) || (resident.has(candidate) && (!kindOf || kindOf(candidate) !== undefined));
    if (index.unmeasuredBeforeCount(activeSpine, skipUnneeded) > 8) return false;
    const chapter = index.nextUnmeasured((candidate) => candidate > activeSpine + 4 || skipUnneeded(candidate));
    if (chapter === null) return false;
    const path = spineItemPath(book, chapter);
    if (!path) {
      tried.add(chapter);
      return false;
    }
    const generation = warmupGenerationRef.current;
    const controller = new AbortController();
    warmupAbortRef.current?.abort();
    warmupAbortRef.current = controller;
    const unsubscribeYield = idleGate.subscribeYield(() => {
      if (generation !== warmupGenerationRef.current) return;
      warmupGenerationRef.current += 1;
      warmupRunningRef.current = false;
      controller.abort();
      disposeWarmupSlot();
      if (opts.preloadAllowedRef.current && opts.latestRenderSettingsRef.current.readingMode !== "scroll" && !backgroundHeld()) {
        scheduleFullBookWarmupDebounced(500);
      }
    });
    const superseded = (): boolean =>
      generation !== warmupGenerationRef.current || controller.signal.aborted || idleGate.isBusy();
    warmupRunningRef.current = true;
    void (async () => {
      let measured = false;
      try {
        const currentKindOf = opts.chapterFillKindRef.current;
        let kind = currentKindOf ? currentKindOf(chapter) : "ordinary";
        if (kind === undefined && opts.resolveChapterFillKindRef.current) {
          kind = await opts.resolveChapterFillKindRef.current(chapter, controller.signal);
        }
        if (superseded()) return;
        if (kind === "isolated") {
          measured = index.record(index.layoutKey, chapter, { contentLeafCount: 0, joinable: false });
          return;
        }
        if (kind !== "ordinary") return;
        const cached = residentSlot(chapter);
        if (cached && opts.fills.record(index, cached)) {
          measured = true;
          return;
        }
        let source = server.textFor(path);
        if (source === undefined) source = await server.readTextFor(path, controller.signal).catch(() => undefined);
        if (superseded() || backgroundPreparation(source) !== "live-layout") return;
        let slot: PaginatorSlot | null = null;
        let paginator: ChapterPaginator | null = null;
        let loadPromise: Promise<boolean> | null = null;
        const prepContext: PreparationContext = {
          signal: controller.signal,
          priority: () => 2,
        };
        await idleGate.preparationLane.run(prepContext, () => {
          if (superseded()) return;
          disposeWarmupSlot();
          slot = {
            frame: "warmup",
            iframe,
            paginator: null,
            path,
            spineIndex: chapter,
            state: { status: "loading" },
            ready: false,
            generation: 0,
            renderSettings: opts.latestRenderSettingsRef.current,
            restoreTicket: null,
          };
          warmupSlotRef.current = slot;
          paginator = opts.buildPaginatorRef.current(slot, true);
          loadPromise = paginator.loadAndWaitForDisplay(path, { resetPage: true, chapterFill: { leadingBlankColumns: 0 } });
        });
        if (!loadPromise || !slot || !paginator || superseded() || warmupSlotRef.current !== slot) return;
        const ready = await loadPromise;
        if (superseded() || warmupSlotRef.current !== slot) return;
        const activePaginator = paginator as ChapterPaginator;
        let leaves = ready && activePaginator.isDisplayReady ? activePaginator.contentLeafLayout : null;
        if (ready && !leaves) {
          await new Promise((resolve) => setTimeout(resolve, 600));
          if (superseded() || warmupSlotRef.current !== slot) return;
          leaves = activePaginator.contentLeafLayout;
        }
        if (leaves) {
          measured = index.record(index.layoutKey, chapter, {
            contentLeafCount: leaves.contentLeafCount,
            joinable: leaves.joinable,
          });
        }
      } catch {
        // Ignore transient classification/load errors; retried on actual chapter visit.
      } finally {
        unsubscribeYield();
        if (warmupAbortRef.current === controller) warmupAbortRef.current = null;
        controller.abort();
        if (generation === warmupGenerationRef.current) {
          if (!measured) tried.add(chapter);
          disposeWarmupSlot();
          warmupRunningRef.current = false;
          const needsSlotRefresh = missingLiveWarmup() || opts.spareSlotsRef.current.some((s) => fillStale(s));
          if (needsSlotRefresh) queueAdjacentPreloads(150);
          else scheduleFullBookWarmupDebounced(1000);
        }
      }
    })();
    return true;
  };

  const scheduleFullBookWarmupDebounced = (delayMs = 500): void => {
    idleGate.cancel(gateKeys.warmupTaskKey);
    if (backgroundHeld()) return;
    if (!opts.preloadAllowedRef.current || opts.latestRenderSettingsRef.current.readingMode === "scroll") {
      resetFullBookWarmup();
      return;
    }
    idleGate.scheduleWhenIdle(gateKeys.warmupTaskKey, runNextFullBookWarmup, {
      delayMs,
      preferIdleCallback: true,
    });
  };

  const runNextFullBookWarmup = (): void => {
    if (backgroundHeld()) return;
    if (!opts.preloadAllowedRef.current || opts.latestRenderSettingsRef.current.readingMode === "scroll") {
      resetFullBookWarmup();
      return;
    }
    if (warmupRunningRef.current) return;
    const active = opts.activeSlotRef.current;
    if (
      !active?.paginator ||
      active.spineIndex === null ||
      !active.ready ||
      active.state.status !== "ready" ||
      !sameRenderingSettings(active.renderSettings, opts.latestRenderSettingsRef.current)
    ) {
      return;
    }
    const userBusy = idleGate.isBusy();
    const foregroundPending = isForegroundPending();
    if (userBusy || foregroundPending) {
      scheduleFullBookWarmupDebounced(500);
      return;
    }
    if (missingLiveWarmup()) {
      scheduleAdjacentPreloads();
      return;
    }
    if (runFillMeasurement()) return;
    const plan = ensureWarmupPlan();
    const resourceOnly = resourceOnlyAdjacentChapters(active.spineIndex);
    const ticket = plan.take(active.spineIndex, residentChapters(), userBusy, foregroundPending, resourceOnly);
    if (!ticket) {
      disposeWarmupSlot();
      return;
    }
    const path = spineItemPath(book, ticket.chapter);
    if (!path || failedPreloadsRef.current.has(`${ticket.chapter}:${path}`)) {
      plan.finish(ticket, false);
      scheduleFullBookWarmupDebounced(150);
      return;
    }
    const prepared = server.textFor(path) !== undefined;
    plan.finish(ticket, prepared);
    if (opts.preloadAllowedRef.current) {
      scheduleFullBookWarmupDebounced(prepared ? 150 : 500);
    } else {
      resetFullBookWarmup();
    }
  };

  const scheduleAdjacentPreloads = (): void => {
    const standbyThrough = opts.presentationStandbyRef.current ? opts.standbyThroughRef.current : null;
    if (opts.presentationStandbyRef.current && standbyThrough === null) return;
    if (backgroundHeld()) return;
    if (opts.latestRenderSettingsRef.current.readingMode === "scroll") {
      disposeSpareSlots();
      resetFullBookWarmup();
      return;
    }
    if (
      !opts.preloadAllowedRef.current ||
      !opts.secondaryIframeRef.current ||
      !opts.tertiaryIframeRef.current ||
      !opts.quaternaryIframeRef.current ||
      !opts.quinaryIframeRef.current
    ) {
      disposeSpareSlots();
      resetFullBookWarmup();
      return;
    }
    if (idleGate.isBusy()) {
      queueAdjacentPreloads(150);
      return;
    }
    const active = opts.activeSlotRef.current;
    if (
      !active?.paginator ||
      active.spineIndex === null ||
      active.spineIndex !== opts.spineIndexRef.current ||
      !active.ready ||
      active.state.status !== "ready" ||
      !sameRenderingSettings(active.renderSettings, opts.latestRenderSettingsRef.current)
    ) {
      return;
    }

    const ownWindow = (indices: number[]): number[] =>
      indices.filter((index) => index === active.spineIndex || !opts.seamTargetEligible || opts.seamTargetEligible(index));
    const wantedIndices =
      standbyThrough === null
        ? ownWindow(liveWindowIndices(active.spineIndex))
        : (() => {
            const out = [active.spineIndex];
            if (server.mediaCacheBudgetExceeded) return out;
            for (
              let at = nextLinearIndex(book, active.spineIndex, 1);
              at >= 0 && at <= standbyThrough && out.length < 3;
              at = nextLinearIndex(book, at, 1)
            ) {
              out.push(at);
            }
            return out;
          })();
    const wantedPaths = new Map<number, string>();
    for (const index of wantedIndices) {
      const path = spineItemPath(book, index);
      if (path) wantedPaths.set(index, path);
    }

    const joins = opts.joinsRef.current;
    const kept = new Set<number>([active.spineIndex]);
    for (const slot of [...opts.spareSlotsRef.current]) {
      if (opts.seamRef.current?.track.includes(slot) || opts.trackRevealRef.current.includes(slot) || joins?.owns(slot)) {
        if (slot.spineIndex !== null) kept.add(slot.spineIndex);
        continue;
      }
      const duplicate = slot.spineIndex !== null && kept.has(slot.spineIndex);
      if (slot.spineIndex !== null && !duplicate) kept.add(slot.spineIndex);
      if (
        duplicate ||
        slot.spineIndex === null ||
        !wantedPaths.has(slot.spineIndex) ||
        slot.path !== wantedPaths.get(slot.spineIndex) ||
        !sameRenderingSettings(slot.renderSettings, opts.latestRenderSettingsRef.current) ||
        fillStale(slot)
      ) {
        disposeSpareSlot(slot);
      }
    }

    if (preloadInFlightSlotRef.current || preloadDispatchRef.current) return;
    const usedFrames = new Set<LiveReaderFrame>([
      active.frame as LiveReaderFrame,
      ...opts.spareSlotsRef.current.map((slot) => slot.frame as LiveReaderFrame),
    ]);
    for (const index of wantedIndices) {
      if (index === active.spineIndex) continue;
      const path = wantedPaths.get(index);
      if (!path || failedPreloadsRef.current.has(`${index}:${path}`)) continue;
      const existing = opts.spareSlotsRef.current.find((slot) => slot.spineIndex === index && slot.path === path);
      if (existing?.paginator) {
        if (existing.ready && existing.paginator.isDisplayReady) continue;
        if (existing.state.status === "loading" || existing.state.status === "measuring") return;
        disposeSpareSlot(existing);
        usedFrames.delete(existing.frame as LiveReaderFrame);
      }
      if (opts.spareSlotsRef.current.length >= LIVE_READER_FRAMES.length - 1) break;
      const frame = LIVE_READER_FRAMES.find((candidate) => !usedFrames.has(candidate));
      if (!frame) break;
      const iframe = opts.iframeForFrame(frame);
      if (!iframe) break;
      const controller = new AbortController();
      preloadDispatchRef.current = controller;
      const dispatchGeneration = preloadGenerationRef.current;
      const context: PreparationContext = {
        signal: controller.signal,
        priority: () => (approachingChapterEdge() ? 1 : 2),
      };
      void idleGate.preparationLane.run(context, () => {
        if (preloadDispatchRef.current === controller) preloadDispatchRef.current = null;
        if (
          controller.signal.aborted ||
          dispatchGeneration !== preloadGenerationRef.current ||
          backgroundHeld() ||
          !opts.preloadAllowedRef.current ||
          opts.latestRenderSettingsRef.current.readingMode === "scroll" ||
          preloadInFlightSlotRef.current
        ) {
          return;
        }
        if (idleGate.isBusy()) {
          queueAdjacentPreloads(150);
          return;
        }
        const currentActive = opts.activeSlotRef.current;
        if (
          !currentActive?.paginator ||
          currentActive.spineIndex === null ||
          currentActive.spineIndex !== opts.spineIndexRef.current ||
          !currentActive.ready ||
          currentActive.state.status !== "ready" ||
          !sameRenderingSettings(currentActive.renderSettings, opts.latestRenderSettingsRef.current)
        ) {
          return;
        }
        if (failedPreloadsRef.current.has(`${index}:${path}`)) return;
        const already = opts.spareSlotsRef.current.find((slot) => slot.spineIndex === index && slot.path === path);
        if (already?.paginator) return;
        const liveUsedFrames = new Set<LiveReaderFrame>([
          currentActive.frame as LiveReaderFrame,
          ...opts.spareSlotsRef.current.map((slot) => slot.frame as LiveReaderFrame),
        ]);
        if (liveUsedFrames.has(frame)) return;
        void loadNeighbor(frame, index, path, true);
      }).catch(() => {
        if (preloadDispatchRef.current === controller) preloadDispatchRef.current = null;
      });
      return;
    }

    if (standbyThrough !== null) return;
    scheduleFullBookWarmupDebounced(500);
  };

  function queueAdjacentPreloads(delayMs = 500): void {
    if (backgroundHeld()) {
      clearPreloadTimer();
      return;
    }
    if (!opts.preloadAllowedRef.current || opts.latestRenderSettingsRef.current.readingMode === "scroll") {
      disposeSpareSlots();
      return;
    }
    preloadSchedule.request(scheduleAdjacentPreloads, delayMs, approachingChapterEdge());
  }

  const pauseBackgroundWarmupForInput = (): void => {
    idleGate.noteInput();
    cancelPreloadDispatch();
    abortCurlWarmup();
    abortWarmupWork();
    if (opts.preloadAllowedRef.current && opts.latestRenderSettingsRef.current.readingMode !== "scroll") {
      queueAdjacentPreloads(500);
    }
    scheduleCurlTextureWarmup();
  };

  const cacheDepartingChapter = (slot: PaginatorSlot): void => {
    slot.paginator?.closeForNavigation();
    slot.paginator?.clearSearchHighlight();
    slot.paginator?.setMotionCompanions?.([]);
    slot.restoreTicket = null;
    if (
      isHugeDepartingChapter(slot) &&
      slot.iframe !== opts.chapterTurn.retainedOutgoingIframe &&
      !opts.joinsRef.current?.owns(slot) &&
      opts.seamRef.current?.slot !== slot
    ) {
      opts.chapterTrack.discard(slot);
      slot.generation++;
      slot.paginator?.dispose();
      slot.paginator = null;
      slot.path = null;
      slot.spineIndex = null;
      slot.ready = false;
      return;
    }
    slot.paginator?.setBackgroundIdleGate?.(idleGate);
    opts.spareSlotsRef.current.push(slot);
  };

  const promotePreparedChapter = (
    path: string,
    targetIndex: number,
    atEnd: boolean,
    options?: { fromTrack?: boolean; explicit?: boolean },
  ): boolean => {
    const current = opts.activeSlotRef.current;
    const next = opts.spareSlotsRef.current.find((slot) => slot.path === path && slot.spineIndex === targetIndex);
    const joins = opts.joinsRef.current;
    const joinLanded = joins?.landed === next;
    const trackLanded =
      next !== undefined &&
      (options?.fromTrack || (opts.seamRef.current?.landed === true && opts.seamRef.current.slot === next));
    if (next && next.paginator && sameLayoutSettings(next.renderSettings, opts.latestRenderSettingsRef.current)) {
      if (next.renderSettings.theme !== opts.latestRenderSettingsRef.current.theme) {
        if (next.paginator.updateTheme(opts.latestRenderSettingsRef.current.theme)) {
          next.renderSettings = { ...next.renderSettings, theme: opts.latestRenderSettingsRef.current.theme };
        }
      }
    }
    if (
      !current ||
      !sameRenderingSettings(current.renderSettings, opts.latestRenderSettingsRef.current) ||
      current.spineIndex === null ||
      current.spineIndex === targetIndex ||
      !next ||
      !sameRenderingSettings(next.renderSettings, opts.latestRenderSettingsRef.current) ||
      !next.paginator ||
      next.paginator.getCurrentPath() !== path ||
      !next.ready ||
      !next.paginator.isDisplayReady ||
      next.state.status !== "ready" ||
      (!joinLanded && !trackLanded && !opts.fills.matches(next))
    ) {
      return false;
    }
    const state = next.paginator.getStateSnapshot();
    if (state.status !== "ready") return false;
    const seamlessHandoff = joinLanded || trackLanded;
    if (options?.explicit && !state.empty) {
      const p = next.paginator;
      const cmdAnchor = navigationReadingAnchor(opts.navigation);
      const cmdFallback = navigationFallbackPage(opts.navigation);
      const cmdFragment = navigationFragment(opts.navigation);
      const initialPage = cmdFallback ?? 0;
      const fallbackPage = Number.isSafeInteger(initialPage) && initialPage >= 0 ? initialPage : null;
      const located =
        (cmdAnchor || fallbackPage !== null) &&
        p.navigateWithinCurrentChapter({
          readingAnchor: cmdAnchor,
          fallbackPage,
        });
      if (!located) p.navigateWithinCurrentChapter({ toStart: true });
      if (cmdFragment) p.jumpToAnchor(cmdFragment);
    }
    next.paginator.setBackgroundIdleGate?.(opts.presentationStandbyRef.current ? idleGate : null);
    opts.spareSlotsRef.current = opts.spareSlotsRef.current.filter((slot) => slot !== next);
    cacheDepartingChapter(current);
    opts.activeSlotRef.current = next;
    opts.paginatorRef.current = next.paginator;
    opts.activeIframeRef.current = next.iframe;
    next.paginator.setNotes(opts.notes);
    opts.autoAdvanceRef.current = false;
    if (!seamlessHandoff) {
      opts.triggerChapterTransitionWheelLock();
      if (opts.latestRenderSettingsRef.current.readingMode === "scroll") {
        opts.scrollReverseDirRef.current = atEnd ? 1 : -1;
        opts.scrollReverseLockUntilRef.current = Date.now() + 250;
      }
      opts.turnIntentRef.current.reset();
    } else {
      opts.chapterTransitionLockedRef.current = false;
      opts.scrollReverseDirRef.current = 0;
      opts.scrollReverseLockUntilRef.current = 0;
    }
    if (seamlessHandoff || options?.explicit) {
      // Already at the final position, either via a landed track or a cached jump.
    } else if (atEnd) {
      if (opts.latestRenderSettingsRef.current.readingMode === "scroll") {
        next.paginator.scrollToEnd();
      } else {
        next.paginator.setPage(Math.max(0, next.paginator.pageCount - 1));
      }
    } else {
      if (opts.latestRenderSettingsRef.current.readingMode === "scroll") {
        next.paginator.scrollToStart();
      } else {
        next.paginator.setPage(0);
      }
    }
    if (!next.state.empty) opts.chapterTurn.reveal(opts.chapterNavigationRef.current, next.spineIndex);
    opts.setActiveFrameVisualRef.current(next.frame as LiveReaderFrame);
    const seam = opts.seamRef.current;
    const seamPending = seam?.slot === next ? seam.pending : null;
    if (seam?.slot === next) opts.seamOpsRef.current?.abortSeam();
    const joinPending = joins ? joins.end() : null;
    if (!joinLanded) joins?.sync();
    if (opts.visualPaintActive()) {
      opts.paintHandlesRef.current.get(next.iframe)?.setSurfaceBackground(opts.refreshSurfaceBackgroundCache(next.iframe));
    }
    const replayDirection = seamPending ?? joinPending;
    if (replayDirection !== null) {
      const navigation = opts.chapterNavigationRef.current;
      const timer = setTimeout(() => {
        const replay = opts.seamReplayRef.current;
        if (replay?.timer !== timer) return;
        opts.seamReplayRef.current = null;
        if (opts.activeSlotRef.current === next && opts.chapterNavigationRef.current === navigation) {
          opts.turnPageRef.current(replayDirection, "ui");
        }
      }, 0);
      opts.seamReplayRef.current = { timer, slot: next, navigation };
    }
    const promotedState = next.paginator.getStateSnapshot();
    if (promotedState.status !== "ready") return false;
    next.state = promotedState;
    opts.lastStateRef.current = promotedState.status;
    opts.lastReadyEmptyRef.current = promotedState.empty;
    opts.onPageStateRef.current(promotedState);
    if (options?.explicit) opts.onFlowProgression?.(next.paginator.pageProgression);
    opts.refreshRibbonsRef.current();
    if (promotedState.empty && next.spineIndex !== null) {
      const nextIndex = nextLinearIndex(book, next.spineIndex, 1);
      if (nextIndex >= 0) {
        opts.autoAdvanceRef.current = true;
        opts.turnIntentRef.current.markLoading();
        opts.chapterTurn.redirect(opts.chapterNavigationRef.current, nextIndex);
        opts.onRequestChapterRef.current(nextIndex);
        return true;
      }
    }
    opts.publishActiveDisplayReadyRef.current({ seamless: seamlessHandoff });
    return true;
  };

  useEffect(() => {
    idleGate.setHold(gateKeys.inputPausedHoldKey, isOverlayInputPaused);
    if (isOverlayInputPaused) {
      abortCurlWarmup();
    } else if (canWarmCurlTextures()) {
      scheduleCurlTextureWarmup();
    }
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [idleGate, gateKeys.inputPausedHoldKey, isOverlayInputPaused]);

  useEffect(() => {
    if (!isStandbyLayer && !isTabSuspended) return;
    for (const key of [
      gateKeys.transientHoldKey,
      gateKeys.hostGestureHoldKey,
      gateKeys.swipePreviewHoldKey,
      gateKeys.slideHoldKey,
      gateKeys.seamHoldKey,
      gateKeys.joinHoldKey,
      gateKeys.chapterTurnHoldKey,
      gateKeys.turnAnimHoldKey,
    ]) {
      idleGate.endHold(key, { cooldown: false });
    }
  }, [idleGate, isStandbyLayer, isTabSuspended, gateKeys]);

  useEffect(() => {
    idleGate.setBusyProbe(
      gateKeys.motionProbeKey,
      () =>
        !opts.presentationStandbyRef.current &&
        !opts.tabSuspendedRef.current &&
        opts.paginatorRef.current?.pageMotionIdle === false,
    );
    let unsubscribeActivity: (() => void) | null = null;
    if (localIdleGate) {
      idleGate.setHold(gateKeys.activityHoldKey, interactionBusy(), { cooldown: false });
      unsubscribeActivity = onInteractionBusyChange((busy) => {
        idleGate.setHold(gateKeys.activityHoldKey, busy);
      });
    }
    return () => {
      cancelPreloadDispatch();
      abortCurlWarmup();
      idleGate.cancel(gateKeys.preloadTaskKey);
      idleGate.cancel(gateKeys.warmupTaskKey);
      idleGate.cancel(gateKeys.prewarmTaskKey);
      idleGate.cancel(gateKeys.curlWarmTaskKey);
      idleGate.setBusyProbe(gateKeys.motionProbeKey, null);
      unsubscribeActivity?.();
      for (const key of [
        gateKeys.activityHoldKey,
        gateKeys.hiddenHoldKey,
        gateKeys.livePreviewHoldKey,
        gateKeys.inputPausedHoldKey,
        gateKeys.transientHoldKey,
        gateKeys.hostGestureHoldKey,
        gateKeys.swipePreviewHoldKey,
        gateKeys.slideHoldKey,
        gateKeys.seamHoldKey,
        gateKeys.joinHoldKey,
        gateKeys.chapterTurnHoldKey,
        gateKeys.turnAnimHoldKey,
      ]) {
        idleGate.endHold(key, { cooldown: false });
      }
    };
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [idleGate, localIdleGate, gateKeys]);

  useEffect(() => {
    const syncBackgroundPreparation = (): void => {
      if (document.visibilityState === "hidden") {
        opts.seamOpsRef.current?.clearSeamPrewarm();
        opts.activeSlotRef.current?.paginator?.setMotionWindowForeground?.(false);
        backgroundPausedRef.current = true;
        idleGate.beginHold(gateKeys.hiddenHoldKey);
        clearPreloadTimer();
        abortCurlWarmup();
        const pendingPreload = preloadInFlightSlotRef.current;
        if (pendingPreload) disposeSpareSlot(pendingPreload);
        abortWarmupWork();
        return;
      }
      idleGate.endHold(gateKeys.hiddenHoldKey, { cooldown: false });
      if (!backgroundPausedRef.current) return;
      backgroundPausedRef.current = false;
      if (opts.tabSuspendedRef.current) return;
      opts.activeSlotRef.current?.paginator?.setMotionWindowForeground?.(!opts.presentationStandbyRef.current);
      if (opts.preloadAllowedRef.current) queueAdjacentPreloads(250);
      scheduleCurlTextureWarmup();
    };
    document.addEventListener("visibilitychange", syncBackgroundPreparation);
    syncBackgroundPreparation();
    return () => document.removeEventListener("visibilitychange", syncBackgroundPreparation);
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, []);

  useEffect(() => {
    if (isTabSuspended) {
      opts.seamOpsRef.current?.clearSeamPrewarm();
      opts.activeSlotRef.current?.paginator?.setMotionWindowForeground?.(false);
      opts.updateSwipePreviewRef.current(null);
      opts.seamOpsRef.current?.cancelSeam();
      clearPreloadTimer();
      abortCurlWarmup();
      abortWarmupWork();
      disposeSpareSlots();
      return;
    }
    if (document.visibilityState === "hidden") return;
    opts.activeSlotRef.current?.paginator?.setMotionWindowForeground?.(!opts.presentationStandbyRef.current);
    if (opts.preloadAllowedRef.current && !opts.presentationStandbyRef.current) {
      queueAdjacentPreloads(250);
    }
    scheduleCurlTextureWarmup();
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [isTabSuspended]);

  return {
    preloadSchedule,
    preloadInFlightSlotRef,
    warmupSlotRef,
    backgroundHeld,
    approachingChapterEdge,
    clearPreloadTimer,
    liveWindowIndices,
    fillStale,
    missingLiveWarmup,
    loadJoinNeighbor,
    disposeSpareSlot,
    disposeSpareSlots,
    resetFullBookWarmup,
    abortWarmupWork,
    queueAdjacentPreloads,
    scheduleCurlTextureWarmup,
    pauseBackgroundWarmupForInput,
    cacheDepartingChapter,
    promotePreparedChapter,
    adoptNavigationCommand,
  };
}
