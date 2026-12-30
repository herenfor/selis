import {
  createRef,
  useCallback,
  useEffect,
  useImperativeHandle,
  useLayoutEffect,
  useRef,
  useState,
  type Dispatch,
  type ForwardedRef,
  type MutableRefObject,
  type RefObject,
  type SetStateAction,
  type WheelEvent as ReactWheelEvent,
} from "react";
import type { Book } from "../../core/types";
import {
  createChapterSeamFullBleedFlip,
  hasCachedFlipSpread,
  resolveFlipAnchorIframe,
  type ChapterSeamFlipSurface,
} from "../../render/bookFlipFullBleed";
import {
  createChapterSeamFullBleedCover,
  type ChapterSeamCoverSurface,
} from "../../render/coverFullBleed";
import type { ChapterSeamCurlSheet } from "../../render/curlPageMotion";
import { hasCachedCurlSpread, type CurlPageSource } from "../../render/readerViewportSnapshot";
import {
  PresentationSpreadWarmer,
  type SpreadWarmMode,
  type SpreadWarmTarget,
} from "../../render/presentationSpreadWarmup";
import { pageAxisSign } from "../../render/pagedDirection";
import { isOverlayMotion, normalizeTurnAnimation } from "../../render/settings";
import { installPlainTap } from "../../render/plainTap";
import { installPagedSwipe } from "../../render/pagedSwipe";
import type { InteractionIdleGate } from "../../features/reader-runtime/interactionIdleGate";
import {
  navigationPreciseTarget,
  type AdoptedNavigationCommand,
} from "../../features/reader-navigation/navigationCommand";
import { ChapterSeam, LAYER_COMMIT_BUDGET_MS, type ExternalSeam } from "../chapterSeam";
import { SeamGestureInput } from "../seamGestureInput";
import type { SingleLeafSpread, SingleLeafSpreads } from "../singleLeafSpreads";
import { presentationSeamTrack } from "../presentationSeamTrack";
import {
  orderPresentationLayers,
  PAGED_LAYER,
  type PagedLayerKey,
  type PresentationLayer,
  type PresentationPlan,
} from "../presentationStack";
import { edgeFeedbackKeyOf, routeHostBlankTurn, type ReaderTapRouting } from "../readerTapRouting";
import { normalizeWheelDeltaY, TurnIntentBuffer, WheelTurnAccumulator, type WheelTurnRateLimiter } from "../turnIntent";
import { allowPagedWheelTurn } from "../wheelTurnRouting";
import { traceHandoff } from "../handoffTrace";
import { prefersCoarsePointer, type ReaderHandle, type ReaderViewProps } from "./types";
import { notifyExternalSeamEnded } from "./usePagedChapterSeam";
import {
  isOverlayPairWindowMode,
  resolveSeamAvailability,
} from "./presentationWarmupPlanner";

/** Bounded wait for an in-flight standby layer before releasing a deferred turn intent. */
const STANDBY_READY_WAIT_MS = 250;
const PRESENTATION_SPREAD_WARM_TASK_KEY = "presentation-spread-warmup";

function frameOfSource(src: CurlPageSource | null | undefined): HTMLIFrameElement | null {
  return (src?.viewer?.ownerDocument?.defaultView?.frameElement as HTMLIFrameElement | null) ?? null;
}

function spreadTargetKey(layerKey: string, spineIndex: number, source: CurlPageSource): string {
  return `${layerKey}:${spineIndex}:${source.paintRevision ?? 0}:${Math.round(source.offset)}`;
}

export interface LayerSeamEntry<TEpoch> {
  epoch: TEpoch;
  plan: PresentationPlan;
  pair: SingleLeafSpread | null;
  warmDirection: 1 | -1;
  seam: ChapterSeam;
  external: ExternalSeam;
  revealed: HTMLElement[];
  tracked: ReaderHandle[];
  host: HTMLElement;
  landed: boolean;
  landedIndex: number;
  intent: TurnIntentBuffer;
  landedWatchdog: ReturnType<typeof setTimeout> | null;
}

export interface UsePresentationLayerSeamOptions<TEpoch extends {
  preparationScope: object;
  spineIndex: number;
  preciseTarget: unknown;
}> {
  readonly props: ReaderViewProps;
  readonly ref: ForwardedRef<ReaderHandle>;
  readonly stackOn: boolean;
  readonly spreadsShown: boolean;
  readonly plan: PresentationPlan | null;
  readonly pair: SingleLeafSpread | null;
  readonly imageSpreads: SingleLeafSpreads;
  readonly preparationScope: object;
  readonly navigationEpoch: TEpoch;
  readonly currentEpoch: MutableRefObject<TEpoch | null>;
  readonly hostIntent: MutableRefObject<TurnIntentBuffer>;
  readonly warmDirection: MutableRefObject<1 | -1>;
  readonly movingDirection: MutableRefObject<1 | -1 | null>;
  readonly deferredReplan: MutableRefObject<boolean>;
  readonly pagedLayerKey: MutableRefObject<PagedLayerKey>;
  readonly committed: MutableRefObject<{ scope: object; plan: PresentationPlan | null; layers: Map<string, number> }>;
  readonly layerSeam: MutableRefObject<LayerSeamEntry<TEpoch> | null>;
  readonly host: RefObject<HTMLDivElement>;
  readonly motionSurface: RefObject<HTMLDivElement>;
  readonly motionGesture: MutableRefObject<boolean>;
  readonly idleGate: InteractionIdleGate;
  readonly wheelTurnLimiter: WheelTurnRateLimiter;
  readonly progression: "ltr" | "rtl";
  readonly tapRouting: ReaderTapRouting | null;
  readonly presentationInput: NonNullable<ReaderViewProps["presentationInput"]>;
  readonly setClassifiedTick: Dispatch<SetStateAction<number>>;
}

