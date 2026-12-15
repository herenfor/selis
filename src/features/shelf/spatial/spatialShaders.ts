import { ARC_ANGLE, ARC_RADIUS, ROW_STEP, WIN_ROWS, WIN_SLOTS, pad2 } from "./spatialTypes";
import { PERSP_K } from "./spatialProjection";

export const COMMON_GLSL = `#version 300 es
precision highp float;
uniform vec4 screen, lens, scene;
uniform vec4 mood, dots, uSeason;
uniform vec4 uBase, uInk, uGilt, uPaper, sky;
uniform vec3 bounds;
uniform float panorama;
#define gray (scene.x>.5)
#define modern scene.y
#define yaw scene.z
#define pitch scene.w
bool night(){return uBase.w>.5;}
bool warm(){return uInk.w>.5;}
vec3 base(){return uBase.rgb;}
vec3 gilt(){return uGilt.rgb;}
vec3 ink(){return uInk.rgb;}
vec3 jade(){return gray?vec3(.47,.73,.68):night()?vec3(.28,.68,.59):warm()?vec3(.23,.42,.32):vec3(.12,.42,.39);}
vec3 ochre(){return night()?vec3(.84,.48,.37):warm()?vec3(.71,.32,.18):vec3(.79,.41,.32);}
vec3 tint(vec3 c,vec3 strength){
  vec3 m=mood.xyz*strength*uPaper.w;
  if(dots.w>.5)return c+.16*((ink()-c)*(m.x+m.z)+(gilt()-c)*m.y);
  vec3 violet=night()?vec3(.63,.54,.78):vec3(.44,.36,.56);
  return c+(jade()-c)*m.x+(ochre()-c)*m.y+(violet-c)*m.z;
}
vec2 extent(){float h=max(1.,screen.y-sky.y);return vec2(max(screen.x,h*1.28),max(h,screen.x/2.25));}
vec2 scenicOrigin(){vec2 e=extent();float h=max(1.,screen.y-sky.y);return vec2(-(e.x-screen.x)*sky.w,sky.y-(e.y-h)*.48);}
vec2 scenicOffset(float depth){
  return vec2(yaw*(.012+.046*depth),pitch*(.014+.064*depth)-lens.w/(16.+lens.w)*(.025+.075*depth));
}
vec3 seasonal(vec3 spring,vec3 summer,vec3 autumn,vec3 winter){
  return spring*uSeason.x+summer*uSeason.y+autumn*uSeason.z+winter*uSeason.w;
}
vec3 mineral(){
  return night()?seasonal(vec3(.41,.72,.58),vec3(.19,.65,.63),vec3(.86,.55,.32),vec3(.64,.7,.78))
                :seasonal(vec3(.19,.48,.36),vec3(.04,.34,.36),vec3(.55,.28,.15),vec3(.27,.34,.43));
}
// Leave a quiet margin for the shelf title.
float skyDetail(float x){return .1+.9*smoothstep(96.,208.,x*screen.x);}
float grain(vec2 p){return fract(52.982*fract(dot(p,vec2(.06711,.00584))))-.5;}
float hash21(vec2 p){return fract(sin(dot(p,vec2(127.1,311.7)))*43758.5453);}
float valueNoise(vec2 p){
  vec2 i=floor(p),f=fract(p);f=f*f*(3.-2.*f);
  return mix(mix(hash21(i),hash21(i+vec2(1.,0.)),f.x),mix(hash21(i+vec2(0.,1.)),hash21(i+1.),f.x),f.y);
}
float band(float x,float a,float b){return smoothstep(a-.018,a+.018,x)*(1.-smoothstep(b-.018,b+.018,x));}
float fade(float y){return smoothstep(-22.,6.,min(y-bounds.x,bounds.y-y));}
float rowFade(float y){return 1.-smoothstep(1.5,1.86,abs(y)*bounds.z/${ROW_STEP});}
float lightField(vec2 p){
  if(night()){
    float d=(p.x-.37-.17*p.y)/(.14+.36*p.y);
    return exp(-d*d*1.45)*(.52+.48*smoothstep(.0,.66,p.y));
  }
  float x=p.x+.61*p.y*screen.y/screen.x;
  return .75*band(x,.24,.32)+band(x,.365,.53)+.6*band(x,.68,.745)+band(x,.79,.97)+.62*band(x,1.015,1.06);
}`;

export const SKY_VERTEX = `#version 300 es
out vec2 uv;
void main(){uv=vec2(gl_VertexID<<1 & 2,gl_VertexID & 2);gl_Position=vec4(uv*2.-1.,1.,1.);}`;

