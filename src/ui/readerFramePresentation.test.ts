import { describe, expect, it } from "vitest";
import {
  framePresentation,
  frameStageSnapshot,
  LIVE_READER_FRAME_NAMES,
  READER_FRAME_NAMES,
  turnAttributes,
  turnSide,
} from "./readerFramePresentation";

describe("reader frame presentation", () => {
  it("lists every live frame once and keeps warmup out of the live set", () => {
    expect(LIVE_READER_FRAME_NAMES).toEqual(["primary", "secondary", "tertiary", "quaternary", "quinary"]);
    expect(READER_FRAME_NAMES).toEqual([...LIVE_READER_FRAME_NAMES, "warmup"]);
    expect(new Set(READER_FRAME_NAMES).size).toBe(READER_FRAME_NAMES.length);
  });

  it("makes only the active frame visible and accessible", () => {
    const frames = framePresentation("tertiary");
    expect(frames.tertiary).toEqual({ ariaHidden: false, visible: true, zIndex: 1, active: true });
    for (const name of READER_FRAME_NAMES) {
      if (name === "tertiary") continue;
      expect(frames[name]).toEqual({ ariaHidden: true, visible: false, zIndex: 0, active: false });
    }
    // warmup 永远不可见，即使它是唯一被点名的帧也不该被当成活动帧。
    expect(framePresentation("primary").warmup.visible).toBe(false);
  });

  it("maps visual turn direction to the CSS side name", () => {
    expect(turnSide(1)).toBe("next");
    expect(turnSide(-1)).toBe("prev");
  });

  it("puts the exit and enter phase on the container, never both", () => {
    expect(turnAttributes({ kind: "idle" })).toEqual({ turnExit: null, turnEnter: null });
    expect(turnAttributes({ kind: "exit", direction: 1 })).toEqual({ turnExit: "next", turnEnter: null });
    expect(turnAttributes({ kind: "exit", direction: -1 })).toEqual({ turnExit: "prev", turnEnter: null });
    expect(turnAttributes({ kind: "enter", direction: 1 })).toEqual({ turnExit: null, turnEnter: "next" });
    expect(turnAttributes({ kind: "enter", direction: -1 })).toEqual({ turnExit: null, turnEnter: "prev" });
  });

  it("describes the whole reveal in one snapshot", () => {
    const snapshot = frameStageSnapshot("secondary", { kind: "enter", direction: -1 });
    expect(snapshot.frames.secondary.active).toBe(true);
    expect(snapshot.frames.primary.ariaHidden).toBe(true);
    expect(snapshot.turnExit).toBeNull();
    expect(snapshot.turnEnter).toBe("prev");
  });
});
