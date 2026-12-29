import { pixelSize, type CurlState } from "./curlGeometry";
import type { CurlRenderer, CurlStats } from "./types";

/** The same paper, coordinate system and shadow profile for both pipelines. */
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
out vec4 color;
vec4 shadow(vec2 p) {
  float x = dot(p-origin,normal) - radius;
  float across = dot(p-origin,vec2(-normal.y,normal.x));
  float width = radius * (1.5 + .75 * exp(-4.*across*across));
  float a = .32 * (1.-smoothstep(0.,width,max(x,0.))) * (1.-smoothstep(.78,1.,progress));
  return vec4(0.,0.,0.,a);
}
vec4 paper(vec2 source, float angle, bool reverse) {
  vec3 ink = texture(sheet,source / vec2(1.,height)).rgb;
  float roll = sin(angle);
  float gleam = pow(max(0.,cos(angle-1.03)),26.);
  vec3 base = reverse ? mix(vec3(1.,.954,.856),ink,.16) : ink;
  float alpha = reverse ? .965 : 1.;
  vec3 rgb = base * (1.-.30*roll) + .21*gleam;
  return vec4(rgb*alpha,alpha);
}`;

/** One RGBA8 page, no mip chain or readback. Upload timings are CPU submission times. */
export abstract class CurlGL implements CurlRenderer {
  protected readonly gl: WebGL2RenderingContext;
  private readonly texture: WebGLTexture;
  private readonly programs: WebGLProgram[] = [];
  private stats: CurlStats = { width: 0, height: 0, uploadMs: 0, textureMB: 0 };

  constructor(private readonly canvas: HTMLCanvasElement) {
    const gl = canvas.getContext("webgl2", {
      alpha: true, antialias: false, depth: false, stencil: false, powerPreference: "low-power",
    });
    if (!gl) throw new Error("需要启用 WebGL2 才能运行卷页演示。");
    this.gl = gl;
    this.texture = gl.createTexture();
    gl.bindTexture(gl.TEXTURE_2D, this.texture);
    gl.texParameteri(gl.TEXTURE_2D, gl.TEXTURE_MIN_FILTER, gl.LINEAR);
    gl.texParameteri(gl.TEXTURE_2D, gl.TEXTURE_MAG_FILTER, gl.LINEAR);
    gl.texParameteri(gl.TEXTURE_2D, gl.TEXTURE_WRAP_S, gl.CLAMP_TO_EDGE);
    gl.texParameteri(gl.TEXTURE_2D, gl.TEXTURE_WRAP_T, gl.CLAMP_TO_EDGE);
  }

  protected program(vertex: string, fragment: string) {
    const gl = this.gl;
    const program = gl.createProgram();
    this.programs.push(program);
    for (const [type, source] of [[gl.VERTEX_SHADER, vertex], [gl.FRAGMENT_SHADER, fragment]] as const) {
      const shader = gl.createShader(type)!;
      gl.shaderSource(shader, source);
      gl.compileShader(shader);
      gl.attachShader(program, shader);
      gl.deleteShader(shader);
      if (!gl.getShaderParameter(shader, gl.COMPILE_STATUS)) throw Error(gl.getShaderInfoLog(shader) ?? "Shader error");
    }
    gl.linkProgram(program);
    if (!gl.getProgramParameter(program, gl.LINK_STATUS)) throw Error(gl.getProgramInfoLog(program) ?? "Link error");
    const uniform = (name: string) => gl.getUniformLocation(program, name);
    const origin = uniform("origin"), normal = uniform("normal"), radius = uniform("radius");
    const height = uniform("height"), progress = uniform("progress");
    return (s: CurlState) => {
      gl.useProgram(program);
      gl.uniform2f(origin, s.origin.x, s.origin.y);
      gl.uniform2f(normal, s.normal.x, s.normal.y);
      gl.uniform1f(radius, s.radius);
      gl.uniform1f(height, s.height);
      gl.uniform1f(progress, s.progress);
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
    Object.assign(this.stats, size);
  }

  setPageTexture(page: HTMLCanvasElement | ImageBitmap): void {
    const gl = this.gl;
    const { width, height } = this.stats;
    if (page.width !== width || page.height !== height) {
      const scaled = document.createElement("canvas");
      scaled.width = width;
      scaled.height = height;
      scaled.getContext("2d")!.drawImage(page, 0, 0, width, height);
      page = scaled;
    }
    const start = performance.now();
    gl.bindTexture(gl.TEXTURE_2D, this.texture);
    gl.texImage2D(gl.TEXTURE_2D, 0, gl.RGBA8, gl.RGBA, gl.UNSIGNED_BYTE, page);
    if (gl.isContextLost() || gl.getError() !== gl.NO_ERROR) throw Error("Texture unavailable");
    this.stats.uploadMs = performance.now() - start;
    this.stats.textureMB = width * height * 4 / 1e6;
  }

  abstract render(state: CurlState): void;
  getStats(): CurlStats { return { ...this.stats }; }
  dispose(): void {
    const gl = this.gl;
    gl.useProgram(null);
    for (const program of this.programs) gl.deleteProgram(program);
    gl.deleteTexture(this.texture);
  }
}
