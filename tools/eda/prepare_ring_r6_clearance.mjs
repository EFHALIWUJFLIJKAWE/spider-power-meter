import assert from 'node:assert/strict';
import {execFileSync} from 'node:child_process';
import {createHash} from 'node:crypto';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import {child, children, parse, print, q, value} from './kicad_sexpr.mjs';
import {activeRecords, componentAttributes, readNativeText} from './native.mjs';

const [native, sourceDir, outputDir] = process.argv.slice(2).map(p => path.resolve(p));
assert(outputDir && !fs.existsSync(outputDir),
  'Usage: node prepare_ring_r6_clearance.mjs <R5-native.epro2> <R3-KiCad-dir> <new R6-dir>');
const title = 'Spider RevA CaseUSB R6 Clearance REVIEW';
const prev = 'Spider RevA CaseUSB R5 Netlist REVIEW';
const stem = 'Spider_RevA_Ring_REVIEW';
const mmPerMil = 0.0254;
const newLand = 0.330, laserHole = 0.125, imuWidth = 0.340;
const oldPath = [[114.685, 75.04], [114.685, 77.915], [114.50, 78.10]];
const rfPath = [[114.685, 75.04], [114.685, 75.70], [114.645, 75.74], [114.645, 77.955], [114.50, 78.10]];
const close = (a, b, epsilon = 0.000004) => Math.abs(a - b) < epsilon;
const samePoint = (a, b) => close(a[0], b[0]) && close(a[1], b[1]);
const segments = points => points.slice(1).map((p, i) => [points[i], p]);
const length = points => segments(points).reduce((s, [a,b]) => s + Math.hypot(b[0]-a[0], b[1]-a[1]), 0);
assert(close(length(oldPath), length(rfPath)));
assert(segments(rfPath).every(([a,b]) => close(a[0], b[0]) || close(a[1], b[1]) ||
  close(Math.abs(b[0]-a[0]), Math.abs(b[1]-a[1]))));
assert((newLand - laserHole) / 2 >= 0.100 && 0.103 / laserHole <= 1);
assert(Math.min(0.5 - newLand, 0.5 - imuWidth, 0.19) > 6 * mmPerMil);

const read = file => fs.readFileSync(file, 'utf8');
const hash = bytes => createHash('sha256').update(bytes).digest('hex');
const srcHash = hash(fs.readFileSync(native));
const tar = (...args) => execFileSync('tar.exe', args, {maxBuffer: 16 << 20});
const list = file => tar('-tf', file).toString('utf8').trim().split(/\r?\n/);
const entry = (file, member) => tar('-xOf', file, member);
const files = list(native);
const imageFiles = files.filter(n => /^IMAGE\/[0-9a-f]+\.webp$/.test(n));
assert.deepEqual(files.slice().sort(), ['IMAGE/', ...imageFiles, 'project2.json', prev + '.epru'].sort());
const project = JSON.parse(entry(native, 'project2.json'));
assert.equal(project.title, prev);
const sourceText = entry(native, prev + '.epru').toString('utf8');
const docs = [...readNativeText(sourceText).values()];
const [pcb] = docs.filter(d => d.type === 'PCB');
assert.equal(docs.filter(d => d.type === 'PCB').length, 1);
const comps = activeRecords(pcb, 'COMPONENT');
const [u3] = comps.filter(c => componentAttributes(pcb, c.id).Designator === 'U3');
const imu = componentAttributes(pcb, u3.id).Footprint;
assert.equal(comps.filter(c => componentAttributes(pcb, c.id).Footprint === imu).length, 1);

