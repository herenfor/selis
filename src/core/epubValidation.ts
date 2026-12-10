/**
 * EPUB 包结构校验（纯逻辑）。
 *
 * 只回答两个问题：
 * 1. 这个文件还能不能读（fatal）；
 * 2. 能读的话，哪些结构问题会让内容缺失（major 弹窗 / minor 提示条）。
 *
 * 除解析 container.xml 外，不读 ZIP 字节、不依赖 React/文案；调用方把已经
 * 解析出的目录、manifest、spine 路径传进来。这样 Windows/Android/Web 三条开书路径
 * 可以用同一份判断，导入侧的 Rust 只负责把最明显的坏文件挡在书架外。
 *
 * 分级口径（2026-11-30 与用户确认）：
 * - fatal：没有可阅读内容，整页错误；
 * - major：缺章节/缺关键资源/结构声明失效，首次打开弹窗；
 * - minor：目录回退、缺 viewport 等，顶部提示条即可。
 */
import { hasParserError, parseXmlText } from "./parseXml";

export type EpubIssueCode =
  // 无法打开
  | "epub.not-zip"
  | "epub.missing-container"
  | "epub.bad-container"
  | "epub.missing-opf"
  | "epub.bad-opf"
  | "epub.empty-spine"
  | "epub.missing-chapters"
  // 能打开但内容可能缺失
  | "epub.missing-mimetype"
  | "epub.bad-mimetype"
  | "epub.spine-item-missing"
  | "epub.chapter-file-missing"
  | "epub.resource-missing"
  | "epub.resource-not-in-manifest"
  // 轻微
  | "epub.toc-missing"
  | "epub.version-unknown"
  | "epub.fixed-layout-no-viewport"
  | "epub.spine-not-xhtml";

export type EpubIssueSeverity = "fatal" | "major" | "minor";

export interface EpubStructureIssue {
  readonly code: EpubIssueCode;
  readonly severity: EpubIssueSeverity;
  /** 技术细节（路径、数量、原始错误）；UI 只作为详情展示，不翻译。 */
  readonly detail: string;
  /** 涉及的数量；没有数量概念时为 1。 */
  readonly count: number;
}

export interface BookStructureReport {
  /** 非 null 表示这本书打不开；此时不会创建 Book。 */
  readonly fatal: EpubStructureIssue | null;
  /** 实质缺失：缺章节、缺关键资源、spine 声明失效。 */
  readonly major: readonly EpubStructureIssue[];
  /** 轻微：目录回退、缺 viewport、章节媒体类型不规范。 */
  readonly minor: readonly EpubStructureIssue[];
}

/** 开书失败的可识别错误；UI 按 code 给出原因和建议。 */
export class EpubFormatError extends Error {
  readonly issue: EpubStructureIssue;

  constructor(code: EpubIssueCode, detail: string, count = 1) {
    super(detail || code);
    this.name = "EpubFormatError";
    this.issue = {
      code,
      severity: "fatal",
      detail: detail || code,
      count: Math.max(1, count),
    };
  }

  get code(): EpubIssueCode {
    return this.issue.code;
  }

  get detail(): string {
    return this.issue.detail;
  }
}

/** 只用于 fatal 错误码；severity 由调用方保证。 */
export function epubFormatError(code: EpubIssueCode, detail: string, count = 1): EpubFormatError {
  return new EpubFormatError(code, detail, count);
}

/** 路径保留百分号编码，由 archiveRootPath 解析为 ZIP 键。 */
export async function parseContainerRootfile(xml: string): Promise<string> {
  const doc = await parseXmlText(xml);
  if (hasParserError(doc)) return "";
  return doc.getElementsByTagNameNS("*", "rootfile").item(0)?.getAttribute("full-path") ?? "";
}

