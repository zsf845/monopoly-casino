// Fit a single perspective frustum to the outer game board and the city skyline.
// +Z faces the south edge. A shallow turn keeps START at lower right and reveals
// the west and east advertising faces across the original plaza.
export function centralNearPlane(distance) {
  // The inset stone is less than one thousandth of a square thick. Give a
  // distant board more depth precision, while preserving the close pawn view.
  return Math.max(.085,Math.min(1.35,.085+.029*(distance-4)));
}
export function cityOverview(points,aspect,fov) {
  const az=.18,el=aspect<.8?.93:aspect>1.7?.77:.82;
  const ca=Math.cos(az),sa=Math.sin(az),ce=Math.cos(el),se=Math.sin(el);
  const tan=Math.tan(fov*Math.PI/360),mx=.955*tan*aspect,my=.94*tan,baseY=.75;
  let left=-Infinity,right=Infinity,bottom=-Infinity,top=Infinity;
  for(const [x,y,z] of points){
    const depth=x*sa*ce+(y-baseY)*se+z*ca*ce;
    const u=x*ca-z*sa,v=-x*sa*se+(y-baseY)*ce-z*ca*se;
    left=Math.max(left,u+mx*depth);right=Math.min(right,u-mx*depth);
    bottom=Math.max(bottom,v+my*depth);top=Math.min(top,v-my*depth);
  }
  const sx=(left+right)*.5,sy=(bottom+top)*.5,d=Math.max((left-right)/(2*mx),(bottom-top)/(2*my));
  return {tx:sx*ca-sy*sa*se,ty:baseY+sy*ce,tz:-sx*sa-sy*ca*se,az,el,d};
}
