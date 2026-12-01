import type { MessageKey } from "../localization/catalog";
import type { EpubIssueCode } from "../../core/epubValidation";

/** 弹窗/提示条里的问题标签。 */
export const BOOK_STRUCTURE_ISSUE_LABEL = {
  "epub.not-zip": "bookStructure.reason.notZip",
  "epub.missing-container": "bookStructure.reason.missingContainer",
  "epub.bad-container": "bookStructure.reason.badContainer",
  "epub.missing-opf": "bookStructure.reason.missingOpf",
  "epub.bad-opf": "bookStructure.reason.badOpf",
  "epub.empty-spine": "bookStructure.reason.emptySpine",
  "epub.missing-chapters": "bookStructure.reason.missingChapters",
  "epub.missing-mimetype": "bookStructure.issue.missingMimetype",
  "epub.bad-mimetype": "bookStructure.issue.badMimetype",
  "epub.spine-item-missing": "bookStructure.issue.spineItemMissing",
  "epub.chapter-file-missing": "bookStructure.issue.chapterFileMissing",
  "epub.resource-missing": "bookStructure.issue.resourceMissing",
  "epub.resource-not-in-manifest": "bookStructure.issue.resourceNotInManifest",
  "epub.toc-missing": "bookStructure.issue.tocMissing",
  "epub.version-unknown": "bookStructure.issue.versionUnknown",
  "epub.fixed-layout-no-viewport": "bookStructure.issue.fixedLayoutNoViewport",
  "epub.spine-not-xhtml": "bookStructure.issue.spineNotXhtml",
} as const satisfies Record<EpubIssueCode, MessageKey>;

/** 开书失败页的主原因；fatal 码都有独立文案。 */
export const BOOK_STRUCTURE_REASON_LABEL = {
  ...BOOK_STRUCTURE_ISSUE_LABEL,
  "epub.not-zip": "bookStructure.reason.notZip",
  "epub.missing-container": "bookStructure.reason.missingContainer",
  "epub.bad-container": "bookStructure.reason.badContainer",
  "epub.missing-opf": "bookStructure.reason.missingOpf",
  "epub.bad-opf": "bookStructure.reason.badOpf",
  "epub.empty-spine": "bookStructure.reason.emptySpine",
  "epub.missing-chapters": "bookStructure.reason.missingChapters",
} as const satisfies Record<EpubIssueCode, MessageKey>;
