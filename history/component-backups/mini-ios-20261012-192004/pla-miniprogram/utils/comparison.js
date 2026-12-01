const STABLE_WINDOW_MS = 10000;
const MIN_POWER_W = 150;
const MAX_POWER_W = 1000;
const MIN_CADENCE_RPM = 60;
const MAX_CADENCE_RPM = 120;
const MAX_POWER_CV = 0.03;
const MAX_MAE_PERCENT = 1;
const MAX_ABS_BIAS_PERCENT = 0.5;
const MAX_RMSE_PERCENT = 1.25;
const MIN_STABLE_SEGMENTS = 3;

function finite(value) {
  return Number.isFinite(Number(value));
}

function mean(values) {
  return values.reduce((sum, value) => sum + value, 0) / Math.max(values.length, 1);
}

function stddev(values, average = mean(values)) {
  if (values.length < 2) return 0;
  return Math.sqrt(mean(values.map((value) => (value - average) ** 2)));
}

function normaliseSeries(samples) {
  return (samples || [])
    .map((sample) => ({
      time: Number(sample.time ?? sample.timestamp ?? sample.timestampMs),
      power: Number(sample.power ?? sample.powerW),
      cadence: Number(sample.cadence ?? sample.cadenceRpm)
    }))
    .filter((sample) => finite(sample.time) && finite(sample.power) && sample.power >= -32768 && sample.power <= 32767)
    .sort((left, right) => left.time - right.time);
}

function nearestSample(series, time) {
  let low = 0;
  let high = series.length - 1;
  while (low <= high) {
    const middle = Math.floor((low + high) / 2);
    if (series[middle].time < time) low = middle + 1;
    else high = middle - 1;
  }
  const candidates = [series[low], series[high]].filter(Boolean);
  return candidates.reduce((best, candidate) => (
    !best || Math.abs(candidate.time - time) < Math.abs(best.time - time) ? candidate : best
  ), null);
}

function estimateOffsetMs(spiderSamples, referenceSamples) {
  const spider = normaliseSeries(spiderSamples);
  const reference = normaliseSeries(referenceSamples);
  if (spider.length < 8 || reference.length < 8) return 0;

  let best = { offset: 0, mse: Number.POSITIVE_INFINITY };
  for (let offset = -5000; offset <= 5000; offset += 250) {
    const errors = [];
    for (let index = 0; index < spider.length; index += 4) {
      const sample = spider[index];
      const match = nearestSample(reference, sample.time + offset);
      if (match && Math.abs(match.time - (sample.time + offset)) <= 1250) {
        errors.push((sample.power - match.power) ** 2);
      }
    }
    if (errors.length >= 8) {
      const mse = mean(errors);
      if (mse < best.mse) best = { offset, mse };
    }
  }
  return best.offset;
}

