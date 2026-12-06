import { Matrix4, Vector4 } from './vendor/three.module.min.js';
import { makePracticals, practicalShader, mirrorShader, airShader } from './night-practicals.js';
import { citySky } from './city-sky.js';
import { plazaReflection } from './plaza-reflection.js';

const reflectionSamples = [17,12,8];
// All positions in these materials use the same tile coordinates as the lamps
// and paving in the editable city. A rotated or relocated board carries them.
const fragmentCommon = `
uniform mat4 nightFromWorld;
varying vec3 nightPosition;
float peakChannel(vec3 c) { return max(c.r, max(c.g, c.b)); }
float filmDisplayBand(vec3 p) {
  float repair=smoothstep(.62,.68,p.x)*(1.-smoothstep(1.15,1.23,p.x));
  float cinema=smoothstep(1.70,1.78,p.x)*(1.-smoothstep(2.47,2.57,p.x));
  return max(repair,cinema)*smoothstep(3.80,3.85,p.z)*(1.-smoothstep(3.98,4.04,p.z))*
    smoothstep(1.008,1.044,p.y)*(1.-smoothstep(1.17,1.20,p.y));
}
float panelJoint(float t) {
  float aa = max(fwidth(t), .001);
  float edge = abs(fract(t + .5) - .5);
  return (1.0 - smoothstep(.015, .015 + aa, edge)) * (1.0 - smoothstep(.15, .65, aa));
}
vec3 boardNormal(vec3 viewNormal) {
  return normalize(mat3(nightFromWorld) * inverseTransformDirection(viewNormal, viewMatrix));
}
`;

