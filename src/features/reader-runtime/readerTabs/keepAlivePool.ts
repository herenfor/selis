/**
 * 桌面端多标签页 LRU 保活池（P1-02）。
 *
 * 核心不变量：
 * 1. 默认最多保活 `DEFAULT_MAX_KEEP_ALIVE_TABS = 3` 本已打开的书籍会话与 DOM 容器；
 *    超出上限时按 LRU 淘汰最久未访问的非活动标签，并返回被淘汰项交由宿主释放
 *    `ResourceServer.revokeAll()`、`disposeBook()` 与 `ProgressLease`。
 * 2. `mountOrderedEntries()` 始终保持稳定的插入/挂载顺序，切换活跃标签只刷新
 *    `recency` 顺序而绝不重排 DOM 节点（重排 iframe 会触发整页重载）。
 * 3. 本模块纯 TypeScript、零 DOM／React 依赖，可直接单测所有 LRU 淘汰与所有权语义。
 */
import type { Book } from "../../../core/types";
import type { BookContentPermissions } from "../../../render/bookContent/permissions";
import type { ChapterState, MediaReadingAnchor } from "../../../render/paginator";
import type { ResourceServer } from "../../../render/resources";
import type { ChapterCountCollection } from "../../../ui/chapterCounts";
import type { ContentAxis } from "../../../ui/readerProgressAxis";
import type { ProgressLease } from "../../../ui/portableState/ownedProgressSessions";
import type { ReaderNavigationHistory, ReaderNavigationPosition } from "../../../ui/readerNavigationHistory";
import type { ReaderHandle } from "../../../ui/ReaderView";

export const DEFAULT_MAX_KEEP_ALIVE_TABS = 3;

export interface KeptTabPersistedAnchor {
  readonly index: number;
  readonly ratio: number;
  readonly anchorTextOffset: number | null;
  readonly anchorTextSnippet: string | null;
  readonly mediaAnchor?: MediaReadingAnchor | null;
}

export interface KeptAliveTabSession {
  readonly id: string;
  readonly bookKey: string;
  readonly book: Book;
  readonly server: ResourceServer;
  readonly countCacheKey: string | null;
  readonly generation: number;
  progressLease: ProgressLease | null;
  spineIndex: number;
  anchor: string | undefined;
  anchorNonce: number;
  startAtEnd: { nonce: number; atEnd: boolean };
  initialPage: number | null;
  initialAnchor: KeptTabPersistedAnchor | null;
  initialAlignment: "reading-line" | "context";
  chapterCounts: ChapterCountCollection;
  baselineProgressPct: number;
  contentAxis: ContentAxis | null;
  readerHistory: ReaderNavigationHistory;
  lastStablePosition: ReaderNavigationPosition;
  chapterState: ChapterState;
  displayReady: boolean;
  displayedOnce: boolean;
  /** 绑定到本标签所属 Book 的联网/脚本授权快照，杜绝跨书透传前台授权。 */
  bookContentPermissions?: BookContentPermissions;
  readerHandle: ReaderHandle | null;
}

export interface UpsertKeepAliveResult {
  /** 同 ID 被新会话（如重载编码）替换下来的旧会话，需由宿主释放资源。 */
  readonly replaced: KeptAliveTabSession | null;
  /** 超出 LRU 上限被淘汰的旧标签列表（按最旧优先）。 */
  readonly evicted: readonly KeptAliveTabSession[];
}

export class ReaderTabKeepAlivePool {
  private readonly items = new Map<string, KeptAliveTabSession>();
  /** LRU 顺序：索引 0 最久未使用，末尾最近使用（MRU）。 */
  private recency: string[] = [];
  private readonly maxAlive: number;

  constructor(maxAlive = DEFAULT_MAX_KEEP_ALIVE_TABS) {
    this.maxAlive = Math.max(1, Math.floor(maxAlive));
  }

  get capacity(): number {
    return this.maxAlive;
  }

  get size(): number {
    return this.items.size;
  }

