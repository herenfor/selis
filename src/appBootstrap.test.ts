import { createElement, type ReactNode } from "react";
import { beforeEach, describe, expect, it, vi } from "vitest";
import { APP_EDITION } from "./config/edition";
import { clearAppBuildSession, getAppBuildSession } from "./config/appBuildSession";
import { bootstrapApp, type AppBootstrapDependencies } from "./appBootstrap";
import { createReactDomHarness } from "./test/reactDomHarness";
import { emptyOrganization } from "./ui/libraryOrganization";
import * as shelf from "./ui/shelf";

const root = {} as HTMLElement;
const buildInfo = {
  version: "0.4.18",
  edition: APP_EDITION,
  protocolVersion: 1 as const,
  target: "x86_64-pc-windows-msvc",
  profile: "test",
  debug: true,
};

function dependencies(overrides: Partial<AppBootstrapDependencies> = {}): AppBootstrapDependencies {
  return {
    isNativeHost: () => false,
    readBuildInfo: async () => buildInfo,
    loadApp: async () => ({ default: () => null }),
    mountApp: () => undefined,
    mountFailure: () => undefined,
    ...overrides,
  };
}

describe("application bootstrap", () => {
  beforeEach(() => {
    clearAppBuildSession();
  });

  it("skips IPC in browser mode and loads App", async () => {
    let reads = 0;
    let loads = 0;
    let mounts = 0;
    const result = await bootstrapApp(root, dependencies({
      readBuildInfo: async () => { reads++; return buildInfo; },
      loadApp: async () => { loads++; return { default: () => null }; },
      mountApp: () => { mounts++; },
    }));
    expect(result).toBe("mounted");
    expect(reads).toBe(0);
    expect(loads).toBe(1);
    expect(mounts).toBe(1);
    expect(getAppBuildSession()).toMatchObject({
      source: "browser",
      edition: APP_EDITION,
    });
  });

  it("fails closed before importing App on a desktop mismatch", async () => {
    let loads = 0;
    let failures = 0;
    const result = await bootstrapApp(root, dependencies({
      isNativeHost: () => true,
      readBuildInfo: async () => ({ ...buildInfo, edition: APP_EDITION === "core" ? "ai" : "core" }),
      loadApp: async () => { loads++; return { default: () => null }; },
      mountFailure: () => { failures++; },
    }));
    expect(result).toBe("failed");
    expect(loads).toBe(0);
    expect(failures).toBe(1);
    expect(getAppBuildSession()).toBeNull();
  });

  it("fails closed before importing App when the handshake rejects", async () => {
    let loads = 0;
    let failures = 0;
    const result = await bootstrapApp(root, dependencies({
      isNativeHost: () => true,
      readBuildInfo: async () => { throw new Error("IPC unavailable"); },
      loadApp: async () => { loads++; return { default: () => null }; },
      mountFailure: () => { failures++; },
    }));
    expect(result).toBe("failed");
    expect(loads).toBe(0);
    expect(failures).toBe(1);
    expect(getAppBuildSession()).toBeNull();
  });

  it("keeps the App module import behind the bootstrap boundary", async () => {
    const { readFile } = await import("node:fs/promises");
    const main = await readFile(new URL("./main.tsx", import.meta.url), "utf8");
    expect(main).toContain("bootstrapApp(root)");
    expect(main).not.toContain('from "./App"');
  });

  it("mounts the real App, opens a local book and returns to the loaded shelf", async () => {
    const dom = createReactDomHarness({ animationFrames: true, frames: true, resizeObserver: true, matchMedia: () => false });
    const settings = new Map<string, string>();
    vi.stubGlobal("localStorage", {
      getItem: (key: string) => settings.get(key) ?? null,
      setItem: (key: string, value: string) => settings.set(key, value),
      removeItem: (key: string) => settings.delete(key),
    });
    const bytes = new TextEncoder().encode("A small book for the browser shelf.\n\nIts second paragraph.");
    const book: shelf.ShelfEntry = {
      id: "local", contentHash: "a".repeat(64), title: "Local book", creator: "Reader",
      fileName: "Local book.txt", fileSize: bytes.length, coverMime: "", addedAtMs: 1,
      lastReadAtMs: 0, spineIndex: 0, page: 0, progressPct: 0, anchorIndex: null, anchorRatio: null, isNew: false,
    };
    const readBook = vi.fn(async () => bytes);
    const store: Partial<shelf.ShelfStore> = {
      list: async () => [book], getOrganization: async () => emptyOrganization(), readBook,
      readThumbnail: async () => null, readCover: async () => null, updateProgress: async () => book,
    };
    const activate = vi.spyOn(shelf, "activatePortableShelfState").mockResolvedValue({ status: "fresh", books: 1, annotations: 0 });
    shelf.setScopedShelfStore(store as shelf.ShelfStore);
    try {
      let app: ReactNode;
      expect(await bootstrapApp(dom.container, {
        mountApp: (_root, App) => { app = createElement(App, { savedSettings: {} }); },
      })).toBe("mounted");
      await dom.render(app);
      const card = () => dom.container.querySelector('[data-book-id="local"] .shelf-card-primary');
      expect(card()?.getAttribute("aria-label")).toBe("Local book");
      await dom.click(card()!);
      expect(readBook).toHaveBeenCalledWith("local");
      const back = dom.container.querySelector(".titlebar-back-btn");
      expect(back, dom.container.textContent ?? "").not.toBeNull();
      expect(dom.container.querySelector(".reader iframe")).not.toBeNull();
      await dom.click(back!);
      expect(dom.container.querySelector(".titlebar-back-btn")).toBeNull();
      expect(card()).not.toBeNull();
    } finally {
      await dom.dispose();
      shelf.setScopedShelfStore(null);
      activate.mockRestore();
      clearAppBuildSession();
    }
  });
});