export const SKY_FRAGMENT = COMMON_GLSL + `
in vec2 uv;
out vec4 color;
const float templeX=.085,paperTop=.026;
vec2 parallax(float layer){
  float scroll=lens.w/(16.+lens.w);
  return vec2(yaw*(.018+.014*layer),-scroll*(.034+.022*layer));
}
float stroke(float d){return 1.-smoothstep(-.55,.55,d);}
float pavilion(vec2 p){
  p.x=abs(p.x);
  if(p.x>17.||abs(p.y)>26.)return 0.;
  float roof=-22.+1.26*p.x-.052*p.x*p.x;
  float eaves=max(max(roof-p.y,p.y+11.+.015*p.x*p.x),p.x-15.);
  float finial=max(p.x-.65,abs(p.y+22.)-3.);
  float posts=max(min(abs(p.x-8.),abs(p.x-4.))-.72,abs(p.y+6.)-6.);
  float plinth=max(p.x-12.,abs(p.y+.5)-1.1);
  return stroke(min(min(eaves,finial),min(posts,plinth)));
}
float geese(vec2 p){
  float flight=fract(.42+lens.z*.015);
  p-=vec2(flight*1.24-.12,-.025*sin(flight*6.283));
  p*=extent()/clamp(extent().x/1000.,.54,1.);
  if(abs(p.x)>48.||abs(p.y)>16.)return 0.;
  float flock=0.;
  for(int i=0;i<3;i++){
    float j=float(i)-1.;
    vec2 q=p-vec2(j*18.,abs(j)*7.-6.);
    float wing=abs(q.x)*(.14+.022*abs(j));
    float d=abs(q.y+wing*(5.-3.4*wing)+q.x*.09)-.62;
    flock=max(flock,stroke(max(d,wing*6.-6.)));
  }
  return flock;
}
float triangle(float x){return abs(fract(x+.5)-.5);}
vec3 paper(vec2 p,vec3 c){
  for(int i=0;i<3;i++){
    float layer=float(i);
    vec2 q=p-parallax(layer);
    float a=(q.x-templeX)*(3.5+layer)+layer*.34;
    float y=q.y-paperTop-layer*.228;
    float h=y-.30*triangle(a)-.096*triangle(2.37*a)-.078*triangle(.72*a);
    float fold=fract(a+.5-.56*y)-.5;
    float shade=.5+.32*step(0.,fold)+.18*step(.28,abs(fold)+y);
    float edge=smoothstep(-.002,.002,h)*(1.-smoothstep(0.,.34,h));
    c=mix(c,mix(tint(ink(),vec3(.18,.11,.16)),mineral(),.52),edge*shade*(.14+.045*layer));
    c+=(.026+.052*uSeason.w)*edge*(1.-smoothstep(0.,.009,h));
    float valley=h-.14+.03*sin(8.*q.x-lens.z*.08+layer);
    float fog=exp(-105.*valley*valley)*smoothstep(.05,.45,triangle(a));
    c=mix(c,mix(base(),vec3(.84,.91,.94),.26),fog*(.15+.16*uSeason.x+.11*uSeason.w));
  }
  return c;
}
vec3 atmosphere(vec2 p,vec2 q){
  float horizon=1.-smoothstep(0.,.76,abs(p.y-.56));
  float veil=sin(12.*p.x-37.*p.y-lens.z*.16)+sin(23.*p.y+5.*p.x-lens.z*.09);
  float lake=smoothstep(.62,.74,q.y);
  vec3 c=mix(base(),ink(),.042+.09*horizon+.071*lake+.009*veil);
  c=tint(c,vec3(.061+.086*horizon,.055+.12*horizon,.09+.082*horizon));
  if(lake>0.){
    float silk=sin(304.*q.y+3.*sin(16.*p.x-lens.z*.33)+veil);
    c+=lake*.014*silk*(.65+.35*veil);
  }
  vec2 v=(p*screen.xy-sky.xy)/sky.z;
  float r=length(v);
  c=mix(c,gilt(),(.16+.08*mood.y)*exp(-.48*r)+.04*exp(-abs(v.y-2.)*.27));
  float ring=1.-smoothstep(.22,1.22,abs(r-1.)*sky.z);
  float disc=1.-smoothstep(.94,1.,r);
  if(night()){
    disc*=mix(smoothstep(.93,1.,length(v-vec2(.28,-.12))),1.,uSeason.z);
    vec2 cell=p*screen.xy/83.;
    float seed=grain(floor(cell));
    float star=length(fract(cell)-vec2(.25+seed,.5+grain(floor(cell).yx)*.8));
    c=mix(c,gilt(),.45*skyDetail(p.x)*step(.21,seed)*(1.-smoothstep(.002,.015,star))*(1.-smoothstep(0.,.18,q.y)));
  }else disc*=.22+.21*uSeason.z;
  vec3 moon=mix(gilt(),vec3(.92,.94,1.),.72*uSeason.w+.32*uSeason.z);
  return mix(c,moon,max(ring,disc)*(night()?.94:.74));
}
void main(){
  vec2 p=vec2(uv.x,1.-uv.y);
  vec2 q=(p*screen.xy-scenicOrigin())/extent();
  vec3 c=base();
  vec3 lightTint=seasonal(vec3(.43,.74,.58),vec3(.55,.78,.87),vec3(.95,.55,.23),vec3(.78,.86,1.));
  if(modern<.5){
    c=paper(q,tint(c,vec3(.028,.034,.04)));
    float light=lightField(p)*(.92+.13*mood.w+.18*mood.y+.09*mood.z);
    if(night()){
      vec3 lamp=gray?vec3(.128,.104,.091):vec3(.164,.122,.075);
      c+=vec3(.035)+lamp*light+.044*exp(-5.*distance(p,vec2(.53,.7)));
    }else{
      c-=vec3(.035,.044,.059)*(.22+p.y);
      c+=light*(warm()?vec3(.103,.078,.031):vec3(.088,.075,.047));
    }
    float slant=1.-smoothstep(.0,.65,abs(p.x-.74*p.y-.18));
    c+=.063*(lightTint-.57)*(.48+light+slant*uSeason.z);
    c+=grain(gl_FragCoord.xy)*.023;
    vec2 far=q-parallax(0.);
    float unit=clamp(extent().x/1040.,.7,1.16);
    float temple=pavilion((far-vec2(templeX,paperTop))*extent()/unit);
    c=mix(c,night()?gilt():ink(),max(.62*temple,.49*geese(far)));
  }else{
    c=atmosphere(p,q)+.08*(lightTint-.56);
    c=mix(c,vec3(dot(c,vec3(.26,.6,.14)))*vec3(.95,.99,1.04),.58*uSeason.w);
  }
  // Start the wash on the user's exact paper color beneath the navigation rail.
  if(uGilt.w>.5)c=mix(base(),c,smoothstep(-75.,0.,p.y*screen.y-sky.y+sky.z));
  color=vec4(c,1.);
}`;

