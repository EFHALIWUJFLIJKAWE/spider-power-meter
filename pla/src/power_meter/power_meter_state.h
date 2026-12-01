#ifndef SPM_POWER_METER_STATE_H
#define SPM_POWER_METER_STATE_H

#include <stdbool.h>
#include <stdint.h>

typedef struct {
    int32_t raw_adc;
    int32_t raw_zero;
    float filtered_adc;
    float temperature_c;
    float torque_nm;
    float cadence_rpm;
    float angular_velocity_rad_s;
    float power_w;
    float battery_v;
    uint32_t cumulative_crank_revolutions;
    uint16_t last_crank_event_time_1_1024s;
    bool is_moving;
    bool is_calibrated;
} spm_power_meter_state_t;

#endif
