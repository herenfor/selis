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

import { prepareBookImages } from "./remoteImages";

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
    invoke.mockImplementationOnce(async () => { throw "书籍图片格式无效"; });
    const result = await prepareBookImages(
      document('<html><body><img src="https://example.com/broken.jpg"></body></html>'),
      options(),
      new AbortController().signal
    );
    expect(result.urls.size).toBe(0);
    expect(result.failures).toEqual([{ url: "https://example.com/broken.jpg", reason: "书籍图片格式无效" }]);
  });
});
