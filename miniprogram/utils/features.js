// SRM PM9 功能对照只描述本设备真实能力，绝不发送 SRM 私有操作码给 Spider。
function featureRows(capabilities, link = {}, connected = false) {
  link = link || {};
  const flags = capabilities?.features || 0;
  const ready = (condition, available = "已接入") => connected ? (condition ? available : "固件未提供") : "等待设备";
  return [
    { label: "实时功率 / 踏频 / 扭矩", value: ready(link.telemetry || link.cpsMeasurement), icon: "activity" },
    { label: "电量 / 电压 / 温度", value: ready(link.battery, "电量可读；其余看遥测"), icon: "battery" },
    { label: "日常零点校准", value: ready(link.cpsControl), icon: "crosshair" },
    { label: "灵敏度 / 温漂系数", value: ready(flags & 2, "候选标定 + 对标门控"), icon: "sliders" },
    { label: "无磁铁踏频", value: ready(link.cadenceDiagnostics, "MPU6050"), icon: "rotate" },
    { label: "扭矩 / 相对相位图", value: ready(link.diagnostics, "低速遥测观察"), icon: "chart" },
    { label: "手机骑行记录 / CSV", value: "已接入 · 本机保存", icon: "history" },
    { label: "参考功率计对标", value: "已接入 · BLE CPS", icon: "compare" },
    { label: "设备诊断 / 报告导出", value: ready(flags & 1), icon: "stethoscope" },
    { label: "绝对角度 / 上死点校准", value: "未提供绝对角度基准", icon: "crosshair" },
    { label: "左右平衡 / 踩踏平顺性", value: "缺少可验证的测量链路", icon: "compare" },
    { label: "设备端记录 / FIT / 存储格式化", value: "固件未提供", icon: "history" },
    { label: "心率 / 速度 / 核心温度配对", value: "固件未提供", icon: "bluetooth" },
    { label: "RTC 同步 / 寿命计时", value: "固件未提供", icon: "clock" },
    { label: "待机时长 / 重启控制", value: "固件未提供", icon: "power" },
    { label: "无线固件升级", value: "未接入安全 DFU · USB 升级", icon: "download" }
  ];
}

module.exports = { featureRows };
