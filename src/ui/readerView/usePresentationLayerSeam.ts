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
import { createChapterSeamFullBleedFlip, type ChapterSeamFlipSurface } from "../../render/bookFlipFullBleed";
import type { ChapterSeamCurlSheet } from "../../render/curlPageMotion";
import type { CurlPageSource } from "../../render/readerViewportSnapshot";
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

  const promoteInput = useCallback((): void => {
    const epoch = currentEpoch.current;
    if (!epoch || layerSeam.current || latestProps.current.inputPaused || latestProps.current.tabSuspended) return;
    seamInput.promoted();
    const pending = hostIntent.current.markReady(epoch);
    if (pending !== null) seamInput.turn(pending);
  }, [currentEpoch, hostIntent, layerSeam, seamInput]);

  const externalSeam = useCallback((direction: 1 | -1): ExternalSeam | null => {
    const live = layerSeam.current;
    if (live && !live.seam.done) return { ...live.external, fresh: false };
    const current = planRef.current;
    const epoch = currentEpoch.current;
    if (!current || !epoch) return null;
    const targetKey = direction === 1 ? current.nextKey : current.prevKey;
    const targetIndex = direction === 1 ? current.nextIndex : current.prevIndex;
    if (targetIndex < 0) {
      presentationInput.direction(direction);
      return null;
    }
    const target = targetKey && targetKey !== current.mainKey ? layerHandles.current.get(targetKey)?.current : null;
    if (!targetKey || !target?.seamReady?.(direction === 1 ? "start" : "end")) {
      presentationInput.direction(direction);
      traceHandoff?.({
        event: "seam-fallback",
        chapter: latestProps.current.spineIndex,
        target: targetIndex,
        direction,
        reason: targetKey ? "target-not-ready" : "no-standby",
      });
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
    const mode = normalizeTurnAnimation(latestProps.current.settings.turnAnimation);
    const motion = isOverlayMotion(mode) ? mode : "slide";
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
    if (motion === "curl") {
      if (direction === 1) {
        curlSheet = mainHandle?.takeCurlSheet?.() ?? null;
      } else {
        const source = target?.getCurlSource?.() ?? null;
        curlSheet = source ? (mainHandle?.takeCurlSheet?.(source) ?? null) : null;
      }
    } else if (motion === "flip") {
      const earlierSource = (direction === 1 ? mainHandle : target)?.getCurlSource?.() ?? null;
      const laterSource = (direction === 1 ? target : mainHandle)?.getCurlSource?.() ?? null;
      const isSpread =
        spreadsShownRef.current ||
        Boolean(source.pair) ||
        Boolean(earlierSource?.companion) ||
        Boolean(laterSource?.companion);
      const frameOf = (src: CurlPageSource | null | undefined): HTMLIFrameElement | null =>
        (src?.viewer?.ownerDocument?.defaultView?.frameElement as HTMLIFrameElement | null) ?? null;
      const earlierFrame = frameOf(earlierSource);
      const laterFrame = frameOf(laterSource);
      const primaryFrame = direction === 1 ? (earlierFrame ?? laterFrame) : (laterFrame ?? earlierFrame);
      const alternateFrame = primaryFrame === earlierFrame ? laterFrame : earlierFrame;
      // Prefer a non-leaf PagedReaderView iframe when available so mobile safe-area full-bleed
      // resolves cleanly; fall back to the unshifted left leaf iframe for pair<->pair transitions.
      const anchorIframe =
        primaryFrame && !primaryFrame.closest?.(".reader-image-leaf")
          ? primaryFrame
          : (alternateFrame && !alternateFrame.closest?.(".reader-image-leaf") ? alternateFrame : primaryFrame);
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
    clearLayerSeam,
    committed,
    currentEpoch,
    host,
    idleGate,
    layerSeam,
    movingDirection,
    pagedLayerKey,
    presentationInput,
    promoteInput,
    seamInput,
    warmDirection,
  ]);

  const mainKey = plan?.mainKey ?? null;
  useLayoutEffect(() => clearLayerSeam, [clearLayerSeam, mainKey, navigationEpoch, props.inputPaused, props.tabSuspended]);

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
    externalSeam,
    handlePresentationHostWheel,
  };
}
