import { LinearFilter, NearestFilter, TextureLoader, Vector4 } from './vendor/three.module.min.js';
import { nightField, mirrorPanels, surfaceClasses, wetStrips } from './assets/central-city/neon-field.js';

// Each slice has a one-pixel gutter. Floor and upper walls sample the same
// locally occluded field, even when the board or camera is rotated.
export const practicalShader = `
  uniform sampler2D neonField;
  vec2 neonTile(vec3 p,float layer) {
    vec2 cell=clamp((p.xz/9.4+.5)*80.+1.,vec2(1.5),vec2(80.5));
    return (vec2(mod(layer,8.),floor(layer/8.))*82.+cell)/vec2(656.,574.);
  }
  vec3 neonWash(vec3 p) {
    float h=clamp((p.y-.68)/.16,0.,23.);
    vec3 energy=mix(texture2D(neonField,neonTile(p,floor(h))).rgb,
                    texture2D(neonField,neonTile(p,min(23.,floor(h)+1.))).rgb,fract(h));
    energy*=energy;
    return energy/max(vec3(.04),1.0-energy);
  }
  vec3 signColour(vec3 p) {return texture2D(neonField,neonTile(p,24.)).rgb;}
  vec3 neonDirection(vec3 p) {
    float h=clamp((p.y-.68)/.16,0.,23.);
    return mix(texture2D(neonField,neonTile(p,25.+floor(h))).rgb,
               texture2D(neonField,neonTile(p,25.+min(23.,floor(h)+1.))).rgb,fract(h))*2.-1.;
  }
  vec3 compressPractical(vec3 rgb) {return rgb/(1.+.29*max(rgb.r,max(rgb.g,rgb.b)));}
  float grainHash(vec2 v) {
    vec3 a=fract(vec3(v.xyx)*.1031);
    a+=dot(a,a.yzx+33.33);
    return fract((a.x+a.y)*a.z);
  }
  float surfaceNoise(vec2 uv) {
    vec2 cell=floor(uv),f=fract(uv); f=f*f*(3.-2.*f);
    return mix(mix(grainHash(cell),grainHash(cell+vec2(1.,0.)),f.x),
               mix(grainHash(cell+vec2(0.,1.)),grainHash(cell+1.),f.x),f.y);
  }
`;

export const airShader=`
  uniform vec4 mistSource[6],mistColour[6];
  vec3 signMist(vec3 eye,vec3 finish) {
    vec3 delta=finish-eye;
    float lengthToSurface=length(delta);
    vec3 ray=delta/max(.001,lengthToSurface);
    vec3 light=vec3(0.);
    for(int i=0;i<6;i++) {
      vec3 toLamp=mistSource[i].xyz-eye;
      float along=dot(ray,toLamp), radius=mistSource[i].w;
      if(along< -radius || along>lengthToSurface+radius)continue;
      vec3 d=toLamp-ray*clamp(along,0.,lengthToSurface);
      d.y*=1.28;
      float profile=dot(d,d)/(radius*radius);
      float inside=smoothstep(-radius,radius,lengthToSurface-along) *
                   smoothstep(-radius,radius,along);
      light+=mistColour[i].rgb*mistColour[i].w*inside*exp2(-4.*profile);
    }
    return light;
  }
`;

