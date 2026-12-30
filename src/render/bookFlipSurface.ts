import {
  highRefreshKeyframeCount,
  TOUCH_TAP_BEZIER,
  type CubicBezierTuple,
} from "./gesturePhysics";
import { settleProgress, type SettlePlan } from "./pageMotion";
import { appendCloneViewerStyle, bookTurn, paperBackground, populatePageClip, reversePaperColor, type PageOverlayOptions } from "./pageOverlay";
import { writePageScroll } from "./pagedDirection";

export const SINGLE_LIFT_DEGREES = 96;
/** Dedicated hardcover flip S-curve for tap/edge-button/volume-key/keyboard turns from rest:
 *  calm tactile lift-off, unhurried sweep through the middle, cushioned flat settle. */
export const FLIP_TAP_BEZIER: CubicBezierTuple = { x1: 0.32, y1: 0.05, x2: 0.26, y2: 1 };
/** Minimum duration (ms) for a full single-page 96° hardcover tap flip. */
export const FLIP_TAP_SINGLE_MS = 480;
/** Minimum duration (ms) for a full 2-column 180° hardcover tap flip across the spine. */
export const FLIP_TAP_SPREAD_MS = 540;
/** Gentler deceleration for partial-drag hardcover releases with zero release velocity. */
export const FLIP_DRAG_BEZIER: CubicBezierTuple = { x1: 0.22, y1: 0.68, x2: 0.34, y2: 1 };
export const FLIP_DRAG_MIN_MS = 340;

export const flipPerspective = (width: number, spread = false) =>
  `${Math.max(spread ? 2200 : 3200, Math.round(width * (spread ? 5 : 8.5)))}px`;
const clamp = (p: number) => Math.min(1, Math.max(0, p));

/**
 * Projected-cosine drag curve for 2-column spreads: compensates for `cos(θ)` foreshortening
 * near 0° and 180° so the turning leaf's outer edge tracks the user's finger 1:1 from drag start
 * while remaining strictly monotonic with bounded derivative on `[0, 1]`.
 * Single-column turns remain linear (`clamp(p)`).
 */
export function flipDragVisualProgress(linearP: number, spread: boolean): number {
  const p = clamp(linearP);
  if (!spread || p === 0 || p === 1) return p;
  return 0.85 * (Math.acos(1 - 2 * p) / Math.PI) + 0.15 * p;
}

/** Exact monotonic inverse of `flipDragVisualProgress` via allocation-free bisection (`< 1e-6`). */
export function invertFlipDragProgress(visualP: number, spread: boolean): number {
  const v = clamp(visualP);
  if (!spread || v === 0 || v === 1) return v;
  let lo = 0;
  let hi = 1;
  for (let i = 0; i < 24; i++) {
    const mid = 0.5 * (lo + hi);
    const val = flipDragVisualProgress(mid, true);
    if (val === v) return mid;
    if (val < v) lo = mid;
    else hi = mid;
  }
  return 0.5 * (lo + hi);
}

export interface FlipSurfaceTrack {
  readonly node: HTMLElement;
  readonly property: "transform" | "opacity";
  readonly value: (p: number) => string;
}

export interface FlipSurface {
  align(origin: number, target: number): void;
  readonly tracks: readonly FlipSurfaceTrack[];
  read(held: number): number;
  paint(progress: number): void;
  remove(): void;
}

/**
 * Resolve natural hardcover flip pacing from a generic page-motion SettlePlan.
 * - Tap/edge-button/volume-key/keyboard from rest: replaces the aggressive 2D-slide
 *   4.17x launch slope with the hardcover S-curve (`FLIP_TAP_BEZIER`) and full duration.
 * - Stationary release after a partial drag: softens launch slope so the board doesn't slap shut.
 * - Fast flick / queued multi-page jump / short handoff: keeps caller's velocity/timing intact.
 */
