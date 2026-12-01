const CPS_SERVICE = 0x1818;
const CPS_MEASUREMENT = 0x2a63;
const CPS_CONTROL_POINT = 0x2a66;
const BATTERY_SERVICE = 0x180f;
const BATTERY_LEVEL = 0x2a19;

const SPM_SERVICE = "8f4d0001-0f2a-4a90-8d4a-8c7a6b4d1000";
const SPM_TELEMETRY = "8f4d0002-0f2a-4a90-8d4a-8c7a6b4d1000";
const SPM_COMMAND = "8f4d0003-0f2a-4a90-8d4a-8c7a6b4d1000";

const SPM_COMMAND_ZERO = 0x01;
const CPS_OPCODE_START_OFFSET_COMPENSATION = 0x0c;

const FLAG_ADC_ONLINE = 1 << 0;
const FLAG_CALIBRATED = 1 << 1;
const FLAG_MOVING = 1 << 2;
const FLAG_ZERO_CAPTURE = 1 << 3;
const FLAG_STORAGE_ONLINE = 1 << 4;
const FLAG_CHANNEL_SATURATED = 1 << 5;
const FLAG_NO_VALID_CHANNEL = 1 << 6;
const FLAG_OVERRANGE = 1 << 7;

const state = {
  connected: false,
  source: "idle",
  precision: false,
  engineeringMode: false,
  t: 0,
  powerHistory: Array.from({ length: 72 }, () => 0),
  peakTorque: 0,
  lastCrank: null,
  lastSpmSeq: null,
  packetsSeen: 0,
  packetsDropped: 0,
  busy: false,
  ble: {
    device: null,
    server: null,
    cpsControl: null,
    spmCommand: null,
    spmTelemetry: false,
  },
};

const $ = (selector) => document.querySelector(selector);

const nodes = {
  linkState: $("#linkState"),
  batteryState: $("#batteryState"),
  batteryDetail: $("#batteryDetail"),
  connectButton: $("#connectButton"),
  disconnectButton: $("#disconnectButton"),
  demoButton: $("#demoButton"),
  deviceSearch: $("#deviceSearch"),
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
  noiseState: $("#noiseState"),
  chart: $("#powerChart"),
  heroStatus: $("#heroStatus"),
  slopeInput: $("#slopeInput"),
  trimInput: $("#trimInput"),
  toast: $("#toast"),
};

let toastTimer = null;

function setText(node, value) {
  if (node) node.textContent = value;
}

function setClass(node, className) {
  if (node) node.className = className;
}

function markEvent(text) {
  const now = new Date();
  setText(nodes.logTime, `${String(now.getHours()).padStart(2, "0")}:${String(now.getMinutes()).padStart(2, "0")}`);
  setText(nodes.lastEvent, text);
}

function showToast(text) {
  setText(nodes.toast, text);
  nodes.toast?.classList.add("is-visible");
  window.clearTimeout(toastTimer);
  toastTimer = window.setTimeout(() => nodes.toast?.classList.remove("is-visible"), 2600);
}

function setBusy(busy) {
  state.busy = busy;
  nodes.connectButton.disabled = busy || state.connected;
  nodes.connectButton.classList.toggle("is-loading", busy);
  const icon = nodes.connectButton.querySelector("svg");
  if (icon) icon.setAttribute("data-lucide", busy ? "loader-circle" : "bluetooth-connected");
  setText(nodes.connectButton.querySelector("span"), busy ? "正在连接" : "连接设备");
  if (window.lucide) window.lucide.createIcons();
}

function updateControls() {
  nodes.connectButton.disabled = state.busy || state.connected;
  nodes.disconnectButton.disabled = !state.connected;
  nodes.zeroButton.disabled = !state.connected;
  document.body.dataset.source = state.source;
}

function movingAverage(values, count) {
  const slice = values.slice(-count);
  const sum = slice.reduce((total, value) => total + value, 0);
  return Math.round(sum / Math.max(slice.length, 1));
}

function clamp(value, min, max) {
  return Math.min(max, Math.max(min, value));
}

