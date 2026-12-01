import { defineMessages } from "../defineMessages";

/**
 * 非标准 EPUB 的结构提示：开书失败页、首次打开弹窗、顶部提示条。
 * 技术细节（路径、原始错误）不进目录，作为数据由调用方传入。
 */
export const bookStructure = defineMessages("bookStructure", {
  "bookStructure.dialog.title": { zh: "这本书的 EPUB 结构有 {count} 处问题", note: "Modal title; {count} is the number of issues.", max: 40 },
  "bookStructure.dialog.lead": "部分章节或图片可能无法显示。这通常是文件本身的问题，不是阅读器故障。",
  "bookStructure.dialog.dontAsk": "这本书不再提示",
  "bookStructure.dialog.log": { zh: "查看诊断日志", max: 12 },
  "bookStructure.dialog.ok": { zh: "知道了", max: 8 },
  "bookStructure.dialog.close": "关闭",

  "bookStructure.banner.text": "这本书有 {count} 处结构问题，部分章节或图片可能缺失",
  "bookStructure.banner.details": { zh: "查看详情", max: 8 },
  "bookStructure.banner.close": "关闭提示",

  "bookStructure.issue.count": { zh: "{count} 个", note: "Count after an issue label." },
  "bookStructure.issue.more": { zh: "另有 {count} 个", note: "More paths not shown in the detail line." },
  "bookStructure.issue.missingMimetype": "缺少 mimetype 文件",
  "bookStructure.issue.badMimetype": "mimetype 内容不是 application/epub+zip",
  "bookStructure.issue.spineItemMissing": "spine 条目引用无效",
  "bookStructure.issue.chapterFileMissing": "章节文件缺失",
  "bookStructure.issue.resourceMissing": "资源文件缺失",
  "bookStructure.issue.resourceNotInManifest": "有图片/资源未列入 OPF 清单，无法显示",
  "bookStructure.issue.tocMissing": "没有目录，已按章节顺序生成",
  "bookStructure.issue.versionUnknown": "未声明可识别的 EPUB 版本",
  "bookStructure.issue.fixedLayoutNoViewport": "固定版式缺少 viewport",
  "bookStructure.issue.spineNotXhtml": "章节不是 XHTML",

  "bookStructure.openFailed.title": { zh: "无法打开《{title}》", max: 40 },
  "bookStructure.openFailed.badge": { zh: "文件不是标准 EPUB", max: 16 },
  "bookStructure.openFailed.explain": "文件可能不完整、已损坏，或不是真正的 EPUB。阅读器没有改动原文件。",
  "bookStructure.openFailed.hint.title": "可以试试",
  "bookStructure.openFailed.hint.convert": "用 Calibre 或 Sigil 重新导出 / 转换为 EPUB",
  "bookStructure.openFailed.hint.redownload": "重新下载或重新传输，确认文件完整",
  "bookStructure.openFailed.hint.drm": "如果来自 DRM 商店，请用支持 DRM 的阅读器打开",
  "bookStructure.openFailed.tech": "技术详情",
  "bookStructure.openFailed.copy": { zh: "复制诊断信息", max: 16 },
  "bookStructure.openFailed.copied": { zh: "已复制诊断信息", max: 20 },
  "bookStructure.openFailed.copyFailed": "复制失败，请重试",
  "bookStructure.openFailed.back": { zh: "返回书架", max: 8 },
  "bookStructure.openFailed.code": { zh: "错误码：{code}", note: "Technical error code shown in the details block." },

  "bookStructure.reason.notZip": "文件不是有效的 ZIP，可能已损坏或不是 EPUB",
  "bookStructure.reason.missingContainer": "缺少 META-INF/container.xml",
  "bookStructure.reason.badContainer": "container.xml 无效或没有 rootfile",
  "bookStructure.reason.missingOpf": "OPF 文件不存在",
  "bookStructure.reason.badOpf": "OPF 文件无效",
  "bookStructure.reason.emptySpine": "没有可阅读的章节",
  "bookStructure.reason.missingChapters": "章节文件全部缺失",
});
