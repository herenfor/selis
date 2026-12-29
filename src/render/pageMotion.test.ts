import { describe, expect, it } from "vitest";
import {
  PageMotionSession,
  desktopSettlePlan,
  settlePlan,
  settleProgress,
  type InterruptResult,
  type MotionSample,
  type PageMotionDriver,
  type SettlePlan,
} from "./pageMotion";

/** 可控驱动：动画不自动完成，测试显式 finish/推进位置。 */
class FakeDriver implements PageMotionDriver {
  position: number;
  supported = true;
  animations: Array<{ to: number; plan: SettlePlan; done: () => void; live: boolean }> = [];
  constructor(start: number) { this.position = start; }
  read(): MotionSample { return { position: this.position }; }
  interrupt(): InterruptResult {
    const sample = this.read();
    if (!this.supported) return { kind: "unsupported", sample };
    for (const a of this.animations) a.live = false;
    return { kind: "held", sample };
  }
  write(position: number): void { this.position = position; }
  animateTo(position: number, plan: SettlePlan, done: () => void): void {
    this.animations.push({ to: position, plan, done, live: true });
  }
  dispose(): void {}
  /** 让最近一段动画走到 fraction 处（中途）。 */
  advance(fraction: number): void {
    const a = this.animations.at(-1)!;
    this.position += (a.to - this.position) * fraction;
  }
  finish(index = this.animations.length - 1): void {
    const a = this.animations[index];
    this.position = a.to;
    a.done();
  }
}

const offsets = [0, 100, 200, 300];

function session(start = 100) {
  const driver = new FakeDriver(start);
  const commits: number[] = [];
  const mismatches: number[] = [];
  const s = new PageMotionSession(driver, offsets, Math.round(start / 100),
    (page) => commits.push(page), (sample) => mismatches.push(sample.position));
  return { driver, s, commits, mismatches };
}

