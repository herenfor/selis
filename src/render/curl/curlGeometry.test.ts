import { describe, expect, it, vi } from "vitest";
import { curlGeometry, DEFAULT_MAX_PIXELS, pixelSize } from "./curlGeometry";
import { CurlMeshRenderer } from "./curlMeshRenderer";

const angleOf = (n: { x: number; y: number }) => Math.atan2(n.y, n.x);

describe("cylindrical paper", () => {
  it("keeps a flat start, and clears the far edge at the end", () => {
    for (const rtl of [true, false]) {
      const start = curlGeometry(0, .5, -1, 1.5, rtl);
      expect(start.origin.x).toBe(rtl ? 0 : 1);
      expect(start.normal.x).toBe(rtl ? -1 : 1);
      expect(start.radius).toBe(0);
      expect(start.cone).toBe(0);
      const end = curlGeometry(1, 1, -1, 1.5, rtl);
      expect(end.origin.x).toBe(rtl ? 1 : 0);
      expect(end.radius).toBe(0);
      expect(end.cone).toBe(0);
      expect(Math.abs(end.normal.y)).toBe(0);
      for (const p of [.0001, .9999]) expect(curlGeometry(p, 1, 0, 1.5, rtl).radius).toBeLessThan(.001);
    }
  });
  it("fits the unfolded distance including the cylinder arc to the pointer", () => {
    const edge = curlGeometry(0.28, 0.5, 0, 1.5, false);
    const corner = curlGeometry(0.28, 0, 0, 1.5, false);
    expect(angleOf(edge.normal)).toBeGreaterThan(0);
    expect(angleOf(edge.normal)).toBeLessThan(.1);
    expect(angleOf(corner.normal)).toBeLessThan(-angleOf(edge.normal));
    expect(edge.radius).toBeGreaterThan(corner.radius);
    expect(2 * (1 - edge.origin.x) - Math.PI * edge.radius * edge.normal.x).toBeCloseTo(0.56);
  });
  it.each([0.01, 0.2, 0.6, 0.99])("mirrors the angled cylinder at %f", p => {
    const a = curlGeometry(p, 1, -0.45, 1.6, false);
    const b = curlGeometry(p, 1, -0.45, 1.6, true);
    const c = curlGeometry(p, 0, 0.45, 1.6, false);
    expect(a.origin.x + b.origin.x).toBeCloseTo(1);
    expect(a.origin.y).toBe(b.origin.y);
    expect(angleOf(a.normal) + angleOf(b.normal)).toBeCloseTo(Math.PI);
    expect(angleOf(a.normal)).toBeGreaterThan(0);
    expect(angleOf(c.normal)).toBeCloseTo(-angleOf(a.normal));
    expect(Math.hypot(a.normal.x, a.normal.y)).toBeCloseTo(1);
    expect(a.cone).toBeGreaterThan(0);
    expect(b.cone).toBeCloseTo(-a.cone);
    expect(c.cone).toBeCloseTo(-a.cone);
  });
  it("produces plump tapered corner curls with larger cone taper than center edge pulls", () => {
    const edge = curlGeometry(0.5, 0.5, 0, 1.5, false);
    const corner = curlGeometry(0.5, 0.84, 0, 1.5, false);
    expect(corner.radius).toBeGreaterThan(0.12);
    expect(Math.abs(corner.cone)).toBeGreaterThan(Math.abs(edge.cone));
    expect(curlGeometry(0.5, 0.16, 0, 1.5, false).cone).toBeCloseTo(-corner.cone);
  });
  it("caps both axes proportionally and preserves full DPR when uncapped", () => {
    const { width, height } = pixelSize(1080, 1920, 3);
    expect(width * height).toBeLessThanOrEqual(DEFAULT_MAX_PIXELS);
    expect(width / height).toBeCloseTo(1080 / 1920);
    expect(pixelSize(1080, 1920, 3, Infinity)).toEqual({ width: 3240, height: 5760 });
    expect(pixelSize(240, 360, 2)).toEqual({ width: 480, height: 720 });
    // Fractional-DPR 2560x1600 tablet LayoutUnit (1204.703125 x 752.9375 @ 2.125) snaps to exact native pixels.
    expect(pixelSize(1204.703125, 752.9375, 2.125)).toEqual({ width: 2560, height: 1600 });
    expect(pixelSize(1, 3000, 2, 100)).toEqual({ width: 1, height: 100 });
    expect(pixelSize(3000, 1, 2, 100)).toEqual({ width: 100, height: 1 });
  });
});

