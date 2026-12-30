import { describe, expect, it, vi } from "vitest";
import type { Book } from "../core/types";
import type { ReaderViewProps } from "./ReaderView";
import type { SingleLeafSpread } from "./singleLeafSpreads";
import { orderPresentationLayers, planPresentationLayers, planSeamTrack, standbyReaderProps, type PresentationPlan } from "./presentationStack";
import { BOUNDARY_END_TARGET, BOUNDARY_START_TARGET, createStandbyNavigationCommand } from "../features/reader-navigation/navigationCommand";
import { planFrontRun } from "./frontRunPlan";

const runOf = (book: Book, current: number, peek: (i: number) => SingleLeafSpread | null | undefined,
  leaves: Record<number, number> = {}, candidates: Record<number, boolean> = {}) => {
  const plan = planFrontRun({ book, current, direction: 1, peek, isLeafCandidate: (i) => candidates[i] ?? peek(i) !== null,
    knownLeaves: (i) => leaves[i], imageBytes: () => 0, budget: { maxScreens: 10, maxBytes: 1 } });
  return { units: plan.units, waitingFor: plan.waitingFor };
};

// Front matter: cover+plate, contents+credits as A13 pairs, then ordinary chapters.
const book = { spine: Array.from({ length: 7 }, (_, i) => ({ idref: String(i), linear: true })) } as unknown as Book;
const cover: SingleLeafSpread = { left: 0, right: 1 };
const contents: SingleLeafSpread = { left: 2, right: 3 };
const peek = (index: number) => (index <= 1 ? cover : index <= 3 ? contents : null);

const summary = (spineIndex: number, current: SingleLeafSpread | null) => {
  const plan = planPresentationLayers(book, spineIndex, current, peek);
  return {
    layers: plan.layers.map((layer) => `${layer.key}@${layer.spineIndex}:${layer.role}`),
    next: [plan.nextKey, plan.nextIndex],
    prev: [plan.prevKey, plan.prevIndex],
  };
};

