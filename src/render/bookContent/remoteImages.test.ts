import { describe, expect, it, vi } from "vitest";
import { parseHTML } from "linkedom";
import { DEFAULT_SETTINGS } from "../settings";

const { invoke } = vi.hoisted(() => ({
  invoke: vi.fn(async (command: string) => {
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

  it("keeps fetching for later chapters instead of stopping at the per-chapter limit", async () => {
    // 同一个授权（signal）覆盖整本书；每章最多 4 张，但会话缓存不能在第 4 张后就拒绝取图。
    const signal = new AbortController().signal;
    const first = await prepareBookImages(
      document('<html><body><img src="https://example.com/1.png"><img src="https://example.com/2.png">'
        + '<img src="https://example.com/3.png"><img src="https://example.com/4.png"></body></html>'),
      options(),
      signal
    );
    const second = await prepareBookImages(
      document('<html><body><img src="https://example.com/5.png"></body></html>'),
      options(),
      signal
    );
    expect(first.urls.size).toBe(4);
    expect(second.urls.has("https://example.com/5.png")).toBe(true);
    expect(invoke).toHaveBeenCalledWith(
      "book_remote_image",
      expect.objectContaining({ url: "https://example.com/5.png" })
    );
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
