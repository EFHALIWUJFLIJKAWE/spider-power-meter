import assert from 'node:assert/strict';
import fs from 'node:fs';
import {createHash} from 'node:crypto';
import {parse, print, child, children, q, value} from './kicad_sexpr.mjs';

const [mode, input, output, refilled] = process.argv.slice(2);
assert(['audit', 'apply', 'apply-r3', 'merge-fill'].includes(mode) && input, 'Use audit, apply, apply-r3 or merge-fill');
assert(mode !== 'audit' || (!output && !refilled), 'Audit writes JSON to stdout only');
const read = file => parse(fs.readFileSync(file, 'utf8'));
const board = read(input);
const coords = (item, key) => child(item, key).slice(1, 3).map(Number);
const str = (item, key) => value(child(item, key)?.[1]);
const names = new Map(children(board, 'net').map(n => [n[1], value(n[2])]));
const net = item => names.get(child(item, 'net')[1]);
const circles = children(board, 'gr_circle').filter(c => str(c, 'layer') === 'Edge.Cuts');
assert.equal(circles.length, 2);
assert(board.filter(n => Array.isArray(n) && str(n, 'layer') === 'Edge.Cuts')
  .every(n => n[0] === 'gr_circle'), 'Expected two circular routed edges');
assert.deepEqual(coords(circles[0], 'center'), coords(circles[1], 'center'));
const [cx, cy] = coords(circles[0], 'center');
const [inner, outer] = circles.map(c => {
  const [x, y] = coords(c, 'end');
  return Math.hypot(x - cx, y - cy);
}).sort((a, b) => a - b);
assert.equal(children(board, 'arc').length, 0);

function edgeReport() {
  const rows = [...children(board, 'segment'), ...children(board, 'via')].map(item => {
    const via = item[0] === 'via';
    const a = coords(item, via ? 'at' : 'start'), b = via ? a : coords(item, 'end');
    const x = a[0] - cx, y = a[1] - cy, dx = b[0] - a[0], dy = b[1] - a[1];
    const t = via ? 0 : Math.max(0, Math.min(1, -(x * dx + y * dy) / (dx * dx + dy * dy)));
    const half = Number(child(item, via ? 'size' : 'width')[1]) / 2;
    const innerGap = Math.hypot(x + t * dx, y + t * dy) - inner - half;
    const outerGap = outer - Math.max(Math.hypot(x, y), Math.hypot(x + dx, y + dy)) - half;
    return {kind: item[0], net: net(item), layer: str(item, 'layer'), a, b,
      edge: innerGap <= outerGap ? 'inner' : 'outer', gapMm: +Math.min(innerGap, outerGap).toFixed(5)};
  }).sort((a, b) => a.gapMm - b.gapMm);
  return {units: 'mm', center: [cx, cy], innerRadius: inner, outerRadius: outer,
    minima: Object.fromEntries(['segment', 'via'].map(k => [k,
      Object.fromEntries(['inner', 'outer'].map(e => [e,
        rows.find(r => r.kind === k && r.edge === e)?.gapMm]))])),
    below: Object.fromEntries([0.3, 0.4, 0.5, 0.65, 0.8, 1].map(d => [d,
      rows.filter(r => r.gapMm < d).length])),
    tightRoutes: rows.filter(r => r.gapMm < 0.55)};
}

const eq = (a, b) => a.every((x, i) => Math.abs(x - b[i]) < 1e-7);
const point = (k, xy) => [k, ...xy.map(String)];
function cutRoute(name, layer, old, next) {
  const found = [];
  for (let i = 1; i < old.length; i++) {
    const a = old[i - 1], b = old[i];
    const matches = children(board, 'segment').filter(n => net(n) === '/' + name && str(n, 'layer') === layer &&
      ((eq(coords(n, 'start'), a) && eq(coords(n, 'end'), b)) ||
        (eq(coords(n, 'start'), b) && eq(coords(n, 'end'), a))));
    assert.equal(matches.length, 1, `${name} ${layer}: ${a} to ${b}`);
    found.push(matches[0]);
  }
  const widths = new Set(found.map(n => child(n, 'width')[1]));
  assert.equal(widths.size, 1, 'Do not combine differently sized traces');
  const template = found[0];
  for (const n of found) board.splice(board.indexOf(n), 1);
  for (let i = 1; i < next.length; i++) {
    const a = next[i - 1], b = next[i];
    assert(!eq(a, b));
    const d = a.map((x, j) => Math.abs(x - b[j]));
    assert(d.some(x => x < 1e-7) || Math.abs(d[0] - d[1]) < 1e-7, `Non-45-degree trace: ${name} ${a} ${b}`);
    const id = createHash('sha256').update(JSON.stringify([mode === 'apply-r3' ? 'SPM-R3' : 'SPM-R2', name, layer, a, b]))
      .digest('hex').slice(0, 32).replace(/^(........)(....)(....)(....)/, '$1-$2-$3-$4-');
    board.push(template.map(n => !Array.isArray(n) ? n :
      ({start: point('start', a), end: point('end', b), uuid: ['uuid', q(id)]})[n[0]] ?? n));
  }
}

