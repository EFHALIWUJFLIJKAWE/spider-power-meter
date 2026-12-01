// 两条功率流统一为 1 Hz。缺测保持缺测，不插值、不补零，避免制造虚假一致性。
export const MAX_SECONDS = 12 * 3600;
export const finite = value => typeof value === 'number' && Number.isFinite(value);

export function normalize(records) {
  const result = records.filter(r => finite(r.t) && finite(r.power))
    .map(r => ({ t: r.t, power: r.power, cadence: finite(r.cadence) ? r.cadence : null }))
    .sort((a, b) => a.t - b.t);
  if (!result.length) throw new Error('没有有效的时间和功率数据');
  if (result.length > 500000) throw new Error('单条数据最多 500000 个样本');
  if (result.at(-1).t - result[0].t > MAX_SECONDS) throw new Error('单次记录最多 12 小时，请先分段');
  return result;
}

function buckets(records, origin, offset = 0) {
  const bins = new Map();
  for (const r of records) {
    const t = Math.floor(r.t - origin + offset + 1e-7);
    const b = bins.get(t) || { power: 0, n: 0, cadence: 0, cn: 0 };
    b.power += r.power; b.n++;
    if (finite(r.cadence)) { b.cadence += r.cadence; b.cn++; }
    bins.set(t, b);
  }
  return new Map([...bins].map(([t, b]) => [t, {
    power: b.power / b.n, cadence: b.cn ? b.cadence / b.cn : null,
  }]));
}

function alignedBuckets(a, b, offset = 0) {
  if (a.clock !== b.clock) throw new Error('两条记录时间类型不同，请使用同为绝对时间或相对秒数的数据');
  // FIT 保留绝对时钟；CSV 相对时间以各自文件起点为零，人工偏移/自动对齐后比较。
  const origin = a.clock === 'absolute' ? Math.min(a.records[0].t, b.records[0].t) : 0;
  const originA = a.clock === 'elapsed' ? a.records[0].t : origin;
  const originB = b.clock === 'elapsed' ? b.records[0].t : origin;
  const A = buckets(a.records, originA), B = buckets(b.records, originB, offset);
  return { origin, A, B };
}

export function pair(a, b, { offset = 0, start = 0, end = Infinity, minPower = 20 } = {}) {
  const { origin, A, B } = alignedBuckets(a, b, offset);
  const first = Math.max(0, Math.ceil(start), Math.min(...A.keys()), Math.min(...B.keys()));
  const last = Math.min(Math.floor(end), Math.max(...A.keys()), Math.max(...B.keys()));
  const rows = [], accepted = [];
  let missing = 0, filtered = 0;
  for (let t = first; t <= last; t++) {
    const av = A.get(t), bv = B.get(t);
    const row = { t, a: av?.power ?? null, b: bv?.power ?? null,
      cadenceA: av?.cadence ?? null, cadenceB: bv?.cadence ?? null };
    rows.push(row);
    if (!av || !bv) { missing++; continue; }
    if (bv.power < minPower) { filtered++; continue; }
    accepted.push({ ...row, diff: av.power - bv.power, mean: (av.power + bv.power) / 2 });
  }
  return { rows, accepted, missing, filtered, origin,
    coverage: rows.length ? accepted.length / rows.length : 0 };
}

export function statistics(rows, tolerancePct = 2, toleranceW = 5) {
  const n = rows.length;
  if (!n) return null;
  let sumA = 0, sumB = 0, diffSum = 0, abs = 0, square = 0, within = 0;
  for (const r of rows) {
    sumA += r.a; sumB += r.b; diffSum += r.diff;
    abs += Math.abs(r.diff); square += r.diff ** 2;
    if (Math.abs(r.diff) <= Math.max(toleranceW, Math.abs(r.b) * tolerancePct / 100)) within++;
  }
  const meanA = sumA / n, meanB = sumB / n, bias = diffSum / n;
  let xx = 0, yy = 0, xy = 0, variance = 0;
  for (const r of rows) {
    xx += (r.b - meanB) ** 2; yy += (r.a - meanA) ** 2;
    xy += (r.b - meanB) * (r.a - meanA); variance += (r.diff - bias) ** 2;
  }
  // Bland–Altman 使用差值样本标准差；LoA 是描述性界限，不是精度认证或置信区间。
  const sd = n >= 2 ? Math.sqrt(variance / (n - 1)) : null;
  const slope = xx > 1e-9 ? xy / xx : null;
  const correlation = xx > 1e-9 && yy > 1e-9 ? Math.max(-1, Math.min(1, xy / Math.sqrt(xx * yy))) : null;
  return { n, meanA, meanB, bias, biasPct: Math.abs(meanB) > 1e-9 ? bias / meanB * 100 : null,
    mae: abs / n, rmse: Math.sqrt(square / n), sd,
    loaLow: n >= 3 ? bias - 1.96 * sd : null, loaHigh: n >= 3 ? bias + 1.96 * sd : null,
    slope, intercept: slope === null ? null : meanA - slope * meanB,
    correlation, rSquared: correlation === null ? null : correlation ** 2, within: within / n };
}

