import { beforeEach, describe, expect, it } from "vitest";
import { readFile } from "node:fs/promises";
import {
  applyScreenInsets,
  clampScreenInset,
  DEFAULT_SCREEN_INSETS,
  readScreenInsets,
  resetScreenInsets,
  resetScreenInsetsCache,
  SCREEN_INSET_MAX_PX,
  setScreenInsets,
} from "./screenInsets";

function createMemoryStorage() {
  const map = new Map<string, string>();
  return {
    getItem: (k: string) => map.get(k) ?? null,
    setItem: (k: string, v: string) => { map.set(k, v); },
    removeItem: (k: string) => { map.delete(k); },
    clear: () => map.clear(),
    key: (i: number) => Array.from(map.keys())[i] ?? null,
    get length() { return map.size; },
  } as Storage;
}

describe("screenInsets (#59)", () => {
  beforeEach(() => {
    resetScreenInsetsCache();
    globalThis.localStorage = createMemoryStorage();
  });

  it("defaults to 0/0, clamps values to [0, max], and persists across cache resets", () => {
    expect(readScreenInsets()).toEqual(DEFAULT_SCREEN_INSETS);
    expect(clampScreenInset(-12)).toBe(0);
    expect(clampScreenInset(24.4)).toBe(24);
    expect(clampScreenInset(999)).toBe(SCREEN_INSET_MAX_PX);
    expect(clampScreenInset("bad")).toBe(0);

    const updated = setScreenInsets({ topPx: 20, bottomPx: 36 });
    expect(updated).toEqual({ topPx: 20, bottomPx: 36 });

    resetScreenInsetsCache();
    expect(readScreenInsets()).toEqual({ topPx: 20, bottomPx: 36 });

    resetScreenInsets();
    expect(readScreenInsets()).toEqual(DEFAULT_SCREEN_INSETS);
    expect(localStorage.getItem("epub-reader:screen-insets")).toBeNull();
  });

  it("writes --user-inset-top and --user-inset-bottom to root element style", () => {
    const props = new Map<string, string>();
    const fakeRoot = {
      style: {
        setProperty: (k: string, v: string) => { props.set(k, v); },
      },
    } as unknown as HTMLElement;
    applyScreenInsets({ topPx: 16, bottomPx: 28 }, fakeRoot);
    expect(props.get("--user-inset-top")).toBe("16px");
    expect(props.get("--user-inset-bottom")).toBe("28px");
  });

  it("composes --safe-top and --safe-bottom additively over automatic env(safe-area-inset-*) without double-counting desktop vs mobile", async () => {
    const styles = await readFile(new URL("../styles.css", import.meta.url), "utf8");
    expect(styles).toContain("--safe-top: calc(env(safe-area-inset-top, 0px) + var(--user-inset-top, 0px));");
    expect(styles).toContain("--safe-bottom: calc(env(safe-area-inset-bottom, 0px) + var(--user-inset-bottom, 0px));");
    expect(styles).toMatch(/\.app:not\(\[data-mobile-chrome="true"\]\)\s*\{[^}]*padding-top:\s*var\(--user-inset-top,\s*0px\);[^}]*padding-bottom:\s*var\(--user-inset-bottom,\s*0px\);/);
  });
});
