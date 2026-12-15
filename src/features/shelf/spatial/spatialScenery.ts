import { COMMON_GLSL } from "./spatialShaders";

type Vec3 = [number, number, number];
export interface SceneryMesh {
  data: Float32Array;
  solidCount: number;
  glowCount: number;
}

const subtract = (a: Vec3, b: Vec3): Vec3 => [a[0] - b[0], a[1] - b[1], a[2] - b[2]];
const cross = (a: Vec3, b: Vec3): Vec3 => [a[1] * b[2] - a[2] * b[1], a[2] * b[0] - a[0] * b[2], a[0] * b[1] - a[1] * b[0]];
const unit = (a: Vec3): Vec3 => {
  const length = Math.hypot(...a) || 1;
  return [a[0] / length, a[1] / length, a[2] / length];
};

/** Build 3D ink washes from soft, overlapping brush dabs instead of hard-edged faces. */
export function buildSceneryMesh(object: "pavilion" | "boat"): SceneryMesh {
  const data: number[] = [];
  const dab = (p: Vec3, normal: Vec3, tangent: Vec3, material: number, radius: number, opacity: number) => {
    data.push(...p, ...unit(normal), ...unit(tangent), material, radius, opacity);
  };
  const stroke = (
    a: Vec3, b: Vec3, width: number, material: number, opacity: number,
    normal: Vec3 = [0, 0, 1], seed = 0,
  ) => {
    const delta = subtract(b, a);
    const length = Math.hypot(...delta);
    if (length < 1e-7) return;
    const tangent = unit(delta);
    const helper: Vec3 = Math.abs(tangent[1]) < 0.9 ? [0, 1, 0] : [1, 0, 0];
    const side = unit(cross(tangent, helper));
    const steps = Math.max(2, Math.ceil(length / Math.max(width * 0.78, 0.00062)));
    for (let i = 0; i <= steps; i++) {
      const t = i / steps;
      const jitter = width * 0.12 * Math.sin(i * 2.17 + seed * 7.1);
      const p: Vec3 = [
        a[0] + delta[0] * t + side[0] * jitter,
        a[1] + delta[1] * t + side[1] * jitter,
        a[2] + delta[2] * t + side[2] * jitter,
      ];
      const brush = width * (0.78 + 0.22 * (0.5 + 0.5 * Math.sin(i * 1.73 + seed)));
      const pigment = opacity * (0.78 + 0.22 * (0.5 + 0.5 * Math.sin(i * 2.41 + seed * 2.3)));
      dab(p, normal, tangent, material, brush, pigment);
    }
  };
  const path = (points: Vec3[], width: number, material: number, opacity: number, normal: Vec3, seed: number) => {
    for (let i = 0; i + 1 < points.length; i++) stroke(points[i], points[i + 1], width, material, opacity, normal, seed + i);
  };
  const boxEdge = (x: number, z: number, w: number, d: number, y: number, width: number, material: number, opacity: number) => {
    const left = x - w / 2, right = x + w / 2, near = z - d / 2, far = z + d / 2;
    path([[left, y, near], [right, y, near], [right, y, far], [left, y, far], [left, y, near]], width, material, opacity, [0, 1, 0], x + z);
  };
  let lamp: Vec3;

  if (object === "pavilion") {
    // Grounded stone terrace plinth in quiet mountain-slate dry brush (no metallic trim).
    for (let layer = 0; layer < 3; layer++) {
      const y = layer * 0.0032;
      const width = 0.071 - layer * 0.009, depth = 0.054 - layer * 0.006;
      boxEdge(0, 0, width, depth, y, 0.0021, layer === 0 ? 6 : 0, 0.78);
      for (let row = -2; row <= 2; row++) {
        const z = row * depth * 0.2;
        stroke([-width * 0.44, y + 0.0005, z], [width * 0.44, y + 0.0005, z], 0.0022, layer === 0 ? 6 : 0, 0.62, [0, 1, 0], layer + row);
      }
    }

    // Refined medium-ink timber pillars and airy railing (淡墨柱身、檐下留白).
    for (const x of [-0.023, 0.023]) for (const z of [-0.016, 0.016]) {
      const normal: Vec3 = [Math.sign(x), 0.12, Math.sign(z)];
      stroke([x, 0.009, z], [x, 0.063, z], 0.0019, 1, 0.86, normal, x + z);
      dab([x, 0.059, z], normal, [1, 0, 0], 1, 0.0027, 0.8);
    }
    for (const z of [-0.019, 0.019]) {
      stroke([-0.028, 0.059, z], [0.028, 0.059, z], 0.0021, 1, 0.84, [0, 0, Math.sign(z)], z);
      stroke([-0.025, 0.025, z], [0.025, 0.025, z], 0.00135, 1, 0.74, [0, 0, Math.sign(z)], z + 1);
      for (const x of [-0.022, -0.014, -0.006, 0.006, 0.014, 0.022]) {
        stroke([x, 0.01, z], [x, 0.025, z], 0.00105, 6, 0.66, [0, 0, Math.sign(z)], x);
      }
    }
    for (const x of [-0.025, 0.025]) {
      stroke([x, 0.059, -0.02], [x, 0.059, 0.02], 0.00185, 1, 0.82, [Math.sign(x), 0, 0], x);
      stroke([x, 0.025, -0.019], [x, 0.025, 0.019], 0.00125, 1, 0.72, [Math.sign(x), 0, 0], x + 1);
    }

    // Two layered upturned roofs in classical Song/Yuan matte heavy ink (重墨青瓦，素墨勾檐，绝不鎏金发光).
    for (const [base, width, depth, rise] of [[0.063, 0.039, 0.03, 0.025], [0.087, 0.029, 0.022, 0.022]]) {
      const surface = (side: number, t: number, s: number, underside = false): Vec3 => {
        const y = base + rise * (1 - t) ** 1.65 + 0.009 * t ** 7 * (0.25 + 0.75 * s * s) - (underside ? 0.0024 : 0);
        const x = side < 2 ? s * width * t : (side === 2 ? -1 : 1) * width * t;
        const z = side < 2 ? (side === 0 ? -1 : 1) * depth * t : s * depth * t;
        return [x, y, z];
      };
      const roofNormal = (side: number, t: number, s: number): Vec3 => {
        const p = surface(side, t, s);
        const dt = subtract(surface(side, Math.min(0.999, t + 0.001), s), p);
        const ds = subtract(surface(side, t, Math.min(0.999, s + 0.001)), p);
        let n = unit(cross(dt, ds));
        if (n[1] < 0) n = [-n[0], -n[1], -n[2]];
        return n;
      };
      for (let side = 0; side < 4; side++) {
        for (let i = 0; i < 21; i++) for (let j = 0; j < 31; j++) {
          const t = 0.035 + i * 0.046, s = -0.97 + j * 0.0647;
          const p = surface(side, t, s);
          const n = roofNormal(side, t, s);
          // Subtle tile flute modulation (板瓦纹) purely in matte charcoal & slate ink.
          const rib = Math.sin(j * 1.45 + side * 0.9);
          const material = rib < -0.35 ? 6 : 2;
          dab(p, n, [side < 2 ? 0 : 1, -0.35, side < 2 ? 1 : 0], material, 0.0024 + 0.00045 * (0.5 + rib * 0.5), 0.82 + 0.12 * (0.5 + rib * 0.5));
          if (i % 3 === 0 && j % 4 === 0) {
            const under = surface(side, t, s, true);
            dab(under, [-n[0], -n[1], -n[2]], [side < 2 ? 1 : 0, 0, side < 2 ? 0 : 1], 6, 0.0028, 0.78);
          }
        }
        const eave: Vec3[] = [];
        for (let i = 0; i <= 18; i++) eave.push(surface(side, 1, -1 + i / 9));
        path(eave, 0.0022, 6, 0.92, [0, 0.55, 0.45], side);
        for (const end of [-1, 1]) {
          const edge: Vec3[] = [];
          for (let i = 0; i <= 12; i++) edge.push(surface(side, i / 12, end));
          path(edge, 0.0017, 6, 0.88, [0, 0.75, end * 0.3], side + end);
        }
      }
      const cap: Vec3[] = [];
      for (let i = 0; i <= 6; i++) cap.push([-0.0018 + 0.0036 * i / 6, base + rise + 0.0005, 0]);
      path(cap, 0.0017, 6, 0.9, [0, 1, 0], base);
    }
    // Matte dark-ink drum & finial, with a quiet warm paper lantern tucked solely beneath the eaves.
    for (const z of [-0.011, 0, 0.011]) {
      stroke([-0.014, 0.08, z], [0.014, 0.08, z], 0.0031, 6, 0.92, [0, 0.3, Math.sign(z) || 1], z + 3);
    }
    stroke([0, 0.109, 0], [0, 0.12, 0], 0.0016, 6, 0.92, [0, 0, 1], 4);
    lamp = [0, 0.044, 0.012];
    stroke([0, 0.061, 0.012], [0, 0.051, 0.012], 0.00085, 6, 0.82, [1, 0, 0], 0.4);
    dab([0, 0.048, 0.012], [0, 1, 0.4], [1, 0, 0], 6, 0.0022, 0.86);
    dab([0, 0.044, 0.012], [0, 0, 1], [0, 1, 0], 4, 0.004, 0.94);
    dab([0, 0.042, 0.012], [0, 0, 1], [0, 1, 0], 4, 0.0034, 0.92);
    dab([0, 0.038, 0.012], [0, -1, 0.4], [1, 0, 0], 6, 0.002, 0.84);
  } else {
    // Rich Song-dynasty dark-ink curved sampan hull with warm sunlit/moonlit gunwale.
    const hull = (t: number, a: number): Vec3 => {
      const x = t * 0.056;
      const width = 0.0145 * Math.sqrt(Math.max(0.003, 1 - t * t));
      return [x, 0.007 + 0.019 * t ** 6 - 0.014 * Math.sin(a), width * Math.cos(a)];
    };
    for (let i = 0; i < 45; i++) for (let j = 0; j <= 18; j++) {
      const t = -0.98 + i * 0.0445, a = j * Math.PI / 18;
      const p = hull(t, a);
      const normal: Vec3 = [0.05 * Math.sign(t), -Math.sin(a), Math.cos(a)];
      const wash = Math.sin(i * 2.31 + j * 1.71);
      dab(p, normal, [1, 0.16 * Math.sign(t), 0.02], wash > 0.25 ? 1 : 6, 0.0029 + 0.0006 * Math.abs(wash), 0.88 + 0.1 * (0.5 + wash * 0.5));
    }
    for (const a of [0.06, Math.PI - 0.06]) {
      const rim: Vec3[] = [];
      for (let i = 0; i <= 32; i++) rim.push(hull(-0.98 + i * 0.06125, a));
      path(rim, 0.0018, 3, 0.84, [0, 0.82, Math.cos(a) * 0.5], a);
    }

    // Lush deep-ink arched bamboo canopy (乌篷) with subtle ribs and moonlit crest.
    const canopy = (x: number, a: number): Vec3 => [x, 0.01 + 0.025 * Math.sin(a), 0.0145 * Math.cos(a)];
    for (let i = 0; i < 32; i++) for (let j = 0; j < 34; j++) {
      const x = -0.029 + i * 0.00145, a = 0.03 + j * 0.093;
      const p = canopy(x, a);
      const wash = Math.sin(i * 1.83 + j * 2.17);
      dab(p, [0, Math.cos(a), Math.sin(a)], [1, 0, 0], wash > 0.72 ? 6 : 2,
        0.003 + 0.00065 * (0.5 + wash * 0.5), 0.9 + 0.08 * (0.5 + wash * 0.5));
    }
    for (const x of [-0.029, -0.019, -0.009, 0.001, 0.011, 0.016]) {
      const rib: Vec3[] = [];
      for (let j = 0; j <= 20; j++) rib.push(canopy(x, 0.04 + (Math.PI - 0.08) * j / 20));
      path(rib, 0.0015, 3, 0.42, [0, 1, 0.2], x * 30);
    }
    // Shadowed inner canopy opening so turning angles never look hollow.
    for (const x of [-0.029, 0.016]) {
      for (let j = 1; j <= 10; j++) {
        const a = j * Math.PI / 11;
        stroke([x, 0.01, 0], canopy(x, a), 0.0024, 6, 0.86, [Math.sign(x), 0, 0], j + x * 10);
      }
    }

    // Calligraphic sculling oar and bow copper lantern.
    stroke([-0.044, 0.012, 0], [-0.078, -0.004, 0.026], 0.00155, 1, 0.92, [0, 0.5, 0.8], 1.2);
    stroke([-0.07, 0, 0.021], [-0.084, -0.009, 0.031], 0.0027, 1, 0.88, [0, 1, 0], 2.7);
    stroke([0.038, 0.012, 0], [0.04, 0.036, 0], 0.00125, 3, 0.88, [1, 0, 0], 3.1);
    stroke([0.04, 0.036, 0], [0.046, 0.036, 0], 0.00115, 3, 0.86, [0, 1, 0], 3.8);
    lamp = [0.046, 0.025, 0];
    stroke([0.046, 0.036, 0], [0.046, 0.031, 0], 0.0008, 3, 0.84, [1, 0, 0], 0.6);
    dab([0.046, 0.025, 0], [0, 0, 1], [0, 1, 0], 4, 0.0038, 0.96);
    dab([0.046, 0.023, 0], [0, 0, 1], [0, 1, 0], 4, 0.0032, 0.92);
  }

  const solidCount = data.length / 12;
  // A single broad lantern dab shades out to a warm Gaussian paper glow.
  dab(lamp, [0, 0, 1], [1, 0, 0], 5, 0.038, 0.9);
  return { data: new Float32Array(data), solidCount, glowCount: data.length / 12 - solidCount };
}

