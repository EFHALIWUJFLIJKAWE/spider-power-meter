#include "imu_cadence.h"

#include <math.h>
#include <string.h>

#include "app_config.h"

static float clampf(float value, float minimum, float maximum)
{
    if (value < minimum) return minimum;
    if (value > maximum) return maximum;
    return value;
}

static int8_t sign_of(float value)
{
    return value >= 0.0f ? 1 : -1;
}

float spm_imu_select_gyro_axis(const float gyro_dps[3], uint8_t axis)
{
    if (gyro_dps == 0 || axis >= 3u || !isfinite(gyro_dps[axis])) return 0.0f;
    return gyro_dps[axis];
}

void spm_imu_rotation_axis_init(spm_imu_rotation_axis_t *axis)
{
    if (axis != 0) memset(axis, 0, sizeof(*axis));
}

float spm_imu_project_rotation_dps(
    spm_imu_rotation_axis_t *axis,
    const float gyro_dps[3])
{
    float magnitude;
    if (axis == 0 || gyro_dps == 0 ||
        !isfinite(gyro_dps[0]) || !isfinite(gyro_dps[1]) || !isfinite(gyro_dps[2])) {
        return 0.0f;
    }
    magnitude = sqrtf(gyro_dps[0] * gyro_dps[0] +
                      gyro_dps[1] * gyro_dps[1] +
                      gyro_dps[2] * gyro_dps[2]);
    if (!isfinite(magnitude) || magnitude < SPM_IMU_GYRO_MOVING_MIN_DPS) return 0.0f;
    if (!axis->initialized) {
        axis->axis_x = gyro_dps[0] / magnitude;
        axis->axis_y = gyro_dps[1] / magnitude;
        axis->axis_z = gyro_dps[2] / magnitude;
        axis->initialized = true;
    }
    return gyro_dps[0] * axis->axis_x +
           gyro_dps[1] * axis->axis_y +
           gyro_dps[2] * axis->axis_z;
}

static void clear_estimate(spm_cadence_estimate_t *estimate)
{
    if (estimate != 0) {
        memset(estimate, 0, sizeof(*estimate));
        estimate->low_confidence = true;
    }
}

static void invalidate_motion(spm_imu_cadence_t *tracker)
{
    /* 保留已标定零偏及有效采样时间，但不能跨越缺失数据拼接角度或停转计时。 */
    tracker->moving = false;
    tracker->cadence_rpm = 0.0f;
    tracker->accumulated_angle_deg = 0.0f;
    tracker->filtered_speed_dps = 0.0f;
    tracker->previous_speed_dps = 0.0f;
    tracker->previous_corrected_dps = 0.0f;
    tracker->low_speed_since_ms = 0u;
    tracker->direction = 0;
    tracker->direction_candidate = 0;
    tracker->direction_streak = 0u;
    tracker->low_confidence = true;
    if (!tracker->calibrated) {
        tracker->bias_sum_dps = 0.0f;
        tracker->bias_sample_count = 0u;
    }
}

void spm_imu_cadence_init(spm_imu_cadence_t *tracker)
{
    if (tracker == 0) return;
    memset(tracker, 0, sizeof(*tracker));
    tracker->low_confidence = true;
}

