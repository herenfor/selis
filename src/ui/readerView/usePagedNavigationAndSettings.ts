import { useEffect, useLayoutEffect, useRef, type MutableRefObject, type RefObject } from "react";
import { spineItemPath } from "../../core/book";
import type { ChapterPaginator, ChapterState, ReaderEndText, TurnMotionMode } from "../../render/paginator";
import type { ReaderSettings } from "../../render/settings";
import { textProjectionVersion } from "../../render/textProjection/compile";
import { DEFAULT_TEXT_PROJECTION_PREFERENCES } from "../../render/textProjection/types";
import type { ReaderPaintHandle } from "../../render/visual/readerVisualPaint";
import { classifySettingsUpdate } from "../../features/reader-chrome/settingsUpdatePolicy";
import {
  adoptNavigationCommand,
  beginNavigationCommand,
  createNavigationCommandTracker,
  navigationFallbackPage,
  navigationFragment,
  navigationPreciseTarget,
  navigationReadingAnchor,
} from "../../features/reader-navigation/navigationCommand";
import type { InteractionIdleGate } from "../../features/reader-runtime/interactionIdleGate";
import { observePagedReaderResize } from "../pagedReaderResize";
import { PagedLayoutTransactionCoordinator } from "../pagedLayoutTransaction";
import { createLatestReloadRunner, createSettingsReloadDebouncer } from "../settingsReload";
import type { ChapterFillCoordinator, PaginatorSlot } from "../chapterFillCoordinator";
import type { ChapterTurn } from "../chapterTurn";
import type { JoinedSpreads } from "../joinedSpreads";
import type { ChapterPreloadSchedule } from "../chapterPreloadSchedule";
import type { TurnIntentBuffer, WheelTurnAccumulator, WheelTurnRateLimiter } from "../turnIntent";
import { uiText } from "../localization/UiLanguageProvider";
import {
  LIVE_READER_FRAMES,
  effectiveReaderSettings,
  readerSurfaceBackground,
  sameLayoutSettings,
  sameRenderingSettings,
  type LiveReaderFrame,
  type PagedGateKeys,
  type ReaderFrame,
  type ReaderViewProps,
  type SeamSessionEntry,
} from "./types";

