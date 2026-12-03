import { describe, expect, it } from "vitest";
import type { Book } from "../core/types";
import { buildBookChapterCsp, BOOK_CHAPTER_CSP } from "../render/bookContent/permissions";
import { ResourceServer } from "../render/resources";
import { sanitizeChapter } from "../render/sanitize";
import { DEFAULT_SETTINGS } from "../render/settings";
import {
  isLocalBookResourceUrl,
  isProtocolStreamableMediaType,
  isSelisProtocolUrl,
  selisArchiveEntryUrl,
  selisArchiveScopePrefix,
  selisThumbnailUrl,
} from "./selisProtocol";

describe("selis:// custom protocol URL helpers and CSP scoping", () => {
  it("builds cross-platform archive and thumbnail URLs cleanly", () => {
    expect(selisArchiveScopePrefix("sid-1", "selis://localhost")).toBe("selis://localhost/archive/sid-1/");
    expect(selisArchiveScopePrefix("sid-1", "http://selis.localhost/")).toBe("http://selis.localhost/archive/sid-1/");

    const linuxUrl = selisArchiveEntryUrl("sid-1", 7, "OEBPS/Images/cover #1.png", "selis://localhost");
    expect(linuxUrl).toBe("selis://localhost/archive/sid-1/i/7/cover%20%231.png");
    expect(isSelisProtocolUrl(linuxUrl!)).toBe(true);
    expect(isLocalBookResourceUrl(linuxUrl!)).toBe(true);

    const winUrl = selisArchiveEntryUrl("sid-1", 12, "page_001.webp", "http://selis.localhost");
    expect(winUrl).toBe("http://selis.localhost/archive/sid-1/i/12/page_001.webp");
    expect(isSelisProtocolUrl(winUrl!)).toBe(true);

    const hash = "a".repeat(64);
    expect(selisThumbnailUrl(hash, 3, "http://selis.localhost")).toBe(`http://selis.localhost/thumbnail/${hash}?v=3`);
    expect(selisThumbnailUrl("invalid-hash", 3, "http://selis.localhost")).toBeUndefined();
  });

  it("enforces asset-only streamable media allowlist and tight per-session CSP", () => {
    expect(isProtocolStreamableMediaType("image/webp", "img/a.webp")).toBe(true);
    expect(isProtocolStreamableMediaType("font/woff2", "fonts/b.woff2")).toBe(true);
    expect(isProtocolStreamableMediaType("audio/mpeg", "media/c.mp3")).toBe(true);
    expect(isProtocolStreamableMediaType("application/xhtml+xml", "ch1.xhtml")).toBe(false);
    expect(isProtocolStreamableMediaType("text/css", "style.css")).toBe(false);
    expect(isProtocolStreamableMediaType("image/png", "sneaky.html")).toBe(false);

    expect(buildBookChapterCsp(undefined)).toBe(BOOK_CHAPTER_CSP);
    expect(buildBookChapterCsp("https://evil.example/")).toBe(BOOK_CHAPTER_CSP);
    expect(buildBookChapterCsp("http://selis.localhost/archive/sid-1/; script-src *")).toBe(BOOK_CHAPTER_CSP);

    const scoped = buildBookChapterCsp("http://selis.localhost/archive/sid-1/");
    expect(scoped).toContain("img-src blob: data: http://selis.localhost/archive/sid-1/;");
    expect(scoped).toContain("font-src blob: data: http://selis.localhost/archive/sid-1/;");
    expect(scoped).toContain("media-src blob: http://selis.localhost/archive/sid-1/;");
    expect(scoped).toContain("style-src 'unsafe-inline' blob:;");
    expect(scoped).toContain("script-src 'none'");
  });
});

