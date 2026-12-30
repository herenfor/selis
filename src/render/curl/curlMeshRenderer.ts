import { CurlGL, header, lighting, triangle } from "./curlGL";
import { curlGeometry, type CurlState } from "./curlGeometry";

const columns = 80, rows = 48;
const vertex = `${header}
out vec2 source;
out float angle;
out float vRadius;
// Integrate a unit-length strip whose tangent rotates linearly through 2b.
// Solve its mean angle from the desired tip x, rather than rotating a board
// at a constant angular speed. The bind and the fingertip are exact constraints.
float sinc(float x) { return abs(x) < .0001 ? 1. : sin(x) / x; }
void bookVertex(vec2 uv) {
  float u = normal.x > 0. ? uv.x : 1. - uv.x;
  float p = rowProgress(uv.y);
  float b = (1.04 + .20 * abs(uv.y - spread.y)) * sin(PI * p);
  float mean = acos(clamp((1. - 2. * p) / sinc(b), -1., 1.));
  float phi = mean + b * (u - 1.);
  float chord = u * sinc(b * u);
  float x = normal.x * chord * cos(phi);
  float z = chord * sin(phi);
  float w = 1. - .12 * z;
  // Keep the projected tip at the pointer even with perspective lift.
  gl_Position = vec4(x * (1. - .12 * u * z), (1. - 2. * uv.y) * (1. - .08 * z), 0., w);
  source = vec2(.5 + .5 * normal.x * u, uv.y);
  angle = mean + b * (2. * u - 1.);
  vRadius = 0.;
}
void main() {
  vec2 uv = vec2(gl_VertexID % ${columns + 1}, gl_VertexID / ${columns + 1}) / vec2(${columns}.,${rows}.);
  if (spread.x != 0.) { bookVertex(uv); return; }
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
void main() {
  color = spread.x == 0. ? paper(source, angle, vRadius, !gl_FrontFacing)
                         : bookPaper(source, angle, !gl_FrontFacing);
}`;
const shade = `${header}
in vec2 page;
${lighting}
void main() { color = spread.x == 0. ? shadow(page) : bookBase(page / vec2(1., height)); }`;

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

  /** Compile & link GPU PSOs via a representative shadow + mesh draw behind loading. */
  warmPipelines(spread = false): boolean {
    const gl = this.gl;
    if (gl.isContextLost()) return false;
    const dummy = gl.createTexture();
    if (!dummy) return false;
    const pixel = new Uint8Array([255, 255, 255, 255]);
    try {
      for (const unit of [gl.TEXTURE0, gl.TEXTURE1]) {
        gl.activeTexture(unit);
        gl.bindTexture(gl.TEXTURE_2D, dummy);
        gl.texParameteri(gl.TEXTURE_2D, gl.TEXTURE_MIN_FILTER, gl.LINEAR);
        gl.texParameteri(gl.TEXTURE_2D, gl.TEXTURE_MAG_FILTER, gl.LINEAR);
        gl.texParameteri(gl.TEXTURE_2D, gl.TEXTURE_WRAP_S, gl.CLAMP_TO_EDGE);
        gl.texParameteri(gl.TEXTURE_2D, gl.TEXTURE_WRAP_T, gl.CLAMP_TO_EDGE);
        gl.texImage2D(gl.TEXTURE_2D, 0, gl.RGBA8, 1, 1, 0, gl.RGBA, gl.UNSIGNED_BYTE, pixel);
      }
      gl.activeTexture(gl.TEXTURE0);
      this.render(curlGeometry(0.35, 0.82, -0.18, 1.6, false, [0.96, 0.95, 0.92]));
      if (spread) {
        this.render(curlGeometry(0.35, 0.65, -0.12, 0.72, false, [0.96, 0.95, 0.92], "later"));
      }
      gl.clearColor(0, 0, 0, 0);
      gl.clear(gl.COLOR_BUFFER_BIT);
      return !gl.isContextLost();
    } catch {
      return false;
    } finally {
      gl.activeTexture(gl.TEXTURE1);
      gl.bindTexture(gl.TEXTURE_2D, null);
      gl.activeTexture(gl.TEXTURE0);
      gl.bindTexture(gl.TEXTURE_2D, null);
      gl.deleteTexture(dummy);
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