function moveVia(name, old, next) {
  const candidates = children(board, 'via').filter(n => net(n) === '/' + name && eq(coords(n, 'at'), old));
  assert.equal(candidates.length, 1, `${name} via ${old}`);
  const via = candidates[0];
  assert(Array.isArray(via[1]), 'Do not move HDI microvias');
  assert(!children(board, 'segment').some(n => net(n) === '/' + name &&
    (eq(coords(n, 'start'), old) || eq(coords(n, 'end'), old))), 'Rewrite all touching traces first');
  child(via, 'at').splice(1, 2, ...next.map(String));
}

function apply() {
  const F = 'F.Cu', B = 'B.Cu', L2 = 'In1.Cu', L3 = 'In2.Cu';
  // Shift the three parallel northern ADC lanes together to retain their spacing.
  cutRoute('ADC_DRDY', B, [[44.24,68.46],[44.24,67.06],[63.7,47.6],[86.31,47.6],[102.41,63.7],[102.41,64.4]],
    [[44.24,68.46],[44.24,66.74],[63.51,47.47],[86.39,47.47],[102.41,63.49],[102.41,64.4]]);
  cutRoute('ADC_DIN', B, [[44.38,66.22],[63.35,47.25],[86.45,47.25],[102.9,63.7],[102.9,64.61],
    [102.41,65.1],[102.41,78.47],[104.23,80.29]],
    [[44.23,66.05],[63.11,47.17],[86.51,47.17],[102.9,63.56],[102.9,64.61],
    [102.41,65.1],[102.41,65.92],[102.53,66.04],[102.53,78.59],[104.23,80.29]]);
  cutRoute('ADC_DIN', L3, [[44.38,66.22],[44.73,66.57],[44.73,71.89]],
    [[44.23,66.05],[44.73,66.55],[44.73,71.89]]);
  moveVia('ADC_DIN',[44.38,66.22],[44.23,66.05]);
  cutRoute('ADC_CS', B, [[39.9,66.5],[39.9,64.12],[57.12,46.9],[86.59,46.9],[104.09,64.4]],
    [[39.9,66.5],[39.9,64.09],[57.12,46.87],[86.63,46.87],[104.09,64.33],[104.09,64.4]]);
  cutRoute('ADC_CS', F, [[103.11,68.11],[102.13,69.09],[102.13,71.05],[102.55,71.47]],
    [[103.11,68.11],[102.16,69.06],[102.16,70.4],[102.35,70.59],[102.35,71.27],[102.55,71.47]]);

  // Move the southern bridge-enable lane and its layer transitions as one path.
  cutRoute('BRIDGE_EN', B, [[47.04,87.22],[62.16,102.34],[85.68,102.34],[89.88,98.14]],
    [[47.04,87.22],[62.40,102.58],[85.44,102.58],[89,99.02]]);
  cutRoute('ADC_SCK', B, [[41.65,82.53],[61.81,102.69],[67.34,102.69],[76.51,111.86]],
    [[41.65,82.53],[62.04,102.92],[67.57,102.92],[76.51,111.86]]);
  cutRoute('ADC_DOUT', B, [[46.06,87.64],[61.46,103.04],[67.2,103.04],[76.37,112.21]],
    [[46.06,87.64],[61.69,103.27],[67.43,103.27],[76.37,112.21]]);
  cutRoute('BRIDGE_EN', L3, [[89.88,98.14],[90.51,98.14],[98.14,90.51],[98.14,89.88]],
    [[89,99.02],[89.91,99.02],[98.98,89.95],[98.98,89.04]]);
  cutRoute('BRIDGE_EN', F, [[98.14,89.88],[102.48,85.54]], [[98.98,89.04],[102.48,85.54]]);
  moveVia('BRIDGE_EN',[89.88,98.14],[89,99.02]);
  moveVia('BRIDGE_EN',[98.14,89.88],[98.98,89.04]);

  // In2 escape: retain both endpoints; carry the central vertical leg outward.
  cutRoute('I2C_SCL', L3, [[74.02,105.82],[83.32,105.82],[100.73,88.41],[100.73,84.28],[104.72,80.29]],
    [[74.02,105.82],[83.54,105.82],[101.08,88.28],[101.08,83.93],[104.72,80.29]]);
  cutRoute('VDD_3V0', L3, [[74.9,106.19],[83.44,106.19],[102.97,86.66],[102.97,85.05]],
    [[74.9,106.19],[83.62,106.19],[102.97,86.84],[102.97,85.05]]);
  cutRoute('CHARGE_STATUS', F, [[84.8,46.61],[85.32,46.61],[102.97,64.26]],
    [[84.8,46.61],[85.45,47.26],[86.24,47.26],[102.97,63.99],[102.97,64.26]]);

  cutRoute('CHARGE_EN1', F, [[86.45,48.44],[89.81,51.8]], [[86.45,48.44],[89.01,51]]);
  cutRoute('CHARGE_EN1', L2, [[89.81,51.8],[93.66,51.8]], [[89.01,51],[89.16,51],[89.96,51.8],[93.66,51.8]]);
  moveVia('CHARGE_EN1',[89.81,51.8],[89.01,51]);
  cutRoute('GND', F, [[101.68,66.98],[101.170883,66.470883]],
    [[101.68,66.98],[101.45,66.75],[101.45,66.58]]);
  moveVia('GND',[101.170883,66.470883],[101.45,66.58]);
  cutRoute('GND', F, [[116.4,72.075],[117.25,72.075]], [[116.4,72.075],[117.1,72.075]]);
  moveVia('GND',[117.25,72.075],[117.1,72.075]);
  cutRoute('GND', F, [[116.96,79.575],[116.96,80.37]], [[116.96,79.575],[116.96,80.2],[116.85,80.31]]);
  moveVia('GND',[116.96,80.37],[116.85,80.31]);

  cutRoute('I2C_SCL', F, [[60.2,98.21],[68.3,106.31]], [[61.02,99.03],[68.3,106.31]]);
  cutRoute('I2C_SCL', B, [[47.53,85.54],[47.53,86.24],[59.5,98.21],[60.2,98.21]],
    [[47.53,85.54],[47.53,86.24],[52.1,90.81],[52.1,91.1],[60.03,99.03],[61.02,99.03]]);
  moveVia('I2C_SCL',[60.2,98.21],[61.02,99.03]);
  cutRoute('VDD_3V0', F, [[61.88,99.19],[67.98,105.29]], [[62.58,99.89],[67.98,105.29]]);
  cutRoute('VDD_3V0', B, [[50.96,90.44],[59.71,99.19],[61.88,99.19]],
    [[50.96,90.44],[60.41,99.89],[62.58,99.89]]);
  moveVia('VDD_3V0',[61.88,99.19],[62.58,99.89]);
  cutRoute('I2C_SDA', F, [[47.04,85.75],[68.11,106.82],[73.07,106.82]],
    [[47.04,85.75],[52.1,90.81],[52.1,91.1],[67.82,106.82],[73.07,106.82]]);
  cutRoute('I2C_SDA', F, [[75.95,104.37],[78.12,102.2],[86.52,102.2],[104.44,84.28],[104.44,83.58]],
    [[75.95,104.37],[77.84,102.48],[86.52,102.48],[104.44,84.56],[104.44,83.58]]);

}

