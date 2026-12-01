# 06_引脚与历史版本记录

## 1. 当前商业版原则

最终 PCB 不要直接照抄开发板引脚。  
引脚需要根据 nRF52840 封装、PCB 布局、ADC 类型、天线净空和 SWD 调试口重新分配。

建议做法：

```c
// board_pins.h
#define PIN_ADC_SCK
#define PIN_ADC_MOSI
#define PIN_ADC_MISO
#define PIN_ADC_CS
#define PIN_ADC_DRDY

#define PIN_I2C_SCL
#define PIN_I2C_SDA
#define PIN_ACCEL_INT1
#define PIN_ACCEL_INT2

#define PIN_BATTERY_ADC
#define PIN_POWER_EN
#define PIN_LED_STATUS

#define PIN_SWDIO
#define PIN_SWDCLK
#define PIN_RESET
```

## 2. 历史开发板版本引脚

这些来自早期 Feather / Nice!Nano / ProMicro nRF52840 测试代码，仅作为历史记录：

```c
HX711_DOUT = 36    // 丝印 104 / P1.04
HX711_SCK  = 11    // 丝印 011
SDA_PIN    = 17    // 丝印 017
SCL_PIN    = 47    // 丝印 115
POWER_CTRL_PIN = 13
LED_PIN = LED_BUILTIN
```

注意：

- 这些是历史测试引脚
- 不适合作为最终裸芯片 PCB 默认引脚
- Codex 写最终工程时应把它们放进 legacy notes，而不是主配置

## 3. 早期器件记录

历史验证用过 / 讨论过：

```text
HX711_ADC
MPU6050
Adafruit Feather nRF52840
Nice!Nano V2 兼容板
Bluefruit BLE 库
```

最终商业版不建议直接沿用。
