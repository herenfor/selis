import { CurlGL, header, lighting, triangle } from "./curlGL";
import type { CurlState } from "./curlGeometry";

const columns = 80, rows = 48;
const vertex = `${header}
out vec2 source;
out float angle;
out float vRadius;
void main() {
  vec2 uv = vec2(gl_VertexID % ${columns + 1}, gl_VertexID / ${columns + 1}) / vec2(${columns}.,${rows}.);
  source = uv * vec2(1., height);
  float d = dot(source - origin, normal);
  vec2 tangent = vec2(-normal.y, normal.x);
  float along = dot(source - origin, tangent);
  float r = radius > 0.0
    ? max(0.0001, radius * (1.0 + cone * clamp(along / max(1.0, height), -0.85, 0.85)))
    : 0.0;
  vRadius = r;
  angle = r > 0.0 ? clamp(d / r, 0.0, PI) : 0.0;
  float x = min(d, 0.0) + r * sin(angle) - max(0.0, d - PI * r);
  float z = r > 0.0 ? (d <= 0.0 ? 0.0 : (d < PI * r ? r * (1.0 - cos(angle)) : 2.0 * r)) : 0.0;
  vec2 p = source + normal * (x - d);
  vec2 center = vec2(0.5, 0.5 * height);
  float persp = 3.2 / max(0.8, 3.2 - z);
  vec2 proj = center + (p - center) * persp;
  gl_Position = vec4(proj.x * 2.0 - 1.0, 1.0 - 2.0 * proj.y / height, 0.0, 1.0);
}`;
const fragment = `${header}
in vec2 source;
in float angle;
in float vRadius;
${lighting}
void main() { color = paper(source, angle, vRadius, !gl_FrontFacing); }`;
const shade = `${header}
in vec2 page;
${lighting}
void main() { color = shadow(page); }`;

export class CurlMeshRenderer extends CurlGL {
  private readonly use: (state: CurlState) => void;
  private readonly useShadow: (state: CurlState) => void;
  private indices: WebGLBuffer | null = null;

  constructor(canvas: HTMLCanvasElement) {
    super(canvas);
    const gl = this.gl;
    try {
      this.use = this.program(vertex, fragment);
      this.useShadow = this.program(triangle, shade);
      const indices = gl.createBuffer();
      if (!indices) throw new Error("WebGL2 index buffer allocation failed");
      this.indices = indices;
      const data: number[] = [];
      for (let y = 0; y < rows; y++) {
        for (let x = 0; x < columns; x++) {
          const a = y * (columns + 1) + x, b = a + columns + 1;
          data.push(a, b, a + 1, a + 1, b, b + 1);
        }
      }
      gl.bindBuffer(gl.ELEMENT_ARRAY_BUFFER, indices);
      gl.bufferData(gl.ELEMENT_ARRAY_BUFFER, new Uint16Array(data), gl.STATIC_DRAW);
    } catch (error) {
      this.dispose();
      throw error;
    }
  }

  render(state: CurlState): void {
    const gl = this.gl;
    if (gl.isContextLost()) throw new Error("Context lost");
    this.useShadow(state);
    gl.drawArrays(gl.TRIANGLES, 0, 3);
    this.use(state);
    // With no depth attachment, paint the reflected side last in either direction.
    gl.enable(gl.CULL_FACE);
    gl.cullFace(gl.BACK);
    gl.drawElements(gl.TRIANGLES, columns * rows * 6, gl.UNSIGNED_SHORT, 0);
    gl.cullFace(gl.FRONT);
    gl.drawElements(gl.TRIANGLES, columns * rows * 6, gl.UNSIGNED_SHORT, 0);
    gl.disable(gl.CULL_FACE);
  }

  override dispose(): void {
    if (this.indices) {
      this.gl.deleteBuffer(this.indices);
      this.indices = null;
    }
    super.dispose();
  }
}