function batteryText(sample) {
  if (Number.isFinite(sample.batteryPercent) && sample.batteryPercent > 0) {
    return `${sample.batteryPercent}%`;
  }
  if (Number.isFinite(sample.batteryVoltage) && sample.batteryVoltage > 0) {
    return `${sample.batteryVoltage.toFixed(2)} V`;
  }
  return "--";
}

function decodeFlags(flagsValue = 0) {
  return {
    adcOnline: Boolean(flagsValue & FLAG_ADC_ONLINE),
    calibrated: Boolean(flagsValue & FLAG_CALIBRATED),
    moving: Boolean(flagsValue & FLAG_MOVING),
    zeroCapture: Boolean(flagsValue & FLAG_ZERO_CAPTURE),
    storageOnline: Boolean(flagsValue & FLAG_STORAGE_ONLINE),
    channelSaturated: Boolean(flagsValue & FLAG_CHANNEL_SATURATED),
    noValidChannel: Boolean(flagsValue & FLAG_NO_VALID_CHANNEL),
    overrange: Boolean(flagsValue & FLAG_OVERRANGE),
    measurementInvalid: Boolean(flagsValue & 0x0400),
    temperatureDegraded: Boolean(flagsValue & 0x2000),
    cadenceLowConfidence: Boolean(flagsValue & 0x4000),
    samplingOverrun: Boolean(flagsValue & 0x8000),
  };
}

function noteSpmPacket(seq) {
  if (!Number.isFinite(seq)) return;

  if (state.lastSpmSeq !== null) {
    const expected = (state.lastSpmSeq + 1) & 0xffff;
    const gap = (seq - expected + 0x10000) & 0xffff;
    if (gap > 0 && gap < 1024) {
      state.packetsDropped += gap;
    }
  }

  state.lastSpmSeq = seq;
  state.packetsSeen += 1;
}

function drawChart() {
  const canvas = nodes.chart;
  if (!canvas) return;
  const ctx = canvas.getContext("2d");
  const rect = canvas.getBoundingClientRect();
  const ratio = Math.min(window.devicePixelRatio || 1, 2);
  const displayWidth = Math.max(320, Math.round(rect.width));
  const displayHeight = Math.max(180, Math.round(rect.height));
  if (canvas.width !== displayWidth * ratio || canvas.height !== displayHeight * ratio) {
    canvas.width = displayWidth * ratio;
    canvas.height = displayHeight * ratio;
  }
  ctx.setTransform(ratio, 0, 0, ratio, 0, 0);
  const width = displayWidth;
  const height = displayHeight;
  const values = state.powerHistory;
  const max = Math.max(320, ...values);

  ctx.clearRect(0, 0, width, height);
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
  const gradient = ctx.createLinearGradient(0, 0, width, 0);
  gradient.addColorStop(0, "#176bff");
  gradient.addColorStop(1, "#13b8d4");
  ctx.strokeStyle = gradient;
  ctx.lineWidth = 3;
  ctx.lineJoin = "round";
  ctx.lineCap = "round";
  ctx.stroke();

  ctx.lineTo(width, height);
  ctx.lineTo(0, height);
  ctx.closePath();
  const fill = ctx.createLinearGradient(0, 0, 0, height);
  fill.addColorStop(0, "rgba(23, 107, 255, 0.16)");
  fill.addColorStop(1, "rgba(23, 107, 255, 0.01)");
  ctx.fillStyle = fill;
  ctx.fill();
}

