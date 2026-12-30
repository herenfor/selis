import { createElement, createRef } from "react";
import { afterEach, describe, expect, it, vi } from "vitest";
import type { Book } from "../../core/types";
import { DEFAULT_SETTINGS, type TurnAnimation } from "../../render/settings";
import { InteractionIdleGate } from "../../features/reader-runtime/interactionIdleGate";
import { createReactDomHarness } from "../../test/reactDomHarness";
import { pairLayerKey, planPresentationLayers, type PresentationLayer, type PresentationPlan } from "../presentationStack";
import type { SingleLeafSpread, SingleLeafSpreads } from "../singleLeafSpreads";
import { TurnIntentBuffer, WheelTurnRateLimiter } from "../turnIntent";
import type { ReaderHandle, ReaderViewProps } from "./types";
import {
  isOverlayPairWindowMode,
  MAX_OVERLAY_RESIDENT_PAIRS,
  planOverlayPairWindow,
  resolveSeamAvailability,
} from "./presentationWarmupPlanner";
import { usePresentationLayerSeam, type LayerSeamEntry } from "./usePresentationLayerSeam";

const makeBook = (length: number): Book =>
  ({ spine: Array.from({ length }, (_, i) => ({ idref: String(i), linear: true })) }) as unknown as Book;

describe("planOverlayPairWindow", () => {
  const book = makeBook(12);
  const p01: SingleLeafSpread = { left: 0, right: 1 };
  const p23: SingleLeafSpread = { left: 2, right: 3 };
  const p45: SingleLeafSpread = { left: 4, right: 5 };
  const p67: SingleLeafSpread = { left: 6, right: 7 };
  const p89: SingleLeafSpread = { left: 8, right: 9 };

  it("on ordinary spine 8 with warmDirection=+1 and prevPair=6:7 keeps all 4 front-matter pairs resident", () => {
    const groups = [p01, p23, p45, p67];
    const peek = (i: number) => (i < 8 ? groups[Math.floor(i / 2)] : null);
    const result = planOverlayPairWindow({
      book,
      spineIndex: 8,
      current: null,
      prevPair: p67,
      nextPair: null,
      prevIndex: 7,
      nextIndex: 9,
      warmDirection: 1,
      peek,
      existingPairKeys: new Set([pairLayerKey(p67)]),
    });
    expect(result.extraPairs).toEqual([
      { spread: p45, spineIndex: 5 },
      { spread: p23, spineIndex: 3 },
      { spread: p01, spineIndex: 1 },
    ]);
    expect(1 + result.extraPairs.length).toBe(MAX_OVERLAY_RESIDENT_PAIRS);
    expect(result.extraClassifyIndices).toEqual([]);
  });

  it("never exceeds MAX_OVERLAY_RESIDENT_PAIRS even in a 5+ pair run", () => {
    const groups = [p01, p23, p45, p67, p89];
    const peek = (i: number) => (i < 10 ? groups[Math.floor(i / 2)] : null);
    const result = planOverlayPairWindow({
      book,
      spineIndex: 10,
      current: null,
      prevPair: p89,
      nextPair: null,
      prevIndex: 9,
      nextIndex: 11,
      warmDirection: 1,
      peek,
      existingPairKeys: new Set([pairLayerKey(p89)]),
    });
    expect(result.extraPairs.map((e) => pairLayerKey(e.spread))).toEqual(["pair:6:7", "pair:4:5", "pair:2:3"]);
    expect(1 + result.extraPairs.length).toBe(MAX_OVERLAY_RESIDENT_PAIRS);
  });

  it("proactively requests backward classification from spine 8 even when warmDirection is +1", () => {
    const peek = (i: number): SingleLeafSpread | null | undefined => {
      if (i === 6 || i === 7) return p67;
      if (i >= 8) return null;
      return undefined;
    };
    const result = planOverlayPairWindow({
      book,
      spineIndex: 8,
      current: null,
      prevPair: p67,
      nextPair: null,
      prevIndex: 7,
      nextIndex: 9,
      warmDirection: 1,
      peek,
      existingPairKeys: new Set([pairLayerKey(p67)]),
    });
    expect(result.extraPairs).toEqual([]);
    expect(result.extraClassifyIndices).toEqual([5]);
  });

  it("classifies both ahead and behind when adjacent pair runs have unclassified frontiers", () => {
    const peek = (i: number): SingleLeafSpread | null | undefined => {
      if (i === 2 || i === 3) return p23;
      if (i === 4 || i === 5) return p45;
      if (i === 6 || i === 7) return p67;
      return undefined;
    };
    const result = planOverlayPairWindow({
      book,
      spineIndex: 4,
      current: p45,
      prevPair: p23,
      nextPair: p67,
      prevIndex: 3,
      nextIndex: 6,
      warmDirection: 1,
      peek,
      existingPairKeys: new Set([pairLayerKey(p23), pairLayerKey(p45), pairLayerKey(p67)]),
    });
    expect(result.extraClassifyIndices).toEqual([8, 1]);
  });

  it("preserves valid already-resident pair layers from previous across direction reversals and gaps, dropping rejected ones", () => {
    // 0:1 pair, 2-3 ordinary, 4:5 & 6:7 pairs, 8+ ordinary.
    const map: Record<number, SingleLeafSpread | null> = {
      0: p01, 1: p01, 2: null, 3: null, 4: p45, 5: p45, 6: p67, 7: p67,
    };
    const peek = (i: number) => map[i] ?? null;
    const previous: PresentationLayer[] = [
      { key: pairLayerKey(p01), kind: "pair", spread: p01, spineIndex: 1, role: "standby" },
      { key: pairLayerKey(p45), kind: "pair", spread: p45, spineIndex: 4, role: "standby" },
      { key: pairLayerKey(p67), kind: "pair", spread: p67, spineIndex: 6, role: "standby" },
    ];
    // Reversed back to ordinary chapter 2 (adjacent to 0:1): retains 4:5 and 6:7 so reversing forward never reloads them.
    const retained = planOverlayPairWindow({
      book,
      spineIndex: 2,
      current: null,
      prevPair: p01,
      nextPair: null,
      prevIndex: 1,
      nextIndex: 3,
      warmDirection: -1,
      peek,
      existingPairKeys: new Set([pairLayerKey(p01)]),
      previous,
    });
    expect(retained.extraPairs.map((e) => pairLayerKey(e.spread))).toEqual(["pair:4:5", "pair:6:7"]);

    // If 4:5 was rejected (peek returns null), it must NOT be preserved from previous.
    const afterReject = planOverlayPairWindow({
      book,
      spineIndex: 2,
      current: null,
      prevPair: p01,
      nextPair: null,
      prevIndex: 1,
      nextIndex: 3,
      warmDirection: -1,
      peek: (i) => (i === 4 || i === 5 ? null : peek(i)),
      existingPairKeys: new Set([pairLayerKey(p01)]),
      previous,
    });
    expect(afterReject.extraPairs.map((e) => pairLayerKey(e.spread))).toEqual(["pair:6:7"]);
  });

  it("releases pair window cleanly once inside ordinary chapters with no adjacent pairs", () => {
    const groups = [p01, p23, p45, p67];
    const peek = (i: number) => (i < 8 ? groups[Math.floor(i / 2)] : null);
    const previous: PresentationLayer[] = [
      { key: pairLayerKey(p67), kind: "pair", spread: p67, spineIndex: 7, role: "standby" },
      { key: pairLayerKey(p45), kind: "pair", spread: p45, spineIndex: 5, role: "standby" },
    ];
    const result = planOverlayPairWindow({
      book,
      spineIndex: 9,
      current: null,
      prevPair: null,
      nextPair: null,
      prevIndex: 8,
      nextIndex: 10,
      warmDirection: 1,
      peek,
      existingPairKeys: new Set(),
      previous,
    });
    expect(result).toEqual({ extraPairs: [], extraClassifyIndices: [] });
  });

  it("collapses immediately to empty when mediaCacheBudgetExceeded is true", () => {
    const groups = [p01, p23, p45, p67];
    const peek = (i: number) => (i < 8 ? groups[Math.floor(i / 2)] : null);
    const result = planOverlayPairWindow({
      book,
      spineIndex: 8,
      current: null,
      prevPair: p67,
      nextPair: null,
      prevIndex: 7,
      nextIndex: 9,
      warmDirection: 1,
      mediaCacheBudgetExceeded: true,
      peek,
      existingPairKeys: new Set([pairLayerKey(p67)]),
    });
    expect(result).toEqual({ extraPairs: [], extraClassifyIndices: [] });
  });
});

