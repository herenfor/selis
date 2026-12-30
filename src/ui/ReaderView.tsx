import "./styles/readerStage.css";
import { forwardRef, useCallback, useEffect, useLayoutEffect, useMemo, useRef, useState } from "react";
import type { Book } from "../core/types";
import { nextLinearIndex } from "../core/book";
import { effectivePageProgression, isOverlayMotion, normalizeTurnAnimation } from "../render/settings";
import { DEFAULT_PAGE_GAP_PX, resolveLegacyPagedGeometry } from "../render/pageLayout";
import { buildLayoutIdentityKey } from "../features/reader-chrome/settingsUpdatePolicy";
import {
  isBackwardBoundaryNavigation,
  isBoundaryNavigation,
  navigationPreciseTarget,
} from "../features/reader-navigation/navigationCommand";
import { InteractionIdleGate } from "../features/reader-runtime/interactionIdleGate";
import { interactionBusy, onInteractionBusyChange } from "../platform/cloudSyncActivity";
import { ContinuousReaderView } from "./ContinuousReaderView";
import { ImageSpreadReaderView } from "./ImageSpreadReaderView";
import { SingleLeafSpreads, type SingleLeafSpread } from "./singleLeafSpreads";
import { createLeafChapterClassifier } from "./leafChapterCandidates";
import { EdgeTurnFeedbackContext, useEdgeTurnFeedbackOwner } from "./edgeTurnFeedback";
import {
  createReaderTapGeometry,
  ReaderTapRoutingContext,
  type ReaderTapRouting,
} from "./readerTapRouting";
import { TurnIntentBuffer, WheelTurnRateLimiter } from "./turnIntent";
import { traceHandoff } from "./handoffTrace";
import { useSeamPreparation } from "./useSeamPreparation";
import { planFrontRun } from "./frontRunPlan";
import {
  PAGED_LAYER,
  planPresentationLayers,
  standbyReaderProps,
  type PagedLayerKey,
  type PresentationPlan,
} from "./presentationStack";
import { prefersReducedMotion } from "./pagedSlide";
import {
  classifySettingsChange,
  effectiveReaderSettings,
  PagedLayoutTransactionCoordinator,
  readerSurfaceBackground,
  sameLayoutSettings,
  samePageMargins,
  sameRenderingSettings,
  type BoundarySwipePreview,
  type ReaderHandle,
  type ReaderViewProps,
} from "./readerView/types";
import { PagedReaderView } from "./readerView/PagedReaderView";
import { isOverlayPairWindowMode } from "./readerView/presentationWarmupPlanner";
import { usePresentationLayerSeam, type LayerSeamEntry } from "./readerView/usePresentationLayerSeam";

export {
  readerSurfaceBackground,
  effectiveReaderSettings,
  sameRenderingSettings,
  sameLayoutSettings,
  samePageMargins,
  classifySettingsChange,
  PagedLayoutTransactionCoordinator,
};
export type { BoundarySwipePreview, ReaderHandle, ReaderViewProps };

/** A16-3：开书预备的上限（屏数为主；图片尺寸接上前字节上限不起作用）。 */
const FRONT_RUN_BUDGET = { maxScreens: 10, maxBytes: 160 * 1024 * 1024 };

