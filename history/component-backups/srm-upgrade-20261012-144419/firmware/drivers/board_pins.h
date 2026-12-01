#ifndef SPM_BOARD_PINS_H
#define SPM_BOARD_PINS_H

/*
 * Final pin assignments must be made from the nRF52840 package,
 * PCB layout, antenna keep-out, ADC bus, and SWD access constraints.
 * Historical Feather / Nice!Nano pins must not be copied here by default.
 */

#define PIN_ADC_SCK      (-1)
#define PIN_ADC_MOSI     (-1)
#define PIN_ADC_MISO     (-1)
#define PIN_ADC_CS       (-1)
#define PIN_ADC_DRDY     (-1)
#define PIN_ADC_RESET    (-1)

#define PIN_I2C_SCL      (-1)
#define PIN_I2C_SDA      (-1)
#define PIN_ACCEL_INT1   (-1)
#define PIN_ACCEL_INT2   (-1)

#define PIN_BATTERY_ADC  (-1)
#define PIN_BATTERY_EN   (-1)
#define PIN_POWER_EN     (-1)
#define PIN_LED_STATUS   (-1)

#define PIN_SWDIO        (-1)
#define PIN_SWDCLK       (-1)
#define PIN_RESET        (-1)

#endif