const buildings = `
  vec3 wallNormal = boardNormal(normal);
  float sky = smoothstep(.07, 1., nightLight.r);
  vec3 bounce = nightLight.gba * nightLight.gba;
  vec3 finish=texture2D(nightClass,vMapUv).rgb;
  float emitPeak = peakChannel(totalEmissiveRadiance);
  float chroma = emitPeak - min(totalEmissiveRadiance.r, min(totalEmissiveRadiance.g,totalEmissiveRadiance.b));
  float litSign = smoothstep(.07,.45,finish.r)*max(smoothstep(.08,.42,chroma),smoothstep(.35,1.05,emitPeak));
  float moon = max(0., dot(wallNormal, normalize(vec3(-.63,.68,-.34))));
  vec3 cool = vec3(.46,.57,.86) * (.105 + .28 * sky + .15 * moon);
  vec3 indirect = mix(vec3(.084,.105,.19) * (.33 + sky*.67), vec3(.88,.81,.83), litSign);
  vec3 spill = compressPractical(neonWash(nightPosition + wallNormal*.075));
  vec3 district = signColour(nightPosition);
  vec3 lightVector=neonDirection(nightPosition+wallNormal*.075);
  vec3 eye=normalize((nightFromWorld*vec4(cameraPosition,1.)).xyz-nightPosition);
  float facing=dot(wallNormal,lightVector);
  float wrap=.21+.79*smoothstep(-.38,.69,facing);
  vec3 halfway=normalize(lightVector+eye+vec3(.0001));
  float varnish=pow(max(0.,dot(wallNormal,halfway)),mix(12.,53.,metalnessFactor));
  vec2 face = abs(wallNormal.x) > abs(wallNormal.z) ? nightPosition.zy : nightPosition.xy;
  float roof = smoothstep(.6,.92,wallNormal.y);
  float seams = mix(max(panelJoint(face.x * 5.4), panelJoint(face.y * 7.5)),
                    max(panelJoint(nightPosition.x * 5.4), panelJoint(nightPosition.z * 2.7)), roof);
  float rawSteel = (1. - litSign) * finish.g;
  vec3 litSurface = totalDiffuse * cool + totalSpecular * (.19 + .39*sky);
  float patina = .83+.17*surfaceNoise(face*vec2(17.,12.))+.08*surfaceNoise(face*vec2(30.,2.));
  vec3 receiver = vec3(.052) + .69*sqrt(max(vec3(0.),diffuseColor.rgb));
  outgoingLight = litSurface * (1. - .29*seams*rawSteel) * patina + totalEmissiveRadiance * indirect
    + bounce * (.019+.21*sqrt(max(diffuseColor.rgb,vec3(0.))))
    + spill*(receiver*wrap+(.035+.44*finish.g)*varnish)*(1.-.19*seams);
  // Aluminium lips and painted sheet catch narrow coloured highlights while
  // recessed shadow panels keep their local black level.
  float grazing=pow(1.-max(0.,dot(eye,wallNormal)),3.);
  outgoingLight+=finish.g*spill*(.045+.27*grazing)*(.35+.65*varnish);
  outgoingLight*=mix(1.,.54+.46*smoothstep(.018,.36,peakChannel(outgoingLight)),1.-litSign);
  if(finish.b>.9 && litSign>.36) {
    float row=nightPosition.y*133.;
    float diode=(.95+.05*cos(6.2831853*row)*(1.-smoothstep(.16,.48,fwidth(row))));
    float peak=peakChannel(outgoingLight), excess=max(0.,peak-.31);
    outgoingLight*=diode*min(1.,(.31+excess/(1.+excess/.71))/max(.0001,peak));
  }
  if (nightPosition.x>1.58 && nightPosition.x<2.87 && nightPosition.z< -3.13 && nightPosition.z> -4.03 && nightPosition.y>.81) {
    vec3 crownDirection=normalize(vec3(3.85,4.84,-3.70)-nightPosition);
    vec3 viewDir=normalize((nightFromWorld*vec4(cameraPosition,1.)).xyz-nightPosition);
    float rim=pow(max(0.,dot(wallNormal,normalize(crownDirection+viewDir))),14.);
    float side=max(0.,dot(wallNormal,crownDirection));
    float upper=smoothstep(2.,4.20,nightPosition.y)*(1.-litSign);
    outgoingLight+=vec3(.18,.62,1.)*(.13*side+.53*rim)*upper;
    float backRim=pow(max(0.,dot(wallNormal,normalize(vec3(-.92,.10,.29)+viewDir))),15.);
    outgoingLight+=vec3(.51,.016,.125)*backRim*upper*.36;
    // The six original ground uplights sit beneath the two sets of armour
    // fins. Each beam cuts a warm sliver up the actual rib that receives it.
    float gx=abs(nightPosition.x-2.2271);
    float beam=max(exp(-pow((gx-.123)/.045,2.)),max(exp(-pow((gx-.235)/.048,2.)),exp(-pow((gx-.355)/.052,2.))));
    float front=smoothstep(-3.69,-3.17,nightPosition.z);
    outgoingLight+=vec3(.31,.12,.021)*beam*front*pow(max(0.,1.-(nightPosition.y-.83)/2.9),1.9)*(1.-litSign);
  }
  if (nightPane.a > .975) {
    outgoingLight=mix(outgoingLight,vec3(.80,.69,.51)*(.79+.17*sky+.06*moon),.78);
  } else if (nightPane.a > .15) {
    vec2 g = clamp(nightPane.xy,0.,1.);
    float seed = nightPane.z;
    vec2 aa = min(fwidth(g)*.7,vec2(.25));
    vec2 jamb = smoothstep(vec2(.012),vec2(.050)+aa,min(g,1.-g));
    float pane = jamb.x*jamb.y;
    float bar = abs(g.x - (.41+.15*seed));
    float mullion = 1.-smoothstep(.017,.043+aa.x,bar);
    float transom = 1.-smoothstep(.025,.063+aa.y,abs(g.y-.76));
    float blinds = (1.-smoothstep(.09,.16+aa.y*3.,abs(fract(g.y*5.+seed)-.5)))
      * smoothstep(.58,.67,g.y) * smoothstep(.27,.48,seed);
    float room = pane * (1.-.70*mullion) * (1.-.65*transom) * (1.-.47*blinds);
    float lamp = smoothstep(.22,.97,g.y) * (.56+.44*smoothstep(.15,.84,g.x));
    if (nightPane.a>.59) {
      float warm = smoothstep(.62,.82,seed);
      vec3 tube = mix(district,vec3(1.,.49,.14),warm);
      float outputLevel=.74+.70*seed;
      outgoingLight = outgoingLight*(.15+.16*room) + tube*room*(.27+lamp*.95)*outputLevel;
    } else {
      float occupied = nightPane.a<.34 ? smoothstep(.35,.64,seed) : smoothstep(.71,.91,seed);
      vec3 interior = mix(district,vec3(1.,.42,.10),step(.83,seed));
      outgoingLight = outgoingLight*(.45+.29*room) + interior*occupied*room*(.12+.72*lamp);
    }
    float display=filmDisplayBand(nightPosition);
    if(display>.01)outgoingLight=mix(outgoingLight,outgoingLight*.18+
      mix(vec3(.023,.33,1.12),vec3(.032,.75,1.26),seed)*room*(.59+.64*lamp),display);
  }
`;

