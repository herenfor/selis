import { parseHTML } from "linkedom";
import { afterEach, describe, expect, it, vi } from "vitest";
import { desktopSettlePlan, PageMotionSession, settlePlan } from "../../render/pageMotion";
import { BookFlipPageMotion } from "../../render/bookFlipPageMotion";
import {
  createChapterSeamFullBleedFlip,
  FlipViewportCapture,
  getFlipSnapshotPool,
  hasCachedFlipSpread,
  resetFlipSnapshotPool,
  resolveFlipAnchorIframe,
  warmFlipPageSource,
} from "../../render/bookFlipFullBleed";
import {
  FLIP_TAP_SINGLE_MS,
  FLIP_TAP_SPREAD_MS,
  flipDragVisualProgress,
  invertFlipDragProgress,
} from "../../render/bookFlipSurface";
import { interactionBusy } from "../../platform/cloudSyncActivity";

function fixture(columns = 2, progression: "ltr" | "rtl" = "ltr", initial = 0) {
  const { document } = parseHTML(`<html><head><style data-reader="theme">#epub-viewer rt { color: #111; }</style></head><body><epub-viewer id="epub-viewer"><p id="para-1"><ruby>雪<rt>ゆき</rt></ruby></p><svg></svg><video autoplay></video></epub-viewer></body></html>`);
  const viewer = document.getElementById("epub-viewer")!;
  let cosine = 1;
  vi.stubGlobal("DOMMatrixReadOnly", class { m11 = cosine; });
  Object.defineProperty(document, "defaultView", { value: {
    innerWidth: 810,
    getComputedStyle: () => ({ transform: "matrix3d(...)", backgroundColor: "#fee", paddingTop: "14px", borderTopWidth: "2px",
      paddingLeft: "19.25px", borderLeftWidth: "1px", paddingRight: "20px", paddingBottom: "9.5px" }),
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
    viewer, offsets, step: 800, columnsPerScreen: columns, progression,
    preview, writeRest, read: () => scroll, onFault,
  });
  return {
    driver, viewer, preview, writeRest, runs, offsets, onFault, live: () => scroll,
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
    expect(el("layer").style.perspective).toBe("4050px");
    expect(el("layer").style.perspectiveOrigin).toBe("center center");
    expect(el("stationary").style.left).toBe("0%");
    expect(el("leaf").style.left).toBe("50%");
    expect(el("leaf").style.transformOrigin).toBe("left center");
    expect(el("leaf").style.transform).toBe("rotateY(-90deg)");
    expect(el("front").style.backfaceVisibility).toBe("hidden");
    expect(el("back").style.backfaceVisibility).toBe("hidden");
    expect(el("back").style.transform).toBe("rotateY(180deg)");
    expect(el("back").querySelector("epub-viewer")!.scrollLeft).toBe(800);
    expect(el("front").querySelector("epub-viewer")!.scrollLeft).toBe(0);
    for (const clip of el("layer").querySelectorAll<HTMLElement>("epub-flip-clip")) {
      expect(clip.style.width).toBe("200%");
      expect(clip.style.getPropertyValue("box-sizing")).toBe("border-box");
      expect(["top", "left", "bottom", "right"].map(side => clip.style.getPropertyValue(`padding-${side}`)))
        .toEqual(["16px", "20.25px", "9.5px", "20px"]);
    }
    expect(el("layer").querySelectorAll("ruby rt")).toHaveLength(3);
    expect(el("layer").querySelectorAll("[id]")).toHaveLength(0);
    expect(el("layer").querySelectorAll("[data-reader-viewer-clone]")).toHaveLength(3);
    expect(el("layer").querySelector("style[data-reader-clone-style]")?.textContent).toContain("[data-reader-viewer-clone] rt");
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

  it.each([["ltr", 1, -1], ["ltr", -1, -1], ["rtl", 1, 1], ["rtl", -1, 1]] as const)(
    "anchors both single-page turns to the %s spine, direction %i", (progression, direction, sign) => {
      const { driver, el, preview, live, writeRest } = fixture(1, progression, 1600);
      const target = 1600 + direction * 800;
      driver.write(1600 + direction * 200);
      expect(el("leaf").style.transformOrigin).toBe(sign < 0 ? "left center" : "right center");
      expect(el("leaf").style.transform).toBe(`rotateY(${sign * (direction > 0 ? 24 : 72)}deg)`);
      expect(el("layer").style.perspectiveOrigin).toBe("center center");
      expect(el("clip").style.width).toBe("100%");
      expect(el("front").querySelector("epub-viewer")!.scrollLeft).toBe(-sign * (direction > 0 ? 1600 : target));
      expect(el("back").style.transform).toBe("rotateY(180deg)");
      expect(el("back").style.backfaceVisibility).toBe("hidden");
      expect(el("back").style.backgroundColor).toMatch(/^rgb/);
      expect(el("back").querySelector("epub-viewer")).toBeNull();
      expect(el("stationary")).toBeNull();
      driver.write(target);
      expect(el("leaf").style.transform).toBe(`rotateY(${direction > 0 ? sign * 96 : 0}deg)`);
      expect(el("shadow").style.opacity).toBe("0");
      expect(live()).toBe(direction > 0 ? target : 1600);
      if (direction < 0) expect(preview).not.toHaveBeenCalled();
      driver.settleTo(target);
      expect(writeRest).toHaveBeenCalledExactlyOnceWith(target);
    });

  it.each(["ltr", "rtl"] as const)("inverts a backward %s compositor pose and reverses at the same angle", async progression => {
    const { driver, runs, pose, el, finish, live } = fixture(1, progression, 1600);
    const stale = vi.fn(), done = vi.fn();
    driver.animateTo(800, desktopSettlePlan(-800, 800), stale);
    pose(24);
    expect(driver.interrupt().sample.position).toBeCloseTo(1000);
    const held = el("leaf").style.transform;
    driver.animateTo(1600, desktopSettlePlan(600, 800), done);
    expect(runs[4].frames[0].transform).toBe(held);
    expect(live()).toBe(1600);
    await finish();
    expect(done).toHaveBeenCalledOnce();
    expect(stale).not.toHaveBeenCalled();
  });

  it("reuses a single leaf when dragging through the origin in either direction", () => {
    const { driver, el, live } = fixture(1, "ltr", 1600);
    driver.write(1800);
    const leaf = el("leaf");
    driver.write(1400);
    expect(live()).toBe(1600);
    expect(leaf.style.transform).toBe("rotateY(-72deg)");
    expect(el("front").querySelector("epub-viewer")!.scrollLeft).toBe(800);
    driver.write(1800);
    expect(el("leaf")).toBe(leaf);
    expect(leaf.style.transform).toBe("rotateY(-24deg)");
    expect(live()).toBe(2400);
  });

  it("survives 20 rapid interrupted single-page turns without stale commits or orphaned tracks", async () => {
    const { driver, pose, finish, live, el, onFault } = fixture(1, "rtl", 800);
    const stale = vi.fn(), done = vi.fn();
    for (let i = 0; i < 20; i++) {
      const target = i % 2 ? 800 : 1600;
      driver.animateTo(target, desktopSettlePlan(target - live(), 800), stale);
      pose(30);
      expect(driver.interrupt().sample.position).toBeCloseTo(1050);
      driver.animateTo(target, desktopSettlePlan(target - 1050, 800), done);
      await finish();
      expect(live()).toBe(target);
      expect(el("layer")).toBeNull();
    }
    expect(done).toHaveBeenCalledTimes(20);
    expect(stale).not.toHaveBeenCalled();
    expect(onFault).not.toHaveBeenCalled();
  });

  it("reuses all faces across origin and target in native vertical RTL", () => {
    const { driver, el, preview } = fixture(2, "rtl", 800);
    driver.write(1100);
    const clone = el("front").querySelector("epub-viewer");
    expect(clone!.scrollLeft).toBe(-800);
    expect(el("leaf").style.transformOrigin).toBe("right center");
    driver.write(600);
    expect(preview).toHaveBeenLastCalledWith(0);
    expect(parseFloat(/rotateY\((-?[\d.]+)deg\)/.exec(el("leaf").style.transform)![1])).toBeCloseTo(-57.75, 4);
    driver.write(1800);
    expect(preview).toHaveBeenLastCalledWith(2400);
    expect(el("front").querySelector("epub-viewer")).toBe(clone);
    expect(clone!.scrollLeft).toBe(-1600);
    expect(parseFloat(/rotateY\((-?[\d.]+)deg\)/.exec(el("leaf").style.transform)![1])).toBeCloseTo(57.75, 4);
  });

  it("holds the compositor angle after 90°, reverses without committing stale callbacks", async () => {
    const { driver, runs, pose, el, writeRest, finish, onFault } = fixture();
    const stale = vi.fn(), done = vi.fn();
    expect(interactionBusy()).toBe(false);
    driver.animateTo(800, desktopSettlePlan(800, 800), stale);
    expect(interactionBusy()).toBe(true);
    expect(runs.every(r => r.startTime === 412.5)).toBe(true);
    expect(runs[1].frames.some(frame => Number(frame.opacity) > 0.95)).toBe(true);
    pose(135);
    const interrupted = driver.interrupt();
    expect(interrupted.sample.position).toBeCloseTo(800 * invertFlipDragProgress(0.75, true), 4);
    expect(interactionBusy()).toBe(false);
    expect(runs.every(r => r.cancel.mock.calls.length === 1)).toBe(true);
    expect(el("leaf").style.transform).toBe("rotateY(-135deg)");
    driver.animateTo(0, settlePlan(-600, -1), done);
    expect(interactionBusy()).toBe(true);
    expect(runs[4].frames[0].transform).toBe("rotateY(-135deg)");
    driver.expediteLanding();
    expect(runs.slice(4).every(run => run.updatePlaybackRate.mock.calls.length === 1)).toBe(true);
    await finish();
    expect(interactionBusy()).toBe(false);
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

  it("paces tap/edge-button/volume-key flips from rest with an unhurried hardcover S-curve instead of the aggressive 2D-slide launch", async () => {
    const single = fixture(1, "ltr", 0);
    single.driver.animateTo(800, settlePlan(800, null, 384), vi.fn());
    expect(Number(single.runs[0].timing.duration)).toBeGreaterThanOrEqual(FLIP_TAP_SINGLE_MS);
    // At ~25% elapsed time, leaf must still be gently lifting (< 35deg of 96deg), NOT snapped to 75deg.
    const frames = single.runs[0].frames;
    const q1 = frames[Math.round((frames.length - 1) * 0.25)];
    const angleQ1 = Math.abs(parseFloat(/rotateY\((-?[\d.]+)deg\)/.exec(String(q1.transform))![1]));
    expect(angleQ1).toBeLessThan(35);
    expect(angleQ1).toBeGreaterThan(5);
    await single.finish();

    const spread = fixture(2, "ltr", 0);
    spread.driver.animateTo(800, desktopSettlePlan(800, 800), vi.fn());
    expect(Number(spread.runs[0].timing.duration)).toBeGreaterThanOrEqual(FLIP_TAP_SPREAD_MS);
    await spread.finish();
  });

  it("mounts full-bleed onto .app[data-mobile-reader='true'] at z-index 30 covering top/bottom safe areas, and falls back inside iframe on desktop", () => {
    const { document: outerDoc } = parseHTML('<html><body><div class="app" data-mobile-reader="true"><main class="reader"><iframe id="f"></iframe></main></div></body></html>');
    const { document: innerDoc } = parseHTML('<html><body><epub-viewer id="epub-viewer"><p>Hello</p></epub-viewer></body></html>');
    const app = outerDoc.querySelector<HTMLElement>(".app")!;
    const iframe = outerDoc.getElementById("f") as HTMLIFrameElement;
    const viewer = innerDoc.getElementById("epub-viewer")!;

    Object.defineProperty(outerDoc, "defaultView", {
      value: { innerWidth: 384, innerHeight: 832, devicePixelRatio: 2, getComputedStyle: () => ({ translate: "none", backgroundColor: "#fff" }) },
    });
    Object.defineProperty(innerDoc, "defaultView", {
      value: { innerWidth: 384, frameElement: iframe, getComputedStyle: () => ({ transform: "none", backgroundColor: "#fdfbf7", display: "block", visibility: "visible", opacity: "1", fontSize: "16px", fontFamily: "serif", color: "#111", writingMode: "horizontal-tb" }) },
    });
    (iframe as unknown as { getBoundingClientRect: unknown }).getBoundingClientRect = () => ({
      left: 0, top: 36, width: 384, height: 772, right: 384, bottom: 808,
    });
    Object.defineProperty(iframe, "contentDocument", { value: innerDoc });
    const fakeCtx = {
      save: vi.fn(), restore: vi.fn(), setTransform: vi.fn(), scale: vi.fn(),
      beginPath: vi.fn(), rect: vi.fn(), clip: vi.fn(), fillRect: vi.fn(),
      drawImage: vi.fn(), fillText: vi.fn(), measureText: () => ({ width: 20 }),
      fillStyle: "", font: "", textAlign: "left", textBaseline: "alphabetic", globalAlpha: 1,
    };
    const origCreate = outerDoc.createElement.bind(outerDoc);
    outerDoc.createElement = ((tag: string) => {
      const el = origCreate(tag);
      if (tag.toLowerCase() === "canvas") {
        (el as unknown as { getContext: unknown }).getContext = () => fakeCtx;
      }
      return el;
    }) as typeof outerDoc.createElement;
    Object.assign(viewer, { animate: vi.fn() });

    let scroll = 0;
    const driver = new BookFlipPageMotion({
      iframe, viewer, offsets: [0, 384, 768], step: 384, columnsPerScreen: 1, progression: "ltr",
      preview: (v) => { scroll = v; }, writeRest: (v) => { scroll = v; }, read: () => scroll, onFault: vi.fn(),
    });
    driver.write(192);
    const bleedLayer = app.querySelector<HTMLElement>(".reader-flip-bleed-layer");
    expect(bleedLayer).not.toBeNull();
    expect(bleedLayer?.style.position).toBe("fixed");
    expect(bleedLayer?.style.top).toBe("0px");
    expect(bleedLayer?.style.height).toBe("832px");
    expect(bleedLayer?.style.zIndex).toBe("30");
    expect(innerDoc.querySelector("epub-flip-layer")).toBeNull();
    driver.settleTo(0);
    expect(app.querySelector(".reader-flip-bleed-layer")).toBeNull();

    // Non-mobile (desktop shell) must NOT mount full-bleed onto .app; keeps classic iframe DOM clone.
    app.dataset.shell = "desktop";
    driver.write(192);
    expect(app.querySelector(".reader-flip-bleed-layer")).toBeNull();
    expect(innerDoc.querySelector("epub-flip-layer")).not.toBeNull();
    driver.settleTo(0);

    // Fullscreen landscape tablet (mobile shell, zero safe-area insets: iframe already fills 0..height)
    // must also keep classic live vector DOM clones instead of bitmap canvas overlay.
    delete app.dataset.shell;
    (iframe as unknown as { getBoundingClientRect: unknown }).getBoundingClientRect = () => ({
      left: 0, top: 0, width: 384, height: 832, right: 384, bottom: 832,
    });
    driver.write(192);
    expect(app.querySelector(".reader-flip-bleed-layer")).toBeNull();
    expect(innerDoc.querySelector("epub-flip-layer")).not.toBeNull();
    driver.dispose();
  });

  it.each([
    ["ltr", 1, "50%", "left center", "rotateY(-90deg)", "rotateY(-180deg)"],
    ["ltr", -1, "0%", "right center", "rotateY(90deg)", "rotateY(0deg)"],
    ["rtl", 1, "0%", "right center", "rotateY(90deg)", "rotateY(180deg)"],
    ["rtl", -1, "50%", "left center", "rotateY(-90deg)", "rotateY(0deg)"],
  ] as const)(
    "mounts 2-col cross-chapter / presentation-layer hardcover flip around the center spine on desktop & pair layers (%s dir=%i)",
    (progression, direction, expectedLeafLeft, expectedOrigin, expectedMid, expectedEnd) => {
      const { document: outerDoc } = parseHTML(
        '<html><body><div class="app" data-shell="desktop"><div class="reader-presentation-host"><div class="reader-layer" data-role="main"><div class="reader-image-leaf"><iframe id="f-earlier"></iframe></div></div><div class="reader-layer" data-role="standby"><iframe id="f-later"></iframe></div></div></div></body></html>',
      );
      const { document: docEarlier } = parseHTML('<html><body><epub-viewer id="v-earlier"><p>Earlier</p></epub-viewer></body></html>');
      const { document: docCompanion } = parseHTML('<html><body><epub-viewer id="v-comp"><p>Companion</p></epub-viewer></body></html>');
      const { document: docLater } = parseHTML('<html><body><epub-viewer id="v-later"><p>Later</p></epub-viewer></body></html>');

      const host = outerDoc.querySelector<HTMLElement>(".reader-presentation-host")!;
      const mainLayer = outerDoc.querySelector<HTMLElement>('.reader-layer[data-role="main"]')!;
      const iframeEarlier = outerDoc.getElementById("f-earlier") as HTMLIFrameElement;
      const iframeLater = outerDoc.getElementById("f-later") as HTMLIFrameElement;
      const vEarlier = docEarlier.getElementById("v-earlier")!;
      const vCompanion = docCompanion.getElementById("v-comp")!;
      const vLater = docLater.getElementById("v-later")!;

      Object.defineProperty(outerDoc, "defaultView", {
        value: { innerWidth: 1200, innerHeight: 800, devicePixelRatio: 2, getComputedStyle: () => ({ translate: "none", backgroundColor: "#fff" }) },
      });
      const styleStub = () => ({
        transform: "none", backgroundColor: "#fdfbf7", display: "block", visibility: "visible",
        opacity: "1", fontSize: "16px", fontFamily: "serif", color: "#111", writingMode: "horizontal-tb",
      });
      Object.defineProperty(docEarlier, "defaultView", { value: { innerWidth: 1200, frameElement: iframeEarlier, getComputedStyle: styleStub } });
      Object.defineProperty(docCompanion, "defaultView", { value: { innerWidth: 1200, frameElement: iframeEarlier, getComputedStyle: styleStub } });
      Object.defineProperty(docLater, "defaultView", { value: { innerWidth: 1200, frameElement: iframeLater, getComputedStyle: styleStub } });
      for (const f of [iframeEarlier, iframeLater]) {
        (f as unknown as { getBoundingClientRect: unknown }).getBoundingClientRect = () => ({
          left: 0, top: 0, width: 1200, height: 800, right: 1200, bottom: 800,
        });
      }

      const fakeCtx = {
        save: vi.fn(), restore: vi.fn(), setTransform: vi.fn(), scale: vi.fn(),
        beginPath: vi.fn(), rect: vi.fn(), clip: vi.fn(), fillRect: vi.fn(),
        drawImage: vi.fn(), fillText: vi.fn(), measureText: () => ({ width: 20 }),
        fillStyle: "", font: "", textAlign: "left", textBaseline: "alphabetic", globalAlpha: 1,
      };
      const origCreate = outerDoc.createElement.bind(outerDoc);
      outerDoc.createElement = ((tag: string) => {
        const el = origCreate(tag);
        if (tag.toLowerCase() === "canvas") {
          (el as unknown as { getContext: unknown }).getContext = () => fakeCtx;
        }
        return el;
      }) as typeof outerDoc.createElement;

      // Test pair<->paged where anchor iframe is inside .reader-image-leaf on desktop (no fullBleed).
      const surface = createChapterSeamFullBleedFlip({
        iframe: iframeEarlier,
        mountAnchor: mainLayer,
        earlier: {
          viewer: vEarlier,
          progression,
          offset: 0,
          companion: { viewer: vCompanion, progression, offset: 0, lane: 1, shift: progression === "rtl" ? -600 : 600 },
        },
        later: { viewer: vLater, progression, offset: 0 },
        progression,
        spread: true,
        direction,
      });

      expect(surface).not.toBeNull();
      expect(surface!.spread).toBe(true);
      expect(surface!.degrees).toBe(180);

      const layer = host.querySelector<HTMLElement>(".reader-flip-bleed-layer");
      const leaf = host.querySelector<HTMLElement>(".reader-flip-bleed-leaf");
      expect(layer).not.toBeNull();
      expect(layer?.style.position).toBe("absolute");
      expect(layer?.style.zIndex).toBe("5");
      // Hinge MUST be at the center spine (50% with left center OR 0% with right center).
      expect(leaf?.style.left).toBe(expectedLeafLeft);
      expect(leaf?.style.transformOrigin).toBe(expectedOrigin);

      surface!.paint(0.5);
      expect(leaf?.style.transform).toBe(expectedMid);
      surface!.paint(1);
      expect(leaf?.style.transform).toBe(expectedEnd);
      surface!.remove();
      expect(host.querySelector(".reader-flip-bleed-layer")).toBeNull();
    },
  );

  it("resolveFlipAnchorIframe prefers non-.reader-image-leaf iframes across pair<->paged and falls back to primary left-leaf for pair<->pair", () => {
    const { document: outerDoc } = parseHTML(
      '<html><body><div class="reader-image-leaf"><iframe id="leaf-a"></iframe></div><div class="reader-image-leaf"><iframe id="leaf-b"></iframe></div><iframe id="paged"></iframe></body></html>',
    );
    const makeSource = (frameId: string) => {
      const { document: doc } = parseHTML('<html><body><epub-viewer id="v"></epub-viewer></body></html>');
      const frame = outerDoc.getElementById(frameId) as HTMLIFrameElement;
      Object.defineProperty(doc, "defaultView", { value: { frameElement: frame } });
      return { viewer: doc.getElementById("v")!, progression: "ltr" as const, offset: 0 };
    };
    const leafA = makeSource("leaf-a");
    const leafB = makeSource("leaf-b");
    const paged = makeSource("paged");
    const leafAFrame = outerDoc.getElementById("leaf-a") as HTMLIFrameElement;
    const leafBFrame = outerDoc.getElementById("leaf-b") as HTMLIFrameElement;
    const pagedFrame = outerDoc.getElementById("paged") as HTMLIFrameElement;

    // pair <-> paged: always picks non-leaf paged iframe in both directions.
    expect(resolveFlipAnchorIframe(leafA, paged, 1)).toBe(pagedFrame);
    expect(resolveFlipAnchorIframe(leafA, paged, -1)).toBe(pagedFrame);
    expect(resolveFlipAnchorIframe(paged, leafA, 1)).toBe(pagedFrame);
    expect(resolveFlipAnchorIframe(paged, leafA, -1)).toBe(pagedFrame);

    // pair <-> pair: falls back to primary unshifted left-leaf iframe by direction.
    expect(resolveFlipAnchorIframe(leafA, leafB, 1)).toBe(leafAFrame);
    expect(resolveFlipAnchorIframe(leafA, leafB, -1)).toBe(leafBFrame);

    // Single-sided & empty inputs.
    expect(resolveFlipAnchorIframe(leafA, null, 1)).toBe(leafAFrame);
    expect(resolveFlipAnchorIframe(null, paged, -1)).toBe(pagedFrame);
    expect(resolveFlipAnchorIframe(null, undefined, 1)).toBeNull();
  });

  it.each([
    ["fullscreen tablet (safeTop=0, safeBottom=0)", 'data-mobile-reader="true"'],
    ["desktop PC", 'data-shell="desktop"'],
  ] as const)(
    "warmFlipPageSource({ spreadSeam: true }) warms on %s, matches hasCachedFlipSpread, and gates createChapterSeamFullBleedFlip({ cacheOnly: true })",
    async (_label, appAttr) => {
      vi.stubGlobal("createImageBitmap", vi.fn(async (src: { width: number; height: number }) => ({
        width: src.width || 1200,
        height: src.height || 800,
        close: vi.fn(),
      })));

      const { document: outerDoc } = parseHTML(
        `<html><body><div class="app" ${appAttr}><div class="reader-presentation-host"><div class="reader-layer" data-role="main"><iframe id="f-main"></iframe></div><div class="reader-layer" data-role="standby"><iframe id="f-next"></iframe></div></div></div></body></html>`,
      );
      const { document: docEarlier } = parseHTML('<html><body><epub-viewer id="v-e"><p>Earlier</p></epub-viewer></body></html>');
      const { document: docLater } = parseHTML('<html><body><epub-viewer id="v-l"><p>Later</p></epub-viewer></body></html>');

      const host = outerDoc.querySelector<HTMLElement>(".reader-presentation-host")!;
      const mainLayer = outerDoc.querySelector<HTMLElement>('.reader-layer[data-role="main"]')!;
      const iframeMain = outerDoc.getElementById("f-main") as HTMLIFrameElement;
      const iframeNext = outerDoc.getElementById("f-next") as HTMLIFrameElement;
      const vEarlier = docEarlier.getElementById("v-e")!;
      const vLater = docLater.getElementById("v-l")!;

      Object.defineProperty(outerDoc, "defaultView", {
        value: { innerWidth: 1200, innerHeight: 800, devicePixelRatio: 1, getComputedStyle: () => ({ translate: "none", backgroundColor: "#fff" }) },
      });
      const styleStub = () => ({
        transform: "none", backgroundColor: "#fdfbf7", display: "block", visibility: "visible",
        opacity: "1", fontSize: "16px", fontFamily: "serif", color: "#111", writingMode: "horizontal-tb",
      });
      Object.defineProperty(docEarlier, "defaultView", { value: { innerWidth: 1200, frameElement: iframeMain, getComputedStyle: styleStub } });
      Object.defineProperty(docLater, "defaultView", { value: { innerWidth: 1200, frameElement: iframeNext, getComputedStyle: styleStub } });
      for (const f of [iframeMain, iframeNext]) {
        (f as unknown as { getBoundingClientRect: unknown }).getBoundingClientRect = () => ({
          left: 0, top: 0, width: 1200, height: 800, right: 1200, bottom: 800,
        });
      }

      const fakeCtx = {
        save: vi.fn(), restore: vi.fn(), setTransform: vi.fn(), scale: vi.fn(),
        beginPath: vi.fn(), rect: vi.fn(), clip: vi.fn(), fillRect: vi.fn(),
        drawImage: vi.fn(), fillText: vi.fn(), measureText: () => ({ width: 20 }),
        fillStyle: "", font: "", textAlign: "left", textBaseline: "alphabetic", globalAlpha: 1,
      };
      const origCreate = outerDoc.createElement.bind(outerDoc);
      outerDoc.createElement = ((tag: string) => {
        const el = origCreate(tag);
        if (tag.toLowerCase() === "canvas") {
          (el as unknown as { getContext: unknown }).getContext = () => fakeCtx;
        }
        return el;
      }) as typeof outerDoc.createElement;

      const earlier = { viewer: vEarlier, progression: "ltr" as const, offset: 0, sourceId: 1, paintRevision: 1, layoutKey: "k1" };
      const later = { viewer: vLater, progression: "ltr" as const, offset: 0, sourceId: 2, paintRevision: 1, layoutKey: "k1" };

      try {
        // Without spreadSeam: intra-chapter warm respects needsSafeAreaBleed and skips zero-inset / desktop layouts.
        expect(await warmFlipPageSource(iframeMain, earlier)).toBe(false);
        expect(hasCachedFlipSpread(iframeMain, earlier, { spreadSeam: true })).toBe(false);

        // Cold cacheOnly returns null BEFORE mounting DOM and WITHOUT calling rasterizePageToCanvas.
        fakeCtx.fillRect.mockClear();
        expect(createChapterSeamFullBleedFlip({
          iframe: iframeMain,
          mountAnchor: mainLayer,
          earlier,
          later,
          progression: "ltr",
          spread: true,
          direction: 1,
          cacheOnly: true,
        })).toBeNull();
        expect(host.querySelector(".reader-flip-bleed-layer")).toBeNull();
        expect(fakeCtx.fillRect).not.toHaveBeenCalled();

        // Warm earlier face only -> still a cold miss for 2-face spread under cacheOnly: true.
        expect(await warmFlipPageSource(iframeMain, earlier, { spreadSeam: true })).toBe(true);
        expect(hasCachedFlipSpread(iframeMain, earlier, { spreadSeam: true })).toBe(true);
        expect(hasCachedFlipSpread(iframeMain, later, { spreadSeam: true })).toBe(false);

        fakeCtx.fillRect.mockClear();
        expect(createChapterSeamFullBleedFlip({
          iframe: iframeMain,
          mountAnchor: mainLayer,
          earlier,
          later,
          progression: "ltr",
          spread: true,
          direction: 1,
          cacheOnly: true,
        })).toBeNull();
        expect(host.querySelector(".reader-flip-bleed-layer")).toBeNull();
        expect(fakeCtx.fillRect).not.toHaveBeenCalled();

        // Warm later face -> both faces cached; cacheOnly succeeds cleanly with ZERO sync raster!
        expect(await warmFlipPageSource(iframeMain, later, { spreadSeam: true })).toBe(true);
        expect(hasCachedFlipSpread(iframeMain, later, { spreadSeam: true })).toBe(true);

        fakeCtx.fillRect.mockClear();
        fakeCtx.drawImage.mockClear();
        const surface = createChapterSeamFullBleedFlip({
          iframe: iframeMain,
          mountAnchor: mainLayer,
          earlier,
          later,
          progression: "ltr",
          spread: true,
          direction: 1,
          cacheOnly: true,
        });
        expect(surface).not.toBeNull();
        expect(surface!.spread).toBe(true);
        expect(fakeCtx.fillRect).not.toHaveBeenCalled();
        expect(fakeCtx.drawImage).toHaveBeenCalled();
        surface!.remove();
      } finally {
        resetFlipSnapshotPool(outerDoc, { dispose: true });
      }
    },
  );

  it("FlipSnapshotPool 64 MiB budget holds 5 spreads (~50 MiB) without evicting the first spread", () => {
    const { document } = parseHTML("<html><body></body></html>");
    const pool = getFlipSnapshotPool(document);
    // 1600 x 1600 x 4 bytes = 10,240,000 bytes (~9.77 MiB) <= DEFAULT_MAX_PIXELS (2.6M).
    const bitmaps = Array.from({ length: 6 }, () => ({ width: 1600, height: 1600, close: vi.fn() } as unknown as ImageBitmap));
    try {
      for (let i = 0; i < 5; i++) {
        expect(pool.put(`spread:${i}`, bitmaps[i], "dom")).toBe(true);
      }
      for (let i = 0; i < 5; i++) {
        expect(pool.has(`spread:${i}`, "dom")).toBe(true);
        expect(bitmaps[i].close).not.toHaveBeenCalled();
      }
      // 6th 10 MiB spread fits under 64 MiB and MAX_FLIP_BITMAPS = 6; a 7th evicts oldest.
      expect(pool.put("spread:5", bitmaps[5], "dom")).toBe(true);
      expect(pool.has("spread:0", "dom")).toBe(true);
      const seventh = { width: 1600, height: 1600, close: vi.fn() } as unknown as ImageBitmap;
      expect(pool.put("spread:6", seventh, "dom")).toBe(true);
      expect(pool.has("spread:0", "dom")).toBe(false);
      expect(bitmaps[0].close).toHaveBeenCalledOnce();
    } finally {
      resetFlipSnapshotPool(document, { dispose: true });
    }
  });

  it("maps 2-col spread drags via projected-cosine 1:1 finger-lock curve with exact inversion and zero-jump release/interrupt", async () => {
    expect(flipDragVisualProgress(0, true)).toBe(0);
    expect(flipDragVisualProgress(0.5, true)).toBe(0.5);
    expect(flipDragVisualProgress(1, true)).toBe(1);
    expect(flipDragVisualProgress(0.1, true)).toBeCloseTo(0.189108, 5);
    expect(flipDragVisualProgress(0.1, false)).toBeCloseTo(0.1, 6);
    expect(invertFlipDragProgress(0.1, false)).toBeCloseTo(0.1, 6);

    let prev = -1;
    for (let i = 0; i <= 20; i++) {
      const p = i / 20;
      const v = flipDragVisualProgress(p, true);
      expect(v).toBeGreaterThan(prev);
      prev = v;
      expect(invertFlipDragProgress(v, true)).toBeCloseTo(p, 6);
      expect(flipDragVisualProgress(invertFlipDragProgress(p, true), true)).toBeCloseTo(p, 6);
    }

    const { driver, el, runs, pose, finish } = fixture(2, "ltr", 0);
    // Compositing containment & opacity hints on fallback DOM flip surface.
    driver.write(80); // linear p = 0.10 -> visualP ≈ 0.189108 -> ~-34.04deg
    expect(el("layer").style.contain).toBe("strict");
    expect(el("stationary").style.contain).toBe("strict");
    expect(el("front").style.contain).toBe("strict");
    expect(el("back").style.contain).toBe("strict");
    expect(el("leaf").style.contain).toBe("");
    expect(el("shadow").style.willChange).toBe("opacity");
    for (const light of el("layer").querySelectorAll<HTMLElement>("epub-flip-light")) {
      expect(light.style.willChange).toBe("opacity");
    }

    const heldTransform = el("leaf").style.transform;
    const heldDeg = Math.abs(parseFloat(/rotateY\((-?[\d.]+)deg\)/.exec(heldTransform)![1]));
    expect(heldDeg).toBeCloseTo(180 * flipDragVisualProgress(0.1, true), 4);
    expect(driver.read().position).toBeCloseTo(80, 4);

    // Releasing into animateTo starts at exact held visual angle (zero jump).
    driver.animateTo(800, settlePlan(720, 0.5), vi.fn());
    expect(runs[0].frames[0].transform).toBe(heldTransform);

    // Interrupting mid-animation and resuming drag at interrupted sample.position preserves visual angle.
    pose(54);
    const interrupted = driver.interrupt();
    expect(el("leaf").style.transform).toBe("rotateY(-54deg)");
    driver.write(interrupted.sample.position);
    const afterResumeDeg = Math.abs(parseFloat(/rotateY\((-?[\d.]+)deg\)/.exec(el("leaf").style.transform)![1]));
    expect(afterResumeDeg).toBeCloseTo(54, 4);
    driver.animateTo(800, settlePlan(800 - interrupted.sample.position, 0.5), vi.fn());
    await finish();
  });

  it.each([
    // [progression, direction, expectedStationaryHalf, expectedFrontHalf, expectedVersoHalf]
    ["ltr", 1, "left", "right", "left"],
    ["ltr", -1, "right", "left", "right"],
    ["rtl", 1, "right", "left", "right"],
    ["rtl", -1, "left", "right", "left"],
  ] as const)(
    "allocates half-width cropped face canvases (50 percent pixel memory) for 2-col spreads (%s dir=%i)",
    async (progression, direction, expectedStationary, expectedFront, expectedVerso) => {
      const bmpW = 2039;
      const bmpH = 1274;
      const mid = Math.floor(bmpW / 2); // 1019
      const widthOf = (half: "left" | "right") => (half === "right" ? bmpW - mid : mid);
      const cropOf = (half: "left" | "right") =>
        half === "right" ? [mid, 0, bmpW - mid, bmpH] : [0, 0, mid, bmpH];

      const { document: outerDoc } = parseHTML(
        '<html><body><div class="app" data-mobile-reader="true"><div class="reader-presentation-host"><div class="reader-layer" data-role="main"><iframe id="f-main"></iframe></div><div class="reader-layer" data-role="standby"><iframe id="f-next"></iframe></div></div></div></body></html>',
      );
      const { document: docEarlier } = parseHTML('<html><body><epub-viewer id="v-e"><p>Earlier</p></epub-viewer></body></html>');
      const { document: docLater } = parseHTML('<html><body><epub-viewer id="v-l"><p>Later</p></epub-viewer></body></html>');
      const mainLayer = outerDoc.querySelector<HTMLElement>('.reader-layer[data-role="main"]')!;
      const iframeMain = outerDoc.getElementById("f-main") as HTMLIFrameElement;
      const iframeNext = outerDoc.getElementById("f-next") as HTMLIFrameElement;
      const vEarlier = docEarlier.getElementById("v-e")!;
      const vLater = docLater.getElementById("v-l")!;

      Object.defineProperty(outerDoc, "defaultView", {
        value: { innerWidth: bmpW, innerHeight: bmpH, devicePixelRatio: 1, getComputedStyle: () => ({ translate: "none", backgroundColor: "#fff" }) },
      });
      const styleStub = () => ({
        transform: "none", backgroundColor: "#fdfbf7", display: "block", visibility: "visible",
        opacity: "1", fontSize: "16px", fontFamily: "serif", color: "#111", writingMode: "horizontal-tb",
      });
      Object.defineProperty(docEarlier, "defaultView", { value: { innerWidth: bmpW, frameElement: iframeMain, getComputedStyle: styleStub } });
      Object.defineProperty(docLater, "defaultView", { value: { innerWidth: bmpW, frameElement: iframeNext, getComputedStyle: styleStub } });
      for (const f of [iframeMain, iframeNext]) {
        (f as unknown as { getBoundingClientRect: unknown }).getBoundingClientRect = () => ({
          left: 0, top: 0, width: bmpW, height: bmpH, right: bmpW, bottom: bmpH,
        });
      }

      const drawCalls = new Map<HTMLCanvasElement, unknown[][]>();
      const earlierBmp = { width: bmpW, height: bmpH, close: vi.fn(), tag: "earlier" } as unknown as ImageBitmap;
      const laterBmp = { width: bmpW, height: bmpH, close: vi.fn(), tag: "later" } as unknown as ImageBitmap;
      const earlier = { viewer: vEarlier, progression, offset: 0, sourceId: 11, paintRevision: 1, layoutKey: "tab" };
      const later = { viewer: vLater, progression, offset: 0, sourceId: 12, paintRevision: 1, layoutKey: "tab" };

      let nextBmp: ImageBitmap = earlierBmp;
      vi.stubGlobal("createImageBitmap", vi.fn(async () => nextBmp));
      const origCreate = outerDoc.createElement.bind(outerDoc);
      outerDoc.createElement = ((tag: string) => {
        const el = origCreate(tag);
        if (tag.toLowerCase() === "canvas") {
          const calls: unknown[][] = [];
          drawCalls.set(el as HTMLCanvasElement, calls);
          (el as unknown as { getContext: unknown }).getContext = () => ({
            save: vi.fn(), restore: vi.fn(), setTransform: vi.fn(), scale: vi.fn(),
            beginPath: vi.fn(), rect: vi.fn(), clip: vi.fn(), fillRect: vi.fn(),
            drawImage: (...args: unknown[]) => calls.push(args),
            fillText: vi.fn(), measureText: () => ({ width: 20 }),
            fillStyle: "", font: "", textAlign: "left", textBaseline: "alphabetic", globalAlpha: 1,
          });
        }
        return el;
      }) as typeof outerDoc.createElement;

      try {
        nextBmp = earlierBmp;
        expect(await warmFlipPageSource(iframeMain, earlier, { spreadSeam: true })).toBe(true);
        nextBmp = laterBmp;
        expect(await warmFlipPageSource(iframeMain, later, { spreadSeam: true })).toBe(true);

        const surface = createChapterSeamFullBleedFlip({
          iframe: iframeMain,
          mountAnchor: mainLayer,
          earlier,
          later,
          progression,
          spread: true,
          direction,
          cacheOnly: true,
        });
        expect(surface).not.toBeNull();

        const layer = outerDoc.querySelector<HTMLElement>(".reader-flip-bleed-layer")!;
        const stCanvas = layer.querySelector<HTMLCanvasElement>(".reader-flip-bleed-stationary canvas")!;
        const frCanvas = layer.querySelector<HTMLCanvasElement>(".reader-flip-bleed-front canvas")!;
        const vsCanvas = layer.querySelector<HTMLCanvasElement>(".reader-flip-bleed-back canvas")!;

        expect(stCanvas.width).toBe(widthOf(expectedStationary));
        expect(frCanvas.width).toBe(widthOf(expectedFront));
        expect(vsCanvas.width).toBe(widthOf(expectedVerso));
        for (const c of [stCanvas, frCanvas, vsCanvas]) {
          expect(c.height).toBe(bmpH);
          expect(c.style.width).toBe("100%");
          expect(c.style.left).toMatch(/^0(px|%)?$/);
        }

        const expectedOriginBmp = direction === 1 ? earlierBmp : laterBmp;
        const expectedTargetBmp = direction === 1 ? laterBmp : earlierBmp;
        expect(drawCalls.get(stCanvas)).toEqual([[expectedOriginBmp, ...cropOf(expectedStationary), 0, 0, widthOf(expectedStationary), bmpH]]);
        expect(drawCalls.get(frCanvas)).toEqual([[expectedOriginBmp, ...cropOf(expectedFront), 0, 0, widthOf(expectedFront), bmpH]]);
        expect(drawCalls.get(vsCanvas)).toEqual([[expectedTargetBmp, ...cropOf(expectedVerso), 0, 0, widthOf(expectedVerso), bmpH]]);
        surface!.remove();
      } finally {
        resetFlipSnapshotPool(outerDoc, { dispose: true });
      }
    },
  );

  it("activates cached-bitmap 120Hz intra-chapter fast path on zero-safe-area 2-col mobile/tablet only on warm hits, falling back to DOM clones on cold misses and desktop", async () => {
    const bmpW = 1200;
    const bmpH = 800;
    vi.stubGlobal("createImageBitmap", vi.fn(async () => ({
      width: bmpW,
      height: bmpH,
      close: vi.fn(),
    })));

    const { document: outerDoc } = parseHTML(
      '<html><body><div class="app" data-mobile-reader="true"><main class="reader"><iframe id="f"></iframe></main></div></body></html>',
    );
    const { document: innerDoc } = parseHTML(
      '<html><body><epub-viewer id="epub-viewer"><p>Spread content</p></epub-viewer></body></html>',
    );
    const app = outerDoc.querySelector<HTMLElement>(".app")!;
    const iframe = outerDoc.getElementById("f") as HTMLIFrameElement;
    const viewer = innerDoc.getElementById("epub-viewer")!;

    Object.defineProperty(outerDoc, "defaultView", {
      value: { innerWidth: bmpW, innerHeight: bmpH, devicePixelRatio: 1, getComputedStyle: () => ({ translate: "none", backgroundColor: "#fff" }) },
    });
    Object.defineProperty(innerDoc, "defaultView", {
      value: {
        innerWidth: bmpW,
        frameElement: iframe,
        getComputedStyle: () => ({
          transform: "none", backgroundColor: "#fdfbf7", display: "block", visibility: "visible",
          opacity: "1", fontSize: "16px", fontFamily: "serif", color: "#111", writingMode: "horizontal-tb",
        }),
      },
    });
    // Zero safe-area insets (fullscreen tablet like Tab S9): top = 0, height = innerHeight.
    (iframe as unknown as { getBoundingClientRect: unknown }).getBoundingClientRect = () => ({
      left: 0, top: 0, width: bmpW, height: bmpH, right: bmpW, bottom: bmpH,
    });
    Object.defineProperty(iframe, "contentDocument", { value: innerDoc });

    const fakeCtx = {
      save: vi.fn(), restore: vi.fn(), setTransform: vi.fn(), scale: vi.fn(),
      beginPath: vi.fn(), rect: vi.fn(), clip: vi.fn(), fillRect: vi.fn(),
      drawImage: vi.fn(), fillText: vi.fn(), measureText: () => ({ width: 20 }),
      fillStyle: "", font: "", textAlign: "left", textBaseline: "alphabetic", globalAlpha: 1,
    };
    const origCreate = outerDoc.createElement.bind(outerDoc);
    outerDoc.createElement = ((tag: string) => {
      const el = origCreate(tag);
      if (tag.toLowerCase() === "canvas") {
        (el as unknown as { getContext: unknown }).getContext = () => fakeCtx;
      }
      return el;
    }) as typeof outerDoc.createElement;
    Object.assign(viewer, { animate: vi.fn() });

    let scroll = 0;
    const onFault = vi.fn();
    const driver = new BookFlipPageMotion({
      iframe, viewer, offsets: [0, 1200, 2400], step: 1200, columnsPerScreen: 2, progression: "ltr",
      sourceId: () => 42, paintRevision: () => 1, layoutKey: () => "tab-s9",
      preview: (v) => { scroll = v; }, writeRest: (v) => { scroll = v; }, read: () => scroll, onFault,
    });

    try {
      // 1. Cold cache: falls back to DOM clone surface with ZERO sync rasterization.
      fakeCtx.fillRect.mockClear();
      driver.write(600);
      expect(app.querySelector(".reader-flip-bleed-layer")).toBeNull();
      expect(innerDoc.querySelector("epub-flip-layer")).not.toBeNull();
      expect(fakeCtx.fillRect).not.toHaveBeenCalled();
      driver.settleTo(0);

      // 2. Warm pages 0 & 1 via warmFlipPageSource({ spreadSeam: true }) -> activates 120Hz canvas fast path!
      const src0 = { viewer, progression: "ltr" as const, offset: 0, sourceId: 42, paintRevision: 1, layoutKey: "tab-s9" };
      const src1 = { viewer, progression: "ltr" as const, offset: 1200, sourceId: 42, paintRevision: 1, layoutKey: "tab-s9" };
      expect(await warmFlipPageSource(iframe, src0, { spreadSeam: true })).toBe(true);
      expect(await warmFlipPageSource(iframe, src1, { spreadSeam: true })).toBe(true);

      fakeCtx.fillRect.mockClear();
      fakeCtx.drawImage.mockClear();
      driver.write(600);
      const bleedLayer = app.querySelector<HTMLElement>(".reader-flip-bleed-layer");
      expect(bleedLayer).not.toBeNull();
      expect(innerDoc.querySelector("epub-flip-layer")).toBeNull();
      expect(fakeCtx.fillRect).not.toHaveBeenCalled();
      expect(fakeCtx.drawImage).toHaveBeenCalledTimes(3);
      for (const c of bleedLayer!.querySelectorAll<HTMLCanvasElement>("canvas")) {
        expect(c.width).toBe(600);
        expect(c.height).toBe(800);
      }

      // 3. Dragging across seam to uncached page 2 cleanly falls back to DOM clones with zero fault & zero sync raster!
      fakeCtx.fillRect.mockClear();
      driver.write(1800);
      expect(onFault).not.toHaveBeenCalled();
      expect(fakeCtx.fillRect).not.toHaveBeenCalled();
      expect(app.querySelector(".reader-flip-bleed-layer")).toBeNull();
      expect(innerDoc.querySelector("epub-flip-layer")).not.toBeNull();
      driver.settleTo(0);

      // 4. Desktop shell stays on classic DOM clones even when bitmaps are warm.
      app.dataset.shell = "desktop";
      driver.write(600);
      expect(app.querySelector(".reader-flip-bleed-layer")).toBeNull();
      expect(innerDoc.querySelector("epub-flip-layer")).not.toBeNull();
      driver.dispose();
    } finally {
      resetFlipSnapshotPool(outerDoc, { dispose: true });
    }
  });

  it("FlipViewportCapture upgrades zero-safe-area 2-col full-bleed spreads via native PixelCopy while staying dormant for zero-safe-area 1-col", async () => {
    vi.stubGlobal("requestAnimationFrame", (cb: FrameRequestCallback) => setTimeout(() => cb(0), 0));
    vi.stubGlobal("cancelAnimationFrame", (id: number) => clearTimeout(id));
    const { document: outerDoc } = parseHTML(
      '<html><body><div class="app" data-mobile-reader="true"><main class="reader"><iframe id="f"></iframe></main></div></body></html>',
    );
    const { document: innerDoc } = parseHTML(
      '<html><body><epub-viewer id="epub-viewer"><p>Spread</p></epub-viewer></body></html>',
    );
    const iframe = outerDoc.getElementById("f") as HTMLIFrameElement;
    const viewer = innerDoc.getElementById("epub-viewer")!;
    Object.defineProperty(outerDoc, "defaultView", {
      value: { innerWidth: 1205, innerHeight: 753, devicePixelRatio: 2.125, getComputedStyle: () => ({ translate: "none", backgroundColor: "#fff" }) },
    });
    Object.defineProperty(innerDoc, "defaultView", {
      value: { innerWidth: 1205, frameElement: iframe, getSelection: () => ({ isCollapsed: true }) },
    });
    (iframe as unknown as { getBoundingClientRect: unknown }).getBoundingClientRect = () => ({
      left: 0, top: 0, width: 1205, height: 753, right: 1205, bottom: 753,
    });
    Object.defineProperty(iframe, "contentDocument", { value: innerDoc });

    const nativeBmp = { width: 2560, height: 1600, close: vi.fn() } as unknown as ImageBitmap;
    const provider1Col = vi.fn(async () => nativeBmp);
    const provider2Col = vi.fn(async () => nativeBmp);

    const cap1 = new FlipViewportCapture({
      iframe, viewer, offsets: [0, 1205], progression: "ltr", read: () => 0,
      sourceId: () => 7, paintRevision: () => 1, layoutKey: () => "k",
      spread: false, snapshotProvider: provider1Col,
    });
    const cap2 = new FlipViewportCapture({
      iframe, viewer, offsets: [0, 1205], progression: "ltr", read: () => 0,
      sourceId: () => 7, paintRevision: () => 1, layoutKey: () => "k",
      spread: true, snapshotProvider: provider2Col,
    });

    try {
      await new Promise((r) => setTimeout(r, 40));
      expect(provider1Col).not.toHaveBeenCalled();
      expect(provider2Col).toHaveBeenCalledTimes(1);
      const pool = getFlipSnapshotPool(outerDoc);
      // 2560x1600 (4,096,000 px <= 4,200,000) is accepted and stored at native quality!
      expect(nativeBmp.close).not.toHaveBeenCalled();
      expect(hasCachedFlipSpread(iframe, {
        viewer, progression: "ltr", offset: 0, sourceId: 7, paintRevision: 1, layoutKey: "k",
      }, { spreadSeam: true })).toBe(true);
      expect(pool.sessionEpoch).toBeGreaterThan(0);
    } finally {
      cap1.dispose();
      cap2.dispose();
      resetFlipSnapshotPool(outerDoc, { dispose: true });
    }
  });
});
