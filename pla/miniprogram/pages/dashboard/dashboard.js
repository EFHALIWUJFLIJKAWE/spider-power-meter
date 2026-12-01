const { createInitialTelemetry, nextTelemetry } = require("../../utils/telemetry");
const { DEFAULT_DEVICE_NAME, createBleManager } = require("../../utils/ble");
const { CONTROL, RESULT, floatBytes, int32Bytes, uint16Bytes } = require("../../utils/protocol");
const { compareSeries, parseCsv } = require("../../utils/comparison");

const HISTORY_SIZE = 42;
const CONTROL_TIMEOUT_MS = 12000;
const { buildRuntimeRows } = require("../../utils/runtime_diagnostics");
const CHANNEL_TONES = ["orange", "teal", "green", "red"];

const tabs = [
  { key: "realtime", label: "实时", icon: "◉" },
  { key: "device", label: "设备", icon: "◌" },
  { key: "calibration", label: "标定", icon: "≋" },
  { key: "diagnostics", label: "诊断", icon: "◈" }
];

function average(values) {
  return values.reduce((total, value) => total + value, 0) / Math.max(values.length, 1);
}

function format(value, digits = 2, fallback = "--") {
  return Number.isFinite(Number(value)) ? Number(value).toFixed(digits) : fallback;
}

function axisName(axis) {
  return ["X", "Y", "Z"][axis] || "--";
}

function assessCadence(sensor, cadence, flags) {
  if (!sensor?.online) return { text: "传感器离线", tone: "warn-badge" };
  if (!sensor.calibrated) return { text: "静止校准中", tone: "warn-badge" };
  if (!sensor.sampleFresh) return { text: "采样超时", tone: "danger-badge" };
  if (!sensor.rotationAxisLearned) return { text: "旋转轴学习中 · 请稳定转动", tone: "warn-badge" };
  if (sensor.shock || flags?.shockRejected) return { text: "冲击抑制中", tone: "danger-badge" };
  if (!sensor.moving && cadence <= 0) return { text: "已就绪 · 静止", tone: "neutral-badge" };
  if (sensor.lowConfidence || flags?.cadenceLowConfidence) return { text: "低置信度", tone: "warn-badge" };
  if (sensor.moving && cadence > 0) return { text: "稳定跟踪", tone: "good-badge" };
  return { text: "等待稳定转动", tone: "warn-badge" };
}

function buildAxisBars(sensor) {
  const gyro = sensor?.gyroDps || {};
  return ["x", "y", "z"].map((key, axis) => ({
    axis: key.toUpperCase(),
    value: format(gyro[key], 1),
    percent: Math.min(100, Math.max(2, Math.abs(Number(gyro[key]) || 0) / 7.2)),
    active: sensor?.activeAxis === axis
  }));
}

function friendlyResult(result) {
  const names = {
    [RESULT.OK]: "已确认",
    [RESULT.INVALID_FRAME]: "协议帧无效",
    [RESULT.UNSUPPORTED]: "设备不支持该操作",
    [RESULT.INVALID_ARGUMENT]: "参数无效",
    [RESULT.PRECONDITION_FAILED]: "当前状态不满足操作条件",
    [RESULT.QUALITY_REJECTED]: "质量门控拒绝",
    [RESULT.STORAGE_FAILED]: "保存失败，已保留旧标定",
    [RESULT.BUSY]: "设备忙，请稍候"
  };
  return names[result] || `设备返回错误 ${result}`;
}

