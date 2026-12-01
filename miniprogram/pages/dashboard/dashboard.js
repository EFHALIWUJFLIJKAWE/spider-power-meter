const { createInitialTelemetry, nextTelemetry } = require("../../utils/telemetry");
const { DEFAULT_DEVICE_NAME, openBluetoothAdapter, startDiscovery } = require("../../utils/ble");

const tabs = [
  { key: "realtime", label: "实时", icon: "⌁" },
  { key: "device", label: "设备", icon: "◎" },
  { key: "calibration", label: "校准", icon: "≋" },
  { key: "diagnostics", label: "诊断", icon: "◌" }
];

Page({
  data: {
    tabs,
    currentTab: "realtime",
    connected: false,
    precisionMode: false,
    engineeringMode: false,
    deviceSearch: DEFAULT_DEVICE_NAME,
    slopeInput: "",
    trimInput: "",
    device: {
      name: DEFAULT_DEVICE_NAME,
      id: "SPM-042-BCD110",
      firmware: "0.1.0 / 最新 3.2",
      battery: 86,
      activated: "已激活",
      outputMode: "圈均输出",
      warranty: "365 天",
      sampleRate: "80 Hz",
      temperatureRef: "25.0 °C",
      slope: "0.01042 Nm/count"
    },
    telemetry: createInitialTelemetry(),
    monitorRows: [],
    deviceRows: [],
    diagnosticRows: [],
    channels: [
      { name: "桥路 A", torque: "5.8", percent: 74, tone: "orange" },
      { name: "桥路 B", torque: "5.5", percent: 69, tone: "teal" },
      { name: "桥路 C", torque: "5.6", percent: 71, tone: "green" },
      { name: "桥路 D", torque: "5.4", percent: 67, tone: "red" }
    ]
  },

  onLoad() {
    this.refreshRows();
  },

  onReady() {
    this.drawPowerChart();
    this.startTelemetryTimer();
  },

  onUnload() {
    this.stopTelemetryTimer();
  },

  switchTab(event) {
    const key = event.currentTarget.dataset.key;
    this.setData({ currentTab: key }, () => {
      if (key === "realtime") {
        this.drawPowerChart();
      }
    });
  },

  onDeviceSearchInput(event) {
    this.setData({ deviceSearch: event.detail.value });
  },

  onSlopeInput(event) {
    this.setData({ slopeInput: event.detail.value });
  },

  onTrimInput(event) {
    this.setData({ trimInput: event.detail.value });
  },

  async scanDevice() {
    // 搜索阶段只做蓝牙适配器初始化和设备发现；真正连接、服务发现和订阅通知
    // 后续应继续封装在 utils/ble.js，避免页面脚本变成底层 BLE 状态机。
    const adapter = await openBluetoothAdapter();
    const discovery = await startDiscovery();
    const firstDevice = discovery.devices && discovery.devices[0];

    if (firstDevice) {
      this.setData({
        device: {
          ...this.data.device,
          name: firstDevice.name || firstDevice.localName || DEFAULT_DEVICE_NAME,
          id: firstDevice.deviceId || this.data.device.id
        }
      });
    }

    wx.showToast({
      title: adapter.ok && discovery.ok ? "已搜索设备" : "模拟设备",
      icon: "none"
    });

    this.refreshRows();
  },

  connectDevice() {
    // 目前连接按钮进入模拟已连接状态。接入硬件后，这里应等待 BLE 连接成功、
    // 服务和特征值确认完成，再把 connected 置为 true。
    this.setData({
      connected: true,
      device: {
        ...this.data.device,
        sampleRate: this.data.precisionMode ? "160 Hz" : "80 Hz"
      }
    }, () => {
      this.refreshRows();
      wx.showToast({ title: "设备已连接", icon: "success" });
    });
  },

  disconnectDevice() {
    this.setData({ connected: false }, () => {
      this.refreshRows();
      wx.showToast({ title: "已断开", icon: "none" });
    });
  },

  togglePrecision() {
    const precisionMode = !this.data.precisionMode;

    // 高精度采样会提升 ADC 采样率和滤波更新频率，真实固件里要同步检查功耗预算。
    this.setData({
      precisionMode,
      device: {
        ...this.data.device,
        sampleRate: precisionMode ? "160 Hz" : "80 Hz"
      }
    }, () => {
      this.refreshRows();
      wx.showToast({
        title: precisionMode ? "高精度已开启" : "高精度已关闭",
        icon: "none"
      });
    });
  },

  toggleEngineeringMode() {
    const engineeringMode = !this.data.engineeringMode;

    this.setData({
      engineeringMode,
      device: {
        ...this.data.device,
        outputMode: engineeringMode ? "秒均输出" : "圈均输出"
      }
    }, () => {
      this.refreshRows();
    });
  },

  sendSlope() {
    if (!this.data.slopeInput) {
      wx.showToast({ title: "请输入斜率", icon: "none" });
      return;
    }

    this.setData({
      device: {
        ...this.data.device,
        slope: `${this.data.slopeInput} raw`
      }
    }, () => {
      this.refreshRows();
      wx.showToast({ title: "斜率已发送", icon: "success" });
    });
  },

  applyTrim() {
    wx.showToast({
      title: this.data.trimInput ? "微调已应用" : "请输入微调值",
      icon: "none"
    });
  },

  zeroCalibration() {
    // 零点校准必须在静止、无载荷、温度稳定时执行。这里先重置诊断展示，
    // 真机版本需要等待固件返回校准结果和零点稳定性指标。
    this.setData({
      telemetry: {
        ...this.data.telemetry,
        zeroSigma: "16 count",
        zeroSpan: "72 count",
        torquePeak: 0
      }
    }, () => {
      this.refreshRows();
      wx.showToast({ title: "零点完成", icon: "success" });
    });
  },

  accelCalibration() {
    wx.showToast({ title: "加速度计校准完成", icon: "success" });
  },

  startTelemetryTimer() {
    this.stopTelemetryTimer();
    this.telemetryTimer = setInterval(() => {
      const telemetry = nextTelemetry(
        this.data.telemetry,
        this.data.connected,
        this.data.precisionMode
      );
      this.setData({ telemetry }, () => {
        this.refreshRows();
        if (this.data.currentTab === "realtime") {
          this.drawPowerChart();
        }
      });
    }, 600);
  },

  stopTelemetryTimer() {
    if (this.telemetryTimer) {
      clearInterval(this.telemetryTimer);
      this.telemetryTimer = null;
    }
  },

  refreshRows() {
    const { device, telemetry, connected } = this.data;

    // WXML 只渲染数组，不在模板里拼复杂文案；这样以后做多语言或接真实数据更稳。
    this.setData({
      monitorRows: [
        { label: "FILT - 偏移", value: telemetry.zeroSpan },
        { label: "扭矩最小 / 最大", value: `0 / ${telemetry.torquePeak} Nm` },
        { label: "温度", value: `${telemetry.temperature} °C` },
        { label: "原始 ADC 值", value: telemetry.rawAdc },
        { label: "滤波 ADC 值", value: telemetry.filteredAdc },
        { label: "陀螺仪原始值", value: telemetry.inclinometer },
        { label: "加速度计值", value: telemetry.acceleration }
      ],
      deviceRows: [
        { label: "固件版本", value: device.firmware },
        { label: "设备编号", value: device.id },
        { label: "激活状态", value: device.activated, tone: "ok-text" },
        { label: "电池电量", value: `${device.battery}%` },
        { label: "输出模式", value: device.outputMode },
        { label: "当前采样率", value: device.sampleRate },
        { label: "温补参考点", value: device.temperatureRef },
        { label: "斜率", value: device.slope },
        { label: "剩余保修", value: device.warranty }
      ],
      diagnosticRows: [
        { label: "诊断结果", value: connected ? "正常" : "等待连接", tone: connected ? "ok-text" : "warn-text" },
        { label: "零点稳定性", value: telemetry.zeroSigma },
        { label: "零点峰峰值", value: telemetry.zeroSpan },
        { label: "ADC 饱和", value: telemetry.adcSaturation },
        { label: "温度漂移", value: telemetry.tempDrift },
        { label: "通道一致性", value: telemetry.channelBalance }
      ]
    });
  },

  drawPowerChart() {
    // 使用微信小程序传统 canvas API 绘制轻量波形，避免引入图表库拖慢调试台启动。
    const history = this.data.telemetry.history || [];
    const ctx = wx.createCanvasContext("powerChart", this);
    const width = 320;
    const height = 128;
    const max = Math.max(320, ...history);

    ctx.clearRect(0, 0, width, height);
    ctx.setStrokeStyle("rgba(104, 115, 134, 0.16)");
    ctx.setLineWidth(1);

    for (let i = 1; i < 4; i += 1) {
      const y = (height / 4) * i;
      ctx.beginPath();
      ctx.moveTo(0, y);
      ctx.lineTo(width, y);
      ctx.stroke();
    }

    ctx.beginPath();
    history.forEach((value, index) => {
      const x = history.length <= 1 ? 0 : (index / (history.length - 1)) * width;
      const y = height - (value / max) * (height - 18) - 8;

      if (index === 0) {
        ctx.moveTo(x, y);
      } else {
        ctx.lineTo(x, y);
      }
    });

    ctx.setStrokeStyle("#0a84ff");
    ctx.setLineWidth(3);
    ctx.stroke();
    ctx.draw();
  }
});
