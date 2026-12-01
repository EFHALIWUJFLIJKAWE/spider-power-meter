function buildRuntimeRows(snapshot, available, now = Date.now()) {
  if (!available || !snapshot || !Number.isFinite(snapshot.receivedAt) ||
      now - snapshot.receivedAt > 5000) return [];
  const milliseconds = (us) => `${(us / 1000).toFixed(2)} ms`;
  return [
    { label: "桥路漏调度累计", value: String(snapshot.missedBridgeSlots) },
    { label: "单次最多跳过桥路槽", value: String(snapshot.maxMissedBridgeBurst) },
    { label: "IMU 最大服务间隔", value: milliseconds(snapshot.maxImuServiceGapUs), tone: snapshot.maxImuServiceGapUs > 5000 ? "warn-text" : "" },
    { label: "采集最大耗时", value: milliseconds(snapshot.maxAcquisitionUs), tone: snapshot.maxAcquisitionUs > 40000 ? "warn-text" : "" },
    { label: "主循环最大耗时", value: milliseconds(snapshot.maxLoopUs) },
    { label: "控制处理最大耗时", value: milliseconds(snapshot.maxControlServiceUs) },
    { label: "拒绝的控制请求", value: String(snapshot.rejectedControlRequests) },
    { label: "响应队列溢出", value: String(snapshot.responseQueueOverflows), tone: snapshot.responseQueueOverflows ? "warn-text" : "" },
    { label: "控制确认超时", value: String(snapshot.indicationTimeouts), tone: snapshot.indicationTimeouts ? "warn-text" : "" },
    { label: "蓝牙拥塞丢弃测量帧", value: String(snapshot.droppedCpsNotifications) },
    { label: "WDT", value: snapshot.watchdogConflict ? "资源占用冲突" : snapshot.watchdogEnabled ? "已启用 · 待台架验证" : "未启用", tone: snapshot.watchdogConflict ? "warn-text" : "" },
    { label: "复位原因寄存器", value: `0x${snapshot.resetReason.toString(16).padStart(8, "0")}` },
    { label: "电池检测引脚", value: snapshot.batteryAdcConfigured ? "已配置" : "未配置 · 电量未知" },
    { label: "电池电压采样", value: snapshot.batteryReadingValid ? "有效" : "未知" },
    { label: "电量曲线", value: snapshot.batterySocValidated ? "配置为已验证" : "未验证 · 不发布百分比" }
  ];
}

module.exports = { buildRuntimeRows };
