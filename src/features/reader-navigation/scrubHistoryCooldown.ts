/**
 * Cooldown window for progress-bar scrubber origin capture (Issue #63).
 *
 * When a reader drags or taps the progress bar several times in quick
 * succession while hunting for a passage, only the first jump records the
 * pre-jump origin onto navigation history. Subsequent scrubber commits within
 * `cooldownMs` (default 10s) refresh the timer without overwriting or stacking
 * intermediate points. Once more than `cooldownMs` elapses — or the user
 * resumes normal reading / triggers another navigation — the window resets so
 * the next scrubber jump records a fresh origin.
 */
export const SCRUB_ORIGIN_COOLDOWN_MS = 10_000;

export interface ScrubHistoryCooldown {
  /**
   * Call when committing a progress-bar seek.
   * Returns `true` when the caller should push the pre-jump position to history
   * (fresh scrub session), or `false` when still inside the cooldown window.
   */
  recordCommit(nowMs?: number): boolean;
  /** True while a scrub origin session is currently active within cooldown. */
  isActive(nowMs?: number): boolean;
  /** End the cooldown immediately (normal page turn, TOC/bookmark/return jump, book change). */
  reset(): void;
}

export function createScrubHistoryCooldown(
  cooldownMs: number = SCRUB_ORIGIN_COOLDOWN_MS,
): ScrubHistoryCooldown {
  let lastCommitAt: number | null = null;

  return {
    recordCommit(nowMs: number = Date.now()): boolean {
      const fresh = lastCommitAt === null || nowMs - lastCommitAt > cooldownMs;
      lastCommitAt = nowMs;
      return fresh;
    },
    isActive(nowMs: number = Date.now()): boolean {
      return lastCommitAt !== null && nowMs - lastCommitAt <= cooldownMs;
    },
    reset(): void {
      lastCommitAt = null;
    },
  };
}