export interface UsePagedNavigationAndSettingsOptions {
  readonly props: ReaderViewProps;
  readonly effSettings: ReaderSettings;
  readonly endText: ReaderEndText;
  readonly activeFrame: ReaderFrame;
  readonly idleGate: InteractionIdleGate;
  readonly gateKeys: PagedGateKeys;
  readonly wheelTurnLimiter: WheelTurnRateLimiter;
  readonly primaryIframeRef: RefObject<HTMLIFrameElement>;
  readonly readerContainerRef: RefObject<HTMLDivElement>;
  readonly iframeForFrame: (frame: ReaderFrame) => HTMLIFrameElement | null;
  readonly activeSlotRef: MutableRefObject<PaginatorSlot | null>;
  readonly spareSlotsRef: MutableRefObject<PaginatorSlot[]>;
  readonly preloadInFlightSlotRef: MutableRefObject<PaginatorSlot | null>;
  readonly warmupSlotRef: MutableRefObject<PaginatorSlot | null>;
  readonly paginatorRef: MutableRefObject<ChapterPaginator | null>;
  readonly activeIframeRef: MutableRefObject<HTMLIFrameElement | null>;
  readonly textProjectionVersionRef: MutableRefObject<string | null>;
  readonly latestRenderSettingsRef: MutableRefObject<ReaderSettings>;
  readonly sparesStaleFromPreviewRef: MutableRefObject<boolean>;
  readonly preloadAllowedRef: MutableRefObject<boolean>;
  readonly livePreviewRef: MutableRefObject<boolean>;
  readonly tabSuspendedRef: MutableRefObject<boolean>;
  readonly presentationStandbyRef: MutableRefObject<boolean>;
  readonly presentationHandoffRef: MutableRefObject<boolean>;
  readonly standbyThroughRef: MutableRefObject<number | null>;
  readonly turnMotionRef: MutableRefObject<TurnMotionMode>;
  readonly hasPhotoBackgroundRef: MutableRefObject<boolean>;
  readonly syncSnapshotBlocked: () => void;
  readonly autoAdvanceRef: MutableRefObject<boolean>;
  readonly lastStateRef: MutableRefObject<string>;
  readonly chapterNavigationRef: MutableRefObject<number>;
  readonly turnIntentRef: MutableRefObject<TurnIntentBuffer>;
  readonly outerWheelRef: MutableRefObject<WheelTurnAccumulator>;
  readonly scrollReverseDirRef: MutableRefObject<1 | -1 | 0>;
  readonly scrollReverseLockUntilRef: MutableRefObject<number>;
  readonly seamRef: MutableRefObject<SeamSessionEntry | null>;
  readonly fills: ChapterFillCoordinator;
  readonly joins: JoinedSpreads;
  readonly chapterTurn: ChapterTurn;
  readonly preloadSchedule: ChapterPreloadSchedule;
  readonly paintHandlesRef: MutableRefObject<Map<HTMLIFrameElement, ReaderPaintHandle>>;
  readonly refreshVisualPaintBackgrounds: () => void;
  readonly refreshRibbonsRef: MutableRefObject<() => void>;
  readonly onPageStateRef: MutableRefObject<(s: ChapterState) => void>;
  readonly neighbor: (index: number, dir: 1 | -1) => number;
  readonly buildPaginator: (slot: PaginatorSlot, background?: boolean) => ChapterPaginator;
  readonly setActiveFrameVisual: (frame: LiveReaderFrame) => void;
  readonly publishActiveDisplayReady: (options?: { seamless?: boolean }) => void;
  readonly liveWindowIndices: (activeIndex: number) => number[];
  readonly fillStale: (slot: PaginatorSlot) => boolean;
  readonly missingLiveWarmup: () => boolean;
  readonly clearPreloadTimer: () => void;
  readonly disposeSpareSlot: (slot: PaginatorSlot) => void;
  readonly disposeSpareSlots: () => void;
  readonly resetFullBookWarmup: () => void;
  readonly queueAdjacentPreloads: (delayMs?: number) => void;
  readonly pauseBackgroundWarmupForInput: () => void;
  readonly cacheDepartingChapter: (slot: PaginatorSlot) => void;
  readonly promotePreparedChapter: (
    path: string,
    targetIndex: number,
    atEnd: boolean,
    options?: { fromTrack?: boolean; explicit?: boolean },
  ) => boolean;
  readonly triggerChapterTransitionWheelLock: () => void;
  readonly clearSeamPrewarm: (opts?: { keepSlotVisible?: PaginatorSlot | null }) => void;
  readonly scheduleSeamPrewarm: () => void;
  readonly abortSeam: () => void;
  readonly cancelSeam: () => void;
  readonly updateSwipePreviewRef: MutableRefObject<(dx: number | null, velocityPxPerMs?: number) => void>;
}

