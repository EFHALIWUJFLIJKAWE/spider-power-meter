import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import {randomUUID} from 'node:crypto';
import {parse, print, child, children, q, value} from './kicad_sexpr.mjs';

const [source, target, refill] = process.argv.slice(2);
assert(source && target && path.resolve(source) !== path.resolve(target),
  'Provide separate source and target project directories');
const stem = 'Spider_RevA_Ring_REVIEW';
const boardFile = stem + '.kicad_pcb';
const read = (dir, file) => parse(fs.readFileSync(path.join(dir, file), 'utf8'));
const write = (dir, file, tree) => fs.writeFileSync(path.join(dir, file),
  '(' + tree[0] + '\n' + tree.slice(1).map(print).join('\n') + '\n)\n');
const board = read(source, boardFile);

const interfaces = [
  {
    ref: 'J1', lib: 'SPM_Flex_Direct_10P_1mm', width: .65, length: 2.65, shift: .45,
    labelOffset: -2.15, labelAngle: 90, labelSize: .8,
    caption: 'J1  STRAIN', captionAt: [0, -4],
    markerAt: [-5.55, .45],
    nets: ['BRIDGE_EXC+', 'GND', 'BR1_SIG_P', 'BR1_SIG_N', 'BR2_SIG_P', 'BR2_SIG_N',
      'BRIDGE_EXC+', 'GND', 'GND', 'GND'],
    labels: ['E+', 'E-', '1+', '1-', '2+', '2-', 'E+', 'E-', 'G', 'G'],
  },
  {
    ref: 'J5', lib: 'SPM_Battery_Harness_3P_2mm', width: 1.5, length: 2.45, shift: .125,
    labelOffset: [-2.15, -2.15, -1.62], labelAngle: 0, labelSize: .8,
    caption: 'J5  LiPo', captionAt: [-5, -2.95],
    markerAt: [-3.25, .125],
    nets: ['PACK_BAT', 'GND', 'BAT_NTC'], labels: ['+', '-', 'NTC'],
  },
];

const numbers = (node, key) => child(node, key).slice(1).map(Number);
const put = (node, key, values) => child(node, key).splice(1, values.length, ...values.map(String));
const refOf = fp => value(children(fp, 'property').find(p => value(p[1]) === 'Reference')?.[2]);
const padMap = [];
const point = (name, xy) => [name, ...xy.map(n => String(+n.toFixed(6)))];
const uid = () => ['uuid', q(randomUUID())];
function label(text, x, y, size, angle) {
  return ['gr_text', q(text), ['at', String(+x.toFixed(4)), String(+y.toFixed(4)), String(angle)],
    ['layer', q('F.SilkS')], uid(),
    ['effects', ['font', ['size', String(size), String(size)], ['thickness', '0.13']]]];
}

const libraries = [];
for (const spec of interfaces) {
  const footprint = children(board, 'footprint').find(f => refOf(f) === spec.ref);
  assert.equal(value(footprint?.[1]), 'SPM:' + spec.lib);
  const [x, y, rotation = 0] = numbers(footprint, 'at');
  assert.equal(rotation, 0, spec.ref + ' changed orientation');
  const file = path.join('SPM.pretty', spec.lib + '.kicad_mod');
  const library = read(source, file);
  const pads = children(footprint, 'pad');
  assert.equal(pads.length, spec.nets.length);
  for (const pad of pads) {
    const n = Number(value(pad[1]));
    const net = value(child(pad, 'net')[2]);
    const [px, py] = numbers(pad, 'at');
    const libraryPad = children(library, 'pad').find(p => value(p[1]) === String(n));
    assert.deepEqual(numbers(libraryPad, 'at').slice(0, 2), [px, py]);
    assert.equal(net, '/' + spec.nets[n - 1], spec.ref + '.' + n);
    for (const targetPad of [pad, libraryPad]) {
      put(targetPad, 'at', [px, py + spec.shift]);
      put(targetPad, 'size', [spec.width, spec.length]);
    }
    const labelOffset = Array.isArray(spec.labelOffset) ? spec.labelOffset[n - 1] : spec.labelOffset;
    board.push(label(spec.labels[n - 1], x + px, y + py + labelOffset, spec.labelSize, spec.labelAngle));
    padMap.push([spec.ref, n, net.slice(1), spec.labels[n - 1], x + px, y + py + spec.shift,
      spec.width, spec.length]);
  }
  board.push(label(spec.caption, x + spec.captionAt[0], y + spec.captionAt[1], .9, 0));
  const [mx, my] = spec.markerAt;
  board.push(['gr_poly', ['pts', ...[[-.27, -.28], [-.27, .28], [.17, 0]]
    .map(([u, v]) => point('xy', [x + mx + u, y + my + v]))],
    ['stroke', ['width', '0'], ['type', 'solid']], ['fill', 'solid'], ['layer', q('F.SilkS')], uid()]);
  for (const f of [footprint, library]) {
    const rect = child(f, 'fp_rect');
    put(rect, 'start', [numbers(rect, 'start')[0], spec.shift - spec.length / 2 - .15]);
    put(rect, 'end', [numbers(rect, 'end')[0], spec.shift + spec.length / 2 + .15]);
  }
  libraries.push([file, library]);
}

