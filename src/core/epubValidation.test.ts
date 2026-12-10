import { describe, expect, it } from "vitest";
import {
  EpubFormatError,
  assertContainer,
  assertOpf,
  assertParsedOpf,
  assertSpine,
  inspectBookStructure,
  parseContainerRootfile,
  structureIssueCount,
  structureIssues,
  throwIfFatal,
  type BookStructureInput,
  type ManifestResource,
} from "./epubValidation";
import { archiveRootPath } from "./archiveReferences";

const containerXml = (opfPath = "OEBPS/content.opf") =>
  `<?xml version="1.0"?><container version="1.0" xmlns="urn:oasis:names:tc:opendocument:xmlns:container"><rootfiles><rootfile full-path="${opfPath}" media-type="application/oebps-package+xml"/></rootfiles></container>`;

const resource = (path: string, mediaType: string, extra: Partial<ManifestResource> = {}): ManifestResource => ({
  path,
  mediaType,
  properties: [],
  remote: false,
  ...extra,
});

function input(overrides: Partial<BookStructureInput> = {}): BookStructureInput {
  return {
    entries: new Set(["mimetype", "META-INF/container.xml", "OEBPS/content.opf", "OEBPS/ch1.xhtml"]),
    mimetype: "application/epub+zip",
    spinePaths: ["OEBPS/ch1.xhtml"],
    spineSkipped: 0,
    manifest: [resource("OEBPS/ch1.xhtml", "application/xhtml+xml")],
    hasNav: true,
    hasNcx: false,
    versionDeclared: true,
    fixedLayout: false,
    ...overrides,
  };
}

describe("EPUB 包结构：致命错误", () => {
  it("container.xml 缺失或没有 rootfile 时给出可识别错误", async () => {
    await expect(assertContainer(null)).rejects.toMatchObject({ code: "epub.missing-container" });
    await expect(assertContainer('<container><!-- <rootfile full-path="decoy.opf"/> --></container>'))
      .rejects.toMatchObject({ code: "epub.bad-container" });
    await expect(assertContainer('<container><rootfile full-path="book.opf"/></wrong>'))
      .rejects.toMatchObject({ code: "epub.bad-container" });
  });

  it.each([
    ["OEBPS/content.opf", "OEBPS/content.opf"],
    ["My%20Book/content.opf", "My Book/content.opf"],
    ["/OEBPS/content.opf", "OEBPS/content.opf"],
    ["A&amp;B/content.opf", "A&B/content.opf"],
  ])("resolves container rootfile %s to %s", async (path, expected) => {
    const xml = containerXml(path).replace("<rootfiles>", '<rootfiles><!-- <rootfile full-path="decoy.opf"/> -->');
    expect(archiveRootPath(undefined, await parseContainerRootfile(xml))).toBe(expected);
  });

  it("OPF 缺失、非法、spine 为空分别对应不同 code", () => {
    expect(() => assertOpf(null, "OEBPS/content.opf")).toThrow(EpubFormatError);
    try {
      assertOpf(null, "OEBPS/content.opf");
    } catch (error) {
      expect((error as EpubFormatError).code).toBe("epub.missing-opf");
    }
    expect(() => assertParsedOpf(false, "OEBPS/content.opf")).toThrow(/content\.opf/);
    expect(() => assertSpine(0)).toThrow(/spine/);
  });

  it("spine 文档全部缺失时报告 fatal，并由 throwIfFatal 抛出", () => {
    const report = inspectBookStructure(
      input({
        entries: new Set(["mimetype", "META-INF/container.xml", "OEBPS/content.opf"]),
        spinePaths: ["OEBPS/ch1.xhtml", "OEBPS/ch2.xhtml"],
      }),
    );
    expect(report.fatal?.code).toBe("epub.missing-chapters");
    expect(report.fatal?.count).toBe(2);
    expect(() => throwIfFatal(report)).toThrow(EpubFormatError);
  });
});

