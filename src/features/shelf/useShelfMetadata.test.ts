import { createElement, useRef } from "react";
import { afterEach, expect, it, vi } from "vitest";
import { createReactDomHarness } from "../../test/reactDomHarness";
import { libraryReadSucceeded } from "../../ui/libraryLoad";
import { getShelfStore, type ShelfEntry, type ShelfStore } from "../../ui/shelf";
import { bookCatalogStore, type BookCatalog } from "../../ui/shelf/bookCatalogStore";
import { enterShelfSpace, leaveShelfSpace, SHELF_SPACES } from "../../ui/shelfSpaces";
import { useShelfContentHashes, useShelfEntriesState } from "../../ui/useShelfLibrary";
import { useShelfMetadata } from "./useShelfMetadata";

const old = { id: "legacy", contentHash: "a", progressPct: 50 } as ShelfEntry;
const richMeta = { creators: [{ name: "Author" }] };
const updated = { a: { metaVersion: 1, tags: ["old"], richMeta, readingStatus: "shelved" as const } };

async function setup() {
  vi.useFakeTimers();
  const dom = createReactDomHarness();
  const scan = vi.spyOn(bookCatalogStore, "refreshMetadata").mockResolvedValue(updated);
  function useHost() {
    const state = useShelfEntriesState();
    const entries = useRef(state.shelfEntries);
    entries.current = state.shelfEntries;
    const { entryByContentHashRef: byHash } = useShelfContentHashes(state.shelfEntries);
    const refresh = useShelfMetadata(state, entries, byHash);
    return { state, entries, byHash, refresh };
  }
  let host!: ReturnType<typeof useHost>;
  function Host() { host = useHost(); return null; }
  await dom.render(createElement(Host));
  const advance = (ms: number) => dom.run(async () => { await vi.advanceTimersByTimeAsync(ms); });
  const load = () => dom.run(() => {
    host.state.setLibraryLoad(libraryReadSucceeded());
    host.state.setShelfEntries([old]);
  });
  return { dom, scan, advance, load, current: () => host };
}

afterEach(async () => {
  await leaveShelfSpace();
  vi.restoreAllMocks();
  vi.useRealTimers();
});

it("waits for a non-empty ready shelf, scans once, and explicitly refreshes single books or the entire library", async () => {
  const { dom, scan, advance, load, current } = await setup();
  try {
    await advance(700);
    await load();
    await advance(599);
    expect(scan).not.toHaveBeenCalled();
    await advance(1);
    expect(scan).toHaveBeenCalledWith(undefined, true, getShelfStore());
    const entry = current().state.shelfEntries[0];
    expect(entry).toEqual({ ...old, richMeta, tags: ["old"], readingStatus: "shelved" });
    expect(current().entries.current[0]).toBe(entry);
    expect(current().byHash.current.get("a")).toBe(entry);
    await load();
    await advance(1000);
    expect(scan).toHaveBeenCalledTimes(1);
    await dom.run(async () => { expect(await current().refresh(["a"])).toBe(1); });
    expect(scan).toHaveBeenLastCalledWith(["a"], false, getShelfStore());
    await dom.run(async () => { expect(await current().refresh()).toBe(1); });
    expect(scan).toHaveBeenLastCalledWith(undefined, false, getShelfStore());
  } finally { await dom.dispose(); }
});

it("discards late scans and manual results across space changes, and late scans on unmount", async () => {
  const { dom, scan, advance, load, current } = await setup();
  let finish!: (catalog: BookCatalog) => void;
  scan.mockReturnValue(new Promise(resolve => { finish = resolve; }));
  try {
    await load();
    await advance(600);
    const manual = current().refresh(["a"]);
    const store = { privateSessionId: "session" } as ShelfStore;
    await dom.run(() => enterShelfSpace({ token: "session", store, space: SHELF_SPACES.private, close: async () => {} }));
    await dom.run(async () => { finish(updated); expect(await manual).toBe(0); });
    expect(current().entries.current).toEqual([old]);
    scan.mockReturnValue(new Promise(resolve => { finish = resolve; }));
    await advance(600);
    expect(scan).toHaveBeenLastCalledWith(undefined, true, store);
    await dom.render(null);
    await dom.run(() => finish(updated));
    expect(current().entries.current).toEqual([old]);
  } finally { await dom.dispose(); }
});
