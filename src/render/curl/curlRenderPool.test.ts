import { parseHTML } from "linkedom";
import { afterEach, describe, expect, it, vi } from "vitest";
import { CurlGL } from "./curlGL";
import { getCurlRenderPool, resetCurlRendererPool } from "./curlRenderPool";
import { ReaderViewportSnapshot, waitForVisibleMediaReady, type SnapshotProvider } from "../readerViewportSnapshot";

function createFakeGL() {
  let lost = false;
  const deleted: unknown[] = [];
  const created: unknown[] = [];
  const activeCalls: number[] = [];
  const bound: Array<{ unit: number; tex: unknown }> = [];
  let unit = 0;
  let texSeq = 0;
  const gl = {
    TEXTURE0: 0,
    TEXTURE1: 1,
    TEXTURE_2D: 0x0de1,
    TEXTURE_MIN_FILTER: 0x2801,
    TEXTURE_MAG_FILTER: 0x2800,
    TEXTURE_WRAP_S: 0x2802,
    TEXTURE_WRAP_T: 0x2803,
    LINEAR: 0x2601,
    CLAMP_TO_EDGE: 0x812f,
    RGBA8: 0x8058,
    RGBA: 0x1908,
    UNSIGNED_BYTE: 0x1401,
    NO_ERROR: 0,
    COLOR_BUFFER_BIT: 0x4000,
    isContextLost: () => lost,
    setLost: (v: boolean) => { lost = v; },
    viewport: vi.fn(),
    activeTexture: vi.fn((u: number) => { unit = u; activeCalls.push(u); }),
    bindTexture: vi.fn((_t: number, tex: unknown) => { bound.push({ unit, tex }); }),
    createTexture: vi.fn(() => { const t = { id: ++texSeq }; created.push(t); return t; }),
    deleteTexture: vi.fn((t: unknown) => { deleted.push(t); }),
    texParameteri: vi.fn(),
    texImage2D: vi.fn(),
    getError: vi.fn(() => 0),
    useProgram: vi.fn(),
    deleteProgram: vi.fn(),
    clearColor: vi.fn(),
    clear: vi.fn(),
    getExtension: vi.fn(() => ({ loseContext: vi.fn() })),
    created,
    deleted,
    activeCalls,
    bound,
  };
  return gl;
}

class TestCurlGL extends CurlGL {
  render = vi.fn();
}

function makeBitmap(width: number, height: number): ImageBitmap {
  return { width, height, close: vi.fn() } as unknown as ImageBitmap;
}

