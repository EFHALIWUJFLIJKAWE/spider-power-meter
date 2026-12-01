#include "imu_cadence.h"

#include <math.h>
#include <string.h>

#include "app_config.h"

/* 这些时间戳来自同一 micros 时钟。只比较环内的短时间差，允许 uint32_t 回卷。 */
void spm_imu_omega_push(spm_imu_omega_history_t *history, uint32_t time_us, float rad_s)
{
    const uint8_t capacity = SPM_IMU_OMEGA_HISTORY_SIZE;
    if (history == 0 || !isfinite(rad_s) || rad_s < 0.0f) return;
    if (history->count != 0u) {
        const uint8_t newest = (uint8_t)((history->next + capacity - 1u) % capacity);
        const uint32_t dt = time_us - history->time_us[newest];
        /* 重复时间和倒序都不要入环；正常跨过计时器回卷时，差值仍很小。
         * 间隔过长就以本次观测为新起点，防止拿断流前后的速度拼接。 */
        if (dt == 0u || dt > UINT32_MAX / 2u) return;
        if (dt > SPM_IMU_ALIGNMENT_MAX_GAP_US) history->count = 0u;
    }
    history->time_us[history->next] = time_us;
    history->rad_s[history->next] = rad_s;
    history->next = (uint8_t)((history->next + 1u) % capacity);
    if (history->count < capacity) ++history->count;
}

spm_imu_omega_match_t spm_imu_omega_at(
    const spm_imu_omega_history_t *history, uint32_t time_us, float *rad_s)
{
    const uint8_t capacity = SPM_IMU_OMEGA_HISTORY_SIZE;
    if (history == 0 || rad_s == 0 || history->count == 0u) return SPM_IMU_OMEGA_UNAVAILABLE;
    const uint8_t newest = (uint8_t)((history->next + capacity - 1u) % capacity);
    const uint32_t since_newest = time_us - history->time_us[newest];
    /* 只对略晚于最新观测的目标做短时保持；目标在历史内则向下找插值区间。 */
    if (since_newest <= SPM_IMU_ALIGNMENT_MAX_HOLD_US) {
        *rad_s = history->rad_s[newest];
        return since_newest == 0u ? SPM_IMU_OMEGA_MATCHED : SPM_IMU_OMEGA_HELD;
    }

    uint8_t previous = (uint8_t)((history->next + capacity - history->count) % capacity);
    for (uint8_t i = 1u; i < history->count; ++i) {
        const uint8_t next = (uint8_t)((previous + 1u) % capacity);
        const uint32_t dt = history->time_us[next] - history->time_us[previous];
        const uint32_t offset = time_us - history->time_us[previous];
        /* offset 在 [0, dt] 内才算被这两条观测夹住；不向历史起点之前外推。 */
        if (dt != 0u && dt <= SPM_IMU_ALIGNMENT_MAX_GAP_US && offset <= dt) {
            const float fraction = (float)offset / (float)dt;
            *rad_s = history->rad_s[previous] + fraction *
                (history->rad_s[next] - history->rad_s[previous]);
            return SPM_IMU_OMEGA_MATCHED;
        }
        previous = next;
    }
    return SPM_IMU_OMEGA_UNAVAILABLE;
}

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
    if (!isfinite(magnitude)) return 0.0f;
    if (!axis->initialized) {
        if (magnitude < SPM_IMU_GYRO_MOVING_MIN_DPS) return 0.0f;
        axis->axis_x = gyro_dps[0] / magnitude;
        axis->axis_y = gyro_dps[1] / magnitude;
        axis->axis_z = gyro_dps[2] / magnitude;
        axis->initialized = true;
    }
    return gyro_dps[0] * axis->axis_x +
           gyro_dps[1] * axis->axis_y +
           gyro_dps[2] * axis->axis_z;
}

static float dot3(const float a[3], const float b[3])
{
    return a[0] * b[0] + a[1] * b[1] + a[2] * b[2];
}

static float time_alpha(uint32_t elapsed_ms, float tau_ms)
{
    /* 用实际 dt 定义滤波时间常数，200 Hz 与 25 Hz 不会变成不同的算法。 */
    return 1.0f - expf(-(float)elapsed_ms / tau_ms);
}

