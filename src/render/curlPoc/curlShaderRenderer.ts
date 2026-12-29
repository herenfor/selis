import { CurlGL, header, lighting, triangle } from "./curlGL";
import type { CurlState } from "./curlGeometry";

// Invert x = r sin(s/r) along the cylinder normal. The lifted, reflected
// branch wins where both solutions are inside the original sheet.
const fragment = `${header}
in vec2 page;
${lighting}
bool inside(vec2 p) {
  return p.x >= 0. && p.x <= 1. && p.y >= 0. && p.y <= height;
}
void main() {
  if (progress <= 0.) { color = paper(page,0.,false); return; }
  if (progress >= 1.) { color = vec4(0.); return; }
  float x = dot(page-origin,normal);
  if (x > radius) { color = shadow(page); return; }
  float theta = asin(clamp(x / radius, 0., 1.));
  float back = (PI-theta)*radius - min(x,0.);
  vec2 source = page + normal*(back-x);
  if (inside(source)) { color = paper(source,PI-theta,true); return; }
  if (x <= 0.) { color = paper(page,0.,false); return; }
  source = page + normal*(theta*radius-x);
  color = inside(source) ? paper(source,theta,false) : shadow(page);
}`;

export class CurlShaderRenderer extends CurlGL {
  private readonly use = this.program(triangle, fragment);

  render(state: CurlState): void {
    if (this.gl.isContextLost()) throw Error("Context lost");
    this.use(state);
    this.gl.drawArrays(this.gl.TRIANGLES, 0, 3);
  }
}
