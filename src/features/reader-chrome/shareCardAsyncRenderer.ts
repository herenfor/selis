/**
 * `ShareSheet` 异步 Canvas 预览渲染调度器（P1-04）。
 *
 * 将 1080×1440+ 大尺寸分享卡片绘制移出同步 `useLayoutEffect`，改为：
 * 1. `requestAnimationFrame` 合并调度，让面板首帧进场动画与模板切换控件先行上屏，不卡顿 UI 线程；
 * 2. 快速连续切换模板/比例/选项时自动作废旧代次任务，只执行最新一帧绘制；
 * 3. 与单次 `planShareCard` 渲染通道配合（`ratio === "long"` 不再重复跑两遍文本排版测算）；
 * 4. 暴露 `flush()` 供点击「保存/复制/分享」导出前同步落盘，保证导出的 PNG 永远是最新的真实像素。
 */

export interface AsyncCanvasScheduler {
  request(cb: () => void): number;
  cancel(handle: number): void;
}

const defaultScheduler: AsyncCanvasScheduler = {
  request: (cb) => (typeof requestAnimationFrame === "function" ? requestAnimationFrame(cb) : (setTimeout(cb, 0) as unknown as number)),
  cancel: (handle) => {
    if (typeof cancelAnimationFrame === "function") cancelAnimationFrame(handle);
    else clearTimeout(handle);
  },
};

export class ShareCardAsyncRenderer {
  private handle: number | null = null;
  private pendingTask: (() => void) | null = null;
  private disposed = false;

  constructor(private readonly scheduler: AsyncCanvasScheduler = defaultScheduler) {}

  /** 安排一次异步渲染；同帧内重复调用自动替换旧任务。 */
  schedule(task: () => void): void {
    if (this.disposed) return;
    this.cancelPending();
    this.pendingTask = task;
    this.handle = this.scheduler.request(() => {
      this.handle = null;
      const run = this.pendingTask;
      this.pendingTask = null;
      if (!this.disposed) run?.();
    });
  }

  /** 若存在尚未执行的预览绘制，立即同步冲刷（供导出 PNG 前调用，杜绝导出空白或旧画布）。 */
  flush(): void {
    if (this.disposed || !this.pendingTask) return;
    const run = this.pendingTask;
    this.cancelPending();
    run();
  }

  /** 是否存在待执行的异步绘制。 */
  get pending(): boolean {
    return this.pendingTask !== null;
  }

  cancelPending(): void {
    if (this.handle !== null) {
      this.scheduler.cancel(this.handle);
      this.handle = null;
    }
    this.pendingTask = null;
  }

  dispose(): void {
    this.disposed = true;
    this.cancelPending();
  }
}
