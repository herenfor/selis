/**
 * Pure planning helpers for overlay presentation warmup and seam readiness.
 *
 * Kept DOM-free and side-effect-free so presentation planning, seam-handoff
 * readiness checks, and future spread-prewarm hooks share one deterministic
 * contract.
 */
import { nextLinearIndex } from "../../core/book";
import type { Book } from "../../core/types";
import type { TurnAnimation } from "../../render/settings";
import type { PresentationLayer, PresentationPlan } from "../presentationStack";
import type { SingleLeafSpread } from "../singleLeafSpreads";

/** Hard cap on simultaneously resident A13 pair layers in `flip` / `curl` mode. */
export const MAX_OVERLAY_RESIDENT_PAIRS = 4;

/** Maximum extra linear chapters requested for proactive classification per render. */
export const MAX_OVERLAY_CLASSIFY_INDICES = 4;

/**
 * Maximum spine distance from the current screen within which an already-resident
 * pair layer from `previous` may be retained to prevent reversal reload thrash.
 */
const MAX_PREVIOUS_PAIR_SPAN = 12;

export type PresentationSeamAvailability =
  | {
      readonly kind: "ready";
      readonly targetKey: string;
      readonly targetIndex: number;
      readonly edge: "start" | "end";
    }
  | {
      readonly kind: "preparing";
      readonly targetKey: string;
      readonly targetIndex: number;
      readonly edge: "start" | "end";
    }
  | {
      readonly kind: "unavailable";
      readonly reason: "book-edge" | "no-standby" | "no-host" | "unsupported";
    };

export interface OverlayPairEntry {
  readonly spread: SingleLeafSpread;
  readonly spineIndex: number;
}

export interface OverlayPairWindowInput {
  readonly book: Book;
  readonly spineIndex: number;
  readonly current: SingleLeafSpread | null;
  readonly prevPair: SingleLeafSpread | null;
  readonly nextPair: SingleLeafSpread | null;
  readonly prevIndex: number;
  readonly nextIndex: number;
  readonly warmDirection: -1 | 0 | 1;
  readonly mediaCacheBudgetExceeded?: boolean;
  readonly peek: (index: number) => SingleLeafSpread | null | undefined;
  readonly existingPairKeys: ReadonlySet<string>;
  readonly previous?: readonly PresentationLayer[];
  readonly maxPairs?: number;
}

export interface OverlayPairWindowPlan {
  readonly extraPairs: OverlayPairEntry[];
  readonly extraClassifyIndices: number[];
}

export interface ResolveSeamAvailabilityInput {
  readonly plan: PresentationPlan | null;
  readonly direction: 1 | -1;
  readonly hasHost?: boolean;
  readonly supported?: boolean;
  readonly isTargetReady: (targetKey: string, edge: "start" | "end") => boolean;
}

/** True for 3D overlay modes that use the bounded bidirectional pair window. */
export function isOverlayPairWindowMode(mode: TurnAnimation): mode is "flip" | "curl" {
  return mode === "flip" || mode === "curl";
}

function overlayPairKey(spread: SingleLeafSpread): string {
  return `pair:${spread.left}:${spread.right ?? "-"}`;
}

function sameSpread(a: SingleLeafSpread | null | undefined, b: SingleLeafSpread): boolean {
  return a !== null && a !== undefined && a.left === b.left && a.right === b.right;
}

function spreadDistanceFromRange(spread: SingleLeafSpread, first: number, last: number): number {
  const spreadLast = spread.right ?? spread.left;
  if (spread.left > last) return spread.left - last;
  if (spreadLast < first) return first - spreadLast;
  return 0;
}

/**
 * Plan extra resident A13 pair layers and proactive classification indices for
 * `flip` / `curl` without enabling forward-only 10-screen `frontRun`.
 *
 * Guarantees:
 * - Total resident pair layers (`existingPairKeys.size + extraPairs.length`)
 *   never exceeds `maxPairs` (default `MAX_OVERLAY_RESIDENT_PAIRS = 4`).
 * - Explores contiguous pair runs in BOTH directions (even when standing on an
 *   ordinary chapter like spine 8 with `prevPair = 6:7` and `warmDirection = +1`).
 * - Preserves already-resident valid pair layers from `previous` within the cap
 *   so reversing direction does not thrash already-decoded color plates.
 * - Immediately collapses to empty when `mediaCacheBudgetExceeded` is true.
 */
