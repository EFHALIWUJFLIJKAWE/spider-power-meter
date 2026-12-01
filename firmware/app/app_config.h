#ifndef SPM_APP_CONFIG_H
#define SPM_APP_CONFIG_H

/*
 * 全局工程参数集中放在这里，后续换 PCB、ADC、协议栈时优先改配置，
 * 不要把采样率、通道数、阈值散落到各个算法文件里。
 */

#define SPM_FIRMWARE_VERSION_MAJOR 0
#define SPM_FIRMWARE_VERSION_MINOR 2
#define SPM_FIRMWARE_VERSION_PATCH 0

/*
 * 8 个应变片不等于“8 桥”。实际商用品质方案通常会把贴片组成
 * 2 个全桥、4 个半桥或其他多通道拓扑。这里先给固件保留最多
 * 4 个应变桥通道，便于后续根据机械贴片方案做权重融合。
 */
#define SPM_STRAIN_ADC_MAX_CHANNELS 4
#define SPM_STRAIN_ADC_ACTIVE_CHANNELS 2
#define SPM_STRAIN_ADC_CHANNELS SPM_STRAIN_ADC_ACTIVE_CHANNELS
#define SPM_STRAIN_ADC_SAMPLE_RATE_HZ 80

/*
 * 零点校准必须在静止、无负载、信号稳定时写入。下面两个阈值用于
 * 拒绝抖动过大的零点样本，避免用户在车还没静止时把坏零点保存进 flash。
 */
#define SPM_ZERO_CALIBRATION_SAMPLES 128
#define SPM_ZERO_STABILITY_MAX_SPAN_COUNTS 250
#define SPM_ZERO_STABILITY_MAX_STDDEV_COUNTS 60.0f
#define SPM_ZERO_MIN_VALID_SAMPLES 16

/*
 * 24 位 ADC 接近满量程时不再可信，可能来自桥路断线、放大器饱和、
 * 供电异常或冲击瞬态。融合时这类通道会被标记并剔除。
 */
#define SPM_ADC_RAW_MIN_COUNTS (-8388608)
#define SPM_ADC_RAW_MAX_COUNTS 8388607
#define SPM_ADC_SATURATION_MARGIN_COUNTS 5000

#define SPM_FILTER_ALPHA 0.12f
#define SPM_TORQUE_FILTER_ALPHA 0.18f

/*
 * 静止或极小扭矩附近容易出现零点噪声造成的假功率。死区不能太大，
 * 否则低功率踩踏会被吃掉；也不能太小，否则码表静止时会跳功率。
 */
#define SPM_STATIC_TORQUE_DEADBAND_NM 0.35f
#define SPM_STATIC_POWER_ZERO_TIMEOUT_MS 3000u

/*
 * 默认标定值只用于开发期占位。真实商用品质必须通过挂重/台架标定写入：
 * torque_scale_nm_per_count = 已知扭矩 Nm / ADC count 差值。
 */
#define SPM_DEFAULT_TORQUE_SCALE_NM_PER_COUNT 0.001f
#define SPM_DEFAULT_TEMPERATURE_REF_C 25.0f
#define SPM_DEFAULT_ZERO_TEMP_COEFF_COUNT_PER_C 0.0f
#define SPM_DEFAULT_GAIN_TEMP_COEFF_PER_C 0.0f
#define SPM_MAX_ABS_TORQUE_NM 300.0f

/*
 * 踏频事件限幅用于过滤加速度计误触发：过短像冲击噪声，过长按停止处理。
 */
#define SPM_CADENCE_MIN_EVENT_MS 250u
#define SPM_CADENCE_MAX_EVENT_MS 6000u

#define SPM_SLEEP_TIMEOUT_MS 300000u
#define SPM_BATTERY_SAMPLE_INTERVAL_MS 60000u

#define SPM_BLE_DEVICE_NAME "Spider Power Meter"
#define SPM_SENSOR_LOCATION_CRANK 5u

#define SPM_ANT_DEVICE_TYPE_BICYCLE_POWER 0x0Bu
#define SPM_ANT_TRANSMISSION_TYPE 0x05u
#define SPM_ANT_CHANNEL_PERIOD_BICYCLE_POWER 8182u
#define SPM_ANT_RF_FREQUENCY 57u

#endif
