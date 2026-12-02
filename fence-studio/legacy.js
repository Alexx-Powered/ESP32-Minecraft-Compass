// Compatibility with the original workbench's approximate transform. Only the
// explicitly selected GCJ-02 export uses it; device coordinates stay in WGS84.
function toGcj([lng,lat]) {
  if(lng<72.004 || lng>137.8347 || lat<0.8293 || lat>55.8271) return [lng,lat];
  const rad=Math.PI/180, x=lng-105, y=lat-35;
  const wave=(a,b)=>2*(a+b)/3;
  const common=wave(20*Math.sin(6*x*Math.PI),20*Math.sin(2*x*Math.PI));
  let dy=-100+2*x+3*y+.2*y*y+.1*x*y+.2*Math.sqrt(Math.abs(x))+common;
  dy+=wave(20*Math.sin(y*Math.PI),40*Math.sin(y*Math.PI/3))+wave(160*Math.sin(y*Math.PI/12),320*Math.sin(y*Math.PI/30));
  let dx=300+x+2*y+.1*x*x+.1*x*y+.1*Math.sqrt(Math.abs(x))+common;
  dx+=wave(20*Math.sin(x*Math.PI),40*Math.sin(x*Math.PI/3))+wave(150*Math.sin(x*Math.PI/12),300*Math.sin(x*Math.PI/30));
  const m=1-.00669342162296594323*Math.sin(lat*rad)**2;
  const a=6378245, e=.00669342162296594323;
  return [lng+dx*Math.sqrt(m)/(a*Math.cos(lat*rad)*rad),lat+dy*m*Math.sqrt(m)/(a*(1-e)*rad)].map(n=>Number(n.toFixed(7)));
}
export function legacyFence(feature) {
  return {...feature, properties:{...feature.properties, coordinateSystem:'GCJ-02',
    sourceCoordinateSystem:'WGS84', coordinateConversion:'approximate WGS84 to GCJ-02'},
    geometry:{type:'Polygon',coordinates:[feature.geometry.coordinates[0].map(toGcj)]}};
}
