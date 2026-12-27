import assert from "node:assert/strict";
import { mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { after, describe, it } from "node:test";
import { strToU8, zipSync } from "fflate";
import {
  extractChapterStructure,
  getReaderCapabilities,
  inspectEpub,
  validateEpub,
} from "./epubAnalyzer";

const tempDir = mkdtempSync(join(tmpdir(), "selis-authoring-mcp-test-"));

after(() => {
  rmSync(tempDir, { recursive: true, force: true });
});

function writeEpub(name: string, entries: Record<string, string>): string {
  const map: Record<string, Uint8Array> = {};
  for (const [k, v] of Object.entries(entries)) map[k] = strToU8(v);
  const full = join(tempDir, name);
  writeFileSync(full, zipSync(map));
  return full;
}

describe("SeLis Authoring & QA MCP analyzer", () => {
  it("inspects and extracts clean chapter structure including ruby and footnotes", async () => {
    const cleanEpub = writeEpub("clean.epub", {
      mimetype: "application/epub+zip",
      "META-INF/container.xml":
        '<?xml version="1.0"?><container version="1.0" xmlns="urn:oasis:names:tc:opendocument:xmlns:container"><rootfiles><rootfile full-path="OEBPS/content.opf" media-type="application/oebps-package+xml"/></rootfiles></container>',
      "OEBPS/content.opf": `<?xml version="1.0" encoding="utf-8"?>
<package xmlns="http://www.idpf.org/2007/opf" version="3.0" unique-identifier="uid">
  <metadata xmlns:dc="http://purl.org/dc/elements/1.1/">
    <dc:identifier id="uid">urn:test:clean</dc:identifier>
    <dc:title>星夜测试集</dc:title>
    <dc:creator>测试作者</dc:creator>
    <dc:language>zh-CN</dc:language>
    <meta name="cover" content="cover-img"/>
  </metadata>
  <manifest>
    <item id="nav" href="nav.xhtml" media-type="application/xhtml+xml" properties="nav"/>
    <item id="css" href="style.css" media-type="text/css"/>
    <item id="cover-img" href="cover.svg" media-type="image/svg+xml" properties="cover-image"/>
    <item id="ch1" href="ch1.xhtml" media-type="application/xhtml+xml"/>
  </manifest>
  <spine><itemref idref="ch1"/></spine>
</package>`,
      "OEBPS/nav.xhtml":
        '<?xml version="1.0" encoding="utf-8"?><html xmlns="http://www.w3.org/1999/xhtml" xmlns:epub="http://www.idpf.org/2007/ops"><body><nav epub:type="toc"><ol><li><a href="ch1.xhtml">第一章</a></li></ol></nav></body></html>',
      "OEBPS/style.css": "p { text-indent: 2em; line-height: 1.8; }",
      "OEBPS/cover.svg": '<svg xmlns="http://www.w3.org/2000/svg" width="400" height="600"/>',
      "OEBPS/ch1.xhtml": `<?xml version="1.0" encoding="utf-8"?>
<html xmlns="http://www.w3.org/1999/xhtml" xmlns:epub="http://www.idpf.org/2007/ops">
<head><link rel="stylesheet" href="style.css"/></head>
<body>
  <h1>第一章 · 星夜</h1>
  <p>天空流淌着<ruby>銀河<rt>ぎんが</rt></ruby>的微光<a epub:type="noteref" href="#fn1">1</a>。</p>
  <aside epub:type="footnote" id="fn1"><p>1. 银河注记。</p></aside>
</body></html>`,
    });

    const inspect = await inspectEpub(cleanEpub);
    assert.equal(inspect.metadata.title, "星夜测试集");
    assert.equal(inspect.cover.path, "OEBPS/cover.svg");
    assert.equal(inspect.chapters.length, 1);
    assert.equal(inspect.chapters[0].hasRuby, true);
    assert.equal(inspect.chapters[0].footnoteRefCount, 1);

    const validation = await validateEpub(cleanEpub);
    assert.equal(validation.ok, true);
    assert.equal(validation.summary.error, 0);
    assert.equal(validation.summary.warn, 0);

    const extracted = await extractChapterStructure(cleanEpub, 0);
    assert.equal(extracted.title, "第一章 · 星夜");
    // Clean base text must strip <rt> readings while keeping structured rubies!
    assert.equal(extracted.blocks[1].text, "天空流淌着銀河的微光1。");
    assert.deepEqual(extracted.blocks[1].rubies, [{ base: "銀河", reading: "ぎんが" }]);
    assert.deepEqual(extracted.blocks[1].footnoteRefs, [{ label: "1", href: "#fn1" }]);
    assert.deepEqual(extracted.footnotes, [{ id: "fn1", text: "1. 银河注记。" }]);
  });

  it("extracts table cells, checks inline styles & multi-column td widths, resolves cross-chapter footnotes, and supports strict mode", async () => {
    const richEpub = writeEpub("rich.epub", {
      mimetype: "application/epub+zip",
      "META-INF/container.xml":
        '<?xml version="1.0"?><container version="1.0" xmlns="urn:oasis:names:tc:opendocument:xmlns:container"><rootfiles><rootfile full-path="OEBPS/content.opf" media-type="application/oebps-package+xml"/></rootfiles></container>',
      "OEBPS/content.opf": `<?xml version="1.0" encoding="utf-8"?>
<package xmlns="http://www.idpf.org/2007/opf" version="3.0" unique-identifier="uid">
  <metadata xmlns:dc="http://purl.org/dc/elements/1.1/">
    <dc:identifier id="uid">urn:test:rich</dc:identifier>
    <dc:title>表格与跨章注释测试</dc:title>
  </metadata>
  <manifest>
    <item id="nav" href="nav.xhtml" media-type="application/xhtml+xml" properties="nav"/>
    <item id="css" href="style.css" media-type="text/css"/>
    <item id="ch1" href="ch1.xhtml" media-type="application/xhtml+xml"/>
    <item id="notes" href="notes.xhtml" media-type="application/xhtml+xml"/>
  </manifest>
  <spine><itemref idref="ch1"/><itemref idref="notes"/></spine>
</package>`,
      "OEBPS/nav.xhtml":
        '<?xml version="1.0" encoding="utf-8"?><html xmlns="http://www.w3.org/1999/xhtml" xmlns:epub="http://www.idpf.org/2007/ops"><body><nav epub:type="toc"><ol><li><a href="ch1.xhtml">第一章</a></li><li><a href="notes.xhtml">尾注</a></li></ol></nav></body></html>',
      "OEBPS/style.css": "td { width: 300px; }",
      "OEBPS/ch1.xhtml": `<?xml version="1.0" encoding="utf-8"?>
<html xmlns="http://www.w3.org/1999/xhtml" xmlns:epub="http://www.idpf.org/2007/ops">
<head><link rel="stylesheet" href="style.css"/></head>
<body>
  <p style="color:#000000">带跨章注释<a epub:type="noteref" href="notes.xhtml#end1">[1]</a>与坏注释<a epub:type="noteref" href="notes.xhtml#missing">[2]</a></p>
  <table><tr><th>列一</th><th>列二</th></tr><tr><td>数据A</td><td>数据B</td></tr></table>
</body></html>`,
      "OEBPS/notes.xhtml": `<?xml version="1.0" encoding="utf-8"?>
<html xmlns="http://www.w3.org/1999/xhtml" xmlns:epub="http://www.idpf.org/2007/ops">
<body><aside epub:type="footnote" id="end1"><p>1. 合法尾注。</p></aside></body></html>`,
    });

    const extracted = await extractChapterStructure(richEpub, 0);
    const cellTexts = extracted.blocks.filter((b) => b.tag === "th" || b.tag === "td").map((b) => b.text);
    assert.deepEqual(cellTexts, ["列一", "列二", "数据A", "数据B"]);

    const normal = await validateEpub(richEpub);
    assert.equal(normal.ok, true);
    assert.equal(normal.hasWarnings, true);
    const coverDiag = normal.diagnostics.find((d) => d.code === "cover.missing");
    assert.equal(coverDiag?.file, "OEBPS/content.opf");
    assert.ok(normal.diagnostics.some((d) => d.code === "css.dark-mode-hardcoded-color" && d.file === "OEBPS/ch1.xhtml"));
    assert.ok(normal.diagnostics.some((d) => d.code === "css.fixed-width-overflow" && d.file === "OEBPS/style.css"));
    const fnDiags = normal.diagnostics.filter((d) => d.code === "footnote.broken-target");
    assert.equal(fnDiags.length, 1);
    assert.ok(fnDiags[0].detail.includes("#missing"));

    const strict = await validateEpub(richEpub, { strict: true });
    assert.equal(strict.ok, false);
  });

  it("detects upstream authoring traps: dark-mode hard-coded black, fixed-px width, broken image, broken TOC, broken footnote", async () => {
    const brokenEpub = writeEpub("broken.epub", {
      mimetype: "application/epub+zip",
      "META-INF/container.xml":
        '<?xml version="1.0"?><container version="1.0" xmlns="urn:oasis:names:tc:opendocument:xmlns:container"><rootfiles><rootfile full-path="OEBPS/content.opf" media-type="application/oebps-package+xml"/></rootfiles></container>',
      "OEBPS/content.opf": `<?xml version="1.0" encoding="utf-8"?>
<package xmlns="http://www.idpf.org/2007/opf" version="3.0" unique-identifier="uid">
  <metadata xmlns:dc="http://purl.org/dc/elements/1.1/">
    <dc:identifier id="uid">urn:test:broken</dc:identifier>
    <dc:title>缺陷测试书</dc:title>
  </metadata>
  <manifest>
    <item id="nav" href="nav.xhtml" media-type="application/xhtml+xml" properties="nav"/>
    <item id="css" href="style.css" media-type="text/css"/>
    <item id="ch1" href="ch1.xhtml" media-type="application/xhtml+xml"/>
  </manifest>
  <spine><itemref idref="ch1"/></spine>
</package>`,
      "OEBPS/nav.xhtml":
        '<?xml version="1.0" encoding="utf-8"?><html xmlns="http://www.w3.org/1999/xhtml" xmlns:epub="http://www.idpf.org/2007/ops"><body><nav epub:type="toc"><ol><li><a href="missing-chapter.xhtml">断链目录</a></li></ol></nav></body></html>',
      "OEBPS/style.css": "body { color: #000000; background: #ffffff; } table { width: 920px; }",
      "OEBPS/ch1.xhtml": `<?xml version="1.0" encoding="utf-8"?>
<html xmlns="http://www.w3.org/1999/xhtml" xmlns:epub="http://www.idpf.org/2007/ops">
<head><link rel="stylesheet" href="style.css"/></head>
<body>
  <p>带断链图片和断链脚注<a epub:type="noteref" href="#fn-missing">1</a></p>
  <img src="images/missing.png" alt="missing"/>
</body></html>`,
    });

    const validation = await validateEpub(brokenEpub);
    assert.equal(validation.ok, false);
    const codes = new Set(validation.diagnostics.map((d) => d.code));
    assert.ok(codes.has("cover.missing"));
    assert.ok(codes.has("toc.broken-href"));
    assert.ok(codes.has("image.broken-src"));
    assert.ok(codes.has("footnote.broken-target"));
    assert.ok(codes.has("css.dark-mode-hardcoded-color"));
    assert.ok(codes.has("css.dark-mode-hardcoded-bg"));
    assert.ok(codes.has("css.fixed-width-overflow"));
  });

  it("exposes machine-readable reader capabilities for upstream generators", () => {
    const caps = getReaderCapabilities();
    assert.equal(caps.reader, "SeLis");
    assert.ok(caps.themes.includes("night"));
    assert.equal(caps.viewportPresets["desktop-spread"].width, 1440);
  });
});
