# Spider Power Meter 微信小程序

这是盘爪式自行车功率计的微信小程序调试台。当前版本使用浅色 iOS 风格界面，面向工程调试和后续商用 App 原型，不复刻参考图的深色页面。

## 导入

用微信开发者工具导入本目录：

```text
<LOCAL_HOME>\Documents\Codex\2026-06-19\new-chat\spider-power-meter\miniprogram
```

没有正式 AppID 时可以使用测试号，或者保留 `project.config.json` 里的 `touristappid` 做本地预览。

## 文件说明

```text
app.json                         小程序入口、窗口样式、蓝牙权限说明
app.wxss                         全局浅色 iOS 风格基础样式
pages/dashboard/dashboard.*      单页调试台：实时数据、设备、校准、诊断
utils/ble.js                     微信 BLE 连接、订阅、控制 ACK 和双设备管理
utils/telemetry.js               显式演示模式的数据源
utils/protocol.js                私有 V2 GATT 帧和标准 CPS 解码
utils/comparison.js              SRM 对标、时间对齐和 CSV 分析
```

## V2 联调状态

当前版本已实现真实 BLE 主链路：Spider 私有 V2 服务的能力/诊断/控制点、标准 BLE Cycling Power 参考设备订阅、命令 ACK 超时处理、候选标定门控和 CSV 对标复核。

- 演示数据只能通过页面的“演示数据”按钮显式开启，不会在 BLE 不可用时伪装成真实设备。
- 固件保留原有 20 字节遥测与零点命令；新小程序优先订阅 V2 诊断流。
- SRM FIT 文件需先转换为 `timestamp,power_w,cadence_rpm` 的 CSV；详细协议和通过条件见 `docs/13_SRM对标闭环说明.md`。

## 硬件接入边界

- 当前 ADC 和温度传感器尚未定型；未配置时固件保持安全停机，不能把演示数据视为真实功率。
- 页面层通过 `utils/protocol.js` 消费统一遥测，标定命令必须等待固件 ACK 后再更新状态。