describe("page motion session", () => {
  it("desktop preserves 280ms cubic timing and cancels stale commits on reverse input", () => {
    const driver = new FakeDriver(100);
    const commits: number[] = [];
    const s = new PageMotionSession(driver, offsets, 1, page => commits.push(page), () => {},
      distance => desktopSettlePlan(distance, 100));
    s.turn(1, 1);
    const plan = driver.animations[0].plan;
    expect(plan).toMatchObject({ durationMs: 280, curve: "ease-out-cubic" });
    expect(settleProgress(plan, 0.5)).toBe(0.875);
    driver.advance(0.5);
    s.turn(2, -1);
    expect(driver.animations[1].to).toBe(100);
    expect(driver.animations[1].plan.durationMs).toBe(198);
    driver.animations[0].done();
    expect(commits).toEqual([]);
    driver.finish();
    expect(commits).toEqual([1]);
    expect(desktopSettlePlan(0, 100).durationMs).toBe(0);
    expect(desktopSettlePlan(1, 100).durationMs).toBe(90);
  });
  it("A→B 半途反向回到 A；独立输入继续累计，同一输入 ID 只消费一次", () => {
    const { driver, s, commits } = session(100);
    expect(s.turn(1, 1)).toMatchObject({ kind: "moving", targetPage: 2 });
    driver.advance(0.4); // 140
    expect(s.turn(2, -1)).toMatchObject({ kind: "moving", targetPage: 1 }); // 回 A，不是 A 的上一页
    expect(driver.animations.at(-1)!.to).toBe(100);
    expect(s.turn(2, -1)).toEqual({ kind: "duplicate" }); // 同一操作派生的第二个回调
    // 返回途中再反向一次：第二个独立输入 → A 的上一页
    expect(s.turn(3, -1)).toMatchObject({ kind: "moving", targetPage: 0 });
    // A→B→C 未完成时反向一次 → B
    driver.finish();
    expect(commits).toEqual([0]);
    s.turn(4, 1);
    s.turn(5, 1);
    expect(s.turn(6, -1)).toMatchObject({ kind: "moving", targetPage: 1 });
  });

  it("去目标页途中同向再拖：以目标页为起点续到下一屏；反向拖以最近屏为起点", () => {
    const { driver, s } = session(100);
    s.turn(1, 1); // → 2
    driver.advance(0.3); // 130，最近屏仍是 1
    expect(s.beginDrag(1)).toMatchObject({ kind: "dragging", originPage: 2 });
    const { s: s2, driver: d2 } = session(100);
    s2.turn(1, 1);
    d2.advance(0.3);
    expect(s2.beginDrag(-1)).toMatchObject({ kind: "dragging", originPage: 1 });
  });

  it("Astra #4: interrupting a rapid multi-page 0→2 animation at 300px continues dragging smoothly with zero jump", () => {
    const wideOffsets = [0, 800, 1600, 2400];
    const driver = new FakeDriver(0);
    const s = new PageMotionSession(driver, wideOffsets, 0, () => {}, () => {});

    // Rapidly request page 2 from page 0.
    expect(s.turn(1, 1)).toMatchObject({ kind: "moving", targetPage: 1 });
    expect(s.turn(2, 1)).toMatchObject({ kind: "moving", targetPage: 2 });

    // First leaf is visually at 300px (between page 0 and page 1).
    driver.position = 300;
    const drag = s.beginDrag(1);
    expect(drag).toMatchObject({ kind: "dragging", originPage: 1, sample: { position: 300 } });
    if (drag.kind !== "dragging") throw new Error("expected dragging");

    // First small forward drag must continue smoothly from 300px (never jumping to >= 800px).
    s.drag(drag.ticket, 310);
    expect(driver.position).toBe(310);
    s.drag(drag.ticket, 290);
    expect(driver.position).toBe(290);
    s.drag(drag.ticket, 850);
    expect(driver.position).toBe(850);

    // Past-midpoint interruption (500px) on rapid 0→2 also keeps zero jump.
    const driverMid = new FakeDriver(0);
    const sMid = new PageMotionSession(driverMid, wideOffsets, 0, () => {}, () => {});
    sMid.turn(1, 1);
    sMid.turn(2, 1);
    driverMid.position = 500;
    const dragMid = sMid.beginDrag(1);
    expect(dragMid).toMatchObject({ kind: "dragging", originPage: 1, sample: { position: 500 } });
    if (dragMid.kind !== "dragging") throw new Error("expected dragging");
    sMid.drag(dragMid.ticket, 510);
    expect(driverMid.position).toBe(510);

    // Symmetric rapid backward 3→1 interrupted at 2100px produces zero backward jump.
    const driverBack = new FakeDriver(2400);
    const sBack = new PageMotionSession(driverBack, wideOffsets, 3, () => {}, () => {});
    sBack.turn(1, -1);
    sBack.turn(2, -1);
    driverBack.position = 2100;
    const dragBack = sBack.beginDrag(-1);
    expect(dragBack).toMatchObject({ kind: "dragging", originPage: 2, sample: { position: 2100 } });
    if (dragBack.kind !== "dragging") throw new Error("expected dragging");
    sBack.drag(dragBack.ticket, 2090);
    expect(driverBack.position).toBe(2090);
  });

  it("旧动画/旧拖动完成不能提交新目标", () => {
    const { driver, s, commits } = session(100);
    s.turn(1, 1); // → 2
    const stale = 0;
    driver.advance(0.5);
    s.turn(2, -1); // → 1，旧动画失效
    driver.finish(stale); // 旧回调迟到
    expect(commits).toEqual([]);
    driver.finish(); // 当前动画落定
    expect(commits).toEqual([1]);

    const drag = s.beginDrag();
    expect(drag.kind).toBe("dragging");
    const ticket = drag.kind === "dragging" ? drag.ticket : -1;
    s.turn(3, 1); // 按钮取代拖动
    expect(s.releaseDrag(ticket, 0, null)).toBeNull(); // 旧 touchend 无效
    s.drag(ticket, 0);
    expect(driver.position).not.toBe(0);
  });

  it("unsupported 保留旧执行权、不开第二条动画；外部落定后复用待执行目标", () => {
    const { driver, s, commits } = session(100);
    const external = s.observeExternal(1, 2); // 原生已接手的一次横滑
    driver.supported = false;
    expect(s.turn(1, 1)).toMatchObject({ kind: "unsupported", targetPage: 3 });
    expect(driver.animations).toHaveLength(0);
    expect(s.state).toMatchObject({ kind: "external", ticket: external });
    // 期限到不算证明：仍按着或未静止都不提交
    s.externalSettled(external, false, true);
    expect(commits).toEqual([]);
    driver.position = 200;
    s.externalSettled(external, true, true);
    expect(commits).toEqual([2]);
    driver.supported = true;
    expect(s.resumeDeferred()).toMatchObject({ kind: "moving", targetPage: 3 });
    expect(driver.animations).toHaveLength(1);
  });

  it("收尾曲线：触控点按使用原生 2 关键帧零顿挫慢滑贝塞尔（~440ms）；反向速度不接；<=0.5px 立即落定", () => {
    const zero = settlePlan(300, null);
    const reverse = settlePlan(300, -3);
    expect(zero.curve).toBe("bezier");
    expect(zero.cssEasing).toBe("cubic-bezier(0.24, 1, 0.38, 1)");
    expect(zero.delayMs).toBeUndefined();
    expect(reverse.curve).toBe("bezier");
    expect(reverse.durationMs).toBe(zero.durationMs);
    expect(reverse.bezier).toEqual(zero.bezier);
    expect(reverse.delayMs).toBeUndefined();
    expect(settlePlan(0.2, null).durationMs).toBe(0);
    expect(settlePlan(384, null).durationMs).toBe(440);
    expect(settlePlan(1205, null, 1205).durationMs).toBeGreaterThan(460);
    expect(settlePlan(5000, null).durationMs).toBeLessThanOrEqual(540);
  });

  it("松手漂移（原生合成器贝塞尔）：首帧真实承接离手速度，严格单调零过冲，终点速度与减速度双零落定", () => {
    const epsilon = 0.00001;
    const slopeOf = (plan: ReturnType<typeof settlePlan>) => (t: number) =>
      (settleProgress(plan, t + epsilon) - settleProgress(plan, t)) / epsilon;
    for (const [distance, velocity] of [[300, 1.5], [300, 3], [-166.5, -166.5 / 135], [384, 0.6], [200, 2.5]] as const) {
      const plan = settlePlan(distance, velocity);
      expect(plan.curve).toBe("bezier");
      expect(plan.cssEasing).toMatch(/^cubic-bezier\(/);
      expect(plan.delayMs).toBeUndefined();
      expect(plan.durationMs).toBeGreaterThanOrEqual(230);
      expect(plan.durationMs).toBeLessThanOrEqual(480);
      const slope = slopeOf(plan);
      // 起速精确承接松手速度（px/ms）。
      expect(Math.abs(distance) * slope(0) / plan.durationMs).toBeCloseTo(Math.abs(velocity), 1);
      expect(settleProgress(plan, 1)).toBe(1);
      // 终点残余速度与减速度趋零，不硬停不顿挫。
      expect(Math.abs(distance) * slope(1 - epsilon) / plan.durationMs).toBeLessThan(0.005);
      let previous = 0;
      for (let i = 1; i <= 100; i++) {
        const progress = settleProgress(plan, i / 100);
        expect(progress).toBeGreaterThanOrEqual(previous);
        expect(progress).toBeLessThanOrEqual(1);
        previous = progress;
      }
    }
    // 极快的甩动：自然缩短时长，仍严格单调零过冲且不急停。
    const flick = settlePlan(300, 12);
    expect(flick.durationMs).toBeLessThan(settlePlan(300, 0).durationMs);
    expect(flick.durationMs).toBeGreaterThanOrEqual(220);
  });
});
