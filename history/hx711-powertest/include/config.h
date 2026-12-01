#ifndef CONFIG_H
#define CONFIG_H

/**
 * Configuration file for PowerTest
 * nRF52840 (nice!nano v2.0) Power Meter
 */

// ================= 调试选项 =================
// 取消注释以启用
// #define DEBUG
// #define BLE_LOGGING
// #define CALIBRATE

// ================= 硬件参数 =================

// 曲柄长度 (单位: 米)
#define CRANK_RADIUS 0.1725

// 应变传感器标定参数
#define LOAD_OFFSET 255904.f
#define HX711_MULT  -2466.8989547
#define GYRO_OFFSET -31

// 传感器方向（踩踏时功率显示为负数则将 -1 改为 +1）
#define HOOKEDUPLOADBACKWARDS -1

// 蓝牙设备名称
#define DEV_NAME "JrvsPwr"

// ================= 硬件引脚定义 =================

// I2C引脚 (nice!nano v2 默认)
#define I2C_SDA D2  // P0.17
#define I2C_SCL D3  // P0.20

// 电池测量引脚
#define VBATPIN A3  // P0.04

// LED指示灯
#define LED_PIN LED_BUILTIN  // P0.15

// HX711应变传感器引脚（需根据实际连接修改）
#define HX711_DOUT_PIN 4   // 数据输出引脚
#define HX711_CLK_PIN  5   // 时钟引脚

// ================= 其他常数 =================

// 采样цикле延迟 (毫秒)
#define LOOP_DELAY 70

// 最小更新频率 (毫秒)
#define MIN_UPDATE_FREQ 1500

// 电池检测周期 (毫秒)
#define BATT_CHECK_INTERVAL (1000 * 60 * 5)  // 5 分钟

// ================= 蓝牙功率服务 =================

// 标准功率计服务UUID
#define CYCLING_POWER_SERVICE_UUID "0x1818"

// 标准功率计测量特性UUID
#define CYCLING_POWER_MEASUREMENT_UUID "0x2A63"

// 电池电量特性UUID
#define BATTERY_LEVEL_UUID "0x2A19"

// ================= 电压计算参数 =================

// nice!nano v2 分压系数
// Vbat = Vmeas * (R1+R2)/R2 * (3.3V/1024)
// 默认分压: R1=2M, R2=806k => 系数 = 1.403
#define VDIV_MULTIPLIER 1.403
#define VREF 3.3
#define ADC_RESOLUTION 1024

#endif  // CONFIG_H
