import { pixelSize, type CurlState } from "./curlGeometry";
import type { CurlRenderer, PageTextureUploadOptions, TextureQuality } from "./types";

const MAX_TEXTURES_DESKTOP = 12;
const MAX_TEXTURES_MOBILE = 8;
const MAX_TEXTURE_BYTES_DESKTOP = 144 * 1024 * 1024;
const MAX_TEXTURE_BYTES_MOBILE = 96 * 1024 * 1024;

interface CachedTexture {
  texture: WebGLTexture;
  quality: TextureQuality;
  bytes: number;
}

function defaultTextureBudget(canvas: HTMLCanvasElement): { maxCount: number; maxBytes: number } {
  let coarse = false;
  try {
    coarse = canvas.ownerDocument?.defaultView?.matchMedia?.("(pointer: coarse)")?.matches === true;
  } catch { /* Non-browser host */ }
  return coarse
    ? { maxCount: MAX_TEXTURES_MOBILE, maxBytes: MAX_TEXTURE_BYTES_MOBILE }
    : { maxCount: MAX_TEXTURES_DESKTOP, maxBytes: MAX_TEXTURE_BYTES_DESKTOP };
}

function textureBytesOf(page: HTMLCanvasElement | ImageBitmap): number {
  const w = Math.max(1, page.width || 1);
  const h = Math.max(1, page.height || 1);
  return w * h * 4;
}

function qualitySatisfies(actual: TextureQuality, required: TextureQuality): boolean {
  return required === "dom" || actual === "native";
}

export const header = `#version 300 es
precision highp float;
uniform vec2 origin, normal;
uniform float radius, cone, height, progress;
uniform vec3 spread; // live side (-1 earlier, +1 later, 0 single), anchor, twist
const float PI = 3.14159265;
float rowProgress(float y) { return clamp(progress + spread.z * (y - spread.y), 0., 1.); }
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
uniform sampler2D later;
uniform vec3 backColor;
out vec4 color;
// Behind a turning leaf, the earlier leading page and later trailing page
// never move. Draw just the stationary origin half over the live destination.
vec4 bookBase(vec2 uv) {
  float x = normal.x * (2. * uv.x - 1.);
  float p = rowProgress(uv.y);
  float lift = sin(PI * p);
  float crease = .19 * exp(-abs(x) * 37.);
  float edge = 1. - 2. * p;
  float penumbra = .22 * exp(-abs(x - edge) / (.024 + .25 * lift));
  float shade = lift * (crease + penumbra);
  if (x * spread.x > 0.) return vec4(0., 0., 0., shade);
  vec3 ink = x < 0. ? texture(sheet, uv).rgb : texture(later, uv).rgb;
  return vec4(ink * (1. - shade), 1.);
}
vec4 bookPaper(vec2 uv, float angle, bool reverse) {
  // The back is printed in its final orientation. Reverse the material UV,
  // not the glyphs. Neither face is a tinted copy of the other.
  vec3 ink = reverse ? texture(later, vec2(1. - uv.x, uv.y)).rgb : texture(sheet, uv).rgb;
  float lift = sin(PI * progress);
  float crease = .19 * exp(-abs(2. * uv.x - 1.) * 37.);
  float shade = .26 * sin(angle) + crease;
  float shoulder = pow(max(0., cos(angle - (reverse ? 2.12 : .98))), 14.);
  return vec4(ink * (1. - lift * shade) + lift * shoulder * (.025 + .105 * backColor), 1.);
}
float localRadius(vec2 p) {
  if (radius <= 0.0) return 0.0;
  vec2 tangent = vec2(-normal.y, normal.x);
  float along = dot(p - origin, tangent);
  return max(0.0001, radius * (1.0 + cone * clamp(along / max(1.0, height), -0.85, 0.85)));
}
vec4 shadow(vec2 p) {
  float r = localRadius(p);
  if (r <= 0.0) return vec4(0.0);
  vec2 center = vec2(0.5, 0.5 * height);
  vec2 projected = center + (p - center) * (max(0.8, 3.2 - r) / 3.2);
  float x = dot(projected - origin, normal) - r;
  float across = dot(projected - origin, vec2(-normal.y, normal.x));
  float fade = smoothstep(0.0, 0.06, progress) * (1.0 - smoothstep(0.80, 1.0, progress));
  float contactWidth = max(0.012, r * 0.42);
  float contact = 0.16 * (1.0 - smoothstep(0.0, contactWidth, x));
  float ambientWidth = max(0.02, r * (1.75 + 0.65 * exp(-3.0 * across * across)));
  float ambient = 0.15 * pow(max(0.0, 1.0 - smoothstep(0.0, ambientWidth, x)), 1.35);
  float a = min(0.31, contact + ambient) * fade;
  return vec4(0.0, 0.0, 0.0, a);
}
vec4 paper(vec2 source, float angle, float r, bool reverse) {
  vec2 uv = source / vec2(1.0, height);
  vec3 ink = texture(sheet, uv).rgb;
  if (!reverse) {
    float shade = 0.18 * sin(angle);
    if (r > 0.0) {
      // Project the free edge of the reflected sheet onto the flat paper.
      float d = dot(source - origin, normal);
      vec2 tip = source + normal * (PI * r - 2.0 * d);
      vec2 outside = max(-tip, tip - vec2(1.0, height));
      shade += 0.14 * (1.0 - smoothstep(0.0, 0.72 * r, max(outside.x, outside.y))) * step(d, 0.0);
    }
    float shoulder = pow(max(0.0, cos(angle - 1.2)), 20.0);
    vec3 gleam = (0.04 + 0.14 * backColor) * shoulder;
    return vec4(ink * (1.0 - shade) + gleam, 1.0);
  }
  vec3 base = mix(backColor, ink, 0.16);
  float shade = 0.26 * sin(angle);
  if (r > 0.0) {
    float d = dot(source - origin, normal);
    shade += 0.045 * (1.0 - smoothstep(0.0, 2.2 * r, max(0.0, d - PI * r)));
  }
  float crest = pow(max(0.0, cos(angle - 1.72)), 36.0);
  vec3 gleam = (0.05 + 0.22 * backColor) * crest;
  vec3 col = base * (1.0 - shade) + gleam;
  float edgeX = max(1.0 - smoothstep(0.0, 0.006, uv.x), 1.0 - smoothstep(0.0, 0.006, 1.0 - uv.x));
  float edgeY = max(1.0 - smoothstep(0.0, 0.004, uv.y), 1.0 - smoothstep(0.0, 0.004, 1.0 - uv.y));
  float edge = max(edgeX, edgeY) * smoothstep(0.0, 0.04, progress);
  float luma = dot(backColor, vec3(0.299, 0.587, 0.114));
  vec3 rimColor = mix(min(vec3(1.0), base + vec3(0.15)), base * 0.76, smoothstep(0.35, 0.65, luma));
  return vec4(mix(col, rimColor, edge), 1.0);
}`;

