import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { buildAdcStage } from '../tools/eda/build_adc_stage.mjs';
import { verifyStage, segmentDistance } from '../tools/eda/verify_adc_stage.mjs';

assert.equal(segmentDistance([0, 0], [2, 0], [1, 0], [3, 0]), 0);
assert.equal(segmentDistance([0, 0], [1, 1], [0, 1], [1, 0]), 0);
assert.equal(segmentDistance([0, 0], [1, 0], [2, 0], [3, 0]), 1);
assert.equal(segmentDistance([0, 0], [1, 0], [0, 1], [1, 1]), 1);
const directory = fs.mkdtempSync(path.join(os.tmpdir(), 'spm-adc-stage-'));
const file = path.join(directory, 'stage.epru');
const source = buildAdcStage().source;
function mutate(predicate, change) {
  return source.split('\n').map((line) => {
    if (!line) return line;
    const split = line.indexOf('||');
    const header = JSON.parse(line.slice(0, split));
    const body = JSON.parse(line.slice(split + 2).replace(/\|$/, ''));
    if (predicate(header, body)) change(header, body);
    return `${JSON.stringify(header)}||${JSON.stringify(body)}|`;
  }).join('\n');
}
try {
  fs.writeFileSync(file, source);
  const report = verifyStage(file);
  assert.equal(report.routedInputNets, 4);
  assert.equal(report.manufacturingRelease, 'BLOCKED');
  assert.equal(report.fullBoardComplete, false);
  assert.equal(report.nativeImportVerified, false);
  assert.ok(report.minimumDifferentNetCopperClearanceMm >= 0.199);
  // 检查器必须能发现实际原生文件内的错误，而不是只重复生成器的常量。
  fs.writeFileSync(file, mutate((h) => h.type === 'LINE' && h.id === 'track-ADC_AIN0-0', (_h, b) => { b.netName = 'ADC_AIN1'; }));
  assert.throws(() => verifyStage(file), /copper spacing/);
  fs.writeFileSync(file, mutate((h) => h.type === 'LINE' && h.id === 'outer-0', (_h, b) => { b.startX = 0; }));
  assert.throws(() => verifyStage(file));
  fs.writeFileSync(file, mutate((h) => h.type === 'PAD_NET' && h.id.includes('stage-R6') && h.id.includes('"2"'), (_h, b) => { b.padNet = 'ADC_AIN1'; }));
  assert.throws(() => verifyStage(file), /copper spacing/);
  fs.writeFileSync(file, mutate((h) => h.type === 'LINE' && h.id === 'track-ADC_AIN0-2', (_h, b) => { b.endX += 5; }));
  assert.throws(() => verifyStage(file), /mismatch|false|expression evaluated/);
  console.log('PASS: native ADC stage reconstruction; reject wrong-net shorts, swapped resistor pad, broken ring and pair mismatch; never release incomplete board.');
} finally {
  // 只移除本测试用 mkdtempSync 返回的文件和空目录，不对计算路径递归删除。
  if (fs.existsSync(file)) fs.unlinkSync(file);
  fs.rmdirSync(directory);
}
