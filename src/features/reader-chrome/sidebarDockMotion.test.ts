import { describe, expect, it, vi } from "vitest";
import { computeDockFlipDelta, startDockPageFlip } from "./sidebarDockMotion";

describe("sidebarDockMotion (P1-04)", () => {
  it("computeDockFlipDelta 准确计算打开与关闭停靠时的 FLIP 视觉位移", () => {
    // 左侧打开 320px 停靠：正文居中从 left=0 移到 left=160 -> 起手 translate3d(-160px, 0, 0)
    expect(computeDockFlipDelta({ left: 0, top: 38 }, { left: 160, top: 38 })).toEqual({ dx: -160, dy: 0 });
    // 左侧关闭停靠：正文从 left=320 居中回到 left=160 -> 起手 translate3d(+160px, 0, 0)
    expect(computeDockFlipDelta({ left: 320, top: 38 }, { left: 160, top: 38 })).toEqual({ dx: 160, dy: 0 });
  });

  it("纯合成 FLIP 期间冻结正文尺寸并在动画落定后一次性释放并回调 onSettled", () => {
    let finishCb: (() => void) | null = null;
    const cancelSpy = vi.fn();
    const viewport = { dataset: {} as Record<string, string | undefined> };
    const styleStore = new Map<string, string>();
    const page = {
      parentElement: viewport,
      ownerDocument: null,
      style: {
        set width(v: string) { styleStore.set("width", v); },
        set height(v: string) { styleStore.set("height", v); },
        set willChange(v: string) { styleStore.set("will-change", v); },
        removeProperty(name: string) { styleStore.delete(name); },
      },
      closest: () => null,
      getBoundingClientRect: () => ({ left: 160, top: 38, width: 960, height: 700 }),
      animate: vi.fn((_kfs: Keyframe[], _opts: KeyframeAnimationOptions) => {
        const anim = {
          onfinish: null as (() => void) | null,
          oncancel: null as (() => void) | null,
          cancel: cancelSpy,
        };
        queueMicrotask(() => { finishCb = anim.onfinish; });
        return anim;
      }),
    } as unknown as HTMLElement;

    const settled = vi.fn();
    startDockPageFlip(
      page,
      { width: "960px", height: "700px", left: 320, top: 38, rectWidth: 960, rectHeight: 700 },
      settled,
    );

    expect(styleStore.get("width")).toBe("960px");
    expect(styleStore.get("height")).toBe("700px");
    expect(viewport.dataset.dockAnimating).toBe("true");
    expect(page.animate).toHaveBeenCalledTimes(1);
    expect(settled).not.toHaveBeenCalled();

    // 触发动画完成
    const animResult = (page.animate as ReturnType<typeof vi.fn>).mock.results[0].value;
    animResult.onfinish?.();
    expect(styleStore.has("width")).toBe(false);
    expect(styleStore.has("height")).toBe(false);
    expect(viewport.dataset.dockAnimating).toBeUndefined();
    expect(settled).toHaveBeenCalledTimes(1);
    void finishCb;
  });

  it("非活跃多标签保活页跳过 WAAPI 动画并立即释放", () => {
    const page = {
      parentElement: null,
      ownerDocument: null,
      style: { removeProperty: vi.fn() },
      closest: (sel: string) => (sel.includes("data-tab-active") ? {} : null),
      animate: vi.fn(),
    } as unknown as HTMLElement;
    const settled = vi.fn();
    startDockPageFlip(
      page,
      { width: "960px", height: "700px", left: 320, top: 38, rectWidth: 960, rectHeight: 700 },
      settled,
    );
    expect(page.animate).not.toHaveBeenCalled();
    expect(settled).toHaveBeenCalledTimes(1);
  });
});
