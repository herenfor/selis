import type { TurnDirection } from "./turnIntent";

export type WheelHitSurface = "reader" | "iframe" | "image-spread" | "motion" | "host";

type TraceEntry = {
  event: "wheel" | "intent" | "target-ready" | "seam-start" | "seam-settle" | "seam-fallback" | "chapter-commit";
  chapter: number;
  target?: number;
  direction?: TurnDirection;
  surface?: WheelHitSurface;
  reason?: string;
};

type Sample = TraceEntry & { time: number };
const CAPACITY = 8192;
let ring: Sample[] = [];
let written = 0;

/** Optional call sites allocate nothing and do not read the clock when disabled. */
export let traceHandoff: ((entry: TraceEntry) => void) | undefined;

export const readerHandoffTrace = {
  start(): void {
    ring = [];
    written = 0;
    traceHandoff = (entry) => {
      ring[written++ % CAPACITY] = { ...entry, time: performance.now() };
    };
  },
  stop(): void { traceHandoff = undefined; },
  snapshot(): readonly Sample[] {
    const first = Math.max(0, written - CAPACITY);
    return Array.from({ length: written - first }, (_, offset) => ring[(first + offset) % CAPACITY]);
  },
};

declare global {
  interface Window { __readerHandoffTrace?: typeof readerHandoffTrace }
}

// CDP: start() before sending wheel input, then snapshot() and stop().
if (typeof window !== "undefined") window.__readerHandoffTrace = readerHandoffTrace;
