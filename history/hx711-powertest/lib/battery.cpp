/**
 * Battery Management Implementation
 * powertest - nRF52840 Power Meter
 * 
 * Handles battery voltage detection and percentage calculation
 * for nice!nano v2.0
 */

#include <Arduino.h>
#include "sensor.h"
#include "config.h"

bool battery_init() {
    // pin mode is automatically set by analogRead
    // nice!nano v2 battery detection is through A3 (P0.04)
    
#ifdef DEBUG
    Serial.println(F("Battery monitoring initialized"));
#endif
    
    return true;
}

bool battery_read(BatteryStatus* status) {
    if (!status) return false;
    
    // Read analog value
    uint16_t raw = analogRead(VBATPIN);
    
    // Convert to voltage
    // nice!nano v2: Vbat = Vmeas * (R1+R2)/R2 * (Vref/1024)
    // where R1=2M, R2=806k, Vref=3.3V
    // multiplier = 1.403
    
    status->voltage = adc_to_voltage(raw, VREF, ADC_RESOLUTION);
    status->voltage *= VDIV_MULTIPLIER;
    
    // Get percentage based on voltage
    status->percentage = battery_percentage(status->voltage);
    
    status->nanos = micros() * 1000UL;
    
    return true;
}

uint8_t battery_percentage(float voltage) {
    // LiPo battery voltage to percentage mapping
    // For 1S LiPo (3.7V nominal):
    // 4.2V = 100% (fully charged)
    // 3.0V = 0% (dead)
    
    if (voltage >= 4.2f) return 100;
    if (voltage >= 4.1f) return 100;
    if (voltage >= 3.95f) return 90;
    if (voltage >= 3.80f) return 80;
    if (voltage >= 3.70f) return 70;
    if (voltage >= 3.60f) return 60;
    if (voltage >= 3.50f) return 50;
    if (voltage >= 3.40f) return 40;
    if (voltage >= 3.30f) return 30;
    if (voltage >= 3.20f) return 20;
    if (voltage >= 3.10f) return 10;
    if (voltage >= 3.0f)  return 5;
    return 0;
}

uint16_t adc_read_raw(uint8_t pin) {
    return analogRead(pin);
}

float adc_to_voltage(uint16_t raw, float vref, uint16_t resolution) {
    return (float)raw * vref / (float)resolution;
}

/**
 * Optional: More detailed battery monitoring functions
 */

// Tracking for battery voltage trend
static float battery_history[10] = {0};
static uint8_t history_index = 0;

/**
 * Get averaged battery voltage for noise filtering
 */
float battery_get_averaged() {
    // Circular buffer averaging
    battery_history[history_index] = adc_to_voltage(
        analogRead(VBATPIN), VREF, ADC_RESOLUTION
    ) * VDIV_MULTIPLIER;
    
    history_index = (history_index + 1) % 10;
    
    float sum = 0;
    for (int i = 0; i < 10; i++) {
        sum += battery_history[i];
    }
    
    return sum / 10.0f;
}

/**
 * Detect battery state
 * Returns: 1 (charging/good), 0 (critical), -1 (unknown)
 */
int8_t battery_get_state(float voltage) {
    if (voltage > 3.2f) return 1;  // Good
    if (voltage > 3.0f) return 0;  // Critical
    return -1;  // Dead
}
