import { parseHTML } from "linkedom";
import { afterEach, describe, expect, it, vi } from "vitest";
import { desktopSettlePlan, PageMotionSession, settlePlan } from "../../render/pageMotion";
import { BookFlipPageMotion } from "./bookFlipPageMotion";

function fixture(columns = 2, progression: "ltr" | "rtl" = "ltr", initial = 0) {
  const { document } = parseHTML(`<html><body><epub-viewer id="epub-viewer"><ruby>雪<rt>ゆき</rt></ruby><svg></svg><video autoplay></video></epub-viewer></body></html>`);
  const viewer = document.getElementById("epub-viewer")!;
  let cosine = 1;
  vi.stubGlobal("DOMMatrixReadOnly", class { m11 = cosine; });
  Object.defineProperty(document, "defaultView", { value: {
    getComputedStyle: () => ({ transform: "matrix3d(...)", backgroundColor: "#fee", paddingTop: "14px", borderTopWidth: "2px" }),
  }});
  function createRun(frames: Keyframe[], timing: KeyframeAnimationOptions) {
    let finish!: () => void;
    let fail!: (error: unknown) => void;
    const finished = new Promise<void>((resolve, reject) => { finish = resolve; fail = reject; });
    return {
      frames, timing, finished, finish, fail, cancel: vi.fn(() => fail(Error("cancel"))),
      currentTime: 20, startTime: 0, timeline: { currentTime: 412.5 }, playbackRate: 1,
      effect: { getComputedTiming: () => ({ endTime: timing.duration }) }, updatePlaybackRate: vi.fn(),
    };
  }
  const runs: ReturnType<typeof createRun>[] = [];
  function animate(frames: Keyframe[], timing: KeyframeAnimationOptions) {
    const run = createRun(frames, timing);
    runs.push(run);
    return run;
  }
  const create = document.createElement.bind(document);
  document.createElement = ((name: string) => Object.assign(create(name), { animate })) as typeof document.createElement;
  Object.assign(viewer, { animate });
  let scroll = initial;
  const preview = vi.fn((value: number) => { scroll = value; });
  const writeRest = vi.fn((value: number) => { scroll = value; });
  const onFault = vi.fn();
  const offsets = [0, 800, 1600, 2400];
  const driver = new BookFlipPageMotion({
    viewer, offsets, step: 800, columnsPerScreen: columns, progression, nativeVerticalFlow: progression === "rtl",
    preview, writeRest, read: () => scroll, onFault,
  });
  return {
    driver, viewer, preview, writeRest, runs, offsets, onFault,
    pose: (degrees: number) => { cosine = Math.cos(degrees * Math.PI / 180); },
    el: (part: string) => document.querySelector<HTMLElement>(`epub-flip-${part}`)!,
    finish: async () => { for (const run of runs) run.finish(); await new Promise(resolve => setTimeout(resolve, 0)); },
  };
}

afterEach(() => vi.unstubAllGlobals());

