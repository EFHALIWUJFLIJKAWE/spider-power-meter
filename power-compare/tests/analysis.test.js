import test from 'node:test';
import assert from 'node:assert/strict';
import { pair, statistics, normalize, autoAlign, demo, smooth, powerBands } from '../src/analysis.js';
const source = (powers, clock = 'elapsed', times = powers.map((_, i) => i)) => ({ clock, records: powers.map((power, i) => ({ t: times[i], power })) });
const close = (a, b, delta = 1e-8) => assert.ok(Math.abs(a - b) < delta, `${a} != ${b}`);

test('相同记录：偏差和 RMSE 为零，回归斜率为一', () => {
  const a = source([100, 200, 300]); const s = statistics(pair(a, a).accepted);
  assert.equal(s.bias, 0); assert.equal(s.rmse, 0); close(s.slope, 1); close(s.correlation, 1); assert.equal(s.within, 1);
});
test('偏差方向为 A 减 B，比例分母为 B 均值', () => {
  const s = statistics(pair(source([110, 210, 310]), source([100, 200, 300])).accepted);
  assert.equal(s.bias, 10); assert.equal(s.biasPct, 5); assert.equal(s.mae, 10); close(s.slope, 1); close(s.intercept, 10);
});
test('样本差值标准差和 95% LoA', () => {
  const s = statistics(pair(source([99, 200, 301]), source([100, 200, 300])).accepted);
  close(s.sd, 1); close(s.loaLow, -1.96); close(s.loaHigh, 1.96);
});
test('缺测不补零、不跨缺口插值', () => {
  const a = source([100, 300], 'elapsed', [0, 2]); const b = source([100, 200, 300]);
  const r = pair(a, b); assert.equal(r.missing, 1); assert.equal(r.rows[1].a, null); assert.equal(r.accepted.length, 2);
});
test('不把缺失功率视为有效零功率', () => {
  const r = normalize([{ t: 0, power: null }, { t: 1, power: 0 }, { t: 2, power: NaN }]); assert.equal(r.length, 1); assert.equal(r[0].power, 0);
});
test('同一秒多条通知先求均值', () => {
  const a = source([100, 200, 300], 'elapsed', [0, .2, 1]); const b = source([150, 300]);
  assert.equal(pair(a, b).accepted[0].a, 150);
});
test('B 正偏移表示把 B 向后移动', () => {
  const a = source([10, 10, 100, 200, 300]); const b = source([100, 200, 300]);
  assert.equal(statistics(pair(a, b, { offset: 2 }).accepted).rmse, 0);
});
test('绝对时间保持真实启动时差，不各自归零', () => {
  const a = source([100, 200], 'absolute', [10000, 10001]); const b = source([50, 100, 200], 'absolute', [9999, 10000, 10001]);
  const r = pair(a, b); assert.equal(r.accepted.length, 2); assert.equal(statistics(r.accepted).bias, 0); assert.equal(r.rows[0].t, 1);
});
test('绝对和相对时间不能静默混用', () => assert.throws(() => pair(source([100]), source([100], 'absolute')), /时间类型/));
test('参考低功率筛除与缺测分别统计', () => {
  const r = pair(source([1, 100, 300]), source([0, 100, 300])); assert.equal(r.filtered, 1); assert.equal(r.missing, 0); assert.equal(r.accepted.length, 2);
});
test('恒定记录不显示虚假相关性', () => { const s = statistics(pair(source([100, 100]), source([100, 100])).accepted); assert.equal(s.correlation, null); assert.equal(s.slope, null); });
test('少量数据不产生虚假的 LoA', () => { assert.equal(statistics([]), null); const s = statistics(pair(source([100]), source([100])).accepted); assert.equal(s.sd, null); assert.equal(s.loaLow, null); });
test('零参考均值不除以零', () => { const s = statistics(pair(source([0]), source([0]), { minPower: 0 }).accepted); assert.equal(s.biasPct, null); });
test('平滑保留缺测且不改变统计输入', () => { const rows = [{t:0,a:100},{t:1,a:null},{t:2,a:300}]; assert.deepEqual(smooth(rows,'a',3), [[0,100],[1,null],[2,200]]); assert.equal(rows[0].a, 100); });
test('分段按 B 功率，非差值或均值分段', () => { const r = pair(source([300, 400]), source([99, 101])); assert.deepEqual(powerBands(r.accepted).map(b => b.lo), [0, 100]); });
test('自动对齐恢复模拟信号三秒延迟', () => { const r = autoAlign(...demo()); assert.equal(r.offset, 3); assert.ok(r.score > .99); });
test('25 Hz 与 1 Hz 数据对齐，重叠门槛按秒而非通知数', () => {
  const [a,b]=demo();a.records=a.records.flatMap(r=>Array.from({length:25},(_,i)=>({...r,t:r.t+i/25})));
  assert.equal(autoAlign(a,b).offset,3);
});
test('恒定和过短信号拒绝自动对齐', () => { assert.equal(autoAlign(source(Array(80).fill(100)), source(Array(80).fill(100))), null); assert.equal(autoAlign(source([100,200]),source([100,200])),null); });
test('排序、无效值和最长记录守卫', () => { assert.equal(normalize([{t:1,power:2},{t:0,power:1}])[0].t,0); assert.throws(() => normalize([]), /有效/); assert.throws(() => normalize([{t:0,power:1},{t:43201,power:2}]), /12/); });
test('时间窗口筛选保持偏差方向', () => { const r=pair(source([100,200,300]),source([100,100,100]),{start:1,end:1});assert.equal(r.accepted.length,1);assert.equal(r.accepted[0].diff,100); });
test('容差取固定瓦数和相对百分比中的较大值', () => { const s=statistics(pair(source([104,510]),source([100,500])).accepted,2,5);assert.equal(s.within,1); });
