import { describe, expect, it, vi } from "vitest";
import { parseHTML } from "linkedom";
import { DEFAULT_SETTINGS } from "../settings";

const { invoke } = vi.hoisted(() => ({
  invoke: vi.fn(async (command: string, _args?: Record<string, unknown>) => {
    if (command === "book_remote_image") return new ArrayBuffer(8);
    return undefined;
  }),
}));
vi.mock("@tauri-apps/api/core", () => ({ invoke }));

import { isRetryableRemoteImageError, prepareBookImages, sniffRemoteImageMime } from "./remoteImages";

function options() {
  return {
    basePath: "OEBPS/Text/ch1.xhtml",
    strictXml: false,
    urlFor: (path: string) => `blob:test/${path}`,
    settings: DEFAULT_SETTINGS,
    makeImageUrl: () => "blob:remote/test",
  };
}

/** linkedom 的 getElementsByTagName("*") 不展开通配符；生产 DOM（parse5）支持。 */
function document(html: string): Document {
  const parsed = parseHTML(html).document;
  const original = parsed.getElementsByTagName.bind(parsed);
  (parsed as unknown as { getElementsByTagName(name: string): unknown }).getElementsByTagName = (name: string) =>
    name === "*" ? parsed.querySelectorAll("*") : original(name);
  return parsed as unknown as Document;
}

