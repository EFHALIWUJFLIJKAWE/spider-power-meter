#ifndef SPM_IMU_CADENCE_H
#define SPM_IMU_CADENCE_H

#include <stdbool.h>
#include <stdint.h>

typedef struct {
    float accel_x_g;
    float accel_y_g;
    float accel_z_g;
    float gyro_axis_dps;
    float temperature_c;
    uint32_t timestamp_ms;
} spm_imu_sample_t;

typedef struct {
    float cadence_rpm;
    float vibration_g;
    bool moving;
    bool shock_detected;
    bool low_confidence;
    bool revolution_event;
} spm_cadence_estimate_t;

typedef struct {
    float axis_x;
    float axis_y;
    float axis_z;
    bool initialized;
} spm_imu_rotation_axis_t;

typedef struct {
    float gyro_bias_dps;
    float accumulated_angle_deg;
    float filtered_speed_dps;
    float previous_speed_dps;
    float previous_corrected_dps;
    float bias_sum_dps;
    float accel_magnitude_lp_g;
    float vibration_g;
    float cadence_rpm;
    uint32_t last_sample_ms;
    uint32_t low_speed_since_ms;
    uint16_t bias_sample_count;
    uint8_t direction_streak;
    int8_t direction;
    int8_t direction_candidate;
    bool calibrated;
    bool moving;
    bool shock_detected;
    bool low_confidence;
} spm_imu_cadence_t;

void spm_imu_cadence_init(spm_imu_cadence_t *tracker);

float spm_imu_select_gyro_axis(const float gyro_dps[3], uint8_t axis);
void spm_imu_rotation_axis_init(spm_imu_rotation_axis_t *axis);
float spm_imu_project_rotation_dps(
    spm_imu_rotation_axis_t *axis,
    const float gyro_dps[3]);

bool spm_imu_cadence_update_sample(
    spm_imu_cadence_t *tracker,
    const spm_imu_sample_t *sample,
    spm_cadence_estimate_t *estimate);

/* Compatibility wrapper for older callers without accelerometer samples. */
bool spm_imu_cadence_update(
    spm_imu_cadence_t *tracker,
    float gyro_axis_dps,
    uint32_t timestamp_ms);

#endif