bool spm_imu_prepare_rotation_sample(
    spm_imu_rotation_axis_t *axis,
    const float gyro_dps[3], const float accel_g[3], uint32_t timestamp_ms,
    float *projected_dps)
{
    float corrected[3], unit[3];
    if (projected_dps != 0) *projected_dps = 0.0f;
    if (axis == 0 || gyro_dps == 0 || accel_g == 0 || projected_dps == 0) return false;
    for (unsigned i = 0u; i < 3u; ++i) {
        if (!isfinite(gyro_dps[i]) || !isfinite(accel_g[i]) ||
            fabsf(gyro_dps[i]) > SPM_IMU_GYRO_MAX_DPS) {
            axis->bias_count = 0u;
            axis->candidate_count = 0u;
            return false;
        }
    }
    const uint32_t dt = timestamp_ms - axis->last_observation_ms;
    if (axis->observation_initialized && dt == 0u) return false;
    if (axis->observation_initialized && dt > SPM_IMU_MAX_SAMPLE_GAP_MS) {
        axis->bias_count = 0u;
        axis->candidate_count = 0u;
    }
    axis->last_observation_ms = timestamp_ms;
    axis->observation_initialized = true;
    if (!axis->bias_calibrated) {
        const float magnitude = sqrtf(dot3(gyro_dps, gyro_dps));
        const float gravity = sqrtf(dot3(accel_g, accel_g));
        float accel_drift2 = 0.0f;
        for (unsigned i = 0u; i < 3u; ++i) {
            const float drift = accel_g[i] - axis->bias_reference_accel_g[i];
            accel_drift2 += drift * drift;
        }
        /* 模长与整段重力方向双重门控，避免把缓慢转动学习为零偏。
         * 开机必须保持盘爪静止；门限仍需实物复核。 */
        if (magnitude > SPM_IMU_GYRO_BIAS_MAX_DPS || fabsf(gravity - 1.0f) > 0.10f) {
            axis->bias_count = 0u;
            return false;
        }
        if (axis->bias_count == 0u || accel_drift2 > 0.0009f) {
            axis->bias_count = 0u;
            axis->bias_started_ms = timestamp_ms;
            memcpy(axis->bias_reference_accel_g, accel_g, sizeof(axis->bias_reference_accel_g));
            memset(axis->bias_sum_dps, 0, sizeof(axis->bias_sum_dps));
            memset(axis->bias_sum_squared_dps, 0, sizeof(axis->bias_sum_squared_dps));
        }
        for (unsigned i = 0u; i < 3u; ++i) {
            axis->bias_sum_dps[i] += gyro_dps[i];
            axis->bias_sum_squared_dps[i] += gyro_dps[i] * gyro_dps[i];
        }
        axis->bias_count++;
        if (timestamp_ms - axis->bias_started_ms < SPM_IMU_VECTOR_BIAS_DURATION_MS ||
            axis->bias_count < SPM_IMU_GYRO_BIAS_SAMPLES) return false;
        float variance = 0.0f;
        for (unsigned i = 0u; i < 3u; ++i) {
            axis->bias_dps[i] = axis->bias_sum_dps[i] / (float)axis->bias_count;
            variance += fmaxf(0.0f, axis->bias_sum_squared_dps[i] / (float)axis->bias_count -
                              axis->bias_dps[i] * axis->bias_dps[i]);
        }
        if (variance > SPM_IMU_VECTOR_BIAS_MAX_STDDEV_DPS * SPM_IMU_VECTOR_BIAS_MAX_STDDEV_DPS) {
            axis->bias_count = 0u;
            return false;
        }
        axis->bias_calibrated = true;
    }
    for (unsigned i = 0u; i < 3u; ++i) corrected[i] = gyro_dps[i] - axis->bias_dps[i];
    if (!axis->initialized) {
        const float speed = sqrtf(dot3(corrected, corrected));
        if (speed < SPM_IMU_GYRO_MOVING_MIN_DPS) {
            axis->candidate_count = 0u;
            return true;
        }
        for (unsigned i = 0u; i < 3u; ++i) unit[i] = corrected[i] / speed;
        if (axis->candidate_count == 0u || dot3(unit, axis->candidate_axis) < 0.98f) {
            memcpy(axis->candidate_axis, unit, sizeof(unit));
            axis->candidate_started_ms = timestamp_ms;
            axis->candidate_count = 0u;
            memset(axis->candidate_axis_sum, 0, sizeof(axis->candidate_axis_sum));
        }
        for (unsigned i = 0u; i < 3u; ++i) axis->candidate_axis_sum[i] += unit[i];
        axis->candidate_count++;
        if (timestamp_ms - axis->candidate_started_ms < SPM_IMU_AXIS_CONFIRM_MS ||
            axis->candidate_count < SPM_IMU_DIRECTION_CONFIRM_SAMPLES) return true;
        /* 确认窗口求平均，不把第一帧噪声固定成永久安装角误差。 */
        const float axis_length = sqrtf(dot3(axis->candidate_axis_sum, axis->candidate_axis_sum));
        axis->axis_x = axis->candidate_axis_sum[0] / axis_length;
        axis->axis_y = axis->candidate_axis_sum[1] / axis_length;
        axis->axis_z = axis->candidate_axis_sum[2] / axis_length;
        axis->initialized = true;
    }
    *projected_dps = spm_imu_project_rotation_dps(axis, corrected);
    return true;
}

