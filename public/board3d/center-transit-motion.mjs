// Positions are in the host's Three.js frame (east, up, south). Time belongs to the host.
const tau=2*Math.PI;
export function createTransitPose(settings) {
  const {route,consist,runningGear,couplers}=settings,L=route.length,rad=route.bendRadius;
  const wrap=(v,m)=>v-m*Math.floor(v/m);
  const world=new Map(),cars=[];
  function make(key){const b=new Float64Array(7);b[6]=1;world.set(key,b);return b;}
  for(const id of ['A','B','C']){
    const prefix='TR01_'+id;
    const car={body:make(prefix+'_BODY'),x:0,y:0,tx:1,ty:0,bogies:[]};
    for(let j=0;j<2;j++){
      const key=prefix+'_G'+j,b={out:make(key),p:new Float64Array(5),axles:[]};
      for(let k=0;k<2;k++){
        const a=key+'_AX'+k;
        b.axles.push({out:make(a),p:new Float64Array(5),w:[make(a+'_OUT'),make(a+'_IN')]});
      }
      car.bogies.push(b);
    }
    cars.push(car);
  }
  const connections=['AB','BC'].map(i=>[make('TR01_'+i+'_SLEEVE'),make('TR01_'+i+'_ROD')]);
  function track(s,p){
    const turn=Math.floor(s/L);
    let u=wrap(s,L)+route.tangentHalfLength,heading=turn*tau;
    if(u>=L){u-=L;heading+=tau;}
    for(const segment of route.sections){
      if(u<=segment.length+1e-12){
        const d=Math.min(segment.length,u);
        if(segment.type==='line'){
          p[2]=segment.tangent[0];p[3]=segment.tangent[1];
          p[0]=segment.start[0]+p[2]*d;p[1]=segment.start[1]+p[3]*d;p[4]=heading;
        }else{
          const t=segment.startAngleRad+d/rad,c=Math.cos(t),si=Math.sin(t);
          p[0]=segment.center[0]+rad*c;p[1]=segment.center[1]+rad*si;p[2]=-si;p[3]=c;p[4]=heading+d/rad;
        }
        return;
      }
      u-=segment.length;
      if(segment.type!=='line')heading+=Math.PI/2;
    }
    throw Error('TR01 路线段长不闭合');
  }
  function write(p,x,y,z,yaw,spin=0){
    const sy=Math.sin(yaw/2),cy=Math.cos(yaw/2),ss=Math.sin(-spin/2),cs=Math.cos(-spin/2);
    p[0]=x;p[1]=z;p[2]=-y;p[3]=sy*ss;p[4]=sy*cs;p[5]=cy*ss;p[6]=cy*cs;
  }
  function sample(seconds){
    if(!Number.isFinite(seconds))throw Error('TR01 需要有限的宿主秒数');
    // All visible rotations are periodic because both wheels make whole turns per lap.
    const lead=consist.initialLeadS+wrap(seconds,consist.periodSeconds)*L/consist.periodSeconds;
    const railZ=route.railheadZ,half=runningGear.bogieHalfSpacing;
    for(let i=0;i<cars.length;i++){
      const c=cars[i],s=lead-i*consist.centerSpacing;
      for(let j=0;j<2;j++){
        const g=c.bogies[j],q=s+(j?half:-half);
        track(q,g.p);write(g.out,g.p[0],g.p[1],railZ,Math.atan2(g.p[3],g.p[2]));
        for(let k=0;k<2;k++){
          const ax=g.axles[k],d=q+(k?1:-1)*runningGear.axleHalfSpacing,p=ax.p;
          track(d,p);const yaw=Math.atan2(p[3],p[2]);
          write(ax.out,p[0],p[1],railZ,yaw);
          for(let h=0;h<2;h++){
            const n=(h?1:-1)*route.railheadCenterSpacing/2,r=h?runningGear.radiusInner:runningGear.radiusOuter;
            write(ax.w[h],p[0]-p[3]*n,p[1]+p[2]*n,railZ+r,yaw,(d-n*p[4])/r);
          }
        }
      }
      const a=c.bogies[0].p,b=c.bogies[1].p,dx=b[0]-a[0],dy=b[1]-a[1],l=Math.hypot(dx,dy);
      c.x=(a[0]+b[0])/2;c.y=(a[1]+b[1])/2;c.tx=dx/l;c.ty=dy/l;
      write(c.body,c.x,c.y,railZ,Math.atan2(dy,dx));
    }
    const h=couplers.anchorAbsU,z=railZ+couplers.heightAboveRail;
    for(let i=0;i<2;i++){
      const a=cars[i],b=cars[i+1],x=a.x-h*a.tx,y=a.y-h*a.ty,x2=b.x+h*b.tx,y2=b.y+h*b.ty;
      const yaw=Math.atan2(y2-y,x2-x);
      write(connections[i][0],x,y,z,yaw);write(connections[i][1],x2,y2,z,yaw+Math.PI);
    }
    return world;
  }
  return {sample,world};
}
export function bindTransit(scene){
  const root=scene.getObjectByName('TR01_ROOT'),mesh=scene.getObjectByName('TR01_TRAIN_SKIN');
  const config=root?.userData?.motion;
  if(!config||!mesh?.isSkinnedMesh)throw Error('缺少 TR01 运动配置或列车蒙皮');
  const solver=createTransitPose(config);
  const targets=[];
  for(const [name,pose] of solver.world){
    const object=root.getObjectByName(name);
    if(!object?.isBone)throw Error('缺少列车活动节点 '+name);
    targets.push([object,pose]);
  }
  mesh.frustumCulled=false;
  function setTime(seconds){
    solver.sample(seconds);
    for(const [node,p] of targets){
      node.position.set(p[0],p[1],p[2]);node.quaternion.set(p[3],p[4],p[5],p[6]);
    }
  }
  setTime(0);
  return {setTime};
}
