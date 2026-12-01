import './style.css';
import '../desktop/picker-ui.js';
import { createIcons, Activity, FlaskConical, FileDown, Bluetooth, FolderOpen, Unplug, Download, CircleDot, ArrowLeftRight, ScanLine, ChartNoAxesCombined, Gauge, Stethoscope, ChevronRight, ArrowUpRight, SlidersHorizontal, PanelRightClose, RotateCcw, X } from 'lucide';
import { pair, statistics, powerBands, autoAlign, demo, MAX_SECONDS } from './analysis.js';
import { readFile, csvExport, rawCsv } from './importers.js';
import { PowerConnection } from './ble.js';
import { initCharts, renderCharts, resizeCharts } from './charts.js';

createIcons({ icons: { Activity, FlaskConical, FileDown, Bluetooth, FolderOpen, Unplug, Download, CircleDot, ArrowLeftRight, ScanLine, ChartNoAxesCombined, Gauge, Stethoscope, ChevronRight, ArrowUpRight, SlidersHorizontal, PanelRightClose, RotateCcw, X } });
const $ = id => document.getElementById(id);
if(window.spiderDesktop) $('app-edition').textContent=`桌面版 ${window.spiderDesktop.version}`;
const format = (value, digits = 1) => Number.isFinite(value) ? value.toFixed(digits) : '--';
const state = { sources: [null, null], connections: [], last: [null, null], lastAt: [0, 0],
  recording: false, started: 0, anchor: 0, incomplete: false, pairing: null, stats: null };
let toastTimer;
function toast(message) { $('toast').textContent = message; $('toast').hidden = false; clearTimeout(toastTimer); toastTimer = setTimeout(() => { $('toast').hidden = true; }, 6500); }
function download(name, content, type) {
  const url = URL.createObjectURL(new Blob([content], { type }));
  const a = document.createElement('a'); a.href = url; a.download = name; a.click();
  setTimeout(() => URL.revokeObjectURL(url), 2000);
}
function settings() {
  // 读取时同时验证范围，不能仅依赖 HTML min/max（脚本与手工输入均可绕过）。
  const number = (id, min, max) => {
    const n = Number($(id).value);
    if (!Number.isFinite(n) || n < min || n > max) throw new Error(`${$(id).parentElement.textContent.trim()}超出范围`);
    return n;
  };
  const start = number('start', 0, MAX_SECONDS), end = $('end').value === '' ? Infinity : number('end', 0, MAX_SECONDS);
  if (end < start) throw new Error('终点不能早于起点');
  return { offset: number('offset', -1800, 1800), start, end,
    minPower: number('min-power', 0, 5000), tolerance: number('tolerance', 0, 100),
    toleranceW: number('tolerance-w', 0, 1000), smoothing: number('smooth', 1, 30) };
}

function clearResults() {
  document.querySelector('.workspace').classList.remove('has-data');
  state.pairing = null; state.stats = null;
  for (const id of ['bias', 'mae', 'correlation', 'loa', 'within']) $(id).textContent = '--';
  $('bias-pct').textContent = '-- %'; $('rmse').textContent = 'RMSE -- W'; $('r2').textContent = 'R² --';
  $('sample-size').textContent = 'n = 0'; $('regression').textContent = 'A = k × B + b';
  $('quality').textContent = '尚无配对数据';
  $('bands').replaceChildren();
  const row = $('bands').insertRow(), cell = row.insertCell(); cell.colSpan = 6; cell.className = 'empty'; cell.textContent = '等待两条有效数据流';
  renderCharts(null, null, 1); $('export').disabled = true; $('report').disabled = true;
}