describe("CurlMeshRenderer WebGL2 handle safety", () => {
  it("cleans up previously created program when a later constructor allocation fails", () => {
    let programCount = 0;
    const programs: Array<{ id: number }> = [];
    const deletedPrograms: unknown[] = [];
    const deletedShaders: unknown[] = [];
    const order: string[] = [];
    const gl = {
      VERTEX_SHADER: 1,
      FRAGMENT_SHADER: 2,
      COMPILE_STATUS: 3,
      LINK_STATUS: 4,
      ELEMENT_ARRAY_BUFFER: 5,
      STATIC_DRAW: 6,
      createProgram: vi.fn(() => {
        const p = { id: ++programCount };
        programs.push(p);
        return p;
      }),
      createShader: vi.fn(() => ({})),
      shaderSource: vi.fn(),
      compileShader: vi.fn(),
      getShaderParameter: vi.fn(() => { order.push("compile-check"); return true; }),
      getShaderInfoLog: vi.fn(() => ""),
      attachShader: vi.fn(),
      deleteShader: vi.fn((s: unknown) => { order.push("delete-shader"); deletedShaders.push(s); }),
      linkProgram: vi.fn(),
      getProgramParameter: vi.fn(() => programCount === 1),
      getProgramInfoLog: vi.fn(() => "second program link failed"),
      getUniformLocation: vi.fn(() => ({})),
      useProgram: vi.fn(),
      deleteProgram: vi.fn((p: unknown) => { deletedPrograms.push(p); }),
      createBuffer: vi.fn(() => null),
      deleteBuffer: vi.fn(),
      bindBuffer: vi.fn(),
      bufferData: vi.fn(),
      deleteTexture: vi.fn(),
    };
    const canvas = { getContext: () => gl } as unknown as HTMLCanvasElement;
    expect(() => new CurlMeshRenderer(canvas)).toThrow("second program link failed");
    // Checks COMPILE_STATUS before deleting shaders.
    expect(order.indexOf("compile-check")).toBeLessThan(order.indexOf("delete-shader"));
    // Both the failed second program and the already-linked first program are deleted.
    expect(deletedPrograms).toContain(programs[1]);
    expect(deletedPrograms).toContain(programs[0]);
    expect(deletedShaders).toHaveLength(4);
  });

  it("throws a neutral error when WebGL2 context is unavailable and clears programs on dispose", () => {
    const noGlCanvas = { getContext: () => null } as unknown as HTMLCanvasElement;
    expect(() => new CurlMeshRenderer(noGlCanvas)).toThrow("WebGL2 context unavailable for page curl");

    const gl = {
      VERTEX_SHADER: 1, FRAGMENT_SHADER: 2, COMPILE_STATUS: 3, LINK_STATUS: 4,
      ELEMENT_ARRAY_BUFFER: 5, STATIC_DRAW: 6,
      createProgram: vi.fn(() => ({})),
      createShader: vi.fn(() => ({})),
      shaderSource: vi.fn(), compileShader: vi.fn(),
      getShaderParameter: vi.fn(() => true), getShaderInfoLog: vi.fn(() => ""),
      attachShader: vi.fn(), deleteShader: vi.fn(),
      linkProgram: vi.fn(), getProgramParameter: vi.fn(() => true), getProgramInfoLog: vi.fn(() => ""),
      getUniformLocation: vi.fn(() => ({})), useProgram: vi.fn(),
      deleteProgram: vi.fn(), createBuffer: vi.fn(() => ({})), deleteBuffer: vi.fn(),
      bindBuffer: vi.fn(), bufferData: vi.fn(), deleteTexture: vi.fn(),
    };
    const renderer = new CurlMeshRenderer({ getContext: () => gl } as unknown as HTMLCanvasElement);
    renderer.dispose();
    renderer.dispose();
    expect(gl.deleteProgram).toHaveBeenCalledTimes(2);
    expect(gl.deleteBuffer).toHaveBeenCalledTimes(1);
  });

  it("uploads the cone uniform and renders the 80x48 curl mesh", () => {
    const uniformLocations = new Map<string, { name: string }>();
    const gl = {
      VERTEX_SHADER: 1, FRAGMENT_SHADER: 2, COMPILE_STATUS: 3, LINK_STATUS: 4,
      ELEMENT_ARRAY_BUFFER: 5, STATIC_DRAW: 6, TRIANGLES: 7, UNSIGNED_SHORT: 8,
      CULL_FACE: 9, BACK: 10, FRONT: 11,
      isContextLost: () => false,
      createProgram: vi.fn(() => ({})),
      createShader: vi.fn(() => ({})),
      shaderSource: vi.fn(), compileShader: vi.fn(),
      getShaderParameter: vi.fn(() => true), getShaderInfoLog: vi.fn(() => ""),
      attachShader: vi.fn(), deleteShader: vi.fn(),
      linkProgram: vi.fn(), getProgramParameter: vi.fn(() => true), getProgramInfoLog: vi.fn(() => ""),
      getUniformLocation: vi.fn((_p: unknown, name: string) => {
        const loc = { name };
        uniformLocations.set(name, loc);
        return loc;
      }),
      useProgram: vi.fn(), deleteProgram: vi.fn(),
      createBuffer: vi.fn(() => ({})), deleteBuffer: vi.fn(),
      bindBuffer: vi.fn(), bufferData: vi.fn(), deleteTexture: vi.fn(),
      uniform2f: vi.fn(), uniform1f: vi.fn(), uniform3fv: vi.fn(),
      drawArrays: vi.fn(), drawElements: vi.fn(),
      enable: vi.fn(), disable: vi.fn(), cullFace: vi.fn(),
    };
    const renderer = new CurlMeshRenderer({ getContext: () => gl } as unknown as HTMLCanvasElement);
    const state = curlGeometry(0.45, 0.84, -0.5, 1.5, false);
    renderer.render(state);
    expect(gl.uniform1f).toHaveBeenCalledWith(expect.objectContaining({ name: "cone" }), state.cone);
    expect(gl.drawElements).toHaveBeenCalledWith(gl.TRIANGLES, 80 * 48 * 6, gl.UNSIGNED_SHORT, 0);
    renderer.dispose();
  });
});
