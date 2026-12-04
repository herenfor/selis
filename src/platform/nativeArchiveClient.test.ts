import { describe, expect, it, vi } from "vitest";
import { createNativeArchiveClient, type ArchiveInvoke } from "./nativeArchiveClient";

const CHUNK = 512 * 1024;
const HASH = "a".repeat(64);

describe("native Android archive client", () => {
  it("pages the directory and reads one bounded chunk per native call", async () => {
    const data = new Uint8Array(CHUNK + 7).map((_, index) => index % 251);
    const invoke = vi.fn(async (command: string, args: Record<string, unknown>) => {
      if (command === "linked_library_archive_open") {
        return { protocolVersion: 1, sessionId: "session-1", entryCount: 1, chunkBytes: CHUNK };
      }
      if (command === "linked_library_archive_directory") {
        expect(args.start).toBe(0);
        return {
          entries: [{ entryIndex: 3, name: "chapter.xhtml", compressedBytes: data.length, expandedBytes: data.length }],
          next: null,
        };
      }
      if (command === "linked_library_archive_read") {
        const offset = args.offset as number;
        const length = Math.min(CHUNK, data.length - offset);
        return data.slice(offset, offset + length).buffer;
      }
      if (command === "linked_library_archive_close") return undefined;
      throw new Error(`unexpected command ${command}`);
    });

    const archive = await createNativeArchiveClient(HASH, invoke as unknown as ArchiveInvoke);
    const result = await archive.extract(["chapter.xhtml"]);
    expect([...result.get("chapter.xhtml")!]).toEqual([...data]);
    const readCalls = invoke.mock.calls.filter(([command]) => command === "linked_library_archive_read");
    expect(readCalls.map(([, args]) => args.offset)).toEqual([0, CHUNK]);
    archive.close();
    expect(invoke).toHaveBeenCalledWith("linked_library_archive_close", { sessionId: "session-1" });
  });

  it.each([true, false])("opens bounded compact directories with paged fallback (%s)", async packed => {
    const rows = [[0, "巻/1.jpg", 10, 10], [2, "巻/2.jpg", 17, 17]];
    const invoke = vi.fn(async (command: string) => {
      switch (command) {
        case "linked_library_archive_open":
          return { protocolVersion: 1, sessionId: "packed", entryCount: rows.length, chunkBytes: CHUNK, compactDirectory: true };
        case "linked_library_archive_compact_directory":
          return packed
            ? new Response(new Blob([JSON.stringify(rows)]).stream().pipeThrough(new CompressionStream("deflate"))).arrayBuffer()
            : new ArrayBuffer(0);
        case "linked_library_archive_directory":
          return { entries: rows.map(([entryIndex, name, compressedBytes, expandedBytes]) => ({
            entryIndex, name, compressedBytes, expandedBytes,
          })), next: null };
        default: throw new Error(command);
      }
    });
    const archive = await createNativeArchiveClient(HASH, invoke as unknown as ArchiveInvoke);
    expect([...archive.directory.keys()]).toEqual(["巻/1.jpg", "巻/2.jpg"]);
    expect(invoke.mock.calls.some(([command]) => command === "linked_library_archive_directory")).toBe(!packed);
  });

  it("abandons stale reads at a chunk boundary without closing the session", async () => {
    const active = new AbortController();
    const queued = new AbortController();
    const invoke = vi.fn(async (command: string, args: Record<string, unknown>) => {
      switch (command) {
        case "linked_library_archive_open":
          return { protocolVersion: 1, sessionId: "session-3", entryCount: 3, chunkBytes: CHUNK };
        case "linked_library_archive_directory":
          return {
            entries: ["old", "queued", "visible"].map((name, entryIndex) => ({
              entryIndex, name, compressedBytes: CHUNK + 1, expandedBytes: CHUNK + 1,
            })),
            next: null,
          };
        case "linked_library_archive_read":
          if (args.entryIndex === 0) {
            active.abort();
            queued.abort();
          }
          return new ArrayBuffer(args.offset === 0 ? CHUNK : 1);
        default:
          throw new Error(`unexpected command ${command}`);
      }
    });
    const archive = await createNativeArchiveClient(HASH, invoke as unknown as ArchiveInvoke);
    const results = await Promise.allSettled([
      archive.extract(["old"], active.signal),
      archive.extract(["queued"], queued.signal),
      archive.extract(["visible"]),
    ]);
    expect(results.slice(0, 2)).toMatchObject([
      { status: "rejected", reason: { name: "AbortError" } },
      { status: "rejected", reason: { name: "AbortError" } },
    ]);
    expect(results[2]).toMatchObject({ status: "fulfilled" });
    expect(invoke.mock.calls.filter(([command]) => command === "linked_library_archive_read")
      .map(([, args]) => [args.entryIndex, args.offset])).toEqual([[0, 0], [2, 0], [2, CHUNK]]);
    expect(invoke.mock.calls.some(([command]) => command === "linked_library_archive_close")).toBe(false);
  });

  it("rejects when the directory cursor does not match", async () => {
    const invoke = vi.fn(async (command: string) => {
      if (command === "linked_library_archive_open") {
        return { protocolVersion: 1, sessionId: "session-2", entryCount: 2, chunkBytes: CHUNK };
      }
      if (command === "linked_library_archive_directory") {
        return { entries: [], next: 1 };
      }
      return undefined;
    });
    await expect(
      createNativeArchiveClient(HASH, invoke as unknown as ArchiveInvoke),
    ).rejects.toThrow(/游标错误|目录不完整/);
  });

  it("exposes session-scoped selis protocol URLs only when protocolOrigin is supplied and revokes on close", async () => {
    const invoke = vi.fn(async (command: string) => {
      if (command === "linked_library_archive_open") {
        return { protocolVersion: 1, sessionId: "session-proto", entryCount: 1, chunkBytes: CHUNK };
      }
      if (command === "linked_library_archive_directory") {
        return {
          entries: [{ entryIndex: 5, name: "OEBPS/Images/pic.webp", compressedBytes: 10, expandedBytes: 10 }],
          next: null,
        };
      }
      return undefined;
    });

    const withoutProtocol = await createNativeArchiveClient(HASH, invoke as unknown as ArchiveInvoke);
    expect(withoutProtocol.protocolScopePrefix).toBeUndefined();
    expect(withoutProtocol.protocolUrlFor?.("OEBPS/Images/pic.webp")).toBeUndefined();
    withoutProtocol.close();

    const withProtocol = await createNativeArchiveClient(
      HASH,
      invoke as unknown as ArchiveInvoke,
      undefined,
      undefined,
      true,
      "http://selis.localhost",
    );
    expect(withProtocol.protocolScopePrefix).toBe("http://selis.localhost/archive/session-proto/");
    expect(withProtocol.protocolUrlFor?.("OEBPS/Images/pic.webp")).toBe(
      "http://selis.localhost/archive/session-proto/i/5/pic.webp",
    );
    expect(withProtocol.protocolUrlFor?.("OEBPS/Images/missing.webp")).toBeUndefined();
    withProtocol.close();
    expect(withProtocol.protocolUrlFor?.("OEBPS/Images/pic.webp")).toBeUndefined();
  });

  it("gates protocolUrlFor on entry method/size/extension and parses 5-column compact directory stored flag", async () => {
    const TWENTY_MIB = 20 * 1024 * 1024;
    const SEVENTY_MIB = 70 * 1024 * 1024;
    // 5-column compact rows: [entryIndex, name, compressedBytes, expandedBytes, stored]
    const rows = [
      [1, "OEBPS/Video/stored.mp4", TWENTY_MIB, TWENTY_MIB, true],
      [2, "OEBPS/Video/deflated.mp4", 10 * 1024 * 1024, TWENTY_MIB, false],
      [3, "OEBPS/Images/huge.png", SEVENTY_MIB, SEVENTY_MIB, true],
      [4, "OEBPS/Images/noext", 128, 128, true],
      [5, "OEBPS/Images/ok.png", 128, 256, false],
    ];
    const invoke = vi.fn(async (command: string) => {
      switch (command) {
        case "linked_library_archive_open":
          return { protocolVersion: 1, sessionId: "session-gate", entryCount: rows.length, chunkBytes: CHUNK, compactDirectory: true };
        case "linked_library_archive_compact_directory":
          return new Response(new Blob([JSON.stringify(rows)]).stream().pipeThrough(new CompressionStream("deflate"))).arrayBuffer();
        default:
          return undefined;
      }
    });
    const archive = await createNativeArchiveClient(
      HASH,
      invoke as unknown as ArchiveInvoke,
      undefined,
      undefined,
      true,
      "http://selis.localhost",
    );
    expect(archive.protocolUrlFor?.("OEBPS/Video/stored.mp4")).toBe(
      "http://selis.localhost/archive/session-gate/i/1/stored.mp4",
    );
    expect(archive.protocolUrlFor?.("OEBPS/Images/ok.png")).toBe(
      "http://selis.localhost/archive/session-gate/i/5/ok.png",
    );
    // >16 MiB deflated media, >64 MiB asset, and extensionless entries must fall back to chunked IPC + Blob.
    expect(archive.protocolUrlFor?.("OEBPS/Video/deflated.mp4")).toBeUndefined();
    expect(archive.protocolUrlFor?.("OEBPS/Images/huge.png")).toBeUndefined();
    expect(archive.protocolUrlFor?.("OEBPS/Images/noext")).toBeUndefined();
    archive.close();
  });
});