const paving = `
  vec2 plan = clamp(nightPosition.xz / nightFieldWidth + .5,0.,1.);
  vec4 field = texture2D(aoMap, (plan*383.+.5)/768.);
  vec3 bounce = field.gba * field.gba;
  vec3 upN = boardNormal(normal);
  vec3 n = normalize(mix(vec3(0.,1.,0.),upN,.56));
  vec3 toEye = normalize((nightFromWorld * vec4(cameraPosition,1.)).xyz - nightPosition);
  vec3 reflections = vec3(0.);
  for (int k=0;k<NIGHT_SOURCES;k++) {
    vec3 toLight = nightSource[k].xyz - nightPosition;
    float d2 = max(.009, dot(toLight,toLight));
    vec3 halfDir = normalize(toEye + toLight * inversesqrt(d2));
    float lobe = pow(max(0.,dot(n,halfDir)), mix(168.,78.,nightSource[k].w));
    reflections += nightColour[k].rgb * (nightColour[k].a * lobe / (.30 + .78*d2));
  }
  // Preserve the colour of small reflected sources through the tone mapper.
  reflections /= 1. + 1.3 * peakChannel(reflections);
  float exposure = .41 + .42*field.r;
  float radius = length(nightPosition.xz);
  float apron = smoothstep(1.48,1.56,radius) * (1.-smoothstep(2.02,2.12,radius));
  float joint = panelJoint(radius*7.)*apron;
  vec2 uv=nightPosition.xz;
  float puddle=surfaceNoise(uv*vec2(4.4,5.1))*.70+surfaceNoise(uv*vec2(12.,16.))*.30;
  float film=smoothstep(.26,.68,puddle);
  float course=floor(uv.y*5.7);
  vec2 slab=vec2(uv.x*3.4+.5*mod(course,2.),uv.y*5.7);
  float grout=max(panelJoint(slab.x),panelJoint(slab.y));
  float grain=surfaceNoise(uv*vec2(38.,83.));
  float broken=(.19+.81*film)*(.77+.23*grain)*(1.-.61*grout);
  vec2 ripple=vec2(surfaceNoise(uv*vec2(7.,33.)),surfaceNoise(uv.yx*vec2(10.,46.)))-.5;
  vec3 reflected = reflect(-toEye,normalize(n+vec3(ripple.x,0.,ripple.y)*(.022+.055*film)));
  vec3 streetImage = vec3(0.);
  float through = 1.;
  if (upN.y>.55) {
    for (int sampleIndex=0;sampleIndex<17;sampleIndex++) {
      if(sampleIndex>=nightSteps) break;
      float part=float(sampleIndex+1)/float(nightSteps);
      float distanceAlong=.04+1.50*part+2.75*part*part;
      vec3 at=nightPosition + reflected*distanceAlong;
      float level=floor((at.y-.71)/.12);
      vec2 grid=at.xz/nightFieldWidth+.5;
      if(level>=32. || min(grid.x,grid.y)<0. || max(grid.x,grid.y)>1.) break;
      vec2 tile=vec2(mod(max(level,0.),8.),4.+floor(max(level,0.)/8.));
      vec4 voxel=texture2D(aoMap,(tile*96.+.5+grid*95.)/768.);
      float hit=voxel.a*.75;
      streetImage+=through*hit*voxel.rgb*voxel.rgb*(2.6/(1.+.28*distanceAlong));
      through*=1.-hit;
      if(through<.06)break;
    }
  }
  float wet = (1.-smoothstep(.24,.86,roughnessFactor))*(1.-.25*joint);
  vec3 oldBounce = totalEmissiveRadiance * mix(.83,.34,smoothstep(.025,.33,peakChannel(totalEmissiveRadiance)));
  vec3 groundSpill=compressPractical(neonWash(nightPosition+vec3(0.,.04,0.)));
  vec3 returnLight=upN.y>.55 ? wetSigns(nightPosition,reflected,1.-film,broken) : vec3(0.);
  float polished=plazaMirrorActive*(1.-smoothstep(1.44,1.50,radius))*smoothstep(.72,.92,upN.y);
  vec3 cityInStone=vec3(0.);
  if(polished>.01) {
    vec4 projected=plazaMirrorClip*vec4(nightPosition,1.);
    vec2 sampleUV=projected.xy/max(projected.w,.001)*.5+.5;
    float edge=min(min(sampleUV.x,sampleUV.y),min(1.-sampleUV.x,1.-sampleUV.y));
    polished*=smoothstep(0.,.035,edge)*step(.001,projected.w);
    float depth=pow(1.-clamp(dot(toEye,n),0.,1.),2.);
    vec2 offset=ripple*(.003+.005*(1.-film));
    vec3 ink=texture2D(plazaMirror,sampleUV+offset,1.8-1.25*film).rgb;
    float brightness=peakChannel(ink);
    float colour=(brightness-min(ink.r,min(ink.g,ink.b)))/(.02+brightness);
    // Diffuse ivory returns a quiet silhouette at steep angles. Grazing
    // views still pick out the reversed lettering and coloured screen faces.
    cityInStone=ink*(.061+.43*depth+.23*smoothstep(.06,.72,brightness))*
      mix(.19,1.,smoothstep(.15,.69,colour))*
      (.18+.82*film)*(.78+.22*grain)*(1.-.77*grout);
  }
  outgoingLight = totalDiffuse * vec3(.43,.59,.94)*exposure*(.74-.20*joint)
    + totalSpecular*.40 + oldBounce*vec3(.39,.43,.54)
    + bounce*.063 + groundSpill*(.042+.085*broken)
    + reflections*(.23+.51*broken) + returnLight*(.51+.47*wet)*(1.-.28*polished)
    + streetImage*(.12+.75*wet)*(.40+.6*broken)*(1.-.58*polished)+cityInStone*polished;
  if(upN.y>.75)outgoingLight+=wetStripReturns(nightPosition,reflected,film,grout,grain);
  if (radius < 1.64) {
    float occlusion = 0.;
    float ivory = 0.;
    for (int k=0;k<2;k++) {
      if (k >= nightDiceCount) break;
      vec3 extent = nightDieExtent[k].xyz;
      float roundEdge = nightDieExtent[k].w;
      vec3 local = (nightToDie[k]*vec4(nightPosition,1.)).xyz;
      vec3 q = abs(local) - extent + roundEdge;
      float gap = max(0.,length(max(q,vec3(0.))) + min(peakChannel(q),0.) - roundEdge);
      vec3 key = mat3(nightToDie[k])*normalize(vec3(-8.,15.,10.));
      vec3 s = abs(local + .31*key) - extent + roundEdge;
      float penumbra = length(max(s,vec3(0.))) + min(peakChannel(s),0.) - roundEdge;
      occlusion = max(occlusion,.75*exp(-11.8*gap) + .18*(1.-smoothstep(-.04,.22,penumbra)));
      float t = (nightDieHeight[k] - nightPosition.y) / max(reflected.y,.04);
      vec3 mirrored = local + mat3(nightToDie[k])*reflected*t;
      vec3 bb = abs(mirrored)-extent + roundEdge;
      float edge = length(max(bb,vec3(0.))) + min(peakChannel(bb),0.) - roundEdge;
      ivory += (1.-smoothstep(-.13,.24,edge)) / (1.+3.*t*t);
    }
    outgoingLight *= 1.-clamp(occlusion,0.,.92);
    outgoingLight += vec3(.108,.088,.064)*ivory*(1.-occlusion)*(1.-polished);
  }
`;

