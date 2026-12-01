import assert from 'node:assert/strict';
import {execFileSync} from 'node:child_process';
import {createHash} from 'node:crypto';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import {child, children, parse, value} from './kicad_sexpr.mjs';

const [source, reference, output] = process.argv.slice(2).map(file => path.resolve(file));
assert(output?.endsWith('.epro2') && !fs.existsSync(output),
  'Usage: node prepare_ring_r4_stackup.mjs <R3.epro2> <R3.kicad_pcb> <new R4.epro2>');

const mmPerMil = 0.0254;
const oldTitle = 'Spider RevA CaseUSB Edge R3 HDI REVIEW';
const newTitle = 'Spider RevA CaseUSB R4 Stackup REVIEW';
const oldDocument = oldTitle + '.epru';
const newDocument = newTitle + '.epru';
const layerIds = new Map([
  ['F.Cu', 1], ['dielectric 1', 361], ['In1.Cu', 15],
  ['dielectric 2', 362], ['In2.Cu', 16], ['dielectric 3', 363], ['B.Cu', 2],
]);

const board = parse(fs.readFileSync(reference, 'utf8'));
const stack = children(child(child(board, 'setup'), 'stackup'), 'layer');
assert.deepEqual(stack.map(row => value(row[1])), [...layerIds.keys()]);
const mmById = new Map(stack.map(row => [
  layerIds.get(value(row[1])), Number(child(row, 'thickness')[1]),
]));
const nominalMm = Number(child(child(board, 'general'), 'thickness')[1]);
const sum = values => [...values].reduce((a, b) => a + b, 0);
assert([...mmById.values()].every(mm => Number.isFinite(mm) && mm > 0));
assert.equal(nominalMm, 1);
assert(Math.abs(sum(mmById.values()) - nominalMm) < 1e-9);

const tar = (...args) => execFileSync('tar.exe', args, {maxBuffer: 16 << 20});
const entries = pkg => tar('-tf', pkg).toString('utf8').trim().split(/\r?\n/);
const extract = (pkg, member) => tar('-xOf', pkg, member);
const hash = file => createHash('sha256').update(fs.readFileSync(file)).digest('hex');
const sourceHash = hash(source);
const members = entries(source);
const images = members.filter(name => /^IMAGE\/[a-f0-9]+\.webp$/.test(name));
assert(images.length > 0);
assert.deepEqual([...members].sort(), ['IMAGE/', ...images, 'project2.json', oldDocument].sort());
assert.equal(new Set(members).size, members.length);

// Read only PCB rows for edits; keep every other row and line ending verbatim.
function inspect(buffer) {
  const chunks = buffer.toString('utf8').split(/(\r?\n)/);
  let inPcb = false, pcbCount = 0;
  const rows = [];
  for (let i = 0; i < chunks.length; i += 2) {
    if (!chunks[i]) continue;
    const j = chunks[i].indexOf('||');
    assert(j >= 0);
    const head = chunks[i].slice(0, j);
    const header = JSON.parse(head);
    if (!inPcb && header.type !== 'DOCHEAD') continue;
    const body = chunks[i].slice(j + 2);
    const suffix = body.endsWith('|') ? '|' : '';
    const data = JSON.parse(suffix ? body.slice(0, -1) : body);
    if (header.type === 'DOCHEAD') {
      inPcb = data.docType === 'PCB';
      if (inPcb) pcbCount++;
    } else {
      rows.push({i, head, header, data, suffix});
    }
  }
  assert.equal(pcbCount, 1);
  return {chunks, rows};
}

const original = inspect(extract(source, oldDocument));
const changed = new Map();
const seen = new Set();
let maskMil = 0, maskCount = 0, renamed = 0;
for (const row of original.rows) {
  const {type, id} = row.header;
  if (type === 'LAYER_PHYS') {
    const [, layerId] = JSON.parse(id);
    assert(!seen.has(layerId));
    seen.add(layerId);
    if (mmById.has(layerId)) {
      const mm = mmById.get(layerId);
      assert.equal(row.data.thickness, mm, 'Unexpected source thickness; not the R3 unit defect');
      changed.set(row.i, {...row.data, thickness: mm / mmPerMil});
    } else if ([5, 6].includes(layerId)) {
      assert.equal(row.data.thickness, 0.394);
      maskMil += row.data.thickness;
      maskCount++;
    } else {
      assert([3, 4, 7, 8].includes(layerId));
      assert.equal(row.data.thickness, 0);
    }
  } else if (type === 'META') {
    assert.equal(row.data.title, 'Spider_RevA_Ring_R3');
    changed.set(row.i, {...row.data, title: 'Spider_RevA_Ring_R4'});
    renamed++;
  }
}
assert.equal(seen.size, 13);
assert.equal(maskCount, 2);
assert.equal(renamed, 1);
assert.equal(changed.size, mmById.size + 1);