function applyTelemetry(sample) {
  const flags = sample.flags ?? decodeFlags(sample.flagsValue);
  const power = Number.isFinite(sample.power) ? Math.round(sample.power) : 0;
  const cadence = Number.isFinite(sample.cadence) ? sample.cadence : 0;
  const torque = Number.isFinite(sample.torque)
    ? sample.torque
    : cadence > 0
      ? power / ((cadence * Math.PI * 2) / 60)
      : 0;

  state.powerHistory.push(Math.max(0, power));
  state.powerHistory.shift();
  state.peakTorque = Math.max(state.peakTorque * 0.996, Math.max(0, torque));

  setText(nodes.powerValue, power);
  setText(nodes.powerAvg, movingAverage(state.powerHistory, 30));
  setText(nodes.cadenceValue, Math.round(cadence));
  setText(nodes.eventGap, cadence > 0 ? Math.round(60000 / cadence) : "--");
  setText(nodes.torqueValue, torque.toFixed(1));
  setText(nodes.torquePeak, state.peakTorque.toFixed(1));
  setText(nodes.batteryState, batteryText(sample));
  setText(nodes.batteryDetail, batteryText(sample));
  setText(nodes.tempDrift, Number.isFinite(sample.temperature) ? `${sample.temperature.toFixed(1)} °C` : "--");
  // Byte 19 是有效桥路位掩码；0b0011 表示两路，而不是三路。
  let activeChannels = 0;
  for (let channel = 0; channel < Math.min(4, sample.channelCount || 0); channel += 1) {
    if (sample.usedChannels & (1 << channel)) activeChannels += 1;
  }
  setText(nodes.channelBalance, sample.channelCount ? `${activeChannels}/${sample.channelCount}` : "--");
  setText($("#deviceCalibration"), flags.calibrated ? "固件标定有效" : "未标定");
  setClass($("#deviceCalibration"), flags.calibrated ? "quality-chip good" : "quality-chip warn");
  setText(nodes.noiseState, Number.isFinite(sample.rawAdc) ? `原始 ADC ${sample.rawAdc}` : "等待诊断数据");

  if (flags.zeroCapture) {
    setText(nodes.zeroQuality, "采集中");
  } else if (flags.calibrated) {
    setText(nodes.zeroQuality, "有效");
  } else {
    setText(nodes.zeroQuality, "--");
  }

  const adcText = flags.channelSaturated
    ? "通道饱和"
    : flags.noValidChannel
      ? "无有效通道"
      : flags.adcOnline
        ? "正常"
        : "离线";
  setText(nodes.adcSaturation, adcText);

  const healthy = flags.adcOnline && flags.calibrated && !flags.zeroCapture &&
    !flags.channelSaturated && !flags.noValidChannel && !flags.overrange &&
    !flags.measurementInvalid && !flags.temperatureDegraded &&
    !flags.cadenceLowConfidence && !flags.samplingOverrun;
  setText(nodes.diagBadge, healthy ? "正常" : "待处理");
  setClass(nodes.diagBadge, healthy ? "quality-chip good" : "quality-chip warn");
  setText(nodes.linkBadge, state.source === "ble" ? "实时 BLE" : state.source === "demo" ? "模拟" : "未连接");
  setClass(nodes.linkBadge, state.connected ? "quality-chip good" : "quality-chip warn");
  setText(nodes.ackState, state.source === "ble" ? "通知接收中" : state.source === "demo" ? "模拟 ACK" : "等待连接");

  if (state.source === "ble" && state.packetsSeen > 1) {
    const total = state.packetsSeen + state.packetsDropped;
    // 主动读快照会自然跳过生产序号，不能把这些间隔声称为空口丢包率。
    setText(nodes.packetLoss, state.ble.spmTelemetry ? "--" : `${((state.packetsDropped / total) * 100).toFixed(2)}%`);
  }

  drawChart();
}

function applyIdle() {
  applyTelemetry({
    power: 0,
    cadence: 0,
    torque: 0,
    flags: decodeFlags(0),
  });
  setText(nodes.signalState, "-- dBm");
  setText(nodes.packetLoss, "--");
}

function simulateTelemetry() {
  if (state.source !== "demo") return;

  state.t += 1;
  const cadence = Math.round(88 + Math.sin(state.t / 13) * 7);
  const torque = Math.max(0, 18 + Math.sin(state.t / 5) * 4 + Math.sin(state.t / 17) * 2);
  const power = Math.round((torque * cadence * Math.PI * 2) / 60);
  const batteryPercent = Math.max(82, 86 - Math.floor(state.t / 360));

  applyTelemetry({
    power,
    cadence,
    torque,
    temperature: 25.2 + Math.sin(state.t / 40) * 0.4,
    batteryPercent,
    rawAdc: Math.round(100000 + torque * 520),
    channelCount: 2,
    usedChannels: 3,
    flags: decodeFlags(FLAG_ADC_ONLINE | FLAG_CALIBRATED | FLAG_MOVING | FLAG_STORAGE_ONLINE),
  });

  setText(nodes.signalState, `${Math.round(-47 + Math.sin(state.t / 12) * 3)} dBm`);
  setText(nodes.packetLoss, `${Math.max(0, Math.sin(state.t / 18) * 0.08).toFixed(2)}%`);
}