export function powerBands(rows) {
  const bins = new Map();
  for (const row of rows) {
    const lo = Math.floor(row.b / 100) * 100;
    if (!bins.has(lo)) bins.set(lo, []);
    bins.get(lo).push(row);
  }
  return [...bins].sort((a, b) => a[0] - b[0]).map(([lo, points]) => ({ lo, ...statistics(points) }));
}

export function autoAlign(a, b, range = 60) {
  // 只分桶一次，再搜索候选偏移；高频原始通知不能在每个候选处重新扫描/分配。
  const { A, B } = alignedBuckets(a, b);
  const needed = Math.max(30, Math.ceil(Math.min(A.size, B.size) * 0.6));
  const candidates = [];
  for (let offset = -range; offset <= range; offset++) {
    let n = 0, sx = 0, sy = 0, sxx = 0, syy = 0, sxy = 0;
    for (const [t, av] of A) {
      const bv = B.get(t - offset); if (!bv) continue;
      const x = bv.power, y = av.power;
      n++; sx += x; sy += y; sxx += x * x; syy += y * y; sxy += x * y;
    }
    if (n < needed) continue;
    const xx = Math.max(0, sxx - sx * sx / n), yy = Math.max(0, syy - sy * sy / n);
    // 恒定功率没有足够特征可对齐。相关性须按每个重叠窗口单独中心化。
    if (xx > 1e-6 && yy > 1e-6) candidates.push({ offset,
      score: Math.max(-1, Math.min(1, (sxy - sx * sy / n) / Math.sqrt(xx * yy))), n });
  }
  candidates.sort((a, b) => b.score - a.score || Math.abs(a.offset) - Math.abs(b.offset));
  const best = candidates[0];
  if (!best || best.score < 0.5) return null;
  const competing = candidates.find(c => Math.abs(c.offset - best.offset) > 3);
  if (competing && best.score - competing.score < 0.005) return null;
  return best;
}

// 平滑只影响功率图线；统计量始终基于未平滑的逐秒配对数据。
export function smooth(rows, key, seconds) {
  return rows.map((r, i) => {
    if (r[key] === null) return [r.t, null];
    let sum = 0, n = 0;
    for (let j = Math.max(0, i - seconds + 1); j <= i; j++) {
      if (finite(rows[j][key])) { sum += rows[j][key]; n++; }
    }
    return [r.t, n ? sum / n : null];
  });
}

export function demo() {
  // 确定性模拟信号，专门包含 3 秒延迟、斜率误差和 5 秒缺测；不能冒充硬件实测。
  const A = [], B = [];
  for (let t = 0; t < 720; t++) {
    const power = 170 + 65 * Math.sin(t / 31) + 23 * Math.sin(t / 7) + (t > 250 && t < 390 ? 140 : 0);
    B.push({ t, power, cadence: 85 + 8 * Math.sin(t / 26) });
    if (t < 460 || t > 465) A.push({ t: t + 3, power: power * 1.025 + 2 + 3 * Math.sin(t * 1.7), cadence: 86 + 8 * Math.sin(t / 26) });
  }
  A.unshift(...[0, 1, 2].map(t => ({ ...A[0], t })));
  return [{ name: 'Spider · 模拟数据', clock: 'elapsed', kind: 'demo', records: A },
    { name: '参考功率计 · 模拟数据', clock: 'elapsed', kind: 'demo', records: B }];
}
