import { parseHTML } from "linkedom";
import { afterEach, describe, expect, it, vi } from "vitest";
import {
  DEFAULT_SIDEBAR_INDICATOR_CURVE,
  SIDEBAR_INDICATOR_INSET_PX,
  SIDEBAR_INDICATOR_SPRING,
  SidebarIndicatorMotionController,
  readCurrentVerticalTransform,
} from "./sidebarIndicatorMotion";
import { sampleSpringCurve } from "./sidebarMotion";

interface RecordedAnim {
  target: Element;
  frames: Keyframe[];
  options: KeyframeAnimationOptions | undefined;
  startTime: number | null;
  cancelled: boolean;
  finish(): void;
}

function makeRect(left: number, top: number, width: number, height: number): DOMRect {
  const box = {
    left,
    top,
    width,
    height,
    right: left + width,
    bottom: top + height,
    x: left,
    y: top,
  };
  return { ...box, toJSON: () => box } as DOMRect;
}

function setRect(el: Element, left: number, top: number, width: number, height: number): void {
  (el as HTMLElement).getBoundingClientRect = () => makeRect(left, top, width, height);
}

function createDomEnv(options?: {
  computedStyle?: (el: Element) => Partial<CSSStyleDeclaration>;
}) {
  const { window } = parseHTML("<html><body><div id='app'></div></body></html>");
  const win = window as unknown as Window & typeof globalThis;

  const getStyle = (el: Element): CSSStyleDeclaration => {
    const custom = options?.computedStyle?.(el) ?? {};
    const styleRecord = custom as Record<string, unknown>;
    return {
      transform: "none",
      opacity: "1",
      visibility: "visible",
      display: "block",
      ...custom,
      getPropertyValue(prop: string) {
        const val = styleRecord[prop] ?? styleRecord[prop.replace(/-([a-z])/g, (_, c: string) => c.toUpperCase())];
        return typeof val === "string" ? val : "";
      },
    } as CSSStyleDeclaration;
  };

  vi.stubGlobal("window", win);
  vi.stubGlobal("document", win.document);
  vi.stubGlobal("HTMLElement", win.HTMLElement);
  vi.stubGlobal("Element", win.Element);
  vi.stubGlobal("getComputedStyle", getStyle);
  (win as unknown as { getComputedStyle: typeof getStyle }).getComputedStyle = getStyle;

  return { window: win, document: win.document, app: win.document.getElementById("app") as HTMLElement };
}

function installAnimateMock(root: HTMLElement, timelineNow = 512.5) {
  const anims: RecordedAnim[] = [];
  const attach = (el: Element) => {
    (el as unknown as { animate: unknown }).animate = (
      frames: Keyframe[],
      options?: KeyframeAnimationOptions,
    ) => {
      let resolve!: () => void;
      const finished = new Promise<void>((ok) => {
        resolve = ok;
      });
      const rec: RecordedAnim = {
        target: el,
        frames,
        options,
        startTime: null,
        cancelled: false,
        finish: () => resolve(),
      };
      anims.push(rec);
      return {
        finished,
        timeline: { currentTime: timelineNow },
        get startTime() {
          return rec.startTime;
        },
        set startTime(v: number | null) {
          rec.startTime = v;
        },
        cancel() {
          rec.cancelled = true;
          resolve();
        },
      };
    };
  };
  attach(root);
  for (const child of root.querySelectorAll("*")) attach(child);
  return { anims, attach };
}