const sourceTracks = activeRecords(pcb, 'LINE');
assert.equal(sourceTracks.length, 784);
const nativeAP = t => [t.startX * mmPerMil, -t.startY * mmPerMil];
const nativeBP = t => [t.endX * mmPerMil, -t.endY * mmPerMil];
const matchSeg = (a,b,[s,e]) => samePoint(a,s) && samePoint(b,e) || samePoint(b,s) && samePoint(a,e);
const oldSegments = segments(oldPath);
const nativeIds = oldSegments.map(seg => {
  const ts = sourceTracks.filter(({body:t}) =>
    t.layerId === 1 && t.netName === 'RF_ANT' && close(t.width * mmPerMil, 0.18) &&
    matchSeg(nativeAP(t), nativeBP(t), seg));
  assert.equal(ts.length, 1);
  return ts[0].id;
});
const keepId = nativeIds[0], connectorId = nativeIds[1];
const copperMoves = segments(rfPath);
const blindSize = 'SPM_Microvia_033_0125';
const oldSize = 'SPM_Microvia_035_015';
const stats = {blindVias:0, imuPads:0, rfMoved:0, rfAdded:0, cachesRemoved:0, rules:0, pcbMeta:0};
let scope;
const ticketBase = Math.max(...[...docs].flatMap(d=>activeRecords(d).map(r=>r.ticket))) + 1;
const nextId = ['r6rf01','r6rf02'];
assert(sourceTracks.every(r => !nextId.includes(r.id)));
const after = sourceText.split(/\r?\n/).flatMap(row => {
  if (!row) return [row];
  const i = row.indexOf('||');
  const h = JSON.parse(row.slice(0, i));
  const raw = row.slice(i+2), tail = raw.endsWith('|')?'|':'';
  const encoded = (nextHead, nextBody) => JSON.stringify(nextHead) + '||' + JSON.stringify(nextBody) + tail;
  const body = () => JSON.parse(tail?raw.slice(0,-1):raw);
  if (h.type === 'DOCHEAD') {
    const d = body();
    scope = d.docType === 'PCB' && d.uuid === pcb.uuid ? 'pcb' :
      d.docType === 'FOOTPRINT' && d.uuid === imu ? 'imu' : undefined;
  } else if (scope === 'pcb') {
    if (h.type === 'VIA') {
      const d=body();
      if (d.viaType !== 'BLIND') return [row];
      assert.equal(d.ruleName, '1-2');
      assert.equal(d.holeDiameter, 6);
      assert.equal(d.viaDiameter, 13.8);
      stats.blindVias++;
      return [encoded(h,{...d,holeDiameter:laserHole/mmPerMil,viaDiameter:newLand/mmPerMil})];
    }
    if (h.type === 'LINE' && nativeIds.includes(h.id)) {
      const d = body();
      const format = ([[ax,ay],[bx,by]], zIndex) => ({...d,
        startX:ax/mmPerMil, startY:-ay/mmPerMil, endX:bx/mmPerMil, endY:-by/mmPerMil, zIndex});
      stats.rfMoved++;
      if (h.id === connectorId) return [encoded(h,format(copperMoves[3],d.zIndex))];
      stats.rfAdded += 2;
      return [encoded(h,format(copperMoves[0],d.zIndex)), ...nextId.map((id,j) =>
        encoded({type:'LINE',id,ticket:ticketBase+j},format(copperMoves[j+1],d.zIndex + (j+1)/10)))];
    }
    if (h.type === 'POURED') { stats.cachesRemoved++; return []; }
    if (h.type === 'META') {
      const d = body();
      assert.equal(d.title, 'Spider_RevA_Ring_R5');
      stats.pcbMeta++;
      return [encoded(h,{...d,title:'Spider_RevA_Ring_R6'})];
    }
    if (h.type === 'RULE' && h.id === JSON.stringify(['RULE','RADIUS',oldSize])) {
      const d = body();
      const radius = newLand / (2*mmPerMil), hole = laserHole / (2*mmPerMil);
      stats.rules++;
      return [encoded({...h,id:JSON.stringify(['RULE','RADIUS',blindSize])},{...d,
        ruleContext:{...d.ruleContext,minRadius:radius,defRadius:radius,maxRadius:radius,
          minInner:hole,defInner:hole,maxInner:hole}})];
    }
    if (h.type === 'RULE' && h.id === JSON.stringify(['RULE','BLIND','blindVia1'])) {
      const d = body(), [r] = d.ruleContext.blinds.content;
      assert.deepEqual(r,{name:'1-2',staLayerId:1,endLayerId:15,viaSizeRule:oldSize});
      stats.rules++;
      r.viaSizeRule = blindSize;
      return [encoded(h,d)];
    }
  } else if (scope === 'imu' && h.type === 'PAD') {
    const d = body();
    if (!/^(?:[1-9]|1\d|2[0-4])$/.test(d.num)) return [row];
    assert.equal(d.padAngle,0);
    const pad = d.defaultPad;
    const small = pad.width < pad.height ? 'width' : 'height';
    assert(close(pad[small]*mmPerMil,0.35) && close(Math.max(pad.width,pad.height)*mmPerMil,0.8));
    stats.imuPads++;
    return [encoded(h,{...d,defaultPad:{...pad,[small]:imuWidth/mmPerMil}})];
  }
  return [row];
}).join('\n');
assert.deepEqual(stats,{blindVias:38,imuPads:24,rfMoved:2,rfAdded:2,cachesRemoved:2,rules:2,pcbMeta:1});
const newDocs = readNativeText(after);
const newPcb = newDocs.get('PCB:'+pcb.uuid);
assert.equal(activeRecords(newPcb,'LINE').length,786);
assert.deepEqual(activeRecords(newPcb,'PAD_NET'),activeRecords(pcb,'PAD_NET'));
for (const type of ['COMPONENT','REGION','POLY','FILL','POUR','LAYER_PHYS']) {
  assert.deepEqual(activeRecords(newPcb,type),activeRecords(pcb,type));
}
const safe = d => activeRecords(d,'RULE').find(r=>r.id.includes('"SAFE"'));
assert.deepEqual(safe(newPcb),safe(pcb));
assert.equal(activeRecords(newPcb,'VIA').length,207);
assert.equal(activeRecords(newPcb,'POURED').length,0);

