import { describe, expect, it, vi } from "vitest";
import { parseHTML } from "linkedom";
import type { Book } from "../core/types";
import { buildBookChapterCsp, BOOK_CHAPTER_CSP } from "../render/bookContent/permissions";
import { footnoteTypography } from "../render/footnoteTypography";
import { ResourceServer } from "../render/resources";
import { sanitizeChapter } from "../render/sanitize";
import { DEFAULT_SETTINGS } from "../render/settings";
import {
  isLocalBookResourceUrl,
  isProtocolStreamableMediaType,
  isSelisProtocolEligibleEntry,
  isSelisProtocolUrl,
  MAX_SELIS_DEFLATED_RANGE_BYTES,
  MAX_SELIS_PROTOCOL_ENTRY_BYTES,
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
      expect(sanitized.html).toContain(`crossorigin="anonymous"`);
      expect(sanitized.html).toContain(`img-src blob: data: ${scope};`);

      // Fixed-layout SVG <image xlink:href> (Taiwanese/Japanese covers & illustrations) must also opt into anonymous CORS
      // so 2D/WebGL2 page-curl rasterization never taints the canvas with SecurityError.
      const svgCover = await sanitizeChapter(
        `<?xml version="1.0" encoding="UTF-8"?><html xmlns="http://www.w3.org/1999/xhtml"><head></head><body><svg xmlns="http://www.w3.org/2000/svg" xmlns:xlink="http://www.w3.org/1999/xlink" viewBox="0 0 1375 2048"><image width="1375" height="2048" xlink:href="../Images/hero.jpg"/></svg></body></html>`,
        {
          basePath: "OEBPS/Text/cover.xhtml",
          strictXml: true,
          urlFor: (p) => server.urlFor(p),
          getText: (p) => server.textFor(p),
          protocolScopePrefix: server.protocolScopePrefix,
          settings: DEFAULT_SETTINGS,
        },
      );
      expect(svgCover.html).toContain(protocolMap["OEBPS/Images/hero.jpg"]);
      expect(svgCover.html).toMatch(/<image\b[^>]*crossorigin="anonymous"/);

      // Comic/media acquireResource returns protocol URL directly without extracting into JS cache.
      const lease = await server.acquireResource("OEBPS/Images/hero.jpg");
      expect(lease.url).toBe(protocolMap["OEBPS/Images/hero.jpg"]);
      expect(lease.blob).toBeUndefined();
      expect(extracted).toEqual(["OEBPS/Text/ch1.xhtml", "OEBPS/Styles/main.css"]);
      lease.release();

      // Save-original-image async lookup resolves raw bytes on demand WITHOUT pinning raw bytes in book.resources / LRU.
      const bytesBeforeExport = server.mediaCacheStats.bytes;
      const resolved = await server.resolveResourceForUrl(protocolMap["OEBPS/Images/hero.jpg"]);
      expect(resolved?.path).toBe("OEBPS/Images/hero.jpg");
      expect(resolved?.mediaType).toBe("image/jpeg");
      expect(new Uint8Array(await resolved!.blob.arrayBuffer())).toEqual(payloads.get("OEBPS/Images/hero.jpg"));
      expect(book.resources.get("OEBPS/Images/hero.jpg")?.loaded).toBe(false);
      expect(book.resources.get("OEBPS/Images/hero.jpg")?.data.byteLength).toBe(0);
      expect(server.mediaCacheStats.bytes).toBe(bytesBeforeExport);

      // Book-scoped URL ownership check (P2-02 #02): accepts only THIS session's protocol URLs.
      expect(server.ownsResourceUrl(protocolMap["OEBPS/Fonts/body.woff2"])).toBe(true);
      expect(server.ownsResourceUrl("http://selis.localhost/archive/other-session/i/3/body.woff2")).toBe(false);
      expect(server.ownsResourceUrl(`http://selis.localhost/thumbnail/${"a".repeat(64)}?v=1`)).toBe(false);

      server.releaseHolder(holder);
    } finally {
      server.revokeAll();
    }
  });

  it("enforces entry eligibility thresholds and scopes footnoteTypography font URLs to the owning ResourceServer", () => {
    expect(isSelisProtocolEligibleEntry({
      name: "OEBPS/Images/a.png",
      expandedBytes: 1024,
      stored: false,
    })).toBe(true);
    expect(isSelisProtocolEligibleEntry({
      name: "OEBPS/Images/huge.png",
      expandedBytes: MAX_SELIS_PROTOCOL_ENTRY_BYTES + 1,
      stored: true,
    })).toBe(false);
    expect(isSelisProtocolEligibleEntry({
      name: "OEBPS/Audio/track.mp3",
      expandedBytes: MAX_SELIS_DEFLATED_RANGE_BYTES + 1,
      stored: false,
    })).toBe(false);
    expect(isSelisProtocolEligibleEntry({
      name: "OEBPS/Audio/track.mp3",
      expandedBytes: MAX_SELIS_DEFLATED_RANGE_BYTES + 1,
      stored: true,
    })).toBe(true);
    expect(isSelisProtocolEligibleEntry({
      name: "OEBPS/Images/extensionless",
      expandedBytes: 128,
      stored: true,
    })).toBe(false);

    const ownFont = "http://selis.localhost/archive/sid-own/i/1/book.woff2";
    const foreignFont = "http://selis.localhost/archive/sid-other/i/1/secret.woff2";
    const thumbUrl = `http://selis.localhost/thumbnail/${"b".repeat(64)}?v=1`;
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
      protocolScopePrefix: "http://selis.localhost/archive/sid-own/",
      protocolUrlFor: (path) => (path === "OEBPS/Fonts/book.woff2" ? ownFont : undefined),
      resources: new Map(),
    };
    const server = new ResourceServer(book);
    try {
      const { document, window } = parseHTML(
        `<!doctype html><html><head></head><body><a id="m" href="#n1">1</a><aside id="n1"><p>Note text</p></aside></body></html>`,
      );
      const fakeRule = {
        type: 5, // CSSRule.FONT_FACE_RULE
        style: {
          getPropertyValue(name: string) {
            if (name === "font-family") return '"AuthoredNote"';
            if (name === "src") return `url("${ownFont}"), url("${foreignFont}"), url("${thumbUrl}")`;
            return "";
          },
        },
      };
      Object.defineProperty(globalThis, "CSSRule", {
        value: { FONT_FACE_RULE: 5, MEDIA_RULE: 4, SUPPORTS_RULE: 12 },
        configurable: true,
      });
      Object.defineProperty(document, "implementation", {
        value: {
          createHTMLDocument: () => parseHTML("<!doctype html><html><head></head><body></body></html>").document,
        },
        configurable: true,
      });
      Object.defineProperty(document, "styleSheets", {
        value: [{ disabled: false, ownerNode: null, media: { mediaText: "" }, cssRules: [fakeRule] }],
        configurable: true,
      });
      (window as unknown as { getComputedStyle: () => Record<string, string> }).getComputedStyle = () => ({
        fontSize: "16px",
        fontFamily: '"AuthoredNote"',
        fontStyle: "normal",
        fontWeight: "400",
      });
      const marker = document.getElementById("m") as HTMLAnchorElement;
      const target = document.getElementById("n1") as HTMLElement;
      const typo = footnoteTypography(
        { text: "Note text", target },
        marker,
        { isAllowedFontUrl: (url) => server.ownsResourceUrl(url) },
      );
      expect(typo?.fontFaceCss).toContain(ownFont);
      expect(typo?.fontFaceCss).not.toContain(foreignFont);
      expect(typo?.fontFaceCss).not.toContain(thumbUrl);
    } finally {
      server.revokeAll();
    }
  });

  it("probes bounded Range header dimensions for protocol-backed raster images", async () => {
    // Minimal valid 1200x1800 PNG header (signature + 13-byte IHDR chunk).
    const pngHeader = new Uint8Array(24);
    pngHeader.set([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a], 0);
    const dv = new DataView(pngHeader.buffer);
    dv.setUint32(8, 13, false);
    dv.setUint32(12, 0x49484452, false); // "IHDR"
    dv.setUint32(16, 1200, false);
    dv.setUint32(20, 1800, false);

    const url = "http://selis.localhost/archive/sid-cbz/i/1/p001.png";
    const fetchMock = vi.fn(async (_input: unknown, init?: RequestInit) => {
      expect((init?.headers as Record<string, string> | undefined)?.Range).toBe("bytes=0-65535");
      return new Response(pngHeader, { status: 206 });
    });
    vi.stubGlobal("fetch", fetchMock);
    const book: Book = {
      version: 3,
      opfPath: "comic.cbz",
      metadata: { title: "c", identifier: "c", language: "ja" },
      manifest: new Map(),
      spine: [],
      guide: [],
      toc: [],
      fixedLayout: true,
      issues: [],
      drmProtected: false,
      protocolScopePrefix: "http://selis.localhost/archive/sid-cbz/",
      protocolUrlFor: (path) => (path === "p001.png" ? url : undefined),
      resources: new Map([["p001.png", { path: "p001.png", loaded: false, data: new Uint8Array(0), mediaType: "image/png" }]]),
    };
    const server = new ResourceServer(book);
    try {
      expect(server.resourceRasterSize("p001.png")).toBeUndefined();
      const probed = await server.probeResourceRasterSize("p001.png");
      expect(probed).toEqual({ width: 1200, height: 1800 });
      expect(server.resourceRasterSize("p001.png")).toEqual({ width: 1200, height: 1800 });
      expect(server.resourceRasterPixels("p001.png")).toBe(1200 * 1800);
      expect(fetchMock).toHaveBeenCalledTimes(1);
    } finally {
      server.revokeAll();
      vi.unstubAllGlobals();
    }
  });
});
