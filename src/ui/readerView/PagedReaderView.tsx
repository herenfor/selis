import { forwardRef, useEffect, useLayoutEffect, useMemo, useRef, useState, type MutableRefObject } from "react";
import { nextLinearIndex } from "../../core/book";
import type { ChapterPaginator, TurnMotionMode } from "../../render/paginator";
import { pageAxisSign } from "../../render/pagedDirection";
import { effectivePageProgression, isOverlayMotion, normalizeTurnAnimation, type ReaderSettings, type TurnAnimation } from "../../render/settings";
import type { PlainTapInfo, PlainTapPoint } from "../../render/plainTap";
import { InteractionIdleGate } from "../../features/reader-runtime/interactionIdleGate";
import type { ReaderFrameName } from "../readerFramePresentation";
import { ReaderFrameStage } from "../readerFrameStage";
import { TurnIntentBuffer, WheelTurnAccumulator } from "../turnIntent";
import { useWheelTurnRateLimiter } from "../wheelTurnRouting";
import type { WheelHitSurface } from "../handoffTrace";
import { EdgeTurnZone } from "../EdgeTurnZone";
import { edgeTurnZoneSpecs } from "../readerTapRouting";
import { ChapterFillCoordinator, type PaginatorSlot } from "../chapterFillCoordinator";
import { JoinedSpreads } from "../joinedSpreads";
import { ChapterTurn } from "../chapterTurn";
import { ChapterTrack } from "../chapterTrack";
import { prefersReducedMotion, type ValueAnimation } from "../pagedSlide";
import { useUiText } from "../localization/UiLanguageProvider";
import { BookmarkRibbonLayer } from "../BookmarkRibbonLayer";
import {
  LIVE_READER_FRAMES,
  createPagedGateKeys,
  effectiveReaderSettings,
  parseViewport,
  prefersCoarsePointer,
  type ColdSwipeState,
  type LiveReaderFrame,
  type MotionDragState,
  type PendingColdCommit,
  type ReaderFrame,
  type ReaderHandle,
  type ReaderViewProps,
  type SeamSessionEntry,
  type SlideDragState,
} from "./types";
import { usePagedVisualPaint } from "./usePagedVisualPaint";
import { usePagedBookmarkRibbons } from "./usePagedBookmarkRibbons";
import { createPagedChapterSeamController } from "./usePagedChapterSeam";
import { usePagedPreloadAndWarmup } from "./usePagedPreloadAndWarmup";
import { createPagedPaginatorFactory } from "./usePagedPaginatorFactory";
import { usePagedNavigationAndSettings } from "./usePagedNavigationAndSettings";
import { usePagedTurnAndGestures } from "./usePagedTurnAndGestures";
import { usePagedImperativeHandle } from "./usePagedImperativeHandle";

let nextPagedGateScope = 0;