// RT01 has a raised guide light on both faces of the 0.260-wide girder.
// The falloff lights its immediate metal lip in addition to the 0.009-wide core.
const viaduct = `
  vec2 q = abs(nightPosition.xz) - vec2(3.16);
  float track = length(max(q,vec2(0.))) + min(max(q.x,q.y),0.) - 1.06;
  float lateral = abs(abs(track)-.13);
  float height = abs(nightPosition.y-1.7115);
  float core = exp(-lateral*155. - height*125.);
  float fringe = exp(-lateral*51. - height*36.);
  float metal = smoothstep(.52,.88,boardNormal(normal).y);
  vec3 railSpill=compressPractical(neonWash(nightPosition+boardNormal(normal)*.05));
  float railFacing=dot(boardNormal(normal),neonDirection(nightPosition+boardNormal(normal)*.05));
  outgoingLight = totalDiffuse*vec3(.27,.38,.54) + totalSpecular*(.39 + .30*metal)
    + totalEmissiveRadiance*vec3(.93,.88,.90)
    + vec3(1.65,.53,.048)*core + vec3(.30,.072,.013)*fringe
    + railSpill*(.034+.115*metal)*(.31+.69*smoothstep(-.33,.70,railFacing));
`;

const fittings = `
  vec3 signNormal=boardNormal(normal);
  vec3 spill=compressPractical(neonWash(nightPosition+signNormal*.04));
  float orientation=.22+.78*smoothstep(-.38,.69,dot(signNormal,neonDirection(nightPosition+signNormal*.04)));
  float letter=peakChannel(totalEmissiveRadiance);
  vec3 hue=signColour(nightPosition);
  vec3 design=totalEmissiveRadiance;
  if(neonShop==1) {
    float warm=clamp((design.r-design.b)/(letter+.02),0.,1.);
    design=mix(design,hue*letter,.53*warm);
    design=mix(design,vec3(.025,.55,1.15)*letter*1.70,filmDisplayBand(nightPosition));
  }
  outgoingLight=totalDiffuse*vec3(.33,.43,.60)+totalSpecular*.62+
    design+spill*orientation*(vec3(.035)+.25*sqrt(max(diffuseColor.rgb,vec3(0.))));
`;