describe("resolveSeamAvailability", () => {
  const book = makeBook(6);
  const p01: SingleLeafSpread = { left: 0, right: 1 };
  const p23: SingleLeafSpread = { left: 2, right: 3 };
  const peek = (i: number) => (i <= 1 ? p01 : i <= 3 ? p23 : null);
  const plan = planPresentationLayers(book, 2, p23, peek, {
    key: "paged",
    spineIndex: 4,
    immediateOnly: true,
    overlayPairWindow: true,
    warmDirection: 1,
  });

  it("distinguishes ready, preparing, and unavailable reasons accurately", () => {
    expect(
      resolveSeamAvailability({ plan, direction: 1, isTargetReady: (key, edge) => key === plan.nextKey && edge === "start" }),
    ).toEqual({ kind: "ready", targetKey: plan.nextKey!, targetIndex: 4, edge: "start" });

    expect(
      resolveSeamAvailability({ plan, direction: -1, isTargetReady: (key, edge) => key === "pair:0:1" && edge === "end" }),
    ).toEqual({ kind: "ready", targetKey: "pair:0:1", targetIndex: 1, edge: "end" });

    expect(resolveSeamAvailability({ plan, direction: -1, isTargetReady: () => false })).toEqual({
      kind: "preparing",
      targetKey: "pair:0:1",
      targetIndex: 1,
      edge: "end",
    });

    const atStart = planPresentationLayers(book, 0, p01, peek);
    expect(resolveSeamAvailability({ plan: atStart, direction: -1, isTargetReady: () => true })).toEqual({
      kind: "unavailable",
      reason: "book-edge",
    });

    const ordinary = planPresentationLayers(book, 4, null, peek);
    expect(resolveSeamAvailability({ plan: ordinary, direction: 1, isTargetReady: () => true })).toEqual({
      kind: "unavailable",
      reason: "no-standby",
    });

    expect(resolveSeamAvailability({ plan: null, direction: 1, isTargetReady: () => true })).toEqual({
      kind: "unavailable",
      reason: "no-host",
    });

    expect(resolveSeamAvailability({ plan, direction: 1, hasHost: false, isTargetReady: () => true })).toEqual({
      kind: "unavailable",
      reason: "no-host",
    });

    expect(resolveSeamAvailability({ plan, direction: 1, supported: false, isTargetReady: () => true })).toEqual({
      kind: "unavailable",
      reason: "unsupported",
    });

    const missingLayerPlan: PresentationPlan = {
      ...plan,
      layers: plan.layers.filter((layer) => layer.key !== "pair:0:1"),
    };
    expect(resolveSeamAvailability({ plan: missingLayerPlan, direction: -1, isTargetReady: () => true })).toEqual({
      kind: "unavailable",
      reason: "no-standby",
    });
  });

  it("identifies flip and curl as overlay pair window modes", () => {
    expect(isOverlayPairWindowMode("flip")).toBe(true);
    expect(isOverlayPairWindowMode("curl")).toBe(true);
    expect(isOverlayPairWindowMode("cover")).toBe(false);
    expect(isOverlayPairWindowMode("slide")).toBe(false);
    expect(isOverlayPairWindowMode("fade")).toBe(false);
    expect(isOverlayPairWindowMode("none")).toBe(false);
  });
});

