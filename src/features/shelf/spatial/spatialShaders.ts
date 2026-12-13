import { ARC_ANGLE, ARC_RADIUS, ROW_STEP, WIN_ROWS, WIN_SLOTS, pad2 } from "./spatialTypes";

const COMMON_GLSL = `#version 300 es
precision highp float;
uniform vec4 screen, lens, scene;
uniform vec4 mood, dots;
uniform vec3 sky, bounds;
#define theme scene.x
#define modern scene.y
#define yaw scene.z
#define pitch scene.w
bool night(){return theme>=2.;}
vec3 base(){return theme==3.?vec3(.059,.065,.081):theme==2.?vec3(.16,.17,.2):theme==1.?vec3(.941,.895,.785):vec3(.938,.944,.952);}
vec3 gilt(){return theme==3.?vec3(.96,.79,.5):theme==2.?vec3(.93,.85,.68):theme==1.?vec3(.64,.38,.11):vec3(.72,.46,.19);}
vec3 ink(){return theme==3.?vec3(.46,.61,.8):theme==2.?vec3(.65,.75,.82):theme==1.?vec3(.44,.25,.14):vec3(.16,.28,.46);}
vec3 jade(){return theme==3.?vec3(.28,.68,.59):theme==2.?vec3(.47,.73,.68):theme==1.?vec3(.23,.42,.32):vec3(.12,.42,.39);}
vec3 ochre(){return night()?vec3(.84,.48,.37):theme==1.?vec3(.71,.32,.18):vec3(.79,.41,.32);}
vec3 tint(vec3 c,vec3 strength){
  vec3 m=mood.xyz*strength;
  if(dots.w>.5)return c+.16*((ink()-c)*(m.x+m.z)+(gilt()-c)*m.y);
  vec3 violet=night()?vec3(.63,.54,.78):vec3(.44,.36,.56);
  return c+(jade()-c)*m.x+(ochre()-c)*m.y+(violet-c)*m.z;
}
vec2 extent(){return vec2(screen.x,max(1.,screen.y-sky.y));}
// Leave a quiet margin for the shelf title.
float skyDetail(float x){return .1+.9*smoothstep(96.,208.,x*screen.x);}
float grain(vec2 p){return fract(52.982*fract(dot(p,vec2(.06711,.00584))))-.5;}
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
  p*=extent()/clamp(screen.x/1000.,.54,1.);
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
    c=mix(c,tint(ink(),vec3(.34,.22,.31)),edge*shade*(.14+.045*layer));
    c+=.034*edge*(1.-smoothstep(0.,.007,h));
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
    disc*=smoothstep(.93,1.,length(v-vec2(.28,-.12)));
    vec2 cell=p*screen.xy/83.;
    float seed=grain(floor(cell));
    float star=length(fract(cell)-vec2(.25+seed,.5+grain(floor(cell).yx)*.8));
    c=mix(c,gilt(),.45*skyDetail(p.x)*step(.21,seed)*(1.-smoothstep(.002,.015,star))*(1.-smoothstep(0.,.18,q.y)));
  }else disc*=.22;
  return mix(c,gilt(),max(ring,disc)*(night()?.94:.74));
}
void main(){
  vec2 p=vec2(uv.x,1.-uv.y);
  vec2 q=(p*screen.xy-vec2(0.,sky.y))/extent();
  vec3 c=base();
  if(modern<.5){
    c=paper(q,tint(c,vec3(.028,.034,.04)));
    float light=lightField(p)*(.92+.13*mood.w+.18*mood.y+.09*mood.z);
    if(night()){
      vec3 warm=theme==3.?vec3(.164,.122,.075):vec3(.128,.104,.091);
      c+=vec3(.035)+warm*light+.044*exp(-5.*distance(p,vec2(.53,.7)));
    }else{
      c-=vec3(.035,.044,.059)*(.22+p.y);
      c+=light*(theme==1.?vec3(.103,.078,.031):vec3(.088,.075,.047));
    }
    c+=grain(gl_FragCoord.xy)*.023;
    vec2 far=q-parallax(0.);
    float unit=clamp(screen.x/1040.,.7,1.16);
    float temple=pavilion((far-vec2(templeX,paperTop))*extent()/unit);
    c=mix(c,night()?gilt():ink(),max(.62*temple,.49*geese(far)));
  }else c=atmosphere(p,q);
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
  float angle=b.lift*side*(.073*spread+.052*abs(f-b.progress));
  angle+=modern*max(0.,b.axes[0].z)*(.5-f)*.173;
  vec3 reach=b.axes[0]*(local.x+.5);
  return b.center+b.axes*local+reach*(cos(angle)-1.)+vec3(-reach.z,0.,reach.x)*sin(angle);
}
float project(vec3 p){
  vec3 q=view*p;
  float k=lens.x;
  vec2 pixel=screen.zw+q.xy*k;
  gl_Position=vec4(pixel*2./screen.xy-1.,-q.z*.059,1.);
  return k;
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
    bool skip=b.axes[1].y==0.||(kind==4. && b.progress<=0.)
      ||(kind>=5. && kind<=7. && kind-4.>detail.y)
      ||(kind>=20. && kind<=22. && kind-19.>detail.z);
    if(skip){gl_Position=vec4(2.,2.,2.,1.);return;}
    vec4 shelf=shelves[int(detail.x)];
    opacity=rowFade(shelf.y);
    if(kind==17.){
      p=b.center+b.axes*p+vec3(.048,.009,0.);
      p.z=min(p.z,shelf.z+1.09);
    }else if(kind==4.){
      float t=uv.y,drop=max(0.,t-.25)/.75;
      p=b.center+b.axes*vec3(.22,-.5,-b.progress);
      p.x+=position.x+drop*.25*sin(b.swing);
      p.z=mix(p.z,shelf.z+1.135,min(1.,t*4.));
      p.y+=.017-drop*(.128+.155*b.progress-position.y);
    }else{
      vec3 X=normalize(b.axes[0]),Y=normalize(b.axes[1]),Z=normalize(b.axes[2]);
      n=mat3(X,Y,Z)*normal;
      if(kind==1. || kind==18.)p.x=-.5+(p.x+.5)*length(b.axes[2])/length(b.axes[0]);
      if(kind==18.)kind=3.;
      p=fan(b,p,kind>=5.?-p.z:(p.z>-.5?0.:1.));
      if(kind>=5. && kind<=7.)p.x+=.043*(uv.x-.5);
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
    a=kind==17.?.86*exp(-dot(tex,tex*vec2(2.8,3.6))):.47*pow(1.-tex.y,2.4);
    c=night()?vec3(.009,.008,.012):vec3(.235,.164,.082);
  }else if(kind>=10. && kind<=16.){
    vec3 paper=theme==3.?vec3(.248,.24,.235):theme==2.?vec3(.35,.36,.417):theme==1.?vec3(.88,.809,.693):vec3(.891,.875,.832);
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
      c*=1.-.16*exp(-hinge*.23)-.095*exp(-abs(hinge-14.)*.36)+.057*exp(-abs(hinge-19.)*.45);
      c+=.013*exp(-abs(tex.x-.36)*5.);
    }
    if(kind==1.)c*=.76+.28*sin(tex.x*3.14159);
    if(kind==2.)c=vec3(.89,.836,.713)+.056*sin(tex.x*111.)+.042*noise;
    if(kind==3.)c*=.82;
    if(kind==19.)c=modern>.5?mix(base(),night()?vec3(.092,.139,.265):vec3(.811,.83,.89),.42):c*.82;
    if(kind==4.)c=vec3(.757,.174,.112)*(.74+.38*sin(tex.x*3.14));
    if((kind>=5. && kind<=7.) || kind>=20.)c=kind<8.?vec3(.268,.56,.94):vec3(1.,.66,.21);
    float key=max(dot(N,normalize(vec3(-.42,.74,.95))),0.);
    float sheen=pow(max(dot(N,normalize(vec3(-.21,.2,1.))),0.),24.);
    vec3 lamp=night()?vec3(.85,.84,.83)+vec3(.24,.212,.175)*light:vec3(.971,.963,.951)+.105*light;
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
  if(dots.w>.5)return gilt();
  vec3 rose=mix(vec3(.82,.45,.43),vec3(.72,.29,.18),mood.y);
  return mix(rose,vec3(.63,.21,.23),mood.x+.6*mood.z);
}
float ridge(float x){
  return .076+.147*sin(x*1.69)+.092*cos(x*3.21)+.051*sin(x*6.74)+.022*cos(x*12.1)+.012*sin(x*26.);
}
void main(){
  int id=int(aData.x);
  float size=aData.w;
  if(id<0){
    vec2 p=aPos.xy;
    float wz=aPos.z,angle=aPos.w,tone=aData.y,alpha=aData.z;
    float time=lens.z,wind=mood.w;
    float scroll=lens.w/(16.+lens.w);
    vec2 offset=vec2(yaw*(.012+.046*wz),pitch*(.014+.064*wz)-scroll*(.025+.075*wz));
    vec3 wash=mix(ink(),gilt(),.68*dots.w);
    vec3 shadow=night()?mix(base(),wash,.055):wash*.49;
    vec3 mist=night()?mix(wash,vec3(.86,.93,1.),.44):vec3(1.,.989,.94);
    vec3 amber=night()?vec3(1.,.66,.21):vec3(.94,.37,.045);
    vec3 c;
    if(id==-1){
      float rim=smoothstep(.63,1.,tone);
      c=mix(shadow,wash,tone);
      c=tint(mix(c,gilt(),rim),vec3(.48*(1.-rim),.13+.49*rim,wz<.35?.53:.095));
      shape=vec3(normalize(vec2(1.,angle)*extent()),2.05);
    }else if(id==-2){
      p.x=mod(p.x+.14+time*(.003+.005*wz)+.018*wind,1.28)-.14;
      p.y+=.017*wind*sin(12.*p.x-time*.38+6.*wz);
      c=tint(mix(wash,mist,.78+.22*tone),vec3(.25,.18+.23*tone,.25));
      shape=vec3(normalize(vec2(1.,angle)),3.8);
    }else if(id==-3){
      float phase=fract(angle+time*(.36+.18*tone));
      c=tint(mix(wash,mist,tone),vec3(.14,.08,.12));
      float drift=wind*(.009+.003*sin(time*1.4));
      if(wz<.552){
        p.y=mix(p.y,.61,phase);
        p.x+=drift*phase*(2.-phase)+.001*sin(12.*phase+tone*3.);
        shape=vec3(0.,1.,4.6);
      }else{
        p.x+=drift+phase*((tone-.75)*.16+.024*wind);
        p.y=.61-.073*phase;
        alpha*=.42*(1.-phase);
        size*=2.35;
        shape=vec3(1.,0.,1.55);
      }
    }else if(id==-4){
      vec3 wood=night()?vec3(.025,.037,.054):shadow;
      if(tone>1.2){
        float flame=.5+.34*sin(2.1*time+8.*wz)+.16*sin(4.7*time);
        c=mix(amber,vec3(1.,.87,.55),.46*flame);
        size*=.94+.17*flame+.2*mood.z;
      }else c=mix(wood,mix(wash,gilt(),smoothstep(.5,.88,tone)),tone*tone);
      shape=vec3(cos(angle),sin(angle),tone>1.2?1.:2.25);
    }else if(id==-5){
      float wave=sin(54.*p.x+389.*p.y+time*.86);
      p.x+=(.002+.002*wind)*wave;
      bool current=tone>.8 && tone<1.;
      if(current){
        float flow=16.*p.x+39.*p.y-time*.43;
        p.y+=.009*sin(flow)+.006*sin(flow*1.72+angle+time*.32);
        angle=.08*cos(flow)+.09*cos(flow*1.72+angle+time*.32);
      }
      float moon=1.-smoothstep(0.,.026+.18*(p.y-.68),abs(p.x+offset.x-sky.x/screen.x));
      c=tint(mix(shadow,wash,tone),vec3(.41,.22,.33));
      c=tone>1.2?amber:mix(c,gilt(),moon*(.83+.12*wave));
      alpha*=(.9+.1*wave)*(1.+moon);
      shape=vec3(normalize(vec2(1.,angle)),current?10.:4.8);
    }else if(id==-6){
      float flight=fract(.47+time*.012);
      p.x+=flight*1.28-.6;
      p.y+=.024*sin(6.283*flight)+.005*tone*sin(3.*time+floor((wz-.03)*250.));
      c=night()?gilt():shadow;
      shape=vec3(cos(angle),sin(angle),2.4);
    }else if(id==-7){
      float sway=wind*(.48+.52*sin(1.65*time-29.*p.x+6.*p.y)+.2*sin(2.7*time-48.*p.x));
      if(wz>=.97){
        p.x+=.024*sway*tone*tone;
        angle+=.42*sway*tone;
        c=mix(night()?mix(shadow,wash,.58):shadow,gilt(),.82*smoothstep(.68,.88,tone));
        shape=vec3(normalize(vec2(sin(angle),-cos(angle))*extent()),tone>.74?2.5:5.);
      }else{
        bool plum=tone>1.15;
        p.x+=sway*(plum?.004:.007*abs(angle));
        p.y+=sway*.003*angle;
        c=plum?blossom()*(tone-.36):tint(mix(shadow,wash,tone),vec3(.55,.12,.1));
        shape=vec3(cos(angle),sin(angle),plum?1.24:2.34);
      }
    }else if(id==-9){
      float r=fract(tone+time*(.076+.025*p.x));
      vec2 arc=vec2(cos(angle),sin(angle));
      vec2 radius=vec2(.11,.026)*(.07+r);
      p+=arc*radius;
      c=mix(wash,gilt(),.46+.36*arc.y);
      alpha*=sin(3.14159*r)*(1.-r);
      size*=.4+.78*abs(arc.y);
      shape=vec3(normalize(vec2(-arc.y,arc.x)*radius*extent()),8.-2.*r);
    }else if(id==-8 && tone>1.){
      float drift=fract(angle+time*(.044+.017*angle));
      float flutter=sin(3.*time+47.*angle);
      p.x+=.19*(drift-.5)+.017*wind;
      p.y+=.074*drift+.021*sin(11.*drift+26.*angle)+.006*flutter;
      alpha*=sin(3.14159*drift)*(.84+.16*flutter);
      c=angle<.33?blossom():angle<.66 && dots.w<.5?jade():gilt();
      if(night())c=mix(gilt(),amber,.62);
      shape=vec3(cos(flutter),sin(flutter),night()?1.:2.1);
    }else{
      bool high=p.y<.22;
      p.x+=1.36*fract(angle+.25+time*.017)-.18+.023*wind;
      float path=14.*p.x+11.*angle-time*.32;
      p.y+=.013*sin(path)+.005*sin(2.*path);
      if(high){
        p.y=(p.y*screen.y-sky.y)/extent().y;
        alpha*=skyDetail(p.x+offset.x);
      }
      float slope=.182*cos(path)+.14*cos(2.*path);
      shape=vec3(normalize(vec2(screen.x,slope*(high?screen.y:extent().y))),12.);
      c=night()?mist:wash;
      alpha*=.39+.74*wind;
    }
    vec2 pixel=(p+offset)*extent()+vec2(0.,sky.y);
    gl_Position=vec4(pixel/screen.xy*vec2(2.,-2.)+vec2(-1.,1.),.97,1.);
    pigment=vec4(c,alpha);
    size*=mix(1.,dots.y,.55)*clamp(sqrt(screen.x*extent().y/870000.),.55,1.4);
    // Keep a soft edge on fine strokes as the point budget grows.
    shape.z=min(shape.z,max(1.,size*lens.y*.5));
  }else{
    shape=vec3(1.,0.,1.);
    float f=aData.y,crest=aData.z;
    Book b=book(id);
    float opacity=rowFade(b.center.y-.5*b.axes[1].y);
    if(b.axes[1].y==0.||opacity==0.){gl_Position=vec4(2.,2.,2.,1.);gl_PointSize=1.;return;}
    bool leaf=crest==3. && dots.z>.5 && b.progress>0.;
    if(leaf)f=b.progress;
    vec3 local=vec3(aPos.xy,leaf?-.051-.898*f:aPos.z);
    float x=b.center.x-.5*b.axes[2].x+(f-.5)*b.span;
    float peak=(ridge(x+.012*sin(f*6.283))+.5)*1.56/b.axes[1].y-.5;
    float valley=.178+.054*cos(x*3.1);
    if(crest==1. || crest==2.)local.y=clamp(peak+aPos.y-(crest==2.?valley:0.),-.47,.47);
    float h=peak-local.y;
    float rim=exp(-abs(h)*62.),second=exp(-abs(h-valley)*53.);
    float slope=smoothstep(-.012,.026,h)*exp(-max(h,0.)*5.);
    float facets=.5+.5*cos(31.*h+4.*sin(3.8*x)+2.*cos(9.*x));
    float relief=clamp(.19+.48*slope+.23*facets+.15*second,0.,1.);
    vec3 silver=mix(vec3(.18,.257,.63),vec3(.85,.932,1.),relief);
    vec3 gold=mix(vec3(.65,.305,.071),vec3(1.,.864,.522),relief);
    if(!night()){
      silver=mix(vec3(.51,.57,.72),vec3(.078,.147,.334),relief);
      gold=mix(vec3(.865,.564,.173),vec3(.558,.239,.047),relief);
    }
    bool lit=(b.progress>0. && f<=b.progress && dots.z>.5)||leaf||dots.w>.5;
    vec3 c=lit?gold:silver;
    vec3 tip=lit?vec3(1.,.956,.695):vec3(.91,.973,1.);
    if(!night())tip=lit?vec3(.615,.251,.021):vec3(.07,.134,.32);
    float glow=max(rim,.68*second);
    c=mix(c,tip,leaf?1.:glow);
    float alpha=min(1.,.49+.39*relief+.51*glow);
    if(aPos.x<.47)alpha*=.62;
    if(leaf)alpha=1.;
    float k=project(fan(b,local,f));
    pigment=vec4(c,alpha*opacity*fade((1.-gl_Position.y)*.5*screen.y));
    size*=k/85.*dots.x*dots.y*(1.+.08*glow+(leaf?.19:0.));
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
    const x = -0.37 + i * 0.17;
    const z = -0.14 - i * 0.27;
    quad(5 + i, [x, 0.467, z], [x + 0.09, 0.467, z], [x + 0.09, 0.562, z], [x + 0.045, 0.54, z]);
    quad(5 + i, [x, 0.467, z], [x + 0.045, 0.54, z], [x, 0.562, z], [x, 0.562, z]);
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