// Move the thermistor trace out of the battery soldering gaps.
const ntc = children(board, 'net').find(n => value(n[2]) === '/BAT_NTC')[1];
const oldPath = [[91.5, 37.8], [90.24, 39.06], [88.83, 39.06], [88.55, 38.78],
  [88.55, 36.89], [88.2, 36.54], [84.07, 36.54]];
const key = p => p.join(',');
for (let i = 1; i < oldPath.length; i++) {
  const want = [key(oldPath[i - 1]), key(oldPath[i])].sort().join(';');
  const candidates = children(board, 'segment').filter(s => child(s, 'net')[1] === ntc &&
    value(child(s, 'layer')[1]) === 'F.Cu' &&
    [key(numbers(s, 'start')), key(numbers(s, 'end'))].sort().join(';') === want);
  assert.equal(candidates.length, 1, want);
  board.splice(board.indexOf(candidates[0]), 1);
}
function trace(layer, points) {
  for (let i = 1; i < points.length; i++) {
    board.push(['segment', point('start', points[i - 1]), point('end', points[i]),
      ['width', '0.145'], ['layer', q(layer)], ['net', ntc], uid()]);
  }
}
const a = [92.65, 37.8], b = [84.5, 36.54];
trace('F.Cu', [oldPath[0], a]);
trace('B.Cu', [a, [85.76, 37.8], b]);
trace('F.Cu', [b, oldPath.at(-1)]);
for (const p of [a, b]) {
  board.push(['via', point('at', p), ['size', '0.5'], ['drill', '0.25'],
    ['layers', q('F.Cu'), q('B.Cu')], ['net', ntc], uid()]);
}
child(child(board, 'title_block'), 'rev')[1] = q('A-RF2-HAND');

// Keep the KiCad 8 syntax for import; copy only the freshly filled polygon data.
if (refill) {
  const filled = read(path.dirname(refill), path.basename(refill));
  for (const zone of children(board, 'zone').filter(z => !child(z, 'keepout'))) {
    const layer = child(zone, 'layer')[1];
    const match = children(filled, 'zone').find(z => child(z, 'uuid')[1] === child(zone, 'uuid')[1]);
    const polygons = children(match, 'filled_polygon');
    assert(polygons.length && polygons.every(p => child(p, 'layer')[1] === layer &&
      p.slice(1).every(f => Array.isArray(f) && ['layer', 'pts'].includes(f[0]))), 'Unexpected refill records');
    for (const p of children(zone, 'filled_polygon')) zone.splice(zone.indexOf(p), 1);
    zone.push(...polygons);
  }
}

fs.mkdirSync(path.join(target, 'SPM.pretty'), {recursive: true});
for (const file of [stem + '.kicad_pro', stem + '.kicad_sch', 'Spider.kicad_sym',
  'fp-lib-table', 'sym-lib-table', 'KiCad_Footprint_License.md', 'PCB_BOM_Placed.csv']) {
  fs.copyFileSync(path.join(source, file), path.join(target, file));
}
fs.cpSync(path.join(source, 'SPM.pretty'), path.join(target, 'SPM.pretty'), {recursive: true});
for (const [file, library] of libraries) write(target, file, library);
write(target, boardFile, board);
fs.writeFileSync(path.join(target, 'Hand_Solder_Pin_Map.csv'),
  'Reference,Pad,Net,Silkscreen,X_mm,Y_mm,Width_mm,Length_mm\n' +
  padMap.map(row => row.join(',')).join('\n') + '\n');
