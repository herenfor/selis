/**
 * Converged paged-reader motion drivers & session contracts (P0-07).
 *
 * All page-turn drivers run strictly on compositor-only `transform: translate3d(...)`
 * + WAAPI without touching global `document.startViewTransition` pseudo-element styles
 * or main-thread `animation.currentTime` scrubbing.
 */
export { CoverPageMotion, type CoverPageMotionOptions } from "./coverPageMotion";
export {
  TransformPageMotion,
  type MotionCompanion,
  type PageMotionSurfaceDriver,
  type TransformMotionLayout,
} from "../../render/transformPageMotion";
export {
  PageMotionSession,
  desktopSettlePlan,
  settlePlan,
  settleProgress,
  type Direction,
  type InterruptResult,
  type MotionSample,
  type PageMotionDriver,
  type SettlePlan,
} from "../../render/pageMotion";
