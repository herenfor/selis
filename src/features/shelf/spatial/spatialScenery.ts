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
    const steps = Math.max(2, Math.ceil(length / Math.max(width * 0.56, 0.00052)));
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
    // Broad, low-slung Song/Yuan single-eave Xieshan cliff pavilion (单檐宽脊歇山扁亭):
    // wide sweeping eaves, airy three-bay colonnade, grounded stone terrace, matte heavy-ink tiles.
    for (let layer = 0; layer < 2; layer++) {
      const y = layer * 0.0038;
      const width = 0.096 - layer * 0.011, depth = 0.056 - layer * 0.007;
      boxEdge(0, 0, width, depth, y, 0.0021, layer === 0 ? 6 : 0, 0.78);
      for (let row = -2; row <= 2; row++) {
        const z = row * depth * 0.2;
        stroke([-width * 0.45, y + 0.0005, z], [width * 0.45, y + 0.0005, z], 0.0021, layer === 0 ? 6 : 0, 0.62, [0, 1, 0], layer + row);
      }
    }

    // Airy three-bay timber colonnade & low railing (矮疏淡墨柱廊、明间留白).
    for (const x of [-0.036, -0.015, 0.015, 0.036]) for (const z of [-0.019, 0.019]) {
      const outer = Math.abs(x) > 0.025;
      const normal: Vec3 = [outer ? Math.sign(x) * 0.7 : 0, 0.12, Math.sign(z)];
      stroke([x, 0.006, z], [x, 0.044, z], outer ? 0.00185 : 0.00155, 1, outer ? 0.86 : 0.78, normal, x * 10 + z);
      dab([x, 0.041, z], normal, [1, 0, 0], 1, 0.0024, 0.8);
    }
    for (const z of [-0.02, 0.02]) {
      // Main horizontal architrave beam (额枋) and subtle bracket shadows beneath eaves.
      stroke([-0.041, 0.0415, z], [0.041, 0.0415, z], 0.0019, 1, 0.84, [0, 0, Math.sign(z)], z);
      // Low side balustrades on the outer bays, keeping the central viewing bay wide open.
      for (const [a, b] of [[-0.036, -0.015], [0.015, 0.036]] as const) {
        stroke([a, 0.0175, z], [b, 0.0175, z], 0.00125, 1, 0.72, [0, 0, Math.sign(z)], a + z);
        for (const t of [0.28, 0.5, 0.72]) {
          const rx = a + (b - a) * t;
          stroke([rx, 0.007, z], [rx, 0.0175, z], 0.00095, 6, 0.62, [0, 0, Math.sign(z)], rx);
        }
      }
    }
    for (const x of [-0.037, 0.037]) {
      stroke([x, 0.0415, -0.021], [x, 0.0415, 0.021], 0.00175, 1, 0.8, [Math.sign(x), 0, 0], x);
      stroke([x, 0.0175, -0.019], [x, 0.0175, 0.019], 0.0012, 1, 0.7, [Math.sign(x), 0, 0], x + 1);
    }

    // Single sweeping Xieshan hip-and-gable roof in classical Song/Yuan matte heavy ink (重墨青瓦，绝不发光).
    const base = 0.0425, rise = 0.0285, ridgeHalf = 0.026, eaveW = 0.058, eaveD = 0.034;
    const roofY = (t: number, flare: number, underside = false) =>
      base + rise * (1 - t) ** 1.55 + 0.0072 * t ** 5.2 * (0.14 + 0.86 * flare * flare) - (underside ? 0.0023 : 0);
    const frontBack = (side: number, t: number, u: number, underside = false): Vec3 => {
      const halfX = ridgeHalf + (eaveW - ridgeHalf) * t ** 0.86;
      const sag = -0.0011 * (1 - t) * (1 - u * u);
      return [u * halfX, roofY(t, Math.abs(u), underside) + sag, side * eaveD * t];
    };
    const gableSide = (side: number, t: number, v: number, underside = false): Vec3 => {
      const x = side * (ridgeHalf + (eaveW - ridgeHalf) * t ** 0.86);
      const z = v * eaveD * t;
      return [x, roofY(t, Math.abs(v), underside), z];
    };
    const patchNormal = (fn: (t: number, s: number) => Vec3, t: number, s: number): Vec3 => {
      const p = fn(t, s);
      const dt = subtract(fn(Math.min(0.999, t + 0.001), s), p);
      const ds = subtract(fn(t, Math.min(0.999, s + 0.001)), p);
      let n = unit(cross(dt, ds));
      if (n[1] < 0) n = [-n[0], -n[1], -n[2]];
      return n;
    };

    for (const side of [-1, 1] as const) {
      const fn = (t: number, u: number) => frontBack(side, t, u);
      for (let i = 0; i < 20; i++) for (let j = 0; j < 38; j++) {
        const t = 0.03 + i * 0.049, u = -0.98 + j * (1.96 / 37);
        const p = fn(t, u);
        const n = patchNormal(fn, t, u);
        const rib = Math.sin(j * 1.38 + side * 0.7);
        const material = rib < -0.35 ? 6 : 2;
        dab(p, n, [0, -0.3, side], material, 0.0023 + 0.00045 * (0.5 + rib * 0.5), 0.83 + 0.11 * (0.5 + rib * 0.5));
        if (i % 3 === 0 && j % 4 === 0) {
          const under = frontBack(side, t, u, true);
          dab(under, [-n[0], -n[1], -n[2]], [1, 0, 0], 6, 0.0028, 0.78);
        }
      }
      const eave: Vec3[] = [];
      for (let i = 0; i <= 24; i++) eave.push(frontBack(side, 1, -1 + i / 12));
      path(eave, 0.0021, 6, 0.92, [0, 0.52, side * 0.45], side + 2);

      // Left & right hip slopes (翼坡) and recessed dark-ink gable shadow (山花).
      const sideFn = (t: number, v: number) => gableSide(side, t, v);
      for (let i = 0; i < 16; i++) for (let j = 0; j < 20; j++) {
        const t = 0.05 + i * 0.06, v = -0.96 + j * (1.92 / 19);
        const p = sideFn(t, v);
        const n = patchNormal(sideFn, t, v);
        const gable = t < 0.36;
        const rib = Math.sin(j * 1.4 + side);
        dab(p, n, [side, -0.32, 0], gable || rib < -0.3 ? 6 : 2, 0.0022, gable ? 0.88 : 0.84);
      }
      const sideEave: Vec3[] = [];
      for (let i = 0; i <= 14; i++) sideEave.push(gableSide(side, 1, -1 + i / 7));
      path(sideEave, 0.002, 6, 0.9, [side * 0.45, 0.52, 0], side + 5);
      for (const end of [-1, 1] as const) {
        const hipRidge: Vec3[] = [];
        for (let i = 0; i <= 14; i++) hipRidge.push(gableSide(side, i / 14, end));
        path(hipRidge, 0.00175, 6, 0.9, [side * 0.3, 0.75, end * 0.3], side * 3 + end);
      }
    }

    // Horizontal main ridge (正脊) with subtle upturned matte-ink chiwen finials (素墨吻脊).
    const mainRidge: Vec3[] = [];
    for (let i = 0; i <= 20; i++) {
      const u = -1 + i / 10;
      const tip = Math.abs(u) > 0.85 ? 0.0026 * ((Math.abs(u) - 0.85) / 0.15) ** 2 : 0;
      mainRidge.push([u * ridgeHalf, base + rise - 0.0011 * (1 - u * u) + tip, 0]);
    }
    path(mainRidge, 0.002, 6, 0.94, [0, 1, 0], 7);
    for (const s of [-1, 1] as const) {
      stroke([s * ridgeHalf, base + rise + 0.001, 0], [s * (ridgeHalf + 0.0022), base + rise + 0.0052, 0], 0.0015, 6, 0.92, [0, 0.5, 1], s);
    }

    // Quiet warm paper lantern tucked solely beneath the central architrave.
    lamp = [0, 0.031, 0.01];
    stroke([0, 0.0415, 0.01], [0, 0.0355, 0.01], 0.0008, 6, 0.82, [1, 0, 0], 0.4);
    dab([0, 0.0338, 0.01], [0, 1, 0.4], [1, 0, 0], 6, 0.0019, 0.86);
    dab([0, 0.031, 0.01], [0, 0, 1], [0, 1, 0], 4, 0.0036, 0.94);
    dab([0, 0.0295, 0.01], [0, 0, 1], [0, 1, 0], 4, 0.003, 0.92);
    dab([0, 0.0268, 0.01], [0, -1, 0.4], [1, 0, 0], 6, 0.0018, 0.84);
  } else {
    // Rich Song-dynasty dark-ink curved sampan hull with smooth overlapping wash and snow-catching gunwales.
    const hull = (t: number, a: number): Vec3 => {
      const x = t * 0.056;
      const width = 0.0145 * Math.sqrt(Math.max(0.003, 1 - t * t));
      return [x, 0.007 + 0.019 * t ** 6 - 0.014 * Math.sin(a), width * Math.cos(a)];
    };
    for (let i = 0; i < 48; i++) for (let j = 0; j <= 18; j++) {
      const jt = 0.014 * Math.sin(i * 12.989 + j * 78.233);
      const ja = 0.045 * Math.cos(i * 39.346 + j * 11.135);
      const t = Math.max(-0.985, Math.min(0.985, -0.98 + i * (1.96 / 47) + jt));
      const a = Math.max(0.02, Math.min(Math.PI - 0.02, j * Math.PI / 18 + ja));
      const p = hull(t, a);
      const rimBias = Math.max(0, 1 - Math.sin(a) * 1.4);
      const normal: Vec3 = [0.08 * Math.sign(t), -Math.sin(a) + 0.55 * rimBias, Math.cos(a)];
      const wash = Math.sin(i * 2.31 + j * 1.71);
      dab(p, normal, [1, 0.16 * Math.sign(t), 0.02], wash > 0.25 ? 1 : 6, 0.003 + 0.0005 * Math.abs(wash), 0.9 + 0.08 * (0.5 + wash * 0.5));
    }
    for (const a of [0.06, Math.PI - 0.06]) {
      const rim: Vec3[] = [];
      for (let i = 0; i <= 36; i++) {
        const pt = hull(-0.98 + i * (1.96 / 36), a);
        rim.push([pt[0], pt[1] + 0.0014, pt[2]]);
      }
      path(rim, 0.00225, 3, 0.9, [0, 0.88, Math.cos(a) * 0.38], a);
    }

    // Lush deep-ink arched bamboo canopy (乌篷) with true outward upward normals so winter snow crowns the roof cleanly.
    const canopy = (x: number, a: number): Vec3 => [x, 0.01 + 0.025 * Math.sin(a), 0.0145 * Math.cos(a)];
    for (let i = 0; i < 36; i++) for (let j = 0; j < 34; j++) {
      const jx = 0.00055 * Math.sin(i * 19.7 + j * 31.3);
      const ja = 0.036 * Math.cos(i * 27.1 + j * 13.7);
      const x = -0.029 + i * (0.045 / 35) + jx;
      const a = Math.max(0.03, Math.min(Math.PI - 0.03, 0.03 + j * ((Math.PI - 0.06) / 33) + ja));
      const p = canopy(x, a);
      const wash = Math.sin(i * 1.83 + j * 2.17);
      // True outward normal of (x, 0.01 + 0.025*sin(a), 0.0145*cos(a)): +Y at crest (a=pi/2), +-Z on sides.
      dab(p, [0, 0.58 * Math.sin(a), Math.cos(a)], [1, 0, 0], 2,
        0.0031 + 0.00055 * (0.5 + wash * 0.5), 0.9 + 0.08 * (0.5 + wash * 0.5));
    }
    for (const x of [-0.029, -0.019, -0.009, 0.001, 0.011, 0.016]) {
      const rib: Vec3[] = [];
      for (let j = 0; j <= 24; j++) rib.push(canopy(x, 0.04 + (Math.PI - 0.08) * j / 24));
      path(rib, 0.00155, 3, 0.44, [0, 0.92, 0.25], x * 30);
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
// Far-field damped parallax: distant pavilion and river skiff breathe subtly
// with the painted landscape instead of spinning 1:1 with the foreground shelf.
mat3 rotation(){
  bool boat=scenery.z>.5;
  float a=(boat?.15:.16)+(boat?.11:.07)*tanh(yaw*.8);
  float b=(boat?.15:.12)+(boat?.07:.05)*tanh(pitch*.8);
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
  if(kind==4.||kind==5.||kind==7.)p.x+=(.0415-p.y)*swing;
  mat3 r=rotation()*roll;
  vec3 q=r*p;
  n=r*normal;
  vec3 d=r*tangent;
  stroke=normalize(vec2(d.x,-d.y)+vec2(.00001,0.));
  if(kind==5.){
    vec3 lantern=boat>.5?vec3(.046,.025,0.):vec3(0.,.031,.01);
    q=r*lantern+vec3(0.,bob,0.);
  }
  q.y+=bob;
  vec2 anchor=scenery.xy+scenicOffset(boat>.5?.955:.29);
  if(reflection>.5){
    q.y=-q.y*(boat>.5?.72:.0)-(boat>.5?.012:0.);
    q.x+=.0024*sin(q.y*490.+lens.z*.7);
  }
  float w=1.-q.z*.62;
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
  vec3 lamp=boat?vec3(.046,.025,0.):vec3(0.,.031,.01);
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
      float underEave=boat?1.:smoothstep(.0455,.0375,world.y);
      c*=grain*(boat?.56+.46*key+.16*fill:.5+.38*key+.14*fill);
      if(boat){
        c+=mix(ink(),gilt(),.45)*rim*(night()?.22:.08);
      }else{
        // Matte ink roof silhouette: subtle cool moonlight air separation, never a golden glow.
        c+=mix(base(),ink(),.55)*rim*(night()?.1:.03);
      }
      c+=amber*local*underEave*(night()?.32:.12)*(1.+uSeason.w*.4);
      // Generous Song-painting winter snow blankets on upward-facing pavilion roofs/eaves/terrace & boat canopy/gunwales.
      if(uSeason.w>.001){
        vec3 snowCol=night()?mix(vec3(.78,.85,.93),vec3(.92,.96,1.),.45+.55*key)
                            :mix(vec3(.88,.91,.95),vec3(.985,.992,1.),.4+.6*key);
        float drift=.88+.12*sin(world.x*220.+world.z*190.);
        float snowMask=0.;
        if(boat){
          if(kind==2.)snowMask=smoothstep(.08,.62,N.y)*.95;
          else if(kind==3.)snowMask=smoothstep(.2,.72,N.y)*(world.y>.016?.88:.82);
          else if(kind==1.||kind==6.)snowMask=smoothstep(.42,.85,N.y)*smoothstep(.008,.022,world.y)*.65;
        }else{
          if(kind==2.)snowMask=smoothstep(.22,.74,N.y)*.88;
          else if(kind==6. && world.y>.041)snowMask=smoothstep(.28,.78,N.y)*.76;
          else if(kind==0.)snowMask=smoothstep(.55,.92,N.y)*.74;
        }
        c=mix(c,snowCol,clamp(uSeason.w*snowMask*drift,0.,.93));
      }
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