export function usePagedNavigationAndSettings(opts: UsePagedNavigationAndSettingsOptions) {
  const { props, effSettings, endText, activeFrame, idleGate, gateKeys, wheelTurnLimiter } = opts;
  const { book, server, spineIndex, settings } = props;

  const layoutCoordinatorRef = useRef(new PagedLayoutTransactionCoordinator());
  const navigationTrackerRef = useRef(createNavigationCommandTracker(props.navigation));
  const settingsReloadDebouncerRef = useRef<ReturnType<typeof createSettingsReloadDebouncer> | null>(null);
  if (!settingsReloadDebouncerRef.current) {
    settingsReloadDebouncerRef.current = createSettingsReloadDebouncer(150);
  }
  const settingsReloadRunnerRef = useRef<ReturnType<typeof createLatestReloadRunner> | null>(null);
  if (!settingsReloadRunnerRef.current) {
    settingsReloadRunnerRef.current = createLatestReloadRunner();
  }
  const previewDeferredReloadRef = useRef<(() => Promise<void>) | null>(null);
  const previewReflowRafRef = useRef<number>(0);
  const previewPendingReloadRef = useRef<(() => Promise<void>) | null>(null);
  const settingsIdentityRef = useRef<{
    settings: ReaderSettings;
    userFonts: ReaderViewProps["userFonts"];
  } | null>(null);

  const cancelPreviewReflowRaf = (): void => {
    if (previewReflowRafRef.current !== 0 && typeof cancelAnimationFrame === "function") {
      cancelAnimationFrame(previewReflowRafRef.current);
    }
    previewReflowRafRef.current = 0;
  };

  const cancelSettingsReloads = (): void => {
    settingsReloadDebouncerRef.current?.cancel();
    settingsReloadRunnerRef.current?.cancel();
    cancelPreviewReflowRaf();
    previewPendingReloadRef.current = null;
    previewDeferredReloadRef.current = null;
  };

  // 创建分页器（book/server 就绪后；App 端用 key 保证 book 变化时整体重建）
  useEffect(() => {
    const layoutCoordinator = layoutCoordinatorRef.current;
    opts.resetFullBookWarmup();
    const iframe = opts.primaryIframeRef.current;
    if (!iframe) return;
    const slot: PaginatorSlot = {
      frame: "primary",
      iframe,
      paginator: null,
      path: null,
      spineIndex: null,
      state: { status: "loading" },
      ready: false,
      generation: 0,
      renderSettings: opts.latestRenderSettingsRef.current,
      restoreTicket: null,
    };
    const p = opts.buildPaginator(slot, opts.presentationStandbyRef.current);
    opts.activeSlotRef.current = slot;
    opts.activeIframeRef.current = iframe;
    opts.paginatorRef.current = p;
    opts.setActiveFrameVisual("primary");
    return () => {
      opts.cancelSeam();
      opts.joins.detach();
      idleGate.endHold(gateKeys.transientHoldKey, { cooldown: false });
      layoutCoordinator.invalidate();
      opts.resetFullBookWarmup();
      opts.clearPreloadTimer();
      cancelSettingsReloads();
      opts.turnIntentRef.current.reset();
      opts.outerWheelRef.current.reset();
      const owned = new Set<ChapterPaginator>();
      if (slot.paginator) owned.add(slot.paginator);
      if (opts.activeSlotRef.current?.paginator) owned.add(opts.activeSlotRef.current.paginator);
      for (const spare of opts.spareSlotsRef.current) {
        if (spare.paginator) owned.add(spare.paginator);
      }
      for (const paginator of owned) paginator.dispose();
      opts.spareSlotsRef.current = [];
      slot.paginator = null;
      opts.paginatorRef.current = null;
      opts.activeSlotRef.current = null;
      opts.activeIframeRef.current = null;
    };
    // eslint-disable-next-line react-hooks/exhaustive-deps -- Slot lifetime follows book/server; navigation and settings have separate effects below.
  }, [book, server]);

  // 笔记投影变化（新增/删除/编辑）：当前章，以及拼接屏上挂着的另一章（按它自己的章）同屏更新。
  const notesForChapter = props.notesForChapter;
  useEffect(() => {
    opts.paginatorRef.current?.setNotes(props.notes);
    for (const { slot } of opts.joins.attachments) {
      if (slot.spineIndex !== null) slot.paginator?.setNotes(notesForChapter?.(slot.spineIndex) ?? []);
    }
  }, [props.notes, notesForChapter, opts.joins, opts.paginatorRef]);

  // 章节切换 → 加载
  useEffect(() => {
    opts.pauseBackgroundWarmupForInput();
    idleGate.endHold(gateKeys.transientHoldKey, { cooldown: false });
    opts.clearPreloadTimer();
    cancelSettingsReloads();
    settingsIdentityRef.current = { settings, userFonts: props.userFonts };
    if (!opts.paginatorRef.current) return;
    opts.autoAdvanceRef.current = false;
    const path = spineItemPath(book, spineIndex);
    if (!path) {
      opts.turnIntentRef.current.reset();
      props.onPageState({ status: "error", message: uiText("readerMisc.chapter.missing") });
      return;
    }
    const adopted = props.adoptedNavigation;
    const shown = opts.activeSlotRef.current;
    const cmdPreciseTarget = navigationPreciseTarget(props.navigation);
    if (
      adopted &&
      adopted.spineIndex === spineIndex &&
      adopted.commandId === props.navigation.id &&
      shown?.paginator &&
      shown.spineIndex === spineIndex &&
      shown.path === path &&
      shown.state.status !== "error" &&
      !cmdPreciseTarget
    ) {
      adoptNavigationCommand(navigationTrackerRef.current, props.navigation.id);
      if (!opts.presentationStandbyRef.current) shown.paginator.setBackgroundIdleGate?.(null);
      if (!shown.ready) return;
      const state = shown.paginator.getStateSnapshot();
      if (state.status === "ready") {
        shown.state = state;
        opts.lastStateRef.current = state.status;
        opts.onPageStateRef.current(state);
        props.onFlowProgression?.(shown.paginator.pageProgression);
      }
      opts.refreshRibbonsRef.current();
      opts.publishActiveDisplayReady({ seamless: true });
      return;
    }
    const navigation = opts.chapterNavigationRef.current;
    let abandoned = false;
    const cmd = props.navigation;
    const nonces = beginNavigationCommand(navigationTrackerRef.current, cmd);
    const isCurrentNavigation = (): boolean => !abandoned && navigation === opts.chapterNavigationRef.current;
    void (async () => {
      const { startAtEnd, explicitNavigation } = nonces;
      const origin = opts.activeSlotRef.current?.spineIndex;
      if (origin == null || explicitNavigation) opts.preloadSchedule.direction = startAtEnd ? -1 : 1;
      else if (origin !== spineIndex) opts.preloadSchedule.direction = spineIndex > origin ? 1 : -1;
      if (explicitNavigation) {
        opts.scrollReverseDirRef.current = 0;
        opts.scrollReverseLockUntilRef.current = 0;
      }
      layoutCoordinatorRef.current.invalidate();
      const preciseTarget = cmdPreciseTarget && cmdPreciseTarget.chapterPath === path ? cmdPreciseTarget : null;
      const seam = opts.seamRef.current;
      const seamLanding = Boolean(seam && seam.landed && seam.targetIndex === spineIndex && !preciseTarget && !explicitNavigation);
      if (seam && !seamLanding) opts.abortSeam();
      const joinLanding = opts.joins.landed?.spineIndex === spineIndex && !preciseTarget && !explicitNavigation;
      if (!joinLanding) opts.joins.end();
      const seamlessLanding = seamLanding || joinLanding;
      if (!seamlessLanding) {
        opts.triggerChapterTransitionWheelLock();
        opts.outerWheelRef.current.reset();
        opts.turnIntentRef.current.reset();
      }
      if (!preciseTarget && !props.restoreTicket && origin !== spineIndex) {
        const promotion = { explicit: explicitNavigation };
        if (opts.promotePreparedChapter(path, spineIndex, startAtEnd, promotion)) {
          nonces.commit();
          return;
        }
        const inFlight = opts.spareSlotsRef.current.find(
          (slot) => slot.path === path && slot.spineIndex === spineIndex && slot.paginator,
        );
        if (
          inFlight &&
          inFlight.paginator &&
          !inFlight.paginator.isDisplayReady &&
          (inFlight.state.status === "loading" || inFlight.state.status === "measuring" || inFlight.state.status === "ready") &&
          sameLayoutSettings(inFlight.renderSettings, opts.latestRenderSettingsRef.current)
        ) {
          if (inFlight.renderSettings.theme !== opts.latestRenderSettingsRef.current.theme) {
            if (inFlight.paginator.updateTheme(opts.latestRenderSettingsRef.current.theme)) {
              inFlight.renderSettings = { ...inFlight.renderSettings, theme: opts.latestRenderSettingsRef.current.theme };
            }
          }
          const preparing = inFlight.paginator;
          if (!opts.presentationStandbyRef.current) preparing.setBackgroundIdleGate?.(null);
          const ready = await preparing.waitForDisplayReady();
          if (!isCurrentNavigation()) {
            if (opts.spareSlotsRef.current.includes(inFlight)) preparing.setBackgroundIdleGate?.(idleGate);
            return;
          }
          if (ready && opts.activeSlotRef.current?.spineIndex !== spineIndex) {
            if (opts.promotePreparedChapter(path, spineIndex, startAtEnd, promotion)) {
              nonces.commit();
              return;
            }
          }
          if (opts.spareSlotsRef.current.includes(inFlight)) preparing.setBackgroundIdleGate?.(idleGate);
        }
      }
      if (!isCurrentNavigation()) return;
      opts.clearSeamPrewarm();
      opts.abortSeam();
      opts.joins.detach();
      if (seamlessLanding) {
        opts.triggerChapterTransitionWheelLock();
        opts.outerWheelRef.current.reset();
        opts.turnIntentRef.current.reset();
      }
      const departed = opts.activeSlotRef.current;
      if (!departed?.paginator) return;
      const oldIndex = departed.spineIndex;
      const settingsChanged = !sameRenderingSettings(departed.renderSettings, opts.latestRenderSettingsRef.current);
      const chapterFill = opts.fills.optionFor(spineIndex);
      const sharedEdge =
        !explicitNavigation && oldIndex !== null && opts.fills.candidate(departed, startAtEnd ? -1 : 1) === spineIndex;
      const nextLiveWindow = oldIndex !== spineIndex ? opts.liveWindowIndices(spineIndex) : [];
      if (settingsChanged) {
        if (opts.chapterTurn.retainedOutgoingIframe) opts.chapterTurn.clear();
        opts.disposeSpareSlots();
      } else if (oldIndex !== spineIndex) {
        const retainedOutgoing = opts.chapterTurn.retainedOutgoingIframe;
        for (const slot of [...opts.spareSlotsRef.current]) {
          if (slot.iframe === retainedOutgoing) continue;
          if (
            slot.spineIndex === null ||
            slot.spineIndex === spineIndex ||
            !nextLiveWindow.includes(slot.spineIndex) ||
            !sameRenderingSettings(slot.renderSettings, opts.latestRenderSettingsRef.current)
          ) {
            opts.disposeSpareSlot(slot);
          }
        }
      }
      const retainOverlayOutgoing =
        !explicitNavigation &&
        opts.chapterTurn.retainingOutgoing &&
        opts.chapterTurn.retainedOutgoingIframe === departed.iframe;
      let activeSlot = departed;
      if (
        (opts.preloadAllowedRef.current || retainOverlayOutgoing) &&
        !opts.presentationStandbyRef.current &&
        !settingsChanged &&
        oldIndex !== null &&
        oldIndex !== spineIndex &&
        (retainOverlayOutgoing || sharedEdge || nextLiveWindow.includes(oldIndex)) &&
        (retainOverlayOutgoing || sharedEdge || !props.seamTargetEligible || props.seamTargetEligible(oldIndex)) &&
        departed.ready &&
        departed.state.status === "ready" &&
        departed.paginator.isDisplayReady &&
        departed.path === departed.paginator.getCurrentPath() &&
        (retainOverlayOutgoing || sharedEdge || !opts.fillStale(departed))
      ) {
        const frame = LIVE_READER_FRAMES.find(
          (candidate) =>
            candidate !== departed.frame &&
            !opts.spareSlotsRef.current.some((slot) => slot.frame === candidate) &&
            opts.iframeForFrame(candidate) !== null,
        );
        const iframe = frame && opts.iframeForFrame(frame);
        if (frame && iframe) {
          activeSlot = {
            frame,
            iframe,
            paginator: null,
            path,
            spineIndex,
            state: { status: "loading" },
            ready: false,
            generation: 0,
            renderSettings: opts.latestRenderSettingsRef.current,
            restoreTicket: props.restoreTicket ?? null,
          };
          const paginator = opts.buildPaginator(activeSlot);
          opts.cacheDepartingChapter(departed);
          opts.activeSlotRef.current = activeSlot;
          opts.paginatorRef.current = paginator;
          opts.activeIframeRef.current = iframe;
          paginator.setNotes(props.notes);
          if (!sharedEdge) opts.setActiveFrameVisual(frame);
        }
      }
      const p = activeSlot.paginator;
      if (!p) return;
      activeSlot.fillAsked = chapterFill?.leadingBlankColumns;
      activeSlot.path = path;
      activeSlot.spineIndex = spineIndex;
      activeSlot.renderSettings = opts.latestRenderSettingsRef.current;
      activeSlot.restoreTicket = props.restoreTicket ?? null;
      opts.turnIntentRef.current.reset();
      p.resetWheelAccumulator?.();
      const cmdAnchor = navigationReadingAnchor(cmd);
      const cmdFragment = navigationFragment(cmd);
      const cmdFallbackPage = navigationFallbackPage(cmd);
      const hasModernSemanticInitial = Boolean(
        cmdAnchor &&
          (cmdAnchor.anchorTextOffset !== null || cmdAnchor.anchorTextSnippet !== null || cmdAnchor.mediaAnchor),
      );
      await p.load(path, {
        settings: opts.latestRenderSettingsRef.current,
        chapterFill,
        hasNextChapter: opts.neighbor(spineIndex, 1) >= 0,
        hasPrevChapter: opts.neighbor(spineIndex, -1) >= 0,
        anchor: cmdFragment,
        resetPage: true,
        startAtEnd,
        readingAnchor: cmdAnchor,
        fallbackPage: preciseTarget || hasModernSemanticInitial ? null : cmdFallbackPage,
        reportRestore: !book.fixedLayout && !preciseTarget,
        restoreTicket: props.restoreTicket ?? null,
        preciseNavigation: preciseTarget
          ? {
              requestId: preciseTarget.requestId,
              kind: preciseTarget.kind,
              textHits: preciseTarget.textHits,
              occurrence: preciseTarget.occurrence,
              displayTarget: preciseTarget.displayTarget,
            }
          : null,
      });
      if (isCurrentNavigation()) {
        nonces.commit();
        if (opts.activeSlotRef.current === activeSlot && opts.paginatorRef.current === p) {
          const latest = opts.latestRenderSettingsRef.current;
          if (
            opts.activeSlotRef.current.renderSettings.theme !== latest.theme &&
            sameLayoutSettings(opts.activeSlotRef.current.renderSettings, latest)
          ) {
            if (p.updateTheme(latest.theme)) {
              opts.activeSlotRef.current.renderSettings = {
                ...opts.activeSlotRef.current.renderSettings,
                theme: latest.theme,
              };
              const surface = opts.activeIframeRef.current;
              if (surface) opts.paintHandlesRef.current.get(surface)?.setSurfaceBackground(readerSurfaceBackground(surface));
            }
          }
        }
      }
    })();
    return () => {
      abandoned = true;
      nonces.rollbackIfUncommitted();
    };
    // eslint-disable-next-line react-hooks/exhaustive-deps -- A navigation owns this load; settings updates are handled by the reload transaction.
  }, [book, server, spineIndex, props.navigation.id]);

  useEffect(() => {
    for (const slot of [
      opts.activeSlotRef.current,
      ...opts.spareSlotsRef.current,
      opts.preloadInFlightSlotRef.current,
      opts.warmupSlotRef.current,
    ]) {
      slot?.paginator?.setEndText(endText);
    }
  }, [endText, opts.activeSlotRef, opts.spareSlotsRef, opts.preloadInFlightSlotRef, opts.warmupSlotRef]);

  const applyThemeInPlaceRef = useRef<(theme: ReaderSettings["theme"]) => void>(() => {});
  applyThemeInPlaceRef.current = (theme) => {
    for (const slot of [opts.activeSlotRef.current, ...opts.spareSlotsRef.current]) {
      if (slot?.paginator?.updateTheme(theme)) {
        slot.renderSettings = { ...slot.renderSettings, theme };
      }
    }
    opts.refreshVisualPaintBackgrounds();
  };

  // 设置变更 → 分层处理（none / theme-only / style-reflow / document-reload）
  useEffect(() => {
    const previous = settingsIdentityRef.current;
    if (!previous) {
      settingsIdentityRef.current = { settings, userFonts: props.userFonts };
      return;
    }
    const prevEff = effectiveReaderSettings(previous.settings, book.fixedLayout);
    const plan = classifySettingsUpdate(prevEff, effSettings, previous.userFonts, props.userFonts);

    if (plan.action === "none") {
      if (opts.preloadAllowedRef.current) {
        if (!opts.preloadSchedule.hasPending()) opts.queueAdjacentPreloads(150);
        opts.scheduleSeamPrewarm();
      } else {
        opts.clearSeamPrewarm();
        opts.resetFullBookWarmup();
        if (opts.chapterTurn.retainedOutgoingIframe) opts.chapterTurn.clear();
        opts.disposeSpareSlots();
      }
      settingsIdentityRef.current = { settings, userFonts: props.userFonts };
      return;
    }

    if (plan.action === "theme-only") {
      settingsIdentityRef.current = { settings, userFonts: props.userFonts };
      applyThemeInPlaceRef.current(effSettings.theme);
      return;
    }

    if (plan.action === "document-reload" || !opts.livePreviewRef.current) {
      opts.sparesStaleFromPreviewRef.current = false;
      opts.resetFullBookWarmup();
      if (opts.chapterTurn.retainedOutgoingIframe) opts.chapterTurn.clear();
      opts.disposeSpareSlots();
    } else {
      if (!opts.sparesStaleFromPreviewRef.current) {
        opts.sparesStaleFromPreviewRef.current = true;
        opts.resetFullBookWarmup();
      }
      opts.pauseBackgroundWarmupForInput();
    }
    settingsIdentityRef.current = { settings, userFonts: props.userFonts };
    const p = opts.paginatorRef.current;
    const active = opts.activeSlotRef.current;
    if (!p || !active || active.paginator !== p) return;

    const epoch = layoutCoordinatorRef.current.requestLayoutReload();
    const targetPath = active.path;
    const targetSpineIndex = active.spineIndex;
    const targetGeneration = active.generation;
    const reloadMode = plan.action === "document-reload" ? "document-reload" : "style-reflow";

    const reload = async (): Promise<void> => {
      await layoutCoordinatorRef.current.runTransaction({
        epoch,
        slot: active,
        mode: reloadMode,
        isCurrent: () => {
          const curActive = opts.activeSlotRef.current;
          const curP = opts.paginatorRef.current;
          return Boolean(
            curActive &&
              curP &&
              curActive === active &&
              curP === p &&
              curActive.paginator === p &&
              curActive.path === targetPath &&
              curActive.spineIndex === targetSpineIndex &&
              curActive.generation === targetGeneration,
          );
        },
        getDesiredSettings: () => opts.latestRenderSettingsRef.current,
        onSyncTheme: () => {
          opts.refreshVisualPaintBackgrounds();
        },
      });
    };
    const runReload = (): void => settingsReloadRunnerRef.current?.run(reload);
    if (!opts.livePreviewRef.current) {
      cancelPreviewReflowRaf();
      previewPendingReloadRef.current = null;
      settingsReloadDebouncerRef.current?.schedule(runReload);
      return;
    }
    settingsReloadDebouncerRef.current?.cancel();
    if (opts.presentationStandbyRef.current) {
      cancelPreviewReflowRaf();
      previewPendingReloadRef.current = null;
      previewDeferredReloadRef.current = reload;
    } else {
      cancelPreviewReflowRaf();
      previewPendingReloadRef.current = reload;
      if (typeof requestAnimationFrame === "function") {
        previewReflowRafRef.current = requestAnimationFrame(() => {
          previewReflowRafRef.current = 0;
          const pending = previewPendingReloadRef.current;
          previewPendingReloadRef.current = null;
          if (pending) settingsReloadRunnerRef.current?.run(pending);
        });
      } else {
        previewPendingReloadRef.current = null;
        settingsReloadRunnerRef.current?.run(reload);
      }
    }
    // eslint-disable-next-line react-hooks/exhaustive-deps -- Reload only for settings/fonts; current paginator and desired settings are read through refs.
  }, [settings, props.userFonts]);

  const livePreview = props.livePreview === true;
  const livePreviewSeenRef = useRef(false);
  useEffect(() => {
    idleGate.setHold(gateKeys.livePreviewHoldKey, !opts.presentationStandbyRef.current && livePreview);
    if (livePreview) {
      livePreviewSeenRef.current = true;
      opts.syncSnapshotBlocked();
      opts.activeSlotRef.current?.paginator?.setLivePreview?.(true);
      opts.pauseBackgroundWarmupForInput();
      return;
    }
    if (!livePreviewSeenRef.current) return;
    livePreviewSeenRef.current = false;
    opts.syncSnapshotBlocked();
    if (opts.sparesStaleFromPreviewRef.current) {
      opts.sparesStaleFromPreviewRef.current = false;
      if (opts.chapterTurn.retainedOutgoingIframe) opts.chapterTurn.clear();
      opts.disposeSpareSlots();
    }
    if (previewReflowRafRef.current !== 0) {
      cancelPreviewReflowRaf();
      const pending = previewPendingReloadRef.current;
      previewPendingReloadRef.current = null;
      if (pending && !opts.presentationStandbyRef.current) {
        settingsReloadRunnerRef.current?.run(pending);
      }
    }
    opts.activeSlotRef.current?.paginator?.setLivePreview?.(false);
    const deferred = previewDeferredReloadRef.current;
    previewDeferredReloadRef.current = null;
    if (deferred) settingsReloadDebouncerRef.current?.schedule(() => settingsReloadRunnerRef.current?.run(deferred));
    if (opts.preloadAllowedRef.current) opts.queueAdjacentPreloads(500);
    // eslint-disable-next-line react-hooks/exhaustive-deps -- Schedulers read refs; only the drag flag drives this.
  }, [livePreview]);

  useEffect(() => {
    const preferences = props.textProjectionPreferences ?? DEFAULT_TEXT_PROJECTION_PREFERENCES;
    const version = textProjectionVersion(preferences);
    if (opts.textProjectionVersionRef.current === null) {
      opts.textProjectionVersionRef.current = version;
      opts.paginatorRef.current?.setTextProjectionPreferences?.(preferences, props.textProjection ?? null);
      return;
    }
    if (opts.textProjectionVersionRef.current === version) return;
    opts.textProjectionVersionRef.current = version;
    opts.resetFullBookWarmup();
    if (opts.chapterTurn.retainedOutgoingIframe) opts.chapterTurn.clear();
    opts.disposeSpareSlots();
    const p = opts.paginatorRef.current;
    if (!p) return;
    p.setTextProjectionPreferences?.(preferences, props.textProjection ?? null);
    void p.reloadWithTextProjection?.(preferences, undefined, props.textProjection ?? null);
    // eslint-disable-next-line react-hooks/exhaustive-deps -- Projection changes invalidate current/spare paginator state; unrelated renders must not reload it.
  }, [props.textProjectionPreferences, props.textProjection]);

  useEffect(() => {
    opts.activeSlotRef.current?.paginator?.setMotionWindowForeground?.(
      !opts.presentationStandbyRef.current && !opts.tabSuspendedRef.current && document.visibilityState !== "hidden",
    );
    opts.activeSlotRef.current?.paginator?.setBackgroundIdleGate?.(opts.presentationStandbyRef.current ? idleGate : null);
    if (opts.presentationStandbyRef.current || opts.tabSuspendedRef.current) {
      opts.clearPreloadTimer();
      opts.resetFullBookWarmup();
      if (
        opts.presentationStandbyRef.current &&
        !opts.tabSuspendedRef.current &&
        opts.standbyThroughRef.current !== null &&
        opts.preloadAllowedRef.current
      ) {
        opts.queueAdjacentPreloads(0);
      }
      return;
    }
    if (opts.preloadAllowedRef.current) {
      if (!opts.preloadSchedule.hasPending()) opts.queueAdjacentPreloads(150);
    } else {
      opts.resetFullBookWarmup();
      opts.disposeSpareSlots();
    }
    // eslint-disable-next-line react-hooks/exhaustive-deps -- Scheduler helpers use ref-owned slots; only preload eligibility or frame changes restart preparation.
  }, [
    settings.preloadNextChapter,
    book.fixedLayout,
    settings.readingMode,
    activeFrame,
    props.presentationStandby,
    props.standbyPrepareThrough,
  ]);

  useLayoutEffect(() => {
    opts.activeSlotRef.current?.paginator?.setBackgroundHandoff?.(opts.presentationHandoffRef.current);
  }, [props.presentationStandby, props.presentationHandoff, activeFrame, opts.activeSlotRef, opts.presentationHandoffRef]);

  useEffect(() => {
    if (!opts.preloadAllowedRef.current) return;
    const fill = opts.fills.index();
    const newlyHarvested = fill ? opts.fills.harvest(fill) : false;
    if (fill) opts.joins.sync();
    if (opts.missingLiveWarmup() || (newlyHarvested && opts.spareSlotsRef.current.some(opts.fillStale))) {
      opts.queueAdjacentPreloads(0);
    }
    // eslint-disable-next-line react-hooks/exhaustive-deps -- only the classification identity should re-run it.
  }, [props.seamTargetEligible]);

  useEffect(() => {
    const host = opts.readerContainerRef.current;
    if (!host || typeof ResizeObserver === "undefined") return;
    return observePagedReaderResize(
      host,
      () => {
        if (!props.wheelTurnLimiter) wheelTurnLimiter.reset();
        opts.clearSeamPrewarm();
        opts.resetFullBookWarmup();
        if (opts.chapterTurn.retainedOutgoingIframe) opts.chapterTurn.clear();
        opts.disposeSpareSlots();
      },
      () => {
        opts.paginatorRef.current?.reflow();
        if (opts.preloadAllowedRef.current) opts.queueAdjacentPreloads(250);
      },
    );
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [book.fixedLayout, settings.preloadNextChapter, props.wheelTurnLimiter, wheelTurnLimiter]);

  useEffect(() => {
    if (!props.inputPaused) return;
    opts.updateSwipePreviewRef.current(null);
    opts.cancelSeam();
    // eslint-disable-next-line react-hooks/exhaustive-deps -- cancelSeam only touches refs.
  }, [props.inputPaused]);

  useEffect(() => {
    const mode = opts.turnMotionRef.current;
    opts.activeSlotRef.current?.paginator?.setTurnMotion?.(mode);
    for (const slot of opts.spareSlotsRef.current) {
      slot.paginator?.setTurnMotion?.(mode);
    }
  }, [settings.turnAnimation, opts.activeSlotRef, opts.spareSlotsRef, opts.turnMotionRef]);

  useEffect(() => {
    opts.syncSnapshotBlocked();
    // eslint-disable-next-line react-hooks/exhaustive-deps -- syncSnapshotBlocked reads current refs for active/spare slots.
  }, [
    props.snapshotBlocked,
    props.inputPaused,
    props.livePreview,
    props.tabSuspended,
    props.presentationStandby,
  ]);

  useEffect(() => {
    const active = opts.hasPhotoBackgroundRef.current;
    opts.activeSlotRef.current?.paginator?.setHasPhotoBackground?.(active);
    for (const slot of opts.spareSlotsRef.current) {
      slot.paginator?.setHasPhotoBackground?.(active);
    }
  }, [props.hasPhotoBackground, opts.activeSlotRef, opts.spareSlotsRef, opts.hasPhotoBackgroundRef]);

  const prevBackgroundMediaKeyRef = useRef(props.backgroundMediaKey);
  useEffect(() => {
    if (prevBackgroundMediaKeyRef.current === props.backgroundMediaKey) return;
    prevBackgroundMediaKeyRef.current = props.backgroundMediaKey;
    opts.activeSlotRef.current?.paginator?.invalidateSnapshot?.();
    for (const slot of opts.spareSlotsRef.current) {
      slot.paginator?.invalidateSnapshot?.();
    }
  }, [props.backgroundMediaKey, opts.activeSlotRef, opts.spareSlotsRef]);

  return {
    applyThemeInPlaceRef,
  };
}