function compareSeries(spiderSamples, referenceSamples, manualOffsetMs = null) {
  const spider = normaliseSeries(spiderSamples);
  const reference = normaliseSeries(referenceSamples);
  const offsetMs = Number.isFinite(manualOffsetMs) ? manualOffsetMs : estimateOffsetMs(spider, reference);
  const matched = [];

  spider.forEach((sample) => {
    const match = nearestSample(reference, sample.time + offsetMs);
    if (!match || Math.abs(match.time - (sample.time + offsetMs)) > 1250 || match.power <= 0) return;
    matched.push({
      time: sample.time,
      spiderPower: sample.power,
      referencePower: match.power,
      cadence: finite(sample.cadence) ? sample.cadence : match.cadence
    });
  });

  const windows = new Map();
  matched.forEach((sample) => {
    const key = Math.floor(sample.time / STABLE_WINDOW_MS) * STABLE_WINDOW_MS;
    if (!windows.has(key)) windows.set(key, []);
    windows.get(key).push(sample);
  });

  const stableSegments = [];
  windows.forEach((samples, startTime) => {
    if (samples.length < 4) return;
    const powers = samples.map((sample) => sample.spiderPower);
    const cadences = samples.map((sample) => sample.cadence).filter(finite);
    const averagePower = mean(powers);
    const averageCadence = cadences.length ? mean(cadences) : NaN;
    const cv = averagePower > 0 ? stddev(powers, averagePower) / averagePower : Number.POSITIVE_INFINITY;
    if (averagePower < MIN_POWER_W || averagePower > MAX_POWER_W ||
      !finite(averageCadence) || averageCadence < MIN_CADENCE_RPM || averageCadence > MAX_CADENCE_RPM ||
      cv > MAX_POWER_CV) return;

    const spiderPower = averagePower;
    const referencePower = mean(samples.map((sample) => sample.referencePower));
    const signedErrorPercent = ((spiderPower - referencePower) / referencePower) * 100;
    stableSegments.push({ startTime, spiderPower, referencePower, averageCadence, cv, signedErrorPercent });
  });

  const signedErrors = stableSegments.map((segment) => segment.signedErrorPercent);
  const maePercent = signedErrors.length ? mean(signedErrors.map((value) => Math.abs(value))) : NaN;
  const biasPercent = signedErrors.length ? mean(signedErrors) : NaN;
  const rmsePercent = signedErrors.length ? Math.sqrt(mean(signedErrors.map((value) => value ** 2))) : NaN;
  let driftPercentPerHour = NaN;
  if (stableSegments.length >= 2) {
    const origin = stableSegments[0].startTime;
    const xs = stableSegments.map((segment) => (segment.startTime - origin) / 3600000);
    const xMean = mean(xs);
    const yMean = mean(signedErrors);
    const denominator = xs.reduce((sum, x) => sum + (x - xMean) ** 2, 0);
    driftPercentPerHour = denominator > 0
      ? xs.reduce((sum, x, index) => sum + (x - xMean) * (signedErrors[index] - yMean), 0) / denominator
      : 0;
  }

  const passed = stableSegments.length >= MIN_STABLE_SEGMENTS &&
    maePercent <= MAX_MAE_PERCENT &&
    Math.abs(biasPercent) <= MAX_ABS_BIAS_PERCENT &&
    rmsePercent <= MAX_RMSE_PERCENT;
  const reason = stableSegments.length < MIN_STABLE_SEGMENTS
    ? "有效稳定区间不足"
    : maePercent > MAX_MAE_PERCENT
      ? "平均绝对误差超过 1%"
      : Math.abs(biasPercent) > MAX_ABS_BIAS_PERCENT
        ? "平均偏差超过 0.5%"
        : rmsePercent > MAX_RMSE_PERCENT
          ? "均方根误差超过 1.25%"
          : "通过";
  return {
    offsetMs,
    matchedSamples: matched.length,
    stableSegments,
    stableSegmentCount: stableSegments.length,
    maePercent,
    biasPercent,
    rmsePercent,
    driftPercentPerHour,
    passed,
    reason
  };
}

function parseCsv(text) {
  const lines = String(text || "").trim().split(/\r?\n/).filter(Boolean);
  if (lines.length < 2) throw new Error("CSV 至少需要标题行和一行数据");
  const header = lines[0].split(",").map((name) => name.trim().toLowerCase());
  const indexOf = (...names) => header.findIndex((name) => names.includes(name));
  const timeIndex = indexOf("timestamp", "time", "timestamp_ms", "timems");
  const powerIndex = indexOf("power", "power_w", "powerw", "watts");
  const cadenceIndex = indexOf("cadence", "cadence_rpm", "rpm");
  if (timeIndex < 0 || powerIndex < 0) throw new Error("CSV 必须包含 timestamp/time 和 power/power_w 列");

  const rows = lines.slice(1).map((line) => line.split(",").map((value) => value.trim())).map((fields) => ({
    time: Number(fields[timeIndex]),
    power: Number(fields[powerIndex]),
    cadence: cadenceIndex >= 0 ? Number(fields[cadenceIndex]) : NaN
  })).filter((row) => finite(row.time) && finite(row.power));
  if (!rows.length) throw new Error("CSV 中没有可用的功率样本");
  return rows;
}

module.exports = {
  STABLE_WINDOW_MS,
  MIN_POWER_W,
  MAX_POWER_W,
  MIN_CADENCE_RPM,
  MAX_CADENCE_RPM,
  MAX_POWER_CV,
  MAX_MAE_PERCENT,
  MAX_ABS_BIAS_PERCENT,
  MAX_RMSE_PERCENT,
  MIN_STABLE_SEGMENTS,
  estimateOffsetMs,
  compareSeries,
  parseCsv
};