bool spm_imu_cadence_update_sample(
    spm_imu_cadence_t *tracker,
    const spm_imu_sample_t *sample,
    spm_cadence_estimate_t *estimate)
{
    float magnitude_g;
    float corrected_dps;
    float limited_dps;
    float previous_filtered_dps;
    float speed_abs_dps;
    uint32_t elapsed_ms;
    bool revolution = false;

    clear_estimate(estimate);
    if (tracker == 0 || sample == 0 ||
        !isfinite(sample->gyro_axis_dps) ||
        !isfinite(sample->accel_x_g) ||
        !isfinite(sample->accel_y_g) ||
        !isfinite(sample->accel_z_g) ||
        fabsf(sample->gyro_axis_dps) > SPM_IMU_GYRO_MAX_DPS) {
        if (tracker != 0) invalidate_motion(tracker);
        return false;
    }

    magnitude_g = sqrtf(sample->accel_x_g * sample->accel_x_g +
                        sample->accel_y_g * sample->accel_y_g +
                        sample->accel_z_g * sample->accel_z_g);
    if (!isfinite(magnitude_g)) {
        invalidate_motion(tracker);
        return false;
    }
    elapsed_ms = sample->timestamp_ms - tracker->last_sample_ms;
    if (tracker->bias_sample_count > 0u &&
        (elapsed_ms == 0u || elapsed_ms > SPM_IMU_MAX_SAMPLE_GAP_MS)) {
        invalidate_motion(tracker);
        if (elapsed_ms == 0u) goto publish;
    }
    /* 预热中的有效数据也要更新时间，否则前端把零偏学习误报为采样超时。 */
    tracker->last_sample_ms = sample->timestamp_ms;
    if (tracker->accel_magnitude_lp_g == 0.0f) {
        tracker->accel_magnitude_lp_g = magnitude_g;
    } else {
        tracker->accel_magnitude_lp_g =
            tracker->accel_magnitude_lp_g * 0.849f + magnitude_g * 0.151f;
    }
    tracker->vibration_g = tracker->vibration_g * 0.398f +
                           fabsf(magnitude_g - tracker->accel_magnitude_lp_g) * 0.602f;
    tracker->shock_detected =
        fabsf(magnitude_g - tracker->accel_magnitude_lp_g) >= SPM_IMU_SHOCK_THRESHOLD_G;

    if (!tracker->calibrated) {
        if (fabsf(sample->gyro_axis_dps) <= SPM_IMU_GYRO_BIAS_MAX_DPS &&
            tracker->vibration_g < SPM_IMU_VIBRATION_THRESHOLD_G) {
            tracker->bias_sum_dps += sample->gyro_axis_dps;
            tracker->bias_sample_count++;
            if (tracker->bias_sample_count >= SPM_IMU_GYRO_BIAS_SAMPLES) {
                tracker->gyro_bias_dps =
                    tracker->bias_sum_dps / (float)tracker->bias_sample_count;
                tracker->calibrated = true;
                tracker->last_sample_ms = sample->timestamp_ms;
            }
        } else {
            tracker->bias_sum_dps = 0.0f;
            tracker->bias_sample_count = 0u;
        }
        tracker->low_confidence = true;
        goto publish;
    }

    if (elapsed_ms == 0u || elapsed_ms > SPM_IMU_MAX_SAMPLE_GAP_MS) {
        invalidate_motion(tracker);
        goto publish;
    }

    corrected_dps = sample->gyro_axis_dps - tracker->gyro_bias_dps;
    const bool alternating_impulse =
        corrected_dps * tracker->previous_corrected_dps < 0.0f &&
        fabsf(corrected_dps) >= SPM_IMU_GYRO_MOVING_MIN_DPS &&
        fabsf(tracker->previous_corrected_dps) >= SPM_IMU_GYRO_MOVING_MIN_DPS;
    tracker->previous_corrected_dps = corrected_dps;
    if (alternating_impulse) {
        limited_dps = 0.0f;
        tracker->shock_detected = true;
        if (tracker->vibration_g < SPM_IMU_VIBRATION_THRESHOLD_G) {
            tracker->vibration_g = SPM_IMU_VIBRATION_THRESHOLD_G;
        }
    } else {
        limited_dps = clampf(
            corrected_dps,
            tracker->previous_speed_dps -
                SPM_IMU_MAX_ANGULAR_ACCEL_DPS2 * (float)elapsed_ms / 1000.0f,
            tracker->previous_speed_dps +
                SPM_IMU_MAX_ANGULAR_ACCEL_DPS2 * (float)elapsed_ms / 1000.0f);
    }
    /* 冲击只降低可信度并暂停整圈积分；角速度仍按加速度上限跟踪。
     * 否则起步或手持台架测试连续触发冲击时，速度会永远冻结在 0。 */
    tracker->previous_speed_dps = limited_dps;
    previous_filtered_dps = tracker->filtered_speed_dps;
    tracker->filtered_speed_dps =
        tracker->filtered_speed_dps * 0.398f + limited_dps * 0.602f;
    speed_abs_dps = fabsf(tracker->filtered_speed_dps);

    if (fabsf(limited_dps) >= SPM_IMU_GYRO_MOVING_MIN_DPS) {
        const int8_t candidate = sign_of(limited_dps);
        if (candidate == tracker->direction_candidate) {
            if (tracker->direction_streak < UINT8_MAX) tracker->direction_streak++;
        } else {
            tracker->direction_candidate = candidate;
            tracker->direction_streak = 1u;
        }
        if (tracker->direction_streak >= SPM_IMU_DIRECTION_CONFIRM_SAMPLES &&
            tracker->direction != candidate) {
            tracker->direction = candidate;
            tracker->accumulated_angle_deg = 0.0f;
        }
    }

    if (fabsf(corrected_dps) <= SPM_IMU_GYRO_STOP_DPS || alternating_impulse) {
        if (tracker->low_speed_since_ms == 0u) {
            tracker->low_speed_since_ms = sample->timestamp_ms;
        } else if ((sample->timestamp_ms - tracker->low_speed_since_ms) >=
                   SPM_IMU_STOP_CONFIRM_MS) {
            tracker->moving = false;
            tracker->cadence_rpm = 0.0f;
            tracker->accumulated_angle_deg = 0.0f;
            tracker->direction = 0;
            tracker->direction_streak = 0u;
        }
    } else {
        tracker->low_speed_since_ms = 0u;
        if (speed_abs_dps >= SPM_IMU_GYRO_MOVING_MIN_DPS && tracker->direction != 0) {
            tracker->moving = true;
        }
    }

    if (!tracker->moving) {
        if (fabsf(corrected_dps) <= SPM_IMU_GYRO_BIAS_MAX_DPS &&
            tracker->vibration_g < SPM_IMU_VIBRATION_THRESHOLD_G) {
            tracker->gyro_bias_dps =
                tracker->gyro_bias_dps * 0.9968f + sample->gyro_axis_dps * 0.0032f;
        }
        tracker->low_confidence = true;
        goto publish;
    }

    tracker->cadence_rpm = clampf(speed_abs_dps / 6.0f, 0.0f, 240.0f);
    tracker->low_confidence = tracker->shock_detected ||
                              tracker->vibration_g >= SPM_IMU_VIBRATION_THRESHOLD_G;

    if (!tracker->shock_detected && sign_of(tracker->filtered_speed_dps) == tracker->direction) {
        const float average_speed =
            0.5f * (previous_filtered_dps + tracker->filtered_speed_dps);
        tracker->accumulated_angle_deg += average_speed * (float)elapsed_ms / 1000.0f;
        if (fabsf(tracker->accumulated_angle_deg) >= 360.0f) {
            tracker->accumulated_angle_deg = fmodf(tracker->accumulated_angle_deg, 360.0f);
            revolution = true;
        }
    }

publish:
    if (estimate != 0) {
        estimate->cadence_rpm = tracker->cadence_rpm;
        estimate->vibration_g = tracker->vibration_g;
        estimate->moving = tracker->moving;
        estimate->shock_detected = tracker->shock_detected;
        estimate->low_confidence = tracker->low_confidence;
        estimate->revolution_event = revolution;
    }
    return revolution;
}

bool spm_imu_cadence_update(
    spm_imu_cadence_t *tracker,
    float gyro_axis_dps,
    uint32_t timestamp_ms)
{
    const spm_imu_sample_t sample = {
        0.0f, 0.0f, 1.0f, gyro_axis_dps, NAN, timestamp_ms};
    return spm_imu_cadence_update_sample(tracker, &sample, 0);
}