describe("CurlGL face-aware quality LRU and CurlRenderPool", () => {
  afterEach(() => {
    vi.restoreAllMocks();
    vi.unstubAllGlobals();
  });

  it("enforces quality upgrades (dom -> native) without downgrading native -> dom, and never evicts pinned textures", () => {
    const { document } = parseHTML("<html><body></body></html>");
    const canvas = document.createElement("canvas");
    const gl = createFakeGL();
    (canvas as unknown as { getContext: unknown }).getContext = () => gl;

    const renderer = new TestCurlGL(canvas);
    const domBmp = makeBitmap(600, 900);
    const nativeBmp = makeBitmap(600, 900);

    // 1. Provisional DOM upload satisfies dom probe, not native probe.
    expect(renderer.setPageTexture(domBmp, "s1:0", { quality: "dom", bind: false })).toBe(true);
    expect(renderer.hasPageTexture("s1:0", "dom")).toBe(true);
    expect(renderer.hasPageTexture("s1:0", "native")).toBe(false);
    expect(gl.createTexture).toHaveBeenCalledTimes(1);

    // 2. Native capture upgrades the same key in-place (reuses WebGLTexture handle!).
    expect(renderer.setPageTexture(nativeBmp, "s1:0", { quality: "native" })).toBe(true);
    expect(renderer.hasPageTexture("s1:0", "native")).toBe(true);
    expect(gl.createTexture).toHaveBeenCalledTimes(1);
    expect(gl.texImage2D).toHaveBeenCalledTimes(2);

    // 3. Late DOM upload MUST NOT downgrade an existing native texture.
    expect(renderer.setPageTexture(domBmp, "s1:0", { quality: "dom", bind: false })).toBe(true);
    expect(gl.texImage2D).toHaveBeenCalledTimes(2);

    // 4. Pin s1:0 and fill past budget: pinned key survives eviction.
    renderer.pinPageTextures(["s1:0"]);
    for (let i = 1; i <= 16; i++) {
      expect(renderer.setPageTexture(makeBitmap(800, 1200), `s2:${i}`)).toBe(true);
    }
    expect(renderer.hasPageTexture("s1:0", "native")).toBe(true);

    // 5. Face-aware bind targets TEXTURE1 for later and restores TEXTURE0.
    gl.activeCalls.length = 0;
    expect(renderer.usePageTexture("s1:0", "later")).toBe(true);
    expect(gl.activeCalls).toEqual([1, 0]);
    expect(gl.bound.at(-1)).toEqual({ unit: 1, tex: gl.created[0] });

    // 6. Prefix eviction skips pinned key while clearing unpinned source entries.
    renderer.evictPageTexturesByPrefix("s1:");
    expect(renderer.hasPageTexture("s1:0", "native")).toBe(true);
    renderer.unpinPageTextures();
    renderer.evictPageTexturesByPrefix("s1:");
    expect(renderer.hasPageTexture("s1:0", "dom")).toBe(false);

    renderer.dispose();
  });

  it("evicts strictly within mobile byte/count budgets (8 textures / 40 MiB)", () => {
    const { document, window } = parseHTML("<html><body></body></html>");
    (window as unknown as { matchMedia: unknown }).matchMedia = (q: string) => ({
      matches: q.includes("coarse"),
    });
    const canvas = document.createElement("canvas");
    const gl = createFakeGL();
    (canvas as unknown as { getContext: unknown }).getContext = () => gl;

    const renderer = new TestCurlGL(canvas);
    // 744x1612x4 ≈ 4.58 MiB each -> 8 textures ≈ 36.6 MiB; 9th must evict oldest.
    for (let i = 0; i < 10; i++) {
      expect(renderer.setPageTexture(makeBitmap(744, 1612), `m:${i}`)).toBe(true);
    }
    expect(renderer.hasPageTexture("m:0", "dom")).toBe(false);
    expect(renderer.hasPageTexture("m:1", "dom")).toBe(false);
    expect(renderer.hasPageTexture("m:9", "dom")).toBe(true);
    expect(gl.deleteTexture).toHaveBeenCalledTimes(2);
    renderer.dispose();
  });

  it("reuses one shared WebGL2 context across chapter disposal and hits cross-chapter GPU LRU on backward sourceOverride turns without re-uploading", async () => {
    vi.stubGlobal("requestAnimationFrame", (cb: FrameRequestCallback) => setTimeout(() => cb(0), 0));
    vi.stubGlobal("cancelAnimationFrame", (id: number) => clearTimeout(id));
    const { document } = parseHTML('<html><body><main class="reader"><iframe id="a"></iframe><iframe id="b"></iframe></main><div id="va">A</div><div id="vb">B</div></body></html>');
    const iframeA = document.getElementById("a") as HTMLIFrameElement;
    const iframeB = document.getElementById("b") as HTMLIFrameElement;
    const viewerA = document.getElementById("va") as HTMLElement;
    const viewerB = document.getElementById("vb") as HTMLElement;
    const rect = { left: 0, top: 20, width: 384, height: 800, right: 384, bottom: 820 };
    for (const el of [iframeA, iframeB]) {
      (el as unknown as { getBoundingClientRect: unknown }).getBoundingClientRect = () => rect;
    }
    Object.defineProperty(document.defaultView!, "innerWidth", { configurable: true, value: 384 });
    Object.defineProperty(document.defaultView!, "innerHeight", { configurable: true, value: 832 });
    Object.defineProperty(document.defaultView!, "devicePixelRatio", { configurable: true, value: 2 });
    (document.defaultView as unknown as { getComputedStyle: unknown }).getComputedStyle = () => ({
      backgroundColor: "rgb(255, 255, 255)",
      translate: "none",
    });

    const gl = createFakeGL();
    const glFull = {
      ...gl,
      VERTEX_SHADER: 0x8b31,
      FRAGMENT_SHADER: 0x8b30,
      COMPILE_STATUS: 0x8b81,
      LINK_STATUS: 0x8b82,
      ELEMENT_ARRAY_BUFFER: 0x8893,
      STATIC_DRAW: 0x88e4,
      TRIANGLES: 4,
      UNSIGNED_SHORT: 0x1403,
      CULL_FACE: 0x0b44,
      FRONT: 0x0404,
      BACK: 0x0405,
      createProgram: vi.fn(() => ({})),
      createShader: vi.fn(() => ({})),
      shaderSource: vi.fn(),
      compileShader: vi.fn(),
      getShaderParameter: vi.fn(() => true),
      attachShader: vi.fn(),
      linkProgram: vi.fn(),
      getProgramParameter: vi.fn(() => true),
      deleteShader: vi.fn(),
      getUniformLocation: vi.fn(() => ({})),
      uniform1i: vi.fn(),
      uniform1f: vi.fn(),
      uniform2f: vi.fn(),
      uniform3fv: vi.fn(),
      createBuffer: vi.fn(() => ({})),
      bindBuffer: vi.fn(),
      bufferData: vi.fn(),
      deleteBuffer: vi.fn(),
      drawArrays: vi.fn(),
      drawElements: vi.fn(),
      enable: vi.fn(),
      disable: vi.fn(),
      cullFace: vi.fn(),
    };
    const origCreate = document.createElement.bind(document);
    let getCtxCalls = 0;
    (document as unknown as { createElement: (tag: string) => HTMLElement }).createElement = (tag: string) => {
      const el = origCreate(tag);
      if (tag.toLowerCase() === "canvas") {
        (el as unknown as { getContext: (type: string) => unknown }).getContext = (type: string) => {
          if (type === "webgl2") {
            getCtxCalls++;
            return glFull;
          }
          return null;
        };
      }
      return el;
    };

    const providerA: SnapshotProvider = vi.fn(async () => makeBitmap(744, 1612));
    const snapA = new ReaderViewportSnapshot(
      {
        iframe: iframeA,
        viewer: viewerA,
        offsets: [0],
        progression: "rtl",
        read: () => 0,
        layoutKey: () => "chA:1",
        sourceId: () => 101,
        paintRevision: () => 0,
        snapshotProvider: providerA,
      },
      vi.fn(),
    );
    // Let Chapter A warm via native provider into the shared CurlRenderPool.
    await new Promise((r) => setTimeout(r, 40));
    expect(getCtxCalls).toBe(1);
    const uploadsAfterA = gl.texImage2D.mock.calls.length;
    expect(uploadsAfterA).toBe(1);

    // Departing Chapter A disposes its motion driver & snapshot — shared WebGL2 context & texture MUST survive!
    snapA.dispose();
    expect(gl.deleteTexture).not.toHaveBeenCalled();

    const providerB: SnapshotProvider = vi.fn(async () => makeBitmap(744, 1612));
    const snapB = new ReaderViewportSnapshot(
      {
        iframe: iframeB,
        viewer: viewerB,
        offsets: [0],
        progression: "rtl",
        read: () => 0,
        layoutKey: () => "chB:1",
        sourceId: () => 102,
        paintRevision: () => 0,
        snapshotProvider: providerB,
      },
      vi.fn(),
    );

    // Backward chapter seam from Chapter B requesting Chapter A as sourceOverride:
    // MUST hit shared GPU LRU directly with 0 new WebGL2 contexts and 0 new texImage2D uploads!
    const sheet = snapB.take(0, {
      viewer: viewerA,
      progression: "rtl",
      offset: 0,
      sourceId: 101,
      paintRevision: 0,
      layoutKey: "chA:1",
    });
    expect(sheet).toBeDefined();
    expect(getCtxCalls).toBe(1);
    expect(gl.texImage2D).toHaveBeenCalledTimes(uploadsAfterA);
    expect(gl.bound.at(-1)?.tex).toBe(gl.created[0]);

    snapB.dispose();
    resetCurlRendererPool(document, { dispose: true });
    expect(gl.deleteTexture).toHaveBeenCalledTimes(1);
  });

  it("enforces exclusive turn lease and resets session cleanly on reader leave", () => {
    const { document } = parseHTML("<html><body></body></html>");
    const pool = getCurlRenderPool(document);
    const epoch0 = pool.sessionEpoch;
    resetCurlRendererPool(document, { dispose: false });
    expect(pool.sessionEpoch).toBe(epoch0 + 1);
    resetCurlRendererPool(document, { dispose: true });
    expect(pool.sessionEpoch).toBe(epoch0 + 2);
    expect(pool.currentRenderer).toBeUndefined();
    expect(pool.currentCanvas).toBeUndefined();
  });

  it("ignores stale async webglcontextlost events from a disposed book session so the next book gets WebGL2", () => {
    const { document } = parseHTML("<html><body></body></html>");
    const origCreate = document.createElement.bind(document);
    const createdCanvases: HTMLCanvasElement[] = [];
    const gl = createFakeGL();
    const glFull = {
      ...gl,
      VERTEX_SHADER: 0x8b31,
      FRAGMENT_SHADER: 0x8b30,
      COMPILE_STATUS: 0x8b81,
      LINK_STATUS: 0x8b82,
      ELEMENT_ARRAY_BUFFER: 0x8893,
      STATIC_DRAW: 0x88e4,
      TRIANGLES: 4,
      UNSIGNED_SHORT: 0x1403,
      CULL_FACE: 0x0b44,
      FRONT: 0x0404,
      BACK: 0x0405,
      createProgram: vi.fn(() => ({})),
      createShader: vi.fn(() => ({})),
      shaderSource: vi.fn(),
      compileShader: vi.fn(),
      getShaderParameter: vi.fn(() => true),
      attachShader: vi.fn(),
      linkProgram: vi.fn(),
      getProgramParameter: vi.fn(() => true),
      deleteShader: vi.fn(),
      getUniformLocation: vi.fn(() => ({})),
      uniform1i: vi.fn(),
      uniform1f: vi.fn(),
      uniform2f: vi.fn(),
      uniform3fv: vi.fn(),
      createBuffer: vi.fn(() => ({})),
      bindBuffer: vi.fn(),
      bufferData: vi.fn(),
      deleteBuffer: vi.fn(),
      drawArrays: vi.fn(),
      drawElements: vi.fn(),
      enable: vi.fn(),
      disable: vi.fn(),
      cullFace: vi.fn(),
    };
    (document as unknown as { createElement: (tag: string) => HTMLElement }).createElement = (tag: string) => {
      const el = origCreate(tag);
      if (tag.toLowerCase() === "canvas") {
        createdCanvases.push(el as HTMLCanvasElement);
        (el as unknown as { getContext: (type: string) => unknown }).getContext = (type: string) =>
          type === "webgl2" ? glFull : null;
      }
      return el;
    };

    const pool = getCurlRenderPool(document);
    const first = pool.ensureRenderer();
    expect(first).not.toBeNull();
    const disposedCanvas = createdCanvases[0];

    // Leaving reader disposes the WebGL2 context; browser fires webglcontextlost asynchronously later.
    resetCurlRendererPool(document, { dispose: true });
    const EventCtor = document.defaultView?.Event ?? Event;
    const lostEvent = new EventCtor("webglcontextlost", { cancelable: true });
    disposedCanvas.dispatchEvent(lostEvent);

    // Pool MUST NOT be poisoned by the stale canvas event; Book 2 must acquire a fresh WebGL2 renderer.
    expect(pool.isContextLost).toBe(false);
    const second = pool.ensureRenderer();
    expect(second).not.toBeNull();
    expect(second?.canvas).not.toBe(disposedCanvas);
    resetCurlRendererPool(document, { dispose: true });
  });

  it("waitForVisibleMediaReady eagerly loads unloaded FontFace entries (capped at 12) and ignores broken font failures", async () => {
    const { document } = parseHTML('<html><body><div id="viewer"><p>Custom font</p></div></body></html>');
    const viewer = document.getElementById("viewer") as HTMLElement;

    const alreadyLoaded = { status: "loaded", load: vi.fn(async () => {}) };
    const workingFaces = Array.from({ length: 13 }, (_, idx) => ({
      status: "unloaded",
      load: vi.fn(async () => {
        if (idx === 1) throw new Error("404 missing epub font");
      }),
    }));
    const allFaces = [alreadyLoaded, ...workingFaces];
    Object.defineProperty(document, "fonts", {
      configurable: true,
      value: {
        status: "loaded",
        size: allFaces.length,
        ready: Promise.resolve(),
        [Symbol.iterator]: () => allFaces[Symbol.iterator](),
      },
    });

    const ready = await waitForVisibleMediaReady(viewer);
    expect(ready).toBe(true);
    // Already-loaded face is never reloaded.
    expect(alreadyLoaded.load).not.toHaveBeenCalled();
    // First 12 unloaded faces are eagerly triggered (including the rejecting broken one, which is swallowed).
    for (let i = 0; i < 12; i++) {
      expect(workingFaces[i].load).toHaveBeenCalledTimes(1);
    }
    // 13th unloaded face stays beyond MAX_EAGER_PREWARM_FONTS (12).
    expect(workingFaces[12].load).not.toHaveBeenCalled();
  });
});