const TRANSFORM_GLSL = COMMON_GLSL + `
uniform highp sampler2D poses;
uniform mat3 view;
struct Book{vec3 center;mat3 axes;float progress;float lift;float span;float swing;};
Book book(int id){
  vec4 p=texelFetch(poses,ivec2(id,0),0),x=texelFetch(poses,ivec2(id,1),0);
  vec4 y=texelFetch(poses,ivec2(id,2),0),z=texelFetch(poses,ivec2(id,3),0);
  return Book(p.xyz,mat3(x.xyz,y.xyz,z.xyz),p.w,x.w,y.w,z.w);
}
vec3 fan(Book b,vec3 local,float f){
  float side=f<b.progress?1.:-1.;
  float spread=smoothstep(0.,.07,abs(f-b.progress));
  float angle=b.lift*side*(.048*spread+.032*abs(f-b.progress));
  angle+=modern*max(0.,b.axes[0].z)*(.5-f)*.118;
  angle*=1.-panorama;
  vec3 reach=b.axes[0]*(local.x+.5);
  return b.center+b.axes*local+reach*(cos(angle)-1.)+vec3(-reach.z,0.,reach.x)*sin(angle);
}
float project(vec3 p){
  vec3 q=view*p;
  float w=1.-${PERSP_K}*q.z;
  vec2 clip=(screen.zw*2./screen.xy-1.)*w+q.xy*lens.x*2./screen.xy;
  gl_Position=vec4(clip,-q.z*.041,w);
  return lens.x/w;
}`;

export const SOLID_VERTEX = TRANSFORM_GLSL + `
layout(location=0) in vec3 position;
layout(location=1) in vec3 normal;
layout(location=2) in vec2 uv;
layout(location=3) in float material;
uniform vec4 shelves[${WIN_ROWS}],details[${WIN_SLOTS}];
out vec3 n;
out vec2 tex;
flat out float kind,layer,opacity;
void main(){
  int id=gl_InstanceID;
  kind=material;layer=float(id);tex=uv;n=normal;
  vec3 p=position;
  if(kind>=10. && kind<=16.){
    vec4 s=shelves[id];
    opacity=rowFade(s.y);
    p.x=sign(p.x)*(s.x-abs(p.x)+1.);
    p.y+=s.y;p.z+=s.z;
    if(kind==16.)tex=(vec2(mod(s.w,10.),floor(s.w/10.))+tex)*.1;
  }else{
    Book b=book(id);vec4 detail=details[id];
    bool skip=b.axes[1].y==0.||(kind==4. && detail.y<=0.)
      ||(kind>=20. && kind<=22. && kind-19.>detail.z);
    if(skip){gl_Position=vec4(2.,2.,2.,1.);return;}
    vec4 shelf=shelves[int(detail.x)];
    opacity=rowFade(shelf.y);
    if(kind==17.){
      p=b.center+b.axes*p+vec3(.048,.009,0.);
      p.z=min(p.z,shelf.z+1.09);
    }else if(kind==4.){
      float t=uv.y,drop=max(0.,t-.25)/.75;
      p=b.center+b.axes*vec3(.22,-.5,mix(-.22,-.78,b.progress));
      p.x+=position.x+drop*.25*sin(b.swing);
      p.z=mix(p.z,shelf.z+1.135,min(1.,t*4.));
      p.y+=.017-drop*(.18-position.y);
    }else{
      vec3 X=normalize(b.axes[0]),Y=normalize(b.axes[1]),Z=normalize(b.axes[2]);
      n=mat3(X,Y,Z)*normal;
      if(kind==1. || kind==18.)p.x=-.5+(p.x+.5)*length(b.axes[2])/length(b.axes[0]);
      if(kind==18.)kind=3.;
      p=fan(b,p,kind>=20.?-p.z:(p.z>-.5?0.:1.));
    }
  }
  if(opacity==0.)gl_Position=vec4(2.,2.,2.,1.);
  else project(p);
}`;

