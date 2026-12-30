/** Coordinates in page widths, y down. Signed distance increases toward the free edge. */
export interface Point { x: number; y: number }
export interface CurlState {
  origin: Point;
  normal: Point;
  radius: number;
  cone: number;
  height: number;
  progress: number;
  backColor: [number, number, number];
  /** A spread has two real faces. The destination remains live under the mesh. */
  spread?: { live: "earlier" | "later"; anchor: number; twist: number };
}

export const unit = (x: number) => Math.max(0, Math.min(1, x));

/** anchorY is the initial edge height as a fraction. One width of finger
 * travel puts the folded tip at the spine, two take it clear of the viewport. */
export function curlGeometry(
  progress: number,
  anchorY: number,
  deltaY: number,
  height: number,
  rtl: boolean,
  backColor: CurlState["backColor"] = [1, 1, 1],
  liveSpread?: "earlier" | "later",
): CurlState {
  const p = unit(progress);
  const anchor = unit(anchorY);
  const corner = Math.abs(2 * anchor - 1);
  const direction = rtl ? -1 : 1;
  if (liveSpread) {
    // The edge at the grabbed row follows x = 1-p (LTR), including through the
    // spine. Other rows lag a little. Keep the page pinned along the entire hinge.
    const twist = (0.18 * (anchor - 0.5) - 0.15 * Math.tanh(2 * deltaY)) * 4 * p * (1 - p);
    return {
      origin: { x: 0.5, y: anchor * height }, normal: { x: direction, y: 0 },
      radius: 0, cone: 0, height, progress: p, backColor,
      spread: { live: liveSpread, anchor, twist },
    };
  }
  const coneSign = anchor < 0.5 ? -1 : 1;
  const travel = 2 * p;
  // A horizontal pull still lifts the nearer corner first. Ease the tilt out
  // toward both flat poses, including for near-vertical finger movement.
  const lift = 4 * p * (1 - p);
  const bias = coneSign * (0.07 + 0.25 * corner);
  const slope = (bias - 0.6 * Math.tanh(deltaY / (travel + 0.12))) * lift;
  const length = Math.hypot(1, slope);
  const normal = { x: direction / length, y: slope / length };
  const pull = travel * length;
  const peak = 0.165 - 0.04 * corner;
  const radius = peak * Math.tanh(pull / (Math.PI * peak)) * (1 - p ** 4);
  const cone = p <= 0 || p >= 1
    ? 0
    : coneSign * (0.14 + 0.16 * corner) * Math.sin(Math.PI * p) * direction;
  // A half-circle consumes πr of paper. The remaining material reflects about the axis.
  const distance = (pull + Math.PI * radius) / 2;
  const origin = { x: (rtl ? 0 : 1) - normal.x * distance, y: anchor * height - normal.y * distance };
  return { origin, normal, radius, cone, height, progress: p, backColor };
}

export const DEFAULT_MAX_PIXELS = 4_200_000;
export function pixelSize(width: number, height: number, dpr: number, maxPixels = DEFAULT_MAX_PIXELS) {
  const scale = Math.min(dpr, Math.sqrt(maxPixels / (width * height)));
  // Round instead of floor so fractional-DPR LayoutUnits (e.g. 1204.703125 * 2.125 = 2559.994)
  // land on exact native physical pixels (2560x1600) while still staying strictly <= maxPixels.
  const w = Math.min(maxPixels, Math.max(1, Math.round(width * scale)));
  const h = Math.min(Math.floor(maxPixels / w), Math.max(1, Math.round(height * scale)));
  return { width: w, height: h };
}
