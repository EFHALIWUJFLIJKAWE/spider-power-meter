import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { readNativeText, readNativeFile, activeRecords, componentAttributes, componentPadNets, nativeLine } from '../tools/eda/native.mjs';
import { makePwFootprint, validatePwFootprint, FP_UUID, PW_PINS } from '../tools/eda/ads1220_pw.mjs';

const root = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
const generated = readNativeText(makePwFootprint()).get(`FOOTPRINT:${FP_UUID}`);
assert.deepEqual(validatePwFootprint(generated), []);
assert.equal(activeRecords(generated, 'PAD').length, 16);
assert.equal(new Set(activeRecords(generated, 'PAD').map((p) => p.body.num)).size, 16);
// 独立列出 TI 表 5-1 的 PW 列，防止生成器与期望值一起发生偏移。
assert.deepEqual(PW_PINS.map((p) => p.function), ['SCLK', 'CS', 'CLK', 'DGND', 'AVSS', 'AIN3/REFN1', 'AIN2', 'REFN0', 'REFP0', 'AIN1', 'AIN0/REFP1', 'AVDD', 'DVDD', 'DRDY', 'DOUT/DRDY', 'DIN']);
assert.equal(PW_PINS.find((p) => p.number === 3).net, 'GND');
assert.equal(PW_PINS.find((p) => p.number === 9).net, 'BRIDGE_EXC+');
assert.equal(PW_PINS.find((p) => p.number === 8).net, 'GND');
assert.ok(!PW_PINS.some((p) => /RESET|START/.test(p.function)));
const pad = (n) => activeRecords(generated, 'PAD').find((p) => p.body.num === String(n)).body;
assert.ok(pad(1).centerY > pad(8).centerY);
assert.ok(pad(9).centerY < pad(16).centerY);
assert.ok(Math.abs((pad(16).centerX - pad(1).centerX) * 0.0254 - 5.8) < 0.00001);
assert.ok(Math.abs((pad(1).centerY - pad(2).centerY) * 0.0254 - 0.65) < 0.00001);

// 实际历史错误作为负样本：必须拒绝，不能只检验“共有 16 个焊盘”。
const historical = readNativeFile(path.join(root, 'eda-audit/RouteChamfer45/PM_Claw_PowerMeter_V1_Validation_RouteChamfer45_86OD54ID.epru'));
const pcb = [...historical.values()].find((d) => d.type === 'PCB');
const u2 = activeRecords(pcb, 'COMPONENT').find((c) => componentAttributes(pcb, c.id).Designator === 'U2');
assert.ok(u2);
const attrs = componentAttributes(pcb, u2.id);
const historicalFootprint = historical.get(`FOOTPRINT:${attrs.FootprintName}`);
const failures = validatePwFootprint(historicalFootprint);
assert.ok(failures.some((e) => /Duplicate physical pad number/.test(e)));
assert.ok(failures.some((e) => /Missing pad 16/.test(e)));
assert.ok(failures.some((e) => /wrong PW row/.test(e)));
assert.ok(componentPadNets(pcb, u2.id).some((p) => p.number === '1' && p.net === '3V3_A'));

const damaged = readNativeText(makePwFootprint()).get(`FOOTPRINT:${FP_UUID}`);
activeRecords(damaged, 'PAD')[0].body.centerX = 0;
assert.ok(validatePwFootprint(damaged).length);
const rotated = readNativeText(makePwFootprint()).get(`FOOTPRINT:${FP_UUID}`);
activeRecords(rotated, 'PAD')[0].body.padAngle = 90;
assert.ok(validatePwFootprint(rotated).some((e) => /rotation/.test(e)));

const doc = (client) => nativeLine('DOCHEAD', null, 1, { docType: 'PCB', uuid: 'merge', client });
const merge = [doc('b'), nativeLine('PAD', 'p', 3, { num: 'old' }), doc('a'), nativeLine('PAD', 'p', 3, { num: 'tie-winner' }),
  nativeLine('PAD', 'deleted', 1, { num: 'x' }), nativeLine('PAD', 'deleted', 2, ''),
  nativeLine('PAD', 'newer', 2, { num: 'new' }), doc('b'), nativeLine('PAD', 'newer', 1, { num: 'stale' })].join('\n');
const merged = readNativeText(`\uFEFF${merge}`).get('PCB:merge');
assert.deepEqual(activeRecords(merged, 'PAD').map((r) => r.body.num).sort(), ['new', 'tie-winner']);
assert.throws(() => readNativeText('garbage'), /separator/);
assert.throws(() => readNativeText(nativeLine('PAD', 'p', 1, {})), /before DOCHEAD/);
const deleted = readNativeText(`${doc('a')}\n${nativeLine('PAD', 'p', 1, { num: '1' })}\n${nativeLine('DELETE_DOC', null, 2, { isDelete: true })}`).get('PCB:merge');
assert.equal(activeRecords(deleted).length, 0);

const generatedFile = path.join(root, 'hardware/pcb/rework-20261021/ADS1220IPWR_PW0016A.footprint.jsonl');
assert.equal(fs.readFileSync(generatedFile, 'utf8'), makePwFootprint(), 'checked-in generated source matches reproducible generator');
console.log(`PASS: TI PW 16-pin geometry/map, native merge/BOM/deletion, historical duplicate-pin regression (${failures.length} old errors rejected).`);