describe("usePresentationLayerSeam deferred standby readiness handoff", () => {
  afterEach(() => {
    vi.useRealTimers();
  });

  async function mountSeamHarness(turnAnimation: TurnAnimation) {
    const dom = createReactDomHarness();
    const book = makeBook(10);
    const p67: SingleLeafSpread = { left: 6, right: 7 };
    const peek = (i: number) => (i === 6 || i === 7 ? p67 : null);
    let currentPlan: PresentationPlan = planPresentationLayers(book, 8, null, peek, {
      key: "paged",
      spineIndex: 8,
      immediateOnly: true,
      overlayPairWindow: turnAnimation === "flip" || turnAnimation === "curl",
      warmDirection: 1,
    });
    const epoch = { preparationScope: {}, spineIndex: 8, preciseTarget: null };
    const currentEpoch = { current: epoch as typeof epoch | null };
    const hostIntent = { current: new TurnIntentBuffer() };
    // Simulate prior chapter display so hostIntent accepts deferred intents.
    hostIntent.current.bind({ init: true });
    hostIntent.current.markReady({ init: true });
    hostIntent.current.bind(epoch);
    const idleGate = new InteractionIdleGate();
    const hostEl = dom.window.document.createElement("div");
    dom.metrics(hostEl, { clientWidth: 1080, clientHeight: 700 });
    const mainEl = dom.window.document.createElement("div");
    const standbyEl = dom.window.document.createElement("div");
    const motionEl = dom.window.document.createElement("div");
    let standbyReady = false;
    const prevPage = vi.fn();
    const nextPage = vi.fn();
    const mainHandle = { prevPage, nextPage, seamReady: () => true } as unknown as ReaderHandle;
    const standbyHandle = { seamReady: () => standbyReady } as unknown as ReaderHandle;
    const layerSeam = { current: null as LayerSeamEntry<typeof epoch> | null };
    const wheelTurnLimiter = new WheelTurnRateLimiter();
    const warmDirectionRef = { current: 1 as 1 | -1 };
    const movingDirectionRef = { current: null as 1 | -1 | null };
    const deferredReplanRef = { current: false };
    const pagedLayerKeyRef = { current: "paged" };
    const committedRef = { current: { scope: epoch.preparationScope, plan: currentPlan as PresentationPlan | null, layers: new Map<string, number>() } };
    const hostRef = { current: hostEl };
    const motionSurfaceRef = { current: motionEl };
    const motionGestureRef = { current: false };
    const presentationInput = { direction: vi.fn(), defer: vi.fn() };
    const setClassifiedTick = vi.fn();
    const imageSpreads = { peek } as unknown as SingleLeafSpreads;
    const readerRef = createRef<ReaderHandle>();
    const onRequestChapter = vi.fn();
    let api!: ReturnType<typeof usePresentationLayerSeam<typeof epoch>>;

    function Probe({ plan }: { plan: PresentationPlan }) {
      api = usePresentationLayerSeam({
        props: {
          book,
          spineIndex: 8,
          settings: { ...DEFAULT_SETTINGS, turnAnimation, columnsPerView: 2, preloadNextChapter: true, seamlessChapterTurn: true },
          inputPaused: false,
          tabSuspended: false,
          onRequestChapter,
        } as unknown as ReaderViewProps,
        ref: readerRef,
        stackOn: true,
        spreadsShown: true,
        plan,
        pair: null,
        imageSpreads,
        preparationScope: epoch.preparationScope,
        navigationEpoch: epoch,
        currentEpoch,
        hostIntent,
        warmDirection: warmDirectionRef,
        movingDirection: movingDirectionRef,
        deferredReplan: deferredReplanRef,
        pagedLayerKey: pagedLayerKeyRef,
        committed: committedRef,
        layerSeam,
        host: hostRef,
        motionSurface: motionSurfaceRef,
        motionGesture: motionGestureRef,
        idleGate,
        wheelTurnLimiter,
        progression: "ltr",
        tapRouting: null,
        presentationInput,
        setClassifiedTick,
      });
      return createElement("div");
    }

    const renderPlan = async (nextPlan = currentPlan) => {
      currentPlan = nextPlan;
      await dom.render(createElement(Probe, { plan: currentPlan }));
      api.layerElements.current.set("paged", mainEl);
      api.layerElements.current.set("pair:6:7", standbyEl);
      (api.handleRefFor("paged") as { current: ReaderHandle | null }).current = mainHandle;
      (api.handleRefFor("pair:6:7") as { current: ReaderHandle | null }).current = standbyHandle;
    };
    await renderPlan();

    return {
      dom,
      epoch,
      hostIntent,
      prevPage,
      nextPage,
      setStandbyReady: (ready: boolean) => { standbyReady = ready; },
      api: () => api,
      renderPlan,
      dispose: async () => {
        idleGate.dispose();
        await dom.dispose();
      },
    };
  }

  it.each(["flip", "curl"] as const)(
    "retains deferred hostIntent while %s standby is preparing and flushes cleanly once onStandbyReady fires",
    async (mode) => {
      vi.useFakeTimers();
      const h = await mountSeamHarness(mode);
      try {
        h.hostIntent.current.defer(-1, h.epoch);
        await h.dom.run(() => h.api().promoteInput());
        // Standby pair:6:7 is still preparing -> do NOT consume hostIntent or fall back prematurely!
        expect(h.prevPage).not.toHaveBeenCalled();
        expect(h.hostIntent.current.pendingDirection).toBe(-1);

        // 11ms later, pair:6:7 finishes and reports onStandbyReady -> flushes cleanly into prevPage!
        vi.advanceTimersByTime(11);
        h.setStandbyReady(true);
        await h.dom.run(() => h.api().onStandbyReady("pair:6:7"));
        expect(h.prevPage).toHaveBeenCalledTimes(1);
        expect(h.hostIntent.current.pendingDirection).toBeNull();
      } finally {
        await h.dispose();
      }
    },
  );

  it("releases a deferred flip intent instead of hanging when the standby layer is rejected or times out", async () => {
    vi.useFakeTimers();
    const h = await mountSeamHarness("flip");
    try {
      h.hostIntent.current.defer(-1, h.epoch);
      await h.dom.run(() => h.api().promoteInput());
      expect(h.prevPage).not.toHaveBeenCalled();

      // Standby rejected -> plan drops pair:6:7 (availability becomes "unavailable" / "no-standby").
      const withoutStandby: PresentationPlan = {
        layers: [{ key: "paged", kind: "paged", spineIndex: 8, role: "main", edge: "start" }],
        mainKey: "paged",
        nextKey: null,
        nextIndex: 9,
        prevKey: null,
        prevIndex: 7,
        lookaheadIndex: -1,
        exitIndex: -1,
        exitKey: null,
      };
      await h.renderPlan(withoutStandby);
      expect(h.prevPage).toHaveBeenCalledTimes(1);
      expect(h.hostIntent.current.pendingDirection).toBeNull();
    } finally {
      await h.dispose();
    }

    // Timeout safety fallback if standby stays preparing indefinitely.
    const h2 = await mountSeamHarness("curl");
    try {
      h2.hostIntent.current.defer(-1, h2.epoch);
      await h2.dom.run(() => h2.api().promoteInput());
      expect(h2.prevPage).not.toHaveBeenCalled();
      await h2.dom.run(() => { vi.advanceTimersByTime(300); });
      expect(h2.prevPage).toHaveBeenCalledTimes(1);
      expect(h2.hostIntent.current.pendingDirection).toBeNull();
    } finally {
      await h2.dispose();
    }
  });

  it.each(["cover", "slide"] as const)(
    "keeps %s immediate promoteInput consumption unchanged even while standby is preparing",
    async (mode) => {
      const h = await mountSeamHarness(mode);
      try {
        h.hostIntent.current.defer(-1, h.epoch);
        await h.dom.run(() => h.api().promoteInput());
        expect(h.prevPage).toHaveBeenCalledTimes(1);
        expect(h.hostIntent.current.pendingDirection).toBeNull();
      } finally {
        await h.dispose();
      }
    },
  );
});
