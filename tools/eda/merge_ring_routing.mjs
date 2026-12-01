import fs from 'node:fs';
import {parse, print, child, children, value} from './kicad_sexpr.mjs';

const [seedPath, routedPath, outPath] = process.argv.slice(2);
const read = p => parse(fs.readFileSync(p, 'utf8'));
const seed = read(seedPath), routed = read(routedPath);
const id = a => value(child(a, 'uuid')?.[1]);
const code = new Map(children(seed,'net').map(n => [value(n[2]),n[1]]));
const copper = new Set(['segment','via','arc']);
const routedCopper = routed.filter(x => Array.isArray(x) && copper.has(x[0]));
const seedById = new Map(seed.filter(x => Array.isArray(x) && copper.has(x[0])).map(x=>[id(x),x]));
for (let i=seed.length-1;i>=0;i--) if (Array.isArray(seed[i])&&copper.has(seed[i][0])) seed.splice(i,1);
const geometry = new Set(['start','mid','end','width','layer','at','size','drill','layers','net','uuid']);
for (const a of routedCopper) {
  const orig = seedById.get(id(a));
  if(orig) { seed.push(orig); continue; }
  const kept = a.filter((x,i) => !i || (Array.isArray(x) ? geometry.has(x[0]) : ['blind','micro','locked'].includes(x)));
  const net = child(kept,'net');
  if (!net || !code.has(value(net[1]))) throw new Error(`Unknown net on ${id(a)}: ${net?.[1]}`);
  net[1] = code.get(value(net[1]));
  seed.push(kept);
}
const fill = new Map(children(routed,'zone').map(z => [id(z),children(z,'filled_polygon')]));
for(const z of children(seed,'zone')) {
  const polygons=fill.get(id(z));
  if(!polygons) continue;
  for(let i=z.length-1;i>=0;i--) if(Array.isArray(z[i])&&z[i][0]==='filled_polygon') z.splice(i,1);
  z.push(...polygons);
}
fs.writeFileSync(outPath,'(kicad_pcb\n'+seed.slice(1).map(print).join('\n')+'\n)\n');
const counts=Object.fromEntries(['segment','via','zone'].map(k=>[k,children(seed,k).length]));
console.log(JSON.stringify({version:child(seed,'version')[1],...counts,micro:children(seed,'via').filter(v=>v.includes('micro')).length,filled:children(seed,'zone').filter(z=>children(z,'filled_polygon').length).length}));
