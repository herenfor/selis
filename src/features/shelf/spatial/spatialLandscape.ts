import { MIST_LAYERS, mistSample } from "./spatialMist";
import { clamp, mix } from "./spatialTypes";

const BASE = 9_388;
export const TEMPLE = 0.092, TERRACE = 0.245, BOAT = 0.115, WATERLINE = 0.8;
const PLUM = TEMPLE + 0.036, PINE = 0.895, CRAG = 0.43, SHORE = 0.68;
const DROPS = [[BOAT, WATERLINE], [0.38, 0.915], [0.64, 0.767], [0.84, 0.883]];
// Sheltered valley/saddle ink groves (米点远树), strictly clear of the cliff pavilion and waterfall lip.
const GROVES = [0.242, 0.285, 0.358, 0.445, 0.486, 0.576, 0.622, 0.698, 0.746, 0.858];
export const PAVILION_LAYER = 45, BOAT_LAYER = 95.5;

// First index whose bin midpoint belongs to the next painter's layer.
export function landscapeCut(count: number, percent: number) {
  return Math.ceil(count * percent / 100 - 0.5);
}

// A densely overdrawn, translucent brush runs out of precision on RGBA8. Spend
// excess samples on the surrounding lake rather than rounding each dab to zero.
export function fishStart(count: number) {
  return landscapeCut(count, 92.7) - Math.min(1_600, landscapeCut(count, 92.7) - landscapeCut(count, 90.2));
}

const { abs, atan, cos, sin, sqrt } = Math;

// Limb height, reach, crown height and half-width, from back to front.
const BOUGHS = [
  [0.065, 0.05, 0.093, 0.031], [0.1, -0.054, 0.135, 0.042],
  [0.123, 0.03, 0.151, 0.032], [0.126, -0.018, 0.182, 0.042],
  [0.047, -0.084, 0.073, 0.041], [0.082, -0.025, 0.105, 0.033],
];

function mound(x: number, width: number) {
  const d = x / width;
  return 1 / (1 + d * d);
}

// Ridged octaves shear at different rates down the face of each range.
function height(x: number, depth: number, tier: number) {
  const a = x * (10 + tier * 3) + tier * 4 + depth * (0.42 * sin(21 * x) - 0.18);
  const folds = 0.114 * abs(sin(a)) + 0.062 * abs(sin(2.73 * a + depth + 0.5))
    + 0.029 * abs(sin(6.19 * a - 2 * depth)) + 0.013 * abs(sin(15.7 * a + 4 * depth))
    + 0.005 * abs(sin(37 * a - 7 * depth));
  let y: number;
  if (tier === 0) {
    y = 0.11 + folds - 0.195 * mound(x - 0.31, 0.072) - 0.19 * mound(x - 0.91, 0.085)
      + 0.13 * mound(x - TEMPLE, 0.06)
      + 0.115 * mound(x - 0.68, 0.11);
  } else if (tier === 1) {
    y = 0.287 + folds - 0.203 * mound(x - TEMPLE, 0.086) - 0.215 * mound(x - 0.81, 0.067);
    y = mix(y, 0.323 + 0.2 * folds, mound(x - 0.165, 0.022));
    y = mix(y, TERRACE + 0.016 * folds, clamp((0.052 - abs(x - TEMPLE)) * 38));
  } else if (tier === 2) {
    y = 0.485 + 0.79 * folds - 0.16 * mound(x - PINE, 0.076) - 0.19 * mound(x, 0.069);
    y = mix(y, CRAG + 0.022 * folds, mound(x - PINE, 0.025));
  } else {
    y = 0.534 + 0.61 * folds - 0.18 * mound(x - 1.02, 0.09) - 0.15 * mound(x + 0.02, 0.095);
  }
  return mix(y, tier === 0 ? 0.465 : SHORE, depth * depth);
}

function trunk(h: number) {
  return PINE + 0.012 * sin(h * 41) - 0.004 * sin(h * 79) - 0.13 * h;
}