function setConnected(connected, source = connected ? "ble" : "idle") {
  state.connected = connected;
  state.source = source;

  setText(nodes.linkState, connected ? (source === "demo" ? "模拟中" : "已连接") : "未连接");
  setClass(nodes.linkState, connected ? "pill quality-chip good" : "pill pill-warn");
  setText(nodes.diagBadge, connected ? "等待数据" : "等待连接");
  setClass(nodes.diagBadge, connected ? "quality-chip warn" : "quality-chip warn");
  setText(nodes.linkBadge, connected ? (source === "demo" ? "模拟" : "BLE") : "未连接");
  setClass(nodes.linkBadge, connected ? "quality-chip good" : "quality-chip warn");
  setText(nodes.ackState, connected ? "链路建立" : "等待连接");
  setText(nodes.heroStatus, connected ? (source === "demo" ? "演示运行中" : "设备在线") : "等待设备");
  updateControls();

  if (!connected) {
    state.lastCrank = null;
    state.lastSpmSeq = null;
    state.packetsSeen = 0;
    state.packetsDropped = 0;
    applyIdle();
  }
}

function parseCpsMeasurement(value) {
  const flags = value.getUint16(0, true);
  const power = value.getInt16(2, true);
  let offset = 4;

  if (flags & (1 << 0)) offset += 1;
  if (flags & (1 << 2)) offset += 2;
  if (flags & (1 << 4)) offset += 6;

  let cadence = null;
  if ((flags & (1 << 5)) && offset + 4 <= value.byteLength) {
    const revolutions = value.getUint16(offset, true);
    const eventTime = value.getUint16(offset + 2, true);

    if (state.lastCrank) {
      const deltaRev = (revolutions - state.lastCrank.revolutions + 0x10000) & 0xffff;
      const deltaTime = (eventTime - state.lastCrank.eventTime + 0x10000) & 0xffff;
      if (deltaRev > 0 && deltaTime > 0) {
        cadence = (deltaRev * 60 * 1024) / deltaTime;
      }
    }

    state.lastCrank = { revolutions, eventTime };
  }

  const previousCadence = Number(nodes.cadenceValue?.textContent) || 0;
  const resolvedCadence = cadence ?? previousCadence;

  return {
    power,
    cadence: resolvedCadence,
    torque: resolvedCadence > 0 ? power / ((resolvedCadence * Math.PI * 2) / 60) : 0,
    flags: decodeFlags(FLAG_ADC_ONLINE | FLAG_CALIBRATED | (resolvedCadence > 0 ? FLAG_MOVING : 0)),
  };
}

function parseSpmTelemetry(value) {
  const seq = value.getUint16(0, true);
  const flagsValue = value.getUint16(2, true);
  noteSpmPacket(seq);

  return {
    seq,
    flagsValue,
    flags: decodeFlags(flagsValue),
    power: value.getInt16(4, true),
    cadence: value.getUint16(6, true) / 10,
    torque: value.getInt16(8, true) / 100,
    temperature: value.getInt16(10, true) / 10,
    batteryVoltage: value.getUint16(12, true) / 1000,
    rawAdc: value.getInt32(14, true),
    channelCount: value.getUint8(18),
    usedChannels: value.getUint8(19),
  };
}

function handleCpsMeasurement(event) {
  if (state.source !== "ble") return;
  if (state.ble.spmTelemetry) return;
  applyTelemetry(parseCpsMeasurement(event.target.value));
}