function fixImu(k) {
  let count = 0;
  for (const pad of children(k,'pad')) {
    if (!/^(?:[1-9]|1\d|2[0-4])$/.test(value(pad[1]))) continue;
    const s=child(pad,'size'), small=s[1]==='0.35'?1:2;
    assert.equal(s[small],'0.35');
    assert.equal(s[3-small],'0.8');
    s[small]=String(imuWidth);
    count++;
  }
  assert.equal(count,24);
}
const kpcb=parse(read(path.join(sourceDir,stem+'.kicad_pcb')));
const ref = c => children(c,'property').find(p=>value(p[1])==='Reference')?.[2];
fixImu(children(kpcb,'footprint').find(c=>value(ref(c))==='U3'));
const footprintName='TDK_MPU6050_QFN24_4x4.kicad_mod';
const library=parse(read(path.join(sourceDir,'SPM.pretty',footprintName)));
fixImu(library);
const micros=children(kpcb,'via').filter(v=>v[1]==='micro');
assert.equal(micros.length,38);
for(const v of micros) {
  assert.deepEqual(child(v,'layers').slice(1).map(value),['F.Cu','In1.Cu']);
  assert.equal(+child(v,'size')[1],0.35);
  assert.equal(+child(v,'drill')[1],0.15);
  child(v,'size')[1]=String(newLand);
  child(v,'drill')[1]=String(laserHole);
}
const rfNet=children(kpcb,'net').find(n=>value(n[2])==='/RF_ANT')[1];
const ksegments=oldSegments.map(seg=>{
  const found=children(kpcb,'segment').filter(n=>child(n,'net')[1]===rfNet &&
    value(child(n,'layer')[1])==='F.Cu' && matchSeg(child(n,'start').slice(1).map(Number),child(n,'end').slice(1).map(Number),seg));
  assert.equal(found.length,1);
  assert.equal(+child(found[0],'width')[1],0.18);
  return found[0];
});
for (const seg of ksegments) kpcb.splice(kpcb.indexOf(seg),1);
for (const [i,[a,b]] of copperMoves.entries()) {
  const newId=hash(JSON.stringify(['SPM-R6-RF',a,b])).slice(0,32).replace(/^(........)(....)(....)(....)/,'$1-$2-$3-$4-');
  const id=i===0?child(ksegments[0],'uuid')[1]: i===3?child(ksegments[1],'uuid')[1]:q(newId);
  kpcb.push(ksegments[0].map(x=>Array.isArray(x) ?
    ({start:['start',...a.map(String)],end:['end',...b.map(String)],uuid:['uuid',id]})[x[0]]??x : x));
}
const pro=JSON.parse(read(path.join(sourceDir,stem+'.kicad_pro')));
assert.equal(pro.board.design_settings.rules.min_microvia_diameter,0.35);
assert.equal(pro.board.design_settings.rules.min_microvia_drill,0.15);
pro.board.design_settings.rules.min_microvia_diameter=newLand;
pro.board.design_settings.rules.min_microvia_drill=laserHole;
const kicadRoot=path.join(outputDir,'KiCad');
const kicadLib=path.join(kicadRoot,'SPM.pretty');
fs.mkdirSync(kicadLib,{recursive:true});
for(const name of [stem+'.kicad_sch','sym-lib-table','fp-lib-table','Spider.kicad_sym','KiCad_Footprint_License.md']) {
  fs.copyFileSync(path.join(sourceDir,name),path.join(kicadRoot,name));
}
for(const name of fs.readdirSync(path.join(sourceDir,'SPM.pretty'))) {
  assert(name.endsWith('.kicad_mod'));
  fs.copyFileSync(path.join(sourceDir,'SPM.pretty',name),path.join(kicadLib,name));
}
fs.writeFileSync(path.join(kicadRoot,stem+'.kicad_pcb'),'('+kpcb.map(print).join('\n')+')\n');
fs.writeFileSync(path.join(kicadRoot,stem+'.kicad_pro'),JSON.stringify(pro,null,2)+'\n');
fs.writeFileSync(path.join(kicadLib,footprintName),print(library)+'\n');

