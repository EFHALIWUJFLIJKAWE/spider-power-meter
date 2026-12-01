import Papa from 'papaparse';
import { Decoder, Stream } from '@garmin/fitsdk';
import { normalize, finite } from './analysis.js';

function numeric(value) {
  if (value === null || value === undefined || String(value).trim() === '') return null;
  const n = Number(value); return finite(n) ? n : null;
}

export function parseCsv(text) {
  const parsed = Papa.parse(text.replace(/^\uFEFF/, ''), { header: true, skipEmptyLines: 'greedy', transformHeader: h => h.trim().toLowerCase() });
  if (parsed.errors.length) throw new Error(`CSV 格式错误：${parsed.errors[0].message}`);
  const fields = parsed.meta.fields || [];
  const find = names => names.find(name => fields.includes(name));
  const tKey = find(['time_s', 'elapsed_s', 'seconds', 'timestamp', 'time', '时间']);
  const pKey = find(['power_w', 'power', 'watts', '功率']);
  const cKey = find(['cadence_rpm', 'cadence', 'rpm', '踏频']);
  if (!tKey || !pKey) throw new Error('CSV 需要 time_s / power_w 列，或 timestamp / power 列');
  let clock = null, rejected = 0;
  const records = [];
  for (const row of parsed.data) {
    const raw = row[tKey], n = numeric(raw);
    let t, rowClock;
    if (n !== null) {
      rowClock = n > 1e8 ? 'absolute' : 'elapsed'; t = n > 1e11 ? n / 1000 : n;
    } else {
      // 不猜测无时区日期，避免 Windows/手机本地时区不同导致错配。
      t = /(?:Z|[+-]\d\d:\d\d)$/i.test(raw || '') ? Date.parse(raw) / 1000 : NaN;
      rowClock = 'absolute';
    }
    const power = numeric(row[pKey]);
    if (!finite(t) || power === null) { rejected++; continue; }
    if (clock && clock !== rowClock) throw new Error('CSV 混用了绝对时间和相对时间');
    clock = rowClock;
    records.push({ t, power, cadence: cKey ? numeric(row[cKey]) : null });
  }
  return { clock, records: normalize(records), rejected };
}

export function parseFit(buffer) {
  // 使用 Garmin 官方 SDK 处理压缩时间戳、开发者字段、无效值和 CRC，不另写简化 FIT 解码器。
  const decoder = new Decoder(Stream.fromArrayBuffer(buffer));
  if (!decoder.isFIT() || !decoder.checkIntegrity()) throw new Error('FIT 完整性检查失败，文件可能不完整');
  const { messages, errors } = decoder.read();
  if (errors.length) throw new Error(`FIT 解码失败：${String(errors[0])}`);
  const rows = messages.recordMesgs || [];
  const records = rows.filter(r => r.timestamp instanceof Date && finite(r.power)).map(r => ({
    t: r.timestamp.getTime() / 1000, power: r.power,
    cadence: finite(r.cadence) ? r.cadence + (r.fractionalCadence || 0) : null,
  }));
  return { clock: 'absolute', records: normalize(records), rejected: rows.length - records.length };
}

export async function readFile(file) {
  if (file.size > 75 * 1024 * 1024) throw new Error('文件超过 75 MB，请先分段');
  const ext = file.name.split('.').at(-1).toLowerCase();
  let result;
  if (ext === 'fit') result = parseFit(await file.arrayBuffer());
  else if (ext === 'csv') result = parseCsv(await file.text());
  else throw new Error('请选择 FIT 或 CSV 文件');
  return { ...result, name: file.name, kind: 'file' };
}

export function csvExport(rows) {
  return '\uFEFF' + Papa.unparse(rows.map(r => ({ time_s: r.t, power_a_w: r.a, power_b_w: r.b,
    difference_w: r.diff ?? '', pair_mean_w: r.mean ?? '', cadence_a_rpm: r.cadenceA, cadence_b_rpm: r.cadenceB })), { escapeFormulae: true });
}

export function rawCsv(records) {
  return '\uFEFF' + Papa.unparse(records.map(r => ({ timestamp: r.t, power_w: r.power, cadence_rpm: r.cadence })), { escapeFormulae: true });
}