export function usePresentationLayerSeam<TEpoch extends {
  preparationScope: object;
  spineIndex: number;
  preciseTarget: unknown;
}>(opts: UsePresentationLayerSeamOptions<TEpoch>) {
  const {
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
  } = opts;

  const layerHandles = useRef(new Map<string, RefObject<ReaderHandle>>());
  const layerElements = useRef(new Map<string, HTMLDivElement>());
  const renderedLayerOrder = useRef<string[]>([]);
  const mainDisplayReadyEpoch = useRef<TEpoch | null>(null);
  const standbyWaitTimer = useRef<ReturnType<typeof setTimeout> | null>(null);
  const bypassPrepareWaitRef = useRef(false);
  const [spreadWarmer] = useState(() => new PresentationSpreadWarmer());

  const clearStandbyWaitTimer = useCallback((): void => {
    if (standbyWaitTimer.current !== null) {
      clearTimeout(standbyWaitTimer.current);
      standbyWaitTimer.current = null;
    }
  }, []);

  const handleRefFor = (key: string): RefObject<ReaderHandle> => {
    let handleRef = layerHandles.current.get(key);
    if (!handleRef) {
      handleRef = createRef<ReaderHandle>();
      layerHandles.current.set(key, handleRef);
    }
    return handleRef;
  };

  const planRef = useRef(plan);
  planRef.current = plan;
  const trackSource = useRef<{ book: Book; pair: SingleLeafSpread | null; imageSpreads: SingleLeafSpreads }>({
    book: props.book,
    pair,
    imageSpreads,
  });
  trackSource.current = { book: props.book, pair, imageSpreads };
  const latestProps = useRef(props);
  latestProps.current = props;
  const progressionRef = useRef(progression);
  progressionRef.current = progression;
  const spreadsShownRef = useRef(spreadsShown);
  spreadsShownRef.current = spreadsShown;
  const tapRoutingRef = useRef(tapRouting);
  tapRoutingRef.current = tapRouting;

  const layerSeamWheel = useRef(new WheelTurnAccumulator());
  const [seamInput] = useState(() =>
    new SeamGestureInput({
      live: () => layerSeam.current,
      progression: () => progressionRef.current,
      previewCurrent: (dx, velocityPxPerMs) =>
        layerHandles.current.get(planRef.current?.mainKey ?? PAGED_LAYER)?.current?.previewSwipe?.(dx, velocityPxPerMs),
      turnCurrent: (direction) => {
        const current = layerHandles.current.get(planRef.current?.mainKey ?? PAGED_LAYER)?.current;
        if (direction === 1) current?.nextPage();
        else current?.prevPage();
      },
      pending: (direction) => {
        const moving = layerSeam.current;
        const intent = moving?.intent ?? hostIntent.current;
        if (moving && intent.pendingDirection !== direction) {
          traceHandoff?.({
            event: "intent",
            chapter: moving.epoch.spineIndex,
            direction: direction ?? undefined,
            reason: direction === null ? "seam-reservation-cancelled" : "seam-reservation",
          });
        }
        if (direction === null) intent.clear();
        else intent.defer(direction);
      },
    }),
  );

  useImperativeHandle(
    stackOn ? ref : null,
    () =>
      new Proxy({} as ReaderHandle, {
        get: (_target, property) => {
          if (layerSeam.current && (property === "nextPage" || property === "prevPage")) {
            return () => {
              idleGate.noteInput();
              seamInput.turn(property === "nextPage" ? 1 : -1);
            };
          }
          if (property === "pageMotionIdle") {
            return () => {
              if (layerSeam.current || idleGate.isHeld("layer-gesture")) return false;
              const handle = layerHandles.current.get(planRef.current?.mainKey ?? PAGED_LAYER)?.current;
              return handle?.pageMotionIdle?.() ?? true;
            };
          }
          const handle = layerHandles.current.get(planRef.current?.mainKey ?? PAGED_LAYER)?.current as
            | Record<PropertyKey, unknown>
            | null
            | undefined;
          const value = handle?.[property];
          return typeof value === "function" ? (value as (...args: unknown[]) => unknown).bind(handle) : value;
        },
      }),
    [idleGate, layerSeam, seamInput],
  );

  const renderedLayers = plan ? orderPresentationLayers(plan.layers, renderedLayerOrder.current) : null;

  useLayoutEffect(() => {
    if (plan && !pair) pagedLayerKey.current = plan.mainKey;
    renderedLayerOrder.current = renderedLayers?.map((layer) => layer.key) ?? [];
    committed.current = {
      scope: preparationScope,
      plan,
      layers: new Map(plan?.layers.map((layer) => [layer.key, layer.spineIndex]) ?? []),
    };
    for (const key of layerHandles.current.keys()) {
      if (!committed.current.layers.has(key)) layerHandles.current.delete(key);
    }
  });

  const adoptedFor = (layer: PresentationLayer, layerProps: ReaderViewProps): AdoptedNavigationCommand | null => {
    const previous = committed.current;
    const cmd = layerProps.navigation;
    if (!stackOn || previous.scope !== preparationScope || navigationPreciseTarget(cmd)) return null;
    const lastIndex = previous.layers.get(layer.key);
    const parkedPair =
      layer.kind === "pair" &&
      layer.role === "standby" &&
      lastIndex !== undefined &&
      layerHandles.current.get(layer.key)?.current?.seamReady?.("end");
    if (lastIndex !== layer.spineIndex && !parkedPair) return null;
    if (layer.kind === "paged") {
      if (cmd.target.kind !== "boundary" || cmd.settled) return null;
      const edge = cmd.target.edge;
      const parked = previous.plan?.layers.find((candidate) => candidate.key === layer.key);
      const preparedEdge = parked?.kind === "paged" && parked.role === "standby" && parked.edge === edge;
      if (!preparedEdge && !layerHandles.current.get(layer.key)?.current?.seamReady?.(edge)) return null;
    }
    return { spineIndex: layer.spineIndex, commandId: cmd.id };
  };

  const clearLayerSeam = useCallback((allowReturnReplay = false): void => {
    const entry = layerSeam.current;
    const latestDirection = movingDirection.current;
    const needsReplan = deferredReplan.current;
    movingDirection.current = null;
    deferredReplan.current = false;
    layerSeamWheel.current.reset();
    if (!entry) {
      motionGesture.current = false;
      idleGate.endHold("layer-gesture", { cooldown: false });
      idleGate.endHold("layer-seam", { cooldown: false });
      seamInput.cancel();
      return;
    }
    layerSeam.current = null;
    if (entry.landedWatchdog) clearTimeout(entry.landedWatchdog);
    const p = latestProps.current;
    const epoch = currentEpoch.current;
    const handoff =
      entry.landed &&
      entry.epoch.preparationScope === epoch?.preparationScope &&
      !epoch.preciseTarget &&
      entry.landedIndex === p.spineIndex &&
      !p.inputPaused &&
      !p.tabSuspended;
    const keepInput = handoff || (allowReturnReplay && epoch === entry.epoch);
    if (keepInput && latestDirection !== null) presentationInput.direction(latestDirection);
    if (needsReplan && !handoff && epoch === entry.epoch) setClassifiedTick((tick) => tick + 1);
    const pending = entry.intent.pendingDirection;
    if (pending !== null && keepInput && epoch) {
      hostIntent.current.bind(epoch);
      hostIntent.current.defer(pending, epoch);
    }
    if (!handoff) {
      motionGesture.current = false;
      idleGate.endHold("layer-gesture");
      seamInput.cancel();
    }
    entry.seam.dispose();
    notifyExternalSeamEnded(entry.seam);
    for (const element of entry.revealed) delete element.dataset.seamReveal;
    for (const handle of entry.tracked) handle.revealTrack?.(null);
    delete entry.host.dataset.chapterSeam;
    idleGate.endHold("layer-seam");
  }, [
    currentEpoch,
    deferredReplan,
    hostIntent,
    idleGate,
    layerSeam,
    motionGesture,
    movingDirection,
    presentationInput,
    seamInput,
    setClassifiedTick,
  ]);

  const inspectSpreadCache = useCallback((
    current: PresentationPlan,
    direction: 1 | -1,
    targetKey: string,
    mode: SpreadWarmMode,
  ): { readonly enforce: boolean; readonly missing: SpreadWarmTarget[] } => {
    const p = latestProps.current;
    if (
      typeof createImageBitmap !== "function" ||
      p.hasPhotoBackground ||
      p.server?.mediaCacheBudgetExceeded
    ) {
      return { enforce: false, missing: [] };
    }
    const mainHandle = layerHandles.current.get(current.mainKey)?.current;
    const targetHandle = layerHandles.current.get(targetKey)?.current;
    const earlierHandle = direction === 1 ? mainHandle : targetHandle;
    const laterHandle = direction === 1 ? targetHandle : mainHandle;
    const earlierLayerKey = direction === 1 ? current.mainKey : targetKey;
    const laterLayerKey = direction === 1 ? targetKey : current.mainKey;
    const earlierSpine = direction === 1 ? p.spineIndex : current.prevIndex;
    const laterSpine = direction === 1 ? current.nextIndex : p.spineIndex;
    const earlierSource = earlierHandle?.getCurlSource?.() ?? null;
    const laterSource = laterHandle?.getCurlSource?.() ?? null;
    if (!earlierSource) return { enforce: false, missing: [] };

    const isSpread =
      spreadsShownRef.current ||
      Boolean(trackSource.current.pair) ||
      Boolean(earlierSource.companion) ||
      Boolean(laterSource?.companion);

    if (mode === "flip") {
      if (!isSpread || !laterSource) return { enforce: false, missing: [] };
      const anchorIframe = resolveFlipAnchorIframe(earlierSource, laterSource, direction);
      if (!anchorIframe) return { enforce: false, missing: [] };
      const originSource = direction === 1 ? earlierSource : laterSource;
      const targetSource = direction === 1 ? laterSource : earlierSource;
      const originKey = direction === 1 ? earlierLayerKey : laterLayerKey;
      const dstKey = direction === 1 ? laterLayerKey : earlierLayerKey;
      const originSpine = direction === 1 ? earlierSpine : laterSpine;
      const dstSpine = direction === 1 ? laterSpine : earlierSpine;
      const missing: SpreadWarmTarget[] = [];
      if (!hasCachedFlipSpread(anchorIframe, originSource, { spreadSeam: true })) {
        missing.push({
          key: spreadTargetKey(originKey, originSpine, originSource),
          source: originSource,
          anchorIframe,
          getLatestRevision: () => layerHandles.current.get(originKey)?.current?.getCurlSource?.()?.paintRevision ?? -1,
        });
      }
      if (!hasCachedFlipSpread(anchorIframe, targetSource, { spreadSeam: true })) {
        missing.push({
          key: spreadTargetKey(dstKey, dstSpine, targetSource),
          source: targetSource,
          anchorIframe,
          getLatestRevision: () => layerHandles.current.get(dstKey)?.current?.getCurlSource?.()?.paintRevision ?? -1,
        });
      }
      return { enforce: true, missing };
    }

    // Curl mode: owner iframe is the main layer's iframe that executes `takeCurlSheet`.
    const ownerIframe = frameOfSource(direction === 1 ? earlierSource : laterSource);
    if (!ownerIframe) return { enforce: false, missing: [] };
    const missing: SpreadWarmTarget[] = [];
    if (!hasCachedCurlSpread(ownerIframe, earlierSource)) {
      missing.push({
        key: spreadTargetKey(earlierLayerKey, earlierSpine, earlierSource),
        source: earlierSource,
        anchorIframe: ownerIframe,
        getLatestRevision: () => layerHandles.current.get(earlierLayerKey)?.current?.getCurlSource?.()?.paintRevision ?? -1,
      });
    }
    if (isSpread && laterSource && !hasCachedCurlSpread(ownerIframe, laterSource)) {
      missing.push({
        key: spreadTargetKey(laterLayerKey, laterSpine, laterSource),
        source: laterSource,
        anchorIframe: ownerIframe,
        getLatestRevision: () => layerHandles.current.get(laterLayerKey)?.current?.getCurlSource?.()?.paintRevision ?? -1,
      });
    }
    return { enforce: true, missing };
  }, []);

  const evaluateSeamReadiness = useCallback((direction: 1 | -1): (
    | {
        readonly kind: "ready";
        readonly targetKey: string;
        readonly targetIndex: number;
        readonly edge: "start" | "end";
        readonly cacheOnly: boolean;
      }
    | {
        readonly kind: "preparing";
        readonly targetKey: string;
        readonly targetIndex: number;
        readonly edge: "start" | "end";
        readonly reason: "waiting-for-standby" | "waiting-for-spread-cache";
        readonly missingTarget?: SpreadWarmTarget;
      }
    | {
        readonly kind: "unavailable";
        readonly reason: "book-edge" | "no-standby" | "no-host" | "unsupported";
      }
  ) => {
    const current = planRef.current;
    const mode = normalizeTurnAnimation(latestProps.current.settings.turnAnimation);
    const hostElement = host.current;
    const mainElement = current ? layerElements.current.get(current.mainKey) : undefined;
    const base = resolveSeamAvailability({
      plan: current,
      direction,
      supported: isOverlayPairWindowMode(mode),
      hasHost: Boolean(hostElement && hostElement.clientWidth > 0 && mainElement),
      isTargetReady: (targetKey, edge) =>
        layerHandles.current.get(targetKey)?.current?.seamReady?.(edge) === true,
    });
    if (base.kind === "unavailable") return base;
    if (base.kind === "preparing") {
      return { ...base, reason: "waiting-for-standby" };
    }
    if (!current || bypassPrepareWaitRef.current || !isOverlayPairWindowMode(mode)) {
      return { ...base, cacheOnly: false };
    }
    const cache = inspectSpreadCache(current, direction, base.targetKey, mode);
    if (cache.enforce && cache.missing.length > 0) {
      return {
        kind: "preparing",
        targetKey: base.targetKey,
        targetIndex: base.targetIndex,
        edge: base.edge,
        reason: "waiting-for-spread-cache",
        missingTarget: cache.missing[0],
      };
    }
    return { ...base, cacheOnly: cache.enforce };
  }, [host, inspectSpreadCache]);

  const flushHostIntent = useCallback((epoch: TEpoch): void => {
    clearStandbyWaitTimer();
    const pending = hostIntent.current.markReady(epoch);
    if (pending !== null) seamInput.turn(pending);
  }, [clearStandbyWaitTimer, hostIntent, seamInput]);

  const armStandbyWaitTimer = useCallback((epoch: TEpoch): void => {
    if (standbyWaitTimer.current !== null) return;
    standbyWaitTimer.current = setTimeout(() => {
      standbyWaitTimer.current = null;
      if (
        currentEpoch.current !== epoch ||
        mainDisplayReadyEpoch.current !== epoch ||
        layerSeam.current ||
        latestProps.current.inputPaused ||
        latestProps.current.tabSuspended
      ) {
        return;
      }
      const pending = hostIntent.current.pendingDirection;
      if (pending === null) return;
      traceHandoff?.({
        event: "intent",
        chapter: latestProps.current.spineIndex,
        direction: pending,
        reason: "standby-wait-timeout",
      });
      bypassPrepareWaitRef.current = true;
      try {
        flushHostIntent(epoch);
      } finally {
        bypassPrepareWaitRef.current = false;
      }
    }, STANDBY_READY_WAIT_MS);
  }, [currentEpoch, flushHostIntent, hostIntent, layerSeam]);

  const onSpreadReadyRef = useRef<() => void>(() => {});

  const triggerUrgentWarm = useCallback((target: SpreadWarmTarget, mode: SpreadWarmMode): void => {
    const p = latestProps.current;
    if (p.hasPhotoBackground || p.server?.mediaCacheBudgetExceeded || p.inputPaused || p.tabSuspended) return;
    spreadWarmer.warmUrgent(target, {
      mode,
      hasPhotoBackground: Boolean(p.hasPhotoBackground),
      idleGate,
      allowDuringGesture: true,
      onWarmed: () => onSpreadReadyRef.current(),
    });
  }, [idleGate, spreadWarmer]);

  const scheduleSpreadWarmup = useCallback((): void => {
    const current = planRef.current;
    const p = latestProps.current;
    const mode = normalizeTurnAnimation(p.settings.turnAnimation);
    if (
      !current ||
      layerSeam.current ||
      !isOverlayPairWindowMode(mode) ||
      p.inputPaused ||
      p.tabSuspended ||
      p.hasPhotoBackground ||
      p.server?.mediaCacheBudgetExceeded ||
      typeof createImageBitmap !== "function"
    ) {
      spreadWarmer.cancelSchedule();
      return;
    }

    const dir = warmDirection.current;
    const dirKey = dir === 1 ? current.nextKey : current.prevKey;
    const oppKey = dir === 1 ? current.prevKey : current.nextKey;
    const byKey = new Map(current.layers.map((layer) => [layer.key, layer]));
    const orderedLayers: PresentationLayer[] = [];
    const seen = new Set<string>();
    const pushKey = (key: string | null): void => {
      if (!key || seen.has(key)) return;
      const layer = byKey.get(key);
      if (!layer) return;
      seen.add(key);
      orderedLayers.push(layer);
    };
    pushKey(current.mainKey);
    pushKey(dirKey);
    pushKey(oppKey);
    const mainSpine = p.spineIndex;
    const remaining = current.layers
      .filter((layer) => !seen.has(layer.key))
      .sort((a, b) => {
        const distDiff = Math.abs(a.spineIndex - mainSpine) - Math.abs(b.spineIndex - mainSpine);
        if (distDiff !== 0) return distDiff;
        const aInDir = Math.sign(a.spineIndex - mainSpine) === dir ? 0 : 1;
        const bInDir = Math.sign(b.spineIndex - mainSpine) === dir ? 0 : 1;
        return aInDir - bInDir;
      });
    for (const layer of remaining) orderedLayers.push(layer);

    const targets: SpreadWarmTarget[] = [];
    for (const layer of orderedLayers) {
      const handle = layerHandles.current.get(layer.key)?.current;
      if (!handle) continue;
      if (layer.role === "standby") {
        const edge = layer.kind === "paged" ? layer.edge : "start";
        if (handle.seamReady?.(edge) !== true) continue;
      }
      const source = handle.getCurlSource?.();
      if (!source) continue;
      const anchorIframe = mode === "flip" ? resolveFlipAnchorIframe(source, null, 1) : frameOfSource(source);
      if (!anchorIframe) continue;
      targets.push({
        key: spreadTargetKey(layer.key, layer.spineIndex, source),
        source,
        anchorIframe,
        getLatestRevision: () => layerHandles.current.get(layer.key)?.current?.getCurlSource?.()?.paintRevision ?? -1,
      });
    }

    if (targets.length === 0) {
      spreadWarmer.cancelSchedule();
      return;
    }
    spreadWarmer.schedule(targets, {
      mode,
      hasPhotoBackground: Boolean(p.hasPhotoBackground),
      idleGate,
      taskKey: PRESENTATION_SPREAD_WARM_TASK_KEY,
      onWarmed: () => onSpreadReadyRef.current(),
    });
  }, [idleGate, layerSeam, spreadWarmer, warmDirection]);

  /** Single owner reconciling any pending host turn intent with standby/cache readiness. */
  const reconcilePendingIntent = useCallback((options?: { readonly traceWait?: boolean }): void => {
    const epoch = currentEpoch.current;
    if (
      !epoch ||
      mainDisplayReadyEpoch.current !== epoch ||
      layerSeam.current ||
      latestProps.current.inputPaused ||
      latestProps.current.tabSuspended
    ) {
      clearStandbyWaitTimer();
      return;
    }
    const pending = hostIntent.current.pendingDirection;
    if (pending === null) {
      clearStandbyWaitTimer();
      hostIntent.current.markReady(epoch);
      return;
    }
    const readiness = evaluateSeamReadiness(pending);
    if (readiness.kind === "preparing") {
      const mode = normalizeTurnAnimation(latestProps.current.settings.turnAnimation);
      if (readiness.missingTarget && isOverlayPairWindowMode(mode)) {
        triggerUrgentWarm(readiness.missingTarget, mode);
      }
      if (options?.traceWait) {
        traceHandoff?.({
          event: "intent",
          chapter: latestProps.current.spineIndex,
          target: readiness.targetIndex,
          direction: pending,
          reason: readiness.reason,
        });
      }
      armStandbyWaitTimer(epoch);
      return;
    }
    flushHostIntent(epoch);
  }, [
    armStandbyWaitTimer,
    clearStandbyWaitTimer,
    currentEpoch,
    evaluateSeamReadiness,
    flushHostIntent,
    hostIntent,
    layerSeam,
    triggerUrgentWarm,
  ]);

  onSpreadReadyRef.current = reconcilePendingIntent;

  const promoteInput = useCallback((): void => {
    const epoch = currentEpoch.current;
    if (!epoch) return;
    // Record display readiness independently of pause/suspend so resuming never disables deferred replay.
    mainDisplayReadyEpoch.current = epoch;
    if (layerSeam.current || latestProps.current.inputPaused || latestProps.current.tabSuspended) return;
    seamInput.promoted();
    scheduleSpreadWarmup();
    reconcilePendingIntent({ traceWait: true });
  }, [currentEpoch, layerSeam, reconcilePendingIntent, scheduleSpreadWarmup, seamInput]);

  const onStandbyReady = useCallback((_layerKey: string): void => {
    scheduleSpreadWarmup();
    reconcilePendingIntent();
  }, [reconcilePendingIntent, scheduleSpreadWarmup]);

  const externalSeam = useCallback((
    direction: 1 | -1,
    options?: { readonly deferIfPreparing?: boolean },
  ): ExternalSeam | "deferred" | null => {
    const live = layerSeam.current;
    if (live && !live.seam.done) return { ...live.external, fresh: false };
    const current = planRef.current;
    const epoch = currentEpoch.current;
    if (!current || !epoch) return null;
    const mode = normalizeTurnAnimation(latestProps.current.settings.turnAnimation);
    const motion = isOverlayMotion(mode) ? mode : "slide";
    const overlayWindow = isOverlayPairWindowMode(mode);
    const bypassWait = bypassPrepareWaitRef.current;
    const deferPendingTurn = (targetIndex: number, reason: string): "deferred" => {
      presentationInput.direction(direction);
      hostIntent.current.bind(epoch);
      hostIntent.current.defer(direction, epoch);
      if (hostIntent.current.pendingDirection !== null) armStandbyWaitTimer(epoch);
      else clearStandbyWaitTimer();
      traceHandoff?.({
        event: "intent",
        chapter: latestProps.current.spineIndex,
        target: targetIndex,
        direction,
        reason,
      });
      return "deferred";
    };

    const readiness = overlayWindow
      ? evaluateSeamReadiness(direction)
      : (() => {
          const base = resolveSeamAvailability({
            plan: current,
            direction,
            isTargetReady: (key, edge) => layerHandles.current.get(key)?.current?.seamReady?.(edge) === true,
          });
          return base.kind === "ready"
            ? { ...base, cacheOnly: false }
            : base.kind === "preparing"
              ? { ...base, reason: "waiting-for-standby" as const, missingTarget: undefined }
              : base;
        })();

    if (readiness.kind !== "ready") {
      if (readiness.kind === "preparing" && overlayWindow && !bypassWait) {
        if (readiness.missingTarget && isOverlayPairWindowMode(mode)) {
          triggerUrgentWarm(readiness.missingTarget, mode);
        }
        if (options?.deferIfPreparing) return deferPendingTurn(readiness.targetIndex, readiness.reason);
        return null;
      }
      presentationInput.direction(direction);
      if (readiness.kind === "preparing" || readiness.reason === "no-standby") {
        traceHandoff?.({
          event: "seam-fallback",
          chapter: latestProps.current.spineIndex,
          target: direction === 1 ? current.nextIndex : current.prevIndex,
          direction,
          reason: readiness.kind === "preparing" ? "target-not-ready" : "no-standby",
        });
      }
      return null;
    }

    const { targetKey, targetIndex, cacheOnly } = readiness;
    const target = layerHandles.current.get(targetKey)?.current;
    if (!target) {
      presentationInput.direction(direction);
      return null;
    }
    const mainElement = layerElements.current.get(current.mainKey);
    const targetElement = layerElements.current.get(targetKey);
    const hostElement = host.current;
    const width = hostElement?.clientWidth ?? 0;
    if (!mainElement || !targetElement || !hostElement || !(width > 0)) {
      presentationInput.direction(direction);
      return null;
    }

    const origin = latestProps.current.spineIndex;
    const source = trackSource.current;
    const { screens, at, elements: trackElements } = presentationSeamTrack({
      motion,
      direction,
      plan: current,
      book: source.book,
      pair: source.pair,
      spineIndex: latestProps.current.spineIndex,
      targetKey,
      targetIndex,
      peek: (index) => source.imageSpreads.peek(index),
      ready: (key, edge) => layerHandles.current.get(key)?.current?.seamReady?.(edge) === true,
      inner: (key, dir) => layerHandles.current.get(key)?.current?.trackChain?.(dir) ?? null,
      layerElement: (key) => layerElements.current.get(key),
    });
    const mainHandle = layerHandles.current.get(current.mainKey)?.current;
    let curlSheet: ChapterSeamCurlSheet | null = null;
    let flipSurface: ChapterSeamFlipSurface | null = null;
    let coverSurface: ChapterSeamCoverSurface | null = null;
    if (motion === "curl") {
      const takeOpts = cacheOnly ? { cacheOnly: true } : undefined;
      // Pass the exact CurlPageSource inspected by `evaluateSeamReadiness` in both directions
      // so forward paged curl never mismatches fractional scrollLeft vs snapLeft.
      const earlierSource = (direction === 1 ? mainHandle : target)?.getCurlSource?.() ?? null;
      curlSheet = earlierSource
        ? (mainHandle?.takeCurlSheet?.(earlierSource, takeOpts) ?? null)
        : (direction === 1 ? (mainHandle?.takeCurlSheet?.(undefined, takeOpts) ?? null) : null);
      if (cacheOnly && !curlSheet) {
        if (options?.deferIfPreparing) return deferPendingTurn(targetIndex, "waiting-for-spread-cache");
        return null;
      }
    } else if (motion === "flip") {
      const earlierSource = (direction === 1 ? mainHandle : target)?.getCurlSource?.() ?? null;
      const laterSource = (direction === 1 ? target : mainHandle)?.getCurlSource?.() ?? null;
      const isSpread =
        spreadsShownRef.current ||
        Boolean(source.pair) ||
        Boolean(earlierSource?.companion) ||
        Boolean(laterSource?.companion);
      const anchorIframe = resolveFlipAnchorIframe(earlierSource, laterSource, direction);
      if (earlierSource && anchorIframe && (!isSpread || laterSource)) {
        flipSurface = createChapterSeamFullBleedFlip({
          iframe: anchorIframe,
          mountAnchor: trackElements[at],
          earlier: earlierSource,
          later: isSpread ? laterSource : undefined,
          progression: progressionRef.current,
          spread: isSpread,
          direction,
          hasPhotoBackground: Boolean(latestProps.current.hasPhotoBackground),
          cacheOnly,
        });
        if (cacheOnly && isSpread && !flipSurface) {
          if (options?.deferIfPreparing) return deferPendingTurn(targetIndex, "waiting-for-spread-cache");
          return null;
        }
      }
    } else if (motion === "cover") {
      const outgoingSource = mainHandle?.getCurlSource?.() ?? null;
      const anchorIframe = resolveFlipAnchorIframe(outgoingSource, target?.getCurlSource?.() ?? null, direction);
      if (outgoingSource && anchorIframe) {
        coverSurface = createChapterSeamFullBleedCover({
          iframe: anchorIframe,
          outgoing: outgoingSource,
          progression: progressionRef.current,
          direction,
          hasPhotoBackground: Boolean(latestProps.current.hasPhotoBackground),
          cacheOnly,
        });
      }
    }
    idleGate.beginHold("layer-seam");
    let seam: ChapterSeam | null = null;
    try {
      seam = new ChapterSeam({
        direction,
        current: trackElements[at],
        neighbor: trackElements[at + direction],
        track: trackElements,
        motion,
        width,
        progression: progressionRef.current,
        touch: prefersCoarsePointer(),
        handoff: true,
        curlSheet,
        flipSurface,
        coverSurface,
        laterSource: curlSheet?.setLaterSource ? (direction === 1 ? target : mainHandle)?.getCurlSource?.() : null,
        onSettled: (landed) => {
          const entry = layerSeam.current;
          if (!entry || entry.seam !== seam || currentEpoch.current !== epoch) return;
          const screen = landed && seam.settledScreen !== null ? screens[seam.settledScreen] : null;
          traceHandoff?.({
            event: "seam-settle",
            chapter: origin,
            target: screen?.spineIndex,
            direction,
            reason: screen ? undefined : "returned",
          });
          if (!screen) {
            clearLayerSeam(true);
            queueMicrotask(() => {
              if (currentEpoch.current === epoch) promoteInput();
            });
            return;
          }
          entry.landed = true;
          entry.landedIndex = screen.spineIndex;
          if (movingDirection.current !== null) warmDirection.current = movingDirection.current;
          const landedLayer = current.layers.find((layer) => layer.key === screen.key);
          if (landedLayer?.kind === "paged") pagedLayerKey.current = landedLayer.key;
          if (
            screen.inner &&
            landedLayer &&
            layerHandles.current.get(landedLayer.key)?.current?.landTrack?.(screen.spineIndex)
          ) {
            committed.current.layers.set(landedLayer.key, screen.spineIndex);
          }
          if (entry.landedWatchdog) clearTimeout(entry.landedWatchdog);
          entry.landedWatchdog = setTimeout(() => {
            if (layerSeam.current !== entry) return;
            traceHandoff?.({
              event: "seam-fallback",
              chapter: origin,
              target: screen.spineIndex,
              direction,
              reason: "commit-not-acknowledged",
            });
            clearLayerSeam();
          }, LAYER_COMMIT_BUDGET_MS);
          latestProps.current.onRequestChapter(screen.spineIndex, screen.atEnd ? { atEnd: true } : undefined);
        },
        onFault: (error, targetScreen) => {
          const entry = layerSeam.current;
          if (!entry || entry.seam !== seam || currentEpoch.current !== epoch) return;
          const fallback = targetScreen === null ? null : screens[targetScreen];
          traceHandoff?.({
            event: "seam-fallback",
            chapter: origin,
            target: fallback?.spineIndex,
            direction,
            reason: error instanceof Error ? error.message : "animation-fault",
          });
          clearLayerSeam();
          if (fallback) latestProps.current.onRequestChapter(fallback.spineIndex, fallback.atEnd ? { atEnd: true } : undefined);
        },
      });
    } catch {
      curlSheet?.release();
      flipSurface?.remove();
      coverSurface?.remove();
      idleGate.endHold("layer-seam", { cooldown: false });
      presentationInput.direction(direction);
      traceHandoff?.({ event: "seam-fallback", chapter: origin, target: targetIndex, direction, reason: "construction" });
      return null;
    }
    const revealed = screens
      .filter((screen) => !screen.inner && screen.key !== current.mainKey)
      .map((screen) => layerElements.current.get(screen.key)!);
    for (const element of revealed) element.dataset.seamReveal = "true";
    const tracked: ReaderHandle[] = [];
    for (const key of new Set(screens.filter((screen) => screen.inner).map((screen) => screen.key))) {
      const handle = layerHandles.current.get(key)?.current;
      if (!handle?.revealTrack) continue;
      handle.revealTrack(screens.filter((screen) => screen.inner && screen.key === key).map((screen) => screen.spineIndex));
      tracked.push(handle);
    }
    hostElement.dataset.chapterSeam = direction === 1 ? "next" : "prev";
    const external: ExternalSeam = {
      seam,
      input: seamInput,
      targetIndex,
      fresh: true,
      cancel: () => {
        const entry = layerSeam.current;
        if (entry?.seam === seam && !entry.landed) clearLayerSeam();
      },
    };
    clearStandbyWaitTimer();
    spreadWarmer.cancel();
    hostIntent.current.clear();
    layerSeam.current = {
      epoch,
      plan: current,
      pair: source.pair,
      warmDirection: warmDirection.current,
      seam,
      external,
      revealed,
      tracked,
      host: hostElement,
      landed: false,
      landedIndex: targetIndex,
      intent: new TurnIntentBuffer(),
      landedWatchdog: null,
    };
    presentationInput.direction(direction);
    traceHandoff?.({ event: "seam-start", chapter: origin, target: targetIndex, direction });
    return external;
  }, [
    armStandbyWaitTimer,
    clearLayerSeam,
    clearStandbyWaitTimer,
    committed,
    currentEpoch,
    evaluateSeamReadiness,
    host,
    hostIntent,
    idleGate,
    layerSeam,
    movingDirection,
    pagedLayerKey,
    presentationInput,
    promoteInput,
    seamInput,
    spreadWarmer,
    triggerUrgentWarm,
    warmDirection,
  ]);

  const mainKey = plan?.mainKey ?? null;
  useLayoutEffect(() => {
    return () => {
      mainDisplayReadyEpoch.current = null;
    };
  }, [mainKey, navigationEpoch]);

  useLayoutEffect(() => {
    return () => {
      clearStandbyWaitTimer();
      clearLayerSeam();
    };
  }, [clearLayerSeam, clearStandbyWaitTimer, mainKey, navigationEpoch, props.inputPaused, props.tabSuspended]);

  useEffect(() => {
    reconcilePendingIntent();
  }, [plan, props.inputPaused, props.tabSuspended, props.settings.turnAnimation, reconcilePendingIntent]);

  // Only cancel in-flight urgent warming when the navigation epoch, mode, or eligibility actually changes.
  useEffect(() => {
    return () => spreadWarmer.cancel();
  }, [
    mainKey,
    navigationEpoch,
    props.hasPhotoBackground,
    props.inputPaused,
    props.server?.mediaCacheBudgetExceeded,
    props.settings.turnAnimation,
    props.tabSuspended,
    spreadWarmer,
  ]);

  // Routine plan rerenders replace only the background idle schedule without aborting urgent warming.
  useEffect(() => {
    scheduleSpreadWarmup();
    return () => spreadWarmer.cancelSchedule();
  }, [
    plan,
    props.hasPhotoBackground,
    props.inputPaused,
    props.server?.mediaCacheBudgetExceeded,
    props.settings.turnAnimation,
    props.tabSuspended,
    scheduleSpreadWarmup,
    spreadWarmer,
    spreadsShown,
  ]);

  useEffect(() => {
    return () => {
      clearStandbyWaitTimer();
      spreadWarmer.dispose();
    };
  }, [clearStandbyWaitTimer, spreadWarmer]);

  const turnLayerSeamWheel = useCallback((direction: 1 | -1, surface: "motion" | "host") => {
    const { settings, spineIndex } = latestProps.current;
    if (settings.readingMode !== "scroll" && !allowPagedWheelTurn(wheelTurnLimiter, direction, spineIndex, surface)) return;
    presentationInput.direction(direction);
    seamInput.turn(direction);
  }, [wheelTurnLimiter, presentationInput, seamInput]);

  useEffect(() => {
    const surface = motionSurface.current;
    if (!surface) return;
    const removeSwipe = installPagedSwipe(surface, {
      onGestureStart: () => {
        motionGesture.current = Boolean(layerSeam.current) && !latestProps.current.inputPaused;
        if (motionGesture.current) idleGate.beginHold("layer-gesture");
      },
      onGestureEnd: () => {
        idleGate.endHold("layer-gesture");
      },
      onPointerHint: (anchor, current) => {
        layerSeam.current?.seam.setPointerHint?.(anchor, current);
      },
      shouldIgnore: () => !motionGesture.current || latestProps.current.inputPaused === true,
      onPreview: (dx, velocityPxPerMs) => {
        if (motionGesture.current) seamInput.preview(dx, velocityPxPerMs);
      },
      onNext: () => {
        idleGate.noteInput();
        seamInput.turn(pageAxisSign(progressionRef.current));
      },
      onPrev: () => {
        idleGate.noteInput();
        seamInput.turn((-pageAxisSign(progressionRef.current)) as 1 | -1);
      },
    });
    const removeTap = installPlainTap(surface, {
      shouldIgnore: () => latestProps.current.inputPaused === true,
      onTap: (tap) => {
        if (latestProps.current.inputPaused || (!layerSeam.current && !motionGesture.current)) return;
        const routing = tapRoutingRef.current;
        const route = routeHostBlankTurn(routing, tap.clientX, tap.clientY);
        if (route && routing) {
          idleGate.noteInput();
          routing.feedback.hold(edgeFeedbackKeyOf(route.side));
          seamInput.turn(route.direction);
        } else {
          latestProps.current.onPlainTap?.();
        }
      },
    });
    const wheelAcc = layerSeamWheel.current;
    const onWheel = (event: WheelEvent) => {
      if (event.ctrlKey || event.metaKey || event.deltaY === 0) return;
      traceHandoff?.({
        event: "wheel",
        chapter: latestProps.current.spineIndex,
        surface: "motion",
        reason: latestProps.current.inputPaused || !layerSeam.current ? "inactive" : undefined,
      });
      if (latestProps.current.inputPaused || latestProps.current.tabSuspended || !layerSeam.current) {
        wheelAcc.reset();
        return;
      }
      const delta = normalizeWheelDeltaY(event.deltaY, event.deltaMode, surface.clientHeight || 600);
      const direction = wheelAcc.push(delta);
      event.preventDefault();
      if (direction === null) return;
      turnLayerSeamWheel(direction, "motion");
    };
    surface.addEventListener("wheel", onWheel, { passive: false });
    return () => {
      surface.removeEventListener("wheel", onWheel);
      wheelAcc.reset();
      removeTap();
      removeSwipe();
      idleGate.endHold("layer-gesture", { cooldown: false });
    };
  }, [idleGate, layerSeam, motionGesture, motionSurface, seamInput, turnLayerSeamWheel]);

  const handlePresentationHostWheel = (event: ReactWheelEvent<HTMLDivElement>): void => {
    if (
      !plan ||
      event.defaultPrevented ||
      event.ctrlKey ||
      event.metaKey ||
      !event.deltaY ||
      !(event.target instanceof Element) ||
      event.target.closest(".reader, .reader-image-spread, .reader-seam-input")
    ) {
      return;
    }
    traceHandoff?.({
      event: "wheel",
      chapter: props.spineIndex,
      surface: "host",
      reason: props.inputPaused || props.tabSuspended ? "paused" : undefined,
    });
    if (props.inputPaused || props.tabSuspended) return;
    const delta = normalizeWheelDeltaY(event.deltaY, event.deltaMode, event.currentTarget.clientHeight || 600);
    const direction = layerSeamWheel.current.push(delta);
    if (direction === null) return;
    event.preventDefault();
    if (layerSeam.current) turnLayerSeamWheel(direction, "host");
    else layerHandles.current.get(plan.mainKey)?.current?.wheelTurn?.(direction);
  };

  return {
    layerHandles,
    layerElements,
    planRef,
    renderedLayers,
    handleRefFor,
    adoptedFor,
    promoteInput,
    onStandbyReady,
    externalSeam,
    handlePresentationHostWheel,
  };
}
