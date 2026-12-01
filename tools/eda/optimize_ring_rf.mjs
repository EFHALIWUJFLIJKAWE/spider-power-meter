import fs from 'node:fs';
import {randomUUID} from 'node:crypto';
import {parse, print, child, children, q, value} from './kicad_sexpr.mjs';

// Apply to the verified routed Rev A, writing a separate KiCad 8 board.
const [source, output] = process.argv.slice(2);
if (!source || !output || source === output) throw new Error('Use separate source and output boards');
const board = parse(fs.readFileSync(source, 'utf8'));
const nets = new Map(children(board, 'net').map(n => [value(n[2]), n[1]]));
const fp = ref => children(board, 'footprint').find(f =>
  children(f, 'property').some(p => value(p[1]) === 'Reference' && value(p[2]) === ref));
const at = (x, key) => child(x, key)?.slice(1, 3).map(Number);
const xy = (key, point) => [key, ...point.map(x => String(+x.toFixed(6)))];
const eq = (p, r) => p && Math.hypot(p[0] - r[0], p[1] - r[1]) < 1e-7;
const id = () => ['uuid', q(randomUUID())];
const [F, L2, L3, B] = ['F.Cu', 'In1.Cu', 'In2.Cu', 'B.Cu'];
function remove(kind, name, condition, expected) {
  const matches = children(board, kind).filter(o => child(o, 'net')?.[1] === nets.get(name) && condition(o));
  if (matches.length !== expected) throw new Error(`${name}: found ${matches.length} ${kind}, wanted ${expected}`);
  for (const item of matches) board.splice(board.indexOf(item), 1);
}
function cut(name, layer, pairs) {
  remove('segment', name, s => value(child(s, 'layer')[1]) === layer && pairs.some(([p, r]) =>
    (eq(at(s, 'start'), p) && eq(at(s, 'end'), r)) || (eq(at(s, 'start'), r) && eq(at(s, 'end'), p))), pairs.length);
}
function track(name, layer, width, ...points) {
  for (let i = 1; i < points.length; i++) {
    if (eq(points[i - 1], points[i])) continue;
    board.push(['segment', xy('start', points[i - 1]), xy('end', points[i]),
      ['width', String(width)], ['layer', q(layer)], ['net', nets.get(name)], id()]);
  }
}
function gvia(point, diameter = .5) {
  board.push(['via', xy('at', point), ['size', String(diameter)], ['drill', '0.25'],
    ['layers', q(F), q(B)], ['net', nets.get('/GND')], id()]);
}
function outline(zone, points) {
  child(child(zone, 'polygon'), 'pts').splice(1, Infinity, ...points.map(p => xy('xy', p)));
}
function zoneNamed(name) {
  return children(board, 'zone').find(z => value(child(z, 'name')?.[1]) === name);
}

// Reroute DC rails outside the matching window, not just the copper pours.
cut('/NRF_VBUS', B, [[[104.86,74.48],[112.49,74.48]],[[112.49,74.48],[114.24,72.73]],[[114.24,72.73],[114.24,67.97]]]);
track('/NRF_VBUS', B, .145, [104.86,74.48],[111.65,74.48],[114.24,71.89],[114.24,67.97]);
cut('/VDD_3V0', L3, [[[113.12,71.19],[114.24,72.31]],[[114.24,72.31],[114.24,77.77]]]);
track('/VDD_3V0', L3, .145, [113.12,71.19],[113.63,71.7],[113.63,72.51],
  [113.12,73.02],[113.12,75.55],[114.24,76.67],[114.24,77.77]);

// Turn the output shunt capacitor toward the feed; keep its ground outside the window.
const c37 = fp('C37');
if (!eq(at(c37, 'at'), [116.35,75.04])) throw new Error('Unexpected C37 placement');
child(c37, 'at').splice(1, Infinity, '115.66', '74.56', '90');
for (const p of children(c37, 'pad')) child(p, 'at')[3] = '90';
cut('/RF_ANT', F, [[[115.87,75.04],[114.765,75.04]],[[114.765,75.04],[114.685,74.96]],
  [[114.685,74.96],[114.685,77.915]],[[114.685,77.915],[114.5,78.1]]]);