export const SOLID_FRAGMENT = COMMON_GLSL + `
uniform highp sampler2D art,decals;
in vec2 tex;
in vec3 n;
flat in float kind,layer,opacity;
out vec4 color;
void main(){
  vec2 v=gl_FragCoord.xy/lens.y/screen.xy;
  float light=lightField(vec2(v.x,1.-v.y));
  float noise=grain(gl_FragCoord.xy);
  float a=1.;vec3 c;
  if(kind==17. || kind==15.){
    vec2 contact=max(abs(tex)-vec2(.48,.39),0.);
    a=kind==17.?.54*exp(-dot(tex,tex*vec2(2.8,3.6)))+.34*exp(-dot(contact,contact)*64.):.47*pow(1.-tex.y,2.4);
    c=night()?vec3(.009,.008,.012):vec3(.235,.164,.082);
  }else if(kind>=10. && kind<=16.){
    vec3 paper=uPaper.rgb;
    c=paper*(night()?.72+.3*light:.94+.08*light);
    if(kind==10.)c*=.68+.42*tex.y;
    if(kind==11.)c+=night()?vec3(.19,.17,.14):vec3(.137,.135,.119);
    if(kind==12.)c*=.58;
    if(kind==13.)c*=1.14;
    if(kind==14.)c*=.77-.27*tex.y;
    if(modern>.5)c=kind==11.?mix(base(),gilt(),.68):mix(base(),paper,.22+.15*tex.y);
    if(kind==16.){
      c=night()?vec3(.929,.853,.721):vec3(.246,.181,.111);
      a=texture(decals,tex,-.65).a;
    }
    c+=noise*.041;
  }else{
    vec3 N=normalize(n);
    vec2 cell=vec2(mod(layer,10.),floor(layer/10.))*408.;
    vec2 uv=vec2(kind==0.?clamp(288.*tex.x,1.,287.):kind==1.?292.+clamp(104.*tex.x,1.,103.):402.,clamp(408.*tex.y,1.,407.));
    c=texture(art,(cell+uv)/vec2(4096.,2048.),-.58).rgb;
    if(kind==0.){
      float hinge=tex.x*400.;
      c*=1.-.19*exp(-hinge*.23)-.16*exp(-abs(hinge-14.)*.36)+.082*exp(-abs(hinge-19.)*.45);
      c+=.013*exp(-abs(tex.x-.36)*5.)+.036*exp(-abs(hinge-10.)*.7);
      c*=1.-.14*smoothstep(.935,1.,tex.y);
    }
    if(kind==1.){
      c*=.72+.31*sin(tex.x*3.14159);
      c+=.064*exp(-abs(tex.x-.26)*19.)+.021*exp(-abs(tex.x-.84)*32.);
      c*=1.-.17*smoothstep(.91,1.,tex.y);
    }
    if(kind==2.){
      float fiber=sin(tex.x*111.)*.036+sin(tex.x*247.+.6*sin(17.*tex.y))*.024+.022*noise;
      c=vec3(.89,.836,.713)+fiber;
      if(modern>.5){
        c=mix(base(),uPaper.rgb,.54)+fiber;
        a=.68;
      }
    }
    if(kind==3.)c*=.82;
    if(kind==19.)c=modern>.5?mix(base(),night()?vec3(.092,.139,.265):vec3(.811,.83,.89),.42):c*.82;
    if(kind==4.)c=vec3(.757,.174,.112)*(.74+.38*sin(tex.x*3.14));
    if(kind>=20.)c=vec3(1.,.66,.21);
    float key=max(dot(N,normalize(vec3(-.42,.74,.95))),0.);
    float sheen=pow(max(dot(N,normalize(vec3(-.21,.2,1.))),0.),24.);
    vec3 lamp=night()?vec3(.85,.84,.83)+vec3(.24,.212,.175)*light:vec3(.971,.963,.951)+.105*light;
    if(uGilt.w>.5)lamp+=.08*light*(gilt()-.5);
    c*=mix(lamp*(.73+.35*key+.094*N.y),vec3(1.),kind==0.?.69:.12);
    c+=sheen*(kind==1.?.071:.018)+noise*.028;
  }
  color=vec4(c,a*opacity*fade(screen.y-gl_FragCoord.y/lens.y));
}`;