describe("planPresentationLayers", () => {
  it("cover prepares adjacent spreads plus one directional ordinary exit", () => {
    const plan = planPresentationLayers(book, 0, cover, peek, {
      key: "paged", spineIndex: 0, immediateOnly: true, warmDirection: 1,
    });
    expect(plan.layers.map(layer => layer.key)).toEqual(["paged-run:4", "pair:0:1", "pair:2:3"]);
    expect(plan.lookaheadIndex).toBe(-1);
    expect(plan.exitIndex).toBe(4);
    expect(plan.extraClassifyIndices).toBeUndefined();
  });

  it("overlayPairWindow keeps 4 front-matter pairs resident on ordinary spine 8 with warmDirection=+1 and collapses under budget", () => {
    const novel = { spine: Array.from({ length: 12 }, (_, i) => ({ idref: String(i), linear: true })) } as unknown as Book;
    const pairs: SingleLeafSpread[] = [
      { left: 0, right: 1 },
      { left: 2, right: 3 },
      { left: 4, right: 5 },
      { left: 6, right: 7 },
    ];
    const classify = (i: number) => (i < 8 ? pairs[Math.floor(i / 2)] : null);

    // Flip/curl standing on ordinary chapter 8 with initial warmDirection = +1 keeps all 4 pairs + Paged 8.
    const overlayPlan = planPresentationLayers(novel, 8, null, classify, {
      key: "paged",
      spineIndex: 8,
      immediateOnly: true,
      overlayPairWindow: true,
      warmDirection: 1,
    });
    expect(overlayPlan.layers.filter((l) => l.kind === "paged").map((l) => `${l.key}@${l.spineIndex}:${l.role}`))
      .toEqual(["paged@8:main"]);
    expect(overlayPlan.layers.filter((l) => l.kind === "pair").map((l) => l.key))
      .toEqual(["pair:6:7", "pair:4:5", "pair:2:3", "pair:0:1"]);

    // Walking backward across 8 -> 6:7 -> 4:5 -> 2:3 -> 0:1 keeps all 4 pairs resident and preserves DOM order.
    let prevOrder = overlayPlan.layers.map((l) => l.key);
    let prevLayers = overlayPlan.layers;
    for (const [spineIndex, current] of [[7, pairs[3]], [5, pairs[2]], [3, pairs[1]], [1, pairs[0]]] as const) {
      const nextPlan = planPresentationLayers(novel, spineIndex, current, classify, {
        key: "paged",
        spineIndex: 8,
        immediateOnly: true,
        overlayPairWindow: true,
        warmDirection: -1,
        previous: prevLayers,
      });
      const pairKeys = nextPlan.layers.filter((l) => l.kind === "pair").map((l) => l.key);
      expect(new Set(pairKeys)).toEqual(new Set(["pair:0:1", "pair:2:3", "pair:4:5", "pair:6:7"]));
      expect(pairKeys).toHaveLength(4);
      const ordered = orderPresentationLayers(nextPlan.layers, prevOrder);
      let lastOld = -1;
      for (const layer of ordered) {
        const oldIdx = prevOrder.indexOf(layer.key);
        if (oldIdx !== -1) {
          expect(oldIdx).toBeGreaterThan(lastOld);
          lastOld = oldIdx;
        }
      }
      prevOrder = ordered.map((l) => l.key);
      prevLayers = nextPlan.layers;
    }

    // Over media budget (overlayPairWindow = false) collapses back to immediate neighbor pair:6:7 only.
    const budgeted = planPresentationLayers(novel, 8, null, classify, {
      key: "paged",
      spineIndex: 8,
      immediateOnly: true,
      overlayPairWindow: false,
      warmDirection: 0,
      previous: overlayPlan.layers,
    });
    expect(budgeted.layers.map((l) => l.key)).toEqual(["paged", "pair:6:7"]);
    expect(budgeted.extraClassifyIndices).toBeUndefined();

    // Unclassified backward frontier emits extraClassifyIndices for proactive classification.
    const partial = planPresentationLayers(novel, 8, null, (i) => (i === 6 || i === 7 ? pairs[3] : i >= 8 ? null : undefined), {
      key: "paged",
      spineIndex: 8,
      immediateOnly: true,
      overlayPairWindow: true,
      warmDirection: 1,
    });
    expect(partial.extraClassifyIndices).toEqual([5]);
  });

  it("overlayPairWindow preserves already-resident opposite standby exits across warmDirection flips on an ordinary chapter without thrashing", () => {
    // Ordinary ch 8, solo plate ch 9, ordinary ch 10 (current), solo plate ch 11, ordinary ch 12, ordinary ch 13.
    const novel = { spine: Array.from({ length: 14 }, (_, i) => ({ idref: String(i), linear: true })) } as unknown as Book;
    const plate9: SingleLeafSpread = { left: 9, right: null };
    const plate11: SingleLeafSpread = { left: 11, right: null };
    const classify = (i: number) => (i === 9 ? plate9 : i === 11 ? plate11 : null);

    // 1) Initial forward render on ch 10 mounts ch 12 exit alongside adjacent plates 9 and 11.
    const step1 = planPresentationLayers(novel, 10, null, classify, {
      key: "paged",
      spineIndex: 10,
      immediateOnly: true,
      overlayPairWindow: true,
      warmDirection: 1,
    });
    expect(step1.exitIndex).toBe(12);
    expect(step1.layers.map((l) => `${l.key}@${l.spineIndex}:${l.role}`)).toEqual([
      "paged-run:12@12:standby",
      "paged@10:main",
      "pair:9:-@9:standby",
      "pair:11:-@11:standby",
    ]);

    // 2) Flipping warmDirection to -1 mounts ch 8 exit while retaining ch 12 (no unmount!).
    const step2 = planPresentationLayers(novel, 10, null, classify, {
      key: "paged",
      spineIndex: 10,
      immediateOnly: true,
      overlayPairWindow: true,
      warmDirection: -1,
      previous: step1.layers,
    });
    expect(step2.exitIndex).toBe(8);
    expect(step2.exitKey).toBe("paged-run:8:end");
    const step2Ordered = orderPresentationLayers(step2.layers, step1.layers.map((l) => l.key));
    expect(step2Ordered.map((l) => `${l.key}@${l.spineIndex}:${l.role}`)).toEqual([
      "paged-run:12@12:standby",
      "paged@10:main",
      "pair:9:-@9:standby",
      "pair:11:-@11:standby",
      "paged-run:8:end@8:standby",
    ]);

    // 3) Repeated +1 <-> -1 flips on ch 10 produce ZERO unmounts, ZERO remounts, and identical key order!
    let prevLayers = step2.layers;
    let prevOrder = step2Ordered.map((l) => l.key);
    for (const dir of [1, -1, 1, -1, 1, -1] as const) {
      const next = planPresentationLayers(novel, 10, null, classify, {
        key: "paged",
        spineIndex: 10,
        immediateOnly: true,
        overlayPairWindow: true,
        warmDirection: dir,
        previous: prevLayers,
      });
      const ordered = orderPresentationLayers(next.layers, prevOrder);
      expect(ordered.map((l) => l.key)).toEqual(prevOrder);
      expect(next.exitIndex).toBe(dir === 1 ? 12 : 8);
      prevLayers = next.layers;
      prevOrder = ordered.map((l) => l.key);
    }

    // 4) Leaving the pair neighborhood (advancing to ordinary ch 13) releases all standby exits cleanly.
    const deepOrdinary = planPresentationLayers(novel, 13, null, classify, {
      key: "paged",
      spineIndex: 10,
      immediateOnly: true,
      overlayPairWindow: true,
      warmDirection: 1,
      previous: prevLayers,
    });
    expect(deepOrdinary.layers.map((l) => `${l.key}@${l.spineIndex}:${l.role}`)).toEqual(["paged@13:main"]);

    // 5) Under media budget pressure (overlayPairWindow: false), opposite standby exit collapses immediately.
    const budgeted = planPresentationLayers(novel, 10, null, classify, {
      key: "paged",
      spineIndex: 10,
      immediateOnly: true,
      overlayPairWindow: false,
      warmDirection: 1,
      previous: prevLayers,
    });
    expect(budgeted.layers.some((l) => l.spineIndex === 8)).toBe(false);
    expect(budgeted.layers.some((l) => l.spineIndex === 12)).toBe(true);
  });

  it.each([true, false])("reuses solo and paired exits across promotion and drops them on reversal (cover=%s)", (immediateOnly) => {
    for (const right of [null, 3]) {
      const leaf = { left: 2, right };
      const exit = (right ?? 2) + 1;
      const classify = (i: number) => i >= 2 && i < exit ? leaf : null;
      const options = { key: "paged", spineIndex: 1, immediateOnly, warmDirection: 1 as const };
      const ahead = planPresentationLayers(book, 1, null, classify, options);
      expect(ahead.exitIndex).toBe(exit);
      expect(ahead.layers.filter(layer => layer.role === "standby" && layer.kind === "paged")).toHaveLength(1);
      const inside = planPresentationLayers(book, 2, leaf, classify, { ...options, previous: ahead.layers });
      expect(inside.nextKey).toBe(ahead.exitKey);
      expect(inside.prevKey).toBe("paged");
      const reverse = planPresentationLayers(book, exit, null, classify, { ...options,
        key: inside.nextKey!, spineIndex: exit, warmDirection: -1, previous: inside.layers });
      expect(reverse.exitKey).toBe(inside.prevKey);
      const turned = planPresentationLayers(book, exit, null, classify, { ...options,
        key: inside.nextKey!, spineIndex: exit, previous: reverse.layers });
      expect(turned.layers.some(layer => layer.spineIndex === 1)).toBe(false);
      const pending = planPresentationLayers(book, 1, null, (i) => i === exit ? undefined : classify(i), options);
      expect(pending.exitIndex).toBe(exit);
      expect(pending.exitKey).toBeNull();
    }
  });
  it("keeps one extra pair ahead for rapid turns, reuses it on promotion and respects the budget gate", () => {
    const longer = { spine: Array.from({ length: 10 }, (_, i) => ({ idref: String(i), linear: true })) } as unknown as Book;
    const groups = [cover, contents, { left: 4, right: 5 }, { left: 6, right: 7 }];
    const classify = (i: number) => i < 8 ? groups[Math.floor(i / 2)] : null;
    const resident = { key: "paged" as const, spineIndex: 8, warmDirection: 1 as const };
    const before = planPresentationLayers(longer, 0, cover, classify, { ...resident, run: runOf(longer, 0, classify, { 8: 5 }) });
    expect(before.lookaheadIndex).toBe(4);
    // Reading forward from the cover keeps the whole bounded run of groups resident.
    expect(before.layers.filter(l => l.kind === "pair").map(l => l.key)).toEqual(["pair:0:1", "pair:2:3", "pair:4:5", "pair:6:7"]);
    const after = planPresentationLayers(longer, 2, contents, classify, resident);
    expect(after.nextKey).toBe("pair:4:5");
    expect(after.layers.filter(l => l.kind === "pair")).toHaveLength(4);
    const back = planPresentationLayers(longer, 6, groups[3], classify, { ...resident, warmDirection: -1 });
    expect(back.lookaheadIndex).toBe(3);
    expect(back.layers.some(l => l.key === "pair:2:3")).toBe(true);
    const bounded = planPresentationLayers(longer, 2, contents, classify, { ...resident, warmDirection: 0 });
    expect(bounded.lookaheadIndex).toBe(-1);
    expect(bounded.layers.some(l => l.key === "pair:6:7")).toBe(false);
  });
  it("waits for classification before parking a paged iframe and never parks it on an all-plate run", () => {
    const tail = { left: 4, right: 5 };
    const end = { left: 6, right: null };
    const pairOnly = (i: number) => [cover, contents, tail, end][Math.floor(i / 2)];
    for (const lookup of [pairOnly, (i: number) => i < 4 ? pairOnly(i) : undefined]) {
      const plan = planPresentationLayers(book, 2, contents, lookup);
      expect(plan.layers.some(layer => layer.kind === "paged")).toBe(false);
    }
    const last = planPresentationLayers(book, 6, end, pairOnly);
    expect(last.nextKey).toBeNull();
    expect(last.prevKey).toBe("pair:4:5");
  });

  it("prepares both ordinary edges around a pair and preserves the returning paged identity", () => {
    // The observed book: an ordinary page at 2, pair 3/4, then pair 5/6.
    const first = { left: 3, right: 4 }, next = { left: 5, right: 6 };
    const classify = (i: number) => i === 3 || i === 4 ? first : i === 5 || i === 6 ? next : null;
    const plan = planPresentationLayers(book, 3, first, classify);
    expect(plan.prevIndex).toBe(2);
    expect(plan.prevKey).toBe("paged");
    expect(plan.layers.find(layer => layer.key === plan.prevKey)).toMatchObject({ spineIndex: 2, edge: "end" });
    expect(plan.nextKey).toBe("pair:5:6");
    // An isolated pair needs both ordinary neighbors, not a single layer
    // parked at the next chapter and falsely reused for the previous one.
    const isolated = (i: number) => i === 3 || i === 4 ? first : null;
    const between = planPresentationLayers(book, 3, first, isolated);
    expect(between.layers).toHaveLength(3);
    expect(between.layers.find(layer => layer.key === between.nextKey)).toMatchObject({ spineIndex: 5, edge: "start" });
    expect(between.layers.find(layer => layer.key === between.prevKey)).toMatchObject({ spineIndex: 2, edge: "end" });
    expect(between.nextKey).not.toBe(between.prevKey);
    const returned = planPresentationLayers(book, 2, null, isolated, { key: "paged-return", spineIndex: 2 });
    expect(returned.mainKey).toBe(between.prevKey);
    expect(returned.layers.find(layer => layer.key === returned.mainKey)).toMatchObject({ spineIndex: 2, role: "main" });
    const fromPrevious = planPresentationLayers(book, 3, first, isolated, { key: "paged", spineIndex: 2 });
    expect(fromPrevious.prevKey).toBe("paged");
    expect(fromPrevious.nextKey).toBe("paged-return");
    const fromNext = planPresentationLayers(book, 3, first, isolated, { key: "paged", spineIndex: 5 });
    expect(fromNext.nextKey).toBe("paged");
    expect(fromNext.prevKey).toBe("paged-return");
  });
  it("prepares the next pair and parks the paged view on the first ordinary chapter after the run", () => {
    expect(summary(0, cover)).toEqual({
      layers: ["paged@4:standby", "pair:0:1@0:main", "pair:2:3@2:standby"],
      next: ["pair:2:3", 2],
      prev: [null, -1],
    });
  });

  it("slides from the last pair into the parked paged view and back into the previous pair", () => {
    expect(summary(2, contents)).toEqual({
      layers: ["paged@4:standby", "pair:0:1@1:standby", "pair:2:3@2:main"],
      next: ["paged", 4],
      prev: ["pair:0:1", 1],
    });
  });

  it("keeps the paged view current in ordinary text and prepares the pair before it", () => {
    expect(summary(4, null)).toEqual({
      layers: ["paged@4:main", "pair:2:3@3:standby"],
      next: [null, 5],
      prev: ["pair:2:3", 3],
    });
  });

  it("never mounts a duplicate paged-run standby layer for consecutive ordinary chapters", () => {
    const novel = { spine: Array.from({ length: 8 }, (_, i) => ({ idref: String(i), linear: true })) } as unknown as Book;
    const ordinary = () => null;
    const run = runOf(novel, 2, ordinary, { 2: 10 }, { 2: false, 3: false });
    const plan = planPresentationLayers(novel, 2, null, ordinary, {
      key: "paged",
      spineIndex: 2,
      warmDirection: 1,
      run,
    });
    expect(plan.layers.map((layer) => `${layer.key}@${layer.spineIndex}:${layer.role}`)).toEqual(["paged@2:main"]);
    expect(plan.nextKey).toBeNull();
  });

  it("never emits duplicate layer keys when a promoted paged-run key jumps back before pairs", () => {
    // Same layout as the tablet light novel: 0/1 pair, 2-3 ordinary, 4/5 & 6/7 pairs, 8-10 ordinary.
    const tablet = { spine: Array.from({ length: 12 }, (_, i) => ({ idref: String(i), linear: true })) } as unknown as Book;
    const spreads: Record<number, SingleLeafSpread> = {
      0: cover, 1: cover,
      4: { left: 4, right: 5 }, 5: { left: 4, right: 5 },
      6: { left: 6, right: 7 }, 7: { left: 6, right: 7 },
    };
    const peekTablet = (i: number) => spreads[i] ?? (i < 12 ? null : undefined);
    const ordinary = { 2: false, 3: false, 8: true, 9: true, 10: false, 11: false };
    const runFrom2 = runOf(tablet, 2, peekTablet, { 2: 2, 3: 2, 8: 2, 9: 2, 10: 9 }, ordinary);

    // Reader previously promoted `paged-run:8` into the resident main layer, then jumped back to chapter 2.
    const jumped = planPresentationLayers(tablet, 2, null, peekTablet, {
      key: "paged-run:8",
      spineIndex: 8,
      warmDirection: 1,
      run: runFrom2,
    });
    const keys = jumped.layers.map((layer) => layer.key);
    expect(new Set(keys).size).toBe(keys.length);
    expect(jumped.mainKey).toBe("paged-run:8");
    const standby8 = jumped.layers.find((layer) => layer.kind === "paged" && layer.role === "standby" && layer.spineIndex === 8);
    expect(standby8).toBeDefined();
    expect(standby8?.key).not.toBe("paged-run:8");

    // Re-planning with `previous` keeps the standby layer's allocated key stable (no remount).
    const nextRender = planPresentationLayers(tablet, 3, null, peekTablet, {
      key: "paged-run:8",
      spineIndex: 2,
      warmDirection: 1,
      previous: jumped.layers,
      run: runOf(tablet, 3, peekTablet, { 3: 2, 8: 2, 9: 2, 10: 9 }, ordinary),
    });
    const nextKeys = nextRender.layers.map((layer) => layer.key);
    expect(new Set(nextKeys).size).toBe(nextKeys.length);
    expect(nextRender.layers.find((layer) => layer.kind === "paged" && layer.role === "standby" && layer.spineIndex === 8)?.key)
      .toBe(standby8?.key);

    // Also unique when both `paged-run:8` and `paged` are already occupied around an isolated pair.
    const isolated = { spine: Array.from({ length: 10 }, (_, i) => ({ idref: String(i), linear: true })) } as unknown as Book;
    const isoSpreads: Record<number, SingleLeafSpread> = {
      2: { left: 2, right: 3 }, 3: { left: 2, right: 3 },
      5: { left: 5, right: 6 }, 6: { left: 5, right: 6 },
    };
    const peekIso = (i: number) => isoSpreads[i] ?? (i < 10 ? null : undefined);
    const crowded = planPresentationLayers(isolated, 2, isoSpreads[2], peekIso, {
      key: "paged-run:7",
      spineIndex: 7,
      warmDirection: 1,
      run: runOf(isolated, 2, peekIso, { 4: 2, 7: 2, 8: 9 }, { 1: false, 4: false, 7: false, 8: false }),
    });
    const crowdedKeys = crowded.layers.map((layer) => layer.key);
    expect(new Set(crowdedKeys).size).toBe(crowdedKeys.length);
  });

  it("keeps surviving presentation layers in stable mount order across direction flips and unshifts", () => {
    // 0/1 pair, 2-3 ordinary, 4/5 & 6/7 pairs, 8-9 ordinary, 10 prologue.
    const tablet = { spine: Array.from({ length: 14 }, (_, i) => ({ idref: String(i), linear: true })) } as unknown as Book;
    const spreads: Record<number, SingleLeafSpread> = {
      0: cover, 1: cover,
      4: { left: 4, right: 5 }, 5: { left: 4, right: 5 },
      6: { left: 6, right: 7 }, 7: { left: 6, right: 7 },
    };
    const peekTablet = (i: number): SingleLeafSpread | null | undefined => spreads[i] ?? (i < 14 ? null : undefined);
    const leaves = { 2: 2, 3: 2, 8: 2, 9: 2, 10: 9 };
    const steps: Array<[number, 1 | -1]> = [
      [0, 1], [2, 1], [3, 1], [4, 1], [6, 1], [8, 1],
      [8, -1], [7, -1], [5, -1], [6, 1], [8, 1], [7, -1],
    ];
    let prevPlan: PresentationPlan | null = null;
    let prevOrder: string[] = [];
    let pagedKey = "paged";
    let prevPagedSpine = -1;
    for (const [spineIndex, warmDirection] of steps) {
      const pair = peekTablet(spineIndex) ?? null;
      const incoming = !pair && prevPlan?.layers.find((layer) =>
        layer.kind === "paged" && layer.role === "standby" && layer.spineIndex === spineIndex && layer.edge === "start");
      const plan = planPresentationLayers(tablet, spineIndex, pair, peekTablet, {
        key: incoming ? incoming.key : pagedKey,
        spineIndex: prevPagedSpine,
        warmDirection,
        previous: prevPlan?.layers,
        run: warmDirection === 1 ? runOf(tablet, pair?.left ?? spineIndex, peekTablet, leaves) : undefined,
      });
      const ordered = orderPresentationLayers(plan.layers, prevOrder);
      const nextOrder = ordered.map((layer) => layer.key);
      // Every surviving key must keep strictly increasing indices from prevOrder so React never calls insertBefore.
      let lastOldIndex = -1;
      for (const key of nextOrder) {
        const oldIndex = prevOrder.indexOf(key);
        if (oldIndex !== -1) {
          expect(oldIndex).toBeGreaterThan(lastOldIndex);
          lastOldIndex = oldIndex;
        }
      }
      expect(new Set(nextOrder)).toEqual(new Set(plan.layers.map((layer) => layer.key)));
      if (!pair) pagedKey = plan.mainKey;
      prevPlan = plan;
      prevOrder = nextOrder;
      prevPagedSpine = plan.layers.find((layer) => layer.key === pagedKey)?.spineIndex ?? -1;
    }
  });
});

