#include <stdio.h>

#include "accel.h"
#include "app_config.h"
#include "battery.h"
#include "ble_cps.h"
#include "calibration.h"
#include "cadence_calc.h"
#include "filters.h"
#include "power_calc.h"
#include "power_meter_state.h"
#include "strain_adc.h"
#include "torque_calc.h"

int main(void)
{
    spm_power_meter_state_t state = {0};
    spm_calibration_t calibration = spm_calibration_default();
    spm_lowpass_filter_t torque_filter;
    spm_cadence_tracker_t cadence;
    int32_t raw_counts[SPM_STRAIN_ADC_MAX_CHANNELS] = {0};
    spm_torque_result_t torque_result;

    spm_lowpass_filter_init(&torque_filter, SPM_TORQUE_FILTER_ALPHA);
    spm_cadence_init(&cadence);
    spm_strain_adc_init();
    spm_accel_init();
    spm_battery_init();
    spm_ble_cps_init();

    /* 仅供主机模拟器使用的显式夹具标定；真实固件不会把默认参数视为有效标定。 */
    calibration.valid = true;
    state.raw_zero = calibration.zero_offset[0];
    state.temperature_c = SPM_DEFAULT_TEMPERATURE_REF_C;
    state.battery_v = spm_battery_read_voltage();
    state.is_calibrated = calibration.valid;

    for (unsigned sample = 0; sample < 10; ++sample) {
        const uint32_t now_ms = sample * 500u;

        for (uint8_t channel = 0; channel < calibration.channel_count; ++channel) {
            raw_counts[channel] = spm_strain_adc_read_raw(channel);
        }

        state.raw_adc = raw_counts[0];
        (void)spm_torque_from_channels(
            raw_counts,
            calibration.channel_count,
            &calibration,
            state.temperature_c,
            &torque_result);
        state.filtered_adc = torque_result.fused_counts;
        state.torque_nm = spm_lowpass_filter_apply(&torque_filter, torque_result.torque_nm);
        state.torque_nm = spm_torque_clamp_static(state.torque_nm, spm_accel_is_moving());

        if ((sample % 2u) == 0u) {
            spm_cadence_on_revolution(&cadence, now_ms);
        }

        spm_cadence_update_timeout(&cadence, now_ms, SPM_STATIC_POWER_ZERO_TIMEOUT_MS);
        state.cadence_rpm = cadence.cadence_rpm;
        state.angular_velocity_rad_s = spm_angular_velocity_from_cadence(state.cadence_rpm);
        state.power_w = spm_power_from_torque_and_cadence(state.torque_nm, state.cadence_rpm);
        state.is_moving = spm_accel_is_moving() || state.cadence_rpm > 0.0f;

        if (!state.is_moving) {
            state.power_w = 0.0f;
        }

        spm_ble_cps_publish_measurement(
            (int16_t)state.power_w,
            cadence.cumulative_revolutions,
            cadence.last_event_time_1_1024s,
            state.cadence_rpm);

        printf("raw=%ld filtered=%.2f torque=%.3fNm cadence=%.1frpm power=%.1fW battery=%.2fV\n",
               (long)state.raw_adc,
               state.filtered_adc,
               state.torque_nm,
               state.cadence_rpm,
               state.power_w,
               state.battery_v);
    }

    return 0;
}
