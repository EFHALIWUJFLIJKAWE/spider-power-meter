#include "signal_pipeline.h"

#include <math.h>
#include <string.h>

#include "app_config.h"
#include "power_calc.h"

static float clampf(float value, float minimum, float maximum)
{
    if (value < minimum) return minimum;
    if (value > maximum) return maximum;
    return value;
}

static int8_t innovation_direction(float value)
{
    if (value > SPM_TORQUE_STEP_THRESHOLD_NM) return 1;
    if (value < -SPM_TORQUE_STEP_THRESHOLD_NM) return -1;
    return 0;
}

static uint8_t zero_eligible_channel_mask(
    const spm_signal_pipeline_input_t *input,
    const spm_torque_result_t *result)
{
    float minimum = 0.0f;
    float maximum = 0.0f;
    float anchor_minimum = 0.0f;
    float anchor_maximum = 0.0f;
    bool initialized = false;
    uint8_t expected_mask = 0u;
    spm_torque_result_t anchor;

    /* 静止不等于无载：骑手停踩后仍可能踩住踏板。result 已扣运行时零偏，
     * anchor 用同一原始码值、持久标定及当前温度重算，但不扣 RAM 零偏。
     * 例如实际是 0.37 N·m，扣已学零偏后成 0.33 N·m；只看后者会误过 0.35 N·m 门限。
     * 两套结果都过门限才有资格继续学零，不能保证识别所有低于门限的稳定负载。 */
    if (result->flags != 0u ||
        !spm_torque_from_channels(input->raw_counts, input->channel_count,
                                  input->calibration, input->temperature_c, &anchor) ||
        anchor.flags != 0u || anchor.used_channel_mask != result->used_channel_mask) return 0u;
    for (uint8_t channel = 0u; channel < input->calibration->channel_count; ++channel) {
        if (input->calibration->channel_weight[channel] <= 0.0f) continue;
        if (channel >= input->channel_count ||
            input->raw_counts[channel] <= SPM_ADC_RAW_MIN_COUNTS + SPM_ADC_SATURATION_MARGIN_COUNTS ||
            input->raw_counts[channel] >= SPM_ADC_RAW_MAX_COUNTS - SPM_ADC_SATURATION_MARGIN_COUNTS) {
            return 0u;
        }
        expected_mask |= (uint8_t)(1u << channel);
        const float torque = result->channel_torque_nm[channel];
        const float anchor_torque = anchor.channel_torque_nm[channel];
        if (!isfinite(torque) || fabsf(torque) > SPM_RUNTIME_ZERO_MAX_TORQUE_NM ||
            !isfinite(anchor_torque) || fabsf(anchor_torque) > SPM_RUNTIME_ZERO_MAX_TORQUE_NM) return 0u;
        if (!initialized) {
            minimum = torque;
            maximum = torque;
            anchor_minimum = anchor_torque;
            anchor_maximum = anchor_torque;
            initialized = true;
        } else {
            if (torque < minimum) minimum = torque;
            if (torque > maximum) maximum = torque;
            if (anchor_torque < anchor_minimum) anchor_minimum = anchor_torque;
            if (anchor_torque > anchor_maximum) anchor_maximum = anchor_torque;
        }
    }
    /* 任一有效桥路异常，或两个桥路差异过大，都不能靠加权平均抵消后判成无载。 */
    return initialized && expected_mask == result->used_channel_mask &&
                   (maximum - minimum) <= SPM_RUNTIME_ZERO_CHANNEL_SPREAD_NM &&
                   (anchor_maximum - anchor_minimum) <= SPM_RUNTIME_ZERO_CHANNEL_SPREAD_NM
               ? expected_mask : 0u;
}

static void discard_zero_observations(spm_signal_pipeline_t *pipeline)
{
    pipeline->stationary_since_ms = 0u;
    pipeline->stationary_timer_active = false;
    pipeline->zero_window_active = false;
    pipeline->zero_window_sample_count = 0u;
}

