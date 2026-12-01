#ifndef SPM_APP_CONFIG_H
#define SPM_APP_CONFIG_H

/*
 * 全局工程参数集中放在这里，后续换 PCB、ADC、协议栈时优先改配置，
 * 不要把采样率、通道数、阈值散落到各个算法文件里。
 */

#define SPM_FIRMWARE_VERSION_MAJOR 0
#define SPM_FIRMWARE_VERSION_MINOR 3
#define SPM_FIRMWARE_VERSION_PATCH 8

/* 普通验证固件默认不启用硬件 WDT。专用 _wdt 环境用于台架卡死/断连测试。
 * 8 秒是故障恢复阈值，不是允许采样阻塞 8 秒。传感器离线本身不能触发复位循环。 */
#ifndef SPM_WATCHDOG_ENABLED
#define SPM_WATCHDOG_ENABLED 0
#endif
#define SPM_WATCHDOG_TIMEOUT_MS 8000u
#define SPM_WATCHDOG_TASK_STALE_MS 500u
#ifndef SPM_ENABLE_DIAGNOSTIC_LOGS
#define SPM_ENABLE_DIAGNOSTIC_LOGS 1
#endif

/*
 * 8 个应变片不等于“8 桥”。实际商用品质方案通常会把贴片组成
 * 2 个全桥、4 个半桥或其他多通道拓扑。这里先给固件保留最多
 * 4 个应变桥通道，便于后续根据机械贴片方案做权重融合。
 */
#define SPM_STRAIN_ADC_MAX_CHANNELS 4
/* Rev A 是两个全桥；桥路上电稳定 + 两次 ADS1220 转换必须落在帧预算内。 */
#define SPM_STRAIN_ADC_ACTIVE_CHANNELS 2
#define SPM_STRAIN_ADC_CHANNELS SPM_STRAIN_ADC_ACTIVE_CHANNELS
#define SPM_STRAIN_ADC_SAMPLE_RATE_HZ 25

/*
 * 零点校准必须在静止、无负载、信号稳定时写入。下面两个阈值用于
 * 拒绝抖动过大的零点样本，避免用户在车还没静止时把坏零点保存进 flash。
 */
#define SPM_ZERO_CALIBRATION_SAMPLES 128
#define SPM_ZERO_STABILITY_MAX_SPAN_COUNTS 250
#define SPM_ZERO_STABILITY_MAX_STDDEV_COUNTS 60.0f
#define SPM_ZERO_MIN_VALID_SAMPLES 16
#define SPM_ZERO_CAPTURE_TIMEOUT_MS 10000u
/* 归零批次内的温度跨度门槛是本原型保守值，须在实物热响应测试后复核。 */
#define SPM_ZERO_MAX_TEMPERATURE_SPAN_C 0.5f

/*
 * 24 位 ADC 接近满量程时不再可信，可能来自桥路断线、放大器饱和、
 * 供电异常或冲击瞬态。融合时这类通道会被标记并剔除。
 */
#define SPM_ADC_RAW_MIN_COUNTS (-8388608)
#define SPM_ADC_RAW_MAX_COUNTS 8388607
#define SPM_ADC_SATURATION_MARGIN_COUNTS 5000

#define SPM_FILTER_ALPHA 0.335f
#define SPM_TORQUE_FILTER_ALPHA 0.469f
#define SPM_TORQUE_FILTER_FAST_ALPHA 0.852f
#define SPM_TORQUE_FILTER_VIBRATION_ALPHA 0.179f
#define SPM_TORQUE_STEP_THRESHOLD_NM 1.0f
#define SPM_TORQUE_MOVING_DEADBAND_ENTER_NM 0.10f
#define SPM_TORQUE_MOVING_DEADBAND_EXIT_NM 0.15f
#define SPM_MEASUREMENT_NOTIFY_INTERVAL_MS 250u
#define SPM_POWER_AVERAGE_WINDOW_MS 125u
#define SPM_POWER_AVERAGE_SAMPLES 3u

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
#define SPM_MAX_ABS_ZERO_TEMP_COEFF_COUNT_PER_C 100000.0f
#define SPM_MAX_ABS_GAIN_TEMP_COEFF_PER_C 0.1f
#define SPM_MAX_ABS_TORQUE_NM 300.0f

/*
 * 踏频事件限幅用于过滤加速度计误触发：过短像冲击噪声，过长按停止处理。
 */
/* 独立 IMU 支持慢速启动/手转；这是验证目标，不是 SRM 的公开范围声明。 */
#define SPM_CADENCE_MIN_RPM 5.0f
#define SPM_CADENCE_MAX_RPM 200.0f
#define SPM_CADENCE_MIN_EVENT_MS 300u
#define SPM_CADENCE_MAX_EVENT_MS 3000u

/* 无磁铁踏频：MPU6050 三轴角速度矢量积分满 360 度记一圈。 */
#define SPM_IMU_SAMPLE_RATE_HZ 200u
/* IMU 与桥路的对时窗口（微秒）。200 Hz 的名义间隔为 5 ms：
 * 只有两条观测相隔不超过 15 ms 且夹住目标时刻，才允许插值。
 * 目标略晚于最新观测时，最多保持该角速度 10 ms；超出则拒绝这帧配对。 */
