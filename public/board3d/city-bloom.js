import {
  AdditiveBlending, BufferGeometry, Float32BufferAttribute, FramebufferTexture, LinearFilter,
  Matrix4, Mesh, NoBlending, OrthographicCamera, ShaderMaterial, Vector2, WebGLRenderTarget
} from './vendor/three.module.min.js';

// Work from the resolved colour of the game frame. The building meshes and
// animated pawns are drawn once. Only coloured highlights in the projected
// city contribute; the native-resolution board text and dice stay on screen.
const vertex = `varying vec2 vUv; void main() {
  vUv=position.xy*.5+.5; gl_Position=vec4(position.xy,0.,1.);
}`;
const extract = `
  uniform sampler2D source; uniform vec2 stepUV; uniform mat4 boardFromClip;
  varying vec2 vUv;
  float box(vec3 origin,vec3 direction,vec3 lo,vec3 hi) {
    vec3 inv=1./(direction+vec3(.0000001));
    vec3 a=(lo-origin)*inv,b=(hi-origin)*inv,start=min(a,b),end=max(a,b);
    return step(max(0.,max(start.x,max(start.y,start.z))),min(end.x,min(end.y,end.z)));
  }
  vec3 highlight(vec2 uv) {
    vec3 c=texture2D(source,uv).rgb;
    float hi=max(c.r,max(c.g,c.b)),lo=min(c.r,min(c.g,c.b));
    float emitter=smoothstep(.61,.96,hi)*smoothstep(.11,.49,hi-lo);
    return pow(c/max(.01,hi),vec3(2.35))*emitter*emitter;
  }
  void main() {
    vec4 a=boardFromClip*vec4(vUv*2.-1.,-1.,1.),b=boardFromClip*vec4(vUv*2.-1.,1.,1.);
    vec3 p=a.xyz/a.w, ray=normalize(b.xyz/b.w-p);
    float city=max(box(p,ray,vec3(-4.28,.67,-4.28),vec3(4.28,2.12,4.28)),
      max(box(p,ray,vec3(-1.75,1.9,-4.04),vec3(2.9,4.42,-3.1)),
          box(p,ray,vec3(-4.13,1.9,-1.7),vec3(-1.9,3.18,1.8))));
    vec2 t=stepUV*.27;
    vec3 glow=highlight(vUv+vec2(t.x,t.y))+highlight(vUv+vec2(-t.x,t.y))+
      highlight(vUv+vec2(t.x,-t.y))+highlight(vUv-t);
    gl_FragColor=vec4(.25*city*glow,1.);
  }
`;
const spread = `
  uniform sampler2D source; uniform vec2 stepUV; varying vec2 vUv;
  void main(){
    vec2 t=stepUV;
    vec3 sum=texture2D(source,vUv).rgb*4.;
    sum+=(texture2D(source,vUv+vec2(t.x,t.y)).rgb+texture2D(source,vUv+vec2(-t.x,t.y)).rgb+
          texture2D(source,vUv+vec2(t.x,-t.y)).rgb+texture2D(source,vUv-t).rgb)*2.;
    sum+=texture2D(source,vUv+vec2(2.*t.x,0.)).rgb+texture2D(source,vUv-vec2(2.*t.x,0.)).rgb+
         texture2D(source,vUv+vec2(0.,2.*t.y)).rgb+texture2D(source,vUv-vec2(0.,2.*t.y)).rgb;
    gl_FragColor=vec4(sum/16.,1.);
  }
`;
const composite = `
  uniform sampler2D source,smallGlow,wideGlow; uniform vec2 narrowStep,wideStep; varying vec2 vUv;
  vec3 tent(sampler2D image,vec2 uv,vec2 t) {
    return .25*(texture2D(image,uv+t).rgb+texture2D(image,uv-t).rgb+
      texture2D(image,uv+vec2(-t.x,t.y)).rgb+texture2D(image,uv+vec2(t.x,-t.y)).rgb);
  }
  void main() {
    float peak=0.;
    vec3 underlying=texture2D(source,vUv).rgb;peak=max(underlying.r,max(underlying.g,underlying.b));
    vec3 core=tent(smallGlow,vUv,narrowStep);
    vec3 halo=tent(wideGlow,vUv,wideStep*.66)+.74*tent(wideGlow,vUv,wideStep*1.8);
    gl_FragColor=vec4((.33*core+.35*halo)*(1.-.88*smoothstep(.59,1.,peak)),1.);
  }
`;

