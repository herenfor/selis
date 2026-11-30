import { describe, expect, it } from "vitest";
import { shouldAutoOpenBookWarning, type BookWarningTrigger } from "./bookStructureTrigger";

function trigger(overrides: Partial<BookWarningTrigger> = {}): BookWarningTrigger {
  return {
    view: "reader",
    ready: true,
    displayedOnce: true,
    openingVisible: false,
    restoreSettled: true,
    shelfBusy: false,
    shelfReturning: false,
    foregroundKind: "none",
    bookKey: "book-key",
    hasMajor: true,
    dismissed: false,
    shown: false,
    ...overrides,
  };
}

describe("book structure warning trigger", () => {
  it("opens only after the first page is displayed and the opening transition is over", () => {
    expect(shouldAutoOpenBookWarning(trigger())).toBe("open");
    expect(shouldAutoOpenBookWarning(trigger({ view: "shelf" }))).toBe("wait");
    expect(shouldAutoOpenBookWarning(trigger({ ready: false }))).toBe("wait");
    expect(shouldAutoOpenBookWarning(trigger({ displayedOnce: false }))).toBe("wait");
    expect(shouldAutoOpenBookWarning(trigger({ openingVisible: true }))).toBe("wait");
    expect(shouldAutoOpenBookWarning(trigger({ restoreSettled: false }))).toBe("wait");
  });

  it("waits through saving and the return-to-shelf transition", () => {
    expect(shouldAutoOpenBookWarning(trigger({ shelfBusy: true }))).toBe("wait");
    expect(shouldAutoOpenBookWarning(trigger({ shelfReturning: true }))).toBe("wait");
  });

  it("never opens for minor-only books, dismissed books or an already-shown session", () => {
    expect(shouldAutoOpenBookWarning(trigger({ hasMajor: false }))).toBe("wait");
    expect(shouldAutoOpenBookWarning(trigger({ dismissed: true }))).toBe("wait");
    expect(shouldAutoOpenBookWarning(trigger({ shown: true }))).toBe("wait");
    expect(shouldAutoOpenBookWarning(trigger({ bookKey: "" }))).toBe("wait");
  });

  it("skips for this session when the user already has a panel open", () => {
    expect(shouldAutoOpenBookWarning(trigger({ foregroundKind: "panel" }))).toBe("skip-busy");
    expect(shouldAutoOpenBookWarning(trigger({ foregroundKind: "modal" }))).toBe("skip-busy");
    expect(shouldAutoOpenBookWarning(trigger({ foregroundKind: "transient" }))).toBe("skip-busy");
  });
});