function render() {
  for (const [i, key] of ['a', 'b'].entries()) {
    const source = state.sources[i], connection = state.connections[i];
    const connected = Boolean(connection.device?.gatt.connected && connection.characteristic);
    const fresh = connected && performance.now() - state.lastAt[i] < 3000;
    const sample = connected ? (fresh ? state.last[i] : null) : source?.records.at(-1);
    $('name-' + key).textContent = source?.name || (connected ? connection.device.name : '未选择设备或文件');
    $('power-' + key).textContent = format(sample?.power, 0);
    $('cadence-' + key).textContent = `${format(sample?.cadence, 0)} rpm`;
    $('count-' + key).textContent = `${source?.records.length || 0} 个样本`;
    $('status-' + key).textContent = connected ? (fresh ? '蓝牙 · 接收中' : '蓝牙 · 等待/数据过期') : source?.kind === 'file' ? '文件已载入' : source?.kind === 'demo' ? '模拟数据' : source?.kind === 'ble' ? '记录已保留 · 未连接' : '未连接';
    $('disconnect-' + key).disabled = !connected;
    $('connect-' + key).disabled = connected || state.connections.some(c=>c.connecting) || state.recording;
    $('import-' + key).disabled = connected || state.recording;
    $('raw-' + key).disabled = !source?.records.length;
  }
  const bothConnected = state.connections.every(c => c.device?.gatt.connected && c.characteristic);
  $('record').disabled = !state.recording && !bothConnected;
  $('record').classList.toggle('recording', state.recording);
  $('record').querySelector('span').textContent = state.recording ? '停止记录' : '开始新记录';
  $('swap').disabled = state.recording || state.connections.some(c => c.device?.gatt.connected);
  $('demo').disabled = state.recording || state.connections.some(c => c.device?.gatt.connected);
  const complete = state.sources.every(s => s?.records.length);
  $('align').disabled = !complete || state.recording;
  const isDemo = state.sources.some(s => s?.kind === 'demo');
  $('mode').textContent = isDemo ? '模拟示例 · 非实测' : state.recording ? '实时记录中' : state.sources.some(Boolean) ? '测量数据' : '等待数据';
  $('mode').classList.toggle('demo', isDemo);
  $('provenance').textContent = isDemo ? '模拟数据 · 不代表硬件性能' : '本地分析 · 未进行硬件精度认证';
  if (!complete) { clearResults(); return; }
  try {
    if (isDemo && !state.sources.every(s => s.kind === 'demo')) throw new Error('不能混合模拟数据和真实数据，请导入另一条真实记录');
    const config = settings(), result = pair(...state.sources, config);
    const stats = statistics(result.accepted, config.tolerance, config.toleranceW);
    state.pairing = result; state.stats = stats;
    document.querySelector('.workspace').classList.toggle('has-data', result.accepted.length > 0);
    $('quality').textContent = `${result.accepted.length} 配对秒 · 缺测 ${result.missing}s · 低功率排除 ${result.filtered}s`;
    $('bias').textContent = `${format(stats?.bias)} W`; $('bias-pct').textContent = `${format(stats?.biasPct)} %（相对 B 均值）`;
    $('mae').textContent = `${format(stats?.mae)} W`; $('rmse').textContent = `RMSE ${format(stats?.rmse)} W`;
    $('correlation').textContent = format(stats?.correlation, 4); $('r2').textContent = `R² ${format(stats?.rSquared, 4)}`;
    $('loa').textContent = stats?.loaLow === null || !stats ? '--' : `${format(stats.loaLow)} ~ ${format(stats.loaHigh)} W`;
    $('within').textContent = `${format(stats ? stats.within * 100 : null)} %`;
    $('sample-size').textContent = `n = ${stats?.n || 0} · 容差 max(${config.toleranceW}W, ${config.tolerance}% × B)`;
    $('regression').textContent = stats?.slope === null || !stats ? '功率变化不足，无法拟合' : `A = ${format(stats.slope, 4)} × B ${stats.intercept >= 0 ? '+' : '−'} ${format(Math.abs(stats.intercept))}`;
    $('bands').replaceChildren();
    for (const band of powerBands(result.accepted)) {
      const tr = $('bands').insertRow();
      for (const text of [`${band.lo}–${band.lo + 100} W`, band.n, `${format(band.meanA)} / ${format(band.meanB)} W`, `${format(band.bias)} W`, `${format(band.biasPct)} %`, `${format(band.rmse)} W`]) tr.insertCell().textContent = text;
    }
    renderCharts(result, stats, config.smoothing);
    $('export').disabled = !result.accepted.length; $('report').disabled = !stats;
  } catch (error) { clearResults(); $('quality').textContent = error.message; }
}