const trainFinish=`
  float paint=floor(vMapUv.x*32.);
  vec3 trainN=boardNormal(normal);
  vec3 trainSpill=compressPractical(neonWash(nightPosition+trainN*.055));
  float top=clamp(trainN.y,0.,1.);
  trainSpill*=vec3(1.-.63*top,1.-.25*top,1.-.23*top);
  outgoingLight=totalDiffuse*vec3(.43,.54,.70)+totalSpecular*.76+totalEmissiveRadiance+
    trainSpill*(.05+.23*sqrt(max(diffuseColor.rgb,vec3(0.))));
  if(abs(paint-15.)<.1)outgoingLight+=vec3(.025,.44,1.25);
  if(abs(paint-16.)<.1)outgoingLight+=vec3(.008,.07,.16);
`;
const diceFinish=`
  if(nightActive>.5) {
    vec3 normalAtDie=boardNormal(normal);
    vec3 sideR=normalize(vec3(-2.31,2.55,1.18)-nightPosition);
    vec3 sideB=normalize(vec3(1.96,1.59,-1.31)-nightPosition);
    vec3 eye=normalize((nightFromWorld*vec4(cameraPosition,1.)).xyz-nightPosition);
    float side=1.-smoothstep(.25,.88,normalAtDie.y);
    float red=pow(max(0.,dot(normalAtDie,normalize(eye+sideR))),16.);
    float blue=pow(max(0.,dot(normalAtDie,normalize(eye+sideB))),16.);
    outgoingLight*=mix(1.,.88,side);
    outgoingLight+=side*(vec3(.21,.018,.044)*red+vec3(.012,.095,.23)*blue);
  }
`;

