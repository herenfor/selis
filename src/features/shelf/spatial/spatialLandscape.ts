import { clamp, mix } from "./spatialTypes";

const BASE = 9_392;
const TEMPLE = 0.092, PLUM = TEMPLE + 0.044, PINE = 0.895, BOAT = 0.115;
const TERRACE = 0.245, CRAG = 0.43, SHORE = 0.68;
const DROPS = [[BOAT, 0.803], [0.38, 0.915], [0.64, 0.767], [0.84, 0.883]];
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
    y = 0.015 + folds - 0.37 * mound(x - 0.31, 0.072) - 0.323 * mound(x - 0.91, 0.085)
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
  let cursor = 0;
  for (let i = start; i < end; i++) {
    // A low-discrepancy sequence across each depth slice, independent of chunk boundaries.
    const p = (i + 0.5) * 100 / mountain;
    const u = (i * 0.754877666) % 1, v = (i * 0.569840296) % 1;
    const r = (Math.imul(i, 0x9e3779b1) >>> 0) / 4294967296;
    const s = u * 2 - 1;
    let x = 0.5 + s * 0.64, angle = 0;
    let y: number, z: number, kind: number, tone: number, alpha: number, size: number;
    if (p < 1) {
      // Five curved pairs of wings. Tone also measures the distance to the wing tip.
      const bird = Math.floor(p * 5) - 2;
      const wing = abs(s);
      kind = -6;
      z = 0.03 + p * 0.02;
      x = 0.46 + 0.029 * bird + 0.011 * s;
      y = -0.05 + 0.018 * abs(bird) - 0.012 * wing * (2 - wing) + 0.003 * s + 0.002 * v;
      angle = atan(0.15 - Math.sign(s) * (1 - wing));
      tone = wing;
      alpha = 0.91;
      size = 5.8 - 2.6 * wing;
    } else if (p < 16 || (p >= 23 && p < 41) || (p >= 59 && p < 76)) {
      const tier = p < 16 ? 0 : p < 41 ? 1 : p < 68 ? 2 : 3;
      const d = tier === 0 ? (p - 1) / 15 : tier === 1 ? (p - 23) / 18 : tier === 2 ? (p - 59) / 9 : (p - 68) / 8;
      z = tier === 0 ? 0.1 + 0.12 * d : tier === 1 ? 0.36 + 0.1 * d : 0.66 + 0.08 * (tier - 2 + d);
      if (tier === 1 && d < 0.1) {
        // Tapered cypresses rooted in small groups along the saddles.
        const tree = Math.floor(u * 47);
        const root = 0.014 + tree * 0.021 + 0.007 * sin(tree * 7);
        const h = 0.013 + 0.018 * abs(sin(tree * 3.7));
        kind = -4;
        x = root + (r - 0.5) * h * (1 - v) * 0.43;
        y = height(root, 0, tier) + 0.004 - h * v;
        angle = 1.57;
        tone = 0.12 + 0.3 * r;
        alpha = 0.65;
        size = 8;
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
    } else if (p < 23 || (p >= 52 && p < 59)) {
      const upper = p < 23;
      const d = (p - (upper ? 16 : 52)) / 7;
      kind = -2;
      z = upper ? 0.27 + d * 0.07 : 0.58 + d * 0.05;
      const wave = 0.036 * sin(9 * x + d) + 0.018 * cos(24 * x - 3 * d);
      y = (upper ? 0.308 : 0.59) + wave + 0.076 * (v + r - 1);
      angle = wave * 1.5;
      tone = 1 - v;
      alpha = 0.27 * (1 - abs(d - 0.5)) * (0.75 + 0.25 * cos(31 * x + d));
      size = 38 + 28 * r;
    } else if (p < 45) {
      // Sweep the pavilion in sections from the rear posts to the front eaves.
      const d = (p - 41) * 0.5 - 1;
      kind = -4;
      z = 0.495 + d * 0.015;
      x = TEMPLE + 0.005 * d;
      y = TERRACE + 0.004 * (d + 1);
      tone = 0.12 + 0.29 * v;
      size = 6;
      alpha = 0.9;
      if (r < 0.48) {
        const upper = r < 0.21;
        const slope = Math.max(abs(s), abs(d));
        x += s * (upper ? 0.029 : 0.038);
        y += (upper ? -0.117 : -0.085) + 0.041 * slope * (1.55 - slope) - 0.012 * s ** 6 + 0.006 * v;
        angle = atan(0.75 * Math.sign(s) * (1.55 - 2 * slope) - s ** 5);
        if (slope > 0.94 || v < 0.09) tone = 0.94;
      } else if (r < 0.67 && abs(d) > 0.45) {
        x += Math.sign(s) * 0.016 + s * 0.0016;
        y -= 0.071 * v;
        tone = abs(s) > 0.64 ? 0.81 : 0.09;
        size = 10;
        angle = 1.57;
      } else if (r < 0.82 || abs(d) > 0.5) {
        x += 0.031 * s;
        y -= r > 0.92 ? 0.021 : v * 0.013;
        tone = 0.35 + 0.55 * v;
      } else if (r < 0.91) {
        x += 0.001 * s;
        y -= 0.116 + 0.025 * v;
        angle = 1.57;
        tone = 0.86;
      } else {
        x += 0.003 * s;
        y -= 0.044 + 0.011 * v;
        tone = 1.5;
        size = r < 0.98 ? 6 : 27;
        alpha = r < 0.98 ? 0.96 : 0.14;
      }
    } else if (p < 47) {
      // A crooked plum by the eaves, each twig ending in a dab of cinnabar.
      const twig = Math.floor(u * 8);
      const reach = 0.012 + 0.021 * sin(4 * twig);
      const h = 0.043 + 0.005 * twig;
      const bloom = r > 0.39;
      const t = bloom ? 0.58 + 0.42 * v : v;
      kind = bloom ? -7 : -4;
      z = 0.51 + (p - 45) * 0.005;
      x = PLUM + reach * t * t + 0.002 * sin(12 * t);
      y = TERRACE + 0.004 - h * t;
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
      // The shader advances the phase along each ribbon, then lifts the spray.
      kind = -3;
      z = 0.52 + (p - 47) * 0.008;
      const ribbon = Math.floor(v * 4) - 1.5;
      x = 0.165 + ribbon * 0.004 + 0.0017 * s;
      y = 0.338 + 0.008 * ribbon;
      angle = r;
      tone = 0.55 + 0.4 * u;
      alpha = 0.36;
      size = 10 + 9 * v;
    } else if (p < 82.5) {
      const branch = (p - 76) * BOUGHS.length / 6.5;
      const [joint, reach, crown, width] = BOUGHS[Math.floor(branch)];
      const d = (branch % 1) * 2 - 1;
      kind = -4;
      z = 0.84 + (p - 76) / 130;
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
    } else if (p < 90.2) {
      const d = (p - 82.5) / 7.7;
      kind = -5;
      z = 0.89 + d * 0.04;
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
    } else if (p < 93) {
      const d = (p - 90.2) / 2.8;
      const ring = Math.floor(d * DROPS.length * 3);
      [x, y] = DROPS[Math.floor(ring / 3)];
      kind = -9;
      z = 0.93 + d * 0.02;
      angle = 2 * Math.PI * r;
      tone = (ring % 3) / 3 + x;
      // A thin line gathers more overlapping points than an open wash.
      alpha = 0.92 * radiusScale;
      size = 36 + 7 * v;
    } else if (p < 95.5) {
      const d = (p - 93) * 0.8 - 1;
      z = 0.96 + d * 0.01;
      kind = -4;
      x = BOAT;
      y = 0.792;
      tone = 0.13 + 0.21 * r;
      size = 6;
      alpha = 0.91;
      if (r < 0.36) {
        x += 0.047 * s * (1 - 0.2 * d * d);
        y += 0.003 * d - 0.016 * s ** 4 + 0.015 * v * (1 - s * s);
        tone = v < 0.18 ? 0.95 : 0.08;
        size = 9;
        angle = -0.65 * s ** 3;
      } else if (r < 0.59) {
        x += 0.022 * s - 0.008 + 0.005 * d;
        y -= (0.032 - 0.004 * s * s) * sqrt(1 - d * d) + 0.003 * v;
        tone = abs(s) > 0.92 || abs(d) < 0.14 ? 0.86 : 0.12 + 0.33 * abs(sin(s * 17));
        angle = 1.57;
      } else if (r < 0.68) {
        x += 0.023 + 0.021 * s;
        y -= 0.01 - 0.022 * s;
        tone = 0.73;
        angle = 0.48;
      } else if (r < 0.74) {
        x += 0.032 + 0.002 * s;
        y -= 0.012 + 0.007 * v;
        tone = 1.5;
        size = v < 0.2 ? 17 : 6;
        alpha = v < 0.2 ? 0.23 : 0.96;
      } else {
        kind = -5;
        x += 0.032 + 0.006 * s;
        y += 0.016 + 0.06 * v;
        tone = 1.4;
        size = 12;
        alpha = 0.32;
      }
    } else if (p < 97.5) {
      // The reeds bend from a shared waterline. Tone measures height along the stem.
      const stem = Math.floor(13 * u) - 6;
      const h = 0.082 + 0.034 * cos(8 * stem);
      const lean = 0.0037 * stem + 0.007 * sin(3 * stem);
      const plume = Math.max(0, v - 0.74);
      kind = -7;
      z = 0.97 + (p - 95.5) * 0.0075;
      x = 0.91 + 0.003 * stem + lean * v * v + 0.013 * plume * (r - 0.5);
      y = SHORE + 0.14 - h * v;
      angle = atan(2 * lean * v / h);
      tone = v;
      size = 15 + 12 * plume;
      alpha = 0.77;
    } else {
      // A handful of petals follow the same breeze at every density.
      kind = -8;
      z = 0.985 + (p - 97.5) * 0.006;
      const petal = r < 0.16;
      const seed = Math.floor(u * (petal ? 32 : 6));
      angle = (seed * 0.618034) % 1;
      if (petal) {
        x = (seed % 3 === 0 ? 0.15 : 0.87) + 0.002 * sin(86 * u);
        y = (seed % 3 === 2 ? 0.72 : 0.25) + 0.14 * sin(12 * seed) + 0.003 * v * cos(86 * u);
        tone = 1.2 + angle;
        size = 10;
        alpha = 0.82;
      } else {
        x = 0.23 * (v - 0.5);
        y = (seed < 3 ? 0.04 + 0.069 * seed : 0.29 + 0.129 * (seed - 3)) + 0.005 * (r - 0.58);
        tone = 1 - abs(2 * v - 1);
        size = 39 + 14 * tone;
        alpha = 0.15 * tone * sqrt(radiusScale);
      }
    }
    data[cursor++] = x;
    data[cursor++] = y;
    data[cursor++] = z;
    data[cursor++] = angle;
    data[cursor++] = kind;
    data[cursor++] = tone;
    data[cursor++] = alpha * alphaScale;
    data[cursor++] = size * radiusScale;
  }
  return cursor;
}
