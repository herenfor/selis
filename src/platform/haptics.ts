/**
 * Cross-platform tactile haptics bridge.
 *
 * Keeps native invocation, platform gating, cooldown throttling, and the future
 * app-level toggle completely isolated from UI/business modules.
 *
 * - Android native (Tauri): routes to `haptics_impact` (`View.performHapticFeedback`).
 * - Desktop (Windows/Linux/macOS): no-op.
 * - Future iOS (Tauri): enable in `isNativeHapticsPlatform()` and implement the
 *   Rust `#[cfg(target_os = "ios")]` branch in `src-tauri/src/haptics.rs`.
 */
import { invoke } from "@tauri-apps/api/core";
import { APP_PLATFORM } from "../config/appPlatform";

export type HapticStyle = "light" | "confirm" | "selection";

export interface HapticsDriver {
  readonly isSupported: () => boolean;
  readonly impact: (style: HapticStyle) => void;
}

const MIN_INTERVAL_MS = 40;
const WEB_SELECTION_VIBRATE_MS = 15;

let hapticsEnabled = true;
let lastImpactAt = -Infinity;
let driverOverride: HapticsDriver | null = null;

function isTauriRuntime(): boolean {
  return typeof window !== "undefined" && "__TAURI_INTERNALS__" in window;
}

function isNativeHapticsPlatform(): boolean {
  return APP_PLATFORM === "android" && isTauriRuntime();
}

const defaultDriver: HapticsDriver = {
  isSupported: isNativeHapticsPlatform,
  impact(style: HapticStyle): void {
    if (isNativeHapticsPlatform()) {
      void invoke("haptics_impact", { style }).catch(() => undefined);
      return;
    }
    // Preserve touch-web long-press pickup feedback outside Tauri without scattering navigator.vibrate calls.
    if (style === "selection" && typeof navigator !== "undefined") {
      try {
        navigator.vibrate?.(WEB_SELECTION_VIBRATE_MS);
      } catch {
        /* unsupported */
      }
    }
  },
};

function activeDriver(): HapticsDriver {
  return driverOverride ?? defaultDriver;
}

export function isHapticsSupported(): boolean {
  return activeDriver().isSupported();
}

export function isHapticsEnabled(): boolean {
  return hapticsEnabled;
}

/** Reserved central switch so a future Settings toggle controls every haptic trigger in one place. */
export function setHapticsEnabled(enabled: boolean): void {
  hapticsEnabled = enabled;
}

/** Test / platform injection hook; pass `null` to restore the default runtime driver. */
export function setHapticsDriverForTest(driver: HapticsDriver | null): void {
  driverOverride = driver;
  lastImpactAt = -Infinity;
}

export function triggerHaptic(style: HapticStyle = "light", now = performance.now()): void {
  if (!hapticsEnabled) return;
  const driver = activeDriver();
  if (!driver.isSupported() && !(driver === defaultDriver && style === "selection")) return;
  if (now - lastImpactAt < MIN_INTERVAL_MS) return;
  lastImpactAt = now;
  driver.impact(style);
}

/** Crisp subtle tactile click for outcome-bearing actions (e.g. delete). */
export function lightImpact(): void {
  triggerHaptic("light");
}

/** Outcome confirmation tap (e.g. saved to gallery, confirmed destructive action). */
export function confirmImpact(): void {
  triggerHaptic("confirm");
}

/** Selection / touch long-press pickup feedback. */
export function selectionImpact(): void {
  triggerHaptic("selection");
}