function handleSpmTelemetry(event) {
  if (state.source !== "ble") return;
  applyTelemetry(parseSpmTelemetry(event.target.value));
}

function handleBatteryLevel(event) {
  const percent = event.target.value.getUint8(0);
  setText(nodes.batteryState, `${percent}%`);
  setText(nodes.batteryDetail, `${percent}%`);
}

function handleControlPoint(event) {
  const value = event.target.value;
  if (value.byteLength >= 3 && value.getUint8(0) === 0x20) {
    const request = value.getUint8(1);
    const result = value.getUint8(2);
    const ok = result === 0x01;
    setText(nodes.ackState, ok ? "命令 ACK" : "命令拒绝");
    markEvent(request === CPS_OPCODE_START_OFFSET_COMPENSATION
      ? ok ? "零点校准已确认" : "零点校准被固件拒绝"
      : ok ? "命令已确认" : "命令被固件拒绝");
  }
}

async function setupCps(server) {
  const service = await server.getPrimaryService(CPS_SERVICE);
  const measurement = await service.getCharacteristic(CPS_MEASUREMENT);
  measurement.addEventListener("characteristicvaluechanged", handleCpsMeasurement);
  await measurement.startNotifications();

  try {
    state.ble.cpsControl = await service.getCharacteristic(CPS_CONTROL_POINT);
    state.ble.cpsControl.addEventListener("characteristicvaluechanged", handleControlPoint);
    await state.ble.cpsControl.startNotifications();
  } catch (error) {
    state.ble.cpsControl = null;
  }
}

async function setupSpmTelemetry(server) {
  const service = await server.getPrimaryService(SPM_SERVICE);
  const telemetry = await service.getCharacteristic(SPM_TELEMETRY);
  const initialValue = await telemetry.readValue();
  applyTelemetry(parseSpmTelemetry(initialValue));
  /* 与固件的 READ 模式匹配；BLE 服务发现完成后再启动，避免并发 GATT 操作。 */
  const link = state.ble;
  link.startTelemetryPolling = () => {
    link.stopTelemetryPolling = SpmBleReadLoop.start({
      read: () => telemetry.readValue(),
      onValue: (value) => {
        if (state.ble === link && state.source === "ble") applyTelemetry(parseSpmTelemetry(value));
      },
      onError: () => {
        if (state.ble !== link) return;
        markEvent("诊断读取中断，请重新连接");
        link.device?.gatt?.disconnect();
        setConnected(false);
      }
    });
  };
  state.ble.spmTelemetry = true;

  try {
    state.ble.spmCommand = await service.getCharacteristic(SPM_COMMAND);
  } catch (error) {
    state.ble.spmCommand = null;
  }
}

async function setupBattery(server) {
  const service = await server.getPrimaryService(BATTERY_SERVICE);
  const level = await service.getCharacteristic(BATTERY_LEVEL);
  const initialValue = await level.readValue();
  handleBatteryLevel({ target: { value: initialValue } });
  level.addEventListener("characteristicvaluechanged", handleBatteryLevel);
  await level.startNotifications();
}

function deviceFilters() {
  const query = nodes.deviceSearch?.value.trim();
  const filters = [];

  if (query) {
    filters.push({ namePrefix: query.slice(0, 12) });
  }

  filters.push({ namePrefix: "Spider" });
  filters.push({ namePrefix: "SPM" });
  filters.push({ services: [CPS_SERVICE] });
  return filters;
}

