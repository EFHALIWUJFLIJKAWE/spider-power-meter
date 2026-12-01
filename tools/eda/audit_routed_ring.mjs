import fs from 'node:fs';
import path from 'node:path';
import {createHash} from 'node:crypto';
import {parse, child, children, value} from './kicad_sexpr.mjs';

const [directory] = process.argv.slice(2);
const file='Spider_RevA_Ring_REVIEW.kicad_pcb';
const bytes=fs.readFileSync(path.join(directory,file));
const board=parse(bytes.toString('utf8'));
const drc=JSON.parse(fs.readFileSync(path.join(directory,'pcb-drc.json'),'utf8'));
const fps=children(board,'footprint');
const coords=(node,key)=>child(node,key).slice(1).map(Number);
const id=node=>value(child(node,'uuid')?.[1]);
const netOf=new Map(children(board,'net').map(n=>[n[1],value(n[2])]));
const padMap=new Map();
for(const fp of fps) {
  const ref=value(children(fp,'property').find(x=>value(x[1])==='Reference')[2]);
  const [x,y,angle=0]=coords(fp,'at'), r=angle*Math.PI/180;
  for(const p of children(fp,'pad')) {
    const pin=value(p[1]); if(!pin) continue;
    const [u,v]=coords(p,'at');
    const pos=[x+u*Math.cos(r)+v*Math.sin(r),y-u*Math.sin(r)+v*Math.cos(r)];
    const key=ref+'.'+pin;
    padMap.set(key,[...(padMap.get(key)||[]),pos]);
  }
}
const copper=['F.Cu','In1.Cu','In2.Cu','B.Cu'];
const segs=children(board,'segment'), vias=children(board,'via');
function routeLength(name,a,b) {
  const graph=new Map(), key=(layer,pt)=>layer+':'+pt.map(n=>n.toFixed(6)).join(',');
  const link=(u,v,cost)=>{
    if(!graph.has(u))graph.set(u,[]); if(!graph.has(v))graph.set(v,[]);
    graph.get(u).push([v,cost]); graph.get(v).push([u,cost]);
  };
  for(const s of segs.filter(s=>netOf.get(child(s,'net')[1])===name)) {
    const l=value(child(s,'layer')[1]),u=coords(s,'start'),v=coords(s,'end');
    link(key(l,u),key(l,v),Math.hypot(u[0]-v[0],u[1]-v[1]));
  }
  for(const v of vias.filter(v=>netOf.get(child(v,'net')[1])===name)) {
    const [l,r]=child(v,'layers').slice(1).map(n=>copper.indexOf(value(n)));
    const pt=coords(v,'at');
    for(let i=Math.min(l,r);i<Math.max(l,r);i++)link(key(copper[i],pt),key(copper[i+1],pt),0);
  }
  const from=key('F.Cu',padMap.get(a)[0]),to=key('F.Cu',padMap.get(b)[0]), dist=new Map([[from,0]]);
  const pending=new Set(graph.keys());
  while(pending.size){
    const next=[...pending].filter(k=>dist.has(k)).sort((x,y)=>dist.get(x)-dist.get(y))[0];
    if(!next)break;
    pending.delete(next);
    if(next===to)return +dist.get(next).toFixed(3);
    for(const [p,len] of graph.get(next)) if(pending.has(p)&&dist.get(next)+len<(dist.get(p)??Infinity))dist.set(p,dist.get(next)+len);
  }
  return null;
}
const pair=[routeLength('/USB_DP','J4.A6','U1.AD6'),routeLength('/USB_DM','J4.A7','U1.AD4')];
const l3=children(board,'zone').find(z=>value(child(z,'layer')?.[1])==='In2.Cu'&&value(child(z,'net_name')?.[1])==='/GND');
const polygons=l3 ? children(l3,'filled_polygon').map(p=>children(child(p,'pts'),'xy').map(pt=>pt.slice(1).map(Number))) : [];
function inside([x,y], points) {
  let hit=false;
  for(let i=0,j=points.length-1;i<points.length;j=i++) {
    const [ax,ay]=points[i], [bx,by]=points[j];
    if((ay>y)!==(by>y)&&x<(bx-ax)*(y-ay)/(by-ay)+ax) hit=!hit;
  }
  return hit;
}
function l3Reference(name) {
  if(!polygons.length) return null;
  let total=0, noGround=0;
  for(const s of segs.filter(s=>netOf.get(child(s,'net')[1])===name&&value(child(s,'layer')[1])==='B.Cu')) {
    const a=coords(s,'start'), b=coords(s,'end'), len=Math.hypot(b[0]-a[0],b[1]-a[1]);
    const samples=Math.ceil(len/.025);
    for(let i=0;i<samples;i++) {
      const t=(i+.5)/samples, p=a.map((x,j)=>x+(b[j]-x)*t);
      if(!polygons.some(polygon=>inside(p,polygon))) noGround+=len/samples;
    }
    total+=len;
  }
  return {bottomLengthMm:+total.toFixed(2), noGroundAtCenterlineMm:+noGround.toFixed(2)};
}
const report={
  board:file, sha256:createHash('sha256').update(bytes).digest('hex'),
  kicadBoardVersion:Number(child(board,'version')[1]), components:fps.length,
  layers:copper, segments:segs.length, throughVias:vias.filter(v=>!v.includes('micro')&&!v.includes('blind')).length,
  microvias:vias.filter(v=>v.includes('micro')).length,
  refillSaved:children(board,'zone').filter(z=>children(z,'filled_polygon').length).map(z=>value(child(z,'layer')?.[1])),
  usbPlanarLengthMm:{dp:pair[0],dm:pair[1],skew:pair.every(v=>v!==null)?+Math.abs(pair[0]-pair[1]).toFixed(3):null},
  usbBottomReferenceSamples:{stepMm:.025, dp:l3Reference('/USB_DP'), dm:l3Reference('/USB_DM')},
  rfPlanarLengthMm:{
    chipToMatch:routeLength('/RF_CHIP','U1.H23','L3.1'),
    matchToConnector:routeLength('/RF_ANT','L3.2','J3.1'),
    matchToOutputShunt:routeLength('/RF_ANT','L3.2','C37.1'),
  },
  unconnected:drc.unconnected_items.length, schematicParity:drc.schematic_parity.length,
  errors:drc.violations.filter(v=>v.severity==='error').map(v=>({type:v.type, description:v.description})),
  warnings:drc.violations.filter(v=>v.severity==='warning').map(v=>({type:v.type, description:v.description})),
  nativeEasyEdaImportVerified:false, fabricationApproved:false
};
if(new Set([...segs,...vias].map(id)).size!==segs.length+vias.length) throw new Error('Duplicate copper UUID');
fs.writeFileSync(path.join(directory,'delivery-verification.json'),JSON.stringify(report,null,2)+'\n');

const padFile=path.join(directory,'PCB_Pad_Net_Map.csv');
const lines=fs.readFileSync(padFile,'utf8').trimEnd().split(/\r?\n/), used=new Map();
for(let i=1;i<lines.length;i++) {
  const matches=[...lines[i].matchAll(/"((?:[^"]|"")*)"/g)];
  if(matches.length!==6) throw new Error(`Unexpected pad map line ${i+1}`);
  const fields=matches.map(m=>m[1]),key=fields[0]+'.'+fields[1];
  const occurrence=used.get(key)||0,pt=padMap.get(key)?.[occurrence];
  used.set(key,occurrence+1);
  if(!pt) continue;
  fields.splice(3,2,...pt.map(n=>String(+n.toFixed(5))));
  lines[i]=fields.map(s=>'"'+s+'"').join(',');
}
fs.writeFileSync(padFile,lines.join('\r\n')+'\r\n');
console.log(JSON.stringify(report,null,2));