describe("BookFlipPageMotion", () => {
  it("does not start a turn while preparing at a rounded scroll position", () => {
    const { driver, preview } = fixture(2, "ltr", 799.75);
    driver.write(driver.read().position);
    expect(driver.active).toBe(false);
    expect(preview).not.toHaveBeenCalled();
  });

  it("exposes the live target, clips the outgoing spread and lands on the opposite target half", () => {
    const { driver, el, preview, viewer } = fixture();
    expect(BookFlipPageMotion.supported(viewer)).toBe(true);
    driver.write(400);
    expect(el("layer").style.perspective).toBe("2200px");
    expect(el("stationary").style.left).toBe("0%");
    expect(el("leaf").style.left).toBe("50%");
    expect(el("leaf").style.transformOrigin).toBe("left center");
    expect(el("leaf").style.transform).toBe("rotateY(-90deg)");
    expect(el("front").style.backfaceVisibility).toBe("hidden");
    expect(el("back").style.backfaceVisibility).toBe("hidden");
    expect(el("back").style.transform).toBe("rotateY(180deg)");
    expect(el("back").querySelector("epub-viewer")!.scrollLeft).toBe(800);
    expect(el("front").querySelector("epub-viewer")!.scrollLeft).toBe(0);
    expect(el("clip").style.getPropertyValue("padding-top")).toBe("16px");
    expect(el("layer").querySelectorAll("ruby rt")).toHaveLength(3);
    expect(el("layer").querySelector("[autoplay]")).toBeNull();
    expect(viewer.querySelector("[autoplay]")).not.toBeNull();
    expect(el("shadow").style.opacity).toBe("1");
    expect(preview).toHaveBeenCalledWith(800);
    driver.write(800);
    expect(el("leaf").style.transform).toBe("rotateY(-180deg)");
    expect(el("shadow").style.opacity).toBe("0");
    driver.write(0);
    expect(el("shadow").style.opacity).toBe("0");
    driver.settleTo(0);
    expect(el("layer")).toBeNull();
  });

  it.each([["ltr", 1, -1], ["ltr", -1, 1], ["rtl", 1, 1], ["rtl", -1, -1]] as const)(
    "mirrors single-page lifting in %s direction %i", (progression, direction, sign) => {
      const { driver, el } = fixture(1, progression, 800);
      driver.write(800 + direction * 400);
      expect(el("leaf").style.transformOrigin).toBe(sign < 0 ? "left center" : "right center");
      expect(el("leaf").style.transform).toBe(`rotateY(${sign * 54}deg)`);
      expect(el("back")).toBeNull();
      expect(el("stationary")).toBeNull();
      driver.write(800 + direction * 800);
      expect(el("leaf").style.transform).toBe(`rotateY(${sign * 108}deg)`);
      expect(el("shadow").style.opacity).toBe("0");
    });

  it("reuses all faces across origin and target in native vertical RTL", () => {
    const { driver, el, preview } = fixture(2, "rtl", 800);
    driver.write(1100);
    const clone = el("front").querySelector("epub-viewer");
    expect(clone!.scrollLeft).toBe(-800);
    expect(el("leaf").style.transformOrigin).toBe("right center");
    driver.write(600);
    expect(preview).toHaveBeenLastCalledWith(0);
    expect(el("leaf").style.transform).toBe("rotateY(-45deg)");
    driver.write(1800);
    expect(preview).toHaveBeenLastCalledWith(2400);
    expect(el("front").querySelector("epub-viewer")).toBe(clone);
    expect(clone!.scrollLeft).toBe(-1600);
    expect(el("leaf").style.transform).toBe("rotateY(45deg)");
  });

  it("holds the compositor angle after 90°, reverses without committing stale callbacks", async () => {
    const { driver, runs, pose, el, writeRest, finish, onFault } = fixture();
    const stale = vi.fn(), done = vi.fn();
    driver.animateTo(800, desktopSettlePlan(800, 800), stale);
    expect(runs.every(r => r.startTime === 412.5)).toBe(true);
    expect(runs[1].frames.some(frame => Number(frame.opacity) > 0.95)).toBe(true);
    pose(135);
    expect(driver.interrupt().sample.position).toBeCloseTo(600);
    expect(runs.every(r => r.cancel.mock.calls.length === 1)).toBe(true);
    expect(el("leaf").style.transform).toBe("rotateY(-135deg)");
    driver.animateTo(0, settlePlan(-600, -1), done);
    expect(runs[4].frames[0].transform).toBe("rotateY(-135deg)");
    driver.expediteLanding();
    expect(runs.slice(4).every(run => run.updatePlaybackRate.mock.calls.length === 1)).toBe(true);
    await finish();
    expect(done).toHaveBeenCalledOnce();
    expect(stale).not.toHaveBeenCalled();
    expect(writeRest).toHaveBeenCalledWith(0);
    expect(onFault).not.toHaveBeenCalled();
    expect(el("layer")).toBeNull();
  });

  it("queues rapid session turns at a flat seam without re-cloning", async () => {
    const { driver, offsets, el, pose, preview, finish } = fixture();
    const commit = vi.fn();
    const session = new PageMotionSession(driver, offsets, 0, commit, vi.fn());
    session.turn(1, 1);
    pose(60);
    const layer = el("layer");
    session.turn(2, 1);
    expect(preview).toHaveBeenCalledTimes(1);
    await finish();
    expect(el("layer")).toBe(layer);
    expect(preview).toHaveBeenLastCalledWith(1600);
    expect(commit).not.toHaveBeenCalled();
    await finish();
    expect(session.state).toEqual({ kind: "idle", page: 2 });
    expect(commit).toHaveBeenCalledOnce();
    expect(driver.active).toBe(false);
  });

  it("cleans up all tracks on failure, immediate settle or disposal", async () => {
    const { driver, runs, el, finish, onFault, writeRest } = fixture();
    const done = vi.fn();
    driver.animateTo(800, settlePlan(800, null), done);
    runs[1].fail(new Error("detached"));
    await finish();
    expect(onFault).toHaveBeenCalledOnce();
    expect(el("layer")).toBeNull();
    driver.animateTo(800, desktopSettlePlan(0, 800), done);
    driver.animateTo(1600, settlePlan(800, null), done);
    driver.dispose();
    driver.dispose();
    driver.write(300);
    await finish();
    expect(writeRest).toHaveBeenLastCalledWith(800);
    expect(done).toHaveBeenCalledOnce();
    expect(el("layer")).toBeNull();
  });
});
