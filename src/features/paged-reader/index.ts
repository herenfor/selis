/**
 * Converged paged-reader motion drivers & session contracts (P0-07).
 *
 * Compositor drivers and the single-leaf WebGL overlay share one motion session.
 */
export { CoverPageMotion, type CoverPageMotionOptions } from "../../render/coverPageMotion";
export { BookFlipPageMotion, type BookFlipPageMotionOptions } from "../../render/bookFlipPageMotion";
export { CurlPageMotion, type CurlPageMotionOptions } from "../../render/curlPageMotion";
export type { SnapshotProvider } from "../../render/readerViewportSnapshot";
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
} from "../../render/gesturePhysics";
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
