/* Golden Gate Barrier: the shared 3D setting for the MOSE-style and Maeslant-style models.
   Horizontal scale: 1 unit = 4.57 m. The shoreline, hills and bridge are in true proportion;
   water levels, gates and ships are drawn larger than life so they can be seen.
   x+ is Marin (north), x- is San Francisco, z- is the Pacific, z+ is the Bay. */
(function(){
'use strict';
const D = window.GG_DATA||{R:4300,a:700,p:4.2}, V3 = THREE.Vector3;
const clamp01 = v=>Math.max(0,Math.min(1,v));
const smooth = (a,b,v)=>{ const t=clamp01((v-a)/(b-a)); return t*t*(3-2*t); };
const lin = hex=>new THREE.Color(hex).convertSRGBToLinear();
const q = new URLSearchParams(location.search);
const LITE = q.has('lite') || matchMedia('(pointer:coarse)').matches;

/* Fog belongs before tone mapping, not after it, or distant hills go chalky. */
THREE.ShaderChunk.tonemapping_fragment = `
#ifdef USE_FOG
  float ggFog = 1.0 - exp(-pow(fogDensity*fogDepth, 1.3));
  gl_FragColor.rgb = mix(gl_FragColor.rgb, fogColor, ggFog);
#endif
` + THREE.ShaderChunk.tonemapping_fragment;
THREE.ShaderChunk.fog_fragment = '';

const SKY = `
uniform vec3 uTop,uHor,uSunDir,uSunCol,uCloudCol; uniform float uCloud,uT,uNight;
uniform sampler2D uNoise;
float gN(vec2 p){ return texture2D(uNoise,p).a; }
float gF(vec2 p){ return gN(p)*.5+gN(p*2.03+.17)*.26+gN(p*4.1+.4)*.15+gN(p*8.3+.7)*.09+(gN(p*17.+.1)-.5)*.07+(gN(p*35.+.6)-.5)*.035; }
vec3 skyCol(vec3 d,float sharp){
  float h=max(d.y,0.);
  vec3 c=mix(uHor,uTop,1.-exp(-h*3.4));
  float s=max(dot(d,uSunDir),0.);
  c+=uSunCol*(pow(s,8.)*.10+pow(s,90.)*.35);
  if(sharp>.5) c+=uSunCol*smoothstep(.99955,.9998,s)*30.;
  vec2 p=d.xz/(h+.16);
  vec2 w=vec2(uT*.0011,uT*.0004);
  float f=gF(p*.055+w), lit=gF(p*.055+w+uSunDir.xz*.012);
  float k=smoothstep(.60-uCloud*.36,.74-uCloud*.18,f)*smoothstep(.0,.10,d.y);
  vec3 cc=uCloudCol*(.72+clamp((f-lit)*3.2,-.35,.45)) + uSunCol*pow(s,6.)*.20*(1.-k*.6);
  return mix(c,cc,k*.94);
}`;

/* A tileable sea surface (rgb = normal, a = height), summed from a few dozen waves. */
function waveTexture(){
  const n=256, h=new Float32Array(n*n), W=[]; let seed=7;
  const R=()=>(seed=(seed*16807)%2147483647)/2147483647;
  for(let i=0;i<64;i++){
    const k=2+Math.pow(R(),1.6)*26, a=R()*6.283, kx=Math.round(k*Math.cos(a)), ky=Math.round(k*Math.sin(a));
    const m=Math.hypot(kx,ky)||1; W.push([kx,ky,R()*6.283,1/Math.pow(m,1.15)]);
  }
  for(const [kx,ky,p,a] of W) for(let y=0;y<n;y++) for(let x=0;x<n;x++) h[y*n+x]+=a*Math.sin((kx*x+ky*y)*6.28318/n+p);
  let lo=1e9,hi=-1e9; for(const v of h){ if(v<lo)lo=v; if(v>hi)hi=v; }
  const px=new Uint8Array(n*n*4), g=(x,y)=>h[((y+n)%n)*n+((x+n)%n)];
  for(let y=0;y<n;y++) for(let x=0;x<n;x++){
    const dx=(g(x+1,y)-g(x-1,y))*2.6, dy=(g(x,y+1)-g(x,y-1))*2.6, l=1/Math.sqrt(dx*dx+dy*dy+1), i=(y*n+x)*4;
    px[i]=127.5-127.5*dx*l; px[i+1]=127.5-127.5*dy*l; px[i+2]=127.5+127.5*l; px[i+3]=255*(g(x,y)-lo)/(hi-lo);
  }
  const t=new THREE.DataTexture(px,n,n,THREE.RGBAFormat);
  t.wrapS=t.wrapT=THREE.RepeatWrapping; t.magFilter=THREE.LinearFilter; t.minFilter=THREE.LinearMipmapLinearFilter;
  t.generateMipmaps=true; t.anisotropy=8; t.needsUpdate=true; return t;
}
function canvasTex(w,h,draw,srgb){
  const c=document.createElement('canvas'); c.width=w; c.height=h; draw(c.getContext('2d'),w,h);
  const t=new THREE.CanvasTexture(c); t.anisotropy=8; if(srgb) t.encoding=THREE.sRGBEncoding; return t;
}

/* ---------- shared by every model ---------- */
const C={dayTop:lin(0x2f6ea8),dayHor:lin(0xb4cfdd),dusk:lin(0xf2a066),nTop:lin(0x050a18),nHor:lin(0x101d33),stTop:lin(0x4c5861),stHor:lin(0x86929a),oDeep:lin(0x0c3a47),oSt:lin(0x24464a),oN:lin(0x030b12),oSh:lin(0x3f8a86),white:lin(0xffffff),warm:lin(0xffb070)};
const tmp=new THREE.Color();
const skyUniforms=noise=>({uTop:{value:new THREE.Color()},uHor:{value:new THREE.Color()},uSunDir:{value:new V3(0,1,0)},uSunCol:{value:new THREE.Color()},
  uCloudCol:{value:new THREE.Color()},uCloud:{value:.4},uT:{value:0},uNight:{value:0},uNoise:{value:noise}});
function daylight({U,sun,hemi,scene,renderer,dayT,surge,t,fog,az,aim}){
  const a=dayT*Math.PI*2, sh=Math.sin(a), day=smooth(-.06,.34,sh), night=smooth(.04,-.22,sh), low=clamp01(1-Math.abs(sh)*2.6), storm=surge*.92, moonlit=night>.6;
  const sd=U.uSunDir.value.set(az[0],Math.max(Math.max(sh,-.12)*.92,.02),Math.cos(a)*az[1]); if(az[2]) sd.set(Math.cos(a)*az[1],sd.y,az[0]); sd.normalize();
  sun.position.copy(sd).multiplyScalar(1200); if(moonlit) sun.position.set(500,900,-700); sun.position.x+=aim[0]; sun.position.z+=aim[2]; sun.target.position.set(...aim);
  sun.color.copy(C.white).lerp(C.warm,low*.85); sun.intensity=(day*3.7*(1-storm*.80)+(moonlit?night*.22:0)); if(moonlit) sun.color.setRGB(.55,.7,1);
  U.uTop.value.copy(C.nTop).lerp(C.dayTop,day).lerp(tmp.copy(C.stTop).multiplyScalar(.10+.90*day),storm);
  U.uHor.value.copy(C.nHor).lerp(C.dayHor,day).lerp(C.dusk,low*Math.pow(1-night,2.2)*.62*(1-storm)).lerp(tmp.copy(C.stHor).multiplyScalar(.06+.84*day),storm);
  U.uSunCol.value.copy(sun.color).multiplyScalar(day*1.15*(1-storm*.93)); if(moonlit) U.uSunCol.value.setRGB(0,0,0);
  U.uCloud.value=.40+storm*.95; U.uCloudCol.value.setRGB(1,1,1).lerp(C.warm,low*.55).multiplyScalar((.035+.88*day)*(1-storm*.64)); U.uNight.value=night; U.uT.value=t;
  hemi.color.copy(U.uTop.value).lerp(U.uHor.value,.6); hemi.groundColor.setRGB(.16,.17,.13).multiplyScalar(.15+day); hemi.intensity=.62+storm*.50;
  scene.fog.color.copy(U.uHor.value).lerp(U.uTop.value,.12); scene.fog.density=fog*(1+storm*.9);
  renderer.toneMappingExposure=.92-storm*.06+night*1.1;
  return {day,night,low,storm,lamps:clamp01(night*1.2+low*.35+storm*.25)};
}
function tintWater(w,o,rough){ const u=w.material.uniforms; u.uDeep.value.copy(C.oDeep).lerp(C.oSt,o.storm*rough).lerp(C.oN,o.night*.9); u.uShal.value.copy(C.oSh).lerp(C.oSt,o.storm*.6*rough).multiplyScalar((Math.pow(1-o.night,2.2)*.97+.03)*(1-.6*o.low)); }
function makeSky(U){
  const sky=new THREE.Mesh(new THREE.SphereGeometry(9000,48,24), new THREE.ShaderMaterial({side:THREE.BackSide,depthWrite:false,uniforms:U,
    vertexShader:'varying vec3 vD; void main(){ vD=position; gl_Position=projectionMatrix*modelViewMatrix*vec4(position,1.); }',
    fragmentShader:SKY+`varying vec3 vD; float h1(vec2 p){return fract(sin(dot(p,vec2(12.9898,78.233)))*43758.5453);}
      void main(){ vec3 d=normalize(vD); vec3 c=skyCol(d,1.);
        if(uNight>.02&&d.y>0.){ vec2 q=vec2(atan(d.z,d.x)*cos(asin(d.y)*.7),asin(d.y))*210., g=floor(q); float s=h1(g); vec2 o=fract(q)-.5-.3*(vec2(h1(g+1.),h1(g+2.))-.5); c+=uNight*step(.982,s)*smoothstep(.17,.03,length(o))*(.15+.85*pow(h1(g+3.),3.))*(1.-smoothstep(.3,.8,uCloud))*1.2; }
        gl_FragColor=vec4(c,1.);
        #include <tonemapping_fragment>
        #include <encodings_fragment>
      }`})); sky.frustumCulled=false; sky.renderOrder=-10; return sky;

}
function landDetail(m,noise,a,b,k){ [a,b]=[a.toFixed(3),b.toFixed(3)];
    m.onBeforeCompile=s=>{
      s.uniforms.uNoise={value:noise};
      s.vertexShader=s.vertexShader.replace('#include <common>','#include <common>\nvarying vec3 vGW; varying vec3 vGN;')
        .replace('#include <begin_vertex>','#include <begin_vertex>\nvGW=position; vGN=normal;');
      s.fragmentShader=s.fragmentShader.replace('#include <common>','#include <common>\nvarying vec3 vGW; varying vec3 vGN; uniform sampler2D uNoise;')
        .replace('#include <map_fragment>',`#include <map_fragment>
          float gd=length(cameraPosition-vGW)*${k.toFixed(2)}, nr=1.-smoothstep(250.,1100.,gd);
          float a1=texture2D(uNoise,mat2(.83,.56,-.56,.83)*vGW.xz*.0173).a*.6+texture2D(uNoise,vGW.xz*.0071+.4).a*.4, a2=texture2D(uNoise,mat2(.31,.95,-.95,.31)*vGW.xz*.067).a*.5+texture2D(uNoise,mat2(.77,-.64,.64,.77)*vGW.xz*.151+.3).a*.5;
          float st=1.-normalize(vGN).y;
          vec3 gw=abs(normalize(vGN)); vec2 ca=vGW.zy*vec2(.030,.055), cb=vGW.xy*vec2(.030,.055); float wx=gw.x/(gw.x+gw.z+.001); float bands=mix(texture2D(uNoise,cb).a,texture2D(uNoise,ca).a,wx)*.6+mix(texture2D(uNoise,cb*3.3+.2).a,texture2D(uNoise,ca*3.3+.2).a,wx)*.4;
          diffuseColor.rgb=pow(diffuseColor.rgb,vec3(1.12))*vec3(.84,.79,.82); diffuseColor.rgb*=mix(1.,.30+1.4*(a1*.6+a2*.4),.4+.6*nr);
          vec3 rock=mix(vec3(.042,.028,.022),vec3(.225,.150,.105),clamp(bands*1.7-.42,0.,1.));
          diffuseColor.rgb=mix(diffuseColor.rgb,rock,smoothstep(${a},${b},st+(a2-.5)*.14));
          float wet=smoothstep(1.4,.2,vGW.y); diffuseColor.rgb*=1.-.45*wet;`)
        .replace('#include <normal_fragment_maps>',`#include <normal_fragment_maps>
          vec3 dn=(texture2D(uNoise,mat2(.83,.56,-.56,.83)*vGW.xz*.031).xyz*2.-1.)*.30*nr+(texture2D(uNoise,mat2(.31,.95,-.95,.31)*vGW.xz*.127+.2).xyz*2.-1.)*.20*nr;
          normal=normalize(normal+(viewMatrix*vec4(dn.x,0.,dn.y,0.)).xyz);`);
    };
}
function windows(m,glow){
  m.onBeforeCompile=s=>{ s.uniforms.uGlow=glow;
    s.vertexShader=s.vertexShader.replace('#include <common>','#include <common>\nvarying vec3 vGW; varying vec3 vGN;')
      .replace('#include <begin_vertex>','#include <begin_vertex>\nvGW=(instanceMatrix*vec4(position,1.)).xyz; vGN=normalize(mat3(instanceMatrix)*normal);');
    s.fragmentShader=s.fragmentShader.replace('#include <common>','#include <common>\nvarying vec3 vGW; varying vec3 vGN; uniform float uGlow;\nfloat gh(vec3 p){return fract(sin(dot(p,vec3(12.98,78.23,37.7)))*43758.5);}')
      .replace('#include <map_fragment>',`#include <map_fragment>
        float side=1.-step(.5,abs(vGN.y)); vec3 wc=vec3(floor(vGW.x*1.1),floor(vGW.y*1.15),floor(vGW.z*1.1));
        vec2 wf=vec2(fract((abs(vGN.x)>.5?vGW.z:vGW.x)*1.1),fract(vGW.y*1.15));
        float win=side*step(.22,wf.x)*step(wf.x,.78)*step(.28,wf.y)*step(wf.y,.8)*(1.-smoothstep(260.,900.,length(cameraPosition-vGW)));
        diffuseColor.rgb*=1.-.45*win;`)
      .replace('#include <emissivemap_fragment>',`#include <emissivemap_fragment>
        float lit=side*step(.52,gh(wc)); totalEmissiveRadiance+=vec3(1.,.66,.32)*uGlow*lit*(.35+win*1.3);`);
  };
}
  function makeWater(scene,side,{U,glsl,geo,htex,RT,texM,ds=1,hr=15}){
    const m=new THREE.ShaderMaterial({transparent:true,fog:true,uniforms:Object.assign({},U,THREE.UniformsUtils.clone(THREE.UniformsLib.fog),{
      uSide:{value:side},uAmp:{value:.2},uStorm:{value:0},uDeep:{value:new THREE.Color()},uShal:{value:new THREE.Color()},uLevel:{value:0},uClosed:{value:0},uHead:{value:0},uH:{value:htex},uDS:{value:ds},uHR:{value:hr},
      uRefl:{value:RT?RT.texture:null},uTexM:{value:texM},uHasR:{value:RT?1:0}}),
      vertexShader:`uniform float uT,uAmp; varying vec3 vW; varying vec2 vU; varying vec4 vR; uniform mat4 uTexM; varying float vCrest;
        #include <fog_pars_vertex>
        void main(){ vec3 p=position; vU=uv; float f=1.-smoothstep(500.,1500.,length(p.xz)), h=0.;
          h+=sin(dot(p.xz,vec2(.021,.058))-uT*1.0)*.55; h+=sin(dot(p.xz,vec2(-.047,.083))-uT*1.37+1.)*.32; h+=sin(dot(p.xz,vec2(.13,.10))-uT*1.9+2.)*.16; h+=sin(dot(p.xz,vec2(-.09,.21))-uT*2.3)*.12;
          vCrest=h; p.y+=h*uAmp*f; vec4 w=modelMatrix*vec4(p,1.); vW=w.xyz; vR=uTexM*w; vec4 mvPosition=viewMatrix*w; gl_Position=projectionMatrix*mvPosition;
          #include <fog_vertex>
        }`,
      fragmentShader:SKY+`uniform float uDS,uHR,uSide,uAmp,uStorm,uLevel,uClosed,uHead,uHasR; uniform vec3 uDeep,uShal; uniform sampler2D uH,uRefl; varying vec3 vW; varying vec2 vU; varying vec4 vR; varying float vCrest;
        #include <common>
        #include <fog_pars_fragment>
        ${glsl}
        void main(){
          float bd=barrier(vW.xz); if(bd*uSide<0.) discard;
          vec3 tv=cameraPosition-vW; float dist=length(tv); vec3 V=tv/dist; vec2 p=vW.xz;
          vec4 a=texture2D(uNoise,p*.0125+vec2(.006,-.017)*uT), b=texture2D(uNoise,p*.031+vec2(-.021,-.026)*uT+.3), c=texture2D(uNoise,p*.083+vec2(.05,-.055)*uT+.7), e=texture2D(uNoise,p*.0031+vec2(.001,-.003)*uT);
          float near=1./(1.+dist*.0022), far=1.-near;
          vec2 g=(a.xy*2.-1.)*.34+(b.xy*2.-1.)*.36*near+(c.xy*2.-1.)*.40*near*near+(e.xy*2.-1.)*.16;
          g*=.42+uStorm*.75; vec3 n=normalize(vec3(g.x,1.+dist*.0004,g.y));
          float nv=max(dot(n,V),0.02), F=.02+.98*pow(1.-nv,5.); F*=1.-.35*far*(1.-V.y);
          vec3 R=reflect(-V,n); R.y=abs(R.y)+.02; R=normalize(R); vec3 sk=skyCol(R,0.);
          if(uHasR>.5){ vec2 ru=vR.xy/vR.w+g*vec2(.030,.085)*(.30+near)*(1.+uStorm); vec3 rr=(texture2D(uRefl,clamp(ru,.002,.998)).rgb*2.+texture2D(uRefl,clamp(ru+vec2(.0008,.0042),.002,.998)).rgb+texture2D(uRefl,clamp(ru-vec2(.0008,.0042),.002,.998)).rgb)*.25; sk=mix(sk,rr,.88*(1.-smoothstep(900.,2600.,dist))); }
          float gr=texture2D(uH,vU).r*uHR*2.-uHR, dep=(uLevel-gr)*uDS, sh=smoothstep(9.,0.,dep);
          float up=.5+.5*uSunDir.y; vec3 body=mix(uDeep,uShal,sh*.8+.10*a.a+clamp(vCrest*uAmp*.30,0.,.3)); body*=.55+.6*up;
          vec3 col=mix(body,sk,F);
          vec3 Hh=normalize(V+uSunDir); float sp=pow(max(dot(n,Hh),0.),mix(900.,220.,far)); col+=uSunCol*sp*(5.*near+1.6)*step(0.,uSunDir.y);
          // white water: surf on the shore, whitecaps in a storm, and the sea piling up on the gates
          float t1=b.a*.6+c.a*.4, foam=0.;
          foam=max(foam,smoothstep(.55,.0,abs(dep-.35-.5*sin(uT*.7+a.a*9.)*(.4+uStorm)))*smoothstep(.36,.62,t1));
          vec4 w1=texture2D(uNoise,vec2(p.x*.052+p.y*.012,p.y*.021)+vec2(.012,-.045)*uT), w2=texture2D(uNoise,p*.19+vec2(.03,-.06)*uT);
          float cap=w1.a*.62+w2.a*.38+(e.a-.5)*.16+vCrest*.035;
          float fine=texture2D(uNoise,p*.47+vec2(.02,-.05)*uT).a*.6+texture2D(uNoise,p*.9+.4).a*.4;
          foam=max(foam,smoothstep(.70-uStorm*.085,.84-uStorm*.05,cap)*smoothstep(.34,.62,fine+(cap-.66)*1.2)*uStorm*(.6+.4*near));
          foam=max(foam,smoothstep(.55,.78,w1.a+(e.a-.5)*.3)*smoothstep(.35,.75,w2.a)*uStorm*.20*near);
          float gd=abs(bd), k=uClosed*(uSide>0.?clamp(uHead*.42,0.,1.):.12);
          foam=max(foam,k*smoothstep(34.,0.,gd)*smoothstep(.60-.50*smoothstep(20.,1.,gd),.80-.42*smoothstep(15.,1.,gd),t1+.10*sin(gd*.45-uT*2.2)));
          vec3 fc=(uHor*.55+uSunCol*.16+uCloudCol*.25); col=mix(col,fc,clamp(foam,0.,1.)*.88);
          gl_FragColor=vec4(col,mix(.72,1.,smoothstep(.0,1.6,dep)));
          #include <tonemapping_fragment>
          #include <encodings_fragment>
        }`});
    m.uniforms.uTexM.value=texM; Object.keys(U).forEach(k=>m.uniforms[k]=U[k]);
    const w=new THREE.Mesh(geo,m); w.frustumCulled=false; w.renderOrder=1; scene.add(w); return w;
  }
function makeMirror({renderer,scene,camera,RT,texM,waters,hide,sky}){
  const mcam=new THREE.PerspectiveCamera(); return (function(){ const pl=new THREE.Plane(), cp=new THREE.Vector4(), qv=new THREE.Vector4(), tgt=new V3(), dir=new V3();
    return function(level){
      camera.updateMatrixWorld(); const cw=new V3().setFromMatrixPosition(camera.matrixWorld); if(cw.y<level) return;
      dir.set(0,0,-1).applyQuaternion(camera.quaternion); tgt.copy(cw).add(dir); mcam.position.set(cw.x,2*level-cw.y,cw.z); mcam.up.set(0,1,0).applyQuaternion(camera.quaternion); mcam.up.y*=-1; mcam.up.negate();
      mcam.up.set(0,1,0); mcam.lookAt(tgt.x,2*level-tgt.y,tgt.z); mcam.far=camera.far; mcam.updateMatrixWorld(); mcam.projectionMatrix.copy(camera.projectionMatrix);
      texM.set(.5,0,0,.5, 0,.5,0,.5, 0,0,.5,.5, 0,0,0,1).multiply(mcam.projectionMatrix).multiply(mcam.matrixWorldInverse.copy(mcam.matrixWorld).invert());
      pl.setFromNormalAndCoplanarPoint(new V3(0,1,0),new V3(0,level-.15,0)).applyMatrix4(mcam.matrixWorldInverse); cp.set(pl.normal.x,pl.normal.y,pl.normal.z,pl.constant);
      const P=mcam.projectionMatrix; qv.x=(Math.sign(cp.x)+P.elements[8])/P.elements[0]; qv.y=(Math.sign(cp.y)+P.elements[9])/P.elements[5]; qv.z=-1; qv.w=(1+P.elements[10])/P.elements[14];
      cp.multiplyScalar(2/cp.dot(qv)); P.elements[2]=cp.x; P.elements[6]=cp.y; P.elements[10]=cp.z+1; P.elements[14]=cp.w;
      const tm=renderer.toneMapping, nu=renderer.shadowMap.needsUpdate; renderer.shadowMap.needsUpdate=false; const vis=hide.map(o=>o.visible); waters.forEach(w=>w.visible=false); hide.forEach(o=>o.visible=false); sky.position.copy(mcam.position);
      renderer.toneMapping=THREE.NoToneMapping; renderer.setRenderTarget(RT); renderer.clear(); renderer.render(scene,mcam); renderer.setRenderTarget(null);
      renderer.toneMapping=tm; renderer.shadowMap.needsUpdate=nu; waters.forEach(w=>w.visible=true); hide.forEach((o,i)=>o.visible=vis[i]);
    }; })();
}
const mirrorTarget=()=>new THREE.WebGLRenderTarget(1024,576,{minFilter:THREE.LinearFilter,magFilter:THREE.LinearFilter,encoding:THREE.LinearEncoding,type:THREE.HalfFloatType});
const img = src=>new Promise((ok,no)=>{ const i=new Image(); i.onload=()=>ok(i); i.onerror=no; i.src=src; });
const i16 = b=>{ const s=atob(b), a=new Uint8Array(s.length); for(let i=0;i<s.length;i++) a[i]=s.charCodeAt(i); return new Int16Array(a.buffer); };

/* The map is stored on a grid that is fine near the bridge and coarse far away. */
const EDGE=D.R-20;
const warp = u=>D.a*u+(EDGE-D.a)*Math.sign(u)*Math.pow(Math.abs(u),D.p);
function unwarp(x){ let lo=-1,hi=1; for(let i=0;i<22;i++){ const m=(lo+hi)/2; if(warp(m)<x) lo=m; else hi=m; } return (lo+hi)/2; }

function mergeBoxes(list){           // [w,h,d,x,y,z,color,(rotZ)] -> one mesh geometry with vertex colours
  const P=[],N=[],C=[],I=[]; let base=0; const m=new THREE.Matrix4(), e=new THREE.Euler();
  list.forEach(([w,h,d,x,y,z,c,rz,ry])=>{
    const g=new THREE.BoxGeometry(w,h,d); m.makeRotationFromEuler(e.set(0,ry||0,rz||0)); m.setPosition(x,y,z); g.applyMatrix4(m);
    const k=lin(c); P.push(...g.attributes.position.array); N.push(...g.attributes.normal.array);
    for(let i=0;i<24;i++) C.push(k.r,k.g,k.b); for(const i of g.index.array) I.push(i+base); base+=24;
  });
  const g=new THREE.BufferGeometry();
  g.setAttribute('position',new THREE.Float32BufferAttribute(P,3)); g.setAttribute('normal',new THREE.Float32BufferAttribute(N,3));
  g.setAttribute('color',new THREE.Float32BufferAttribute(C,3)); g.setIndex(I); return g;
}

async function start(cfg){
  const EMBED=q.has('embed'), $=id=>document.getElementById(id);
  if(EMBED) document.body.classList.add('embed'); if(q.has('inline')) document.body.classList.add('inline');
  const stage=$('stage'), stageW=()=>stage.clientWidth||1, stageH=()=>stage.clientHeight||1;
  const [hi,ci]=await Promise.all([img(D.h),img(D.c)]);

  // ---------- height lookup ----------
  const K=D.K, hc=document.createElement('canvas'); hc.width=hc.height=K;
  const hx=hc.getContext('2d'); hx.drawImage(hi,0,0); const hp=hx.getImageData(0,0,K,K).data, HM=new Float32Array(K*K);
  for(let i=0;i<K*K;i++) HM[i]=(hp[i*4]*256+hp[i*4+1])*D.hq+D.h0;
  function hAt(u,v){                                    // u along x (rows), v along z (columns)
    const r=(clamp01((u+1)/2))*(K-1.001), c=(clamp01((v+1)/2))*(K-1.001), a=r|0, b=c|0, f=r-a, g=c-b, k=a*K+b;
    return (HM[k]*(1-g)+HM[k+1]*g)*(1-f)+(HM[k+K]*(1-g)+HM[k+K+1]*g)*f;
  }
  const shape = cfg.carve || ((x,z,h)=>h);
  const groundHeight=(x,z)=>shape(x,z,hAt(unwarp(x),unwarp(z)));

  // ---------- renderer ----------
  const scene=new THREE.Scene(); scene.fog=new THREE.FogExp2(0xffffff,.0003);
  const renderer=new THREE.WebGLRenderer({antialias:true,powerPreference:'high-performance'});
  renderer.setPixelRatio(Math.min(devicePixelRatio||1, LITE?1.5:2)); renderer.setSize(stageW(),stageH());
  renderer.outputEncoding=THREE.sRGBEncoding; renderer.toneMapping=THREE.ACESFilmicToneMapping;
  renderer.shadowMap.enabled=true; renderer.shadowMap.type=THREE.PCFSoftShadowMap;
  stage.appendChild(renderer.domElement);
  const camera=new THREE.PerspectiveCamera(50,1,1,14000);
  function fitFov(){
    const aspect=stageW()/stageH(), lo=THREE.MathUtils.degToRad(66), up=THREE.MathUtils.degToRad(84);
    let h=2*Math.atan(Math.tan(THREE.MathUtils.degToRad(44)/2)*aspect); h=Math.min(Math.max(h,lo),up);
    camera.fov=THREE.MathUtils.radToDeg(2*Math.atan(Math.tan(h/2)/aspect)); camera.aspect=aspect; camera.updateProjectionMatrix();
  }
  const noise=waveTexture();
  const U=skyUniforms(noise);

  // ---------- light and sky ----------
  const hemi=new THREE.HemisphereLight(0xffffff,0xffffff,1); scene.add(hemi);
  const sun=new THREE.DirectionalLight(0xffffff,1); sun.castShadow=true;
  Object.assign(sun.shadow.camera,{left:-430,right:430,top:430,bottom:-430,near:100,far:2600});
  sun.shadow.mapSize.set(LITE?1024:4096,LITE?1024:4096); sun.shadow.bias=-.0006; sun.shadow.normalBias=1.2; scene.add(sun,sun.target);
  const sky=makeSky(U); scene.add(sky);

  // ---------- land ----------
  (function(){
    const n=LITE?230:400, pos=new Float32Array(n*n*3), nor=new Float32Array(n*n*3), uv=new Float32Array(n*n*2), idx=new Uint32Array((n-1)*(n-1)*6);
    const X=[], H=new Float32Array(n*n); for(let i=0;i<n;i++) X.push(warp(i/(n-1)*2-1));
    for(let i=0;i<n;i++) for(let j=0;j<n;j++){ const k=i*n+j; H[k]=shape(X[i],X[j],hAt(i/(n-1)*2-1,j/(n-1)*2-1));
      pos[k*3]=X[i]; pos[k*3+1]=H[k]; pos[k*3+2]=X[j]; uv[k*2]=j/(n-1); uv[k*2+1]=i/(n-1); }
    const v=new V3();
    for(let i=0;i<n;i++) for(let j=0;j<n;j++){ const a=Math.max(i-1,0),b=Math.min(i+1,n-1),c=Math.max(j-1,0),d=Math.min(j+1,n-1),k=(i*n+j)*3;
      v.set(-(H[b*n+j]-H[a*n+j])/(X[b]-X[a]),1,-(H[i*n+d]-H[i*n+c])/(X[d]-X[c])).normalize(); nor[k]=v.x;nor[k+1]=v.y;nor[k+2]=v.z; }
    let t=0; for(let i=0;i<n-1;i++) for(let j=0;j<n-1;j++){ const k=i*n+j; idx[t++]=k;idx[t++]=k+1;idx[t++]=k+n; idx[t++]=k+1;idx[t++]=k+n+1;idx[t++]=k+n; }
    const g=new THREE.BufferGeometry(); g.setAttribute('position',new THREE.BufferAttribute(pos,3)); g.setAttribute('normal',new THREE.BufferAttribute(nor,3));
    g.setAttribute('uv',new THREE.BufferAttribute(uv,2)); g.setIndex(new THREE.BufferAttribute(idx,1));
    const map=new THREE.Texture(ci); map.flipY=false; map.encoding=THREE.sRGBEncoding; map.anisotropy=8; map.needsUpdate=true;
    const m=new THREE.MeshStandardMaterial({map,roughness:.96,metalness:0});
    landDetail(m,noise,.17,.36,1);
    const land=new THREE.Mesh(g,m); land.receiveShadow=true; land.castShadow=true; land.frustumCulled=false; scene.add(land);
  })();

  // ---------- city and trees ----------
  let trees=null;
  const std=(o)=>new THREE.MeshStandardMaterial(Object.assign({roughness:.8,metalness:0},o));
  const cityGlow={value:0}, cityMat=std({color:lin(0xaeaaa1),roughness:.85}); windows(cityMat,cityGlow);
  (function(){
    const b=i16(D.b), n=b.length/6, box=new THREE.BoxGeometry(1,1,1); box.translate(0,.5,0);
    const m=new THREE.InstancedMesh(box,cityMat,n), M=new THREE.Matrix4(), Q=new THREE.Quaternion(), s=new V3(), p=new V3(), c=new THREE.Color(), Y=new V3(0,1,0);
    const pal=[0xd8d2c6,0xc4b8a6,0xb9c0c0,0xcdb9a6,0xaaa196,0xc6cbc8,0x9a948b];
    for(let i=0;i<n;i++){ const [x,z,y,h,w,d]=[b[i*6]/8,b[i*6+1]/8,b[i*6+2]/40,b[i*6+3]/40,b[i*6+4]/40,b[i*6+5]/40];
      const gone=cfg.carve && Math.abs(groundHeight(x,z)-y)>3; Q.setFromAxisAngle(Y,-.17);
      m.setMatrixAt(i,M.compose(p.set(x,y-.6,z),Q,s.set(gone?.001:w,gone?.001:h+.6,gone?.001:d)));
      m.setColorAt(i,h>9?c.copy(lin([0x8fa3ad,0xaab4b8,0xc9c4b8,0x7d8d96][i%4])):c.copy(lin(pal[i%7]))); }
    m.castShadow=m.receiveShadow=true; m.frustumCulled=false; scene.add(m);
    const t=i16(D.t), nt=Math.floor(t.length/4/(LITE?3:1.35)), g=new THREE.IcosahedronGeometry(1,1), gp=g.attributes.position;
    for(let i=0;i<gp.count;i++){ const x=gp.getX(i),y=gp.getY(i),z=gp.getZ(i),r=.82+.3*Math.sin(x*5.1+z*3.7)*Math.cos(y*4.3+x*2.); gp.setXYZ(i,x*r*.62,(y*.62+.5)*r,z*r*.62); }
    g.computeVertexNormals();
    const tm=new THREE.InstancedMesh(g,std({color:0xffffff,roughness:1}),nt);
    for(let i=0;i<nt;i++){ const [x,z,y,h]=[t[i*4]/8,t[i*4+1]/8,t[i*4+2]/40,t[i*4+3]/40], gone=cfg.carve&&Math.abs(groundHeight(x,z)-y)>3; Q.setFromAxisAngle(Y,i);
      tm.setMatrixAt(i,M.compose(p.set(x,y-.25,z),Q,s.set(gone?0:h*1.05,gone?0:h,gone?0:h*1.05))); tm.setColorAt(i,c.copy(lin(0x39492e)).multiplyScalar(.7+.7*((i*.618)%1))); }
    tm.castShadow=!LITE; tm.receiveShadow=true; tm.frustumCulled=false; scene.add(tm); trees=tm;
  })();

  // ---------- the bridge, in true proportion ----------
  const TX=140, DY=14.6, TOP=49.6, END=215, ORANGE=0xa23526, bridge=new THREE.Group(); scene.add(bridge);
  const orange=std({color:lin(ORANGE),roughness:.55}), concrete=std({color:lin(0xb7b1a4),roughness:.95});
  const cableY=x=>{ const a=Math.abs(x); if(a<=TX) return DY+1.6+(TOP-DY-1.6)*Math.pow(x/TX,2); const t=(END-a)/(END-TX); return DY+.6+(TOP-DY-.6)*(t*t*.72+t*.28); };
  (function(){
    const parts=[], add=(...a)=>parts.push(a);
    [-TX,TX].forEach(x=>{
      [[-3,DY-1,3.3,3.6],[DY-1,24.5,2.9,3.1],[24.5,34,2.55,2.7],[34,42.5,2.2,2.35],[42.5,TOP,1.85,2.0]].forEach(([a,b,w,d])=>[-3.35,3.35].forEach(z=>{
        add(w,b-a,d,x,(a+b)/2,z,ORANGE); add(w*.55,b-a,d+.34,x,(a+b)/2,z,0x8f2d20); add(w+.34,b-a,d*.55,x,(a+b)/2,z,0x8f2d20); }));
      [[24.2,2.0],[33.7,1.8],[42.2,1.6],[TOP-.7,1.5]].forEach(([y,h])=>{ add(1.7,h,6.7,x,y,0,ORANGE); add(2.1,h*.35,5.2,x,y-h*.62,0,0x8f2d20); });
      add(1.8,1.3,6.7,x,DY-2.4,0,ORANGE);
      [[1.2,DY-3]].forEach(([a,b])=>{ const L=Math.hypot(b-a,4.6), an=Math.atan2(4.6,b-a); [1,-1].forEach(s=>{ const g=[.7,L,.7,x,(a+b)/2,0,ORANGE,0,0]; parts.push(Object.assign(g,{rx:s*an})); }); });
      [-3.35,3.35].forEach(z=>add(2.2,.7,2.4,x,TOP+.3,z,0x8f2d20));
    });
    add(2*END+76,.5,6.1,0,DY,0,0x8f2d20);
    [[-END,1],[END,-1]].forEach(([x])=>[-3.9,3.9].forEach(z=>{ add(4.6,DY+5,2.6,x,DY/2+.6,z,0x9a9488); add(3.4,1.4,2,x,DY+3.6,z,0xa39d91); }));
    const g=mergeBoxes(parts.filter(p=>!p.rx)); const m=new THREE.Mesh(g,std({vertexColors:true,roughness:.55})); m.castShadow=m.receiveShadow=true; bridge.add(m);
    parts.filter(p=>p.rx).forEach(([w,h,d,x,y,z,,,],i)=>{ const b=new THREE.Mesh(new THREE.BoxGeometry(w,h,d),orange); b.position.set(x,y,z); b.rotation.x=parts.filter(p=>p.rx)[i].rx; b.castShadow=true; bridge.add(b); });
    const road=new THREE.Mesh(new THREE.BoxGeometry(2*END+76,.12,5.1), std({map:canvasTex(64,128,(c,w,h)=>{ c.fillStyle='#4a4f52'; c.fillRect(0,0,w,h); c.fillStyle='#c9b458'; c.fillRect(0,62,w,3);
      c.fillStyle='#b9bdbd'; [22,42,84,104].forEach(y=>c.fillRect(0,y,34,2)); },true)})); road.material.map.wrapS=THREE.RepeatWrapping; road.material.map.repeat.set(90,1); road.position.y=DY+.32; road.receiveShadow=true; bridge.add(road);
    // stiffening truss: real holes, so light comes through
    const tt=canvasTex(128,64,(c,w,h)=>{ c.clearRect(0,0,w,h); c.strokeStyle='#fff'; c.lineWidth=9; c.strokeRect(-20,4,w+40,h-8); c.lineWidth=6; c.beginPath(); c.moveTo(0,h);c.lineTo(w/2,0);c.lineTo(w,h);c.moveTo(w/2,0);c.lineTo(w/2,h);c.moveTo(0,0);c.lineTo(0,h);c.stroke(); });
    tt.wrapS=THREE.RepeatWrapping; tt.repeat.set((2*END+76)/3.4,1);
    [-3,3].forEach(z=>{ const t=new THREE.Mesh(new THREE.PlaneGeometry(2*END+76,1.75), std({color:lin(ORANGE),alphaMap:tt,alphaTest:.4,side:THREE.DoubleSide,roughness:.6})); t.position.set(0,DY-1.05,z); t.castShadow=true; bridge.add(t);
      const r=new THREE.Mesh(new THREE.BoxGeometry(2*END+76,.55,.09),orange); r.position.set(0,DY+.6,z*1.02); bridge.add(r);
      const low=new THREE.Mesh(new THREE.BoxGeometry(2*END+76,.24,.3),orange); low.position.set(0,DY-1.9,z); low.castShadow=true; bridge.add(low); });
    const hang=[];
    [-3.35,3.35].forEach(z=>{ const pts=[]; for(let x=-END;x<=END;x+=5) pts.push(new V3(x,cableY(x),z));
      const c=new THREE.Mesh(new THREE.TubeGeometry(new THREE.CatmullRomCurve3(pts),220,.27,7),orange); c.castShadow=true; bridge.add(c);
      for(let x=-END+4;x<=END-4;x+=3.3){ if(Math.abs(Math.abs(x)-TX)<2.4) continue; const h=cableY(x)-DY-.4; if(h>.5) hang.push([x,h,z]); } });
    const hg=new THREE.InstancedMesh(new THREE.BoxGeometry(.13,1,.13),orange,hang.length), M=new THREE.Matrix4();
    hang.forEach(([x,h,z],i)=>{ M.makeScale(1,h,1); M.setPosition(x,DY+.4+h/2,z); hg.setMatrixAt(i,M); }); hg.frustumCulled=false; bridge.add(hg);
    // south pier and its oval fender, north pier, Fort Point
    const f=new THREE.Mesh(new THREE.CylinderGeometry(9,9.6,7,40,1),concrete); f.scale.set(.75,1,1.2); f.position.set(-TX,-1.6,0); f.castShadow=f.receiveShadow=true; bridge.add(f);
    const n=new THREE.Mesh(new THREE.BoxGeometry(9,6,14),concrete); n.position.set(TX,-.6,0); n.castShadow=n.receiveShadow=true; bridge.add(n);
    const fp=new THREE.Mesh(mergeBoxes([[13,3.4,9,-227,2.6,6,0x9a6a50],[8.5,.4,5,-227,4.0,6,0x6f6a60],[1.2,2,1.2,-227,5.4,6,0xe8e4da]]),std({vertexColors:true})); fp.castShadow=fp.receiveShadow=true; bridge.add(fp);
  })();
  const glowTex=canvasTex(64,64,(c)=>{ const g=c.createRadialGradient(32,32,0,32,32,32); g.addColorStop(0,'rgba(255,255,255,1)'); g.addColorStop(.25,'rgba(255,255,255,.45)'); g.addColorStop(1,'rgba(255,255,255,0)'); c.fillStyle=g; c.fillRect(0,0,64,64); });
  const pts=(arr,color,size)=>{ const g=new THREE.BufferGeometry(); g.setAttribute('position',new THREE.Float32BufferAttribute(arr,3));
    const m=new THREE.PointsMaterial({color,size,map:glowTex,transparent:true,opacity:0,depthWrite:false,blending:THREE.AdditiveBlending}); const p=new THREE.Points(g,m); p.frustumCulled=false; scene.add(p); return m; };
  const L1=[],L2=[]; for(let x=-245;x<=245;x+=9) [-2.8,2.8].forEach(z=>L1.push(x,DY+2,z)); [-TX,TX].forEach(x=>L2.push(x,TOP+1.6,0));
  const lampMat=pts(L1,0xffa850,9), beaconMat=pts(L2,0xff2a18,15);

  // ---------- cars ----------
  const cars=[], NC=54, carMesh=new THREE.InstancedMesh(mergeBoxes([[1.35,.36,.6,0,.18,0,0xffffff],[.7,.28,.54,-.06,.46,0,0x39424a]]),std({vertexColors:true,roughness:.4}),NC); carMesh.frustumCulled=false; bridge.add(carMesh);
  for(let i=0;i<NC;i++){ const dir=i%2?1:-1; cars.push({x:-250+Math.random()*500,z:dir*(.65+(i%3)*.75),v:dir*(6+Math.random()*2.5)}); carMesh.setColorAt(i,lin([0xf2f2f0,0x9aa4ab,0x2b3238,0x7c1f1c,0x2f5575,0xd8d3c6][i%6])); }

  // ---------- container ships ----------
  const ships=[], boxCol=[0xb5482a,0x2f6489,0x3a7a52,0x9d2f2a,0xd9d6cc,0xc98b2b,0x5a6a74];
  function hull(w,h,L){ const s=new THREE.Shape(); s.moveTo(-w/2,-L/2+3); s.quadraticCurveTo(-w/2,-L/2,-w/2+2,-L/2); s.lineTo(w/2-2,-L/2); s.quadraticCurveTo(w/2,-L/2,w/2,-L/2+3); s.lineTo(w/2,L/2-13); s.quadraticCurveTo(w/2-.4,L/2-3,0,L/2); s.quadraticCurveTo(-w/2+.4,L/2-3,-w/2,L/2-13); s.closePath();
    const g=new THREE.ExtrudeGeometry(s,{depth:h,bevelEnabled:false,curveSegments:10}); g.rotateX(Math.PI/2); g.translate(0,h,0); return g; }
  function makeShip(k){
    const g=new THREE.Group(), L=58, B=8.6, list=[];
    const low=new THREE.Mesh(hull(B*.98,2.2,L),std({color:lin(0x7a2a22)})); low.position.y=-1.7; const top=new THREE.Mesh(hull(B,2.9,L),std({color:lin([0x1f3240,0x23303a,0x3a2222,0x1d3a33,0x2b2f36][k%5]),roughness:.5})); top.position.y=.5; g.add(low,top);
    let seed=k*97+13; const R=()=>(seed=(seed*16807)%2147483647)/2147483647;
    for(let b=0;b<13;b++){ if(b===2) continue; const z=-L/2+5.4+b*3.35, hh=2+Math.floor(R()*3.2)+(b>1&&b<10?1:0);
      for(let r=0;r<6;r++) for(let s=0;s<Math.max(1,hh-(R()<.25?1:0));s++) list.push([1.26,.92,3.05,(r-2.5)*1.32,3.9+s*.95,z,boxCol[Math.floor(R()*7)]]); }
    const hz=-L/2+5.4+2*3.35; list.push([7.6,7.2,2.3,0,7,hz,0xe8e8e2],[8.6,1.1,2.6,0,10.2,hz,0xf2f2ee],[7.8,.5,.1,0,10.3,hz+1.33,0x1f2a30],[2,3,2,0,7.6,-L/2+3.1,0x24323a],[.25,3.2,.25,0,12,hz,0xdedcd2]);
    const m=new THREE.Mesh(mergeBoxes(list),std({vertexColors:true,roughness:.7})); g.add(m); g.traverse(o=>{ if(o.isMesh){ o.castShadow=true; o.receiveShadow=true; } });
    const wk=new THREE.Mesh(new THREE.PlaneGeometry(26,120),new THREE.MeshBasicMaterial({map:wakeTex,transparent:true,opacity:.5,depthWrite:false,color:0xdfe9ea})); wk.rotation.x=-Math.PI/2; wk.position.set(0,.35,-60); wk.renderOrder=3; g.add(wk); g.userData.wake=wk;
    return g;
  }
  const wakeTex=canvasTex(128,512,(c,w,h)=>{ for(let i=0;i<2600;i++){ const y=Math.random(), s=Math.random()<.5?-1:1, e=(.10+.36*y), x=.5+s*(e*(1-Math.pow(Math.random(),3)*.25)), core=Math.random()<.35; const a=(1-y)*(1-y)*(core?.35:.3);
    c.fillStyle='rgba(255,255,255,'+a*Math.random()+')'; c.beginPath(); c.ellipse((core?.5+(Math.random()-.5)*.16:x)*w,y*h,1+Math.random()*4,2+Math.random()*9,0,0,7); c.fill(); } });
  const lanes=[-48,4,54];
  for(let i=0;i<5;i++){ const s=makeShip(i); s.position.set(lanes[i%3],0,cfg.shipFirst-i*230-Math.random()*70); s.userData.speed=20+Math.random()*8; scene.add(s); ships.push(s); }

  // ---------- water ----------
  const RT = LITE?null:mirrorTarget();
  const htex=(function(){ const n=256, a=new Float32Array(n*n); for(let i=0;i<n;i++) for(let j=0;j<n;j++) a[i*n+j]=shape(warp(i/(n-1)*2-1),warp(j/(n-1)*2-1),hAt(i/(n-1)*2-1,j/(n-1)*2-1));
    const b=new Uint8Array(n*n*4); for(let i=0;i<n*n;i++){ const v=Math.round(clamp01((a[i]+15)/30)*255); b[i*4]=b[i*4+1]=b[i*4+2]=v; b[i*4+3]=255; } const t=new THREE.DataTexture(b,n,n,THREE.RGBAFormat); t.magFilter=t.minFilter=THREE.LinearFilter; t.needsUpdate=true; return t; })();
  const texM=new THREE.Matrix4();
  const wgeo=(function(){ const n=LITE?120:200, p=new Float32Array(n*n*3), uv=new Float32Array(n*n*2), ix=[]; const w=u=>380*u+(9000-380)*Math.sign(u)*Math.pow(Math.abs(u),5);
    for(let i=0;i<n;i++) for(let j=0;j<n;j++){ const k=i*n+j, x=w(i/(n-1)*2-1), z=w(j/(n-1)*2-1); p[k*3]=x; p[k*3+2]=z; uv[k*2]=(unwarp(Math.max(-EDGE,Math.min(EDGE,z)))+1)/2; uv[k*2+1]=(unwarp(Math.max(-EDGE,Math.min(EDGE,x)))+1)/2;
      if(i<n-1&&j<n-1) ix.push(k,k+1,k+n,k+1,k+n+1,k+n); }
    const g=new THREE.BufferGeometry(); g.setAttribute('position',new THREE.BufferAttribute(p,3)); g.setAttribute('uv',new THREE.BufferAttribute(uv,2)); g.setIndex(ix); return g; })();
  const wopt={U,glsl:cfg.glsl,geo:wgeo,htex,RT,texM}, ocean=makeWater(scene,1,wopt), bay=makeWater(scene,-1,wopt);

  // mirror pass (desktop only): bridge, hills and ships reflected in the water
  const hideInMirror=[trees], mirror=makeMirror({renderer,scene,camera,RT,texM,waters:[ocean,bay],hide:hideInMirror,sky});

  // ---------- Karl the Fog: a stack of drifting sheets that pours in from the Pacific ----------
  const karl=new THREE.Group(); scene.add(karl); hideInMirror.push(karl); const KU={uK:{value:0},uKC:{value:new THREE.Color()},uTT:U.uT,uNoise:U.uNoise};
  const KN=LITE?8:16; for(let i=0;i<KN;i++){ const f=i/(KN-1), y=1.5+f*27; const m=new THREE.Mesh(new THREE.PlaneGeometry(2800,2300,1,1),new THREE.ShaderMaterial({transparent:true,depthWrite:false,side:THREE.DoubleSide,uniforms:Object.assign({uY:{value:f},uA:{value:LITE?.42:.26}},KU),
    vertexShader:'varying vec3 vW; void main(){ vec4 w=modelMatrix*vec4(position,1.); vW=w.xyz; gl_Position=projectionMatrix*viewMatrix*w; }',
    fragmentShader:`uniform float uK,uTT,uY,uA; uniform vec3 uKC; uniform sampler2D uNoise; varying vec3 vW;
      void main(){ vec2 p=vW.xz+vec2(uTT*1.5,-uTT*7.); float n=texture2D(uNoise,p*.0011+uY*.035).a*.55+texture2D(uNoise,mat2(.8,.6,-.6,.8)*p*.0034+uY*.07).a*.30+texture2D(uNoise,p*.0125+uY*.05).a*.15;
        float mid=exp(-vW.x*vW.x/52000.), front=mix(-1500.,-60.+300.*mid,uK), in_=front-vW.z+(n-.5)*520.;
        float body=smoothstep(-30.,330.,in_)*smoothstep(-1780.,-1250.,vW.z)*smoothstep(1390.,900.,abs(vW.x));
        float top=.34+.66*smoothstep(0.,520.,in_)+(n-.5)*.95; float d=body*smoothstep(0.,.34,top-uY);
        float g=smoothstep(8.,110.,length(cameraPosition-vW));
        gl_FragColor=vec4(uKC*(.66+.36*uY+.75*(n-.5)),d*uA*g*smoothstep(0.,.08,uK));
        #include <tonemapping_fragment>
        #include <encodings_fragment>
      }`})); m.rotation.x=-Math.PI/2; m.position.set(0,y,-630); m.renderOrder=5+i; m.frustumCulled=false; karl.add(m); }

  // ---------- spray off the gates ----------
  const NS=LITE?260:900, sprayG=new THREE.BufferGeometry(), sp=new Float32Array(NS*3), sd=[]; for(let i=0;i<NS;i++) sd.push({t:Math.random()*2,d:.9+Math.random()*1.3,u:Math.random(),v:Math.random()});
  sprayG.setAttribute('position',new THREE.BufferAttribute(sp,3)); const sprayM=new THREE.PointsMaterial({map:glowTex,size:4.6,transparent:true,opacity:0,depthWrite:false,color:0xdfe8ea}); const spray=new THREE.Points(sprayG,sprayM); spray.frustumCulled=false; spray.renderOrder=20; scene.add(spray); hideInMirror.push(spray);

  // ---------- labels ----------
  if(!EMBED) (cfg.labels||[]).forEach(([text,x,y,z,w])=>{ const t=canvasTex(512,72,(g)=>{ g.font='600 32px Barlow,-apple-system,Helvetica,Arial,sans-serif'; g.textAlign='center'; g.textBaseline='middle'; g.shadowColor='rgba(8,24,34,.9)'; g.shadowBlur=9; g.fillStyle='rgba(255,255,255,.95)'; g.fillText(text,256,38); });
    const s=new THREE.Sprite(new THREE.SpriteMaterial({map:t,transparent:true,depthWrite:false,fog:false,toneMapped:false,opacity:.92,sizeAttenuation:false})); s.position.set(x,y,z); s.scale.set(w,w*72/512,1); s.renderOrder=30; scene.add(s); hideInMirror.push(s); });

  const W={scene,std,lin,concrete,orange,mergeBoxes,groundHeight,canvasTex,smooth,clamp01,LITE};
  const gate=cfg.build(W);

  // ---------- controls ----------
  let gateTarget=0, gateProg=0, surge=0, bayLevel=0, dayT=.405, fogOn=false, tourCam=true, tourStory=true, tourT=+(q.get('t')||0), demoSurge=0;
  const btn=$('gateBtn'), surgeEl=$('surge'), todEl=$('tod'), autoEl=$('auto'), statusEl=$('status'), gO=$('gOcean'), gB=$('gBay'), fO=$('fOcean'), fB=$('fBay'); todEl.value=Math.round(dayT*1000);
  function setGates(v){ gateTarget=v; btn.textContent=v?cfg.text.open:cfg.text.close; btn.classList.toggle('raised',!!v); }
  btn.onclick=()=>{ tourStory=false; setGates(gateTarget?0:1); }; surgeEl.oninput=()=>{ tourStory=false; }; todEl.oninput=()=>{ autoEl.checked=false; }; $('fogBtn').onclick=()=>{ fogOn=!fogOn; };
  let theta=cfg.cam.theta, phi=cfg.cam.phi, radius=cfg.cam.radius; const target=new V3(...cfg.cam.target); let drag=false,px=0,py=0; const cv=renderer.domElement;
  cv.addEventListener('mousedown',e=>{ tourCam=false; drag=true; px=e.clientX; py=e.clientY; }); addEventListener('mouseup',()=>drag=false);
  const turn=(x,y)=>{ theta-=(x-px)*.005; phi=Math.max(.15,Math.min(1.53,phi-(y-py)*.005)); px=x; py=y; };
  addEventListener('mousemove',e=>{ if(drag) turn(e.clientX,e.clientY); }); stage.addEventListener('wheel',e=>{ tourCam=false; radius=Math.max(90,Math.min(1500,radius*(1+e.deltaY*.0011))); },{passive:true});
  let mode=null,sx=0,sy=0; stage.addEventListener('touchstart',e=>{ if(EMBED) return; const t=e.touches[0]; sx=px=t.clientX; sy=py=t.clientY; mode=null; },{passive:true});
  stage.addEventListener('touchmove',e=>{ if(EMBED||e.touches.length>1) return; const t=e.touches[0]; if(mode===null){ const dx=Math.abs(t.clientX-sx), dy=Math.abs(t.clientY-sy); if(dx+dy<8) return; mode=dx>dy?'orbit':'scroll'; if(mode==='orbit'){ tourCam=false; px=t.clientX; py=t.clientY; } }
    if(mode!=='orbit') return; e.preventDefault(); turn(t.clientX,t.clientY); },{passive:false}); stage.addEventListener('touchend',()=>{ mode=null; },{passive:true});
  function resize(){ fitFov(); renderer.setSize(stageW(),stageH()); } if(window.ResizeObserver) new ResizeObserver(resize).observe(stage); addEventListener('resize',resize); addEventListener('orientationchange',()=>setTimeout(resize,150)); resize();

  const FT=10/3.2, SHELF=1.25;
  function light(t){
    const o=daylight({U,sun,hemi,scene,renderer,dayT,surge,t,fog:.00016+.00026*KU.uK.value,az:[-.42,.95],aim:[-20,0,-60]});
    lampMat.opacity=o.lamps; cityGlow.value=o.lamps*.62; beaconMat.opacity=clamp01(o.night+o.storm*.7)*(Math.sin(t*3.2)>0?1:.12);
    KU.uK.value+=((fogOn?1:0)-KU.uK.value)*.009; KU.uKC.value.copy(U.uCloudCol.value).multiplyScalar(1.02); karl.visible=KU.uK.value>.02&&level<3;
    tintWater(ocean,o,1); tintWater(bay,o,1-shut);
  }
  const M4=new THREE.Matrix4(), clock=new THREE.Clock(); let T=0, raf=0, shut=0;
  function frame(dt){
    T+=dt; const t=T; surge=surgeEl.value/100; tourT+=dt;
    if(tourStory){ const c=tourT%70, st=(c>4&&c<44)?82:4; demoSurge+=(st-demoSurge)*(1-Math.exp(-dt*.35)); surgeEl.value=Math.round(demoSurge); surge=demoSurge/100; if(c>cfg.story[0]&&c<cfg.story[1]&&!gateTarget) setGates(1); if(c>=cfg.story[1]&&gateTarget) setGates(0); }
    if(tourCam){ const p=cfg.tour(tourT); theta=p.theta; phi=p.phi; radius=p.radius; }
    if(autoEl.checked){ dayT=(dayT+dt/75)%1; todEl.value=Math.round(dayT*1000); } else dayT=todEl.value/1000;
    light(t);
    gateProg=clamp01(gateProg+(gateTarget?1:-1)*dt/cfg.seconds); const closed=shut=gate.update({t,p:gateProg,surge}), gateUp=gateProg>cfg.blocks, safe=gateProg>.97;
    const sea=surge*3.2; bayLevel+=((closed>.5?.12:sea)-bayLevel)*(1-Math.exp(-dt*(closed>.5?.7:1.6))); const head=Math.max(0,sea-bayLevel);
    ocean.position.y=sea; bay.position.y=bayLevel; const ou=ocean.material.uniforms, bu=bay.material.uniforms; ou.uAmp.value=.22+surge*1.15; bu.uAmp.value=ou.uAmp.value*(1-closed)+.14*closed; ou.uStorm.value=surge; bu.uStorm.value=surge*(1-closed)*.8+.04; ou.uLevel.value=sea; bu.uLevel.value=bayLevel;
    ou.uClosed.value=bu.uClosed.value=closed; ou.uHead.value=bu.uHead.value=head;
    // spray
    const so=closed*clamp01(head*.5)*(.25+surge*.6); sprayM.opacity=so*.55; spray.visible=so>.02; if(spray.visible){ for(let i=0;i<NS;i++){ const s=sd[i]; s.t+=dt; if(s.t>s.d){ s.t=0; s.u=Math.random(); s.v=Math.random(); } const k=s.t/s.d, b=gate.face(s.u); sp[i*3]=b.x+b.nx*(2-7*k*s.v)*-1; sp[i*3+1]=sea+.4+(7+7*s.v)*surge*(k*2.0-k*k*2.1); sp[i*3+2]=b.z+b.nz*(2-7*k*s.v)*-1; } sprayG.attributes.position.needsUpdate=true; }
    // ships wait outside while the gates are shut
    const line=x=>cfg.lineZ(x), waiting=ships.filter(s=>s.position.z<line(s.position.x)-52).sort((a,b)=>b.position.z-a.position.z); let queued=0;
    ships.forEach(s=>{ const z=s.position.z, lz=line(s.position.x); let go=1; if(z<lz-52){ const stop=lz-105-waiting.indexOf(s)*82; if(gateUp&&z>=stop-2){ go=0; queued++; } } s.userData.vv=(s.userData.vv===undefined?1:s.userData.vv)+(go-(s.userData.vv===undefined?1:s.userData.vv))*(1-Math.exp(-dt*1.4)); s.position.z+=s.userData.speed*s.userData.vv*dt;
      const bob=Math.sin(t*.9+z*.05); s.position.y=(z<lz?sea:bayLevel)+bob*(.12+surge*.45); s.rotation.z=bob*.012*(1+surge*2); s.rotation.x=Math.cos(t*.8+z*.03)*.008*(1+surge*2.4); s.userData.wake.material.opacity=.5*s.userData.vv*(.25+.75*U.uCloudCol.value.r);
      if(z>900){ s.position.z=-1150-Math.random()*300; s.position.x=lanes[Math.floor(Math.random()*3)]; } });
    cars.forEach((c,i)=>{ c.x+=c.v*dt; if(c.x>252)c.x=-252; if(c.x<-252)c.x=252; M4.makeRotationY(c.v>0?0:Math.PI); M4.setPosition(c.x,DY+.42,c.z); carMesh.setMatrixAt(i,M4); }); carMesh.instanceMatrix.needsUpdate=true;
    // readout
    const pc=Math.round(surge*100), of=sea*FT, bf=Math.max(0,bayLevel*FT), flood=bayLevel>SHELF; gO.textContent='+'+of.toFixed(1)+' ft'; gB.textContent='+'+bf.toFixed(1)+' ft'; fO.style.height=(10+of*8.5)+'%'; fB.style.height=(10+bf*8.5)+'%'; fO.className='fill'+(pc>30?' high':''); fB.className='fill'+(flood?' high':(safe&&pc>30?' safe':''));
    const hr=(dayT*24+6)%24, hh=Math.floor(hr), mm=Math.floor((hr-hh)*60); let h=`Clock: <b>${String(hh).padStart(2,'0')}:${String(mm).padStart(2,'0')}</b> &middot; Gates: <b>${cfg.phase(gateProg,gateTarget)}</b><br>Pacific surge: <b>${pc}%</b> &middot; Ships waiting: <b>${queued}</b><br>`;
    h+=pc>30&&safe?`<span class="ok">The Bay is holding: the sea is ${Math.max(0,of-bf).toFixed(1)} ft higher outside the gates</span>`:flood?`<span class="bad">${cfg.text.flood}</span>`:pc>30?'<span class="warn">The surge is coming into the Bay…</span>':queued>2?'<span class="warn">The harbor pilots are grumbling…</span>':'Calm seas.'; if(statusEl.innerHTML!==h) statusEl.innerHTML=h;
    // camera
    const cx=target.x+radius*Math.sin(phi)*Math.sin(theta), cz=target.z+radius*Math.sin(phi)*Math.cos(theta); let cy=target.y+radius*Math.cos(phi); for(let i=0;i<5;i++){ const f=i*.05; cy=Math.max(cy,groundHeight(cx+(target.x-cx)*f,cz+(target.z-cz)*f)+9); } camera.position.set(cx,Math.max(cy,sea+5),cz); camera.lookAt(target);
    if(RT&&mirrorOn) mirror(cz<cfg.lineZ(cx)?sea:Math.max(bayLevel,0)); sky.position.copy(camera.position); renderer.render(scene,camera);
  }
  // If the computer can't keep up, give up detail in steps rather than stutter.
  let mirrorOn=!!RT, slow=0, n60=0, level=0;
  function pace(dt){ n60++; slow+=dt; if(n60<50) return; const ms=slow/n60*1000; n60=slow=0; if(ms>27&&level<3){ level++; if(level===1) renderer.setPixelRatio(Math.min(devicePixelRatio||1,1.25)); if(level===2){ mirrorOn=false; [ocean,bay].forEach(w=>w.material.uniforms.uHasR.value=0); } if(level===3){ renderer.setPixelRatio(1); karl.visible=false; KU.uK.value=0; fogOn=false; } resize(); } }
  let shN=0; renderer.shadowMap.autoUpdate=false; renderer.shadowMap.needsUpdate=true;
  let visible=true; if(window.IntersectionObserver) new IntersectionObserver(e=>{ visible=e[0].isIntersecting; }).observe(stage);
  function loop(){ raf=requestAnimationFrame(loop); const dt=Math.min(clock.getDelta(),.1); if(visible){ if(shN++%3===0) renderer.shadowMap.needsUpdate=true; frame(dt); pace(dt); } }
  const ld=$('loading'); if(ld) ld.remove();
  window.GG_RIG={frame:d=>{ renderer.shadowMap.needsUpdate=true; frame(d); },set:o=>{ if('surge'in o){ tourStory=false; surgeEl.value=o.surge; } if('gates'in o){ setGates(o.gates>.5?1:0); gateProg=o.gates; } if('bay'in o) bayLevel=o.bay; if('tod'in o) todEl.value=o.tod; if('cam'in o){ tourCam=false; [theta,phi,radius]=o.cam; if(o.target) target.set(...o.target); } if('fog'in o){ fogOn=o.fog; KU.uK.value=o.fog?1:0; } if('ships'in o) o.ships.forEach((s,i)=>{ if(ships[i]) ships[i].position.set(s[0],0,s[1]); }); },stop:()=>cancelAnimationFrame(raf)};
  if(!q.has('still')) loop();
}
window.GG={kit:{lin,smooth,clamp01,waveTexture,skyUniforms,daylight,tintWater,makeSky,landDetail,windows,makeWater,makeMirror,mirrorTarget,canvasTex,mergeBoxes,LITE},start:c=>start(c).catch(e=>{ console.error(e); const l=document.getElementById('loading'); if(l) l.textContent='This model needs WebGL, which this browser has turned off.'; })};
})();