function applyR3() {
  const L3 = 'In2.Cu';
  cutRoute('BRIDGE_EN', L3, [[89,99.02],[89.91,99.02],[98.98,89.95],[98.98,89.04]],
    [[89,99.02],[90.05,99.02],[98.98,90.09],[98.98,89.04]]);
  // The two parallel neighbors must move with BRIDGE_EN to retain their clearance.
  cutRoute('I2C_SCL', L3, [[74.02,105.82],[83.54,105.82],[101.08,88.28],[101.08,83.93],[104.72,80.29]],
    [[74.02,105.82],[83.68,105.82],[101.22,88.28],[101.22,83.79],[104.72,80.29]]);
  cutRoute('VDD_3V0', L3, [[74.9,106.19],[83.62,106.19],[102.97,86.84],[102.97,85.05]],
    [[74.9,106.19],[83.76,106.19],[102.97,86.98],[102.97,85.05]]);
}

if (mode === 'apply' || mode === 'apply-r3') {
  assert(output && !refilled);
  if (mode === 'apply') apply(); else applyR3();
  for (const zone of children(board, 'zone')) {
    for (const n of children(zone, 'filled_polygon')) zone.splice(zone.indexOf(n), 1);
  }
  const {minima, tightRoutes} = edgeReport();
  assert(Math.min(...Object.values(minima.segment)) >= 0.44, 'Trace setback regression');
  assert(Math.min(...Object.values(minima.via)) >= 0.50, 'Via setback regression');
  if (mode === 'apply-r3') {
    assert(!tightRoutes.some(r => r.gapMm < 0.50 && r.layer === 'In2.Cu' &&
      ['/BRIDGE_EN', '/I2C_SCL', '/VDD_3V0'].includes(r.net)), 'Edited lane must clear 0.50 mm');
  }
} else if (mode === 'merge-fill') {
  assert(output && refilled);
  const zones = children(read(refilled), 'zone');
  for (const zone of children(board, 'zone').filter(z => !child(z, 'keepout'))) {
    const match = zones.find(z => str(z, 'uuid') === str(zone, 'uuid'));
    assert(match, 'Refilled zone UUID does not match');
    const fill = children(match, 'filled_polygon');
    assert(fill.length && fill.every(p => p.slice(1).every(f => ['layer', 'pts'].includes(f[0]))),
      'Unexpected refill records for KiCad 8');
    for (const n of children(zone, 'filled_polygon')) zone.splice(zone.indexOf(n), 1);
    zone.push(...fill);
  }
}
if (output) fs.writeFileSync(output, '(kicad_pcb\n' + board.slice(1).map(print).join('\n') + '\n)\n', {flag:'wx'});
console.log(JSON.stringify(edgeReport(), null, 2));
