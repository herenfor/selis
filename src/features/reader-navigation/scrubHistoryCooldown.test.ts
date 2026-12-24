import { describe, expect, it } from "vitest";
import { createScrubHistoryCooldown, SCRUB_ORIGIN_COOLDOWN_MS } from "./scrubHistoryCooldown";

describe("createScrubHistoryCooldown (#63)", () => {
  it("records origin on the first scrub and suppresses duplicates within 10s", () => {
    const cooldown = createScrubHistoryCooldown(SCRUB_ORIGIN_COOLDOWN_MS);
    expect(cooldown.isActive(1000)).toBe(false);

    // First jump captures pre-jump origin.
    expect(cooldown.recordCommit(1000)).toBe(true);
    expect(cooldown.isActive(1000)).toBe(true);

    // Rapid consecutive adjustments within 10s do not overwrite or stack intermediate positions.
    expect(cooldown.recordCommit(3500)).toBe(false);
    expect(cooldown.recordCommit(9000)).toBe(false);
    // Sliding window: 9000 + 9999 = 18999 is still <= 10s from last scrub.
    expect(cooldown.recordCommit(18999)).toBe(false);
    expect(cooldown.isActive(28999)).toBe(true);

    // After >10s of quiet from the last scrub, a new scrub starts a fresh origin.
    expect(cooldown.isActive(29000)).toBe(false);
    expect(cooldown.recordCommit(29000)).toBe(true);
  });

  it("resets immediately when normal reading or explicit navigation happens", () => {
    const cooldown = createScrubHistoryCooldown(10_000);
    expect(cooldown.recordCommit(1000)).toBe(true);
    expect(cooldown.recordCommit(2000)).toBe(false);

    cooldown.reset();
    expect(cooldown.isActive(2500)).toBe(false);
    expect(cooldown.recordCommit(2500)).toBe(true);
  });
});