/** 没有 container.xml / 没有 rootfile 时抛出可识别的 fatal 错误。 */
export async function assertContainer(containerXml: string | null | undefined): Promise<string> {
  if (containerXml === null || containerXml === undefined) {
    throw new EpubFormatError("epub.missing-container", "META-INF/container.xml");
  }
  const opfPath = await parseContainerRootfile(containerXml);
  if (!opfPath) {
    throw new EpubFormatError("epub.bad-container", "container.xml 没有 rootfile full-path");
  }
  return opfPath;
}

/** rootfile 指向的 OPF 不存在时抛出。 */
export function assertOpf(opfXml: string | null | undefined, opfPath: string): asserts opfXml is string {
  if (opfXml === null || opfXml === undefined) {
    throw new EpubFormatError("epub.missing-opf", opfPath);
  }
}

/** OPF 不是合法 XML / 没有 package 时抛出。 */
export function assertParsedOpf(valid: boolean, opfPath: string): void {
  if (!valid) {
    throw new EpubFormatError("epub.bad-opf", opfPath);
  }
}

/** spine 为空（或全部 itemref 都无效）时抛出。 */
export function assertSpine(spineLength: number): void {
  if (spineLength === 0) {
    throw new EpubFormatError("epub.empty-spine", "spine 没有可阅读的条目");
  }
}

export interface UnlistedResource {
  /** ZIP 内部键：文件存在，但没有出现在 OPF manifest 中。 */
  readonly path: string;
  readonly mediaType: string;
  /** 第一个引用它的章节/样式表路径，便于诊断。 */
  readonly source: string;
}

export interface ManifestResource {
  /** 已解析的 ZIP 内部键；无效 href 时为空串（调用方跳过）。 */
  readonly path: string;
  readonly mediaType: string;
  readonly properties: readonly string[];
  /** 绝对 URL 或 properties="remote-resources"：不要求容器内有文件。 */
  readonly remote: boolean;
}

export interface BookStructureInput {
  /** ZIP 中央目录里的原始条目名。 */
  readonly entries: ReadonlySet<string>;
  /** mimetype 条目的文本内容；条目不存在时为 null/undefined。 */
  readonly mimetype?: string | null;
  /** spine 解析后的 ZIP 内部键（已剔除无效 itemref）。 */
  readonly spinePaths: readonly string[];
  /** OPF spine 里被跳过的 itemref 数量（idref 缺失或 manifest 找不到）。 */
  readonly spineSkipped: number;
  readonly manifest: readonly ManifestResource[];
  /** 章节/样式表实际引用、ZIP 中存在但未列入 manifest 的资源。 */
  readonly unlistedResources?: readonly UnlistedResource[];
  readonly hasNav: boolean;
  readonly hasNcx: boolean;
  /** OPF package@version 是否有可识别声明。 */
  readonly versionDeclared: boolean;
  readonly fixedLayout: boolean;
  readonly viewport?: string;
}

const CSS_OR_FONT = /(?:^text\/css$|^font\/|^application\/(?:font|vnd\.ms-opentype|vnd\.ms-fontobject|x-font)|\.(?:css|woff2?|ttf|otf|eot)$)/i;

function isStructuralResource(item: Pick<ManifestResource, "path" | "mediaType">): boolean {
  return CSS_OR_FONT.test(item.mediaType) || CSS_OR_FONT.test(item.path);
}

function issue(
  code: EpubIssueCode,
  severity: EpubIssueSeverity,
  detail: string,
  count = 1,
): EpubStructureIssue {
  return { code, severity, detail, count: Math.max(1, count) };
}

/**
 * 解析完成后的结构检查。fatal 只会在「spine 文档全部缺失」时出现；
 * 其余问题按 major/minor 返回，由 UI 决定弹窗还是提示条。
 */
