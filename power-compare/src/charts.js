import * as echarts from 'echarts/core';
import { LineChart, ScatterChart } from 'echarts/charts';
import { GridComponent, TooltipComponent, DataZoomComponent, MarkLineComponent } from 'echarts/components';
import { CanvasRenderer } from 'echarts/renderers';
import { smooth } from './analysis.js';
echarts.use([LineChart, ScatterChart, GridComponent, TooltipComponent, DataZoomComponent, MarkLineComponent, CanvasRenderer]);
const A = '#18876b', B = '#d7634c';
const axis = { axisLine: { lineStyle: { color: '#ced5dc' } }, axisLabel: { color: '#7b8590', fontSize: 10 }, splitLine: { lineStyle: { color: '#e8ebef' } }, nameTextStyle: { color: '#697480', fontSize: 10 } };
const base = { animation: false, textStyle: { fontFamily: 'Segoe UI, Microsoft YaHei, sans-serif' },
  grid: { left: 54, right: 28, top: 34, bottom: 55 }, tooltip: { trigger: 'axis', confine: true, renderMode: 'richText' } };
const charts = new Map();
export function initCharts() {
  for (const id of ['timeline', 'scatter', 'bland', 'cadence']) {
    const el = document.getElementById(id), chart = echarts.init(el, null, {width:el.clientWidth || 500, height:el.clientHeight || 260});
    charts.set(id, chart);
    new ResizeObserver(() => { if(el.clientWidth && el.clientHeight) chart.resize({width:el.clientWidth,height:el.clientHeight}); }).observe(el);
  }
  charts.get('timeline').group = 'time'; charts.get('cadence').group = 'time'; echarts.connect('time');
}
export function resizeCharts() {
  for (const [id, chart] of charts) { const el=document.getElementById(id); if(el.clientWidth && el.clientHeight) chart.resize({width:el.clientWidth,height:el.clientHeight}); }
}
const line = (name, color, data) => ({ name, type: 'line', data, showSymbol: false, connectNulls: false, lineStyle: { width: 1.5, color }, itemStyle: { color } });
export function renderCharts(result, stats, smoothing) {
  const rows = result?.rows || [], accepted = result?.accepted || [];
  const t = { ...base, xAxis: { ...axis, type: 'value', name: '时间 / s', nameLocation: 'middle', nameGap: 25 }, yAxis: { ...axis, type: 'value', name: '功率 / W' },
    dataZoom: [{ type: 'inside', filterMode: 'none' }, { type: 'slider', height: 14, bottom: 5 }],
    series: [line('A 被测 / W', A, smooth(rows, 'a', smoothing)), line('B 参考 / W', B, smooth(rows, 'b', smoothing))] };
  charts.get('timeline').setOption(t, true);
  charts.get('cadence').setOption({ ...t, yAxis: { ...axis, type: 'value', name: '踏频 / rpm' }, series: [line('A 踏频', A, rows.map(r => [r.t, r.cadenceA])), line('B 踏频', B, rows.map(r => [r.t, r.cadenceB]))] }, true);
  const max = Math.max(100, ...accepted.map(r => Math.max(r.a, r.b))) * 1.08;
  const min = Math.min(0, ...accepted.map(r => Math.min(r.a, r.b)));
  const scatter = { ...base, tooltip: { trigger: 'item', confine: true, renderMode: 'richText' },
    xAxis: { ...axis, type: 'value', name: 'B 参考 / W', nameLocation: 'middle', nameGap: 25, min, max }, yAxis: { ...axis, type: 'value', name: 'A 被测 / W', min, max },
    series: [{ type: 'scatter', name: 'B / A', symbolSize: 4, itemStyle: { color: A, opacity: .46 }, data: accepted.map(r => [r.b, r.a]) },
      { ...line('y = x', '#9ba7b2', [[min, min], [max, max]]), lineStyle: { color: '#9ba7b2', type: 'dashed', width: 1 } }] };
  if (stats?.slope !== null && stats?.slope !== undefined) scatter.series.push(line('回归线', '#cf8741', [[min, min * stats.slope + stats.intercept], [max, max * stats.slope + stats.intercept]]));
  charts.get('scatter').setOption(scatter, true);
  const marks = stats ? [{ yAxis: stats.bias, name: '平均差', lineStyle: { color: '#cb465c', type: 'solid' } }] : [];
  if (stats?.loaLow !== null && stats?.loaLow !== undefined) for (const [name, yAxis] of [['下界', stats.loaLow], ['上界', stats.loaHigh]]) marks.push({ name, yAxis, lineStyle: { color: '#8d98a3', type: 'dashed' } });
  charts.get('bland').setOption({ ...base, tooltip: scatter.tooltip,
    xAxis: { ...axis, type: 'value', name: '两者平均 / W', nameLocation: 'middle', nameGap: 25 }, yAxis: { ...axis, type: 'value', name: 'A − B / W', scale: true },
    series: [{ name: '均值 / 差值', type: 'scatter', symbolSize: 4, itemStyle: { color: B, opacity: .46 }, data: accepted.map(r => [r.mean, r.diff]),
      markLine: { symbol: 'none', label: { position: 'insideEndTop', formatter: p => `${p.name} ${Number(p.value).toFixed(1)}`, fontSize: 10 }, data: marks } }] }, true);
}
