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
utils/ble.js                     微信 BLE 搜索封装，当前带模拟设备回退
utils/telemetry.js               模拟功率、踏频、扭矩、ADC 和诊断数据
```

## 后续硬件接入点

- 在 `utils/ble.js` 中补真实 GATT 连接、服务发现、特征值订阅和命令写入。
- 在 `utils/telemetry.js` 中保留统一字段结构，把 BLE 二进制包转换成页面可直接渲染的数据。
- 标定命令必须等待固件 ACK 后再更新 UI，避免用户误以为参数已经写入设备。