export function planOverlayPairWindow(input: OverlayPairWindowInput): OverlayPairWindowPlan {
  if (input.mediaCacheBudgetExceeded) {
    return { extraPairs: [], extraClassifyIndices: [] };
  }

  const maxPairs = Math.max(0, input.maxPairs ?? MAX_OVERLAY_RESIDENT_PAIRS);
  if (maxPairs <= input.existingPairKeys.size) {
    return { extraPairs: [], extraClassifyIndices: [] };
  }

  // Only keep an overlay pair window active when on or immediately adjacent to a pair.
  if (!input.current && !input.prevPair && !input.nextPair) {
    return { extraPairs: [], extraClassifyIndices: [] };
  }

  const { book, current, prevPair, nextPair, prevIndex, nextIndex, spineIndex } = input;
  const first = current?.left ?? spineIndex;
  const last = current ? (current.right ?? current.left) : spineIndex;
  const selectedKeys = new Set<string>(input.existingPairKeys);
  const extraPairs: OverlayPairEntry[] = [];
  const extraClassifyIndices: number[] = [];
  const seenClassify = new Set<number>();

  const addPair = (spread: SingleLeafSpread, targetSpineIndex: number): boolean => {
    if (selectedKeys.size >= maxPairs) return false;
    const key = overlayPairKey(spread);
    if (selectedKeys.has(key)) return false;
    selectedKeys.add(key);
    extraPairs.push({ spread, spineIndex: targetSpineIndex });
    return true;
  };

  const addClassify = (index: number): void => {
    if (index < 0 || index === prevIndex || index === nextIndex) return;
    if (seenClassify.has(index) || extraClassifyIndices.length >= MAX_OVERLAY_CLASSIFY_INDICES) return;
    seenClassify.add(index);
    extraClassifyIndices.push(index);
  };

  let forwardCursor = nextPair ? nextLinearIndex(book, nextPair.right ?? nextPair.left, 1) : -1;
  let backwardCursor = prevPair ? nextLinearIndex(book, prevPair.left, -1) : -1;

  const advance = (dir: 1 | -1, limit: number): void => {
    let added = 0;
    let at = dir === 1 ? forwardCursor : backwardCursor;
    while (at >= 0 && added < limit && selectedKeys.size < maxPairs) {
      const spread = input.peek(at);
      if (spread === undefined) {
        addClassify(at);
        at = -1;
        break;
      }
      if (spread === null) {
        at = -1;
        break;
      }
      if (addPair(spread, at)) added++;
      const edge = dir === 1 ? (spread.right ?? spread.left) : spread.left;
      const nextAt = nextLinearIndex(book, edge, dir);
      if (nextAt < 0 || (dir === 1 ? nextAt <= at : nextAt >= at)) {
        at = -1;
        break;
      }
      at = nextAt;
    }
    if (dir === 1) forwardCursor = at;
    else backwardCursor = at;
  };

  const primary: 1 | -1 = input.warmDirection === -1 ? -1 : 1;
  const secondary: 1 | -1 = primary === 1 ? -1 : 1;

  // Stage 1: Guarantee 1 lookahead pair beyond the immediate neighbor in the active reading direction.
  if (input.warmDirection !== 0) {
    advance(primary, 1);
  }

  // Stage 2: Preserve already-resident pair layers from `previous` (closest first) to avoid reload thrash on reversal.
  if (input.previous?.length && selectedKeys.size < maxPairs) {
    const retained = input.previous
      .map((layer, order) => ({ layer, order }))
      .filter(
        (entry): entry is { layer: Extract<PresentationLayer, { kind: "pair" }>; order: number } =>
          entry.layer.kind === "pair" &&
          !selectedKeys.has(entry.layer.key) &&
          sameSpread(input.peek(entry.layer.spread.left), entry.layer.spread) &&
          spreadDistanceFromRange(entry.layer.spread, first, last) <= MAX_PREVIOUS_PAIR_SPAN,
      )
      .sort((a, b) => {
        const distDiff =
          spreadDistanceFromRange(a.layer.spread, first, last) -
          spreadDistanceFromRange(b.layer.spread, first, last);
        return distDiff !== 0 ? distDiff : a.order - b.order;
      });
    for (const { layer } of retained) {
      if (selectedKeys.size >= maxPairs) break;
      addPair(layer.spread, layer.spineIndex);
    }
  }

  // Stage 3: Fill remaining budget along contiguous pair runs in both directions.
  advance(primary, maxPairs);
  advance(secondary, maxPairs);

  return { extraPairs, extraClassifyIndices };
}

/**
 * Evaluate whether a cross-layer seam turn in `direction` is immediately ready,
 * still preparing in a mounted standby layer (not an error), or unavailable.
 */
export function resolveSeamAvailability(input: ResolveSeamAvailabilityInput): PresentationSeamAvailability {
  if (input.supported === false) {
    return { kind: "unavailable", reason: "unsupported" };
  }
  const { plan, direction } = input;
  if (!plan || input.hasHost === false) {
    return { kind: "unavailable", reason: "no-host" };
  }
  const targetIndex = direction === 1 ? plan.nextIndex : plan.prevIndex;
  if (targetIndex < 0) {
    return { kind: "unavailable", reason: "book-edge" };
  }
  const targetKey = direction === 1 ? plan.nextKey : plan.prevKey;
  if (!targetKey || targetKey === plan.mainKey) {
    return { kind: "unavailable", reason: "no-standby" };
  }
  const hasStandbyLayer = plan.layers.some((layer) => layer.key === targetKey && layer.role === "standby");
  if (!hasStandbyLayer) {
    return { kind: "unavailable", reason: "no-standby" };
  }
  const edge: "start" | "end" = direction === 1 ? "start" : "end";
  if (input.isTargetReady(targetKey, edge)) {
    return { kind: "ready", targetKey, targetIndex, edge };
  }
  return { kind: "preparing", targetKey, targetIndex, edge };
}
