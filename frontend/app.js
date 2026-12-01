const state = {
  connected: false,
  precision: false,
  engineeringMode: false,
  t: 0,
  powerHistory: Array.from({ length: 72 }, () => 0),
  peakTorque: 0,
};

const $ = (selector) => document.querySelector(selector);

const nodes = {
  linkState: $("#linkState"),
  batteryState: $("#batteryState"),
  batteryDetail: $("#batteryDetail"),
  connectButton: $("#connectButton"),
  disconnectButton: $("#disconnectButton"),
  powerValue: $("#powerValue"),
  powerAvg: $("#powerAvg"),
  cadenceValue: $("#cadenceValue"),
  eventGap: $("#eventGap"),
  torqueValue: $("#torqueValue"),
  torquePeak: $("#torquePeak"),
  samplingBadge: $("#samplingBadge"),
  precisionMode: $("#precisionMode"),
  outputMode: $("#outputMode"),
  zeroQuality: $("#zeroQuality"),
  adcSaturation: $("#adcSaturation"),
  tempDrift: $("#tempDrift"),
  channelBalance: $("#channelBalance"),
  diagBadge: $("#diagBadge"),
  linkBadge: $("#linkBadge"),
  signalState: $("#signalState"),
  packetLoss: $("#packetLoss"),
  ackState: $("#ackState"),
  accessState: $("#accessState"),
  logTime: $("#logTime"),
  lastEvent: $("#lastEvent"),
  togglePrecision: $("#togglePrecision"),
  zeroButton: $("#zeroButton"),
  accelButton: $("#accelButton"),
  modeButton: $("#modeButton"),
  modeBadge: $("#modeBadge"),
  sendSlope: $("#sendSlope"),
  applyTrim: $("#applyTrim"),
  chart: $("#powerChart"),
};

function setText(node, value) {
  if (node) node.textContent = value;
}

function markEvent(text) {
  const now = new Date();
  setText(nodes.logTime, `${String(now.getHours()).padStart(2, "0")}:${String(now.getMinutes()).padStart(2, "0")}`);
  setText(nodes.lastEvent, text);
}

function movingAverage(values, count) {
  const slice = values.slice(-count);
  const sum = slice.reduce((total, value) => total + value, 0);
  return Math.round(sum / Math.max(slice.length, 1));
}

function drawChart() {
  const canvas = nodes.chart;
  const ctx = canvas.getContext("2d");
  const { width, height } = canvas;
  const values = state.powerHistory;
  const max = Math.max(320, ...values);

  ctx.clearRect(0, 0, width, height);

  // 网格只做弱提示，避免像示波器一样喧宾夺主。
  ctx.strokeStyle = "rgba(104, 115, 134, 0.16)";
  ctx.lineWidth = 1;
  for (let i = 1; i < 4; i += 1) {
    const y = (height / 4) * i;
    ctx.beginPath();
    ctx.moveTo(0, y);
    ctx.lineTo(width, y);
    ctx.stroke();
  }

  const step = width / Math.max(values.length - 1, 1);
  ctx.beginPath();
  values.forEach((value, index) => {
    const x = index * step;
    const y = height - (value / max) * (height - 18) - 9;
    if (index === 0) ctx.moveTo(x, y);
    else ctx.lineTo(x, y);
  });
  ctx.strokeStyle = "#0a84ff";
  ctx.lineWidth = 4;
  ctx.lineJoin = "round";
  ctx.lineCap = "round";
  ctx.stroke();

  ctx.lineTo(width, height);
  ctx.lineTo(0, height);
  ctx.closePath();
  ctx.fillStyle = "rgba(10, 132, 255, 0.08)";
  ctx.fill();
}

function simulateTelemetry() {
  state.t += 1;

  if (!state.connected) {
    state.powerHistory.push(0);
    state.powerHistory.shift();
    setText(nodes.powerValue, "0");
    setText(nodes.powerAvg, "0");
    setText(nodes.cadenceValue, "0");
    setText(nodes.eventGap, "--");
    setText(nodes.torqueValue, "0.0");
    setText(nodes.signalState, "-- dBm");
    setText(nodes.packetLoss, "--");
    drawChart();
    return;
  }

  // 模拟踩踏数据：使用平滑周期信号叠加轻微波动，方便前端验证布局和刷新。
  const cadence = Math.round(88 + Math.sin(state.t / 13) * 7);
  const torque = Math.max(0, 18 + Math.sin(state.t / 5) * 4 + Math.sin(state.t / 17) * 2);
  const power = Math.round((torque * cadence * Math.PI * 2) / 60);

  state.peakTorque = Math.max(state.peakTorque * 0.996, torque);
  state.powerHistory.push(power);
  state.powerHistory.shift();

  setText(nodes.powerValue, power);
  setText(nodes.powerAvg, movingAverage(state.powerHistory, 30));
  setText(nodes.cadenceValue, cadence);
  setText(nodes.eventGap, Math.round(60000 / cadence));
  setText(nodes.torqueValue, torque.toFixed(1));
  setText(nodes.torquePeak, state.peakTorque.toFixed(1));
  setText(nodes.zeroQuality, state.precision ? "优 / σ 18 count" : "良 / σ 42 count");
  setText(nodes.tempDrift, `${(0.2 + Math.abs(Math.sin(state.t / 40)) * 0.5).toFixed(1)} °C`);
  setText(nodes.channelBalance, `${Math.round(95 + Math.sin(state.t / 21) * 2)}%`);
  setText(nodes.signalState, `${Math.round(-47 + Math.sin(state.t / 12) * 3)} dBm`);
  setText(nodes.packetLoss, `${Math.max(0, Math.sin(state.t / 18) * 0.08).toFixed(2)}%`);
  setText(nodes.batteryDetail, `${Math.max(82, 86 - Math.floor(state.t / 360))}%`);
  setText(nodes.diagBadge, "正常");
  nodes.diagBadge.className = "quality-chip good";
  setText(nodes.linkBadge, "稳定");
  nodes.linkBadge.className = "quality-chip good";

  drawChart();
}

