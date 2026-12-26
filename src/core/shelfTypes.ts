import type { BookReviewValue } from "./bookReview/types";
import type { ReaderNote } from "./notes";
import type { BookRichMetadata } from "./types";

/**
 * 纯图片页的图内锚点（R3）。没有可解析文字时，只保存章内像素位置在窗口
 * 宽度变化后会落到图案之外；保存媒体身份与图内纵向比例才能重建同一图案。
 */
export interface MediaReadingAnchor {
  /** 媒体元素在本文档媒体列表中的顺序身份；同章重排/换设置后保持不变。 */
  index: number;
  tag: string;
  /** 源签名（id/class/viewBox/src 尾部）；顺序身份失效时用于回退匹配。 */
  signature: string;
  /** (锚点内容 y - 媒体顶) / 媒体高，图内纵向比例。 */
  ratio: number;
}

export interface Bookmark {
  id: string;
  spineIndex: number;
  page: number;
  anchorIndex: number | null;
  anchorRatio: number | null;
  /** Optional on old records; all new writes use null when unavailable. */
  anchorTextOffset?: number | null;
  anchorTextSnippet?: string | null;
  /** B-155：纯图片页的媒体身份/比例；旧记录缺省可读。 */
  mediaAnchor?: MediaReadingAnchor | null;
  /** v3 现代定位使用的 EPUB 内部章节路径；旧记录可缺省。 */
  chapterPath?: string | null;
  /** 创建时锚点所在行文字，用于列表展示 */
  text: string;
  createdAtMs: number;
}

/** 用户手动设置的阅读状态；缺省（null）表示按阅读进度自动判断。 */
export type ManualReadingStatus = "reading" | "unread" | "finished" | "shelved";

/** 书架条目（与 Rust ShelfEntry 字段一致，camelCase 序列化）。 */
export interface ShelfEntry {
  /** Canonical source chapter identity projected by the portable repository. */
  chapterPath?: string | null;
  id: string;
  title: string;
  creator: string;
  richMeta?: BookRichMetadata;
  tags?: string[];
  /** 手动阅读状态：来自本机书目表，不进入可移植存档或云同步。 */
  readingStatus?: ManualReadingStatus | null;
  /** EPUB dc:language value; old shelf rows may omit it. */
  language?: string;
  fileName: string;
  fileSize: number;
  coverMime: string;
  addedAtMs: number;
  lastReadAtMs: number;
  spineIndex: number;
  page: number;
  progressPct: number;
  anchorIndex: number | null;
  anchorRatio: number | null;
  anchorTextOffset?: number | null;
  anchorTextSnippet?: string | null;
  /** B-155：纯图片页的媒体身份/比例；旧记录缺省可读。 */
  mediaAnchor?: MediaReadingAnchor | null;
  /** EPUB 原始字节的 SHA-256；0.1.5 旧条目允许缺失并在判重时懒补。 */
  contentHash?: string;
  /** 新导入且尚未打开过：书架显示“新”标记，第一次打开后清除 */
  isNew: boolean;
  /** 该书签（随书删除；旧条目缺省为空数组） */
  bookmarks?: Bookmark[];
  /** 该书的正文笔记（随书删除；旧条目缺省为空数组） */
  notes?: ReaderNote[];
  /** 可移植个人评分与书评（随 WebDAV/备份同步，LWW 寄存器） */
  review?: BookReviewValue;
  /** 链接式书库的源文件当前是否可用；浏览器旧后端缺省视为可用。 */
  available?: boolean;
  /** Android：书留在原位置（本机文档绑定），不在书库里；旧条目缺省为否。 */
  originalLocation?: boolean;
  /** 设备缩略图缓存的实际媒体类型；不进入可移植存档。 */
  thumbnailMime?: string;
}
