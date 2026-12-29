/** Coordinates in page widths, y down. Signed distance increases toward the free edge. */
export interface Point { x: number; y: number }
export interface CurlState {
  origin: Point;
  normal: Point;
  angle: number;
  radius: number;
  height: number;
  progress: number;
}

export const unit = (x: number) => Math.max(0, Math.min(1, x));

/** anchorY is the initial edge height as a fraction. One width of finger
 * travel puts the folded tip at the spine, two take it clear of the viewport. */
export function curlGeometry(progress: number, anchorY: number, deltaY: number, height: number, rtl: boolean): CurlState {
  const p = unit(progress);
  const anchor = unit(anchorY);
  const corner = Math.abs(2 * anchor - 1);
  const direction = rtl ? -1 : 1;
  const travel = 2 * p;
  // Release gradually straightens the axis, including when pulled nearly vertically.
  const maxSlope = Math.min(0.85, travel * 4);
  const slope = deltaY === 0 ? 0 : Math.max(-maxSlope, Math.min(maxSlope, -deltaY / (travel + 0.05))) * (1 - p);
  const length = Math.hypot(1, slope);
  const normal = { x: direction / length, y: slope / length };
  const pull = travel * length;
  const radius = Math.max(0.0001, Math.min(pull / Math.PI, (0.12 - 0.068 * corner) * (1 - 0.28 * p)));
  // A half-circle consumes πr of paper. The remaining material reflects about the axis.
  const distance = p === 0 ? 0 : (pull + Math.PI * radius) / 2;
  const origin = { x: (rtl ? 0 : 1) - normal.x * distance, y: anchor * height - normal.y * distance };
  return { origin, normal, angle: Math.atan2(normal.y, normal.x), radius, height, progress: p };
}

/** Closed-form critical damping: independent of rAF frequency. Velocity in progress/s. */
export function releaseSpring(start: number, velocity: number, cancel = false) {
  const target = !cancel && start + velocity * 0.085 >= 0.23 ? 1 : 0;
  const displacement = start - target;
  const frequency = 19;
  const v = Math.sign(-displacement) * Math.max(0, Math.min(Math.abs(displacement) * frequency,
    Math.sign(-displacement) * velocity));
  return {
    target,
    at(seconds: number) {
      const t = Math.max(0, seconds);
      const offset = (displacement + (v + frequency * displacement) * t) * Math.exp(-frequency * t);
      return Math.abs(offset) < 0.0005 ? target : unit(target + offset);
    },
  };
}

export const DEFAULT_MAX_PIXELS = 1_200_000;
export function pixelSize(width: number, height: number, dpr: number, maxPixels = DEFAULT_MAX_PIXELS) {
  const scale = Math.min(dpr, Math.sqrt(maxPixels / (width * height)));
  // Clamping the short edge up to one must not allow the long edge over budget.
  const w = Math.min(maxPixels, Math.max(1, Math.floor(width * scale)));
  const h = Math.min(Math.floor(maxPixels / w), Math.max(1, Math.floor(height * scale)));
  return { width: w, height: h };
}