export const PagedReaderView = forwardRef<ReaderHandle, ReaderViewProps>(function PagedReaderView(props, ref) {
  const { book, server, spineIndex, settings } = props;
  const [gateScope] = useState(() => `paged-${++nextPagedGateScope}`);
  const gateKeys = useMemo(() => createPagedGateKeys(gateScope), [gateScope]);
  const [localIdleGate] = useState<InteractionIdleGate | null>(() => (props.idleGate ? null : new InteractionIdleGate()));
  const idleGate = props.idleGate ?? localIdleGate!;
  const wheelTurnLimiter = useWheelTurnRateLimiter(props);

  const chapterNeighborRef = useRef(props.chapterNeighbor);
  chapterNeighborRef.current = props.chapterNeighbor;
  const neighbor = (index: number, dir: 1 | -1): number =>
    chapterNeighborRef.current?.(index, dir) ?? nextLinearIndex(book, index, dir);

  const primaryIframeRef = useRef<HTMLIFrameElement | null>(null);
  const secondaryIframeRef = useRef<HTMLIFrameElement | null>(null);
  const tertiaryIframeRef = useRef<HTMLIFrameElement | null>(null);
  const quaternaryIframeRef = useRef<HTMLIFrameElement | null>(null);
  const quinaryIframeRef = useRef<HTMLIFrameElement | null>(null);
  const warmupIframeRef = useRef<HTMLIFrameElement | null>(null);
  const readerContainerRef = useRef<HTMLDivElement>(null);
  const swipeHintRef = useRef<HTMLDivElement>(null);

  const iframeForFrame = (frame: ReaderFrame): HTMLIFrameElement | null => {
    if (frame === "primary") return primaryIframeRef.current;
    if (frame === "secondary") return secondaryIframeRef.current;
    if (frame === "tertiary") return tertiaryIframeRef.current;
    if (frame === "quaternary") return quaternaryIframeRef.current;
    if (frame === "quinary") return quinaryIframeRef.current;
    return warmupIframeRef.current;
  };

  const readerFrameElements = (): Map<ReaderFrameName, HTMLIFrameElement | null> =>
    new Map<ReaderFrameName, HTMLIFrameElement | null>([
      ["primary", primaryIframeRef.current],
      ["secondary", secondaryIframeRef.current],
      ["tertiary", tertiaryIframeRef.current],
      ["quaternary", quaternaryIframeRef.current],
      ["quinary", quinaryIframeRef.current],
      ["warmup", warmupIframeRef.current],
    ]);

  const [activeFrame, setActiveFrame] = useState<ReaderFrame>("primary");
  const activeFrameRef = useRef<ReaderFrame>("primary");
  const [retainedOutgoingFrame, setRetainedOutgoingFrame] = useState<LiveReaderFrame | null>(null);
  const retainedOutgoingFrameRef = useRef<LiveReaderFrame | null>(null);
  const fixedLayoutRef = useRef(book.fixedLayout);
  fixedLayoutRef.current = book.fixedLayout;
  const disposeAllSpareSlotsRef = useRef<() => void>(() => {});
  const frameStageRef = useRef<ReaderFrameStage | null>(null);
  const frameRefCallbacks = useMemo(() => {
    const bind = (
      frame: ReaderFrame,
      target: MutableRefObject<HTMLIFrameElement | null>,
    ) => (el: HTMLIFrameElement | null): void => {
      target.current = el;
      if (!el || fixedLayoutRef.current) return;
      if (frame === activeFrameRef.current) {
        el.setAttribute("aria-hidden", "false");
        el.setAttribute("data-frame-active", "true");
        el.style.removeProperty("visibility");
        el.style.zIndex = "1";
      } else if (frame !== retainedOutgoingFrameRef.current) {
        el.setAttribute("aria-hidden", "true");
        el.removeAttribute("data-frame-active");
        el.style.setProperty("visibility", "hidden", "important");
        el.style.zIndex = "0";
      }
    };
    return {
      primary: bind("primary", primaryIframeRef),
      secondary: bind("secondary", secondaryIframeRef),
      tertiary: bind("tertiary", tertiaryIframeRef),
      quaternary: bind("quaternary", quaternaryIframeRef),
      quinary: bind("quinary", quinaryIframeRef),
      warmup: bind("warmup", warmupIframeRef),
    };
  }, []);
  const activeIframeRef = useRef<HTMLIFrameElement | null>(null);
  const paginatorRef = useRef<ChapterPaginator | null>(null);
  const activeSlotRef = useRef<PaginatorSlot | null>(null);
  const spareSlotsRef = useRef<PaginatorSlot[]>([]);
  const sparesStaleFromPreviewRef = useRef(false);

  const { t } = useUiText();
  const endText = useMemo(() => ({ title: t("readerMisc.bookEnd"), hint: t("readerMisc.bookEnd.hint") }), [t]);
  const endTextRef = useRef(endText);
  endTextRef.current = endText;

  const effSettings = effectiveReaderSettings(settings, book.fixedLayout);
  const renderSettings: ReaderSettings = { ...effSettings, customFonts: props.userFonts };
  const latestRenderSettingsRef = useRef(renderSettings);
  latestRenderSettingsRef.current = renderSettings;
  const initialCurlWarmDoneRef = useRef(false);
  const initialCurlScopeRef = useRef<{ book: typeof book; server: typeof server }>({ book, server });
  if (initialCurlScopeRef.current.book !== book || initialCurlScopeRef.current.server !== server) {
    initialCurlScopeRef.current = { book, server };
    initialCurlWarmDoneRef.current = false;
  }

  const resolvedTurnAnimation = (): TurnAnimation => {
    const value = normalizeTurnAnimation(settings.turnAnimation);
    return value !== "none" && prefersReducedMotion() ? "none" : value;
  };
  const isMotionTurn = (): boolean => {
    const mode = resolvedTurnAnimation();
    return mode === "slide" || isOverlayMotion(mode);
  };

  const turnMotionRef = useRef<TurnMotionMode>("none");
  const turnMode = resolvedTurnAnimation();
  turnMotionRef.current = turnMode === "slide" || isOverlayMotion(turnMode) ? turnMode : "none";
  const hasPhotoBackgroundRef = useRef(false);
  hasPhotoBackgroundRef.current = props.hasPhotoBackground === true;
  const propsSnapshotBlockedRef = useRef(false);
  propsSnapshotBlockedRef.current = Boolean(
    props.snapshotBlocked ||
    props.inputPaused ||
    props.livePreview ||
    props.tabSuspended ||
    props.presentationStandby,
  );

  const progressionRef = useRef<"ltr" | "rtl">("ltr");
  progressionRef.current = effectivePageProgression(props.book.pageProgression, props.settings, props.book.fixedLayout);
  const progressionNow = (): "ltr" | "rtl" => paginatorRef.current?.pageProgression ?? progressionRef.current;

  const swipePreviewRef = useRef<{ active: boolean; dx: number | null }>({ active: false, dx: null });
  const swipeReleaseVelocityRef = useRef<number | null>(null);
  const updateSwipePreviewRef = useRef<(dx: number | null, velocityPxPerMs?: number) => void>(() => {});
  const commitSwipePreviewRef = useRef<(dx: number, velocityPxPerMs?: number) => void>(() => {});
  const coldSwipeRef = useRef<ColdSwipeState | null>(null);
  const pendingColdCommitRef = useRef<PendingColdCommit | null>(null);
  const turnAnimTimerRef = useRef<ReturnType<typeof setTimeout> | null>(null);
  const slideAnimRef = useRef<ValueAnimation | null>(null);
  const slideDragRef = useRef<SlideDragState | null>(null);
  const motionDragRef = useRef<MotionDragState | null>(null);
  const motionInputIdRef = useRef(0);
  const chapterNavigationRef = useRef(0);

  const seamRef = useRef<SeamSessionEntry | null>(null);
  const trackRevealRef = useRef<PaginatorSlot[]>([]);
  const seamReplayRef = useRef<{ timer: ReturnType<typeof setTimeout>; slot: PaginatorSlot; navigation: number } | null>(null);

  const onChapterLeavesRef = useRef(props.onChapterLeaves);
  onChapterLeavesRef.current = props.onChapterLeaves;
  const chapterFillKindRef = useRef(props.chapterFillKind);
  chapterFillKindRef.current = props.chapterFillKind;
  const resolveChapterFillKindRef = useRef(props.resolveChapterFillKind);
  resolveChapterFillKindRef.current = props.resolveChapterFillKind;
  const uiOwnerRef = useRef<PaginatorSlot | null>(null);
  const swipeSlotRef = useRef<PaginatorSlot | null>(null);
  const notesForChapterRef = useRef(props.notesForChapter);
  notesForChapterRef.current = props.notesForChapter;
  const textProjectionVersionRef = useRef<string | null>(null);

  const spineIndexRef = useRef(spineIndex);
  spineIndexRef.current = spineIndex;
  const autoAdvanceRef = useRef(false);
  const outerScrollWheelRef = useRef(new WheelTurnAccumulator(160));
  const scrollReverseDirRef = useRef<1 | -1 | 0>(0);
  const scrollReverseLockUntilRef = useRef(0);
  const sameDirThrottleUntilRef = useRef(0);
  const chapterTransitionLockedRef = useRef(false);
  const chapterTransitionCooldownUntilRef = useRef(0);
  const lastStateRef = useRef<string>("loading");
  const lastReadyEmptyRef = useRef(false);
  const turnIntentRef = useRef(new TurnIntentBuffer());
  const outerWheelRef = useRef(new WheelTurnAccumulator());

  const onInternalLinkRef = useRef(props.onInternalLink);
  onInternalLinkRef.current = props.onInternalLink;
  const onBeforeInternalNavigateRef = useRef(props.onBeforeInternalNavigate);
  onBeforeInternalNavigateRef.current = props.onBeforeInternalNavigate;
  const onInternalNavigationSettledRef = useRef(props.onInternalNavigationSettled);
  onInternalNavigationSettledRef.current = props.onInternalNavigationSettled;
  const onDisplayReadyRef = useRef(props.onDisplayReady);
  onDisplayReadyRef.current = props.onDisplayReady;
  const onLayoutSettledRef = useRef(props.onLayoutSettled);
  onLayoutSettledRef.current = props.onLayoutSettled;
  const onSelectionContextMenuRef = useRef(props.onSelectionContextMenu);
  onSelectionContextMenuRef.current = props.onSelectionContextMenu;
  const onPageStateRef = useRef(props.onPageState);
  onPageStateRef.current = props.onPageState;
  const onVisibleTargetsChangeRef = useRef(props.onVisibleTargetsChange);
  onVisibleTargetsChangeRef.current = props.onVisibleTargetsChange;
  const onIssuesRef = useRef(props.onIssues);
  onIssuesRef.current = props.onIssues;
  const onRequestChapterRef = useRef(props.onRequestChapter);
  onRequestChapterRef.current = props.onRequestChapter;
  const onFootnoteRef = useRef(props.onFootnote);
  onFootnoteRef.current = props.onFootnote;
  const onFootnoteCloseRef = useRef(props.onFootnoteClose);
  onFootnoteCloseRef.current = props.onFootnoteClose;
  const onExternalLinkRef = useRef(props.onExternalLink);
  onExternalLinkRef.current = props.onExternalLink;
  const onPreciseNavigationStatusRef = useRef(props.onPreciseNavigationStatus);
  onPreciseNavigationStatusRef.current = props.onPreciseNavigationStatus;
  const onImageActivationRef = useRef(props.onImageActivation);
  onImageActivationRef.current = props.onImageActivation;
  const onRestoreResultRef = useRef(props.onRestoreResult);
  onRestoreResultRef.current = props.onRestoreResult;
  const onUserReadingPositionChangeRef = useRef(props.onUserReadingPositionChange);
  onUserReadingPositionChangeRef.current = props.onUserReadingPositionChange;

  const isStandbyLayer = props.presentationStandby === true;
  const isTabSuspended = props.tabSuspended === true;
  const isOverlayInputPaused = !isStandbyLayer && !isTabSuspended && props.inputPaused === true;
  const tabSuspendedRef = useRef(isTabSuspended);
  tabSuspendedRef.current = isTabSuspended;
  const inputPausedRef = useRef(props.inputPaused === true || isTabSuspended);
  inputPausedRef.current = props.inputPaused === true || isTabSuspended;
  const presentationStandbyRef = useRef(isStandbyLayer);
  presentationStandbyRef.current = isStandbyLayer;
  const presentationHandoffRef = useRef(false);
  presentationHandoffRef.current = isStandbyLayer && props.presentationHandoff === true;
  const presentationInputRef = useRef(props.presentationInput);
  presentationInputRef.current = props.presentationInput;
  const imageSpreadWheelRef = useRef(props.imageSpreadWheel);
  imageSpreadWheelRef.current = props.imageSpreadWheel;
  const standbyThroughRef = useRef<number | null>(null);
  standbyThroughRef.current = isStandbyLayer && props.standbyPrepareThrough !== undefined ? props.standbyPrepareThrough : null;
  const livePreviewRef = useRef(props.livePreview === true);
  livePreviewRef.current = props.livePreview === true;
  const preloadAllowedRef = useRef(false);
  preloadAllowedRef.current = settings.preloadNextChapter === true && !book.fixedLayout && settings.readingMode !== "scroll";

  const turnPageRef = useRef<(dir: 1 | -1, source?: "wheel" | "key" | "ui", surface?: WheelHitSurface) => void>(() => {});
  const plainTapRef = useRef<(tap: PlainTapInfo) => void>(() => {});
  const claimsRepeatTapRef = useRef<(point: PlainTapPoint) => boolean>(() => false);
  const joinsRef = useRef<JoinedSpreads | null>(null);

  const invalidateAllSnapshots = (): void => {
    activeSlotRef.current?.paginator?.invalidateSnapshot?.();
    for (const slot of spareSlotsRef.current) slot.paginator?.invalidateSnapshot?.();
  };

  const chapterTurnBusyRef = useRef(false);
  const isSnapshotBlocked = (): boolean =>
    Boolean(propsSnapshotBlockedRef.current || (seamRef.current && !seamRef.current.seam.done) || chapterTurnBusyRef.current);
  const syncSnapshotBlocked = (): void => {
    const blocked = isSnapshotBlocked();
    activeSlotRef.current?.paginator?.setSnapshotBlocked?.(blocked);
    for (const slot of spareSlotsRef.current) slot.paginator?.setSnapshotBlocked?.(blocked);
  };
  const syncSnapshotBlockedRef = useRef(syncSnapshotBlocked);
  syncSnapshotBlockedRef.current = syncSnapshotBlocked;

  const liveSeamQuick = (): SeamSessionEntry | null => {
    const entry = seamRef.current;
    if (entry?.seam.done) {
      seamRef.current = null;
      idleGate.endHold(gateKeys.seamHoldKey);
      syncSnapshotBlockedRef.current();
    }
    return seamRef.current;
  };

  const visualPaint = usePagedVisualPaint({
    book,
    settings,
    visualPreferences: props.visualPreferences,
    compareOriginal: props.compareOriginal,
    visualSharpenAdjusting: props.visualSharpenAdjusting,
    activeFrame,
    idleGate,
    activeIframeRef,
    iframeForFrame,
    onVisualPaintChanged: invalidateAllSnapshots,
  });

  const ribbons = usePagedBookmarkRibbons({
    bookmarks: props.bookmarks,
    leafSlot: props.leafSlot,
    readerContainerRef,
    paginatorRef,
    activeSlotRef,
    joinsRef,
    liveSeam: liveSeamQuick,
  });

  const [chapterTurn] = useState(() =>
    new ChapterTurn({
      get container() { return readerContainerRef.current; },
      get stage() { return frameStageRef.current; },
      get axis() { return pageAxisSign(progressionNow()); },
      get progression() { return progressionNow(); },
      get touch() { return prefersCoarsePointer(); },
      get activeFrame() { return activeSlotRef.current?.frame as LiveReaderFrame | undefined; },
      get activeIframe() { return activeSlotRef.current?.iframe ?? null; },
      get surfaceBackground() { return visualPaint.cachedSurfaceBgRef.current; },
      get hasPhotoBackground() { return hasPhotoBackgroundRef.current; },
      get effectiveColumns() {
        const st = activeSlotRef.current?.state;
        return st?.status === "ready" ? st.effectiveColumns : undefined;
      },
      takeActiveCurlSheet: () => activeSlotRef.current?.paginator?.takeChapterSeamSheet?.() ?? null,
      getActiveCurlSource: () => activeSlotRef.current?.paginator?.getCurlSource?.() ?? null,
      isRetainedOutgoing: (iframe, index) =>
        spareSlotsRef.current.some(
          (slot) => slot.iframe === iframe && slot.spineIndex === index && slot.ready && slot.state.status === "ready",
        ),
      onRetainedOutgoingChange: (iframe) => {
        let next: LiveReaderFrame | null = null;
        if (iframe) {
          for (const frame of LIVE_READER_FRAMES) {
            if (iframeForFrame(frame) === iframe) {
              next = frame;
              break;
            }
          }
        }
        retainedOutgoingFrameRef.current = next;
        setRetainedOutgoingFrame(next);
        if (next === null && !preloadAllowedRef.current) {
          disposeAllSpareSlotsRef.current();
        }
      },
      gate: idleGate,
      holdKey: gateKeys.chapterTurnHoldKey,
      ribbons: (moving) => {
        chapterTurnBusyRef.current = moving;
        if (moving) ribbons.markRibbonMotion();
        else ribbons.refreshRibbonsRef.current();
        syncSnapshotBlockedRef.current();
      },
    }),
  );

  useEffect(() => {
    const turnAnimTimer = turnAnimTimerRef;
    const slideAnim = slideAnimRef;
    return () => {
      const timer = turnAnimTimer.current;
      if (timer) clearTimeout(timer);
      chapterTurn.clear(true);
      slideAnim.current?.cancel();
      slideAnim.current = null;
      idleGate.endHold(gateKeys.turnAnimHoldKey, { cooldown: false });
      idleGate.endHold(gateKeys.slideHoldKey, { cooldown: false });
    };
  }, [idleGate, gateKeys.turnAnimHoldKey, chapterTurn, gateKeys.slideHoldKey]);

  useLayoutEffect(() => {
    const stage = new ReaderFrameStage({
      container: () => readerContainerRef.current,
      frames: readerFrameElements,
    });
    frameStageRef.current = stage;
    stage.sync();
    return () => {
      stage.dispose();
      if (frameStageRef.current === stage) frameStageRef.current = null;
    };
  }, []);

  const fills = useMemo(
    () =>
      new ChapterFillCoordinator({
        book,
        get active() { return activeSlotRef.current; },
        get spares() { return spareSlotsRef.current; },
        get settings() { return latestRenderSettingsRef.current; },
        get projection() { return textProjectionVersionRef.current; },
        get motion() { return ribbons.leafSlotRef.current ? "none" as const : turnMotionRef.current; },
        get kind() { return chapterFillKindRef.current; },
        get resolveKind() { return resolveChapterFillKindRef.current; },
        neighbor: (index, direction) => chapterNeighborRef.current?.(index, direction) ?? nextLinearIndex(book, index, direction),
        onLeaves: (index, leaves) => onChapterLeavesRef.current?.(index, leaves),
      }),
    [book, ribbons.leafSlotRef],
  );

  const eligibleRef = useRef(props.seamTargetEligible);
  eligibleRef.current = props.seamTargetEligible;
  const chapterTrack = useMemo(
    () =>
      new ChapterTrack({
        fill: fills,
        get container() { return readerContainerRef.current; },
        eligible: (index) => eligibleRef.current?.(index) !== false,
      }),
    [fills],
  );

  const loadJoinNeighborRef = useRef<(index: number, existing?: PaginatorSlot) => Promise<void>>(async () => {});
  const joins = useMemo(
    () =>
      new JoinedSpreads({
        fill: fills,
        get active() { return activeSlotRef.current; },
        get container() { return readerContainerRef.current; },
        get seamActive() { return !!liveSeamQuick(); },
        notes: (index) => notesForChapterRef.current?.(index) ?? [],
        releaseInput(slot) {
          if (uiOwnerRef.current !== slot) return;
          uiOwnerRef.current = null;
          onFootnoteCloseRef.current();
          onSelectionContextMenuRef.current?.(null);
        },
        claim: (slot) => chapterTrack.claim(slot),
        changed: () => ribbons.refreshRibbonsRef.current(),
        moving(active) {
          idleGate.setHold(gateKeys.joinHoldKey, active);
          if (active) ribbons.markRibbonMotion(1200);
        },
        nextInput: () => ++motionInputIdRef.current,
        request(index, direction) {
          if (direction === 1) onRequestChapterRef.current(index);
          else onRequestChapterRef.current(index, { atEnd: true });
        },
        restore() {
          const state = paginatorRef.current?.getStateSnapshot();
          if (state?.status === "ready") onPageStateRef.current(state);
          ribbons.refreshRibbonsRef.current();
        },
        load: (index, slot) => loadJoinNeighborRef.current(index, slot),
        replay: (direction) => turnPageRef.current(direction, "ui"),
      }),
    // eslint-disable-next-line react-hooks/exhaustive-deps
    [fills, chapterTrack, server, idleGate, gateKeys.joinHoldKey],
  );
  joinsRef.current = joins;

  const isActiveSlot = (slot: PaginatorSlot): boolean =>
    activeSlotRef.current === slot && paginatorRef.current === slot.paginator && slot.paginator !== null;
  const isJoinHalf = (slot: PaginatorSlot): boolean => joins.live(slot);
  const isInputSlot = (slot: PaginatorSlot): boolean => isActiveSlot(slot) || isJoinHalf(slot);
  const uiSlot = (): PaginatorSlot | null => {
    const owner = uiOwnerRef.current;
    return owner && !isActiveSlot(owner) && isJoinHalf(owner) ? owner : null;
  };

  const resetAllWheelAccumulators = (): void => {
    outerWheelRef.current.reset();
    outerScrollWheelRef.current.reset();
    paginatorRef.current?.resetWheelAccumulator?.();
    for (const join of joins.attachments) {
      join.slot.paginator?.resetWheelAccumulator?.();
    }
  };

  const isWheelGestureSuppressed = (): boolean => {
    if (!chapterTransitionLockedRef.current) return false;
    if (Date.now() < chapterTransitionCooldownUntilRef.current) {
      resetAllWheelAccumulators();
      return true;
    }
    chapterTransitionLockedRef.current = false;
    resetAllWheelAccumulators();
    return false;
  };

  const triggerChapterTransitionWheelLock = (): void => {
    chapterTransitionLockedRef.current = true;
    chapterTransitionCooldownUntilRef.current = Date.now() + 300;
    resetAllWheelAccumulators();
  };

  const armChapterTransitionDisplaySettled = (): void => {
    chapterTransitionCooldownUntilRef.current = Date.now() + 120;
    resetAllWheelAccumulators();
  };

  const reportInternalNavigationSettled = (): void => {
    wheelTurnLimiter.reset();
    onInternalNavigationSettledRef.current();
  };

  const buildPaginatorRef = useRef<(slot: PaginatorSlot, background?: boolean) => ChapterPaginator>(null!);
  const setActiveFrameVisualRef = useRef<(frame: LiveReaderFrame) => void>(() => {});
  const publishActiveDisplayReadyRef = useRef<(options?: { seamless?: boolean }) => void>(() => {});
  const seamOpsRef = useRef<{
    clearSeamPrewarm: (opts?: { keepSlotVisible?: PaginatorSlot | null }) => void;
    scheduleSeamPrewarm: () => void;
    abortSeam: () => void;
    cancelSeam: () => void;
  } | null>(null);

  const preload = usePagedPreloadAndWarmup({
    book,
    server,
    settings,
    notes: props.notes,
    navigation: props.navigation,
    seamTargetEligible: props.seamTargetEligible,
    onFlowProgression: props.onFlowProgression,
    isStandbyLayer,
    isTabSuspended,
    isOverlayInputPaused,
    localIdleGate,
    idleGate,
    gateKeys,
    warmupIframeRef,
    secondaryIframeRef,
    tertiaryIframeRef,
    quaternaryIframeRef,
    quinaryIframeRef,
    iframeForFrame,
    activeSlotRef,
    spareSlotsRef,
    paginatorRef,
    activeIframeRef,
    spineIndexRef,
    autoAdvanceRef,
    lastStateRef,
    lastReadyEmptyRef,
    chapterNavigationRef,
    turnIntentRef,
    chapterTransitionLockedRef,
    scrollReverseDirRef,
    scrollReverseLockUntilRef,
    latestRenderSettingsRef,
    turnMotionRef,
    hasPhotoBackgroundRef,
    leafSlotRef: ribbons.leafSlotRef,
    preloadAllowedRef,
    livePreviewRef,
    tabSuspendedRef,
    presentationStandbyRef,
    standbyThroughRef,
    sparesStaleFromPreviewRef,
    chapterFillKindRef,
    resolveChapterFillKindRef,
    seamRef,
    trackRevealRef,
    seamReplayRef,
    fills,
    chapterTrack,
    joinsRef,
    chapterTurn,
    paintHandlesRef: visualPaint.paintHandlesRef,
    visualPaintActive: visualPaint.visualPaintActive,
    refreshSurfaceBackgroundCache: visualPaint.refreshSurfaceBackgroundCache,
    refreshRibbonsRef: ribbons.refreshRibbonsRef,
    updateSwipePreviewRef,
    turnPageRef,
    onPageStateRef,
    onVisibleTargetsChangeRef,
    onRequestChapterRef,
    buildPaginatorRef,
    setActiveFrameVisualRef,
    publishActiveDisplayReadyRef,
    triggerChapterTransitionWheelLock,
    seamOpsRef,
  });
  loadJoinNeighborRef.current = preload.loadJoinNeighbor;
  disposeAllSpareSlotsRef.current = preload.disposeSpareSlots;

  const seam = createPagedChapterSeamController({
    idleGate,
    prewarmTaskKey: gateKeys.prewarmTaskKey,
    seamHoldKey: gateKeys.seamHoldKey,
    preloadSchedule: preload.preloadSchedule,
    chapterTrack,
    joinsRef,
    seamRef,
    trackRevealRef,
    seamReplayRef,
    activeSlotRef,
    spareSlotsRef,
    paginatorRef,
    spineIndexRef,
    inputPausedRef,
    preloadAllowedRef,
    presentationStandbyRef,
    latestRenderSettingsRef,
    hasPhotoBackgroundRef,
    cachedSurfaceBgRef: visualPaint.cachedSurfaceBgRef,
    motionInputIdRef,
    onPageStateRef,
    onRequestChapterRef,
    refreshRibbonsRef: ribbons.refreshRibbonsRef,
    markRibbonMotion: ribbons.markRibbonMotion,
    syncVisualPaintDegraded: visualPaint.syncVisualPaintDegraded,
    syncSnapshotBlocked,
    isActiveSlot,
    resolvedTurnAnimation,
    backgroundHeld: preload.backgroundHeld,
    approachingChapterEdge: preload.approachingChapterEdge,
    getLeafSlot: () => props.leafSlot,
    getExternalSeam: () => props.externalSeam,
  });
  seamOpsRef.current = seam;

  const disposeSpareSlotsKeepingRetained = (): void => {
    const retained = chapterTurn.retainedOutgoingIframe;
    if (!retained) {
      preload.disposeSpareSlots();
      return;
    }
    joins.cancelWait();
    seam.clearSeamPrewarm();
    sparesStaleFromPreviewRef.current = false;
    preload.clearPreloadTimer();
    for (const slot of [...spareSlotsRef.current]) {
      if (slot.iframe !== retained) preload.disposeSpareSlot(slot);
    }
  };

  const queueAdjacentPreloadsSafe = (delayMs?: number): void => {
    if (!preloadAllowedRef.current && chapterTurn.retainedOutgoingIframe) {
      disposeSpareSlotsKeepingRetained();
      return;
    }
    preload.queueAdjacentPreloads(delayMs);
  };

  useEffect(() => {
    if (isTabSuspended) chapterTurn.clear();
  }, [isTabSuspended, chapterTurn]);

  const turns = usePagedTurnAndGestures({
    props,
    idleGate,
    gateKeys,
    wheelTurnLimiter,
    readerContainerRef,
    swipeHintRef,
    frameStageRef,
    activeSlotRef,
    activeIframeRef,
    paginatorRef,
    spineIndexRef,
    lastStateRef,
    chapterNavigationRef,
    turnIntentRef,
    outerWheelRef,
    outerScrollWheelRef,
    scrollReverseDirRef,
    scrollReverseLockUntilRef,
    sameDirThrottleUntilRef,
    latestRenderSettingsRef,
    preloadAllowedRef,
    inputPausedRef,
    imageSpreadWheelRef,
    ribbonMotionRef: ribbons.ribbonMotionRef,
    slideAnimRef,
    slideDragRef,
    motionDragRef,
    motionInputIdRef,
    turnAnimTimerRef,
    swipePreviewRef,
    swipeReleaseVelocityRef,
    coldSwipeRef,
    pendingColdCommitRef,
    updateSwipePreviewRef,
    commitSwipePreviewRef,
    turnPageRef,
    plainTapRef,
    claimsRepeatTapRef,
    seamRef,
    fills,
    joins,
    chapterTurn,
    preloadSchedule: preload.preloadSchedule,
    neighbor,
    progressionNow,
    resolvedTurnAnimation,
    isMotionTurn,
    markRibbonMotion: ribbons.markRibbonMotion,
    resetAllWheelAccumulators,
    isWheelGestureSuppressed,
    triggerChapterTransitionWheelLock,
    approachingChapterEdge: preload.approachingChapterEdge,
    queueAdjacentPreloads: queueAdjacentPreloadsSafe,
    pauseBackgroundWarmupForInput: preload.pauseBackgroundWarmupForInput,
    liveSeam: seam.liveSeam,
    abortSeam: seam.abortSeam,
    startSeam: seam.startSeam,
    startSeamTurn: seam.startSeamTurn,
  });

  const factory = createPagedPaginatorFactory({
    book,
    server,
    idleGate,
    gateKeys,
    wheelTurnLimiter,
    readerContainerRef,
    frameStageRef,
    activeFrameRef,
    setActiveFrame,
    activeSlotRef,
    spareSlotsRef,
    paginatorRef,
    uiOwnerRef,
    swipeSlotRef,
    slideAnimRef,
    spineIndexRef,
    autoAdvanceRef,
    lastStateRef,
    lastReadyEmptyRef,
    chapterNavigationRef,
    turnIntentRef,
    chapterTransitionLockedRef,
    scrollReverseDirRef,
    scrollReverseLockUntilRef,
    latestRenderSettingsRef,
    preloadAllowedRef,
    inputPausedRef,
    tabSuspendedRef,
    presentationStandbyRef,
    presentationHandoffRef,
    presentationInputRef,
    turnMotionRef,
    hasPhotoBackgroundRef,
    initialCurlWarmDoneRef,
    scheduleCurlTextureWarmup: preload.scheduleCurlTextureWarmup,
    isSnapshotBlocked,
    endTextRef,
    leafSlotRef: ribbons.leafSlotRef,
    fills,
    joinsRef,
    chapterTurn,
    paintHandlesRef: visualPaint.paintHandlesRef,
    cachedSurfaceBgRef: visualPaint.cachedSurfaceBgRef,
    visualPaintActive: visualPaint.visualPaintActive,
    refreshSurfaceBackgroundCache: visualPaint.refreshSurfaceBackgroundCache,
    refreshRibbonsRef: ribbons.refreshRibbonsRef,
    markRibbonMotion: ribbons.markRibbonMotion,
    updateSwipePreviewRef,
    commitSwipePreviewRef,
    turnPageRef,
    plainTapRef,
    claimsRepeatTapRef,
    onInternalLinkRef,
    onBeforeInternalNavigateRef,
    onDisplayReadyRef,
    onLayoutSettledRef,
    onSelectionContextMenuRef,
    onPageStateRef,
    onIssuesRef,
    onRequestChapterRef,
    onFootnoteRef,
    onFootnoteCloseRef,
    onExternalLinkRef,
    onPreciseNavigationStatusRef,
    onImageActivationRef,
    onRestoreResultRef,
    onUserReadingPositionChangeRef,
    getOnFlowProgression: () => props.onFlowProgression,
    getTextProjectionInput: () => ({
      preferences: props.textProjectionPreferences,
      compiled: props.textProjection,
    }),
    isActiveSlot,
    isJoinHalf,
    isInputSlot,
    progressionNow,
    routeWheelTurn: turns.routeWheelTurn,
    reportInternalNavigationSettled,
    resetAllWheelAccumulators,
    armChapterTransitionDisplaySettled,
    approachingChapterEdge: preload.approachingChapterEdge,
    fillStale: preload.fillStale,
    queueAdjacentPreloads: queueAdjacentPreloadsSafe,
    clearSeamPrewarm: seam.clearSeamPrewarm,
    scheduleSeamPrewarm: seam.scheduleSeamPrewarm,
  });
  buildPaginatorRef.current = factory.buildPaginator;
  setActiveFrameVisualRef.current = (frame) => {
    factory.setActiveFrameVisual(frame);
    chapterTurn.afterFrameReveal();
  };
  publishActiveDisplayReadyRef.current = factory.publishActiveDisplayReady;

  const navAndSettings = usePagedNavigationAndSettings({
    props,
    effSettings,
    endText,
    activeFrame,
    idleGate,
    gateKeys,
    wheelTurnLimiter,
    primaryIframeRef,
    readerContainerRef,
    iframeForFrame,
    activeSlotRef,
    spareSlotsRef,
    preloadInFlightSlotRef: preload.preloadInFlightSlotRef,
    warmupSlotRef: preload.warmupSlotRef,
    paginatorRef,
    activeIframeRef,
    textProjectionVersionRef,
    latestRenderSettingsRef,
    sparesStaleFromPreviewRef,
    preloadAllowedRef,
    livePreviewRef,
    tabSuspendedRef,
    presentationStandbyRef,
    presentationHandoffRef,
    standbyThroughRef,
    turnMotionRef,
    hasPhotoBackgroundRef,
    syncSnapshotBlocked,
    autoAdvanceRef,
    lastStateRef,
    chapterNavigationRef,
    turnIntentRef,
    outerWheelRef,
    scrollReverseDirRef,
    scrollReverseLockUntilRef,
    seamRef,
    fills,
    joins,
    chapterTurn,
    preloadSchedule: preload.preloadSchedule,
    paintHandlesRef: visualPaint.paintHandlesRef,
    refreshVisualPaintBackgrounds: visualPaint.refreshVisualPaintBackgrounds,
    refreshRibbonsRef: ribbons.refreshRibbonsRef,
    onPageStateRef,
    neighbor,
    buildPaginator: factory.buildPaginator,
    setActiveFrameVisual: (frame) => {
      if (chapterTurn.retainingOutgoing && !activeSlotRef.current?.ready) return;
      factory.setActiveFrameVisual(frame);
    },
    publishActiveDisplayReady: factory.publishActiveDisplayReady,
    liveWindowIndices: preload.liveWindowIndices,
    fillStale: preload.fillStale,
    missingLiveWarmup: preload.missingLiveWarmup,
    clearPreloadTimer: preload.clearPreloadTimer,
    disposeSpareSlot: preload.disposeSpareSlot,
    disposeSpareSlots: disposeSpareSlotsKeepingRetained,
    resetFullBookWarmup: preload.resetFullBookWarmup,
    queueAdjacentPreloads: queueAdjacentPreloadsSafe,
    pauseBackgroundWarmupForInput: preload.pauseBackgroundWarmupForInput,
    cacheDepartingChapter: preload.cacheDepartingChapter,
    promotePreparedChapter: preload.promotePreparedChapter,
    triggerChapterTransitionWheelLock,
    clearSeamPrewarm: seam.clearSeamPrewarm,
    scheduleSeamPrewarm: seam.scheduleSeamPrewarm,
    abortSeam: seam.abortSeam,
    cancelSeam: seam.cancelSeam,
    updateSwipePreviewRef,
  });

  usePagedImperativeHandle({
    ref,
    book,
    wheelTurnLimiter,
    readerContainerRef,
    paginatorRef,
    activeSlotRef,
    spareSlotsRef,
    activeIframeRef,
    slideAnimRef,
    slideDragRef,
    motionDragRef,
    turnAnimTimerRef,
    applyThemeInPlaceRef: navAndSettings.applyThemeInPlaceRef,
    updateSwipePreviewRef,
    commitSwipePreviewRef,
    turnPageRef,
    joins,
    chapterTurn,
    isJoinHalf,
    uiSlot,
    routeWheelTurn: turns.routeWheelTurn,
    triggerTurnAnimation: turns.triggerTurnAnimation,
    pauseBackgroundWarmupForInput: preload.pauseBackgroundWarmupForInput,
    reportInternalNavigationSettled,
    readScreenBookmarks: ribbons.readScreenBookmarks,
    liveSeam: seam.liveSeam,
    cancelSeam: seam.cancelSeam,
    seamReady: seam.seamReady,
    trackChain: seam.trackChain,
    revealTrack: seam.revealTrack,
    promotePreparedChapter: preload.promotePreparedChapter,
  });

  const vp = parseViewport(book.viewport);
  const overlayInputActive = props.inputPaused === true;
  const overlayStandby = !book.fixedLayout && !props.leafSlot && isOverlayMotion(turnMode);

  return (
    <>
      {overlayInputActive && (
        <style data-reader="overlay-input-gate">
          {`.reader[data-overlay-input="true"] iframe { pointer-events: none !important; }`}
        </style>
      )}
      <div
        ref={readerContainerRef}
        className="reader"
        data-overlay-input={overlayInputActive ? "true" : undefined}
        onWheel={turns.handleHostWheel}
        style={
          book.fixedLayout && vp
            ? { display: "flex", alignItems: "center", justifyContent: "center", padding: 12 }
            : undefined
        }
      >
        <div className={book.fixedLayout ? "reader-fixed-frames" : "reader-turn-surface"}>
          {(book.fixedLayout || settings.preloadNextChapter === true || activeFrame === "primary" || retainedOutgoingFrame === "primary" || overlayStandby) && (
            <iframe
              className={book.fixedLayout ? "reader-turn-surface" : undefined}
              sandbox="allow-same-origin"
              ref={frameRefCallbacks.primary}
              title={activeFrame === "primary" ? "chapter" : "preloaded chapter"}
              style={
                book.fixedLayout && vp
                  ? {
                      position: "relative",
                      inset: "auto",
                      width: "auto",
                      height: "auto",
                      aspectRatio: `${vp.w} / ${vp.h}`,
                      maxWidth: "100%",
                      maxHeight: "100%",
                    }
                  : undefined
              }
            />
          )}
          {!book.fixedLayout && (settings.preloadNextChapter === true || activeFrame === "secondary" || retainedOutgoingFrame === "secondary" || (overlayStandby && activeFrame === "primary")) && (
            <iframe
              sandbox="allow-same-origin"
              ref={frameRefCallbacks.secondary}
              title={activeFrame === "secondary" ? "chapter" : "preloaded chapter"}
            />
          )}
          {!book.fixedLayout && (settings.preloadNextChapter === true || activeFrame === "tertiary" || retainedOutgoingFrame === "tertiary") && (
            <iframe
              sandbox="allow-same-origin"
              ref={frameRefCallbacks.tertiary}
              title={activeFrame === "tertiary" ? "chapter" : "preloaded chapter"}
            />
          )}
          {!book.fixedLayout && (settings.preloadNextChapter === true || activeFrame === "quaternary" || retainedOutgoingFrame === "quaternary") && (
            <iframe
              sandbox="allow-same-origin"
              ref={frameRefCallbacks.quaternary}
              title={activeFrame === "quaternary" ? "chapter" : "preloaded chapter"}
            />
          )}
          {!book.fixedLayout && (settings.preloadNextChapter === true || activeFrame === "quinary" || retainedOutgoingFrame === "quinary") && (
            <iframe
              sandbox="allow-same-origin"
              ref={frameRefCallbacks.quinary}
              title={activeFrame === "quinary" ? "chapter" : "preloaded chapter"}
            />
          )}
          {!book.fixedLayout && settings.preloadNextChapter === true && (
            <iframe
              sandbox="allow-same-origin"
              ref={frameRefCallbacks.warmup}
              title="preloaded chapter"
            />
          )}
        </div>
        <div ref={visualPaint.visualOverlayRef} className="reader-visual-overlay-host" aria-hidden="true" />
        {!book.fixedLayout && (
          <BookmarkRibbonLayer marks={ribbons.ribbonMarks} cue={props.bookmarkCue ?? null} layerRef={ribbons.ribbonLayerRef} />
        )}
        {!props.onBoundarySwipePreview && <div ref={swipeHintRef} className="reader-swipe-hint" aria-hidden="true" />}
        {edgeTurnZoneSpecs(turns.tapRouting).map((zone) => (
          <EdgeTurnZone
            key={zone.side}
            direction={zone.direction}
            side={zone.sideProp}
            region={zone.region}
            hint={zone.hint}
          />
        ))}
      </div>
    </>
  );
});
