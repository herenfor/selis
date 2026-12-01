import { describe, expect, it } from "vitest";
import { createElement } from "react";
import { renderToStaticMarkup } from "react-dom/server";
import { BookStructureWarningBanner, BookStructureWarningDialog } from "./BookStructureWarning";
import { BookOpenFailureView } from "./BookOpenFailureView";
import type { BookStructureReport } from "../../core/epubValidation";

const report: BookStructureReport = {
  fatal: null,
  major: [
    { code: "epub.chapter-file-missing", severity: "major", detail: "OEBPS/ch2.xhtml", count: 2 },
  ],
  minor: [
    { code: "epub.toc-missing", severity: "minor", detail: "", count: 1 },
  ],
};

describe("book structure warning UI", () => {
  it("dialog shows the total count, issue labels, counts and technical detail", () => {
    const html = renderToStaticMarkup(createElement(BookStructureWarningDialog, {
      report,
      title: "怪谈世界",
      dontAsk: false,
      onDontAskChange: () => {},
      onClose: () => {},
      onOpenLog: () => {},
    }));
    expect(html).toContain("这本书的 EPUB 结构有 2 处问题");
    expect(html).toContain("章节文件缺失");
    expect(html).toContain("2 个");
    expect(html).toContain("OEBPS/ch2.xhtml");
    expect(html).toContain("没有目录，已按章节顺序生成");
    expect(html).toContain("这本书不再提示");
    expect(html).toContain("查看诊断日志");
    expect(html).toContain("知道了");
  });

  it("shows referenced files that are missing from the OPF manifest", () => {
    const html = renderToStaticMarkup(createElement(BookStructureWarningDialog, {
      report: {
        fatal: null,
        major: [],
        minor: [{
          code: "epub.resource-not-in-manifest",
          severity: "minor",
          detail: "OEBPS/Images/extra.png",
          count: 1,
        }],
      },
      title: "怪谈世界",
      dontAsk: false,
      onDontAskChange: () => {},
      onClose: () => {},
      onOpenLog: () => {},
    }));
    expect(html).toContain("未列入 OPF 清单");
    expect(html).toContain("OEBPS/Images/extra.png");
  });

  it("banner shows the count and a details action", () => {
    const html = renderToStaticMarkup(createElement(BookStructureWarningBanner, {
      count: 2,
      onDetails: () => {},
      onClose: () => {},
    }));
    expect(html).toContain("这本书有 2 处结构问题");
    expect(html).toContain("查看详情");
  });

  it("open failure page names the book, the reason and the way back", () => {
    const html = renderToStaticMarkup(createElement(BookOpenFailureView, {
      title: "怪谈世界",
      code: "epub.missing-container",
      detail: "META-INF/container.xml",
      onBack: () => {},
    }));
    expect(html).toContain("无法打开《怪谈世界》");
    expect(html).toContain("文件不是标准 EPUB");
    expect(html).toContain("缺少 META-INF/container.xml");
    expect(html).toContain("复制诊断信息");
    expect(html).toContain("返回书架");
  });
});