export function inspectBookStructure(input: BookStructureInput): BookStructureReport {
  const issues: EpubStructureIssue[] = [];

  const mimetype = (input.mimetype ?? "").trim();
  if (!mimetype) {
    issues.push(issue("epub.missing-mimetype", "major", ""));
  } else if (mimetype !== "application/epub+zip") {
    issues.push(issue("epub.bad-mimetype", "major", `mimetype = ${mimetype}`));
  }

  if (input.spineSkipped > 0) {
    issues.push(issue("epub.spine-item-missing", "major", "", input.spineSkipped));
  }

  const missingSpine = input.spinePaths.filter((path) => !input.entries.has(path));
  if (missingSpine.length > 0) {
    const all = missingSpine.length === input.spinePaths.length;
    issues.push(
      issue(
        all ? "epub.missing-chapters" : "epub.chapter-file-missing",
        all ? "fatal" : "major",
        missingSpine.slice(0, 3).join("、"),
        missingSpine.length,
      ),
    );
  }

  const spineSet = new Set(input.spinePaths);
  const missingResources = input.manifest.filter(
    (item) =>
      item.path.length > 0 &&
      !item.remote &&
      !item.properties.includes("nav") &&
      item.mediaType !== "application/x-dtbncx+xml" &&
      // 章节文件缺失已由 chapter-file-missing 报告，不重复算资源。
      !spineSet.has(item.path) &&
      !input.entries.has(item.path),
  );
  if (missingResources.length > 0) {
    const structural = missingResources.some(isStructuralResource);
    issues.push(
      issue(
        "epub.resource-missing",
        structural || missingResources.length >= 3 ? "major" : "minor",
        missingResources.slice(0, 3).map((item) => item.path).join("、"),
        missingResources.length,
      ),
    );
  }

  const unlisted = input.unlistedResources ?? [];
  if (unlisted.length > 0) {
    const structural = unlisted.some((item) => isStructuralResource(item));
    issues.push(
      issue(
        "epub.resource-not-in-manifest",
        structural || unlisted.length >= 3 ? "major" : "minor",
        unlisted.slice(0, 3).map((item) => item.path).join("、"),
        unlisted.length,
      ),
    );
  }

  if (!input.hasNav && !input.hasNcx) {
    issues.push(issue("epub.toc-missing", "minor", "nav / NCX 均不存在"));
  }

  if (!input.versionDeclared) {
    issues.push(issue("epub.version-unknown", "minor", ""));
  }

  if (input.fixedLayout && !input.viewport) {
    issues.push(issue("epub.fixed-layout-no-viewport", "minor", "rendition:layout=pre-paginated"));
  }

  const nonXhtml = input.manifest.filter(
    (item) => spineSet.has(item.path) && item.mediaType.length > 0 && !/application\/xhtml\+xml/i.test(item.mediaType),
  );
  if (nonXhtml.length > 0) {
    issues.push(
      issue(
        "epub.spine-not-xhtml",
        "minor",
        nonXhtml.slice(0, 3).map((item) => `${item.path} (${item.mediaType})`).join("、"),
        nonXhtml.length,
      ),
    );
  }

  const fatal = issues.find((item) => item.severity === "fatal") ?? null;
  return {
    fatal,
    major: issues.filter((item) => item.severity === "major"),
    minor: issues.filter((item) => item.severity === "minor"),
  };
}

/** fatal 存在时抛出，调用方不再创建 Book。 */
export function throwIfFatal(report: BookStructureReport): void {
  if (report.fatal) {
    throw new EpubFormatError(report.fatal.code, report.fatal.detail, report.fatal.count);
  }
}

export function hasMajorIssues(report: BookStructureReport | undefined | null): boolean {
  return Boolean(report && report.major.length > 0);
}

/** 弹窗/提示条共用的总问题数；fatal 不计入（fatal 走错误页）。 */
export function structureIssueCount(report: BookStructureReport): number {
  return report.major.length + report.minor.length;
}

/** 弹窗和提示条展示顺序：major 在前，minor 在后。 */
export function structureIssues(report: BookStructureReport): readonly EpubStructureIssue[] {
  return [...report.major, ...report.minor];
}