export const ReaderView = forwardRef<ReaderHandle, ReaderViewProps>(function ReaderView(props, ref) {
  const [localIdleGate] = useState<InteractionIdleGate | null>(() => (props.idleGate ? null : new InteractionIdleGate()));
  const idleGate = props.idleGate ?? localIdleGate!;
  const [wheelTurnLimiter] = useState(() => new WheelTurnRateLimiter());
  const edgeFeedback = useEdgeTurnFeedbackOwner();
  const host = useRef<HTMLDivElement>(null);
  const motionSurface = useRef<HTMLDivElement>(null);
  const motionGesture = useRef(false);
  const warmDirection = useRef<1 | -1>(1);
  const movingDirection = useRef<1 | -1 | null>(null);
  const hostIntent = useRef(new TurnIntentBuffer());
  const [classifiedTick, setClassifiedTick] = useState(0);

  const [width, setWidth] = useState(0);
  const [height, setHeight] = useState(0);
  const imageSpreads = useMemo(
    () =>
      new SingleLeafSpreads(
        props.book,
        createLeafChapterClassifier(props.book, (path, signal) => props.server.readTextFor(path, signal)),
      ),
    [props.book, props.server],
  );
  const [imagePlan, setImagePlan] = useState<{
    resolver: SingleLeafSpreads;
    index: number;
    spread: SingleLeafSpread | null;
  } | null>(null);
  const requestedSpread =
    props.settings.readingMode !== "scroll" && props.settings.columnsPerView === 2 && !props.book.fixedLayout;
  const layoutIdentity = buildLayoutIdentityKey(width, height, props.settings, props.userFonts);
  const { book, server, spineIndex, navigation } = props;
  const { id: commandId, explicitEpoch } = navigation;
  const preciseTarget = navigationPreciseTarget(navigation);
  const preparationScope = useMemo(
    () => ({ book, server, explicitEpoch, layoutIdentity }),
    [book, server, explicitEpoch, layoutIdentity],
  );
  const requestId = preciseTarget?.requestId;
  useLayoutEffect(() => {
    wheelTurnLimiter.reset();
  }, [wheelTurnLimiter, preparationScope, requestId]);

  const priorScope = useRef(preparationScope);
  if (priorScope.current !== preparationScope) {
    priorScope.current = preparationScope;
    warmDirection.current = isBackwardBoundaryNavigation(navigation) ? -1 : 1;
  }
  const navigationEpoch = useMemo(
    () => ({ preparationScope, spineIndex, commandId, preciseTarget }),
    [preparationScope, spineIndex, commandId, preciseTarget],
  );
  const currentEpoch = useRef<typeof navigationEpoch | null>(navigationEpoch);
  currentEpoch.current = navigationEpoch;

  const layerSeam = useRef<LayerSeamEntry<typeof navigationEpoch> | null>(null);
  const deferredReplan = useRef(false);
  const budgetCollapsedRef = useRef(false);
  const latestPropsRef = useRef(props);
  latestPropsRef.current = props;
  if (!props.server.mediaCacheBudgetExceeded) budgetCollapsedRef.current = false;

  const presentationInput = useMemo<NonNullable<ReaderViewProps["presentationInput"]>>(
    () => ({
      direction(direction) {
        if (layerSeam.current) {
          movingDirection.current = direction;
          return;
        }
        if (hostIntent.current.pendingDirection === -direction) {
          hostIntent.current.clear();
        }
        if (warmDirection.current === direction) return;
        warmDirection.current = direction;
        setClassifiedTick((tick) => tick + 1);
      },
      defer(direction) {
        const buffer = hostIntent.current;
        const epoch = currentEpoch.current;
        if (epoch && buffer.hasDisplayedOnce) buffer.defer(direction, epoch);
        traceHandoff?.({
          event: "intent",
          chapter: latestPropsRef.current.spineIndex,
          direction,
          reason: buffer.pendingDirection === direction ? "coalesced-until-ready" : "not-retained",
        });
      },
    }),
    [],
  );

  useEffect(() => {
    idleGate.setHold("interaction-activity", interactionBusy(), { cooldown: false });
    const unsubscribeActivity = onInteractionBusyChange((busy) => {
      idleGate.setHold("interaction-activity", busy);
    });
    return () => {
      unsubscribeActivity();
      idleGate.endHold("interaction-activity", { cooldown: false });
      idleGate.endHold("layer-seam", { cooldown: false });
      idleGate.endHold("layer-gesture", { cooldown: false });
      if (localIdleGate) idleGate.cancel();
    };
  }, [idleGate, localIdleGate]);

  const currentBook = useRef(imageSpreads);
  if (currentBook.current !== imageSpreads) {
    currentBook.current = imageSpreads;
    hostIntent.current = new TurnIntentBuffer();
  }
  useLayoutEffect(() => {
    currentEpoch.current = navigationEpoch;
    hostIntent.current.bind(navigationEpoch);
    return () => {
      if (currentEpoch.current === navigationEpoch) currentEpoch.current = null;
    };
  }, [navigationEpoch]);
  useLayoutEffect(() => {
    if (props.inputPaused || props.tabSuspended) hostIntent.current.clear();
  }, [props.inputPaused, props.tabSuspended]);

  const previousImageLayout = useRef(layoutIdentity);
  useEffect(() => {
    const element = host.current;
    if (!element) return;
    setWidth(element.clientWidth);
    setHeight(element.clientHeight);
    const observer = new ResizeObserver(() => {
      setWidth(element.clientWidth);
      setHeight(element.clientHeight);
    });
    observer.observe(element);
    return () => observer.disconnect();
  }, []);

  useEffect(() => {
    if (!requestedSpread) return;
    if (previousImageLayout.current !== layoutIdentity) {
      imageSpreads.retryRejected();
      previousImageLayout.current = layoutIdentity;
      setImagePlan(null);
    }
    const controller = new AbortController();
    void imageSpreads.resolve(props.spineIndex, controller.signal).then(
      (spread) => {
        if (!controller.signal.aborted) setImagePlan({ resolver: imageSpreads, index: props.spineIndex, spread });
      },
      () => {
        if (!controller.signal.aborted) setImagePlan({ resolver: imageSpreads, index: props.spineIndex, spread: null });
      },
    );
    return () => controller.abort();
  }, [imageSpreads, props.spineIndex, explicitEpoch, requestedSpread, layoutIdentity]);

  const effectiveImageGapPx =
    props.settings.spreadGapMode === "auto" ? DEFAULT_PAGE_GAP_PX : props.settings.gapPx;
  const imageGeometry = resolveLegacyPagedGeometry(
    Math.max(0, width - (props.settings.pageMarginsPx?.left ?? 0) - (props.settings.pageMarginsPx?.right ?? 0)),
    effectiveImageGapPx,
    2,
  );
  const cachedPair = imageSpreads.peek(props.spineIndex);
  const planned =
    cachedPair !== undefined
      ? cachedPair
      : imagePlan?.resolver === imageSpreads && imagePlan.index === props.spineIndex
        ? imagePlan.spread
        : null;
  const pair = requestedSpread && imageGeometry.columns === 2 ? planned : null;
  const spreadsShown = requestedSpread && imageGeometry.columns === 2;
  const seamTurnAnimation = normalizeTurnAnimation(props.settings.turnAnimation);
  const seamTurnPossible =
    props.settings.preloadNextChapter === true &&
    props.settings.seamlessChapterTurn === true &&
    (seamTurnAnimation === "slide" || isOverlayMotion(seamTurnAnimation)) &&
    !prefersReducedMotion();

  const bumpClassified = useCallback(() => {
    if (layerSeam.current) {
      deferredReplan.current = true;
      return;
    }
    setClassifiedTick((tick) => tick + 1);
  }, []);

  const chapterFillKind = useCallback(
    (index: number): "ordinary" | "isolated" | undefined => {
      if (!spreadsShown) return "ordinary";
      const spread = imageSpreads.peek(index);
      return spread === undefined ? undefined : spread === null ? "ordinary" : "isolated";
    },
    [spreadsShown, imageSpreads],
  );
  const resolveChapterFillKind = useCallback(
    async (index: number, signal: AbortSignal): Promise<"ordinary" | "isolated"> => {
      if (!spreadsShown) return "ordinary";
      return (await imageSpreads.resolve(index, signal)) === null ? "ordinary" : "isolated";
    },
    [spreadsShown, imageSpreads],
  );

  const stackOn = seamTurnPossible && requestedSpread && (spreadsShown || width === 0);
  const pagedLayerKey = useRef<PagedLayerKey>(PAGED_LAYER);
  const committed = useRef<{ scope: object; plan: PresentationPlan | null; layers: Map<string, number> }>({
    scope: preparationScope,
    plan: null,
    layers: new Map(),
  });
  const leafCounts = useRef<{ book: Book | null; layout: string; counts: Map<number, number> }>({
    book: null,
    layout: "",
    counts: new Map(),
  });
  if (leafCounts.current.book !== props.book || leafCounts.current.layout !== layoutIdentity) {
    leafCounts.current = { book: props.book, layout: layoutIdentity, counts: new Map() };
  }
  const frontRunWaitingRef = useRef(-1);
  const onChapterLeaves = useCallback(
    (index: number, leaves: number) => {
      const store = leafCounts.current;
      if (store.counts.get(index) === leaves) return;
      store.counts.set(index, leaves);
      if (frontRunWaitingRef.current === index) bumpClassified();
    },
    [bumpClassified],
  );

  const immediateOnly = isOverlayMotion(seamTurnAnimation) || props.server.mediaCacheBudgetExceeded;
  const overlayPairWindow =
    isOverlayPairWindowMode(seamTurnAnimation) && spreadsShown && !props.server.mediaCacheBudgetExceeded;
  const runDirection = immediateOnly || !spreadsShown ? 0 : warmDirection.current;
  const nextLinearAfterCurrent = nextLinearIndex(props.book, pair?.right ?? pair?.left ?? props.spineIndex, 1);
  const frontRunNeeded = pair !== null || (nextLinearAfterCurrent >= 0 && imageSpreads.peek(nextLinearAfterCurrent) !== null);
  const frontRun =
    stackOn && runDirection === 1 && frontRunNeeded
      ? planFrontRun({
          book: props.book,
          current: pair?.left ?? props.spineIndex,
          direction: 1,
          peek: (index) => (index === props.spineIndex && pair ? pair : imageSpreads.peek(index)),
          isLeafCandidate: (index) => imageSpreads.peekCandidate(index),
          knownLeaves: (index) => leafCounts.current.counts.get(index),
          imageBytes: () => 0,
          budget: FRONT_RUN_BUDGET,
        })
      : null;

  const previousPlan = committed.current.scope === preparationScope ? committed.current.plan : null;
  const boundaryEdge =
    isBoundaryNavigation(navigation) && navigation.target.kind === "boundary" ? navigation.target.edge : null;
  const incoming =
    !pair && boundaryEdge !== null
      ? previousPlan?.layers.find(
          (layer) =>
            layer.kind === "paged" &&
            layer.role === "standby" &&
            layer.spineIndex === props.spineIndex &&
            layer.edge === boundaryEdge,
        )
      : undefined;
  const liveSeamEntry = layerSeam.current;
  const frozenSeamPlan =
    stackOn && liveSeamEntry && liveSeamEntry.epoch === navigationEpoch && liveSeamEntry.pair === pair
      ? liveSeamEntry.plan
      : null;
  if (frozenSeamPlan && liveSeamEntry && warmDirection.current !== liveSeamEntry.warmDirection) {
    deferredReplan.current = true;
  }
  const plan: PresentationPlan | null =
    frozenSeamPlan ??
    (stackOn
      ? planPresentationLayers(props.book, props.spineIndex, pair, (index) => imageSpreads.peek(index), {
          key: incoming ? incoming.key : pagedLayerKey.current,
          warmDirection: props.server.mediaCacheBudgetExceeded ? 0 : warmDirection.current,
          immediateOnly,
          overlayPairWindow,
          previous: previousPlan?.layers,
          run: frontRun ? { units: frontRun.units, waitingFor: frontRun.waitingFor } : undefined,
          spineIndex: previousPlan ? committed.current.layers.get(pagedLayerKey.current) ?? -1 : -1,
        })
      : null);
  const lookaheadIndex = plan?.lookaheadIndex ?? -1;
  const frontRunWaiting = frontRun?.waitingFor ?? -1;
  frontRunWaitingRef.current = frontRunWaiting;

  const seamTargetEligible = useSeamPreparation({
    book: props.book,
    spineIndex: props.spineIndex,
    spreadsShown,
    seamTurnPossible,
    imageSpreads,
    pair,
    exitIndex: plan?.exitIndex ?? -1,
    lookaheadIndex,
    extraClassifyIndices: plan?.extraClassifyIndices,
    navigation: navigationEpoch,
    frontRunWaiting,
    revision: classifiedTick,
    onClassified: bumpClassified,
  });

  const tapGeometry = useMemo(() => createReaderTapGeometry(width, props.tapRegions), [width, props.tapRegions]);
  const bookProgression = effectivePageProgression(props.book.pageProgression, props.settings, props.book.fixedLayout);
  const [flow, setFlow] = useState<{ book: Book; progression: "ltr" | "rtl" } | null>(null);
  const progression = flow?.book === props.book ? flow.progression : bookProgression;
  const onFlowProgression = useCallback(
    (value: "ltr" | "rtl") => {
      setFlow((current) =>
        current?.book === props.book && current.progression === value ? current : { book: props.book, progression: value },
      );
    },
    [props.book],
  );
  const tapRouting = useMemo<ReaderTapRouting | null>(
    () =>
      props.tapRegions
        ? {
            device: props.tapRegions.device,
            preferences: props.tapRegions.preferences,
            progression,
            geometry: tapGeometry,
            hostLeft: () => host.current?.getBoundingClientRect().left ?? null,
            hostTop: () => host.current?.getBoundingClientRect().top ?? null,
            feedback: edgeFeedback,
          }
        : null,
    [props.tapRegions, progression, tapGeometry, edgeFeedback],
  );

  const stack = usePresentationLayerSeam({
    props,
    ref,
    stackOn,
    spreadsShown,
    plan,
    pair,
    imageSpreads,
    preparationScope,
    navigationEpoch,
    currentEpoch,
    hostIntent,
    warmDirection,
    movingDirection,
    deferredReplan,
    pagedLayerKey,
    committed,
    layerSeam,
    host,
    motionSurface,
    motionGesture,
    idleGate,
    wheelTurnLimiter,
    progression,
    tapRouting,
    presentationInput,
    setClassifiedTick,
  });

  let content;
  if (props.settings.readingMode === "scroll" && !props.book.fixedLayout) {
    content = <ContinuousReaderView {...props} ref={ref} idleGate={idleGate} />;
  } else if (plan && stack.renderedLayers) {
    content = stack.renderedLayers.map((layer) => {
      const main = layer.role === "main";
      const directionalNeighbor = warmDirection.current === 1 ? plan.nextKey : plan.prevKey;
      const layerProps = main
        ? props
        : standbyReaderProps(
            props,
            layer.spineIndex,
            layer.kind === "paged" ? layer.edge : "start",
            layer.kind === "paged" ? layer.prepareThrough : undefined,
          );
      const routedProps: ReaderViewProps = {
        ...layerProps,
        wheelTurnLimiter,
        presentationInput: main ? presentationInput : undefined,
        presentationLayout: layoutIdentity,
        presentationHandoff:
          !main && !props.inputPaused && !props.tabSuspended && (layer.key === directionalNeighbor || layer.key === plan.exitKey),
        onDisplayReady(ticket) {
          if (
            currentEpoch.current !== navigationEpoch ||
            stack.planRef.current?.mainKey !== plan.mainKey ||
            !stack.planRef.current.layers.some((entry) => entry.key === layer.key && entry.spineIndex === layer.spineIndex)
          ) {
            return;
          }
          if (!main) {
            traceHandoff?.({ event: "target-ready", chapter: props.spineIndex, target: layer.spineIndex });
            if (latestPropsRef.current.server.mediaCacheBudgetExceeded && !budgetCollapsedRef.current) {
              budgetCollapsedRef.current = true;
              bumpClassified();
            }
            queueMicrotask(() => {
              if (currentEpoch.current === navigationEpoch) stack.onStandbyReady(layer.key);
            });
            return;
          }
          traceHandoff?.({ event: "chapter-commit", chapter: props.spineIndex });
          props.onDisplayReady(ticket);
          queueMicrotask(() => {
            if (currentEpoch.current === navigationEpoch) stack.promoteInput();
          });
        },
      };
      const node =
        layer.kind === "paged" ? (
          <PagedReaderView
            {...routedProps}
            ref={stack.handleRefFor(layer.key)}
            idleGate={idleGate}
            onChapterLeaves={seamTurnPossible ? onChapterLeaves : undefined}
            onFlowProgression={main ? onFlowProgression : undefined}
            seamTargetEligible={seamTargetEligible}
            chapterFillKind={chapterFillKind}
            resolveChapterFillKind={resolveChapterFillKind}
            externalSeam={main ? stack.externalSeam : undefined}
            adoptedNavigation={stack.adoptedFor(layer, layerProps)}
          />
        ) : (
          <ImageSpreadReaderView
            {...routedProps}
            ref={stack.handleRefFor(layer.key)}
            idleGate={idleGate}
            spread={layer.spread}
            Page={PagedReaderView}
            externalSeam={main ? stack.externalSeam : undefined}
            adoptedNavigation={stack.adoptedFor(layer, layerProps)}
            onUnsupported={() => {
              imageSpreads.reject(layer.spread);
              if (main) setImagePlan({ resolver: imageSpreads, index: props.spineIndex, spread: null });
              else bumpClassified();
            }}
          />
        );
      return (
        <div
          key={layer.key}
          className="reader-layer"
          data-role={layer.role}
          ref={(element) => {
            if (element) stack.layerElements.current.set(layer.key, element);
            else stack.layerElements.current.delete(layer.key);
          }}
        >
          {node}
        </div>
      );
    });
  } else if (pair) {
    content = (
      <ImageSpreadReaderView
        key={`${pair.left}:${pair.right}`}
        {...props}
        ref={ref}
        spread={pair}
        Page={PagedReaderView}
        idleGate={idleGate}
        presentationLayout={layoutIdentity}
        wheelTurnLimiter={wheelTurnLimiter}
        onUnsupported={() => {
          imageSpreads.reject(pair);
          setImagePlan({ resolver: imageSpreads, index: props.spineIndex, spread: null });
        }}
      />
    );
  } else {
    content = (
      <PagedReaderView
        {...props}
        ref={ref}
        idleGate={idleGate}
        onFlowProgression={onFlowProgression}
        wheelTurnLimiter={wheelTurnLimiter}
        seamTargetEligible={seamTargetEligible}
        chapterFillKind={chapterFillKind}
        resolveChapterFillKind={resolveChapterFillKind}
      />
    );
  }

  return (
    <EdgeTurnFeedbackContext.Provider value={edgeFeedback}>
      <ReaderTapRoutingContext.Provider value={tapRouting}>
        <div ref={host} className="reader-presentation-host" onWheel={stack.handlePresentationHostWheel}>
          {content}
          <div ref={motionSurface} className="reader-seam-input" aria-hidden="true" />
        </div>
      </ReaderTapRoutingContext.Provider>
    </EdgeTurnFeedbackContext.Provider>
  );
});
