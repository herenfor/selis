import type { ReaderVisualPreferences } from "./readerVisualPreferences";

const SATURATION_LUMINANCE = [0.213, 0.715, 0.072] as const;
const GRAYSCALE_LUMINANCE = [0.2126, 0.7152, 0.0722] as const;

export const IDENTITY_COLOR_MATRIX: readonly number[] = [
  1, 0, 0, 0, 0,
  0, 1, 0, 0, 0,
  0, 0, 1, 0, 0,
  0, 0, 0, 1, 0,
];

export function formatFilterNumber(value: number): string {
  if (!Number.isFinite(value)) return "0";
  const rounded = Math.round(value * 1_000_000) / 1_000_000;
  return Object.is(rounded, -0) ? "0" : String(rounded);
}

function formatMatrixCoefficient(value: number): string {
  if (!Number.isFinite(value)) return "0";
  // Round to 1e-8 so multi-term dot products preserve < 1e-6 equivalence.
  const rounded = Math.round(value * 100_000_000) / 100_000_000;
  return Object.is(rounded, -0) ? "0" : String(rounded);
}

/** Parse a whitespace/comma-separated 4x5 SVG color matrix string into 20 coefficients. */
export function parseColorMatrix(values: string): number[] | null {
  const trimmed = values.trim();
  if (!trimmed) return null;
  const parts = trimmed.split(/[\s,]+/);
  if (parts.length !== 20) return null;
  const parsed = new Array<number>(20);
  for (let i = 0; i < 20; i += 1) {
    const value = Number(parts[i]);
    if (!Number.isFinite(value)) return null;
    parsed[i] = value;
  }
  return parsed;
}

/** Serialize a 20-coefficient 4x5 SVG color matrix into an attribute string. */
export function formatColorMatrix(matrix: readonly number[]): string {
  if (matrix.length !== 20) {
    throw new Error("color matrix must contain exactly 20 coefficients");
  }
  return matrix.map(formatMatrixCoefficient).join(" ");
}

/**
 * Lift two 4x5 SVG color matrices to 5x5 homogeneous form (bottom row [0,0,0,0,1])
 * and compute exact `out = second * first` (applying `first` then `second`).
 */
export function multiplyColorMatrices(
  second: readonly number[],
  first: readonly number[],
): number[] {
  if (second.length !== 20 || first.length !== 20) {
    throw new Error("color matrix must contain exactly 20 coefficients");
  }
  const out = new Array<number>(20);
  for (let row = 0; row < 4; row += 1) {
    const rowOffset = row * 5;
    for (let col = 0; col < 4; col += 1) {
      let sum = 0;
      for (let k = 0; k < 4; k += 1) {
        sum += second[rowOffset + k] * first[k * 5 + col];
      }
      out[rowOffset + col] = sum;
    }
    let offsetSum = second[rowOffset + 4];
    for (let k = 0; k < 4; k += 1) {
      offsetSum += second[rowOffset + k] * first[k * 5 + 4];
    }
    out[rowOffset + 4] = offsetSum;
  }
  return out;
}

/** Alias for `multiplyColorMatrices(second, first)`. */
export const composeColorMatrices = multiplyColorMatrices;

/**
 * Compose an ordered chain of 4x5 color matrices `[first, second, ...]` into
 * a single equivalent 4x5 matrix.
 */
export function composeColorMatrixChain(
  matrices: readonly (readonly number[])[],
): number[] {
  if (matrices.length === 0) return IDENTITY_COLOR_MATRIX.slice();
  const first = matrices[0];
  if (first.length !== 20) {
    throw new Error("color matrix must contain exactly 20 coefficients");
  }
  let acc = first.slice();
  for (let i = 1; i < matrices.length; i += 1) {
    acc = multiplyColorMatrices(matrices[i], acc);
  }
  return acc;
}