function setConnected(connected) {
  state.connected = connected;
  setText(nodes.linkState, connected ? "已连接" : "未连接");
  nodes.linkState.className = connected ? "pill quality-chip good" : "pill pill-warn";
  setText(nodes.diagBadge, connected ? "正常" : "等待连接");
  nodes.diagBadge.className = connected ? "quality-chip good" : "quality-chip warn";
  setText(nodes.linkBadge, connected ? "稳定" : "未连接");
  nodes.linkBadge.className = connected ? "quality-chip good" : "quality-chip warn";
  setText(nodes.zeroQuality, connected ? "良 / σ 42 count" : "--");
  setText(nodes.signalState, connected ? "-48 dBm" : "-- dBm");
  setText(nodes.packetLoss, connected ? "0.00%" : "--");
  setText(nodes.ackState, connected ? "命令 ACK 正常" : "等待连接");
  markEvent(connected ? "设备已连接，开始接收模拟遥测" : "设备已断开，输出归零");
}

function togglePrecision() {
  state.precision = !state.precision;
  setText(nodes.precisionMode, state.precision ? "开启" : "关闭");
  setText(nodes.samplingBadge, state.precision ? "160 Hz 高精度采样" : "80 Hz 标准采样");
  setText(nodes.togglePrecision.querySelector("span"), state.precision ? "关闭高精度" : "开启高精度");
  setText(nodes.ackState, state.precision ? "高精度 ACK" : "标准采样 ACK");
  markEvent(state.precision ? "已切换到 160 Hz 高精度采样" : "已切换到 80 Hz 标准采样");
}

function toggleMode() {
  state.engineeringMode = !state.engineeringMode;
  setText(nodes.modeBadge, state.engineeringMode ? "工程模式" : "专业模式");
  setText(nodes.modeButton.querySelector("span"), state.engineeringMode ? "切换专业模式" : "切换工程模式");
  setText(nodes.outputMode, state.engineeringMode ? "秒均输出" : "圈均输出");
  setText(nodes.accessState, state.engineeringMode ? "工程" : "专业");
  markEvent(state.engineeringMode ? "已进入工程模式" : "已回到专业模式");
}

function bindEvents() {
  nodes.connectButton.addEventListener("click", () => setConnected(true));
  nodes.disconnectButton.addEventListener("click", () => setConnected(false));
  nodes.togglePrecision.addEventListener("click", togglePrecision);
  nodes.modeButton.addEventListener("click", toggleMode);
  nodes.zeroButton.addEventListener("click", () => {
    state.peakTorque = 0;
    setText(nodes.zeroQuality, "校准完成 / σ 16 count");
    setText(nodes.ackState, "零点 ACK");
    markEvent("零点校准完成，峰峰值满足门槛");
  });
  nodes.sendSlope.addEventListener("click", () => {
    nodes.sendSlope.blur();
    setText(nodes.diagBadge, "斜率已发送");
    nodes.diagBadge.className = "quality-chip good";
    setText(nodes.ackState, "斜率 ACK");
    markEvent("斜率参数已发送，等待固件持久化");
  });
  nodes.applyTrim.addEventListener("click", () => {
    setText(nodes.ackState, "微调 ACK");
    markEvent("功率微调已应用到当前会话");
  });
  nodes.accelButton.addEventListener("click", () => {
    setText(nodes.ackState, "加速度计 ACK");
    markEvent("加速度计姿态校准完成");
  });

  document.querySelectorAll(".tab").forEach((tab) => {
    tab.addEventListener("click", () => {
      document.querySelectorAll(".tab").forEach((item) => item.classList.remove("is-active"));
      tab.classList.add("is-active");
    });
  });
}

function boot() {
  bindEvents();
  setConnected(false);
  markEvent("等待连接设备");
  drawChart();
  window.setInterval(simulateTelemetry, 600);

  // lucide 通过 CDN 加载；离线打开时没有图标也不影响布局和功能。
  if (window.lucide) {
    window.lucide.createIcons();
  }
}

boot();