describe("standbyReaderProps", () => {
  it("prepares both ordinary edges without publishing state or starting another cache window", () => {
    const onPageState = vi.fn();
    const props = { book, onPageState, navigation: createStandbyNavigationCommand(0, "start") } as unknown as ReaderViewProps;
    const previous = standbyReaderProps(props, 2, "end");
    const next = standbyReaderProps(props, 5);
    expect(previous.navigation).toEqual({ id: -2, explicitEpoch: -1, spineIndex: 2, target: BOUNDARY_END_TARGET, settled: false });
    expect(next.navigation).toEqual({ id: -1, explicitEpoch: -1, spineIndex: 5, target: BOUNDARY_START_TARGET, settled: false });
    expect(previous.presentationStandby).toBe(true);
    previous.onPageState({ status: "loading" });
    expect(onPageState).not.toHaveBeenCalled();
  });
  it("silences every report to the app and parks the layer without navigation intent", () => {
    const onPageState = vi.fn();
    const onUserReadingPositionChange = vi.fn();
    const notesForChapter = vi.fn(() => []);
    const props = {
      book, spineIndex: 4,
      navigation: { id: 7, explicitEpoch: 3, spineIndex: 4, target: { kind: "fragment", fragment: "x" }, settled: false },
      restoreTicket: { id: 1 },
      onPageState, onUserReadingPositionChange, notesForChapter, notes: [{ id: "n" }], inputPaused: false,
    } as unknown as ReaderViewProps;
    const standby = standbyReaderProps(props, 2);
    expect(standby.spineIndex).toBe(2);
    expect(standby.navigation).toEqual({ id: -1, explicitEpoch: -1, spineIndex: 2, target: BOUNDARY_START_TARGET, settled: false });
    expect(standby.restoreTicket).toBeNull();
    expect(standby.inputPaused).toBe(true);
    standby.onPageState({ status: "loading" });
    standby.onUserReadingPositionChange?.(null);
    expect(onPageState).not.toHaveBeenCalled();
    expect(onUserReadingPositionChange).not.toHaveBeenCalled();
    expect(standby.notesForChapter).toBe(notesForChapter);
    expect(notesForChapter).toHaveBeenCalledWith(2);
  });
});

