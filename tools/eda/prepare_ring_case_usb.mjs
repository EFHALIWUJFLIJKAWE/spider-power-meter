import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import {createHash} from 'node:crypto';
import {parse, print, child, children, q, value} from './kicad_sexpr.mjs';

const [dir, refill] = process.argv.slice(2);
assert(dir, 'Provide a writable copy of the 0603 project');
const stem = 'Spider_RevA_Ring_REVIEW';
const read = file => parse(fs.readFileSync(file, 'utf8'));
const write = (file, tree) => fs.writeFileSync(path.join(dir, file),
  '(' + tree[0] + '\n' + tree.slice(1).map(print).join('\n') + '\n)\n');
const boardFile = stem + '.kicad_pcb', schematicFile = stem + '.kicad_sch';
const board = read(path.join(dir, boardFile));
const sch = read(path.join(dir, schematicFile));
const symLib = read(path.join(dir, 'Spider.kicad_sym'));
const fpName = 'SPM_Case_USB2_Wire_7P_2mm';
const fpSource = 'Case USB-C receptacle, USB 2.0 device only; remote wire harness';
const pins = [
  ['A1', 'GND', 'G'], ['B5', 'USB_CC2', 'C2'], ['A7', 'USB_DM', 'D-'],
  ['A6', 'USB_DP', 'D+'], ['A5', 'USB_CC1', 'C1'], ['A4', 'VBUS_RAW', '5V'], ['S1', 'GND', 'SH'],
];
const N = n => String(+Number(n).toFixed(6));
const xy = (tag, p) => [tag, ...p.map(N)];
const at = (n, tag = 'at') => child(n, tag)?.slice(1).map(Number);
const prop = (n, k) => children(n, 'property').find(p => value(p[1]) === k);
const ref = n => value(prop(n, 'Reference')?.[2]);
const fp = r => children(board, 'footprint').find(n => ref(n) === r);
const net = new Map(children(board, 'net').map(n => [value(n[2]).replace(/^\//, ''), n[1]]));
const id = k => ['uuid', q(createHash('sha256').update('SPM-CASEUSB:' + k).digest('hex').slice(0, 32)
  .replace(/^(........)(....)(....)(....)/, '$1-$2-$3-$4-'))];
const layer = n => ['layer', q(n)];
const erase = (list, item) => {
  assert(list.includes(item), 'Missing geometry');
  list.splice(list.indexOf(item), 1);
};
const eq = (a, b) => a && b && a.length === b.length && a.every((v, i) => Math.abs(v - b[i]) < 1e-6);
const orderedMatch = (s, a, b) => eq(at(s, 'start'), a) && eq(at(s, 'end'), b);
function cut(name, a, b, copper = 'F.Cu') {
  const matches = children(board, 'segment').filter(s => child(s, 'net')[1] === net.get(name) &&
    value(child(s, 'layer')[1]) === copper && (orderedMatch(s, a, b) || orderedMatch(s, b, a)));
  assert.equal(matches.length, 1, name + ' ' + a + ' ' + b);
  erase(board, matches[0]);
}
function track(name, width, points) {
  assert(net.has(name), name);
  for (let i = 1; i < points.length; i++) {
    const a = points[i - 1], b = points[i];
    board.push(['segment', xy('start', a), xy('end', b), ['width', N(width)], layer('F.Cu'),
      ['net', net.get(name)], id([name, ...a, ...b].join(','))]);
  }
}
const j4 = fp('J4');
assert(value(j4[1]).includes('USB4105'), 'Wrong base project or already converted');
for (const pin of pins) {
  const old = children(j4, 'pad').find(p => value(p[1]) === pin[0]);
  assert.equal(value(child(old, 'net')[2]), '/' + pin[1]);
}

// Remove the two orientation-specific branches. The short remote daughterboard
// joins like-polarity receptacle contacts instead; keep the long USB pair intact.
for (const [name, alt, inner] of [['USB_DP', [74.25, 39.92], 'In2.Cu'], ['USB_DM', [75.75, 39.92], 'In1.Cu']]) {
  const obsolete = children(board, 'segment').filter(s => child(s, 'net')[1] === net.get(name) &&
    [inner, 'F.Cu'].includes(value(child(s, 'layer')[1])) &&
    [at(s, 'start'), at(s, 'end')].every(([x, y]) => x >= 74.2 && x <= 76.5 && y <= 40.875));
  assert.equal(obsolete.length, 7, name);
  for (const item of obsolete) erase(board, item);
  const vias = children(board, 'via').filter(v => child(v, 'net')[1] === net.get(name) && eq(at(v), alt));
  assert.equal(vias.length, 1, name);
  erase(board, vias[0]);
}
for (const s of children(board, 'segment').filter(s => ['USB_CC1', 'USB_CC2']
  .some(name => child(s, 'net')[1] === net.get(name)))) erase(board, s);
for (const p of [
  [[71.8, 39.13], [70.315076, 40.614924]], [[71.8, 39.13], [70.845406, 40.084594]],
  [[78.2, 39.13], [79.897056, 40.827056]], [[72.3, 40.79], [73.25, 40.79]],
  [[77.8, 40.79], [77.8, 40.17]],
]) cut('GND', ...p);
for (const s of children(board, 'segment').filter(s => child(s, 'net')[1] === net.get('VBUS_RAW') &&
  [at(s, 'start'), at(s, 'end')].some(([x]) => x < 80.5))) erase(board, s);

const anchor = [76.5, 35.75];
const outlines = [['fp_rect', xy('start', [-7, -1.45]), xy('end', [7, 1.45]),
  ['stroke', ['width', '0.1'], ['type', 'solid']], ['fill', 'none'], layer('F.Fab')]];
const lands = pins.map((_, i) => ['pad', q(i + 1), 'smd', 'roundrect', xy('at', [(i - 3) * 2, 0]),
  xy('size', [1.35, 2.4]), ['layers', q('F.Cu'), q('F.Mask')], ['roundrect_rratio', '0.12']]);
const font = (size = .8) => ['effects', ['font', xy('size', [size, size]), ['thickness', '0.13']]];
const lib = ['footprint', q(fpName), ['version', '20240108'], ['generator', q('spm')], layer('F.Cu'),
  ['descr', q(fpSource)], ['attr', 'smd'], ...outlines, ...lands];
for (const item of j4.filter(n => Array.isArray(n) && /^(pad|fp_|model|attr)/.test(n[0]))) erase(j4, item);
j4[1] = q('SPM:' + fpName);
child(j4, 'at').splice(1, Infinity, ...anchor.map(N), '0');
prop(j4, 'Value')[2] = q('Case USB-C harness');
prop(j4, 'Datasheet')[2] = q(fpSource);
j4.push(['attr', 'smd'], ...outlines.map((n, i) => [...n, id('outline' + i)]),
  ...lands.map((n, i) => [...n, ['net', net.get(pins[i][1]), q('/' + pins[i][1])], id('pad' + i)]));
const pos = i => [anchor[0] + (i - 3) * 2, anchor[1]];
for (const [i, [, , label]] of pins.entries()) {
  board.push(['gr_text', q(label), xy('at', [pos(i)[0], 33.8]), layer('F.SilkS'), font(), id('text' + i)]);
}
board.push(['gr_text', q('J4 CASE USB'), xy('at', [66.3, 37.8]), layer('F.SilkS'), font(.95), id('J4-text')]);
board.push(['gr_poly', ['pts', xy('xy', [69.0, 35.45]), xy('xy', [69.0, 36.05]), xy('xy', [69.45, 35.75])],
  ['stroke', ['width', '0'], ['type', 'solid']], ['fill', 'solid'], layer('F.SilkS'), id('J4-pin-one')]);
const liPo = children(board, 'gr_text').find(n => value(n[1]) === 'J5  LiPo');
assert(liPo, 'J5 caption missing');
liPo[1] = q('J5');
child(liPo, 'at').splice(1, 2, '85.2', '35.3');
track('GND', .35, [pos(0), [70.5, 40.43], [70.315076, 40.614924]]);
track('USB_DM', .18, [pos(2), [74.5, 40.805], [74.57, 40.875]]);
track('USB_DP', .18, [pos(3), [76.5, 40.805], [76.43, 40.875]]);
track('USB_DM', .145, [[74.57, 40.875], [75.15, 40.875]]);
track('USB_DP', .145, [[76.43, 40.875], [75.85, 40.875]]);
track('VBUS_RAW', .35, [pos(5), [80.5, 37.35], [80.8, 37.65]]);
track('GND', .25, [pos(6), [82.5, 37.4], [82.25, 37.65]]);

function move(r, x, y, angle = 0) {
  const f = fp(r), before = at(f);
  assert(value(f[1]).includes('_0603_'), r);
  child(f, 'at').splice(1, Infinity, N(x), N(y), N(angle));
  for (const p of children(f, 'pad')) child(p, 'at')[3] = N((at(p)[2] ?? 0) - (before[2] ?? 0) + angle);
}
move('R13', 77.4, 39.2, 270);
move('R14', 72.6, 39.35, 270);
track('USB_CC1', .15, [pos(4), [78.5, 36.8], [77.4, 37.9], [77.4, 38.375]]);
track('GND', .145, [[77.4, 40.025], [77.655, 40.025], [77.8, 40.17]]);
track('USB_CC2', .15, [pos(1), [72.5, 37.9], [72.6, 38], [72.6, 38.525]]);
track('GND', .18, [[72.6, 40.175], [73.215, 40.79], [73.25, 40.79]]);
if (value(fp('R1')[1]).includes('_0603_')) {
  move('R1', 46.8, 84.35);
  move('R2', 47.05, 88.75);
  track('VBAT_A', .22, [[45.49, 85], [45.49, 84.835], [45.975, 84.35]]);
  track('BRIDGE_GATE', .15, [[46.51, 85], [47.16, 84.35], [47.625, 84.35]]);
  track('BRIDGE_GATE', .15, [[45.49, 87], [45.49, 88.015], [46.225, 88.75]]);
  track('BRIDGE_EN', .15, [[46.51, 87], [46.65, 87], [47.875, 88.225], [47.875, 88.75]]);
}
if (value(fp('R3')[1]).includes('_0603_')) {
  move('R3', 71.65, 104.3, 90);
  move('R4', 74.8, 104.3, 90);
  for (const p of [
    [[72.8, 105.28], [72.79, 105.29]], [[72.79, 105.29], [72.2, 105.29]],
    [[72.2, 105.29], [67.98, 105.29]], [[72.2, 105.29], [74.8, 105.29]],
  ]) cut('VDD_3V0', ...p);
  track('VDD_3V0', .145, [[67.98, 105.29], [69.6, 105.29], [70, 104.89], [70, 103.8],
    [70.325, 103.475], [71.65, 103.475], [72.8, 103.475], [74.8, 103.475]]);
  track('VDD_3V0', .145, [[72.8, 105.28], [73.05, 105.03], [73.05, 103.725], [72.8, 103.475]]);
  track('I2C_SCL', .145, [[72.2, 106.31], [71.65, 105.76], [71.65, 105.125]]);
  track('I2C_SDA', .145, [[74.8, 106.31], [74.8, 105.125]]);
}

const schJ4 = children(sch, 'symbol').find(n => ref(n) === 'J4');
const embedded = children(child(sch, 'lib_symbols'), 'symbol').find(n => value(n[1]) === 'Spider:SPM_J4');
const external = children(symLib, 'symbol').find(n => value(n[1]) === 'SPM_J4');
const [sx, sy, sa] = at(schJ4);
assert.equal(sa, 0);
const numbering = new Map(pins.map(([old, , name], i) => [old, [String(i + 1), name]]));
function deleteWire(pin) {
  const [x, y] = at(pin), port = [sx + x, sy - y];
  const wires = children(sch, 'wire').filter(w => children(child(w, 'pts'), 'xy')
    .some(n => eq(n.slice(1).map(Number), port)));
  const nc = children(sch, 'no_connect').filter(n => eq(at(n), port));
  assert.equal(wires.length + nc.length, 1, 'J4 obsolete pin');
  for (const w of wires) {
    const end = children(child(w, 'pts'), 'xy').map(n => n.slice(1).map(Number)).find(p => !eq(p, port));
    const labels = children(sch, 'label').filter(n => eq(at(n).slice(0, 2), end));
    assert.equal(labels.length, 1);
    erase(sch, labels[0]);
  }
  for (const n of [...wires, ...nc]) erase(sch, n);
}
for (const [root, removeWires] of [[embedded, true], [external, false]]) {
  for (const unit of children(root, 'symbol')) {
    for (const p of children(unit, 'pin')) {
      const replacement = numbering.get(value(child(p, 'number')[1]));
      if (replacement) {
        child(p, 'number')[1] = q(replacement[0]);
        child(p, 'name')[1] = q(replacement[1]);
      } else {
        if (removeWires) deleteWire(p);
        erase(unit, p);
      }
    }
  }
}
for (const p of children(schJ4, 'pin')) {
  const replacement = numbering.get(value(p[1]));
  if (replacement) p[1] = q(replacement[0]);
  else erase(schJ4, p);
}
for (const n of [schJ4, embedded, external]) {
  prop(n, 'Footprint')[2] = j4[1];
  prop(n, 'Value')[2] = prop(j4, 'Value')[2];
  prop(n, 'Datasheet')[2] = q(fpSource);
}
for (const tree of [board, sch]) {
  const rev = child(child(tree, 'title_block'), 'rev');
  if (rev) rev[1] = q('A-CASEUSB-0603');
}
if (refill) {
  const refilled = read(refill);
  for (const zone of children(board, 'zone').filter(z => !child(z, 'keepout'))) {
    const filled = children(refilled, 'zone').find(z => child(z, 'uuid')[1] === child(zone, 'uuid')[1]);
    const polygons = children(filled, 'filled_polygon');
    assert(polygons.length && polygons.every(p => child(p, 'layer')[1] === child(zone, 'layer')[1] &&
      p.slice(1).every(n => ['layer', 'pts'].includes(n[0]))));
    for (const old of children(zone, 'filled_polygon')) erase(zone, old);
    zone.push(...polygons);
  }
}
write(boardFile, board);
write(schematicFile, sch);
write('Spider.kicad_sym', symLib);
write(path.join('SPM.pretty', fpName + '.kicad_mod'), lib);
const packageMap = path.join(dir, 'Package_Change_Map.csv');
const mapLines = fs.readFileSync(packageMap, 'utf8').trimEnd().split('\n');
for (let i = 1; i < mapLines.length; i++) {
  const row = mapLines[i].split(',');
  const f = fp(row[0]), p = children(f, 'pad').find(n => value(n[1]) === row[1]);
  const [x, y, a] = at(f), [u, v] = at(p), t = a * Math.PI / 180;
  row.splice(5, 2, N(x + u * Math.cos(t) + v * Math.sin(t)), N(y - u * Math.sin(t) + v * Math.cos(t)));
  mapLines[i] = row.join(',');
}
fs.writeFileSync(packageMap, mapLines.join('\n') + '\n');
fs.writeFileSync(path.join(dir, 'Case_USB_Pin_Map.csv'), 'Pad,Silkscreen,Net,X_mm,Y_mm\n' +
  pins.map(([, name, label], i) => [i + 1, label, name, ...pos(i)].join(',')).join('\n') + '\n');
