import { describe, expect, it } from "vitest";
import { findUnlistedResources } from "./chapterResourceScan";

const manifest = new Set(["OEBPS/ch1.xhtml", "OEBPS/style.css", "OEBPS/Images/used.png"]);
const entries = new Set([
  "OEBPS/ch1.xhtml",
  "OEBPS/style.css",
  "OEBPS/Images/extra.png",
  "OEBPS/Images/background.jpg",
  "OEBPS/Images/used.png",
]);

describe("chapterResourceScan", () => {
  it("reports an image that exists but is absent from the manifest", () => {
    const found = findUnlistedResources(
      [{ path: "OEBPS/ch1.xhtml", text: '<html><body><img src="Images/extra.png"/></body></html>' }],
      manifest,
      entries,
    );
    expect(found).toEqual([
      { path: "OEBPS/Images/extra.png", mediaType: "image/png", source: "OEBPS/ch1.xhtml" },
    ]);
  });

  it("ignores manifest resources, external URLs and data URLs", () => {
    const found = findUnlistedResources(
      [{
        path: "OEBPS/ch1.xhtml",
        text: '<img src="Images/used.png"/><img src="https://example.com/x.png"/><img src="data:image/png;base64,AA"/>',
      }],
      manifest,
      entries,
    );
    expect(found).toEqual([]);
  });

  it("scans CSS urls and @import with the stylesheet as base", () => {
    const found = findUnlistedResources(
      [{
        path: "OEBPS/style.css",
        text: 'body{background:url(Images/background.jpg)}@import "child.css";',
      }],
      manifest,
      entries,
    );
    expect(found.map((item) => item.path)).toEqual(["OEBPS/Images/background.jpg"]);
  });

  it("does not report an unreferenced extra archive entry", () => {
    const found = findUnlistedResources(
      [{ path: "OEBPS/ch1.xhtml", text: "<p>text</p>" }],
      manifest,
      entries,
    );
    expect(found).toEqual([]);
  });
});
