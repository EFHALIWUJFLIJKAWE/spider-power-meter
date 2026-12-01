const HISTORY_SIZE = 42;

// 页面层统一消费这一份遥测结构。后续接真实 BLE 包时，也建议先把二进制
// 数据转换成同样字段，避免 WXML 和业务状态机直接依赖底层协议细节。
function createInitialTelemetry() {
  return {
    tick: 0,
    power: 0,
    powerDisplay: "--",
    powerAvg3s: 0,
    cadence: 0,
    cadenceEventMs: "--",
    cadenceHistory: Array.from({ length: HISTORY_SIZE }, () => 0),
    cadenceQuality: "等待传感器",
    cadenceTone: "warn-badge",
    torque: 0,
    torquePeak: 0,
    temperature: 25.2,
    rawAdc: 0,
    filteredAdc: 0,
    inclinometer: 0,
    acceleration: "0.01 / 0.02 / 0.98",
    zeroSigma: "--",
    zeroSpan: "--",
    channelBalance: "--",
    measurementState: "等待有效测量",
    adcSaturation: "未触发",
    tempDrift: "0.0 °C",
    sensor: {
      online: false,
      calibrated: false,
      moving: false,
      shock: false,
      lowConfidence: true,
      sampleFresh: false,
      activeAxis: 2,
      axisLabel: "Z",
      gyroDps: { x: 0, y: 0, z: 0 },
      vibrationG: 0,
      gyroBiasDps: 0,
      sampleAgeMs: null,
      revolutions: 0,
      lastEventTime: 0,
      rotationAxisLearned: false,
      accelFusionActive: false,
      angleDeg: null,
      observedRateHz: null,
      missedImuSlots: null
    },
    history: Array.from({ length: HISTORY_SIZE }, () => 0)
  };
}

function average(values) {
  const sum = values.reduce((total, value) => total + value, 0);
  return Math.round(sum / Math.max(values.length, 1));
}

// 当前小程序需要在没有硬件时也能完整预览，因此这里生成接近骑行状态的
// 平滑模拟数据：踏频和扭矩有轻微周期波动，功率由扭矩与角速度换算而来。
function nextTelemetry(previous, connected, precisionMode) {
  const next = {
    ...previous,
    tick: previous.tick + 1
  };

  if (!connected) {
    // 未连接时强制功率、踏频、扭矩归零，和固件侧“静止不出假功率”的策略保持一致。
    next.power = 0;
    next.powerDisplay = "0";
    next.powerAvg3s = 0;
    next.cadence = 0;
    next.cadenceEventMs = "--";
    next.cadenceHistory = previous.cadenceHistory.slice(1).concat(0);
    next.cadenceQuality = "等待传感器";
    next.cadenceTone = "warn-badge";
    next.sensor = { ...previous.sensor, online: false, moving: false, sampleFresh: false };
    next.torque = 0;
    next.history = previous.history.slice(1).concat(0);
    next.measurementState = "演示未连接";
    return next;
  }

  const t = next.tick;
  const cadence = Math.round(86 + Math.sin(t / 9) * 8 + Math.sin(t / 23) * 3);
  const torque = Math.max(0, 18.4 + Math.sin(t / 5) * 4.2 + Math.sin(t / 13) * 1.8);
  const power = Math.round((torque * cadence * Math.PI * 2) / 60);
  const history = previous.history.slice(1).concat(power);

  next.power = power;
  next.powerDisplay = power;
  next.powerAvg3s = average(history.slice(-18));
  next.cadence = cadence;
  next.cadenceEventMs = Math.round(60000 / cadence);
  next.cadenceHistory = previous.cadenceHistory.slice(1).concat(cadence);
  next.cadenceQuality = "演示跟踪";
  next.cadenceTone = "good-badge";
  next.torque = Number(torque.toFixed(1));
  next.torquePeak = Number(Math.max(previous.torquePeak * 0.996, torque).toFixed(1));
  next.temperature = Number((25.2 + Math.sin(t / 37) * 0.6).toFixed(1));
  next.rawAdc = Math.round(105000 + torque * 850 + Math.sin(t / 3) * 90);
  next.filteredAdc = Math.round(104900 + torque * 842);
  next.inclinometer = Number((Math.sin(t / 20) * 1.8).toFixed(1));
  next.acceleration = `${(0.01 + Math.sin(t / 18) * 0.02).toFixed(2)} / ${(0.02 + Math.cos(t / 21) * 0.02).toFixed(2)} / 0.98`;
  next.zeroSigma = precisionMode ? "16 count" : "42 count";
  next.zeroSpan = precisionMode ? "74 count" : "186 count";
  next.channelBalance = `${Math.round(95 + Math.sin(t / 16) * 2)}%`;
  next.tempDrift = `${Math.abs(next.temperature - 25.0).toFixed(1)} °C`;
  next.sensor = {
    online: true,
    calibrated: true,
    moving: true,
    shock: false,
    lowConfidence: false,
    sampleFresh: true,
    rotationAxisLearned: true,
    activeAxis: 2,
    axisLabel: "Z",
    gyroDps: { x: 1.2, y: -0.8, z: Number((cadence * 6).toFixed(1)) },
    vibrationG: 0.018,
    gyroBiasDps: -0.2,
    sampleAgeMs: 8,
    revolutions: Math.floor(t / 8),
    lastEventTime: Math.floor((t * 128) % 65536)
  };
  next.history = history;
  next.measurementState = "演示数据（非真实测量）";

  return next;
}

module.exports = {
  HISTORY_SIZE,
  createInitialTelemetry,
  nextTelemetry
};
