#ifndef SPM_PLATFORMIO_BOARD_PROFILE_H
#define SPM_PLATFORMIO_BOARD_PROFILE_H

/*
 * 此文件是硬件和主程序之间唯一允许集中填写的板级配置表。
 * ProMicro nRF52840 技术验证版由 platformio.ini 传入已确认 GPIO；未选择该环境时
 * 所有引脚仍默认 -1，主程序只开启 BLE 和串口诊断，不产生虚假功率数据。
 */

/* 选择 "None" 时，必须由完成板级驱动后才允许正常采样。 */
#define SPM_ADC_BACKEND_NONE 0u
#define SPM_ADC_BACKEND_ADS1220 1u

#ifndef SPM_ADC_BACKEND
#define SPM_ADC_BACKEND SPM_ADC_BACKEND_NONE
#endif

/*
 * SPI ADC 引脚；踏频仅由 IMU 提供。数值使用当前 Arduino variant 的数字引脚编号。
 * ProMicro 环境映射：D4=P0.22、D5=P0.24、D6=P1.00、D7=P0.11、
 * D8=P1.04、D10=P0.09、D23=P0.13(VCC_ENABLE)。
 */
#ifndef SPM_PIN_ADC_SCK
#define SPM_PIN_ADC_SCK (-1)
#endif

#ifndef SPM_PIN_ADC_MOSI
#define SPM_PIN_ADC_MOSI (-1)
#endif

#ifndef SPM_PIN_ADC_MISO
#define SPM_PIN_ADC_MISO (-1)
#endif

#ifndef SPM_PIN_ADC_CS
#define SPM_PIN_ADC_CS (-1)
#endif

#ifndef SPM_PIN_ADC_DRDY
#define SPM_PIN_ADC_DRDY (-1)
#endif

#ifndef SPM_PIN_ADC_RESET
#define SPM_PIN_ADC_RESET (-1)
#endif

/* 两个全桥由 8 个应变片组成；ProMicro 的 VCC_ENABLE 高电平打开传感器电源。 */
#ifndef SPM_PIN_BRIDGE_EN
#define SPM_PIN_BRIDGE_EN (-1)
#endif

#ifndef SPM_BRIDGE_EN_ACTIVE_LEVEL
#if defined(SPM_BOARD_PROMICRO_NRF52840)
#define SPM_BRIDGE_EN_ACTIVE_LEVEL HIGH
#else
#define SPM_BRIDGE_EN_ACTIVE_LEVEL LOW
#endif
#endif

/* 验证模块共用 VCC_ENABLE 供电，ADS1220 必须保持上电以保留寄存器配置。 */
#ifndef SPM_SENSOR_POWER_ALWAYS_ON
#define SPM_SENSOR_POWER_ALWAYS_ON 0
#endif

/* ADS1220 Rev A：外部比率参考、PGA=64、330 SPS，单通道转换超时 6 ms。 */
#ifndef SPM_ADS1220_GAIN
#define SPM_ADS1220_GAIN 64u
#endif

#ifndef SPM_ADS1220_DATA_RATE_CODE
#define SPM_ADS1220_DATA_RATE_CODE 4u
#endif

#ifndef SPM_ADC_DRDY_TIMEOUT_US
#define SPM_ADC_DRDY_TIMEOUT_US 6000u
#endif

#ifndef SPM_BRIDGE_SETTLE_US
#define SPM_BRIDGE_SETTLE_US 2500u
#endif

#ifndef SPM_HAS_MPU6050
#define SPM_HAS_MPU6050 0
#endif

#ifndef SPM_PIN_I2C_SDA
#define SPM_PIN_I2C_SDA SDA
#endif

#ifndef SPM_PIN_I2C_SCL
#define SPM_PIN_I2C_SCL SCL
#endif

#ifndef SPM_MPU6050_I2C_ADDRESS
#define SPM_MPU6050_I2C_ADDRESS 0x68u
#endif

/* 0=X, 1=Y, 2=Z；曲柄板通常让 Z 轴垂直牙盘平面。 */
#ifndef SPM_MPU6050_GYRO_AXIS
#define SPM_MPU6050_GYRO_AXIS 2u
#endif

#ifndef SPM_PIN_STATUS_LED
#define SPM_PIN_STATUS_LED LED_BUILTIN
#endif

#ifndef SPM_PIN_BATTERY_ADC
#define SPM_PIN_BATTERY_ADC (-1)
#endif

/* BQ24074 充电诊断与输入电流档位；未冻结 GPIO 时保持禁用。 */
#ifndef SPM_PIN_CHARGE_500MA
#define SPM_PIN_CHARGE_500MA (-1)
#endif

#ifndef SPM_PIN_CHARGE_STATUS
#define SPM_PIN_CHARGE_STATUS (-1)
#endif

#ifndef SPM_PIN_USB_POWER_GOOD
#define SPM_PIN_USB_POWER_GOOD (-1)
#endif

/* 电池检测所用电阻分压比：实际电池电压 = ADC 输入电压 * 此系数。 */
#ifndef SPM_BATTERY_DIVIDER_RATIO
#define SPM_BATTERY_DIVIDER_RATIO 4.2352941f
#endif

/* 当前硬件资料未确认温度传感器；未接入时使用标定参考温度，且诊断会明确标记。 */
#ifndef SPM_HAS_TEMPERATURE_SENSOR
#define SPM_HAS_TEMPERATURE_SENSOR 0
#endif

/* 只有真实 TMP117 总线驱动完成后才允许把温度声明为在线。 */
#ifndef SPM_TEMPERATURE_SENSOR_DRIVER_READY
#define SPM_TEMPERATURE_SENSOR_DRIVER_READY 0
#endif

#endif