/** Write a depth interval straight into the reusable upload buffer. Returns floats written. */
export function fillLandscapeRange(data: Float32Array, start: number, end: number, mountain: number) {
  const densityRatio = Math.max(1, mountain / BASE);
  const radiusScale = clamp(densityRatio ** -0.30, 0.16, 1.12);
  const effRadius = Math.max(0.28, radiusScale);
  const alphaScale = clamp((densityRatio * effRadius * effRadius) ** -0.48, 0.11, 1);
  // Shrink the brush faster than the ink fades: even the shore wash retains
  // more than one RGBA8 step of peak opacity at the largest budgets.
  const fogScale = densityRatio ** -0.4;
  const fogWeight = 1 / (densityRatio * fogScale * fogScale);
  const mistRanges = MIST_LAYERS.map(layer => {
    const first = landscapeCut(mountain, layer.start);
    return { layer, first, count: landscapeCut(mountain, layer.end) - first };
  });
  const fish = fishStart(mountain);
  const fishDensity = Math.max(1, (landscapeCut(mountain, 92.7) - fish) / (BASE * 0.025));
  const fishScale = fishDensity ** -0.34;
  const weatherStart = landscapeCut(mountain, 97.5);
  const weatherCount = mountain - weatherStart;
  const flakes = Math.min(weatherCount, Math.round(240 * densityRatio ** 0.33));
  let cursor = 0;
  for (let i = start; i < end; i++) {
    // A low-discrepancy sequence across each depth slice, independent of chunk boundaries.
    const p = (i + 0.5) * 100 / mountain;
    const u = (i * 0.754877666) % 1, v = (i * 0.569840296) % 1;
    const r = (Math.imul(i, 0x9e3779b1) >>> 0) / 4294967296;
    const s = u * 2 - 1;
    let x = 0.5 + s * 0.64, angle = 0;
    let y: number, kind: number, tone: number, alpha: number, size: number;
    if (p < 1) {
      // Five curved pairs of wings. Tone also measures the distance to the wing tip.
      const bird = Math.floor(p * 5) - 2;
      const wing = abs(s);
      kind = -6;
      x = 0.46 + 0.029 * bird + 0.011 * s;
      y = 0.045 + 0.018 * abs(bird) - 0.012 * wing * (2 - wing) + 0.003 * s + 0.002 * v;
      angle = atan(0.15 - Math.sign(s) * (1 - wing));
      tone = wing;
      alpha = 0.91;
      size = 5.8 - 2.6 * wing;
    } else if (p < 18 || (p >= 25 && p < PAVILION_LAYER) || (p >= 59 && p < 76)) {
      const tier = p < 18 ? 0 : p < PAVILION_LAYER ? 1 : p < 68 ? 2 : 3;
      const d = tier === 0 ? (p - 1) / 17 : tier === 1 ? (p - 25) / 20 : tier === 2 ? (p - 59) / 9 : (p - 68) / 8;
      if (tier === 1 && d < 0.1) {
        // Restrained Song/Yuan horizontal ink-wash groves (米点苔簇) tucked into sheltered saddles.
        const grove = Math.floor(u * GROVES.length);
        const sub = ((Math.imul(i, 0x27d4eb2d) >>> 0) % 3) - 1;
        const root = GROVES[grove] + sub * 0.0085 + 0.002 * sin(grove * 5.3 + sub);
        const baseY = height(root, 0, tier) + 0.004;
        const crownH = 0.009 + 0.006 * abs(sin(grove * 2.9 + sub * 1.7));
        const crownW = 0.011 + 0.005 * abs(cos(grove * 4.1 - sub));
        kind = -4;
        if (r < 0.14) {
          const stem = r / 0.14;
          x = root + (v - 0.5) * 0.0018;
          y = baseY - crownH * 0.55 * stem;
          angle = 1.57;
          tone = 0.14 + 0.18 * v;
          alpha = 0.48;
          size = 5.5;
        } else {
          const theta = 6.283185 * v;
          const rad = sqrt((r - 0.14) / 0.86);
          x = root + cos(theta) * rad * crownW;
          y = baseY - crownH * (0.48 + 0.42 * sin(theta) * rad);
          angle = 0.14 * sin(grove * 3.1 + v * 6.283);
          tone = 0.18 + 0.36 * (1 - rad * 0.65);
          alpha = 0.34 * (1 - rad * 0.38);
          size = 10.5 + 4.5 * (1 - rad);
        }
      } else {
        kind = -1;
        const t = tier === 1 ? (d - 0.1) / 0.9 : d;
        if (tier >= 2) x = 0.5 + s * (0.88 - 0.31 * abs(s));
        y = height(x, t, tier);
        const dx = (height(x + 0.0002, t, tier) - y) / 0.0002;
        const dz = (height(x, t + 0.0002, tier) - y) / 0.0002;
        const light = ((x < 0.68 ? dx : -dx) * 0.75 + 0.6 - 0.32 * dz) / sqrt(1 + dx * dx + dz * dz);
        const strata = sin(97 * y + 8 * sin(x * 38) - 9 * t);
        const rim = t < 0.065;
        const gorge = tier === 1 ? 0.36 * mound(x - 0.165, 0.02) : 0;
        angle = dx; // Keep the slope directly for the broadest layer.
        tone = clamp(0.28 + 0.42 * light + 0.095 * strata + (rim ? 0.53 : 0) - gorge);
        alpha = (rim ? 0.92 : 0.66 + 0.15 * strata) * (tier === 0 ? 1 - t * 0.87 : 1 - t * 0.42);
        alpha *= (0.42 + 0.58 * clamp((abs(x - 0.5) - 0.13) * 5)) * clamp((SHORE - y) * 24);
        size = (rim ? 13 : 26) * (0.67 + 0.66 * v);
      }
    } else if (p < 25 || (p >= 52 && p < 59) || (p >= 81 && p < 82.5)) {
      kind = -2;
      const { layer, first, count } = mistRanges[p < 25 ? 0 : p < 59 ? 1 : 2];
      const sample = mistSample(layer, i - first, count, fogScale, u, v, r);
      ({ x, y, angle, tone, size } = sample);
      alpha = -Math.expm1(-sample.tau * fogWeight);
    } else if (p < 47) {
      // A crooked plum by the eaves, each twig ending in a dab of cinnabar.
      const twig = Math.floor(u * 8);
      const reach = 0.012 + 0.021 * sin(4 * twig);
      const h = 0.043 + 0.005 * twig;
      const bloom = r > 0.39;
      const t = bloom ? 0.58 + 0.42 * v : v;
      kind = bloom ? -7 : -4;
      const plumBase = Math.max(TERRACE, height(PLUM, 0, 1)) + 0.004;
      x = PLUM + reach * t * t + 0.002 * sin(12 * t);
      y = plumBase - h * t;
      angle = atan(-h / (2 * reach * t + 0.024 * cos(12 * t)));
      tone = 0.12 + 0.2 * v;
      size = 7;
      alpha = 0.88;
      if (bloom) {
        const theta = 6.283 * ((u * 29 + v * 17) % 1);
        const rad = sqrt((r - 0.39) / 0.61);
        x += 0.0085 * rad * cos(theta);
        y += 0.008 * rad * sin(theta);
        tone = 1.2 + 0.38 * (1 - rad * 0.65);
        size = 5 + 3.2 * (1 - rad * 0.6);
      }
    } else if (p < 52) {
      // Steady vertical silk waterfall; the shader advances flow phase downward and lifts pool spray.
      kind = -3;
      const ribbon = Math.floor(v * 4) - 1.5;
      x = 0.165 + ribbon * 0.0031 + 0.0024 * s;
      y = 0.342 + 0.0045 * abs(ribbon) + 0.004 * (u - 0.5);
      angle = r;
      tone = 0.55 + 0.4 * u;
      alpha = 0.36;
      size = 10 + 9 * v;
    } else if (p < 81) {
      const branch = (p - 76) * BOUGHS.length / 5;
      const [joint, reach, crown, width] = BOUGHS[Math.floor(branch)];
      const d = (branch % 1) * 2 - 1;
      kind = -4;
      alpha = 0.85;
      size = 7;
      tone = 0.12 + v * 0.31;
      if (r < 0.21) {
        const h = u * 0.142;
        x = trunk(h) + (v - 0.5) * (0.01 - h * 0.048);
        y = CRAG + 0.005 - h;
        tone = v < 0.15 ? 0.76 : 0.11;
        angle = 1.57 + 0.45 * cos(41 * h);
      } else if (r < 0.4) {
        x = mix(trunk(joint), PINE + reach, u);
        y = CRAG - mix(joint, crown, u * u) + 0.004 * (v + sin(u * 9));
        angle = atan((joint - crown) * u / reach);
      } else {
        const span = sqrt(1 - d * d);
        kind = -7;
        x = PINE + reach + width * s * span;
        y = CRAG - crown + 0.006 * d + (v - 0.62) * 0.025 * span * (1 - s * s) + 0.003 * sin(13 * s);
        angle = s;
        tone = v < 0.18 ? 0.97 - 0.17 * abs(s) : 0.55 - 0.52 * v;
        size = 5 + 5 * r;
      }
    } else if (i < fish) {
      const d = (p - 82.5) / (100 * fish / mountain - 82.5);
      kind = -5;
      y = mix(SHORE, 1.02, d);
      const mirror = SHORE - (y - SHORE) * 1.82 + 0.014 * s;
      const ripple = x + 0.014 * (v - 0.5);
      const bank = Math.min(height(ripple, 0, 1), height(ripple, 0, 2));
      tone = mirror > bank ? 0.12 + 0.2 * v : 0.38 + 0.3 * v;
      alpha = 0.55 - d * 0.31;
      size = 18 + 32 * r;
      if (v < 0.2) {
        // Pairs of long brush hairs cross and part in the current.
        y = SHORE + 0.055 + 0.094 * Math.floor(d * 3) + 0.002 * s;
        angle = v < 0.1 ? 0 : 2.4;
        tone = 0.85;
        size = 54;
      }
    } else if (p < 92.7) {
      // Three calligraphic bodies. The vertex shader animates a shared path and heading.
      kind = -10;
      const along = v, tail = Math.max(0, (v - 0.78) / 0.22);
      const width = 0.0022 + 0.0056 * sqrt(sin(Math.PI * v)) * (1 - v) + 0.0012 * tail;
      x = (0.25 - along) * 0.069;
      y = (r * 2 - 1) * width;
      angle = Math.floor(u * 3);
      tone = along;
      alpha = 0.12 * (1 - along * 0.52);
      size = 8 - 3 * along;
    } else if (p < BOAT_LAYER) {
      const d = (p - 92.7) / 2.8;
      const ring = Math.floor(d * DROPS.length * 3);
      [x, y] = DROPS[Math.floor(ring / 3)];
      kind = -9;
      angle = 2 * Math.PI * r;
      tone = (ring % 3) / 3 + x;
      alpha = 0.92 * radiusScale;
      size = 36 + 7 * v;
    } else if (p < 97.5) {
      // The reeds bend from a shared waterline. Tone measures height along the stem.
      const stem = Math.floor(13 * u) - 6;
      const h = 0.082 + 0.034 * cos(8 * stem);
      const lean = 0.0037 * stem + 0.007 * sin(3 * stem);
      const plume = Math.max(0, v - 0.74);
      kind = -7;
      x = 0.91 + 0.003 * stem + lean * v * v + 0.013 * plume * (r - 0.5);
      y = SHORE + 0.14 - h * v;
      angle = atan(2 * lean * v / h);
      tone = v;
      size = 15 + 12 * plume;
      alpha = 0.77;
    } else {
      // More flakes, not more fireflies, at high density.
      kind = -8;
      const seed = i - weatherStart;
      angle = r;
      x = u;
      y = v;
      tone = seed < 30 ? 0 : seed < 42 ? 1 : 2;
      size = 3.2 + 3 * r;
      alpha = seed < flakes ? 0.63 : 0.12 * flakes / weatherCount;
    }
    data[cursor++] = x;
    data[cursor++] = y;
    // One monotonic parameter covers every layer, including chunk boundaries.
    data[cursor++] = p / 100;
    data[cursor++] = angle;
    data[cursor++] = kind;
    data[cursor++] = tone;
    const scale = kind === -2 ? fogScale : kind === -10 ? fishScale : kind === -8 ? 1 : radiusScale;
    const opacity = kind === -10 ? 1 / (fishDensity * scale * scale) : kind === -8 || kind === -2 ? 1 : alphaScale;
    data[cursor++] = alpha * opacity;
    data[cursor++] = size * scale;
  }
  return cursor;
}
