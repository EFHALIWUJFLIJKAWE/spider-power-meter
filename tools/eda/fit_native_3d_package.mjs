import assert from 'node:assert/strict';
import {execFileSync} from 'node:child_process';
import fs from 'node:fs';

const [project, catalog, catalogJson, liveFootprints] = process.argv.slice(2);
assert(project && catalog && catalogJson && liveFootprints);
function footprints(zip, memberSuffix) {
  const tar = (...args) => execFileSync('tar.exe', args, {encoding:'utf8',maxBuffer:20*1024*1024});
  const members = tar('-tf', zip).trim().split(/\r?\n/).filter(x=>x.endsWith(memberSuffix));
  assert.equal(members.length,1);
  const docs = new Map();
  let fp;
  for (const row of tar('-xOf', zip, members[0]).split(/\r?\n/)) {
    if (!/^\{"type":"(?:DOCHEAD|META|PAD)"/.test(row)) continue;
    const i = row.indexOf('||');
    const h = JSON.parse(row.slice(0,i));
    if (h.type !== 'DOCHEAD' && !fp) continue;
    const d = JSON.parse(row.slice(i+2).replace(/\|$/,''));
    if (h.type === 'DOCHEAD') {
      fp = undefined;
      if (d.docType === 'FOOTPRINT') {
        if (!docs.has(d.uuid)) docs.set(d.uuid, {pads:new Map()});
        fp = docs.get(d.uuid);
      }
    } else if (fp && d) {
      if (h.type === 'META') fp.name = d.title;
      if (h.type === 'PAD' && d.num !== '' && Number.isFinite(d.centerX) && Number.isFinite(d.centerY))
        fp.pads.set(h.id,{num:String(d.num),p:[d.centerX,d.centerY]});
    }
  }
  return docs;
}

const current = footprints(project,'.epru');
const library = footprints(catalog,'.elibu');
const data = JSON.parse(fs.readFileSync(catalogJson,'utf8').replace(/^\uFEFF/,''));
const placements = JSON.parse(fs.readFileSync(liveFootprints,'utf8').replace(/^\uFEFF/,''));
const sum = pts=>pts.reduce((a,b)=>[a[0]+b[0],a[1]+b[1]],[0,0]);
const mean = pts=>sum(pts).map(x=>x/pts.length);
const rot = ([x,y],r)=>[[x,y],[-y,x],[-x,-y],[y,-x]][r];
const unique = map => {
  const byNum = new Map();
  for (const {num,p} of map.values()) {
    if (!byNum.has(num)) byNum.set(num,[]);
    byNum.get(num).push(p);
  }
  return new Map([...byNum].filter(([,a])=>a.length===1).map(([n,[p]])=>[n,p]));
};

function match(d) {
  if (d.missing || !d.tx || !d.model?.uuid) return {ref:d.ref,reason:'No exact library model'};
  const placed = placements.find(x=>x.ref===d.ref)?.fp;
  const fpName = placed?.name;
  const b = current.get(placed?.uuid);
  const a = library.get(d.footprint.uuid);
  if (!b || b.name!==fpName || !a) return {ref:d.ref,reason:'Footprint not found',fpName};
  const m = unique(a.pads), n = unique(b.pads);
  const nums = [...m.keys()].filter(k=>n.has(k)).sort();
  if (nums.length<2 || nums.length<Math.max(m.size,n.size)-2)
    return {ref:d.ref,reason:'Pad numbering mismatch',library:[...m],pcb:[...n],overlap:nums.length};
  const pairs = nums.map(k=>[m.get(k),n.get(k)]);
  const scored = [0,1,2,3].map(r=>{
    const t = mean(pairs.map(([p,q])=>{const v=rot(p,r);return [q[0]-v[0],q[1]-v[1]]}));
    const errs = pairs.map(([p,q])=>{const v=rot(p,r);return Math.hypot(q[0]-v[0]-t[0],q[1]-v[1]-t[1]);});
    return {r,t,max:Math.max(...errs),rms:Math.sqrt(errs.reduce((s,e)=>s+e*e,0)/errs.length)};
  }).sort((a,b)=>a.rms-b.rms);
  const [best,next] = scored;
  const score = {...best,next:next.rms};
  if (best.max>8 || next.rms-best.rms<5 || Math.hypot(...best.t)>50) {
    return {ref:d.ref,reason:'Check pad alignment manually',pads:nums,score,library:[...m],pcb:[...n]};
  }
  const tx=d.tx.split(',').map(Number);
  assert(tx.length===9 && tx.every(Number.isFinite));
  const off = rot(tx.slice(6,8),best.r).map((v,i)=> +(v+best.t[i]).toFixed(5));
  tx[3] = (tx[3]+best.r*90)%360;
  tx[6] = off[0]; tx[7] = off[1];
  return {refs:[d.ref],fpName,fpUuid:placed.uuid,mpn:d.mpn,model:d.model.uuid,name:d.model.name,tx:tx.join(','),pads:nums.length,score};
}

const jobs = data.flatMap(d=>d.ref==='D1'?[d,{...d,ref:'D2'}]:[d]);
console.log(JSON.stringify(jobs.map(match),null,2));
