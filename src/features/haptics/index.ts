/**
 * Standalone cross-platform haptics feature entry point.
 *
 * All haptic triggers, declarative DOM wiring, and future user preferences live
 * under `src/features/haptics/` + `src/platform/haptics.ts` + `src-tauri/src/haptics.rs`,
 * keeping tactile feedback cleanly isolated from reader/shelf business logic.
 */
export {
  confirmImpact,
  isHapticsEnabled,
  isHapticsSupported,
  lightImpact,
  selectionImpact,
  setHapticsEnabled,
  triggerHaptic,
  type HapticStyle,
} from "../../platform/haptics";
export {
  HAPTIC_ATTR,
  installDomHaptics,
  parseHapticStyle,
  type DomHapticsOptions,
  type DomHapticsTarget,
} from "./domHaptics";
