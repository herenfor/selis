import { createElement } from "react";
import { afterEach, describe, expect, it, vi } from "vitest";
import { createReactDomHarness } from "../../test/reactDomHarness";
import { dialogCloseMs, popoverCloseMs, useExitValue, type ExitValueState } from "./exitPresence";

describe("exitPresence (P1-04)", () => {
  afterEach(() => {
    vi.useRealTimers();
  });

  it("读取默认 popover/dialog 退场时长并在退场期间保留数据快照", async () => {
    vi.useFakeTimers();
    expect(popoverCloseMs()).toBe(120);
    expect(dialogCloseMs()).toBe(160);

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
});