static bool collect_zero_window(
    spm_signal_pipeline_t *pipeline,
    const spm_signal_pipeline_input_t *input,
    uint8_t channel_mask)
{
    if (!pipeline->zero_window_active) {
        pipeline->zero_window_started_ms = input->timestamp_ms;
        pipeline->zero_window_active = true;
        pipeline->zero_window_sample_count = 0u;
        pipeline->zero_window_channel_mask = channel_mask;
    } else if (input->timestamp_ms == pipeline->zero_window_last_sample_ms ||
               pipeline->zero_window_channel_mask != channel_mask) {
        /* A repeated timestamp is not another independently observed sample. */
        discard_zero_observations(pipeline);
        return false;
    }

    const uint16_t count = ++pipeline->zero_window_sample_count;
    pipeline->zero_window_last_sample_ms = input->timestamp_ms;
    for (uint8_t channel = 0u; channel < input->channel_count; ++channel) {
        if ((channel_mask & (uint8_t)(1u << channel)) == 0u) continue;
        const float residual = spm_calibration_compensated_counts(
            input->calibration, channel, input->raw_counts[channel], input->temperature_c) -
            pipeline->runtime_zero_bias_counts[channel];
        if (!isfinite(residual)) {
            discard_zero_observations(pipeline);
            return false;
        }
        if (count == 1u) {
            pipeline->zero_window_mean[channel] = residual;
            pipeline->zero_window_m2[channel] = 0.0f;
            pipeline->zero_window_min[channel] = residual;
            pipeline->zero_window_max[channel] = residual;
        } else {
            const float delta = residual - pipeline->zero_window_mean[channel];
            pipeline->zero_window_mean[channel] += delta / (float)count;
            pipeline->zero_window_m2[channel] +=
                delta * (residual - pipeline->zero_window_mean[channel]);
            if (residual < pipeline->zero_window_min[channel]) pipeline->zero_window_min[channel] = residual;
            if (residual > pipeline->zero_window_max[channel]) pipeline->zero_window_max[channel] = residual;
        }
    }
    if ((input->timestamp_ms - pipeline->zero_window_started_ms) < SPM_RUNTIME_ZERO_UPDATE_INTERVAL_MS) {
        return false;
    }
    if (count < SPM_ZERO_MIN_VALID_SAMPLES) {
        discard_zero_observations(pipeline);
        return false;
    }
    for (uint8_t channel = 0u; channel < input->channel_count; ++channel) {
        if ((channel_mask & (uint8_t)(1u << channel)) == 0u) continue;
        if (pipeline->zero_window_max[channel] - pipeline->zero_window_min[channel] >
                SPM_ZERO_STABILITY_MAX_SPAN_COUNTS ||
            pipeline->zero_window_m2[channel] / (float)count >
                SPM_ZERO_STABILITY_MAX_STDDEV_COUNTS * SPM_ZERO_STABILITY_MAX_STDDEV_COUNTS) {
            discard_zero_observations(pipeline);
            return false;
        }
    }
    /* Keep the interval boundary; a 25 Hz frame must not add 40 ms per window. */
    pipeline->zero_window_started_ms = input->timestamp_ms;
    pipeline->zero_window_sample_count = 0u;
    return true;
}