const patched = original.chunks.slice();
for (const {i, head, suffix} of original.rows) {
  if (changed.has(i)) patched[i] = head + '||' + JSON.stringify(changed.get(i)) + suffix;
}
const meta = JSON.parse(extract(source, 'project2.json'));
assert.equal(meta.title, oldTitle);
const revisedMeta = {...meta, title: newTitle};

const work = fs.mkdtempSync(path.join(os.tmpdir(), 'spm-easyeda-r4-'));
try {
  fs.writeFileSync(path.join(work, 'project2.json'), JSON.stringify(revisedMeta, null, 2) + '\n');
  fs.writeFileSync(path.join(work, newDocument), patched.join(''));
  fs.mkdirSync(path.join(work, 'IMAGE'));
  for (const image of images) fs.writeFileSync(path.join(work, image), extract(source, image));
  const zip = path.join(work, 'r4.zip');
  tar('-a', '-cf', zip, '-C', work, 'project2.json', newDocument, 'IMAGE');

  assert.deepEqual(entries(zip).sort(), members.map(n => n === oldDocument ? newDocument : n).sort());
  assert.deepEqual(JSON.parse(extract(zip, 'project2.json')), revisedMeta);
  for (const image of images) assert.deepEqual(extract(zip, image), extract(source, image));
  const result = inspect(extract(zip, newDocument));
  assert.equal(result.chunks.length, original.chunks.length);
  for (let i = 0; i < result.chunks.length; i++) {
    if (!changed.has(i)) assert.equal(result.chunks[i], original.chunks[i], 'Unexpected document edit');
  }
  for (const row of result.rows) {
    if (!changed.has(row.i)) continue;
    assert.deepEqual(row.data, changed.get(row.i));
    assert.equal(row.head, original.rows.find(r => r.i === row.i).head);
  }
  const physical = result.rows.filter(r => r.header.type === 'LAYER_PHYS');
  const totalMm = layers => sum(layers.map(r => r.data.thickness)) * mmPerMil;
  const copperAndDielectric = physical.filter(r => mmById.has(JSON.parse(r.header.id)[1]));
  assert(Math.abs(totalMm(copperAndDielectric) - nominalMm) < 1e-9);
  const count = (type, keep = () => true) => result.rows.filter(r => r.header.type === type && keep(r.data)).length;
  const preserved = {
    tracks: count('LINE'),
    vias: count('VIA'),
    blindVias1to2: count('VIA', d => d.viaType === 'BLIND' && d.ruleName === '1-2'),
    components: count('COMPONENT'),
    component3DModelReferences: count('COMPONENT', d => Boolean(d.attrs?.['3D Model'])),
    padNetAssignments: count('PAD_NET'),
    groundPourBoundaries: count('POUR', d => d.netName === '/GND'),
    cachedPours: count('POURED'),
    rules: count('RULE'),
    ruleSelectors: count('RULE_SELECTOR'),
  };
  assert.deepEqual(preserved, {
    tracks: 784, vias: 207, blindVias1to2: 38, components: 81, component3DModelReferences: 71,
    padNetAssignments: 324, groundPourBoundaries: 2, cachedPours: 2, rules: 16, ruleSelectors: 116,
  });
  assert.equal(hash(source), sourceHash);
  fs.copyFileSync(zip, output, fs.constants.COPYFILE_EXCL);
  const outputHash = hash(output);
  assert.equal(outputHash, hash(zip));
  const rounded = mm => Number(mm.toFixed(8));
  console.log(JSON.stringify({
    sourceSha256: sourceHash,
    outputSha256: outputHash,
    pcbRowsChanged: changed.size,
    physicalLayerRowsChanged: mmById.size,
    priorThicknessIncludingMasksMm: rounded((nominalMm + maskMil) * mmPerMil),
    thicknessExcludingMasksMm: rounded(totalMm(copperAndDielectric)),
    thicknessIncludingMasksMm: rounded(totalMm(physical)),
    layers: [...layerIds].map(([name, id]) => ({
      name, id, thicknessMm: mmById.get(id), thicknessMil: mmById.get(id) / mmPerMil,
    })),
    preserved,
    verificationScope: 'Archive and document data only; no new EasyEDA DRC or 3D render.',
  }, null, 2));
} finally {
  for (const file of ['project2.json', newDocument, ...images, 'r4.zip']) {
    fs.rmSync(path.join(work, file), {force: true});
  }
  const imageDir = path.join(work, 'IMAGE');
  if (fs.existsSync(imageDir)) fs.rmdirSync(imageDir);
  fs.rmdirSync(work);
}
