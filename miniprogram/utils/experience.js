const { createRideRecorder, summary, rideCsv } = require("./ride");
const { DEFAULTS, loadPreferences, savePreferences } = require("./preferences");
const { featureRows } = require("./features");
const { springProgress, displayAverage } = require("./motion");

const initialExperience = {
  preferences: { ...DEFAULTS }, theme: "light", themeLabels: ["跟随系统", "浅色", "深色"], themeIndex: 0,
  sheet: "", sheetClosing: false, scanning: false, scanKind: "spider", scanResults: [], navIndex: 0,
  viewTitle: "仪表", displayPower: "--", powerWindows: [{ value: 0, label: "即时" }, { value: 3, label: "3 秒" }, { value: 10, label: "10 秒" }],
  chartWidth: 320, powerCeiling: 320, ride: summary(null), records: [], selectedRide: null,
  zeroBusy: false, zeroStatus: "等待校准", zeroHistory: [], featureRows: [],
  phaseText: "--", phasePairs: 0, dataAge: "--", batteryText: "--", voltageText: "--"
};

function toast(error) { wx.showToast({ title: error?.message || String(error), icon: "none" }); }
function confirm(title, content) {
  return new Promise((resolve) => wx.showModal({ title, content, confirmText: "确认", success: (r) => resolve(r.confirm), fail: () => resolve(false) }));
}

