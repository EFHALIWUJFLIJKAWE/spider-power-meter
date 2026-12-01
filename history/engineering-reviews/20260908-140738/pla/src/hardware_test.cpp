#include <Arduino.h>
#include <SPI.h>
#include <Wire.h>

extern "C" {
#include "drivers/ads1220.h"
}
#include "spm_board_profile.h"

namespace {

constexpr uint8_t kMpu6050WhoAmIRegister = 0x75u;
constexpr uint32_t kReportIntervalMs = 2000u;

spm_ads1220_t g_ads1220 = {};
bool g_ads1220_initialized = false;
bool g_ads1220_mosi_miso_swapped = false;
bool g_ads1220_bitbang_passed = false;
bool g_ads1220_drdy_as_miso_passed = false;
uint8_t g_ads1220_bitbang_readback[4] = {};
uint32_t g_last_report_ms = 0u;

bool ads1220_transfer(void *, const uint8_t *tx, uint8_t *rx, size_t length)
{
    if (tx == nullptr || rx == nullptr || length == 0u) {
        return false;
    }

    SPI.beginTransaction(SPISettings(1000000u, MSBFIRST, SPI_MODE1));
    digitalWrite(SPM_PIN_ADC_CS, LOW);
    for (size_t index = 0; index < length; ++index) {
        rx[index] = SPI.transfer(tx[index]);
    }
    digitalWrite(SPM_PIN_ADC_CS, HIGH);
    SPI.endTransaction();
    return true;
}

bool ads1220_drdy_low(void *)
{
    return digitalRead(SPM_PIN_ADC_DRDY) == LOW;
}

void ads1220_delay_us(void *, uint32_t delay_us)
{
    delayMicroseconds(delay_us);
}

bool initialize_ads1220(uint8_t miso_pin, uint8_t mosi_pin)
{
    pinMode(SPM_PIN_ADC_CS, OUTPUT);
    digitalWrite(SPM_PIN_ADC_CS, HIGH);
    pinMode(SPM_PIN_ADC_DRDY, INPUT);

    /* 这块开发板的 D23 是板载 VCC_ENABLE，高电平开启 VCC 传感器电源。 */
    pinMode(SPM_PIN_BRIDGE_EN, OUTPUT);
    digitalWrite(SPM_PIN_BRIDGE_EN, HIGH);
    delay(20u);

    /* 自动测试正常与对调接法，定位 MOSI/MISO 丝印或接线理解错误。 */
    SPI.end();
    SPI.setPins(miso_pin, SPM_PIN_ADC_SCK, mosi_pin);
    SPI.begin();

    const spm_ads1220_transport_t transport = {
        nullptr,
        ads1220_transfer,
        ads1220_drdy_low,
        ads1220_delay_us,
    };
    const spm_ads1220_config_t config = {
        SPM_ADS1220_GAIN_64,
        SPM_ADS1220_DATA_RATE_330_SPS,
        true,
        10000u,
    };

    return spm_ads1220_init(&g_ads1220, &transport, &config) == SPM_ADS1220_OK;
}

uint8_t bitbang_spi_transfer(uint8_t value, uint8_t miso_pin, uint8_t mosi_pin)
{
    uint8_t received = 0u;
    for (uint8_t mask = 0x80u; mask != 0u; mask >>= 1u) {
        digitalWrite(mosi_pin, (value & mask) != 0u ? HIGH : LOW);
        digitalWrite(SPM_PIN_ADC_SCK, HIGH);
        delayMicroseconds(20u);
        digitalWrite(SPM_PIN_ADC_SCK, LOW);
        if (digitalRead(miso_pin) == HIGH) {
            received |= mask;
        }
        delayMicroseconds(20u);
    }
    return received;
}

bool bitbang_ads1220_probe(uint8_t miso_pin, uint8_t mosi_pin)
{
    const uint8_t expected[4] = {0x0Cu, 0x80u, 0x40u, 0x00u};
    uint8_t readback[4] = {};

    SPI.end();
    pinMode(SPM_PIN_ADC_SCK, OUTPUT);
    pinMode(mosi_pin, OUTPUT);
    pinMode(miso_pin, INPUT);
    pinMode(SPM_PIN_ADC_CS, OUTPUT);
    digitalWrite(SPM_PIN_ADC_SCK, LOW);
    digitalWrite(SPM_PIN_ADC_CS, HIGH);
    delayMicroseconds(20u);

    /* 全程保持 CS 为低，按数据手册伪代码完成 RESET、WREG、RREG。 */
    digitalWrite(SPM_PIN_ADC_CS, LOW);
    delayMicroseconds(20u);
    (void)bitbang_spi_transfer(0x06u, miso_pin, mosi_pin);
    delayMicroseconds(100u);
    (void)bitbang_spi_transfer(0x43u, miso_pin, mosi_pin);
    for (uint8_t value : expected) {
        (void)bitbang_spi_transfer(value, miso_pin, mosi_pin);
    }
    (void)bitbang_spi_transfer(0x23u, miso_pin, mosi_pin);
    for (size_t index = 0u; index < sizeof(readback); ++index) {
        readback[index] = bitbang_spi_transfer(0x00u, miso_pin, mosi_pin);
        g_ads1220_bitbang_readback[index] = readback[index];
    }
    digitalWrite(SPM_PIN_ADC_CS, HIGH);
    digitalWrite(mosi_pin, LOW);

    return memcmp(readback, expected, sizeof(expected)) == 0;
}

void read_pin_pull_response(uint8_t pin, int *with_pullup, int *with_pulldown)
{
    digitalWrite(SPM_PIN_ADC_CS, HIGH);
    pinMode(pin, INPUT_PULLUP);
    delay(2u);
    *with_pullup = digitalRead(pin);
    pinMode(pin, INPUT_PULLDOWN);
    delay(2u);
    *with_pulldown = digitalRead(pin);
    pinMode(pin, INPUT);
}

bool read_mpu6050_who_am_i(uint8_t address, uint8_t *who_am_i)
{
    if (who_am_i == nullptr) {
        return false;
    }

    Wire.beginTransmission(address);
    Wire.write(kMpu6050WhoAmIRegister);
    if (Wire.endTransmission(false) != 0u) {
        return false;
    }

    if (Wire.requestFrom(address, static_cast<uint8_t>(1u), true) != 1u) {
        return false;
    }

    *who_am_i = Wire.read();
    return true;
}

bool probe_mpu6050_on_pins(uint8_t sda, uint8_t scl, uint8_t *address, uint8_t *who_am_i)
{
    Wire.end();
    Wire.setPins(sda, scl);
    Wire.begin();
    Wire.setClock(100000u);
    delay(2u);

    for (uint8_t candidate = 1u; candidate < 0x7Fu; ++candidate) {
        Wire.beginTransmission(candidate);
        if (Wire.endTransmission() != 0u) {
            continue;
        }

        uint8_t identity = 0u;
        *address = candidate;
        *who_am_i = read_mpu6050_who_am_i(candidate, &identity) ? identity : 0u;
        return true;
    }
    return false;
}

void report_hardware()
{
    uint8_t mpu_address = 0u;
    uint8_t who_am_i = 0u;
    const bool mpu_on_pin_115 =
        probe_mpu6050_on_pins(SPM_PIN_I2C_SDA, SPM_PIN_I2C_SCL, &mpu_address, &who_am_i);
    const bool mpu_on_pin_020 = !mpu_on_pin_115 &&
        probe_mpu6050_on_pins(SPM_PIN_I2C_SDA, D3, &mpu_address, &who_am_i);
    const bool mpu_sda_scl_swapped = !mpu_on_pin_115 && !mpu_on_pin_020 &&
        probe_mpu6050_on_pins(SPM_PIN_I2C_SCL, SPM_PIN_I2C_SDA, &mpu_address, &who_am_i);

    /* 每次报告都重试，用户改好实体接线后无需重新烧录。 */
    if (!g_ads1220_initialized) {
        g_ads1220_initialized = initialize_ads1220(SPM_PIN_ADC_MISO, SPM_PIN_ADC_MOSI);
        g_ads1220_mosi_miso_swapped = false;
        if (!g_ads1220_initialized) {
            g_ads1220_initialized = initialize_ads1220(SPM_PIN_ADC_MOSI, SPM_PIN_ADC_MISO);
            g_ads1220_mosi_miso_swapped = g_ads1220_initialized;
        }
        if (!g_ads1220_initialized) {
            g_ads1220_bitbang_passed =
                bitbang_ads1220_probe(SPM_PIN_ADC_MISO, SPM_PIN_ADC_MOSI) ||
                bitbang_ads1220_probe(SPM_PIN_ADC_MOSI, SPM_PIN_ADC_MISO);
            g_ads1220_drdy_as_miso_passed =
                !g_ads1220_bitbang_passed &&
                bitbang_ads1220_probe(SPM_PIN_ADC_DRDY, SPM_PIN_ADC_MOSI);
        }
    }

    Serial.println("[HWTEST] --------------------------------");
    Serial.println("[HWTEST] MCU USB serial: PASS");
    Serial.print("[HWTEST] MPU6050 I2C: ");
    if (mpu_on_pin_115) {
        Serial.print("PASS, SCL=115, address=0x");
        Serial.print(mpu_address, HEX);
        Serial.print(", WHO_AM_I=0x");
        Serial.println(who_am_i, HEX);
    } else if (mpu_on_pin_020) {
        Serial.print("PASS ON WRONG PIN, SCL=020; move wire to 115, address=0x");
        Serial.println(mpu_address, HEX);
    } else if (mpu_sda_scl_swapped) {
        Serial.print("PASS WITH SDA/SCL SWAPPED; exchange wires 017 and 115, address=0x");
        Serial.println(mpu_address, HEX);
    } else {
        Serial.println("FAIL, no address found on normal, alternate, or swapped pin mapping");
    }

    Serial.print("[HWTEST] ADS1220 SPI register readback: ");
    if (g_ads1220_initialized && g_ads1220_mosi_miso_swapped) {
        Serial.println("PASS WITH MOSI/MISO SWAPPED; exchange wires 024 and 100");
    } else {
        Serial.println(g_ads1220_initialized ? "PASS" : "FAIL in normal and swapped mapping");
    }
    Serial.print("[HWTEST] ADS1220 low-speed software SPI: ");
    Serial.println(g_ads1220_bitbang_passed ? "PASS" : "FAIL");
    Serial.print("[HWTEST] ADS1220 DRDY tested as MISO: ");
    Serial.println(g_ads1220_drdy_as_miso_passed ? "PASS" : "FAIL");
    Serial.print("[HWTEST] ADS1220 raw register bytes:");
    for (uint8_t value : g_ads1220_bitbang_readback) {
        Serial.print(" 0x");
        if (value < 0x10u) Serial.print('0');
        Serial.print(value, HEX);
    }
    Serial.println();
    int miso_pullup = LOW;
    int miso_pulldown = LOW;
    read_pin_pull_response(SPM_PIN_ADC_MISO, &miso_pullup, &miso_pulldown);
    Serial.print("[HWTEST] MISO pull test: pullup=");
    Serial.print(miso_pullup == HIGH ? "HIGH" : "LOW");
    Serial.print(" pulldown=");
    Serial.println(miso_pulldown == HIGH ? "HIGH" : "LOW");
    Serial.print("[HWTEST] ADS1220 DRDY level: ");
    Serial.println(digitalRead(SPM_PIN_ADC_DRDY) == LOW ? "LOW" : "HIGH");

    if (g_ads1220_initialized) {
        for (uint8_t channel = 0u; channel < SPM_ADS1220_CHANNEL_COUNT; ++channel) {
            int32_t raw = 0;
            const spm_ads1220_status_t status =
                spm_ads1220_read_channel(&g_ads1220, channel, &raw);
            Serial.print("[HWTEST] ADS1220 channel ");
            Serial.print(channel);
            Serial.print(": ");
            if (status == SPM_ADS1220_OK) {
                Serial.print("PASS, raw=");
                Serial.println(raw);
            } else {
                Serial.print("FAIL, status=");
                Serial.println(static_cast<int>(status));
            }
        }
    }
    Serial.flush();
}

}  // namespace

