// Travel coordinates (q, eta): q increases eastward, eta is height above the
// lower edge of the mist. Only the large forms of the ink wash belong here;
// differentiating the ridged rock texture would shake the brush at every fold.
type Mound = readonly [center: number, radius: number, gain: number];
// Lift and drape are independent: a high wisp must not flatten so much that
// the lower one catches it at the crest. Drape occupies the fraction of aPos.w.
type Stream = readonly [west: number, east: number, lift: number, speed: number, drape: number];
interface MistLayer {
  start: number;
  end: number;
  floor: number;
  relief: Mound[];
  throats: Mound[];
  lee: number[];
  streams: Stream[]; // The first, slower stream is the broad underpainting.
}

export const MIST_LAYERS: MistLayer[] = [
  {
    start: 18, end: 25, floor: 0.406,
    relief: [[0.31, 0.105, -0.118], [0.91, 0.113, -0.109], [0.092, 0.08, 0.047], [0.68, 0.135, 0.046]],
    throats: [[0.258, 0.064, 0.17], [0.842, 0.081, 0.14]], lee: [0.39, 0.97],
    streams: [
      [-0.08, 1.19, 0.053, 0.0071, 0.68],
      [0.035, 0.416, 0.044, 0.0124, 0.93], [0.115, 0.567, 0.079, 0.0178, 0.43],
      [0.241, 0.673, 0.054, 0.0149, 0.81], [0.394, 0.745, 0.067, 0.0116, 0.60],
      [0.606, 1.084, 0.106, 0.0187, 0.635], [0.746, 1.136, 0.032, 0.0136, 0.47],
    ],
  },
  {
    start: 52, end: 59, floor: 0.579,
    relief: [[0.092, 0.111, -0.073], [0.165, 0.058, 0.065], [0.383, 0.084, -0.026],
      [0.55, 0.116, 0.018], [0.81, 0.119, -0.111]],
    throats: [[0.536, 0.103, 0.26], [0.764, 0.059, 0.14]], lee: [0.87],
    streams: [
      [-0.18, 1.15, 0.053, 0.0086, 0.68],
      [-0.103, 0.296, 0.076, 0.0162, 0.46], [0.069, 0.458, 0.038, 0.0241, 0.97],
      [0.128, 0.649, 0.068, 0.0195, 0.58], [0.35, 0.729, 0.046, 0.0161, 0.91],
      [0.565, 0.999, 0.102, 0.0216, 0.66], [0.702, 1.112, 0.031, 0.0177, 0.51],
    ],
  },
  {
    start: 81, end: 82.5, floor: 0.678,
    relief: [[0.08, 0.135, -0.007], [0.895, 0.073, -0.009]], throats: [], lee: [],
    streams: [
      [-0.18, 1.18, 0.053, 0.0032, 0.68],
      [-0.075, 0.421, 0.061, 0.0073, 0.70], [0.298, 0.746, 0.045, 0.0062, 0.92], [0.668, 1.095, 0.083, 0.0087, 0.74],
    ],
  },
];

export function mistHeight(x: number, layer: MistLayer, follow = 1) {
  let relief = 0;
  for (const [center, radius, gain] of layer.relief) relief += gain / (1 + ((x - center) / radius) ** 2);
  return layer.floor + follow * relief;
}

// Stratify along each stream, not across a whole depth slice. An absolute
// sample index keeps the spacing (including at a chunk seam) independent of RAF.
export function mistSample(layer: MistLayer, index: number, count: number, scale: number, u: number, v: number, r: number) {
  const under = Math.round(count * 0.27);
  const veil = index < under;
  const strands = layer.streams.length - 1;
  const id = veil ? 0 : 1 + Math.floor((index - under) * strands / (count - under));
  const first = veil ? 0 : under + Math.ceil((id - 1) * (count - under) / strands);
  const last = under + Math.ceil(id * (count - under) / strands);
  const x = (index - first + 0.5 + 0.22 * (u - 0.5)) / (last - first);
  const cross = u + v + r - 1.5; // bell-shaped, but with bounded tails
  // As the individual Gaussian shrinks, replace its lost transverse variance
  // with a wider distribution of fine hairs, not an increasingly opaque line.
  const spread = Math.sqrt((veil ? 0.032 ** 2 : 0.009 ** 2) + (1 - scale * scale) * (veil ? 0.04 ** 2 : 0.026 ** 2));
  const limit = layer.streams[id][2] * 0.94;
  const y = limit * Math.tanh(cross * spread / limit);
  const tone = Math.exp(-0.95 * cross * cross);
  const shore = layer === MIST_LAYERS[2];
  const tau = (veil ? 0.052 : 0.082) * (0.72 + 0.28 * tone) * (shore ? 0.5 : 1);
  const size = (veil ? 128 : 92) * (0.94 + 0.12 * v) * (shore ? 0.81 : 1);
  return { x, y, angle: id + layer.streams[id][4], tone, tau, size };
}

// Emit the same smooth profiles and stream table as shader constants. No
// texture, extra vertex attribute, or per-frame CPU particle integration.
const streams = MIST_LAYERS.flatMap(layer => layer.streams);
const layersGLSL = MIST_LAYERS.map((layer, index) => {
  const twist = layer.lee.map(x => `uv=leeTurn(uv,${x});`).join("\n    ");
  const channel = layer.throats.map(m => `+throat(uv.x,${m.join(",")})`).join("");
  const relief = layer.relief.map(([x, w, a]) => `(${a})*hill(x,${x},${w})`).join("+");
  return `if(layer==${index}){
    ${twist}
    vec2 flow=vec2(uv.x,1.)${channel};
    float x=flow.x;
    float h=${layer.floor}+follow*(${relief});
    return vec2(x,h-uv.y/flow.y);
  }`;
}).join("\n  ");