function parseVerticalTransform(transform: string): { ty: number; sy: number } {
  const tyMatch = transform.match(/translate3d\([^,]+,\s*([-\d.]+)px/);
  const syMatch = transform.match(/scaleY\(([-\d.]+)\)/);
  return {
    ty: tyMatch ? Number.parseFloat(tyMatch[1]) : 0,
    sy: syMatch ? Number.parseFloat(syMatch[1]) : 1,
  };
}

describe("SidebarIndicatorMotionController", () => {
  afterEach(() => {
    vi.unstubAllGlobals();
    vi.restoreAllMocks();
  });

  it("precomputes a ~240ms spring curve matching sampleSpringCurve", () => {
    expect(SIDEBAR_INDICATOR_SPRING.durationMs).toBe(240);
    expect(SIDEBAR_INDICATOR_INSET_PX).toBe(5);
    expect(DEFAULT_SIDEBAR_INDICATOR_CURVE[0]).toBe(0);
    expect(DEFAULT_SIDEBAR_INDICATOR_CURVE[DEFAULT_SIDEBAR_INDICATOR_CURVE.length - 1]).toBe(1);
    expect([...DEFAULT_SIDEBAR_INDICATOR_CURVE]).toEqual(sampleSpringCurve(SIDEBAR_INDICATOR_SPRING));
  });

  it("jumps immediately on first mount, accounts for scrollTop and 5px inset, and glides smoothly on target switch", async () => {
    const { document, app } = createDomEnv();
    const scroll = document.createElement("nav");
    const bar = document.createElement("span");
    const row1 = document.createElement("button");
    const row2 = document.createElement("div");
    scroll.append(bar, row1, row2);
    app.appendChild(scroll);

    setRect(scroll, 0, 40, 184, 500);
    Object.defineProperty(scroll, "scrollTop", { value: 60, writable: true, configurable: true });
    Object.defineProperty(scroll, "clientTop", { value: 0, configurable: true });
    // row1 viewport top=72 -> content top = (72 - 40) + 60 = 92; height=30 -> inset=5 => y=97, h=20
    setRect(row1, 8, 72, 168, 30);
    // row2 viewport top=192 -> content top = (192 - 40) + 60 = 212; height=38 -> inset=5 => y=217, h=28
    setRect(row2, 8, 192, 168, 38);

    const { anims } = installAnimateMock(app, 900);
    const controller = new SidebarIndicatorMotionController();

    try {
      // First positioning jumps immediately with zero WAAPI animation
      controller.animateTo(scroll, bar, row1);
      expect(anims).toHaveLength(0);
      expect(bar.style.opacity).toBe("1");
      expect(bar.style.transformOrigin).toBe("top left");
      expect(bar.style.transform).toBe("translate3d(0px, 97.00px, 0px) scaleY(20.000)");
      expect(bar.style.willChange).toBe("");

      // Switching to row2 triggers 240ms GPU glide with vertical stretch
      controller.animateTo(scroll, bar, row2);
      expect(anims).toHaveLength(1);
      expect(anims[0].target).toBe(bar);
      expect(anims[0].options?.duration).toBe(240);
      expect(anims[0].startTime).toBe(900);
      expect(bar.style.willChange).toBe("transform");
      expect(bar.style.transform).toBe("translate3d(0px, 217.00px, 0px) scaleY(28.000)");

      const heights = anims[0].frames.map((f) => parseVerticalTransform(String(f.transform)).sy);
      expect(Math.max(...heights)).toBeGreaterThan(28);
      expect(parseVerticalTransform(String(anims[0].frames[0].transform)).ty).toBeCloseTo(97, 1);
      expect(parseVerticalTransform(String(anims[0].frames[anims[0].frames.length - 1].transform))).toEqual({
        ty: 217,
        sy: 28,
      });

      // Settling clears will-change cleanly
      anims[0].finish();
      await new Promise((r) => setTimeout(r, 0));
      expect(bar.style.willChange).toBe("");

      // Immediate flag positions without animating
      anims.length = 0;
      controller.animateTo(scroll, bar, row1, true);
      expect(anims).toHaveLength(0);
      expect(bar.style.transform).toBe("translate3d(0px, 97.00px, 0px) scaleY(20.000)");
      expect(bar.style.willChange).toBe("");
    } finally {
      controller.dispose();
    }
  });

  it("seamlessly takes over from live mid-flight compositor transform via DOMMatrixReadOnly on rapid interruption", async () => {
    let computedBarTransform = "none";
    const { document, app } = createDomEnv({
      computedStyle: (el) => (el.className === "bar" ? { transform: computedBarTransform } : {}),
    });

    class FakeDOMMatrixReadOnly {
      readonly m22: number;
      readonly m42: number;
      constructor(init?: string) {
        const m = init?.match(/matrix\(([^)]+)\)/);
        const vals = m ? m[1].split(",").map((v) => Number.parseFloat(v.trim())) : [1, 0, 0, 1, 0, 0];
        this.m22 = vals[3] ?? 1;
        this.m42 = vals[5] ?? 0;
      }
    }
    vi.stubGlobal("DOMMatrixReadOnly", FakeDOMMatrixReadOnly);

    const scroll = document.createElement("nav");
    const bar = document.createElement("span");
    bar.className = "bar";
    const row1 = document.createElement("div");
    const row2 = document.createElement("div");
    const row3 = document.createElement("div");
    scroll.append(bar, row1, row2, row3);
    app.appendChild(scroll);

    setRect(scroll, 0, 0, 184, 500);
    Object.defineProperty(scroll, "scrollTop", { value: 0, configurable: true });
    Object.defineProperty(scroll, "clientTop", { value: 0, configurable: true });
    setRect(row1, 8, 20, 168, 30); // y=25, h=20
    setRect(row2, 8, 220, 168, 30); // y=225, h=20
    setRect(row3, 8, 120, 168, 30); // y=125, h=20

    const { anims } = installAnimateMock(app, 300);
    const controller = new SidebarIndicatorMotionController();

    try {
      controller.animateTo(scroll, bar, row1);
      controller.animateTo(scroll, bar, row2);
      expect(anims).toHaveLength(1);

      // Simulate mid-flight compositor matrix at y=160, sy=32
      computedBarTransform = "matrix(1, 0, 0, 32, 0, 160)";
      expect(readCurrentVerticalTransform(bar)).toEqual({ ty: 160, sy: 32 });

      // Rapid click to row3 cancels first anim and starts seamlessly at y=160, h=32
      controller.animateTo(scroll, bar, row3);
      expect(anims).toHaveLength(2);
      expect(anims[0].cancelled).toBe(true);
      const startFrame = parseVerticalTransform(String(anims[1].frames[0].transform));
      expect(startFrame.ty).toBeCloseTo(160, 1);
      expect(startFrame.sy).toBeCloseTo(32, 1);

      // Even after cancelled first anim's promise settles, second anim still keeps will-change
      await new Promise((r) => setTimeout(r, 0));
      expect(bar.style.willChange).toBe("transform");

      anims[1].finish();
      await new Promise((r) => setTimeout(r, 0));
      expect(bar.style.willChange).toBe("");
    } finally {
      controller.dispose();
    }
  });

  it("respects reduced motion, hides on null/collapsed target, supports warmup and dispose", () => {
    const { document, app } = createDomEnv();
    const scroll = document.createElement("nav");
    const bar = document.createElement("span");
    const row1 = document.createElement("div");
    const row2 = document.createElement("div");
    scroll.append(bar, row1, row2);
    app.appendChild(scroll);

    setRect(scroll, 0, 0, 184, 500);
    Object.defineProperty(scroll, "scrollTop", { value: 0, configurable: true });
    Object.defineProperty(scroll, "clientTop", { value: 0, configurable: true });
    setRect(row1, 8, 20, 168, 30);
    setRect(row2, 8, 120, 168, 30);

    const { anims } = installAnimateMock(app, 100);
    const controller = new SidebarIndicatorMotionController();

    try {
      // Position at row1, then warmup runs 16ms imperceptible subpixel WAAPI preserving position
      controller.animateTo(scroll, bar, row1);
      controller.warmup(bar);
      expect(anims).toHaveLength(1);
      expect(anims[0].options?.duration).toBe(16);
      expect(parseVerticalTransform(String(anims[0].frames[1].transform))).toEqual({ ty: 25, sy: 20 });

      // Calling warmup twice is a no-op
      controller.warmup(bar);
      expect(anims).toHaveLength(1);

      // Reduced motion jumps directly without WAAPI
      document.documentElement.dataset.motion = "reduced";
      anims.length = 0;
      controller.animateTo(scroll, bar, row2);
      expect(anims).toHaveLength(0);
      expect(bar.style.transform).toBe("translate3d(0px, 125.00px, 0px) scaleY(20.000)");
      delete document.documentElement.dataset.motion;

      // Null target hides bar and resets initialized so next target jumps cleanly
      controller.animateTo(scroll, bar, null);
      expect(bar.style.opacity).toBe("0");
      controller.animateTo(scroll, bar, row1);
      expect(anims).toHaveLength(0);
      expect(bar.style.opacity).toBe("1");

      // Starting an animation and calling dispose cancels it and clears will-change
      controller.animateTo(scroll, bar, row2);
      expect(anims).toHaveLength(1);
      expect(bar.style.willChange).toBe("transform");
      controller.dispose();
      expect(anims[0].cancelled).toBe(true);
      expect(bar.style.willChange).toBe("");
    } finally {
      delete document.documentElement.dataset.motion;
      controller.dispose();
    }
  });
});