function stopRecording(reason = '记录已停止') {
  state.recording = false; $('session-status').textContent = reason; render();
}
for (let i = 0; i < 2; i++) {
  const key = ['a', 'b'][i];
  state.connections.push(new PowerConnection(sample => {
    state.last[i] = sample; state.lastAt[i] = performance.now();
    if (!state.recording) return;
    const elapsed = (performance.now() - state.started) / 1000;
    if (elapsed > MAX_SECONDS || state.sources[i].records.length >= 500000) { stopRecording('达到记录上限，已停止'); return; }
    // 两设备共用同一单调时钟锚点。不能用“各自第一包归零”，否则会掩盖启动/接收时差。
    state.sources[i].records.push({ t: state.anchor + elapsed, ...sample });
  }, (status, message) => {
    if (status === 'disconnected') {
      state.last[i] = null; state.lastAt[i] = 0;
      if (state.recording) { state.incomplete = true; stopRecording(`${key.toUpperCase()} 断开，记录已停止并保留`); }
    }
    if (status === 'packet-error') { $('session-status').textContent = message; return; }
    if (status === 'connected') { state.sources[i] = { name: message, kind: 'ble', clock: 'absolute', records: [] }; $('session-status').textContent = '设备已连接'; }
    render();
  }));
  $('connect-' + key).onclick = async () => {
    try {
      $('connect-' + key).disabled = true;
      const connection=state.connections[i].connect(state.connections[1 - i].device?.gatt.connected ? state.connections[1 - i].device.id : null);
      render(); await connection;
    } catch (error) { if (error.name !== 'NotFoundError') toast(error.message); }
    finally { render(); }
  };
  $('disconnect-' + key).onclick = () => state.connections[i].disconnect();
  $('import-' + key).onclick = () => $('file-' + key).click();
  $('file-' + key).onchange = async event => {
    const file = event.target.files[0]; if (!file) return;
    try {
      const source = await readFile(file);
      if (state.sources[1 - i]?.kind === 'demo') state.sources[1 - i] = null;
      state.sources[i] = source; state.last[i] = null; state.incomplete = false;
      $('offset').value = 0; $('start').value = 0; $('end').value = '';
      $('session-status').textContent = `${file.name} · 无效行 ${source.rejected || 0}`;
      render();
    } catch (error) { toast(error.message); }
    event.target.value = '';
  };
  $('raw-' + key).onclick = () => download(`spider-${key}-raw.csv`, rawCsv(state.sources[i].records), 'text/csv;charset=utf-8');
}