describe("EPUB 包结构：可读但内容缺失", () => {
  it("缺 mimetype 或内容错误只警告，不阻止阅读", () => {
    expect(inspectBookStructure(input({ mimetype: null })).major[0]?.code).toBe("epub.missing-mimetype");
    expect(inspectBookStructure(input({ mimetype: "application/zip" })).major[0]?.code).toBe("epub.bad-mimetype");
    expect(inspectBookStructure(input({ mimetype: null })).fatal).toBeNull();
  });

  it("部分章节文件缺失为 major，并保留路径，不重复算资源缺失", () => {
    const report = inspectBookStructure(
      input({
        spinePaths: ["OEBPS/ch1.xhtml", "OEBPS/ch2.xhtml"],
        manifest: [
          resource("OEBPS/ch1.xhtml", "application/xhtml+xml"),
          resource("OEBPS/ch2.xhtml", "application/xhtml+xml"),
        ],
      }),
    );
    const issue = report.major.find((item) => item.code === "epub.chapter-file-missing");
    expect(issue?.count).toBe(1);
    expect(issue?.detail).toContain("OEBPS/ch2.xhtml");
    expect(report.major.some((item) => item.code === "epub.resource-missing")).toBe(false);
  });

  it("spine 引用失效单独计数", () => {
    const report = inspectBookStructure(input({ spineSkipped: 2 }));
    expect(report.major.find((item) => item.code === "epub.spine-item-missing")?.count).toBe(2);
  });

  it("缺 CSS/字体为 major，缺少量图片为 minor，缺三张以上图片为 major", () => {
    const css = inspectBookStructure(
      input({ manifest: [resource("OEBPS/style.css", "text/css"), resource("OEBPS/ch1.xhtml", "application/xhtml+xml")] }),
    );
    expect(css.major.some((item) => item.code === "epub.resource-missing")).toBe(true);

    const oneImage = inspectBookStructure(
      input({ manifest: [resource("OEBPS/a.jpg", "image/jpeg"), resource("OEBPS/ch1.xhtml", "application/xhtml+xml")] }),
    );
    expect(oneImage.minor.some((item) => item.code === "epub.resource-missing")).toBe(true);

    const images = ["a.jpg", "b.jpg", "c.jpg"].map((name) => resource(`OEBPS/${name}`, "image/jpeg"));
    const threeImages = inspectBookStructure(
      input({ manifest: [...images, resource("OEBPS/ch1.xhtml", "application/xhtml+xml")] }),
    );
    expect(threeImages.major.some((item) => item.code === "epub.resource-missing")).toBe(true);
  });

  it("引用了 ZIP 内但未列入 manifest 的图片/资源会单独提示", () => {
    const one = inspectBookStructure(
      input({
        unlistedResources: [
          { path: "OEBPS/Images/extra.png", mediaType: "image/png", source: "OEBPS/ch1.xhtml" },
        ],
      }),
    );
    const oneIssue = one.minor.find((item) => item.code === "epub.resource-not-in-manifest");
    expect(oneIssue?.count).toBe(1);
    expect(oneIssue?.detail).toContain("OEBPS/Images/extra.png");
    expect(one.major.some((item) => item.code === "epub.resource-not-in-manifest")).toBe(false);

    const three = inspectBookStructure(
      input({
        unlistedResources: ["a.jpg", "b.jpg", "c.jpg"].map((name) => ({
          path: `OEBPS/Images/${name}`,
          mediaType: "image/jpeg",
          source: "OEBPS/ch1.xhtml",
        })),
      }),
    );
    expect(three.major.find((item) => item.code === "epub.resource-not-in-manifest")?.count).toBe(3);

    const css = inspectBookStructure(
      input({
        unlistedResources: [
          { path: "OEBPS/style.css", mediaType: "text/css", source: "OEBPS/ch1.xhtml" },
        ],
      }),
    );
    expect(css.major.some((item) => item.code === "epub.resource-not-in-manifest")).toBe(true);
  });

  it("远程资源不要求容器内有文件", () => {
    const report = inspectBookStructure(
      input({
        manifest: [
          resource("https://example.com/cover.jpg", "image/jpeg", { remote: true }),
          resource("OEBPS/ch1.xhtml", "application/xhtml+xml"),
        ],
      }),
    );
    expect(report.major).toHaveLength(0);
    expect(report.minor).toHaveLength(0);
  });
});

describe("EPUB 包结构：轻微问题", () => {
  it("目录回退、版本未声明、固定版式缺 viewport、非 XHTML 章节走 minor", () => {
    const report = inspectBookStructure(
      input({
        hasNav: false,
        hasNcx: false,
        versionDeclared: false,
        fixedLayout: true,
        manifest: [resource("OEBPS/ch1.xhtml", "text/html")],
      }),
    );
    const codes = report.minor.map((item) => item.code);
    expect(codes).toEqual(
      expect.arrayContaining([
        "epub.toc-missing",
        "epub.version-unknown",
        "epub.fixed-layout-no-viewport",
        "epub.spine-not-xhtml",
      ]),
    );
    expect(report.fatal).toBeNull();
  });

  it("干净的书没有任何问题，问题顺序 major 在前", () => {
    const clean = inspectBookStructure(input());
    expect(clean.fatal).toBeNull();
    expect(clean.major).toHaveLength(0);
    expect(clean.minor).toHaveLength(0);

    const mixed = inspectBookStructure(input({ mimetype: null, hasNav: false, hasNcx: false }));
    expect(structureIssueCount(mixed)).toBe(2);
    expect(structureIssues(mixed)[0]?.severity).toBe("major");
    expect(structureIssues(mixed)[1]?.severity).toBe("minor");
  });
});