export function resolveFlipPlan(
  plan: SettlePlan,
  options: { readonly tapFromRest: boolean; readonly spread: boolean; readonly leafFraction: number },
): SettlePlan {
  if (plan.durationMs <= 0) return plan;
  const fraction = clamp(options.leafFraction);
  if (options.tapFromRest && plan.durationMs >= 90) {
    const targetMs = Math.round((options.spread ? FLIP_TAP_SPREAD_MS : FLIP_TAP_SINGLE_MS) * Math.max(0.25, fraction));
    return {
      durationMs: Math.max(plan.durationMs, targetMs),
      tauMs: plan.tauMs,
      curve: "bezier",
      bezier: FLIP_TAP_BEZIER,
      delayMs: plan.delayMs,
    };
  }
  const isStationaryTouchTapCurve =
    plan.curve === "bezier" &&
    !plan.stops &&
    plan.bezier?.x1 === TOUCH_TAP_BEZIER.x1 &&
    plan.bezier?.y1 === TOUCH_TAP_BEZIER.y1 &&
    plan.durationMs >= 160;
  if (isStationaryTouchTapCurve) {
    const targetMs = Math.round(FLIP_DRAG_MIN_MS * Math.max(0.25, fraction));
    return {
      durationMs: Math.max(plan.durationMs, targetMs),
      tauMs: plan.tauMs,
      curve: "bezier",
      bezier: FLIP_DRAG_BEZIER,
      delayMs: plan.delayMs,
    };
  }
  return plan;
}

/** Sample once, not per frame. Rotation and nonlinear lighting share the same timeline. */
export function flipFrames(from: number, to: number, plan: SettlePlan) {
  const count = Math.max(16, highRefreshKeyframeCount(plan.durationMs));
  const samples = Array.from({ length: count + 1 }, (_, i) => ({
    offset: i / count,
    position: from + (to - from) * settleProgress(plan, i / count),
  }));
  const timing: KeyframeAnimationOptions = {
    duration: plan.durationMs, delay: plan.delayMs ?? 0, easing: "linear", fill: "both",
  };
  return { samples, timing };
}

export function readFlipProgress(element: HTMLElement, degrees: number, fallback: number, incoming = false): number {
  const transform = element.ownerDocument.defaultView?.getComputedStyle(element).transform;
  if (!transform || transform === "none") return fallback;
  // On [0, π] cosine is unambiguous, including mirrored leaves and the upright midpoint.
  const cos = new DOMMatrixReadOnly(transform).m11;
  const lift = clamp(Math.acos(Math.max(-1, Math.min(1, cos))) * 180 / (Math.PI * degrees));
  return incoming ? 1 - lift : lift;
}

export function spineLight(progress: number, spread: boolean): number {
  if (progress <= 0 || progress >= 1) return 0;
  const peak = spread ? 0.5 : 0.72;
  return Math.sin(Math.PI / 2 * (progress < peak ? progress / peak : (1 - progress) / (1 - peak)));
}

/** Custom tags avoid author selectors for div/article. Only the leaf preserves 3D;
 * every face clips a full-viewport viewer, never a reflowed half-width viewer. */
