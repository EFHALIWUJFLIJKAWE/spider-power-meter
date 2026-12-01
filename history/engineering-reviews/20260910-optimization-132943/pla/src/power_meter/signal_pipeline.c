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

static bool channels_are_consistent(const spm_torque_result_t *result)
{
    float minimum = 0.0f;
    float maximum = 0.0f;
    bool initialized = false;

    for (uint8_t channel = 0u; channel < SPM_STRAIN_ADC_MAX_CHANNELS; ++channel) {
        if ((result->used_channel_mask & (uint8_t)(1u << channel)) == 0u) continue;
        const float torque = result->channel_torque_nm[channel];
        if (!initialized) {
            minimum = torque;
            maximum = torque;
            initialized = true;
        } else {
            if (torque < minimum) minimum = torque;
            if (torque > maximum) maximum = torque;
        }
    }
    return initialized && (maximum - minimum) <= SPM_RUNTIME_ZERO_CHANNEL_SPREAD_NM;
}

static void update_runtime_zero(
    spm_signal_pipeline_t *pipeline,
    const spm_signal_pipeline_input_t *input,
    const spm_torque_result_t *result)
{
    const bool stable = !input->moving &&
                        input->vibration_g < SPM_IMU_VIBRATION_THRESHOLD_G &&
                        fabsf(result->torque_nm) <= SPM_RUNTIME_ZERO_MAX_TORQUE_NM &&
                        channels_are_consistent(result);

    pipeline->runtime_zero_tracking = false;
    if (!stable) {
        pipeline->stationary_since_ms = 0u;
        return;
    }
    if (pipeline->stationary_since_ms == 0u) {
        pipeline->stationary_since_ms = input->timestamp_ms;
        return;
    }
    if ((input->timestamp_ms - pipeline->stationary_since_ms) < SPM_RUNTIME_ZERO_STATIONARY_MS ||
        (input->timestamp_ms - pipeline->last_zero_update_ms) < SPM_RUNTIME_ZERO_UPDATE_INTERVAL_MS) {
        return;
    }

    for (uint8_t channel = 0u; channel < input->channel_count; ++channel) {
        if ((result->used_channel_mask & (uint8_t)(1u << channel)) == 0u) continue;
        const float residual = spm_calibration_compensated_counts(
            input->calibration, channel, input->raw_counts[channel], input->temperature_c) -
            pipeline->runtime_zero_bias_counts[channel];
        const float step = clampf(
            residual, -SPM_RUNTIME_ZERO_MAX_STEP_COUNTS, SPM_RUNTIME_ZERO_MAX_STEP_COUNTS);
        pipeline->runtime_zero_bias_counts[channel] = clampf(
            pipeline->runtime_zero_bias_counts[channel] + step,
            -SPM_RUNTIME_ZERO_MAX_ABS_COUNTS,
            SPM_RUNTIME_ZERO_MAX_ABS_COUNTS);
    }
    pipeline->last_zero_update_ms = input->timestamp_ms;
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

    if (pipeline == 0 || input == 0 || torque_result == 0 || output == 0 ||
        input->calibration == 0 || input->channel_count == 0u ||
        input->channel_count > SPM_STRAIN_ADC_MAX_CHANNELS ||
        !isfinite(input->temperature_c) || !isfinite(input->cadence_rpm) ||
        !isfinite(input->vibration_g)) {
        return false;
    }

    memset(output, 0, sizeof(*output));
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
        pipeline->torque_initialized = false;
        memset(pipeline->power_history, 0, sizeof(pipeline->power_history));
        pipeline->power_history_count = 0u;
        pipeline->power_history_index = 0u;
        pipeline->published_power_w = 0.0f;
        output->published_power_w = 0.0f;
        return false;
    }

    if (!pipeline->torque_initialized || !isfinite(pipeline->filtered_torque_nm)) {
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
                ? spm_power_from_torque_and_cadence(filtered_torque, input->cadence_rpm)
                : 0.0f;
    if (!isfinite(power)) power = 0.0f;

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
