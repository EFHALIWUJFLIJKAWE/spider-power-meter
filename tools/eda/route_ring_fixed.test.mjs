import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import {spawnSync} from 'node:child_process';
import {fileURLToPath} from 'node:url';
import {test} from 'node:test';
import {parse, print, child, children} from './kicad_sexpr.mjs';

const script = fileURLToPath(new URL('./route_ring_fixed.mjs', import.meta.url));
const pcbRoot = fileURLToPath(new URL('../../hardware/pcb/', import.meta.url));
const boardName = 'Spider_RevA_Ring_REVIEW.kicad_pcb';
const variants = [
  ['reva-20261111-routing', 'RevA_Routed_Fixed.json', 776, 207],
  ['reva-20261112-case-usb-0603', 'RevA_CaseUSB_0603_Fixed.json', 772, 209],
];
const getPlan = file => path.join(pcbRoot, 'reva-fixed-routing', file);
const run = (...args) => spawnSync(process.execPath, [script, ...args], {encoding: 'utf8'});
const ok = r => assert.equal(r.status, 0, r.stderr);
const read = f => parse(fs.readFileSync(f, 'utf8'));
const geometry = (b, type) => children(b, type).map(print).sort();
const temp = t => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'spm-route-test-'));
  t.after(() => {
    for (const file of fs.readdirSync(dir)) fs.unlinkSync(path.join(dir, file));
    fs.rmdirSync(dir);
  });
  return dir;
};
for (const [variant, plan, segmentCount, viaCount] of variants) {
  test(variant + ' restores exact copper from a layout-only copy', t => {
    const tmp = temp(t);
    const source = path.join(pcbRoot, variant, boardName);
    const blank = path.join(tmp, 'blank.kicad_pcb');
    const built = path.join(tmp, 'built.kicad_pcb');
    ok(run('blank', source, blank));
    const layout = read(blank);
    assert.equal(children(layout, 'segment').length, 0);
    assert.equal(children(layout, 'via').length, 0);
    assert(children(layout, 'zone').every(z => !child(z, 'filled_polygon')));
    ok(run('apply', blank, getPlan(plan), built));
    const expected = read(source), actual = read(built);
    for (const [type, count] of [['segment', segmentCount], ['via', viaCount]]) {
      assert.equal(children(actual, type).length, count);
      assert.deepEqual(geometry(expected, type), geometry(actual, type));
    }
    assert.deepEqual(geometry(layout, 'footprint'), geometry(actual, 'footprint'));
    assert(children(actual, 'zone').every(z => !child(z, 'filled_polygon')));
    const same = path.join(tmp, 'same.kicad_pcb');
    ok(run('apply', source, getPlan(plan), same));
    assert.deepEqual(geometry(expected, 'zone'), geometry(read(same), 'zone'));
    assert.notEqual(run('apply', source, getPlan(plan), source).status, 0);
  });
}
test('rejects the other board revision without writing anything', t => {
  const tmp = temp(t), out = path.join(tmp, 'wrong.kicad_pcb');
  const r = run('apply', path.join(pcbRoot, variants[0][0], boardName), getPlan(variants[1][1]), out);
  assert.notEqual(r.status, 0);
  assert.match(r.stderr, /Board revision mismatch/);
  assert(!fs.existsSync(out));
});
test('rejects invalid plans and refuses to replace routed inputs with edited paths', t => {
  const tmp = temp(t), output = path.join(tmp, 'bad.kicad_pcb');
  const edited = path.join(tmp, 'edited.json');
  const source = path.join(pcbRoot, variants[1][0], boardName);
  const readPlan = () => JSON.parse(fs.readFileSync(getPlan(variants[1][1]), 'utf8'));
  const verifyError = (p, expected) => {
    fs.writeFileSync(edited, JSON.stringify(p));
    const r = run('apply', source, edited, output);
    assert.notEqual(r.status, 0);
    assert.match(r.stderr, expected);
    assert(!fs.existsSync(output));
  };
  const p = readPlan();
  p.nets['/NO_SUCH_NET'] = {segments: [], vias: []};
  verifyError(p, /Unknown net/);
  const change = readPlan();
  change.nets['/USB_DP'].segments[0][1] += .01;
  verifyError(change, /Input has different routing/);
});