const member=title+'.epru';
const work=fs.mkdtempSync(path.join(os.tmpdir(),'spm-easyeda-r6-'));
const output=path.join(outputDir,'Spider_RevA_R6_Clearance_REVIEW.epro2');
try {
  fs.writeFileSync(path.join(work,member),after);
  fs.writeFileSync(path.join(work,'project2.json'),JSON.stringify({...project,title,
    description:'Clearance engineering review. Rebuild both GND pours before DRC.'},null,2)+'\n');
  fs.mkdirSync(path.join(work,'IMAGE'));
  for(const img of imageFiles) fs.writeFileSync(path.join(work,img),entry(native,img));
  const zip=path.join(work,'r6.zip');
  tar('-a','-cf',zip,'-C',work,member,'project2.json','IMAGE');
  assert.deepEqual(list(zip).sort(),files.map(n=>n===prev+'.epru'?member:n).sort());
  assert.equal(entry(zip,member).toString('utf8'),after);
  fs.copyFileSync(zip,output,fs.constants.COPYFILE_EXCL);
  assert.equal(hash(fs.readFileSync(output)),hash(fs.readFileSync(zip)));
} finally {
  for(const name of [member,'project2.json','r6.zip',...imageFiles]) fs.rmSync(path.join(work,name),{force:true});
  if(fs.existsSync(path.join(work,'IMAGE'))) fs.rmdirSync(path.join(work,'IMAGE'));
  fs.rmdirSync(work);
}
assert.equal(hash(fs.readFileSync(native)),srcHash);
console.log(JSON.stringify({inputSha256:srcHash,outputSha256:hash(fs.readFileSync(output)),stats,
  via:[newLand,laserHole],nominalViaAnnularRingMm:(newLand-laserHole)/2,
  imuPadWidthMm:imuWidth,imuPadGapMm:0.50-imuWidth,
  rfLengthMm:length(rfPath),nominalRfToJ3GroundGapMm:0.19,rebuildGndPours:true},null,2));