describe("prepareBookImages", () => {
  it("loads remote images inside a visible noscript fallback", async () => {
    const urls = (await prepareBookImages(
      document('<html><body><noscript><img src="https://example.com/fallback.png"></noscript><p>text</p></body></html>'),
      options(),
      new AbortController().signal
    )).urls;
    expect(urls.has("https://example.com/fallback.png")).toBe(true);
    expect(invoke).toHaveBeenCalledWith(
      "book_remote_image",
      expect.objectContaining({ url: "https://example.com/fallback.png" })
    );
  });

  it("loads more than four remote images in a single chapter with bounded concurrency", async () => {
    invoke.mockClear();
    let active = 0;
    let maxActive = 0;
    const resolvers: Array<() => void> = [];
    invoke.mockImplementation((command: string) => {
      if (command !== "book_remote_image") return Promise.resolve(undefined);
      active++;
      maxActive = Math.max(maxActive, active);
      return new Promise<ArrayBuffer>(resolve => {
        resolvers.push(() => {
          active--;
          resolve(new ArrayBuffer(8));
        });
      });
    });

    const imgs = Array.from({ length: 10 }, (_, i) => `<img src="https://example.com/ch-${i + 1}.png">`).join("");
    const pending = prepareBookImages(
      document(`<html><body>${imgs}</body></html>`),
      options(),
      new AbortController().signal
    );

    while (resolvers.length < 4) await Promise.resolve();
    expect(maxActive).toBe(4);

    // Drain batches until all 10 images complete.
    for (let step = 0; step < 30; step++) {
      while (resolvers.length > 0) resolvers.shift()!();
      await new Promise(resolve => setTimeout(resolve, 0));
    }

    const result = await pending;
    expect(result.urls.size).toBe(10);
    expect(result.failures).toEqual([]);
    expect(maxActive).toBe(4);
    invoke.mockImplementation(async (command: string) => command === "book_remote_image" ? new ArrayBuffer(8) : undefined);
  });

  it("evicts old session cache entries via LRU instead of rejecting images in later chapters", async () => {
    invoke.mockClear();
    const signal = new AbortController().signal;
    const makeBatch = (start: number, count: number) =>
      document(`<html><body>${Array.from({ length: count }, (_, i) => `<img src="https://example.com/lru-${start + i}.png">`).join("")}</body></html>`);

    const ch1 = await prepareBookImages(makeBatch(1, 70), options(), signal);
    const ch2 = await prepareBookImages(makeBatch(71, 70), options(), signal);
    expect(ch1.urls.size).toBe(70);
    expect(ch2.urls.size).toBe(70);
    expect(ch2.failures).toEqual([]);

    // The earliest entry (lru-1) was evicted once 140 > 128, so requesting it again refetches;
    // the newest entry (lru-140) remains cached without a new IPC call.
    invoke.mockClear();
    const check = await prepareBookImages(
      document('<html><body><img src="https://example.com/lru-1.png"><img src="https://example.com/lru-140.png"></body></html>'),
      options(),
      signal
    );
    expect(check.urls.size).toBe(2);
    const fetchedUrls = invoke.mock.calls.filter(([cmd]) => cmd === "book_remote_image").map(([, args]) => String(args?.url ?? ""));
    expect(fetchedUrls).toEqual(["https://example.com/lru-1.png"]);
  });

  it("stops fetching remaining queued images when aborted mid-chapter", async () => {
    invoke.mockClear();
    const controller = new AbortController();
    invoke.mockImplementation((command: string) => {
      if (command === "book_remote_image") return new Promise<ArrayBuffer>(() => {});
      return Promise.resolve(undefined);
    });

    const imgs = Array.from({ length: 8 }, (_, i) => `<img src="https://example.com/abort-${i + 1}.png">`).join("");
    const pending = prepareBookImages(document(`<html><body>${imgs}</body></html>`), options(), controller.signal);
    await Promise.resolve();
    controller.abort();
    const result = await pending;
    expect(result.urls.size).toBe(0);
    const fetched = invoke.mock.calls.filter(([cmd]) => cmd === "book_remote_image");
    expect(fetched.length).toBeLessThanOrEqual(4);
    invoke.mockImplementation(async (command: string) => command === "book_remote_image" ? new ArrayBuffer(8) : undefined);
  });

  it("reports why a remote image failed instead of swallowing the error", async () => {
    invoke.mockClear();
    invoke.mockImplementationOnce(async () => { throw "书籍图片格式无效"; });
    const result = await prepareBookImages(
      document('<html><body><img src="https://example.com/broken.jpg"></body></html>'),
      options(),
      new AbortController().signal,
      { retryDelaysMs: [0, 0] },
    );
    expect(result.urls.size).toBe(0);
    expect(result.failures).toEqual([{ url: "https://example.com/broken.jpg", reason: "书籍图片格式无效" }]);
    // Permanent validation error must fail fast without retrying.
    expect(invoke.mock.calls.filter(([cmd]) => cmd === "book_remote_image")).toHaveLength(1);
  });

  it("retries transient timeouts/throttling automatically and does not permanently cache failures", async () => {
    invoke.mockClear();
    const bookSignal = new AbortController().signal;
    const attempts = new Map<string, number>();
    invoke.mockImplementation(async (command: string, args?: Record<string, unknown>) => {
      if (command !== "book_remote_image") return undefined;
      const url = String(args?.url ?? "");
      const n = (attempts.get(url) ?? 0) + 1;
      attempts.set(url, n);
      if (url.endsWith("flaky.png") && n <= 2) throw n === 1 ? "书籍图片请求超时" : "书籍图片服务暂时繁忙";
      if (url.endsWith("down-once.png") && n <= 3) throw "书籍图片请求超时";
      return new ArrayBuffer(8);
    });

    // First chapter open: flaky.png recovers on attempt 3; down-once.png exhausts retries (3 attempts).
    const first = await prepareBookImages(
      document('<html><body><img src="https://example.com/flaky.png"><img src="https://example.com/down-once.png"></body></html>'),
      options(),
      bookSignal,
      { retryDelaysMs: [0, 0] },
    );
    expect(first.urls.has("https://example.com/flaky.png")).toBe(true);
    expect(first.urls.has("https://example.com/down-once.png")).toBe(false);
    expect(first.failures).toEqual([{ url: "https://example.com/down-once.png", reason: "书籍图片请求超时" }]);
    expect(attempts.get("https://example.com/flaky.png")).toBe(3);
    expect(attempts.get("https://example.com/down-once.png")).toBe(3);

    // Reopening the chapter within the SAME book session must retry down-once.png (not replay cached error),
    // while flaky.png comes from the session cache without an extra IPC call.
    const second = await prepareBookImages(
      document('<html><body><img src="https://example.com/flaky.png"><img src="https://example.com/down-once.png"></body></html>'),
      options(),
      bookSignal,
      { retryDelaysMs: [0, 0] },
    );
    expect(second.urls.size).toBe(2);
    expect(second.failures).toEqual([]);
    expect(attempts.get("https://example.com/flaky.png")).toBe(3);
    expect(attempts.get("https://example.com/down-once.png")).toBe(4);
    invoke.mockImplementation(async (command: string) => command === "book_remote_image" ? new ArrayBuffer(8) : undefined);
  });

  it("shares the 4-request concurrency budget across chapters, prioritizes foreground, and honors chapter abort", async () => {
    invoke.mockClear();
    const bookSignal = new AbortController().signal;
    const bgAbort = new AbortController();
    let active = 0;
    let maxActive = 0;
    const started: string[] = [];
    const pendingByUrl = new Map<string, () => void>();
    invoke.mockImplementation((command: string, args?: Record<string, unknown>) => {
      if (command !== "book_remote_image") return Promise.resolve(undefined);
      const url = String(args?.url ?? "");
      started.push(url);
      active += 1;
      maxActive = Math.max(maxActive, active);
      return new Promise<ArrayBuffer>(resolve => {
        pendingByUrl.set(url, () => {
          pendingByUrl.delete(url);
          active -= 1;
          resolve(new ArrayBuffer(8));
        });
      });
    });

    // Background preload starts 6 images (fills 4 active slots, queues 2 low-priority).
    const bgDoc = document(`<html><body>${Array.from({ length: 6 }, (_, i) => `<img src="https://example.com/bg-${i + 1}.png">`).join("")}</body></html>`);
    const bgPromise = prepareBookImages(bgDoc, { ...options(), remoteImagePriority: 1, remoteImageSignal: bgAbort.signal }, bookSignal);
    while (started.length < 4) await Promise.resolve();
    expect(maxActive).toBe(4);

    // Foreground chapter arrives with 2 images while all 4 slots are busy: foreground must jump ahead of bg-5/bg-6.
    const fgDoc = document('<html><body><img src="https://example.com/fg-1.png"><img src="https://example.com/fg-2.png"></body></html>');
    const fgPromise = prepareBookImages(fgDoc, { ...options(), remoteImagePriority: 0 }, bookSignal);
    await Promise.resolve();
    expect(maxActive).toBe(4);

    // Free two slots: fg-1 and fg-2 should start before bg-5/bg-6.
    pendingByUrl.get("https://example.com/bg-1.png")?.();
    pendingByUrl.get("https://example.com/bg-2.png")?.();
    await new Promise(resolve => setTimeout(resolve, 0));
    expect(started.slice(4, 6)).toEqual(["https://example.com/fg-1.png", "https://example.com/fg-2.png"]);

    // Abort background chapter: foreground still completes cleanly.
    bgAbort.abort();
    pendingByUrl.get("https://example.com/fg-1.png")?.();
    pendingByUrl.get("https://example.com/fg-2.png")?.();
    const [bgResult, fgResult] = await Promise.all([bgPromise, fgPromise]);
    expect(bgResult.urls.size).toBe(0);
    expect(started).not.toContain("https://example.com/bg-5.png");
    expect(started).not.toContain("https://example.com/bg-6.png");
    expect(fgResult.urls.size).toBe(2);
    expect(fgResult.failures).toEqual([]);
    expect(maxActive).toBe(4);
    invoke.mockImplementation(async (command: string) => command === "book_remote_image" ? new ArrayBuffer(8) : undefined);
  });

  it("classifies retryable errors and sniffs raster MIME types accurately", () => {
    expect(isRetryableRemoteImageError("书籍图片请求超时")).toBe(true);
    expect(isRetryableRemoteImageError("书籍图片请求排队超时")).toBe(true);
    expect(isRetryableRemoteImageError("书籍图片服务暂时繁忙")).toBe(true);
    expect(isRetryableRemoteImageError("获取书籍图片失败")).toBe(true);
    expect(isRetryableRemoteImageError("书籍图片格式无效")).toBe(false);
    expect(isRetryableRemoteImageError("书籍图片地址不可用")).toBe(false);
    expect(isRetryableRemoteImageError("书籍图片响应不受支持")).toBe(false);

    expect(sniffRemoteImageMime(new Uint8Array([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a]).buffer)).toBe("image/png");
    expect(sniffRemoteImageMime(new Uint8Array([0xff, 0xd8, 0xff, 0xe0]).buffer)).toBe("image/jpeg");
    expect(sniffRemoteImageMime(new Uint8Array([0x52, 0x49, 0x46, 0x46, 0, 0, 0, 0, 0x57, 0x45, 0x42, 0x50]).buffer)).toBe("image/webp");
    expect(sniffRemoteImageMime(new Uint8Array([0x00, 0x01, 0x02]).buffer)).toBe("");
  });
});
