const STORAGE_KEY = "spm.rides.v1";
const MAX_SAMPLES = 18000;
const MAX_BYTES = 6 * 1024 * 1024;

function durationText(seconds) {
  const value = Math.max(0, Math.floor(seconds || 0));
  return `${String(Math.floor(value / 3600)).padStart(2, "0")}:${String(Math.floor(value / 60) % 60).padStart(2, "0")}:${String(value % 60).padStart(2, "0")}`;
}

function summary(ride, now = Date.now()) {
  if (!ride) return { state: "idle", duration: "00:00:00", average: "--", peak: "--", energy: "0.0", samples: 0, coverage: "--" };
  const elapsed = ride.activeMs + (ride.state === "recording" ? Math.max(0, now - ride.resumedAt) : 0);
  return {
    id: ride.id, state: ride.state, source: ride.source, duration: durationText(elapsed / 1000),
    average: ride.validMs ? Math.round(ride.energyJ / (ride.validMs / 1000)) : "--",
    peak: ride.samples.length ? Math.round(ride.peak) : "--", energy: (ride.energyJ / 1000).toFixed(1),
    samples: ride.samples.length, coverage: elapsed > 0 ? `${Math.min(100, Math.round(ride.validMs / elapsed * 100))}%` : "--"
  };
}

function createRideRecorder(storage, clock = Date.now) {
  let active = null;
  let records = [];
  let last = null;
  let lastSaved = 0;
  try {
    const saved = storage.getStorageSync(STORAGE_KEY);
    if (saved?.version === 1) {
      records = Array.isArray(saved.records) ? saved.records.filter((r) => r && Array.isArray(r.samples)).slice(0, 20) : [];
      if (saved.active && Array.isArray(saved.active.samples)) {
        active = { ...saved.active, state: "paused", resumedAt: clock() };
      }
    }
  } catch (_) { /* 缓存损坏不妨碍实时测量；恢复记录仍须显式继续。 */ }

  const save = () => {
    // 单次写入保留“活动记录+历史”的一致性。失败必须向页面报告，不能假称保存成功。
    const payload = { version: 1, active, records };
    if (JSON.stringify(payload).length * 3 > MAX_BYTES) throw new Error("记录缓存将满，请先导出并删除旧记录");
    storage.setStorageSync(STORAGE_KEY, payload);
    lastSaved = clock();
  };
  return {
    get active() { return active; },
    get records() { return records; },
    getSummary() { return summary(active, clock()); },
    start(source, device) {
      if (active) throw new Error("请先结束当前记录");
      const now = clock();
      active = { id: `${now}`, startedAt: now, source, device, state: "recording", resumedAt: now, activeMs: 0,
        validMs: 0, energyJ: 0, peak: 0, samples: [] };
      last = null;
      try { save(); } catch (error) { active = null; throw error; }
    },
    add(sample, valid = true) {
      if (!active || active.state !== "recording") return;
      if (!valid || !Number.isFinite(sample?.power) || !Number.isFinite(sample?.time)) { last = null; return; }
      if (last && sample.time <= last.time) return;
      const dt = last ? sample.time - last.time : 0;
      // 断线/暂停/质量拒绝及 >2 秒缺口均不积分。零瓦是有效测量，与无数据严格区别。
      if (last && dt > 0 && dt <= 2000) {
        active.validMs += dt;
        active.energyJ += (Math.max(0, sample.power) + Math.max(0, last.power)) * 0.5 * dt / 1000;
      }
      active.peak = Math.max(active.peak, sample.power);
      if (!active.samples.length || sample.time - active.samples[active.samples.length - 1].time >= 1000) {
        if (active.samples.length >= MAX_SAMPLES) { this.pause(); throw new Error("单次记录已达 18000 点，请结束并导出"); }
        active.samples.push({ time: sample.time, power: sample.power,
          cadence: Number.isFinite(sample.cadence) ? sample.cadence : null,
          torque: Number.isFinite(sample.torque) ? sample.torque : null,
          temperature: Number.isFinite(sample.temperature) ? sample.temperature : null,
          angle: Number.isFinite(sample.angle) ? sample.angle : null });
      }
      last = sample;
      if (clock() - lastSaved >= 5000) this.checkpoint();
    },
    invalidate() { last = null; },
    pause() {
      if (active?.state === "recording") {
        active.activeMs += Math.max(0, clock() - active.resumedAt);
        active.state = "paused";
        last = null;
        save();
      }
    },
    resume(source, deviceId) {
      if (!active || active.state !== "paused") return;
      if (active.source !== source || active.device?.id !== deviceId) throw new Error("数据源或设备已变化，请结束旧记录");
      active.state = "recording";
      active.resumedAt = clock();
      last = null;
      save();
    },
    finish() {
      if (!active) return null;
      this.pause();
      const completed = { ...active, state: "finished", endedAt: clock(), stats: summary(active, clock()) };
      const previous = records;
      records = [completed, ...records].slice(0, 20);
      const previousActive = active;
      active = null;
      try { save(); } catch (error) { records = previous; active = previousActive; throw error; }
      return completed;
    },
    remove(id) {
      const previous = records;
      records = records.filter((r) => r.id !== id);
      try { save(); } catch (error) { records = previous; throw error; }
    },
    checkpoint() {
      if (!active) return;
      // 写入快照时先结算活动时长，意外退出恢复为暂停，不把后台空白时间算成骑行。
      if (active.state === "recording") {
        const now = clock();
        active.activeMs += Math.max(0, now - active.resumedAt);
        active.resumedAt = now;
      }
      save();
    }
  };
}

function rideCsv(ride) {
  const rows = ["source,timestamp,power_w,cadence_rpm,torque_nm,temperature_c,relative_angle_deg"];
  (ride?.samples || []).forEach((s) => rows.push([ride.source, s.time, s.power, s.cadence, s.torque, s.temperature, s.angle].map((v) => v == null ? "" : v).join(",")));
  return rows.join("\n");
}

module.exports = { createRideRecorder, durationText, summary, rideCsv, STORAGE_KEY };