describe("ResourceServer zero-copy selis:// integration", () => {
  it("streams images/fonts via protocol without extracting into JS heap and resolves raw bytes on demand", async () => {
    const chHtml = `<html xmlns="http://www.w3.org/1999/xhtml"><head>
      <link rel="stylesheet" href="../Styles/main.css"/>
    </head><body>
      <img src="../Images/hero.jpg"/>
    </body></html>`;
    const cssText = `@font-face{font-family:"Body";src:url(../Fonts/body.woff2)} p{font-family:"Body"}`;
    const payloads = new Map<string, Uint8Array>([
      ["OEBPS/Text/ch1.xhtml", new TextEncoder().encode(chHtml)],
      ["OEBPS/Styles/main.css", new TextEncoder().encode(cssText)],
      ["OEBPS/Images/hero.jpg", new Uint8Array([0xff, 0xd8, 0xff, 0xe0, 1, 2, 3])],
      ["OEBPS/Fonts/body.woff2", new Uint8Array([0x77, 0x4f, 0x46, 0x32])],
    ]);
    const extracted: string[] = [];
    const scope = "http://selis.localhost/archive/sid-99/";
    const protocolMap: Record<string, string> = {
      "OEBPS/Images/hero.jpg": `${scope}i/2/hero.jpg`,
      "OEBPS/Fonts/body.woff2": `${scope}i/3/body.woff2`,
    };
    const book: Book = {
      version: 3,
      opfPath: "OEBPS/content.opf",
      metadata: { title: "t", identifier: "t", language: "zh" },
      manifest: new Map(),
      spine: [],
      guide: [],
      toc: [],
      fixedLayout: false,
      issues: [],
      drmProtected: false,
      protocolScopePrefix: scope,
      protocolUrlFor: (path) => protocolMap[path],
      resources: new Map(
        [...payloads.keys()].map((path) => [
          path,
          {
            path,
            loaded: false,
            data: new Uint8Array(0),
            mediaType: path.endsWith(".css")
              ? "text/css"
              : path.endsWith(".jpg")
                ? "image/jpeg"
                : path.endsWith(".woff2")
                  ? "font/woff2"
                  : "application/xhtml+xml",
          },
        ]),
      ),
      ensureResources: async (paths) => {
        for (const p of paths) {
          extracted.push(p);
          const res = book.resources.get(p);
          if (res && payloads.has(p)) {
            res.data = payloads.get(p)!;
            res.loaded = true;
          }
        }
      },
      readResource: async (path) => payloads.get(path),
    };

    const server = new ResourceServer(book);
    try {
      const holder = await server.acquireChapter("OEBPS/Text/ch1.xhtml");
      // Only XHTML + CSS were extracted into JS heap; hero.jpg and body.woff2 skipped extraction!
      expect(extracted).toEqual(["OEBPS/Text/ch1.xhtml", "OEBPS/Styles/main.css"]);
      expect(book.resources.get("OEBPS/Images/hero.jpg")?.loaded).toBe(false);
      expect(server.urlFor("OEBPS/Images/hero.jpg")).toBe(protocolMap["OEBPS/Images/hero.jpg"]);
      expect(server.mediaCacheStats.urls).toBe(0);

      const sanitized = await sanitizeChapter(server.textFor("OEBPS/Text/ch1.xhtml")!, {
        basePath: "OEBPS/Text/ch1.xhtml",
        strictXml: false,
        urlFor: (p) => server.urlFor(p),
        getText: (p) => server.textFor(p),
        protocolScopePrefix: server.protocolScopePrefix,
        settings: DEFAULT_SETTINGS,
      });
      expect(sanitized.html).toContain(`src="${protocolMap["OEBPS/Images/hero.jpg"]}"`);
      expect(sanitized.html).toContain(`img-src blob: data: ${scope};`);

      // Comic/media acquireResource returns protocol URL directly without extracting into JS cache.
      const lease = await server.acquireResource("OEBPS/Images/hero.jpg");
      expect(lease.url).toBe(protocolMap["OEBPS/Images/hero.jpg"]);
      expect(lease.blob).toBeUndefined();
      expect(extracted).toEqual(["OEBPS/Text/ch1.xhtml", "OEBPS/Styles/main.css"]);
      lease.release();

      // Save-original-image async lookup resolves raw bytes on demand.
      const resolved = await server.resolveResourceForUrl(protocolMap["OEBPS/Images/hero.jpg"]);
      expect(resolved?.path).toBe("OEBPS/Images/hero.jpg");
      expect(resolved?.mediaType).toBe("image/jpeg");
      expect(new Uint8Array(await resolved!.blob.arrayBuffer())).toEqual(payloads.get("OEBPS/Images/hero.jpg"));

      server.releaseHolder(holder);
    } finally {
      server.revokeAll();
    }
  });
});
