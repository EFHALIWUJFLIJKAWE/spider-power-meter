import assert from 'node:assert/strict';
import {execFileSync} from 'node:child_process';
import {createHash} from 'node:crypto';
import fs from 'node:fs';
import {activeRecords, componentAttributes, readNativeText} from './native.mjs';

const [importFile, savedFile, drcFile] = process.argv.slice(2);
assert(importFile && savedFile && drcFile);
const mm = 0.0254;
const round = n => +n.toFixed(6);
const coord = (x,y) => [x * mm, -y * mm];
const tar = (...args) => execFileSync('tar.exe', args, {encoding:'utf8',maxBuffer:16<<20});
const open = file => {
  const member = 'Spider RevA CaseUSB R6 Clearance REVIEW.epru';
  assert(tar('-tf',file).split(/\r?\n/).includes(member));
  const docs = [...readNativeText(tar('-xOf',file,member)).values()];
  const pcb = docs.find(d=>d.type==='PCB');
  assert.equal(activeRecords(pcb,'META')[0].body.title,'Spider_RevA_Ring_R6');
  return {pcb, docs};
};
const [initial, final] = [importFile,savedFile].map(open);
const {pcb} = final;
const bodies = (p,t) => activeRecords(p,t).map(r=>[r.id,r.body]).sort((a,b)=>a[0].localeCompare(b[0]));
for (const type of ['LINE','VIA','PAD_NET','POLY','FILL','REGION','POUR','LAYER_PHYS','RULE']) {
  assert.deepEqual(bodies(pcb,type),bodies(initial.pcb,type),type);
}
const parts = p => activeRecords(p,'COMPONENT').map(r=>[
  componentAttributes(p,r.id).Designator, +r.body.x.toFixed(4), +r.body.y.toFixed(4), r.body.angle,
  r.body.layerId, r.body.attrs['3D Model'], r.body.attrs['3D Model Transform'],
]).sort((a,b)=>a[0].localeCompare(b[0]));
assert.deepEqual(parts(pcb),parts(initial.pcb));
assert.equal(parts(pcb).length,81);
const modelCount=parts(pcb).filter(r=>r[5]).length;
assert.equal(modelCount,71);
const pours=activeRecords(pcb,'POUR');
assert.deepEqual(pours.map(r=>[r.body.layerId,r.body.netName]).sort(),[[15,'GND'],[16,'GND']]);
const filled=activeRecords(pcb,'POURED');
assert.equal(filled.length,2);
for (const r of pours) {
  assert(filled.find(f=>JSON.parse(f.id)[1]===r.id)?.body.pourFill.some(v=>v.path.length));
}
const allVias=activeRecords(pcb,'VIA').map(({body:d})=>({
  pos:coord(d.centerX,d.centerY), net:d.netName, hole:d.holeDiameter*mm, land:d.viaDiameter*mm,
  isBlind:d.viaType==='BLIND', rule:d.ruleName,
}));
const blind=allVias.filter(v=>v.isBlind);
assert.equal(allVias.length,207);
assert.equal(blind.length,38);
for (const via of blind) {
  assert.deepEqual([round(via.land),round(via.hole),via.rule],[0.330,0.125,'1-2']);
}
const layerPair=activeRecords(pcb,'RULE').find(r=>JSON.parse(r.id)[2]==='blindVia1');
assert.deepEqual(layerPair.body.ruleContext.blinds.content,[{
  name:'1-2',staLayerId:1,endLayerId:15,viaSizeRule:'SPM_Microvia_033_0125',
}]);
let sameNetHoleGap=Infinity, diffNetHoleGap=Infinity, holeToEdge=Infinity, holeToTrack=Infinity;
const tracks=activeRecords(pcb,'LINE');
assert.equal(tracks.length,786);
for (const via of blind) {
  const r=Math.hypot(via.pos[0]-75,via.pos[1]-75);
  holeToEdge=Math.min(holeToEdge,Math.min(r-27,43-r)-via.hole/2);
  for (const other of allVias) {
    if (other===via) continue;
    const gap=Math.hypot(via.pos[0]-other.pos[0],via.pos[1]-other.pos[1])-(via.hole+other.hole)/2;
    if (other.net===via.net) sameNetHoleGap=Math.min(sameNetHoleGap,gap);
    else diffNetHoleGap=Math.min(diffNetHoleGap,gap);
  }
  for (const {body:t} of tracks) {
    if (![1,15].includes(t.layerId)||t.netName===via.net) continue;
    const [ax,ay]=coord(t.startX,t.startY), [bx,by]=coord(t.endX,t.endY);
    const dx=bx-ax,dy=by-ay,px=via.pos[0]-ax,py=via.pos[1]-ay;
    const along=Math.max(0,Math.min(1,(px*dx+py*dy)/(dx*dx+dy*dy)));
    holeToTrack=Math.min(holeToTrack,Math.hypot(px-along*dx,py-along*dy)-(via.hole+t.width*mm)/2);
  }
}
assert(holeToEdge>=0.35 && sameNetHoleGap>=0.13 && diffNetHoleGap>=0.24 && holeToTrack>=0.1524);
const u3=activeRecords(pcb,'COMPONENT').find(c=>componentAttributes(pcb,c.id).Designator==='U3');
const fp=componentAttributes(pcb,u3.id).Footprint;
const fpOf=d=>d.find(f=>f.type==='FOOTPRINT'&&f.uuid===fp);
assert.deepEqual(bodies(fpOf(final.docs),'PAD'),bodies(fpOf(initial.docs),'PAD'));
const padWidths=activeRecords(fpOf(final.docs),'PAD')
  .filter(r=>+r.body.num>=1&&+r.body.num<=24)
  .map(r=>round(Math.min(r.body.defaultPad.height,r.body.defaultPad.width)*mm));
assert.deepEqual(padWidths,Array(24).fill(0.340));
const kicad=JSON.parse(fs.readFileSync(drcFile,'utf8'));
assert.deepEqual([kicad.violations,kicad.unconnected_items,kicad.schematic_parity],[[],[],[]]);
const thickness=activeRecords(pcb,'LAYER_PHYS').reduce((s,r)=>s+r.body.thickness*mm,0);
assert.equal(round(thickness),1.020015);
console.log(JSON.stringify({
  finalSha256:createHash('sha256').update(fs.readFileSync(savedFile)).digest('hex'),
  nativeTracks:tracks.length,nativeVias:allVias.length,microviasL1L2:blind.length,
  assignedModels:modelCount,groundPoursRebuilt:filled.length,thicknessIncludingMaskMm:round(thickness),
  hdiNominalMinimumsMm:{sameNetHoleGap:round(sameNetHoleGap),differentNetHoleGap:round(diffNetHoleGap),
    holeToRoutedEdge:round(holeToEdge),holeToDifferentNetTrack:round(holeToTrack)},
  kicad:{violations:0,unconnected:0,schematicParity:0},
},null,2));