/** Apply a 4x5 SVG color matrix to an `[r, g, b, a]` tuple (unclamped linear algebra). */
export function applyColorMatrixToRgba(
  matrix: readonly number[],
  rgba: readonly [number, number, number, number],
): [number, number, number, number] {
  if (matrix.length !== 20) {
    throw new Error("color matrix must contain exactly 20 coefficients");
  }
  const [r, g, b, a] = rgba;
  return [
    matrix[0] * r + matrix[1] * g + matrix[2] * b + matrix[3] * a + matrix[4],
    matrix[5] * r + matrix[6] * g + matrix[7] * b + matrix[8] * a + matrix[9],
    matrix[10] * r + matrix[11] * g + matrix[12] * b + matrix[13] * a + matrix[14],
    matrix[15] * r + matrix[16] * g + matrix[17] * b + matrix[18] * a + matrix[19],
  ];
}

/** W3C CSS filter saturate() 4x5 matrix coefficients. */
export function saturationColorMatrixValues(saturation: number): number[] {
  const s = saturation;
  const [r, g, b] = SATURATION_LUMINANCE;
  return [
    r * (1 - s) + s, g * (1 - s), b * (1 - s), 0, 0,
    r * (1 - s), g * (1 - s) + s, b * (1 - s), 0, 0,
    r * (1 - s), g * (1 - s), b * (1 - s) + s, 0, 0,
    0, 0, 0, 1, 0,
  ];
}

/** W3C CSS filter grayscale() 4x5 matrix coefficients. */
export function grayscaleColorMatrixValues(grayscale: number): number[] {
  const g = grayscale;
  const [r, gr, b] = GRAYSCALE_LUMINANCE;
  const inverse = 1 - g;
  return [
    inverse + r * g, gr * g, b * g, 0, 0,
    r * g, inverse + gr * g, b * g, 0, 0,
    r * g, gr * g, inverse + b * g, 0, 0,
    0, 0, 0, 1, 0,
  ];
}

/** RGB slope=-1/intercept=1, alpha identity 4x5 matrix coefficients. */
export function invertColorMatrixValues(): number[] {
  return [
    -1, 0, 0, 0, 1,
    0, -1, 0, 0, 1,
    0, 0, -1, 0, 1,
    0, 0, 0, 1, 0,
  ];
}

/**
 * Fuse all active sRGB color stages (`saturation` -> `grayscale` -> `invert`)
 * into at most one 4x5 SVG `<feColorMatrix>` `values` string, or `null` when
 * all sRGB stages are identity.
 */
export function composeSRGBColorMatrix(
  preferences: Pick<ReaderVisualPreferences, "saturation" | "grayscale" | "invert">,
): string | null {
  const chain: number[][] = [];
  if (preferences.saturation !== 1) {
    chain.push(saturationColorMatrixValues(preferences.saturation));
  }
  if (preferences.grayscale > 0) {
    chain.push(grayscaleColorMatrixValues(preferences.grayscale));
  }
  if (preferences.invert) {
    chain.push(invertColorMatrixValues());
  }
  if (chain.length === 0) return null;
  return formatColorMatrix(composeColorMatrixChain(chain));
}

/**
 * Build the native GPU CSS `filter` string for sRGB color stages when no
 * `linearRGB` color-assist matrix and no `sharpen` convolution are active.
 */
export function buildNativeCssFilter(
  preferences: Pick<ReaderVisualPreferences, "saturation" | "grayscale" | "invert"> & {
    enabled?: boolean;
  },
): string {
  if (preferences.enabled === false) return "none";
  const parts: string[] = [];
  if (preferences.saturation !== 1) {
    parts.push(`saturate(${formatFilterNumber(preferences.saturation)})`);
  }
  if (preferences.grayscale > 0) {
    parts.push(`grayscale(${formatFilterNumber(preferences.grayscale)})`);
  }
  if (preferences.invert) {
    parts.push("invert(1)");
  }
  return parts.length > 0 ? parts.join(" ") : "none";
}