static void update_runtime_zero(
    spm_signal_pipeline_t *pipeline,
    const spm_signal_pipeline_input_t *input,
    const spm_torque_result_t *result)
{
    const bool stable = input->zero_tracking_allowed &&
                        !input->moving && !input->shock_detected &&
                        fabsf(input->cadence_rpm) <= 0.5f && input->vibration_g >= 0.0f &&
                        input->vibration_g < SPM_IMU_VIBRATION_THRESHOLD_G &&
                        fabsf(result->torque_nm) <= SPM_RUNTIME_ZERO_MAX_TORQUE_NM;
    const uint8_t channel_mask = stable ? zero_eligible_channel_mask(input, result) : 0u;

    /* 门控失败就丢弃本次静止观测窗口，重来时要重新积累；不在这里清除已学零偏。 */
    pipeline->runtime_zero_tracking = false;
    if (channel_mask == 0u) {
        discard_zero_observations(pipeline);
        return;
    }
    if (!pipeline->stationary_timer_active) {
        pipeline->stationary_since_ms = input->timestamp_ms;
        pipeline->stationary_timer_active = true;
    }
    if (!collect_zero_window(pipeline, input, channel_mask)) return;
    if ((input->timestamp_ms - pipeline->stationary_since_ms) < SPM_RUNTIME_ZERO_STATIONARY_MS ||
        (pipeline->zero_update_initialized &&
         (input->timestamp_ms - pipeline->last_zero_update_ms) < SPM_RUNTIME_ZERO_UPDATE_INTERVAL_MS)) {
        return;
    }

    for (uint8_t channel = 0u; channel < input->channel_count; ++channel) {
        if ((result->used_channel_mask & (uint8_t)(1u << channel)) == 0u) continue;
        const float step = clampf(
            pipeline->zero_window_mean[channel],
            -SPM_RUNTIME_ZERO_MAX_STEP_COUNTS, SPM_RUNTIME_ZERO_MAX_STEP_COUNTS);
        pipeline->runtime_zero_bias_counts[channel] = clampf(
            pipeline->runtime_zero_bias_counts[channel] + step,
            -SPM_RUNTIME_ZERO_MAX_ABS_COUNTS,
            SPM_RUNTIME_ZERO_MAX_ABS_COUNTS);
    }
    pipeline->last_zero_update_ms = input->timestamp_ms;
    pipeline->zero_update_initialized = true;
    pipeline->runtime_zero_tracking = true;
}

void spm_signal_pipeline_init(spm_signal_pipeline_t *pipeline)
{
    if (pipeline == 0) return;
    memset(pipeline, 0, sizeof(*pipeline));
}

void spm_signal_pipeline_reset(spm_signal_pipeline_t *pipeline)
{
    spm_signal_pipeline_init(pipeline);
}

void spm_signal_pipeline_invalidate(spm_signal_pipeline_t *pipeline)
{
    float zero_bias[SPM_STRAIN_ADC_MAX_CHANNELS];

    if (pipeline == 0) return;
    /* 断采只让连续观测失效；已学习的 RAM 零偏不等同于一帧滤波历史。 */
    memcpy(zero_bias, pipeline->runtime_zero_bias_counts, sizeof(zero_bias));
    memset(pipeline, 0, sizeof(*pipeline));
    memcpy(pipeline->runtime_zero_bias_counts, zero_bias, sizeof(zero_bias));
}