Page({
  data: {
    tabs,
    currentTab: "realtime",
    connected: false,
    referenceConnected: false,
    source: "idle",
    connectionState: "未连接",
    deviceSearch: DEFAULT_DEVICE_NAME,
    discoveredCount: 0,
    statusMessage: "等待连接 Spider Power Meter",
    device: {
      name: DEFAULT_DEVICE_NAME,
      id: "--",
      firmware: "等待能力上报",
      battery: "--",
      activated: "未确认",
      outputMode: "标准 BLE CPS",
      warranty: "--",
      sampleRate: "未确认",
      temperatureRef: "未确认",
      slope: "未确认"
    },
    reference: { name: "未连接 SRM / 参考功率计", power: "--", cadence: "--" },
    telemetry: createInitialTelemetry(),
    monitorRows: [],
    deviceRows: [],
    diagnosticRows: [],
    sensorRows: [],
    runtimeDiagnostics: null,
    runtimeRows: [],
    axisBars: buildAxisBars(null),
    channels: [],
    calibration: {
      sessionActive: false,
      transactionId: "--",
      lastAck: "等待设备 ACK",
      zeroReady: false,
      referenceReady: false,
      auditCount: 0
    },
    candidate: {
      channel: "0",
      zero: "",
      scale: "",
      weight: "",
      zeroTemp: "",
      gainTemp: "",
      temperatureRef: ""
    },
    comparison: {
      recording: false,
      liveDelta: "--",
      samples: 0,
      offsetInput: "",
      report: null,
      reportText: "尚未开始 SRM 对标记录"
    }
  },

  onLoad() {
    this.pendingControls = new Map();
    this.sessionLog = { spider: [], reference: [] };
    this.capabilities = null;
    this.allowReconnect = false;
    this.reconnectAttempts = 0;
    this.manager = createBleManager({
      onState: (event) => this.onBleState(event),
      onSpiderMessage: (message) => this.onSpiderMessage(message),
      onSpiderCps: (sample) => this.onSpiderCps(sample),
      onReferenceSample: (sample) => this.onReferenceSample(sample)
    });
    this.refreshRows();
  },

  onReady() {
    this.drawPowerChart();
    this.drawCadenceChart();
  },

  onUnload() {
    this.allowReconnect = false;
    if (this.reconnectTimer) clearTimeout(this.reconnectTimer);
    this.stopDemoTimer();
    this.pendingControls.forEach((pending) => clearTimeout(pending.timer));
    this.pendingControls.clear();
    if (this.manager) {
      this.manager.disconnect("all");
      this.manager.destroy();
    }
  },

  switchTab(event) {
    const key = event.currentTarget.dataset.key;
    this.setData({ currentTab: key }, () => {
      if (key === "realtime") {
        this.drawPowerChart();
        this.drawCadenceChart();
      }
    });
  },

  onDeviceSearchInput(event) {
    this.setData({ deviceSearch: event.detail.value });
  },

  onCandidateField(event) {
    const field = event.currentTarget.dataset.field;
    this.setData({ [`candidate.${field}`]: event.detail.value });
  },

  onOffsetInput(event) {
    this.setData({ "comparison.offsetInput": event.detail.value });
  },

  onBleState(event) {
    if (event.kind === "spider" && event.status !== "connected") this.hasPrivateTelemetry = false;
    const stateText = event.status === "connected"
      ? `${event.kind === "reference" ? "参考设备" : "Spider"} 已连接`
      : event.status === "connecting" ? "正在连接…" : "连接已断开";
    const patch = { connectionState: stateText, statusMessage: event.detail || stateText };
    if (event.kind !== "reference" && event.status !== "connected") patch.runtimeDiagnostics = null;
    if (event.kind === "spider" && event.status === "lost") {
      patch.connected = false;
      if (this.allowReconnect) this.scheduleReconnect();
    }
    if (event.kind === "reference" && event.status === "lost") patch.referenceConnected = false;
    if (event.kind === "spider" && event.status === "connected" && this.data.source === "ble") {
      patch.connected = true;
      this.reconnectAttempts = 0;
    }
    this.setData(patch, () => this.refreshRows());
  },

  scheduleReconnect() {
    if (this.reconnectTimer || this.reconnectAttempts >= 3) return;
    this.reconnectAttempts += 1;
    this.reconnectTimer = setTimeout(async () => {
      this.reconnectTimer = null;
      try {
        await this.manager.reconnectSpider();
        this.setData({ connected: true, statusMessage: "Spider 已自动重连" }, () => this.refreshRows());
      } catch (_) {
        if (this.allowReconnect) this.scheduleReconnect();
      }
    }, 1500 * this.reconnectAttempts);
  },

  async scanDevice() {
    const result = await this.manager.scan(this.data.deviceSearch);
    if (!result.ok) {
      this.setData({ statusMessage: result.reason || "搜索失败" });
      wx.showToast({ title: "搜索失败", icon: "none" });
      return;
    }
    const device = result.devices[0];
    this.discoveredDevices = result.devices;
    this.setData({
      discoveredCount: result.devices.length,
      statusMessage: device ? `已选择 ${device.name || device.localName || device.deviceId}` : "未发现匹配设备",
      device: device ? { ...this.data.device, name: device.name || device.localName || DEFAULT_DEVICE_NAME, id: device.deviceId } : this.data.device
    }, () => this.refreshRows());
    wx.showToast({ title: device ? `发现 ${result.devices.length} 台` : "未发现设备", icon: "none" });
  },

  async connectDevice() {
    const selected = this.discoveredDevices?.find((device) => device.deviceId === this.data.device.id) ||
      (this.data.device.id !== "--" ? { deviceId: this.data.device.id, name: this.data.device.name } : null);
    if (!selected) {
      wx.showToast({ title: "请先搜索并选择 Spider", icon: "none" });
      return;
    }
    try {
      const link = await this.manager.connectSpider(selected);
      this.allowReconnect = true;
      this.stopDemoTimer();
      this.setData({
        connected: true,
        source: "ble",
        device: { ...this.data.device, name: link.name, id: link.deviceId },
        statusMessage: "已订阅 Spider 标准功率和诊断流"
      }, () => this.refreshRows());
    } catch (error) {
      this.setData({ connected: false, source: "idle", statusMessage: error.message }, () => this.refreshRows());
      wx.showToast({ title: "连接失败", icon: "none" });
    }
  },

  async connectReference() {
    const result = await this.manager.scan("");
    const candidate = (result.devices || []).find((device) => {
      const name = `${device.name || ""} ${device.localName || ""}`.toLowerCase();
      return device.deviceId !== this.data.device.id && (name.includes("srm") || name.includes("power"));
    });
    if (!candidate) {
      wx.showToast({ title: "未发现 SRM / 参考功率计", icon: "none" });
      return;
    }
    try {
      const link = await this.manager.connectReference(candidate);
      this.setData({
        referenceConnected: true,
        reference: { ...this.data.reference, name: link.name },
        statusMessage: "SRM / 参考功率计 CPS 已订阅"
      }, () => this.refreshRows());
    } catch (error) {
      this.setData({ referenceConnected: false, statusMessage: error.message }, () => this.refreshRows());
      wx.showToast({ title: "参考设备连接失败", icon: "none" });
    }
  },

  async disconnectDevice() {
    this.allowReconnect = false;
    if (this.reconnectTimer) clearTimeout(this.reconnectTimer);
    this.stopDemoTimer();
    await this.manager.disconnect("all");
    this.setData({
      connected: false,
      referenceConnected: false,
      source: "idle",
      connectionState: "未连接",
      statusMessage: "已断开所有 BLE 连接"
    }, () => this.refreshRows());
  },

  startDemo() {
    this.allowReconnect = false;
    this.manager.disconnect("all");
    this.setData({
      connected: true,
      referenceConnected: false,
      source: "demo",
      connectionState: "演示模式",
      statusMessage: "正在使用显式模拟数据；不会代表真实精度"
    }, () => {
      this.refreshRows();
      this.startDemoTimer();
    });
  },

  startDemoTimer() {
    this.stopDemoTimer();
    this.demoTimer = setInterval(() => {
      const telemetry = nextTelemetry(this.data.telemetry, true, false);
      this.applyTelemetry({ ...telemetry, flags: { calibrated: true, adcOnline: false } }, false);
    }, 600);
  },

  stopDemoTimer() {
    if (this.demoTimer) {
      clearInterval(this.demoTimer);
      this.demoTimer = null;
    }
  },

  onSpiderMessage(message) {
    if (message.kind === "runtime") {
      const patch = { runtimeDiagnostics: { ...message, receivedAt: Date.now() } };
      if (!message.batterySocValidated || !message.batteryReadingValid) patch["device.battery"] = "--";
      this.setData(patch, () => this.refreshRows());
      return;
    }
    if (message.kind === "cadenceSensor") {
      this.applyTelemetry(message, true);
      return;
    }
    if (message.kind === "capabilities") {
      this.capabilities = message;
      this.setData({
        device: {
          ...this.data.device,
          firmware: message.firmware,
          sampleRate: `${message.sampleRateHz} Hz（设备能力）`
        },
        statusMessage: `已协商 SPM V${message.protocolVersion}，${message.channelCount} 通道`
      }, () => this.refreshRows());
      return;
    }
    if (message.kind === "status" || message.kind === "legacy") {
      this.hasPrivateTelemetry = true;
      this.applyTelemetry(message, true);
      return;
    }
    if (message.kind === "channel") {
      const channels = [...this.data.channels];
      const name = `桥路 ${String.fromCharCode(65 + message.channel)}`;
      channels[message.channel] = {
        name,
        torque: format(message.torque, 2),
        percent: Math.min(100, Math.max(4, Math.round(Math.abs(message.torque) * 8))),
        tone: CHANNEL_TONES[message.channel % CHANNEL_TONES.length],
        detail: `${message.used ? "参与融合" : "未参与"} · 零点 σ ${format(message.zeroStddev, 1)} · 跨度 ${message.zeroSpan}`
      };
      this.setData({ channels }, () => this.refreshRows());
      return;
    }
    if (message.kind === "controlResponse") {
      this.setData({
        calibration: {
          ...this.data.calibration,
          sessionActive: message.candidateActive,
          transactionId: message.transactionId || "--",
          lastAck: message.lastAudit
            ? `${friendlyResult(message.result)} · 最近 MAE ${format(message.lastAudit.maePercent, 2)}%`
            : friendlyResult(message.result),
          auditCount: message.auditCount,
          zeroReady: message.opcode === CONTROL.START_ZERO && message.result === RESULT.OK
            ? true : this.data.calibration.zeroReady,
          referenceReady: message.opcode === CONTROL.SUBMIT_REFERENCE_RESULT && message.result === RESULT.OK
            ? true : this.data.calibration.referenceReady
        }
      }, () => this.refreshRows());
      const pending = this.pendingControls.get(message.sequence);
      if (pending) {
        clearTimeout(pending.timer);
        this.pendingControls.delete(message.sequence);
        message.result === RESULT.OK ? pending.resolve(message) : pending.reject(new Error(friendlyResult(message.result)));
      }
    }
  },

  onSpiderCps(sample) {
    if (this.capabilities || this.hasPrivateTelemetry) return;
    this.applyTelemetry({ power: sample.power, cadence: sample.cadence }, true);
  },

  onReferenceSample(sample) {
    const time = Date.now();
    const reference = {
      ...this.data.reference,
      power: Math.round(sample.power),
      cadence: Number.isFinite(sample.cadence) ? format(sample.cadence, 1) : this.data.reference.cadence
    };
    const liveDelta = Number.isFinite(this.data.telemetry.power) && Number.isFinite(sample.power)
      ? `${format(this.data.telemetry.power - sample.power, 0)} W` : "--";
    if (this.data.comparison.recording) this.sessionLog.reference.push({ time, power: sample.power, cadence: sample.cadence });
    this.setData({ reference, "comparison.liveDelta": liveDelta }, () => this.refreshRows());
  },

  applyTelemetry(message, shouldLog) {
    const previous = this.data.telemetry;
    // 踏频诊断不是新的功率帧；只有它可以沿用上一帧的功率有效性。
    const flags = message.flags || (message.kind === "cadenceSensor" ? previous.flags : {});
    const measurementInvalid = Boolean(flags.measurementInvalid);
    const hasFreshValidPower = !measurementInvalid && Number.isFinite(message.power);
    const power = hasFreshValidPower ? message.power : previous.power;
    const cadence = Number.isFinite(message.cadence) ? message.cadence : previous.cadence;
    const torque = Number.isFinite(message.torque) ? message.torque : previous.torque;
    const sensor = message.sensor
      ? { ...previous.sensor, ...message.sensor, gyroDps: { ...previous.sensor.gyroDps, ...message.sensor.gyroDps } }
      : { ...previous.sensor, moving: Boolean(flags.moving), lowConfidence: Boolean(flags.cadenceLowConfidence) };
    sensor.axisLabel = axisName(sensor.activeAxis);
    const cadenceAssessment = assessCadence(sensor, cadence, flags);
    const history = hasFreshValidPower
      ? [...(previous.history || []).slice(-(HISTORY_SIZE - 1)), Math.max(0, power)]
      : previous.history || [];
    const telemetry = {
      ...previous,
      tick: previous.tick + 1,
      power: Math.round(power),
      powerDisplay: measurementInvalid ? "--" : Math.round(power),
      powerAvg3s: Math.round(average(history.slice(-12))),
      cadence: Number(cadence.toFixed ? cadence.toFixed(1) : cadence),
      cadenceEventMs: cadence > 0 ? Math.round(60000 / cadence) : "--",
      cadenceHistory: [...(previous.cadenceHistory || []).slice(-(HISTORY_SIZE - 1)), cadence],
      cadenceQuality: cadenceAssessment.text,
      cadenceTone: cadenceAssessment.tone,
      torque: Number(torque.toFixed ? torque.toFixed(2) : torque),
      torquePeak: Number(Math.max(Number(previous.torquePeak) * 0.996 || 0, Math.abs(torque)).toFixed(2)),
      temperature: Number.isFinite(message.temperature) ? message.temperature : previous.temperature,
      rawAdc: Number.isFinite(message.rawAdc) ? message.rawAdc : previous.rawAdc,
      filteredAdc: Number.isFinite(message.filteredAdc) ? message.filteredAdc : previous.filteredAdc,
      zeroSigma: flags.zeroCapture ? "正在采集" : previous.zeroSigma,
      zeroSpan: flags.zeroCapture ? "正在采集" : previous.zeroSpan,
      channelBalance: Number.isFinite(message.usedChannels) && Number.isFinite(message.channelCount)
        ? `${message.usedChannels}/${message.channelCount}` : previous.channelBalance,
      adcSaturation: measurementInvalid ? "测量无效，已停发 CPS" : flags.channelSaturated ? "通道饱和" : flags.adcOnline ? "正常" : "硬件未就绪",
      tempDrift: flags.temperatureOnline ? `${format(message.temperature, 1)} °C` : "温度传感器未接入",
      measurementState: measurementInvalid ? "无效：不记录为 0 W" : "有效",
      flags,
      sensor,
      history
    };
    if (shouldLog && hasFreshValidPower && this.data.comparison.recording) {
      this.sessionLog.spider.push({ time: Date.now(), power, cadence, temperature: telemetry.temperature, flags: message.flagsValue });
    }
    this.setData({ telemetry }, () => {
      this.refreshRows();
      if (this.data.currentTab === "realtime") {
        this.drawPowerChart();
        this.drawCadenceChart();
      }
    });
  },

  async requestControl(opcode, args = [], timeout = CONTROL_TIMEOUT_MS) {
    if (this.data.source !== "ble") throw new Error("请先连接真实 Spider 设备");
    return new Promise((resolve, reject) => {
      let registeredSequence = null;
      this.manager.sendControl(opcode, args, (sequence) => {
        registeredSequence = sequence;
        const timer = setTimeout(() => {
          this.pendingControls.delete(sequence);
          reject(new Error("等待设备 ACK 超时"));
        }, timeout);
        this.pendingControls.set(sequence, { resolve, reject, timer });
      }).catch((error) => {
        if (registeredSequence !== null) {
          const pending = this.pendingControls.get(registeredSequence);
          if (pending) clearTimeout(pending.timer);
          this.pendingControls.delete(registeredSequence);
        }
        reject(error);
      });
    });
  },

  async ensureCandidate() {
    if (this.data.calibration.sessionActive) return;
    await this.requestControl(CONTROL.BEGIN_CANDIDATE);
    this.setData({
      "calibration.zeroReady": false,
      "calibration.referenceReady": false,
      "comparison.report": null,
      "comparison.reportText": "候选标定已开始；需要零点与 SRM 对标通过后才能提交"
    });
  },

  async beginCandidate() {
    try {
      await this.ensureCandidate();
      wx.showToast({ title: "候选标定已建立", icon: "success" });
    } catch (error) {
      wx.showToast({ title: error.message, icon: "none" });
    }
  },

  async sendCandidateParameters() {
    try {
      await this.ensureCandidate();
      const { channel, zero, scale, weight, zeroTemp, gainTemp, temperatureRef } = this.data.candidate;
      const index = Number(channel);
      if (!Number.isInteger(index) || index < 0) throw new Error("通道必须是从 0 开始的整数");
      if (zero !== "") await this.requestControl(CONTROL.SET_ZERO, [index, ...int32Bytes(zero)]);
      if (scale !== "") await this.requestControl(CONTROL.SET_SCALE, [index, ...floatBytes(scale)]);
      if (weight !== "") await this.requestControl(CONTROL.SET_WEIGHT, [index, ...floatBytes(weight)]);
      if (zeroTemp !== "" || gainTemp !== "") {
        await this.requestControl(CONTROL.SET_TEMPERATURE, [index, ...floatBytes(zeroTemp || 0), ...floatBytes(gainTemp || 0)]);
      }
      if (temperatureRef !== "") await this.requestControl(CONTROL.SET_TEMPERATURE_REFERENCE, floatBytes(temperatureRef));
      wx.showToast({ title: "候选参数已通过设备校验", icon: "success" });
    } catch (error) {
      wx.showToast({ title: error.message, icon: "none" });
    }
  },

  async zeroCalibration() {
    try {
      await this.ensureCandidate();
      this.setData({ "calibration.lastAck": "正在采集 128 个零点样本…" }, () => this.refreshRows());
      await this.requestControl(CONTROL.START_ZERO, [], 16000);
      wx.showToast({ title: "零点质量通过", icon: "success" });
    } catch (error) {
      wx.showToast({ title: error.message, icon: "none" });
    }
  },

  togglePrecision() {
    wx.showToast({
      title: this.capabilities ? `采样率由固件锁定为 ${this.capabilities.sampleRateHz} Hz` : "等待设备能力上报",
      icon: "none"
    });
  },

  async rollbackCandidate() {
    try {
      await this.requestControl(CONTROL.ROLLBACK_CANDIDATE);
      this.setData({ "calibration.zeroReady": false, "calibration.referenceReady": false });
      wx.showToast({ title: "候选标定已回滚", icon: "success" });
    } catch (error) {
      wx.showToast({ title: error.message, icon: "none" });
    }
  },

  startComparison() {
    if (!this.data.connected || !this.data.referenceConnected) {
      wx.showToast({ title: "请先同时连接 Spider 和 SRM / 参考功率计", icon: "none" });
      return;
    }
    this.sessionLog = { spider: [], reference: [] };
    this.setData({
      "comparison.recording": true,
      "comparison.samples": 0,
      "comparison.report": null,
      "comparison.reportText": "正在双设备记录；稳定区间会在结束后自动判定"
    });
  },

  finishComparison() {
    const manualOffset = this.data.comparison.offsetInput === "" ? null : Number(this.data.comparison.offsetInput);
    const report = compareSeries(this.sessionLog.spider, this.sessionLog.reference, manualOffset);
    const text = report.stableSegmentCount
      ? `${report.passed ? "通过" : "未通过"} · ${report.reason} · MAE ${format(report.maePercent, 2)}% · 偏差 ${format(report.biasPercent, 2)}% · RMSE ${format(report.rmsePercent, 2)}% · ${report.stableSegmentCount} 个稳定区间`
      : "没有足够的 10 秒稳定区间（150–1000 W、60–120 rpm、CV≤3%）";
    this.setData({
      "comparison.recording": false,
      "comparison.samples": this.sessionLog.spider.length + this.sessionLog.reference.length,
      "comparison.report": report,
      "comparison.reportText": text
    }, () => this.refreshRows());
  },

  async submitComparison() {
    const report = this.data.comparison.report;
    if (!report) {
      wx.showToast({ title: "请先结束对标记录或导入 CSV", icon: "none" });
      return;
    }
    try {
      await this.ensureCandidate();
      await this.requestControl(CONTROL.SUBMIT_REFERENCE_RESULT, [
        ...uint16Bytes(report.stableSegmentCount),
        ...floatBytes(report.maePercent),
        ...floatBytes(report.biasPercent),
        ...floatBytes(report.rmsePercent)
      ]);
      wx.showToast({ title: "SRM 对标结果已通过设备门控", icon: "success" });
    } catch (error) {
      wx.showToast({ title: error.message, icon: "none" });
    }
  },

  async commitCandidate() {
    try {
      await this.requestControl(CONTROL.COMMIT_CANDIDATE);
      this.setData({ "calibration.zeroReady": false, "calibration.referenceReady": false });
      wx.showToast({ title: "标定已原子保存", icon: "success" });
    } catch (error) {
      wx.showToast({ title: error.message, icon: "none" });
    }
  },

  importReferenceCsv() {
    if (typeof wx.chooseMessageFile !== "function") {
      wx.showToast({ title: "当前微信版本不支持 CSV 导入", icon: "none" });
      return;
    }
    wx.chooseMessageFile({
      count: 1,
      type: "file",
      extension: ["csv"],
      success: (result) => {
        const file = result.tempFiles?.[0];
        if (!file) return;
        wx.getFileSystemManager().readFile({
          filePath: file.path,
          encoding: "utf8",
          success: (read) => {
            try {
              const reference = parseCsv(read.data);
              const manualOffset = this.data.comparison.offsetInput === "" ? null : Number(this.data.comparison.offsetInput);
              const report = compareSeries(this.sessionLog.spider, reference, manualOffset);
              this.setData({
                "comparison.report": report,
                "comparison.reportText": `CSV 复核：${report.passed ? "通过" : "未通过"} · ${report.reason} · MAE ${format(report.maePercent, 2)}% · 偏差 ${format(report.biasPercent, 2)}% · RMSE ${format(report.rmsePercent, 2)}% · 自动偏移 ${report.offsetMs} ms`
              }, () => this.refreshRows());
            } catch (error) {
              wx.showToast({ title: error.message, icon: "none" });
            }
          },
          fail: () => wx.showToast({ title: "读取 CSV 失败", icon: "none" })
        });
      }
    });
  },

  exportSessionLog() {
    const rows = ["source,timestamp,power_w,cadence_rpm,temperature_c,flags"];
    this.sessionLog.spider.forEach((row) => rows.push(`spider,${row.time},${row.power},${row.cadence || ""},${row.temperature || ""},${row.flags || ""}`));
    this.sessionLog.reference.forEach((row) => rows.push(`reference,${row.time},${row.power},${row.cadence || ""},,`));
    const csv = rows.join("\n");
    if (typeof wx.setClipboardData === "function") {
      wx.setClipboardData({ data: csv, success: () => wx.showToast({ title: "CSV 已复制，可保存为文件", icon: "none" }) });
    }
  },

  refreshRows() {
    const { device, telemetry, connected, referenceConnected, comparison, calibration } = this.data;
    const flags = telemetry.flags || {};
    const sensor = telemetry.sensor || {};
    const axis = axisName(sensor.activeAxis);
    const sensorUsable = connected && sensor.online && sensor.calibrated &&
      sensor.sampleFresh && sensor.rotationAxisLearned;
    this.setData({
      axisBars: buildAxisBars(sensor),
      runtimeRows: buildRuntimeRows(this.data.runtimeDiagnostics, connected && this.data.source === "ble"),
      monitorRows: [
        { label: "协议状态", value: this.capabilities ? `SPM V${this.capabilities.protocolVersion}` : "兼容遥测" },
        { label: "原始 / 滤波 ADC", value: `${telemetry.rawAdc} / ${telemetry.filteredAdc}` },
        { label: "温度", value: `${telemetry.temperature} °C` },
        { label: "零点 σ / 峰峰", value: `${telemetry.zeroSigma} / ${telemetry.zeroSpan}` },
        { label: "融合通道", value: telemetry.channelBalance },
        { label: "实时 SRM 差值", value: comparison.liveDelta }
      ],
      deviceRows: [
        { label: "固件", value: device.firmware },
        { label: "设备标识", value: device.id },
        { label: "当前采样率", value: device.sampleRate },
        { label: "输出", value: device.outputMode },
        { label: "电池", value: device.battery === "--" ? "--" : `${device.battery}%` },
        { label: "候选标定", value: calibration.sessionActive ? `进行中 #${calibration.transactionId}` : "未启用" },
        { label: "标定审计", value: `${calibration.auditCount} 条` }
      ],
      diagnosticRows: [
        { label: "ADC", value: telemetry.adcSaturation, tone: flags.adcOnline && !flags.measurementInvalid ? "ok-text" : "warn-text" },
        { label: "测量有效性", value: telemetry.measurementState, tone: flags.measurementInvalid ? "warn-text" : "ok-text" },
        { label: "有效标定", value: flags.calibrated ? "是" : "否", tone: flags.calibrated ? "ok-text" : "warn-text" },
        { label: "候选会话", value: calibration.sessionActive ? "活动中" : "无" },
        { label: "零点质量", value: calibration.zeroReady ? "通过" : "待验证", tone: calibration.zeroReady ? "ok-text" : "warn-text" },
        { label: "SRM 对标", value: calibration.referenceReady ? "通过设备门控" : "待验证", tone: calibration.referenceReady ? "ok-text" : "warn-text" },
        { label: "参考连接", value: referenceConnected ? "已连接" : "未连接", tone: referenceConnected ? "ok-text" : "warn-text" },
        { label: "传感器温度", value: flags.temperatureOnline ? "在线" : "未接入（不宣称温补）", tone: flags.temperatureOnline ? "ok-text" : "warn-text" },
        { label: "踏频可信度", value: telemetry.cadenceQuality, tone: telemetry.cadenceTone === "good-badge" ? "ok-text" : "warn-text" },
        { label: "采样调度", value: flags.samplingOverrun ? "发生超时" : "正常", tone: flags.samplingOverrun ? "warn-text" : "ok-text" },
        { label: "校准 ACK", value: calibration.lastAck },
        { label: "整体状态", value: connected && flags.adcOnline && flags.calibrated && !flags.measurementInvalid ? "可用" : "安全限制中", tone: connected && flags.adcOnline && flags.calibrated && !flags.measurementInvalid ? "ok-text" : "warn-text" }
      ],
      sensorRows: [
        { label: "MPU 状态", value: sensor.online ? "在线" : "离线", tone: sensor.online ? "ok-text" : "warn-text" },
        { label: "零偏校准", value: sensor.calibrated ? "完成" : "请保持静止", tone: sensor.calibrated ? "ok-text" : "warn-text" },
        { label: "旋转轴学习", value: sensor.rotationAxisLearned ? "完成" : "请稳定转动", tone: sensor.rotationAxisLearned ? "ok-text" : "warn-text" },
        { label: "采样新鲜度", value: sensor.sampleFresh ? `${sensor.sampleAgeMs} ms` : "超时 / 无数据", tone: sensor.sampleFresh ? "ok-text" : "warn-text" },
        { label: "当前主轴", value: `${axis} 轴 · ${format(sensor.gyroDps?.[axis.toLowerCase()], 1)} °/s` },
        { label: "三轴角速度", value: `${format(sensor.gyroDps?.x, 1)} / ${format(sensor.gyroDps?.y, 1)} / ${format(sensor.gyroDps?.z, 1)} °/s` },
        { label: "陀螺仪零偏", value: `${format(sensor.gyroBiasDps, 2)} °/s` },
        { label: "角度修正", value: !sensor.sampleFresh ? "无新鲜数据" : sensor.accelFusionActive ? "重力融合" : "陀螺仪跟踪" },
        { label: "相对相位", value: sensor.sampleFresh && sensor.rotationAxisLearned && !sensor.shock && Number.isFinite(sensor.angleDeg) ? `${format(sensor.angleDeg, 1)} °` : "--" },
        { label: "IMU 实测速率", value: sensor.sampleFresh && sensor.observedRateHz > 0 ? `${format(sensor.observedRateHz, 1)} Hz` : "--" },
        { label: "IMU 漏调度累计", value: Number.isFinite(sensor.missedImuSlots) ? `${sensor.missedImuSlots}` : "--", tone: sensor.missedImuSlots > 0 ? "warn-text" : "" },
        { label: "振动强度", value: `${format(sensor.vibrationG, 3)} g`, tone: sensor.vibrationG < 0.1 ? "ok-text" : "warn-text" },
        { label: "冲击检测", value: sensor.shock ? "检测到冲击" : "正常", tone: sensor.shock ? "warn-text" : "ok-text" },
        { label: "累计曲柄圈数", value: Number.isFinite(sensor.revolutions) ? `${sensor.revolutions}` : "--" },
        { label: "踏频链路", value: sensorUsable ? "可用" : "等待恢复", tone: sensorUsable ? "ok-text" : "warn-text" }
      ]
    });
  },

  drawPowerChart() {
    const history = this.data.telemetry.history || [];
    const ctx = wx.createCanvasContext("powerChart", this);
    const width = 320;
    const height = 128;
    const max = Math.max(320, ...history);
    ctx.clearRect(0, 0, width, height);
    ctx.setStrokeStyle("rgba(104, 115, 134, 0.16)");
    ctx.setLineWidth(1);
    for (let index = 1; index < 4; index += 1) {
      const y = (height / 4) * index;
      ctx.beginPath();
      ctx.moveTo(0, y);
      ctx.lineTo(width, y);
      ctx.stroke();
    }
    ctx.beginPath();
    history.forEach((value, index) => {
      const x = history.length <= 1 ? 0 : (index / (history.length - 1)) * width;
      const y = height - (value / max) * (height - 18) - 8;
      index === 0 ? ctx.moveTo(x, y) : ctx.lineTo(x, y);
    });
    ctx.setStrokeStyle("#0a84ff");
    ctx.setLineWidth(3);
    ctx.stroke();
    ctx.draw();
  },

  drawCadenceChart() {
    const history = this.data.telemetry.cadenceHistory || [];
    const ctx = wx.createCanvasContext("cadenceChart", this);
    const width = 320;
    const height = 112;
    const max = Math.max(120, ...history);
    ctx.clearRect(0, 0, width, height);
    ctx.setStrokeStyle("rgba(104, 115, 134, 0.15)");
    ctx.setLineWidth(1);
    [40, 80, 120].forEach((rpm) => {
      const y = height - (rpm / max) * (height - 12) - 6;
      ctx.beginPath();
      ctx.moveTo(0, y);
      ctx.lineTo(width, y);
      ctx.stroke();
    });
    ctx.beginPath();
    history.forEach((value, index) => {
      const x = history.length <= 1 ? 0 : (index / (history.length - 1)) * width;
      const y = height - (value / max) * (height - 12) - 6;
      index === 0 ? ctx.moveTo(x, y) : ctx.lineTo(x, y);
    });
    ctx.setStrokeStyle("#00a7a7");
    ctx.setLineWidth(3);
    ctx.stroke();
    ctx.draw();
  }
});
