#ifndef SPM_PLATFORMIO_BOARD_PROFILE_H
#define SPM_PLATFORMIO_BOARD_PROFILE_H

/*
 * 此文件是量产 PCB 和主程序之间唯一允许集中填写的板级配置表。
 * 当前原理图尚未锁定 ADC 型号、封装引脚和电池分压，所以所有真实硬件引脚默认 -1。
 * 主程序检测到未配置时只开启 BLE 和串口诊断，不产生任何虚假的功率数据。
 */

/* 选择 "None" 时，必须由完成板级驱动后才允许正常采样。 */
#define SPM_ADC_BACKEND_NONE 0u
#define SPM_ADC_BACKEND_ADS1220 1u

#ifndef SPM_ADC_BACKEND
#define SPM_ADC_BACKEND SPM_ADC_BACKEND_NONE
#endif

/*
 * SPI ADC 与踏频霍尔/磁铁输入。数值必须是 Arduino nRF52 BSP 的 GPIO 编号。
 * 填写前务必与最终 nRF52840 原理图、SWD 和天线净空一起复核，不能照抄开发板引脚。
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

/* Rev A 使用 P 沟道 MOS 脉冲激励两个 1 kΩ 全桥；低电平打开桥路。 */
#ifndef SPM_PIN_BRIDGE_EN
#define SPM_PIN_BRIDGE_EN (-1)
#endif

#ifndef SPM_BRIDGE_EN_ACTIVE_LEVEL
#define SPM_BRIDGE_EN_ACTIVE_LEVEL LOW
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

#ifndef SPM_PIN_CADENCE
#define SPM_PIN_CADENCE (-1)
#endif

#ifndef SPM_PIN_STATUS_LED
#define SPM_PIN_STATUS_LED LED_BUILTIN
#endif

#ifndef SPM_PIN_BATTERY_ADC
#define SPM_PIN_BATTERY_ADC (-1)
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