bool spm_signal_pipeline_update(
    spm_signal_pipeline_t *pipeline,
    const spm_signal_pipeline_input_t *input,
    spm_torque_result_t *torque_result,
    spm_signal_pipeline_output_t *output)
{
    int32_t adjusted_counts[SPM_STRAIN_ADC_MAX_CHANNELS] = {0};
    float filtered_torque;
    float power;
    float alpha = SPM_TORQUE_FILTER_ALPHA;
    int8_t direction;

    if (output != 0) memset(output, 0, sizeof(*output));
    if (torque_result != 0) memset(torque_result, 0, sizeof(*torque_result));
    if (pipeline == 0 || input == 0 || torque_result == 0 || output == 0 ||
        input->calibration == 0 || input->channel_count == 0u ||
        input->channel_count > SPM_STRAIN_ADC_MAX_CHANNELS ||
        !isfinite(input->temperature_c) || !isfinite(input->cadence_rpm) ||
        !isfinite(input->vibration_g) ||
        (input->angular_velocity_valid &&
         (!isfinite(input->angular_velocity_rad_s) || input->angular_velocity_rad_s < 0.0f))) {
        spm_signal_pipeline_invalidate(pipeline);
        return false;
    }

    /* 扭矩仍为 25 Hz，IMU 独立采样。超过 100 ms 连续性上限时，旧扭矩、
     * 功率平均和静止观察窗口都失效；uint32_t 差值允许 millis() 自然回卷。 */
    if (pipeline->sample_time_initialized &&
        (input->timestamp_ms - pipeline->last_sample_ms) > SPM_IMU_MAX_SAMPLE_GAP_MS) {
        spm_signal_pipeline_invalidate(pipeline);
    }
    pipeline->last_sample_ms = input->timestamp_ms;
    pipeline->sample_time_initialized = true;
    pipeline->vibration_suppressed = false;
    pipeline->shock_rejected = false;

    for (uint8_t channel = 0u; channel < input->channel_count; ++channel) {
        float adjusted = (float)input->raw_counts[channel] -
                         pipeline->runtime_zero_bias_counts[channel];
        adjusted = clampf(adjusted, (float)SPM_ADC_RAW_MIN_COUNTS, (float)SPM_ADC_RAW_MAX_COUNTS);
        adjusted_counts[channel] = adjusted >= 0.0f
                                       ? (int32_t)(adjusted + 0.5f)
                                       : (int32_t)(adjusted - 0.5f);
    }

    if (!input->measurement_valid ||
        !spm_torque_from_channels(
            adjusted_counts,
            input->channel_count,
            input->calibration,
            input->temperature_c,
            torque_result) ||
        (torque_result->flags & SPM_TORQUE_FLAG_OVERRANGE) != 0u) {
        spm_signal_pipeline_invalidate(pipeline);
        /* 保留本帧换算产生的饱和/超量程诊断；入口已清除了上一帧结果。 */
        return false;
    }

    if (!pipeline->torque_initialized || !isfinite(pipeline->filtered_torque_nm)) {
        if (input->shock_detected) {
            /* 没有可信历史可保持时，冲击帧不能成为恢复后的扭矩初值。 */
            spm_signal_pipeline_invalidate(pipeline);
            memset(torque_result, 0, sizeof(*torque_result));
            pipeline->shock_rejected = true;
            output->shock_rejected = true;
            return false;
        }
        pipeline->filtered_torque_nm = torque_result->torque_nm;
        pipeline->previous_raw_torque_nm = torque_result->torque_nm;
        pipeline->torque_initialized = true;
    } else {
        const float innovation = torque_result->torque_nm - pipeline->filtered_torque_nm;
        direction = innovation_direction(innovation);
        if (direction != 0 && direction == pipeline->innovation_direction) {
            if (pipeline->innovation_streak < UINT8_MAX) pipeline->innovation_streak++;
        } else {
            pipeline->innovation_streak = direction == 0 ? 0u : 1u;
            pipeline->innovation_direction = direction;
        }

        if (input->shock_detected) {
            pipeline->shock_rejected = true;
        } else if (direction != 0 && pipeline->innovation_streak < 2u) {
            /* 普通扭矩阶跃的首帧只等待确认，不得冒充 IMU 冲击状态。 */
        } else {
            if (input->vibration_g >= SPM_IMU_VIBRATION_THRESHOLD_G) {
                alpha = SPM_TORQUE_FILTER_VIBRATION_ALPHA;
                pipeline->vibration_suppressed = true;
            } else if (pipeline->innovation_streak >= 2u) {
                alpha = SPM_TORQUE_FILTER_FAST_ALPHA;
            }
            pipeline->filtered_torque_nm =
                alpha * torque_result->torque_nm +
                (1.0f - alpha) * pipeline->filtered_torque_nm;
        }
        pipeline->previous_raw_torque_nm = torque_result->torque_nm;
    }

    update_runtime_zero(pipeline, input, torque_result);
    filtered_torque = pipeline->filtered_torque_nm;

    if (input->moving) {
        const float magnitude = fabsf(filtered_torque);
        if (pipeline->deadband_active) {
            if (magnitude >= SPM_TORQUE_MOVING_DEADBAND_EXIT_NM) {
                pipeline->deadband_active = false;
            }
        } else if (magnitude < SPM_TORQUE_MOVING_DEADBAND_ENTER_NM) {
            pipeline->deadband_active = true;
        }
        if (pipeline->deadband_active) filtered_torque = 0.0f;
    } else {
        pipeline->deadband_active = false;
    }

    power = input->moving
                ? (input->angular_velocity_valid
                       ? filtered_torque * input->angular_velocity_rad_s
                       : spm_power_from_torque_and_cadence(filtered_torque, input->cadence_rpm))
                : 0.0f;
    if (!isfinite(power)) power = 0.0f;

    /* 停踩不能再发布上一段功率平均；清空历史而不是等三个帧慢慢衰减。 */
    if (!input->moving) {
        memset(pipeline->power_history, 0, sizeof(pipeline->power_history));
        pipeline->power_history_count = 0u;
        pipeline->power_history_index = 0u;
    }

    pipeline->power_history[pipeline->power_history_index] = power;
    pipeline->power_history_index =
        (uint8_t)((pipeline->power_history_index + 1u) % SPM_POWER_AVERAGE_SAMPLES);
    if (pipeline->power_history_count < SPM_POWER_AVERAGE_SAMPLES) {
        pipeline->power_history_count++;
    }
    float power_sum = 0.0f;
    for (uint8_t index = 0u; index < pipeline->power_history_count; ++index) {
        power_sum += pipeline->power_history[index];
    }
    pipeline->published_power_w = pipeline->power_history_count > 0u
                                      ? power_sum / (float)pipeline->power_history_count
                                      : power;

    output->torque_nm = filtered_torque;
    output->power_w = power;
    output->published_power_w = pipeline->published_power_w;
    output->vibration_suppressed = pipeline->vibration_suppressed;
    output->shock_rejected = pipeline->shock_rejected;
    output->deadband_active = pipeline->deadband_active;
    output->runtime_zero_tracking = pipeline->runtime_zero_tracking;
    return true;
}