#define SPM_IMU_ALIGNMENT_MAX_GAP_US 15000u
#define SPM_IMU_ALIGNMENT_MAX_HOLD_US 10000u
/* 与桥路 25 Hz 分开调度；下列时间门限不随采样率改变。 */
#define SPM_IMU_VECTOR_BIAS_DURATION_MS 1000u
#define SPM_IMU_VECTOR_BIAS_MAX_STDDEV_DPS 0.75f
#define SPM_IMU_STATIONARY_MAX_DPS 2.0f
#define SPM_IMU_AXIS_CONFIRM_MS 120u
#define SPM_IMU_SPEED_TIME_CONSTANT_MS 44.0f
#define SPM_IMU_ACCEL_TIME_CONSTANT_MS 245.0f
#define SPM_IMU_BIAS_TIME_CONSTANT_MS 12500.0f
/* 仅在重力可信时缓慢修正相位。离心加速度/颠簸下回退陀螺仪，不能
 * 把 raw atan2 当作真实曲柄角度；这些是本项目待台架复核的工程门限。 */
#define SPM_IMU_FUSION_TIME_CONSTANT_MS 1000.0f
#define SPM_IMU_FUSION_MAX_CORRECTION_DPS 6.0f
#define SPM_IMU_FUSION_MAX_INNOVATION_DEG 20.0f
#define SPM_IMU_FUSION_GRAVITY_TOLERANCE_G 0.15f
#define SPM_IMU_FUSION_MIN_PLANE_G 0.25f
#define SPM_IMU_GYRO_BIAS_SAMPLES 25u
#define SPM_IMU_GYRO_BIAS_MAX_DPS 10.0f
#define SPM_IMU_GYRO_MOVING_MIN_DPS 20.0f
#define SPM_IMU_GYRO_STOP_DPS 12.0f
#define SPM_IMU_GYRO_MAX_DPS 2100.0f
#define SPM_IMU_MAX_SAMPLE_GAP_MS 100u
#define SPM_IMU_STOP_CONFIRM_MS 500u
#define SPM_IMU_DIRECTION_CONFIRM_SAMPLES 2u
#define SPM_IMU_MAX_ANGULAR_ACCEL_DPS2 4000.0f
#define SPM_IMU_VIBRATION_THRESHOLD_G 0.10f
#define SPM_IMU_SHOCK_THRESHOLD_G 0.75f

/* 温度代理只做慢变化补偿；默认温漂系数为零时不会改变扭矩结果。 */
#define SPM_TEMPERATURE_FILTER_TIME_CONSTANT_MS 10000u
#define SPM_TEMPERATURE_MAX_RATE_C_PER_S 0.20f

/* 运行零漂仅保存在 RAM，更新条件由测量管线严格门控。 */
#define SPM_RUNTIME_ZERO_STATIONARY_MS 10000u
#define SPM_RUNTIME_ZERO_UPDATE_INTERVAL_MS 1000u
#define SPM_RUNTIME_ZERO_MAX_STEP_COUNTS 1.0f
#define SPM_RUNTIME_ZERO_MAX_ABS_COUNTS 250.0f
#define SPM_RUNTIME_ZERO_MAX_TORQUE_NM 0.35f
#define SPM_RUNTIME_ZERO_CHANNEL_SPREAD_NM 0.25f

#define SPM_SLEEP_TIMEOUT_MS 300000u
#define SPM_BATTERY_SAMPLE_INTERVAL_MS 5000u
#define SPM_ADC_RECOVERY_FAILURE_THRESHOLD 5u
#define SPM_ADC_RECOVERY_INTERVAL_MS 5000u

/* 内置 1S LiPo 的初始工程区间；量产时仍需以目标电芯、负载和温度的
 * 实测放电曲线替换线性百分比模型。 */
#define SPM_BATTERY_EMPTY_V 3.30f
#define SPM_BATTERY_FULL_V 4.20f
#define SPM_BATTERY_ADC_FULL_SCALE_V 3.60f
#define SPM_BATTERY_ADC_MAX_COUNTS 4095.0f

/* gain/offset 来自万用表两点校准，默认不冒充已做过实测校准。 */
#ifndef SPM_BATTERY_ADC_CAL_GAIN
#define SPM_BATTERY_ADC_CAL_GAIN 1.0f
#endif
#ifndef SPM_BATTERY_ADC_CAL_OFFSET_V
#define SPM_BATTERY_ADC_CAL_OFFSET_V 0.0f
#endif
#define SPM_BATTERY_VOLTAGE_FILTER_ALPHA 0.25f
/* 两个端点只是占位曲线，不是 LiPo 的实测放电曲线。默认不发布 BAS 百分比。
 * 目标电芯完成验证后，以升序 {电压,百分比} 多点表替换，并显式开启 validated。 */
#ifndef SPM_BATTERY_SOC_CURVE
#define SPM_BATTERY_SOC_CURVE {{SPM_BATTERY_EMPTY_V, 0u}, {SPM_BATTERY_FULL_V, 100u}}
#endif
#ifndef SPM_BATTERY_SOC_PROFILE_VALIDATED
#define SPM_BATTERY_SOC_PROFILE_VALIDATED 0
#endif

#define SPM_BLE_DEVICE_NAME "Spider Power Meter"
#define SPM_SENSOR_LOCATION_CRANK 5u

#define SPM_ANT_DEVICE_TYPE_BICYCLE_POWER 0x0Bu
#define SPM_ANT_TRANSMISSION_TYPE 0x05u
#define SPM_ANT_CHANNEL_PERIOD_BICYCLE_POWER 8182u
#define SPM_ANT_RF_FREQUENCY 57u

#endif
