import { CurlGL, header, lighting, triangle } from "./curlGL";
import type { CurlState } from "./curlGeometry";

const columns = 64, rows = 32;
const vertex = `${header}
out vec2 source;
out float angle;
void main() {
  vec2 uv = vec2(gl_VertexID % ${columns + 1}, gl_VertexID / ${columns + 1}) / vec2(${columns}.,${rows}.);
  source = uv * vec2(1.,height);
  float d = dot(source-origin,normal);
  angle = clamp(d/max(radius,.000001),0.,PI);
  float x = min(d,0.) + radius*sin(angle) - max(0.,d-PI*radius);
  vec2 p = source + normal*(x-d);
  gl_Position = vec4(p.x*2.-1.,1.-2.*p.y/height,0.,1.);
}`;
const fragment = `${header}
in vec2 source;
in float angle;
${lighting}
void main() { color = paper(source,angle,!gl_FrontFacing); }`;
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
