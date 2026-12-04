import { useLayoutEffect, useMemo } from "react";
import { buildLayoutIdentityKey } from "../features/reader-chrome/settingsUpdatePolicy";
import { traceHandoff, type WheelHitSurface } from "./handoffTrace";
import type { ReaderViewProps } from "./ReaderView";
import { WheelTurnRateLimiter, type TurnDirection } from "./turnIntent";

export function useWheelTurnRateLimiter({ book, server, anchorNonce, preciseTarget, settings, userFonts,
  presentationLayout, wheelTurnLimiter }: Pick<ReaderViewProps, "book" | "server" | "anchorNonce" | "preciseTarget" |
    "settings" | "userFonts" | "presentationLayout" | "wheelTurnLimiter">): WheelTurnRateLimiter {
  const limiter = useMemo(() => wheelTurnLimiter ?? new WheelTurnRateLimiter(), [wheelTurnLimiter]);
  const layout = wheelTurnLimiter ? undefined : presentationLayout ?? buildLayoutIdentityKey(0, 0, settings, userFonts);
  const requestId = preciseTarget?.requestId;
  useLayoutEffect(() => {
    if (!wheelTurnLimiter) limiter.reset();
  }, [limiter, wheelTurnLimiter, book, server, anchorNonce, requestId, layout]);
  return limiter;
}

export function allowPagedWheelTurn(limiter: WheelTurnRateLimiter, direction: TurnDirection, chapter: number,
  surface: WheelHitSurface): boolean {
  if (limiter.allow(direction)) return true;
  traceHandoff?.({ event: "wheel", chapter, surface, direction, reason: "rate-limited" });
  return false;
}
