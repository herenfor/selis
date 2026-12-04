import { describe, expect, it } from "vitest";
import { normalizeWheelDeltaY, PAGED_WHEEL_TURN_MIN_INTERVAL_MS, TurnIntentBuffer, WheelTurnAccumulator,
  WheelTurnRateLimiter } from "./turnIntent";

describe("normalizeWheelDeltaY", () => {
  it("keeps pixel mode unchanged and scales line/page deltaMode into CSS pixels", () => {
    expect(normalizeWheelDeltaY(100, 0, 800)).toBe(100);
    expect(normalizeWheelDeltaY(3, 1, 800)).toBe(84);
    expect(normalizeWheelDeltaY(-3, 1, 800)).toBe(-84);
    expect(normalizeWheelDeltaY(1, 2, 800)).toBe(800);
    expect(normalizeWheelDeltaY(1, 2, 0)).toBe(1);
  });
});

describe("WheelTurnAccumulator", () => {
  it("小 delta 累积到阈值后只产生一次翻页", () => {
    const wheel = new WheelTurnAccumulator(80);
    expect(wheel.push(30)).toBeNull();
    expect(wheel.push(30)).toBeNull();
    expect(wheel.push(20)).toBe(1);
    expect(wheel.push(20)).toBeNull();
  });

  it("支持反向阈值，方向变化会抵消尚未完成的累计量", () => {
    const wheel = new WheelTurnAccumulator(80);
    expect(wheel.push(60)).toBeNull();
    expect(wheel.push(-100)).toBeNull();
    expect(wheel.push(-40)).toBe(-1);
  });

  it("reset 丢弃未达到阈值的旧滚轮量", () => {
    const wheel = new WheelTurnAccumulator(80);
    expect(wheel.push(70)).toBeNull();
    wheel.reset();
    expect(wheel.push(10)).toBeNull();
  });
});

describe("WheelTurnRateLimiter", () => {
  it("drops same-direction pulses before 80ms without extending the window or queuing a turn", () => {
    expect(PAGED_WHEEL_TURN_MIN_INTERVAL_MS).toBe(80);
    let now = 0;
    const limiter = new WheelTurnRateLimiter(() => now);
    expect(limiter.allow(1)).toBe(true);
    for (now of [0, 16, 32, 48, 64, 79]) expect(limiter.allow(1)).toBe(false);
    now = 80;
    expect(limiter.allow(1)).toBe(true);
    expect(limiter.allow(1)).toBe(false);
    now = 1000;
    expect(limiter.allow(1)).toBe(true);
    expect(limiter.allow(1)).toBe(false);
  });

  it("accepts an immediate reversal and resets the cadence for the new direction", () => {
    const limiter = new WheelTurnRateLimiter(() => 0);
    expect(limiter.allow(1)).toBe(true);
    expect(limiter.allow(-1)).toBe(true);
    expect(limiter.allow(-1)).toBe(false);
    expect(limiter.allow(1)).toBe(true);
    expect(limiter.allow(1)).toBe(false);
    limiter.reset();
    expect(limiter.allow(1)).toBe(true);
  });
});

describe("TurnIntentBuffer", () => {
  it("coalesces one intent per epoch and rejects stale requests and ready callbacks", () => {
    const buffer = new TurnIntentBuffer();
    buffer.bind(1);
    buffer.markReady(1);
    buffer.markLoading(1);
    for (let pulse = 0; pulse < 40; pulse++) buffer.request(1, 1);
    expect(buffer.pendingDirection).toBe(1);
    buffer.bind(2);
    expect(buffer.request(1, 1)).toBeNull();
    expect(buffer.markReady(1)).toBeNull();
    expect(buffer.isReady).toBe(false);
    expect(buffer.pendingDirection).toBeNull();
    buffer.request(-1, 2);
    expect(buffer.markReady(2)).toBe(-1);
    expect(buffer.markReady(2)).toBeNull();
  });

  it("cancels on reversal, or replaces when requested explicitly", () => {
    const buffer = new TurnIntentBuffer();
    const epoch = {};
    buffer.bind(epoch);
    buffer.defer(1, epoch);
    buffer.defer(-1, epoch);
    expect(buffer.markReady(epoch)).toBeNull();
    buffer.defer(1, epoch);
    buffer.defer(-1, epoch, true);
    expect(buffer.markReady(epoch)).toBe(-1);
    expect(buffer.markReady(epoch)).toBeNull();
  });
  it("首次显示前丢弃所有输入，首次 ready 只解锁不回放", () => {
    const buffer = new TurnIntentBuffer();
    expect(buffer.request(1)).toBeNull();
    expect(buffer.request(1)).toBeNull();
    expect(buffer.request(-1)).toBeNull();

    expect(buffer.markReady()).toBeNull();
    expect(buffer.markReady()).toBeNull();
    expect(buffer.hasDisplayedOnce).toBe(true);
  });

  it("首次 ready 后立即放行，换章 loading 只保留最后方向并消费一次", () => {
    const buffer = new TurnIntentBuffer();
    expect(buffer.markReady()).toBeNull();
    expect(buffer.request(1)).toBe(1);

    buffer.markLoading();
    expect(buffer.request(1)).toBeNull();
    expect(buffer.request(-1)).toBeNull();
    expect(buffer.markReady()).toBe(-1);
    expect(buffer.markReady()).toBeNull();
  });

  it("ready 状态立即放行，不把正常翻页写入缓冲", () => {
    const buffer = new TurnIntentBuffer();
    expect(buffer.markReady()).toBeNull();
    expect(buffer.request(1)).toBe(1);
    expect(buffer.request(-1)).toBe(-1);
    expect(buffer.markReady()).toBeNull();
  });

  it("重复 loading 状态不会清掉持续滚轮产生的单槽意图", () => {
    const buffer = new TurnIntentBuffer();
    buffer.markReady();
    buffer.markLoading();
    expect(buffer.request(1)).toBeNull();
    buffer.markLoading();
    expect(buffer.markReady()).toBe(1);
  });

  it("错误或销毁会丢弃尚未执行的方向", () => {
    const buffer = new TurnIntentBuffer();
    expect(buffer.request(1)).toBeNull();
    buffer.reset();
    expect(buffer.hasDisplayedOnce).toBe(false);
    expect(buffer.request(-1)).toBeNull();
    expect(buffer.markReady()).toBeNull();
    expect(buffer.isReady).toBe(true);
  });

  it("已首次显示后 reset 只清 pending，后续 loading 仍可缓冲", () => {
    const buffer = new TurnIntentBuffer();
    expect(buffer.markReady()).toBeNull();
    buffer.reset();
    expect(buffer.hasDisplayedOnce).toBe(true);
    buffer.markLoading();
    expect(buffer.request(-1)).toBeNull();
    expect(buffer.markReady()).toBe(-1);
  });
});
