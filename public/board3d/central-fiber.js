// These UV rows belong to the four existing orthographic strips on the M02
// side atlas. Preserve the original photography outside the narrow fibre cores.
export function installCentralFiber(board) {
  const side=board?.getObjectByName('M02-sides');
  if(!side?.material?.map||side.material.userData.centralFiber)return;
  const initial=side.material,mat=initial.clone();
  mat.userData.centralFiber=true;
  mat.userData.originalSideMaterial=initial.uuid;
  Object.defineProperty(side.userData,'centralSideMaterials',{value:{original:initial,calibrated:mat},configurable:true});
  mat.name='M02-side-fiber-R3';
  mat.onBeforeCompile=shader=>{
    shader.fragmentShader=shader.fragmentShader.replace('#include <map_fragment>',`
#include <map_fragment>
#ifdef USE_MAP
  vec2 fiberUV=vMapUv;
  float row=clamp(floor((fiberUV.y-0.08761)/0.17949+0.5),0.0,3.0);
  float delta=abs(fiberUV.y-(0.08761+0.17949*row));
  float widthUV=max(0.00155,min(0.0075,0.68*fwidth(fiberUV.y)));
  float core=exp2(-2.1*pow(delta/widthUV,2.0));
  float halo=exp2(-2.0*pow(delta/(widthUV+0.0040),2.0));
  float ends=smoothstep(0.036,0.044,fiberUV.x)*(1.0-smoothstep(0.951,0.965,fiberUV.x));
  float t=smoothstep(0.28,0.93,fiberUV.x);
  vec3 cyan=vec3(0.010,0.78,1.18), violet=vec3(0.54,0.075,1.30);
  vec3 lightColor=row<0.5?mix(cyan,violet,t):row<1.5?violet:row<2.5?mix(violet,cyan,t):cyan;
  diffuseColor.rgb+=ends*0.17*halo*lightColor;
  diffuseColor.rgb=mix(diffuseColor.rgb,lightColor,0.84*core*ends);
#endif`);
  };
  mat.customProgramCacheKey=()=> 'M02-side-fiber-R3-v1';
  side.material=mat;
}
