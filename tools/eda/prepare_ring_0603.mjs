import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import {createHash} from 'node:crypto';
import {parse, print, child, children, q, value} from './kicad_sexpr.mjs';

const [source, target, resistorLibrary, refs, refill] = process.argv.slice(2);
assert(source && target && resistorLibrary && refs && path.resolve(source) !== path.resolve(target),
  'Usage: prepare_ring_0603 source target stock-r0603-file R1,R2,... [refilled-board]');
const stem = 'Spider_RevA_Ring_REVIEW';
const boardFile = stem + '.kicad_pcb';
const schFile = stem + '.kicad_sch';
const symbolFile = 'Spider.kicad_sym';
const libraryName = 'R_0603_1608Metric';
const allowed = new Set('R1 R2 R3 R4 R10 R11 R12 R13 R14 R15 R16 R17 R18 R19 R20 R21 R22 C25'.split(' '));
const selected = new Set(refs.split(','));
for (const ref of selected) assert(allowed.has(ref), 'Not a qualified candidate: ' + ref);
assert(selected.has('R3') === selected.has('R4'), 'I2C pull-ups should use the same package');
assert(selected.has('R13') === selected.has('R14'), 'USB CC resistors should use the same package');
assert(selected.has('R10') === selected.has('R11'), 'Battery divider should use a matched series');

const read = file => parse(fs.readFileSync(file, 'utf8'));
const write = (name, t) => fs.writeFileSync(path.join(target, name),
  '(' + t[0] + '\n' + t.slice(1).map(print).join('\n') + '\n)\n');
const board = read(path.join(source, boardFile));
const sch = read(path.join(source, schFile));
const symbols = read(path.join(source, symbolFile));
const stockR = read(resistorLibrary);
const stockC = read(path.join(source, 'SPM.pretty', 'C_0603_1608Metric.kicad_mod'));
assert.equal(value(stockR[1]), libraryName);
assert.equal(value(stockC[1]), 'C_0603_1608Metric');

const property = (node, key) => children(node, 'property').find(p => value(p[1]) === key);
const refOf = node => value(property(node, 'Reference')?.[2]);
const readAt = node => child(node, 'at').slice(1).map(Number);
const url = (ref, stock) => 'https://gitlab.com/kicad/libraries/kicad-footprints/-/raw/8.0.9/' +
  (ref.startsWith('R') ? 'Resistor_SMD' : 'Capacitor_SMD') + '.pretty/' + value(stock[1]) + '.kicad_mod';
const id = key => createHash('sha256').update('SPM-RF2-0603:' + key).digest('hex').slice(0, 32)
  .replace(/^(........)(....)(....)(....)/, '$1-$2-$3-$4-');
const num = n => String(+n.toFixed(6));
const world = (fp, pad) => {
  const [x, y, a = 0] = readAt(fp), [u, v] = readAt(pad), t = a * Math.PI / 180;
  return [x + u * Math.cos(t) + v * Math.sin(t), y - u * Math.sin(t) + v * Math.cos(t)].map(num);
};

const report = [];
for (const ref of selected) {
  const fp = children(board, 'footprint').find(n => refOf(n) === ref);
  assert(value(fp?.[1]).includes('_0402_'), ref);
  const stock = ref.startsWith('R') ? stockR : stockC;
  const previous = value(fp[1]);
  fp[1] = q('SPM:' + value(stock[1]));
  property(fp, 'Datasheet')[2] = q(url(ref, stock));
  const oldPads = new Map(children(fp, 'pad').map(p => [value(p[1]), p]));
  assert.equal(oldPads.size, 2, ref);
  const angle = readAt(fp)[2] ?? 0;
  const replace = f => Array.isArray(f) && /^(pad|fp_|model)/.test(f[0]);
  const oldItems = fp.filter(replace);
  for (const node of oldItems) fp.splice(fp.indexOf(node), 1);
  for (const [i, item] of stock.filter(replace).entries()) {
    const n = structuredClone(item);
    for (const tag of children(n, 'uuid')) n.splice(n.indexOf(tag), 1);
    if (n[0] === 'pad') {
      const oldPad = oldPads.get(value(n[1]));
      assert(oldPad && child(oldPad, 'net'), ref);
      const at = child(n, 'at');
      at[3] = num((+at[3] || 0) + angle);
      n.push(child(oldPad, 'net'), child(oldPad, 'uuid'));
      report.push([ref, value(n[1]), value(child(n, 'net')[2]), ...world(fp, oldPad), ...world(fp, n),
        previous, value(fp[1])]);
    } else if (n[0].startsWith('fp_')) {
      n.push(['uuid', q(id(ref + ':' + i))]);
    }
    fp.push(n);
  }
  const nodes = [
    children(sch, 'symbol').find(n => refOf(n) === ref),
    children(child(sch, 'lib_symbols'), 'symbol').find(n => value(n[1]) === 'Spider:SPM_' + ref),
    children(symbols, 'symbol').find(n => value(n[1]) === 'SPM_' + ref),
  ];
  for (const node of nodes) {
    assert(node, ref + ' symbol missing');
    assert.equal(value(property(node, 'Footprint')[2]), previous);
    property(node, 'Footprint')[2] = fp[1];
    property(node, 'Datasheet')[2] = q(url(ref, stock));
  }
}

child(child(board, 'title_block'), 'rev')[1] = q('A-RF2-0603');
const schematicTitle = child(sch, 'title_block');
if (child(schematicTitle, 'rev')) child(schematicTitle, 'rev')[1] = q('A-RF2-0603');
if (refill) {
  const refilled = read(refill);
  for (const zone of children(board, 'zone').filter(z => !child(z, 'keepout'))) {
    const match = children(refilled, 'zone').find(z => child(z, 'uuid')[1] === child(zone, 'uuid')[1]);
    const polygons = children(match, 'filled_polygon');
    assert(polygons.length && polygons.every(p => child(p, 'layer')[1] === child(zone, 'layer')[1] &&
      p.slice(1).every(n => ['layer', 'pts'].includes(n[0]))), 'Unexpected copper-fill format');
    for (const p of children(zone, 'filled_polygon')) zone.splice(zone.indexOf(p), 1);
    zone.push(...polygons);
  }
}

fs.mkdirSync(target, {recursive: true});
for (const file of [stem + '.kicad_pro', 'fp-lib-table', 'sym-lib-table',
  'KiCad_Footprint_License.md', 'Hand_Solder_Pin_Map.csv', 'README_手焊接线.md']) {
  fs.copyFileSync(path.join(source, file), path.join(target, file));
}
fs.cpSync(path.join(source, 'SPM.pretty'), path.join(target, 'SPM.pretty'), {recursive: true});
fs.copyFileSync(resistorLibrary, path.join(target, 'SPM.pretty', libraryName + '.kicad_mod'));
write(boardFile, board);
write(schFile, sch);
write(symbolFile, symbols);
fs.writeFileSync(path.join(target, 'Package_Change_Map.csv'),
  'Ref,Pad,Net,Old_X_mm,Old_Y_mm,New_X_mm,New_Y_mm,Old_Package,New_Package\n' +
  report.map(r => r.join(',')).join('\n') + '\n');
