import assert from 'node:assert/strict';
import {execFileSync} from 'node:child_process';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import {child, children, parse, value} from './kicad_sexpr.mjs';

const [nativeR2, kicadR2, kicadR3, output] = process.argv.slice(2).map(p => path.resolve(p));
assert(output?.endsWith('.epro2') && !fs.existsSync(output));
const title = 'Spider RevA CaseUSB Edge R3 HDI REVIEW';
const layer = 'In2.Cu';
const nets = new Set(['/BRIDGE_EN', '/I2C_SCL', '/VDD_3V0']);
const points = (n, field) => child(n, field).slice(1, 3).map(Number);
function segments(file) {
  const b = parse(fs.readFileSync(file, 'utf8'));
  const names = new Map(children(b, 'net').map(n => [n[1], value(n[2])]));
  return children(b, 'segment').map(n => ({
    layer: value(child(n, 'layer')[1]), net: names.get(child(n, 'net')[1]),
    a: points(n, 'start'), b: points(n, 'end'), width: +child(n, 'width')[1],
  }));
}
const near = (a, b) => a.every((v, i) => Math.abs(v - b[i]) < 0.0001);
const key = s => JSON.stringify([s.layer, s.net, s.width, ...[s.a, s.b].sort()]);
const before = segments(kicadR2), after = segments(kicadR3);
const there = new Set(before.map(key)), here = new Set(after.map(key));
const removed = before.filter(s => !here.has(key(s)));
const added = after.filter(s => !there.has(key(s)));
assert.equal(removed.length, 10);
assert.equal(added.length, removed.length);
assert([...removed, ...added].every(s => s.layer === layer && nets.has(s.net)));

function order(items, start) {
  const rest = [...items], result = [];
  while (rest.length) {
    const i = rest.findIndex(s => near(s.a, start) || near(s.b, start));
    assert(i >= 0, 'Expected one connected route');
    const [s] = rest.splice(i, 1);
    result.push(near(s.a, start) ? s : {...s, a: s.b, b: s.a});
    start = result.at(-1).b;
  }
  return result;
}
const pairs = [];
for (const net of nets) {
  const old = removed.filter(s => s.net === net), next = added.filter(s => s.net === net);
  const ends = old.flatMap(s => [s.a, s.b]);
  const start = ends.find(v => ends.filter(w => near(v, w)).length === 1);
  assert(start);
  const a = order(old, start), b = order(next, start);
  assert.equal(a.length, b.length);
  assert(near(a.at(-1).b, b.at(-1).b), 'Moved a route endpoint');
  a.forEach((s, i) => { assert.equal(s.width, b[i].width); pairs.push([s, b[i]]); });
}

const readEntry = name => execFileSync('tar.exe', ['-xOf', nativeR2, name], {maxBuffer: 16 << 20});
const entries = execFileSync('tar.exe', ['-tf', nativeR2], {encoding: 'utf8'}).trim().split(/\r?\n/);
const sourceName = entries.find(n => n.endsWith('.epru'));
assert(sourceName && entries.filter(n => n.endsWith('.epru')).length === 1);
const input = readEntry(sourceName).toString('utf8');
let inPcb = false, pcbCount = 0, blind = 0, pourId, cleared = 0, renamed = 0;
const used = new Set();
const toMm = (x, y) => [x * 0.0254, -y * 0.0254];
const encode = (h, d) => JSON.stringify(h) + '||' + JSON.stringify(d) + '|';
const patched = input.split(/\r?\n/).flatMap(line => {
  if (!/^\{"type":"(?:DOCHEAD|LINE|META|VIA|POUR|POURED)"/.test(line)) return [line];
  const j = line.indexOf('||');
  const h = JSON.parse(line.slice(0, j));
  if (h.type === 'DOCHEAD') {
    inPcb = JSON.parse(line.slice(j + 2, -1)).docType === 'PCB';
    if (inPcb) pcbCount++;
    return [line];
  }
  if (!inPcb) return [line];
  if (h.type === 'POURED') {
    // Drop only the result on the edited layer, never the pour boundary or RF keepout.
    if (h.id === JSON.stringify(['POURED', pourId])) { cleared++; return []; }
    return [line];
  }
  const d = JSON.parse(line.slice(j + 2, -1));
  if (h.type === 'VIA' && d.viaType === 'BLIND' && d.ruleName === '1-2') blind++;
  if (h.type === 'POUR' && d.layerId === 16 && d.netName === '/GND') pourId = h.id;
  if (h.type === 'META') { d.title = 'Spider_RevA_Ring_R3'; renamed++; return [encode(h, d)]; }
  if (h.type !== 'LINE' || d.layerId !== 16 || !nets.has(d.netName)) return [line];
  const p = toMm(d.startX, d.startY), q = toMm(d.endX, d.endY);
  const pair = pairs.find(([s]) => s.net === d.netName && Math.abs(s.width - d.width * 0.0254) < 0.0001 &&
    ((near(s.a, p) && near(s.b, q)) || (near(s.a, q) && near(s.b, p))));
  if (!pair) return [line];
  assert(!used.has(pair), 'Duplicate native track');
  used.add(pair);
  const [old, next] = pair;
  const [a, b] = near(p, old.a) ? [next.a, next.b] : [next.b, next.a];
  d.startX = a[0] / 0.0254; d.startY = -a[1] / 0.0254;
  d.endX = b[0] / 0.0254; d.endY = -b[1] / 0.0254;
  return [encode(h, d)];
}).join('\n');

assert.equal(used.size, pairs.length, 'Not all R3 tracks matched the native R2 project');
assert.equal(pcbCount, 1);
assert.equal(renamed, 1);
assert.equal(blind, 38);
assert.equal(cleared, 1);
const work = fs.mkdtempSync(path.join(os.tmpdir(), 'spm-easyeda-r3-'));
const meta = JSON.parse(readEntry('project2.json'));
meta.title = title;
fs.writeFileSync(path.join(work, 'project2.json'), JSON.stringify(meta, null, 2) + '\n');
fs.writeFileSync(path.join(work, title + '.epru'), patched);
const imageFiles = entries.filter(n => /^IMAGE\/[a-f0-9]+\.webp$/.test(n));
fs.mkdirSync(path.join(work, 'IMAGE'));
for (const f of imageFiles) fs.writeFileSync(path.join(work, f), readEntry(f));
const zip = path.join(work, 'preview.zip');
execFileSync('tar.exe', ['-a', '-cf', zip, '-C', work, 'project2.json', title + '.epru', ...imageFiles]);
fs.copyFileSync(zip, output, fs.constants.COPYFILE_EXCL);
console.log(JSON.stringify({tracksChanged: used.size, blindViasPreserved: blind, innerPourNeedsRefill: true, title}));
