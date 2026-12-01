import assert from 'node:assert/strict';
import fs from 'node:fs';
import {createHash} from 'node:crypto';

const [source, output] = process.argv.slice(2);
assert(source && output, 'Usage: reva_caseusb_reroute_plan.mjs base-plan.json new-plan.json');
const plan = JSON.parse(fs.readFileSync(source, 'utf8'));
assert.equal(plan.format, 'spm-fixed-routing/1');
assert.equal(plan.revision, 'Rev A CaseUSB + 0603');
plan.revision = 'Rev A CaseUSB + 0603 manual reroute R1';

const get = name => {
  const group = plan.nets['/' + name];
  assert(group, name);
  return group;
};
const id = parts => createHash('sha256').update('SPM-CASEUSB-MANUAL-R1:' + parts.join(','))
  .digest('hex').slice(0, 32).replace(/^(........)(....)(....)(....)/, '$1-$2-$3-$4-');
const eq = (a, b) => a.length === b.length && a.every((n, i) => Math.abs(n - b[i]) < 1e-7);
function cut(net, layer, points) {
  const rows = get(net).segments;
  for (let i = 1; i < points.length; i++) {
    const a = points[i - 1], b = points[i];
    const found = rows.filter(r => r[0] === layer &&
      ((eq(r.slice(2, 4), a) && eq(r.slice(4, 6), b)) || (eq(r.slice(2, 4), b) && eq(r.slice(4, 6), a))));
    assert.equal(found.length, 1, net + ' ' + layer + ' ' + a + ' -> ' + b);
    rows.splice(rows.indexOf(found[0]), 1);
  }
}
function trace(net, layer, width, points) {
  for (let i = 1; i < points.length; i++) {
    const a = points[i - 1], b = points[i];
    get(net).segments.push([layer, width, ...a, ...b, id([net, layer, ...a, ...b])]);
  }
}
function cutVia(net, p) {
  const rows = get(net).vias;
  const found = rows.filter(r => eq(r.slice(1, 3), p));
  assert.equal(found.length, 1, net + ' via ' + p);
  rows.splice(rows.indexOf(found[0]), 1);
}
function via(net, p) {
  get(net).vias.push(['through', ...p, .5, .25, 'F.Cu', 'B.Cu', id([net, 'via', ...p])]);
}
const F = 'F.Cu', B = 'B.Cu', L3 = 'In2.Cu';

// J4 now passes through the D3 pad region before changing layers.
// Keep the long ring lanes and the MCU escape at their proven locations.
cut('USB_DP', F, [[76.5, 35.75], [76.5, 40.805], [76.43, 40.875], [75.85, 40.875]]);
cut('USB_DM', F, [[74.5, 35.75], [74.5, 40.805], [74.57, 40.875], [75.15, 40.875]]);
cut('USB_DP', B, [[76.43, 40.875], [76.43, 42.01], [75.4, 43.04], [75.4, 43.83]]);
cut('USB_DM', B, [[74.57, 40.875], [74.57, 43.86], [74.88, 44.17], [75.4, 44.17]]);
cutVia('USB_DP', [76.43, 40.875]);
cutVia('USB_DM', [74.57, 40.875]);
trace('USB_DP', F, .18, [[76.5, 35.75], [76.5, 37.45], [75.85, 38.1],
  [75.85, 40.875], [76.39, 41.415]]);
trace('USB_DM', F, .18, [[74.5, 35.75], [74.5, 37.45], [75.15, 38.1],
  [75.15, 40.875], [74.61, 41.415]]);
via('USB_DP', [76.39, 41.415]);
via('USB_DM', [74.61, 41.415]);
trace('USB_DP', B, .18, [[76.39, 41.415], [76.39, 42.01], [75.4, 43], [75.4, 43.83]]);
trace('USB_DM', B, .18, [[74.61, 41.415], [74.61, 43.79], [74.99, 44.17], [75.4, 44.17]]);

// Battery thermistor on the bottom, with one layer transition at each end.
cut('BAT_NTC', B, [[92.65, 37.8], [85.76, 37.8], [84.5, 36.54]]);
cut('BAT_NTC', F, [[84.5, 36.54], [84.07, 36.54], [82.67, 37.94], [82.67, 38.01],
  [82.32, 38.36], [82.25, 38.36], [81.9, 38.71], [81.9, 39.48], [80.71, 40.67]]);
cut('BAT_NTC', B, [[80.71, 40.67], [80.71, 41.13], [79.86, 41.98]]);
cutVia('BAT_NTC', [84.5, 36.54]);
cutVia('BAT_NTC', [80.71, 40.67]);
trace('BAT_NTC', B, .145, [[92.65, 37.8], [84.04, 37.8], [79.86, 41.98]]);

// VBUS to the fuse is the trunk; the TVS is a short shunt at the entry.
cut('VBUS_RAW', F, [[80.5, 35.75], [80.5, 37.35], [80.8, 37.65], [80.8, 38.6875], [81.1625, 39.05]]);
trace('VBUS_RAW', F, .35, [[80.5, 35.75], [80.5, 37.65], [80.5, 38.3875], [81.1625, 39.05]]);
trace('VBUS_RAW', F, .25, [[80.5, 37.65], [80.8, 37.65]]);
cut('VBUS_PROT', F, [[82.7375, 39.05], [82.35, 39.4375], [82.35, 41.4]]);
trace('VBUS_PROT', F, .32, [[82.7375, 39.05], [82.35, 39.4375], [82.35, 40.39]]);
trace('VBUS_PROT', F, .23, [[82.35, 40.39], [82.35, 41.4]]);

// Join the two PowerPath OUT pads before taking one wider trunk to C29.
cut('SYS_RAW', F, [[83, 42.55], [85.35, 44.9], [86.675, 44.9]]);
cut('SYS_RAW', F, [[83, 43.05], [84.825, 43.05], [86.675, 44.9], [88.3, 43.275], [89.25, 43.275]]);
trace('SYS_RAW', F, .24, [[83, 42.55], [83.7, 42.55], [84.2, 43.05]]);
trace('SYS_RAW', F, .24, [[83, 43.05], [84.2, 43.05]]);
trace('SYS_RAW', F, .35, [[84.2, 43.05], [86.05, 44.9], [86.675, 44.9], [88.3, 43.275], [89.25, 43.275]]);

// Match the two incoming bridge-2 lanes by sharing a parallel diagonal corridor.
cut('BR2_SIG_P', L3, [[38.5, 66.22], [33.04, 71.68], [33.04, 76.37]]);
cut('BR2_SIG_N', L3, [[40.74, 64.96], [33.88, 71.82], [33.88, 75.25]]);
trace('BR2_SIG_P', L3, .145, [[38.5, 66.22], [33.28, 71.44], [33.28, 76.13], [33.04, 76.37]]);
trace('BR2_SIG_N', L3, .145, [[40.74, 64.96], [40.74, 64.7], [34, 71.44], [34, 75.13], [33.88, 75.25]]);

const {nets, ...meta} = plan;
const table = rows => rows.length
  ? '[\n' + rows.map(r => '        ' + JSON.stringify(r)).join(',\n') + '\n      ]' : '[]';
const blocks = Object.entries(nets).map(([name, p]) => '    ' + JSON.stringify(name) +
  ': {\n      "segments": ' + table(p.segments) + ',\n      "vias": ' + table(p.vias) + '\n    }');
fs.writeFileSync(output, JSON.stringify(meta, null, 2).slice(0, -2) + ',\n  "nets": {\n' +
  blocks.join(',\n') + '\n  }\n}\n', {flag: 'wx'});
