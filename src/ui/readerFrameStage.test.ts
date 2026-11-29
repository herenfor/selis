import { afterEach, beforeEach, describe, expect, it } from "vitest";
import { createReactDomHarness } from "../test/reactDomHarness";
import { READER_FRAME_NAMES, type ReaderFrameName } from "./readerFramePresentation";
import { ReaderFrameStage } from "./readerFrameStage";

/**
 * 这些用例锁住 Issue #28 的修复前提：新章可见、aria-hidden 翻转和入场动画
 * 阶段必须在同一次同步调用里落地，不能留给 React 的下一次提交。
 * linkedom 不保留 `!important` 优先级，所以只断言属性值本身。
 */
describe("reader frame stage", () => {
  let dom: ReturnType<typeof createReactDomHarness>;
  let container: HTMLElement;
  let frames: Map<ReaderFrameName, HTMLIFrameElement | null>;

  beforeEach(() => {
    dom = createReactDomHarness({ frames: true });
    container = dom.window.document.createElement("div") as unknown as HTMLElement;
    container.className = "reader";
    dom.window.document.body.appendChild(container);
    frames = new Map();
    for (const name of READER_FRAME_NAMES) {
      const iframe = dom.window.document.createElement("iframe") as unknown as HTMLIFrameElement;
      container.appendChild(iframe);
      frames.set(name, iframe);
    }
  });

  afterEach(async () => {
    await dom.dispose();
  });

  const createStage = () => new ReaderFrameStage({ container: () => container, frames: () => frames });
  const frame = (name: ReaderFrameName) => frames.get(name)!;

  it("reveals one frame and hides every other frame in the same call", () => {
    const stage = createStage();
    stage.reveal("secondary");

    expect(frame("secondary").getAttribute("aria-hidden")).toBe("false");
    expect(frame("secondary").getAttribute("data-frame-active")).toBe("true");
    expect(frame("secondary").style.visibility).toBe("");
    expect(frame("secondary").style.zIndex).toBe("1");
    for (const name of READER_FRAME_NAMES) {
      if (name === "secondary") continue;
      expect(frame(name).getAttribute("aria-hidden")).toBe("true");
      expect(frame(name).hasAttribute("data-frame-active")).toBe(false);
      expect(frame(name).style.visibility).toBe("hidden");
      expect(frame(name).style.zIndex).toBe("0");
    }
  });

  it("writes the enter phase and the new frame's visibility in the same transaction", () => {
    const stage = createStage();
    stage.sync();
    // 旧章先进入滑出阶段：动画挂在仍活动的旧帧上。
    stage.setTurnPhase({ kind: "exit", direction: 1 });
    expect(container.dataset.turnExit).toBe("next");
    expect(frame("primary").getAttribute("data-frame-active")).toBe("true");

    // 预读章升格：帧切换和入场阶段一次写完，中间没有“可见但无动画”的帧。
    stage.reveal("secondary", { kind: "enter", direction: 1 });
    expect(container.dataset.turnExit).toBeUndefined();
    expect(container.dataset.turnEnter).toBe("next");
    expect(frame("secondary").getAttribute("data-frame-active")).toBe("true");
    expect(frame("secondary").style.visibility).toBe("");
    expect(frame("primary").hasAttribute("data-frame-active")).toBe(false);
    expect(frame("primary").style.visibility).toBe("hidden");
  });

  it("clears both turn phases when the transition settles", () => {
    const stage = createStage();
    stage.reveal("primary", { kind: "enter", direction: -1 });
    expect(container.dataset.turnEnter).toBe("prev");
    stage.setTurnPhase({ kind: "idle" });
    expect(container.dataset.turnExit).toBeUndefined();
    expect(container.dataset.turnEnter).toBeUndefined();
    // 清阶段不动帧的可见性。
    expect(frame("primary").style.visibility).toBe("");
  });

  it("drives the fade/cover landing animation through data-turn-anim", () => {
    const stage = createStage();
    stage.reveal("primary");
    stage.setTurnAnim(1);
    expect(container.dataset.turnAnim).toBe("next");
    stage.setTurnAnim(-1);
    expect(container.dataset.turnAnim).toBe("prev");
    stage.setTurnAnim(null);
    expect(container.dataset.turnAnim).toBeUndefined();
  });

  it("skips frames that are not mounted", () => {
    const stage = createStage();
    frames.delete("quinary");
    frames.set("warmup", null);
    expect(() => stage.reveal("quinary")).not.toThrow();
    expect(frame("secondary").style.visibility).toBe("hidden");
    expect(frame("primary").style.visibility).toBe("hidden");
  });

  it("syncs a frame that mounted after the last reveal", () => {
    const stage = createStage();
    stage.reveal("primary");
    frames.delete("tertiary");
    const late = dom.window.document.createElement("iframe") as unknown as HTMLIFrameElement;
    container.appendChild(late);
    frames.set("tertiary", late);
    expect(late.style.visibility).toBe("");
    stage.sync();
    expect(late.getAttribute("aria-hidden")).toBe("true");
    expect(late.style.visibility).toBe("hidden");
  });

  it("stops writing after dispose", () => {
    const stage = createStage();
    stage.reveal("primary");
    stage.dispose();
    stage.reveal("secondary");
    expect(frame("primary").getAttribute("data-frame-active")).toBe("true");
    expect(frame("secondary").getAttribute("aria-hidden")).toBe("true");
  });
});
