import assert from 'node:assert/strict';
import {execFileSync} from 'node:child_process';
import {createHash} from 'node:crypto';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import {activeRecords, componentAttributes, componentPadNets, readNativeText} from './native.mjs';

const [input, output, flag] = process.argv.slice(2);
const verifyOnly = flag === '--verify';
assert(input?.endsWith('.epro2') && output?.endsWith('.epro2') &&
  (!flag || verifyOnly) && fs.existsSync(output) === verifyOnly,
  'Usage: node prepare_ring_r5_netlist.mjs <R4.epro2> <R5.epro2> [--verify]');
const oldTitle = 'Spider RevA CaseUSB R4 Stackup REVIEW';
const newTitle = 'Spider RevA CaseUSB R5 Netlist REVIEW';
const oldMember = oldTitle + '.epru';
const newMember = newTitle + '.epru';
const tar = (...args) => execFileSync('tar.exe', args, {maxBuffer: 16 << 20});
const list = file => tar('-tf', file).toString('utf8').trim().split(/\r?\n/);
const entry = (file, member) => tar('-xOf', file, member);
const sha = file => createHash('sha256').update(fs.readFileSync(file)).digest('hex');
const members = list(input);
const images = members.filter(name => /^IMAGE\/[a-f0-9]+\.webp$/.test(name));
assert(images.length > 0);
assert.deepEqual(members.slice().sort(), ['IMAGE/', ...images, oldMember, 'project2.json'].sort());
const project = JSON.parse(entry(input, 'project2.json'));
assert.equal(project.title, oldTitle);
const revised = {...project, title: newTitle};
const original = entry(input, oldMember).toString('utf8');
const inputSha = sha(input);

const point = (x, y) => {
  assert(Number.isFinite(x) && Number.isFinite(y));
  return [x, y].map(n => Math.round(n * 1e5)).join(',');
};
const uniqueMap = pairs => {
  const m = new Map(pairs);
  assert.equal(m.size, pairs.length, 'Duplicate identity in R4 project');
  return m;
};

