#ifndef SPM_SIGNAL_PIPELINE_H
#define SPM_SIGNAL_PIPELINE_H

#include <stdbool.h>
#include <stddef.h>
#include <stdint.h>

#include "calibration.h"
#include "torque_calc.h"

typedef struct {
    int32_t raw_counts[SPM_STRAIN_ADC_MAX_CHANNELS];
    size_t channel_count;
    const spm_calibration_t *calibration;
    float temperature_c;
    float cadence_rpm;
    float vibration_g;
    bool moving;
    bool shock_detected;
    bool measurement_valid;
    /* Caller must affirm fresh, trustworthy motion and temperature observations. */
    bool zero_tracking_allowed;
    uint32_t timestamp_ms;
    /* 独立 IMU 的新鲜连续角速度，不再从整数显示踏频反推功率。
     * false 保留旧事件式调用者的行为；true + 非有限值必须拒绝整帧。 */
    float angular_velocity_rad_s;
    bool angular_velocity_valid;
} spm_signal_pipeline_input_t;

typedef struct {
    float torque_nm;
    float power_w;
    float published_power_w;
    bool vibration_suppressed;
    bool shock_rejected;
    bool deadband_active;
    bool runtime_zero_tracking;
} spm_signal_pipeline_output_t;

typedef struct {
    float filtered_torque_nm;
    float previous_raw_torque_nm;
    float runtime_zero_bias_counts[SPM_STRAIN_ADC_MAX_CHANNELS];
    float zero_window_mean[SPM_STRAIN_ADC_MAX_CHANNELS];
    float zero_window_m2[SPM_STRAIN_ADC_MAX_CHANNELS];
    float zero_window_min[SPM_STRAIN_ADC_MAX_CHANNELS];
    float zero_window_max[SPM_STRAIN_ADC_MAX_CHANNELS];
    float power_history[SPM_POWER_AVERAGE_SAMPLES];
    float published_power_w;
    uint32_t stationary_since_ms;
    uint32_t last_zero_update_ms;
    uint32_t last_sample_ms;
    uint32_t zero_window_started_ms;
    uint32_t zero_window_last_sample_ms;
    uint16_t zero_window_sample_count;
    uint8_t zero_window_channel_mask;
    uint8_t power_history_count;
    uint8_t power_history_index;
    uint8_t innovation_streak;
    int8_t innovation_direction;
    bool torque_initialized;
    bool deadband_active;
    bool vibration_suppressed;
    bool shock_rejected;
    bool runtime_zero_tracking;
    bool stationary_timer_active;
    bool zero_update_initialized;
    bool sample_time_initialized;
    bool zero_window_active;
} spm_signal_pipeline_t;

void spm_signal_pipeline_init(spm_signal_pipeline_t *pipeline);
void spm_signal_pipeline_reset(spm_signal_pipeline_t *pipeline);
/* Discard transient history after missing/rejected data; retain learned RAM zero bias. */
void spm_signal_pipeline_invalidate(spm_signal_pipeline_t *pipeline);
bool spm_signal_pipeline_update(
    spm_signal_pipeline_t *pipeline,
    const spm_signal_pipeline_input_t *input,
    spm_torque_result_t *torque_result,
    spm_signal_pipeline_output_t *output);

typedef struct {
    float filtered_temperature_c;
    uint32_t last_update_ms;
    uint32_t last_valid_ms;
    bool initialized;
    bool stale;
} spm_temperature_filter_t;

void spm_temperature_filter_init(spm_temperature_filter_t *filter, float reference_c);
float spm_temperature_filter_update(
    spm_temperature_filter_t *filter,
    float sample_c,
    bool sample_valid,
    float reference_c,
    uint32_t timestamp_ms);

#endif
