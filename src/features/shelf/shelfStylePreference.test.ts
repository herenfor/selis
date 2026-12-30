import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import {
  SHELF_SIDEBAR_OPEN_KEY,
  SHELF_STYLE_MODE_KEY,
  normalizeShelfStyleMode,
  readShelfSidebarOpen,
  readShelfStyleMode,
  subscribeShelfStyleMode,
  writeShelfSidebarOpen,
  writeShelfStyleMode,
  type ShelfStyleMode,
} from "./shelfStylePreference";

function createMemoryStorage() {
  const store = new Map<string, string>();
  return {
    store,
    getItem(key: string): string | null {
      return store.has(key) ? store.get(key)! : null;
    },
    setItem(key: string, value: string): void {
      store.set(key, String(value));
    },
    removeItem(key: string): void {
      store.delete(key);
    },
    clear(): void {
      store.clear();
    },
    key(index: number): string | null {
      return [...store.keys()][index] ?? null;
    },
    get length(): number {
      return store.size;
    },
  };
}

describe("shelfStylePreference", () => {
  let storage: ReturnType<typeof createMemoryStorage>;

  beforeEach(() => {
    storage = createMemoryStorage();
    vi.stubGlobal("localStorage", storage);
  });

  afterEach(() => {
    vi.unstubAllGlobals();
    vi.restoreAllMocks();
  });

  it("returns default values when storage is empty", () => {
    expect(readShelfStyleMode()).toBe("gallery");
    expect(readShelfSidebarOpen()).toBe(true);
  });

  it("reads and writes ShelfStyleMode values reliably", () => {
    writeShelfStyleMode("ledge");
    expect(storage.getItem(SHELF_STYLE_MODE_KEY)).toBe("ledge");
    expect(readShelfStyleMode()).toBe("ledge");

    writeShelfStyleMode("gallery");
    expect(storage.getItem(SHELF_STYLE_MODE_KEY)).toBe("gallery");
    expect(readShelfStyleMode()).toBe("gallery");
  });

  it("reads and writes sidebar open preference reliably", () => {
    writeShelfSidebarOpen(false);
    expect(storage.getItem(SHELF_SIDEBAR_OPEN_KEY)).toBe("false");
    expect(readShelfSidebarOpen()).toBe(false);

    writeShelfSidebarOpen(true);
    expect(storage.getItem(SHELF_SIDEBAR_OPEN_KEY)).toBe("true");
    expect(readShelfSidebarOpen()).toBe(true);
  });

  it("falls back to defaults for invalid or corrupted stored values", () => {
    storage.setItem(SHELF_STYLE_MODE_KEY, "glass-floating");
    expect(readShelfStyleMode()).toBe("gallery");

    storage.setItem(SHELF_STYLE_MODE_KEY, "");
    expect(readShelfStyleMode()).toBe("gallery");
    expect(normalizeShelfStyleMode(null)).toBe("gallery");
    expect(normalizeShelfStyleMode(42)).toBe("gallery");
    expect(normalizeShelfStyleMode("ledge")).toBe("ledge");
    expect(normalizeShelfStyleMode("gallery")).toBe("gallery");

    storage.setItem(SHELF_SIDEBAR_OPEN_KEY, "not-a-bool");
    expect(readShelfSidebarOpen()).toBe(true);

    storage.setItem(SHELF_SIDEBAR_OPEN_KEY, "");
    expect(readShelfSidebarOpen()).toBe(true);
  });

  it("falls back gracefully when localStorage throws", () => {
    vi.stubGlobal("localStorage", {
      getItem() {
        throw new Error("Storage blocked");
      },
      setItem() {
        throw new Error("Storage blocked");
      },
      removeItem() {
        throw new Error("Storage blocked");
      },
    });

    expect(readShelfStyleMode()).toBe("gallery");
    expect(readShelfSidebarOpen()).toBe(true);
    expect(() => writeShelfStyleMode("ledge")).not.toThrow();
    expect(() => writeShelfSidebarOpen(false)).not.toThrow();
  });

  it("notifies active subscribers on writeShelfStyleMode and stops after unsubscribe", () => {
    const receivedA: ShelfStyleMode[] = [];
    const receivedB: ShelfStyleMode[] = [];

    const unsubA = subscribeShelfStyleMode((mode) => receivedA.push(mode));
    const unsubB = subscribeShelfStyleMode((mode) => receivedB.push(mode));

    writeShelfStyleMode("gallery");
    expect(receivedA).toEqual(["gallery"]);
    expect(receivedB).toEqual(["gallery"]);

    unsubA();
    writeShelfStyleMode("ledge");
    expect(receivedA).toEqual(["gallery"]);
    expect(receivedB).toEqual(["gallery", "ledge"]);

    // Unsubscribing twice is safe and idempotent.
    expect(() => unsubA()).not.toThrow();
    unsubB();

    writeShelfStyleMode("gallery");
    expect(receivedB).toEqual(["gallery", "ledge"]);
  });
});
