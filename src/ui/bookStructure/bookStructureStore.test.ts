import { describe, expect, it } from "vitest";
import {
  bookWarningStorageKey,
  dismissBookWarning,
  isBookWarningDismissed,
  type WarningStorage,
} from "./bookStructureStore";

function memoryStorage(): WarningStorage & { data: Map<string, string> } {
  const data = new Map<string, string>();
  return {
    data,
    getItem: (key) => data.get(key) ?? null,
    setItem: (key, value) => {
      data.set(key, value);
    },
  };
}

describe("book structure warning dismissal", () => {
  it("keys the choice by book identity under one prefix", () => {
    expect(bookWarningStorageKey("abc123")).toBe("epub-reader:epub-warning-dismissed:abc123");
  });

  it("remembers a per-book dismissal", () => {
    const storage = memoryStorage();
    expect(isBookWarningDismissed(storage, "book-a")).toBe(false);
    dismissBookWarning(storage, "book-a");
    expect(isBookWarningDismissed(storage, "book-a")).toBe(true);
    expect(isBookWarningDismissed(storage, "book-b")).toBe(false);
    expect(storage.data.get(bookWarningStorageKey("book-a"))).toBe("1");
  });

  it("treats a missing identity as not dismissed and writes nothing", () => {
    const storage = memoryStorage();
    expect(isBookWarningDismissed(storage, null)).toBe(false);
    dismissBookWarning(storage, null);
    dismissBookWarning(storage, "");
    expect(storage.data.size).toBe(0);
  });
});
