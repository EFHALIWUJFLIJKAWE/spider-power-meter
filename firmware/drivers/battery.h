#ifndef SPM_BATTERY_H
#define SPM_BATTERY_H

void spm_battery_init(void);
float spm_battery_read_voltage(void);
unsigned spm_battery_percent_from_voltage(float voltage_v);

#endif
