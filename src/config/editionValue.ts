/**
 * Core is the only supported edition. Build entry points still pass
 * `VITE_EDITION=core`; the value is validated so a stale or mistyped edition
 * fails the build instead of silently producing a mislabeled bundle.
 */
export type AppEdition = "core";

/** User-facing product name. */
export const APP_PRODUCT_NAME = "SeLis";

export function normalizeAppEdition(value: string | undefined): AppEdition {
  if (value === undefined) return "core";
  const normalized = value.trim().toLowerCase();
  if (normalized === "core") return normalized;
  throw new Error(`Invalid VITE_EDITION: ${value}. Expected core.`);
}
