#ifndef SENSOR_H
#define SENSOR_H

/**
 * Sensor interface definitions
 * PowerTest - nRF52840 Power Meter
 */

#include <stdint.h>
#include <Arduino.h>

// ================= 传感器数据结构 =================

/**
 * 陀螺仪读数
 * dps: 度/秒 (degrees per second)
 * revolutions: 完整转圈数
 */
struct GyroReading {
    float dps;          // 角速度
    uint32_t nanos;     // 纳秒时间戳
};

/**
 * 应变传感器读数
 * raw: 原始ADC值
 * force: 标定后的力值 (牛顿)
 */
struct ForceReading {
    int32_t raw;        // 原始值
    double force;       // 标定后的力
    uint32_t nanos;     // 纳秒时间戳
};

/**
 * 电量数据
 */
struct BatteryStatus {
    float voltage;      // 电压 (伏特)
    uint8_t percentage; // 百分比 (0-100%)
    uint32_t nanos;     // 纳秒时间戳
};

// ================= 陀螺仪接口 =================

/**
 * 初始化MPU6050陀螺仪
 * @return true 成功, false 失败
 */
bool gyro_init();

/**
 * 读取陀螺仪数据
 * @param reading 输出结构体指针
 * @return true 成功, false 失败
 */
bool gyro_read(GyroReading* reading);

/**
 * 校准陀螺仪
 * @return true 成功, false 失败
 */
bool gyro_calibrate();

/**
 * 设置陀螺仪零点偏移
 * @param offset 偏移值 (度/秒)
 */
void gyro_set_offset(float offset);

// ================= 应变传感器接口 =================

/**
 * 初始化HX711传感器
 * @param dout_pin 数据输出引脚
 * @param clk_pin 时钟引脚
 * @return true 成功, false 失败
 */
bool load_init(uint8_t dout_pin, uint8_t clk_pin);

/**
 * 读取应变传感器数据
 * @param reading 输出结构体指针
 * @return true 成功, false 失败
 */
bool load_read(ForceReading* reading);

/**
 * 校准应变传感器
 * @param known_mass 已知质量 (克)
 * @return true 成功, false 失败
 */
bool load_calibrate(float known_mass);

/**
 * 设置应变传感器零点偏移
 * @param offset 偏移值
 */
void load_set_offset(int32_t offset);

/**
 * 设置应变传感器标定系数
 * @param scale 标定系数
 */
void load_set_scale(double scale);

/**
 * 扣除应变传感器皮重
 * @return true 成功, false 失败
 */
bool load_tare();

// ================= 电量检测接口 =================

/**
 * 初始化电池检测
 * @return true 成功, false 失败
 */
bool battery_init();

/**
 * 读取电池状态
 * @param status 输出结构体指针
 * @return true 成功, false 失败
 */
bool battery_read(BatteryStatus* status);

/**
 * 获取电池百分比
 * @param voltage 电压 (伏特)
 * @return 百分比 (0-100)
 */
uint8_t battery_percentage(float voltage);

// ================= 电压计算工具 =================

/**
 * 读取原始ADC值
 * @param pin 模拟输入引脚
 * @return ADC值 (0-1023)
 */
uint16_t adc_read_raw(uint8_t pin);

/**
 * 将ADC值转换为电压
 * @param raw ADC原始值
 * @param vref 参考电压
 * @param resolution ADC分辨率
 * @return 电压 (伏特)
 */
float adc_to_voltage(uint16_t raw, float vref, uint16_t resolution);

#endif  // SENSOR_H