  has(id: string): boolean {
    return this.items.has(id);
  }

  get(id: string): KeptAliveTabSession | undefined {
    return this.items.get(id);
  }

  /** 按稳定挂载顺序返回所有保活标签，切标签时绝不改变数组元素次序以免重挂 iframe。 */
  mountOrderedEntries(): KeptAliveTabSession[] {
    return [...this.items.values()];
  }

  /** 返回当前 LRU→MRU 顺序的标签 ID（用于调试与单测断言）。 */
  recencyOrder(): readonly string[] {
    return [...this.recency];
  }

  /** 插入或替换一个保活标签并标记为 MRU；超出容量时淘汰最久未使用的其他标签。 */
  upsert(session: KeptAliveTabSession): UpsertKeepAliveResult {
    const existing = this.items.get(session.id) ?? null;
    const replaced =
      existing && (existing.book !== session.book || existing.server !== session.server)
        ? existing
        : null;
    this.items.set(session.id, session);
    this.touchRecency(session.id);

    const evicted: KeptAliveTabSession[] = [];
    while (this.items.size > this.maxAlive && this.recency.length > 1) {
      const oldestId = this.recency.find((candidateId) => candidateId !== session.id);
      if (!oldestId) break;
      const victim = this.items.get(oldestId);
      this.items.delete(oldestId);
      this.recency = this.recency.filter((candidateId) => candidateId !== oldestId);
      if (victim) evicted.push(victim);
    }

    return { replaced, evicted };
  }

  /** 就地更新已保活标签的运行快照，不改变挂载顺序与 LRU 顺序。 */
  update(id: string, patch: Partial<Omit<KeptAliveTabSession, "id" | "bookKey" | "book" | "server">>): boolean {
    const entry = this.items.get(id);
    if (!entry) return false;
    Object.assign(entry, patch);
    return true;
  }

  /** 瞬时激活已保活标签：仅刷新 MRU 优先级，不改 DOM 挂载顺序。 */
  activate(id: string): KeptAliveTabSession | null {
    const entry = this.items.get(id);
    if (!entry) return null;
    this.touchRecency(id);
    return entry;
  }

  /** 移除指定标签（关闭标签、删书、移书）并返回以便宿主释放全部资源。 */
  remove(id: string): KeptAliveTabSession | null {
    const entry = this.items.get(id);
    if (!entry) return null;
    this.items.delete(id);
    this.recency = this.recency.filter((candidateId) => candidateId !== id);
    return entry;
  }

  /** 保留满足断言的标签，返回被剔除的标签列表以供统一释放资源。 */
  prune(keep: (id: string) => boolean): KeptAliveTabSession[] {
    const removed: KeptAliveTabSession[] = [];
    for (const [id, entry] of [...this.items.entries()]) {
      if (!keep(id)) {
        this.items.delete(id);
        this.recency = this.recency.filter((candidateId) => candidateId !== id);
        removed.push(entry);
      }
    }
    return removed;
  }

  /** 清空池并返回所有条目（离开阅读器回书架、切书架空间或关闭窗口时调用）。 */
  drainAll(): KeptAliveTabSession[] {
    const all = [...this.items.values()];
    this.items.clear();
    this.recency = [];
    return all;
  }

  ownsBook(book: Book | null | undefined): boolean {
    if (!book) return false;
    for (const entry of this.items.values()) {
      if (entry.book === book) return true;
    }
    return false;
  }

  ownsServer(server: ResourceServer | null | undefined): boolean {
    if (!server) return false;
    for (const entry of this.items.values()) {
      if (entry.server === server) return true;
    }
    return false;
  }

  ownsLease(lease: ProgressLease | null | undefined): boolean {
    if (!lease) return false;
    for (const entry of this.items.values()) {
      if (entry.progressLease === lease) return true;
    }
    return false;
  }

  private touchRecency(id: string): void {
    this.recency = this.recency.filter((candidateId) => candidateId !== id);
    this.recency.push(id);
  }
}