bool spm_imu_cadence_set_rotation_axis(
    spm_imu_cadence_t *tracker, const spm_imu_rotation_axis_t *axis)
{
    if (tracker == 0 || axis == 0 || !axis->initialized) return false;
    float n[3] = {axis->axis_x, axis->axis_y, axis->axis_z};
    const float length = sqrtf(dot3(n, n));
    if (!isfinite(length) || length < 0.5f) return false;
    for (unsigned i = 0u; i < 3u; ++i) n[i] /= length;
    unsigned helper = 0u;
    for (unsigned i = 1u; i < 3u; ++i) {
        if (fabsf(n[i]) < fabsf(n[helper])) helper = i;
    }
    for (unsigned i = 0u; i < 3u; ++i) tracker->plane_u[i] = -n[helper] * n[i];
    tracker->plane_u[helper] += 1.0f;
    const float u_length = sqrtf(dot3(tracker->plane_u, tracker->plane_u));
    for (unsigned i = 0u; i < 3u; ++i) tracker->plane_u[i] /= u_length;
    tracker->plane_v[0] = n[1] * tracker->plane_u[2] - n[2] * tracker->plane_u[1];
    tracker->plane_v[1] = n[2] * tracker->plane_u[0] - n[0] * tracker->plane_u[2];
    tracker->plane_v[2] = n[0] * tracker->plane_u[1] - n[1] * tracker->plane_u[0];
    tracker->plane_initialized = true;
    tracker->angle_initialized = false;
    tracker->gravity_aligned = false;
    return true;
}

static float wrap_degrees(float degrees)
{
    degrees = fmodf(degrees, 360.0f);
    return degrees < 0.0f ? degrees + 360.0f : degrees;
}