/** One byte- and count-bounded LRU per WebGL context. No mip chain or CPU readback. */
export abstract class CurlGL implements CurlRenderer {
  protected readonly gl: WebGL2RenderingContext;
  private readonly textures = new Map<string, CachedTexture>();
  private readonly transient = new Map<"earlier" | "later", WebGLTexture>();
  private readonly pinned = new Set<string>();
  private readonly programs: WebGLProgram[] = [];
  private readonly maxTextures: number;
  private readonly maxTextureBytes: number;
  private totalTextureBytes = 0;

  constructor(private readonly canvas: HTMLCanvasElement) {
    const gl = canvas.getContext("webgl2", {
      alpha: true, antialias: false, depth: false, stencil: false, powerPreference: "low-power",
    });
    if (!gl) throw new Error("WebGL2 context unavailable for page curl");
    this.gl = gl;
    const budget = defaultTextureBudget(canvas);
    this.maxTextures = budget.maxCount;
    this.maxTextureBytes = budget.maxBytes;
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
    const spread = uniform("spread"), sheet = uniform("sheet"), later = uniform("later");
    const cone = uniform("cone"), height = uniform("height"), progress = uniform("progress"), backColor = uniform("backColor");
    gl.useProgram(program);
    if (typeof gl.uniform1i === "function") {
      if (sheet) gl.uniform1i(sheet, 0);
      if (later) gl.uniform1i(later, 1);
    }
    return (s: CurlState) => {
      gl.useProgram(program);
      gl.uniform2f(origin, s.origin.x, s.origin.y);
      gl.uniform2f(normal, s.normal.x, s.normal.y);
      gl.uniform1f(radius, s.radius);
      gl.uniform1f(cone, s.cone);
      gl.uniform1f(height, s.height);
      gl.uniform1f(progress, s.progress);
      gl.uniform3fv(backColor, s.backColor);
      const book = s.spread;
      gl.uniform3fv(spread, book ? [book.live === "earlier" ? -1 : 1, book.anchor, book.twist] : [0, 0, 0]);
      if (book) gl.uniform1i(later, 1);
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

  hasPageTexture(key: string, minQuality: TextureQuality = "dom"): boolean {
    if (this.gl.isContextLost()) return false;
    const entry = this.textures.get(key);
    return Boolean(entry && qualitySatisfies(entry.quality, minQuality));
  }

  touchPageTexture(key: string): boolean {
    const entry = this.textures.get(key);
    if (!entry || this.gl.isContextLost()) return false;
    this.textures.delete(key);
    this.textures.set(key, entry);
    return true;
  }

  usePageTexture(key: string, face: "earlier" | "later" = "earlier"): boolean {
    const entry = this.textures.get(key);
    if (!entry || this.gl.isContextLost()) return false;
    this.textures.delete(key);
    this.textures.set(key, entry);
    const gl = this.gl;
    if (face === "later") gl.activeTexture(gl.TEXTURE1);
    gl.bindTexture(gl.TEXTURE_2D, entry.texture);
    if (face === "later") gl.activeTexture(gl.TEXTURE0);
    return true;
  }

  pinPageTextures(keys: readonly string[]): void {
    this.pinned.clear();
    for (const key of keys) {
      if (key) this.pinned.add(key);
    }
  }

  unpinPageTextures(): void {
    this.pinned.clear();
  }

  evictPageTexturesByPrefix(prefix: string): void {
    if (!prefix) return;
    for (const [key, entry] of [...this.textures.entries()]) {
      if (!key.startsWith(prefix) || this.pinned.has(key)) continue;
      this.gl.deleteTexture(entry.texture);
      this.textures.delete(key);
      this.totalTextureBytes = Math.max(0, this.totalTextureBytes - entry.bytes);
    }
  }

  clearPageTextures(): void {
    for (const entry of this.textures.values()) this.gl.deleteTexture(entry.texture);
    this.textures.clear();
    this.totalTextureBytes = 0;
    this.pinned.clear();
    for (const texture of this.transient.values()) this.gl.deleteTexture(texture);
    this.transient.clear();
  }

  private evictForBudget(incomingBytes: number): void {
    if (this.textures.size === 0) return;
    for (const [key, entry] of this.textures) {
      const overCount = this.textures.size >= this.maxTextures;
      const overBytes = this.totalTextureBytes + incomingBytes > this.maxTextureBytes;
      if (!overCount && !overBytes) break;
      if (this.pinned.has(key)) continue;
      this.gl.deleteTexture(entry.texture);
      this.textures.delete(key);
      this.totalTextureBytes = Math.max(0, this.totalTextureBytes - entry.bytes);
    }
  }

  setTransientPageTexture(page: HTMLCanvasElement | ImageBitmap, face: "earlier" | "later" = "earlier"): boolean {
    const gl = this.gl;
    if (gl.isContextLost()) return false;
    const texture = this.transient.get(face) ?? gl.createTexture();
    if (!texture) return false;
    if (face === "later") gl.activeTexture(gl.TEXTURE1);
    try {
      gl.bindTexture(gl.TEXTURE_2D, texture);
      gl.texParameteri(gl.TEXTURE_2D, gl.TEXTURE_MIN_FILTER, gl.LINEAR);
      gl.texParameteri(gl.TEXTURE_2D, gl.TEXTURE_MAG_FILTER, gl.LINEAR);
      gl.texParameteri(gl.TEXTURE_2D, gl.TEXTURE_WRAP_S, gl.CLAMP_TO_EDGE);
      gl.texParameteri(gl.TEXTURE_2D, gl.TEXTURE_WRAP_T, gl.CLAMP_TO_EDGE);
      gl.texImage2D(gl.TEXTURE_2D, 0, gl.RGBA8, gl.RGBA, gl.UNSIGNED_BYTE, page);
      if (!gl.isContextLost() && gl.getError() === gl.NO_ERROR) {
        this.transient.set(face, texture);
        return true;
      }
    } catch { /* Invalid or cross-origin canvas. */ }
    finally {
      if (face === "later") gl.activeTexture(gl.TEXTURE0);
    }
    gl.deleteTexture(texture);
    this.transient.delete(face);
    return false;
  }

  setPageTexture(
    page: HTMLCanvasElement | ImageBitmap,
    key: string,
    options?: PageTextureUploadOptions,
  ): boolean {
    const gl = this.gl;
    if (gl.isContextLost()) return false;
    const quality: TextureQuality = options?.quality ?? "native";
    const bind = options?.bind !== false;
    const existing = this.textures.get(key);
    if (existing) {
      // Never downgrade a pixel-exact native capture with a late DOM raster,
      // and never mutate a texture currently pinned by an active turn.
      if (qualitySatisfies(existing.quality, quality) || this.pinned.has(key)) {
        return bind ? this.usePageTexture(key) : true;
      }
    }
    const bytes = textureBytesOf(page);
    if (!existing) this.evictForBudget(bytes);
    const texture = existing ? existing.texture : gl.createTexture();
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
        if (!existing) gl.deleteTexture(texture);
        return false;
      }
    } catch (error) {
      if (!existing) gl.deleteTexture(texture);
      throw error;
    }
    if (existing) {
      this.totalTextureBytes = Math.max(0, this.totalTextureBytes - existing.bytes) + bytes;
      this.textures.delete(key);
      this.textures.set(key, { texture, quality, bytes });
    } else {
      this.totalTextureBytes += bytes;
      this.textures.set(key, { texture, quality, bytes });
    }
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
