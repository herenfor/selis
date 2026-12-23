import { useLayoutEffect, useMemo } from "react";
import { buildLayoutIdentityKey } from "../features/reader-chrome/settingsUpdatePolicy";
import { navigationPreciseTarget } from "../features/reader-navigation/navigationCommand";
import { traceHandoff, type WheelHitSurface } from "./handoffTrace";
import type { ReaderViewProps } from "./ReaderView";
import { WheelTurnRateLimiter, type TurnDirection } from "./turnIntent";

export function useWheelTurnRateLimiter({ book, server, navigation, settings, userFonts,
  presentationLayout, wheelTurnLimiter }: Pick<ReaderViewProps, "book" | "server" | "navigation" |
    "settings" | "userFonts" | "presentationLayout" | "wheelTurnLimiter">): WheelTurnRateLimiter {
  const limiter = useMemo(() => wheelTurnLimiter ?? new WheelTurnRateLimiter(), [wheelTurnLimiter]);
  const layout = wheelTurnLimiter ? undefined : presentationLayout ?? buildLayoutIdentityKey(0, 0, settings, userFonts);
  const explicitEpoch = navigation.explicitEpoch;
  const requestId = navigationPreciseTarget(navigation)?.requestId;
  useLayoutEffect(() => {
    if (!wheelTurnLimiter) limiter.reset();
  }, [limiter, wheelTurnLimiter, book, server, explicitEpoch, requestId, layout]);
  return limiter;
}

export function allowPagedWheelTurn(limiter: WheelTurnRateLimiter, direction: TurnDirection, chapter: number,
  surface: WheelHitSurface): boolean {
  if (limiter.allow(direction)) return true;
  traceHandoff?.({ event: "wheel", chapter, surface, direction, reason: "rate-limited" });
  return false;
}