export function createCityNight(group, scene, getDice, getQuality, requestRender) {
  const practicals=makePracticals(requestRender);
  const mirror=plazaReflection(scene,group,getQuality);
  const fromWorld = new Matrix4();
  const sky=citySky(practicals,fromWorld);
  group.add(sky);
  const last = new Matrix4();
  const toDie = [new Matrix4(), new Matrix4()];
  const extents = [new Vector4(), new Vector4()];
  const heights = new Float32Array(2);
  const count = {value:0};
  const steps = {value:17};
  const geometrySeen = [null,null];
  const diceMaterials=new WeakSet();
  const preparedDice=new WeakSet();
  const activeCity={value:0};
  function syncSpace() {
    group.updateWorldMatrix(true,false);
    if (!last.equals(group.matrixWorld)) {
      last.copy(group.matrixWorld);
      fromWorld.copy(last).invert();
    }
    const active = getDice();
    activeCity.value=group.parent?.visible?1:0;
    steps.value = reflectionSamples[getQuality()] || 8;
    count.value = Math.min(active.length,2);
    for (let i=0;i<count.value;i++) {
      const die = active[i];
      if(activeCity.value && !preparedDice.has(die)) {
        prepare('dice',die);preparedDice.add(die);
      }
      die.updateWorldMatrix(true,false);
      toDie[i].multiplyMatrices(fromWorld, die.matrixWorld);
      heights[i] = toDie[i].elements[13];
      toDie[i].invert();
      if (geometrySeen[i] !== die.geometry) {
        geometrySeen[i] = die.geometry;
        if (!die.geometry.boundingBox) die.geometry.computeBoundingBox();
        const {min,max} = die.geometry.boundingBox;
        extents[i].set((max.x-min.x)/2,(max.y-min.y)/2,(max.z-min.z)/2,die.userData.cornerRadius || 0);
      }
    }
  }
  function prepare(id, root) {
    if(id!=='center-plaza')mirror.add(root);
    const seen = new Set();
    root.traverse(mesh => {
      if (!mesh.isMesh) return;
      for (const material of Array.isArray(mesh.material) ? mesh.material : [mesh.material]) {
        if (seen.has(material)) continue;
        let kind = null;
        if (id === 'center-buildings' && mesh.geometry.hasAttribute('_night_light')) kind = 'walls';
        if (id === 'center-plaza' && material.aoMap && material.userData.reflectionLights?.length) kind = 'paving';
        if (id === 'center-transit' && material.name.includes('轨梁')) kind = 'viaduct';
        if (id === 'center-transit' && mesh.isSkinnedMesh) kind = 'train';
        if ((id === 'center-facades' || id === 'center-neon') && material.isMeshStandardMaterial) kind = 'fittings';
        if(id==='dice' && material.isMeshStandardMaterial && !diceMaterials.has(material)){
          kind='dice';diceMaterials.add(material);
        }
        if (!kind) continue;
        seen.add(material);
        const lights = material.userData.reflectionLights || [];
        const sources = lights.map(l => new Vector4(...l.p,l.radius));
        const colours = lights.map(l => new Vector4(...l.rgb,l.gain));
        material.customProgramCacheKey = () => 'central-night-2-' + kind + '-' + lights.length;
        const initial=material.onBeforeCompile;
        material.onBeforeCompile = (shader,renderer) => {
          initial.call(material,shader,renderer);
          shader.uniforms.nightFromWorld = {value:fromWorld};
          shader.uniforms.neonField = {value:practicals.texture};
          shader.uniforms.mistSource = {value:practicals.mistPositions};
          shader.uniforms.mistColour = {value:practicals.mistColours};
          shader.vertexShader = shader.vertexShader
            .replace('#include <common>', '#include <common>\nuniform mat4 nightFromWorld;\nvarying vec3 nightPosition;\n' +
            (kind === 'walls' ? 'attribute vec4 _night_light, _night_pane; varying vec4 nightLight,nightPane;' : ''))
            .replace('#include <project_vertex>', '#include <project_vertex>\nnightPosition=(nightFromWorld*modelMatrix*vec4(transformed,1.)).xyz;\n' +
              (kind === 'walls' ? 'nightLight=_night_light; nightPane=_night_pane;' : ''));
          let decl = '';
          if (kind==='dice') {
            decl='uniform float nightActive;';shader.uniforms.nightActive=activeCity;
          }
          if (kind === 'walls') {
            decl = 'varying vec4 nightLight,nightPane; uniform sampler2D nightClass;';
            shader.uniforms.nightClass={value:practicals.materials};
          }
          if (kind === 'fittings') {
            shader.uniforms.neonShop={value:id==='center-facades'?1:0};
            decl='uniform int neonShop;';
          }
          if (kind === 'paving') {
            shader.uniforms.plazaMirrorActive=mirror.active;
            shader.uniforms.plazaMirrorClip=mirror.matrix;
            shader.uniforms.plazaMirror=mirror.image;
            shader.uniforms.nightSource = {value:sources};
            shader.uniforms.nightColour = {value:colours};
            shader.uniforms.nightFieldWidth = {value:material.userData.nightFieldWidth};
            shader.uniforms.nightToDie = {value:toDie};
            shader.uniforms.nightDieExtent = {value:extents};
            shader.uniforms.nightDieHeight = {value:heights};
            shader.uniforms.nightDiceCount = count;
            shader.uniforms.nightSteps = steps;
            shader.uniforms.panelPosition = {value:practicals.positions};
            shader.uniforms.panelFace = {value:practicals.faces};
            shader.uniforms.panelFlux = {value:practicals.colours};
            for(const key of ['stripCenter','stripRight','stripUp','stripLight'])shader.uniforms[key]={value:practicals[key]};
            decl = '#define NIGHT_SOURCES ' + lights.length + '\nuniform float nightFieldWidth;\nuniform vec4 nightSource[NIGHT_SOURCES],nightColour[NIGHT_SOURCES];\nuniform mat4 nightToDie[2]; uniform vec4 nightDieExtent[2]; uniform float nightDieHeight[2]; uniform int nightDiceCount,nightSteps;';
            shader.fragmentShader = shader.fragmentShader.replace('#include <aomap_fragment>', '');
            decl+='\n#define NEON_PANELS '+practicals.positions.length+'\n'+mirrorShader;
            decl+='\nuniform float plazaMirrorActive; uniform mat4 plazaMirrorClip; uniform sampler2D plazaMirror;';
          }
          shader.fragmentShader = shader.fragmentShader
            .replace('#include <common>', '#include <common>\n' + fragmentCommon + '\n' + practicalShader + '\n'+airShader+'\n' + decl)
            .replace('#include <opaque_fragment>', ({walls:buildings,paving,viaduct,fittings,train:trainFinish,dice:diceFinish})[kind] +
              (kind==='dice'?'':'\noutgoingLight+=signMist((nightFromWorld*vec4(cameraPosition,1.)).xyz,nightPosition);')+
              '\n#include <opaque_fragment>');
        };
        material.needsUpdate = true;
      }
    });
  }
  return {prepare,syncSpace, dispose(){
    mirror.dispose();
    sky.removeFromParent();sky.material.dispose();sky.geometry.dispose();
    practicals.texture.dispose();practicals.materials.dispose();
  }};
}
