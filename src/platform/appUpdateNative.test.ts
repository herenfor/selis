import { describe, expect, it, vi } from "vitest";

const { invoke } = vi.hoisted(() => ({ invoke: vi.fn() }));
vi.mock("@tauri-apps/api/core", () => ({ invoke, Channel: class {} }));
import { androidUpdater } from "./appUpdateNative";

describe("Android update commands", () => {
  it("queues startup cleanup, download, verification and install in order", async () => {
    let finishCleanup!: () => void;
    invoke.mockImplementationOnce(() => new Promise<void>((resolve) => { finishCleanup = resolve; }));
    const cleanup = androidUpdater.cleanup();
    const start = androidUpdater.start({ url: "https://github.com/herenfor/epub-read/releases/download/v0.3.4/a.apk", sha256: "a".repeat(64), size: 1, version: "0.3.4" });
    const verify = androidUpdater.verify();
    const install = androidUpdater.install();
    const cancel = androidUpdater.cancel();
    await Promise.resolve();
    expect(invoke.mock.calls.map(([, args]) => args.action)).toEqual(["cleanup"]);
    finishCleanup();
    await Promise.all([cleanup, start, verify, install, cancel]);
    expect(invoke.mock.calls.map(([, args]) => args.action)).toEqual(["cleanup", "start", "verify", "install", "cancel"]);
  });

  it("keeps the command queue usable after a verification failure", async () => {
    invoke.mockRejectedValueOnce(new Error("failed verification"));
    await expect(androidUpdater.verify()).rejects.toThrow("failed verification");
    invoke.mockResolvedValueOnce({ state: "idle" });
    await expect(androidUpdater.status()).resolves.toEqual({ state: "idle" });
  });
});
