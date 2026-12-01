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
    float angular_velocity_rad_s;
    float angle_deg;
    bool accel_fusion_active;
} spm_cadence_estimate_t;

/* 200 Hz 短历史只用于桥路时间对齐，不回写踏频状态机。 */
#define SPM_IMU_OMEGA_HISTORY_SIZE 8u
typedef struct {
    uint32_t time_us[SPM_IMU_OMEGA_HISTORY_SIZE];
    float rad_s[SPM_IMU_OMEGA_HISTORY_SIZE];
    uint8_t count;
    uint8_t next;
} spm_imu_omega_history_t;

typedef enum {
    SPM_IMU_OMEGA_UNAVAILABLE = 0,  /* 缺少可信时间配对，不能当成 0 rad/s。 */
    SPM_IMU_OMEGA_MATCHED,          /* 命中真实观测，或用前后观测插值。 */
    SPM_IMU_OMEGA_HELD             /* 目标稍晚于最后观测，短时沿用该值。 */
} spm_imu_omega_match_t;

void spm_imu_omega_push(spm_imu_omega_history_t *history, uint32_t time_us, float rad_s);
spm_imu_omega_match_t spm_imu_omega_at(
    const spm_imu_omega_history_t *history, uint32_t time_us, float *rad_s);

typedef struct {
    float axis_x;
    float axis_y;
    float axis_z;
    bool initialized;
    /* 先在静止状态学习三轴零偏，再用连续同向旋转确认安装轴。
     * 不能把尚未投影时的 0 当作陀螺仪真实零偏。 */
    float bias_dps[3];
    float bias_sum_dps[3];
    float bias_sum_squared_dps[3];
    float bias_reference_accel_g[3];
    float candidate_axis[3];
    float candidate_axis_sum[3];
    uint32_t bias_started_ms;
    uint32_t candidate_started_ms;
    uint32_t last_observation_ms;
    uint16_t bias_count;
    uint16_t candidate_count;
    bool bias_calibrated;
    bool observation_initialized;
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
    float plane_u[3];
    float plane_v[3];
    float angle_deg;
    float fusion_correction_dps;
    bool plane_initialized;
    bool angle_initialized;
    bool gravity_aligned;
    bool accel_fusion_active;
} spm_imu_cadence_t;

void spm_imu_cadence_init(spm_imu_cadence_t *tracker);

float spm_imu_select_gyro_axis(const float gyro_dps[3], uint8_t axis);
void spm_imu_rotation_axis_init(spm_imu_rotation_axis_t *axis);
float spm_imu_project_rotation_dps(
    spm_imu_rotation_axis_t *axis,
    const float gyro_dps[3]);

/* 实机入口。false 表示静止零偏尚未完成/输入无效，不允许输出有效踏频。 */
bool spm_imu_prepare_rotation_sample(
    spm_imu_rotation_axis_t *axis,
    const float gyro_dps[3], const float accel_g[3], uint32_t timestamp_ms,
    float *projected_dps);
/* 安装轴确认后建立垂直平面，适配任意安装角度，不硬编码 X/Y 平面。 */
bool spm_imu_cadence_set_rotation_axis(
    spm_imu_cadence_t *tracker, const spm_imu_rotation_axis_t *axis);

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