function pass(fragmentShader, uniforms, additive=false) {
  return new ShaderMaterial({vertexShader:vertex,fragmentShader,uniforms,depthTest:false,depthWrite:false,
    toneMapped:false,transparent:additive,blending:additive?AdditiveBlending:NoBlending});
}
export function installCityBloom(scene,city,getQuality) {
  const previous=scene.onAfterRender, size=new Vector2(), fromClip=new Matrix4();
  const camera=new OrthographicCamera(-1,1,1,-1,0,1);
  const triangle=new BufferGeometry().setAttribute('position',new Float32BufferAttribute([-1,-1,0,3,-1,0,-1,3,0],3));
  const strip=new Mesh(triangle);strip.frustumCulled=false;
  const bright=pass(extract,{source:{value:null},stepUV:{value:new Vector2()},boardFromClip:{value:fromClip}});
  const blur=pass(spread,{source:{value:null},stepUV:{value:new Vector2()}});
  const glow=pass(composite,{source:{value:null},smallGlow:{value:null},wideGlow:{value:null},
    narrowStep:{value:new Vector2()},wideStep:{value:new Vector2()}},true);
  const target=()=>new WebGLRenderTarget(1,1,{depthBuffer:false,stencilBuffer:false,minFilter:LinearFilter,magFilter:LinearFilter});
  const narrow=target(), wide=target();
  let frame=null;
  function draw(renderer,game,view) {
    previous.call(game,renderer,game,view);
    if(!city.parent?.visible || !city.visible || renderer.getRenderTarget() || renderer.xr.isPresenting)return;
    renderer.getDrawingBufferSize(size);
    const w=size.x,h=size.y;
    if(w<8 || h<8)return;
    if(!frame || frame.image.width!==w || frame.image.height!==h){
      frame?.dispose();frame=new FramebufferTexture(w,h);
      frame.magFilter=frame.minFilter=LinearFilter;
    }
    const scale=Math.min(getQuality()===2?.15:.27,520/Math.max(w,h));
    const nw=Math.max(2,Math.round(w*scale)),nh=Math.max(2,Math.round(h*scale));
    narrow.setSize(nw,nh);wide.setSize(Math.max(2,Math.round(nw/3)),Math.max(2,Math.round(nh/3)));
    fromClip.copy(city.matrixWorld).invert().multiply(view.matrixWorld).multiply(view.projectionMatrixInverse);
    const auto=renderer.autoClear,reset=renderer.info.autoReset;
    try {
      renderer.copyFramebufferToTexture(frame);
      renderer.autoClear=false;renderer.info.autoReset=false;
      bright.uniforms.source.value=frame;bright.uniforms.stepUV.value.set(1/nw,1/nh);
      strip.material=bright;renderer.setRenderTarget(narrow);renderer.render(strip,camera);
      blur.uniforms.source.value=narrow.texture;blur.uniforms.stepUV.value.set(1.95/nw,1.95/nh);
      strip.material=blur;renderer.setRenderTarget(wide);renderer.render(strip,camera);
      glow.uniforms.source.value=frame;glow.uniforms.smallGlow.value=narrow.texture;glow.uniforms.wideGlow.value=wide.texture;
      glow.uniforms.narrowStep.value.set(.93/nw,.93/nh);
      glow.uniforms.wideStep.value.set(1.25/wide.width,1.25/wide.height);
      strip.material=glow;renderer.setRenderTarget(null);renderer.render(strip,camera);
    } finally {
      renderer.setRenderTarget(null);renderer.autoClear=auto;renderer.info.autoReset=reset;
    }
  }
  scene.onAfterRender=draw;
  return () => {
    if(scene.onAfterRender===draw)scene.onAfterRender=previous;
    frame?.dispose();narrow.dispose();wide.dispose();bright.dispose();blur.dispose();glow.dispose();triangle.dispose();
  };
}
