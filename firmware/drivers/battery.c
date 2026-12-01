#include "battery.h"

void spm_battery_init(void)
{
}

float spm_battery_read_voltage(void)
{
    return 3.7f;
}

unsigned spm_battery_percent_from_voltage(float voltage_v)
{
    if (voltage_v <= 3.3f) {
        return 0u;
    }

    if (voltage_v >= 4.2f) {
        return 100u;
    }

    return (unsigned)(((voltage_v - 3.3f) * 100.0f) / 0.9f);
}