static float fuse_angle_increment(
    spm_imu_cadence_t *tracker, const spm_imu_sample_t *sample,
    float magnitude_g, float gyro_increment, uint32_t elapsed_ms)
{
    const float accel[3] = {sample->accel_x_g, sample->accel_y_g, sample->accel_z_g};
    const float p = dot3(accel, tracker->plane_u);
    const float q = dot3(accel, tracker->plane_v);
    const bool gravity_usable = tracker->plane_initialized && !tracker->low_confidence &&
        fabsf(magnitude_g - 1.0f) <= SPM_IMU_FUSION_GRAVITY_TOLERANCE_G &&
        p * p + q * q >= SPM_IMU_FUSION_MIN_PLANE_G * SPM_IMU_FUSION_MIN_PLANE_G;
    float predicted = wrap_degrees(tracker->angle_deg + gyro_increment);
    tracker->fusion_correction_dps = 0.0f;
    tracker->accel_fusion_active = false;
    tracker->angle_initialized = true;
    if (gravity_usable) {
        /* 正向本体旋转时重力在本体系反向转动，使用 atan2(-q, p)。
         * 首次对齐只设相位基准，不能凭重力跳变增加累计圈数。 */
        const float observed = wrap_degrees(atan2f(-q, p) * 57.2957795f);
        if (!tracker->gravity_aligned) {
            predicted = observed;
            tracker->gravity_aligned = true;
        } else {
            const float innovation = wrap_degrees(observed - predicted + 180.0f) - 180.0f;
            if (fabsf(innovation) <= SPM_IMU_FUSION_MAX_INNOVATION_DEG) {
                const float correction = clampf(
                    innovation * time_alpha(elapsed_ms, SPM_IMU_FUSION_TIME_CONSTANT_MS),
                    -SPM_IMU_FUSION_MAX_CORRECTION_DPS * (float)elapsed_ms / 1000.0f,
                    SPM_IMU_FUSION_MAX_CORRECTION_DPS * (float)elapsed_ms / 1000.0f);
                predicted = wrap_degrees(predicted + correction);
                gyro_increment += correction;
                tracker->fusion_correction_dps = correction * 1000.0f / (float)elapsed_ms;
                tracker->accel_fusion_active = true;
            }
        }
    }
    tracker->angle_deg = predicted;
    return gyro_increment;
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
    tracker->angle_initialized = false;
    tracker->gravity_aligned = false;
    tracker->accel_fusion_active = false;
    tracker->fusion_correction_dps = 0.0f;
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
    float previous_limited_dps;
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
            tracker->accel_magnitude_lp_g +
            time_alpha(elapsed_ms, SPM_IMU_ACCEL_TIME_CONSTANT_MS) *
                (magnitude_g - tracker->accel_magnitude_lp_g);
    }
    tracker->vibration_g += time_alpha(elapsed_ms, SPM_IMU_SPEED_TIME_CONSTANT_MS) *
        (fabsf(magnitude_g - tracker->accel_magnitude_lp_g) - tracker->vibration_g);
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
    previous_limited_dps = tracker->previous_speed_dps;
    tracker->previous_speed_dps = limited_dps;
    tracker->filtered_speed_dps =
        tracker->filtered_speed_dps + time_alpha(elapsed_ms, SPM_IMU_SPEED_TIME_CONSTANT_MS) *
            (limited_dps - tracker->filtered_speed_dps);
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
            tracker->gravity_aligned = false;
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
            tracker->gyro_bias_dps += time_alpha(elapsed_ms, SPM_IMU_BIAS_TIME_CONSTANT_MS) *
                (sample->gyro_axis_dps - tracker->gyro_bias_dps);
        }
        tracker->low_confidence = true;
        tracker->accel_fusion_active = false;
        tracker->fusion_correction_dps = 0.0f;
        tracker->gravity_aligned = false;
        goto publish;
    }

    tracker->cadence_rpm = clampf(speed_abs_dps / 6.0f, 0.0f, 240.0f);
    tracker->low_confidence = tracker->shock_detected ||
                              tracker->vibration_g >= SPM_IMU_VIBRATION_THRESHOLD_G;

    if (!tracker->shock_detected && sign_of(tracker->filtered_speed_dps) == tracker->direction) {
        /* 相位使用限加速度后的梯形积分；显示低通的相位延迟不能污染圈数。 */
        const float gyro_increment =
            0.5f * (previous_limited_dps + limited_dps) * (float)elapsed_ms / 1000.0f;
        tracker->accumulated_angle_deg += fuse_angle_increment(
            tracker, sample, magnitude_g, gyro_increment, elapsed_ms);
        if (fabsf(tracker->accumulated_angle_deg) >= 360.0f) {
            tracker->accumulated_angle_deg = fmodf(tracker->accumulated_angle_deg, 360.0f);
            revolution = true;
        }
    } else {
        tracker->accel_fusion_active = false;
        tracker->fusion_correction_dps = 0.0f;
        /* 冲击区间不跨段拼接重力相位，下一段重新对齐但不制造整圈事件。 */
        tracker->gravity_aligned = false;
    }

publish:
    if (estimate != 0) {
        estimate->cadence_rpm = tracker->cadence_rpm;
        estimate->vibration_g = tracker->vibration_g;
        estimate->moving = tracker->moving;
        estimate->shock_detected = tracker->shock_detected;
        estimate->low_confidence = tracker->low_confidence;
        estimate->revolution_event = revolution;
        estimate->angular_velocity_rad_s = tracker->moving
            ? fabsf(tracker->filtered_speed_dps + tracker->fusion_correction_dps) * 0.0174532925f
            : 0.0f;
        estimate->angle_deg = tracker->angle_deg;
        estimate->accel_fusion_active = tracker->accel_fusion_active;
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