// This imported page uses one straight, labeled stub or explicit NO_CONNECT on each pin.
function audit(text, prefix, bindingPresent) {
  const docs = readNativeText(text);
  const only = type => {
    const matches = [...docs.values()].filter(d => d.type === type);
    assert.equal(matches.length, 1, `Expected one ${type}`);
    return matches[0];
  };
  const pcb = only('PCB'), sheet = only('SCH_PAGE'), sch = only('SCH');
  const meta = doc => activeRecords(doc, 'META')[0].body;
  assert.equal(meta(sheet).schematic, sch.uuid);
  assert.equal(meta(pcb).board, meta(sch).board);
  const components = activeRecords(pcb, 'COMPONENT');
  const pcbByRef = uniqueMap(components.map(c => [componentAttributes(pcb, c.id).Designator, c]));
  const attrs = activeRecords(sheet, 'ATTR');
  const wires = uniqueMap(attrs.filter(r => r.body.key === 'NET').map(r => [r.body.parentId, r.body]));
  const wireIds = new Set(activeRecords(sheet, 'WIRE').map(r => r.id));
  const endpoints = new Map();
  for (const {body: l} of activeRecords(sheet, 'LINE')) {
    const label = wires.get(l.lineGroup);
    assert(label && wireIds.has(l.lineGroup), 'Unexpected wire structure');
    assert(l.startX === l.endX || l.startY === l.endY);
    const a = point(l.startX, l.startY), b = point(l.endX, l.endY);
    assert(a !== b && !endpoints.has(a) && !endpoints.has(b), 'Overlapping stub endpoints');
    assert([a, b].includes(point(label.x, label.y)));
    for (const k of [a, b]) endpoints.set(k, {id: l.lineGroup, name: label.value});
  }
  const nc = uniqueMap(attrs.filter(r => r.body.key === 'NO_CONNECT').map(r => [r.body.parentId, r.body]));
  const footprintOverrides = uniqueMap(attrs.filter(r => r.body.key === 'Footprint')
    .map(r => [r.body.parentId, r]));
  const matched = new Set(), ncSeen = new Set(), wireSeen = new Set(), names = new Set();
  const pins = [], fixes = new Map(), duplicatePads = [];
  let connected = 0, notConnected = 0, physicalPads = 0;
  for (const {id, body} of activeRecords(sheet, 'COMPONENT')) {
    const a = componentAttributes(sheet, id);
    const ref = a.Designator;
    if (!ref) {
      assert(!body.attrs['Unique ID'] && a.Symbol && body.partId === 'default841x594.1');
      continue;
    }
    const c = pcbByRef.get(ref);
    assert(c && !matched.has(ref));
    matched.add(ref);
    const p = componentAttributes(pcb, c.id);
    assert.equal(body.rotation, 0);
    assert.equal(body.isMirror, false);
    assert(a['Unique ID'] && a['Unique ID'] === body.attrs['Unique ID'] &&
      a['Unique ID'] === c.body.attrs['Unique ID'], `Unique ID mismatch on ${ref}`);
    const device = meta(docs.get('DEVICE:' + a.Device)).attributes;
    assert.equal(a.Device, p.Device);
    assert.equal(a.Symbol, device.Symbol);
    assert.equal(p.Footprint, device.Footprint);
    const override = footprintOverrides.get(id);
    assert(override);
    assert.equal(override.body.value, bindingPresent ? p.Footprint : null);
    fixes.set(override.id, p.Footprint);

    const footprint = docs.get('FOOTPRINT:' + p.Footprint);
    assert(footprint);
    const padsById = uniqueMap(activeRecords(footprint, 'PAD').map(r => [r.id, String(r.body.num)]));
    const assigned = componentPadNets(pcb, c.id);
    for (const pad of assigned) assert.equal(padsById.get(pad.padId), pad.number, `Pad mismatch on ${ref}`);
    const byNumber = Map.groupBy(assigned, pad => pad.number);
    const symbol = docs.get('SYMBOL:' + a.Symbol);
    assert(symbol);
    for (const pin of activeRecords(symbol, 'PIN').filter(r => r.body.partId === body.partId)) {
      const number = componentAttributes(symbol, pin.id)['Pin Number'];
      const k = point(body.x + pin.body.x, body.y + pin.body.y);
      const wire = endpoints.get(k), noConnectId = id + '-' + pin.id;
      const mark = nc.get(noConnectId);
      const pads = byNumber.get(number);
      assert(pads?.length && Boolean(wire) !== Boolean(mark), `Unmatched schematic pin ${ref}.${number}`);
      byNumber.delete(number);
      if (wire) {
        assert(!wireSeen.has(wire.id), 'Two pins assigned to one stub');
        wireSeen.add(wire.id);
        names.add(wire.name);
        connected++;
      } else {
        assert.equal(point(mark.x, mark.y), k);
        assert.equal(mark.value, 'yes');
        ncSeen.add(noConnectId);
        notConnected++;
      }
      const expected = wire ? prefix + wire.name : `unconnected-(${ref}-Pad${number})`;
      for (const pad of pads) assert.equal(pad.net, expected, `Network mismatch on ${ref}.${number}`);
      physicalPads += pads.length;
      if (pads.length > 1) duplicatePads.push({ref, number, pads: pads.length, label: wire?.name});
      pins.push([ref, number, wire?.name ?? null, pads.map(pad => pad.padId)]);
    }
    assert.equal(byNumber.size, 0, `PCB pads without schematic pins on ${ref}`);
  }
  assert.equal(matched.size, 81);
  assert.equal(components.length, matched.size);
  assert.equal(fixes.size, footprintOverrides.size);
  assert.equal(connected, wireSeen.size);
  assert.equal(connected, wires.size);
  assert.equal(connected, wireIds.size);
  assert.equal(connected, 269);
  assert.equal(ncSeen.size, nc.size);
  assert.equal(notConnected, 54);
  assert.equal(names.size, 60);
  assert.equal(physicalPads, 324);
  assert.deepEqual(duplicatePads, [{ref: 'J3', number: '2', pads: 2, label: 'GND'}]);
  assert.equal(activeRecords(pcb, 'PAD_NET').length, physicalPads);
  return {pcb, sheet, fixes, names, pins, duplicatePads, connected, notConnected, physicalPads};
}