describe("planSeamTrack", () => {
  const longer = { spine: Array.from({ length: 10 }, (_, i) => ({ idref: String(i), linear: true })) } as unknown as Book;
  const groups = [cover, contents, { left: 4, right: 5 }, { left: 6, right: 7 }];
  const classify = (i: number) => i < 8 ? groups[Math.floor(i / 2)] : null;
  const resident = { key: "paged" as const, spineIndex: 8, warmDirection: 1 as const };

  it("chains ready groups in reading order up to the first ordinary chapter's opening screen", () => {
    const plan = planPresentationLayers(longer, 0, cover, classify, { ...resident, run: runOf(longer, 0, classify, { 8: 5 }) });
    const track = planSeamTrack(longer, plan, cover, 0, classify, () => true);
    expect(track.current).toBe(0);
    expect(track.screens.map((screen) => `${screen.key}@${screen.spineIndex}${screen.atEnd ? "<" : ""}`))
      .toEqual(["pair:0:1@0", "pair:2:3@2", "pair:4:5@4", "pair:6:7@6", "paged@8"]);
  });

  it("stops at the first unready or unclassified screen and walks back to each group's last chapter", () => {
    const plan = planPresentationLayers(longer, 4, groups[2], classify, resident);
    const track = planSeamTrack(longer, plan, groups[2], 4, classify, (key) => key !== "pair:6:7");
    expect(track.screens.map((screen) => `${screen.key}@${screen.spineIndex}${screen.atEnd ? "<" : ""}`))
      .toEqual(["pair:2:3@3<", "pair:4:5@4"]);
    expect(track.current).toBe(1);
    const unknown = planSeamTrack(longer, plan, groups[2], 4, (i) => i >= 6 ? undefined : classify(i), () => true);
    expect(unknown.screens.at(-1)?.key).toBe("pair:4:5");
  });

  it("keeps each ordinary run between groups in its own preparing layer, as on the tablet book", () => {
    // 0/1 group, 2–3 ordinary, 4/5 and 6/7 groups, 8–9 ordinary, 10 the long prologue.
    const tablet = { spine: Array.from({ length: 12 }, (_, i) => ({ idref: String(i), linear: true })) } as unknown as Book;
    const spreads: Record<number, SingleLeafSpread> = { 0: cover, 1: cover, 4: { left: 4, right: 5 }, 5: { left: 4, right: 5 },
      6: { left: 6, right: 7 }, 7: { left: 6, right: 7 } };
    const peekTablet = (i: number) => spreads[i] ?? (i < 12 ? null : undefined);
    const ordinary = { 2: false, 3: false, 8: true, 9: true, 10: false, 11: false };
    // The introduction has not been measured yet: the plan waits for it, and it is prepared with its run.
    const waiting = planPresentationLayers(tablet, 0, cover, peekTablet, { key: "paged", spineIndex: -1, warmDirection: 1,
      run: runOf(tablet, 0, peekTablet, { 2: 2 }, ordinary) });
    expect(waiting.layers.find((layer) => layer.key === "paged")).toMatchObject({ spineIndex: 2, prepareThrough: 3 });
    expect(waiting.layers.some((layer) => layer.key === "pair:4:5")).toBe(false);
    const known = planPresentationLayers(tablet, 0, cover, peekTablet, { key: "paged", spineIndex: -1, warmDirection: 1,
      run: runOf(tablet, 0, peekTablet, { 2: 2, 3: 2, 10: 9 }, ordinary) });
    expect(known.layers.map((layer) => `${layer.key}@${layer.spineIndex}${layer.kind === "paged" && layer.prepareThrough !== undefined ? ">" + layer.prepareThrough : ""}`))
      .toEqual(["paged@2>3", "pair:0:1@0", "pair:4:5@4", "pair:6:7@6", "paged-run:8@8>10"]);
    const track = planSeamTrack(tablet, known, cover, 0, peekTablet, () => true, (key) => key === "paged"
      ? [{ spineIndex: 2, single: true, element: "f2" }, { spineIndex: 3, single: true, element: "f3" }]
      : [{ spineIndex: 8, single: true, element: "f8" }, { spineIndex: 9, single: true, element: "f9" }, { spineIndex: 10, single: false, element: "f10" }]);
    expect(track.screens.map((screen) => `${screen.spineIndex}${screen.inner ? "i" : ""}`)).toEqual(["0", "2i", "3i", "4", "6", "8i", "9i", "10i"]);
  });
});
