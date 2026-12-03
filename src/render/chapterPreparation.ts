import type {
  PreparationContext,
  PreparationPriority,
} from "../features/reader-runtime/interactionIdleGate";

export type { PreparationContext, PreparationPriority };

function cancelled(): DOMException {
  return new DOMException("章节准备已失效", "AbortError");
}

interface Entry<T> {
  controller: AbortController;
  priority: PreparationPriority;
  promise: Promise<T>;
  ready: boolean;
  value?: T;
}

/**
 * 一个实例只服务同一 book session + layout revision。
 * 所有阶段缓存均不能冒充这里的最终 T：T 必须已通过 display-ready。
 * 普通翻页/滚轮不调用 forget/reset。尺寸/字体等布局身份变化才 reset。
 * 这是准备结果的所有权，不代替 App/Continuous 的导航票据。
 */
export class ChapterPreparationRegistry<T> {
  private entries = new Map<string, Entry<T>>();
  private release: (value: T) => void;

  constructor(release: (value: T) => void) {
    this.release = release;
  }

  request(
    path: string,
    priority: PreparationPriority,
    prepare: (context: PreparationContext) => Promise<T>,
  ): Promise<T> {
    const existing = this.entries.get(path);
    if (existing) {
      existing.priority = Math.min(existing.priority, priority) as PreparationPriority;
      return existing.promise; // 正在预排的目标升级优先级，复用同一 promise/iframe。
    }
    const controller = new AbortController();
    const entry: Entry<T> = { controller, priority, ready: false, promise: null! };
    this.entries.set(path, entry);
    entry.promise = new Promise<T>((resolve, reject) => {
      const onAbort = () => reject(cancelled());
      controller.signal.addEventListener("abort", onAbort, { once: true });
      const context: PreparationContext = {
        signal: controller.signal,
        priority: () => entry.priority,
      };
      void Promise.resolve().then(() => {
        if (controller.signal.aborted) throw cancelled();
        return prepare(context);
      }).then((value) => {
        controller.signal.removeEventListener("abort", onAbort);
        if (controller.signal.aborted || this.entries.get(path) !== entry) {
          this.release(value); // 取消不保证底层立即停止；晚到结果仍需销毁。
          reject(cancelled());
          return;
        }
        entry.value = value;
        entry.ready = true;
        resolve(value);
      }, (error) => {
        controller.signal.removeEventListener("abort", onAbort);
        if (this.entries.get(path) === entry) this.entries.delete(path);
        reject(error);
      });
    });
    return entry.promise;
  }

  /** 阅读方向改变后可降低旧任务的优先级；不销毁它已完成的工作。 */
  reprioritize(path: string, priority: PreparationPriority): void {
    const entry = this.entries.get(path);
    if (entry) entry.priority = priority;
  }

  peek(path: string): T | undefined {
    const entry = this.entries.get(path);
    return entry?.ready ? entry.value : undefined;
  }

  has(path: string): boolean {
    return this.entries.has(path);
  }

  isReady(path: string): boolean {
    return Boolean(this.entries.get(path)?.ready);
  }

  /**
   * 导航票据仍有效时，交出 ready 槽的所有权给活动宿主。
   * expected 防止旧 await 的结果误取同路径的新实例。宿主此后负责销毁它。
   */
  takeReady(path: string, expected?: T): T | undefined {
    const entry = this.entries.get(path);
    if (!entry?.ready) return undefined;
    if (expected !== undefined && entry.value !== expected) return undefined;
    this.entries.delete(path);
    return entry.value;
  }

  /** 活动槽降为缓存。返回 false 时未接收所有权，调用方仍负责该值。 */
  retainReady(path: string, value: T): boolean {
    if (this.entries.has(path)) return false;
    this.entries.set(path, {
      controller: new AbortController(),
      priority: 2,
      ready: true,
      value,
      promise: Promise.resolve(value),
    });
    return true;
  }

  /** 只用于容量淘汰（不得淘汰活动/显式目标/可见章节）。 */
  forget(path: string): void {
    const entry = this.entries.get(path);
    if (!entry) return;
    this.entries.delete(path);
    entry.controller.abort();
    if (entry.ready && entry.value !== undefined) this.release(entry.value);
  }

  reset(): void {
    const paths = Array.from(this.entries.keys());
    for (const path of paths) this.forget(path);
  }

  get size(): number {
    return this.entries.size;
  }
}
