import { BackSide, Mesh, ShaderMaterial, SphereGeometry } from './vendor/three.module.min.js';
import { airShader } from './night-practicals.js';

// At an elevated board camera the existing studio floor fills the background.
// A camera down a street sees the light accumulated in the air beyond the roof.
export function citySky(practicals,fromWorld) {
  const material=new ShaderMaterial({
    side:BackSide,depthWrite:false,fog:false,
    uniforms:{nightFromWorld:{value:fromWorld},mistSource:{value:practicals.mistPositions},
      mistColour:{value:practicals.mistColours}},
    vertexShader:`varying vec3 endPoint;
      void main(){endPoint=position;gl_Position=projectionMatrix*modelViewMatrix*vec4(position,1.);}`,
    fragmentShader:`uniform mat4 nightFromWorld;varying vec3 endPoint;
      `+airShader+`
      void main(){
        vec3 eye=(nightFromWorld*vec4(cameraPosition,1.)).xyz;
        vec3 dir=normalize(endPoint-eye);
        float horizon=smoothstep(-.015,.18,dir.y)*exp(-3.5*max(0.,dir.y));
        float east=clamp(.5+.5*dir.x,0.,1.);
        vec3 night=vec3(.00212,.00335,.00605)+horizon*
          mix(vec3(.024,.005,.033),vec3(.004,.034,.056),east);
        // The distant studio ground fades to the scene fog at the horizon.
        // Bring the sky-side scatter out of that same colour without an edge.
        float skyView=smoothstep(-.004,.135,dir.y);
        gl_FragColor=vec4(night+skyView*signMist(eye,endPoint),1.);
        #include <colorspace_fragment>
      }`
  });
  const sky=new Mesh(new SphereGeometry(60,20,12),material);
  sky.name='Night City air';sky.renderOrder=-100;sky.frustumCulled=false;
  sky.userData.isAtmosphere=true;sky.raycast=()=>{};
  return sky;
}