// Mirror a finite luminous rectangle into the wet surface. The width and
// height are from the installed signs; a nearby red screen has a very
// different footprint from a narrow door strip.
export const mirrorShader = `
  uniform vec4 panelPosition[NEON_PANELS],panelFace[NEON_PANELS],panelFlux[NEON_PANELS];
  uniform vec4 stripCenter[5],stripRight[5],stripUp[5],stripLight[5];
  vec3 wetStripReturns(vec3 origin,vec3 ray,float film,float grout,float grain) {
    vec3 result=vec3(0.);
    for(int i=0;i<5;i++) {
      vec3 side=stripRight[i].xyz,top=stripUp[i].xyz;
      vec3 normal=cross(side,top);
      float incidence=dot(ray,normal);
      if(abs(incidence)<.12)continue;
      float t=dot(stripCenter[i].xyz-origin,normal)/incidence;
      if(t<.015 || t>8.)continue;
      vec3 d=origin+t*ray-stripCenter[i].xyz;
      vec2 outside=max(vec2(0.),abs(vec2(dot(d,side),dot(d,top)))-vec2(stripRight[i].w,stripUp[i].w));
      vec2 penumbra=vec2(.022+.020*t,.015+.038*t)*(1.17-.46*film);
      vec2 miss=outside/penumbra;
      float amount=exp2(-dot(miss,miss))+.18*exp2(-.18*dot(miss,miss));
      result+=stripLight[i].rgb*amount*stripCenter[i].w*(.30+.70*film)*(.55+.45*grain)*(1.-.89*grout);
    }
    return result;
  }
  vec3 wetSigns(vec3 position, vec3 reflected, float rough, float broken) {
    vec3 result=vec3(0.);
    for(int k=0;k<NEON_PANELS;k++) {
      vec2 axis=panelFace[k].xy;
      float approach=-dot(reflected.xz,axis);
      float distanceToPlane=dot(position.xz-panelPosition[k].xz,axis);
      if(approach<.055 || distanceToPlane<-.025)continue;
      float t=distanceToPlane/approach;
      if(t<0. || t>5.4)continue;
      vec3 delta=position+t*reflected-panelPosition[k].xyz;
      vec2 offset=vec2(dot(delta.xz,vec2(axis.y,-axis.x)),delta.y);
      vec2 halfSize=vec2(panelPosition[k].w,panelFace[k].z);
      float spread=.018+t*(.043+.105*rough);
      vec2 miss=max(vec2(0.),abs(offset)-halfSize);
      float core=exp2(-dot(miss,miss)/(spread*spread+.0001));
      vec2 halo=miss/vec2(1.,1.5);
      float veil=exp2(-dot(halo,halo)/(.012+spread*spread*4.));
      float brightness=panelFlux[k].a*(.86*core+.20*veil)/(.84+t*.25+t*t*.13);
      float stripes=.73+.27*smoothstep(.12,.45,abs(fract((offset.y+halfSize.y)/max(.06,halfSize.y)*2.3)-.5));
      result+=brightness*panelFlux[k].rgb*mix(1.,stripes,core)*broken;
    }
    return compressPractical(result);
  }
`;

export function makePracticals(requestRender) {
  const loader=new TextureLoader();
  function read(data,name,filter) {
    const map=loader.load(data,requestRender);
    map.flipY=false;map.generateMipmaps=false;
    map.minFilter=map.magFilter=filter;map.name=name;
    return map;
  }
  const texture=read(nightField,'Installed sign lighting',LinearFilter);
  const materials=read(surfaceClasses,'Original emission and metal classification',NearestFilter);
  const positions=[],faces=[],colours=[];
  const stripCenter=[],stripRight=[],stripUp=[],stripLight=[];
  for(const [x,y,z,power,rx,ry,rz,w,ux,uy,uz,h,r,g,b] of wetStrips) {
    stripCenter.push(new Vector4(x,y,z,Math.min(1.06,22*power)));
    stripRight.push(new Vector4(rx,ry,rz,w));stripUp.push(new Vector4(ux,uy,uz,h));
    stripLight.push(new Vector4(r*r,g*g,b*b,1));
  }
  const mistPositions=[],mistColours=[];
  for(const [x,y,z,nx,,nz,w,h,r,g,b,power] of mirrorPanels) {
    positions.push(new Vector4(x,y,z,Math.max(.024,w*.5)));
    faces.push(new Vector4(nx,nz,Math.max(.019,h*.5),0));
    colours.push(new Vector4(r,g,b,Math.min(2.9,.32+power*1.4)));
    if(mistPositions.length<6 && !mistPositions.some(v=>Math.hypot(v.x-x,v.y-y,v.z-z)<.98)) {
      mistPositions.push(new Vector4(x+.10*nx,y+.11,z+.10*nz,.53+.26*power));
      mistColours.push(new Vector4(r,g,b,.021+.018*power));
    }
  }
  return {texture,materials,positions,faces,colours,mistPositions,mistColours,stripCenter,stripRight,stripUp,stripLight};
}