export const POINT_VERTEX = TRANSFORM_GLSL + `
layout(location=0) in vec4 aPos;
layout(location=1) in vec4 aData;
out vec4 pigment;
flat out vec3 shape;
vec3 blossom(){
  return seasonal(vec3(.95,.58,.64),jade(),vec3(.76,.17,.115),vec3(.77,.31,.39));
}
uniform float swimTime;
vec2 fishPath(float fish,float phase){
  vec2 center=fish<.5?vec2(.229,.805):fish<1.5?vec2(.735,.89):vec2(.47,.754);
  return center+vec2(.178*sin(phase),.044*sin(2.*phase+.92+fish));
}
float moonBand(vec2 p){
  float moonX=(sky.x-scenicOrigin().x)/extent().x;
  return 1.-smoothstep(0.,.026+.18*(p.y-.68),abs(p.x-moonX));
}
void main(){
  int id=int(aData.x);
  float size=aData.w;
  if(id<0){
    vec2 p=aPos.xy;
    float wz=aPos.z,angle=aPos.w,tone=aData.y,alpha=aData.z;
    float time=lens.z,wind=mood.w;
    vec2 offset=scenicOffset(wz);
    vec3 wash=mix(ink(),mineral(),.72-.26*uGilt.w);
    wash=mix(wash,gilt(),.34*dots.w*(1.-uSeason.w));
    vec3 shadow=night()?mix(base(),wash,.052):wash*.51;
    vec3 mist=night()?mix(wash,vec3(.86,.93,1.),.4):mix(vec3(1.,.989,.94),vec3(.9,.96,1.),uSeason.w);
    vec3 amber=night()?vec3(1.,.66,.21):vec3(.94,.37,.045);
    vec3 c;
    if(id==-1){
      float rim=smoothstep(.63,1.,tone);
      c=mix(shadow,wash,tone);
      c=tint(mix(c,gilt(),rim*.56),vec3(.18,.13,.12));
      float snow=(1.-smoothstep(.14,.55,p.y))*(.18+.82*smoothstep(.27,.82,tone));
      vec3 silver=mix(vec3(.26,.31,.37),vec3(.91,.96,1.),snow);
      c=mix(c,silver,uSeason.w);
      alpha*=1.+.15*uSeason.y+.15*snow*uSeason.w;
      shape=vec3(normalize(vec2(1.,angle)*extent()),2.05);
    }else if(id==-2){
      // Multi-frequency value noise breaks long ridgeline bands while the lobes stay anchored.
      float flow=time*(.085+.14*wz)+wz*15.+angle*6.;
      float n1=valueNoise(p*vec2(31.,43.)+vec2(flow*.17,wz*29.+angle*13.));
      float n2=valueNoise(p*vec2(67.,89.)-vec2(flow*.11,wz*47.-angle*19.));
      p.x+=(.028+.019*wz)*sin(flow)+.009*wind*cos(flow*2.2)+.004*(n1-.5);
      p.y+=.0038*(n2-.5)+.0024*(n1-.5)+.003*sin(flow*1.13+5.7*p.x);
      c=mix(wash,mist,.66+.29*tone+.045*(n1-.5));
      alpha*=dot(uSeason,vec4(1.15,1.,.74,.98))*(night()?.77:1.)*(.87+.26*n2);
      size*=1.+.1*uSeason.y;
      shape=vec3(normalize(vec2(1.,angle)),1.34+.28*wz);
    }else if(id==-3){
      float phase=fract(angle+time*(.36+.18*tone));
      c=tint(mix(wash,mist,tone),vec3(.14,.08,.12));
      float drift=wind*(.009+.003*sin(time*1.4));
      alpha*=dot(uSeason,vec4(.95,1.32,.73,.53));
      p.x+=(p.x-.165)*(.52*uSeason.y-.23*uSeason.w);
      if(wz<.509){
        p.y=mix(p.y,.61,phase);
        p.x+=drift*phase*(2.-phase)+.001*sin(12.*phase+tone*3.);
        shape=vec3(0.,1.,4.6);
      }else{
        p.x+=drift+phase*((tone-.75)*.16+.024*wind);
        p.y=.61-(.069+.052*uSeason.y)*phase;
        alpha*=.42*(1.-phase);
        size*=2.35+.48*uSeason.y;
        shape=vec3(1.,0.,1.55);
      }
    }else if(id==-4){
      vec3 wood=night()?vec3(.025,.037,.054):shadow;
      c=mix(wood,mix(wash,gilt(),smoothstep(.5,.88,tone)),tone*tone);
      c=mix(c,vec3(.075,.085,.11),uSeason.w*.7);
      shape=vec3(cos(angle),sin(angle),2.25);
    }else if(id==-5){
      float wave=sin(54.*p.x+389.*p.y+time*.86);
      p.x+=(.002+.002*wind)*wave;
      bool current=tone>.8 && tone<1.;
      if(current){
        float flow=16.*p.x+39.*p.y-time*.43;
        p.y+=.009*sin(flow)+.006*sin(flow*1.72+angle+time*.32);
        angle=.08*cos(flow)+.09*cos(flow*1.72+angle+time*.32);
      }
      float moon=moonBand(p+offset);
      c=mix(shadow,wash,tone);
      c=mix(c,mix(gilt(),mist,uSeason.w),moon*(.83+.12*wave));
      alpha*=(.9+.1*wave)*(1.+moon);
      shape=vec3(normalize(vec2(1.,angle)),current?10.:4.8);
    }else if(id==-6){
      float flight=fract(.47+time*.012);
      p.x+=flight*1.28-.6;
      p.y+=.024*sin(6.283*flight)+.005*tone*sin(3.*time+floor(wz*500.));
      c=night()?gilt():shadow;
      alpha*=.66+.34*uSeason.z;
      size*=1.+.18*uSeason.z;
      shape=vec3(cos(angle),sin(angle),2.4);
    }else if(id==-7){
      float sway=wind*(.48+.52*sin(1.65*time-29.*p.x+6.*p.y)+.2*sin(2.7*time-48.*p.x));
      if(wz>=.955){
        p.x+=.024*sway*tone*tone;
        angle+=.42*sway*tone;
        vec3 reed=seasonal(vec3(.51,.73,.39),jade(),vec3(.93,.67,.22),vec3(.72,.75,.77));
        c=mix(night()?mix(shadow,wash,.58):shadow,reed,.23+.72*smoothstep(.6,.91,tone));
        shape=vec3(normalize(vec2(sin(angle),-cos(angle))*extent()),tone>.74?2.5:5.);
      }else{
        bool plum=tone>1.15;
        p.x+=sway*(plum?.004:.007*abs(angle));
        p.y+=sway*.003*angle;
        c=plum?blossom()*(tone-.36):mix(shadow,wash,tone);
        if(plum){
          alpha*=1.-uSeason.w*step(.18,fract(137.*tone));
          size*=1.+.21*uSeason.z-.42*uSeason.w;
        }
        shape=vec3(cos(angle),sin(angle),plum?1.24:2.34);
      }
    }else if(id==-10){
      float phase=swimTime*(.083+.014*angle)-.69+angle*3.36;
      vec2 center=fishPath(angle,phase);
      vec2 heading=normalize((fishPath(angle,phase+.01)-center)*extent());
      p.y+=.0046*tone*tone*sin(swimTime*2.2-7.*tone+angle);
      p=center+mat2(heading,vec2(-heading.y,heading.x))*p*extent().y/extent();
      offset=scenicOffset(.918);
      c=night()?base()*.36:shadow*.74;
      float visibility=uSeason.x*(angle>1.5?.54:1.)+uSeason.y+uSeason.z*(angle>1.5?0.:.55);
      alpha*=visibility*smoothstep(.06,.64,abs(cos(phase)))*(1.+.52*moonBand(center+offset));
      shape=vec3(heading,1.4);
    }else if(id==-9){
      float r=fract(tone+time*(.076+.025*p.x));
      if(p.x>.6 && p.x<.7){
        // One ring periodically follows a fish surfacing, then lingers behind it.
        float phase=swimTime*.097+2.67;
        r=fract(phase*.31831+tone);
        p=fishPath(1.,phase-r*.72);
        offset=scenicOffset(.918);
        alpha*=(1.-uSeason.w)*.68;
      }
      vec2 arc=vec2(cos(angle),sin(angle));
      vec2 radius=vec2(.11,.026)*(.07+r);
      p+=arc*radius;
      c=mix(wash,gilt(),.46+.36*arc.y);
      alpha*=sin(3.14159*r)*(1.-r);
      size*=.4+.78*abs(arc.y);
      shape=vec3(normalize(vec2(-arc.y,arc.x)*radius*extent()),8.-2.*r);
    }else if(tone<.5){
      float drift=fract(p.y+time*(.037+.015*angle));
      float flutter=sin(2.3*time+47.*angle);
      p.x=(p.x<.6?.137:.857)+.13*(drift-.24)+.026*sin(8.*drift+17.*angle);
      p.y=.19+.56*drift+.008*flutter;
      alpha*=(uSeason.x+uSeason.z)*sin(3.14159*drift)*(.84+.16*flutter);
      c=blossom();size*=1.95;
      shape=vec3(cos(flutter),sin(flutter),1.8);
    }else if(tone<1.5){
      p=vec2(p.x<.4?.075+.42*p.x:.75+.2*p.x,.64+.16*p.y);
      p+=.016*vec2(sin(time*.57+11.*angle),cos(time*.45+31.*angle));
      alpha*=uSeason.y*(night()?.82:.19)*(.57+.43*sin(time*1.57+angle*39.));
      c=night()?mix(amber,vec3(1.,.96,.58),.69):mist;
      shape=vec3(1.,0.,1.);size*=1.45;
    }else{
      float layer=floor(angle*4.)/3.;
      float fall=fract(p.y+time*(.021+.032*layer));
      p=vec2(p.x*1.21-.105,fall*1.33-.19);
      p.x+=.033*sin(9.*fall+angle*28.)+.027*wind*layer;
      offset+=vec2(.043*yaw,.04*pitch)*layer;
      c=night()?vec3(.88,.93,1.):mix(vec3(.66,.74,.82),vec3(1.),layer);
      alpha*=uSeason.w*(.55+.43*layer);
      size*=.7+.66*layer;shape=vec3(0.,1.,1.19);
    }
    vec2 pixel=(p+offset)*extent()+scenicOrigin();
    gl_Position=vec4(pixel/screen.xy*vec2(2.,-2.)+vec2(-1.,1.),.97,1.);
    pigment=vec4(c,alpha);
    size*=mix(1.,dots.y,.55)*clamp(sqrt(extent().x*extent().y/870000.),.55,1.4);
    // Keep a soft edge on fine strokes as the point budget grows.
    shape.z=min(shape.z,max(1.,size*lens.y*.5));
  }else{
    float f=aData.y;
    Book b=book(id);
    float opacity=rowFade(b.center.y-.5*b.axes[1].y);
    if(b.axes[1].y==0.||opacity==0.){gl_Position=vec4(2.,2.,2.,1.);gl_PointSize=1.;return;}
    bool leaf=aData.z>.5 && dots.z>.5 && b.progress>0.;
    if(leaf)f=b.progress;
    vec3 local=vec3(aPos.xy,leaf?-.051-.898*f:aPos.z);
    float x=b.center.x-.5*b.axes[2].x+(f-.5)*b.span;
    // The painted panorama is measured from the shelf, not from uneven book tops.
    float hill=.41*exp(-14.*(f-.5)*(f-.5))-.18+.038*sin(10.*f+b.axes[1].y*24.);
    float ridge=.9+.232*sin(x*2.4)+.123*cos(x*5.2)+.064*sin(x*9.);
    float ridgeBack=.82+.151*sin(x*3.55+1.1)+.077*cos(x*7.9-1.6)+.036*sin(x*13.2);
    float obliqueH=hill-local.y;
    float panoramaH=(ridge-(local.y+.5)*b.axes[1].y)/1.6;
    float panoramaBack=(ridgeBack-(local.y+.5)*b.axes[1].y)/1.72;
    float h=mix(obliqueH,panoramaH,panorama);
    float bank=smoothstep(-.09,.11,h)*(1.-smoothstep(.14,.43,h));
    float backBank=smoothstep(-.12,.14,panoramaBack)*(1.-smoothstep(.18,.49,panoramaBack));
    float valley=exp(-36.*(h-.22)*(h-.22));
    float backValley=exp(-31.*(panoramaBack-.2)*(panoramaBack-.2));
    float feather=mix(smoothstep(.0,.28,min(f,1.-f)),1.,panorama);
    float layers=.5+.5*sin(239.*f+1.2*cos(117.*f));
    float obliqueRelief=clamp(.28+.19*layers+feather*(.58*bank-.19*valley),0.,1.);
    float panoramaRelief=clamp(.23+.19*layers+.51*bank-.19*valley+.31*backBank-.11*backValley,0.,1.);
    float relief=mix(obliqueRelief,panoramaRelief,panorama);
    vec3 silver=night()?mix(vec3(.38,.52,.71),vec3(.82,.91,1.),relief)
                       :mix(vec3(.45,.53,.65),vec3(.07,.15,.3),relief);
    vec3 gold=night()?mix(vec3(.7,.45,.23),vec3(1.,.85,.51),relief)
                     :mix(vec3(.74,.48,.21),vec3(.45,.215,.06),relief);
    silver=mix(silver,ink(),.32*uGilt.w);
    gold=mix(gold,gilt(),.34*uGilt.w);
    bool readPage=dots.z>.5 && b.progress>0. && f<=b.progress;
    vec3 unread=mix(silver,mix(ink(),gold,.38),dots.w);
    vec3 c=readPage?gold:unread;
    if(leaf)c=night()?vec3(1.,.91,.57):vec3(.54,.215,.025);
    float alpha=leaf?1.:(.58+.29*relief)*(aPos.x<.47?.52:1.);
    float k=project(fan(b,local,f));
    pigment=vec4(c,alpha*opacity*fade((1.-gl_Position.y/gl_Position.w)*.5*screen.y));
    size*=k/85.*dots.x*dots.y;
    float aspect=leaf?min(5.,size/2.):aPos.x>.47?2.05:1.;
    shape=vec3(0.,1.,max(1.,aspect));
  }
  gl_PointSize=max(1.,size*lens.y);
}`;

