import {
  Color, LinearFilter, LinearMipmapLinearFilter, Matrix4, PerspectiveCamera, Plane,
  Vector2, Vector3, WebGLRenderTarget
} from './vendor/three.module.min.js';

// Only the polished stone inside the plaza has a flat continuous reflecting
// plane. The patchier, lower streets use the measured panel reflections.
const plazaY=.7682, layer=7;
export function plazaReflection(scene,city,getQuality) {
  const target=new WebGLRenderTarget(1,1,{
    minFilter:LinearMipmapLinearFilter,magFilter:LinearFilter,generateMipmaps:true,stencilBuffer:false
  });
  const virtual=new PerspectiveCamera(), plane=new Plane(), original=scene.onBeforeRender;
  const size=new Vector2(), eye=new Vector3(), ahead=new Vector3(), up=new Vector3();
  const savedColour=new Color(),projection=new Matrix4(),rotation=new Matrix4();
  const active={value:0}, matrix={value:projection}, image={value:target.texture};
  const lit=new Set(), meshLayers=new Map();
  virtual.layers.set(layer);
  let lastTime=-Infinity, lastCamera=null, lastWidth=0, lastHeight=0;
  function add(root) {
    root.traverse(o=>{
      if(!o.isMesh || meshLayers.has(o))return;
      meshLayers.set(o,o.layers.isEnabled(layer));o.layers.enable(layer);
    });
    lastCamera=null;
  }
  function mirror(p) {return p.addScaledVector(plane.normal,-2*plane.distanceToPoint(p));}
  function capture(renderer,world,camera) {
    original.call(world,renderer,world,camera);
    if(renderer.getRenderTarget() || renderer.xr.isPresenting)return;
    active.value=0;
    if(!city.parent?.visible || !city.visible || !camera.isPerspectiveCamera || getQuality()!==0)return;
    // No returning ray from a viewer under the floor. The normal follows a
    // board added to another scene with a different transform.
    plane.normal.set(0,1,0);plane.constant=-plazaY;plane.applyMatrix4(city.matrixWorld);
    eye.setFromMatrixPosition(camera.matrixWorld);
    if(plane.distanceToPoint(eye)<=.012)return;
    renderer.getDrawingBufferSize(size);
    const scale=Math.min(.57,600/Math.max(1,size.x,size.y));
    const w=Math.max(4,Math.round(size.x*scale)),h=Math.max(4,Math.round(size.y*scale));
    const now=performance.now();
    active.value=1;
    if(camera===lastCamera && w===lastWidth && h===lastHeight && now-lastTime<75)return;
    for(const o of scene.children)if(o.isLight && !o.layers.isEnabled(layer)){
      o.layers.enable(layer);lit.add(o);
    }
    ahead.set(0,0,-1).applyMatrix4(camera.matrixWorld);
    rotation.extractRotation(camera.matrixWorld);
    up.set(0,1,0).transformDirection(rotation).reflect(plane.normal);
    virtual.position.copy(mirror(eye));virtual.up.copy(up);virtual.lookAt(mirror(ahead));
    virtual.near=camera.near;virtual.far=camera.far;virtual.updateMatrixWorld(true);
    virtual.projectionMatrix.copy(camera.projectionMatrix);
    virtual.projectionMatrixInverse.copy(camera.projectionMatrixInverse);
    projection.multiplyMatrices(virtual.projectionMatrix,virtual.matrixWorldInverse).multiply(city.matrixWorld);
    target.setSize(w,h);
    const background=scene.background,alpha=renderer.getClearAlpha(),clear=renderer.autoClear;
    const update=renderer.shadowMap.autoUpdate,needsShadow=renderer.shadowMap.needsUpdate;
    renderer.getClearColor(savedColour);
    try {
      scene.background=null;renderer.setClearColor(0x000000,0);renderer.autoClear=true;
      renderer.shadowMap.autoUpdate=false;renderer.shadowMap.needsUpdate=false;
      renderer.setRenderTarget(target);
      renderer.render(scene,virtual);
      lastCamera=camera;lastWidth=w;lastHeight=h;lastTime=now;
    } finally {
      renderer.setRenderTarget(null);renderer.setClearColor(savedColour,alpha);renderer.autoClear=clear;
      scene.background=background;renderer.shadowMap.autoUpdate=update;renderer.shadowMap.needsUpdate=needsShadow;
    }
  }
  scene.onBeforeRender=capture;
  return {active,matrix,image,add,dispose(){
    if(scene.onBeforeRender===capture)scene.onBeforeRender=original;
    for(const l of lit)l.layers.disable(layer);
    for(const [mesh,wasEnabled] of meshLayers)if(!wasEnabled)mesh.layers.disable(layer);
    target.dispose();
  }};
}