export const MIST_GLSL = `
uniform float mistTime;
const vec4 streams[${streams.length}]=vec4[${streams.length}](
  ${streams.map(path => `vec4(${path.slice(0, 4).join(",")})`).join(",\n  ")});
float hill(float x,float center,float radius){
  float d=(x-center)/radius;
  return 1./(1.+d*d);
}
// X(q)=q+sum(gain*(q-center)*hill). Return displacement and its
// derivative together: d=1/X' narrows the channel exactly as X' speeds up.
vec2 throat(float q,float center,float radius,float gain){
  float m=hill(q,center,radius);
  return gain*m*vec2(q-center,2.*m-1.);
}
// A compact, area-preserving twist in stream coordinates. Its whole support
// lies above eta=0; both the turn and its first two derivatives die at the rim.
vec2 leeTurn(vec2 uv,float center){
  vec2 radii=vec2(.074,.049),pivot=vec2(center,.057);
  vec2 v=(uv-pivot)/radii;
  float w=max(0.,1.-dot(v,v));
  float turn=w*w*w*(.47+.21*sin(mistTime*.32+center*31.));
  float c=cos(turn),s=sin(turn);
  return pivot+radii*mat2(c,s,-s,c)*v;
}
// Stream function in downward-positive y: psi=-U*(h(x)-y)/d(x).
// Evaluate its inverse map here, before projection, also for the tangent dab.
vec2 mistPoint(int layer,vec2 uv,float phase,float follow){
  float wave=.011*sin(27.*uv.x+phase)+.005*sin(49.*uv.x+1.61*phase);
  // Share the broad updraft across the east face, retaining a little shear.
  // Independent full-amplitude waves would periodically merge at the saddle.
  float east=.008*sin(24.*uv.x-(layer==2?.14:.29)*mistTime+float(layer));
  wave=mix(wave,.32*wave+east,smoothstep(.6,.75,uv.x));
  float lift=.011*uSeason.y-.01*uSeason.w;
  if(layer==1)lift+=(.016+.018*uSeason.y)*hill(uv.x,.238,.061);
  uv.y+=smoothstep(0.,.057,uv.y)*(wave+lift);
  if(layer==2)uv.y*=.216;
  ${layersGLSL}
  return uv;
}
void flowMist(inout vec2 p,float depth,float code,float tone,vec3 wash,inout float alpha,inout float size,
              out vec3 brush,out vec3 color){
  int layer=depth<${MIST_LAYERS[0].end / 100}?0:depth<${MIST_LAYERS[1].end / 100}?1:2;
  int id=int(code);
  bool veil=id==0;
  int index=id+(layer==0?0:layer==1?${MIST_LAYERS[0].streams.length}:${streams.length - MIST_LAYERS[2].streams.length});
  vec4 path=streams[index];
  float seed=float(index)*2.39996;
  float travel=mistTime*path.w;
  float s=fract(p.x+travel/(path.y-path.x));
  float q=mix(path.x,path.y,s);
  // A material coordinate, not a screen-space pulse. The second harmonic
  // rounds the head and lengthens the tail as the packet crosses the throat.
  float cloth=q-travel;
  float head=32.*cloth+seed+.72*sin(13.*cloth-.57*seed);
  float packet=.64*(sin(head)-.23*sin(2.*head))+.31*sin(67.*cloth+1.7*seed);
  float width=1.+.19*packet+.13*uSeason.y-.12*uSeason.z;
  float phase=seed-14.*travel;
  float follow=fract(code);
  vec2 uv=vec2(q,path.z+p.y);
  p=mistPoint(layer,uv,phase,follow);
  // Don't wrap the forward sample at the invisible downstream end.
  vec2 tangent=normalize((mistPoint(layer,uv+vec2(.00055,0.),phase,follow)-p)*extent());
  float fine=1.+.10*(1.-min(1.,dots.x));
  float aspect=veil?1.65:clamp(3.04*fine/width,2.5,3.8);
  brush=vec3(tangent,aspect);
  if(!veil)size*=sqrt(fine);
  float life=smoothstep(0.,.22,s)*(1.-smoothstep(.72,1.,s));
  float fiber=valueNoise(vec2(84.*cloth,seed+57.*uv.y+.24*sin(phase)));
  float silk=.86+(veil?.26:.56)*packet+.32*(fiber-.5)+.045*sin(seed+travel*16.);
  float source=layer==1?hill(p.x,.193,.068)*smoothstep(.43,.535,p.y):0.;
  float clearPeak=layer==0?smoothstep(.19,.232,p.y):smoothstep(.30,.38,p.y);
  float density=dot(uSeason,vec4(1.14,1.04,.74,.94))*(1.+source*(.23+.58*uSeason.y));
  alpha=1.-pow(1.-alpha,life*clearPeak*silk*density*(night()?.79:.86));
  vec3 hue=seasonal(vec3(.76,.93,.88),vec3(.78,.91,.97),vec3(.99,.91,.79),vec3(.81,.87,.96));
  // Borrow the book's pigment on custom papers; don't put cyan on e-ink.
  vec3 dye=mix(ink(),gilt(),.72*dots.w);
  dye=mix(dye,wash,.16*(1.-uGilt.w));
  hue=mix(hue,mix(dye,vec3(1.),.28),max(dots.w,uGilt.w));
  color=night()?mix(base(),hue,.38+.16*tone+.07*fiber)
               :mix(mix(base(),hue,.09),vec3(1.),.23+.19*tone);
}`;
