// Shared by the CPU interaction code and the GLSL projection.
export const PERSP_K = 0.033;
export type SpatialVec3 = readonly [number, number, number];

export function shelfView(yaw: number, tilt: number) {
  const sy = Math.sin(yaw), cy = Math.cos(yaw), st = Math.sin(tilt), ct = Math.cos(tilt);
  return [cy, -sy * st, sy * ct, 0, ct, st, -sy, -cy * st, cy * ct];
}

export function projectSpatial(view: ArrayLike<number>, p: SpatialVec3): [number, number, number] {
  const [x, y, z] = p;
  const depth = view[2] * x + view[5] * y + view[8] * z;
  const w = 1 - PERSP_K * depth;
  return [(view[0] * x + view[3] * y + view[6] * z) / w, (view[1] * x + view[4] * y + view[7] * z) / w, depth];
}

export function spatialRay(view: ArrayLike<number>, x: number, y: number) {
  const origin = [0, 1, 2].map(i => view[i * 3] * x + view[i * 3 + 1] * y);
  const direction = [0, 1, 2].map(i => view[i * 3 + 2] - PERSP_K * origin[i]);
  return { origin, direction };
}

/** Intersect a ray parameterized by increasing camera-space depth. */
export function intersectSpatialBox(
  ray: ReturnType<typeof spatialRay>, center: SpatialVec3, axes: readonly SpatialVec3[],
  lower: SpatialVec3 = [-0.5, -0.5, -1], upper: SpatialVec3 = [0.5, 0.5, 0],
): number | null {
  let lo = -Infinity, hi = Infinity;
  for (let j = 0; j < 3; j++) {
    const axis = axes[j];
    let origin = 0, direction = 0, length = 0;
    for (let i = 0; i < 3; i++) {
      origin += (ray.origin[i] - center[i]) * axis[i];
      direction += ray.direction[i] * axis[i];
      length += axis[i] * axis[i];
    }
    if (length < 1e-12) return null;
    if (Math.abs(direction) < 1e-9) {
      if (origin < lower[j] * length || origin > upper[j] * length) return null;
      continue;
    }
    const a = (lower[j] * length - origin) / direction;
    const b = (upper[j] * length - origin) / direction;
    lo = Math.max(lo, Math.min(a, b));
    hi = Math.min(hi, Math.max(a, b));
    if (hi < lo) return null;
  }
  return lo < 1 / PERSP_K ? Math.min(hi, 1 / PERSP_K) : null;
}