export const SCENERY_VERTEX = COMMON_GLSL + `
layout(location=0) in vec3 position;
layout(location=1) in vec3 normal;
layout(location=2) in vec3 tangent;
layout(location=3) in float material;
layout(location=4) in float radius;
layout(location=5) in float opacity;
uniform vec4 scenery;
out vec3 n,world;
out vec2 stroke;
out float alpha;
flat out float kind;
mat3 rotation(){
  float a=(scenery.z>.5?.24:.43)+yaw*.69,b=.21+pitch*.58;
  float s=sin(a),c=cos(a),t=sin(b),d=cos(b);
  return mat3(c,-s*t,s*d,0.,d,t,-s,-c*t,c*d);
}
void main(){
  kind=material;alpha=opacity;world=position;
  vec3 p=position;
  float boat=step(.5,scenery.z),reflection=scenery.w;
  float bob=boat*.0014*sin(lens.z*.73);
  float rock=boat*.023*sin(lens.z*.58);
  mat3 roll=mat3(cos(rock),sin(rock),0.,-sin(rock),cos(rock),0.,0.,0.,1.);
  float swing=.084*sin(lens.z*.92)*(1.-boat);
  if(kind==4.||kind==5.||kind==7.)p.x+=(.061-p.y)*swing;
  mat3 r=rotation()*roll;
  vec3 q=r*p;
  n=r*normal;
  vec3 d=r*tangent;
  stroke=normalize(vec2(d.x,-d.y)+vec2(.00001,0.));
  if(kind==5.){
    vec3 lantern=boat>.5?vec3(.046,.025,0.):vec3(0.,.044,.012);
    q=r*lantern+vec3(0.,bob,0.);
  }
  q.y+=bob;
  vec2 anchor=scenery.xy+scenicOffset(boat>.5?.955:.29);
  if(reflection>.5){
    q.y=-q.y*(boat>.5?.72:.0)-(boat>.5?.012:0.);
    q.x+=.0024*sin(q.y*490.+lens.z*.7);
  }
  float w=1.-q.z*.94;
  vec2 pixel=(anchor*extent()+scenicOrigin())*w+vec2(q.x,-q.y)*extent().y;
  gl_Position=vec4(pixel/screen.xy*vec2(2.,-2.)+vec2(-w,w),-q.z*5.,w);
  gl_PointSize=clamp(radius*extent().y*2.*lens.y/w,1.,96.);
}`;