void spm_temperature_filter_init(spm_temperature_filter_t *filter, float reference_c)
{
    if (filter == 0) return;
    memset(filter, 0, sizeof(*filter));
    filter->filtered_temperature_c = isfinite(reference_c) ? reference_c : 25.0f;
    filter->stale = true;
}

float spm_temperature_filter_update(
    spm_temperature_filter_t *filter,
    float sample_c,
    bool sample_valid,
    float reference_c,
    uint32_t timestamp_ms)
{
    uint32_t elapsed_ms;

    if (filter == 0) return isfinite(reference_c) ? reference_c : 25.0f;
    if (!sample_valid || !isfinite(sample_c) || sample_c < -40.0f || sample_c > 100.0f) {
        filter->stale = true;
        return filter->initialized
                   ? filter->filtered_temperature_c
                   : (isfinite(reference_c) ? reference_c : 25.0f);
    }

    if (!filter->initialized) {
        filter->filtered_temperature_c = sample_c;
        filter->initialized = true;
        filter->last_update_ms = timestamp_ms;
        filter->last_valid_ms = timestamp_ms;
        filter->stale = false;
        return sample_c;
    }

    elapsed_ms = timestamp_ms - filter->last_update_ms;
    if (elapsed_ms > 0u) {
        const float max_delta = SPM_TEMPERATURE_MAX_RATE_C_PER_S * (float)elapsed_ms / 1000.0f;
        const float alpha = (float)elapsed_ms /
                            ((float)SPM_TEMPERATURE_FILTER_TIME_CONSTANT_MS + (float)elapsed_ms);
        const float filtered_delta = alpha * (sample_c - filter->filtered_temperature_c);
        filter->filtered_temperature_c += clampf(filtered_delta, -max_delta, max_delta);
        filter->last_update_ms = timestamp_ms;
    }
    filter->last_valid_ms = timestamp_ms;
    filter->stale = false;
    return filter->filtered_temperature_c;
}