async function connectBle() {
  if (!navigator.bluetooth) {
    markEvent("当前浏览器不支持 Web Bluetooth");
    setText(nodes.ackState, "浏览器不支持");
    showToast("当前浏览器不支持 Web Bluetooth，请使用桌面版 Chrome 或 Edge");
    return;
  }

  await disconnectBle(false);
  markEvent("正在扫描 BLE 设备");

  const device = await navigator.bluetooth.requestDevice({
    filters: deviceFilters(),
    optionalServices: [CPS_SERVICE, SPM_SERVICE, BATTERY_SERVICE],
  });

  state.ble.device = device;
  device.addEventListener("gattserverdisconnected", onBleDisconnected);

  const server = await device.gatt.connect();
  state.ble.server = server;
  setConnected(true, "ble");
  setText(nodes.signalState, "BLE");
  markEvent(`已连接 ${device.name || "Spider Power Meter"}`);

  let linked = false;
  try {
    await setupCps(server);
    linked = true;
    markEvent("标准功率服务已订阅");
  } catch (error) {
    markEvent("未发现标准功率服务");
  }

  try {
    await setupSpmTelemetry(server);
    linked = true;
    markEvent("SPM 诊断服务已订阅");
  } catch (error) {
    markEvent("未发现 SPM 诊断服务，使用标准 CPS 数据");
  }

  try {
    await setupBattery(server);
  } catch (error) {
    setText(nodes.batteryState, "--");
  }

  if (!linked) {
    throw new Error("未找到可订阅的功率或诊断服务");
  }
  state.ble.startTelemetryPolling?.();
}

async function disconnectBle(updateUi = true) {
  state.ble.stopTelemetryPolling?.();
  if (state.ble.device?.gatt?.connected) {
    state.ble.device.gatt.disconnect();
  }

  state.ble = {
    device: null,
    server: null,
    cpsControl: null,
    spmCommand: null,
    spmTelemetry: false,
  };

  if (updateUi) {
    setConnected(false);
    markEvent("设备已断开");
  }
}

function onBleDisconnected(event) {
  if (event && event.target !== state.ble.device) return;
  state.ble.stopTelemetryPolling?.();
  if (state.source === "ble") {
    setConnected(false);
    markEvent("BLE 链路已断开");
  }
}

async function sendZeroCalibration() {
  if (state.source === "demo") {
    state.peakTorque = 0;
    setText(nodes.zeroQuality, "校准完成 / σ 16 count");
    setText(nodes.ackState, "零点 ACK");
    markEvent("模拟零点校准完成");
    return;
  }

  if (state.source !== "ble") {
    markEvent("请先连接设备");
    return;
  }

  if (state.ble.spmCommand) {
    await state.ble.spmCommand.writeValue(Uint8Array.from([SPM_COMMAND_ZERO]));
  } else if (state.ble.cpsControl) {
    await state.ble.cpsControl.writeValue(Uint8Array.from([CPS_OPCODE_START_OFFSET_COMPENSATION]));
  } else {
    throw new Error("设备未暴露零点校准命令");
  }

  setText(nodes.ackState, "零点命令已发送");
  markEvent("零点校准命令已发送");
}

function startDemo() {
  state.ble.stopTelemetryPolling?.();
  if (state.ble.device?.gatt?.connected) {
    state.ble.device.gatt.disconnect();
  }
  state.t = 0;
  state.peakTorque = 0;
  setConnected(true, "demo");
  markEvent("已进入模拟数据模式");
  showToast("演示数据已启动");
}

function togglePrecision() {
  state.precision = !state.precision;
  setText(nodes.precisionMode, state.precision ? "开启" : "关闭");
  setText(nodes.samplingBadge, state.precision ? "160 Hz 高精度采样" : "80 Hz 标准采样");
  setText(nodes.togglePrecision.querySelector("strong"), state.precision ? "关闭高精度采样" : "高精度采样");
  setText(nodes.ackState, state.precision ? "前端高精度显示" : "标准显示");
  markEvent(state.precision ? "已切换到高精度显示" : "已切换到标准显示");
  showToast(state.precision ? "160 Hz 高精度视图已开启" : "已恢复标准采样视图");
}

function toggleMode() {
  state.engineeringMode = !state.engineeringMode;
  setText(nodes.modeBadge, state.engineeringMode ? "工程模式" : "专业模式");
  setText(nodes.modeButton.querySelector("strong"), state.engineeringMode ? "返回专业模式" : "工程模式");
  setText(nodes.outputMode, "待读取");
  setText(nodes.accessState, state.engineeringMode ? "工程" : "专业");
  markEvent(state.engineeringMode ? "已进入工程模式" : "已回到专业模式");
  showToast(state.engineeringMode ? "工程诊断模式已开启" : "已返回专业模式");
}