track('/RF_ANT', F, .18, [114.685,74.96],[114.685,75.04],[114.685,77.915],[114.5,78.1]);
track('/RF_ANT', F, .16, [114.685,75.04],[115.66,75.04]);
cut('/GND', F, [[[113.7,73.04],[113.7,72.53]],[[116.83,75.04],[116.83,74.51]]]);
remove('via', '/GND', v => eq(at(v, 'at'), [113.7,72.53]) || eq(at(v, 'at'), [116.83,74.51]), 2);
track('/GND', F, .24, [113.7,73.04],[114.25,73.04]);
gvia([114.25,73.04]);
track('/GND', F, .24, [115.66,74.08],[115.66,73.58]);
gvia([115.66,73.58]);

const match = zoneNamed('RF matching return window');
outline(match, [[113.37,73.60],[115.29,73.60],[115.29,74.65],[116.03,74.65],
  [116.03,75.42],[113.37,75.42]]);
child(child(match, 'keepout'), 'tracks')[1] = 'not_allowed';
child(child(match, 'keepout'), 'vias')[1] = 'not_allowed';

// Parallel shell returns keep the connector launch tied to both inner planes.
for (const [x, y, padY] of [[115.24,75.80,76.625],[116.96,75.80,76.625],[116.96,80.37,79.575]]) {
  track('/GND', F, .24, [x,padY],[x,y]);
  gvia([x,y]);
}

// Stitch both sides of the connector-side USB transition without moving the pair.
for (const p of [[77.03,42.10],[74.01,42.36]]) gvia(p);

// Remove the long L3 slot beside USB; the targeted routing pass reconnects it off L3.
cut('/USB_POWER_GOOD', L3, [[[104.02,68.74],[104.02,76.23]],[[104.02,76.23],[103.88,76.37]],
  [[103.88,76.37],[103.88,77.7]],[[103.88,77.7],[103.46,78.12]],
  [[103.46,78.12],[103.46,80.36]],[[103.46,80.36],[102.97,80.85]],[[102.97,80.85],[102.97,81.13]],
  [[105.42,81.55],[105.42,80.57]],[[105.42,80.57],[105.7,80.29]],[[105.7,80.29],[106.12,80.29]],
  [[106.12,80.29],[106.89,79.52]],[[106.89,79.52],[108.15,79.52]]]);
cut('/USB_POWER_GOOD', B, [[[102.97,81.13],[103.39,81.55]],[[103.39,81.55],[105.42,81.55]]]);
cut('/USB_POWER_GOOD', F, [[[108.15,79.52],[108.04,79.63]],[[108.04,79.63],[108.04,80]]]);
cut('/USB_POWER_GOOD', L2, [[[108.1,77.75],[108.04,77.81]],[[108.04,77.81],[108.04,80]]]);
remove('via', '/USB_POWER_GOOD', v => [[102.97,81.13],[105.42,81.55],[108.15,79.52],[108.04,80]]
  .some(p => eq(at(v, 'at'), p)), 4);

cut('/CHARGE_EN1', L3, [[[89.81,51.8],[90.51,51.8]],[[90.51,51.8],[101.92,63.21]],
  [[101.92,63.21],[101.92,70.21]],[[101.92,70.21],[102.83,71.12]],[[102.83,71.12],[102.83,79.8]],
  [[102.83,79.8],[102.97,79.94]]]);
// The moved low-speed traces form a separate L2 pocket here; bond it to L3.
gvia([104.10,74.40]);

child(child(board, 'title_block'), 'rev')[1] = q('A-RF2');
for (const z of children(board, 'zone')) {
  for (let i = z.length - 1; i >= 0; i--) if (Array.isArray(z[i]) && z[i][0] === 'filled_polygon') z.splice(i, 1);
}
fs.writeFileSync(output, '(kicad_pcb\n' + board.slice(1).map(print).join('\n') + '\n)\n');
