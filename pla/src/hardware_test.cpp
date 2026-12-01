#include <Arduino.h>
#include <SPI.h>
#include <Wire.h>
extern "C" {
#include "drivers/ads1220.h"
}
#include "spm_board_profile.h"

namespace {
spm_ads1220_t adc = {};
uint32_t spi_hz = 1000000u;
uint32_t sequence = 0;
uint8_t readback[4] = {};
bool saw_readback = false;

bool transfer(void *, const uint8_t *tx, uint8_t *rx, size_t length)
{
    if (!tx || !rx || !length) return false;
    SPI.beginTransaction(SPISettings(spi_hz, MSBFIRST, SPI_MODE1));
    digitalWrite(SPM_PIN_ADC_CS, LOW);
    for (size_t i = 0; i < length; ++i) rx[i] = SPI.transfer(tx[i]);
    digitalWrite(SPM_PIN_ADC_CS, HIGH);
    SPI.endTransaction();
    if (tx[0] == 0x23u && length == 5u) {
        memcpy(readback, rx + 1, 4);
        saw_readback = true;
    }
    return true;
}

void report_adc(uint32_t frequency)
{
    spi_hz = frequency;
    saw_readback = false;
    const spm_ads1220_transport_t transport = {
        nullptr, transfer,
        [](void *) -> bool { return digitalRead(SPM_PIN_ADC_DRDY) == LOW; },
        [](void *, uint32_t us) { delayMicroseconds(us); },
        [](void *) -> uint32_t { return micros(); },
    };
    const spm_ads1220_config_t config = {
        SPM_ADS1220_GAIN_64, SPM_ADS1220_DATA_RATE_330_SPS, true, 10000u,
    };
    const auto status = spm_ads1220_init(&adc, &transport, &config);
    Serial.print("[HWTEST] ADS1220 hz="); Serial.print(frequency);
    Serial.print(" initStatus="); Serial.print(static_cast<int>(status));
    Serial.print(" registers=");
    if (saw_readback) {
        for (uint8_t value : readback) {
            if (value < 16) Serial.print('0');
            Serial.print(value, HEX); Serial.print(' ');
        }
    } else Serial.print("NOT_READ ");
    Serial.print("expected=0C 80 40 00 DRDY=");
    Serial.println(digitalRead(SPM_PIN_ADC_DRDY));
    if (status != SPM_ADS1220_OK) return;
    for (uint8_t channel = 0; channel < 2; ++channel) {
        int32_t raw = 0;
        const auto result = spm_ads1220_read_channel(&adc, channel, &raw);
        Serial.print("[HWTEST] channel="); Serial.print(channel);
        Serial.print(" status="); Serial.print(static_cast<int>(result));
        if (result == SPM_ADS1220_OK) {
            Serial.print(" raw="); Serial.print(raw);
            Serial.print(" saturated=");
            Serial.print(raw == 8388607 || raw == -8388608 ? "yes" : "no");
        }
        Serial.println();
    }
}

void report_imu()
{
    // ACK alone is not proof of an MPU6050. Check both supported addresses
    // and the identity byte; do not probe unrelated devices or alternate pins.
    const uint8_t addresses[] = {0x68, 0x69};
    for (uint8_t address : addresses) {
        Wire.beginTransmission(address);
        Wire.write(0x75);
        const uint8_t status = Wire.endTransmission(false);
        Serial.print("[HWTEST] MPU address=0x"); Serial.print(address, HEX);
        if (status != 0) {
            Serial.print(" I2C_error="); Serial.println(status);
            continue;
        }
        if (Wire.requestFrom(address, static_cast<uint8_t>(1), true) != 1) {
            Serial.println(" SHORT_READ");
            continue;
        }
        const uint8_t identity = Wire.read();
        Serial.print(" WHO_AM_I=0x"); Serial.print(identity, HEX);
        Serial.println(identity == 0x68 ? " MPU6050_ID_PASS" :
                       identity == 0x70 ? " MPU6500_ID_PASS" : " ID_MISMATCH");
    }
}
}

void setup()
{
    Serial.begin(115200);
    const uint32_t start = millis();
    while (!Serial && millis() - start < 5000u) delay(10);
    digitalWrite(SPM_PIN_ADC_CS, HIGH);
    pinMode(SPM_PIN_ADC_CS, OUTPUT);
    pinMode(SPM_PIN_ADC_MISO, INPUT);
    pinMode(SPM_PIN_ADC_DRDY, INPUT);
    digitalWrite(SPM_PIN_BRIDGE_EN, SPM_BRIDGE_EN_ACTIVE_LEVEL);
    pinMode(SPM_PIN_BRIDGE_EN, OUTPUT);
    delay(100);
    SPI.setPins(SPM_PIN_ADC_MISO, SPM_PIN_ADC_SCK, SPM_PIN_ADC_MOSI);
    SPI.begin();
    Wire.setPins(SPM_PIN_I2C_SDA, SPM_PIN_I2C_SCL);
    Wire.begin();
    Wire.setClock(100000);
}

void loop()
{
    Serial.print("[HWTEST v2 fixed-pins] sequence="); Serial.println(++sequence);
    report_imu();
    report_adc(1000000u);
    report_adc(100000u);
    Serial.println("[HWTEST] END; register success does not validate bridge accuracy.");
    delay(2000);
}
