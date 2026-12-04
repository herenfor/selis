/**
 * Converged paged-reader motion drivers & session contracts (P0-07).
 *
 * All page-turn drivers run strictly on compositor-only `transform: translate3d(...)`
 * + WAAPI without touching global `document.startViewTransition` pseudo-element styles
 * or main-thread `animation.currentTime` scrubbing.
 */
export { CoverPageMotion, type CoverPageMotionOptions } from "./coverPageMotion";
export {
  VelocityTracker,
  computeReleaseVelocity,
  createSpringSettlePlan,
  evaluateSpringProgress,
  highRefreshKeyframeCount,
  DEFAULT_VELOCITY_WINDOW_MS,
  DEFAULT_VELOCITY_IDLE_MS,
  MIN_VELOCITY_SPAN_MS,
  DEFAULT_SPRING_OMEGA,
  DEFAULT_SPRING_MAX_OMEGA,
  DEFAULT_SPRING_REST_PX,
  DEFAULT_SPRING_REST_VELOCITY,
  DEFAULT_SPRING_MIN_MS,
  DEFAULT_SPRING_MAX_MS,
  type VelocitySample,
  type VelocityTrackerOptions,
  type SpringConfig,
  type SpringPlan,
} from "./gesturePhysics";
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
