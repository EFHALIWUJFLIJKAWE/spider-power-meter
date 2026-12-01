import test from 'node:test';
import assert from 'node:assert/strict';
import { Encoder } from '@garmin/fitsdk';
import { parseCsv, parseFit, csvExport, rawCsv } from '../src/importers.js';
import { parseMeasurement, CadenceTracker } from '../src/ble.js';
test('CSV 识别 BOM、引号、缺测与真实零值', () => {
  const r = parseCsv('\uFEFFtime_s,power_w,cadence_rpm\n0,"200",90\n1,,91\n2,0,0\n');
  assert.equal(r.records.length, 2); assert.equal(r.rejected, 1); assert.equal(r.records[1].power, 0);
});
test('CSV 支持带时区日期和毫秒时间戳', () => {
  assert.equal(parseCsv('timestamp,power\n2026-11-02T10:00:00Z,100').clock, 'absolute');
  assert.equal(parseCsv('timestamp,power\n1700000000000,100').records[0].t, 1700000000);
});
test('CSV 拒绝无时区日期和混合时钟', () => {
  assert.throws(() => parseCsv('timestamp,power\n2026-11-02 10:00:00,100'), /有效/);
  assert.throws(() => parseCsv('timestamp,power\n0,100\n1700000000,200'), /混用/);
});
test('CSV 拒绝错误列名', () => assert.throws(() => parseCsv('a,b\n1,2'), /需要/));
test('原始 CSV 可重新导入，配对 CSV 不伪装成单设备记录', () => {
  const r=parseCsv(rawCsv([{t:1700000000,power:200,cadence:90}]));assert.equal(r.records[0].power,200);
  assert.match(csvExport([{t:0,a:200,b:190,diff:10,mean:195}]), /power_a_w/);
});
test('真实官方 SDK 编码/解码 FIT record', () => {
  const encoder = new Encoder();
  encoder.onMesg(20, {timestamp: new Date('2026-11-02T10:00:00Z'), power:210, cadence:90});
  const bytes = encoder.close(); const buffer = bytes.buffer.slice(bytes.byteOffset, bytes.byteOffset + bytes.byteLength);
  const r = parseFit(buffer); assert.equal(r.records[0].power,210);assert.equal(r.records[0].cadence,90);assert.equal(r.clock,'absolute');
});
test('FIT CRC 损坏不可默默接受', () => {
  const encoder=new Encoder();encoder.onMesg(20,{timestamp:new Date(),power:100});const bytes=encoder.close();bytes[bytes.length-1]^=1;
  assert.throws(() => parseFit(bytes.buffer.slice(bytes.byteOffset,bytes.byteOffset+bytes.byteLength)), /完整性/);
});
function packet(rev, ticks, flags = 32) {
  const v = new DataView(new ArrayBuffer(8));v.setUint16(0,flags,true);v.setInt16(2,200,true);v.setUint16(4,rev,true);v.setUint16(6,ticks,true);return v;
}
test('CPS 支持负功率和曲柄字段', () => { const v=packet(10,1000);v.setInt16(2,-5,true);assert.deepEqual(parseMeasurement(v),{power:-5,crank:10,eventTime:1000}); });
test('CPS 必选和可选字段截断均拒绝', () => {assert.throws(()=>parseMeasurement(new DataView(new ArrayBuffer(3))), /4/);const v=new DataView(new ArrayBuffer(4));v.setUint16(0,32,true);assert.throws(()=>parseMeasurement(v), /完整/);});
test('CPS 按标志跳过平衡、扭矩、轮速再找踏频', () => {
  const v=new DataView(new ArrayBuffer(17));v.setUint16(0,1|4|16|32,true);v.setInt16(2,200,true);v.setUint16(13,99,true);v.setUint16(15,2048,true);
  assert.equal(parseMeasurement(v).crank,99);assert.equal(parseMeasurement(v).eventTime,2048);
});
test('踏频支持累计圈数和事件时钟双回绕', () => {
  const tracker=new CadenceTracker();assert.equal(tracker.update({crank:65535,eventTime:65000},0),null);
  assert.equal(tracker.update({crank:0,eventTime:488},1),60);
});
test('踏频重复事件超时归零，长断连后重建基准', () => {
  const tracker=new CadenceTracker();tracker.update({crank:1,eventTime:1000},0);assert.equal(tracker.update({crank:2,eventTime:2024},1),60);
  assert.equal(tracker.update({crank:2,eventTime:2024},4.1),0);assert.equal(tracker.update({crank:10,eventTime:5000},20),null);
});
test('没有曲柄字段时不伪造踏频', () => assert.equal(new CadenceTracker().update({crank:null,eventTime:null},0),null));
