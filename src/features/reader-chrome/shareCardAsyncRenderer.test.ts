import { describe, expect, it, vi } from "vitest";
import { ShareCardAsyncRenderer, type AsyncCanvasScheduler } from "./shareCardAsyncRenderer";

describe("ShareCardAsyncRenderer (P1-04)", () => {
  it("同帧连续切换配置仅绘制最后一次，且导出前 flush() 可立即落盘最新画布", () => {
    const queue = new Map<number, () => void>();
    let nextId = 1;
    const scheduler: AsyncCanvasScheduler = {
      request: (cb) => {
        const id = nextId++;
        queue.set(id, cb);
        return id;
      },
      cancel: (id) => {
        queue.delete(id);
      },
    };

    const renderer = new ShareCardAsyncRenderer(scheduler);
    const drawA = vi.fn();
    const drawB = vi.fn();
    renderer.schedule(drawA);
    renderer.schedule(drawB);

    expect(drawA).not.toHaveBeenCalled();
    expect(drawB).not.toHaveBeenCalled();
    expect(renderer.pending).toBe(true);
    expect(queue.size).toBe(1);

    // 模拟未到 rAF 前用户直接点击保存：flush() 同步绘制最新任务且取消排队 rAF
    renderer.flush();
    expect(drawA).not.toHaveBeenCalled();
    expect(drawB).toHaveBeenCalledTimes(1);
    expect(renderer.pending).toBe(false);
    expect(queue.size).toBe(0);

    // 正常 rAF 帧执行
    const drawC = vi.fn();
    renderer.schedule(drawC);
    const pending = [...queue.values()];
    queue.clear();
    for (const cb of pending) cb();
    expect(drawC).toHaveBeenCalledTimes(1);
    expect(renderer.pending).toBe(false);

    // dispose 后不再执行
    const drawD = vi.fn();
    renderer.schedule(drawD);
    renderer.dispose();
    expect(queue.size).toBe(0);
    renderer.flush();
    expect(drawD).not.toHaveBeenCalled();
  });
});
