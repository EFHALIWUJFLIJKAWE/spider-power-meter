// 原创阻尼响应：只作用于屏幕数字，不修改遥测、标定或记录数据。
function springProgress(milliseconds, reduced = false) {
  if (reduced || milliseconds >= 420) return 1;
  if (milliseconds <= 0) return 0;
  const t = milliseconds / 1000;
  const damping = 18;
  const frequency = 15;
  return 1 - Math.exp(-damping * t) * (Math.cos(frequency * t) + damping / frequency * Math.sin(frequency * t));
}

function displayAverage(samples, now, windowSeconds) {
  const valid = samples.filter((s) => Number.isFinite(s.power) && s.time <= now && now - s.time <= Math.max(1, windowSeconds) * 1000);
  if (!valid.length) return null;
  if (windowSeconds === 0) return valid[valid.length - 1].power;
  return valid.reduce((sum, s) => sum + s.power, 0) / valid.length;
}

module.exports = { springProgress, displayAverage };
