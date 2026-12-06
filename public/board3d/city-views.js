// Board-space camera positions; inspection continues with the normal orbit controls.
const views = {
  plaza: {eye:[-1.62,2.59,4.64],at:[.33,1.78,-2.52],fov:51},
  south: {eye:[.83,3.23,6.12],at:[1.96,1.66,3.47],fov:43},
  west: {eye:[-1.40,2.89,1.07],at:[-3.42,2.25,-.98],fov:46},
  east: {eye:[3.66,2.74,4.62],at:[2.54,1.68,.98],fov:47}
};
export function cityStreetView(id,aspect) {
  const shot=views[id];if(!shot)return null;
  const [tx,ty,tz]=shot.at;
  const [dx,dy,dz]=shot.eye.map((v,i)=>v-shot.at[i]);
  const d=Math.hypot(dx,dy,dz);
  const tan=Math.tan(shot.fov*Math.PI/360)/Math.min(1,Math.max(.60,aspect));
  return {fov:2*Math.atan(tan)*180/Math.PI,pose:{tx,ty,tz,az:Math.atan2(dx,dz),el:Math.asin(dy/d),d}};
}