function validateNumber(input, min, max) {
  const value = Number(input.value.trim());
  const valid = Number.isFinite(value) && value >= min && value <= max;
  input.classList.toggle("is-invalid", !valid);
  input.setAttribute("aria-invalid", String(!valid));
  return valid ? value : null;
}

function bindEvents() {
  nodes.connectButton.addEventListener("click", async () => {
    setBusy(true);
    try {
      await connectBle();
      if (state.connected) showToast("设备连接成功");
    } catch (error) {
      setConnected(false);
      setText(nodes.ackState, "连接失败");
      markEvent(error.message || "连接失败");
      showToast(error.message || "连接失败，请检查设备与蓝牙状态");
    } finally {
      setBusy(false);
      updateControls();
    }
  });

  nodes.disconnectButton.addEventListener("click", () => disconnectBle());
  nodes.demoButton.addEventListener("click", startDemo);
  nodes.togglePrecision.addEventListener("click", togglePrecision);
  nodes.modeButton.addEventListener("click", toggleMode);
  nodes.zeroButton.addEventListener("click", async () => {
    try {
      await sendZeroCalibration();
    } catch (error) {
      setText(nodes.ackState, "命令失败");
      markEvent(error.message || "零点命令失败");
      showToast(error.message || "零点校准失败");
    }
  });

  nodes.sendSlope.addEventListener("click", () => {
    const value = validateNumber(nodes.slopeInput, -50000, 50000);
    if (value === null) {
      showToast("请输入 -50000 至 50000 之间的有效斜率");
      nodes.slopeInput.focus();
      return;
    }
    nodes.sendSlope.blur();
    setText(nodes.diagBadge, "未写入");
    setClass(nodes.diagBadge, "quality-chip warn");
    setText(nodes.ackState, "固件未开放");
    markEvent("斜率写入暂未开放，请使用出厂标定流程");
    showToast("当前固件未开放斜率写入");
  });

  nodes.applyTrim.addEventListener("click", () => {
    const value = validateNumber(nodes.trimInput, -10, 10);
    if (value === null) {
      showToast("请输入 -10 至 +10 之间的微调百分比");
      nodes.trimInput.focus();
      return;
    }
    setText(nodes.ackState, "本地微调");
    markEvent(`功率微调 ${value > 0 ? "+" : ""}${value}% 已应用到当前会话`);
    showToast("微调参数已应用到当前会话");
  });

  nodes.accelButton.addEventListener("click", () => {
    setText(nodes.ackState, "固件未开放");
    markEvent("加速度计校准命令暂未开放");
    showToast("当前固件未开放姿态校准");
  });

  document.querySelectorAll(".tab").forEach((tab) => {
    tab.addEventListener("click", () => {
      document.querySelectorAll(".tab").forEach((item) => item.classList.remove("is-active"));
      tab.classList.add("is-active");
    });
  });

  const sections = [...document.querySelectorAll("#realtime, #device, #calibration, #diagnostics")];
  const observer = new IntersectionObserver((entries) => {
    const visible = entries.filter((entry) => entry.isIntersecting).sort((a, b) => b.intersectionRatio - a.intersectionRatio)[0];
    if (!visible) return;
    document.querySelectorAll(".tab").forEach((tab) => tab.classList.toggle("is-active", tab.hash === `#${visible.target.id}`));
  }, { rootMargin: "-20% 0px -65%", threshold: [0.1, 0.4] });
  sections.forEach((section) => observer.observe(section));

  window.addEventListener("resize", drawChart, { passive: true });
}

function boot() {
  // 这些按钮没有对应固件操作，禁止仅改页面文字冒充设备已生效。
  [nodes.togglePrecision, nodes.applyTrim].forEach((button) => {
    button.disabled = true;
    button.title = "当前未实现设备控制";
  });
  bindEvents();
  setConnected(false);
  markEvent("等待连接设备");
  updateControls();
  drawChart();
  window.setInterval(simulateTelemetry, 600);

  if (window.lucide) {
    window.lucide.createIcons();
  }
}

boot();
