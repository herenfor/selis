import { highRefreshKeyframeCount } from "./gesturePhysics";
import { settleProgress, type SettlePlan } from "./pageMotion";
import { paperBackground, populatePageClip, type PageOverlayOptions } from "./pageOverlay";
import { pageAxisSign, writePageScroll } from "./pagedDirection";

export const LIFT_DEGREES = 108;
export const perspective = "2200px";
const clamp = (p: number) => Math.min(1, Math.max(0, p));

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

export function readFlipProgress(element: HTMLElement, degrees: number, fallback: number): number {
  const transform = element.ownerDocument.defaultView?.getComputedStyle(element).transform;
  if (!transform || transform === "none") return fallback;
  // On [0, π] cosine is unambiguous, including mirrored leaves and the upright midpoint.
  const cos = new DOMMatrixReadOnly(transform).m11;
  return clamp(Math.acos(Math.max(-1, Math.min(1, cos))) * 180 / (Math.PI * degrees));
}

export function spineLight(progress: number, spread: boolean): number {
  if (progress <= 0 || progress >= 1) return 0;
  const peak = spread ? 0.5 : 90 / LIFT_DEGREES;
  return Math.sin(Math.PI / 2 * (progress < peak ? progress / peak : (1 - progress) / (1 - peak)));
}

/** Custom tags avoid author selectors for div/article. Only the leaf preserves 3D;
 * every face clips a full-viewport viewer, never a reflowed half-width viewer. */
export function createFlipSurface(options: PageOverlayOptions, spread: boolean) {
  const { viewer, progression } = options;
  const doc = viewer.ownerDocument;
  const host = doc.body ?? doc.documentElement;
  const paper = paperBackground(doc);
  function box(name: string, parent?: HTMLElement) {
    const node = doc.createElement(`epub-flip-${name}`);
    node.style.cssText = "display:block;position:absolute;inset:0;box-sizing:border-box;pointer-events:none";
    parent?.appendChild(node);
    return node;
  }
  const layer = box("layer");
  layer.setAttribute("data-reader-flip-layer", "1");
  layer.setAttribute("aria-hidden", "true");
  Object.assign(layer.style, { position: "fixed", zIndex: "2", perspective });
  const width = spread ? "50%" : "100%";
  function face(name: string, parent: HTMLElement) {
    const node = box(name, parent);
    Object.assign(node.style, { overflow: "hidden", backgroundColor: paper, backfaceVisibility: "hidden" });
    const clip = box("clip", node);
    Object.assign(clip.style, { width: spread ? "200%" : "100%", right: "auto", overflow: "hidden" });
    const clone = populatePageClip(clip, viewer);
    return { node, clip, clone };
  }
  const fixed = spread ? face("stationary", layer) : null;
  const shadow = box("shadow", layer);
  const leaf = box("leaf", layer);
  Object.assign(leaf.style, { width, right: "auto", transformStyle: "preserve-3d", willChange: "transform" });
  const front = face("front", leaf);
  const back = spread ? face("back", leaf) : null;
  if (back) back.node.style.transform = "rotateY(180deg)";
  const light = box("light", front.node);
  const reverseLight = back && box("light", back.node);
  const degrees = spread ? 180 : LIFT_DEGREES;
  let angle = -degrees;
  const tracks = [
    { node: leaf, property: "transform", value: (p: number) => `rotateY(${angle * p}deg)` },
    ...[shadow, light, reverseLight].filter((el): el is HTMLElement => !!el).map(node => ({
      node, property: "opacity", value: (p: number) => String(spineLight(p, spread)),
    })),
  ];

  function align(origin: number, target: number) {
    const right = (target - origin) * pageAxisSign(progression) > 0;
    angle = right ? -degrees : degrees;
    const hinge = right ? "left center" : "right center";
    layer.style.perspectiveOrigin = spread ? "center center" : hinge;
    leaf.style.transformOrigin = hinge;
    leaf.style.left = spread && right ? "50%" : "0%";
    front.clip.style.left = spread && right ? "-100%" : "0%";
    if (fixed && back) {
      Object.assign(fixed.node.style, { width, left: right ? "0%" : "50%", right: "auto" });
      fixed.clip.style.left = back.clip.style.left = right ? "0%" : "-100%";
      writePageScroll(fixed.clone, origin, progression);
      writePageScroll(back.clone, target, progression);
    }
    const direction = right ? "right" : "left";
    const shade = "rgba(28,18,10,.34)";
    shadow.style.background = spread
      ? `linear-gradient(to right,transparent 36%,${shade} 50%,transparent 64%)`
      : `linear-gradient(to ${direction},${shade},transparent 22%)`;
    const lighting = `${shade},rgba(42,29,8,.06) 40%,rgba(0,0,0,.14) 99.6%,rgba(255,255,255,.8)`;
    light.style.background = `linear-gradient(to ${direction},${lighting})`;
    if (reverseLight) reverseLight.style.background = `linear-gradient(to ${right ? "left" : "right"},${lighting})`;
    writePageScroll(front.clone, origin, progression);
    options.preview(target);
  }

  host.appendChild(layer);
  return {
    align, tracks,
    read: (held: number) => readFlipProgress(leaf, degrees, held),
    paint(progress: number) {
      for (const track of tracks) track.node.style.setProperty(track.property, track.value(progress));
    },
    remove: () => layer.remove(),
  };
}
