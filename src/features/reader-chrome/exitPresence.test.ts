import { createElement } from "react";
import { afterEach, describe, expect, it, vi } from "vitest";
import { createReactDomHarness } from "../../test/reactDomHarness";
import { dialogCloseMs, popoverCloseMs, pushCloseMs, subpageCloseMs, useExitValue, type ExitValueState } from "./exitPresence";

describe("exitPresence (P1-04)", () => {
  afterEach(() => {
    vi.useRealTimers();
  });

  it("读取默认 popover/dialog 退场时长并在退场期间保留数据快照", async () => {
    vi.useFakeTimers();
    expect(popoverCloseMs()).toBe(120);
    expect(dialogCloseMs()).toBe(160);
    expect(subpageCloseMs()).toBe(180);
    expect(pushCloseMs()).toBe(240);

    let latest: ExitValueState<{ id: string }> = { value: null, closing: false };
    function Harness({ item, immediate = false }: { item: { id: string } | null; immediate?: boolean }) {
      latest = useExitValue(item, 120, immediate);
      return createElement("div", { "data-closing": String(latest.closing) }, latest.value?.id ?? "");
    }

    const dom = createReactDomHarness();
    try {
      await dom.render(createElement(Harness, { item: { id: "fn-1" } }));
      expect(latest).toEqual({ value: { id: "fn-1" }, closing: false });

      await dom.render(createElement(Harness, { item: null }));
      expect(latest).toEqual({ value: { id: "fn-1" }, closing: true });

      await dom.run(() => { vi.advanceTimersByTime(119); });
      expect(latest.closing).toBe(true);

      await dom.run(() => { vi.advanceTimersByTime(2); });
      expect(latest).toEqual({ value: null, closing: false });

      // immediate=true 时直接卸载不滞留
      await dom.render(createElement(Harness, { item: { id: "fn-2" } }));
      await dom.render(createElement(Harness, { item: null, immediate: true }));
      expect(latest).toEqual({ value: null, closing: false });
    } finally {
      await dom.dispose();
    }
  });

  it("父组件每次 render 构造等价新对象时不触发自更新循环，关闭时保留最后一次有效值", async () => {
    vi.useFakeTimers();
    let renderCount = 0;
    let latest: ExitValueState<{ pages: readonly number[] }> = { value: null, closing: false };
    function UnstableParent({ open, version }: { open: boolean; version: number }) {
      renderCount += 1;
      // 模拟双页书签弹窗每次 render 调用 screenBookmarks() 产生新对象
      const snapshot = open ? { pages: [version, version + 1] } : null;
      latest = useExitValue(snapshot, 120);
      return createElement("div", { "data-closing": String(latest.closing) }, latest.value?.pages.join(",") ?? "");
    }

    const dom = createReactDomHarness();
    try {
      await dom.render(createElement(UnstableParent, { open: false, version: 1 }));
      const beforeOpen = renderCount;
      await dom.render(createElement(UnstableParent, { open: true, version: 1 }));
      // 打开态只触发一次从 closed->open 的状态切换，绝不自循环
      expect(renderCount - beforeOpen).toBeLessThanOrEqual(2);
      expect(latest).toEqual({ value: { pages: [1, 2] }, closing: false });

      const afterFirstOpen = renderCount;
      await dom.render(createElement(UnstableParent, { open: true, version: 2 }));
      // 持续打开且父组件生成新对象时，0 次额外重渲染
      expect(renderCount - afterFirstOpen).toBe(1);
      expect(latest).toEqual({ value: { pages: [2, 3] }, closing: false });

      await dom.render(createElement(UnstableParent, { open: false, version: 2 }));
      expect(latest).toEqual({ value: { pages: [2, 3] }, closing: true });

      await dom.run(() => { vi.advanceTimersByTime(125); });
      expect(latest).toEqual({ value: null, closing: false });
    } finally {
      await dom.dispose();
    }
  });
});