export const POINT_FRAGMENT = `#version 300 es
precision highp float;
in vec4 pigment;
flat in vec3 shape;
out vec4 color;
void main(){
  vec2 p=gl_PointCoord*2.-1.;
  vec2 q=vec2(p.x*shape.x+p.y*shape.y,-p.x*shape.y+p.y*shape.x);
  q.y*=shape.z;
  float r2=dot(q,q);
  if(r2>1.)discard;
  color=vec4(pigment.rgb,pigment.a*exp(-3.15*r2));
}`;

export type MeshSection = "wall" | "shelves" | "shadow" | "bindings" | "paper" | "markers";

export interface ShelfMeshData {
  data: Float32Array;
  ranges: Record<MeshSection, [offset: number, count: number]>;
}

/** Build shared instanced mesh for origami shelves, curved-spine books, ribbons, bookmarks & note tabs. */
export function buildShelfMesh(): ShelfMeshData {
  const data: number[] = [];
  const ranges = {} as Record<MeshSection, [number, number]>;
  let start = 0;

  const section = (name: MeshSection) => {
    const end = data.length / 9;
    ranges[name] = [start, end - start];
    start = end;
  };

  type Vec3 = [number, number, number];
  const up: Vec3 = [0, 1, 0];
  const front: Vec3 = [0, 0, 1];
  const quad = (
    kind: number,
    a: Vec3,
    b: Vec3,
    c: Vec3,
    d: Vec3,
    n: Vec3 = front,
    uv: [number, number, number, number] = [0, 0, 1, 1],
    n2: Vec3 = n,
  ) => {
    const [x, y, u, v] = uv;
    const verts: Array<[Vec3, Vec3, number, number]> = [
      [a, n, x, y], [b, n2, u, y], [c, n2, u, v],
      [a, n, x, y], [c, n2, u, v], [d, n, x, v],
    ];
    for (const [pt, nm, s, t] of verts) {
      data.push(pt[0], pt[1], pt[2], nm[0], nm[1], nm[2], s, t, kind);
    }
  };

  quad(15, [-1, 0, 1.09], [1, 0, 1.09], [1.84, -0.62, 0.93], [-1.84, -0.62, 0.93]);
  section("wall");

  quad(10, [-1.46, 0, -1.03], [1.46, 0, -1.03], [1, 0, 1.11], [-1, 0, 1.11], up);
  quad(11, [-1, 0, 1.11], [1, 0, 1.11], [1, -0.025, 1.11], [-1, -0.025, 1.11]);
  for (const s of [-1, 1] as const) {
    const a: Vec3 = [s, 0, 1.11];
    const b: Vec3 = [s * 1.46, 0, -1.03];
    const c: Vec3 = [s * 1.38, -0.49, 0.94];
    const d: Vec3 = [s * 1.37, 0, 1.11];
    const e: Vec3 = [s * 2.02, 0, 0.99];
    const f: Vec3 = [s * 1.72, -0.594, 0.71];
    quad(12, a, b, c, c);
    quad(13, a, d, c, c);
    quad(14, d, e, c, c);
    quad(12, a, c, f, f);
    quad(11, a, b, [s * 1.479, 0.004, -1.03], [s * 1.02, 0.004, 1.11]);
    const x = 1.54 * s;
    const u = s === 1 ? 0.5 : 0;
    quad(16, [x + 0.28, 0.008, -0.09], [x - 0.28, 0.008, -0.09], [x - 0.28, 0.008, 1.01], [x + 0.28, 0.008, 1.01], up, [u, 0, u + 0.5, 1]);
  }
  section("shelves");

  quad(17, [-0.94, -0.5, -1.56], [0.94, -0.5, -1.56], [0.94, -0.5, 0.65], [-0.94, -0.5, 0.65], up, [-1, -1, 1, 1]);
  section("shadow");

  for (const s of [1, -1] as const) {
    const z = s === 1 ? 0 : -1;
    const inner = z - s * 0.044;
    quad(s === 1 ? 0 : 3, [-0.5, 0.5, z], [0.5, 0.5, z], [0.5, -0.5, z], [-0.5, -0.5, z], [0, 0, s]);
    quad(19, [-0.5, 0.5, inner], [0.5, 0.5, inner], [0.5, -0.5, inner], [-0.5, -0.5, inner], [0, 0, -s]);
    quad(3, [0.5, 0.5, z], [0.5, 0.5, inner], [0.5, -0.5, inner], [0.5, -0.5, z], [1, 0, 0]);
    for (const y of [-0.5, 0.5] as const) {
      quad(3, [-0.5, y, z], [0.5, y, z], [0.5, y, inner], [-0.5, y, inner], [0, y, 0]);
    }
  }
  const angle = (t: number) => (2 * t - 1) * ARC_ANGLE;
  const spine = (t: number, y: number): Vec3 => [
    -0.5 - ARC_RADIUS * (Math.cos(angle(t)) - Math.cos(ARC_ANGLE)),
    y,
    ARC_RADIUS * Math.sin(angle(t)) - 0.5,
  ];
  const normal = (t: number): Vec3 => [-Math.cos(angle(t)), 0, Math.sin(angle(t))];
  for (let i = 0; i < 12; i++) {
    const a = i / 12;
    const b = (i + 1) / 12;
    quad(1, spine(a, 0.5), spine(b, 0.5), spine(b, -0.5), spine(a, -0.5), normal(a), [a, 0, b, 1], normal(b));
    for (const y of [-0.5, 0.5] as const) {
      quad(18, spine(a, y), spine(b, y), [-0.5, y, spine(b, y)[2]], [-0.5, y, spine(a, y)[2]], [0, y, 0]);
    }
  }
  section("bindings");

  for (const y of [-0.47, 0.47] as const) {
    quad(2, [-0.5, y, -0.045], [-0.5, y, -0.955], [0.48, y, -0.955], [0.48, y, -0.045], [0, y, 0]);
  }
  quad(2, [0.48, 0.47, -0.045], [0.48, 0.47, -0.955], [0.48, -0.47, -0.955], [0.48, -0.47, -0.045], [1, 0, 0]);
  section("paper");

  for (let j = 0; j < 2; j++) {
    const x = (j - 1) * 0.049;
    quad(4, [x, 0, 0], [x + 0.049, 0, 0], [x + 0.049, 0, 0], [x, 0, 0], up, [j / 2, 0, (j + 1) / 2, 0.25]);
    quad(4, [x, 0, 0], [x + 0.049, 0, 0], [x + 0.049, j ? 0 : 0.044, 0], [x, j ? 0.044 : 0, 0], front, [j / 2, 0.25, (j + 1) / 2, 1]);
  }
  for (let i = 0; i < 3; i++) {
    const z = -0.14 - i * 0.27;
    const y = 0.24 - i * 0.12;
    quad(20 + i, [0.45, y, z], [0.589, y, z], [0.589, y - 0.067, z], [0.45, y - 0.067, z]);
  }
  section("markers");

  return { data: new Float32Array(data), ranges };
}

/** Generate 10x10 shelf-row number decal strip (01..99 + right ornament). */
export function buildNumberStripCanvas(): HTMLCanvasElement {
  const sheet = document.createElement("canvas");
  sheet.width = 1920;
  sheet.height = 1280;
  const ctx = sheet.getContext("2d");
  if (!ctx) return sheet;
  ctx.font = "italic 68px Georgia, serif";
  ctx.textAlign = "center";
  ctx.fillStyle = "white";
  for (let i = 0; i < 99; i++) {
    const x = (i % 10) * 192;
    const y = Math.floor(i / 10) * 128;
    ctx.fillText(pad2(i + 1), x + 48, y + 85);
    ctx.fillText("✧", x + 144, y + 85);
    ctx.fillRect(x + 9, y + 100, 78, 3);
    ctx.fillRect(x + 105, y + 100, 78, 3);
  }
  return sheet;
}