const experienceMethods = {
  initializeExperience() {
    this.recorder = createRideRecorder(wx);
    this.powerSamples = [];
    this.phaseSamples = [];
    this.rawChannels = [];
    this.lastPowerAt = 0;
    this.lastSensorAt = 0;
    const preferences = loadPreferences(wx);
    let zeroHistory = [];
    try { const stored = wx.getStorageSync("spm.zeroHistory.v1"); if (Array.isArray(stored)) zeroHistory = stored.slice(0, 10); } catch (_) { /* 可选历史 */ }
    let info = {};
    try { info = wx.getWindowInfo ? wx.getWindowInfo() : wx.getSystemInfoSync(); } catch (_) { /* 兼容旧微信 */ }
    this.setData({ preferences, zeroHistory, themeIndex: ["system", "light", "dark"].indexOf(preferences.theme),
      chartWidth: Math.max(220, Math.min(700, (info.windowWidth || 375) - 40)) });
    this.themeListener = () => this.applyTheme();
    if (typeof wx.onThemeChange === "function") wx.onThemeChange(this.themeListener);
    this.applyTheme();
    this.refreshExperience();
    this.experienceTimer = setInterval(() => this.refreshExperience(), 1000);
  },

  applyTheme() {
    let systemTheme = "light";
    try { systemTheme = (wx.getAppBaseInfo ? wx.getAppBaseInfo() : wx.getSystemInfoSync()).theme || "light"; } catch (_) { /* 默认浅色 */ }
    const theme = this.data.preferences.theme === "system" ? systemTheme : this.data.preferences.theme;
    this.setData({ theme });
    wx.setNavigationBarColor?.({ frontColor: theme === "dark" ? "#ffffff" : "#000000", backgroundColor: theme === "dark" ? "#141517" : "#f7f8fa" });
    wx.setBackgroundColor?.({ backgroundColor: theme === "dark" ? "#141517" : "#f7f8fa" });
    this.drawPowerChart?.();
    this.drawCadenceChart?.();
  },

  disposeExperience() {
    clearInterval(this.experienceTimer);
    clearInterval(this.powerMotionTimer);
    clearTimeout(this.sheetTimer);
    if (this.themeListener) wx.offThemeChange?.(this.themeListener);
    try { this.recorder?.pause(); } catch (error) { toast(error); }
  },

  refreshExperience() {
    const now = Date.now();
    const stale = this.data.source === "ble" && this.lastPowerAt && now - this.lastPowerAt > 2500;
    if (stale && this.data.telemetry.powerDisplay !== "--") this.invalidateLiveData("功率遥测超时");
    if (this.lastReferenceAt && now - this.lastReferenceAt > 2500) this.setData({ "reference.power": "--", "reference.cadence": "--", "comparison.liveDelta": "--" });
    if (this.data.source === "ble" && this.lastSensorAt && now - this.lastSensorAt > 2000 && this.data.telemetry.sensor.sampleFresh) {
      this.setData({ "telemetry.sensor.sampleFresh": false, "telemetry.cadenceQuality": "传感器遥测超时" });
      this.refreshRows();
    }
    this.setData({
      ride: this.recorder?.getSummary() || summary(null),
      records: (this.recorder?.records || []).map((r) => ({ id: r.id, date: new Date(r.startedAt).toLocaleString(),
        source: r.source === "demo" ? "演示" : "真实 BLE", ...r.stats })),
      featureRows: featureRows(this.capabilities, this.manager?.state.spider, this.data.source === "ble" && this.data.connected),
      dataAge: this.lastPowerAt ? `${Math.floor((now - this.lastPowerAt) / 1000)} 秒` : "--",
      batteryText: this.data.source === "ble" && this.data.connected && this.data.device.battery !== "--" ? `${this.data.device.battery}%` : "--",
      voltageText: this.data.source === "ble" && this.data.connected && Number.isFinite(this.data.telemetry.batteryVoltage) ? `${this.data.telemetry.batteryVoltage.toFixed(2)} V` : "--"
    });
  },

  invalidateLiveData(reason) {
    clearInterval(this.powerMotionTimer);
    this.powerSamples = [];
    this.phaseSamples = [];
    this.recorder?.invalidate();
    this.setData({ displayPower: "--", phaseText: "--", phasePairs: 0,
      "telemetry.powerDisplay": "--", "telemetry.measurementState": reason,
      "telemetry.flags.measurementInvalid": true });
  },

  consumeExperience(message, validPower) {
    const now = Date.now();
    if (message.sensor) this.lastSensorAt = now;
    if (Number.isFinite(message.power)) {
      if (!validPower) { this.invalidateLiveData("设备报告测量无效"); return; }
      this.lastPowerAt = now;
      this.powerSamples = (this.powerSamples || []).filter((s) => now - s.time <= 10000);
      this.powerSamples.push({ time: now, power: message.power });
      const target = displayAverage(this.powerSamples, now, this.data.preferences.powerWindow);
      this.animatePower(target);
      // 相位图必须来自同一状态帧内的角度与扭矩，不能拼接上一个 IMU 帧冒充同步采样。
      const sensor = message.sensor;
      const phaseValid = sensor?.sampleFresh && sensor.rotationAxisLearned && !sensor.shock && Number.isFinite(sensor.angleDeg) && Number.isFinite(message.torque);
      if (phaseValid) {
        this.phaseSamples.push({ angle: sensor.angleDeg, torque: message.torque });
        this.phaseSamples = this.phaseSamples.slice(-180);
      }
      this.setData({ phaseText: phaseValid ? `${sensor.angleDeg.toFixed(1)}°` : "--", phasePairs: this.phaseSamples.length,
        powerCeiling: Math.ceil(Math.max(320, ...this.data.telemetry.history) / 100) * 100 });
      try {
        this.recorder?.add({ time: now, power: message.power, cadence: message.cadence, torque: message.torque,
          temperature: this.data.telemetry.flags.temperatureOnline || this.data.source === "demo" ? message.temperature : null,
          angle: phaseValid ? sensor.angleDeg : null }, !this.data.calibration.sessionActive);
      } catch (error) { toast(error); }
    }
    if (this.data.currentTab === "realtime") this.drawPhaseChart();
  },

  animatePower(target) {
    clearInterval(this.powerMotionTimer);
    if (!Number.isFinite(target)) { this.setData({ displayPower: "--" }); return; }
    const previous = Number(this.data.displayPower);
    if (this.data.preferences.reduceMotion || !Number.isFinite(previous) || this.data.currentTab !== "realtime") {
      this.setData({ displayPower: Math.round(target) }); return;
    }
    const started = Date.now();
    this.powerMotionTimer = setInterval(() => {
      const elapsed = Date.now() - started;
      const value = Math.max(0, previous + (target - previous) * springProgress(elapsed));
      this.setData({ displayPower: Math.round(elapsed >= 420 ? target : value) });
      if (elapsed >= 420) clearInterval(this.powerMotionTimer);
    }, 50);
  },

  feedback() {
    if (this.data.preferences.haptics) wx.vibrateShort?.({ type: "light", fail() {} });
  },

  openSheet(event) {
    clearTimeout(this.sheetTimer);
    this.feedback();
    this.setData({ sheet: typeof event === "string" ? event : event.currentTarget.dataset.sheet, sheetClosing: false });
  },
  closeSheet() {
    if (this.data.zeroBusy) return;
    if (this.data.preferences.reduceMotion) { this.setData({ sheet: "", sheetClosing: false }); return; }
    this.setData({ sheetClosing: true });
    this.sheetTimer = setTimeout(() => this.setData({ sheet: "", sheetClosing: false }), 180);
  },
  noop() {},
  onSheetTouchStart(event) { this.sheetTouchY = event.touches[0]?.clientY; },
  onSheetTouchEnd(event) {
    if (Number.isFinite(this.sheetTouchY) && event.changedTouches[0]?.clientY - this.sheetTouchY > 70) this.closeSheet();
  },

  async chooseDevice(event) {
    if (this.connectingSelection) return;
    const selected = this.discoveredDevices?.find((d) => d.deviceId === event.currentTarget.dataset.id);
    if (!selected) return;
    if (this.data.zeroBusy || this.data.calibration.sessionActive) { toast("请先结束当前校准"); return; }
    this.connectingSelection = true;
    if (this.data.scanKind === "reference") {
      try {
        const link = await this.manager.connectReference(selected);
        this.setData({ referenceConnected: true, reference: { name: link.name, power: "--", cadence: "--" }, statusMessage: "参考功率计已连接" });
        this.closeSheet();
      } catch (error) { toast(error); }
      this.connectingSelection = false;
      return;
    }
    this.setData({ device: { ...this.data.device, name: selected.name || selected.localName || "Spider Power Meter", id: selected.deviceId } });
    await this.connectDevice();
    this.connectingSelection = false;
    if (this.data.connected) this.closeSheet();
  },

  onPowerWindow(event) {
    const value = Number(event.currentTarget.dataset.value);
    if (![0, 3, 10].includes(value)) return;
    this.updatePreference("powerWindow", value);
    if (this.data.telemetry.powerDisplay !== "--") this.animatePower(displayAverage(this.powerSamples, Date.now(), value));
  },
  onPreference(event) { this.updatePreference(event.currentTarget.dataset.field, event.detail.value); },
  onThemePicker(event) { this.updatePreference("theme", ["system", "light", "dark"][Number(event.detail.value)] || "system"); },
  updatePreference(field, value) {
    if (!(field in DEFAULTS)) return;
    const preferences = { ...this.data.preferences, [field]: value };
    try { savePreferences(wx, preferences); } catch (error) { toast(error); return; }
    this.setData({ preferences, themeIndex: ["system", "light", "dark"].indexOf(preferences.theme) });
    if (field === "theme") this.applyTheme();
    if (field === "reconnect") {
      this.allowReconnect = value && this.data.source === "ble";
      if (!value) { clearTimeout(this.reconnectTimer); this.reconnectTimer = null; }
    }
    if (field === "reduceMotion" && value) {
      clearInterval(this.powerMotionTimer);
      if (this.data.telemetry.powerDisplay !== "--") this.animatePower(displayAverage(this.powerSamples, Date.now(), preferences.powerWindow));
    }
    this.feedback();
  },

  async dailyZero() {
    if (this.data.zeroBusy) return;
    if (this.data.source !== "ble" || !this.data.connected) { toast("请连接真实设备"); return; }
    if (this.data.calibration.sessionActive || this.pendingControls.size) { toast("请先结束工程候选标定"); return; }
    if (this.data.telemetry.sensor.moving || this.data.telemetry.cadence > 0) { toast("曲柄必须静止且无负载"); return; }
    if (!await confirm("日常归零", "确认曲柄静止、脚已离开踏板，没有外力加载？")) return;
    this.setData({ zeroBusy: true, zeroStatus: "正在采集，等待设备确认…" });
    try {
      await this.manager.zeroOffset();
      const entry = { time: new Date().toLocaleString(), device: this.data.device.id, firmware: this.data.device.firmware, result: "设备确认成功" };
      const zeroHistory = [entry, ...this.data.zeroHistory].slice(0, 10);
      this.setData({ zeroStatus: "设备确认：归零成功", zeroHistory });
      try { wx.setStorageSync("spm.zeroHistory.v1", zeroHistory); } catch (_) { toast("归零已确认，但手机历史保存失败"); }
      this.feedback();
    } catch (error) { this.setData({ zeroStatus: error.message }); }
    finally { this.setData({ zeroBusy: false }); }
  },

  startRide() {
    if (!this.data.connected || !["ble", "demo"].includes(this.data.source)) { toast("请先连接设备或进入演示"); return; }
    if (this.data.calibration.sessionActive || this.data.zeroBusy) { toast("请先结束校准"); return; }
    try { this.recorder.start(this.data.source, { id: this.data.source === "demo" ? "demo" : this.data.device.id, name: this.data.device.name, firmware: this.data.device.firmware }); this.refreshExperience(); this.feedback(); }
    catch (error) { toast(error); }
  },
  pauseRide() {
    try {
      if (this.recorder.active?.state === "recording") this.recorder.pause();
      else if (this.data.connected) this.recorder.resume(this.data.source, this.data.source === "demo" ? "demo" : this.data.device.id);
      else throw new Error("请先恢复设备连接");
      this.refreshExperience(); this.feedback();
    } catch (error) { toast(error); }
  },
  async finishRide() {
    if (!await confirm("结束记录", "将记录保存到本机？")) return;
    try { this.recorder.finish(); this.refreshExperience(); this.feedback(); } catch (error) { toast(error); }
  },
  showRide(event) {
    const record = this.recorder.records.find((r) => r.id === event.currentTarget.dataset.id);
    if (!record) return;
    this.setData({ selectedRide: { ...record.stats, id: record.id, date: new Date(record.startedAt).toLocaleString(), sourceLabel: record.source === "demo" ? "演示数据" : "真实 BLE" } });
    this.openSheet("ride");
  },
  async deleteRide() {
    const id = this.data.selectedRide?.id;
    if (!id || !await confirm("删除记录", "删除后不可恢复。是否已完成导出？")) return;
    try { this.recorder.remove(id); this.refreshExperience(); this.closeSheet(); } catch (error) { toast(error); }
  },
  exportRide() {
    const record = this.recorder.records.find((r) => r.id === this.data.selectedRide?.id);
    if (record) this.shareTextFile(`spider-ride-${record.id}.csv`, rideCsv(record));
  },
  exportDiagnostics() {
    const report = { schema: "spm.diagnostics.v1", exportedAt: new Date().toISOString(), source: this.data.source,
      connected: this.data.connected, lastPowerAgeMs: this.lastPowerAt ? Date.now() - this.lastPowerAt : null,
      device: this.data.device, capabilities: this.capabilities, telemetry: this.data.telemetry,
      channels: this.rawChannels, runtimeDiagnostics: this.data.runtimeDiagnostics,
      calibration: this.data.calibration, zeroHistory: this.data.zeroHistory,
      comparison: this.data.comparison.report, features: this.data.featureRows };
    this.shareTextFile(`spider-diagnostics-${Date.now()}.json`, JSON.stringify(report, null, 2));
  },
  shareTextFile(name, text) {
    if (!wx.getFileSystemManager || !wx.env?.USER_DATA_PATH) { toast("当前环境不支持文件导出"); return; }
    const path = `${wx.env.USER_DATA_PATH}/${name}`;
    const fs = wx.getFileSystemManager();
    fs.writeFile({ filePath: path, data: text, encoding: "utf8", success: () => {
      if (typeof wx.shareFileMessage === "function") wx.shareFileMessage({ filePath: path, fileName: name,
        fail: (error) => toast(error.errMsg || "文件已保存；分享取消或失败") });
      else wx.setClipboardData?.({ data: text, success: () => toast("文件已保存；内容已复制") });
    }, fail: (error) => toast(error.errMsg || "导出写入失败") });
  },

  drawPhaseChart() {
    if (!wx.createCanvasContext || this.data.currentTab !== "realtime") return;
    const ctx = wx.createCanvasContext("phaseChart", this);
    const width = this.data.chartWidth;
    const height = 116;
    const points = this.phaseSamples || [];
    ctx.clearRect(0, 0, width, height);
    ctx.setStrokeStyle(this.data.theme === "dark" ? "#393c42" : "#e1e4e9"); ctx.setLineWidth(1);
    [0, 90, 180, 270, 360].forEach((a) => { ctx.beginPath(); ctx.moveTo(a / 360 * width, 0); ctx.lineTo(a / 360 * width, height); ctx.stroke(); });
    const max = Math.max(30, ...points.map((p) => Math.abs(p.torque)));
    ctx.setFillStyle("#e06b38");
    points.forEach((p) => { ctx.beginPath(); ctx.arc(p.angle / 360 * width, height / 2 - p.torque / max * (height / 2 - 5), 2, 0, 2 * Math.PI); ctx.fill(); });
    ctx.draw();
  }
};

module.exports = { initialExperience, experienceMethods };