export function createFlipSurface(options: PageOverlayOptions, spread: boolean): FlipSurface {
  const { viewer, progression } = options;
  const doc = viewer.ownerDocument;
  const host = doc.body ?? doc.documentElement;
  const paper = paperBackground(doc);
  const reverse = reversePaperColor(paper);
  const edge = `rgba(255,255,255,${0.09 + 0.36 * reverse[1]})`;
  function box(name: string, parent?: HTMLElement) {
    const node = doc.createElement(`epub-flip-${name}`);
    node.style.cssText = "display:block;position:absolute;inset:0;box-sizing:border-box;pointer-events:none";
    parent?.appendChild(node);
    return node;
  }
  const layer = box("layer");
  layer.setAttribute("data-reader-flip-layer", "1");
  layer.setAttribute("aria-hidden", "true");
  Object.assign(layer.style, {
    position: "fixed", zIndex: "2", contain: "strict", perspectiveOrigin: "center center",
    perspective: flipPerspective(doc.defaultView?.innerWidth || options.step, spread),
  });
  const width = spread ? "50%" : "100%";
  function face(name: string, parent: HTMLElement) {
    const node = box(name, parent);
    Object.assign(node.style, { overflow: "hidden", contain: "strict", backgroundColor: paper, backfaceVisibility: "hidden" });
    return node;
  }
  function populate(node: HTMLElement) {
    const clip = box("clip", node);
    Object.assign(clip.style, { width: spread ? "200%" : "100%", right: "auto", overflow: "hidden" });
    const clone = populatePageClip(clip, viewer);
    return { node, clip, clone };
  }
  const fixed = spread ? populate(face("stationary", layer)) : null;
  const shadow = box("shadow", layer);
  shadow.style.willChange = "opacity";
  const leaf = box("leaf", layer);
  Object.assign(leaf.style, { width, right: "auto", transformStyle: "preserve-3d", willChange: "transform" });
  const front = populate(face("front", leaf));
  const back = face("back", leaf);
  back.style.transform = "rotateY(180deg)";
  const verso = spread ? populate(back) : null;
  if (!spread) back.style.backgroundColor = `rgb(${reverse.map(c => Math.round(c * 255)).join(",")})`;
  const light = box("light", front.node);
  light.style.willChange = "opacity";
  const reverseLight = box("light", back);
  reverseLight.style.willChange = "opacity";
  const degrees = spread ? 180 : SINGLE_LIFT_DEGREES;
  let angle = -degrees;
  let incoming = false;
  const lift = (p: number) => incoming ? 1 - p : p;
  const tracks: FlipSurfaceTrack[] = [
    { node: leaf, property: "transform", value: (p: number) => `rotateY(${angle * lift(p)}deg)` },
    ...[shadow, light, reverseLight].map((node): FlipSurfaceTrack => ({
      node, property: "opacity", value: (p: number) => String(spineLight(lift(p), spread)),
    })),
  ];

  function align(origin: number, target: number) {
    // Only a spread changes sides at the hinge. On a single page the same
    // leaf comes back down on the same side, with time reversed.
    const { forward, bookRtl, rightLeaf } = bookTurn(origin, target, progression);
    incoming = !spread && !forward;
    const right = spread ? rightLeaf : !bookRtl;
    angle = right ? -degrees : degrees;
    leaf.style.transformOrigin = right ? "left center" : "right center";
    leaf.style.left = spread && right ? "50%" : "0%";
    front.clip.style.left = spread && right ? "-100%" : "0%";
    if (fixed && verso) {
      Object.assign(fixed.node.style, { width, left: right ? "0%" : "50%", right: "auto" });
      fixed.clip.style.left = verso.clip.style.left = right ? "0%" : "-100%";
      writePageScroll(fixed.clone, origin, progression);
      writePageScroll(verso.clone, target, progression);
    }
    const direction = right ? "right" : "left";
    const shade = "rgba(0,0,0,.2)";
    shadow.style.background = spread
      ? `linear-gradient(to ${direction},transparent 40%,${shade} 50%,transparent 68%)`
      : `linear-gradient(to ${direction},${shade},rgba(0,0,0,.08) 12%,transparent 36%)`;
    const lighting = `${shade},rgba(0,0,0,.04) 40%,rgba(0,0,0,.1) 99.6%,${edge}`;
    light.style.background = `linear-gradient(to ${direction},${lighting})`;
    reverseLight.style.background = `linear-gradient(to ${right ? "left" : "right"},${lighting})`;
    writePageScroll(front.clone, incoming ? target : origin, progression);
    if (!incoming) options.preview(target);
    else if (Math.abs(options.read() - origin) > 1) options.preview(origin);
  }

  appendCloneViewerStyle(layer, doc);
  host.appendChild(layer);
  return {
    align, tracks,
    read: (held: number) => readFlipProgress(leaf, degrees, held, incoming),
    paint(progress: number) {
      for (const track of tracks) track.node.style.setProperty(track.property, track.value(progress));
    },
    remove: () => layer.remove(),
  };
}
