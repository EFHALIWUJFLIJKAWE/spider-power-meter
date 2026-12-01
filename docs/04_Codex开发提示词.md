# 03_固件需求

## 1. 固件目标

开发一个面向商业原型的盘爪式自行车功率计固件，运行在 nRF52840 上，实现：

- 应变桥采集
- 滤波
- 零点校准
- 挂重标定
- 温漂补偿接口
- 踏频计算
- 功率计算
- ANT+ Bicycle Power 广播
- BLE Cycling Power Service 广播
- 码表归零 / 校准响应
- 自动休眠 / 唤醒
- 电池电量检测
- 调试日志

## 2. 推荐固件架构

```text
/app
  main.c
  app_config.h

/drivers
  strain_adc.c
  strain_adc.h
  accel.c
  accel.h
  battery.c
  battery.h
  board_pins.h

/power_meter
  torque_calc.c
  torque_calc.h
  cadence_calc.c
  cadence_calc.h
  power_calc.c
  power_calc.h
  calibration.c
  calibration.h
  filters.c
  filters.h

/wireless
  ble_cps.c
  ble_cps.h
  ant_bpwr.c
  ant_bpwr.h

/storage
  settings_storage.c
  settings_storage.h

/docs
  calibration_procedure.md
```

## 3. 数据流

```text
ADC raw
  ↓
去皮 / 零点扣除
  ↓
低通滤波 / 中值滤波
  ↓
温度补偿
  ↓
标定系数换算扭矩
  ↓
结合踏频计算功率
  ↓
ANT+ / BLE 广播
```

## 4. 关键变量

```c
typedef struct {
    int32_t raw_adc;
    int32_t raw_zero;
    float filtered_adc;
    float temperature_c;
    float torque_nm;
    float cadence_rpm;
    float angular_velocity_rad_s;
    float power_w;
    float battery_v;
    bool is_moving;
    bool is_calibrated;
} power_meter_state_t;
```

## 5. 标定逻辑

### 零点归一

静止、无负载状态下：

```text
raw_zero = 多次采样平均值
```

运行时：

```text
raw_net = raw_adc - raw_zero
```

### 挂重标定

已知：

```text
砝码质量 m
重力加速度 g = 9.80665
力臂长度 L
```

计算理论扭矩：

```text
T = m × g × L
```

标定系数：

```text
torque_scale = known_torque_nm / filtered_adc_delta
```

运行时：

```text
torque_nm = (filtered_adc - zero_offset) × torque_scale
```

### 码表归零

必须支持码表发起的校准 / 归零命令。

行为：

```text
收到校准命令
确认当前基本静止
采样 N 次
更新 zero_offset
保存到 flash
返回校准成功响应
```

## 6. 滤波建议

初版：

- 多点平均
- 中值滤波
- 一阶低通滤波
- 静止状态功率强制归零

伪代码：

```c
filtered = alpha * new_sample + (1.0f - alpha) * previous_filtered;
```

注意：

- 不要过度滤波，否则功率延迟太大
- 踏频低时要防止功率跳动
- 静止时必须避免假踏频 / 假功率

## 7. 踏频计算

推荐优先使用加速度计判断转动事件：

```text
检测周期性重力方向变化或冲击特征
计算每圈时间
cadence_rpm = 60 / revolution_period_s
```

ANT+ / BLE 标准字段一般需要：

```text
累计曲柄转数
最后曲柄事件时间
即时功率
踏频
```

## 8. 低功耗策略

状态机：

```text
BOOT
  ↓
ACTIVE
  ↓ 静止超时
SLEEP
  ↓ 加速度计中断
WAKEUP
  ↓
ACTIVE
```

ACTIVE：

- ADC 持续或周期采样
- ANT+ / BLE 广播
- 加速度计采样
- 电量低频检测

SLEEP：

- ADC 进入 sleep
- BLE/ANT 停止或低功耗广播
- nRF52840 进入低功耗模式
- 加速度计保持中断唤醒
- RTC 可保留

## 9. 通信协议

### BLE

服务：

```text
Cycling Power Service
```

需要：

- Cycling Power Measurement
- Cycling Power Feature
- Sensor Location
- 支持 Control Point 更好，用于校准

### ANT+

配置方向：

```text
ANT+ Bicycle Power
```

必须目标：

- 佳明 / 迈金码表能搜索到
- 码表能显示功率
- 尽量支持校准
- 数据稳定，不乱跳

## 10. 兼容性重点

用户之前遇到过迈金 C506SE 搜不到 / 连不上问题，所以开发时要重点检查：

- 广播间隔
- 设备类型
- ANT+ channel 参数
- 设备号
- 传感器类型
- 是否真正实现 Bicycle Power Profile
- BLE UUID 是否标准
- 数据包格式是否符合码表预期
- 校准响应是否规范

## 11. 不要犯的错误

- 不要只写 BLE 串口透传
- 不要把功率数据当普通自定义服务发
- 不要忽略 ANT+
- 不要把早期 HX711 demo 当最终产品
- 不要在静止状态输出乱跳功率
- 不要没有归零功能
- 不要没有休眠唤醒逻辑
- 不要把 8 个应变片简单说成“8 桥”，应明确桥路拓扑
