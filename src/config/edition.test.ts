import { describe, expect, it } from "vitest";
import { APP_EDITION, normalizeAppEdition } from "./edition";

describe("application edition", () => {
  it("accepts core and defaults to core when unset", () => {
    expect(normalizeAppEdition("core")).toBe("core");
    expect(normalizeAppEdition(" CORE ")).toBe("core");
    expect(normalizeAppEdition(undefined)).toBe("core");
  });

  it("rejects invalid explicit editions instead of silently selecting core", () => {
    expect(() => normalizeAppEdition("")).toThrow(/Expected core/);
    expect(() => normalizeAppEdition("ai")).toThrow(/Expected core/);
    expect(() => normalizeAppEdition("preview")).toThrow(/Expected core/);
  });

  it("is injected as a compile-time edition constant", () => {
    expect(APP_EDITION).toBe("core");
  });
});