$('record').onclick = () => {
  if (state.recording) { stopRecording(); return; }
  if (state.sources.some(s => s?.records.length) && !confirm('开始新记录会替换当前页面的数据。原始 CSV 已导出了吗？')) return;
  state.sources = state.connections.map(c => ({ name: c.device.name || '功率计', kind: 'ble', clock: 'absolute', records: [] }));
  state.started = performance.now(); state.anchor = Date.now() / 1000; state.incomplete = false; state.recording = true;
  $('offset').value = 0; $('start').value = 0; $('end').value = ''; $('session-status').textContent = '采集中'; render();
};
$('demo').onclick = () => { state.sources = demo(); state.last = [null, null]; state.incomplete = false; $('offset').value = 0; $('start').value = 0; $('end').value = ''; $('session-status').textContent = '模拟信号含延迟、比例偏差与缺测'; render(); };
$('swap').onclick = () => { state.sources.reverse(); $('offset').value = -Number($('offset').value || 0); render(); };
$('align').onclick = () => {
  try {
    const match = autoAlign(...state.sources);
    if (!match) { toast('数据变化不足、缺测过多或候选偏移接近，无法可靠自动对齐；请手动调整'); return; }
    $('offset').value = match.offset; toast(`B 偏移 ${match.offset}s，相关系数 ${match.score.toFixed(4)}；请核对曲线`); render();
  } catch (error) { toast(error.message); }
};
for (const id of ['offset', 'smooth', 'start', 'end', 'min-power', 'tolerance', 'tolerance-w']) $(id).onchange = render;
// 分页仅改变展示，不清空记录或重复订阅蓝牙；参数栏收起也不能重置筛选条件。
for (const button of document.querySelectorAll('[data-view]')) button.onclick = () => {
  const view = button.dataset.view;
  for (const item of document.querySelectorAll('[data-view]')) {
    item.classList.toggle('active', item === button); item.setAttribute('aria-pressed', item === button ? 'true' : 'false');
  }
  $('view-overview').hidden = view !== 'overview'; $('view-details').hidden = view !== 'details';
  $('workspace-title').textContent = view === 'overview' ? '对比分析' : '踏频与分段';
  $('view-caption').textContent = view === 'overview' ? 'COMPARISON' : 'CADENCE & BANDS';
  requestAnimationFrame(resizeCharts);
};
function showSettings(open) {
  $('settings-panel').hidden = !open; $('settings-toggle').setAttribute('aria-expanded', String(open));
  document.querySelector('.analysis-layout').classList.toggle('with-inspector', open);
  requestAnimationFrame(resizeCharts);
}
$('settings-toggle').onclick = () => showSettings($('settings-panel').hidden);
$('settings-close').onclick = () => showSettings(false);
$('settings-reset').onclick = () => {
  for (const [id, value] of Object.entries({start:0,end:'','min-power':20,tolerance:2,'tolerance-w':5})) $(id).value = value;
  render();
};
$('export').onclick = () => download('spider-paired.csv', csvExport(state.pairing.accepted), 'text/csv;charset=utf-8');
$('report').onclick = () => {
  const config = settings();
  const report = { schema: 'spider-compare-report-v1', created: new Date().toISOString(),
    simulated: state.sources.some(s => s.kind === 'demo'), interrupted: state.incomplete,
    sources: state.sources.map(s => ({ name: s.name, kind: s.kind, clock: s.clock, samples: s.records.length, rejected: s.rejected || 0 })),
    settings: { ...config, end: Number.isFinite(config.end) ? config.end : null }, statistics: state.stats,
    quality: { missingSeconds: state.pairing.missing, filteredSeconds: state.pairing.filtered, coverage: state.pairing.coverage },
    bands: powerBands(state.pairing.accepted),
    limitations: ['统计基于未平滑的 1 Hz 配对均值；缺测不插值、不补零', 'B 为参考设备，不代表绝对真值；相关性不等于一致性', 'LoA 为描述性差值界限；连续样本相关性及异方差未建模', 'BLE 以接收时间对齐；自动对齐须人工复核', '结果不是硬件精度认证，不自动写入任何标定参数'] };
  download('spider-analysis.json', JSON.stringify(report, null, 2), 'application/json');
};
initCharts(); render();
setInterval(() => {
  if (state.recording) {
    const seconds = Math.floor((performance.now() - state.started) / 1000);
    $('duration').textContent = `${Math.floor(seconds / 60).toString().padStart(2, '0')}:${(seconds % 60).toString().padStart(2, '0')}`;
    if (seconds >= MAX_SECONDS) stopRecording('达到 12 小时上限');
  }
  if (state.connections.some(c => c.device?.gatt.connected) || state.recording) render();
}, 1000);
window.addEventListener('beforeunload', event => {
  if (state.sources.some(s => s?.kind === 'ble' && s.records.length)) { event.preventDefault(); event.returnValue = ''; }
});