void setup()
{
    Serial.begin(115200);
    const uint32_t serial_wait_start_ms = millis();
    while (!Serial && (millis() - serial_wait_start_ms) < 5000u) {
        delay(10u);
    }

    pinMode(LED_BUILTIN, OUTPUT);
    digitalWrite(LED_BUILTIN, HIGH);

    /* 固件要求 SCL 使用 D18/板上 115，而不是开发板默认的 D3/020。 */
    Wire.setPins(SPM_PIN_I2C_SDA, SPM_PIN_I2C_SCL);
    Wire.begin();
    Wire.setClock(100000u);

    g_ads1220_initialized = initialize_ads1220(SPM_PIN_ADC_MISO, SPM_PIN_ADC_MOSI);
    if (!g_ads1220_initialized) {
        g_ads1220_initialized = initialize_ads1220(SPM_PIN_ADC_MOSI, SPM_PIN_ADC_MISO);
        g_ads1220_mosi_miso_swapped = g_ads1220_initialized;
    }
    if (!g_ads1220_initialized) {
        g_ads1220_bitbang_passed =
            bitbang_ads1220_probe(SPM_PIN_ADC_MISO, SPM_PIN_ADC_MOSI) ||
            bitbang_ads1220_probe(SPM_PIN_ADC_MOSI, SPM_PIN_ADC_MISO);
        g_ads1220_drdy_as_miso_passed =
            !g_ads1220_bitbang_passed &&
            bitbang_ads1220_probe(SPM_PIN_ADC_DRDY, SPM_PIN_ADC_MOSI);
    }
    Serial.println("[HWTEST] Spider Power Meter hardware diagnostic started.");
    report_hardware();
    g_last_report_ms = millis();
}

void loop()
{
    const uint32_t now_ms = millis();
    if ((now_ms - g_last_report_ms) >= kReportIntervalMs) {
        g_last_report_ms = now_ms;
        digitalWrite(LED_BUILTIN, !digitalRead(LED_BUILTIN));
        report_hardware();
    }
    delay(10u);
}