const before = audit(original, '/', false);
const renames = new Map([...before.names].map(name => ['/' + name, name]));
const recordCounts = {};
function rewrite(text) {
  let pcb = false, sheet = false;
  return text.replace(/[^\r\n]+/g, row => {
    const i = row.indexOf('||');
    assert(i >= 0);
    const head = row.slice(0, i), h = JSON.parse(head);
    const tail = row.slice(i + 2), end = tail.endsWith('|') ? '|' : '';
    const d = () => JSON.parse(end ? tail.slice(0, -1) : tail);
    if (h.type === 'DOCHEAD') {
      const doc = d();
      pcb = doc.docType === 'PCB' && doc.uuid === before.pcb.uuid;
      sheet = doc.docType === 'SCH_PAGE' && doc.uuid === before.sheet.uuid;
    } else if (sheet && h.type === 'ATTR' && before.fixes.has(h.id)) {
      const a = d();
      assert(a.key === 'Footprint' && a.value === null);
      recordCounts.footprintBindings = (recordCounts.footprintBindings ?? 0) + 1;
      return head + '||' + JSON.stringify({...a, value: before.fixes.get(h.id)}) + end;
    } else if (pcb) {
      const type = h.type;
      const field = {LINE: 'netName', VIA: 'netName', POUR: 'netName', PAD_NET: 'padNet'}[type];
      let body = d(), nextId;
      if (field && renames.has(body[field])) {
        body = {...body, [field]: renames.get(body[field])};
      } else if (type === 'NET' || type === 'RULE_SELECTOR') {
        const id = JSON.parse(h.id);
        const key = type === 'NET' ? id : id[1];
        if (Array.isArray(key) && key[0] === 'NET' && renames.has(key[1])) {
          key[1] = renames.get(key[1]);
          nextId = JSON.stringify(id);
        }
      } else if (type === 'META') {
        assert.equal(body.title, 'Spider_RevA_Ring_R4');
        body = {...body, title: 'Spider_RevA_Ring_R5'};
      }
      if (nextId || field && renames.has(d()[field]) || type === 'META') {
        recordCounts[type] = (recordCounts[type] ?? 0) + 1;
        return nextId ? JSON.stringify({...h, id: nextId}) + '||' + tail : head + '||' + JSON.stringify(body) + end;
      }
    }
    return row;
  });
}
const expected = rewrite(original);
assert.deepEqual(recordCounts, {
  footprintBindings: 81, PAD_NET: 270, META: 1, LINE: 784, VIA: 207, POUR: 2, RULE_SELECTOR: 60, NET: 60,
});

function verifyArchive(file) {
  assert.deepEqual(list(file).sort(), members.map(n => n === oldMember ? newMember : n).sort());
  assert.deepEqual(JSON.parse(entry(file, 'project2.json')), revised);
  for (const image of images) assert.deepEqual(entry(file, image), entry(input, image));
  const text = entry(file, newMember).toString('utf8');
  assert.equal(text, expected, 'R5 differs outside permitted record updates');
  const after = audit(text, '', true);
  assert.deepEqual(after.pins, before.pins);
  assert.deepEqual(after.fixes, before.fixes);
  const finalNames = new Set(activeRecords(after.pcb, 'NET').map(r => JSON.parse(r.id)[1]));
  assert.equal(finalNames.size, 114);
  for (const name of after.names) assert(finalNames.has(name) && !finalNames.has('/' + name));
  return after;
}

if (!verifyOnly) {
  const work = fs.mkdtempSync(path.join(os.tmpdir(), 'spm-easyeda-r5-'));
  const zip = path.join(work, 'r5.zip');
  try {
    fs.writeFileSync(path.join(work, newMember), expected);
    fs.writeFileSync(path.join(work, 'project2.json'), JSON.stringify(revised, null, 2) + '\n');
    fs.mkdirSync(path.join(work, 'IMAGE'));
    for (const image of images) fs.writeFileSync(path.join(work, image), entry(input, image));
    tar('-a', '-cf', zip, '-C', work, 'project2.json', newMember, 'IMAGE');
    verifyArchive(zip);
    fs.copyFileSync(zip, output, fs.constants.COPYFILE_EXCL);
  } finally {
    for (const file of ['r5.zip', newMember, 'project2.json', ...images]) {
      fs.rmSync(path.join(work, file), {force: true});
    }
    const imageDir = path.join(work, 'IMAGE');
    if (fs.existsSync(imageDir)) fs.rmdirSync(imageDir);
    fs.rmdirSync(work);
  }
}
const verified = verifyArchive(output);
assert.equal(sha(input), inputSha);
console.log(JSON.stringify({
  inputSha256: inputSha, outputSha256: sha(output),
  footprintBindings: verified.fixes.size, schematicNamedPins: verified.connected,
  schematicNoConnectPins: verified.notConnected, pcbPadAssignments: verified.physicalPads,
  labelNamesSynchronized: verified.names.size, sharedPadNumbers: verified.duplicatePads,
  changedRecords: recordCounts,
  verificationScope: 'Static cross-check only. Track and pad geometry, stackup, pours and DRC thresholds are unchanged.',
}, null, 2));
