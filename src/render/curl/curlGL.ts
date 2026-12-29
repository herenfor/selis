import { pixelSize, type CurlState } from "./curlGeometry";
import type { CurlRenderer } from "./types";

const MAX_TEXTURES = 6;

export const header = `#version 300 es
precision highp float;
uniform vec2 origin, normal;
uniform float radius, height, progress;
const float PI = 3.14159265;
`;
export const triangle = `${header}
out vec2 page;
void main() {
  vec2 uv = vec2((gl_VertexID << 1) & 2, gl_VertexID & 2);
  page = uv * vec2(1., height);
  gl_Position = vec4(uv.x*2.-1., 1.-uv.y*2., 0., 1.);
}`;
export const lighting = `
uniform sampler2D sheet;
uniform vec3 backColor;
out vec4 color;
vec4 shadow(vec2 p) {
  if (radius <= 0.) return vec4(0.);
  float x = dot(p-origin,normal) - radius;
  float across = dot(p-origin,vec2(-normal.y,normal.x));
  float width = radius * (1.35 + .6 * exp(-4.*across*across));
  float fade = smoothstep(0.,.08,progress) * (1.-smoothstep(.76,1.,progress));
  float a = .24 * (1.-smoothstep(0.,width,x)) * fade;
  return vec4(0.,0.,0.,a);
}
vec4 paper(vec2 source, float angle, bool reverse) {
  vec3 ink = texture(sheet,source / vec2(1.,height)).rgb;
  vec3 base = reverse ? mix(backColor,ink,.09) : ink;
  float shade = .21*sin(angle);
  if (!reverse && radius > 0.) {
    // Project the free edge of the reflected sheet onto the flat paper.
    float d = dot(source-origin,normal);
    vec2 tip = source + normal*(PI*radius-2.*d);
    vec2 outside = max(-tip,tip-vec2(1.,height));
    shade += .13*(1.-smoothstep(0.,.65*radius,max(outside.x,outside.y))) * step(d,0.);
  }
  float crest = pow(max(0.,cos(angle-1.65)),52.);
  vec3 gleam = (.035 + .19*backColor) * crest;
  return vec4(base*(1.-shade) + gleam,1.);
}`;

/** One LRU per WebGL context. No mip chain, CPU bitmap cache or readback. */
export abstract class CurlGL implements CurlRenderer {
  protected readonly gl: WebGL2RenderingContext;
  private readonly textures = new Map<string, WebGLTexture>();
  private readonly programs: WebGLProgram[] = [];

  constructor(private readonly canvas: HTMLCanvasElement) {
    const gl = canvas.getContext("webgl2", {
      alpha: true, antialias: false, depth: false, stencil: false, powerPreference: "low-power",
    });
    if (!gl) throw new Error("WebGL2 context unavailable for page curl");
    this.gl = gl;
  }

  protected program(vertex: string, fragment: string) {
    const gl = this.gl;
    const program = gl.createProgram();
    if (!program) throw new Error("WebGL2 program allocation failed");
    const shaders: WebGLShader[] = [];
    try {
      for (const [type, source] of [[gl.VERTEX_SHADER, vertex], [gl.FRAGMENT_SHADER, fragment]] as const) {
        const shader = gl.createShader(type);
        if (!shader) throw new Error("WebGL2 shader allocation failed");
        shaders.push(shader);
        gl.shaderSource(shader, source);
        gl.compileShader(shader);
        if (!gl.getShaderParameter(shader, gl.COMPILE_STATUS)) {
          throw new Error(gl.getShaderInfoLog(shader) ?? "Shader compile error");
        }
        gl.attachShader(program, shader);
      }
      gl.linkProgram(program);
      if (!gl.getProgramParameter(program, gl.LINK_STATUS)) {
        throw new Error(gl.getProgramInfoLog(program) ?? "Program link error");
      }
    } catch (error) {
      gl.deleteProgram(program);
      throw error;
    } finally {
      for (const shader of shaders) gl.deleteShader(shader);
    }
    this.programs.push(program);
    const uniform = (name: string) => gl.getUniformLocation(program, name);
    const origin = uniform("origin"), normal = uniform("normal"), radius = uniform("radius");
    const height = uniform("height"), progress = uniform("progress"), backColor = uniform("backColor");
    return (s: CurlState) => {
      gl.useProgram(program);
      gl.uniform2f(origin, s.origin.x, s.origin.y);
      gl.uniform2f(normal, s.normal.x, s.normal.y);
      gl.uniform1f(radius, s.radius);
      gl.uniform1f(height, s.height);
      gl.uniform1f(progress, s.progress);
      gl.uniform3fv(backColor, s.backColor);
    };
  }

  resize(width: number, height: number, dpr: number, maxPixels?: number): void {
    const size = pixelSize(width, height, dpr, maxPixels);
    if (this.canvas.width !== size.width || this.canvas.height !== size.height) {
      // Avoid even a transient landscape-width × portrait-height buffer.
      this.canvas.height = 1;
      this.canvas.width = size.width;
      this.canvas.height = size.height;
    }
    this.gl.viewport(0, 0, size.width, size.height);
  }

  usePageTexture(key: string): boolean {
    const texture = this.textures.get(key);
    if (!texture || this.gl.isContextLost()) return false;
    this.textures.delete(key);
    this.textures.set(key, texture);
    this.gl.bindTexture(this.gl.TEXTURE_2D, texture);
    return true;
  }

  clearPageTextures(): void {
    for (const texture of this.textures.values()) this.gl.deleteTexture(texture);
    this.textures.clear();
  }

  setPageTexture(page: HTMLCanvasElement | ImageBitmap, key: string): boolean {
    const gl = this.gl;
    if (this.usePageTexture(key)) return true;
    if (gl.isContextLost()) return false;
    if (this.textures.size === MAX_TEXTURES) {
      const oldest = this.textures.keys().next().value!;
      gl.deleteTexture(this.textures.get(oldest)!);
      this.textures.delete(oldest);
    }
    const texture = gl.createTexture();
    if (!texture) return false;
    try {
      gl.bindTexture(gl.TEXTURE_2D, texture);
      gl.texParameteri(gl.TEXTURE_2D, gl.TEXTURE_MIN_FILTER, gl.LINEAR);
      gl.texParameteri(gl.TEXTURE_2D, gl.TEXTURE_MAG_FILTER, gl.LINEAR);
      gl.texParameteri(gl.TEXTURE_2D, gl.TEXTURE_WRAP_S, gl.CLAMP_TO_EDGE);
      gl.texParameteri(gl.TEXTURE_2D, gl.TEXTURE_WRAP_T, gl.CLAMP_TO_EDGE);
      // UVs are normalized. Keep the native crop's exact scaled size even when
      // the drawing buffer differs by a pixel due to fractional device scaling.
      gl.texImage2D(gl.TEXTURE_2D, 0, gl.RGBA8, gl.RGBA, gl.UNSIGNED_BYTE, page);
      // Idle/off-frame upload path only: verify GPU upload succeeded before caching.
      if (gl.isContextLost() || gl.getError() !== gl.NO_ERROR) {
        gl.deleteTexture(texture);
        return false;
      }
    } catch (error) {
      gl.deleteTexture(texture);
      throw error;
    }
    this.textures.set(key, texture);
    return true;
  }

  abstract render(state: CurlState): void;
  dispose(): void {
    const gl = this.gl;
    gl.useProgram(null);
    for (const program of this.programs) gl.deleteProgram(program);
    this.programs.length = 0;
    this.clearPageTextures();
  }
}