export const SCENERY_FRAGMENT = COMMON_GLSL + `
uniform vec4 scenery;
in vec3 n,world;
in vec2 stroke;
in float alpha;
flat in float kind;
out vec4 color;
void main(){
  vec2 p=gl_PointCoord*2.-1.;
  vec2 tangent=normalize(stroke);
  vec2 normal=vec2(-tangent.y,tangent.x);
  vec2 q=vec2(dot(p,tangent),dot(p,normal)*1.24);
  float r2=dot(q,q);
  if(r2>1.18)discard;
  float brush=smoothstep(1.18,.14,r2)*(0.9+0.1*cos(7.*q.x+3.*q.y));
  bool boat=scenery.z>.5;
  vec3 lamp=boat?vec3(.046,.025,0.):vec3(0.,.044,.012);
  float local=exp(-length(world-lamp)*54.);
  vec3 amber=vec3(1.,.64,.24);
  vec3 c;float a;
  if(kind==5.){
    c=amber;
    a=exp(-2.85*r2)*(boat?.36:.26)*(night()?1.:.46)*(1.+uSeason.w*.35);
  }else{
    vec3 N=normalize(n);
    float key=max(0.,dot(N,normalize(vec3(-.48,.8,.6))));
    float fill=max(0.,dot(N,normalize(vec3(.6,.4,-.7))));
    float rim=pow(1.-abs(N.z),2.1);
    float grain=0.92+0.1*sin(world.x*910.+world.y*530.+world.z*370.);
    vec3 deep=night()?mix(base()*.42,vec3(.035,.046,.064),.76):mix(ink()*.34,vec3(.09,.085,.08),.66);
    vec3 wood=mix(deep,night()?vec3(.19,.115,.068):vec3(.24,.15,.09),.52);
    c=wood;
    if(kind==0.)c=mix(deep,ink(),night()?.22:.3);
    if(kind==1.)c=boat?wood:mix(deep,wood,night()?.42:.62);
    if(kind==2.)c=boat?mix(deep,ink(),night()?.18:.26):mix(deep,ink(),night()?.14:.22);
    if(kind==3.)c=mix(gilt(),wood,night()?.24:.38);
    if(kind==4.)c=amber*(.88+.1*sin(lens.z*1.2))+vec3(.14,.14,.08);
    if(kind==6.)c=deep*.78;
    if(kind==7.)c=mix(wood,gilt(),.42);
    if(kind!=4.){
      float underEave=boat?1.:smoothstep(.066,.056,world.y);
      c*=grain*(boat?.56+.46*key+.16*fill:.5+.38*key+.14*fill);
      if(boat){
        c+=mix(ink(),gilt(),.45)*rim*(night()?.22:.08);
      }else{
        // Matte ink roof silhouette: subtle cool moonlight air separation, never a golden glow.
        c+=mix(base(),ink(),.55)*rim*(night()?.1:.03);
      }
      c+=amber*local*underEave*(night()?.32:.12)*(1.+uSeason.w*.4);
      if(kind==2.)c=mix(c,mix(base(),vec3(.82,.86,.9),.48),uSeason.w*smoothstep(.58,.94,N.y)*.55);
    }
    a=alpha*brush;
    if(a<.08)discard;
  }
  if(scenery.w>.5){
    float wave=.55+.45*sin(gl_FragCoord.y*1.28+lens.z*.7);
    a*=kind==5.?.6:kind==4.?.58:.26*wave;
    c=mix(base(),c,.76);
  }
  color=vec4(c,a);
}`;
